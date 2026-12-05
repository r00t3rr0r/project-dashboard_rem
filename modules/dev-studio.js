/* ========================================
   KI-Entwicklung (Dev Studio)
   Plant Weiterentwicklungen eines Projekts mit dem Projektwissen des Dashboards, setzt den Plan Schritt fuer Schritt
   in einem separaten Branch um (Commit + Push je Schritt, optional Pull Request) und protokolliert jeden Vorgang.
   Die KI laeuft ueber window.LocalOllama (lokal, Tailscale-Proxy, Claude oder ChatGPT); alle Git-Arbeiten erledigt
   der Storage-Server in einer eigenen Arbeitskopie je Sitzung (dev_workspace.py).
   ======================================== */
(function(){'use strict';

var AI_PATH='/api/ai/dev-studio';
var LOG_LIMIT=2500;
var LOG_RENDER_LIMIT=700;
var SAVE_DELAY_MS=1500;
var STAGES=[
  {id:'request',title:'Auftrag',icon:'edit_note'},
  {id:'analysis',title:'Analyse & Planung',icon:'troubleshoot'},
  {id:'plan',title:'Plan prüfen',icon:'checklist'},
  {id:'execution',title:'Umsetzung',icon:'construction'},
  {id:'done',title:'Abschluss',icon:'verified'}
];
var PLANNING_PHASES=[
  {id:'project',title:'Projektdaten laden',icon:'folder_open'},
  {id:'knowledge',title:'Projektwissen lesen',icon:'neurology'},
  {id:'workspace',title:'Repository vorbereiten',icon:'cloud_download'},
  {id:'analysis',title:'KI-Kontextanalyse',icon:'psychology'},
  {id:'code',title:'Relevanten Code sammeln',icon:'code'},
  {id:'plan',title:'KI-Implementierungsplan',icon:'account_tree'},
  {id:'review',title:'Plan aufbereiten',icon:'fact_check'}
];
var STEP_PHASES=[
  {id:'context',title:'Kontext'},
  {id:'generate',title:'KI generiert'},
  {id:'apply',title:'Anwenden'},
  {id:'check',title:'Prüfen'},
  {id:'commit',title:'Commit'},
  {id:'push',title:'Push'}
];
var STEP_TYPES=['feature','fix','refactor','test','docs','config','chore'];
var STATUS_LABELS={
  draft:'Entwurf',planning:'Analyse läuft','plan-failed':'Planung fehlgeschlagen',planned:'Plan bereit',
  executing:'Umsetzung läuft',paused:'Pausiert',failed:'Fehler',completed:'Abgeschlossen'
};
var LEVEL_META={
  info:{icon:'info',label:'Info'},success:{icon:'check_circle',label:'OK'},warn:{icon:'warning',label:'Warnung'},
  error:{icon:'error',label:'Fehler'},ai:{icon:'smart_toy',label:'KI'},git:{icon:'commit',label:'Git'},
  file:{icon:'description',label:'Datei'},debug:{icon:'data_object',label:'Detail'}
};
var DEFAULT_SETTINGS={
  baseBranch:'',workBranch:'',workBranchManual:false,autoPush:true,createPullRequest:true,docsCommit:true,
  checkCommand:'',maxRepairAttempts:2,contextTokens:32768,contextChars:60000,knowledgeChars:14000,maxOutputTokens:8192
};

var sessions={};
var runners={};
var saveTimers={};
var ui={open:false,minimized:false,maximized:false,view:'session',sessionId:'',projectId:'',stageView:'',
  logFilter:'all',verbose:false,expandedSteps:{},savedAt:{},listCache:{},listLoading:false,branches:{}};
var capabilities=null;
var liveTimer=null;

/* ---------- helpers ---------- */

function esc(value){
  return String(value==null?'':value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function nowIso(){return new Date().toISOString();}
function uid(){return 'dev-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10);}
function clip(text,limit){text=String(text||'');return text.length>limit?text.slice(0,limit)+' …':text;}
function asList(value,limit){
  return (Array.isArray(value)?value:[]).map(function(item){return String(item==null?'':item).trim();}).filter(Boolean).slice(0,limit||50);
}
function formatDuration(ms){
  ms=Math.max(0,Number(ms)||0);
  var seconds=Math.round(ms/1000);
  if(seconds<60)return seconds+' s';
  var minutes=Math.floor(seconds/60);
  if(minutes<60)return minutes+' min '+(seconds%60)+' s';
  return Math.floor(minutes/60)+' h '+(minutes%60)+' min';
}
function formatTime(value){
  var date=new Date(value);
  if(isNaN(date.getTime()))return '';
  return date.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
}
function formatDateTime(value){
  var date=new Date(value);
  if(isNaN(date.getTime()))return '';
  return date.toLocaleString('de-DE',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
}
function formatChars(count){
  count=Number(count)||0;
  return count>=1000?(Math.round(count/100)/10).toLocaleString('de-DE')+'k Zeichen':count+' Zeichen';
}
function estimateTokens(text){return Math.ceil(String(text||'').length/3.6);}
function slugify(text){
  return String(text||'').toLowerCase().replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss')
    .replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40).replace(/-+$/,'')||'entwicklung';
}
function defaultWorkBranch(session){
  var date=new Date().toISOString().slice(0,10).replace(/-/g,'');
  return 'ki/'+date+'-'+slugify(session.title||session.request)+'-'+String(session.id||'').slice(-5).toLowerCase();
}
function stripThink(text){
  return String(text||'').replace(/<think>[\s\S]*?<\/think>\s*/gi,'').replace(/^[\s\S]*?<\/think>\s*/i,'');
}
function parseJsonLoose(text){
  var cleaned=stripThink(text).trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```\s*$/,'');
  try{return JSON.parse(cleaned);}catch(_err){}
  var start=cleaned.indexOf('{'),end=cleaned.lastIndexOf('}');
  if(start===-1||end<=start)throw new Error('Die KI hat kein JSON-Objekt geliefert.');
  var candidate=cleaned.slice(start,end+1);
  try{return JSON.parse(candidate);}catch(_err2){
    try{return JSON.parse(candidate.replace(/,\s*([}\]])/g,'$1'));}catch(error){
      throw new Error('Die KI-Antwort ist kein gültiges JSON: '+String(error&&error.message||error));
    }
  }
}
function toast(message,isError){
  if(window.QuickTaskModule&&typeof window.QuickTaskModule.showToast==='function'){window.QuickTaskModule.showToast(message,!!isError);return;}
  if(isError&&typeof console!=='undefined')console.error('[KI-Entwicklung]',message);
}
function getProject(projectId){
  return window.DataLayer&&typeof window.DataLayer.getProjectById==='function'?window.DataLayer.getProjectById(projectId):null;
}
function projectTitle(project){return project?String(project.title||project.name||'Projekt'):'Projekt';}
function githubOf(project){
  var gh=project&&project.github||{};
  var owner=String(gh.owner||'').trim(),repo=String(gh.repo||'').trim();
  if((!owner||!repo)&&gh.url){
    var match=String(gh.url).match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i);
    if(match){owner=owner||match[1];repo=repo||match[2].replace(/\.git$/i,'');}
  }
  if(!owner||!repo)return null;
  return {owner:owner,repo:repo,url:gh.url||('https://github.com/'+owner+'/'+repo),defaultBranch:String(gh.defaultBranch||gh.branch||'').trim()};
}
function githubToken(){
  var projects=window.ProjectsModule;
  try{return projects&&typeof projects.getGitHubApiToken==='function'?String(projects.getGitHubApiToken()||'').trim():'';}catch(_err){return '';}
}
function currentUser(){
  var auth=window.AuthManager;
  try{return auth&&typeof auth.getCurrentUser==='function'?auth.getCurrentUser():null;}catch(_err){return null;}
}
function isAdmin(){
  var auth=window.AuthManager;
  return !!(auth&&typeof auth.getMode==='function'&&auth.getMode()==='admin');
}
function providerLabel(){
  var ai=window.LocalOllama;
  if(!ai)return 'keine KI-Schnittstelle';
  var selection=typeof ai.getSelection==='function'?ai.getSelection():'';
  var match=(typeof ai.providers==='function'?ai.providers():[]).find(function(item){return item.id===selection;});
  return match?match.label:String(selection||'KI');
}
function repoWebUrl(session){return session.repo?'https://github.com/'+session.repo.owner+'/'+session.repo.repo:'';}
function commitUrl(session,sha){return repoWebUrl(session)+'/commit/'+sha;}
function branchUrl(session,branch){return repoWebUrl(session)+'/tree/'+String(branch||'').split('/').map(encodeURIComponent).join('/');}
function compareUrl(session){
  return repoWebUrl(session)+'/compare/'+encodeURIComponent(session.settings.baseBranch||'main')+'...'+String(session.settings.workBranch||'').split('/').map(encodeURIComponent).join('/');
}
function decodeDataUrl(dataUrl){
  var url=String(dataUrl||''),comma=url.indexOf(',');
  if(!/^data:/i.test(url)||comma<0)return '';
  var meta=url.slice(5,comma),body=url.slice(comma+1);
  try{
    if(/;base64$/i.test(meta)){
      var binary=atob(body),bytes=new Uint8Array(binary.length);
      for(var index=0;index<binary.length;index++)bytes[index]=binary.charCodeAt(index);
      return new TextDecoder('utf-8').decode(bytes);
    }
    return decodeURIComponent(body);
  }catch(_err){return '';}
}

/* ---------- server API ---------- */

async function api(method,path,body,options){
  var opts=options||{};
  var headers={'Content-Type':'application/json'};
  var token=githubToken();
  if(token)headers['X-GitHub-Token']=token;
  var init={method:method,headers:headers,credentials:'same-origin'};
  if(body!==undefined)init.body=JSON.stringify(body);
  if(opts.signal)init.signal=opts.signal;
  var response=await fetch(path,init);
  var data={};
  try{data=await response.json();}catch(_err){data={};}
  if(!response.ok&&!(opts.allowFail&&response.status===422)){
    var error=new Error(data&&data.error?data.error:'HTTP '+response.status+' bei '+path);
    error.status=response.status;
    error.data=data;
    throw error;
  }
  return data;
}

async function loadCapabilities(){
  if(capabilities)return capabilities;
  try{capabilities=await api('GET','/api/dev/capabilities');}
  catch(_err){capabilities={checksEnabled:false,maxEdits:60,unavailable:true};}
  return capabilities;
}

/* ---------- session model ---------- */

function createSession(project){
  var gh=githubOf(project);
  var user=currentUser();
  var session={
    id:uid(),projectId:String(project.id),projectTitle:projectTitle(project),title:'',request:'',status:'draft',
    createdAt:nowIso(),updatedAt:nowIso(),createdBy:user&&user.name?String(user.name):'',
    settings:Object.assign({},DEFAULT_SETTINGS,{baseBranch:gh&&gh.defaultBranch||''}),
    repo:gh,analysis:{},phases:[],plan:null,execution:null,notes:'',log:[],live:null
  };
  return normalizeSession(session);
}

function normalizeSession(session){
  session.settings=Object.assign({},DEFAULT_SETTINGS,session.settings||{});
  session.analysis=session.analysis&&typeof session.analysis==='object'?session.analysis:{};
  session.phases=Array.isArray(session.phases)?session.phases:[];
  session.log=Array.isArray(session.log)?session.log:[];
  session.notes=String(session.notes||'');
  if(session.plan)session.plan=normalizePlan(session.plan,true);
  session.live=null;
  if(!runners[session.id]&&(session.status==='planning'))session.status='plan-failed';
  if(session.knowledgeReview&&session.knowledgeReview.status==='running'&&!runners[session.id]){
    session.knowledgeReview.status='error';session.knowledgeReview.error='Prüfung wurde unterbrochen.';
  }
  return session;
}

function sessionStage(session){
  if(!session)return 'request';
  if(session.status==='draft')return 'request';
  if(session.status==='planning'||session.status==='plan-failed')return 'analysis';
  if(session.status==='planned')return 'plan';
  if(session.status==='completed')return 'done';
  return 'execution';
}

function isRunning(session){return !!(session&&runners[session.id]);}

function serializeSession(session){
  var copy=Object.assign({},session);
  delete copy.live;
  copy.updatedAt=nowIso();
  return copy;
}

function scheduleSave(session,immediate){
  if(!session||session.status==='draft'&&!session.request)return;
  clearTimeout(saveTimers[session.id]);
  saveTimers[session.id]=setTimeout(function(){saveSession(session).catch(function(){});},immediate?0:SAVE_DELAY_MS);
}

async function saveSession(session,manual){
  clearTimeout(saveTimers[session.id]);
  session.updatedAt=nowIso();
  try{
    await api('POST','/api/dev/session',{projectId:session.projectId,session:serializeSession(session)});
    ui.savedAt[session.id]=nowIso();
    delete ui.listCache[session.projectId];
    updateSaveIndicator(session);
    if(manual)toast('KI-Entwicklung gespeichert.');
  }catch(error){
    ui.savedAt[session.id]='';
    updateSaveIndicator(session,error);
    if(manual)toast('Speichern fehlgeschlagen: '+error.message,true);
    throw error;
  }
}

/* ---------- logging ---------- */

function log(session,level,phase,message,detail){
  var entry={t:Date.now(),level:LEVEL_META[level]?level:'info',phase:String(phase||''),msg:String(message||'')};
  if(detail!==undefined&&detail!==null&&String(detail)!=='')entry.detail=clip(typeof detail==='string'?detail:JSON.stringify(detail,null,2),20000);
  session.log.push(entry);
  if(session.log.length>LOG_LIMIT)session.log.splice(0,session.log.length-LOG_LIMIT);
  appendLogEntry(session,entry);
  scheduleSave(session);
  return entry;
}

function logPassesFilter(entry){
  if(entry.level==='debug'&&!ui.verbose)return false;
  if(ui.logFilter==='all')return true;
  if(ui.logFilter==='problems')return entry.level==='error'||entry.level==='warn';
  return entry.level===ui.logFilter;
}

function logEntryHtml(entry){
  var meta=LEVEL_META[entry.level]||LEVEL_META.info;
  return '<li class="ds-log-entry is-'+entry.level+'">'
    +'<span class="ds-log-time">'+esc(formatTime(entry.t))+'</span>'
    +'<span class="material-symbols-rounded ds-log-icon" aria-hidden="true" title="'+esc(meta.label)+'">'+meta.icon+'</span>'
    +'<span class="ds-log-body">'+(entry.phase?'<span class="ds-log-phase">'+esc(entry.phase)+'</span>':'')
    +'<span class="ds-log-msg">'+esc(entry.msg)+'</span>'
    +(entry.detail?'<details class="ds-log-detail"><summary>Details</summary><pre>'+esc(entry.detail)+'</pre></details>':'')
    +'</span></li>';
}

function appendLogEntry(session,entry){
  if(!ui.open||ui.minimized||ui.sessionId!==session.id||!logPassesFilter(entry))return;
  var list=document.getElementById('ds-log-list');
  if(!list)return;
  var stick=list.scrollHeight-list.scrollTop-list.clientHeight<40;
  list.insertAdjacentHTML('beforeend',logEntryHtml(entry));
  while(list.children.length>LOG_RENDER_LIMIT)list.removeChild(list.firstChild);
  if(stick)list.scrollTop=list.scrollHeight;
  var count=document.getElementById('ds-log-count');
  if(count)count.textContent=String(session.log.length);
}

function logAsText(session){
  return session.log.map(function(entry){
    return new Date(entry.t).toISOString()+' ['+entry.level.toUpperCase()+']'+(entry.phase?' ['+entry.phase+']':'')+' '+entry.msg
      +(entry.detail?'\n    '+entry.detail.replace(/\n/g,'\n    '):'');
  }).join('\n');
}

/* ---------- AI output parsing ---------- */

var EDIT_HEADER=/^\s*[#>*`_\s]*(NEUE DATEI|NEW FILE|DATEI LÖSCHEN|DATEI LOESCHEN|DELETE FILE|DATEI|FILE)\s*:\s*(.+?)\s*$/i;
var SEARCH_START=/^\s*<{5,}\s*SEARCH\s*$/i;
var DIVIDER=/^\s*={5,}\s*$/;
var REPLACE_END=/^\s*>{5,}\s*REPLACE\s*$/i;
var CONTENT_START=/^\s*<{5,}\s*CONTENT\s*$/i;
var CONTENT_END=/^\s*>{5,}\s*END\s*$/i;
var SUMMARY_LINE=/^\s*[*_]*\s*(?:ZUSAMMENFASSUNG|SUMMARY)\s*[*_]*\s*:\s*(.*)$/i;
var NO_CHANGES=/^\s*[*_]*\s*(?:KEINE\s+(?:ÄNDERUNGEN|AENDERUNGEN)|NO\s+CHANGES)\b(.*)$/i;

function cleanPath(value){
  return String(value||'').replace(/[`*"']/g,'').replace(/\s+\(.*\)\s*$/,'').trim().replace(/^\.\//,'');
}

// Models sometimes copy the "   12| " prefixes of the code-search snippets; strip them when every line has one.
function stripLineNumbers(text){
  var lines=String(text).split('\n');
  var numbered=lines.filter(function(line){return line.trim();});
  if(!numbered.length||!numbered.every(function(line){return /^\s*\d+\| ?/.test(line);}))return text;
  return lines.map(function(line){return line.replace(/^\s*\d+\| ?/,'');}).join('\n');
}

// Parses the SEARCH/REPLACE answer format of the implementation prompt into server edits.
function parseEditBlocks(text){
  var lines=stripThink(text).replace(/\r\n/g,'\n').split('\n');
  var result={summary:'',edits:[],warnings:[],noChanges:false,noChangesReason:''};
  var current=null,mode=null,buffer=[],search='';
  lines.forEach(function(line){
    if(mode==='search'){
      if(DIVIDER.test(line)){search=buffer.join('\n');buffer=[];mode='replace';}
      else buffer.push(line);
      return;
    }
    if(mode==='replace'){
      if(REPLACE_END.test(line)){result.edits.push({op:'replace',path:current.path,search:stripLineNumbers(search),replace:stripLineNumbers(buffer.join('\n'))});buffer=[];mode=null;}
      else buffer.push(line);
      return;
    }
    if(mode==='content'){
      if(CONTENT_END.test(line)){result.edits.push({op:'write',path:current.path,content:stripLineNumbers(buffer.join('\n'))+'\n'});buffer=[];mode=null;}
      else buffer.push(line);
      return;
    }
    var header=line.match(EDIT_HEADER);
    if(header){
      var kind=header[1].toUpperCase(),path=cleanPath(header[2]);
      if(/LÖSCHEN|LOESCHEN|DELETE/.test(kind)){result.edits.push({op:'delete',path:path});current=null;}
      else current={path:path,isNew:/NEU|NEW/.test(kind)};
      return;
    }
    if(SEARCH_START.test(line)){
      if(!current){result.warnings.push('SEARCH-Block ohne vorherige DATEI-Zeile wurde ignoriert.');mode='search';current={path:''};}
      else mode='search';
      buffer=[];
      return;
    }
    if(CONTENT_START.test(line)){
      if(!current)result.warnings.push('CONTENT-Block ohne NEUE DATEI-Zeile wurde ignoriert.');
      mode='content';buffer=[];current=current||{path:''};
      return;
    }
    var summary=line.match(SUMMARY_LINE);
    if(summary&&!result.summary){result.summary=summary[1].trim();return;}
    var none=line.match(NO_CHANGES);
    if(none){result.noChanges=true;result.noChangesReason=none[1].replace(/^[\s:–-]+/,'').trim();}
  });
  if(mode)result.warnings.push('Unvollständiger Block'+(current&&current.path?' für '+current.path:'')+' (Antwort abgeschnitten?).');
  result.edits=result.edits.filter(function(edit){
    if(edit.path)return true;
    result.warnings.push('Änderung ohne Dateipfad wurde verworfen.');
    return false;
  });
  if(result.edits.length)result.noChanges=false;
  return result;
}

function normalizeStep(raw,index,keepState){
  raw=raw&&typeof raw==='object'?raw:{};
  var type=String(raw.type||'feature').toLowerCase();
  if(STEP_TYPES.indexOf(type)===-1)type='feature';
  var title=String(raw.title||'Schritt '+(index+1)).trim().slice(0,160);
  var step={
    id:keepState&&raw.id?String(raw.id):'step-'+Math.random().toString(36).slice(2,10),
    title:title,type:type,
    description:String(raw.description||'').trim().slice(0,6000),
    files:asList(raw.files,20).map(cleanPath).filter(Boolean),
    acceptance:asList(raw.acceptance||raw.acceptanceCriteria,15),
    commitMessage:String(raw.commitMessage||'').trim().split('\n')[0].slice(0,120)||((type==='fix'?'fix':type==='docs'?'docs':type==='test'?'test':type==='refactor'?'refactor':type==='feature'?'feat':'chore')+': '+title.toLowerCase()).slice(0,100),
    estimateMinutes:Math.max(0,Math.min(600,Math.round(Number(raw.estimateMinutes)||0))),
    status:'pending'
  };
  if(keepState){
    ['status','startedAt','finishedAt','summary','lastError','attempts','commit','diff','edits','phases','output','note'].forEach(function(key){
      if(raw[key]!==undefined)step[key]=raw[key];
    });
    if(step.status==='running')step.status='pending';
  }
  return step;
}

function normalizePlan(raw,keepState){
  raw=raw&&typeof raw==='object'?raw:{};
  var steps=(Array.isArray(raw.steps)?raw.steps:[]).slice(0,20).map(function(step,index){return normalizeStep(step,index,keepState);});
  return {
    title:String(raw.title||'').trim().slice(0,160),
    summary:String(raw.summary||'').trim().slice(0,6000),
    goals:asList(raw.goals,20),assumptions:asList(raw.assumptions,20),risks:asList(raw.risks,20),
    steps:steps,
    revisions:Array.isArray(raw.revisions)?raw.revisions.slice(-50):[],
    createdAt:raw.createdAt||nowIso(),model:String(raw.model||'')
  };
}

/* ---------- project knowledge & context ---------- */

function splitSections(text){
  var sections=[],current={heading:'',lines:[]};
  String(text||'').replace(/\r\n/g,'\n').split('\n').forEach(function(line){
    if(/^#{1,3}\s+\S/.test(line)){
      if(current.heading||current.lines.join('').trim())sections.push(current);
      current={heading:line.replace(/^#+\s*/,'').trim(),lines:[]};
    }else current.lines.push(line);
  });
  if(current.heading||current.lines.join('').trim())sections.push(current);
  return sections.map(function(section){return {heading:section.heading,body:section.lines.join('\n').trim()};});
}

// Shortens a markdown document evenly across its sections so every topic stays represented within the budget.
function digestDocument(text,budget){
  var sections=splitSections(text);
  if(!sections.length||String(text).length<=budget)return {text:String(text||'').trim(),sections:sections.length,truncated:false};
  var per=Math.max(200,Math.floor(budget/sections.length)-20);
  var out=[],used=0,truncated=false;
  sections.forEach(function(section){
    if(used>=budget){truncated=true;return;}
    var body=section.body;
    if(body.length>per){body=body.slice(0,per).replace(/\s+\S*$/,'')+' …';truncated=true;}
    var piece=(section.heading?'### '+section.heading+'\n':'')+body;
    out.push(piece);used+=piece.length+2;
  });
  return {text:out.join('\n\n').slice(0,budget),sections:sections.length,truncated:truncated};
}

async function loadKnowledge(session,project){
  var documents=[];
  try{
    var response=await fetch('/api/ai/project-knowledge?projectId='+encodeURIComponent(project.id),{credentials:'same-origin',cache:'no-store'});
    if(response.ok){
      var raw=await response.text();
      if(raw.trim())documents.push({name:'Projektwissen (Rohdatei)',kind:'raw',text:raw});
    }else{
      log(session,'warn','Projektwissen','Rohdatei nicht verfügbar (HTTP '+response.status+').');
    }
  }catch(error){
    log(session,'warn','Projektwissen','Rohdatei konnte nicht geladen werden: '+error.message);
  }
  var buildout=project.aiKnowledge&&project.aiKnowledge.buildout&&project.aiKnowledge.buildout.steps||{};
  var attachments=project.infoHub&&Array.isArray(project.infoHub.attachments)?project.infoHub.attachments:[];
  Object.keys(buildout).forEach(function(key){
    var item=buildout[key];
    if(!item||!item.documentId)return;
    var attachment=attachments.find(function(entry){return entry.id===item.documentId;});
    var text=attachment?decodeDataUrl(attachment.dataUrl):'';
    if(text.trim())documents.push({name:attachment.name||item.fileName||key,kind:'area',documentId:attachment.id,text:text,summary:String(item.summary||'')});
  });
  return documents;
}

function buildKnowledgeDigest(session,documents){
  var budget=Math.max(2000,Number(session.settings.knowledgeChars)||14000);
  var areas=documents.filter(function(doc){return doc.kind==='area';});
  var raw=documents.filter(function(doc){return doc.kind==='raw';});
  var areaBudget=areas.length?Math.floor(budget*(raw.length?0.65:1)):0;
  var rawBudget=budget-areaBudget;
  var parts=[],stats=[];
  areas.forEach(function(doc){
    var digest=digestDocument(doc.text,Math.floor(areaBudget/areas.length));
    parts.push('## '+doc.name+'\n'+digest.text);
    stats.push({name:doc.name,chars:doc.text.length,used:digest.text.length,sections:digest.sections,truncated:digest.truncated});
  });
  raw.forEach(function(doc){
    var digest=digestDocument(doc.text,rawBudget);
    parts.push('## '+doc.name+'\n'+digest.text);
    stats.push({name:doc.name,chars:doc.text.length,used:digest.text.length,sections:digest.sections,truncated:digest.truncated});
  });
  return {text:parts.join('\n\n'),stats:stats};
}

function buildProjectContext(project){
  var tasks=(window.DataLayer&&typeof window.DataLayer.getTasks==='function'?window.DataLayer.getTasks():[]).filter(function(task){
    if(!task)return false;
    var linked=String(task.projectId||'')===String(project.id)||(Array.isArray(task.projectIds)&&task.projectIds.map(String).indexOf(String(project.id))!==-1);
    return linked&&String(task.status||'').toLowerCase()!=='done';
  });
  var commits=(Array.isArray(project.githubCommits)?project.githubCommits:[]).slice(0,10);
  var lines=['Projekt: '+projectTitle(project),'Status: '+String(project.status||'unbekannt')];
  if(project.description)lines.push('Beschreibung: '+clip(project.description,1200));
  if(tasks.length)lines.push('Offene Aufgaben ('+tasks.length+'):\n'+tasks.slice(0,25).map(function(task){return '- '+clip(task.title||'',160)+(task.status?' ['+task.status+']':'');}).join('\n'));
  if(commits.length)lines.push('Letzte Commits:\n'+commits.map(function(commit){
    return '- '+clip(String(commit.message||commit.commit&&commit.commit.message||'').split('\n')[0],140);
  }).join('\n'));
  return {text:lines.join('\n'),taskCount:tasks.length,commitCount:commits.length};
}

function treeForPrompt(paths,budget){
  var sorted=paths.slice().sort(function(a,b){
    var depth=a.split('/').length-b.split('/').length;
    return depth||a.localeCompare(b);
  });
  var out=[],used=0;
  for(var index=0;index<sorted.length;index++){
    if(used+sorted[index].length+1>budget)break;
    out.push(sorted[index]);used+=sorted[index].length+1;
  }
  out.sort();
  return out.join('\n')+(out.length<paths.length?'\n… (+'+(paths.length-out.length)+' weitere Dateien)':'');
}

function filesBlock(files){
  return files.map(function(file){
    return '=== Datei: '+file.path+' ('+file.lines+' Zeilen'+(file.truncated?', GEKÜRZT – nur gezeigte Zeilen in SEARCH verwenden':'')+') ===\n'+file.content;
  }).join('\n\n');
}

function snippetsBlock(snippets){
  return (snippets||[]).map(function(snippet){
    return '--- '+snippet.path+' (Zeilen '+snippet.startLine+'–'+snippet.endLine+') ---\n'+snippet.text;
  }).join('\n\n');
}

/* ---------- prompts ---------- */

function buildAnalysisPrompt(session){
  var a=session.analysis;
  return [
    'Du bist ein Senior Software-Architekt und analysierst einen Entwicklungsauftrag für ein bestehendes Software-Projekt.',
    'Repository: '+session.repo.owner+'/'+session.repo.repo+' (Basis-Branch: '+session.settings.baseBranch+')',
    '','## Entwicklungsauftrag des Nutzers',session.request,
    '','## Projektdaten aus dem Dashboard',a.projectContext||'Keine',
    '','## Projektwissen aus dem Dashboard',a.knowledgeDigest||'Kein Projektwissen vorhanden.',
    '','## Dateibaum ('+(a.totalFiles||0)+' Dateien)',treeForPrompt(a.tree||[],14000),
    '','## Aufgabe',
    'Verstehe den Auftrag im Kontext des Projekts und bestimme, welche Teile des Codes betroffen sind.',
    'Antworte ausschließlich mit genau einem JSON-Objekt ohne Erklärtext:',
    '{"understanding":"2-5 Sätze: was genau gebaut oder geändert werden soll","affectedAreas":["betroffene Komponenten/Module"],"searchTerms":["max. 12 konkrete Bezeichner, Funktions-, Klassen-, Routen- oder Fachbegriffe für die Codesuche"],"relevantFiles":["max. 12 existierende Pfade aus dem Dateibaum, die gelesen werden müssen"],"newFiles":["ggf. neu anzulegende Pfade"],"openQuestions":["Unklarheiten oder Annahmen"],"risks":["technische Risiken"]}',
    'Regeln: Nutze nur Pfade, die im Dateibaum stehen, für relevantFiles. Erfinde nichts, was dem Projektwissen widerspricht. Schreibe auf Deutsch.'
  ].join('\n');
}

function buildPlanPrompt(session){
  var a=session.analysis;
  return [
    'Du bist Tech-Lead und erstellst einen konkreten, umsetzbaren Implementierungsplan für einen Entwicklungsauftrag.',
    'Jeder Schritt wird später einzeln von einer KI programmiert und als eigener Git-Commit in einem separaten Branch umgesetzt.',
    'Repository: '+session.repo.owner+'/'+session.repo.repo+' (Basis-Branch: '+session.settings.baseBranch+')',
    '','## Entwicklungsauftrag',session.request,
    '','## Analyse',a.understanding||'',
    a.affectedAreas&&a.affectedAreas.length?'Betroffene Bereiche: '+a.affectedAreas.join(', '):'',
    a.openQuestions&&a.openQuestions.length?'Offene Fragen/Annahmen:\n- '+a.openQuestions.join('\n- '):'',
    '','## Projektwissen (Auszug)',clip(a.knowledgeDigest||'Keines',Math.floor((Number(session.settings.knowledgeChars)||14000)*0.6)),
    '','## Dateibaum (Auszug)',treeForPrompt(a.tree||[],6000),
    '','## Relevanter Code',a.codeContext||'Kein Code geladen.',
    '','## Aufgabe',
    'Antworte ausschließlich mit genau einem JSON-Objekt ohne Erklärtext:',
    '{"title":"kurzer Titel der Entwicklung","summary":"Zusammenfassung des Vorgehens (3-6 Sätze)","goals":["prüfbare Ziele"],"assumptions":["Annahmen"],"risks":["Risiken und Gegenmaßnahmen"],"steps":[{"title":"prägnanter Schritt-Titel","type":"feature|fix|refactor|test|docs|config|chore","description":"konkret, was zu tun ist: Funktionen, Komponenten, Datenflüsse, Randfälle","files":["betroffene Pfade (existierend oder neu)"],"acceptance":["prüfbares Akzeptanzkriterium"],"commitMessage":"Conventional Commit, z. B. feat(auth): add login form","estimateMinutes":30}]}',
    'Regeln:',
    '- 2 bis 10 Schritte, nach Abhängigkeiten geordnet; jeder Schritt ist ein in sich abgeschlossener, lauffähiger Commit.',
    '- Höchstens 6 Dateien je Schritt; nutze echte Pfade aus dem Dateibaum oder klar benannte neue Dateien.',
    '- Tests und Dokumentation als eigene Schritte, wenn das Projekt sie vorsieht.',
    '- Bestehende Architektur, Konventionen und Sprache des Projekts beibehalten. Nichts erfinden, was dem Projektwissen widerspricht.',
    '- Schreibe Titel und Beschreibungen auf Deutsch, Commit-Nachrichten auf Englisch.'
  ].filter(function(line){return line!==undefined;}).join('\n');
}

function planForPrompt(plan,onlyPending){
  return JSON.stringify({
    title:plan.title,summary:plan.summary,goals:plan.goals,assumptions:plan.assumptions,risks:plan.risks,
    steps:plan.steps.filter(function(step){return !onlyPending||step.status==='pending'||step.status==='failed';}).map(function(step){
      return {title:step.title,type:step.type,description:step.description,files:step.files,acceptance:step.acceptance,commitMessage:step.commitMessage,estimateMinutes:step.estimateMinutes};
    })
  },null,2);
}

function buildRevisePlanPrompt(session,instruction){
  var plan=session.plan;
  var done=plan.steps.filter(function(step){return step.status==='done'||step.status==='skipped';});
  return [
    'Du bist Tech-Lead und überarbeitest einen bestehenden Implementierungsplan nach den Anweisungen des Nutzers.',
    '','## Ursprünglicher Entwicklungsauftrag',session.request,
    '','## Projektwissen (Auszug)',clip(session.analysis.knowledgeDigest||'',5000),
    '','## Dateibaum (Auszug)',treeForPrompt(session.analysis.tree||[],4000),
    done.length?'\n## Bereits umgesetzte Schritte (nicht erneut aufführen)\n'+done.map(function(step){return '- '+step.title;}).join('\n'):'',
    '','## Aktueller Plan'+(done.length?' (offene Schritte)':''),planForPrompt(plan,done.length>0),
    '','## Änderungswunsch des Nutzers',instruction,
    '','Gib den vollständigen überarbeiteten Plan'+(done.length?' (nur offene Schritte)':'')+' im selben JSON-Format zurück: {"title","summary","goals","assumptions","risks","steps":[{"title","type","description","files","acceptance","commitMessage","estimateMinutes"}]}.',
    'Antworte ausschließlich mit dem JSON-Objekt. Übernimm unveränderte Teile wörtlich.'
  ].join('\n');
}

function buildReviseStepPrompt(session,step,instruction){
  return [
    'Du bist Tech-Lead und überarbeitest genau einen Schritt eines Implementierungsplans.',
    '','## Entwicklungsauftrag',session.request,
    '','## Plan-Zusammenfassung',session.plan.summary,
    'Alle Schritte: '+session.plan.steps.map(function(item,index){return (index+1)+'. '+item.title;}).join(' | '),
    '','## Dateibaum (Auszug)',treeForPrompt(session.analysis.tree||[],3000),
    '','## Zu überarbeitender Schritt',JSON.stringify({title:step.title,type:step.type,description:step.description,files:step.files,acceptance:step.acceptance,commitMessage:step.commitMessage,estimateMinutes:step.estimateMinutes},null,2),
    '','## Änderungswunsch',instruction,
    '','Antworte ausschließlich mit dem überarbeiteten Schritt als JSON-Objekt: {"title","type","description","files","acceptance","commitMessage","estimateMinutes"}.'
  ].join('\n');
}

var EDIT_FORMAT_RULES=[
  '## Ausgabeformat (strikt einhalten)',
  'ZUSAMMENFASSUNG: <ein Satz, was in diesem Schritt geändert wird>',
  '',
  'Änderung an einer bestehenden Datei (beliebig viele Blöcke, in Reihenfolge der Datei):',
  'DATEI: pfad/zur/datei.ext',
  '<<<<<<< SEARCH',
  '<exakt vorhandene Zeilen aus der Datei>',
  '=======',
  '<neue Zeilen>',
  '>>>>>>> REPLACE',
  '',
  'Neue Datei:',
  'NEUE DATEI: pfad/zur/neuen-datei.ext',
  '<<<<<<< CONTENT',
  '<vollständiger Inhalt>',
  '>>>>>>> END',
  '',
  'Datei löschen:',
  'DATEI LÖSCHEN: pfad/zur/datei.ext',
  '',
  'Regeln:',
  '- SEARCH muss Zeichen für Zeichen (inkl. Einrückung) mit dem gezeigten Dateiinhalt übereinstimmen und genau einmal vorkommen; nutze 2-8 Zeilen Kontext.',
  '- Keine Platzhalter wie "… restlicher Code …"; schreibe vollständigen, lauffähigen Code im Stil des Projekts.',
  '- Zeilennummern wie "   12| " in den Fundstellen gehören nicht zum Code und dürfen nicht in SEARCH/REPLACE stehen.',
  '- Setze nur den aktuellen Schritt um; spätere Schritte des Plans folgen separat.',
  '- Zeilen mit *** sind maskierte Geheimnisse: nicht verändern und nicht in SEARCH verwenden.',
  '- Keine Code-Fences (```) um die Blöcke und keine Erklärungen außerhalb des Formats.',
  '- Wenn nichts zu ändern ist, antworte nur: KEINE ÄNDERUNGEN – <Begründung>'
].join('\n');

function buildStepPrompt(session,step,context){
  var plan=session.plan,index=plan.steps.indexOf(step);
  return [
    'Du bist ein erfahrener Senior-Softwareentwickler und setzt genau EINEN Schritt eines Implementierungsplans im Repository '+session.repo.owner+'/'+session.repo.repo+' um.',
    '','## Gesamtauftrag',session.request,
    '','## Plan: '+(plan.title||session.title),plan.summary,
    plan.steps.map(function(item,position){
      var mark=item===step?'▶':(item.status==='done'?'✓':(item.status==='skipped'?'–':'○'));
      return mark+' '+(position+1)+'. '+item.title;
    }).join('\n'),
    '','## Aktueller Schritt '+(index+1)+'/'+plan.steps.length+': '+step.title,
    'Typ: '+step.type,
    'Beschreibung: '+step.description,
    step.files.length?'Geplante Dateien: '+step.files.join(', '):'',
    step.acceptance.length?'Akzeptanzkriterien:\n- '+step.acceptance.join('\n- '):'',
    step.note?'Hinweis des Nutzers: '+step.note:'',
    '','## Projektwissen (Auszug)',clip(session.analysis.knowledgeDigest||'Keines',Math.min(6000,Number(session.settings.knowledgeChars)||6000)),
    '','## Aktueller Dateiinhalt im Arbeits-Branch',context.filesText||'Keine Dateien geladen.',
    context.missing.length?'\nNoch nicht vorhandene Dateien (bei Bedarf als NEUE DATEI anlegen): '+context.missing.join(', '):'',
    context.snippetsText?'\n## Weitere Fundstellen aus der Codesuche\n'+context.snippetsText:'',
    '',EDIT_FORMAT_RULES
  ].filter(function(line){return line!=='';}).join('\n');
}

function buildRepairPrompt(session,step,context,problem,previousOutput){
  return [
    buildStepPrompt(session,step,context),
    '','## Problem beim letzten Versuch',problem,
    '','## Deine vorige Antwort (gekürzt)',clip(previousOutput,6000),
    '','Korrigiere die Antwort. Die Dateiinhalte oben zeigen den aktuellen Stand. Gib ALLE Änderungen dieses Schritts erneut vollständig im Ausgabeformat aus.'
  ].join('\n');
}

/* ---------- runners & AI calls ---------- */

function startRunner(session,kind){
  if(runners[session.id])throw new Error('Für diese Sitzung läuft bereits ein Vorgang.');
  var runner={kind:kind,controller:typeof AbortController!=='undefined'?new AbortController():null,pauseRequested:false,startedAt:Date.now()};
  runners[session.id]=runner;
  if(typeof document!=='undefined'&&!clockTimer)clockTimer=setInterval(tickClock,1000);
  if(kind!=='ai'&&typeof setInterval==='function'&&typeof document!=='undefined'){
    runner.publishTimer=setInterval(function(){publishRun(session,false);},RUN_PUBLISH_MS);
  }
  renderDock();
  return runner;
}

function endRunner(session){
  var runner=runners[session.id];
  if(runner&&runner.publishTimer){clearInterval(runner.publishTimer);publishRun(session,true);}
  delete runners[session.id];
  if(session.live)session.live.done=true;
  renderDock();
}

/* ---------- live run status for the dashboard ---------- */

var RUN_PUBLISH_MS=2500;

function runSnapshot(session){
  var runner=runners[session.id];
  var progress=computeProgress(session);
  var planning=session.status==='planning';
  var steps=planning?session.phases.map(function(phase){
    return {title:phase.title,status:phase.status==='active'?'running':phase.status==='error'?'failed':phase.status,detail:phase.detail||''};
  }):(session.plan?session.plan.steps.map(function(step){
    var active=(step.phases||[]).find(function(phase){return phase.status==='active';});
    return {title:step.title,status:step.status,detail:step.commit?step.commit.sha.slice(0,7)+(step.diff?' · +'+step.diff.added+'/−'+step.diff.removed:''):(step.status==='running'&&active?active.title+(active.detail?': '+active.detail:''):(step.lastError||''))};
  }):[]);
  return {
    sessionId:session.id,taskId:session.taskId||'',projectId:session.projectId,title:session.plan&&session.plan.title||session.title||'KI-Entwicklung',
    kind:planning?'planning':'execution',status:session.status,percent:progress.percent,label:progress.label,
    elapsedSeconds:runner?Math.round((Date.now()-runner.startedAt)/1000):0,
    branch:session.settings.workBranch,repo:session.repo?session.repo.owner+'/'+session.repo.repo:'',
    steps:steps.slice(0,25),
    logs:session.log.filter(function(entry){return entry.level!=='debug';}).slice(-5).map(function(entry){return {t:entry.t,level:entry.level,msg:clip(entry.msg,280)};}),
    live:session.live&&!session.live.done?{purpose:session.live.purpose,chars:session.live.chars||0}:null
  };
}

function publishRun(session,finished){
  var body=finished?{sessionId:session.id,finished:true}:runSnapshot(session);
  Promise.resolve().then(function(){return api('POST','/api/dev/run',body);}).catch(function(){});
}

function isAbort(error){return !!error&&(error.name==='AbortError'||/abort/i.test(String(error.message||'')));}

function checkAbort(session){
  var runner=runners[session.id];
  if(runner&&runner.controller&&runner.controller.signal.aborted){
    var error=new Error('Vorgang wurde gestoppt.');error.name='AbortError';throw error;
  }
}

function stopRunner(session){
  var runner=runners[session.id];
  if(!runner)return;
  runner.pauseRequested=true;
  if(runner.controller)runner.controller.abort();
  log(session,'warn','Steuerung','Stopp angefordert – laufende KI-Anfrage wird abgebrochen.');
}

async function ai(session,purpose,prompt,options){
  var opts=options||{};
  if(!window.LocalOllama||typeof window.LocalOllama.generate!=='function')throw new Error('Keine KI-Schnittstelle geladen.');
  checkAbort(session);
  var runner=runners[session.id];
  var started=Date.now();
  log(session,'ai',purpose,'KI-Anfrage an '+providerLabel()+': '+formatChars(prompt.length)+' Prompt (~'+estimateTokens(prompt).toLocaleString('de-DE')+' Tokens), max. '+(opts.maxTokens||session.settings.maxOutputTokens)+' Ausgabe-Tokens.');
  log(session,'debug',purpose,'Vollständiger Prompt',prompt);
  session.live={purpose:purpose,text:'',startedAt:started,chars:0};
  renderLive(session);
  var result=await window.LocalOllama.generate(AI_PATH,{
    devPrompt:prompt,
    maxTokens:opts.maxTokens||session.settings.maxOutputTokens,
    contextTokens:session.settings.contextTokens,
    temperature:opts.temperature===undefined?0.2:opts.temperature
  },{
    signal:runner&&runner.controller?runner.controller.signal:undefined,
    onProgress:function(text){
      if(!session.live)return;
      session.live.text=text;session.live.chars=text.length;
      scheduleLive(session);
    }
  });
  var text=String(result&&result.text||'');
  if(session.live){session.live.text=text;session.live.done=true;}
  renderLive(session);
  log(session,'ai',purpose,'KI-Antwort erhalten: '+formatChars(text.length)+' in '+formatDuration(Date.now()-started)+(result&&result.model?' · Modell '+result.model:'')+'.');
  log(session,'debug',purpose,'Vollständige KI-Antwort',text);
  if(!text.trim())throw new Error('Die KI hat eine leere Antwort geliefert.');
  return {text:text,model:result&&result.model||''};
}

function isTruncated(error){return !!error&&(error.code==='AI_OUTPUT_TRUNCATED'||/abgeschnitten/i.test(String(error.message||'')));}

// Up to two retries: invalid JSON gets a strict format reminder, truncated output a doubled budget and a request
// for compact answers (small models tend to ramble until the output limit).
async function aiJson(session,purpose,prompt,options){
  var opts=Object.assign({},options||{}),suffix='';
  for(var attempt=0;;attempt++){
    try{
      var result=await ai(session,purpose,prompt+suffix,opts);
      return {data:parseJsonLoose(result.text),model:result.model};
    }catch(error){
      if(isAbort(error)||attempt>=2)throw error;
      opts.temperature=0;
      if(isTruncated(error)){
        opts.maxTokens=Math.min(16384,Math.round((opts.maxTokens||session.settings.maxOutputTokens)*2));
        suffix='\n\nWICHTIG: Antworte kompakt (kurze Sätze, keine Wiederholungen, keine Gedankengänge) und ausschließlich mit EINEM vollständigen JSON-Objekt.';
        log(session,'warn',purpose,'Antwort wurde abgeschnitten – neuer Versuch mit '+opts.maxTokens+' Ausgabe-Tokens und kompakter Formatvorgabe.');
      }else if(/JSON/.test(String(error.message||''))){
        suffix='\n\nWICHTIG: Deine vorige Antwort war kein gültiges JSON. Gib ausschließlich EIN vollständiges, syntaktisch gültiges JSON-Objekt aus – ohne Code-Fences, ohne Text davor oder danach.';
        log(session,'warn',purpose,'Antwort war kein gültiges JSON ('+error.message+') – neuer Versuch mit strikter Formatvorgabe.');
      }else throw error;
    }
  }
}

/* ---------- planning pipeline ---------- */

function phaseState(session,id){return session.phases.find(function(item){return item.id===id;});}

async function runPhase(session,id,work){
  checkAbort(session);
  var phase=phaseState(session,id);
  phase.status='active';phase.startedAt=Date.now();phase.detail='';phase.items=[];
  updateProgress(session);
  log(session,'info',phase.title,'Phase gestartet.');
  render();
  try{
    await work(phase);
    phase.status='done';phase.finishedAt=Date.now();
    log(session,'success',phase.title,'Abgeschlossen in '+formatDuration(phase.finishedAt-phase.startedAt)+(phase.detail?' – '+phase.detail:'')+'.');
  }catch(error){
    phase.status=isAbort(error)?'skipped':'error';phase.finishedAt=Date.now();
    phase.detail=error.message;
    throw error;
  }finally{
    updateProgress(session);
    render();
  }
}

async function prepareWorkspace(session,phase){
  var data=await api('POST','/api/dev/workspace',{
    sessionId:session.id,projectId:session.projectId,owner:session.repo.owner,repo:session.repo.repo,
    baseBranch:session.settings.baseBranch,workBranch:session.settings.workBranch
  });
  var actions={cloned:'Repository geklont',reused:'Vorhandene Arbeitskopie wiederverwendet',resumed:'Arbeitskopie aus Arbeits-Branch wiederhergestellt'};
  session.settings.baseBranch=session.settings.baseBranch||data.baseBranch;
  session.analysis.tree=(data.files||[]).map(function(entry){return entry.path;});
  session.analysis.totalFiles=data.totalFiles||0;
  session.analysis.head=data.head;
  log(session,'git','Repository',(actions[data.action]||data.action)+': '+session.repo.owner+'/'+session.repo.repo+' @ '+data.currentBranch+' ('+String(data.head||'').slice(0,7)+'), '+data.totalFiles+' Dateien.');
  if(data.dirty)log(session,'warn','Repository','Die Arbeitskopie enthält nicht committete Änderungen eines früheren Laufs.');
  if(phase){
    phase.detail=(actions[data.action]||data.action)+' · '+data.totalFiles+' Dateien · '+data.currentBranch+'@'+String(data.head||'').slice(0,7);
    phase.items=[{label:'Branch',value:data.currentBranch},{label:'Commit',value:String(data.head||'').slice(0,10)},{label:'Dateien',value:String(data.totalFiles)}];
  }
  return data;
}

async function runPlanning(session){
  if(!session.request.trim()){toast('Bitte zuerst beschreiben, was entwickelt werden soll.',true);return;}
  var project=getProject(session.projectId);
  if(!project){toast('Projekt nicht gefunden.',true);return;}
  session.repo=githubOf(project);
  if(!session.repo){toast('Für die KI-Entwicklung muss am Projekt ein GitHub-Repository hinterlegt sein.',true);return;}
  if(!session.title)session.title=clip(session.request.split('\n')[0],80);
  if(!session.settings.workBranchManual||!session.settings.workBranch)session.settings.workBranch=defaultWorkBranch(session);
  startRunner(session,'planning');
  session.status='planning';
  session.analysis={};
  session.phases=PLANNING_PHASES.map(function(phase){return {id:phase.id,title:phase.title,icon:phase.icon,status:'pending'};});
  ui.stageView='';
  log(session,'info','Planung','Analyse & Planung gestartet für „'+session.title+'“ mit '+providerLabel()+'.');
  syncTask(session);
  publishRun(session,false);
  render();
  try{
    await runPhase(session,'project',async function(phase){
      var context=buildProjectContext(project);
      session.analysis.projectContext=context.text;
      phase.detail=context.taskCount+' offene Aufgaben, '+context.commitCount+' letzte Commits';
      phase.items=[{label:'Projekt',value:projectTitle(project)},{label:'Repository',value:session.repo.owner+'/'+session.repo.repo},{label:'Aufgaben',value:String(context.taskCount)}];
      log(session,'debug','Projektdaten','Projektkontext für die KI',context.text);
    });
    await runPhase(session,'knowledge',async function(phase){
      var documents=await loadKnowledge(session,project);
      if(!documents.length){
        log(session,'warn','Projektwissen','Kein Projektwissen vorhanden – die Planung stützt sich nur auf Code und Projektdaten. Empfehlung: zuerst „Projektwissen KI erzeugen“.');
        phase.detail='Kein Projektwissen vorhanden';
        session.analysis.knowledgeDigest='';
        return;
      }
      var digest=buildKnowledgeDigest(session,documents);
      session.analysis.knowledgeDigest=digest.text;
      session.analysis.knowledgeFiles=digest.stats;
      digest.stats.forEach(function(stat){
        log(session,'file','Projektwissen',stat.name+': '+formatChars(stat.chars)+', '+stat.sections+' Abschnitte → '+formatChars(stat.used)+(stat.truncated?' (verdichtet)':' (vollständig)')+' im Kontext.');
      });
      phase.detail=documents.length+' Wissensdatei(en) · '+formatChars(digest.text.length)+' Kontext';
      phase.items=digest.stats.map(function(stat){return {label:stat.name,value:formatChars(stat.used)+(stat.truncated?' von '+formatChars(stat.chars):'')};});
    });
    await runPhase(session,'workspace',function(phase){return prepareWorkspace(session,phase);});
    await runPhase(session,'analysis',async function(phase){
      var result=await aiJson(session,'Kontextanalyse',buildAnalysisPrompt(session),{maxTokens:3000});
      var data=result.data||{};
      var tree=session.analysis.tree||[];
      session.analysis.understanding=String(data.understanding||'').trim();
      session.analysis.affectedAreas=asList(data.affectedAreas,15);
      session.analysis.searchTerms=asList(data.searchTerms,12);
      session.analysis.openQuestions=asList(data.openQuestions,15);
      session.analysis.risks=asList(data.risks,15);
      session.analysis.newFiles=asList(data.newFiles,15).map(cleanPath);
      var requested=asList(data.relevantFiles,20).map(cleanPath);
      session.analysis.relevantFiles=requested.filter(function(path){return tree.indexOf(path)!==-1;}).slice(0,12);
      var unknown=requested.filter(function(path){return tree.indexOf(path)===-1;});
      if(unknown.length)log(session,'warn','Kontextanalyse','Nicht im Repository gefundene Pfade ignoriert: '+unknown.join(', '));
      log(session,'info','Kontextanalyse','Verständnis: '+session.analysis.understanding);
      log(session,'info','Kontextanalyse','Suchbegriffe: '+(session.analysis.searchTerms.join(', ')||'keine')+' · Relevante Dateien: '+(session.analysis.relevantFiles.join(', ')||'keine'));
      phase.detail=session.analysis.relevantFiles.length+' relevante Dateien, '+session.analysis.searchTerms.length+' Suchbegriffe';
      phase.items=[{label:'Verständnis',value:session.analysis.understanding},{label:'Bereiche',value:session.analysis.affectedAreas.join(', ')||'–'}];
    });
    await runPhase(session,'code',async function(phase){
      var budget=Math.floor((Number(session.settings.contextChars)||60000)*0.55);
      var parts=[],used=0,loaded=[];
      if(session.analysis.relevantFiles.length){
        var perFile=Math.max(2000,Math.floor(budget*0.7/session.analysis.relevantFiles.length));
        var files=await api('POST','/api/dev/files',{sessionId:session.id,paths:session.analysis.relevantFiles,maxChars:perFile});
        (files.files||[]).forEach(function(file){
          if(!file.exists){log(session,'warn','Code',file.path+': '+(file.skipped||'nicht vorhanden'));return;}
          loaded.push(file);used+=file.content.length;
          log(session,'file','Code','Gelesen: '+file.path+' – '+file.lines+' Zeilen, '+formatChars(file.chars)+(file.truncated?' (gekürzt auf '+formatChars(file.content.length)+')':'')+(file.masked?' · Geheimnisse maskiert':''));
        });
        if(loaded.length)parts.push(filesBlock(loaded));
      }
      var snippets=[];
      if(session.analysis.searchTerms.length&&used<budget){
        try{
          var search=await api('POST','/api/dev/search',{sessionId:session.id,terms:session.analysis.searchTerms,maxBytes:Math.max(2000,Math.min(30000,budget-used))});
          snippets=(search.snippets||[]).filter(function(snippet){return !loaded.some(function(file){return file.path===snippet.path;});});
          log(session,'info','Codesuche',search.matchedFiles+' Treffer-Dateien, '+snippets.length+' zusätzliche Ausschnitte: '+snippets.map(function(snippet){return snippet.path;}).join(', '));
          if(snippets.length)parts.push('## Fundstellen der Codesuche\n'+snippetsBlock(snippets));
        }catch(error){log(session,'warn','Codesuche',error.message);}
      }
      session.analysis.codeContext=parts.join('\n\n');
      session.analysis.loadedFiles=loaded.map(function(file){return {path:file.path,lines:file.lines,chars:file.chars,truncated:file.truncated};});
      session.analysis.searchHits=snippets.map(function(snippet){return {path:snippet.path,terms:snippet.terms};});
      phase.detail=loaded.length+' Dateien + '+snippets.length+' Fundstellen · '+formatChars(session.analysis.codeContext.length);
      phase.items=loaded.map(function(file){return {label:file.path,value:file.lines+' Zeilen'+(file.truncated?' (gekürzt)':'')};})
        .concat(snippets.slice(0,8).map(function(snippet){return {label:snippet.path,value:'Fundstelle: '+(snippet.terms||[]).join(', ')};}));
    });
    await runPhase(session,'plan',async function(phase){
      var result=await aiJson(session,'Implementierungsplan',buildPlanPrompt(session),{maxTokens:6000});
      var plan=normalizePlan(result.data);
      if(!plan.steps.length)throw new Error('Die KI hat keine Umsetzungsschritte geliefert.');
      plan.model=result.model;
      session.plan=plan;
      phase.detail=plan.steps.length+' Schritte';
      phase.items=plan.steps.map(function(step,index){return {label:(index+1)+'. '+step.title,value:step.files.join(', ')||'–'};});
    });
    await runPhase(session,'review',async function(phase){
      var tree=session.analysis.tree||[];
      var minutes=0,newFiles=0;
      session.plan.steps.forEach(function(step,index){
        minutes+=step.estimateMinutes;
        var missing=step.files.filter(function(path){return tree.indexOf(path)===-1;});
        newFiles+=missing.length;
        log(session,'info','Plan','Schritt '+(index+1)+': '+step.title+' ['+step.type+'] – '+(step.files.join(', ')||'keine Dateien angegeben')+(missing.length?' · neu: '+missing.join(', '):''));
      });
      if(session.plan.title)session.title=session.plan.title;
      if(!session.settings.workBranchManual)session.settings.workBranch=defaultWorkBranch(session);
      session.plan.revisions.push({at:nowIso(),by:'ki',text:'Plan erstellt ('+session.plan.steps.length+' Schritte)'});
      phase.detail=session.plan.steps.length+' Schritte'+(minutes?' · ca. '+formatDuration(minutes*60000)+' Aufwand':'')+' · '+newFiles+' neue Dateien';
    });
    session.status='planned';
    log(session,'success','Planung','Implementierungsplan bereit: '+session.plan.steps.length+' Schritte. Bitte prüfen, anpassen und speichern.');
    toast('KI-Entwicklung: Plan für „'+session.title+'“ ist bereit.');
  }catch(error){
    session.status='plan-failed';
    if(isAbort(error))log(session,'warn','Planung','Planung wurde gestoppt.');
    else{log(session,'error','Planung','Planung fehlgeschlagen: '+error.message);toast('KI-Planung fehlgeschlagen: '+error.message,true);}
  }finally{
    endRunner(session);
    updateProgress(session);
    syncTask(session);
    scheduleSave(session,true);
    render();
  }
}

/* ---------- plan revision with AI ---------- */

async function revisePlan(session,instruction){
  if(!instruction.trim()){toast('Bitte beschreiben, wie der Plan geändert werden soll.',true);return;}
  startRunner(session,'ai');
  log(session,'info','Plan überarbeiten','Anweisung: '+instruction);
  render();
  try{
    var result=await aiJson(session,'Plan überarbeiten',buildRevisePlanPrompt(session,instruction),{maxTokens:6000});
    var revised=normalizePlan(result.data);
    if(!revised.steps.length)throw new Error('Die KI hat keine Schritte geliefert.');
    var kept=session.plan.steps.filter(function(step){return step.status==='done'||step.status==='skipped';});
    var before=session.plan.steps.length;
    session.plan.title=revised.title||session.plan.title;
    session.plan.summary=revised.summary||session.plan.summary;
    ['goals','assumptions','risks'].forEach(function(key){if(revised[key].length)session.plan[key]=revised[key];});
    session.plan.steps=kept.concat(revised.steps);
    session.plan.revisions.push({at:nowIso(),by:'ki',text:instruction});
    log(session,'success','Plan überarbeiten','Plan aktualisiert: '+before+' → '+session.plan.steps.length+' Schritte.');
  }catch(error){
    if(!isAbort(error)){log(session,'error','Plan überarbeiten',error.message);toast('Überarbeitung fehlgeschlagen: '+error.message,true);}
  }finally{
    endRunner(session);syncTask(session);scheduleSave(session,true);render();
  }
}

async function reviseStep(session,stepId,instruction){
  var step=session.plan.steps.find(function(item){return item.id===stepId;});
  if(!step||!instruction.trim()){toast('Bitte eine Anweisung für den Schritt eingeben.',true);return;}
  startRunner(session,'ai');
  log(session,'info','Schritt überarbeiten','„'+step.title+'“: '+instruction);
  render();
  try{
    var result=await aiJson(session,'Schritt überarbeiten',buildReviseStepPrompt(session,step,instruction),{maxTokens:2500});
    var revised=normalizeStep(result.data,session.plan.steps.indexOf(step));
    ['title','type','description','files','acceptance','commitMessage','estimateMinutes'].forEach(function(key){step[key]=revised[key];});
    session.plan.revisions.push({at:nowIso(),by:'ki',text:'Schritt „'+step.title+'“: '+instruction});
    log(session,'success','Schritt überarbeiten','Schritt „'+step.title+'“ aktualisiert.');
  }catch(error){
    if(!isAbort(error)){log(session,'error','Schritt überarbeiten',error.message);toast('Überarbeitung fehlgeschlagen: '+error.message,true);}
  }finally{
    endRunner(session);syncTask(session);scheduleSave(session,true);render();
  }
}

/* ---------- execution ---------- */

function stepPhase(step,id){return (step.phases||[]).find(function(item){return item.id===id;});}

function setStepPhase(session,step,id,status,detail){
  var phase=stepPhase(step,id);
  if(!phase)return;
  if(status==='active')phase.startedAt=Date.now();
  if(status==='done'||status==='error'||status==='skipped')phase.finishedAt=Date.now();
  phase.status=status;
  if(detail!==undefined)phase.detail=detail;
  updateProgress(session);
  render();
}

function checksActive(session){
  return !!(session.settings.checkCommand.trim()&&capabilities&&capabilities.checksEnabled);
}

function stepSearchTerms(step){
  var terms=[];
  function add(term){
    term=String(term||'').trim();
    if(term.length>=4&&term.length<=60&&terms.indexOf(term)===-1)terms.push(term);
  }
  (String(step.description+' '+step.title).match(/`([^`]{3,60})`/g)||[]).forEach(function(match){add(match.replace(/`/g,''));});
  (String(step.description).match(/\b[A-Za-z_$][A-Za-z0-9_$]*(?:[A-Z_][A-Za-z0-9_$]*)+\b/g)||[]).forEach(add);
  step.files.forEach(function(path){add(path.split('/').pop().replace(/\.[^.]+$/,''));});
  return terms.slice(0,8);
}

async function loadStepContext(session,step,extraPaths){
  var budget=Number(session.settings.contextChars)||60000;
  var filesBudget=Math.max(6000,budget-Math.min(6000,Number(session.settings.knowledgeChars)||6000)-8000);
  var paths=[];
  step.files.concat(extraPaths||[]).forEach(function(path){if(path&&paths.indexOf(path)===-1)paths.push(path);});
  var loaded=[],missing=[],used=0,snippets=[];
  if(paths.length){
    var perFile=Math.max(3000,Math.min(60000,Math.floor(filesBudget*0.85/paths.length)));
    var data=await api('POST','/api/dev/files',{sessionId:session.id,paths:paths.slice(0,30),maxChars:perFile});
    (data.files||[]).forEach(function(file){
      if(file.exists){loaded.push(file);used+=file.content.length;}
      else if(file.skipped)log(session,'warn','Kontext',file.path+': '+file.skipped);
      else missing.push(file.path);
    });
  }
  var terms=stepSearchTerms(step);
  if(terms.length&&used<filesBudget*0.8){
    try{
      var search=await api('POST','/api/dev/search',{sessionId:session.id,terms:terms,maxBytes:Math.max(1500,Math.min(15000,filesBudget-used))});
      snippets=(search.snippets||[]).filter(function(snippet){return !loaded.some(function(file){return file.path===snippet.path;});}).slice(0,6);
    }catch(error){log(session,'debug','Kontext','Codesuche übersprungen: '+error.message);}
  }
  var context={files:loaded,missing:missing,filesText:filesBlock(loaded),snippetsText:snippetsBlock(snippets),snippets:snippets};
  loaded.forEach(function(file){
    log(session,'file','Kontext',file.path+': '+file.lines+' Zeilen'+(file.truncated?' (gekürzt auf '+formatChars(file.content.length)+')':'')+(file.masked?' · Geheimnisse maskiert':''));
  });
  if(missing.length)log(session,'info','Kontext','Neu anzulegende Dateien: '+missing.join(', '));
  if(snippets.length)log(session,'info','Kontext','Fundstellen ('+terms.join(', ')+'): '+snippets.map(function(snippet){return snippet.path+':'+snippet.startLine;}).join(', '));
  return context;
}

function editLineCount(edit){
  var text=edit.op==='write'?edit.content:edit.op==='replace'?edit.replace:'';
  return text?text.split('\n').length:0;
}

function buildCommitMessage(session,step,index,total){
  var body=String(step.summary||step.description||'').replace(/\s+/g,' ').trim();
  var wrapped=[],line='';
  body.slice(0,700).split(' ').forEach(function(word){
    if((line+' '+word).trim().length>72){wrapped.push(line.trim());line=word;}else line+=' '+word;
  });
  if(line.trim())wrapped.push(line.trim());
  return step.commitMessage+'\n\n'+(wrapped.length?wrapped.join('\n')+'\n\n':'')
    +'KI-Entwicklung: '+session.title+' (Schritt '+(index+1)+'/'+total+')\nDashboard-Sitzung: '+session.id;
}

async function executeStep(session,step){
  var steps=session.plan.steps,index=steps.indexOf(step),label='Schritt '+(index+1)+'/'+steps.length;
  var runner=runners[session.id];
  step.status='running';step.startedAt=Date.now();step.finishedAt=null;step.lastError='';step.attempts=(step.attempts||0)+1;
  step.phases=STEP_PHASES.map(function(phase){return {id:phase.id,title:phase.title,status:'pending'};});
  if(!checksActive(session))stepPhase(step,'check').status='skipped';
  if(!session.settings.autoPush)stepPhase(step,'push').status='skipped';
  session.execution.currentStepId=step.id;
  ui.expandedSteps[step.id]=true;
  log(session,'info',label,'Start: „'+step.title+'“ ('+step.type+', Versuch '+step.attempts+').');
  render();
  try{
    setStepPhase(session,step,'context','active');
    var context=await loadStepContext(session,step);
    setStepPhase(session,step,'context','done',context.files.length+' Dateien, '+context.snippets.length+' Fundstellen');
    var attempt=0,maxRepair=Math.max(0,Number(session.settings.maxRepairAttempts)||0),problem='',output='';
    for(;;){
      checkAbort(session);
      setStepPhase(session,step,'generate','active',attempt?'Korrekturversuch '+attempt+'/'+maxRepair:'Code wird generiert …');
      var prompt=attempt?buildRepairPrompt(session,step,context,problem,output):buildStepPrompt(session,step,context);
      var response;
      try{
        response=await ai(session,label+(attempt?' · Korrektur '+attempt:''),prompt,{maxTokens:session.settings.maxOutputTokens});
      }catch(aiError){
        if(!isTruncated(aiError)||attempt>=maxRepair)throw aiError;
        problem='Deine vorige Antwort wurde wegen des Ausgabelimits abgeschnitten. Gib nur die nötigen SEARCH/REPLACE-Blöcke mit minimalem Kontext aus, ohne Erklärungen.';
        setStepPhase(session,step,'generate','error','Antwort abgeschnitten');
        attempt++;
        log(session,'warn',label,'KI-Antwort abgeschnitten – Korrekturversuch '+attempt+'/'+maxRepair+' mit kompakter Ausgabe.');
        continue;
      }
      output=response.text;
      step.output=clip(output,30000);
      var parsed=parseEditBlocks(output);
      parsed.warnings.forEach(function(warning){log(session,'warn',label,warning);});
      if(!parsed.edits.length){
        if(parsed.noChanges){
          step.status='skipped';step.summary='Keine Änderungen nötig'+(parsed.noChangesReason?': '+parsed.noChangesReason:'.');
          step.phases.forEach(function(phase){if(phase.status==='pending'||phase.status==='active')phase.status='skipped';});
          step.finishedAt=Date.now();
          log(session,'warn',label,'Die KI sieht für diesen Schritt keine Änderungen vor: '+(parsed.noChangesReason||'ohne Begründung')+'.');
          return;
        }
        problem='Deine Antwort enthielt keine Änderungen im geforderten Format (DATEI/SEARCH/REPLACE bzw. NEUE DATEI/CONTENT).';
        setStepPhase(session,step,'generate','error','Kein verwertbares Format');
        if(attempt>=maxRepair)throw new Error('Die KI-Antwort enthielt keine anwendbaren Änderungen.');
        attempt++;log(session,'warn',label,problem+' Neuer Versuch.');
        continue;
      }
      step.summary=parsed.summary||step.summary||'';
      step.edits=parsed.edits.map(function(edit){return {op:edit.op,path:edit.path,lines:editLineCount(edit)};});
      var touched=[];
      parsed.edits.forEach(function(edit){if(touched.indexOf(edit.path)===-1)touched.push(edit.path);});
      log(session,'ai',label,'KI-Ergebnis: '+(step.summary||'ohne Zusammenfassung')+' – '+parsed.edits.length+' Änderungsblöcke in '+touched.length+' Dateien.');
      parsed.edits.forEach(function(edit){
        var verb={replace:'Ersetzen',write:'Schreiben',delete:'Löschen'}[edit.op]||edit.op;
        log(session,'file',label,verb+': '+edit.path+(edit.op!=='delete'?' ('+editLineCount(edit)+' Zeilen)':''),edit.op==='replace'?'SEARCH:\n'+edit.search+'\n\nREPLACE:\n'+edit.replace:edit.content);
      });
      setStepPhase(session,step,'generate','done',parsed.edits.length+' Änderungen in '+touched.length+' Dateien');
      setStepPhase(session,step,'apply','active','Änderungen werden geprüft und geschrieben …');
      // Whole-file rewrites are only allowed for files the AI saw completely and unmasked.
      parsed.edits.forEach(function(edit){
        if(edit.op!=='write')return;
        var seen=context.files.find(function(file){return file.path===edit.path;});
        if(seen&&!seen.truncated&&!seen.masked)edit.overwrite=true;
      });
      var result=await api('POST','/api/dev/apply',{sessionId:session.id,edits:parsed.edits},{allowFail:true});
      if(!result.ok){
        var failures=(result.results||[]).filter(function(item){return !item.ok;});
        failures.forEach(function(item){log(session,'error',label,'Nicht anwendbar: '+item.op+' '+item.path+' – '+item.error);});
        problem='Folgende Änderungen konnten nicht angewendet werden (es wurde nichts geschrieben):\n'+failures.map(function(item){return '- '+item.op+' '+item.path+': '+item.error;}).join('\n');
        setStepPhase(session,step,'apply','error',failures.length+' Änderung(en) nicht anwendbar');
        if(attempt>=maxRepair)throw new Error('Änderungen nicht anwendbar: '+failures.map(function(item){return item.path+' ('+item.error+')';}).join('; '));
        attempt++;
        log(session,'warn',label,'Korrekturversuch '+attempt+'/'+maxRepair+': aktuelle Dateiinhalte werden erneut geladen.');
        context=await loadStepContext(session,step,failures.map(function(item){return item.path;}).filter(Boolean));
        continue;
      }
      if(!(result.files||[]).length){
        step.status='skipped';step.finishedAt=Date.now();
        step.summary='Keine effektiven Änderungen – der Stand entspricht bereits dem Ziel dieses Schritts.';
        step.phases.forEach(function(phase){if(phase.status==='pending'||phase.status==='active')phase.status='skipped';});
        log(session,'warn',label,'Die Änderungen der KI ergeben keinen Unterschied zum aktuellen Stand – Schritt wird ohne Commit abgeschlossen.');
        return;
      }
      step.diff={files:result.files||[],added:result.added||0,removed:result.removed||0,patch:clip(result.patch,80000),patchTruncated:!!result.patchTruncated};
      log(session,'git',label,'Änderungen angewendet: +'+step.diff.added+' / −'+step.diff.removed+' Zeilen in '+step.diff.files.length+' Dateien ('+step.diff.files.map(function(file){return file.path;}).join(', ')+').',result.patch);
      setStepPhase(session,step,'apply','done','+'+step.diff.added+' / −'+step.diff.removed+' in '+step.diff.files.length+' Dateien');
      if(checksActive(session)){
        setStepPhase(session,step,'check','active',session.settings.checkCommand);
        log(session,'info',label,'Prüfbefehl läuft: '+session.settings.checkCommand);
        var check=await api('POST','/api/dev/check',{sessionId:session.id,command:session.settings.checkCommand});
        log(session,check.passed?'success':'error',label,'Prüfbefehl '+(check.passed?'bestanden':'fehlgeschlagen')+' (Exit '+check.exitCode+(check.timedOut?', Zeitlimit':'')+', '+formatDuration(check.durationMs)+').',check.output);
        if(!check.passed){
          setStepPhase(session,step,'check','error','Exit '+check.exitCode);
          problem='Der Prüfbefehl `'+session.settings.checkCommand+'` ist nach deinen Änderungen fehlgeschlagen (Exit-Code '+check.exitCode+'). Ausgabe:\n'+clip(check.output,5000);
          await api('POST','/api/dev/revert',{sessionId:session.id});
          log(session,'git',label,'Änderungen zurückgesetzt, um sie korrigiert neu anzuwenden.');
          if(attempt>=maxRepair)throw new Error('Prüfbefehl fehlgeschlagen (Exit '+check.exitCode+').');
          attempt++;
          continue;
        }
        setStepPhase(session,step,'check','done','bestanden ('+formatDuration(check.durationMs)+')');
      }
      break;
    }
    setStepPhase(session,step,'commit','active');
    var user=currentUser();
    var commit=await api('POST','/api/dev/commit',{sessionId:session.id,message:buildCommitMessage(session,step,index,steps.length),authorName:user&&user.name||''});
    step.commit={sha:commit.sha,url:commitUrl(session,commit.sha),pushed:false,files:commit.files||[]};
    session.execution.commits.push({sha:commit.sha,stepId:step.id,title:step.commitMessage,at:nowIso()});
    log(session,'git',label,'Commit '+commit.sha.slice(0,7)+' auf '+commit.branch+': '+step.commitMessage);
    setStepPhase(session,step,'commit','done',commit.sha.slice(0,7));
    step.status='done';step.finishedAt=Date.now();
    if(session.settings.autoPush){
      setStepPhase(session,step,'push','active','origin/'+session.settings.workBranch);
      try{
        await api('POST','/api/dev/push',{sessionId:session.id});
        step.commit.pushed=true;
        session.execution.pushPending=false;
        log(session,'git',label,'Gepusht nach origin/'+session.settings.workBranch+'.');
        setStepPhase(session,step,'push','done','origin/'+session.settings.workBranch);
      }catch(error){
        session.execution.pushPending=true;
        setStepPhase(session,step,'push','error',error.message);
        log(session,'error',label,'Push fehlgeschlagen: '+error.message+' – Der Commit bleibt erhalten; die Umsetzung wird pausiert.');
        if(runner)runner.pauseRequested=true;
      }
    }
    log(session,'success',label,'Abgeschlossen in '+formatDuration(step.finishedAt-step.startedAt)+'.');
  }catch(error){
    step.finishedAt=Date.now();
    (step.phases||[]).forEach(function(phase){if(phase.status==='active')phase.status=isAbort(error)?'skipped':'error';});
    if(step.status!=='done'){
      try{
        await api('POST','/api/dev/revert',{sessionId:session.id});
        log(session,'git',label,'Nicht committete Änderungen verworfen – der Branch bleibt auf dem letzten erfolgreichen Schritt.');
      }catch(revertError){log(session,'error',label,'Zurücksetzen fehlgeschlagen: '+revertError.message);}
    }
    if(isAbort(error)){step.status='pending';step.lastError='Gestoppt';throw error;}
    step.status='failed';step.lastError=error.message;
    log(session,'error',label,'Fehlgeschlagen: '+error.message);
  }finally{
    session.execution.currentStepId='';
    updateProgress(session);
    syncTask(session);
    scheduleSave(session,true);
    render();
  }
}

function buildReport(session){
  var plan=session.plan,exec=session.execution||{};
  var lines=['# KI-Entwicklung: '+(plan.title||session.title),'',
    '- Projekt: '+session.projectTitle,
    '- Repository: '+session.repo.owner+'/'+session.repo.repo,
    '- Branch: `'+session.settings.workBranch+'` (Basis: `'+session.settings.baseBranch+'`)',
    '- Gestartet: '+(exec.startedAt||session.createdAt),
    '- KI-Schnittstelle: '+providerLabel()+(plan.model?' · Modell '+plan.model:''),
    session.createdBy?'- Beauftragt von: '+session.createdBy:'',
    '','## Auftrag','',session.request,'',
    '## Analyse','',session.analysis.understanding||'–',''];
  if(plan.summary)lines.push('## Vorgehen','',plan.summary,'');
  [['Ziele','goals'],['Annahmen','assumptions'],['Risiken','risks']].forEach(function(pair){
    if(plan[pair[1]].length)lines.push('## '+pair[0],'',plan[pair[1]].map(function(item){return '- '+item;}).join('\n'),'');
  });
  lines.push('## Umsetzungsschritte','','| # | Schritt | Typ | Status | Commit |','|---|---|---|---|---|');
  plan.steps.forEach(function(step,index){
    lines.push('| '+(index+1)+' | '+step.title.replace(/\|/g,'/')+' | '+step.type+' | '+({done:'erledigt',skipped:'übersprungen',failed:'fehlgeschlagen'}[step.status]||'offen')+' | '+(step.commit?'`'+step.commit.sha.slice(0,7)+'`':'–')+' |');
  });
  lines.push('');
  plan.steps.forEach(function(step,index){
    lines.push('### '+(index+1)+'. '+step.title,'',step.description,'');
    if(step.summary)lines.push('**Ergebnis:** '+step.summary,'');
    if(step.acceptance.length)lines.push('**Akzeptanzkriterien:**','',step.acceptance.map(function(item){return '- '+item;}).join('\n'),'');
    if(step.diff&&step.diff.files.length)lines.push('**Geänderte Dateien:** '+step.diff.files.map(function(file){return '`'+file.path+'` (+'+file.added+'/−'+file.removed+')';}).join(', '),'');
  });
  if(session.notes.trim())lines.push('## Erkenntnisse & Notizen','',session.notes.trim(),'');
  return lines.filter(function(line){return line!==null;}).join('\n').replace(/\n{3,}/g,'\n\n')+'\n';
}

function buildPullRequestBody(session){
  var plan=session.plan;
  return [
    '## '+(plan.title||session.title),'',plan.summary||session.request,'',
    '### Umgesetzte Schritte',
    plan.steps.map(function(step){return '- ['+(step.status==='done'?'x':' ')+'] '+step.title+(step.commit?' ('+step.commit.sha.slice(0,7)+')':'')+(step.status==='skipped'?' – übersprungen':'');}).join('\n'),
    '',
    plan.goals.length?'### Ziele\n'+plan.goals.map(function(item){return '- '+item;}).join('\n')+'\n':'',
    plan.risks.length?'### Risiken\n'+plan.risks.map(function(item){return '- '+item;}).join('\n')+'\n':'',
    session.notes.trim()?'### Erkenntnisse\n'+session.notes.trim()+'\n':'',
    '_Erstellt mit der KI-Entwicklung des Projekt-Dashboards (Sitzung '+session.id+')._'
  ].filter(Boolean).join('\n');
}

async function finalize(session){
  var exec=session.execution;
  var token=githubToken();
  if(session.settings.docsCommit&&!exec.docsCommit){
    var path='docs/ki-entwicklung/'+new Date().toISOString().slice(0,10)+'-'+slugify(session.plan.title||session.title)+'.md';
    log(session,'info','Abschluss','Entwicklungsprotokoll wird geschrieben: '+path);
    var applied=await api('POST','/api/dev/apply',{sessionId:session.id,edits:[{op:'write',path:path,content:buildReport(session)}]},{allowFail:true});
    if(!applied.ok)throw new Error('Protokolldatei konnte nicht geschrieben werden: '+((applied.results||[])[0]||{}).error);
    var user=currentUser();
    var commit=await api('POST','/api/dev/commit',{sessionId:session.id,message:'docs: add AI development report "'+clip(session.plan.title||session.title,60)+'"\n\nDashboard-Sitzung: '+session.id,authorName:user&&user.name||''});
    exec.docsCommit={sha:commit.sha,path:path,url:commitUrl(session,commit.sha)};
    exec.commits.push({sha:commit.sha,stepId:'',title:'docs: Entwicklungsprotokoll',at:nowIso()});
    exec.pushPending=true;
    log(session,'git','Abschluss','Commit '+commit.sha.slice(0,7)+': Entwicklungsprotokoll '+path);
  }
  if(exec.pushPending||!session.settings.autoPush){
    if(token){
      await api('POST','/api/dev/push',{sessionId:session.id});
      exec.pushPending=false;
      session.plan.steps.forEach(function(step){if(step.commit)step.commit.pushed=true;});
      log(session,'git','Abschluss','Alle Commits nach origin/'+session.settings.workBranch+' gepusht.');
    }else{
      log(session,'warn','Abschluss','Kein GitHub Token – die Commits liegen nur in der Arbeitskopie auf dem Server.');
    }
  }
  if(session.settings.createPullRequest&&!(exec.pullRequest&&exec.pullRequest.url)){
    if(!token)log(session,'warn','Abschluss','Pull Request übersprungen: kein GitHub Token.');
    else{
      try{await requestPullRequest(session);}
      catch(error){
        log(session,'error','Abschluss','Pull Request konnte nicht erstellt werden: '+error.message+' – alle Commits sind gepusht; der Pull Request kann im Abschluss erneut angelegt werden.');
      }
    }
  }
  if(!session.knowledgeReview||session.knowledgeReview.status==='error'||session.knowledgeReview.status==='running')await reviewKnowledge(session);
  exec.finishedAt=nowIso();
}

// A failing pull request never fails the development: the commits are already on the work branch.
async function requestPullRequest(session){
  var exec=session.execution;
  try{
    var pr=await api('POST','/api/dev/pull-request',{sessionId:session.id,title:session.plan.title||session.title,body:buildPullRequestBody(session)});
    exec.pullRequest={url:pr.url,number:pr.number,created:pr.created};
    exec.pullRequestError='';
    log(session,'success','Abschluss',(pr.created?'Pull Request erstellt':'Bestehender Pull Request')+': #'+pr.number+' '+pr.url);
    return pr;
  }catch(error){
    exec.pullRequestError=error.message;
    throw error;
  }
}

async function retryPullRequest(session){
  if(isRunning(session))return;
  startRunner(session,'ai');
  render();
  try{
    await requestPullRequest(session);
    toast('Pull Request #'+session.execution.pullRequest.number+' angelegt.');
  }catch(error){
    log(session,'error','Abschluss','Pull Request fehlgeschlagen: '+error.message);
    toast('Pull Request fehlgeschlagen: '+error.message,true);
  }finally{
    endRunner(session);syncTask(session);scheduleSave(session,true);render();
  }
}

async function runExecution(session){
  if(!session.plan||!session.plan.steps.length){toast('Es gibt keinen Plan zum Umsetzen.',true);return;}
  if(isRunning(session))return;
  var token=githubToken();
  if(!token&&(session.settings.autoPush||session.settings.createPullRequest)){
    toast('Für Push und Pull Request wird ein GitHub Token benötigt (Projekt, Mitarbeiterprofil oder zentraler Token). Alternativ Push und Pull Request in den Einstellungen deaktivieren.',true);
    return;
  }
  if(!session.settings.workBranch||session.settings.workBranch===session.settings.baseBranch){
    toast('Bitte einen eigenen Arbeits-Branch angeben (nicht den Basis-Branch).',true);return;
  }
  await loadCapabilities();
  startRunner(session,'execution');
  var resumed=!!session.execution;
  session.status='executing';
  session.execution=Object.assign({startedAt:nowIso(),commits:[],pushPending:false},session.execution||{});
  ui.stageView='';
  var open=session.plan.steps.filter(function(step){return step.status!=='done'&&step.status!=='skipped';}).length;
  log(session,'info','Umsetzung',(resumed?'Umsetzung fortgesetzt':'Umsetzung gestartet')+': '+open+' offene Schritte auf Branch '+session.settings.workBranch+(checksActive(session)?' · Prüfbefehl: '+session.settings.checkCommand:'')+'.');
  if(session.settings.checkCommand.trim()&&!checksActive(session))log(session,'warn','Umsetzung','Prüfbefehle sind auf dem Server deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1) – Schritte werden ohne Prüfung committet.');
  syncTask(session);
  publishRun(session,false);
  render();
  try{
    var data=await prepareWorkspace(session,null);
    if(data.dirty){
      await api('POST','/api/dev/revert',{sessionId:session.id});
      log(session,'warn','Repository','Unvollständige Änderungen eines unterbrochenen Laufs wurden verworfen.');
    }
    var branch=await api('POST','/api/dev/branch',{sessionId:session.id,workBranch:session.settings.workBranch});
    log(session,'git','Repository',(branch.created?'Arbeits-Branch angelegt: ':'Arbeits-Branch aktiv: ')+session.settings.workBranch+' (Basis '+session.settings.baseBranch+', '+String(branch.head||'').slice(0,7)+').');
    var steps=session.plan.steps;
    for(var index=0;index<steps.length;index++){
      var step=steps[index];
      if(step.status==='done'||step.status==='skipped')continue;
      if(runners[session.id].pauseRequested)break;
      await executeStep(session,step);
      if(step.status==='failed')break;
    }
    var remaining=steps.filter(function(step){return step.status!=='done'&&step.status!=='skipped';});
    if(!remaining.length&&!runners[session.id].pauseRequested){
      await finalize(session);
      session.status='completed';
      log(session,'success','Umsetzung','Entwicklung abgeschlossen: '+session.execution.commits.length+' Commits auf '+session.settings.workBranch+'.');
      toast('KI-Entwicklung „'+session.title+'“ abgeschlossen.'+(session.knowledgeReview&&session.knowledgeReview.status==='pending'?' Bitte die Vorschläge zum Projektwissen im Abschluss prüfen.':''));
    }else if(steps.some(function(step){return step.status==='failed';})){
      session.status='failed';
      toast('KI-Entwicklung: Ein Schritt ist fehlgeschlagen – bitte prüfen.',true);
    }else{
      session.status='paused';
      log(session,'warn','Umsetzung','Umsetzung pausiert. '+remaining.length+' Schritte offen.');
    }
  }catch(error){
    if(isAbort(error)){session.status='paused';log(session,'warn','Umsetzung','Umsetzung gestoppt.');}
    else{session.status='failed';log(session,'error','Umsetzung','Umsetzung abgebrochen: '+error.message);toast('KI-Entwicklung: '+error.message,true);}
  }finally{
    endRunner(session);
    updateProgress(session);
    syncTask(session);
    scheduleSave(session,true);
    render();
  }
}

/* ---------- knowledge review (Abschluss) ---------- */

// After the implementation the AI compares the changes with the project knowledge and proposes edits per document
// and section. The user accepts, rejects or edits each proposal; accepted ones are saved through the versioned
// knowledge paths (raw file endpoint and InfoHub documents).
var KNOWLEDGE_ACTIONS={add:'Ergänzen',update:'Aktualisieren',remove:'Entfernen',mention:'Erwähnen'};
var RAW_DOC_KEY='raw';

function knowledgeDocKey(doc){return doc.kind==='raw'?RAW_DOC_KEY:'doc:'+doc.documentId;}

function changeSummaryForKnowledge(session){
  var plan=session.plan,budget=Math.max(4000,Math.floor((Number(session.settings.contextChars)||60000)*0.35));
  var lines=['Auftrag: '+session.request,'Plan: '+(plan.title||session.title)+' – '+plan.summary];
  plan.steps.forEach(function(step,index){
    if(step.status!=='done')return;
    lines.push('Schritt '+(index+1)+': '+step.title+(step.summary?' → '+step.summary:'')
      +(step.diff?' | Dateien: '+step.diff.files.map(function(file){return file.path+' (+'+file.added+'/−'+file.removed+')';}).join(', '):'')
      +(step.commit?' | Commit '+step.commit.sha.slice(0,7):''));
  });
  var text=lines.join('\n'),patches=[];
  plan.steps.forEach(function(step){if(step.status==='done'&&step.diff&&step.diff.patch)patches.push(step.diff.patch);});
  var remaining=budget-text.length;
  if(remaining>1000&&patches.length)text+='\n\nDiffs (gekürzt):\n'+clip(patches.join('\n'),remaining);
  return text;
}

function buildKnowledgeReviewPrompt(session,documents){
  var budget=Math.max(3000,Number(session.settings.knowledgeChars)||14000);
  var per=Math.floor(budget/Math.max(1,documents.length));
  var docs=documents.map(function(doc){
    var digest=digestDocument(doc.text,per);
    return '### Dokument: '+doc.name+'\nAbschnitte: '+(splitSections(doc.text).map(function(section){return section.heading;}).filter(Boolean).join(' | ')||'keine')+'\n'+digest.text;
  }).join('\n\n');
  return [
    'Du pflegst das Projektwissen eines Software-Projekts. Eine KI-Entwicklung wurde gerade abgeschlossen.',
    'Prüfe, welche Fakten durch die Änderungen im Projektwissen ergänzt, aktualisiert, entfernt oder erwähnt werden müssen',
    '(z. B. neue Funktionen, Dateien, Module, Endpunkte, Datenfelder, Konfiguration, Abhängigkeiten, Tests, Befehle, geänderte Abläufe).',
    '','## Umgesetzte Entwicklung (Repository '+session.repo.owner+'/'+session.repo.repo+', Branch '+session.settings.workBranch+')',changeSummaryForKnowledge(session),
    '','## Aktuelles Projektwissen',docs||'Es gibt noch kein Projektwissen. Schlage dann Ergänzungen für das Dokument "'+(documents[0]?documents[0].name:'Projektwissen (Rohdatei)')+'" vor.',
    '','## Aufgabe',
    'Antworte ausschließlich mit genau einem JSON-Objekt:',
    '{"summary":"1-2 Sätze, was sich am Wissensstand ändert","proposals":[{"document":"exakter Dokumentname aus der Liste","section":"exakte vorhandene Überschrift oder neue Überschrift","action":"add|update|remove|mention","current":"nur bei update/remove: wörtlich zitierter vorhandener Text (eine bis wenige Zeilen)","proposed":"neuer Markdown-Text (bei remove leer)","reason":"kurze Begründung mit Bezug auf Datei/Commit"}]}',
    'Regeln:',
    '- Nur Fakten, die durch die Änderungen belegt sind; nichts erfinden.',
    '- Höchstens 12 Vorschläge, jeder kurz und konkret; Stil und Struktur der Dokumente beibehalten (Stichpunkte, Pfade in Backticks).',
    '- update/remove nur, wenn eine vorhandene Aussage durch die Änderungen falsch oder überholt ist; "current" muss exakt aus dem Dokument stammen.',
    '- mention für kurze Hinweise oder Querverweise (z. B. auf das Entwicklungsprotokoll docs/ki-entwicklung/).',
    '- Wenn nichts zu ändern ist: "proposals": [].'
  ].join('\n');
}

function resolveKnowledgeDocument(documents,name){
  var wanted=String(name||'').trim().toLowerCase();
  return documents.find(function(doc){return doc.name.toLowerCase()===wanted;})
    ||documents.find(function(doc){return wanted&&(doc.name.toLowerCase().indexOf(wanted)!==-1||wanted.indexOf(doc.name.toLowerCase().replace(/\.md$/,''))!==-1);})
    ||documents.find(function(doc){return doc.kind==='raw';})||documents[0]||null;
}

function normalizeFactLine(line){
  return String(line||'').replace(/^\s*(?:[-*+]|\d+[.)])\s+/,'').replace(/[`*_]/g,'').replace(/[\s.;:,]+$/,'').replace(/\s+/g,' ').trim().toLowerCase();
}

// Models often quote existing lines without bullet, backticks or final punctuation. Maps such a quote to the exact
// line(s) of the document so updates replace the stale statement instead of adding a second one.
function resolveCurrentText(text,current){
  if(!current||text.indexOf(current)!==-1)return current;
  var wanted=current.split('\n').map(normalizeFactLine).filter(Boolean);
  if(!wanted.length)return '';
  var lines=String(text).split('\n');
  for(var start=0;start<lines.length;start++){
    var picked=[],index=start,position=0;
    while(index<lines.length&&position<wanted.length){
      var normalized=normalizeFactLine(lines[index]);
      if(!normalized&&picked.length){picked.push(lines[index]);index++;continue;}
      if(normalized!==wanted[position])break;
      picked.push(lines[index]);index++;position++;
    }
    if(position===wanted.length)return picked.join('\n').replace(/\n+$/,'');
  }
  return '';
}

function normalizeKnowledgeProposals(raw,documents){
  return (Array.isArray(raw&&raw.proposals)?raw.proposals:[]).slice(0,12).map(function(item,index){
    item=item&&typeof item==='object'?item:{};
    var action=KNOWLEDGE_ACTIONS[item.action]?item.action:'add';
    var doc=resolveKnowledgeDocument(documents,item.document);
    var current=String(item.current||'').trim(),proposed=String(item.proposed||'').trim();
    var proposal={
      id:'kp-'+index+'-'+Math.random().toString(36).slice(2,8),action:action,
      docKey:doc?knowledgeDocKey(doc):RAW_DOC_KEY,docName:doc?doc.name:'Projektwissen (Rohdatei)',
      section:String(item.section||'Weiterentwicklungen').replace(/^#+\s*/,'').trim().slice(0,160)||'Weiterentwicklungen',
      current:current.slice(0,4000),proposed:proposed.slice(0,6000),original:proposed.slice(0,6000),
      reason:String(item.reason||'').trim().slice(0,600),decision:'pending'
    };
    var resolved=doc&&current?resolveCurrentText(doc.text,current):'';
    if(resolved){
      proposal.current=resolved;
      var bullet=resolved.match(/^(\s*(?:[-*+]|\d+[.)])\s+)/);
      if(bullet&&proposal.proposed&&!/^\s*(?:[-*+]|\d+[.)])\s+/.test(proposal.proposed)&&proposal.proposed.indexOf('\n')===-1){
        proposal.proposed=proposal.original=bullet[1]+proposal.proposed;
      }
    }
    // A quoted, existing line means the model wants to replace it, whatever action it named.
    if(resolved&&(action==='add'||action==='mention'))proposal.action='update';
    if(!resolved&&current&&(action==='add'||action==='mention'))proposal.current='';
    proposal.currentFound=!proposal.current||!!resolved;
    return proposal;
  }).filter(function(proposal){return proposal.action==='remove'?proposal.current&&proposal.currentFound:!!proposal.proposed;});
}

// Inserts text at the end of a section (heading matched case-insensitively), or appends a new "## section".
function insertIntoSection(text,section,addition){
  var lines=String(text||'').replace(/\r\n/g,'\n').split('\n');
  var wanted=section.trim().toLowerCase(),start=-1,level=0;
  for(var index=0;index<lines.length;index++){
    var match=lines[index].match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if(match&&match[2].trim().toLowerCase()===wanted){start=index;level=match[1].length;break;}
  }
  if(start===-1)return String(text||'').replace(/\s*$/,'')+'\n\n## '+section+'\n\n'+addition+'\n';
  var end=lines.length;
  for(var next=start+1;next<lines.length;next++){
    var heading=lines[next].match(/^(#{1,6})\s/);
    if(heading&&heading[1].length<=level){end=next;break;}
  }
  var insertAt=end;
  while(insertAt>start+1&&!lines[insertAt-1].trim())insertAt--;
  lines.splice(insertAt,0,addition);
  if(insertAt+1<lines.length&&lines[insertAt+1].trim())lines.splice(insertAt+1,0,'');
  return lines.join('\n');
}

function applyKnowledgeProposal(text,proposal){
  var current=proposal.current,proposed=String(proposal.proposed||'').trim();
  if((proposal.action==='update'||proposal.action==='remove')&&current&&text.indexOf(current)!==-1){
    return text.replace(current,proposal.action==='remove'?'':proposed).replace(/\n{3,}/g,'\n\n');
  }
  if(proposal.action==='remove')return text;
  return insertIntoSection(text,proposal.section,proposed);
}

async function reviewKnowledge(session){
  var project=getProject(session.projectId);
  var review=session.knowledgeReview={status:'running',startedAt:nowIso(),proposals:[],summary:''};
  render();
  log(session,'info','Projektwissen','Prüfe, ob das Projektwissen ergänzt, aktualisiert oder korrigiert werden muss …');
  try{
    var documents=project?await loadKnowledge(session,project):[];
    log(session,'file','Projektwissen',documents.length?documents.length+' Wissensdokument(e) geprüft: '+documents.map(function(doc){return doc.name+' ('+formatChars(doc.text.length)+')';}).join(', '):'Noch kein Projektwissen – Vorschläge werden für eine neue Rohdatei erstellt.');
    var result=await aiJson(session,'Projektwissen prüfen',buildKnowledgeReviewPrompt(session,documents),{maxTokens:5000});
    review.summary=String(result.data&&result.data.summary||'').trim();
    review.proposals=normalizeKnowledgeProposals(result.data,documents);
    review.status=review.proposals.length?'pending':'none';
    review.checkedAt=nowIso();
    if(review.proposals.length){
      review.proposals.forEach(function(proposal){
        log(session,'info','Projektwissen',KNOWLEDGE_ACTIONS[proposal.action]+' in „'+proposal.docName+'“ › '+proposal.section+(proposal.currentFound?'':' (Originalstelle nicht gefunden – wird im Abschnitt ergänzt)')+(proposal.reason?' – '+proposal.reason:''));
      });
      log(session,'success','Projektwissen',review.proposals.length+' Vorschläge zur Aktualisierung des Projektwissens – bitte im Abschluss bestätigen, bearbeiten oder ablehnen.');
      toast('KI-Entwicklung: '+review.proposals.length+' Vorschläge für das Projektwissen warten auf deine Bestätigung.');
    }else log(session,'success','Projektwissen','Keine Änderungen am Projektwissen nötig.'+(review.summary?' '+review.summary:''));
  }catch(error){
    if(isAbort(error)){review.status='error';review.error='Prüfung gestoppt.';throw error;}
    review.status='error';review.error=error.message;
    log(session,'error','Projektwissen','Prüfung des Projektwissens fehlgeschlagen: '+error.message);
  }finally{
    scheduleSave(session,true);
    render();
  }
}

async function rerunKnowledgeReview(session){
  if(isRunning(session))return;
  startRunner(session,'ai');
  try{await reviewKnowledge(session);}catch(_err){}
  finally{endRunner(session);syncTask(session);scheduleSave(session,true);render();}
}

async function saveRawKnowledge(project,markdown,expected){
  var saved=await api('POST','/api/project-knowledge',{projectId:project.id,projectTitle:projectTitle(project),markdown:markdown,expectedMarkdown:expected});
  if(!saved||!saved.filePath)throw new Error('Der Server hat die Wissensdatei nicht bestätigt.');
  var fresh=getProject(project.id);
  if(fresh){
    fresh.aiKnowledge=fresh.aiKnowledge&&typeof fresh.aiKnowledge==='object'?fresh.aiKnowledge:{};
    fresh.aiKnowledge.filePath=saved.filePath;
    fresh.aiKnowledge.lastKnowledgeSize=Number(saved.bytes)||markdown.length;
    fresh.aiKnowledge.lastEditedAt=nowIso();
    window.DataLayer.updateProject(fresh);
  }
}

async function applyKnowledgeDecisions(session){
  var review=session.knowledgeReview;
  if(!review||review.status!=='pending'||ui.knowledgeApplying)return;
  var accepted=review.proposals.filter(function(proposal){return proposal.decision==='accepted';});
  var undecided=review.proposals.filter(function(proposal){return proposal.decision==='pending';}).length;
  if(undecided&&!window.confirm(undecided+' Vorschlag/Vorschläge sind noch offen und werden als abgelehnt behandelt. Fortfahren?'))return;
  var project=getProject(session.projectId);
  if(!project){toast('Projekt nicht gefunden.',true);return;}
  ui.knowledgeApplying=true;render();
  try{
    var documents=await loadKnowledge(session,project);
    var groups={};
    accepted.forEach(function(proposal){(groups[proposal.docKey]=groups[proposal.docKey]||[]).push(proposal);});
    var saved=[];
    for(var key in groups){
      var doc=documents.find(function(item){return knowledgeDocKey(item)===key;});
      var text=doc?doc.text:'# Projektwissen: '+projectTitle(project)+'\n';
      var updated=groups[key].reduce(applyKnowledgeProposal,text);
      if(updated===text)continue;
      if(key===RAW_DOC_KEY)await saveRawKnowledge(project,updated,doc?doc.text:null);
      else{
        if(!window.ProjectsModule||typeof window.ProjectsModule.upsertKnowledgeDocument!=='function')throw new Error('Wissensdokumente können nicht gespeichert werden.');
        await window.ProjectsModule.upsertKnowledgeDocument(project.id,doc.documentId,doc.name,updated);
      }
      saved.push((doc?doc.name:'Projektwissen (Rohdatei)')+' ('+groups[key].length+')');
      log(session,'success','Projektwissen','Gespeichert: '+(doc?doc.name:'neue Rohdatei')+' – '+groups[key].length+' Änderung(en), '+formatChars(text.length)+' → '+formatChars(updated.length)+'.',updated);
    }
    review.proposals.forEach(function(proposal){if(proposal.decision==='pending')proposal.decision='rejected';});
    review.status='applied';review.appliedAt=nowIso();review.savedDocuments=saved;
    var rejected=review.proposals.filter(function(proposal){return proposal.decision==='rejected';}).length;
    log(session,'success','Projektwissen','Projektwissen aktualisiert: '+accepted.length+' übernommen, '+rejected+' abgelehnt'+(saved.length?' · '+saved.join(', '):'')+'.');
    toast(accepted.length?'Projektwissen aktualisiert ('+accepted.length+' Änderungen).':'Vorschläge abgelehnt – Projektwissen unverändert.');
  }catch(error){
    log(session,'error','Projektwissen','Projektwissen konnte nicht gespeichert werden: '+error.message);
    toast('Projektwissen konnte nicht gespeichert werden: '+error.message,true);
  }finally{
    ui.knowledgeApplying=false;
    syncTask(session);scheduleSave(session,true);render();
  }
}

/* ---------- linked task ---------- */

// Every development owns one task: description, labels, effort, links and notes are kept current, and the plan steps
// become subtasks, so the Kanban board and the dashboard's "Projekt-Fortschritt" show the process like any other task.
var TASK_LABELS={feature:'Feature',fix:'Bugfix',refactor:'Refactoring',test:'Tests',docs:'Dokumentation',config:'Konfiguration',chore:'Wartung'};
var TASK_LABEL_COLORS={'KI-Entwicklung':'#9b59b6',Feature:'#4a9eff',Bugfix:'#e74c3c',Refactoring:'#22b8cf',Tests:'#2ecc71',Dokumentation:'#f1c40f',Konfiguration:'#95a5a6',Wartung:'#7f8c8d'};
var taskSyncTimers={};

function ensureLabelId(name){
  var data=window.DataLayer;
  if(!data||typeof data.getLabels!=='function')return '';
  var existing=(data.getLabels()||[]).find(function(label){return label&&String(label.name||'').toLowerCase()===name.toLowerCase();});
  if(existing)return existing.id;
  if(typeof data.createLabel!=='function')return '';
  return data.createLabel({name:name,color:TASK_LABEL_COLORS[name]||'#4a9eff'}).id;
}

// Once the implementation started, the task stays active until completion, so paused or failed runs remain visible.
function taskStatusFor(session){
  if(session.status==='planning'||session.status==='executing'||session.status==='paused'||session.status==='failed')return 'in-progress';
  var review=session.knowledgeReview;
  if(session.status==='completed')return (session.execution&&session.execution.pullRequest&&session.execution.pullRequest.url)||(review&&review.status!=='applied'&&review.status!=='none')?'review':'done';
  return 'todo';
}

function taskStatusDetail(session){
  var failed=session.plan&&session.plan.steps.find(function(step){return step.status==='failed';});
  if(failed)return clip('Schritt „'+failed.title+'“: '+(failed.lastError||'fehlgeschlagen'),240);
  if(session.knowledgeReview&&session.knowledgeReview.status==='pending')return session.knowledgeReview.proposals.length+' Vorschläge zum Projektwissen warten auf Bestätigung';
  var done=session.plan?session.plan.steps.filter(function(step){return step.status==='done'||step.status==='skipped';}).length:0;
  return session.plan?done+' von '+session.plan.steps.length+' Schritten umgesetzt':'';
}

function importantFiles(session){
  var files=[];
  (session.plan?session.plan.steps:[]).forEach(function(step){
    (step.diff&&step.diff.files?step.diff.files.map(function(file){return file.path;}):step.files).forEach(function(path){if(files.indexOf(path)===-1)files.push(path);});
  });
  if(!files.length)(session.analysis.relevantFiles||[]).forEach(function(path){if(files.indexOf(path)===-1)files.push(path);});
  return files.slice(0,25);
}

function buildTaskDescription(session){
  var plan=session.plan,a=session.analysis||{};
  var lines=['KI-Entwicklung (Sitzung '+session.id+')','','Auftrag:',session.request];
  if(a.understanding)lines.push('','Analyse:',a.understanding);
  if(plan&&plan.summary)lines.push('','Vorgehen:',plan.summary);
  if(session.repo)lines.push('','Repository: '+session.repo.owner+'/'+session.repo.repo+' · Branch: '+session.settings.workBranch+' (Basis: '+session.settings.baseBranch+')');
  var files=importantFiles(session);
  if(files.length)lines.push('','Wichtige Dateien:',files.map(function(path){return '- '+path;}).join('\n'));
  if(plan&&plan.risks.length)lines.push('','Hinweise / Risiken:',plan.risks.map(function(item){return '- '+item;}).join('\n'));
  return lines.join('\n').slice(0,12000);
}

function buildTaskSubtasks(session,previous){
  var byKey={};
  (previous||[]).forEach(function(subtask){if(subtask&&subtask.devKey)byKey[subtask.devKey]=subtask;});
  function subtask(key,title,completed){
    var existing=byKey[key];
    var item=existing?Object.assign({},existing):{id:(window.DataLayer&&window.DataLayer.generateId?window.DataLayer.generateId():uid()),devKey:key,createdAt:nowIso()};
    item.title=title.slice(0,240);
    if(completed&&!item.completed)item.completedAt=nowIso();
    item.completed=!!completed;
    return item;
  }
  var planned=!!session.plan;
  var list=[subtask('planning','Analyse & Planung: Projektwissen, Code und Implementierungsplan',planned)];
  (planned?session.plan.steps:[]).forEach(function(step,index){
    var files=(step.diff&&step.diff.files.length?step.diff.files.map(function(file){return file.path;}):step.files).slice(0,4);
    var suffix=step.status==='skipped'?' (übersprungen)':step.status==='failed'?' (fehlgeschlagen)':'';
    list.push(subtask(step.id,'Schritt '+(index+1)+': '+step.title+(files.length?' – '+files.join(', '):'')+(step.commit?' · '+step.commit.sha.slice(0,7):'')+suffix,step.status==='done'||step.status==='skipped'));
  });
  var review=session.knowledgeReview;
  if(planned)list.push(subtask('knowledge','Projektwissen prüfen & aktualisieren'+(review&&review.status==='pending'?' – '+review.proposals.length+' Vorschläge warten auf Bestätigung':''),!!review&&(review.status==='applied'||review.status==='none')));
  if(planned)list.push(subtask('finalize','Abschluss: Entwicklungsprotokoll'+(session.settings.createPullRequest?' & Pull Request':'')+' · Review',session.status==='completed'));
  return list;
}

function buildTaskLinks(session,previous){
  var own=[],exec=session.execution||{};
  function link(key,name,url){if(url)own.push({id:'dev-'+key+'-'+session.id.slice(-8),devKey:key,type:'link',name:name,url:url,addedAt:nowIso()});}
  if(session.repo){
    link('branch','Branch '+session.settings.workBranch,branchUrl(session,session.settings.workBranch));
    if(exec.commits&&exec.commits.length)link('compare','Änderungen gegenüber '+session.settings.baseBranch,compareUrl(session));
  }
  if(exec.pullRequest&&exec.pullRequest.url)link('pr','Pull Request #'+exec.pullRequest.number,exec.pullRequest.url);
  if(exec.docsCommit)link('docs','Entwicklungsprotokoll '+exec.docsCommit.path,exec.docsCommit.url);
  (session.plan?session.plan.steps:[]).forEach(function(step,index){
    if(step.commit)link('commit-'+step.id,'Commit '+step.commit.sha.slice(0,7)+' – Schritt '+(index+1)+': '+step.commitMessage,step.commit.url);
  });
  var foreign=(previous||[]).filter(function(item){return item&&!item.devKey;});
  var previousByKey={};
  (previous||[]).forEach(function(item){if(item&&item.devKey)previousByKey[item.devKey]=item;});
  own.forEach(function(item){if(previousByKey[item.devKey])item.addedAt=previousByKey[item.devKey].addedAt||item.addedAt;});
  return foreign.concat(own);
}

function buildTaskNotes(session,previous){
  var notes=(previous||[]).slice();
  var known={};
  notes.forEach(function(note){if(note&&note.devKey)known[note.devKey]=note;});
  function add(key,text){
    if(!text)return;
    if(known[key]){known[key].text=text;return;}
    var note={id:'dev-note-'+key+'-'+session.id.slice(-8),devKey:key,text:text,createdAt:nowIso()};
    known[key]=note;notes.push(note);
  }
  var plan=session.plan,exec=session.execution;
  if(plan)add('plan','Plan erstellt: '+plan.steps.length+' Schritte'+(plan.model?' (Modell '+plan.model+')':'')+'. Arbeits-Branch '+session.settings.workBranch+'.'+(plan.assumptions.length?' Annahmen: '+plan.assumptions.join('; '):''));
  if(session.status==='plan-failed')add('plan-failed','Planung fehlgeschlagen – siehe Protokoll der KI-Entwicklung.');
  (plan?plan.steps:[]).forEach(function(step,index){
    if(step.lastError&&step.status==='failed')add('fail-'+step.id+'-'+(step.attempts||0),'Schritt '+(index+1)+' fehlgeschlagen (Versuch '+(step.attempts||1)+'): '+step.lastError);
  });
  if(exec&&exec.pushPending)add('push-pending','Push ausstehend – Commits liegen noch nicht vollständig auf GitHub.');
  if(exec&&exec.pullRequestError)add('pr-error','Pull Request konnte nicht erstellt werden: '+exec.pullRequestError);
  if(session.status==='completed')add('completed','Entwicklung abgeschlossen: '+(exec&&exec.commits?exec.commits.length:0)+' Commits'+(exec&&exec.pullRequest&&exec.pullRequest.url?', Pull Request '+exec.pullRequest.url:'')+'.');
  var review=session.knowledgeReview;
  if(review&&review.status==='pending')add('knowledge','Projektwissen: '+review.proposals.length+' Vorschläge warten auf Bestätigung in der KI-Entwicklung.'+(review.summary?' '+review.summary:''));
  if(review&&review.status==='none')add('knowledge','Projektwissen geprüft: keine Änderungen nötig.');
  if(review&&review.status==='applied'){
    var taken=review.proposals.filter(function(proposal){return proposal.decision==='accepted';});
    add('knowledge','Projektwissen aktualisiert: '+taken.length+' Änderung(en) übernommen'+(review.savedDocuments&&review.savedDocuments.length?' in '+review.savedDocuments.join(', '):'')+'.'
      +(taken.length?'\n'+taken.map(function(proposal){return '- '+KNOWLEDGE_ACTIONS[proposal.action]+': '+proposal.docName+' › '+proposal.section;}).join('\n'):''));
  }
  if(session.notes.trim())add('insights','Erkenntnisse: '+session.notes.trim());
  return notes;
}

function taskEffortHours(session){
  if(!session.plan)return 1;
  var minutes=session.plan.steps.reduce(function(sum,step){return sum+(step.estimateMinutes||30);},0)+30;
  return Math.max(0.5,Math.round(minutes/60*4)/4);
}

function syncTask(session){
  clearTimeout(taskSyncTimers[session.id]);
  var data=window.DataLayer;
  if(!data||typeof data.createTask!=='function'||!session.request.trim())return null;
  try{
    var existing=session.taskId&&typeof data.getTaskById==='function'?data.getTaskById(session.taskId):null;
    var labels=['KI-Entwicklung'];
    (session.plan?session.plan.steps:[]).forEach(function(step){var name=TASK_LABELS[step.type];if(name&&labels.indexOf(name)===-1)labels.push(name);});
    var labelIds=labels.map(ensureLabelId).filter(Boolean);
    var user=currentUser();
    var fields={
      title:('KI-Entwicklung: '+(session.plan&&session.plan.title||session.title||clip(session.request,80))).slice(0,200),
      description:buildTaskDescription(session),
      status:taskStatusFor(session),
      effortHours:taskEffortHours(session),
      devSessionId:session.id,
      devStatus:session.status,
      devStatusDetail:taskStatusDetail(session)
    };
    if(!existing){
      var created=data.createTask(Object.assign(fields,{
        projectId:session.projectId,projectIds:[session.projectId],priority:'medium',
        assigneeIds:user&&user.id?[String(user.id)]:[],labels:labelIds,
        subtasks:buildTaskSubtasks(session,[]),attachments:buildTaskLinks(session,[]),notes:buildTaskNotes(session,[])
      }));
      session.taskId=created&&created.id||'';
      if(session.taskId)log(session,'info','Aufgabe','Aufgabe „'+fields.title+'“ angelegt – Fortschritt erscheint auf dem Board und im Dashboard.');
      return created;
    }
    var next=Object.assign({},existing,fields);
    next.labels=(Array.isArray(existing.labels)?existing.labels:[]).concat(labelIds.filter(function(id){return (existing.labels||[]).indexOf(id)===-1;}));
    next.subtasks=buildTaskSubtasks(session,existing.subtasks);
    next.attachments=buildTaskLinks(session,existing.attachments);
    next.notes=buildTaskNotes(session,existing.notes);
    var keys=['title','description','status','effortHours','labels','subtasks','attachments','notes','devStatus','devStatusDetail'];
    if(JSON.stringify(keys.map(function(key){return existing[key];}))===JSON.stringify(keys.map(function(key){return next[key];})))return existing;
    data.updateTask(next);
    return next;
  }catch(error){
    log(session,'warn','Aufgabe','Aufgabe konnte nicht aktualisiert werden: '+error.message);
    return null;
  }
}

// Coalesces edits so typing in the plan does not write the task store on every keystroke.
function syncTaskSoon(session,delay){
  if(!session.taskId)return;
  clearTimeout(taskSyncTimers[session.id]);
  taskSyncTimers[session.id]=setTimeout(function(){syncTask(session);scheduleSave(session);},delay===undefined?4000:delay);
}

function openTask(session){
  if(!session.taskId)return;
  if(window.KanbanBoard&&typeof window.KanbanBoard.openTaskDetail==='function'){
    ui.minimized=true;render();
    window.KanbanBoard.openTaskDetail(session.taskId);
  }else toast('Die Aufgabe ist im Aufgabenboard zu finden: '+((window.DataLayer.getTaskById(session.taskId)||{}).title||''));
}

/* ---------- progress ---------- */

function computeProgress(session){
  if(!session)return {percent:0,label:''};
  if(session.status==='completed')return {percent:100,label:'Abgeschlossen'};
  if(session.status==='planning'||session.status==='plan-failed'){
    var phases=session.phases||[],done=0,active=null;
    phases.forEach(function(phase){if(phase.status==='done')done++;if(phase.status==='active')active=phase;});
    return {percent:phases.length?Math.round((done+(active?0.5:0))/phases.length*100):0,
      label:active?active.title+(session.live&&!session.live.done?' · '+formatChars(session.live.chars||0)+' empfangen':''):(STATUS_LABELS[session.status]||'')};
  }
  if(session.plan&&session.execution){
    var steps=session.plan.steps,finished=0,current=null;
    steps.forEach(function(step){if(step.status==='done'||step.status==='skipped')finished++;if(step.status==='running')current=step;});
    var fraction=0,label=STATUS_LABELS[session.status]||'';
    if(current){
      var parts=current.phases||[],partDone=parts.filter(function(phase){return phase.status==='done'||phase.status==='skipped';}).length;
      var activePart=parts.find(function(phase){return phase.status==='active';});
      fraction=parts.length?(partDone+(activePart?0.5:0))/parts.length:0;
      label='Schritt '+(steps.indexOf(current)+1)+'/'+steps.length+(activePart?' · '+activePart.title:'')+(activePart&&activePart.id==='generate'&&session.live&&!session.live.done?' · '+formatChars(session.live.chars||0):'');
    }
    return {percent:steps.length?Math.round((finished+fraction)/steps.length*100):0,label:label};
  }
  return {percent:session.status==='planned'?100:0,label:STATUS_LABELS[session.status]||''};
}

function updateProgress(session){
  session.progress=computeProgress(session);
  if(ui.open&&!ui.minimized&&ui.sessionId===session.id){
    var bar=document.getElementById('ds-progress-fill'),text=document.getElementById('ds-progress-text');
    if(bar)bar.style.width=session.progress.percent+'%';
    if(text)text.textContent=session.progress.percent+' % · '+session.progress.label;
  }
  renderDock();
}

/* ---------- rendering ---------- */

var renderPending=false;
var stepAiOpen={};
var clockTimer=null;

function currentSession(){return sessions[ui.sessionId]||null;}
function icon(name,extra){return '<span class="material-symbols-rounded'+(extra?' '+extra:'')+'" aria-hidden="true">'+name+'</span>';}
function iconButton(action,name,label,attrs){
  return '<button type="button" class="ds-icon-btn" data-ds-action="'+action+'" title="'+esc(label)+'" aria-label="'+esc(label)+'"'+(attrs||'')+'>'+icon(name)+'</button>';
}
function statusBadge(status){return '<span class="ds-status is-'+esc(status)+'">'+esc(STATUS_LABELS[status]||status)+'</span>';}
function stepStatusIcon(status){
  return {done:'check_circle',skipped:'remove_circle',failed:'error',running:'progress_activity',pending:'radio_button_unchecked',active:'progress_activity',error:'error'}[status]||'radio_button_unchecked';
}
function lines(value){return (Array.isArray(value)?value:[]).join('\n');}
function ensureRoot(){
  var root=document.getElementById('dev-studio');
  if(!root){
    root=document.createElement('div');
    root.id='dev-studio';root.className='dev-studio';root.hidden=true;
    root.setAttribute('role','dialog');root.setAttribute('aria-modal','false');root.setAttribute('aria-labelledby','ds-title');
    document.body.appendChild(root);
    bindRoot(root);
  }
  return root;
}
function ensureDock(){
  var dock=document.getElementById('dev-studio-dock');
  if(!dock){
    dock=document.createElement('div');
    dock.id='dev-studio-dock';dock.className='ds-dock';dock.setAttribute('aria-live','polite');
    document.body.appendChild(dock);
    dock.addEventListener('click',function(event){
      var item=event.target.closest('[data-ds-dock]');
      if(!item)return;
      var session=sessions[item.getAttribute('data-ds-dock')];
      if(!session)return;
      ui.sessionId=session.id;ui.projectId=session.projectId;ui.view='session';ui.open=true;ui.minimized=false;ui.stageView='';
      render();
    });
  }
  return dock;
}

function render(){
  if(typeof document==='undefined'||renderPending)return;
  renderPending=true;
  (window.requestAnimationFrame||function(callback){return setTimeout(callback,16);})(function(){renderPending=false;renderNow();});
}

function focusKey(element){
  if(element.id)return {id:element.id};
  if(element.getAttribute('data-ds-field'))return {field:element.getAttribute('data-ds-field'),step:element.getAttribute('data-step-id')||'',kp:element.getAttribute('data-kp-id')||''};
  return null;
}
function findByKey(root,key){
  if(!key)return null;
  if(key.id)return document.getElementById(key.id);
  return root.querySelector('[data-ds-field="'+key.field+'"]'+(key.step?'[data-step-id="'+key.step+'"]':'')+(key.kp?'[data-kp-id="'+key.kp+'"]':''));
}

function renderNow(){
  renderDock();
  var root=ensureRoot();
  if(!ui.open||ui.minimized){root.hidden=true;return;}
  root.hidden=false;
  root.classList.toggle('is-maximized',ui.maximized);
  var main=root.querySelector('.ds-main'),mainScroll=main?main.scrollTop:0;
  var list=document.getElementById('ds-log-list');
  var logStick=!list||list.scrollHeight-list.scrollTop-list.clientHeight<40,logScroll=list?list.scrollTop:0;
  var active=document.activeElement,key=active&&root.contains(active)?focusKey(active):null;
  var selection=key&&typeof active.selectionStart==='number'?[active.selectionStart,active.selectionEnd]:null;
  var openDetails={};
  Array.prototype.forEach.call(root.querySelectorAll('details[data-ds-keep]'),function(item){openDetails[item.getAttribute('data-ds-keep')]=item.open;});
  var session=currentSession();
  root.innerHTML=ui.view==='list'||!session?renderListView():renderSessionView(session);
  Array.prototype.forEach.call(root.querySelectorAll('details[data-ds-keep]'),function(item){
    var id=item.getAttribute('data-ds-keep');
    if(Object.prototype.hasOwnProperty.call(openDetails,id))item.open=openDetails[id];
  });
  main=root.querySelector('.ds-main');
  if(main)main.scrollTop=mainScroll;
  list=document.getElementById('ds-log-list');
  if(list)list.scrollTop=logStick?list.scrollHeight:logScroll;
  var restored=findByKey(root,key);
  if(restored){
    restored.focus({preventScroll:true});
    if(selection&&typeof restored.setSelectionRange==='function'){try{restored.setSelectionRange(selection[0],selection[1]);}catch(_err){}}
  }
  if(window.LocalOllama&&typeof window.LocalOllama.bindProviderSelect==='function')window.LocalOllama.bindProviderSelect(root);
  if(session)renderLive(session);
}

function renderHeader(session){
  var project=getProject(ui.projectId);
  var title=session?(session.title||'Neue Entwicklung'):'Entwicklungen';
  return '<header class="ds-header">'
    +'<div class="ds-title-wrap">'+icon('smart_toy','ds-title-icon')
    +'<div class="ds-title-text"><p class="ds-kicker">KI-Entwicklung · '+esc(projectTitle(project)||(session&&session.projectTitle))+'</p><h2 id="ds-title">'+esc(title)+'</h2></div>'
    +(session&&ui.view!=='list'?statusBadge(session.status):'')
    +'</div>'
    +'<div class="ds-header-actions">'
    +iconButton('list','history','Gespeicherte Entwicklungen')
    +iconButton('new','add','Neue Entwicklung')
    +(session&&ui.view!=='list'&&session.taskId?iconButton('open-task','task_alt','Verknüpfte Aufgabe öffnen'):'')
    +(session&&ui.view!=='list'?iconButton('save','save','Sitzung speichern')+iconButton('download-log','download','Protokoll herunterladen'):'')
    +iconButton('minimize','minimize','Minimieren – läuft im Hintergrund weiter')
    +iconButton('maximize',ui.maximized?'close_fullscreen':'open_in_full',ui.maximized?'Verkleinern':'Maximieren')
    +iconButton('close','close','Schließen – laufende Vorgänge laufen weiter')
    +'</div></header>';
}

function stageReachable(session,stage){
  if(stage==='request')return true;
  if(stage==='analysis')return session.phases.length>0;
  if(stage==='plan')return !!session.plan;
  if(stage==='execution')return !!session.execution;
  return session.status==='completed';
}

function renderSessionView(session){
  var stage=ui.stageView&&stageReachable(session,ui.stageView)?ui.stageView:sessionStage(session);
  var progress=session.progress||computeProgress(session);
  var runner=runners[session.id];
  var current=sessionStage(session);
  var stepper=STAGES.map(function(item,index){
    var reachable=stageReachable(session,item.id);
    var state=item.id===current?(runner?'is-running':'is-current'):(STAGES.findIndex(function(entry){return entry.id===current;})>index?'is-done':'');
    return '<button type="button" class="ds-stage '+state+(item.id===stage?' is-viewed':'')+'" data-ds-action="stage" data-stage="'+item.id+'"'+(reachable?'':' disabled')+'>'
      +'<span class="ds-stage-num">'+(state==='is-done'?icon('check'):index+1)+'</span>'+icon(item.icon,'ds-stage-icon')+'<span>'+esc(item.title)+'</span></button>';
  }).join('<span class="ds-stage-sep" aria-hidden="true"></span>');
  var main={request:renderRequestStage,analysis:renderAnalysisStage,plan:renderPlanStage,execution:renderExecutionStage,done:renderDoneStage}[stage](session);
  return renderHeader(session)
    +'<div class="ds-progress'+(runner?' is-running':'')+'"><div class="ds-progress-track"><div id="ds-progress-fill" class="ds-progress-fill" style="width:'+progress.percent+'%"></div></div>'
    +'<span id="ds-progress-text" class="ds-progress-text">'+progress.percent+' % · '+esc(progress.label)+'</span>'
    +(runner?'<span class="ds-elapsed">'+icon('timer')+'<span data-ds-since="'+runner.startedAt+'">'+formatDuration(Date.now()-runner.startedAt)+'</span></span>':'')
    +'<span id="ds-save-indicator" class="ds-save-indicator">'+(ui.savedAt[session.id]?'Gespeichert '+esc(formatTime(ui.savedAt[session.id])):'')+'</span></div>'
    +'<nav class="ds-stepper" aria-label="Ablauf">'+stepper+'</nav>'
    +'<div class="ds-body"><section class="ds-main">'+main+'</section>'+renderSide(session)+'</div>';
}

function readinessItem(ok,label,detail,level){
  var state=ok?'ok':(level||'error');
  return '<li class="ds-ready is-'+state+'">'+icon(ok?'check_circle':(state==='warn'?'warning':'cancel'))+'<span><strong>'+esc(label)+'</strong>'+(detail?'<small>'+esc(detail)+'</small>':'')+'</span></li>';
}

function renderRequestStage(session){
  var project=getProject(session.projectId);
  var gh=githubOf(project);
  var ai=project&&project.aiKnowledge||{};
  var areaCount=Object.keys(ai.buildout&&ai.buildout.steps||{}).filter(function(key){return ai.buildout.steps[key]&&ai.buildout.steps[key].documentId;}).length;
  var hasToken=!!githubToken();
  var locked=isRunning(session)||!!session.execution;
  var s=session.settings;
  var branches=(ui.branches[session.projectId]||[]).map(function(name){return '<option value="'+esc(name)+'">';}).join('');
  return '<div class="ds-stage-intro">'+icon('edit_note')+'<div><h3>Was soll am Projekt entwickelt werden?</h3><p>Beschreibe Änderung oder neue Funktion im Klartext. Die KI liest Projektwissen, Projektdaten und Code, plant die Umsetzung in nachvollziehbaren Schritten und setzt sie nach deiner Freigabe Schritt für Schritt in einem eigenen Branch um.</p></div></div>'
    +'<label class="ds-field ds-field-wide"><span>Entwicklungsauftrag</span><textarea data-ds-field="request" rows="8" placeholder="z. B. Im Kundenbereich soll man Rechnungen als PDF herunterladen können. Die Liste soll nach Datum filterbar sein und Tests sollen ergänzt werden."'+(locked?' disabled':'')+'>'+esc(session.request)+'</textarea></label>'
    +'<label class="ds-field"><span>Titel (optional)</span><input type="text" data-ds-field="title" value="'+esc(session.title)+'" placeholder="Wird aus dem Auftrag abgeleitet"'+(locked?' disabled':'')+'></label>'
    +'<section class="ds-card"><h4>'+icon('fact_check')+'Voraussetzungen</h4><ul class="ds-ready-list">'
    +readinessItem(!!gh,'GitHub-Repository',gh?gh.owner+'/'+gh.repo:'Am Projekt ist kein Repository hinterlegt.')
    +readinessItem(hasToken,'GitHub Token',hasToken?'Vorhanden – Push und Pull Request möglich.':'Fehlt – Planung möglich, für Push/PR bitte Token hinterlegen.','warn')
    +readinessItem(!!(ai.filePath||areaCount),'Projektwissen',ai.filePath||areaCount?(ai.filePath?'Rohdatei':'')+(ai.filePath&&areaCount?' + ':'')+(areaCount?areaCount+' Wissensbereiche':''):'Noch kein Projektwissen – Empfehlung: „Projektwissen KI erzeugen“.','warn')
    +readinessItem(!!window.LocalOllama,'KI-Schnittstelle',providerLabel())
    +readinessItem(!!(capabilities&&capabilities.checksEnabled),'Automatische Prüfung',capabilities&&capabilities.checksEnabled?'Prüfbefehle sind auf dem Server freigeschaltet.':'Prüfbefehle sind deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1).','warn')
    +'</ul>'+(window.LocalOllama&&window.LocalOllama.providerSelectHtml?window.LocalOllama.providerSelectHtml('ds-provider-select'):'')+'</section>'
    +'<details class="ds-card ds-settings" data-ds-keep="settings" open><summary>'+icon('tune')+'Branches & Ablauf</summary><div class="ds-settings-grid">'
    +'<label class="ds-field"><span>Basis-Branch</span><input type="text" list="ds-branch-list" data-ds-field="setting-baseBranch" value="'+esc(s.baseBranch)+'" placeholder="Standard-Branch des Repositories"'+(locked?' disabled':'')+'><datalist id="ds-branch-list">'+branches+'</datalist></label>'
    +'<label class="ds-field"><span>Arbeits-Branch</span><input type="text" id="ds-workbranch" data-ds-field="setting-workBranch" value="'+esc(s.workBranch||defaultWorkBranch(session))+'"'+(locked?' disabled':'')+'></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-autoPush"'+(s.autoPush?' checked':'')+'><span>Nach jedem Schritt pushen</span></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-createPullRequest"'+(s.createPullRequest?' checked':'')+'><span>Am Ende Pull Request erstellen</span></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-docsCommit"'+(s.docsCommit?' checked':'')+'><span>Entwicklungsprotokoll in <code>docs/ki-entwicklung/</code> committen</span></label>'
    +'<label class="ds-field"><span>Prüfbefehl nach jedem Schritt (optional)</span><input type="text" data-ds-field="setting-checkCommand" value="'+esc(s.checkCommand)+'" placeholder="z. B. npm test oder python3 -m unittest"></label>'
    +'</div></details>'
    +'<details class="ds-card ds-settings" data-ds-keep="budget"><summary>'+icon('memory')+'KI-Budget & Korrekturen</summary><div class="ds-settings-grid">'
    +numberField('maxRepairAttempts','Korrekturversuche je Schritt',s.maxRepairAttempts,0,5)
    +numberField('contextTokens','Kontextfenster (Tokens, Ollama)',s.contextTokens,4096,131072)
    +numberField('contextChars','Code-Kontext je Anfrage (Zeichen)',s.contextChars,10000,400000)
    +numberField('knowledgeChars','Projektwissen je Anfrage (Zeichen)',s.knowledgeChars,2000,100000)
    +numberField('maxOutputTokens','Max. Ausgabe-Tokens',s.maxOutputTokens,1000,16384)
    +'</div></details>'
    +'<footer class="ds-actions">'
    +(session.plan?'<span class="ds-hint">'+icon('info')+'Neu planen ersetzt den aktuellen Plan.</span>':'')
    +'<button type="button" class="btn btn-primary" data-ds-action="start-planning"'+(gh&&!locked&&session.request.trim()?'':' disabled')+'>'+icon('play_arrow')+(session.plan?'Neu analysieren & planen':'Analyse & Planung starten')+'</button>'
    +'</footer>';
}

function numberField(key,label,value,min,max){
  return '<label class="ds-field"><span>'+esc(label)+'</span><input type="number" data-ds-field="setting-'+key+'" value="'+esc(value)+'" min="'+min+'" max="'+max+'"></label>';
}

function renderPhaseList(phases){
  return '<ol class="ds-phases">'+phases.map(function(phase){
    var duration=phase.startedAt?formatDuration((phase.finishedAt||Date.now())-phase.startedAt):'';
    return '<li class="ds-phase is-'+phase.status+'">'
      +'<span class="ds-phase-icon">'+icon(phase.status==='pending'?phase.icon||'radio_button_unchecked':stepStatusIcon(phase.status),phase.status==='active'?'ds-spin':'')+'</span>'
      +'<div class="ds-phase-body"><strong>'+esc(phase.title)+'</strong>'+(phase.detail?'<small>'+esc(phase.detail)+'</small>':'')
      +((phase.items||[]).length?'<details class="ds-phase-items"><summary>'+phase.items.length+' Details</summary><dl>'+phase.items.map(function(item){return '<dt>'+esc(item.label)+'</dt><dd>'+esc(item.value)+'</dd>';}).join('')+'</dl></details>':'')
      +'</div><span class="ds-phase-time">'+(phase.status==='active'?'<span data-ds-since="'+phase.startedAt+'">'+duration+'</span>':esc(duration))+'</span></li>';
  }).join('')+'</ol>';
}

function renderAnalysisStage(session){
  var a=session.analysis||{};
  var running=isRunning(session)&&session.status==='planning';
  var html='<div class="ds-stage-intro">'+icon('troubleshoot')+'<div><h3>Analyse & Planung</h3><p>Die KI verarbeitet Projektdaten, Projektwissen und Code. Jede Phase zeigt live, welche Dateien gelesen und welche Informationen verwendet werden.</p></div></div>'
    +renderPhaseList(session.phases);
  if(a.understanding){
    html+='<section class="ds-card"><h4>'+icon('psychology')+'Verständnis der KI</h4><p>'+esc(a.understanding)+'</p>'
      +(a.affectedAreas&&a.affectedAreas.length?'<p class="ds-chips">'+a.affectedAreas.map(function(item){return '<span class="ds-chip">'+esc(item)+'</span>';}).join('')+'</p>':'')
      +(a.openQuestions&&a.openQuestions.length?'<h5>Offene Fragen / Annahmen</h5><ul>'+a.openQuestions.map(function(item){return '<li>'+esc(item)+'</li>';}).join('')+'</ul>':'')
      +(a.risks&&a.risks.length?'<h5>Risiken</h5><ul>'+a.risks.map(function(item){return '<li>'+esc(item)+'</li>';}).join('')+'</ul>':'')
      +'</section>';
  }
  if(a.loadedFiles&&a.loadedFiles.length){
    html+='<section class="ds-card"><h4>'+icon('code')+'Verwendeter Code</h4><ul class="ds-file-list">'+a.loadedFiles.map(function(file){
      return '<li>'+icon('description')+'<code>'+esc(file.path)+'</code><small>'+file.lines+' Zeilen'+(file.truncated?' · gekürzt':'')+'</small></li>';
    }).join('')+(a.searchHits||[]).map(function(hit){return '<li>'+icon('search')+'<code>'+esc(hit.path)+'</code><small>Fundstelle: '+esc((hit.terms||[]).join(', '))+'</small></li>';}).join('')+'</ul></section>';
  }
  html+='<footer class="ds-actions">'
    +(running?'<button type="button" class="btn btn-secondary" data-ds-action="stop">'+icon('stop_circle')+'Stoppen</button>':'')
    +(!running&&session.status==='plan-failed'?'<button type="button" class="btn btn-secondary" data-ds-action="stage" data-stage="request">'+icon('edit')+'Auftrag anpassen</button><button type="button" class="btn btn-primary" data-ds-action="start-planning">'+icon('refresh')+'Erneut planen</button>':'')
    +(session.plan&&!running?'<button type="button" class="btn btn-primary" data-ds-action="stage" data-stage="plan">'+icon('checklist')+'Zum Plan</button>':'')
    +'</footer>';
  return html;
}

function renderPlanStage(session){
  var plan=session.plan;
  var running=isRunning(session);
  var lockedPlan=running;
  var minutes=plan.steps.reduce(function(sum,step){return sum+(step.estimateMinutes||0);},0);
  var stepsHtml=plan.steps.map(function(step,index){
    var editable=!running&&(step.status==='pending'||step.status==='failed');
    var dis=editable?'':' disabled';
    var attr=' data-step-id="'+esc(step.id)+'"';
    return '<li class="ds-step-card is-'+esc(step.status)+'"'+attr+'>'
      +'<div class="ds-step-card-head"><span class="ds-step-num">'+(index+1)+'</span>'
      +'<select data-ds-field="step-type"'+attr+dis+'>'+STEP_TYPES.map(function(type){return '<option value="'+type+'"'+(type===step.type?' selected':'')+'>'+type+'</option>';}).join('')+'</select>'
      +'<input type="text" class="ds-step-title-input" data-ds-field="step-title"'+attr+' value="'+esc(step.title)+'"'+dis+'>'
      +(step.status!=='pending'?'<span class="ds-step-state is-'+esc(step.status)+'">'+icon(stepStatusIcon(step.status))+esc({done:'erledigt',skipped:'übersprungen',failed:'fehlgeschlagen',running:'läuft'}[step.status]||step.status)+'</span>':'')
      +'<span class="ds-step-tools">'
      +(editable?iconButton('step-ai','auto_awesome','Schritt mit KI überarbeiten',attr)+iconButton('step-up','arrow_upward','Nach oben',attr+(index?'':' disabled'))+iconButton('step-down','arrow_downward','Nach unten',attr+(index<plan.steps.length-1?'':' disabled'))+iconButton('step-delete','delete','Schritt entfernen',attr):'')
      +'</span></div>'
      +(stepAiOpen[step.id]&&editable?'<div class="ds-inline-ai"><input type="text" id="ds-step-ai-'+esc(step.id)+'" placeholder="z. B. Validierung ergänzen und in zwei Funktionen aufteilen"><button type="button" class="btn btn-secondary" data-ds-action="refine-step"'+attr+'>'+icon('auto_awesome')+'KI überarbeiten</button></div>':'')
      +'<label class="ds-field"><span>Beschreibung</span><textarea rows="3" data-ds-field="step-description"'+attr+dis+'>'+esc(step.description)+'</textarea></label>'
      +'<div class="ds-step-grid">'
      +'<label class="ds-field"><span>Dateien (eine pro Zeile)</span><textarea rows="3" class="ds-mono" data-ds-field="step-files"'+attr+dis+'>'+esc(lines(step.files))+'</textarea></label>'
      +'<label class="ds-field"><span>Akzeptanzkriterien (eine pro Zeile)</span><textarea rows="3" data-ds-field="step-acceptance"'+attr+dis+'>'+esc(lines(step.acceptance))+'</textarea></label>'
      +'</div><div class="ds-step-grid">'
      +'<label class="ds-field"><span>Commit-Nachricht</span><input type="text" class="ds-mono" data-ds-field="step-commitMessage"'+attr+' value="'+esc(step.commitMessage)+'"'+dis+'></label>'
      +'<label class="ds-field"><span>Hinweis an die KI (optional)</span><input type="text" data-ds-field="step-note"'+attr+' value="'+esc(step.note||'')+'"'+dis+'></label>'
      +'</div>'
      +(step.lastError?'<p class="ds-error">'+icon('error')+esc(step.lastError)+'</p>':'')
      +'</li>';
  }).join('');
  var executionStarted=!!session.execution;
  return '<div class="ds-stage-intro">'+icon('checklist')+'<div><h3>Implementierungsplan prüfen & anpassen</h3><p>Alle Felder sind editierbar. Schritte lassen sich umsortieren, ergänzen oder einzeln mit KI verfeinern. Änderungen werden automatisch gespeichert.</p></div></div>'
    +'<section class="ds-card ds-plan-head">'
    +'<label class="ds-field"><span>Titel</span><input type="text" data-ds-field="plan-title" value="'+esc(plan.title)+'"'+(lockedPlan?' disabled':'')+'></label>'
    +'<label class="ds-field"><span>Zusammenfassung & Vorgehen</span><textarea rows="4" data-ds-field="plan-summary"'+(lockedPlan?' disabled':'')+'>'+esc(plan.summary)+'</textarea></label>'
    +'<div class="ds-plan-lists">'
    +'<label class="ds-field"><span>'+icon('flag')+'Ziele</span><textarea rows="4" data-ds-field="plan-goals"'+(lockedPlan?' disabled':'')+'>'+esc(lines(plan.goals))+'</textarea></label>'
    +'<label class="ds-field"><span>'+icon('lightbulb')+'Annahmen</span><textarea rows="4" data-ds-field="plan-assumptions"'+(lockedPlan?' disabled':'')+'>'+esc(lines(plan.assumptions))+'</textarea></label>'
    +'<label class="ds-field"><span>'+icon('warning')+'Risiken</span><textarea rows="4" data-ds-field="plan-risks"'+(lockedPlan?' disabled':'')+'>'+esc(lines(plan.risks))+'</textarea></label>'
    +'</div></section>'
    +'<div class="ds-plan-meta"><span>'+icon('format_list_numbered')+plan.steps.length+' Schritte</span>'+(minutes?'<span>'+icon('schedule')+'ca. '+formatDuration(minutes*60000)+'</span>':'')+'<span>'+icon('fork_right')+esc(session.settings.baseBranch)+' → '+esc(session.settings.workBranch)+'</span>'+(plan.model?'<span>'+icon('smart_toy')+esc(plan.model)+'</span>':'')+'</div>'
    +'<ol class="ds-step-cards">'+stepsHtml+'</ol>'
    +(running?'':'<button type="button" class="btn btn-secondary ds-add-step" data-ds-action="step-add">'+icon('add')+'Schritt hinzufügen</button>')
    +'<section class="ds-card"><h4>'+icon('auto_awesome')+'Plan mit KI überarbeiten</h4><textarea id="ds-plan-instruction" rows="3" placeholder="z. B. Bitte zuerst die Datenbank-Migration, Tests für jede API ergänzen und den UI-Teil in zwei Schritte aufteilen."'+(running?' disabled':'')+'></textarea>'
    +'<div class="ds-actions-inline"><button type="button" class="btn btn-secondary" data-ds-action="revise-plan"'+(running?' disabled':'')+'>'+icon('auto_awesome')+'Plan überarbeiten lassen</button></div></section>'
    +'<section class="ds-card"><h4>'+icon('sticky_note_2')+'Erkenntnisse & Notizen</h4><textarea rows="4" data-ds-field="notes" placeholder="Eigene Erkenntnisse, Entscheidungen und Rückfragen zu dieser Planung – werden mit der Sitzung gespeichert und im Entwicklungsprotokoll übernommen.">'+esc(session.notes)+'</textarea></section>'
    +(plan.revisions.length?'<details class="ds-card" data-ds-keep="revisions"><summary>'+icon('history')+'Änderungsverlauf ('+plan.revisions.length+')</summary><ul class="ds-revisions">'+plan.revisions.slice().reverse().map(function(item){return '<li><small>'+esc(formatDateTime(item.at))+' · '+(item.by==='ki'?'KI':'Nutzer')+'</small>'+esc(item.text)+'</li>';}).join('')+'</ul></details>':'')
    +'<footer class="ds-actions">'
    +(running?'<button type="button" class="btn btn-secondary" data-ds-action="stop">'+icon('stop_circle')+'Stoppen</button>':'')
    +(!executionStarted&&!running?'<button type="button" class="btn btn-secondary" data-ds-action="start-planning">'+icon('refresh')+'Neu planen</button>':'')
    +'<button type="button" class="btn btn-secondary" data-ds-action="save">'+icon('save')+'Speichern</button>'
    +(!running?'<button type="button" class="btn btn-primary" data-ds-action="start-execution">'+icon('rocket_launch')+(executionStarted?'Umsetzung fortsetzen':'Umsetzung starten')+'</button>':'')
    +'</footer>';
}

function renderDiff(patch){
  return '<pre class="ds-diff">'+String(patch||'').split('\n').map(function(line){
    var cls=line.indexOf('diff --git')===0?'is-file':line.indexOf('@@')===0?'is-hunk':(line.charAt(0)==='+'&&line.indexOf('+++')!==0)?'is-add':(line.charAt(0)==='-'&&line.indexOf('---')!==0)?'is-del':'';
    return '<span class="'+cls+'">'+esc(line)+'</span>';
  }).join('\n')+'</pre>';
}

function isStepExpanded(step){
  if(step.status==='running')return true;
  if(Object.prototype.hasOwnProperty.call(ui.expandedSteps,step.id))return !!ui.expandedSteps[step.id];
  return step.status==='failed';
}

function renderExecutionStage(session){
  var plan=session.plan,exec=session.execution||{commits:[]};
  var runner=runners[session.id];
  var running=!!runner&&runner.kind==='execution';
  var interrupted=!runner&&session.status==='executing';
  var stepsHtml=plan.steps.map(function(step,index){
    var expanded=isStepExpanded(step);
    var attr=' data-step-id="'+esc(step.id)+'"';
    var duration=step.startedAt?formatDuration((step.finishedAt||Date.now())-step.startedAt):'';
    var body='';
    if(expanded){
      body+='<div class="ds-exec-body">';
      if(step.phases&&step.phases.length)body+='<div class="ds-subphases">'+step.phases.map(function(phase){
        return '<span class="ds-subphase is-'+phase.status+'" title="'+esc(phase.detail||'')+'">'+icon(stepStatusIcon(phase.status),phase.status==='active'?'ds-spin':'')+esc(phase.title)+(phase.detail?'<small>'+esc(clip(phase.detail,60))+'</small>':'')+'</span>';
      }).join('')+'</div>';
      body+='<p class="ds-exec-desc">'+esc(step.description)+'</p>';
      if(step.summary)body+='<p class="ds-exec-summary">'+icon('smart_toy')+esc(step.summary)+'</p>';
      if(step.lastError)body+='<p class="ds-error">'+icon('error')+esc(step.lastError)+'</p>';
      if(step.edits&&step.edits.length)body+='<ul class="ds-file-list">'+step.edits.map(function(edit){
        return '<li>'+icon(edit.op==='delete'?'delete':edit.op==='write'?'note_add':'edit')+'<code>'+esc(edit.path)+'</code><small>'+esc({replace:'Ersetzen',write:'Schreiben',delete:'Löschen'}[edit.op]||edit.op)+(edit.lines?' · '+edit.lines+' Zeilen':'')+'</small></li>';
      }).join('')+'</ul>';
      if(step.diff&&step.diff.patch)body+='<details class="ds-diff-wrap" data-ds-keep="diff-'+esc(step.id)+'"><summary>'+icon('difference')+'Diff: +'+step.diff.added+' / −'+step.diff.removed+' in '+step.diff.files.length+' Dateien'+(step.diff.patchTruncated?' (gekürzt)':'')+'</summary>'+renderDiff(step.diff.patch)+'</details>';
      if(step.output)body+='<details class="ds-diff-wrap" data-ds-keep="out-'+esc(step.id)+'"><summary>'+icon('data_object')+'KI-Rohantwort</summary><pre class="ds-raw">'+esc(step.output)+'</pre></details>';
      if(!runner&&(step.status==='failed'||step.status==='pending'))body+='<div class="ds-actions-inline">'
        +(step.status==='failed'?'<button type="button" class="btn btn-primary" data-ds-action="retry-step"'+attr+'>'+icon('refresh')+'Schritt wiederholen</button>':'')
        +'<button type="button" class="btn btn-secondary" data-ds-action="skip-step"'+attr+'>'+icon('skip_next')+'Überspringen</button>'
        +'<button type="button" class="btn btn-secondary" data-ds-action="stage" data-stage="plan">'+icon('edit')+'Schritt bearbeiten</button></div>';
      body+='</div>';
    }
    return '<li class="ds-exec-step is-'+esc(step.status)+(expanded?' is-expanded':'')+'">'
      +'<div class="ds-exec-head"><button type="button" class="ds-exec-toggle" data-ds-action="toggle-step"'+attr+' aria-expanded="'+expanded+'">'
      +'<span class="ds-exec-icon">'+icon(stepStatusIcon(step.status),step.status==='running'?'ds-spin':'')+'</span>'
      +'<span class="ds-exec-num">'+(index+1)+'</span><span class="ds-exec-title">'+esc(step.title)+'<small>'+esc(step.type)+(step.attempts>1?' · '+step.attempts+' Versuche':'')+'</small></span></button>'
      +(step.commit?'<a class="ds-sha" href="'+esc(step.commit.url)+'" target="_blank" rel="noopener noreferrer" title="Commit auf GitHub öffnen">'+icon(step.commit.pushed?'cloud_done':'commit')+esc(step.commit.sha.slice(0,7))+'</a>':'')
      +(step.diff?'<span class="ds-diffstat"><span class="is-add">+'+step.diff.added+'</span> <span class="is-del">−'+step.diff.removed+'</span></span>':'')
      +'<span class="ds-exec-time">'+(step.status==='running'?'<span data-ds-since="'+step.startedAt+'">'+duration+'</span>':esc(duration))+'</span>'
      +iconButton('toggle-step',expanded?'expand_less':'expand_more',expanded?'Details ausblenden':'Details anzeigen',attr)+'</div>'+body+'</li>';
  }).join('');
  var controls='';
  if(running){
    controls='<button type="button" class="btn btn-secondary" data-ds-action="pause"'+(runner.pauseRequested?' disabled':'')+'>'+icon('pause_circle')+(runner.pauseRequested?'Pausiert nach diesem Schritt …':'Nach diesem Schritt pausieren')+'</button>'
      +'<button type="button" class="btn btn-secondary ds-danger" data-ds-action="stop">'+icon('stop_circle')+'Sofort stoppen</button>';
  }else if(session.status!=='completed'){
    controls=(interrupted?'<span class="ds-hint">'+icon('info')+'Der Lauf wurde unterbrochen (z. B. durch Neuladen der Seite).</span>':'')
      +'<button type="button" class="btn btn-secondary" data-ds-action="stage" data-stage="plan">'+icon('edit')+'Plan bearbeiten</button>'
      +'<button type="button" class="btn btn-primary" data-ds-action="start-execution">'+icon('play_arrow')+'Fortsetzen</button>';
  }
  return '<div class="ds-exec-head-bar">'
    +'<span class="ds-branch">'+icon('fork_right')+'<a href="'+esc(branchUrl(session,session.settings.baseBranch))+'" target="_blank" rel="noopener noreferrer">'+esc(session.settings.baseBranch)+'</a> → <a href="'+esc(branchUrl(session,session.settings.workBranch))+'" target="_blank" rel="noopener noreferrer">'+esc(session.settings.workBranch)+'</a></span>'
    +'<span>'+icon('commit')+exec.commits.length+' Commits</span>'
    +(exec.pushPending?'<span class="ds-warn-text">'+icon('cloud_off')+'Push ausstehend</span>':'')
    +'<a href="'+esc(compareUrl(session))+'" target="_blank" rel="noopener noreferrer">'+icon('compare_arrows')+'Vergleich auf GitHub</a>'
    +'</div>'
    +'<ol class="ds-exec-steps">'+stepsHtml+'</ol>'
    +'<footer class="ds-actions">'+controls+'</footer>';
}

function renderDoneStage(session){
  var plan=session.plan,exec=session.execution||{commits:[]};
  var files={},added=0,removed=0;
  plan.steps.forEach(function(step){
    if(!step.diff)return;
    added+=step.diff.added;removed+=step.diff.removed;
    step.diff.files.forEach(function(file){files[file.path]=true;});
  });
  var duration=exec.startedAt&&exec.finishedAt?formatDuration(new Date(exec.finishedAt)-new Date(exec.startedAt)):'–';
  function metric(name,value,label){return '<div class="ds-metric">'+icon(name)+'<strong>'+esc(value)+'</strong><span>'+esc(label)+'</span></div>';}
  return '<div class="ds-stage-intro is-success">'+icon('verified')+'<div><h3>Entwicklung abgeschlossen'+(session.knowledgeReview&&session.knowledgeReview.status==='pending'?' – Projektwissen prüfen':'')+'</h3><p>'+esc(plan.title||session.title)+' wurde in '+plan.steps.filter(function(step){return step.status==='done';}).length+' von '+plan.steps.length+' Schritten umgesetzt.</p></div></div>'
    +renderKnowledgeReview(session)
    +'<div class="ds-metrics">'+metric('commit',exec.commits.length,'Commits')+metric('description',Object.keys(files).length,'Dateien')+metric('add','+'+added,'Zeilen hinzugefügt')+metric('remove','−'+removed,'Zeilen entfernt')+metric('timer',duration,'Laufzeit')+'</div>'
    +'<section class="ds-card"><h4>'+icon('link')+'Ergebnisse</h4><ul class="ds-link-list">'
    +'<li>'+icon('fork_right')+'<a href="'+esc(branchUrl(session,session.settings.workBranch))+'" target="_blank" rel="noopener noreferrer">Branch '+esc(session.settings.workBranch)+'</a></li>'
    +'<li>'+icon('compare_arrows')+'<a href="'+esc(compareUrl(session))+'" target="_blank" rel="noopener noreferrer">Änderungen gegenüber '+esc(session.settings.baseBranch)+'</a></li>'
    +(exec.pullRequest&&exec.pullRequest.url?'<li>'+icon('merge')+'<a href="'+esc(exec.pullRequest.url)+'" target="_blank" rel="noopener noreferrer">Pull Request #'+esc(exec.pullRequest.number)+'</a></li>'
      :(exec.pullRequestError?'<li class="ds-error">'+icon('error')+'<span>'+esc(/^Pull Request/i.test(exec.pullRequestError)?exec.pullRequestError:'Pull Request fehlgeschlagen: '+exec.pullRequestError)+'</span><button type="button" class="btn btn-secondary" data-ds-action="retry-pr"'+(isRunning(session)?' disabled':'')+'>'+icon('refresh')+'Erneut versuchen</button></li>':''))
    +(exec.docsCommit?'<li>'+icon('article')+'<a href="'+esc(exec.docsCommit.url)+'" target="_blank" rel="noopener noreferrer">Entwicklungsprotokoll '+esc(exec.docsCommit.path)+'</a></li>':'')
    +'</ul></section>'
    +'<section class="ds-card"><h4>'+icon('commit')+'Commits</h4><ul class="ds-file-list">'+exec.commits.map(function(commit){
      return '<li>'+icon('commit')+'<a class="ds-sha" href="'+esc(commitUrl(session,commit.sha))+'" target="_blank" rel="noopener noreferrer">'+esc(commit.sha.slice(0,7))+'</a><span>'+esc(commit.title)+'</span></li>';
    }).join('')+'</ul></section>'
    +'<section class="ds-card"><h4>'+icon('sticky_note_2')+'Erkenntnisse & Notizen</h4><textarea rows="4" data-ds-field="notes">'+esc(session.notes)+'</textarea></section>'
    +'<footer class="ds-actions"><button type="button" class="btn btn-secondary" data-ds-action="download-report">'+icon('download')+'Bericht (Markdown)</button>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="stage" data-stage="execution">'+icon('construction')+'Schritte ansehen</button>'
    +'<button type="button" class="btn btn-primary" data-ds-action="new">'+icon('add')+'Neue Entwicklung</button></footer>';
}

function renderKnowledgeReview(session){
  var review=session.knowledgeReview;
  var running=isRunning(session);
  var head='<section class="ds-card ds-kp" id="ds-knowledge-review"><h4>'+icon('neurology')+'Projektwissen aktualisieren'
    +(review&&review.proposals&&review.proposals.length?'<span class="ds-count">'+review.proposals.length+'</span>':'')+'</h4>';
  var rerun='<button type="button" class="btn btn-secondary" data-ds-action="kp-rerun"'+(running||ui.knowledgeApplying?' disabled':'')+'>'+icon('refresh')+'Neu prüfen</button>';
  if(!review)return head+'<p class="ds-hint">Noch nicht geprüft.</p><div class="ds-actions-inline">'+rerun+'</div></section>';
  if(review.status==='running')return head+'<p class="ds-kp-state">'+icon('progress_activity','ds-spin')+'Die KI vergleicht die Änderungen mit dem Projektwissen …</p></section>';
  if(review.status==='error')return head+'<p class="ds-error">'+icon('error')+esc(review.error||'Prüfung fehlgeschlagen.')+'</p><div class="ds-actions-inline">'+rerun+'</div></section>';
  if(review.status==='none')return head+'<p class="ds-kp-state is-ok">'+icon('check_circle')+'Keine Änderungen am Projektwissen nötig.</p>'+(review.summary?'<p class="ds-hint">'+esc(review.summary)+'</p>':'')+'<div class="ds-actions-inline">'+rerun+'</div></section>';
  var counts={accepted:0,rejected:0,pending:0};
  review.proposals.forEach(function(proposal){counts[proposal.decision]++;});
  if(review.status==='applied'){
    return head+'<p class="ds-kp-state is-ok">'+icon('check_circle')+counts.accepted+' Änderung(en) übernommen, '+counts.rejected+' abgelehnt'
      +(review.appliedAt?' · '+esc(formatDateTime(review.appliedAt)):'')+'.</p>'
      +(review.savedDocuments&&review.savedDocuments.length?'<p class="ds-hint">Gespeichert in: '+esc(review.savedDocuments.join(', '))+' (mit Versionsverlauf)</p>':'')
      +'<details data-ds-keep="kp-applied"><summary>Entscheidungen anzeigen</summary><ul class="ds-kp-done">'+review.proposals.map(function(proposal){
        return '<li class="is-'+proposal.decision+'">'+icon(proposal.decision==='accepted'?'check':'close')+'<span><strong>'+esc(KNOWLEDGE_ACTIONS[proposal.action])+'</strong> '+esc(proposal.docName)+' › '+esc(proposal.section)+'<small>'+esc(clip(proposal.proposed||proposal.current,200))+'</small></span></li>';
      }).join('')+'</ul></details><div class="ds-actions-inline">'+rerun+'</div></section>';
  }
  var busy=ui.knowledgeApplying||running;
  var items=review.proposals.map(function(proposal){
    var attr=' data-kp-id="'+esc(proposal.id)+'"';
    var edited=proposal.proposed!==proposal.original;
    return '<li class="ds-kp-item is-'+proposal.decision+'">'
      +'<div class="ds-kp-head"><span class="ds-kp-badge is-'+proposal.action+'">'+esc(KNOWLEDGE_ACTIONS[proposal.action])+'</span>'
      +'<span class="ds-kp-target">'+icon('description')+esc(proposal.docName)+' <span aria-hidden="true">›</span> '+esc(proposal.section)+'</span>'
      +'<span class="ds-kp-decide">'
      +'<button type="button" class="ds-kp-btn is-accept'+(proposal.decision==='accepted'?' is-active':'')+'" data-ds-action="kp-accept"'+attr+(busy?' disabled':'')+' aria-pressed="'+(proposal.decision==='accepted')+'">'+icon('check')+'Übernehmen</button>'
      +'<button type="button" class="ds-kp-btn is-reject'+(proposal.decision==='rejected'?' is-active':'')+'" data-ds-action="kp-reject"'+attr+(busy?' disabled':'')+' aria-pressed="'+(proposal.decision==='rejected')+'">'+icon('close')+'Ablehnen</button>'
      +'</span></div>'
      +(proposal.reason?'<p class="ds-kp-reason">'+icon('info')+esc(proposal.reason)+'</p>':'')
      +(!proposal.currentFound?'<p class="ds-kp-warn">'+icon('warning')+'Die bisherige Stelle wurde im Dokument nicht gefunden – der neue Text wird im Abschnitt ergänzt.</p>':'')
      +'<div class="ds-kp-compare">'
      +(proposal.current?'<div class="ds-kp-old"><span>'+(proposal.action==='remove'?'Wird entfernt':'Bisher')+'</span><pre>'+esc(proposal.current)+'</pre></div>':'')
      +(proposal.action!=='remove'?'<label class="ds-kp-new"><span>'+(proposal.current?'Neu':'Wird ergänzt')+' <small>(bearbeitbar)</small>'+(edited?' <em>bearbeitet</em>':'')+'</span>'
        +'<textarea rows="'+Math.min(10,Math.max(2,proposal.proposed.split('\n').length+1))+'" data-ds-field="kp-proposed"'+attr+(busy?' disabled':'')+'>'+esc(proposal.proposed)+'</textarea></label>':'')
      +'</div>'
      +(edited?'<button type="button" class="ds-kp-reset" data-ds-action="kp-reset"'+attr+'>'+icon('undo')+'KI-Vorschlag wiederherstellen</button>':'')
      +'</li>';
  }).join('');
  return head
    +(review.summary?'<p class="ds-kp-summary">'+esc(review.summary)+'</p>':'')
    +'<div class="ds-kp-toolbar"><span class="ds-kp-counts"><span class="is-accepted">'+counts.accepted+' übernehmen</span><span class="is-rejected">'+counts.rejected+' ablehnen</span><span class="is-pending">'+counts.pending+' offen</span></span>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="kp-accept-all"'+(busy?' disabled':'')+'>'+icon('done_all')+'Alle übernehmen</button>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="kp-reject-all"'+(busy?' disabled':'')+'>'+icon('block')+'Alle ablehnen</button></div>'
    +'<ol class="ds-kp-list">'+items+'</ol>'
    +'<div class="ds-actions-inline ds-kp-footer">'+rerun
    +'<button type="button" class="btn btn-primary" data-ds-action="kp-apply"'+(busy?' disabled':'')+'>'+icon(ui.knowledgeApplying?'progress_activity':'save',ui.knowledgeApplying?'ds-spin':'')
    +(ui.knowledgeApplying?'Wird gespeichert …':'Entscheidungen anwenden ('+counts.accepted+' übernehmen)')+'</button></div></section>';
}

function renderSide(session){
  var filters=[['all','Alle'],['ai','KI'],['git','Git'],['file','Dateien'],['problems','Probleme']];
  var entries=session.log.filter(logPassesFilter).slice(-LOG_RENDER_LIMIT);
  return '<aside class="ds-side">'
    +'<details class="ds-live" data-ds-keep="live" open><summary>'+icon('stream')+'KI-Live-Ausgabe <span id="ds-live-meta" class="ds-live-meta"></span></summary><pre id="ds-live-text" class="ds-live-text"></pre></details>'
    +'<div class="ds-log-head"><h4>'+icon('receipt_long')+'Protokoll <span id="ds-log-count" class="ds-count">'+session.log.length+'</span></h4>'
    +'<div class="ds-log-tools">'+filters.map(function(item){return '<button type="button" class="ds-filter'+(ui.logFilter===item[0]?' is-active':'')+'" data-ds-action="log-filter" data-filter="'+item[0]+'">'+item[1]+'</button>';}).join('')
    +'<label class="ds-verbose" title="Zeigt vollständige Prompts und KI-Antworten"><input type="checkbox" data-ds-action="toggle-verbose"'+(ui.verbose?' checked':'')+'>Verbose</label>'
    +iconButton('copy-log','content_copy','Protokoll kopieren')+'</div></div>'
    +'<ol id="ds-log-list" class="ds-log-list">'+entries.map(logEntryHtml).join('')+'</ol>'
    +'</aside>';
}

function renderListView(){
  var projectId=ui.projectId;
  var saved=ui.listCache[projectId];
  var memory=Object.keys(sessions).map(function(id){return sessions[id];}).filter(function(session){return session.projectId===projectId;});
  var items=memory.map(function(session){
    var steps=session.plan?session.plan.steps:[];
    return {id:session.id,title:session.title||'Neue Entwicklung',request:session.request,status:session.status,updatedAt:session.updatedAt,
      stepCount:steps.length,doneCount:steps.filter(function(step){return step.status==='done';}).length,workBranch:session.settings.workBranch,live:true};
  });
  if(Array.isArray(saved))saved.forEach(function(item){if(!items.some(function(entry){return entry.id===item.id;}))items.push(item);});
  items.sort(function(a,b){return String(b.updatedAt||'').localeCompare(String(a.updatedAt||''));});
  var body;
  if(ui.listLoading&&!items.length)body='<p class="ds-empty">'+icon('progress_activity','ds-spin')+'Gespeicherte Entwicklungen werden geladen …</p>';
  else if(saved&&saved.error&&!items.length)body='<p class="ds-error">'+icon('error')+esc(saved.error)+'</p>';
  else if(!items.length)body='<p class="ds-empty">Noch keine Entwicklungen für dieses Projekt.</p>';
  else body='<ul class="ds-session-list">'+items.map(function(item){
    var running=!!runners[item.id];
    return '<li class="ds-session-item'+(running?' is-running':'')+'">'
      +'<div class="ds-session-main"><strong>'+esc(item.title)+'</strong>'+statusBadge(running&&sessions[item.id]?sessions[item.id].status:item.status)
      +'<p>'+esc(clip(item.request,220))+'</p>'
      +'<small>'+(item.stepCount?item.doneCount+'/'+item.stepCount+' Schritte · ':'')+(item.workBranch?esc(item.workBranch)+' · ':'')+'Stand '+esc(formatDateTime(item.updatedAt))+'</small></div>'
      +'<div class="ds-session-actions"><button type="button" class="btn btn-primary" data-ds-action="open-session" data-id="'+esc(item.id)+'">'+icon('open_in_new')+'Öffnen</button>'
      +(running?'':'<button type="button" class="btn btn-secondary ds-danger" data-ds-action="delete-session" data-id="'+esc(item.id)+'">'+icon('delete')+'Löschen</button>')
      +'</div></li>';
  }).join('')+'</ul>';
  return renderHeader(null)
    +'<div class="ds-body ds-body-single"><section class="ds-main"><div class="ds-stage-intro">'+icon('history')+'<div><h3>Entwicklungen dieses Projekts</h3><p>Gespeicherte Planungen mit Analyse, Plan, Notizen und vollständigem Protokoll. Öffnen, um weiterzuplanen oder die Umsetzung fortzusetzen.</p></div></div>'
    +'<div class="ds-actions ds-actions-start"><button type="button" class="btn btn-primary" data-ds-action="new">'+icon('add')+'Neue Entwicklung</button>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="list">'+icon('refresh')+'Aktualisieren</button></div>'
    +body+'</section></div>';
}

function scheduleLive(session){
  if(liveTimer)return;
  liveTimer=setTimeout(function(){liveTimer=null;renderLive(session);updateProgress(session);},150);
}

function renderLive(session){
  if(typeof document==='undefined'||!ui.open||ui.minimized||ui.sessionId!==session.id)return;
  var pre=document.getElementById('ds-live-text'),meta=document.getElementById('ds-live-meta');
  if(!pre)return;
  var live=session.live;
  var stick=pre.scrollHeight-pre.scrollTop-pre.clientHeight<30;
  pre.textContent=live?(live.text.length>16000?'…'+live.text.slice(-16000):live.text)||'Warte auf erste Antwort der KI …':'Keine laufende KI-Anfrage.';
  pre.classList.toggle('is-idle',!live);
  if(stick)pre.scrollTop=pre.scrollHeight;
  if(meta)meta.textContent=live?live.purpose+' · '+formatChars(live.chars||0)+(live.done?' · fertig':''):'';
}

function renderDock(){
  if(typeof document==='undefined'||!document.body)return;
  var dock=ensureDock();
  var visible=Object.keys(sessions).map(function(id){return sessions[id];}).filter(function(session){
    var shownInWindow=ui.open&&!ui.minimized&&ui.view==='session'&&ui.sessionId===session.id;
    return !shownInWindow&&(runners[session.id]||(ui.open&&ui.minimized&&ui.sessionId===session.id));
  });
  dock.hidden=!visible.length;
  dock.innerHTML=visible.map(function(session){
    var progress=session.progress||computeProgress(session);
    var running=!!runners[session.id];
    return '<button type="button" class="ds-dock-item'+(running?' is-running':'')+' is-'+esc(session.status)+'" data-ds-dock="'+esc(session.id)+'" title="KI-Entwicklung öffnen">'
      +icon(running?'progress_activity':'smart_toy',running?'ds-spin':'')
      +'<span class="ds-dock-text"><strong>'+esc(clip(session.projectTitle,24))+' · '+esc(clip(session.title||'Neue Entwicklung',36))+'</strong><small>'+esc(progress.label||STATUS_LABELS[session.status]||'')+'</small></span>'
      +'<span class="ds-dock-bar"><span style="width:'+progress.percent+'%"></span></span><span class="ds-dock-pct">'+progress.percent+'%</span>'
      +icon('open_in_full','ds-dock-open')+'</button>';
  }).join('');
}

function updateSaveIndicator(session,error){
  if(typeof document==='undefined'||ui.sessionId!==session.id)return;
  var element=document.getElementById('ds-save-indicator');
  if(!element)return;
  element.textContent=error?'Speichern fehlgeschlagen':(ui.savedAt[session.id]?'Gespeichert '+formatTime(ui.savedAt[session.id]):'');
  element.classList.toggle('is-error',!!error);
}

function tickClock(){
  var anyRunning=Object.keys(runners).length>0;
  if(!anyRunning){clearInterval(clockTimer);clockTimer=null;return;}
  Array.prototype.forEach.call(document.querySelectorAll('[data-ds-since]'),function(element){
    element.textContent=formatDuration(Date.now()-Number(element.getAttribute('data-ds-since')));
  });
}

/* ---------- interaction ---------- */

function download(name,text,type){
  var blob=new Blob([text],{type:type||'text/plain;charset=utf-8'});
  var link=document.createElement('a');
  link.href=URL.createObjectURL(blob);link.download=name;
  document.body.appendChild(link);link.click();
  setTimeout(function(){URL.revokeObjectURL(link.href);link.remove();},500);
}

function findProposal(session,id){
  return session&&session.knowledgeReview?(session.knowledgeReview.proposals||[]).find(function(item){return item.id===id;}):null;
}

function findStep(session,stepId){
  return session&&session.plan?session.plan.steps.find(function(step){return step.id===stepId;}):null;
}

async function loadList(projectId){
  ui.listLoading=true;render();
  try{
    var data=await api('GET','/api/dev/sessions?projectId='+encodeURIComponent(projectId));
    ui.listCache[projectId]=data.sessions||[];
  }catch(error){ui.listCache[projectId]={error:'Gespeicherte Entwicklungen konnten nicht geladen werden: '+error.message};}
  ui.listLoading=false;
  render();
  return ui.listCache[projectId];
}

async function openSavedSession(sessionId){
  if(!sessions[sessionId]){
    var data=await api('GET','/api/dev/session?projectId='+encodeURIComponent(ui.projectId)+'&sessionId='+encodeURIComponent(sessionId));
    sessions[sessionId]=normalizeSession(data.session);
    sessions[sessionId].progress=computeProgress(sessions[sessionId]);
    ui.savedAt[sessionId]=sessions[sessionId].updatedAt;
  }
  ui.sessionId=sessionId;ui.view='session';ui.stageView='';
  render();
}

function newSession(){
  var project=getProject(ui.projectId);
  if(!project){toast('Projekt nicht gefunden.',true);return;}
  var session=createSession(project);
  sessions[session.id]=session;
  ui.sessionId=session.id;ui.view='session';ui.stageView='';
  loadBranches(session);
  render();
}

async function loadBranches(session){
  if(!session.repo||ui.branches[session.projectId])return;
  ui.branches[session.projectId]=[];
  try{
    var headers={};var token=githubToken();if(token)headers['X-GitHub-Token']=token;
    var response=await fetch('/api/github/branches?owner='+encodeURIComponent(session.repo.owner)+'&repo='+encodeURIComponent(session.repo.repo),{headers:headers,credentials:'same-origin'});
    var data=await response.json();
    if(Array.isArray(data)){
      ui.branches[session.projectId]=data.map(function(item){return String(item&&item.name||'');}).filter(Boolean);
      render();
    }
  }catch(_err){}
}

function moveStep(session,stepId,delta){
  var steps=session.plan.steps,index=steps.findIndex(function(step){return step.id===stepId;}),target=index+delta;
  if(index<0||target<0||target>=steps.length)return;
  var moved=steps.splice(index,1)[0];
  steps.splice(target,0,moved);
  session.plan.revisions.push({at:nowIso(),by:'user',text:'Schritt „'+moved.title+'“ verschoben ('+(index+1)+' → '+(target+1)+')'});
  log(session,'info','Plan','Schritt „'+moved.title+'“ von Position '+(index+1)+' nach '+(target+1)+' verschoben.');
  syncTaskSoon(session,500);render();
}

function handleAction(action,target){
  var session=currentSession();
  var stepId=target.getAttribute('data-step-id');
  switch(action){
    case 'close':ui.open=false;render();return;
    case 'minimize':ui.minimized=true;render();return;
    case 'maximize':ui.maximized=!ui.maximized;render();return;
    case 'list':ui.view='list';render();loadList(ui.projectId);return;
    case 'new':newSession();return;
    case 'open-session':
      openSavedSession(target.getAttribute('data-id')).catch(function(error){toast('Sitzung konnte nicht geöffnet werden: '+error.message,true);});
      return;
    case 'delete-session':{
      var id=target.getAttribute('data-id');
      if(runners[id]||!window.confirm('Diese Entwicklung samt Protokoll und Arbeitskopie auf dem Server löschen? Bereits gepushte Branches bleiben auf GitHub erhalten.'))return;
      api('DELETE','/api/dev/session?projectId='+encodeURIComponent(ui.projectId)+'&sessionId='+encodeURIComponent(id)).then(function(){
        delete sessions[id];clearTimeout(saveTimers[id]);
        if(ui.sessionId===id)ui.sessionId='';
        toast('Entwicklung gelöscht.');
        loadList(ui.projectId);
      }).catch(function(error){toast('Löschen fehlgeschlagen: '+error.message,true);});
      return;
    }
  }
  if(!session)return;
  switch(action){
    case 'save':saveSession(session,true).catch(function(){});return;
    case 'download-log':download('ki-entwicklung-'+slugify(session.title)+'-protokoll.log',logAsText(session));return;
    case 'download-report':download('ki-entwicklung-'+slugify(session.title)+'.md',buildReport(session),'text/markdown;charset=utf-8');return;
    case 'copy-log':
      if(navigator.clipboard)navigator.clipboard.writeText(logAsText(session)).then(function(){toast('Protokoll kopiert.');},function(){toast('Kopieren nicht möglich.',true);});
      return;
    case 'stage':ui.stageView=target.getAttribute('data-stage');render();return;
    case 'log-filter':ui.logFilter=target.getAttribute('data-filter');render();return;
    case 'start-planning':
      if(session.plan&&!window.confirm('Analyse und Planung neu starten? Der aktuelle Plan wird ersetzt.'))return;
      runPlanning(session);return;
    case 'stop':stopRunner(session);render();return;
    case 'pause':{
      var runner=runners[session.id];
      if(runner){runner.pauseRequested=true;log(session,'warn','Steuerung','Pause angefordert – die Umsetzung hält nach dem laufenden Schritt an.');}
      render();return;
    }
    case 'start-execution':runExecution(session);return;
    case 'retry-pr':retryPullRequest(session);return;
    case 'open-task':openTask(session);return;
    case 'kp-accept':case 'kp-reject':{
      var proposal=findProposal(session,target.getAttribute('data-kp-id'));
      if(proposal){
        var decision=action==='kp-accept'?'accepted':'rejected';
        proposal.decision=proposal.decision===decision?'pending':decision;
        log(session,'info','Projektwissen',(proposal.decision==='pending'?'Entscheidung zurückgesetzt':proposal.decision==='accepted'?'Übernehmen':'Ablehnen')+': '+KNOWLEDGE_ACTIONS[proposal.action]+' in „'+proposal.docName+'“ › '+proposal.section);
        scheduleSave(session);render();
      }
      return;
    }
    case 'kp-accept-all':case 'kp-reject-all':
      (session.knowledgeReview&&session.knowledgeReview.proposals||[]).forEach(function(item){item.decision=action==='kp-accept-all'?'accepted':'rejected';});
      log(session,'info','Projektwissen',action==='kp-accept-all'?'Alle Vorschläge zum Übernehmen markiert.':'Alle Vorschläge abgelehnt.');
      scheduleSave(session);render();return;
    case 'kp-reset':{
      var reset=findProposal(session,target.getAttribute('data-kp-id'));
      if(reset){reset.proposed=reset.original;scheduleSave(session);render();}
      return;
    }
    case 'kp-apply':applyKnowledgeDecisions(session);return;
    case 'kp-rerun':
      if(session.knowledgeReview&&session.knowledgeReview.status==='pending'&&!window.confirm('Neu prüfen verwirft die aktuellen Vorschläge und Entscheidungen. Fortfahren?'))return;
      rerunKnowledgeReview(session);return;
    case 'retry-step':{
      var retry=findStep(session,stepId);
      if(retry){retry.status='pending';retry.lastError='';log(session,'info','Steuerung','Schritt „'+retry.title+'“ wird wiederholt.');}
      runExecution(session);return;
    }
    case 'skip-step':{
      var skip=findStep(session,stepId);
      if(!skip||!window.confirm('Schritt „'+skip.title+'“ überspringen? Er wird nicht umgesetzt.'))return;
      skip.status='skipped';skip.summary='Vom Nutzer übersprungen.';skip.lastError='';
      log(session,'warn','Steuerung','Schritt „'+skip.title+'“ übersprungen.');
      scheduleSave(session,true);syncTaskSoon(session,500);render();return;
    }
    case 'toggle-step':{
      var toggled=findStep(session,stepId);
      if(toggled)ui.expandedSteps[stepId]=!isStepExpanded(toggled);
      render();return;
    }
    case 'step-up':moveStep(session,stepId,-1);return;
    case 'step-down':moveStep(session,stepId,1);return;
    case 'step-delete':{
      var removed=findStep(session,stepId);
      if(!removed||!window.confirm('Schritt „'+removed.title+'“ aus dem Plan entfernen?'))return;
      session.plan.steps=session.plan.steps.filter(function(step){return step.id!==stepId;});
      session.plan.revisions.push({at:nowIso(),by:'user',text:'Schritt „'+removed.title+'“ entfernt'});
      log(session,'info','Plan','Schritt „'+removed.title+'“ entfernt.');
      syncTaskSoon(session,500);render();return;
    }
    case 'step-add':{
      var step=normalizeStep({title:'Neuer Schritt',description:''},session.plan.steps.length);
      session.plan.steps.push(step);
      session.plan.revisions.push({at:nowIso(),by:'user',text:'Schritt hinzugefügt'});
      log(session,'info','Plan','Neuer Schritt hinzugefügt.');
      render();
      setTimeout(function(){var input=document.querySelector('[data-ds-field="step-title"][data-step-id="'+step.id+'"]');if(input){input.focus();input.select();}},50);
      return;
    }
    case 'step-ai':stepAiOpen[stepId]=!stepAiOpen[stepId];render();
      setTimeout(function(){var input=document.getElementById('ds-step-ai-'+stepId);if(input)input.focus();},50);
      return;
    case 'refine-step':{
      var input=document.getElementById('ds-step-ai-'+stepId);
      stepAiOpen[stepId]=false;
      reviseStep(session,stepId,input?input.value:'');return;
    }
    case 'revise-plan':{
      var instruction=document.getElementById('ds-plan-instruction');
      revisePlan(session,instruction?instruction.value:'');return;
    }
  }
}

function handleField(target){
  var session=currentSession();
  if(!session)return;
  var field=target.getAttribute('data-ds-field');
  var value=target.type==='checkbox'?target.checked:target.value;
  if(field==='request'||field==='title'){
    session[field]=String(value);
    if(!session.settings.workBranchManual&&!session.execution){
      session.settings.workBranch=defaultWorkBranch(session);
      var branch=document.getElementById('ds-workbranch');
      if(branch)branch.value=session.settings.workBranch;
    }
    var start=document.querySelector('[data-ds-action="start-planning"]');
    if(start&&field==='request')start.disabled=!session.request.trim()||!session.repo||isRunning(session);
  }else if(field.indexOf('setting-')===0){
    var key=field.slice(8);
    if(typeof DEFAULT_SETTINGS[key]==='number'){
      var number=Number(value);
      if(isFinite(number)&&number>=0)session.settings[key]=Math.round(number);
    }else session.settings[key]=typeof DEFAULT_SETTINGS[key]==='boolean'?!!value:String(value).trim();
    if(key==='workBranch')session.settings.workBranchManual=true;
  }else if(field==='kp-proposed'){
    var proposal=findProposal(session,target.getAttribute('data-kp-id'));
    if(!proposal)return;
    proposal.proposed=String(value);
    if(proposal.decision==='pending')proposal.decision='accepted';
    var item=target.closest('.ds-kp-item');
    if(item&&!item.classList.contains('is-accepted')){render();}
    scheduleSave(session);
    return;
  }else if(field==='notes'){
    session.notes=String(value);
  }else if(field.indexOf('plan-')===0&&session.plan){
    var planKey=field.slice(5);
    session.plan[planKey]=planKey==='title'||planKey==='summary'?String(value):String(value).split('\n').map(function(line){return line.trim();}).filter(Boolean);
  }else if(field.indexOf('step-')===0){
    var step=findStep(session,target.getAttribute('data-step-id'));
    if(!step)return;
    var stepKey=field.slice(5);
    if(stepKey==='files')step.files=String(value).split('\n').map(cleanPath).filter(Boolean);
    else if(stepKey==='acceptance')step.acceptance=String(value).split('\n').map(function(line){return line.trim();}).filter(Boolean);
    else step[stepKey]=String(value);
  }
  if(field.indexOf('setting-')!==0)syncTaskSoon(session);
  scheduleSave(session);
}

function bindRoot(root){
  root.addEventListener('click',function(event){
    var target=event.target.closest('[data-ds-action]');
    if(!target||!root.contains(target)||target.disabled)return;
    var action=target.getAttribute('data-ds-action');
    if(action==='toggle-verbose')return;
    event.preventDefault();
    handleAction(action,target);
  });
  root.addEventListener('input',function(event){
    if(event.target.hasAttribute('data-ds-field'))handleField(event.target);
  });
  root.addEventListener('change',function(event){
    var target=event.target;
    if(target.getAttribute('data-ds-action')==='toggle-verbose'){ui.verbose=target.checked;render();return;}
    if(target.hasAttribute('data-ds-field')&&(target.type==='checkbox'||target.tagName==='SELECT'))handleField(target);
    if(target.hasAttribute('data-ai-provider-select'))setTimeout(render,0);
  });
  root.addEventListener('keydown',function(event){
    if(event.key==='Escape'){ui.minimized=true;render();}
    if(event.key==='Enter'&&event.target.id&&event.target.id.indexOf('ds-step-ai-')===0){
      event.preventDefault();
      handleAction('refine-step',{getAttribute:function(name){return name==='data-step-id'?event.target.id.slice('ds-step-ai-'.length):null;}});
    }
  });
}

/* ---------- public entry ---------- */

function open(projectId){
  if(!isAdmin()){toast('Die KI-Entwicklung steht nur Administratoren zur Verfügung.',true);return;}
  var project=getProject(projectId);
  if(!project){toast('Projekt nicht gefunden.',true);return;}
  if(!githubOf(project))toast('Hinweis: Am Projekt ist kein GitHub-Repository hinterlegt – die Umsetzung benötigt ein Repository.',true);
  ui.open=true;ui.minimized=false;ui.projectId=String(project.id);ui.stageView='';
  var current=currentSession();
  if(!current||current.projectId!==ui.projectId){
    var inMemory=Object.keys(sessions).map(function(id){return sessions[id];}).filter(function(session){return session.projectId===ui.projectId;})
      .sort(function(a,b){return (runners[b.id]?1:0)-(runners[a.id]?1:0)||String(b.updatedAt).localeCompare(String(a.updatedAt));});
    if(inMemory.length){ui.sessionId=inMemory[0].id;ui.view='session';}
    else{
      ui.sessionId='';ui.view='list';
      loadList(ui.projectId).then(function(list){
        if(Array.isArray(list)&&!list.length&&ui.view==='list'&&ui.projectId===String(project.id))newSession();
      });
    }
  }else ui.view='session';
  loadCapabilities().then(render);
  render();
}

if(typeof document!=='undefined'){
  document.addEventListener('click',function(event){
    var trigger=event.target&&event.target.closest?event.target.closest('[data-dev-studio-open]'):null;
    if(!trigger)return;
    event.preventDefault();
    event.stopPropagation();
    var menu=trigger.closest('details');
    if(menu)menu.open=false;
    open(trigger.getAttribute('data-dev-studio-open'));
  },true);
  window.addEventListener('beforeunload',function(event){
    if(!Object.keys(runners).length)return;
    event.preventDefault();
    event.returnValue='Eine KI-Entwicklung läuft noch.';
  });
}

window.DevStudio={
  open:open,
  isRunning:function(projectId){return Object.keys(runners).some(function(id){return sessions[id]&&(!projectId||sessions[id].projectId===String(projectId));});},
  buttonHtml:function(projectId,label){
    return '<button type="button" class="btn btn-secondary ds-open-btn" data-dev-studio-open="'+esc(projectId)+'" title="Projekt mit KI weiterentwickeln">'+icon('smart_toy')+esc(label||'KI-Entwicklung')+'</button>';
  },
  _test:{parseEditBlocks:parseEditBlocks,normalizePlan:normalizePlan,digestDocument:digestDocument,buildStepPrompt:buildStepPrompt,
    buildCommitMessage:buildCommitMessage,computeProgress:computeProgress,stepSearchTerms:stepSearchTerms,treeForPrompt:treeForPrompt,
    parseJsonLoose:parseJsonLoose,defaultWorkBranch:defaultWorkBranch,createSession:createSession,runExecution:runExecution,sessions:sessions,aiJson:aiJson,syncTask:syncTask,runSnapshot:runSnapshot,normalizeKnowledgeProposals:normalizeKnowledgeProposals,applyKnowledgeProposal:applyKnowledgeProposal,applyKnowledgeDecisions:applyKnowledgeDecisions,ui:ui}
};

})();
