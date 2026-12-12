/* ========================================
   KI-Entwicklung (Dev Studio)
   Plant Weiterentwicklungen eines Projekts mit dem Projektwissen des Dashboards, setzt den Plan Schritt fuer Schritt
   in einem separaten Branch um (Commit + Push je Schritt, optional Pull Request) und protokolliert jeden Vorgang.
   Die KI laeuft ueber window.LocalOllama (lokal, Tailscale-Proxy, Claude oder ChatGPT); alle Git-Arbeiten erledigt
   der Storage-Server in einer eigenen Arbeitskopie je Sitzung (dev_workspace.py).
   ======================================== */
(function(){'use strict';

// Version this tab loaded (app.html cache-busting query). Tabs opened before a server update keep running the old
// code; comparing with the server's current version stops them from starting runs with outdated logic.
var LOADED_VERSION=(function(){
  try{var match=String(document.currentScript&&document.currentScript.src||'').match(/[?&]v=([^&#]+)/);return match?match[1]:'';}
  catch(_err){return '';}
})();
var AI_PATH='/api/ai/dev-studio';
var LOG_LIMIT=2500;
var LOG_RENDER_LIMIT=700;
var SAVE_DELAY_MS=1500;
var STAGES=[
  {id:'request',title:'Auftrag',icon:'edit_note'},
  {id:'analysis',title:'Analyse & Planung',icon:'troubleshoot'},
  {id:'plan',title:'Plan prüfen',icon:'checklist'},
  {id:'execution',title:'Umsetzung',icon:'construction'},
  {id:'verify',title:'Prüfung',icon:'bug_report'},
  {id:'done',title:'Abschluss',icon:'verified'}
];
// Not every order is a feature: the kind decides how much planning a request gets. "auto" lets the analysis decide.
var TASK_KINDS={
  auto:{label:'Automatisch erkennen',icon:'auto_awesome',hint:'Die KI ordnet den Auftrag in der Analyse ein und wählt den passenden Ablauf.'},
  change:{label:'Direkte Änderung',icon:'bolt',hint:'Kurze, klar umrissene Änderung oder Korrektur: kurze Analyse, ein Umsetzungsschritt, kein Feature-Plan.'},
  feature:{label:'Feature / größere Entwicklung',icon:'account_tree',hint:'Mehrstufige Entwicklung: Implementierungsplan mit Schritten, Zielen und Risiken zur Freigabe.'},
  review:{label:'Prüfen / Überarbeiten',icon:'rule',hint:'Bestehenden Code prüfen oder bewerten: liefert Befunde; Überarbeitungen werden als Schritte vorgeschlagen.'}
};
var PLANNING_PHASES=[
  {id:'project',title:'Projektdaten laden',icon:'folder_open'},
  {id:'knowledge',title:'Projektwissen lesen',icon:'neurology'},
  {id:'workspace',title:'Repository vorbereiten',icon:'cloud_download'},
  {id:'analysis',title:'KI-Kontextanalyse',icon:'psychology'}
];
// Phases after the analysis depend on the kind of order.
var KIND_PHASES={
  feature:[
    {id:'code',title:'Relevanten Code sammeln',icon:'code'},
    {id:'plan',title:'KI-Implementierungsplan',icon:'account_tree'},
    {id:'review',title:'Plan aufbereiten',icon:'fact_check'}
  ],
  change:[
    {id:'direct',title:'Änderung festlegen',icon:'bolt'}
  ],
  review:[
    {id:'code',title:'Relevanten Code sammeln',icon:'code'},
    {id:'plan',title:'KI-Prüfung & Befunde',icon:'rule'},
    {id:'review',title:'Ergebnis aufbereiten',icon:'fact_check'}
  ]
};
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
  executing:'Umsetzung läuft',paused:'Pausiert',failed:'Fehler',verifying:'Prüfung',completed:'Abgeschlossen'
};
var LEVEL_META={
  info:{icon:'info',label:'Info'},success:{icon:'check_circle',label:'OK'},warn:{icon:'warning',label:'Warnung'},
  error:{icon:'error',label:'Fehler'},ai:{icon:'smart_toy',label:'KI'},git:{icon:'commit',label:'Git'},
  file:{icon:'description',label:'Datei'},debug:{icon:'data_object',label:'Detail'}
};
var DEFAULT_SETTINGS={
  baseBranch:'',workBranch:'',workBranchManual:false,autoPush:true,createPullRequest:true,docsCommit:true,
  checkCommand:'',verify:true,maxRepairAttempts:3,contextTokens:32768,contextChars:60000,knowledgeChars:14000,maxOutputTokens:8192,
  engine:'dashboard',copilotModel:'',agentShell:true,copilotAgents:true,taskKind:'auto',autoExecute:true
};

var sessions={};
var runners={};
var saveTimers={};
var saveQueues={};
var devClientId=uid();
var ui={open:false,minimized:false,maximized:false,view:'session',sessionId:'',projectId:'',stageView:'',
  logFilter:'all',verbose:false,expandedSteps:{},savedAt:{},listCache:{},listLoading:false,branches:{},feedOpen:{},runtimeChecked:{},testdata:{}};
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
// Recovers the complete part of a cut-off JSON answer: cuts at the last finished element and closes open brackets.
function salvageJson(text){
  var cleaned=stripThink(text);
  var start=cleaned.indexOf('{');
  if(start===-1)return null;
  var stack=[],inString=false,escaped=false,cuts=[];
  for(var index=start;index<cleaned.length;index++){
    var ch=cleaned.charAt(index);
    if(inString){
      if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')inString=false;
      continue;
    }
    if(ch==='"')inString=true;
    else if(ch==='{'||ch==='[')stack.push(ch==='{'?'}':']');
    else if(ch==='}'||ch===']'){stack.pop();if(!stack.length)break;cuts.push({at:index+1,close:stack.slice().reverse().join('')});}
    else if(ch===',')cuts.push({at:index,close:stack.slice().reverse().join('')});
  }
  for(var cut=cuts.length-1;cut>=0&&cut>=cuts.length-400;cut--){
    try{return JSON.parse(cleaned.slice(start,cuts[cut].at)+cuts[cut].close);}catch(_err){}
  }
  return null;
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
var workspaceTokens=Object.create(null);
function githubToken(sessionId){
  var projects=window.ProjectsModule;
  try{
    var saved=sessionId&&workspaceTokens[sessionId],user=currentUser();
    if(saved&&user&&String(user.id||'')===saved.employeeId&&projects&&typeof projects.getGitHubTokenCandidates==='function'
      &&projects.getGitHubTokenCandidates().indexOf(saved.token)!==-1)return saved.token;
    return projects&&typeof projects.getGitHubApiToken==='function'?String(projects.getGitHubApiToken()||'').trim():'';
  }catch(_err){return '';}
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
  headers['X-Dev-Client']=devClientId;
  var sessionId=body&&(body.sessionId||(body.session&&body.session.id));
  var runner=sessionId&&runners[sessionId];
  if(runner&&path!=='/api/dev/lease'){
    var cancelling=/\/(?:abort|close|stop)$/.test(path);
    if(!cancelling){
      await runner.ready;
      if(runner.leaseError)throw runner.leaseError;
      if(String((currentUser()||{}).id||'')!==runner.employeeId)
        throw Object.assign(new Error('Das angemeldete Konto wurde gewechselt.'),{name:'AbortError'});
    }
    if(!cancelling||!runner.leaseError)headers['X-Dev-Lease']=runner.leaseId;
  }
  var token=Object.prototype.hasOwnProperty.call(opts,'githubToken')?opts.githubToken:githubToken(sessionId);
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

var copilotStatus=null,copilotStatusLoading=false;

// Availability of GitHub Copilot on the server (SDK, gh login, models); the first call may start the Copilot runtime.
async function loadCopilotStatus(force){
  if(copilotStatusLoading||(copilotStatus&&!force))return copilotStatus;
  copilotStatusLoading=true;
  if(force)copilotStatus=null;
  try{copilotStatus=await api('GET','/api/dev/copilot/status');}
  catch(error){copilotStatus={available:false,reason:error.message};}
  copilotStatusLoading=false;
  if(typeof document!=='undefined')render();
  return copilotStatus;
}

function usesCopilot(session){return session.settings.engine==='copilot';}
// Copilot may run commands on the server (tests, build, local servers, browser check) when the server allows it.
function agentShell(session){return usesCopilot(session)&&!!session.settings.agentShell&&!!(capabilities&&capabilities.checksEnabled);}

async function loadCapabilities(){
  if(capabilities&&!capabilities.unavailable)return capabilities;
  try{capabilities=await api('GET','/api/dev/capabilities');}
  catch(_err){capabilities={checksEnabled:false,maxEdits:60,unavailable:true};}
  return capabilities;
}

function isStaleClient(caps){
  return !!(LOADED_VERSION&&caps&&caps.clientVersion&&caps.clientVersion!==LOADED_VERSION);
}

// Checked before every run: the server may have been updated while this tab stayed open.
async function ensureCurrentClient(){
  try{capabilities=await api('GET','/api/dev/capabilities');}
  catch(_err){return true;}
  if(!isStaleClient(capabilities))return true;
  ui.staleClient=true;
  render();
  if(typeof window!=='undefined'&&typeof window.confirm==='function'
    &&window.confirm('Das Dashboard wurde auf dem Server aktualisiert – diese Seite nutzt noch die alte Version der KI-Entwicklung. Jetzt neu laden? Die Sitzung wird vorher gespeichert.'))await reloadPage();
  else toast('Bitte die Seite neu laden: Die KI-Entwicklung wurde auf dem Server aktualisiert.',true);
  return false;
}

async function reloadPage(){
  var pending=Object.keys(sessions).filter(function(id){return !runners[id];}).map(function(id){return saveSession(sessions[id]).catch(function(){});});
  await Promise.all(pending);
  window.location.reload();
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
  if(session.verification)session.verification.runtimeState={state:'unknown'};
  return session;
}

function sessionStage(session){
  if(!session)return 'request';
  if(session.status==='draft')return 'request';
  if(session.status==='planning'||session.status==='plan-failed')return 'analysis';
  if(session.status==='planned')return 'plan';
  if(session.status==='completed')return 'done';
  if(session.status==='verifying')return 'verify';
  return 'execution';
}

function isRunning(session){return !!(session&&runners[session.id]);}

// Effective kind of the order: as analysed, else the plan's kind, else the user's choice ('' while "auto" is undecided).
function taskKind(session){
  if(!session)return '';
  return normalizeKind(session.analysis&&session.analysis.kind)||(session.plan&&session.plan.kind)||normalizeKind(session.settings.taskKind)||'';
}

function stageTitle(session,item){
  var kind=taskKind(session);
  if(item.id==='analysis')return kind==='change'||kind==='review'?'Analyse':(kind?'Analyse & Planung':'Analyse');
  if(item.id==='plan')return kind==='change'?'Änderung prüfen':kind==='review'?'Befunde':'Plan prüfen';
  return item.title;
}

function serializeSession(session){
  var copy=Object.assign({},session);
  delete copy.live;
  delete copy.liveBrowser;
  copy.updatedAt=nowIso();
  return copy;
}

function scheduleSave(session,immediate){
  if(!session||session.status==='draft'&&!session.request)return;
  clearTimeout(saveTimers[session.id]);
  saveTimers[session.id]=setTimeout(function(){saveSession(session).catch(function(){});},immediate?0:SAVE_DELAY_MS);
}

function saveSession(session,manual){
  clearTimeout(saveTimers[session.id]);
  var queue=saveQueues[session.id];
  if(queue&&queue.error&&queue.session!==session){delete saveQueues[session.id];queue=null;}
  if(queue){
    if(queue.session!==session)return Promise.reject(new Error('Die Sitzung wurde zwischenzeitlich neu geladen.'));
    if(queue.error)return Promise.reject(queue.error);
    queue.pending=true;
    return queue.promise;
  }
  queue={session:session,pending:true,error:null,promise:null};
  saveQueues[session.id]=queue;
  queue.promise=Promise.resolve().then(async function(){
    while(queue.pending){
      queue.pending=false;
      session.updatedAt=nowIso();
      var result=await api('POST','/api/dev/session',{projectId:session.projectId,session:serializeSession(session)});
      if(Number.isInteger(result.revision))session.revision=result.revision;
    }
    delete saveQueues[session.id];
    ui.savedAt[session.id]=nowIso();
    delete ui.listCache[session.projectId];
    updateSaveIndicator(session);
    if(manual)toast('KI-Entwicklung gespeichert.');
  }).catch(function(error){
    queue.error=error;
    var runner=runners[session.id];
    if(error.status===409&&runner){
      runner.leaseError=error;
      if(runner.controller)runner.controller.abort();
    }
    ui.savedAt[session.id]='';
    updateSaveIndicator(session,error);
    if(manual)toast('Speichern fehlgeschlagen: '+error.message,true);
    throw error;
  }).finally(function(){
    if(saveQueues[session.id]===queue&&(!queue.error||queue.error.status!==409))delete saveQueues[session.id];
  });
  return queue.promise;
}

/* ---------- logging ---------- */

// Test passwords of the instance stay out of the protocol (it is saved and can end up in the development log).
function maskTestPasswords(session,text){
  var te=session.verification&&session.verification.testEnv;
  var secrets=te?(te.accounts||[]).map(function(item){return item.password;}).filter(function(value){return value&&value.length>=4;}):[];
  return secrets.reduce(function(result,secret){return result.split(secret).join('••••••');},text);
}

// Entries written before the passwords were known (e.g. the raw AI answer that proposed them).
function remaskLog(session){
  session.log.forEach(function(entry){
    entry.msg=maskTestPasswords(session,entry.msg);
    if(entry.detail)entry.detail=maskTestPasswords(session,entry.detail);
  });
  if(session.live&&session.live.text)session.live.text=maskTestPasswords(session,session.live.text);
}

function log(session,level,phase,message,detail){
  var entry={t:Date.now(),level:LEVEL_META[level]?level:'info',phase:String(phase||''),msg:maskTestPasswords(session,String(message||''))};
  if(detail!==undefined&&detail!==null&&String(detail)!=='')entry.detail=maskTestPasswords(session,clip(typeof detail==='string'?detail:JSON.stringify(detail,null,2),20000));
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

var EDIT_HEADER=/^\s*(?:\d+[.)]\s*)?[#>*`_\s-]*(NEUE DATEI|NEW FILE|DATEI LÖSCHEN|DATEI LOESCHEN|DELETE FILE|DATEI|FILE|PFAD|PATH)\s*[*_`]*\s*:\s*(.*?)\s*$/i;
// Inside a code block only an unmistakable header closes a block whose end marker the model forgot.
var STRICT_HEADER=/^(NEUE DATEI|DATEI LÖSCHEN|DATEI):\s*\S+\s*$/;
var SEARCH_START=/^\s*<{4,}\s*(?:SEARCH|SUCHEN|SUCHE|ORIGINAL|ALT|OLD|FIND)\b[\s:]*(.*?)\s*$/i;
var DIVIDER=/^\s*={5,}\s*(?:REPLACE|ERSETZEN|UPDATED|NEU|NEW)?\s*$/i;
var REPLACE_END=/^\s*>{4,}\s*(?:REPLACE|ERSETZEN|UPDATED|NEU|NEW|END|ENDE)?\s*$/i;
var CONTENT_START=/^\s*<{4,}\s*(?:CONTENT|INHALT)\b.*$/i;
var CONTENT_END=/^\s*>{4,}\s*(?:END|ENDE|CONTENT|INHALT|REPLACE)?\s*$/i;
var FENCE=/^\s*(?:```|~~~)/;
var SUMMARY_LINE=/^\s*[*_]*\s*(?:ZUSAMMENFASSUNG|SUMMARY)\s*[*_]*\s*:\s*(.*)$/i;
var NO_CHANGES=/^\s*[*_]*\s*(?:KEINE\s+(?:ÄNDERUNGEN|AENDERUNGEN)|NO\s+CHANGES)\b(.*)$/i;
var NEED_FILES=/^\s*[*_]*\s*(?:BENÖTIGE|BENOETIGE|BRAUCHE|NEED)\s+(?:DATEIEN|DATEI|FILES?)\s*[*_]*\s*:\s*(.+)$/i;

function cleanPath(value){
  return String(value||'').replace(/[`*"']/g,'').replace(/\s+\(.*\)\s*$/,'').replace(/:\s*$/,'').trim().replace(/^\.\//,'').replace(/^[ab]\/(?=\S+\/)/,'');
}

function looksLikePath(value){
  return /^[\w@~+.\-]+(?:\/[\w@~+.\-\[\]]+)*$/.test(value)&&(/\//.test(value)||/\.[A-Za-z0-9]{1,10}$/.test(value)||/^(?:Dockerfile|Makefile|Procfile|LICENSE|README)$/i.test(value));
}

// A line that consists only of a (decorated) file path, e.g. "### `src/app.js`", "**src/app.js:**" or "1. src/app.js".
function pathOnlyLine(line){
  var value=cleanPath(String(line).replace(/^\s*(?:\d+[.)]\s*)?[#>*_\-\s]*/,'').replace(/[*_\s]+$/,''));
  return value&&looksLikePath(value)?value:'';
}

function fencePath(line){
  var match=String(line).match(/^\s*(?:```|~~~)[\w+#.-]*[\s:]+(\S+)\s*$/);
  var value=match?cleanPath(match[1]):'';
  return value&&looksLikePath(value)?value:'';
}

// Models sometimes copy the "   12| " prefixes of the code-search snippets; strip them when every line has one.
function stripLineNumbers(text){
  var lines=String(text).split('\n');
  var numbered=lines.filter(function(line){return line.trim();});
  if(!numbered.length||!numbered.every(function(line){return /^\s*\d+\| ?/.test(line);}))return text;
  return lines.map(function(line){return line.replace(/^\s*\d+\| ?/,'');}).join('\n');
}

// Drops code fences that models put directly inside a SEARCH/REPLACE/CONTENT section.
function blockText(lines){
  var copy=lines.slice();
  if(copy.length&&FENCE.test(copy[0]))copy.shift();
  if(copy.length&&FENCE.test(copy[copy.length-1]))copy.pop();
  return stripLineNumbers(copy.join('\n'));
}

// Fallback for answers given as unified diff ("--- a/x", "+++ b/x", "@@ … @@"): each hunk becomes a SEARCH/REPLACE edit.
function parseUnifiedDiff(lines,defaultPath,warnings){
  var edits=[],path=defaultPath||'',fromNull=false,toNull=false,index=0;
  function hunk(header){
    var counts=header.match(/^@@\s*-\d+(?:,(\d+))?\s+\+\d+(?:,(\d+))?\s*@@/);
    var oldLeft=counts?(counts[1]===undefined?1:Number(counts[1])):Infinity,newLeft=counts?(counts[2]===undefined?1:Number(counts[2])):Infinity;
    var search=[],replace=[];
    for(index++;index<lines.length&&(oldLeft>0||newLeft>0);index++){
      var line=lines[index];
      if(/^@@/.test(line)||/^(?:---|\+\+\+) /.test(line)||FENCE.test(line))break;
      if(/^\\ /.test(line))continue;
      var mark=line.charAt(0),body=line.slice(1);
      if(line==='')mark=' ',body='';
      if(mark===' '){search.push(body);replace.push(body);oldLeft--;newLeft--;}
      else if(mark==='-'){search.push(body);oldLeft--;}
      else if(mark==='+'){replace.push(body);newLeft--;}
      else break;
    }
    index--;
    if(!path){warnings.push('Diff-Abschnitt ohne Dateipfad wurde ignoriert.');return;}
    if(fromNull){edits.push({op:'write',path:path,content:replace.join('\n')+'\n'});return;}
    if(toNull){edits.push({op:'delete',path:path});return;}
    while(search.length&&replace.length&&search[search.length-1]===''&&replace[replace.length-1]===''){search.pop();replace.pop();}
    if(!search.join('').trim()){warnings.push('Diff-Abschnitt für '+path+' ohne Kontextzeilen wurde ignoriert.');return;}
    edits.push({op:'replace',path:path,search:search.join('\n'),replace:replace.join('\n')});
  }
  for(;index<lines.length;index++){
    var line=lines[index],match;
    if((match=line.match(/^---\s+(\S+)/))&&index+1<lines.length&&/^\+\+\+\s+/.test(lines[index+1])){
      var from=cleanPath(match[1]),to=cleanPath(lines[index+1].replace(/^\+\+\+\s+/,'').split(/\t/)[0]);
      fromNull=from==='/dev/null';toNull=to==='/dev/null';
      path=toNull?from:to;index++;
    }else if((match=line.match(/^diff --git a\/(\S+) b\/(\S+)/))){path=match[2];fromNull=toNull=false;}
    else if(/^@@/.test(line))hunk(line);
  }
  return edits;
}

// Parses the SEARCH/REPLACE answer format of the implementation prompt into server edits. Common deviations of
// smaller models are accepted as well: code fences, paths without "DATEI:", other marker words, missing end
// markers at the end of a complete answer, unified diffs and fenced contents of new files.
// options.complete: the answer ended normally (an open block at the end was just not closed).
// options.newFiles: paths that do not exist yet; a fenced block under such a path becomes the new file.
function parseEditBlocks(text,options){
  var opts=options||{};
  var newFiles=(opts.newFiles||[]).map(cleanPath);
  var lines=stripThink(text).replace(/\r\n/g,'\n').split('\n');
  var result={summary:'',edits:[],warnings:[],noChanges:false,noChangesReason:'',recovered:[],needFiles:[]};
  var current=null,pending='',mode=null,buffer=[],search='';
  function recovered(note){if(result.recovered.indexOf(note)===-1)result.recovered.push(note);}
  function target(){
    if(pending){current={path:pending,isNew:newFiles.indexOf(pending)!==-1};pending='';}
    return current;
  }
  function closeBlock(implicit){
    if(mode==='search'){result.warnings.push('SEARCH-Block ohne Trennlinie (=======) für '+(current&&current.path||'unbekannte Datei')+' wurde verworfen.');}
    else if(mode==='replace'){
      var searchText=blockText(search.split('\n'));
      if(!searchText.trim()&&current&&current.isNew)result.edits.push({op:'write',path:current.path,content:blockText(buffer)+'\n'});
      else result.edits.push({op:'replace',path:current.path,search:searchText,replace:blockText(buffer)});
    }else if(mode==='content')result.edits.push({op:'write',path:current.path,content:blockText(buffer)+'\n'});
    if(implicit&&mode!=='search')recovered('fehlende Endmarkierung ergänzt');
    buffer=[];mode=null;
  }
  for(var index=0;index<lines.length;index++){
    var line=lines[index],match;
    if(mode){
      var strict=STRICT_HEADER.test(line)||SEARCH_START.test(line)&&mode!=='search';
      if(mode==='search'){
        if(DIVIDER.test(line)){search=buffer.join('\n');buffer=[];mode='replace';continue;}
        if(!STRICT_HEADER.test(line)){buffer.push(line);continue;}
      }else if(mode==='replace'){
        if(REPLACE_END.test(line)){closeBlock(false);continue;}
        if(!strict){buffer.push(line);continue;}
      }else if(mode==='content'){
        if(CONTENT_END.test(line)){closeBlock(false);continue;}
        if(!strict){buffer.push(line);continue;}
      }
      closeBlock(true);
    }
    var need=line.match(NEED_FILES);
    if(need){
      need[1].split(/[,;\s]+/).map(cleanPath).forEach(function(path){if(path&&looksLikePath(path)&&result.needFiles.indexOf(path)===-1)result.needFiles.push(path);});
      continue;
    }
    var header=line.match(EDIT_HEADER);
    if(header){
      var kind=header[1].toUpperCase(),path=cleanPath(header[2]);
      if(path&&!looksLikePath(path)&&/\s/.test(path))path='';
      pending='';
      if(/LÖSCHEN|LOESCHEN|DELETE/.test(kind)){if(path)result.edits.push({op:'delete',path:path});current=null;}
      else current={path:path,isNew:/NEU|NEW/.test(kind)||newFiles.indexOf(path)!==-1};
      continue;
    }
    if((match=line.match(SEARCH_START))){
      var inline=cleanPath(match[1]);
      if(inline&&looksLikePath(inline))pending=inline;
      target();
      if(!current||!current.path){result.warnings.push('SEARCH-Block ohne Dateiangabe wurde ignoriert.');current={path:''};}
      mode='search';buffer=[];
      continue;
    }
    if(CONTENT_START.test(line)){
      target();
      if(!current||!current.path){result.warnings.push('CONTENT-Block ohne NEUE DATEI-Zeile wurde ignoriert.');current={path:''};}
      mode='content';buffer=[];
      continue;
    }
    if(FENCE.test(line)){
      var close=index+1;
      while(close<lines.length&&!FENCE.test(lines[close]))close++;
      var inner=lines.slice(index+1,close);
      var hasBlocks=inner.some(function(item){return SEARCH_START.test(item)||CONTENT_START.test(item)||EDIT_HEADER.test(item);});
      if(hasBlocks)continue;
      var infoPath=fencePath(line);
      if(infoPath)pending=infoPath;
      var file=pending||(current&&current.path)||'';
      var isNew=file&&(newFiles.indexOf(file)!==-1||(!pending&&current&&current.isNew));
      if(isNew&&inner.join('').trim()&&!inner.some(function(item){return /^@@/.test(item);})&&close<lines.length){
        target();
        result.edits.push({op:'write',path:file,content:stripLineNumbers(inner.join('\n'))+'\n'});
        recovered('Code-Block als neue Datei übernommen');
      }
      index=Math.min(close,lines.length-1);
      continue;
    }
    var only=pathOnlyLine(line);
    if(only){
      // "DATEI:" with the path on the next line, otherwise the path announces the following block.
      if(current&&!current.path){current.path=only;current.isNew=current.isNew||newFiles.indexOf(only)!==-1;}
      else pending=only;
      continue;
    }
    var summary=line.match(SUMMARY_LINE);
    if(summary&&!result.summary){result.summary=summary[1].trim();continue;}
    var none=line.match(NO_CHANGES);
    if(none){result.noChanges=true;result.noChangesReason=none[1].replace(/^[\s:–-]+/,'').trim();}
  }
  if(mode){
    if(opts.complete&&mode!=='search')closeBlock(true);
    else result.warnings.push('Unvollständiger Block'+(current&&current.path?' für '+current.path:'')+' (Antwort abgeschnitten?).');
  }
  if(!result.edits.length){
    var diffEdits=parseUnifiedDiff(lines,pending||(current&&current.path)||'',result.warnings);
    if(diffEdits.length){result.edits=diffEdits;recovered('Unified-Diff umgewandelt');}
  }
  result.edits=result.edits.filter(function(edit){
    if(edit.path)return true;
    result.warnings.push('Änderung ohne Dateipfad wurde verworfen.');
    return false;
  });
  var unique=[];
  mergeEdits(unique,result.edits,result.warnings);
  if(unique.length<result.edits.length)result.warnings.push((result.edits.length-unique.length)+' doppelte Änderung(en) in der Antwort zusammengeführt.');
  result.edits=unique;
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
    ['status','startedAt','finishedAt','summary','lastError','attempts','commit','diff','edits','phases','output','note','knowledge'].forEach(function(key){
      if(raw[key]!==undefined)step[key]=raw[key];
    });
    if(step.status==='running')step.status='pending';
  }
  return step;
}

function normalizeFinding(raw){
  raw=raw&&typeof raw==='object'?raw:{title:raw};
  var severity=String(raw.severity||'').toLowerCase();
  return {
    title:String(raw.title||'').trim().slice(0,200),
    severity:SEVERITY_LABELS[severity]?severity:'mittel',
    detail:String(raw.detail||raw.description||'').trim().slice(0,3000),
    files:asList(raw.files,10).map(cleanPath).filter(Boolean),
    recommendation:String(raw.recommendation||'').trim().slice(0,2000)
  };
}

function normalizeKind(kind){return kind==='change'||kind==='review'||kind==='feature'?kind:'';}

function normalizePlan(raw,keepState){
  raw=raw&&typeof raw==='object'?raw:{};
  var steps=(Array.isArray(raw.steps)?raw.steps:[]).slice(0,20).map(function(step,index){return normalizeStep(step,index,keepState);});
  return {
    kind:normalizeKind(raw.kind)||'feature',
    title:String(raw.title||'').trim().slice(0,160),
    summary:String(raw.summary||'').trim().slice(0,6000),
    goals:asList(raw.goals,20),assumptions:asList(raw.assumptions,20),risks:asList(raw.risks,20),
    findings:(Array.isArray(raw.findings)?raw.findings:[]).slice(0,30).map(normalizeFinding).filter(function(item){return item.title;}),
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

async function loadKnowledge(session,project,options){
  var documents=[];
  if(options&&options.raw===false)documents=null;
  if(documents)try{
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
  documents=documents||[];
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

/* ---------- focused project knowledge ---------- */

// Prompts only carry the knowledge sections that concern the current work: sections are scored against the
// identifiers, paths and terms of the step (or request) and long sections are reduced to their matching lines.
var KNOWLEDGE_STOPWORDS=('aber alle allem allen aller alles also auch auf aus bei beim bereits bitte damit dann darf dass dabei daher dazu denn dessen diese diesem diesen dieser dieses doch dort durch eine einem einen einer eines einfach etwa falls ganz gibt hier ihre immer jede jedem jeden jeder jedes kann kein keine keinen können könnte machen mehr muss müssen nach neue neuen neuer neues noch nicht nur oder ohne sein sich sind sollen soll sollte sowie über unter viel vom von vor wenn werden wird wobei wurde wurden zum zur zwischen '
  +'about after also been before being both each from have into just like make more must need only other over should some such than that their them then there these they this those very what when where which while will with would your '
  +'datei dateien schritt schritte schritts umsetzen umsetzung implementieren implementierung hinzufügen ergänzen anpassen ändern erstellen neu neue neuen bestehende bestehenden vorhandene vorhandenen werden wird sollen gemäß entsprechend jeweils beispiel '
  +'file files step steps implement implementation update create change existing function value data').split(/\s+/);

function normalizeTerm(word){
  var value=String(word||'').toLowerCase().replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss');
  return value.length>5?value.replace(/(?:ungen|ung|en|er|es|e|n|s)$/,''):value;
}

var STOP_TERMS=KNOWLEDGE_STOPWORDS.map(normalizeTerm);

function relevanceTerms(texts){
  var terms={};
  function add(term,weight){
    var key=normalizeTerm(term);
    if(key.length<3||STOP_TERMS.indexOf(key)!==-1||/^\d+$/.test(key))return;
    terms[key]=Math.max(terms[key]||0,weight);
  }
  texts.forEach(function(text){
    text=String(text||'');
    (text.match(/[\w@.\-]+\/[\w@.\-\/]+|[\w\-]+\.[a-z0-9]{1,6}\b/gi)||[]).forEach(function(path){
      var segments=path.split('/'),name=segments.pop().replace(/\.[^.]+$/,'');
      add(name,3);
      name.replace(/([a-z0-9])([A-Z])/g,'$1 $2').split(/[\s_\-.]+/).forEach(function(part){if(part.length>=4)add(part,1);});
      segments.forEach(function(segment){add(segment,0.5);});
    });
    (text.match(/\b[A-Za-z_$][a-z0-9_$]*(?:[A-Z_][A-Za-z0-9_$]*)+\b|`[^`]{3,40}`|\/api\/[\w\/\-]+/g)||[]).forEach(function(identifier){
      identifier=identifier.replace(/`/g,'');
      add(identifier,3);
      identifier.replace(/([a-z0-9])([A-Z])/g,'$1 $2').split(/[\s_\/\-.]+/).forEach(function(part){if(part.length>=4)add(part,1);});
    });
    (text.match(/[A-Za-zÄÖÜäöüß][A-Za-zÄÖÜäöüß0-9]{3,}/g)||[]).forEach(function(word){add(word,1);});
  });
  return terms;
}

// Normalized tokens of a text as " token token " string, so terms can be counted as words or inside compounds.
function termString(text){
  var out=[];
  (String(text||'').match(/[A-Za-zÄÖÜäöüß0-9_$]+/g)||[]).forEach(function(word){
    var parts=String(word).replace(/([a-z0-9])([A-Z])/g,'$1 $2').split(/[\s_]+/);
    if(parts.length>1)out.push(normalizeTerm(word));
    parts.forEach(function(part){var key=normalizeTerm(part);if(key.length>=3)out.push(key);});
  });
  return ' '+out.join(' ')+' ';
}

// Terms of five or more characters also match inside German compounds ("zaehl" in "dossierzaehler").
function termHits(haystack,term){
  var needle=term.length>=5?term:' '+term+' ',count=0,index=haystack.indexOf(needle);
  while(index!==-1&&count<5){count++;index=haystack.indexOf(needle,index+needle.length);}
  return count;
}

function knowledgeSectionsFromDocuments(documents){
  var sections=[],seen={},total=0;
  documents.forEach(function(doc){
    splitSections(doc.text).forEach(function(section){
      var body=section.body.trim();
      if(total>=400000||!body)return;
      // Raw knowledge files repeat chunks; identical sections are indexed once.
      var key=termString(body).slice(0,600);
      if(seen[key])return;
      seen[key]=true;
      var text=clip(body,6000);
      sections.push({source:doc.name,heading:section.heading||doc.name,text:text});
      total+=text.length;
    });
  });
  return sections;
}

// Sessions saved before the section index existed fall back to the stored digest.
function knowledgeIndex(session){
  var analysis=session.analysis||{};
  if(Array.isArray(analysis.knowledgeSections)&&analysis.knowledgeSections.length)return analysis.knowledgeSections;
  if(!analysis.knowledgeDigest)return [];
  var source='Projektwissen';
  return splitSections(analysis.knowledgeDigest).map(function(section){
    if(!section.body.trim()){source=section.heading||source;return null;}
    return {source:source,heading:section.heading||source,text:section.body};
  }).filter(Boolean);
}

var CONVENTION_HEADING=/(?:code|coding|programmier|entwicklungs)[\s-]*(?:konvention|stil|style|richtlinie|guideline)|konventionen|coding[\s-]*(?:standards?|conventions?)|styleguide|best practices?/i;

function focusSectionText(text,terms,limit){
  if(text.length<=limit)return text;
  var keys=Object.keys(terms),keep=[],used=0;
  text.split('\n').forEach(function(line,index){
    var normalized=termString(line);
    var hit=keys.some(function(term){return termHits(normalized,term);});
    if((hit||index===0)&&line.trim()&&used+line.length<=limit){keep.push(line);used+=line.length+1;}
  });
  return keep.length>1?keep.join('\n'):clip(text,limit);
}

// Scores sections with term weight × rarity (IDF); only sections close to the best match are used.
function selectKnowledge(session,texts,budget){
  var terms=relevanceTerms(texts),keys=Object.keys(terms);
  var index=knowledgeIndex(session);
  var prepared=index.map(function(section){return {section:section,heading:termString(section.heading),body:termString(section.text)};});
  var idf={};
  keys.forEach(function(term){
    var df=prepared.filter(function(item){return termHits(item.heading,term)||termHits(item.body,term);}).length;
    idf[term]=df?Math.log(1+prepared.length/df):0;
  });
  var scored=prepared.map(function(item){
    var score=0,distinct=0,strong=false;
    keys.forEach(function(term){
      var hits=Math.min(3,termHits(item.body,term))+(termHits(item.heading,term)?3:0);
      if(!hits)return;
      score+=hits*terms[term]*idf[term];distinct++;
      if(terms[term]>=3)strong=true;
    });
    return {section:item.section,score:score,distinct:distinct,strong:strong,convention:CONVENTION_HEADING.test(item.section.heading)};
  });
  var best=scored.reduce(function(max,item){return Math.max(max,item.score);},0);
  var threshold=Math.max(1,best*0.35);
  var picked=[],used=0,perSection=Math.max(600,Math.floor(budget*0.5));
  scored.filter(function(item){return item.score>=threshold&&(item.distinct>=2||item.strong);})
    .sort(function(a,b){return b.score-a.score;}).forEach(function(item){
      if(used>=budget-200)return;
      var text=focusSectionText(item.section.text,terms,Math.min(perSection,budget-used));
      if(text.length<40&&item.section.text.length>=40)return;
      picked.push({source:item.section.source,heading:item.section.heading,score:item.score,text:text});
      used+=text.length+item.section.heading.length+8;
    });
  // Coding conventions concern every implementation; one short convention section is added when there is room.
  if(!picked.some(function(item){return CONVENTION_HEADING.test(item.heading);})){
    var convention=scored.find(function(item){return item.convention;});
    if(convention&&used+400<=budget){
      var text=clip(convention.section.text,Math.min(800,budget-used));
      picked.push({source:convention.section.source,heading:convention.section.heading,score:0,text:text});
      used+=text.length;
    }
  }
  return {
    text:picked.map(function(item){return '### '+item.heading+(item.source&&item.source!==item.heading?' ('+item.source+')':'')+'\n'+item.text;}).join('\n\n'),
    sections:picked.map(function(item){return item.heading;}),
    chars:used,available:index.reduce(function(sum,section){return sum+section.text.length;},0)
  };
}

function stepKnowledgeBudget(session){
  return Math.max(800,Math.min(4000,Math.round((Number(session.settings.knowledgeChars)||14000)*0.2)));
}

function stepKnowledge(session,step){
  return selectKnowledge(session,[step.title,step.description,step.files.join(' '),step.acceptance.join(' '),step.note||''],stepKnowledgeBudget(session));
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

// Sections matching the request in full, plus a short overview of the rest for orientation.
function analysisKnowledge(session){
  var digest=session.analysis.knowledgeDigest||'';
  if(!digest)return 'Kein Projektwissen vorhanden.';
  var budget=Math.max(2000,Number(session.settings.knowledgeChars)||14000);
  var selected=selectKnowledge(session,[session.request],Math.floor(budget*0.65));
  var overview=clip(digest,Math.max(1500,Math.min(4000,budget-selected.chars)));
  return (selected.text?'### Zum Auftrag passende Abschnitte\n'+selected.text+'\n\n':'')+'### Überblick (verdichtet)\n'+overview;
}

function buildAnalysisPrompt(session){
  var a=session.analysis;
  var forced=normalizeKind(session.settings.taskKind);
  return [
    'Du bist ein Senior Software-Architekt und analysierst einen Auftrag für ein bestehendes Software-Projekt.',
    'Nicht jeder Auftrag ist ein neues Feature: Es kann eine kurze, direkte Änderung, eine Korrektur, eine Überarbeitung oder eine Prüfung sein. Gehe konkret auf den Inhalt des Auftrags ein und plane nicht mehr, als er verlangt.',
    'Repository: '+session.repo.owner+'/'+session.repo.repo+' (Basis-Branch: '+session.settings.baseBranch+')',
    '','## Auftrag des Nutzers',session.request,
    '','## Projektdaten aus dem Dashboard',a.projectContext||'Keine',
    '','## Projektwissen aus dem Dashboard',analysisKnowledge(session),
    '','## Dateibaum ('+(a.totalFiles||0)+' Dateien)',treeForPrompt(a.tree||[],14000),
    '','## Aufgabe',
    'Verstehe den Auftrag im Kontext des Projekts, ordne ihn ein und bestimme, welche Teile des Codes betroffen sind.',
    'Antworte ausschließlich mit genau einem JSON-Objekt ohne Erklärtext:',
    '{"kind":"change|feature|review","understanding":"2-5 Sätze: was genau getan werden soll","affectedAreas":["betroffene Komponenten/Module"],"searchTerms":["max. 12 konkrete Bezeichner, Funktions-, Klassen-, Routen- oder Fachbegriffe für die Codesuche"],"relevantFiles":["max. 12 existierende Pfade aus dem Dateibaum, die gelesen werden müssen"],"newFiles":["ggf. neu anzulegende Pfade"],"openQuestions":["Unklarheiten oder Annahmen"],"risks":["technische Risiken"],"step":{"title":"prägnanter Titel der Änderung","type":"fix|feature|refactor|test|docs|config|chore","description":"konkrete Anweisung: was wo (Datei/Funktion) wie zu ändern ist, inkl. Randfälle","acceptance":["prüfbares Kriterium"],"commitMessage":"Conventional Commit auf Englisch"}}',
    'Einordnung (kind):',
    '- "change": überschaubare, direkt umsetzbare Änderung, Korrektur oder Anpassung (typisch 1-5 Dateien, ein Commit) – z. B. Text/Stil ändern, Bug beheben, Parameter anpassen, kleine Ergänzung.',
    '- "feature": neue Funktion oder größere Entwicklung, die mehrere aufeinander aufbauende Schritte braucht.',
    '- "review": der Auftrag verlangt vor allem Prüfen, Bewerten, Analysieren oder Überarbeiten bestehenden Codes anhand von Befunden.',
    forced?'Die Auftragsart wurde vom Nutzer festgelegt: kind="'+forced+'".':'Wähle die kleinste Einordnung, die den Auftrag vollständig abdeckt.',
    '"step" nur bei kind="change" ausfüllen, sonst weglassen.',
    'Regeln: Nutze nur Pfade, die im Dateibaum stehen, für relevantFiles. Erfinde nichts, was dem Projektwissen widerspricht. Schreibe auf Deutsch (Commit-Nachricht auf Englisch).'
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
    knowledgeBlock(session,[session.request,a.understanding,(a.affectedAreas||[]).join(' '),(a.searchTerms||[]).join(' '),(a.relevantFiles||[]).join(' '),(a.newFiles||[]).join(' ')],
      Math.floor((Number(session.settings.knowledgeChars)||14000)*0.5)),
    '','## Dateibaum (Auszug)',treeForPrompt(a.tree||[],6000),
    '','## Relevanter Code',a.codeContext||'Kein Code geladen.',
    '','## Aufgabe',
    'Antworte ausschließlich mit genau einem JSON-Objekt ohne Erklärtext:',
    '{"title":"kurzer Titel der Entwicklung","summary":"Zusammenfassung des Vorgehens (3-6 Sätze)","goals":["prüfbare Ziele"],"assumptions":["Annahmen"],"risks":["Risiken und Gegenmaßnahmen"],"steps":[{"title":"prägnanter Schritt-Titel","type":"feature|fix|refactor|test|docs|config|chore","description":"konkret, was zu tun ist: Funktionen, Komponenten, Datenflüsse, Randfälle","files":["betroffene Pfade (existierend oder neu)"],"acceptance":["prüfbares Akzeptanzkriterium"],"commitMessage":"Conventional Commit, z. B. feat(auth): add login form","estimateMinutes":30}]}',
    'Regeln:',
    '- So wenige Schritte wie sinnvoll (1 bis 10), nach Abhängigkeiten geordnet; jeder Schritt ist ein in sich abgeschlossener, lauffähiger Commit. Keine Schritte erfinden, die der Auftrag nicht verlangt.',
    '- Höchstens 6 Dateien je Schritt; nutze echte Pfade aus dem Dateibaum oder klar benannte neue Dateien.',
    '- Tests und Dokumentation als eigene Schritte, wenn das Projekt sie vorsieht.',
    '- Bestehende Architektur, Konventionen und Sprache des Projekts beibehalten. Nichts erfinden, was dem Projektwissen widerspricht.',
    '- Schreibe Titel und Beschreibungen auf Deutsch, Commit-Nachrichten auf Englisch.'
  ].filter(function(line){return line!==undefined;}).join('\n');
}

var STEP_JSON_SCHEMA='{"title":"prägnanter Schritt-Titel","type":"feature|fix|refactor|test|docs|config|chore","description":"konkret, was zu tun ist","files":["betroffene Pfade"],"acceptance":["prüfbares Akzeptanzkriterium"],"commitMessage":"Conventional Commit auf Englisch","estimateMinutes":15}';

function buildReviewPrompt(session){
  var a=session.analysis;
  return [
    'Du bist Senior-Reviewer und bearbeitest einen Prüf- bzw. Überarbeitungsauftrag für ein bestehendes Projekt.',
    'Repository: '+session.repo.owner+'/'+session.repo.repo+' (Basis-Branch: '+session.settings.baseBranch+')',
    '','## Auftrag',session.request,
    '','## Analyse',a.understanding||'',
    a.affectedAreas&&a.affectedAreas.length?'Betroffene Bereiche: '+a.affectedAreas.join(', '):'',
    knowledgeBlock(session,[session.request,a.understanding,(a.affectedAreas||[]).join(' '),(a.searchTerms||[]).join(' '),(a.relevantFiles||[]).join(' ')],
      Math.floor((Number(session.settings.knowledgeChars)||14000)*0.5)),
    '','## Dateibaum (Auszug)',treeForPrompt(a.tree||[],4000),
    '','## Zu prüfender Code',a.codeContext||'Kein Code geladen.',
    '','## Aufgabe',
    'Prüfe genau das, was der Auftrag verlangt, am gezeigten Code. Antworte ausschließlich mit genau einem JSON-Objekt ohne Erklärtext:',
    '{"title":"kurzer Titel","summary":"Ergebnis der Prüfung in 2-6 Sätzen","findings":[{"title":"Befund","severity":"hoch|mittel|niedrig","detail":"was, wo (Datei/Funktion) und warum","files":["pfad"],"recommendation":"konkrete Empfehlung"}],"steps":['+STEP_JSON_SCHEMA+']}',
    'Regeln:',
    '- Befunde nur mit konkretem Bezug zum gezeigten Code; nichts erfinden. Gibt es nichts zu beanstanden, bleibt findings leer und summary sagt das.',
    '- steps: Verlangt der Auftrag eine Überarbeitung, Korrektur oder Verbesserung, leite daraus 1-6 Umsetzungsschritte ab (zusammengehörige Befunde in einem Schritt). Verlangt er nur eine Prüfung oder Bewertung, bleibt steps leer.',
    '- Schreibe auf Deutsch, Commit-Nachrichten auf Englisch.'
  ].filter(function(line){return line!==undefined;}).join('\n');
}

function planForPrompt(plan,onlyPending){
  return JSON.stringify({
    title:plan.title,summary:plan.summary,goals:plan.goals,assumptions:plan.assumptions,risks:plan.risks,
    findings:plan.findings&&plan.findings.length?plan.findings:undefined,
    steps:plan.steps.filter(function(step){return !onlyPending||step.status==='pending'||step.status==='failed';}).map(function(step){
      return {title:step.title,type:step.type,description:step.description,files:step.files,acceptance:step.acceptance,commitMessage:step.commitMessage,estimateMinutes:step.estimateMinutes};
    })
  },null,2);
}

// Relevant knowledge sections, or nothing at all when no section concerns the work.
function knowledgeBlock(session,texts,budget){
  var selected=selectKnowledge(session,texts,budget);
  return selected.text?'\n## Relevantes Projektwissen\n'+selected.text:'';
}

function buildRevisePlanPrompt(session,instruction){
  var plan=session.plan;
  var done=plan.steps.filter(function(step){return step.status==='done'||step.status==='skipped';});
  return [
    'Du bist Tech-Lead und überarbeitest einen bestehenden Implementierungsplan nach den Anweisungen des Nutzers.',
    '','## Ursprünglicher Entwicklungsauftrag',session.request,
    knowledgeBlock(session,[session.request,instruction,plan.steps.map(function(step){return step.title+' '+step.files.join(' ');}).join(' ')],4000),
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
  '- Gib den Code NICHT als Markdown, Diff oder vollständige Datei aus, sondern ausschließlich als Blöcke wie oben.',
  '- Wenn nichts zu ändern ist, antworte nur: KEINE ÄNDERUNGEN – <Begründung>',
  '- Brauchst du den Inhalt weiterer bestehender Dateien (z. B. aufgerufene Funktionen), rate nicht, sondern antworte nur: BENÖTIGE DATEIEN: pfad1, pfad2',
  '',
  'Beispiel einer korrekten Antwort (nur zur Form, Inhalt nicht übernehmen):',
  'ZUSAMMENFASSUNG: Begrüßung mit Ausrufezeichen',
  'DATEI: src/beispiel.js',
  '<<<<<<< SEARCH',
  'function greet(name) {',
  "  return 'Hallo ' + name;",
  '}',
  '=======',
  'function greet(name) {',
  "  return 'Hallo ' + name + '!';",
  '}',
  '>>>>>>> REPLACE',
  '',
  'Beginne deine Antwort direkt mit "ZUSAMMENFASSUNG:".'
].join('\n');

function planOverview(plan,step){
  return plan.steps.map(function(item,position){
    var mark=item===step?'▶':(item.status==='done'?'✓':(item.status==='skipped'?'–':'○'));
    return mark+' '+(position+1)+'. '+item.title;
  }).join('\n');
}

function buildStepPrompt(session,step,context){
  var plan=session.plan,index=plan.steps.indexOf(step),single=plan.steps.length===1;
  var knowledge=context.knowledge||stepKnowledge(session,step);
  return [
    single?'Du bist Senior-Softwareentwickler und setzt den folgenden Auftrag im Repository '+session.repo.owner+'/'+session.repo.repo+' direkt und vollständig um.'
      :'Du bist Senior-Softwareentwickler und setzt genau EINEN Schritt eines Implementierungsplans im Repository '+session.repo.owner+'/'+session.repo.repo+' um. Konzentriere dich ausschließlich auf diesen Schritt.',
    '','## '+(single?'Auftrag':'Gesamtauftrag (Hintergrund)'),clip(session.request,1500),
    single?'':'\n## Plan: '+(plan.title||session.title)+'\n'+planOverview(plan,step),
    '','## '+(single?'Umsetzung':'Aktueller Schritt '+(index+1)+'/'+plan.steps.length)+': '+step.title,
    'Typ: '+step.type,
    'Beschreibung: '+step.description,
    step.files.length?'Geplante Dateien: '+step.files.join(', '):'',
    step.acceptance.length?'Akzeptanzkriterien:\n- '+step.acceptance.join('\n- '):'',
    step.note?'Hinweis des Nutzers: '+step.note:'',
    knowledge.text?'\n## Projektwissen zu diesem Schritt\n'+knowledge.text:'',
    context.parts>1?'\n## Teil '+context.part+' von '+context.parts+' dieses Schritts\nBearbeite in diesem Teil ausschließlich: '+(context.files.map(function(file){return file.path;}).concat(context.missing).join(', ')||'neue Dateien')
      +'.\nDie übrigen Dateien des Schritts ('+context.otherFiles.join(', ')+') werden in eigenen Teilen bearbeitet – für sie hier keine Änderungen ausgeben.':'',
    '','## Aktueller Dateiinhalt im Arbeits-Branch',context.filesText||'Keine Dateien geladen.',
    context.missing.length?'\nNoch nicht vorhandene Dateien (bei Bedarf als NEUE DATEI anlegen): '+context.missing.join(', '):'',
    context.snippetsText?'\n## Weitere Fundstellen aus der Codesuche\n'+context.snippetsText:'',
    '',EDIT_FORMAT_RULES
  ].filter(function(line){return line!=='';}).join('\n');
}

// The format rules stay at the very end: small models follow the last instructions most reliably.
function withoutFormatRules(prompt){
  return prompt.slice(-EDIT_FORMAT_RULES.length)===EDIT_FORMAT_RULES?prompt.slice(0,-EDIT_FORMAT_RULES.length).replace(/\n+$/,''):prompt;
}

// Full repair: nothing was written, the whole step is generated again. Incremental repair: the working changes stay
// applied (see the current file contents) and the AI only delivers the corrections, like an agent iterating on errors.
function buildRepairPrompt(session,step,context,problem,previousOutput,repair){
  var incremental=!!(repair&&repair.incremental);
  return [
    withoutFormatRules(buildStepPrompt(session,step,context)),
    incremental&&repair.applied?'\n## Bereits angewendete Änderungen dieses Schritts (im Dateiinhalt oben enthalten)\n'+clip(repair.applied,5000):'',
    '\n## Problem\n'+problem,
    incremental?'':'\n## Deine vorige Antwort (gekürzt)\n'+clip(previousOutput,6000),
    '\n'+EDIT_FORMAT_RULES,
    incremental
      ?'Behebe nur dieses Problem. Die Dateiinhalte oben zeigen den aktuellen Stand inklusive der bereits angewendeten Änderungen. Gib NUR die zusätzlich nötigen Korrektur-Blöcke aus, keine bereits angewendeten Änderungen.'
      :'Korrigiere die Antwort. Die Dateiinhalte oben zeigen den aktuellen Stand. Gib ALLE Änderungen dieses Schritts erneut vollständig im Ausgabeformat aus.'
  ].filter(function(line){return line!=='';}).join('\n');
}

// Converts an answer that ignored the edit format into it, without re-solving the step (short prompt, temperature 0).
function buildFormatFixPrompt(session,step,context,previousOutput){
  var files=context.files.map(function(file){return file.path;}).concat(context.missing||[]);
  return [
    'Du bist ein Formatkonverter für Codeänderungen. Eine KI hat für den Schritt "'+step.title+'" Änderungen beschrieben, aber nicht im geforderten Format.',
    'Übertrage GENAU diese Änderungen in das Ausgabeformat – nichts hinzufügen, nichts weglassen, keine eigene Lösung entwerfen.',
    'Vollständige Dateien, Markdown-Code-Blöcke oder Diffs wandelst du in SEARCH/REPLACE-Blöcke um, deren SEARCH-Teil exakt aus dem aktuellen Dateiinhalt stammt.',
    'Enthält die Antwort tatsächlich keine Änderungen, antworte nur: KEINE ÄNDERUNGEN – <Begründung>',
    files.length?'Dateien dieses Schritts: '+files.join(', '):'',
    context.missing&&context.missing.length?'Noch nicht vorhanden (als NEUE DATEI anlegen): '+context.missing.join(', '):'',
    '','## Aktueller Dateiinhalt',context.filesText||'Keine Dateien geladen.',
    '','## Umzuwandelnde Antwort',clip(stripThink(previousOutput),24000),
    '',EDIT_FORMAT_RULES
  ].filter(function(line){return line!=='';}).join('\n');
}

/* ---------- AI robustness: context budget, loop detection, chunked answers ---------- */

// Code tokenizes worse than prose, so budgets assume ~3 characters per token.
var CHARS_PER_TOKEN=3;
var CONTEXT_RESERVE_TOKENS=768;
var MAX_CONTINUATION_PARTS=6;

function aiBudget(session,requestedTokens){
  var contextTokens=Math.max(4096,Number(session.settings.contextTokens)||32768);
  var outputTokens=Math.max(1024,Math.min(Number(requestedTokens)||Number(session.settings.maxOutputTokens)||8192,Math.floor(contextTokens*0.45)));
  return {contextTokens:contextTokens,outputTokens:outputTokens,promptChars:(contextTokens-outputTokens-CONTEXT_RESERVE_TOKENS)*CHARS_PER_TOKEN};
}

function contextLimitError(message){
  var error=new Error(message);
  error.code='AI_CONTEXT_LIMIT';
  return error;
}

function isContextError(error){
  return !!error&&(error.code==='AI_CONTEXT_LIMIT'||/context.{0,30}(?:length|window|limit)|exceeds?.{0,40}context|maximum context|prompt.{0,20}too long|too many tokens/i.test(String(error.message||'')));
}

// Shortens the longest "## " sections until the prompt fits; the last section (task and format rules) stays intact.
function fitPromptToBudget(prompt,maxChars){
  if(prompt.length<=maxChars)return {prompt:prompt,trimmed:0};
  var parts=prompt.split(/\n(?=## )/);
  var tail=parts.length>1?parts.pop():'';
  var excess=prompt.length-maxChars+120*parts.length,trimmed=0;
  while(excess>0){
    var longest=-1;
    for(var index=1;index<parts.length;index++){
      if(/^## Ausgabeformat/.test(parts[index]))continue;
      if(longest===-1||parts[index].length>parts[longest].length)longest=index;
    }
    if(longest===-1||parts[longest].length<800)break;
    var cut=Math.min(excess,parts[longest].length-600);
    parts[longest]=parts[longest].slice(0,parts[longest].length-cut)+'\n[… '+cut+' Zeichen aus Platzgründen gekürzt …]';
    excess-=cut;trimmed+=cut;
  }
  var result=parts.concat(tail?[tail]:[]).join('\n');
  if(result.length>maxChars)throw contextLimitError('Der Prompt passt auch gekürzt nicht in das Kontextfenster ('+formatChars(result.length)+' > '+formatChars(maxChars)+').');
  return {prompt:result,trimmed:trimmed};
}

// Detects degenerate streams: one line, a block of lines or a long passage repeating at the end of the output.
// Returns the text up to the first repetition so complete content before the loop can still be used.
function detectRepetition(text){
  text=String(text||'');
  if(text.length<400)return null;
  var lines=text.slice(-12000).split('\n');
  lines.pop();
  for(var period=1;period<=12;period++){
    var needed=period===1?10:4;
    if(lines.length<period*needed)continue;
    var block=lines.slice(lines.length-period).join('\n');
    if(block.replace(/[\s{}()[\];,.]/g,'').length<(period===1?10:30))continue;
    var count=1;
    for(;;){
      var start=lines.length-period*(count+1);
      if(start<0||lines.slice(start,start+period).join('\n')!==block)break;
      count++;
    }
    if(count>=needed){
      // Keep the first copy of the repeated run and drop every further copy plus the unfinished last line.
      var removed=lines.slice(lines.length-period*(count-1)).join('\n')+'\n'+text.slice(text.lastIndexOf('\n')+1);
      return {reason:(period===1?'Zeile':'Block aus '+period+' Zeilen')+' '+count+'-mal wiederholt',clean:text.slice(0,text.length-removed.length)};
    }
  }
  var probe=text.slice(-260);
  if(probe.trim().length>=150){
    var first=text.indexOf(probe),occurrences=0,cursor=first;
    while(cursor!==-1&&occurrences<4){occurrences++;cursor=text.indexOf(probe,cursor+probe.length);}
    if(occurrences>=4)return {reason:'Abschnitt '+occurrences+'-mal wiederholt',clean:text.slice(0,first+probe.length)};
  }
  return null;
}

function editIdentity(edit){
  return edit.op+'\u0000'+edit.path+'\u0000'+(edit.op==='replace'?edit.search:'');
}

// Adds edits that are not yet present; identical repeats are dropped silently, conflicting duplicates with a warning.
function mergeEdits(target,edits,warnings){
  var added=0;
  edits.forEach(function(edit){
    var identity=editIdentity(edit);
    var existing=target.find(function(item){return editIdentity(item)===identity;});
    if(existing){
      if(JSON.stringify(existing)!==JSON.stringify(edit)&&warnings)warnings.push('Doppelte Änderung für '+edit.path+' verworfen – die erste Fassung bleibt.');
      return;
    }
    target.push(edit);added++;
  });
  return added;
}

function continuationPrompt(basePrompt,delivered,reason){
  var verbs={replace:'Ersetzen',write:'Neue Datei',delete:'Löschen'};
  return basePrompt+'\n\n## Fortsetzung\n'
    +(reason==='loop'?'Deine vorige Antwort hat sich wiederholt und wurde abgebrochen.':'Deine vorige Antwort wurde am Ausgabelimit abgeschnitten.')
    +(delivered.length?' Diese Änderungen sind bereits vollständig übernommen – NICHT wiederholen:\n'+delivered.map(function(edit){
      var first=edit.op==='replace'?String(edit.search||'').split('\n').find(function(line){return line.trim();})||'':'';
      return '- '+verbs[edit.op]+' '+edit.path+(first?' (SEARCH beginnt mit: '+clip(first.trim(),80)+')':'');
    }).join('\n'):' Bisher wurde keine Änderung vollständig übermittelt.')
    +'\nGib ausschließlich die noch FEHLENDEN Änderungen dieses Teils im Ausgabeformat aus – knapp, ohne Zusammenfassung, ohne Wiederholungen, mit möglichst kleinen SEARCH-Blöcken. Wenn nichts mehr fehlt, antworte nur: FERTIG';
}

// Requests edit blocks in as many parts as needed: complete blocks of a truncated or looping answer are kept and the
// AI continues with the missing changes only. Stops when a continuation brings no new change.
async function generateEditsChunked(session,label,prompt,options){
  var edits=[],warnings=[],outputs=[],recovered=[],needFiles=[],summary='',noChanges=false,noChangesReason='',idle=0,emptyRetried=false;
  var current=prompt;
  for(var part=1;part<=MAX_CONTINUATION_PARTS;part++){
    var text,stop=null;
    try{
      text=(await ai(session,label+(part>1?' · Fortsetzung '+(part-1):''),current,Object.assign({},options,{feed:'edits'}))).text;
    }catch(error){
      if(error.code==='AI_EMPTY'&&!emptyRetried){
        emptyRetried=true;part--;
        log(session,'warn',label,error.message+' Neuer Versuch mit direkter Formatvorgabe.');
        current=current.replace(/\n\nDeine vorige Antwort war leer\.[^\n]*$/,'')+'\n\nDeine vorige Antwort war leer. Antworte jetzt direkt, beginnend mit "ZUSAMMENFASSUNG:".';
        options=Object.assign({},options,{temperature:Math.max(0.4,Number(options&&options.temperature)||0)});
        continue;
      }
      if(error.code==='AI_EMPTY'&&part>1)break;
      if(!(isTruncated(error)||error.code==='AI_LOOP')||!error.partial)throw error;
      text=error.partial;stop=error.code==='AI_LOOP'?'loop':'length';
    }
    outputs.push(text);
    var parsed=parseEditBlocks(text,{complete:!stop,newFiles:options&&options.newFiles});
    parsed.recovered.forEach(function(note){if(recovered.indexOf(note)===-1)recovered.push(note);});
    parsed.needFiles.forEach(function(path){if(needFiles.indexOf(path)===-1)needFiles.push(path);});
    if(!summary)summary=parsed.summary;
    if(part===1){noChanges=parsed.noChanges;noChangesReason=parsed.noChangesReason;}
    parsed.warnings.forEach(function(warning){if(!(stop&&/Unvollständiger Block/.test(warning)))warnings.push(warning);});
    var added=mergeEdits(edits,parsed.edits,warnings);
    if(!stop||/^\s*FERTIG\s*$/m.test(text))break;
    idle=added?0:idle+1;
    if(idle>=2){warnings.push('Fortsetzungen ohne neue Änderungen – Antwort wird mit '+edits.length+' Änderung(en) abgeschlossen.');break;}
    if(part===MAX_CONTINUATION_PARTS){warnings.push('Maximale Anzahl von '+MAX_CONTINUATION_PARTS+' Antwortteilen erreicht.');break;}
    log(session,'warn',label,(stop==='loop'?'Antwort wiederholte sich':'Antwort erreichte das Ausgabelimit')+' – '+added+' vollständige Änderung(en) übernommen, Teil '+(part+1)+' wird angefordert.');
    current=continuationPrompt(prompt,edits,stop);
  }
  if(recovered.length)log(session,'info',label,'Abweichendes Antwortformat automatisch verarbeitet: '+recovered.join(', ')+'.');
  return {edits:edits,warnings:warnings,summary:summary,noChanges:noChanges&&!edits.length,noChangesReason:noChangesReason,needFiles:needFiles,
    output:outputs.join('\n\n--- Fortsetzung ---\n\n'),parts:outputs.length};
}

function fileBlockLength(file){return file.content.length+file.path.length+60;}

// Splits a step into parts whose file contents fit the prompt budget; each part edits only its own files.
function planStepParts(session,step,context,budget,repair){
  var empty={files:[],missing:context.missing,snippets:[],snippetsText:'',filesText:'',knowledge:context.knowledge};
  var base=(repair?buildRepairPrompt(session,step,empty,repair.problem,repair.output,repair):buildStepPrompt(session,step,empty)).length+600;
  var available=Math.floor(budget.promptChars-base);
  if(available<3000)throw contextLimitError('Das Kontextfenster ('+budget.contextTokens+' Tokens) ist für diesen Schritt zu klein. Bitte unter „KI-Budget“ vergrößern.');
  var files=context.files.map(function(file){
    if(fileBlockLength(file)<=available)return file;
    var keep=Math.max(1000,available-file.path.length-200);
    return Object.assign({},file,{content:file.content.slice(0,keep),truncated:true});
  });
  var groups=[],current=[],used=0;
  files.forEach(function(file){
    var size=fileBlockLength(file);
    if(current.length&&used+size>available){groups.push(current);current=[];used=0;}
    current.push(file);used+=size;
  });
  if(current.length||!groups.length)groups.push(current);
  var snippetsFit=context.snippetsText&&(groups.length===1&&used+context.snippetsText.length<=available);
  return groups.map(function(group,index){
    var others=files.filter(function(file){return group.indexOf(file)===-1;}).map(function(file){return file.path;});
    return {files:group,filesText:filesBlock(group),missing:index===groups.length-1?context.missing:[],
      snippets:snippetsFit?context.snippets:[],snippetsText:snippetsFit?context.snippetsText:'',
      part:index+1,parts:groups.length,otherFiles:others,knowledge:context.knowledge};
  });
}

// Second chance before a full regeneration: the existing answer is converted into the edit format.
async function fixEditFormat(session,step,part,label,result,callOptions){
  if(!stripThink(result.output).trim())return result;
  setStepPhase(session,step,'generate','active','Antwortformat wird korrigiert …');
  log(session,'warn',label,'Die Antwort enthält keine erkennbaren Änderungsblöcke – sie wird von der KI in das Änderungsformat übertragen.');
  var fixed=await generateEditsChunked(session,label+' · Formatkorrektur',buildFormatFixPrompt(session,step,part,result.output),
    Object.assign({},callOptions,{temperature:0}));
  if(!fixed.edits.length&&!fixed.noChanges){
    log(session,'warn',label,'Auch die Formatkorrektur enthielt keine Änderungsblöcke.');
    return result;
  }
  log(session,'success',label,fixed.edits.length?'Formatkorrektur erfolgreich: '+fixed.edits.length+' Änderung(en) erkannt.':'Formatkorrektur: laut KI sind keine Änderungen nötig.');
  return Object.assign({},fixed,{needFiles:[],summary:fixed.summary||result.summary,warnings:result.warnings.concat(fixed.warnings),
    output:result.output+'\n\n--- Formatkorrektur ---\n\n'+fixed.output});
}

async function generateStepEdits(session,step,context,label,repair,temperature){
  var shrink=1,lastError=null;
  for(var round=0;round<3;round++){
    var budget=aiBudget(session,session.settings.maxOutputTokens);
    budget.promptChars=Math.floor(budget.promptChars*shrink);
    try{
      var parts=planStepParts(session,step,context,budget,repair);
      if(parts.length>1)log(session,'info',label,'Dateien passen nicht in ein Kontextfenster – der Schritt wird in '+parts.length+' Teilen generiert: '
        +parts.map(function(part){return part.files.map(function(file){return file.path;}).join(', ')||'neue Dateien';}).join(' | '));
      var merged={edits:[],warnings:[],summary:'',noChanges:true,noChangesReason:'',outputs:[],needFiles:[]};
      for(var index=0;index<parts.length;index++){
        var part=parts[index];
        var prompt=repair?buildRepairPrompt(session,step,part,repair.problem,repair.output,repair):buildStepPrompt(session,step,part);
        var partLabel=label+(parts.length>1?' · Teil '+part.part+'/'+parts.length:'');
        var callOptions={maxTokens:budget.outputTokens,temperature:temperature,promptChars:budget.promptChars,newFiles:part.missing};
        var result=await generateEditsChunked(session,partLabel,prompt,callOptions);
        if(!result.edits.length&&!result.noChanges&&!(result.needFiles||[]).length)result=await fixEditFormat(session,step,part,partLabel,result,callOptions);
        (result.needFiles||[]).forEach(function(path){if(merged.needFiles.indexOf(path)===-1)merged.needFiles.push(path);});
        mergeEdits(merged.edits,result.edits,merged.warnings);
        merged.warnings=merged.warnings.concat(result.warnings);
        merged.summary=merged.summary||result.summary;
        if(!result.noChanges)merged.noChanges=false;
        merged.noChangesReason=merged.noChangesReason||result.noChangesReason;
        merged.outputs.push(result.output);
      }
      merged.noChanges=merged.noChanges&&!merged.edits.length;
      merged.output=merged.outputs.join('\n\n=== Nächster Teil ===\n\n');
      return merged;
    }catch(error){
      if(!isContextError(error)||round===2)throw error;
      lastError=error;shrink*=0.6;
      log(session,'warn',label,'Kontextfenster überschritten ('+error.message+') – neuer Versuch mit '+Math.round(shrink*100)+' % des Kontextbudgets.');
    }
  }
  throw lastError;
}

/* ---------- runners & AI calls ---------- */

function startRunner(session,kind){
  if(runners[session.id])throw new Error('Für diese Sitzung läuft bereits ein Vorgang.');
  var runner={kind:kind,controller:typeof AbortController!=='undefined'?new AbortController():null,pauseRequested:false,startedAt:Date.now(),leaseId:uid()};
  runner.employeeId=String((currentUser()||{}).id||'');
  runner.selection=window.LocalOllama&&window.LocalOllama.getSelection?window.LocalOllama.getSelection():undefined;
  runners[session.id]=runner;
  runner.ready=api('POST','/api/dev/lease',{sessionId:session.id,action:'acquire',leaseId:runner.leaseId});
  function leaseFailed(error){
    runner.leaseError=error;
    if(runner.controller)runner.controller.abort();
    toast('Entwicklungssitzung: '+error.message,true);
  }
  runner.ready.catch(leaseFailed);
  if(typeof setInterval==='function'&&typeof document!=='undefined'){
    runner.leaseTimer=setInterval(function(){
      runner.ready.then(function(){return api('POST','/api/dev/lease',{sessionId:session.id,action:'renew',leaseId:runner.leaseId});}).catch(leaseFailed);
    },20000);
  }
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
  if(runner){
    if(runner.leaseTimer)clearInterval(runner.leaseTimer);
    runner.ready.then(function(){return saveSession(session);}).catch(function(error){
      toast('Entwicklungssitzung nicht gespeichert: '+error.message,true);
    }).then(function(){
      return api('POST','/api/dev/lease',{sessionId:session.id,action:'release',leaseId:runner.leaseId});
    }).catch(function(error){toast('Reservierung konnte nicht freigegeben werden: '+error.message,true);});
  }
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
  var verifyRound=session.status==='verifying'?currentRound(session):null;
  var steps=verifyRound?verifyRound.phases.map(function(phase){
    return {title:phase.title,status:phase.status==='active'?'running':phase.status==='error'?'failed':phase.status,detail:phase.detail||''};
  }):planning?session.phases.map(function(phase){
    return {title:phase.title,status:phase.status==='active'?'running':phase.status==='error'?'failed':phase.status,detail:phase.detail||''};
  }):(session.plan?session.plan.steps.map(function(step){
    var active=(step.phases||[]).find(function(phase){return phase.status==='active';});
    return {title:step.title,status:step.status,detail:step.commit?step.commit.sha.slice(0,7)+(step.diff?' · +'+step.diff.added+'/−'+step.diff.removed:''):(step.status==='running'&&active?active.title+(active.detail?': '+active.detail:''):(step.lastError||''))};
  }):[]);
  return {
    sessionId:session.id,taskId:session.taskId||'',projectId:session.projectId,title:session.plan&&session.plan.title||session.title||'KI-Entwicklung',
    kind:planning?'planning':verifyRound?'verify':'execution',status:session.status,percent:progress.percent,label:progress.label,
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
  if(usesCopilot(session))Promise.resolve().then(function(){return api('POST','/api/dev/copilot/abort',{sessionId:session.id});}).catch(function(){});
  log(session,'warn','Steuerung','Stopp angefordert – laufende KI-Anfrage wird abgebrochen.');
}

async function ai(session,purpose,prompt,options){
  var opts=options||{};
  if(!window.LocalOllama||typeof window.LocalOllama.generate!=='function')throw new Error('Keine KI-Schnittstelle geladen.');
  checkAbort(session);
  var runner=runners[session.id];
  if(runner){await runner.ready;if(runner.leaseError)throw runner.leaseError;}
  if(runner&&String((currentUser()||{}).id||'')!==runner.employeeId)
    throw Object.assign(new Error('Das angemeldete Konto wurde gewechselt.'),{name:'AbortError'});
  var started=Date.now();
  var budget=aiBudget(session,opts.maxTokens);
  var fitted=fitPromptToBudget(prompt,Math.min(budget.promptChars,opts.promptChars||Infinity));
  if(fitted.trimmed)log(session,'warn',purpose,'Prompt an das Kontextfenster angepasst: '+formatChars(fitted.trimmed)+' aus den längsten Abschnitten gekürzt.');
  prompt=fitted.prompt;
  log(session,'ai',purpose,'KI-Anfrage an '+providerLabel()+': '+formatChars(prompt.length)+' Prompt (~'+Math.ceil(prompt.length/CHARS_PER_TOKEN).toLocaleString('de-DE')+' Tokens), max. '+budget.outputTokens+' Ausgabe-Tokens, Kontextfenster '+budget.contextTokens+'.');
  log(session,'debug',purpose,'Vollständiger Prompt',prompt);
  session.live={purpose:purpose,text:'',startedAt:started,chars:0,feed:opts.feed==='edits'?[]:null};
  if(opts.feed==='edits')ui.feedOpen={};
  renderLive(session);
  // A per-call controller lets loop detection cancel only this request; stopping the runner cancels it as well.
  var call=typeof AbortController!=='undefined'?new AbortController():null;
  var runnerSignal=runner&&runner.controller?runner.controller.signal:null;
  if(call&&runnerSignal){
    if(runnerSignal.aborted)call.abort();
    else runnerSignal.addEventListener('abort',function(){call.abort();},{once:true});
  }
  var loop=null,checkedAt=0;
  var result;
  try{
    result=await window.LocalOllama.generate(AI_PATH,{
      devPrompt:prompt,
      maxTokens:budget.outputTokens,
      contextTokens:budget.contextTokens,
      temperature:opts.temperature===undefined?0.2:opts.temperature
    },{
      selection:runner&&runner.selection,
      signal:call?call.signal:undefined,
      onProgress:function(text){
        if(!session.live)return;
        session.live.text=text;session.live.chars=text.length;
        if(session.live.feed)session.live.feed=editStreamFeed(text,false);
        scheduleLive(session);
        if(!loop&&text.length-checkedAt>=400){
          checkedAt=text.length;
          loop=detectRepetition(text);
          if(loop&&call){
            log(session,'warn',purpose,'Wiederholungsschleife erkannt ('+loop.reason+') – Anfrage wird abgebrochen, vollständige Inhalte davor bleiben erhalten.');
            call.abort();
          }
        }
      }
    });
  }catch(error){
    if(loop&&!(runnerSignal&&runnerSignal.aborted))throw loopFailure(loop);
    if(isTruncated(error))error.partial=session.live&&session.live.text||'';
    if(isContextError(error)&&!error.code)error.code='AI_CONTEXT_LIMIT';
    throw error;
  }
  var text=String(result&&result.text||'');
  // The stream may finish before the abort lands; a looping answer is still not accepted as a whole.
  if(!loop&&text.length>=400)loop=detectRepetition(text);
  if(loop){if(session.live)session.live.done=true;throw loopFailure(loop);}
  if(session.live){session.live.text=text;session.live.done=true;if(session.live.feed)session.live.feed=editStreamFeed(text,true);}
  renderLive(session);
  log(session,'ai',purpose,'KI-Antwort erhalten: '+formatChars(text.length)+' in '+formatDuration(Date.now()-started)+(result&&result.model?' · Modell '+result.model:'')+'.');
  log(session,'debug',purpose,'Vollständige KI-Antwort',text);
  if(!stripThink(text).trim()){
    var empty=new Error(text.trim()?'Die KI hat nur Überlegungen (<think>) und keine Antwort geliefert.':'Die KI hat eine leere Antwort geliefert.');
    empty.code='AI_EMPTY';throw empty;
  }
  return {text:text,model:result&&result.model||''};
}

function loopFailure(loop){
  var error=new Error('Die KI-Antwort hat sich wiederholt ('+loop.reason+').');
  error.code='AI_LOOP';error.partial=loop.clean;
  return error;
}

function isTruncated(error){return !!error&&(error.code==='AI_OUTPUT_TRUNCATED'||/abgeschnitten/i.test(String(error.message||'')));}

// Up to two retries: invalid JSON gets a strict format reminder, truncated output a doubled budget and a request
// for compact answers (small models tend to ramble until the output limit). Looping answers are retried with more
// sampling variety instead (greedy decoding makes loops more likely). With options.salvage(data) a cut-off answer
// whose complete part passes the check is accepted instead of retrying.
async function aiJson(session,purpose,prompt,options){
  var opts=Object.assign({},options||{}),suffix='',salvage=opts.salvage;
  delete opts.salvage;
  for(var attempt=0;;attempt++){
    try{
      var result=await ai(session,purpose,prompt+suffix,opts);
      return {data:parseJsonLoose(result.text),model:result.model};
    }catch(error){
      if(isAbort(error))throw error;
      if(salvage&&(isTruncated(error)||error.code==='AI_LOOP')&&error.partial){
        var rescued=salvageJson(error.partial);
        if(rescued&&salvage(rescued)){
          log(session,'warn',purpose,'Vollständiger Teil der '+(error.code==='AI_LOOP'?'sich wiederholenden':'abgeschnittenen')+' Antwort übernommen.');
          return {data:rescued,model:'',partial:true};
        }
      }
      if(attempt>=2)throw error;
      if(error.code==='AI_LOOP'){
        opts.temperature=0.5+attempt*0.2;
        suffix='\n\nWICHTIG: Antworte kompakt und ausschließlich mit EINEM vollständigen JSON-Objekt. Wiederhole keine Einträge; jeder Eintrag muss sich von den anderen unterscheiden.';
        log(session,'warn',purpose,'Antwort wiederholte sich – neuer Versuch mit Temperatur '+opts.temperature.toFixed(1)+' und kompakter Formatvorgabe.');
      }else if(isTruncated(error)){
        opts.temperature=0;
        opts.maxTokens=Math.min(16384,Math.round((opts.maxTokens||session.settings.maxOutputTokens)*2));
        suffix='\n\nWICHTIG: Antworte kompakt (kurze Sätze, keine Wiederholungen, keine Gedankengänge) und ausschließlich mit EINEM vollständigen JSON-Objekt.';
        log(session,'warn',purpose,'Antwort wurde abgeschnitten – neuer Versuch mit '+opts.maxTokens+' Ausgabe-Tokens und kompakter Formatvorgabe.');
      }else if(/JSON/.test(String(error.message||''))||error.code==='AI_EMPTY'){
        opts.temperature=0;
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
  var body={
    sessionId:session.id,projectId:session.projectId,owner:session.repo.owner,repo:session.repo.repo,
    baseBranch:session.settings.baseBranch,workBranch:session.settings.workBranch
  };
  var projects=window.ProjectsModule;
  var candidates=projects&&typeof projects.getGitHubTokenCandidates==='function'
    ?projects.getGitHubTokenCandidates():[githubToken()];
  var data,token;
  for(var index=0;index<candidates.length;index++){
    token=candidates[index];
    try{
      data=await api('POST','/api/dev/workspace',body,{githubToken:token});
      break;
    }catch(error){
      if(error.status!==403||error.data&&error.data.authRequired
        ||!/repository nicht gefunden oder kein zugriff/i.test(error.message)||index===candidates.length-1)throw error;
    }
  }
  var user=currentUser(),employeeId=String(user&&user.id||'');
  if(data.action==='cloned'||data.action==='resumed'){
    delete workspaceTokens[session.id];
    if(employeeId&&token)workspaceTokens[session.id]={employeeId:employeeId,token:token};
  }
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
  if(!await ensureCurrentClient())return;
  var project=getProject(session.projectId);
  if(!project){toast('Projekt nicht gefunden.',true);return;}
  session.repo=githubOf(project);
  if(!session.repo){toast('Für die KI-Entwicklung muss am Projekt ein GitHub-Repository hinterlegt sein.',true);return;}
  if(!session.title)session.title=clip(session.request.split('\n')[0],80);
  if(!session.settings.workBranchManual||!session.settings.workBranch)session.settings.workBranch=defaultWorkBranch(session);
  startRunner(session,'planning');
  session.status='planning';
  session.analysis={};
  delete session.completedWithoutChanges;
  var forcedKind=normalizeKind(session.settings.taskKind),autoRun=false;
  session.phases=PLANNING_PHASES.concat(forcedKind?KIND_PHASES[forcedKind]:[]).map(function(phase){return {id:phase.id,title:phase.title,icon:phase.icon,status:'pending'};});
  ui.stageView='';
  log(session,'info','Planung','Analyse gestartet für „'+session.title+'“ mit '+providerLabel()+' · Auftragsart: '+TASK_KINDS[session.settings.taskKind||'auto'].label+'.');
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
        session.analysis.knowledgeSections=[];
        return;
      }
      var digest=buildKnowledgeDigest(session,documents);
      session.analysis.knowledgeDigest=digest.text;
      session.analysis.knowledgeFiles=digest.stats;
      session.analysis.knowledgeSections=knowledgeSectionsFromDocuments(documents);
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
      session.analysis.kind=forcedKind||normalizeKind(String(data.kind||'').toLowerCase())||'feature';
      session.analysis.directStep=data.step&&typeof data.step==='object'?data.step:null;
      if(!forcedKind){
        session.phases=session.phases.concat(KIND_PHASES[session.analysis.kind].map(function(item){return {id:item.id,title:item.title,icon:item.icon,status:'pending'};}));
        log(session,'info','Kontextanalyse','Auftragsart erkannt: '+TASK_KINDS[session.analysis.kind].label+'.');
      }
      log(session,'info','Kontextanalyse','Verständnis: '+session.analysis.understanding);
      log(session,'info','Kontextanalyse','Suchbegriffe: '+(session.analysis.searchTerms.join(', ')||'keine')+' · Relevante Dateien: '+(session.analysis.relevantFiles.join(', ')||'keine'));
      phase.detail=TASK_KINDS[session.analysis.kind].label+' · '+session.analysis.relevantFiles.length+' relevante Dateien, '+session.analysis.searchTerms.length+' Suchbegriffe';
      phase.items=[{label:'Auftragsart',value:TASK_KINDS[session.analysis.kind].label},{label:'Verständnis',value:session.analysis.understanding},{label:'Bereiche',value:session.analysis.affectedAreas.join(', ')||'–'}];
    });
    var kind=session.analysis.kind;
    if(kind==='change'){
      await runPhase(session,'direct',async function(phase){
        session.plan=directPlan(session);
        var step=session.plan.steps[0];
        phase.detail=step.title+' · '+(step.files.join(', ')||'Dateien ermittelt die KI bei der Umsetzung');
        phase.items=[{label:'Änderung',value:step.description},{label:'Dateien',value:step.files.join(', ')||'–'}];
      });
      if(session.plan.title)session.title=session.plan.title;
      if(!session.settings.workBranchManual)session.settings.workBranch=defaultWorkBranch(session);
      session.status='planned';
      autoRun=session.settings.autoExecute!==false;
      log(session,'success','Planung','Direkte Änderung festgelegt: '+session.plan.steps[0].title+(autoRun?' – Umsetzung startet ohne Planfreigabe.':' – bitte prüfen und Umsetzung starten.'));
    }else{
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
        var review=kind==='review';
        var result=await aiJson(session,review?'Prüfung':'Implementierungsplan',review?buildReviewPrompt(session):buildPlanPrompt(session),{maxTokens:6000});
        var plan=normalizePlan(Object.assign({},result.data,{kind:kind}));
        if(!review&&!plan.steps.length)throw new Error('Die KI hat keine Umsetzungsschritte geliefert.');
        if(review&&!plan.summary&&!plan.findings.length&&!plan.steps.length)throw new Error('Die KI hat kein Prüfergebnis geliefert.');
        plan.model=result.model;
        session.plan=plan;
        phase.detail=(review?plan.findings.length+' Befunde · ':'')+plan.steps.length+' Schritte';
        phase.items=plan.findings.map(function(item){return {label:'['+SEVERITY_LABELS[item.severity]+'] '+item.title,value:item.files.join(', ')||'–'};})
          .concat(plan.steps.map(function(step,index){return {label:(index+1)+'. '+step.title,value:step.files.join(', ')||'–'};}));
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
        session.plan.revisions.push({at:nowIso(),by:'ki',text:(kind==='review'?'Prüfung erstellt ('+session.plan.findings.length+' Befunde, ':'Plan erstellt (')+session.plan.steps.length+' Schritte)'});
        phase.detail=session.plan.steps.length+' Schritte'+(minutes?' · ca. '+formatDuration(minutes*60000)+' Aufwand':'')+' · '+newFiles+' neue Dateien';
      });
      session.status='planned';
      if(kind==='review'){
        log(session,'success','Prüfung','Prüfergebnis bereit: '+session.plan.findings.length+' Befunde, '+session.plan.steps.length+' vorgeschlagene Überarbeitungsschritte.');
        toast('KI-Entwicklung: Prüfergebnis für „'+session.title+'“ ist bereit.');
      }else{
        log(session,'success','Planung','Implementierungsplan bereit: '+session.plan.steps.length+' Schritte. Bitte prüfen, anpassen und speichern.');
        toast('KI-Entwicklung: Plan für „'+session.title+'“ ist bereit.');
      }
    }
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
  if(autoRun)await runExecution(session);
}

// A direct change needs no planning call: the analysis already describes the one step.
function directPlan(session){
  var a=session.analysis,raw=a.directStep||{};
  var files=asList(raw.files,12).map(cleanPath).filter(Boolean);
  if(!files.length)files=(a.relevantFiles||[]).concat(a.newFiles||[]).slice(0,8);
  var title=String(raw.title||session.title||clip(session.request.split('\n')[0],80)).trim();
  var description=String(raw.description||'').trim()||[session.request,a.understanding].filter(Boolean).join('\n\n');
  var plan=normalizePlan({kind:'change',title:title,summary:a.understanding||'',risks:a.risks||[],assumptions:a.openQuestions||[],
    steps:[Object.assign({},raw,{title:title,description:description,files:files})]});
  plan.revisions.push({at:nowIso(),by:'ki',text:'Direkte Änderung festgelegt'});
  return plan;
}

// A review that needs no changes is complete without a branch, commits or verification.
function completeWithoutChanges(session){
  if(isRunning(session)||!session.plan)return;
  session.status='completed';
  session.completedWithoutChanges=true;
  session.plan.steps.forEach(function(step){if(step.status==='pending'||step.status==='failed')step.status='skipped';});
  log(session,'success','Abschluss','Abgeschlossen ohne Code-Änderungen'+(session.plan.findings.length?' ('+session.plan.findings.length+' Befunde dokumentiert)':'')+'.');
  ui.stageView='';
  updateProgress(session);
  syncTask(session);
  scheduleSave(session,true);
  render();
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
  var filesBudget=Math.max(6000,budget-stepKnowledgeBudget(session)-8000);
  var paths=[];
  step.files.concat(extraPaths||[]).forEach(function(path){if(path&&paths.indexOf(path)===-1)paths.push(path);});
  var loaded=[],missing=[],used=0,snippets=[];
  if(paths.length){
    // Files are read up to the context budget; planStepParts splits the step when they do not fit together.
    var perFile=Math.max(3000,Math.min(60000,Math.floor(aiBudget(session).promptChars*0.8)));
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
  var knowledge=stepKnowledge(session,step);
  var context={files:loaded,missing:missing,filesText:filesBlock(loaded),snippetsText:snippetsBlock(snippets),snippets:snippets,knowledge:knowledge};
  step.knowledge={sections:knowledge.sections,chars:knowledge.chars};
  if(knowledge.sections.length)log(session,'info','Kontext','Projektwissen für diesen Schritt: '+knowledge.sections.length+' relevante(r) Abschnitt(e) ('+knowledge.sections.join(', ')+') · '+formatChars(knowledge.chars)+' von '+formatChars(knowledge.available)+'.');
  else if(knowledge.available)log(session,'info','Kontext','Kein Abschnitt des Projektwissens betrifft diesen Schritt – es wird nicht mitgesendet.');
  loaded.forEach(function(file){
    log(session,'file','Kontext',file.path+': '+file.lines+' Zeilen'+(file.truncated?' (gekürzt auf '+formatChars(file.content.length)+')':'')+(file.masked?' · Geheimnisse maskiert':''));
  });
  if(missing.length)log(session,'info','Kontext','Neu anzulegende Dateien: '+missing.join(', '));
  if(snippets.length)log(session,'info','Kontext','Fundstellen ('+terms.join(', ')+'): '+snippets.map(function(snippet){return snippet.path+':'+snippet.startLine;}).join(', '));
  return context;
}

/* ---------- GitHub Copilot as implementation engine ---------- */

var COPILOT_POLL_MS=1000;
var COPILOT_LOG_LEVEL={prompt:'debug',info:'info',intent:'debug',reasoning:'ai',tool:'file','tool-result':'debug',permission:'info',message:'ai',error:'error',warn:'warn',done:'success',agent:'ai'};
// Specialised Copilot agent (copilot_agents/*.agent.md) leading each phase: implementer, debugger, reviewer.
var COPILOT_ROLE_LABELS={implement:'Umsetzung',fix:'Korrektur',verify:'Prüfung'};

/* ---------- live activity feed (like Copilot Chat: thoughts, file reads/edits, commands, messages) ---------- */

var FEED_LIMIT=300;
var FEED_ACTIONS={
  read:{icon:'description',running:'Liest',done:'Gelesen'},
  search:{icon:'search',running:'Durchsucht',done:'Durchsucht'},
  edit:{icon:'edit_note',running:'Bearbeitet',done:'Bearbeitet'},
  create:{icon:'note_add',running:'Erstellt',done:'Erstellt'},
  delete:{icon:'delete',running:'Löscht',done:'Gelöscht'},
  shell:{icon:'terminal',running:'Führt aus',done:'Ausgeführt'},
  todo:{icon:'checklist',running:'Aktualisiert Aufgaben',done:'Aufgaben aktualisiert'},
  browser:{icon:'travel_explore',running:'Öffnet im Browser',done:'Im Browser geprüft'},
  agent:{icon:'smart_toy',running:'Beauftragt Subagent',done:'Subagent beauftragt'},
  other:{icon:'build',running:'Werkzeug',done:'Werkzeug'}
};
var FEED_NOTE_ICONS={info:'info',warn:'warning',error:'error',success:'check_circle',agent:'smart_toy'};

// Folds Copilot job events into the feed: thoughts, messages, the task prompt and tool calls with their results.
function copilotFeed(feed,events){
  (events||[]).forEach(function(event){
    var key='c'+event.seq,kind=event.kind;
    if(kind==='tool'){
      feed.push({key:key,kind:'tool',id:event.id||'',action:event.action||'other',target:event.target||'',tool:event.tool||'',title:event.title||'',status:'running'});
    }else if(kind==='tool-result'){
      var item=null;
      for(var index=feed.length-1;index>=0&&!item;index--){
        if(feed[index].kind==='tool'&&feed[index].status==='running'&&(!event.id||feed[index].id===event.id))item=feed[index];
      }
      if(!item){
        item={key:key,kind:'tool',id:event.id||'',action:event.action||'other',target:'',title:String(event.title||'').replace(/^(Fertig|Fehlgeschlagen): /,'')};
        feed.push(item);
      }
      var edits=event.edits||[];
      item.status=event.ok===false?'fail':'ok';
      item.detail=event.detail||'';item.diff=event.diff||'';item.output=event.output||'';item.image=event.image||'';
      if(edits.length&&edits.every(function(edit){return edit.kind==='create';}))item.action='create';
      if(!item.target&&edits.length)item.target=edits.map(function(edit){return edit.path;}).join(', ');
    }else if(kind==='reasoning')feed.push({key:key,kind:'thought',text:event.detail||event.title||''});
    else if(kind==='message')feed.push({key:key,kind:'message',text:event.detail||event.title||''});
    else if(kind==='prompt')feed.push({key:key,kind:'prompt',title:event.title||'Auftrag',text:event.detail||''});
    else if(kind==='agent'){
      feed.push({key:key,kind:'note',level:event.ok===false?'error':'agent',text:(event.title||'Agent')+(event.detail?' – '+event.detail:'')});
    }
    else if(kind==='error'||kind==='warn'||kind==='done'||kind==='info'||(kind==='permission'&&event.ok===false)){
      feed.push({key:key,kind:'note',level:kind==='permission'?'warn':kind==='done'?'success':kind,text:event.title||''});
    }
  });
  if(feed.length>FEED_LIMIT)feed.splice(0,feed.length-FEED_LIMIT);
  return feed;
}

// Live view of a streamed dashboard answer: prose becomes messages, every change block a file action with its diff.
function editStreamFeed(text,done){
  var feed=[],prose=[],file=null,mode=null,pending=null,count=0;
  var source=String(text||'').replace(/\r\n/g,'\n').replace(/<think>([\s\S]*?)(?:<\/think>|$)/gi,function(_all,thought){
    if(thought.trim())feed.push({key:'d'+(count++),kind:'thought',text:thought.trim()});
    return '';
  });
  function flushProse(){
    var value=prose.join('\n').trim();prose=[];
    if(value){feed.push({key:'d'+(count++),kind:'message',text:value});file=null;}
  }
  function open(action,path){
    flushProse();
    if(!file||file.target!==path||file.action!==action){
      file={key:'d'+(count++),kind:'tool',action:action,target:path||'unbekannte Datei',lines:[],closed:false};
      feed.push(file);
    }
    file.closed=false;
    return file;
  }
  source.split('\n').forEach(function(line){
    if(mode==='search'){if(DIVIDER.test(line))mode='replace';else file.lines.push('-'+line);return;}
    if(mode==='replace'||mode==='content'){
      if((mode==='replace'?REPLACE_END:CONTENT_END).test(line)){mode=null;file.closed=true;}
      else file.lines.push('+'+line);
      return;
    }
    var header=line.match(EDIT_HEADER),start;
    if(header&&cleanPath(header[2])){
      var path=cleanPath(header[2]);
      if(/LÖSCHEN|LOESCHEN|DELETE/i.test(header[1])){open('delete',path).closed=true;pending=null;}
      else pending={path:path,isNew:/NEU|NEW/i.test(header[1])};
      return;
    }
    if((start=line.match(SEARCH_START))){
      var inline=cleanPath(start[1]);
      open(pending&&pending.isNew?'create':'edit',inline&&looksLikePath(inline)?inline:pending?pending.path:file&&file.target).lines.push('@@');
      mode='search';return;
    }
    if(CONTENT_START.test(line)){open('create',pending?pending.path:file&&file.target);mode='content';return;}
    if(FENCE.test(line))return;
    prose.push(line);
  });
  flushProse();
  feed.forEach(function(item){
    if(item.kind!=='tool')return;
    item.diff=item.lines.join('\n');
    item.status=item.closed?'ok':done?'fail':'running';
    delete item.lines;delete item.closed;
  });
  return feed;
}

function feedHeadline(text){
  var value=String(text||'').trim(),bold=value.match(/^\*\*(.+?)\*\*/);
  return clip(bold?bold[1]:value.split('\n')[0].replace(/^#+\s*/,''),200);
}

function feedRich(text){
  return esc(text).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/`([^`\n]+)`/g,'<code>$1</code>');
}

function diffStat(diff){
  var stat={added:0,removed:0};
  String(diff||'').split('\n').forEach(function(line){
    if(line.charAt(0)==='+'&&line.indexOf('+++')!==0)stat.added++;
    else if(line.charAt(0)==='-'&&line.indexOf('---')!==0)stat.removed++;
  });
  return stat;
}

// Items shown in the live panel: the feed plus what is streaming right now (thought, message, running tool output, intent).
function liveFeedItems(live){
  var items=live.feed.map(function(item){return live.done&&item.status==='running'?Object.assign({},item,{status:'fail'}):item;}),stream=live.stream||{};
  (stream.running||[]).forEach(function(run){
    for(var index=items.length-1;index>=0;index--){
      if(items[index].kind==='tool'&&items[index].id===run.id){items[index]=Object.assign({},items[index],{output:run.output||'',progress:run.progress||''});break;}
    }
  });
  if(stream.reasoning)items.push({key:'live-thought-'+live.feed.length,kind:'thought',text:stream.reasoning,live:true});
  if(stream.message)items.push({key:'live-message',kind:'message',text:stream.message,live:true});
  if(!live.done)items.push({key:'live-status',kind:'status',text:stream.intent?stream.intent+' …':items.length?'KI arbeitet …':'Warte auf erste Antwort der KI …'});
  return items;
}

function feedItemHtml(item){
  var attrs=' data-feed-key="'+esc(item.key)+'"';
  if(item.kind==='thought'){
    var headline=feedHeadline(item.text),whole=!item.live&&String(item.text||'').trim()===headline;
    var thoughtHead=icon(item.live?'progress_activity':'psychology',item.live?'ds-spin ds-feed-icon':'ds-feed-icon')
      +'<span class="ds-feed-verb">'+(item.live?'Denkt nach':'Nachgedacht')+'</span><span class="ds-feed-target">'+feedRich(headline)+'</span>';
    // A one-line thought is shown completely; longer ones expand like the thinking blocks in Copilot Chat.
    if(whole)return '<div class="ds-feed-thought is-short"'+attrs+'>'+thoughtHead+'</div>';
    return '<details class="ds-feed-thought'+(item.live?' is-live':'')+'"'+attrs+'><summary>'+thoughtHead+'</summary>'
      +'<div class="ds-feed-text">'+feedRich(item.text)+'</div></details>';
  }
  if(item.kind==='message')return '<div class="ds-feed-msg'+(item.live?' is-live':'')+'"'+attrs+'>'+feedRich(item.text)+'</div>';
  if(item.kind==='prompt'){
    return '<details class="ds-feed-prompt"'+attrs+'><summary>'+icon('person','ds-feed-icon')+'<span class="ds-feed-verb">'+esc(item.title)+'</span></summary>'
      +'<div class="ds-feed-text">'+esc(item.text)+'</div></details>';
  }
  if(item.kind==='note')return '<div class="ds-feed-note is-'+esc(item.level)+'"'+attrs+'>'+icon(FEED_NOTE_ICONS[item.level]||'info','ds-feed-icon')+'<span>'+esc(item.text)+'</span></div>';
  if(item.kind==='status')return '<div class="ds-feed-status"'+attrs+'>'+icon('progress_activity','ds-spin ds-feed-icon')+'<span>'+esc(item.text)+'</span></div>';
  var meta=FEED_ACTIONS[item.action]||FEED_ACTIONS.other,running=item.status==='running';
  var verb=item.action==='other'||!FEED_ACTIONS[item.action]?(item.tool||String(item.title||'Werkzeug').split(':')[0]):running?meta.running:meta.done;
  var stat=item.diff?diffStat(item.diff):null;
  var head=icon(running?'progress_activity':meta.icon,running?'ds-spin ds-feed-icon':'ds-feed-icon')
    +'<span class="ds-feed-verb">'+esc(verb)+'</span>'
    +(item.target?'<code class="ds-feed-target" title="'+esc(item.target)+'">'+esc(item.target)+'</code>':'')
    +(stat&&(stat.added||stat.removed)?'<span class="ds-diffstat"><span class="is-add">+'+stat.added+'</span> <span class="is-del">−'+stat.removed+'</span></span>':'')
    +(item.progress?'<span class="ds-feed-progress">'+esc(item.progress)+'</span>':'')
    +(item.status==='fail'?icon('error','ds-feed-state'):item.status==='ok'?icon('check','ds-feed-state'):'');
  var body=item.diff?renderDiff(item.diff):'';
  if(item.image&&/^data:image\/(?:jpeg|png);base64,/.test(item.image))body+='<a class="ds-feed-shot" href="'+esc(item.image)+'" target="_blank" rel="noopener" title="Screenshot in voller Größe öffnen"><img src="'+esc(item.image)+'" alt="Screenshot: '+esc(item.target||'')+'" loading="lazy"></a>';
  var output=item.output||(item.detail&&(item.status==='fail'||/^(shell|search|todo|browser|other)$/.test(item.action))?item.detail:'');
  if(output)body+='<pre class="ds-feed-out">'+esc(output)+'</pre>';
  var cls='ds-feed-tool is-'+esc(item.status||'ok')+' is-'+esc(item.action||'other');
  return body?'<details class="'+cls+'"'+attrs+'><summary>'+head+'</summary>'+body+'</details>':'<div class="'+cls+'"'+attrs+'>'+head+'</div>';
}

// Keyed update so streaming does not reset scroll position or the open/closed state of entries.
function renderFeed(box,items){
  if(box.getAttribute('data-mode')!=='feed'){box.textContent='';box.setAttribute('data-mode','feed');}
  if(!box._feedBound){
    box._feedBound=true;
    box.addEventListener('toggle',function(event){
      var key=event.target&&event.target.getAttribute&&event.target.getAttribute('data-feed-key');
      if(key)ui.feedOpen[key]=event.target.open;
    },true);
  }
  var existing={};
  Array.prototype.forEach.call(box.children,function(node){existing[node.getAttribute('data-feed-key')]=node;});
  items.forEach(function(item,index){
    var html=feedItemHtml(item),node=existing[item.key];
    delete existing[item.key];
    if(!node||node._feedHtml!==html){
      var template=document.createElement('template');
      template.innerHTML=html;
      var fresh=template.content.firstElementChild;
      fresh._feedHtml=html;
      if(fresh.tagName==='DETAILS'){
        var remembered=ui.feedOpen[item.key];
        fresh.open=remembered!==undefined?remembered:node&&node.tagName==='DETAILS'?node.open:!!item.live;
      }
      if(node)box.replaceChild(fresh,node);
      node=fresh;
    }
    if(box.children[index]!==node)box.insertBefore(node,box.children[index]||null);
  });
  Object.keys(existing).forEach(function(key){box.removeChild(existing[key]);});
}

function sleep(ms){return new Promise(function(resolve){setTimeout(resolve,ms);});}

function buildCopilotPrompt(session,step,knowledge){
  var plan=session.plan,index=plan.steps.indexOf(step),single=plan.steps.length===1;
  var shell=agentShell(session),browser=shell&&!!capabilities.copilotBrowser;
  return [
    'Du arbeitest in der Arbeitskopie des Repositories '+session.repo.owner+'/'+session.repo.repo+' (aktuelles Verzeichnis, Branch '+session.settings.workBranch+'). '+(single?'Setze den folgenden Auftrag direkt und vollständig um.':'Setze genau EINEN Schritt eines Implementierungsplans um.'),
    '','## '+(single?'Auftrag':'Gesamtauftrag (Hintergrund)'),clip(session.request,1500),
    single?'':'\n## Plan: '+(plan.title||session.title)+'\n'+planOverview(plan,step),
    '','## '+(single?'Umsetzung':'Aktueller Schritt '+(index+1)+'/'+plan.steps.length)+': '+step.title,
    'Typ: '+step.type,
    'Beschreibung: '+step.description,
    step.files.length?'Voraussichtlich betroffene Dateien: '+step.files.join(', '):'',
    step.acceptance.length?'Akzeptanzkriterien:\n- '+step.acceptance.join('\n- '):'',
    step.note?'Hinweis des Nutzers: '+step.note:'',
    knowledge&&knowledge.text?'\n## Projektwissen zu diesem Schritt\n'+knowledge.text:'',
    '','## Regeln',
    single?'- Lies die nötigen Dateien selbst und ändere nur, was für diesen Auftrag nötig ist.':'- Lies die nötigen Dateien selbst und ändere nur, was für diesen Schritt nötig ist; spätere Schritte folgen separat.',
    '- Halte Architektur, Stil und Konventionen des Projekts ein; vollständiger, lauffähiger Code ohne Platzhalter.',
    '- Keine Git-Befehle (commit, push, checkout, branch …): Commit und Push übernimmt das Dashboard.',
    '- Geheimnis-Dateien (.env, Schlüssel) weder lesen noch ändern.',
    '- Schreibe vor jedem Arbeitsschritt (Dateien suchen, lesen, ändern, Befehle ausführen) 1–2 kurze Sätze, was du vorhast und warum – der Nutzer verfolgt deine Überlegungen live.',
    shell?'- Prüfe deine Änderung aktiv, bevor du fertig bist: führe passende Tests, Build oder Linter aus'+(browser?'; Oberflächen öffnest du mit browser_check – über einen lokal gestarteten Server oder eine temporäre Vorschauseite im Scratch-Verzeichnis':'')+'. Behebe, was dabei auffällt.'
      :'- Shell-Befehle sind nicht verfügbar; das Dashboard prüft Syntax und Tests nach deinem Lauf.',
    '- Beende deine Arbeit mit einer Zeile "ZUSAMMENFASSUNG: <ein Satz>". Ist nichts zu ändern, antworte stattdessen "KEINE ÄNDERUNGEN – <Begründung>".'
  ].filter(function(line){return line!=='';}).join('\n');
}

// Starts (or continues) the Copilot session and mirrors its events into log and live view until it is done. Without a
// plan step (verification) progress goes to options.onPoll; options.mode 'verify' keeps the working copy read-only.
async function runCopilotTurn(session,step,label,prompt,followUp,options){
  var opts=options||{},runner=runners[session.id],shell=agentShell(session);
  var start=await api('POST','/api/dev/copilot/run',{sessionId:session.id,prompt:prompt,model:session.settings.copilotModel||'',
    allowShell:shell,browser:shell&&!!(capabilities&&capabilities.copilotBrowser),mode:opts.mode||'implement',followUp:!!followUp,
    role:opts.role||(opts.mode==='verify'?'verify':'implement'),agents:session.settings.copilotAgents!==false});
  // The server job keeps its events across follow-ups; only events from this turn's prompt on are new.
  var since=Math.max(0,(Number(start&&start.seq)||0)-1),tools=0,snapshot=null,started=Date.now();
  var previous=session.live;
  var feedId=step?step.id:opts.feedId||'';
  var keep=followUp&&previous&&previous.feed&&previous.stepId===feedId;
  if(!keep)ui.feedOpen={};
  session.live={purpose:label+' · Copilot',text:'',startedAt:started,chars:keep?previous.chars:0,feed:keep?previous.feed:[],stepId:feedId,stream:null};
  renderLive(session);
  for(;;){
    if(runner&&runner.controller&&runner.controller.signal.aborted){
      await api('POST','/api/dev/copilot/abort',{sessionId:session.id}).catch(function(){});
      var stop=new Error('Vorgang wurde gestoppt.');stop.name='AbortError';throw stop;
    }
    snapshot=await api('GET','/api/dev/copilot/job?sessionId='+encodeURIComponent(session.id)+'&since='+since);
    (snapshot.events||[]).forEach(function(event){
      if(event.kind==='tool')tools++;
      var level=COPILOT_LOG_LEVEL[event.kind]||'info';
      if(event.ok===false&&level!=='error')level='warn';
      log(session,level,label+' · Copilot',event.kind==='reasoning'?'Überlegung: '+event.title:event.title,event.detail||event.diff||undefined);
    });
    since=snapshot.seq||since;
    if(session.live){
      var live=session.live;
      copilotFeed(live.feed,snapshot.events);
      live.stream={reasoning:snapshot.reasoning||'',message:snapshot.live||'',intent:snapshot.intent||'',running:snapshot.running||[]};
      (snapshot.events||[]).forEach(function(event){if(event.kind==='reasoning'||event.kind==='message')live.chars+=String(event.detail||'').length;});
      scheduleLive(session);
    }
    if(step)setStepPhase(session,step,'generate','active',(snapshot.agent?snapshot.agent+' (Copilot)':'Copilot')+' arbeitet · '+tools+' Werkzeugaufrufe · '+(snapshot.edited||[]).length+' Datei(en) bearbeitet'
      +(snapshot.model?' · '+snapshot.model:''));
    if(opts.onPoll)await opts.onPoll(snapshot,tools);
    if(snapshot.status!=='starting'&&snapshot.status!=='running')break;
    await sleep(COPILOT_POLL_MS);
  }
  if(session.live){session.live.stream=null;session.live.done=true;renderLive(session);}
  var usage=snapshot.usage||{};
  log(session,'ai',label,'Copilot-Lauf beendet ('+snapshot.status+') nach '+formatDuration(Date.now()-started)+': '+tools+' Werkzeugaufrufe, '
    +(usage.requests||0)+' Modellaufrufe, '+(usage.input||0).toLocaleString('de-DE')+' Eingabe- / '+(usage.output||0).toLocaleString('de-DE')+' Ausgabe-Tokens'
    +(snapshot.model?' · '+snapshot.model:'')+(snapshot.agent?' · Agent '+snapshot.agent:'')+'.');
  return snapshot;
}

// Copilot edits the working copy itself; the dashboard then validates the result like its own edits (diff, syntax,
// check command) and sends targeted follow-ups to the same Copilot session until the step is clean.
async function implementWithCopilot(session,step,label){
  setStepPhase(session,step,'context','active');
  var knowledge=stepKnowledge(session,step);
  step.knowledge={sections:knowledge.sections,chars:knowledge.chars};
  if(knowledge.sections.length)log(session,'info','Kontext','Projektwissen für Copilot: '+knowledge.sections.join(', ')+' · '+formatChars(knowledge.chars)+'.');
  setStepPhase(session,step,'context','done',knowledge.sections.length+' Wissensabschnitte · Copilot liest Dateien selbst');
  var maxRepair=Math.max(0,Number(session.settings.maxRepairAttempts)||0),attempt=0,followUp=false,role='implement';
  var prompt=buildCopilotPrompt(session,step,knowledge);
  try{
    for(;;){
      checkAbort(session);
      setStepPhase(session,step,'generate','active',attempt?'Copilot korrigiert ('+attempt+'/'+maxRepair+') …':'Copilot startet …');
      var job=await runCopilotTurn(session,step,label+(attempt?' · Korrektur '+attempt:''),prompt,followUp,{role:role});
      followUp=true;
      if(job.status==='error'){
        setStepPhase(session,step,'generate','error',job.error);
        if(attempt>=maxRepair)throw new Error('Copilot: '+job.error);
        attempt++;
        prompt='Dein letzter Lauf wurde mit einem Fehler beendet ('+job.error+'). Setze die Umsetzung dieses Schritts fort.';
        continue;
      }
      var message=String(job.lastMessage||'');
      var summary=message.match(/ZUSAMMENFASSUNG\s*:\s*(.+)/i);
      if(summary)step.summary=summary[1].trim().slice(0,400);
      setStepPhase(session,step,'generate','done',(job.edited||[]).length+' Datei(en) bearbeitet');
      setStepPhase(session,step,'apply','active','Änderungen von Copilot werden geprüft …');
      var syntax=await api('POST','/api/dev/syntax',{sessionId:session.id});
      var diff=await api('POST','/api/dev/diff',{sessionId:session.id});
      if(!(diff.files||[]).length){
        step.status='skipped';step.finishedAt=Date.now();
        var none=message.match(/KEINE\s+(?:ÄNDERUNGEN|AENDERUNGEN)\s*[–:-]?\s*(.*)/i);
        step.summary='Keine Änderungen'+(none&&none[1]?': '+none[1].trim().slice(0,300):' – Copilot hat den Stand unverändert gelassen.');
        step.phases.forEach(function(phase){if(phase.status==='pending'||phase.status==='active')phase.status='skipped';});
        log(session,'warn',label,step.summary);
        return 'skipped';
      }
      step.diff={files:diff.files,added:diff.added||0,removed:diff.removed||0,patch:clip(diff.patch,80000),patchTruncated:!!diff.patchTruncated};
      step.edits=diff.files.map(function(file){return {op:'replace',path:file.path,lines:file.added};});
      step.output=clip(message,30000);
      log(session,'git',label,'Änderungen von Copilot: +'+step.diff.added+' / −'+step.diff.removed+' Zeilen in '+diff.files.length+' Dateien ('+diff.files.map(function(file){return file.path;}).join(', ')+').',diff.patch);
      if((syntax.syntax||[]).length){
        syntax.syntax.forEach(function(item){log(session,'error',label,'Syntaxfehler in '+item.path+(item.line?':'+item.line:'')+' – '+item.message,item.excerpt);});
        setStepPhase(session,step,'apply','error',syntax.syntax.length+' Syntaxfehler');
        if(attempt>=maxRepair)throw new Error('Syntaxfehler nach den Änderungen: '+syntax.syntax.map(function(item){return item.path+(item.line?':'+item.line:'');}).join(', '));
        attempt++;
        prompt='Nach deinen Änderungen enthält der Code Syntaxfehler:\n'+syntaxProblemText(syntax.syntax)+'\nBehebe sie.';
        log(session,'warn',label,'Korrekturversuch '+attempt+'/'+maxRepair+': Copilot behebt die Syntaxfehler.');
        role='fix';
        continue;
      }
      setStepPhase(session,step,'apply','done','+'+step.diff.added+' / −'+step.diff.removed+' in '+diff.files.length+' Dateien · Syntax geprüft');
      if(checksActive(session)){
        setStepPhase(session,step,'check','active',session.settings.checkCommand);
        var check=await api('POST','/api/dev/check',{sessionId:session.id,command:session.settings.checkCommand});
        log(session,check.passed?'success':'error',label,'Prüfbefehl '+(check.passed?'bestanden':'fehlgeschlagen')+' (Exit '+check.exitCode+(check.timedOut?', Zeitlimit':'')+', '+formatDuration(check.durationMs)+').',check.output);
        if(!check.passed){
          setStepPhase(session,step,'check','error','Exit '+check.exitCode);
          if(attempt>=maxRepair)throw new Error('Prüfbefehl fehlgeschlagen (Exit '+check.exitCode+').');
          attempt++;role='fix';
          prompt='Der Prüfbefehl `'+session.settings.checkCommand+'` ist nach deinen Änderungen fehlgeschlagen (Exit-Code '+check.exitCode+'). Ausgabe:\n'+clip(check.output,5000)+'\nBehebe die Ursache.';
          log(session,'warn',label,'Korrekturversuch '+attempt+'/'+maxRepair+': Copilot behebt die Fehler der Prüfung.');
          continue;
        }
        setStepPhase(session,step,'check','done','bestanden ('+formatDuration(check.durationMs)+')');
      }
      return 'done';
    }
  }finally{
    api('POST','/api/dev/copilot/close',{sessionId:session.id}).catch(function(){});
  }
}

function syntaxProblemText(problems){
  return problems.map(function(item){
    return '- '+item.path+(item.line?' Zeile '+item.line:'')+': '+item.message+(item.excerpt?'\n'+item.excerpt:'');
  }).join('\n');
}

function syntaxChecked(result){
  return (result.files||[]).some(function(file){return /\.(?:py|json|m?js|cjs)$/i.test(file.path);});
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
    if(usesCopilot(session)){
      if(await implementWithCopilot(session,step,label)==='skipped')return;
    }else{
    setStepPhase(session,step,'context','active');
    var context=await loadStepContext(session,step);
    setStepPhase(session,step,'context','done',context.files.length+' Dateien, '+context.snippets.length+' Fundstellen, '+context.knowledge.sections.length+' Wissensabschnitte');
    var attempt=0,maxRepair=Math.max(0,Number(session.settings.maxRepairAttempts)||0),problem='',output='';
    var previousSignature='',repeats=0,temperature=0.2;
    var extraPaths=[],fileRequests=0,incremental=false,appliedPatch='';
    function reloadContext(paths){
      paths.forEach(function(path){if(path&&extraPaths.indexOf(path)===-1)extraPaths.push(path);});
      return loadStepContext(session,step,extraPaths);
    }
    for(;;){
      checkAbort(session);
      setStepPhase(session,step,'generate','active',attempt?'Korrekturversuch '+attempt+'/'+maxRepair:'Code wird generiert …');
      var parsed=await generateStepEdits(session,step,context,label+(attempt?' · Korrektur '+attempt:''),
        attempt?{problem:problem,output:output,incremental:incremental,applied:appliedPatch}:null,temperature);
      output=parsed.output;
      step.output=clip(output,30000);
      parsed.warnings.forEach(function(warning){log(session,'warn',label,warning);});
      // The same answer as in the failed attempt would fail again: vary the generation and stop on a second repeat.
      var signature=JSON.stringify(parsed.edits.map(editIdentity).sort());
      if(attempt&&signature===previousSignature&&parsed.edits.length){
        repeats++;
        if(repeats>=2||attempt>=maxRepair)throw new Error('Die KI liefert wiederholt dieselben fehlerhaften Änderungen.');
        temperature=0.5;attempt++;
        problem+='\n\nACHTUNG: Deine letzte Antwort war identisch mit der fehlgeschlagenen. Liefere eine andere, korrigierte Lösung.';
        setStepPhase(session,step,'generate','error','Identische Antwort');
        log(session,'warn',label,'Die KI hat dieselben fehlerhaften Änderungen erneut geliefert – sie werden nicht erneut angewendet; Korrekturversuch '+attempt+'/'+maxRepair+' mit mehr Variation.');
        continue;
      }
      previousSignature=signature;
      // Like an agent's file tool: the AI asked for files it has not seen yet instead of guessing their content.
      if(!parsed.edits.length&&(parsed.needFiles||[]).length&&fileRequests<2){
        var tree=session.analysis.tree||[];
        var seenPaths=context.files.map(function(file){return file.path;});
        var wanted=parsed.needFiles.filter(function(path){return seenPaths.indexOf(path)===-1&&(!tree.length||tree.indexOf(path)!==-1);}).slice(0,6);
        var unknown=parsed.needFiles.filter(function(path){return tree.length&&tree.indexOf(path)===-1;});
        if(unknown.length)log(session,'warn',label,'Angeforderte Dateien existieren nicht im Repository: '+unknown.join(', '));
        if(wanted.length){
          fileRequests++;
          log(session,'file',label,'Die KI fordert weitere Dateien an: '+wanted.join(', ')+' – sie werden geladen und der Schritt neu generiert.');
          setStepPhase(session,step,'context','active','Weitere Dateien: '+wanted.join(', '));
          context=await reloadContext(wanted);
          setStepPhase(session,step,'context','done',context.files.length+' Dateien, '+context.snippets.length+' Fundstellen, '+context.knowledge.sections.length+' Wissensabschnitte');
          continue;
        }
      }
      if(!parsed.edits.length){
        if(parsed.noChanges&&!incremental){
          step.status='skipped';step.summary='Keine Änderungen nötig'+(parsed.noChangesReason?': '+parsed.noChangesReason:'.');
          step.phases.forEach(function(phase){if(phase.status==='pending'||phase.status==='active')phase.status='skipped';});
          step.finishedAt=Date.now();
          log(session,'warn',label,'Die KI sieht für diesen Schritt keine Änderungen vor: '+(parsed.noChangesReason||'ohne Begründung')+'.');
          return;
        }
        problem='Deine vorige Antwort enthielt keine verwertbaren Änderungsblöcke. Gib jede Änderung als Block aus: Zeile "DATEI: <pfad>", dann "<<<<<<< SEARCH", die exakt vorhandenen Zeilen, "=======", die neuen Zeilen, ">>>>>>> REPLACE" (neue Dateien: "NEUE DATEI: <pfad>", "<<<<<<< CONTENT", Inhalt, ">>>>>>> END").';
        setStepPhase(session,step,'generate','error','Kein verwertbares Format');
        if(attempt>=maxRepair)throw new Error('Die KI-Antwort enthielt auch nach Formatkorrektur und '+maxRepair+' Neuversuch(en) keine anwendbaren Änderungen. Bitte Modell/KI-Budget prüfen oder den Schritt präzisieren.');
        attempt++;temperature=Math.min(0.6,temperature+0.15);
        log(session,'warn',label,'Keine verwertbaren Änderungsblöcke – Schritt wird neu generiert (Versuch '+attempt+'/'+maxRepair+').');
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
        if(attempt>=maxRepair)throw new Error('Änderungen nicht anwendbar: '+failures.map(function(item){return item.path+' ('+item.error+')';}).join('; '));
        // Keep what applies and let the AI correct only the failed blocks on the current state.
        var applicable=parsed.edits.filter(function(_edit,position){var item=(result.results||[])[position];return item&&item.ok;});
        var partialNote='';
        if(applicable.length){
          var partial=await api('POST','/api/dev/apply',{sessionId:session.id,edits:applicable},{allowFail:true});
          if(partial.ok){
            incremental=true;appliedPatch=partial.patch||appliedPatch;
            partialNote='\nDie übrigen '+applicable.length+' Änderung(en) wurden bereits angewendet und sind im Dateiinhalt enthalten. Gib NUR korrigierte Blöcke für die fehlgeschlagenen Änderungen aus.';
            log(session,'git',label,applicable.length+' von '+parsed.edits.length+' Änderungen angewendet – nur die '+failures.length+' fehlgeschlagene(n) werden korrigiert.',partial.patch);
            if((partial.syntax||[]).length)partialNote+='\n\nAußerdem enthalten die angewendeten Änderungen Syntaxfehler:\n'+syntaxProblemText(partial.syntax);
          }
        }
        problem='Folgende Änderungen konnten nicht angewendet werden:\n'+failures.map(function(item){
          var edit=parsed.edits[item.index]||{};
          return '- '+item.op+' '+item.path+': '+item.error+(edit.op==='replace'?'\n  Dein SEARCH-Block war:\n'+clip(edit.search,600):'');
        }).join('\n')+partialNote;
        setStepPhase(session,step,'apply','error',failures.length+' Änderung(en) nicht anwendbar');
        attempt++;
        log(session,'warn',label,'Korrekturversuch '+attempt+'/'+maxRepair+': aktuelle Dateiinhalte werden erneut geladen.');
        context=await reloadContext(parsed.edits.map(function(edit){return edit.path;}));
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
      appliedPatch=result.patch||appliedPatch;
      (result.results||[]).forEach(function(item){
        if(item.mode==='fuzzy'||item.mode==='indentation')log(session,'info',label,item.path+': SEARCH-Block '+(item.mode==='fuzzy'?'über eine nahezu identische Stelle (≥ 95 %)':'mit abweichender Einrückung')+' zugeordnet'+(item.mode==='indentation'?' – Ersatz an die Einrückung der Datei angepasst':'')+'.');
      });
      if((result.syntax||[]).length){
        result.syntax.forEach(function(item){log(session,'error',label,'Syntaxfehler in '+item.path+(item.line?':'+item.line:'')+' – '+item.message,item.excerpt);});
        setStepPhase(session,step,'apply','error',result.syntax.length+' Syntaxfehler');
        if(attempt>=maxRepair)throw new Error('Syntaxfehler nach den Änderungen: '+result.syntax.map(function(item){return item.path+(item.line?':'+item.line:'')+' '+item.message;}).join('; '));
        problem='Nach dem Anwenden enthält der Code Syntaxfehler:\n'+syntaxProblemText(result.syntax);
        incremental=true;attempt++;
        log(session,'warn',label,'Korrekturversuch '+attempt+'/'+maxRepair+': nur die Syntaxfehler werden auf dem aktuellen Stand behoben.');
        context=await reloadContext(result.syntax.map(function(item){return item.path;}));
        continue;
      }
      setStepPhase(session,step,'apply','done','+'+step.diff.added+' / −'+step.diff.removed+' in '+step.diff.files.length+' Dateien'+(syntaxChecked(result)?' · Syntax geprüft':''));
      if(checksActive(session)){
        setStepPhase(session,step,'check','active',session.settings.checkCommand);
        log(session,'info',label,'Prüfbefehl läuft: '+session.settings.checkCommand);
        var check=await api('POST','/api/dev/check',{sessionId:session.id,command:session.settings.checkCommand});
        log(session,check.passed?'success':'error',label,'Prüfbefehl '+(check.passed?'bestanden':'fehlgeschlagen')+' (Exit '+check.exitCode+(check.timedOut?', Zeitlimit':'')+', '+formatDuration(check.durationMs)+').',check.output);
        if(!check.passed){
          setStepPhase(session,step,'check','error','Exit '+check.exitCode);
          problem='Der Prüfbefehl `'+session.settings.checkCommand+'` ist nach den Änderungen fehlgeschlagen (Exit-Code '+check.exitCode+'). Ausgabe:\n'+clip(check.output,5000);
          if(attempt>=maxRepair)throw new Error('Prüfbefehl fehlgeschlagen (Exit '+check.exitCode+').');
          incremental=true;attempt++;
          log(session,'warn',label,'Korrekturversuch '+attempt+'/'+maxRepair+': Änderungen bleiben angewendet, die KI behebt nur die Fehler der Prüfung.');
          context=await reloadContext((step.diff.files||[]).map(function(file){return file.path;}));
          continue;
        }
        setStepPhase(session,step,'check','done','bestanden ('+formatDuration(check.durationMs)+')');
      }
      break;
    }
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

function verificationSummaryText(session){
  var v=session.verification;
  if(!v||!v.rounds.length)return v&&v.skipped?'übersprungen':'noch nicht gestartet';
  var round=v.rounds[v.rounds.length-1];
  var tests=round.tests||[],passed=tests.filter(function(test){return test.passed;}).length;
  var fixed=v.rounds.reduce(function(sum,item){return sum+(item.findings||[]).filter(function(finding){return finding.applied;}).length;},0);
  var open=(round.findings||[]).filter(function(finding){return finding.decision==='pending';}).length;
  var browser=round.browser&&round.browser.result;
  return v.rounds.length+' Runde(n) · '+passed+'/'+tests.length+' Tests bestanden'
    +(browser?' · Browser '+browser.steps.filter(function(step){return step.status==='passed';}).length+'/'+browser.steps.length:'')
    +(fixed?' · '+fixed+' Befund(e) korrigiert':'')+(open?' · '+open+' Befund(e) offen':'');
}

function buildReport(session){
  var plan=session.plan,exec=session.execution||{};
  var lines=['# KI-Entwicklung: '+(plan.title||session.title),'',
    '- Projekt: '+session.projectTitle,
    '- Repository: '+session.repo.owner+'/'+session.repo.repo,
    '- Auftragsart: '+TASK_KINDS[plan.kind||'feature'].label,
    session.completedWithoutChanges&&!session.execution?'- Ergebnis: abgeschlossen ohne Code-Änderungen':'- Branch: `'+session.settings.workBranch+'` (Basis: `'+session.settings.baseBranch+'`)',
    '- Gestartet: '+(exec.startedAt||session.createdAt),
    '- KI-Schnittstelle: '+providerLabel()+(plan.model?' · Modell '+plan.model:''),
    usesCopilot(session)?'- Umsetzung: GitHub Copilot (Agent)'+(session.settings.copilotModel?' · Modell '+session.settings.copilotModel:'')+(session.settings.copilotAgents!==false?' · spezialisierte Agents (Implementer, Debugger, Reviewer)':''):'',
    session.createdBy?'- Beauftragt von: '+session.createdBy:'',
    '','## Auftrag','',session.request,'',
    '## Analyse','',session.analysis.understanding||'–',''];
  if(plan.summary)lines.push(plan.kind==='review'?'## Prüfergebnis':'## Vorgehen','',plan.summary,'');
  if(plan.findings.length)lines.push('## Befunde','',findingsMarkdown(plan.findings),'');
  [['Ziele','goals'],['Annahmen','assumptions'],['Risiken','risks']].forEach(function(pair){
    if(plan[pair[1]].length)lines.push('## '+pair[0],'',plan[pair[1]].map(function(item){return '- '+item;}).join('\n'),'');
  });
  if(plan.steps.length)lines.push('## Umsetzungsschritte','','| # | Schritt | Typ | Status | Commit |','|---|---|---|---|---|');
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
  if(session.verification&&(session.verification.rounds.length||session.verification.skipped)){
    lines.push('## Prüfung','',verificationSummaryText(session),'');
    session.verification.rounds.forEach(function(round){
      lines.push('### Runde '+round.n,'',round.summary||'');
      (round.tests||[]).forEach(function(test){lines.push('- '+(test.passed?'✅':'❌')+' '+test.method+' `'+test.path+'` – '+test.name+(test.passed?'':' ('+(test.failures||[]).join('; ')+')'));});
      (round.findings||[]).forEach(function(finding){lines.push('- Befund ['+finding.severity+'] '+finding.title+(finding.applied?' – korrigiert':finding.decision==='rejected'?' – abgelehnt':''));});
      lines.push('');
    });
  }
  if(session.notes.trim())lines.push('## Erkenntnisse & Notizen','',session.notes.trim(),'');
  return lines.filter(function(line){return line!==null;}).join('\n').replace(/\n{3,}/g,'\n\n')+'\n';
}

function findingsMarkdown(findings){
  return findings.map(function(item){
    return '- **['+(SEVERITY_LABELS[item.severity]||item.severity)+']** '+item.title+(item.files.length?' ('+item.files.map(function(path){return '`'+path+'`';}).join(', ')+')':'')
      +(item.detail?'\n  '+item.detail.replace(/\n+/g,' '):'')+(item.recommendation?'\n  Empfehlung: '+item.recommendation.replace(/\n+/g,' '):'');
  }).join('\n');
}

function buildPullRequestBody(session){
  var plan=session.plan;
  return [
    '## '+(plan.title||session.title),'',plan.summary||session.request,'',
    '### Umgesetzte Schritte',
    plan.steps.map(function(step){return '- ['+(step.status==='done'?'x':' ')+'] '+step.title+(step.commit?' ('+step.commit.sha.slice(0,7)+')':'')+(step.status==='skipped'?' – übersprungen':'');}).join('\n'),
    '',
    plan.findings.length?'### Befunde\n'+findingsMarkdown(plan.findings)+'\n':'',
    plan.goals.length?'### Ziele\n'+plan.goals.map(function(item){return '- '+item;}).join('\n')+'\n':'',
    plan.risks.length?'### Risiken\n'+plan.risks.map(function(item){return '- '+item;}).join('\n')+'\n':'',
    session.verification&&session.verification.rounds.length?'### Prüfung\n'+verificationSummaryText(session)+'\n':'',
    session.notes.trim()?'### Erkenntnisse\n'+session.notes.trim()+'\n':'',
    '_Erstellt mit der KI-Entwicklung des Projekt-Dashboards (Sitzung '+session.id+')._'
  ].filter(Boolean).join('\n');
}

async function finalize(session){
  var exec=session.execution;
  var token=githubToken(session.id);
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
  if(isRunning(session)||!await ensureCurrentClient())return;
  var token=githubToken(session.id),autoVerify=false;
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
    if(!remaining.length&&!runners[session.id].pauseRequested&&session.settings.verify!==false){
      session.status='verifying';
      ensureVerification(session);
      log(session,'success','Umsetzung','Alle Schritte umgesetzt – jetzt folgt die Prüfung: Funktionen am isolierten Server testen, Live-Browser beobachten, Befunde freigeben.');
      if(capabilities&&capabilities.runtimeEnabled){
        autoVerify=true;
        toast('KI-Entwicklung „'+session.title+'“: Umsetzung fertig – die Prüfung startet automatisch.');
      }else{
        log(session,'warn','Umsetzung','Das Ausführen von Projektcode ist auf dem Server deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1) – Prüfrunden sind erst nach dem Freischalten möglich.');
        toast('KI-Entwicklung „'+session.title+'“: Umsetzung fertig – die Prüfung ist auf dem Server deaktiviert.');
      }
    }else if(!remaining.length&&!runners[session.id].pauseRequested){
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
  if(autoVerify)await openLiveVerification(session);
}

/* ---------- verification (Prüfung) ---------- */

// After the implementation the app runs isolated on the server: AI-generated HTTP tests check behaviour and responses,
// a headless browser plays a scenario the user can watch live, and the AI turns failures into findings with code
// fixes. Approved fixes are committed, the server restarts and the next round checks again.
var VERIFY_PHASES=[
  {id:'plan',title:'KI-Prüfplan',icon:'checklist'},
  {id:'runtime',title:'Prüfserver starten',icon:'dns'},
  {id:'api',title:'Funktionstests',icon:'api'},
  {id:'browser',title:'Live-Browser',icon:'travel_explore'},
  {id:'agent',title:'Aktive Prüfung (Copilot)',icon:'smart_toy'},
  {id:'analysis',title:'KI-Auswertung',icon:'bug_report'}
];
var SEVERITY_LABELS={hoch:'Hoch',mittel:'Mittel',niedrig:'Niedrig'};
var MANIFEST_FILES=['package.json','requirements.txt','pyproject.toml','Pipfile','Procfile','Gemfile','go.mod','composer.json','manage.py','app.py','server.js','index.js','main.py','README.md','Dockerfile'];

function ensureVerification(session){
  var v=session.verification;
  if(!v||typeof v!=='object')v=session.verification={};
  v.runtime=Object.assign({installCommand:'',startCommand:'',readyPath:'/',setupCommand:'',env:'',setupScript:null},v.runtime||{});
  // Filled in place: callers keep references to the object across awaits.
  if(!v.testEnv||typeof v.testEnv!=='object')v.testEnv={};
  var envDefaults={accounts:[],afterStart:[],loginCheck:null,verified:null,testData:'',analyzedAt:'',source:'',edited:false,resetNext:false,skipped:null};
  Object.keys(envDefaults).forEach(function(key){if(v.testEnv[key]===undefined)v.testEnv[key]=envDefaults[key];});
  v.options=Object.assign({api:true,browser:true,autoRecheck:true,slowMo:350},v.options||{});
  if(typeof v.focus!=='string')v.focus='';
  if(!Array.isArray(v.rounds))v.rounds=[];
  if(!Array.isArray(v.runtimeLogs))v.runtimeLogs=[];
  if(!Array.isArray(v.marks))v.marks=[];
  return v;
}

function currentRound(session){
  var v=session.verification;
  return v&&v.rounds.length?v.rounds[v.rounds.length-1]:null;
}

function jsonPath(value,path){
  return String(path||'').split('.').filter(Boolean).reduce(function(current,key){
    if(current===null||current===undefined)return undefined;
    var match=key.match(/^(.*)\[(\d+)\]$/);
    if(match)return (match[1]?current[match[1]]:current)?.[Number(match[2])];
    return current[key];
  },value);
}

function evaluateExpectations(test,response){
  var failures=[],expect=test.expect&&typeof test.expect==='object'?test.expect:{};
  var body=String(response.body||'');
  if(!response.status){failures.push(response.error||'Keine Antwort vom Prüfserver.');return failures;}
  if(expect.status!==undefined&&expect.status!==null&&expect.status!==''){
    var allowed=(Array.isArray(expect.status)?expect.status:[expect.status]).map(Number).filter(function(code){return code>0;});
    if(allowed.length&&allowed.indexOf(response.status)===-1)failures.push('Status '+response.status+' statt '+allowed.join(' oder '));
  }
  asList(expect.bodyContains,20).forEach(function(text){if(body.indexOf(text)===-1)failures.push('Antwort enthält „'+clip(text,80)+'“ nicht');});
  asList(expect.bodyNotContains,20).forEach(function(text){if(body.indexOf(text)!==-1)failures.push('Antwort enthält unerwartet „'+clip(text,80)+'“');});
  if(expect.json&&typeof expect.json==='object'&&Object.keys(expect.json).length){
    var parsed;
    try{parsed=JSON.parse(body);}catch(_err){failures.push('Antwort ist kein gültiges JSON');return failures;}
    Object.keys(expect.json).slice(0,20).forEach(function(path){
      var actual=jsonPath(parsed,path),wanted=expect.json[path];
      if(JSON.stringify(actual)!==JSON.stringify(wanted)&&String(actual)!==String(wanted))
        failures.push('JSON „'+path+'“ ist '+clip(JSON.stringify(actual),80)+' statt '+clip(JSON.stringify(wanted),80));
    });
  }
  return failures;
}

// Small models name actions and fields differently ("type", "navigate", "url", "target" …); the server drops unknown
// steps silently, so they are mapped onto the supported actions here and get a readable German description.
var BROWSER_ACTION_ALIASES={
  goto:'goto',navigate:'goto',open:'goto',visit:'goto',load:'goto',
  click:'click',tap:'click',press_button:'click',
  fill:'fill',type:'fill',input:'fill',enter:'fill',settext:'fill',
  press:'press',key:'press',keypress:'press',
  select:'select',selectoption:'select',choose:'select',
  check:'check',tick:'check',
  waitfor:'waitFor',waitforselector:'waitFor',waitforelement:'waitFor',
  expecttext:'expectText',asserttext:'expectText',verifytext:'expectText',expectcontains:'expectText',checktext:'expectText',assertcontains:'expectText',
  expectvisible:'expectVisible',assertvisible:'expectVisible',verifyvisible:'expectVisible',expectelement:'expectVisible',
  expecthidden:'expectHidden',asserthidden:'expectHidden',expectnotvisible:'expectHidden',
  expecturl:'expectUrl',asserturl:'expectUrl',verifyurl:'expectUrl',
  wait:'wait',sleep:'wait',pause:'wait',delay:'wait'
};
var BROWSER_SELECTOR_ACTIONS=['click','fill','press','select','check','waitFor','expectVisible','expectHidden'];
var BROWSER_ACTION_META={
  goto:{label:'Seite öffnen',icon:'open_in_browser'},click:{label:'Klicken',icon:'ads_click'},fill:{label:'Eingeben',icon:'keyboard'},
  press:{label:'Taste drücken',icon:'keyboard_return'},select:{label:'Auswählen',icon:'list'},check:{label:'Ankreuzen',icon:'check_box'},
  waitFor:{label:'Warten auf',icon:'hourglass_top'},expectText:{label:'Text prüfen',icon:'text_fields'},expectVisible:{label:'Sichtbar prüfen',icon:'visibility'},
  expectHidden:{label:'Ausgeblendet prüfen',icon:'visibility_off'},expectUrl:{label:'Adresse prüfen',icon:'link'},wait:{label:'Pause',icon:'timer'}
};

function describeBrowserStep(step){
  var target=step.selector?' '+step.selector:'';
  switch(step.action){
    case 'goto':return 'Öffnet '+step.path;
    case 'click':return 'Klickt auf'+target;
    case 'fill':return 'Gibt „'+clip(step.value||'',60)+'“ in'+target+' ein';
    case 'press':return 'Drückt '+(step.key||step.value||'Enter')+(target?' in'+target:'');
    case 'select':return 'Wählt „'+clip(step.value||'',60)+'“ in'+target;
    case 'check':return 'Kreuzt'+target+' an';
    case 'waitFor':return 'Wartet, bis'+target+' sichtbar ist';
    case 'expectText':return 'Erwartet den Text „'+clip(step.text||'',80)+'“'+(target?' in'+target:' auf der Seite');
    case 'expectVisible':return 'Erwartet, dass'+target+' sichtbar ist';
    case 'expectHidden':return 'Erwartet, dass'+target+' ausgeblendet ist';
    case 'expectUrl':return 'Erwartet, dass die Adresse „'+clip(step.text||'',80)+'“ enthält';
    default:return 'Wartet '+(step.ms||500)+' ms';
  }
}

function normalizeBrowserStep(raw){
  if(!raw||typeof raw!=='object')return null;
  var action=BROWSER_ACTION_ALIASES[String(raw.action||raw.command||raw.step||raw.type||'').replace(/[\s_-]+/g,'').toLowerCase()];
  if(!action)return null;
  var pick=function(){for(var index=0;index<arguments.length;index++){var value=raw[arguments[index]];if(value!==undefined&&value!==null&&String(value).trim()!=='')return String(value);}return '';};
  var step={action:action};
  var selector=pick('selector','target','locator','element','css');
  var value=pick('value','input','option');
  var text=pick('text','expected','contains','expect','content');
  var path=pick('path','url','href');
  if(action==='goto'){
    path=path||(/^(?:\/|https?:)/i.test(value||selector)?value||selector:'/');
    if(/^https?:/i.test(path))path=path.replace(/^https?:\/\/[^/]+/i,'')||'/';
    if(path.charAt(0)!=='/')path='/'+path;
    if(path.indexOf('//')===0)return null;
    step.path=path;
  }else if(action==='expectUrl'){
    step.text=text||path||value;
    if(!step.text)return null;
  }else if(action==='wait'){
    step.ms=Math.max(0,Math.min(5000,Math.round(Number(raw.ms||raw.duration||raw.timeout||value)||500)));
  }else{
    if(selector)step.selector=selector;
    if(action==='expectText'){step.text=text||value;if(!step.text)return null;}
    else if(action==='press'){step.key=pick('key')||value||'Enter';}
    else if(action==='fill'||action==='select'){step.value=value||text;}
    if(BROWSER_SELECTOR_ACTIONS.indexOf(action)!==-1&&!step.selector)return null;
  }
  var description=pick('description','desc','label','title','name');
  step.description=clip(description&&!/^(?:schritt|step)\s*\d*$/i.test(description)?description:describeBrowserStep(step),200);
  return step;
}

var ROLE_NAMES=/^(?:qa|qa[-\s]?ingenieur(?:in)?|qa[-\s]?engineer|tester(?:in)?|pr(?:ü|ue)fer(?:in)?|browser[-\s]?szenario|szenario|scenario|name|test|e2e)$/i;

function normalizeBrowserScenario(raw,fallbackName){
  if(Array.isArray(raw))raw={steps:raw};
  if(!raw||typeof raw!=='object')return null;
  var steps=(Array.isArray(raw.steps)?raw.steps:[]).map(normalizeBrowserStep).filter(Boolean).slice(0,40);
  if(!steps.length)return null;
  var name=String(raw.name||raw.title||'').trim();
  if(!name||ROLE_NAMES.test(name)||/qa[-\s]?ingenieur|als (?:nutzer|qa)/i.test(name))name=fallbackName||'Browser-Szenario';
  return {name:clip(name,160),steps:steps,dropped:(Array.isArray(raw.steps)?raw.steps.length:0)-steps.length};
}

function normalizeTestPlan(raw,fallbackName){
  raw=raw&&typeof raw==='object'?raw:{};
  if(!Array.isArray(raw.apiTests)&&Array.isArray(raw.tests))raw=Object.assign({},raw,{apiTests:raw.tests});
  var runtime=raw.runtime&&typeof raw.runtime==='object'?raw.runtime:{};
  var tests=(Array.isArray(raw.apiTests)?raw.apiTests:[]).slice(0,15).map(function(test,index){
    test=test&&typeof test==='object'?test:{};
    var path=String(test.path||'/').trim();
    if(/^https?:/i.test(path))path=path.replace(/^https?:\/\/[^/]+/i,'')||'/';
    if(path.charAt(0)!=='/')path='/'+path;
    var expect=test.expect&&typeof test.expect==='object'?Object.assign({},test.expect):{};
    // Drops placeholder expectations that small models copy from the prompt instead of deriving them from the code.
    if(expect.json&&typeof expect.json==='object')expect.json=Object.keys(expect.json).reduce(function(result,key){
      if(!/^(?:feld(?:\.unterfeld)?|pfad|path|key)$/i.test(key)&&!/[<>]/.test(key))result[key]=expect.json[key];return result;},{});
    ['bodyContains','bodyNotContains'].forEach(function(key){
      if(Array.isArray(expect[key]))expect[key]=expect[key].filter(function(text){return text!==''&&!/^(?:text|wert|value)$/i.test(String(text));});
    });
    test.expect=expect;
    return {id:'t'+index,name:String(test.name||test.method+' '+path).slice(0,160),method:String(test.method||'GET').toUpperCase().slice(0,7),path:path.slice(0,500),
      headers:test.headers&&typeof test.headers==='object'?test.headers:{},body:test.body===undefined?null:test.body,
      expect:test.expect&&typeof test.expect==='object'?test.expect:{}};
  });
  var browser=normalizeBrowserScenario(raw.browser||raw.browserScenario||raw.scenario,fallbackName);
  return {
    runtime:{installCommand:String(runtime.installCommand||'').trim().slice(0,500),startCommand:String(runtime.startCommand||'').trim().slice(0,500),readyPath:String(runtime.readyPath||'/').trim()||'/'},
    tests:tests,browser:browser
  };
}

// Parses "BEFUND:" blocks with severity, description, evidence and SEARCH/REPLACE fixes.
function parseFindings(text){
  var cleaned=stripThink(text).replace(/\r\n/g,'\n');
  var summary=(cleaned.match(/^\s*[*_]*\s*(?:ZUSAMMENFASSUNG|SUMMARY)\s*[*_]*\s*:\s*(.*)$/im)||[])[1]||'';
  var parts=cleaned.split(/^\s*[#>*_\s]*BEFUND\s*[*_]*\s*:\s*/im);
  var findings=parts.slice(1).map(function(part,index){
    var lines=part.split('\n'),title=lines.shift().replace(/[*_]+$/,'').trim();
    var rest=lines.join('\n');
    var complete=/^\s*[*_]*\s*ENDE\s*[*_]*\s*$/im.test(rest);
    var body=rest.split(/^\s*[*_]*\s*ENDE\s*[*_]*\s*$/im)[0];
    var fixIndex=body.search(/^\s*[*_]*\s*KORREKTUR\s*[*_]*\s*:?\s*$/im);
    var head=fixIndex===-1?body:body.slice(0,fixIndex),fix=fixIndex===-1?'':body.slice(fixIndex);
    function field(name){
      var match=head.match(new RegExp('^\\s*[*_]*\\s*'+name+'\\s*[*_]*\\s*:\\s*([\\s\\S]*?)(?=^\\s*[*_]*\\s*(?:SCHWERE|BESCHREIBUNG|BELEG)\\s*[*_]*\\s*:|$(?![\\s\\S]))','im'));
      return match?match[1].trim():'';
    }
    var severity=field('SCHWERE').toLowerCase();
    severity=/hoch|high|kritisch/.test(severity)?'hoch':/niedrig|low/.test(severity)?'niedrig':'mittel';
    var parsed=parseEditBlocks(fix);
    return {id:'f'+index+'-'+Math.random().toString(36).slice(2,7),title:title.slice(0,200)||'Befund '+(index+1),severity:severity,
      description:field('BESCHREIBUNG').slice(0,3000),evidence:field('BELEG').slice(0,2000),
      edits:parsed.edits.map(function(edit){return Object.assign({},edit,{original:edit.replace!==undefined?edit.replace:edit.content});}),
      warnings:parsed.warnings,decision:'pending',complete:complete&&!parsed.warnings.some(function(warning){return /Unvollständig/.test(warning);})};
  });
  return {summary:summary.trim(),findings:findings,none:!findings.length&&/KEINE\s+BEFUNDE/i.test(cleaned)};
}

function implementationSummary(session){
  return session.plan.steps.map(function(step,index){
    return (index+1)+'. ['+step.status+'] '+step.title+(step.summary?' → '+step.summary:'')
      +(step.diff?' | '+step.diff.files.map(function(file){return file.path;}).join(', '):'');
  }).join('\n');
}

// What the implementation actually did: step goals plus the committed diffs, so tests target the real changes.
function implementationDetails(session,budget){
  var steps=session.plan.steps.filter(function(step){return step.status==='done';});
  var text=steps.map(function(step,index){
    return '### '+(index+1)+'. '+step.title+(step.description?'\n'+clip(step.description,600):'')+(step.summary?'\nErgebnis: '+step.summary:'');
  }).join('\n');
  var patches=steps.map(function(step){return step.diff&&step.diff.patch||'';}).filter(Boolean).join('\n');
  var remaining=budget-text.length;
  if(patches&&remaining>800)text+='\n\n### Diffs der Umsetzung\n'+clip(patches,remaining);
  return text;
}

var UI_FILE_RE=/\.(?:html?|css|scss|sass|less|jsx?|tsx?|vue|svelte|mjs|ejs|hbs|jinja2?|twig|php|erb)$/i;

function touchesUi(session){
  return changedFiles(session).some(function(path){
    return UI_FILE_RE.test(path)&&!/(?:^|\/)(?:tests?|__tests__|scripts)\//i.test(path)&&!/\.(?:test|spec)\./i.test(path);
  });
}

// The verification has to run the whole project (backend, API and UI as in operation), not only the part a change
// touches. Server entry points in the repository root are detected from the file tree; their contents (read by
// loadProjectFacts) tell which environment variables select port and host.
var STANDARD_ENTRIES=['app.py','main.py','server.py','server.js','app.js','server.mjs'];
var SERVER_ENTRY_RE=/^(?![\w.-]*test)[\w.-]*(?:server|app|main|serve|wsgi|asgi)\.(?:py|js|mjs|cjs)$/i;
var SERVER_CODE_RE=/serve_forever|HTTPServer|uvicorn|gunicorn|waitress|Flask\(|FastAPI\(|aiohttp|\.run\(|createServer|\.listen\(|express\(|runserver/;
var STATIC_SERVER_RE=/\bhttp\.server\b|(?:^|[\s;&|])(?:npx\s+(?:-y\s+)?)?(?:serve|http-server|live-server|lite-server)(?=\s|$)/;
var PARTIAL_DIR_RE=/^\s*cd\s+(?!\.\/?(?:\s|&|;))([^\s;&]+)\s*(?:&&|;)|\s(?:--prefix|--workspace|--filter|--cwd|-w|-C)[=\s]+([^\s;&]+)/;
var BROWSER_CODE_RE=/\b(?:document|window|navigator|localStorage|sessionStorage)\s*\.|DOMContentLoaded/;
var NODE_CODE_RE=/\brequire\s*\(|\bprocess\.|from\s+['"]node:|\bmodule\.exports\b/;

// Front-end scripts (app.js loaded by a page) crash under node with "document is not defined".
function isBrowserScript(path,content){
  return /\.(?:js|mjs|cjs)$/i.test(path)&&BROWSER_CODE_RE.test(content)&&!NODE_CODE_RE.test(content);
}

function serverEntryCandidates(tree){
  var root=tree.filter(function(path){return path.indexOf('/')===-1;});
  var standard=STANDARD_ENTRIES.filter(function(name){return root.indexOf(name)!==-1;});
  return standard.concat(root.filter(function(path){return SERVER_ENTRY_RE.test(path)&&standard.indexOf(path)===-1;})).slice(0,6);
}

// Env assignments so a server that reads its own port/host variables (e.g. MYAPP_PORT) listens on $PORT/127.0.0.1.
function entryEnvPrefix(content){
  var names=[],re=/(?:os\.environ\.get|os\.getenv|os\.environ\[|process\.env\.|process\.env\[)\s*\(?\s*['"]?([A-Z][A-Z0-9_]*)/g,match;
  while((match=re.exec(String(content||''))))if(names.indexOf(match[1])===-1)names.push(match[1]);
  names=names.filter(function(name){return name!=='PORT'&&name!=='HOST'&&!/DB|DATABASE|REDIS|OLLAMA|SMTP|MAIL|POSTGRES|MYSQL|MONGO|PROXY|DEBUG/.test(name);});
  var port=names.find(function(name){return /(?:^|_)PORT$/.test(name);});
  var host=names.find(function(name){return /(?:^|_)(?:HOST|BIND|ADDR|ADDRESS)$/.test(name);});
  return [port?port+'=$PORT':'',host?host+'=127.0.0.1':''].filter(Boolean).join(' ');
}

async function loadProjectFacts(session){
  var v=ensureVerification(session),tree=session.analysis&&session.analysis.tree||[];
  var paths=['package.json','Procfile'].filter(function(name){return tree.indexOf(name)!==-1;}).concat(serverEntryCandidates(tree));
  var facts={scripts:null,procfileWeb:'',entries:[],browserScripts:[]};
  if(paths.length){
    var files=(await api('POST','/api/dev/files',{sessionId:session.id,paths:paths,maxChars:60000})).files||[];
    files.filter(function(file){return file.exists;}).forEach(function(file){
      if(file.path==='package.json'){
        try{var pkg=JSON.parse(file.content);facts.scripts=Object.keys(pkg&&pkg.scripts||{});}catch(_err){}
      }else if(file.path==='Procfile'){
        facts.procfileWeb=((String(file.content).match(/^web:\s*(.+)$/m)||[])[1]||'').trim();
      }else if(isBrowserScript(file.path,file.content)){
        facts.browserScripts.push(file.path);
      }else if(STANDARD_ENTRIES.indexOf(file.path)!==-1||SERVER_CODE_RE.test(file.content)){
        facts.entries.push({path:file.path,env:entryEnvPrefix(file.content)});
      }
    });
  }
  v.projectFacts=facts;
  return facts;
}

function defaultInstall(tree){
  function has(name){return tree.indexOf(name)!==-1;}
  return [has('package.json')?(has('package-lock.json')?'npm ci':'npm install'):'',has('requirements.txt')?'pip install -r requirements.txt':''].filter(Boolean).join(' && ');
}

// Start of the complete project from the repository root; null when the project has no server of its own.
function fullProjectStart(session){
  var tree=session.analysis&&session.analysis.tree||[];
  function has(name){return tree.indexOf(name)!==-1;}
  var facts=session.verification&&session.verification.projectFacts||null;
  if(facts&&facts.procfileWeb)return {installCommand:defaultInstall(tree),startCommand:facts.procfileWeb,readyPath:'/'};
  if(has('package.json')){
    var scripts=facts&&facts.scripts;
    var script=!scripts||scripts.indexOf('start')!==-1?'npm start':scripts.indexOf('dev')!==-1?'npm run dev':'';
    if(script)return {installCommand:has('package-lock.json')?'npm ci':'npm install',startCommand:script,readyPath:'/'};
  }
  if(has('manage.py'))return {installCommand:has('requirements.txt')?'pip install -r requirements.txt':'',startCommand:'python3 manage.py runserver 127.0.0.1:$PORT',readyPath:'/'};
  var entries=facts?facts.entries:serverEntryCandidates(tree).map(function(path){return {path:path,env:''};});
  var entry=entries[0];
  if(!entry)return null;
  var runner=/\.py$/.test(entry.path)?'python3 ':'node ';
  return {installCommand:/\.py$/.test(entry.path)&&has('requirements.txt')?'pip install -r requirements.txt':'',startCommand:(entry.env?entry.env+' ':'')+runner+entry.path,readyPath:'/'};
}

// Why a start command only runs part of a project that has its own server ('' when it is not partial).
function partialStartReason(start,full){
  if(!start||!full||STATIC_SERVER_RE.test(full.startCommand)||start===full.startCommand)return '';
  if(STATIC_SERVER_RE.test(start))return 'liefert nur statische Dateien aus';
  var dir=start.match(PARTIAL_DIR_RE);
  return dir?'startet nur „'+(dir[1]||dir[2])+'“':'';
}

// Fallback when the AI proposes no start command: derived from the files in the repository.
function guessRuntime(session){
  var tree=session.analysis&&session.analysis.tree||[];
  var full=fullProjectStart(session);
  if(full)return full;
  var page=tree.find(function(path){return /(?:^|\/)index\.html?$/i.test(path);})||tree.find(function(path){return /^[^/]+\.html?$/i.test(path);});
  if(page)return {installCommand:'',startCommand:'python3 -m http.server $PORT --bind 127.0.0.1',readyPath:/(?:^|\/)index\.html?$/i.test(page)?'/'+page.replace(/index\.html?$/i,''):'/'+page};
  return null;
}

// Checks a proposed start against the repository: installs need their manifest files, the server has to listen on
// $PORT (fixed ports would collide and never pass the readiness probe) and start files must exist.
function sanitizeRuntime(session,runtime){
  var tree=session.analysis&&session.analysis.tree||[];
  function has(name){return tree.indexOf(name)!==-1;}
  var notes=[],result=Object.assign({installCommand:'',startCommand:'',readyPath:'/'},runtime||{});
  var installs=String(result.installCommand||'').split(/\s*(?:&&|;)\s*/).filter(Boolean).map(function(part){
    if(/^(?:npm|yarn|pnpm)\b/.test(part)&&!has('package.json')){notes.push('„'+part+'“ entfernt (keine package.json)');return '';}
    if(/^npm\s+(?:ci|clean-install)\b/.test(part)&&!has('package-lock.json')&&!has('npm-shrinkwrap.json')){notes.push('„npm ci“ → „npm install“ (keine package-lock.json)');return 'npm install';}
    var requirement=part.match(/^pip3?\s+install\b.*?-r\s+(\S+)/);
    if(requirement&&!has(requirement[1])){notes.push('„'+part+'“ entfernt ('+requirement[1]+' fehlt)');return '';}
    return part;
  }).filter(Boolean);
  result.installCommand=installs.join(' && ');
  var start=String(result.startCommand||'').trim();
  var command=start.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/,'');
  var script=command.match(/^(?:python3?|node)\s+(?!-)(\S+\.(?:py|js|mjs|cjs))(?=\s|$)/);
  var browserScripts=session.verification&&session.verification.projectFacts&&session.verification.projectFacts.browserScripts||[];
  if(/^(?:npm|yarn|pnpm)\b/.test(command)&&!has('package.json')||script&&!has(script[1].replace(/^\.\//,''))){notes.push('Startbefehl „'+start+'“ verworfen (Datei fehlt)');start='';}
  else if(script&&browserScripts.indexOf(script[1].replace(/^\.\//,''))!==-1){notes.push('Startbefehl „'+start+'“ verworfen ('+script[1]+' ist ein Browser-Skript, kein Server)');start='';}
  if(start&&!/\$\{?PORT\b/.test(start)){
    var fixed=start
      .replace(/(^|\s)([A-Za-z_][A-Za-z0-9_]*PORT=)\d{2,5}(?=\s)/g,'$1$2$PORT')
      .replace(/(http\.server)(?:\s+\d{2,5})?(?=\s|$)/,'$1 $PORT')
      .replace(/(--port(?:=|\s+))\d{2,5}\b/g,'$1$PORT')
      .replace(/(\s-p\s+)\d{2,5}\b/g,'$1$PORT')
      .replace(/\b(?:127\.0\.0\.1|0\.0\.0\.0|localhost):\d{2,5}\b/g,'127.0.0.1:$PORT');
    if(fixed!==start)notes.push('Startbefehl nutzt jetzt $PORT');
    start=fixed;
  }
  if(/http\.server/.test(start)&&!/--bind\b|\s-b\s/.test(start))start+=' --bind 127.0.0.1';
  var full=fullProjectStart(session),partial=partialStartReason(start,full);
  if(partial){
    notes.push('Startbefehl „'+start+'“ '+partial+' – ersetzt durch den Start des gesamten Projekts');
    start=full.startCommand;
    if(!result.installCommand)result.installCommand=full.installCommand;
  }
  result.startCommand=start;
  result.readyPath=/^\//.test(String(result.readyPath||''))?result.readyPath:'/';
  return {runtime:result,notes:notes};
}

function adoptRuntime(session,runtime,source){
  var v=session.verification,checked=sanitizeRuntime(session,runtime);
  if(!checked.runtime.startCommand){
    var guessed=guessRuntime(session);
    if(!guessed)return false;
    checked=sanitizeRuntime(session,guessed);
    checked.notes.push('Start aus dem Dateibaum abgeleitet');
  }
  v.runtime=Object.assign({},v.runtime,checked.runtime);
  log(session,'info','Prüfserver',source+': '+(v.runtime.installCommand?v.runtime.installCommand+' → ':'')+v.runtime.startCommand+' (bereit: '+v.runtime.readyPath+')'
    +(checked.notes.length?' · Angepasst: '+checked.notes.join('; '):'')+'.');
  return true;
}

/* ---------- test environment of the isolated instance (test data, logins) ---------- */

var TESTENV_FILE_RE=/(?:^|\/)(?:\.env\.(?:example|sample|template|dist|defaults)|example\.env|docker-compose\.ya?ml|schema\.prisma|alembic\.ini|knexfile\.[jt]s|ormconfig\.[jt]s(?:on)?|README(?:\.md)?|INSTALL(?:\.md)?|SETUP(?:\.md)?)$|(?:^|\/)(?:seeds?|seeders|fixtures|migrations?)\/|(?:^|\/)[^/]*(?:seed|fixture|bootstrap|create[_-]?(?:admin|user|superuser))[^/]*\.(?:py|js|ts|mjs|cjs|sh|sql|json|ya?ml)$/i;
var TESTENV_TERMS=['login','password','passwort','passwordHash','admin','seed','createUser','create_user','register','DATABASE_URL','SECRET_KEY'];
var SCRIPT_LANGUAGES={python:'Python',node:'Node.js',bash:'Bash'};
var AUTH_TERMS=['passwordHash','password_hash','hashPassword','verify_password','verifyPassword','pbkdf2','bcrypt','argon2','_handle_login','handleLogin','/login'];

function envLines(value){
  if(value&&typeof value==='object')return Object.keys(value).map(function(key){return key+'='+String(value[key]==null?'':value[key]);}).join('\n');
  return String(value||'').trim();
}
function envObject(text){
  var result={};
  String(text||'').split('\n').forEach(function(line){
    var match=line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
    if(match)result[match[1]]=match[2].trim().replace(/^(['"])(.*)\1$/,'$2');
  });
  return result;
}

function normalizeAccounts(list){
  return (Array.isArray(list)?list:[]).slice(0,10).map(function(item){
    item=item&&typeof item==='object'?item:{};
    return {role:String(item.role||item.name||'Testnutzer').slice(0,60),username:String(item.username||item.login||item.email||item.user||'').slice(0,200),
      password:String(item.password||item.pass||'').slice(0,200),loginPath:String(item.loginPath||item.path||'').slice(0,300),note:String(item.note||item.notes||'').slice(0,300)};
  }).filter(function(item){return item.username||item.password;});
}

function normalizeAfterStart(list){
  return (Array.isArray(list)?list:[]).slice(0,10).map(function(item){
    item=item&&typeof item==='object'?item:{};
    var path=String(item.path||'').trim();
    return {name:String(item.name||item.description||'').slice(0,160),method:String(item.method||'POST').toUpperCase().slice(0,7),
      path:path.charAt(0)==='/'?path.slice(0,500):'',body:item.body===undefined?null:item.body,headers:item.headers&&typeof item.headers==='object'?item.headers:{}};
  }).filter(function(item){return item.path&&['GET','POST','PUT','PATCH','DELETE'].indexOf(item.method)!==-1;});
}

function normalizeTestEnv(raw){
  raw=raw&&typeof raw==='object'?raw:{};
  var script=raw.setupScript&&typeof raw.setupScript==='object'&&String(raw.setupScript.content||'').trim()
    ?{language:SCRIPT_LANGUAGES[raw.setupScript.language]?raw.setupScript.language:'python',content:String(raw.setupScript.content).slice(0,40000)}:null;
  var env=envObject(envLines(raw.env));
  Object.keys(env).forEach(function(key){if(/^(?:PORT|HOST|HOSTNAME|BIND|PATH|HOME)$/i.test(key))delete env[key];});
  var check=raw.loginCheck&&typeof raw.loginCheck==='object'?normalizeAfterStart([raw.loginCheck])[0]||null:null;
  if(check){
    var success=raw.loginCheck.successStatus;
    check.successStatus=(Array.isArray(success)?success:success?[success]:[]).map(Number).filter(function(code){return code>=100&&code<600;});
  }
  return {setupCommand:String(raw.setupCommand||'').trim().slice(0,2000),env:envLines(env),setupScript:script,
    accounts:normalizeAccounts(raw.accounts||raw.logins||raw.users),afterStart:normalizeAfterStart(raw.afterStart||raw.requests),
    loginCheck:check,testData:String(raw.testData||raw.summary||'').trim().slice(0,1200)};
}

// Fallback without AI: the project's own migration/seed mechanisms derived from the files.
function guessTestEnv(session){
  var tree=session.analysis&&session.analysis.tree||[];
  function has(name){return tree.indexOf(name)!==-1;}
  var facts=session.verification&&session.verification.projectFacts||{},scripts=facts.scripts||[];
  var commands=[];
  if(has('prisma/schema.prisma'))commands.push('npx prisma migrate deploy || npx prisma db push','npx prisma db seed');
  ['migrate','db:migrate','migration:run','seed','db:seed'].forEach(function(name){
    if(scripts.indexOf(name)!==-1&&!commands.some(function(command){return /prisma/.test(command)&&/seed|migrat/.test(name);}))commands.push('npm run '+name);
  });
  if(has('manage.py'))commands.push('python3 manage.py migrate --noinput');
  if(has('alembic.ini'))commands.push('alembic upgrade head');
  return normalizeTestEnv({setupCommand:commands.join(' && '),testData:commands.length?'Aus dem Dateibaum abgeleitet: Migrationen/Seeds des Projekts.':''});
}

var FIXED_ADDRESS_RE=/(?:127\.0\.0\.1|localhost|0\.0\.0\.0):\d{2,5}/i;
var ISOLATION_ENV_RE=/(?:^|_)(?:PORT|HOST|HOSTNAME|BIND|ADDR|ADDRESS)$/i;

// Removes what small models invent: scripts/npm scripts that do not exist, cd into foreign absolute paths,
// variables that would move the server off its isolated port.
function validateCommandParts(session,text,notes,label){
  var tree=session.analysis&&session.analysis.tree||[];
  var facts=session.verification&&session.verification.projectFacts||{};
  return String(text||'').split(/\s*&&\s*/).map(function(part){
    var trimmed=part.trim();
    if(!trimmed)return '';
    var cd=trimmed.match(/^cd\s+(\S+)$/);
    if(cd){
      if(/^(?:\/|~)/.test(cd[1])){notes.push(label+': „'+trimmed+'“ entfernt (läuft bereits im Projektordner)');return '';}
      return trimmed;
    }
    var script=trimmed.match(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:python3?|node|bash|sh|ruby|php|tsx|ts-node)\s+(?!-)(\S+\.(?:py|js|mjs|cjs|ts|sh|rb|php))(?=\s|$)/);
    if(script&&tree.indexOf(script[1].replace(/^\.\//,''))===-1){notes.push(label+': „'+trimmed+'“ entfernt ('+script[1]+' gibt es im Projekt nicht)');return '';}
    var npm=trimmed.match(/^(?:npm\s+run|yarn|pnpm(?:\s+run)?)\s+([\w:.-]+)/);
    if(npm&&Array.isArray(facts.scripts)&&facts.scripts.indexOf(npm[1])===-1&&['install','ci','i','exec','dlx'].indexOf(npm[1])===-1){
      notes.push(label+': „'+trimmed+'“ entfernt (kein Skript „'+npm[1]+'“ in package.json)');return '';
    }
    return trimmed;
  }).filter(Boolean).join(' && ');
}

async function pathInCode(session,path,cache){
  var bare=String(path||'').split('?')[0];
  if(!bare)return false;
  if(cache[bare]!==undefined)return cache[bare];
  try{
    var found=((await api('POST','/api/dev/search',{sessionId:session.id,terms:[bare],maxBytes:4000})).snippets||[])
      .some(function(snippet){return String(snippet.text||'').indexOf(bare)!==-1;});
    cache[bare]=found;
  }catch(error){if(isAbort(error))throw error;cache[bare]=true;}
  return cache[bare];
}

async function validateTestEnv(session,proposal){
  var notes=[],cache={};
  proposal.setupCommand=validateCommandParts(session,proposal.setupCommand,notes,'Vorbereitung');
  if(proposal.setupScript&&proposal.setupScript.language==='bash'){
    proposal.setupScript.content=proposal.setupScript.content.split('\n').map(function(line){
      return /^\s*#/.test(line)?line:validateCommandParts(session,line,notes,'Skript');
    }).join('\n').trim();
    if(!proposal.setupScript.content.replace(/^#!.*$/m,'').trim())proposal.setupScript=null;
  }else if(proposal.setupScript&&/(?:['"])\/(?:Users|home|opt|root)\//.test(proposal.setupScript.content)){
    notes.push('Testdaten-Skript nutzt feste absolute Pfade – es läuft im Projektordner, relative Pfade verwenden');
  }
  var env=envObject(proposal.env);
  Object.keys(env).forEach(function(key){
    if(ISOLATION_ENV_RE.test(key)){notes.push('Testvariable '+key+' entfernt (Port und Host setzt der Prüfserver)');delete env[key];}
    else if(FIXED_ADDRESS_RE.test(env[key])){notes.push('Testvariable '+key+' entfernt (feste Adresse '+env[key].match(FIXED_ADDRESS_RE)[0]+')');delete env[key];}
  });
  proposal.env=envLines(env);
  proposal.accounts.forEach(function(account){
    if(/^\/api\//i.test(account.loginPath)){account.note=(account.note?account.note+' · ':'')+'API: '+account.loginPath;account.loginPath='';}
  });
  var kept=[];
  for(var index=0;index<proposal.afterStart.length;index++){
    var item=proposal.afterStart[index];
    if(await pathInCode(session,item.path,cache))kept.push(item);
    else notes.push('Anfrage '+item.method+' '+item.path+' entfernt (Pfad kommt im Code nicht vor)');
  }
  proposal.afterStart=kept;
  if(proposal.loginCheck&&!await pathInCode(session,proposal.loginCheck.path,cache)){
    notes.push('Login-Prüfung '+proposal.loginCheck.path+' entfernt (Pfad kommt im Code nicht vor)');
    proposal.loginCheck=null;
  }
  proposal.testData=proposal.testData.replace(/https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0):\d{2,5}/gi,'');
  if(notes.length)log(session,'warn','Testumgebung','Vorschlag bereinigt: '+notes.join('; ')+'.');
  proposal.notes=notes;
  return proposal;
}

function fullDatabaseNote(session){
  var data=ui.testdata[session.id]&&ui.testdata[session.id].data;
  var full=data&&(data.datasets||[]).some(function(item){return (item.kind==='sqlite'||item.kind==='sql')&&item.mode==='replace';});
  return full?'- Es wird eine vollständige Testdatenbank importiert ('+data.config.target+'): setupCommand entfällt dann. Lege Test-Logins im setupScript an, indem du vorhandene Benutzer-Datensätze um Anmeldedaten ergänzt oder neue hinzufügst – alle übrigen Daten bleiben unverändert.':'';
}

function scriptFilesHint(session){
  var tree=session.analysis&&session.analysis.tree||[];
  var scripts=tree.filter(function(path){return /\.(?:py|js|mjs|cjs|ts|sh)$/.test(path)&&/(?:^|\/)(?:scripts?|bin|tools|seeds?|db|database|migrations?)\//i.test(path);}).slice(0,60);
  var facts=session.verification&&session.verification.projectFacts||{};
  return (scripts.length?'\n## Vorhandene Skripte (nur diese dürfen aufgerufen werden)\n'+scripts.join('\n'):'')
    +(Array.isArray(facts.scripts)&&facts.scripts.length?'\n## npm-Skripte\n'+facts.scripts.join(', '):'');
}

function buildTestEnvPrompt(session,filesText,snippetsText){
  var v=session.verification;
  return [
    'Du richtest eine isolierte Prüfinstanz einer Webanwendung so ein, dass sie vollständig benutzbar ist: Datenbank/Schema, Testdaten und Test-Logins.',
    'Die Instanz läuft aus einer Arbeitskopie des Repositorys auf 127.0.0.1:$PORT, ohne die Secrets und Daten des Produktivsystems. Eine fehlende .env wird automatisch aus .env.example erzeugt (Platzhalter-Secrets erhalten Zufallswerte).',
    '','## Auftrag der Entwicklung',clip(session.request,1200),
    '','## Start der Instanz','Installation: '+(v.runtime.installCommand||'keine')+'\nStart: '+(v.runtime.startCommand||'noch offen'),
    '','## Dateibaum (Auszug)',treeForPrompt(session.analysis.tree||[],2500),
    scriptFilesHint(session),
    filesText?'\n## Konfiguration, Seeds, Migrationen, README\n'+filesText:'',
    snippetsText?'\n## Code zu Anmeldung, Benutzern und Daten\n'+snippetsText:'',
    '','## Aufgabe','Antworte ausschließlich mit genau einem JSON-Objekt:',
    '{"setupCommand":"","env":{},"setupScript":null,"accounts":[{"role":"","username":"","password":"","loginPath":"","note":""}],"afterStart":[],"loginCheck":{"method":"POST","path":"","body":{}},"testData":"","reason":""}',
    '- Verwende nur Dateien, Skripte und Endpunkte, die im Dateibaum bzw. Code oben wirklich vorkommen – nichts erfinden. Keine absoluten Pfade und kein cd: alles läuft im Projektwurzelverzeichnis.',
    'Felder:',
    '- setupCommand: Shell-Befehl, der VOR dem Start Schema/Migrationen und Testdaten mit den Mitteln des Projekts anlegt (z. B. "npm run migrate && npm run seed", "python3 manage.py migrate --noinput && python3 manage.py loaddata demo"). Leer, wenn nichts nötig ist.',
    '- env: Testwerte für Umgebungsvariablen, die die Anwendung zum Laufen braucht (Objekt KEY → Wert), z. B. eine lokale SQLite-Datenbank im Projektordner, Test-Admin-Daten für Seeds, deaktivierter Mailversand. Keine echten Secrets, keine externen Dienste; PORT/HOST nicht setzen.',
    '- setupScript: nur wenn das Projekt keinen eigenen Seed-Mechanismus hat: {"language":"python|node|bash","content":"…"} – ein Skript, das im Projektwurzelverzeichnis läuft und Test-Logins und Testdaten genau so anlegt, wie die Anwendung sie speichert (gleiches Format, gleiches Passwort-Hashing wie im gezeigten Code). Es muss wiederholbar sein (vorhandene Einträge aktualisieren statt doppelt anlegen) und darf nur Dateien/Datenbanken im Projektordner ändern, die nicht versioniert sind.',
    '- Trenne: setupCommand legt Schema und Beispieldaten an (Seeds); setupScript ergänzt nur Test-Logins und fehlende Daten – es ruft keine Seeds auf und löscht oder überschreibt keine vorhandenen Datensätze (außer den Login-Feldern der Testzugänge).',
    fullDatabaseNote(session),
    '- Gibt es ein Seed-Skript des Projekts, das Daten ohne Anmeldedaten anlegt, rufe es auf und ergänze die Logins danach im selben Speicher (Datensätze anhand ihrer IDs aktualisieren). Prüfe im Skript, ob erwartete Strukturen vorhanden sind, und brich sonst mit einer verständlichen Meldung ab; gib am Ende aus, welche Zugänge angelegt wurden (ohne Passwörter).',
    '- accounts: alle Test-Logins, die danach existieren (je Rolle, z. B. Admin und normaler Nutzer), mit Benutzername/E-Mail, Passwort und Login-Pfad. Verwende sprechende Testwerte (z. B. admin@pruef.local / Pruef-Admin-2026!). Gibt die Anwendung feste Standard-Zugänge vor, nenne diese.',
    '- loginCheck: die HTTP-Anfrage, mit der sich ein Nutzer anmeldet (Login-Endpunkt aus dem Code), mit den Platzhaltern {{username}} und {{password}} im Body, z. B. {"method":"POST","path":"/api/login","body":{"email":"{{username}}","password":"{{password}}"}}; optional "successStatus":[200]. Damit prüft das Dashboard nach dem Start jeden Zugang. null, wenn es keine Anmeldung gibt.',
    '- loginPath: Seite (kein API-Endpunkt), auf der sich ein Nutzer im Browser anmeldet, z. B. "/" oder "/login".',
    '- afterStart: optionale HTTP-Anfragen nach dem Start, falls Nutzer nur per API angelegt werden können (z. B. {"name":"Admin registrieren","method":"POST","path":"/api/register","body":{…}}); wiederholbar, Fehler wegen bereits vorhandener Daten sind in Ordnung.',
    '- testData: 1–3 Sätze auf Deutsch, welche Testdaten angelegt werden und wie man die Funktion damit ausprobiert.',
    '- Braucht die Anwendung weder Anmeldung noch Daten, gib leere Werte zurück und erkläre das in testData.'
  ].filter(function(line){return line!=='';}).join('\n');
}

// Determines what the instance needs to be usable (schema, test data, logins) once per session or on request.
async function ensureTestEnvironment(session,force){
  var v=ensureVerification(session),te=v.testEnv;
  if(te.analyzedAt&&!force)return te;
  if(te.edited&&!force){te.analyzedAt=te.analyzedAt||nowIso();return te;}
  var proposal=null;
  try{
    var context=await testEnvContext(session);
    var answer=await aiJson(session,'Testumgebung',buildTestEnvPrompt(session,context.files,context.snippets)+context.db
      +(context.db?'\nNutze diese Testdatenbank (Tabellen und Spalten wie oben); setupCommand nur, wenn Schema oder Daten fehlen.':''),{maxTokens:4000});
    proposal=await validateTestEnv(session,normalizeTestEnv(answer.data));
    te.source='KI';
  }catch(error){
    if(isAbort(error))throw error;
    log(session,'warn','Testumgebung','KI-Vorschlag nicht verfügbar ('+clip(error.message,200)+') – Migrationen/Seeds werden aus dem Dateibaum abgeleitet.');
    proposal=guessTestEnv(session);
    te.source='Dateibaum';
  }
  applyTestEnv(session,proposal);
  return te;
}

async function testEnvContext(session){
  var tree=session.analysis&&session.analysis.tree||[];
  var files=tree.filter(function(path){return TESTENV_FILE_RE.test(path)&&!/node_modules\//.test(path);})
    .sort(function(a,b){return (/README/i.test(a)?1:0)-(/README/i.test(b)?1:0);}).slice(0,10);
  var budget=Math.floor((Number(session.settings.contextChars)||60000)*0.2);
  var result={files:files.length?await readFilesBlock(session,files,budget):'',snippets:'',db:await testDbContext(session,true)};
  try{
    // Password storage and the login handler first: test logins only work in exactly that format.
    var auth=(await api('POST','/api/dev/search',{sessionId:session.id,terms:AUTH_TERMS,maxBytes:9000})).snippets||[];
    var general=(await api('POST','/api/dev/search',{sessionId:session.id,terms:TESTENV_TERMS,maxBytes:9000})).snippets||[];
    var seen={};
    result.snippets=snippetsBlock(auth.concat(general).filter(function(snippet){
      var key=snippet.path+':'+snippet.startLine;if(seen[key])return false;seen[key]=true;return true;
    }).slice(0,12));
  }catch(searchError){if(isAbort(searchError))throw searchError;}
  return result;
}

// Output of the failed preparation, newest lines last (the traceback is at the end).
function setupLogTail(session,lines){
  var logs=(session.verification.runtimeLogs||[]).filter(function(entry){return entry.source==='setup'||entry.source==='system';});
  return logs.slice(-(lines||60)).map(function(entry){return entry.text;}).join('\n');
}

function currentTestEnvText(session){
  var v=session.verification;
  return JSON.stringify({setupCommand:v.runtime.setupCommand,env:envObject(v.runtime.env),setupScript:v.runtime.setupScript,
    accounts:v.testEnv.accounts.map(function(item){return {role:item.role,username:item.username,password:item.password,loginPath:item.loginPath,note:item.note};}),
    afterStart:v.testEnv.afterStart,loginCheck:v.testEnv.loginCheck||null},null,2);
}

// The AI sees the failed preparation (configuration, error, output) and corrects it; false when no usable correction came back.
async function repairTestEnv(session,error,details){
  var v=session.verification,before=currentTestEnvText(session);
  log(session,'warn','Testumgebung',(details?'Test-Logins funktionieren nicht':'Vorbereitung fehlgeschlagen')+' – die KI korrigiert Testdaten-Skript und Vorbereitung anhand der Ausgabe.');
  try{
    var context=await testEnvContext(session);
    var failure='\n## Fehlgeschlagene Vorbereitung – korrigieren\nDie bisherige Konfiguration ist beim Ausführen fehlgeschlagen. Finde die Ursache in der Ausgabe und liefere eine korrigierte, vollständige Konfiguration (gleiches JSON-Format). Behalte funktionierende Teile bei; nutze vorhandene Projekt-Skripte nur, wenn sie wirklich fehlerfrei laufen.\n'
      +'### Bisherige Konfiguration\n'+clip(before,12000)+'\n### Fehler\n'+clip(error.message||String(error),600)+'\n### Ausgabe (letzte Zeilen)\n'+clip(setupLogTail(session,80),6000)
      +(details?'\n### Ergebnis der Login-Prüfung\n'+clip(details,4000):'');
    var answer=await aiJson(session,'Testumgebung-Korrektur',buildTestEnvPrompt(session,context.files,context.snippets)+context.db+failure,{maxTokens:5000});
    var proposal=await validateTestEnv(session,normalizeTestEnv(answer.data));
    if(!proposal.setupCommand&&!proposal.setupScript&&!proposal.accounts.length)return false;
    v.testEnv.source='KI-Korrektur';
    applyTestEnv(session,proposal);
    return currentTestEnvText(session)!==before;
  }catch(aiError){
    if(isAbort(aiError))throw aiError;
    log(session,'warn','Testumgebung','KI-Korrektur nicht verfügbar: '+clip(aiError.message,200));
    return false;
  }
}

function applyTestEnv(session,proposal){
  var v=session.verification,te=v.testEnv;
  v.runtime.setupCommand=proposal.setupCommand;
  v.runtime.env=proposal.env;
  v.runtime.setupScript=proposal.setupScript;
  te.accounts=proposal.accounts;te.afterStart=proposal.afterStart;te.testData=proposal.testData;te.loginCheck=proposal.loginCheck||null;te.verified=null;
  te.analyzedAt=nowIso();te.edited=false;te.skipped=null;
  remaskLog(session);
  log(session,'info','Testumgebung','Ermittelt ('+te.source+'): '
    +(proposal.setupCommand?'Vorbereitung „'+clip(proposal.setupCommand,140)+'“':'keine Vorbereitung')
    +(proposal.setupScript?', Testdaten-Skript ('+SCRIPT_LANGUAGES[proposal.setupScript.language]+')':'')
    +(proposal.env?', '+Object.keys(envObject(proposal.env)).length+' Testvariable(n)':'')
    +', '+proposal.accounts.length+' Testzugang/-zugänge'+(proposal.accounts.length?' ('+proposal.accounts.map(function(item){return item.role+': '+item.username;}).join(', ')+')':'')
    +(proposal.afterStart.length?', '+proposal.afterStart.length+' Anfrage(n) nach dem Start':'')+'.',
    proposal.testData||undefined);
  scheduleSave(session);
}

// Requests that create users/data through the running app; each new server process gets them once.
async function runAfterStart(session,runtime){
  var te=session.verification.testEnv;
  if(!te.afterStart.length||te.afterStartPort===runtime.port)return;
  te.afterStartPort=runtime.port;
  for(var index=0;index<te.afterStart.length;index++){
    checkAbort(session);
    var item=te.afterStart[index],response;
    try{response=await api('POST','/api/dev/runtime/request',{sessionId:session.id,method:item.method,path:item.path,headers:item.headers,body:item.body});}
    catch(error){if(isAbort(error))throw error;response={status:0,error:error.message};}
    var ok=response.status>=200&&response.status<400;
    log(session,ok?'success':'warn','Testumgebung',(item.name||'Anfrage')+': '+item.method+' '+item.path+' → HTTP '+(response.status||'–')
      +(ok?'':' (bei bereits vorhandenen Daten erwartet)'),clip(response.body||response.error||'',1500));
  }
}

function fillPlaceholders(value,account){
  if(typeof value==='string')return value.split('{{username}}').join(account.username).split('{{password}}').join(account.password);
  if(Array.isArray(value))return value.map(function(item){return fillPlaceholders(item,account);});
  if(value&&typeof value==='object')return Object.keys(value).reduce(function(result,key){result[key]=fillPlaceholders(value[key],account);return result;},{});
  return value;
}

// Signs in with every test login on the running instance; {checked:false} without login check or accounts.
async function verifyAccounts(session){
  var te=session.verification.testEnv,check=te.loginCheck;
  if(!check||!te.accounts.length)return {checked:false};
  var results=[];
  for(var index=0;index<te.accounts.length;index++){
    checkAbort(session);
    var account=te.accounts[index],response;
    try{response=await api('POST','/api/dev/runtime/request',{sessionId:session.id,method:check.method,path:check.path,headers:check.headers,body:fillPlaceholders(check.body,account)});}
    catch(error){if(isAbort(error))throw error;response={status:0,error:error.message,body:''};}
    var expected=check.successStatus&&check.successStatus.length?check.successStatus:null;
    var ok=expected?expected.indexOf(response.status)!==-1:response.status>=200&&response.status<300;
    results.push({role:account.role,username:account.username,ok:ok,status:response.status||0,detail:clip(response.error||response.body||'',300)});
  }
  te.verified={at:nowIso(),results:results};
  var failed=results.filter(function(item){return !item.ok;});
  log(session,failed.length?'warn':'success','Testumgebung','Login-Prüfung ('+check.method+' '+check.path+'): '+(results.length-failed.length)+'/'+results.length+' Zugänge funktionieren'
    +(failed.length?' – fehlgeschlagen: '+failed.map(function(item){return item.role+' ('+item.username+', HTTP '+(item.status||'–')+')';}).join(', '):'')+'.');
  return {checked:true,ok:!failed.length,message:failed.length+' von '+results.length+' Test-Logins schlagen fehl.',
    details:'Anfrage: '+check.method+' '+check.path+' '+JSON.stringify(check.body)+'\n'+results.map(function(item){
      return '- '+item.role+' „'+item.username+'“: HTTP '+(item.status||'–')+(item.ok?' ok':' FEHLGESCHLAGEN')+' · '+item.detail;
    }).join('\n')};
}

/* ---------- test database (upload, AI generator, import into the instance) ---------- */

var TESTDATA_KINDS={sqlite:['database','SQLite'],sql:['code_blocks','SQL-Dump'],json:['data_object','JSON'],csv:['table_view','CSV'],script:['auto_awesome','Generator']};
var TESTDATA_SIZES={small:['Klein','ca. 20–50 Datensätze je Haupttabelle'],medium:['Mittel','ca. 200–500 Datensätze je Haupttabelle'],large:['Groß','ca. 2 000–5 000 Datensätze je Haupttabelle']};
var MODEL_TERMS=['CREATE TABLE','create_table','kv_store','sqlite3.connect','models.Model','Schema(','sequelize.define','prisma','@Entity','db.Column'];
var MAX_GENERATOR_REPAIRS=2;

function testdataState(session){
  if(!ui.testdata[session.id])ui.testdata[session.id]={data:null,loading:false,error:'',mode:'replace',size:'medium',prompt:'',view:{},busy:'',selectedObjects:[]};
  return ui.testdata[session.id];
}

async function loadTestData(session,samples){
  var state=testdataState(session);
  state.loading=true;
  try{
    var data=await api('GET','/api/dev/testdata?sessionId='+encodeURIComponent(session.id)+(samples?'&samples=1':''));
    state.data=data;state.error='';
    if(state.selectionTarget!==data.config.target)state.selectedObjects=[];
    state.selectionTarget=data.config.target;
    var available=(data.schema&&data.schema.tables||[]).map(function(table){return 'table:'+table.name;})
      .concat((data.schema&&data.schema.views||[]).map(function(name){return 'view:'+name;}));
    state.selectedObjects=(state.selectedObjects||[]).filter(function(item){return available.indexOf(item.type+':'+item.name)!==-1;});
    // A database found in the working copy becomes the target until the user picks another.
    if(!data.config.target&&data.targets&&data.targets.length&&!samples){
      state.data=await api('POST','/api/dev/testdata/config',{sessionId:session.id,target:data.targets[0]});
      state.data.targets=data.targets;state.data.schema=data.schema;
      return loadTestData(session);
    }
    return data;
  }catch(error){state.error=error.message;return null;}
  finally{state.loading=false;render();}
}

async function saveTestDataConfig(session,patch){
  var state=testdataState(session);
  try{await api('POST','/api/dev/testdata/config',Object.assign({sessionId:session.id},patch));await loadTestData(session);}
  catch(error){toast('Testdatenbank: '+error.message,true);}
}

async function uploadTestData(session,file){
  var state=testdataState(session);
  if(!file)return;
  if(file.size>50*1024*1024){toast('Die Datei ist größer als 50 MB.',true);return;}
  state.busy='Lädt „'+file.name+'“ hoch …';render();
  try{
    var response=await fetch('/api/dev/testdata/upload?sessionId='+encodeURIComponent(session.id)+'&name='+encodeURIComponent(file.name)+'&mode='+encodeURIComponent(state.mode),
      {method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/octet-stream','X-Dev-Client':devClientId},body:file});
    var data={};try{data=await response.json();}catch(_err){}
    if(!response.ok)throw new Error(data.error||'HTTP '+response.status);
    var item=data.dataset;
    if(item.kind==='json'&&state.mode==='replace'){
      log(session,'success','Testdatenbank',item.name+' hochgeladen ('+formatBytes(item.size)+') – daraus wird eine vollständige Datenbank erstellt.');
      if(await convertTestData(session,item.id,true))await importTestDataSoon(session);
      return;
    }
    log(session,'success','Testdatenbank',item.name+' hochgeladen ('+TESTDATA_KINDS[item.kind][1]+(item.kind==='sqlite'||item.kind==='sql'?', '+(item.mode==='replace'?'vollständige Datenbank – wird komplett übernommen':'wird zusammengeführt'):'')+', '+formatBytes(item.size)+').');
    await loadTestData(session);
    await importTestDataSoon(session);
  }catch(error){log(session,'error','Testdatenbank','Upload von '+file.name+' fehlgeschlagen: '+error.message);toast('Upload: '+error.message,true);}
  finally{state.busy='';render();}
}

// JSON → complete SQLite database: mapped into the project's schema where it fits, otherwise new relational tables.
async function convertTestData(session,id,quiet){
  var state=testdataState(session);
  state.busy='Datenbank wird aus der JSON-Datei erstellt …';render();
  try{
    var result=await api('POST','/api/dev/testdata/convert',{sessionId:session.id,id:id});
    log(session,'success','Testdatenbank','Datenbank „'+result.dataset.name+'“ erstellt – '+conversionText(result.report)+'.');
    await loadTestData(session);
    if(!quiet)await importTestDataSoon(session);
    return result;
  }catch(error){log(session,'error','Testdatenbank','Umwandlung in eine Datenbank fehlgeschlagen: '+error.message);toast('JSON → Datenbank: '+error.message,true);return null;}
  finally{state.busy='';render();}
}

var CONVERSION_STRATEGIES={app:'ins Schema des Projekts übernommen',generic:'neue Tabellen angelegt',mixed:'teils ins Projektschema übernommen, teils neue Tabellen'};

function conversionText(report){
  if(!report)return '';
  var summary=report.summary||{},names=Object.keys(summary);
  var parts=[CONVERSION_STRATEGIES[report.strategy]||report.strategy,names.length+' Tabellen, '+names.reduce(function(sum,name){return sum+summary[name];},0).toLocaleString('de-DE')+' Zeilen'];
  if(report.reference)parts.push('Basis: '+report.reference);
  return parts.join(' · ');
}

function conversionHtml(report){
  if(!report)return '';
  var rows=(report.tables||[]).map(function(table){
    return '<li><code>'+esc(table.source)+'</code> → '+(table.origin==='app'?'Tabelle':'neue Tabelle')+' <code>'+esc(table.name)+'</code> ('+table.rows+(table.rows===1?' Zeile':' Zeilen')
      +(table.primaryKey?', PK '+esc(table.primaryKey):'')+((table.references||[]).length?', FK '+esc(table.references.map(function(ref){return ref.column+'→'+ref.table;}).join(', ')):'')
      +((table.addedColumns||[]).length?', neue Spalten '+esc(table.addedColumns.join(', ')):'')+')</li>';
  });
  if(report.kv)report.kv.entries.forEach(function(entry){
    rows.push('<li><code>'+esc(entry.source)+'</code> → '+esc(report.kv.table)+' <code>'+esc(entry.key)+'</code> ('+esc(entry.status)+(entry.items!==null&&entry.items!==undefined?', '+entry.items+' Einträge':'')+')</li>');
  });
  var kept=(report.kept||[]).concat(report.kv&&report.kv.kept.length?[report.kv.table+': '+report.kv.kept.join(', ')]:[]);
  return '<details class="ds-testdb-report"><summary>'+icon('account_tree')+esc(conversionText(report))+'</summary><ul>'+rows.join('')+'</ul>'
    +(kept.length?'<small>Unverändert aus der Projekt-Datenbank übernommen: '+esc(kept.join(' · '))+'</small>':'')
    +((report.notes||[]).length?'<small>'+esc(report.notes.join('; '))+'</small>':'')+'</details>';
}

function formatBytes(bytes){
  return bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(1)+' kB':(bytes/1048576).toFixed(1)+' MB';
}

function schemaText(schema,limit){
  if(!schema||!schema.exists)return 'Die Testdatenbank existiert noch nicht (wird beim ersten Start bzw. vom Generator angelegt).';
  return clip(schema.tables.map(function(table){
    return table.name+' ('+table.rows+' Zeilen): '+table.columns.map(function(column){return column.name+(column.type?' '+column.type:'')+(column.pk?' PK':'');}).join(', ')
      +(table.foreignKeys.length?' | FK: '+table.foreignKeys.map(function(key){return key.column+' → '+key.table+'.'+key.to;}).join(', '):'');
  }).join('\n'),limit||8000);
}

function buildGeneratorPrompt(session,data,snippets,request,size){
  var config=data.config||{};
  return [
    'Du schreibst ein Python-3-Skript, das eine SQLite-Testdatenbank in Sekunden mit realistischen, zusammenhängenden Testdaten füllt – für die isolierte Prüfinstanz einer Anwendung.',
    '','## Was der Nutzer braucht',request||'Realistische Testdaten für alle wichtigen Bereiche der Anwendung, damit sich die Funktionen sinnvoll ausprobieren lassen.',
    '','## Umfang',TESTDATA_SIZES[size][1]+'; Nebentabellen passend dazu.',
    '','## Zieldatenbank',config.target?config.target:'noch nicht festgelegt'+(data.targets&&data.targets.length?' (gefunden: '+data.targets.join(', ')+')':''),
    '','## Vorhandenes Schema',schemaText(data.schema),
    data.samples?'\n## Beispielzeilen (genau dieses Format verwenden, z. B. JSON in Textspalten)\n'+clip(data.samples,6000):'',
    snippets?'\n## Code zum Datenmodell\n'+snippets:'',
    accessText(session)?accessText(session)+'\nDiese Zugänge müssen erhalten bleiben: Benutzer-/Login-Datensätze nicht löschen oder überschreiben, nur ergänzen.':'',
    '','## Regeln',
    '- Nur die Python-Standardbibliothek (sqlite3, random, json, datetime, uuid, hashlib). Pfad der Datenbank: os.environ["TESTDB_PATH"].',
    '- random.seed(42) für reproduzierbare Daten. Eine Transaktion, executemany für große Mengen.',
    '- Beziehungen einhalten: zuerst übergeordnete Datensätze, dann abhängige mit gültigen Fremdschlüsseln; verschiedene Status, Datumsbereiche (Vergangenheit/Zukunft) und Randfälle (leere Felder, lange Texte, Umlaute).',
    '- Speichert die Anwendung Daten als JSON in Textspalten (z. B. Schlüssel-Wert-Tabellen), lies den vorhandenen Wert, ergänze ihn und schreibe ihn im selben Format zurück; vorhandene Einträge mit gleicher ID ersetzen statt doppeln.',
    '- Fehlende Tabellen nur anlegen, wenn der Code sie so definiert (CREATE TABLE IF NOT EXISTS mit denselben Spalten). Wiederholbar: feste IDs bzw. INSERT OR REPLACE.',
    '- Am Ende je Tabelle die Anzahl angelegter Zeilen ausgeben (print). Deutsche, realistische Inhalte.',
    '','Antworte ausschließlich mit genau einem JSON-Objekt: {"name":"<kurzer-dateiname>","description":"<ein Satz, was angelegt wird>","target":"<Pfad der SQLite-Datei, falls noch keine Zieldatenbank festgelegt ist>","script":"<vollständiges Python-Skript>"}'
  ].filter(function(line){return line!=='';}).join('\n');
}

// Current database (connection, tables, columns, example rows) for prompts; always read fresh from the instance.
async function testDbContext(session,samples){
  try{
    var data=await api('GET','/api/dev/testdata?sessionId='+encodeURIComponent(session.id)+(samples?'&samples=1':''));
    testdataState(session).data=data;
    var config=data.config||{};
    if(!config.target&&config.engine!=='command'&&!(data.datasets||[]).length)return '';
    var connection=data.connection||{};
    var full=(data.datasets||[]).some(function(item){return (item.kind==='sqlite'||item.kind==='sql')&&item.mode==='replace';});
    return '\n## Testdatenbank der Prüfinstanz (aktueller Stand)\n'
      +(config.engine==='command'?'Externe Datenbank, befüllt per Import-Befehl.'+((connection.urls||[]).length?' Verbindung: '+connection.urls.map(function(url){return url.system+' '+url.host+':'+url.port+'/'+url.database;}).join(', '):''):'SQLite-Datei '+config.target+(full?' (vollständige Datenbank importiert – sie ist die Grundlage, nicht die Seeds)':''))
      +'\n'+schemaText(data.schema,samples?6000:3500)
      +(data.samples?'\nBeispielzeilen:\n'+clip(data.samples,samples?5000:2000):'');
  }catch(error){if(isAbort(error))throw error;return '';}
}

async function modelSnippets(session){
  try{
    return snippetsBlock(((await api('POST','/api/dev/search',{sessionId:session.id,terms:MODEL_TERMS,maxBytes:10000})).snippets||[]).slice(0,10));
  }catch(error){if(isAbort(error))throw error;return '';}
}

// AI writes a generator, it runs on a copy of the test database and is repaired with its output until it works.
async function generateTestData(session){
  var state=testdataState(session);
  if(isRunning(session)||!await ensureCurrentClient())return;
  await loadCapabilities();
  if(!capabilities.runtimeEnabled){toast('Das Ausführen von Projektcode ist auf dem Server deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1).',true);return;}
  startRunner(session,'verify');
  state.busy='KI erstellt den Testdaten-Generator …';render();
  try{
    var data=await loadTestData(session,true)||{config:{},targets:[],schema:{exists:false,tables:[]}};
    var snippets=await modelSnippets(session);
    var prompt=buildGeneratorPrompt(session,data,snippets,state.prompt.trim(),state.size);
    log(session,'info','Testdatenbank','Generator wird erstellt'+(state.prompt.trim()?': '+clip(state.prompt.trim(),160):'')+' ('+TESTDATA_SIZES[state.size][0]+').');
    var proposal=null,trial=null;
    for(var attempt=0;attempt<=MAX_GENERATOR_REPAIRS;attempt++){
      checkAbort(session);
      var answer=await aiJson(session,attempt?'Generator-Korrektur':'Testdaten-Generator',prompt,{maxTokens:8000});
      var raw=answer.data||{};
      proposal={name:String(raw.name||'testdaten').slice(0,80),description:String(raw.description||'').slice(0,600),
        target:String(raw.target||'').trim(),script:String(raw.script||raw.content||'').replace(/^```\w*\n|```\s*$/g,'')};
      if(!proposal.script.trim())throw new Error('Die KI hat kein Skript geliefert.');
      if(!data.config.target&&proposal.target){
        try{await api('POST','/api/dev/testdata/config',{sessionId:session.id,target:proposal.target});data.config.target=proposal.target;}
        catch(configError){log(session,'warn','Testdatenbank','Zielpfad „'+proposal.target+'“ nicht übernommen: '+configError.message);}
      }
      state.busy='Generator wird auf einer Kopie der Testdatenbank erprobt'+(attempt?' (Korrektur '+attempt+')':'')+' …';render();
      trial=await api('POST','/api/dev/testdata/try',{sessionId:session.id,content:proposal.script,language:'python'});
      // The server adds missing standard imports; the stored generator is the version that actually ran.
      if(trial.content)proposal.script=trial.content;
      if((trial.notes||[]).length)log(session,'info','Testdatenbank','Generator: '+trial.notes.join('; ')+'.');
      if(trial.passed)break;
      log(session,'warn','Testdatenbank','Probelauf fehlgeschlagen (Exit '+trial.exitCode+')'+(attempt<MAX_GENERATOR_REPAIRS?' – die KI korrigiert den Generator.':'.'),trial.output);
      prompt=buildGeneratorPrompt(session,data,snippets,state.prompt.trim(),state.size)
        +'\n\n## Dein letztes Skript ist fehlgeschlagen – korrigieren\n### Skript\n'+clip(proposal.script,20000)+'\n### Ausgabe (Ende)\n'+clip(trial.output,4000);
    }
    if(!trial||!trial.passed)throw new Error('Der Generator läuft auch nach '+MAX_GENERATOR_REPAIRS+' Korrekturen nicht fehlerfrei – Ausgabe im Protokoll.');
    var added=trial.tables.filter(function(table){return table.added;});
    await api('POST','/api/dev/testdata/script',{sessionId:session.id,name:proposal.name,content:proposal.script,language:'python',description:proposal.description});
    log(session,'success','Testdatenbank','Generator „'+proposal.name+'“ erstellt und erprobt ('+seconds(trial.durationMs)+'): '
      +(added.length?added.map(function(table){return table.name+' +'+table.added;}).join(', '):'keine neuen Zeilen')+'.',trial.output);
    await loadTestData(session);
    endRunner(session);
    await importTestDataSoon(session);
  }catch(error){
    if(!isAbort(error)){log(session,'error','Testdatenbank',error.message);toast('Testdaten-Generator: '+error.message,true);}
  }finally{
    if(runners[session.id])endRunner(session);
    state.busy='';scheduleSave(session);render();
  }
}

// New data reaches a running instance only through a fresh preparation; otherwise it is imported on the next start.
async function importTestDataSoon(session){
  var v=ensureVerification(session);
  v.testEnv.resetNext=true;v.testEnv.skipped=null;
  var data=testdataState(session).data,config=data&&data.config;
  if(config&&config.engine==='command'&&!String(config.command||'').trim()){
    var message='Import-Befehl fehlt. Unter „Testdatenbank → Zieldatenbank“ Befehl eintragen oder SQLite auswählen; danach erneut einspielen.';
    log(session,'error','Testdatenbank',message);toast(message,true);scheduleSave(session);render();return;
  }
  var rt=v.runtimeState&&v.runtimeState.state;
  if(rt==='running'||rt==='starting'||rt==='preparing'){
    log(session,'info','Testdatenbank','Testdaten werden eingespielt – der Prüfserver startet neu.');
    await openLiveVerification(session);
    loadTestData(session);
  }else log(session,'info','Testdatenbank','Wird beim nächsten Start des Prüfservers eingespielt.');
  scheduleSave(session);render();
}

async function viewTestData(session,id){
  var state=testdataState(session);
  if(state.view[id]){delete state.view[id];render();return;}
  try{state.view[id]=(await api('GET','/api/dev/testdata/dataset?sessionId='+encodeURIComponent(session.id)+'&id='+encodeURIComponent(id))).content;}
  catch(error){toast(error.message,true);return;}
  render();
}

async function deleteTestDataObjects(session){
  var state=testdataState(session),data=state.data,objects=(state.selectedObjects||[]).slice();
  var rt=ensureVerification(session).runtimeState||{};
  if(isRunning(session)||state.busy||!data||!objects.length)return;
  if(rt.state&&rt.state!=='stopped'){toast('Bitte zuerst den Prüfserver stoppen.',true);return;}
  if(data.config.engine==='command'){toast('Bitte zuerst SQLite als Zieldatenbank auswählen.',true);return;}
  var target=data.config.target;
  var names=objects.map(function(item){return (item.type==='view'?'View: ':'Tabelle: ')+item.name;}).join('\n');
  if(!window.confirm('Unwiderruflich aus „'+target+'“ löschen?\n\n'+names
    +'\n\nTabellen einschließlich aller Zeilen, zugehöriger Indizes und Trigger werden entfernt. Verbleibende Views und Fremdschlüssel können ungültig werden. Gespeicherte Importe und Vorbereitungsskripte bleiben erhalten und können Daten beim nächsten Start wiederherstellen.'))return;
  state.deleting=true;state.busy='Ausgewählte Tabellen und Views werden gelöscht …';render();
  try{
    await api('POST','/api/dev/testdata/delete-objects',{sessionId:session.id,target:target,objects:objects});
    state.selectedObjects=[];
    log(session,'success','Testdatenbank',objects.length+' Tabellen/Views aus „'+target+'“ gelöscht. Gespeicherte Importe und Vorbereitung bleiben erhalten.');
    if(!await loadTestData(session))toast('Gelöscht, aber der aktuelle Datenbankstand konnte nicht geladen werden.',true);
  }catch(error){log(session,'error','Testdatenbank','Löschen fehlgeschlagen: '+error.message);toast('Löschen: '+error.message,true);}
  finally{state.deleting=false;state.busy='';render();}
}

async function probeTestDb(session,quiet){
  var state=testdataState(session);
  try{
    var result=await api('GET','/api/dev/testdata/probe?sessionId='+encodeURIComponent(session.id));
    var v=ensureVerification(session);
    if(v.runtimeState)v.runtimeState.db=result.db;
    state.probedAt=Date.now();
    var verdict=dbCheckState(v.runtimeState||{},v.testEnv,{config:state.data&&state.data.config,probed:true});
    if(!quiet||verdict[0]!=='ok')log(session,verdict[0]==='ok'?'success':verdict[0]==='error'?'error':'warn','Testdatenbank','Verbindung des Prüfservers: '+verdict[1]);
    await loadTestData(session);
  }catch(error){if(!quiet)toast('Verbindung prüfen: '+error.message,true);}
  updateLiveChecks(session);render();
}

function connectionHtml(session,data){
  var connection=data.connection;
  if(!connection)return '';
  var rt=session.verification.runtimeState||{},db=rt.state==='running'?rt.db||connection.observed:null;
  var verdict=dbCheckState(rt,session.verification.testEnv,{config:data.config,probed:!!testdataState(session).probedAt});
  var system=connection.engine==='command'?(connection.urls[0]?connection.urls[0].system:'Andere Datenbank'):'SQLite';
  var rows=[];
  rows.push(['Datenbanksystem',esc(system)]);
  rows.push(['Testdatenbank',connection.engine==='command'?'Import-Befehl: <code>'+esc(data.config.command||'–')+'</code>'
    :connection.target?'<code>'+esc(connection.target)+'</code> '+(connection.exists?'('+formatBytes(connection.size)+')':'<em>noch nicht angelegt</em>'):'<em>nicht festgelegt</em>']);
  connection.urls.forEach(function(url){
    rows.push([esc(url.key)+' <small>('+esc(url.source)+')</small>',esc(url.system)+(url.file?' · <code>'+esc(url.file)+'</code>':' · '+esc(url.host)+':'+esc(url.port)+(url.database?' / '+esc(url.database):''))]);
  });
  if(connection.references&&connection.references.length)rows.push(['Im Code',connection.references.slice(0,3).map(function(ref){return '<code title="'+esc(ref.text)+'">'+esc(ref.path)+':'+ref.line+'</code>';}).join(', ')]);
  if(db)rows.push(['Beobachtet',(db.files.length||db.remotes.length)?(db.files.concat(db.remotes)).map(function(item){return '<code>'+esc(item)+'</code>';}).join(', ')+(db.systems&&db.systems.length?' ('+esc(db.systems.join(', '))+')':''):'<em>noch kein Zugriff</em>']);
  var adopt=db&&db.verdict==='other'&&db.files.length===1&&db.files[0].charAt(0)!=='/'?'<button type="button" class="btn btn-secondary" data-ds-action="testdata-adopt" data-target="'+esc(db.files[0])+'">'+icon('swap_horiz')+'„'+esc(db.files[0])+'“ als Testdatenbank verwenden</button>':'';
  var mismatch=(connection.urlMismatch||[]).length?'<p class="ds-kp-warn">'+icon('warning')+'Die Anwendung ist per '+esc(connection.urlMismatch.map(function(url){return url.key+' auf '+url.file;}).join(', '))+' konfiguriert, die Testdatenbank ist '+esc(connection.target)+'.</p>':'';
  return '<div class="ds-dbconn is-'+verdict[0]+'"><div class="ds-dbconn-head">'+icon(verdict[0]==='ok'?'link':verdict[0]==='error'?'link_off':'help')
    +'<strong>Verbindung des Prüfservers</strong><span>'+esc(verdict[1])+'</span>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="testdata-probe"'+(rt.state==='running'?'':' disabled title="Erst den Prüfserver starten"')+'>'+icon('network_check')+'Verbindung prüfen</button></div>'
    +'<dl class="ds-dbconn-list">'+rows.map(function(row){return '<dt>'+row[0]+'</dt><dd>'+row[1]+'</dd>';}).join('')+'</dl>'
    +mismatch+(adopt?'<div class="ds-actions-inline">'+adopt+'</div>':'')+'</div>';
}

function completenessHtml(result){
  var complete=result&&result.complete;
  if(!complete)return '';
  var lost=complete.missing.length+complete.fewer.length;
  return '<p class="'+(lost?'ds-error':'ds-testdata')+'">'+icon(lost?'error':'verified')+'<span>'
    +(lost?'Vollständige Datenbank nicht erhalten: '+esc(complete.missing.map(function(name){return name+' fehlt';}).concat(complete.fewer.map(function(name){return name+' hat weniger Zeilen';})).join(', '))+' – das Testdaten-Skript unter „Testzugänge & Vorbereitung“ sollte nur ergänzen.'
      :'Vollständige Datenbank übernommen: '+complete.tables+' Tabellen, '+Number(complete.rows).toLocaleString('de-DE')+' Zeilen'
        +(complete.changed.length?' · ergänzt/geändert: '+esc(complete.changed.map(function(name){
          var count=complete.changedRows&&complete.changedRows[name];
          return name+(count!==undefined?' ('+count+' '+(count===1?'Zeile':'Zeilen')+')':'');
        }).join(', ')):' · unverändert'))
    +'</span></p>';
}

var TESTDATA_KIND_COLORS={sqlite:'cyan',sql:'blue',json:'yellow',csv:'green',script:'purple'};

function renderTestDataCard(session,caps){
  if(caps.runtimeEnabled===false)return '';
  var state=testdataState(session);
  if(!state.data&&!state.loading&&!state.error)loadTestData(session);
  var data=state.data||{config:{target:'',engine:'sqlite',command:''},datasets:[],targets:[],schema:{exists:false,tables:[]}};
  var config=data.config,running=isRunning(session),busy=!!state.busy||running,locked=busy?' disabled':'';
  var schema=data.schema||{tables:[]},rows=(schema.tables||[]).reduce(function(sum,table){return sum+table.rows;},0);
  var rt=session.verification.runtimeState||{};
  var targets=(data.targets||[]).slice();
  if(config.target&&targets.indexOf(config.target)===-1)targets.unshift(config.target);
  var chip=config.engine==='command'?['idle','Import-Befehl']:schema.exists?['ok',schema.tables.length+' Tabellen · '+rows.toLocaleString('de-DE')+' Zeilen']:['idle','noch leer'];
  var counts=rt.testdata&&rt.testdata.counts&&Object.keys(rt.testdata.counts).length?'<p class="ds-testdata">'+icon('task_alt')+'<span>Zuletzt eingespielt: '+esc(Object.keys(rt.testdata.counts).map(function(name){return name+' ('+rt.testdata.counts[name]+')';}).join(', '))+'</span></p>':'';
  var target='<div class="ds-field-row ds-testdb-target"><label class="ds-field"><span>Datenbanksystem</span><select data-ds-field="testdata-engine"'+locked+'>'
    +'<option value="sqlite"'+(config.engine!=='command'?' selected':'')+'>SQLite-Datei im Projekt</option><option value="command"'+(config.engine==='command'?' selected':'')+'>Andere Datenbank (Import-Befehl)</option></select></label>'
    +(config.engine==='command'
      ?'<label class="ds-field"><span>Import-Befehl je Datei ($TESTDATA_FILE, $TESTDATA_KIND, $TESTDATA_TABLE)</span><input type="text" class="ds-mono" data-ds-field="testdata-command" value="'+esc(config.command)+'" placeholder="psql &quot;$DATABASE_URL&quot; -f &quot;$TESTDATA_FILE&quot;"'+locked+'></label>'
      :'<label class="ds-field"><span>Pfad der Testdatenbank</span><input type="text" class="ds-mono" list="ds-testdb-targets" data-ds-field="testdata-target" value="'+esc(config.target)+'" placeholder="z. B. data/app.sqlite"'+locked+'>'
        +'<datalist id="ds-testdb-targets">'+targets.map(function(item){return '<option value="'+esc(item)+'">';}).join('')+'</datalist></label>')
    +'</div>'
    +(config.engine==='command'&&!String(config.command||'').trim()
      ?'<p class="ds-error" role="status">'+icon('error')+'Import-Befehl fehlt. Befehl eintragen oder für eine SQLite-Datei das Ziel umstellen'
        +(config.target?' auf <code>'+esc(config.target)+'</code>.':'; anschließend den SQLite-Pfad eintragen.')
        +' Danach Testdaten erneut einspielen bzw. den Prüfserver neu starten.</p>'
        +'<div class="ds-schema-tools"><button type="button" class="btn btn-secondary" data-ds-action="testdata-use-sqlite"'+(busy||state.loading?' disabled':'')+'>'+icon('database')+'SQLite als Zieldatenbank verwenden</button></div>'
      :'');
  var add='<div class="ds-testdb-add">'
    +'<div class="ds-dropzone" data-ds-drop="testdata"><span class="ds-dropzone-head">'+icon('upload_file')+'<strong>Datei hochladen</strong></span>'
    +'<small>SQLite, SQL-Dump, JSON oder CSV (max. 50 MB) – hierher ziehen oder auswählen</small>'
    +'<span class="ds-dropzone-row"><label class="btn btn-secondary ds-file-btn">'+icon('folder_open')+'Datei wählen<input type="file" data-ds-file="testdata" accept=".sqlite,.sqlite3,.db,.db3,.sql,.json,.csv" hidden'+locked+'></label>'
    +'<select data-ds-field="testdata-mode" title="Für SQLite-Dateien, SQL-Dumps und JSON"'+locked+'><option value="replace"'+(state.mode==='replace'?' selected':'')+'>Als vollständige Datenbank</option><option value="merge"'+(state.mode==='merge'?' selected':'')+'>Nur ergänzen</option></select></span>'
    +'<small>'+(state.mode==='replace'?'Ersetzt die ganze Testdatenbank (Seeds entfallen, Test-Logins werden ergänzt). Aus JSON entsteht eine vollständige Datenbank.':'Fügt Tabellen und Zeilen zur bestehenden Testdatenbank hinzu bzw. ersetzt gleiche Einträge.')+'</small></div>'
    +'<div class="ds-testdb-ai"><span class="ds-dropzone-head">'+icon('auto_awesome')+'<strong>Mit KI erzeugen</strong></span>'
    +'<textarea rows="2" data-ds-field="testdata-prompt" placeholder="z. B. 30 Projekte in allen Status mit je 10–40 Aufgaben, 8 Mitarbeiter, Sprints der letzten 3 Monate"'+locked+'>'+esc(state.prompt)+'</textarea>'
    +'<span class="ds-dropzone-row"><select data-ds-field="testdata-size" title="'+esc(TESTDATA_SIZES[state.size][1])+'"'+locked+'>'+Object.keys(TESTDATA_SIZES).map(function(key){return '<option value="'+key+'" title="'+esc(TESTDATA_SIZES[key][1])+'"'+(state.size===key?' selected':'')+'>Umfang: '+TESTDATA_SIZES[key][0]+'</option>';}).join('')+'</select>'
    +'<button type="button" class="btn btn-primary" data-ds-action="testdata-generate"'+locked+'>'+icon('auto_awesome')+'Generator erstellen</button></span>'
    +'<small>Schreibt ein Skript passend zu Schema und Code und erprobt es auf einer Kopie, bis es fehlerfrei läuft.</small></div>'
    +'</div>';
  var list=data.datasets.length?'<ol class="ds-testdb-list">'+data.datasets.map(function(item,index){
      var meta=TESTDATA_KINDS[item.kind]||['description',item.kind];
      var base=(item.kind==='sqlite'||item.kind==='sql')&&item.mode==='replace';
      return '<li style="--kind:'+LEGEND_COLORS[TESTDATA_KIND_COLORS[item.kind]||'muted']+'"><span class="ds-testdb-kind">'+icon(meta[0])+'<b>'+(base?'Basis':index+1)+'</b></span><span class="ds-testdb-main"><strong>'+esc(item.name)+'</strong>'
        +'<small><span class="ds-kind-tag">'+esc(meta[1])+'</span>'+(item.kind==='sqlite'||item.kind==='sql'?(item.mode==='replace'?'ersetzt die ganze Datenbank':'wird zusammengeführt'):'wird ergänzt')+(item.table?' → Tabelle '+esc(item.table):'')+' · '+formatBytes(item.size)+'</small>'
        +(item.description?'<small>'+esc(item.description)+'</small>':'')
        +conversionHtml(item.report)
        +(state.view[item.id]!==undefined?'<pre class="ds-raw ds-testdb-view">'+esc(clip(state.view[item.id],40000))+'</pre>':'')+'</span>'
        +'<span class="ds-testdb-actions">'+(item.kind==='json'?'<button type="button" class="ds-icon-btn" data-ds-action="testdata-convert" data-id="'+esc(item.id)+'" title="Als vollständige Datenbank erstellen" aria-label="Als vollständige Datenbank erstellen"'+locked+'>'+icon('database')+'</button>':'')
        +'<a class="ds-icon-btn" href="/api/dev/testdata/download?sessionId='+encodeURIComponent(session.id)+'&amp;id='+encodeURIComponent(item.id)+'" download title="Herunterladen" aria-label="Herunterladen">'+icon('download')+'</a>'
        +(item.kind!=='sqlite'?'<button type="button" class="ds-icon-btn" data-ds-action="testdata-view" data-id="'+esc(item.id)+'" title="Inhalt anzeigen" aria-label="Inhalt anzeigen">'+icon(state.view[item.id]!==undefined?'visibility_off':'visibility')+'</button>':'')
        +'<button type="button" class="ds-icon-btn" data-ds-action="testdata-remove" data-id="'+esc(item.id)+'" title="Entfernen" aria-label="Entfernen"'+locked+'>'+icon('delete')+'</button></span></li>';
    }).join('')+'</ol>':'<p class="ds-empty-note">'+icon('info')+'Noch keine Testdaten – oben eine Datei hochladen oder einen Generator erstellen.</p>';
  var objects=(schema.tables||[]).map(function(table){return {type:'table',name:table.name};})
    .concat((schema.views||[]).map(function(name){return {type:'view',name:name};}));
  var selected=state.selectedObjects||[],serverActive=rt.state&&rt.state!=='stopped';
  var deleteLocked=locked||serverActive||config.engine==='command';
  var deleteBlockers=[];
  if(running)deleteBlockers.push('Der laufende Vorgang muss zuerst beendet werden.');
  else if(state.busy)deleteBlockers.push('Bitte warten, bis der Testdatenbank-Vorgang abgeschlossen ist.');
  if(serverActive)deleteBlockers.push('Prüfserver zuerst stoppen.');
  if(config.engine==='command')deleteBlockers.push('Zum Löschen der angezeigten SQLite-Datei „'+config.target+'“ SQLite als Zieldatenbank auswählen. Dies ändert das Ziel künftiger Importe.');
  function selectedObject(type,name){return selected.some(function(item){return item.type===type&&item.name===name;});}
  function objectChoice(type,name){return '<input type="checkbox" id="ds-object-'+type+'-'+esc(encodeURIComponent(name))+'" data-ds-field="testdata-object" data-object-type="'+type+'" data-object-name="'+esc(name)+'"'
    +(selectedObject(type,name)?' checked':'')+(state.deleting?' disabled':'')+' aria-label="'+esc((type==='view'?'View ':'Tabelle ')+name+' auswählen')+'">';}
  var content=schema.exists&&objects.length?'<details class="ds-acc-more" data-ds-keep="testdb-schema"><summary>'+icon('expand_more')+'Tabellen und Views anzeigen</summary>'
    +'<div class="ds-schema-tools"><label>'+ '<input type="checkbox" data-ds-field="testdata-objects-all"'
    +(selected.length===objects.length?' checked':'')+(state.deleting?' disabled':'')+'> Alle auswählen</label>'
    +'<button type="button" class="btn btn-secondary ds-schema-delete" data-ds-action="testdata-delete-objects"'+(deleteLocked||!selected.length?' disabled':'')+'>'+icon('delete')+'Auswahl löschen ('+selected.length+')</button></div>'
    +(deleteBlockers.length?'<p class="ds-schema-warning" role="status">'+esc(deleteBlockers.join(' '))+'</p>':'')
    +(serverActive||config.engine==='command'?'<div class="ds-schema-tools">'
    +(serverActive?'<button type="button" class="btn btn-secondary" data-ds-action="runtime-stop"'+(busy?' disabled':'')+'>'+icon('stop')+'Prüfserver stoppen</button>':'')
    +(config.engine==='command'?'<button type="button" class="btn btn-secondary" data-ds-action="testdata-use-sqlite"'+(busy||state.loading?' disabled':'')+' title="Künftige Importe auf die angezeigte SQLite-Datei umstellen">'+icon('database')+'SQLite als Zieldatenbank verwenden</button>':'')
    +'</div>':'')
    +'<p class="ds-schema-warning">Tabellen werden mit Inhalt, Indizes und Triggern gelöscht. Importe und Vorbereitung bleiben erhalten und können Daten erneut anlegen.</p>'
    +'<ul class="ds-schema-list">'+schema.tables.map(function(table){
      return '<li><label class="ds-schema-choice">'+objectChoice('table',table.name)+'<span><code>'+esc(table.name)+'</code><b>'+table.rows.toLocaleString('de-DE')+(table.rows===1?' Zeile':' Zeilen')+'</b></span></label><small>'+esc(table.columns.map(function(column){return column.name+(column.pk?' (PK)':'');}).join(', '))
        +(table.foreignKeys.length?' · FK: '+table.foreignKeys.map(function(key){return key.column+'→'+key.table;}).join(', '):'')+'</small></li>';
    }).join('')+(schema.views||[]).map(function(name){return '<li><label class="ds-schema-choice">'+objectChoice('view',name)+'<span><code>'+esc(name)+'</code><b>View</b></span></label></li>';}).join('')+'</ul></details>'
    :'<p class="ds-empty-note">'+icon('info')+(schema.exists?'Keine Tabellen oder Views vorhanden.':'Die Testdatenbank existiert noch nicht – sie entsteht beim ersten Start bzw. Einspielen.')+'</p>';
  return '<section class="ds-card ds-testdb"><h4>'+icon('database')+'Testdatenbank <span class="ds-round-state is-'+chip[0]+'">'+esc(chip[1])+'</span></h4>'
    +'<p class="ds-card-lead">Die Daten, mit denen der Prüfserver läuft. Wird nie committet.</p>'
    +'<div class="ds-card-toolbar"><button type="button" class="btn btn-primary" data-ds-action="testdata-import"'+(locked||!data.datasets.length?' disabled':'')+' title="Alle Testdaten jetzt in die Prüfinstanz einspielen (startet den Prüfserver neu)">'+icon('upload')+'Jetzt einspielen</button>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="testdata-refresh"'+(state.loading?' disabled':'')+' title="Verbindung, Tabellen und Zeilen neu lesen">'+icon('refresh')+'Aktualisieren</button>'
    +(schema.exists?'<a class="btn btn-secondary" href="/api/dev/testdata/export?sessionId='+encodeURIComponent(session.id)+'" download title="Aktuellen Stand der Testdatenbank als SQLite-Datei herunterladen">'+icon('download')+'Exportieren</a>':'')+'</div>'
    +(state.error?'<p class="ds-error">'+icon('error')+esc(state.error)+'</p>':'')
    +(state.busy?'<p class="ds-kp-state">'+icon('progress_activity','ds-spin')+esc(state.busy)+'</p>':'')
    +connectionHtml(session,data)
    +sectionHtml('cyan','storage','Zieldatenbank','welche Datenbank der Prüfserver nutzt und wohin eingespielt wird',target)
    +sectionHtml('blue','add_circle','Testdaten hinzufügen','Datei hochladen oder von der KI erzeugen lassen',add)
    +sectionHtml('yellow','format_list_numbered','Einspielreihenfolge',data.datasets.length?data.datasets.length+' Datensätze – bei jedem Start in dieser Reihenfolge':'wird bei jedem Start der Prüfinstanz angewendet',
      list+completenessHtml(rt.testdata)+counts)
    +sectionHtml('green','table_chart','Aktueller Inhalt',schema.exists?schema.tables.length+' Tabellen · '+rows.toLocaleString('de-DE')+' Zeilen · '+formatBytes(schema.size||0)+(schema.checkedAt?' · Stand '+esc(formatTime(schema.checkedAt)):''):'noch keine Datenbank',content)
    +'</section>';
}

// Test logins and data for prompts, so tests and scenarios can sign in like a user.
function accessText(session){
  var te=session.verification&&session.verification.testEnv;
  if(!te||!te.accounts.length&&!te.testData)return '';
  return '\n## Testzugänge und Testdaten der Prüfinstanz\n'
    +te.accounts.map(function(item){return '- '+item.role+': Benutzer „'+item.username+'“, Passwort „'+item.password+'“'+(item.loginPath?', Login unter '+item.loginPath:'')+(item.note?' ('+item.note+')':'');}).join('\n')
    +(te.testData?'\n'+te.testData:'')
    +(te.accounts.length?'\nBraucht eine Funktion eine Anmeldung, melde dich zuerst mit einem passenden Testzugang an (im Browser-Szenario per fill/click auf dem Login-Formular, in HTTP-Tests über den Login-Endpunkt).':'');
}

var BROWSER_RULES='- browser.name: kurzer deutscher Name dessen, was geprüft wird (z. B. „Dunkelmodus umschalten“) – keine Rolle wie „QA-Ingenieur“. Jeder Schritt erhält eine "description": ein kurzer deutscher Satz, was der Schritt tut oder prüft.\n- browser: 3 bis 12 Schritte. Beginne mit goto auf die Seite, auf der die Änderung sichtbar ist (relativer Pfad). Bediene genau die umgesetzte Funktion (click, fill, press, select, check) und prüfe danach ihr Ergebnis mit expectText, expectVisible, expectHidden oder expectUrl – mindestens eine Prüfung je sichtbarer Änderung. Schritt-Felder: action, selector, value, text, path, key, ms, description. Aktionen: goto, click, fill, press, select, check, waitFor, expectText, expectVisible, expectHidden, expectUrl, wait. Selektoren in Playwright-Syntax (CSS, text=…, role=button[name="…"]) und nur mit IDs, Klassen und Texten, die im gezeigten Code vorkommen.';

function buildBrowserScenarioPrompt(session,codeText){
  return [
    'Du bist QA-Ingenieur. Die folgende Entwicklung verändert die Oberfläche einer Webanwendung. Erstelle ein Browser-Szenario, das die umgesetzte Funktion wie ein Nutzer bedient und ihr sichtbares Ergebnis prüft.',
    '','## Auftrag',session.request,'','## Umsetzung',implementationDetails(session,Math.floor((Number(session.settings.contextChars)||60000)*0.2)),
    '','## Dateibaum (Auszug)',treeForPrompt(session.analysis.tree||[],2000),
    '','## Geänderter Code',codeText||'Nicht verfügbar.',
    accessText(session),
    '','Antworte ausschließlich mit genau einem JSON-Objekt: {"name":"<was geprüft wird>","steps":[{"action":"goto","path":"/","description":"<was der Schritt tut>"}]}',
    BROWSER_RULES
  ].filter(function(line){return line!=='';}).join('\n');
}

var WHOLE_PROJECT_RULE='- Starte immer das gesamte Projekt (Backend/API, Oberfläche und alle Dienste, die es im Betrieb braucht) aus dem Wurzelverzeichnis – so, wie es im Betrieb läuft. Nie nur statische Dateien (python3 -m http.server, serve) oder ein Teilpaket (cd unterordner, --prefix, --workspace), wenn das Projekt einen eigenen Server hat. Liest der Server Port oder Host aus eigenen Variablen, setze sie im Startbefehl (z. B. "APP_PORT=$PORT APP_HOST=127.0.0.1 python3 server.py").';

function fullStartHint(session){
  var full=fullProjectStart(session);
  if(!full||STATIC_SERVER_RE.test(full.startCommand))return '';
  var entries=(session.verification&&session.verification.projectFacts&&session.verification.projectFacts.entries||[]).map(function(entry){return entry.path;});
  return '\n## Erkannter Start des gesamten Projekts\n'+(full.installCommand?'Installation: '+full.installCommand+'\n':'')+'Start: '+full.startCommand
    +(entries.length?'\nServer-Einstiegspunkte: '+entries.join(', '):'');
}

function buildRuntimeRepairPrompt(session,error,manifestText){
  var v=session.verification;
  return [
    'Der isolierte Prüfserver einer Anwendung startet nicht. Korrigiere Installation, Startbefehl und Bereit-Pfad.',
    'Der Server muss auf 127.0.0.1 und dem Port aus der Umgebungsvariable $PORT lauschen; er läuft ohne Secrets in der Arbeitskopie.',
    WHOLE_PROJECT_RULE,
    '','## Bisherige Konfiguration','Installation: '+(v.runtime.installCommand||'keine'),'Start: '+v.runtime.startCommand,'Bereit-Pfad: '+v.runtime.readyPath,
    '','## Fehler',clip(error.message||String(error),1500),
    '','## Server-Log (letzte Zeilen)',clip((v.runtimeLogs||[]).slice(-40).map(function(entry){return entry.text;}).join('\n'),4000)||'Keine Ausgabe.',
    fullStartHint(session),
    '','## Dateibaum (Auszug)',treeForPrompt(session.analysis.tree||[],3000),
    manifestText?'\n## Projekt- und Startdateien\n'+manifestText:'',
    '','Antworte ausschließlich mit genau einem JSON-Objekt: {"installCommand":"","startCommand":"","readyPath":"/","reason":""}',
    'Gibt es keine sinnvolle Korrektur, antworte mit leerem startCommand.'
  ].filter(function(line){return line!=='';}).join('\n');
}

var MAX_SETUP_REPAIRS=2;

function setupFailed(session){
  var rt=session.verification.runtimeState;
  return !!(rt&&rt.setupState==='failed');
}

// A failed preparation goes back to the AI with its output (up to MAX_SETUP_REPAIRS times). If it still fails, the
// instance starts without test data, so the live check stays possible; the step "Testdaten & Zugänge" shows why.
async function startRuntimeWithRepair(session,manifestText){
  var v=session.verification;
  for(var attempt=0;;attempt++){
    var state;
    try{state=await startRuntimeWithStartRepair(session,manifestText);}
    catch(error){
      if(isAbort(error)||!setupFailed(session))throw error;
      if(attempt<MAX_SETUP_REPAIRS&&await repairTestEnv(session,error)){
        log(session,'info','Testumgebung','Korrigierte Vorbereitung wird ausgeführt (Versuch '+(attempt+2)+').');
        continue;
      }
      if(v.testEnv.skipped)throw error;
      v.testEnv.skipped={error:clip(error.message,600),at:nowIso()};
      log(session,'error','Testumgebung','Testdaten und Zugänge konnten nicht angelegt werden – der Prüfserver startet ohne Vorbereitung. Unter „Testzugänge & Vorbereitung“ korrigieren und „Neu anlegen“ wählen.',setupLogTail(session,80));
      scheduleSave(session);
      continue;
    }
    if(v.testEnv.skipped)return state;
    var logins=await verifyAccounts(session);
    if(!logins.checked||logins.ok)return state;
    if(attempt<MAX_SETUP_REPAIRS&&await repairTestEnv(session,new Error(logins.message),logins.details)){
      v.testEnv.resetNext=true;
      log(session,'info','Testumgebung','Korrigierte Vorbereitung wird ausgeführt, danach werden die Zugänge erneut geprüft (Versuch '+(attempt+2)+').');
      continue;
    }
    log(session,'error','Testumgebung','Test-Logins funktionieren nicht – der Prüfserver läuft, Anmeldungen schlagen aber fehl. Unter „Testzugänge & Vorbereitung“ korrigieren und „Neu anlegen“ wählen.',logins.details);
    return state;
  }
}

// One repair attempt: the AI sees the failing configuration and server log and proposes a corrected start; without a
// usable AI answer the start derived from the repository files is tried instead.
async function startRuntimeWithStartRepair(session,manifestText){
  var v=session.verification;
  try{return await startRuntime(session);}
  catch(error){
    if(isAbort(error)||setupFailed(session))throw error;
    var before=JSON.stringify(v.runtime),repaired=null;
    log(session,'warn','Prüfserver','Start fehlgeschlagen – die Startkonfiguration wird korrigiert: '+clip(error.message,300));
    try{
      var answer=await aiJson(session,'Prüfserver-Korrektur',buildRuntimeRepairPrompt(session,error,manifestText),{maxTokens:1500});
      repaired=normalizeTestPlan({runtime:answer.data}).runtime;
    }catch(aiError){
      if(isAbort(aiError))throw aiError;
      log(session,'warn','Prüfserver','KI-Korrektur nicht verfügbar ('+clip(aiError.message,200)+') – nutze den aus dem Dateibaum abgeleiteten Start.');
    }
    if(!(repaired&&repaired.startCommand&&adoptRuntime(session,repaired,'Korrigierter Start'))||JSON.stringify(v.runtime)===before){
      var guessed=guessRuntime(session);
      if(!guessed||!adoptRuntime(session,guessed,'Abgeleiteter Start')||JSON.stringify(v.runtime)===before)throw error;
    }
    return await startRuntime(session);
  }
}

function changedFiles(session){
  var files=[];
  session.plan.steps.forEach(function(step){
    (step.diff?step.diff.files.map(function(file){return file.path;}):step.files).forEach(function(path){if(files.indexOf(path)===-1)files.push(path);});
  });
  (session.verification&&session.verification.rounds||[]).forEach(function(round){
    (round.fixFiles||[]).forEach(function(path){if(files.indexOf(path)===-1)files.push(path);});
  });
  return files.slice(0,20);
}

async function readFilesBlock(session,paths,budget){
  if(!paths.length)return '';
  var data=await api('POST','/api/dev/files',{sessionId:session.id,paths:paths,maxChars:Math.max(2000,Math.floor(budget/paths.length))});
  return filesBlock((data.files||[]).filter(function(file){return file.exists;}));
}

function previousRoundsSummary(session){
  var rounds=session.verification.rounds.slice(0,-1);
  if(!rounds.length)return '';
  return rounds.slice(-3).map(function(round){
    var failed=(round.tests||[]).filter(function(test){return test.result&&!test.passed;}).map(function(test){return test.name;});
    var fixed=(round.findings||[]).filter(function(finding){return finding.applied;}).map(function(finding){return finding.title;});
    return 'Runde '+round.n+': '+(failed.length?'fehlgeschlagen: '+failed.join('; '):'alle Tests bestanden')+(fixed.length?' | korrigiert: '+fixed.join('; '):'');
  }).join('\n');
}

function buildTestPlanPrompt(session,codeText,manifestText){
  var v=session.verification;
  return [
    'Du bist ein erfahrener QA-Ingenieur. Erstelle einen Prüfplan für die soeben umgesetzte Entwicklung.',
    'Die Anwendung läuft isoliert auf einem lokalen Testserver; verwende ausschließlich relative Pfade (z. B. /api/items).',
    '','## Auftrag',session.request,'','## Umgesetzte Schritte',implementationSummary(session),
    '','## Was die Umsetzung geändert hat',implementationDetails(session,Math.floor((Number(session.settings.contextChars)||60000)*0.15)),
    v.focus.trim()?'\n## Prüfauftrag des Nutzers (besonders prüfen)\n'+v.focus.trim():'',
    previousRoundsSummary(session)?'\n## Bisherige Prüfrunden\n'+previousRoundsSummary(session):'',
    v.runtime.startCommand?'\n## Konfigurierter Start\nInstallation: '+(v.runtime.installCommand||'keine')+'\nStart: '+v.runtime.startCommand+'\nBereit-Pfad: '+v.runtime.readyPath:'',
    fullStartHint(session),
    '','## Dateibaum (Auszug)',treeForPrompt(session.analysis.tree||[],3000),
    manifestText?'\n## Projekt- und Startdateien\n'+manifestText:'',
    '','## Geänderter Code',codeText||'Nicht verfügbar.',
    accessText(session),
    '','## Aufgabe','Antworte ausschließlich mit genau einem JSON-Objekt:',
    '{"runtime":{"installCommand":"","startCommand":"","readyPath":"/"},"apiTests":[{"name":"","method":"GET","path":"","headers":{},"body":null,"expect":{"status":200,"bodyContains":[],"bodyNotContains":[],"json":{}}}],"browser":{"name":"<was geprüft wird>","steps":[{"action":"goto","path":"/","description":"<was der Schritt tut>"}]}}',
    'Felder: expect.status = erwarteter HTTP-Status (Zahl oder Liste); bodyContains/bodyNotContains = Textstücke, die in der Antwort (nicht) vorkommen müssen; json = Objekt aus Pfad in der JSON-Antwort (z. B. result oder data.items[0].id) und erwartetem Wert. Fülle alle Werte passend zum Projekt; nichts aus diesem Muster wörtlich übernehmen.',
    'Regeln:',
    '- 3 bis 8 apiTests für die neuen und geänderten Funktionen aus den Diffs inklusive Fehlerfällen (ungültige Eingaben, fehlende Felder); nur Pfade, die im Code existieren. Erwartungen nur so streng, wie der Code es festlegt.',
    '- Hat die Anwendung keine API, prüfe die ausgelieferten Seiten per GET. Nur wenn das Projekt keinen eigenen Server hat (reine statische Seiten), startest du es mit "python3 -m http.server $PORT --bind 127.0.0.1".',
    BROWSER_RULES,
    touchesUi(session)?'- Die Umsetzung ändert die Oberfläche: "browser" ist Pflicht und muss die umgesetzte Funktion im Browser verifizieren.':'- Ohne Oberfläche: "browser": null.',
    '- runtime: Startbefehl, der den Server auf 127.0.0.1 und dem Port aus $PORT startet; readyPath = Pfad, der nach dem Start mit HTTP 2xx/3xx antwortet.',
    WHOLE_PROJECT_RULE,
    '- installCommand: "npm ci" nur, wenn package-lock.json im Dateibaum steht, sonst "npm install"; leer lassen, wenn es keine Abhängigkeiten gibt (z. B. package.json ohne dependencies oder reines Python ohne requirements.txt).',
    '- Übernimm einen bereits konfigurierten Start, außer er ist offensichtlich falsch.'
  ].filter(function(line){return line!=='';}).join('\n');
}

// Results of the automatic checks of a round (failed API tests, browser run, server log) for AI evaluation.
function roundResultsText(session,round){
  var failed=(round.tests||[]).filter(function(test){return test.result&&!test.passed;});
  var passed=(round.tests||[]).filter(function(test){return test.passed;}).length;
  var browser=round.browser&&round.browser.result;
  var browserText='';
  if(browser){
    browserText=(browser.steps||[]).map(function(step,index){
      return (index+1)+'. '+step.action+' '+step.target+' → '+step.status+(step.error?' ('+step.error+')':'');
    }).join('\n')
      +((browser.pageErrors||[]).length?'\nJavaScript-Fehler:\n- '+browser.pageErrors.slice(0,10).join('\n- '):'')
      +((browser.console||[]).length?'\nKonsole:\n- '+browser.console.slice(0,15).map(function(item){return item.type+': '+item.text;}).join('\n- '):'')
      +((browser.network||[]).length?'\nFehlgeschlagene Anfragen:\n- '+browser.network.slice(0,15).map(function(item){return item.method+' '+item.url+' → '+(item.status||item.error);}).join('\n- '):'');
  }
  var logs=(session.verification.runtimeLogs||[]).slice(-40).map(function(entry){return entry.text;}).join('\n');
  return [
    '## Funktionstests: '+passed+' bestanden, '+failed.length+' fehlgeschlagen',
    failed.map(function(test){
      return '### '+test.name+'\n'+test.method+' '+test.path+(test.body!==null&&test.body!==undefined?'\nBody: '+clip(typeof test.body==='string'?test.body:JSON.stringify(test.body),600):'')
        +'\nErwartet: '+JSON.stringify(test.expect)+'\nErhalten: HTTP '+(test.result.status||'–')+(test.result.error?' '+test.result.error:'')
        +'\nAntwort (Auszug): '+clip(test.result.body||'',800)+'\nAbweichungen: '+test.failures.join('; ');
    }).join('\n\n')||'Keine fehlgeschlagenen Tests.',
    browserText?'\n## Browser-Prüfung\n'+browserText:'',
    logs?'\n## Server-Log (letzte Zeilen)\n'+clip(logs,4000):''
  ].filter(function(line){return line!=='';}).join('\n');
}

function buildAnalysisFindingsPrompt(session,round,codeText){
  return [
    'Du bist Senior-Entwickler und QA. Werte die Prüfergebnisse einer gerade umgesetzten Entwicklung aus und finde Fehler in der Implementierung.',
    '','## Auftrag',session.request,'','## Umgesetzte Schritte',implementationSummary(session),
    '',roundResultsText(session,round),
    '','## Aktueller Code',codeText||'Nicht verfügbar.',
    '','## Ausgabeformat (strikt)',
    'ZUSAMMENFASSUNG: <ein bis zwei Sätze>',
    'Für jeden Befund:',
    'BEFUND: <kurzer Titel>','SCHWERE: hoch|mittel|niedrig','BESCHREIBUNG: <was ist falsch und warum>','BELEG: <welcher Test, Schritt oder Logeintrag es zeigt>',
    'KORREKTUR:','DATEI: pfad/zur/datei.ext','<<<<<<< SEARCH','<exakt vorhandene Zeilen>','=======','<korrigierte Zeilen>','>>>>>>> REPLACE','ENDE',
    'Regeln:',
    '- Höchstens 5 Befunde; fasse gleichartige Testfehler in einem Befund zusammen. Schreibe knapp, ohne Wiederholungen.',
    '- Nur echte Fehler der Anwendung. Ist ein Test selbst falsch (unpassende Erwartung), gib SCHWERE: niedrig, BESCHREIBUNG mit „Test fehlerhaft“ und keine KORREKTUR.',
    '- SEARCH muss exakt aus dem gezeigten Code stammen und genau einmal vorkommen; Zeilennummern gehören nicht zum Code.',
    '- Wenn es keine Fehler gibt, antworte nur: KEINE BEFUNDE'
  ].filter(function(line){return line!=='';}).join('\n');
}

/* ---------- active verification and corrections by GitHub Copilot ---------- */

// Findings without a correction block can be fixed by Copilot itself; others need their edit blocks.
function findingFixable(session,finding){return !!(finding.edits.length||usesCopilot(session));}

function buildCopilotVerifyPrompt(session,round,runtime){
  var v=session.verification,url='http://127.0.0.1:'+runtime.port,browser=!!(capabilities&&capabilities.copilotBrowser);
  return [
    'Du bist QA-Ingenieur und prüfst aktiv die soeben umgesetzte Entwicklung im Repository '+session.repo.owner+'/'+session.repo.repo
      +' (aktuelles Verzeichnis = Arbeitskopie, Branch '+session.settings.workBranch+').',
    '','## Auftrag',clip(session.request,1500),'','## Umgesetzte Schritte',implementationSummary(session),
    '','## Geänderte Dateien',changedFiles(session).join(', ')||'–',
    '','## Laufende Anwendung','Das gesamte Projekt läuft isoliert unter '+url+' (Start: '+v.runtime.startCommand+'; bereit unter '+(v.runtime.readyPath||'/')
      +'). Nutze diesen Server für HTTP- und Browser-Prüfungen; starte oder beende ihn nicht.',
    accessText(session),
    v.focus.trim()?'\n## Prüfauftrag des Nutzers (besonders prüfen)\n'+v.focus.trim():'',
    previousRoundsSummary(session)?'\n## Bisherige Prüfrunden\n'+previousRoundsSummary(session):'',
    '','## Ergebnisse der automatischen Prüfung',roundResultsText(session,round),
    '','## Vorgehen',
    '- Prüfe die umgesetzten Funktionen aktiv und gründlich: lies den geänderten Code, führe vorhandene Tests, Build und Linter aus und rufe Endpunkte mit curl gegen '+url+' auf (auch Fehlerfälle).',
    browser?'- Prüfe die Oberfläche mit browser_check ('+url+'/…) inklusive Interaktionen; für einzelne Komponenten kannst du temporäre Vorschauseiten im Scratch-Verzeichnis bauen und öffnen.':'',
    '- Untersuche Auffälligkeiten der automatischen Prüfung und unterscheide echte Fehler von fehlerhaften Tests.',
    '- Ändere keine Dateien der Arbeitskopie – Korrekturen folgen nach Freigabe durch den Nutzer. Temporäres nur im Scratch-Verzeichnis; beende selbst gestartete Prozesse.',
    '- Schreibe vor jedem Prüfschritt 1–2 kurze Sätze, was du prüfst und warum – der Nutzer verfolgt die Prüfung live.',
    '','## Abschlussbericht (strikt, als letzte Nachricht)',
    'ZUSAMMENFASSUNG: <ein bis zwei Sätze: was geprüft wurde und das Ergebnis>',
    'Für jeden Befund:','BEFUND: <kurzer Titel>','SCHWERE: hoch|mittel|niedrig','BESCHREIBUNG: <was ist falsch, wo im Code und wie es zu beheben ist>',
    'BELEG: <Befehl mit Ausgabe, Anfrage oder Beobachtung im Browser>','ENDE',
    '- Höchstens 6 Befunde, nur echte Fehler oder klare Abweichungen vom Auftrag. Gibt es keine, schreibe nach der Zusammenfassung: KEINE BEFUNDE'
  ].filter(function(line){return line!=='';}).join('\n');
}

// Copilot checks the running project actively (commands, HTTP, browser) without changing the working copy and
// reports findings; returns null when no usable report came back.
async function copilotVerifyRound(session,round,runtime){
  var label='Prüfung · Runde '+round.n,lastTouch=Date.now(),job=null;
  setVerifyPhase(session,round,'agent','active','Copilot prüft aktiv …');
  var before=await api('POST','/api/dev/diff',{sessionId:session.id});
  try{
    var dbContext=await testDbContext(session,false);
    job=await runCopilotTurn(session,null,label,buildCopilotVerifyPrompt(session,round,runtime)+dbContext,false,{mode:'verify',role:'verify',feedId:'verify-'+round.id,
      onPoll:async function(snapshot,tools){
        setVerifyPhase(session,round,'agent','active','Copilot prüft · '+tools+' Aktionen'+(snapshot.intent?' · '+snapshot.intent:''));
        // Requests of the agent go straight to the server port; polling keeps the isolated server from idling out.
        if(Date.now()-lastTouch>60000){lastTouch=Date.now();await pollRuntime(session).catch(function(error){if(isAbort(error))throw error;});}
      }});
  }finally{
    api('POST','/api/dev/copilot/close',{sessionId:session.id}).catch(function(){});
  }
  var after=await api('POST','/api/dev/diff',{sessionId:session.id});
  if(!(before.files||[]).length&&(after.files||[]).length){
    await api('POST','/api/dev/revert',{sessionId:session.id});
    log(session,'warn',label,'Befehle der Prüfung haben Dateien der Arbeitskopie verändert ('+after.files.map(function(file){return file.path;}).join(', ')+') – zurückgesetzt.');
  }
  if(job.status==='error'){setVerifyPhase(session,round,'agent','error',job.error);log(session,'error',label,'Copilot: '+job.error);return null;}
  var parsed=parseFindings(job.lastMessage||'');
  if(!parsed.findings.length&&!parsed.none&&!parsed.summary){
    setVerifyPhase(session,round,'agent','error','Kein Prüfbericht');
    log(session,'warn',label,'Copilot hat keinen Prüfbericht im vereinbarten Format geliefert.',job.lastMessage||'');
    return null;
  }
  parsed.findings.forEach(function(finding){finding.agent=true;});
  setVerifyPhase(session,round,'agent','done',parsed.findings.length?parsed.findings.length+' Befund(e)':'Keine Befunde');
  return parsed;
}

function buildCopilotFixPrompt(session,round,findings){
  var shell=agentShell(session);
  return [
    'Behebe in der Arbeitskopie die folgenden Befunde aus Prüfrunde '+round.n+' der Entwicklung „'+(session.plan&&session.plan.title||session.title)+'“. Der Nutzer hat sie zur Korrektur freigegeben.',
    '','## Auftrag der Entwicklung',clip(session.request,1200),
    '','## Befunde',findings.map(function(finding,index){
      return '### '+(index+1)+'. '+finding.title+' (Schwere: '+finding.severity+')'+(finding.description?'\n'+finding.description:'')+(finding.evidence?'\nBeleg: '+finding.evidence:'');
    }).join('\n\n'),
    '','## Regeln',
    '- Behebe genau diese Befunde mit vollständigem, lauffähigem Code im Stil des Projekts; keine unbeteiligten Änderungen.',
    '- Keine Git-Befehle: Commit und Push übernimmt das Dashboard. Geheimnis-Dateien (.env, Schlüssel) weder lesen noch ändern.',
    '- Schreibe vor jedem Arbeitsschritt 1–2 kurze Sätze, was du vorhast und warum.',
    shell?'- Prüfe die Korrektur aktiv (Tests, Build, Anfragen an die laufende Anwendung'+(capabilities&&capabilities.copilotBrowser?', browser_check':'')+'), bevor du fertig bist.':'',
    '- Beende mit "ZUSAMMENFASSUNG: <ein Satz>".'
  ].filter(function(line){return line!=='';}).join('\n');
}

// Copilot fixes approved findings in the working copy; the dashboard validates syntax and sends follow-ups on errors.
async function fixFindingsWithCopilot(session,round,findings){
  var label='Korrektur · Runde '+round.n,maxRepair=Math.max(0,Number(session.settings.maxRepairAttempts)||0),attempt=0,followUp=false;
  var prompt=buildCopilotFixPrompt(session,round,findings);
  try{
    for(;;){
      checkAbort(session);
      var job=await runCopilotTurn(session,null,label+(attempt?' · Nachbesserung '+attempt:''),prompt,followUp,{feedId:'fix-'+round.id,role:'fix'});
      followUp=true;
      if(job.status==='error'){
        if(attempt>=maxRepair)throw new Error('Copilot: '+job.error);
        attempt++;
        prompt='Dein letzter Lauf wurde mit einem Fehler beendet ('+job.error+'). Setze die Korrektur fort.';
        continue;
      }
      var syntax=await api('POST','/api/dev/syntax',{sessionId:session.id});
      var diff=await api('POST','/api/dev/diff',{sessionId:session.id});
      if(!(diff.files||[]).length)throw new Error('Copilot hat keine Änderungen vorgenommen'+(job.lastMessage?': '+clip(job.lastMessage,300):'.'));
      if((syntax.syntax||[]).length){
        syntax.syntax.forEach(function(item){log(session,'error',label,'Syntaxfehler in '+item.path+(item.line?':'+item.line:'')+' – '+item.message,item.excerpt);});
        if(attempt>=maxRepair)throw new Error('Syntaxfehler nach der Korrektur: '+syntax.syntax.map(function(item){return item.path+(item.line?':'+item.line:'');}).join(', '));
        attempt++;
        prompt='Nach deinen Änderungen enthält der Code Syntaxfehler:\n'+syntaxProblemText(syntax.syntax)+'\nBehebe sie.';
        continue;
      }
      log(session,'git',label,'Änderungen von Copilot: +'+(diff.added||0)+' / −'+(diff.removed||0)+' Zeilen in '+diff.files.length+' Dateien ('+diff.files.map(function(file){return file.path;}).join(', ')+').',diff.patch);
      return diff.files.map(function(file){return file.path;});
    }
  }finally{
    api('POST','/api/dev/copilot/close',{sessionId:session.id}).catch(function(){});
  }
}

function setVerifyPhase(session,round,id,status,detail){
  var phase=round.phases.find(function(item){return item.id===id;});
  if(!phase)return;
  if(status==='active')phase.startedAt=Date.now();
  if(status!=='active'&&status!=='pending')phase.finishedAt=Date.now();
  phase.status=status;
  if(detail!==undefined)phase.detail=detail;
  updateProgress(session);
  render();
}

function sleep(ms){return new Promise(function(resolve){setTimeout(resolve,ms);});}

function runtimeStateOf(state){
  return {state:state.state,phase:state.phase||state.state,port:state.port,error:state.error||'',exitCode:state.exitCode,
    setupState:state.setupState||'',setupMs:state.setupMs===undefined?null:state.setupMs,envFile:state.envFile||'',
    testdata:state.testdata||null,testdataSets:state.testdataSets||0,db:state.db||null,
    readyStatus:state.readyStatus===undefined?null:state.readyStatus,readyMs:state.readyMs===undefined?null:state.readyMs,readyPath:state.readyPath||''};
}

// Appends new server output; `quiet` skips copying it into the protocol (used by background refreshes).
function takeRuntimeSnapshot(session,state,quiet){
  var v=session.verification;
  // A restarted dashboard server numbers the log from zero again.
  if((state.logSeq||0)<(v.runtimeLogSeq||0))v.runtimeLogSeq=0;
  (state.logs||[]).forEach(function(entry){
    v.runtimeLogs.push({source:entry.source,text:entry.text});
    if(!quiet&&(entry.source==='system'||/error|exception|traceback|fehler/i.test(entry.text)))log(session,entry.source==='system'?'info':'warn','Prüfserver',entry.text);
  });
  if(v.runtimeLogs.length>300)v.runtimeLogs.splice(0,v.runtimeLogs.length-300);
  v.runtimeLogSeq=state.logSeq||v.runtimeLogSeq||0;
  var wasRunning=v.runtimeState&&v.runtimeState.state==='running'&&v.runtimeState.port===state.port;
  v.runtimeState=runtimeStateOf(state);
  // A fresh instance has just imported its test data: tables and rows shown and used in prompts must match it.
  if(state.state==='running'&&!wasRunning&&typeof document!=='undefined')loadTestData(session);
}

async function pollRuntime(session,until){
  var v=session.verification;
  for(;;){
    checkAbort(session);
    var state=await api('GET','/api/dev/runtime?sessionId='+encodeURIComponent(session.id)+'&since='+(v.runtimeLogSeq||0));
    takeRuntimeSnapshot(session,state);
    render();
    if(!until||until(state))return state;
    await sleep(800);
  }
}

// Reads the real server state outside of a running process (after reloads, crashes or a stop by another tab).
var runtimeRefreshing={};
async function refreshRuntime(session){
  if(runtimeRefreshing[session.id])return;
  runtimeRefreshing[session.id]=true;
  var v=ensureVerification(session);
  try{
    takeRuntimeSnapshot(session,await api('GET','/api/dev/runtime?sessionId='+encodeURIComponent(session.id)+'&since='+(v.runtimeLogSeq||0)),true);
  }catch(_err){}
  runtimeRefreshing[session.id]=false;
  render();
}

// The running server may only be reused when it runs the current code with the current start configuration.
function runtimeSignature(session,runtime){
  var commits=session.execution&&session.execution.commits||[];
  return JSON.stringify([runtime.installCommand||'',runtime.startCommand||'',runtime.readyPath||'/',runtime.setupCommand||'',runtime.env||'',
    runtime.setupScript||null,!!(session.verification&&session.verification.testEnv&&session.verification.testEnv.skipped),commits.length,commits.length?commits[commits.length-1].sha:'']);
}

// Reads start-relevant files (manifests and server entry points) and the facts used to start the whole project.
async function readProjectSetup(session){
  var tree=session.analysis&&session.analysis.tree||[];
  try{await loadProjectFacts(session);}
  catch(error){if(isAbort(error))throw error;log(session,'debug','Prüfserver','Startdateien nicht ausgewertet: '+error.message);}
  var manifests=MANIFEST_FILES.filter(function(name){return tree.indexOf(name)!==-1;}).concat(serverEntryCandidates(tree))
    .filter(function(path,index,list){return list.indexOf(path)===index;}).slice(0,8);
  return manifests.length?await readFilesBlock(session,manifests,10000):'';
}

async function ensureRuntime(session,manifestText){
  var v=ensureVerification(session);
  if(v.runtimeState&&v.runtimeState.state==='running'){
    if(v.testEnv.resetNext)log(session,'info','Prüfserver','Testdaten werden neu angelegt – der Prüfserver startet neu.');
    else if(v.runtimeSignature&&v.runtimeSignature===runtimeSignature(session,sanitizeRuntime(session,v.runtime).runtime)){
      var state=await pollRuntime(session);
      if(state.state==='running'){log(session,'info','Prüfserver','Läuft bereits mit dem aktuellen Stand auf 127.0.0.1:'+state.port+' – wird weiterverwendet.');return state;}
    }else log(session,'info','Prüfserver','Code oder Startkonfiguration haben sich seit dem Start geändert – der Prüfserver startet neu.');
  }
  return await startRuntimeWithRepair(session,manifestText);
}

async function startRuntime(session){
  var v=ensureVerification(session);
  var checked=sanitizeRuntime(session,v.runtime);
  if(JSON.stringify(checked.runtime)!==JSON.stringify(Object.assign({installCommand:'',startCommand:'',readyPath:'/',setupCommand:'',env:'',setupScript:null},v.runtime))){
    if(!adoptRuntime(session,checked.runtime,'Startkonfiguration geprüft'))throw new Error('Kein gültiger Startbefehl für den Prüfserver. Bitte im Bereich „Isolierter Prüfserver“ eintragen.');
  }
  if(!v.runtime.startCommand.trim())throw new Error('Kein Startbefehl für den Prüfserver angegeben.');
  log(session,'info','Prüfserver','Starte das gesamte Projekt isoliert: '+(v.runtime.installCommand?v.runtime.installCommand+' && ':'')+v.runtime.startCommand);
  v.runtimeLogs=[];v.runtimeLogSeq=0;v.runtimeSignature='';
  var reset=!!v.testEnv.resetNext,skip=!!v.testEnv.skipped;
  await api('POST','/api/dev/runtime/start',{sessionId:session.id,installCommand:v.runtime.installCommand,startCommand:v.runtime.startCommand,readyPath:v.runtime.readyPath,
    setupCommand:skip?'':v.runtime.setupCommand||'',env:envObject(v.runtime.env),setupScript:skip?null:v.runtime.setupScript||null,resetSetup:reset});
  v.testEnv.resetNext=false;
  if(reset)v.testEnv.afterStartPort=null;
  var state=await pollRuntime(session,function(item){return item.state==='running'||item.state==='failed'||item.state==='stopped';});
  if(state.state!=='running'){
    if(state.setupState==='failed'){
      var setupTail=setupLogTail(session,8).split('\n').join(' | ');
      throw new Error((state.error||'Vorbereitung fehlgeschlagen.')+(setupTail?' Letzte Ausgabe: …'+setupTail.slice(-500):'')
        +(state.error&&state.error.indexOf('Testdatenbank konnte nicht eingespielt werden:')===0?'':' Vorbereitung im Bereich „Testzugänge & Vorbereitung“ anpassen.'));
    }
    var tail=(v.runtimeLogs||[]).slice(-6).map(function(entry){return entry.text;}).join(' | ');
    throw new Error((state.error||'Der Prüfserver ist nicht gestartet.')+(tail?' Letzte Ausgabe: …'+tail.slice(-400):'')+' Startbefehl/Installation im Bereich „Isolierter Prüfserver“ anpassen und erneut prüfen.');
  }
  v.runtimeSignature=runtimeSignature(session,v.runtime);
  log(session,'success','Prüfserver','Läuft isoliert auf 127.0.0.1:'+state.port+'.');
  await runAfterStart(session,state);
  return state;
}

// Ends the server with its whole process tree; the server reports whether the port was released.
async function stopRuntime(session,reason){
  var v=ensureVerification(session),result=null;
  try{result=await api('POST','/api/dev/runtime/stop',{sessionId:session.id});}
  catch(error){log(session,'warn','Prüfserver','Stoppen fehlgeschlagen: '+error.message);toast('Prüfserver: '+error.message,true);render();return false;}
  if(result.state!=='stopped'||result.portFree===false||result.leftoverProcesses){
    v.runtimeState={state:'failed'};
    log(session,'warn','Prüfserver','Prüfserver konnte nicht vollständig gestoppt werden.');
    toast('Prüfserver konnte nicht vollständig gestoppt werden.',true);render();return false;
  }
  v.runtimeState={state:'stopped'};v.runtimeSignature='';
  if(reason)log(session,'info','Prüfserver',reason);
  render();
  return true;
}

async function runApiTests(session,round){
  for(var index=0;index<round.tests.length;index++){
    checkAbort(session);
    var test=round.tests[index];
    setVerifyPhase(session,round,'api','active',(index+1)+'/'+round.tests.length+': '+test.name);
    var response;
    try{
      response=await api('POST','/api/dev/runtime/request',{sessionId:session.id,method:test.method,path:test.path,headers:test.headers,body:test.body});
    }catch(error){response={status:0,error:error.message,body:''};}
    test.result={status:response.status,error:response.error||'',body:clip(response.body||'',4000),durationMs:response.durationMs||0,
      contentType:response.headers&&(response.headers['Content-Type']||response.headers['content-type'])||''};
    test.failures=evaluateExpectations(test,response);
    test.passed=!test.failures.length;
    log(session,test.passed?'success':'error','Funktionstest',test.method+' '+test.path+' → HTTP '+(response.status||'–')+' ('+(response.durationMs||0)+' ms) · '+test.name+(test.passed?'':' · '+test.failures.join('; ')),
      clip(response.body||response.error||'',4000));
  }
}

// The scenario runs in the session's live browser on the server, so the user watches it in the Live-Browser view.
async function runBrowserCheck(session,round){
  var v=session.verification;
  var controller=liveController(session);
  if(controller&&controller.status()!=='running'){
    setVerifyPhase(session,round,'browser','active','Live-Browser wird verbunden …');
    await controller.start(v.runtime.readyPath||'/');
    var ready=await controller.waitReady(LIVE_READY_WAIT_MS);
    checkAbort(session);
    if(ready.status!=='running')throw new Error('Live-Browser konnte nicht gestartet werden'+(ready.error?': '+ready.error:'.'));
  }
  await api('POST','/api/dev/browser/run',{sessionId:session.id,steps:round.browser.steps,slowMo:v.options.slowMo,name:round.browser.name});
  log(session,'info','Live-Browser','Browser-Szenario „'+round.browser.name+'“ läuft im Live-Browser ('+round.browser.steps.length+' Schritte) – Schritte rechts unter „Prüfrunde“.');
  var state;
  session.liveBrowser={state:'running',url:'',console:[],pageErrors:[],network:[],
    steps:round.browser.steps.map(function(step,index){return plannedBrowserStep(step,index);})};
  renderLiveBrowser(session);
  for(;;){
    checkAbort(session);
    try{state=await api('GET','/api/dev/browser?sessionId='+encodeURIComponent(session.id)+'&frame=0');}
    catch(error){if(isAbort(error))throw error;await sleep(1000);continue;}
    session.liveBrowser.state=state.state;session.liveBrowser.url=state.url||'';
    if((state.steps||[]).length)session.liveBrowser.steps=withPlannedDetails(state.steps,round.browser.steps);
    session.liveBrowser.console=state.console||[];session.liveBrowser.pageErrors=state.pageErrors||[];session.liveBrowser.network=state.network||[];
    var done=(state.steps||[]).filter(function(step){return step.status==='passed'||step.status==='failed';}).length;
    setVerifyPhase(session,round,'browser','active',done+'/'+(state.steps||[]).length+' Schritte');
    renderLiveBrowser(session);
    if(state.state!=='running')break;
    await sleep(700);
  }
  var final=await api('GET','/api/dev/browser?sessionId='+encodeURIComponent(session.id)+'&frame=1');
  // "idle" means the server no longer knows the run (e.g. restarted): that is a failure, not "0/0 steps passed".
  if(final.state==='idle'||final.state==='running'){final.state='failed';final.error=final.error||'Das Szenario ist im Live-Browser nicht mehr vorhanden (Live-Browser beendet oder Server neu gestartet?).';}
  final.steps=withPlannedDetails(final.steps||[],round.browser.steps);
  var frames=0;
  round.browser.result={state:final.state,error:final.error||'',url:final.url,console:(final.console||[]).slice(0,40),pageErrors:(final.pageErrors||[]).slice(0,20),
    network:(final.network||[]).slice(0,40),frame:final.frame?'data:image/jpeg;base64,'+final.frame:'',
    steps:(final.steps||[]).map(function(step){
      var copy=Object.assign({},step);
      if(copy.frame&&frames<3){copy.frame='data:image/jpeg;base64,'+copy.frame;frames++;}else delete copy.frame;
      return copy;
    })};
  if(final.state==='failed')throw new Error(final.error||'Browser-Prüfung fehlgeschlagen.');
  var failedSteps=round.browser.result.steps.filter(function(step){return step.status==='failed';});
  failedSteps.forEach(function(step){log(session,'error','Live-Browser','Schritt '+(step.index+1)+' ('+step.action+' '+step.target+'): '+step.error);});
  round.browser.result.pageErrors.forEach(function(text){log(session,'error','Live-Browser','JavaScript-Fehler: '+text);});
  log(session,failedSteps.length||round.browser.result.pageErrors.length?'warn':'success','Live-Browser',(round.browser.result.steps.length-failedSteps.length)+'/'+round.browser.result.steps.length+' Schritte bestanden'
    +(round.browser.result.pageErrors.length?', '+round.browser.result.pageErrors.length+' JavaScript-Fehler':'')+(round.browser.result.network.length?', '+round.browser.result.network.length+' fehlerhafte Anfragen':'')+'.');
}

function scenarioName(session){
  return 'Prüfung: '+clip((session.plan&&session.plan.title)||session.title||'Umsetzung',120);
}

function plannedBrowserStep(step,index){
  return {index:index,action:step.action,target:step.selector||step.path||'',description:step.description||'',status:'pending',
    value:step.action==='press'?step.key||'Enter':step.action==='wait'?(step.ms||500)+' ms':step.value||'',expected:step.text||''};
}

// Server results know status, errors and timings; descriptions and values come from the plan when the server lacks them.
function withPlannedDetails(results,planned){
  return (results||[]).map(function(result){
    var plan=planned[result.index];
    if(!plan||plan.action!==result.action)return result;
    var base=plannedBrowserStep(plan,result.index);
    return Object.assign({},result,{description:result.description||base.description,value:result.value||base.value,expected:result.expected||base.expected,target:result.target||base.target});
  });
}

function roundProblems(round){
  var tests=(round.tests||[]).filter(function(test){return test.result&&!test.passed;}).length;
  var browser=round.browser&&round.browser.result;
  var steps=browser?browser.steps.filter(function(step){return step.status==='failed';}).length:0;
  var errors=browser?browser.pageErrors.length:0;
  return {tests:tests,steps:steps,errors:errors,total:tests+steps+errors};
}

async function runVerificationRound(session){
  if(isRunning(session)||!await ensureCurrentClient())return;
  var v=ensureVerification(session);
  await loadCapabilities();
  if(!capabilities.runtimeEnabled){toast('Das Ausführen von Projektcode ist auf dem Server deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1).',true);return;}
  // Older rounds keep their results but drop screenshots to keep the saved session small.
  v.rounds.slice(0,-1).forEach(function(round){
    if(round.browser&&round.browser.result){round.browser.result.frame='';(round.browser.result.steps||[]).forEach(function(step){delete step.frame;});}
  });
  var round={id:uid(),n:v.rounds.length+1,startedAt:nowIso(),status:'running',tests:[],browser:null,findings:[],summary:'',
    phases:VERIFY_PHASES.map(function(phase){return {id:phase.id,title:phase.title,icon:phase.icon,status:'pending'};})};
  v.rounds.push(round);
  // A new round reopens a finished/skipped verification; finishing it runs the (idempotent) completion again.
  v.finishedAt=null;v.skipped=false;
  session.status='verifying';
  ui.stageView='';
  startRunner(session,'verify');
  log(session,'info','Prüfung','Prüfrunde '+round.n+' gestartet'+(v.focus.trim()?' · Prüfauftrag: '+clip(v.focus.trim(),160):'')+'.');
  syncTask(session);
  render();
  var runtimeReady=false;
  try{
    setVerifyPhase(session,round,'plan','active','Geänderten Code und Startdateien lesen …');
    // The diffs already carry the changes, so the full files get a smaller share: long prompts make small models loop.
    var budget=Math.floor((Number(session.settings.contextChars)||60000)*0.25);
    var codeText=await readFilesBlock(session,changedFiles(session),budget);
    var manifestText=await readProjectSetup(session);
    setVerifyPhase(session,round,'plan','active','Testdaten und Zugänge ermitteln …');
    await ensureTestEnvironment(session);
    setVerifyPhase(session,round,'plan','active','KI erstellt den Prüfplan …');
    var testPlan;
    try{
      var dbContext=await testDbContext(session,false);
      var plan=await aiJson(session,'Prüfplan',buildTestPlanPrompt(session,codeText,manifestText)+dbContext,{maxTokens:5000,salvage:function(data){
        var partial=normalizeTestPlan(data,scenarioName(session));return partial.tests.length>0||!!partial.browser;
      }});
      testPlan=normalizeTestPlan(plan.data,scenarioName(session));
    }catch(planError){
      if(isAbort(planError))throw planError;
      // The round still runs: derived start, a smoke test and a separately requested browser scenario.
      log(session,'warn','Prüfplan','KI-Prüfplan nicht verfügbar ('+planError.message+') – Prüfung läuft mit Basis-Prüfplan weiter.');
      testPlan=normalizeTestPlan({});
      testPlan.fallback=true;
    }
    if(!v.runtime.startCommand&&testPlan.runtime.startCommand)adoptRuntime(session,testPlan.runtime,'Start vorgeschlagen');
    if(!v.runtime.startCommand){
      var guessed=guessRuntime(session);
      if(!guessed)throw new Error('Kein Startbefehl für den Prüfserver ermittelbar. Bitte im Bereich „Isolierter Prüfserver“ eintragen.');
      adoptRuntime(session,guessed,'Start aus dem Dateibaum abgeleitet');
    }
    if(v.options.browser&&capabilities.browserAvailable&&!testPlan.browser&&touchesUi(session)){
      setVerifyPhase(session,round,'plan','active','Browser-Szenario für die geänderte Oberfläche erstellen …');
      try{
        var scenario=await aiJson(session,'Browser-Szenario',buildBrowserScenarioPrompt(session,codeText),{maxTokens:3000,salvage:function(data){
          var partial=normalizeTestPlan({browser:data&&data.browser||data}).browser;return !!partial&&partial.steps.length>=2;
        }});
        testPlan.browser=normalizeTestPlan({browser:scenario.data&&scenario.data.browser||scenario.data},scenarioName(session)).browser;
      }catch(scenarioError){
        if(isAbort(scenarioError))throw scenarioError;
        log(session,'warn','Prüfplan','Browser-Szenario konnte nicht erstellt werden: '+scenarioError.message);
      }
    }
    if(testPlan.fallback){
      var ready=v.runtime.readyPath||'/';
      if(!testPlan.tests.length)testPlan.tests=normalizeTestPlan({apiTests:[{name:'Startseite erreichbar',method:'GET',path:ready,expect:{status:[200,301,302,304]}}]}).tests;
      if(!testPlan.browser)testPlan.browser=normalizeBrowserScenario({name:'Seite lädt ohne Fehler',steps:[{action:'goto',path:ready},{action:'expectVisible',selector:'body'}]});
    }
    round.tests=v.options.api?testPlan.tests:[];
    round.browser=v.options.browser&&capabilities.browserAvailable&&testPlan.browser?{name:testPlan.browser.name,steps:testPlan.browser.steps}:null;
    if(testPlan.browser&&testPlan.browser.dropped>0)log(session,'warn','Prüfplan',testPlan.browser.dropped+' Browser-Schritt(e) ohne gültige Aktion oder ohne Selektor verworfen.');
    log(session,'ai','Prüfplan',round.tests.length+' Funktionstests'+(round.browser?' und Browser-Szenario „'+round.browser.name+'“ ('+round.browser.steps.length+' Schritte)':'')+' geplant.',
      JSON.stringify({tests:round.tests,browser:round.browser},null,2));
    setVerifyPhase(session,round,'plan','done',round.tests.length+' Tests'+(round.browser?' + Browser-Szenario':''));

    setVerifyPhase(session,round,'runtime','active','Testdaten und Zugänge ermitteln …');
    await ensureTestEnvironment(session);
    setVerifyPhase(session,round,'runtime','active',(v.runtime.setupCommand||v.runtime.setupScript?'Vorbereitung + ':'')+v.runtime.startCommand);
    var runtime=await ensureRuntime(session,manifestText);
    runtimeReady=true;
    setVerifyPhase(session,round,'runtime','done','127.0.0.1:'+runtime.port);

    if(round.tests.length){
      setVerifyPhase(session,round,'api','active');
      await runApiTests(session,round);
      var passed=round.tests.filter(function(test){return test.passed;}).length;
      setVerifyPhase(session,round,'api',passed===round.tests.length?'done':'error',passed+'/'+round.tests.length+' bestanden');
    }else setVerifyPhase(session,round,'api','skipped',v.options.api?'Keine Tests geplant':'Deaktiviert');

    if(round.browser){
      setVerifyPhase(session,round,'browser','active','Browser startet …');
      await runBrowserCheck(session,round);
      var failedSteps=round.browser.result.steps.filter(function(step){return step.status==='failed';}).length;
      setVerifyPhase(session,round,'browser',failedSteps||round.browser.result.pageErrors.length?'error':'done',
        (round.browser.result.steps.length-failedSteps)+'/'+round.browser.result.steps.length+' Schritte');
    }else setVerifyPhase(session,round,'browser','skipped',!capabilities.browserAvailable?'Playwright nicht verfügbar':(v.options.browser?'Kein Szenario':'Deaktiviert'));

    var agentReport=null;
    if(agentShell(session)){
      try{agentReport=await copilotVerifyRound(session,round,runtime);}
      catch(agentError){
        if(isAbort(agentError))throw agentError;
        setVerifyPhase(session,round,'agent','error',agentError.message);
        log(session,'warn','Prüfung','Aktive Prüfung durch Copilot fehlgeschlagen: '+agentError.message+' – die KI-Auswertung übernimmt.');
      }
      if(!agentReport)log(session,'info','Prüfung','Ohne Copilot-Bericht wertet die Dashboard-KI die automatischen Prüfungen aus.');
    }else setVerifyPhase(session,round,'agent','skipped',usesCopilot(session)?'Befehle für Copilot nicht freigegeben':'Nur mit GitHub Copilot');

    var problems=roundProblems(round);
    if(agentReport){
      setVerifyPhase(session,round,'analysis','skipped','Von Copilot ausgewertet');
      round.summary=agentReport.summary||(agentReport.findings.length?'':'Keine Befunde.');
      round.findings=agentReport.findings;
      adoptFindings(session,round);
    }else if(!problems.total&&!v.focus.trim()){
      setVerifyPhase(session,round,'analysis','skipped','Keine Auffälligkeiten');
      round.summary='Alle Prüfungen bestanden.';
    }else{
      setVerifyPhase(session,round,'analysis','active',problems.total+' Auffälligkeit(en) werden analysiert …');
      var analysisText,truncated=false;
      try{
        analysisText=(await ai(session,'Prüfauswertung',buildAnalysisFindingsPrompt(session,round,codeText),{maxTokens:session.settings.maxOutputTokens})).text;
      }catch(aiError){
        if(!(isTruncated(aiError)||aiError.code==='AI_LOOP')||!(aiError.partial||session.live&&session.live.text))throw aiError;
        analysisText=aiError.partial||session.live.text;truncated=true;
      }
      var parsed=parseFindings(analysisText);
      if(truncated){
        var completeFindings=parsed.findings.filter(function(finding){return finding.complete;});
        log(session,'warn','Prüfauswertung','Antwort wurde am Ausgabelimit abgeschnitten – '+completeFindings.length+' vollständige(r) Befund(e) übernommen, '+(parsed.findings.length-completeFindings.length)+' unvollständige verworfen.');
        parsed.findings=completeFindings;
        if(!completeFindings.length)throw new Error('Die KI-Auswertung wurde abgeschnitten, bevor ein vollständiger Befund vorlag. Bitte erneut prüfen oder das Ausgabelimit erhöhen.');
      }
      round.summary=parsed.summary||(parsed.findings.length?'':'Keine Befunde.');
      round.findings=parsed.findings;
      adoptFindings(session,round);
      setVerifyPhase(session,round,'analysis','done',round.findings.length+' Befund(e)');
    }
    round.status='done';
    round.finishedAt=nowIso();
    log(session,round.findings.length?'warn':'success','Prüfung','Runde '+round.n+' abgeschlossen: '+(round.summary||'')+(round.findings.length?' '+round.findings.length+' Befund(e) warten auf deine Freigabe.':''));
    if(round.findings.length)toast('KI-Entwicklung: '+round.findings.length+' Befund(e) aus der Prüfung warten auf Freigabe.');
  }catch(error){
    round.status=isAbort(error)?'stopped':'failed';
    round.error=isAbort(error)?'Gestoppt':error.message;
    round.finishedAt=nowIso();
    round.phases.forEach(function(phase){if(phase.status==='active')phase.status=isAbort(error)?'skipped':'error';});
    log(session,isAbort(error)?'warn':'error','Prüfung','Prüfrunde '+round.n+(isAbort(error)?' gestoppt.':' fehlgeschlagen: '+error.message));
    // A stopped round ends its browser run and server; a server that never became ready (still installing/starting
    // or failed) is ended too. A ready server keeps running for the live check until the verification is finished.
    if(isAbort(error))await api('POST','/api/dev/browser/stop',{sessionId:session.id}).catch(function(){});
    if(isAbort(error)||!runtimeReady)await stopRuntime(session,'Gestoppt, weil die Prüfrunde '+(isAbort(error)?'gestoppt wurde':'fehlgeschlagen ist')+'.');
  }finally{
    if(session.liveBrowser)session.liveBrowser.state='done';
    endRunner(session);
    updateProgress(session);
    syncTask(session);
    scheduleSave(session,true);
    render();
  }
}

// Severe fixable findings are preselected; every finding is logged with how it would be corrected.
function adoptFindings(session,round){
  round.findings.forEach(function(finding){
    if(finding.severity==='hoch'&&findingFixable(session,finding))finding.decision='accepted';
    log(session,findingFixable(session,finding)?'warn':'info','Befund','['+SEVERITY_LABELS[finding.severity]+'] '+finding.title
      +(finding.edits.length?' – Korrektur für '+finding.edits.map(function(edit){return edit.path;}).join(', '):findingFixable(session,finding)?' – Copilot kann ihn beheben':' – ohne Korrektur'),
      [finding.description,finding.evidence?'Beleg: '+finding.evidence:''].filter(Boolean).join('\n'));
  });
}

async function applyFindings(session){
  var round=currentRound(session);
  if(!round||isRunning(session))return;
  var accepted=round.findings.filter(function(finding){return finding.decision==='accepted'&&findingFixable(session,finding)&&!finding.applied;});
  if(!accepted.length){toast('Bitte mindestens einen Befund zum Korrigieren markieren.',true);return;}
  startRunner(session,'verify');
  render();
  var applied=[],files=[];
  var direct=accepted.filter(function(finding){return finding.edits.length;}),byAgent=accepted.filter(function(finding){return !finding.edits.length;});
  try{
    // Copilot works first on a clean working copy, so a failed run can be reset without losing the direct corrections.
    if(byAgent.length){
      try{
        var changed=await fixFindingsWithCopilot(session,round,byAgent);
        byAgent.forEach(function(finding){finding.applied=true;finding.applyError='';applied.push(finding);});
        changed.forEach(function(path){if(files.indexOf(path)===-1)files.push(path);});
        log(session,'success','Korrektur','Copilot hat '+byAgent.length+' Befund(e) behoben.');
      }catch(agentError){
        if(isAbort(agentError))throw agentError;
        byAgent.forEach(function(finding){finding.applyError=agentError.message;});
        log(session,'error','Korrektur','Copilot konnte die Befunde nicht beheben: '+agentError.message);
        await api('POST','/api/dev/revert',{sessionId:session.id}).catch(function(){});
      }
    }
    for(var index=0;index<direct.length;index++){
      var finding=direct[index];
      var edits=finding.edits.map(function(edit){
        var copy={op:edit.op,path:edit.path};
        if(edit.op==='replace'){copy.search=edit.search;copy.replace=edit.replace;}
        if(edit.op==='write'){copy.content=edit.content;copy.overwrite=false;}
        return copy;
      });
      var result=await api('POST','/api/dev/apply',{sessionId:session.id,edits:edits},{allowFail:true});
      if(!result.ok){
        finding.applyError=(result.results||[]).filter(function(item){return !item.ok;}).map(function(item){return item.path+': '+item.error;}).join('; ');
        log(session,'error','Korrektur','„'+finding.title+'“ nicht anwendbar: '+finding.applyError);
        continue;
      }
      finding.applyError='';finding.applied=true;applied.push(finding);
      edits.forEach(function(edit){if(files.indexOf(edit.path)===-1)files.push(edit.path);});
      log(session,'git','Korrektur','„'+finding.title+'“ angewendet ('+edits.length+' Änderung(en)).',result.patch);
    }
    if(!applied.length)throw new Error('Keine Korrektur konnte angewendet werden.');
    if(checksActive(session)){
      var check=await api('POST','/api/dev/check',{sessionId:session.id,command:session.settings.checkCommand});
      log(session,check.passed?'success':'warn','Korrektur','Prüfbefehl nach Korrekturen '+(check.passed?'bestanden':'fehlgeschlagen (Exit '+check.exitCode+') – wird in der nächsten Runde berücksichtigt')+'.',check.output);
    }
    var user=currentUser();
    var message='fix: '+(applied.length===1?applied[0].title.toLowerCase():'Korrekturen aus Prüfrunde '+round.n).slice(0,90)
      +'\n\n'+applied.map(function(finding){return '- '+finding.title;}).join('\n')+'\n\nKI-Entwicklung: '+session.title+' (Prüfung, Runde '+round.n+')\nDashboard-Sitzung: '+session.id;
    var commit=await api('POST','/api/dev/commit',{sessionId:session.id,message:message,authorName:user&&user.name||''});
    round.fixCommit={sha:commit.sha,url:commitUrl(session,commit.sha),files:files};
    round.fixFiles=files;
    session.execution.commits.push({sha:commit.sha,stepId:'',title:message.split('\n')[0],at:nowIso()});
    log(session,'git','Korrektur','Commit '+commit.sha.slice(0,7)+': '+message.split('\n')[0]);
    if(session.settings.autoPush){
      try{await api('POST','/api/dev/push',{sessionId:session.id});log(session,'git','Korrektur','Gepusht nach origin/'+session.settings.workBranch+'.');}
      catch(error){session.execution.pushPending=true;log(session,'error','Korrektur','Push fehlgeschlagen: '+error.message+' – wird im Abschluss erneut versucht.');}
    }
    round.findings.forEach(function(finding){if(finding.decision==='pending')finding.decision='rejected';});
    await stopRuntime(session);
    log(session,'info','Prüfserver','Gestoppt – startet mit den Korrekturen in der nächsten Runde neu.');
  }catch(error){
    if(!isAbort(error)){log(session,'error','Korrektur',error.message);toast('Korrekturen: '+error.message,true);}
  }finally{
    endRunner(session);syncTask(session);scheduleSave(session,true);render();
  }
  if(!applied.length)return;
  // Corrections from live marks reopen the live browser on the restarted server; AI rounds re-check if enabled.
  if(round.kind==='marks'||session.verification.liveUsed&&!session.verification.options.autoRecheck)openLiveVerification(session);
  else if(session.verification.options.autoRecheck)runVerificationRound(session);
}

async function sendManualRequest(session){
  var v=ensureVerification(session),console_=v.console=Object.assign({method:'GET',path:'/',body:''},v.console||{});
  console_.busy=true;console_.response=null;render();
  try{
    var body=console_.body.trim();
    var parsedBody=body;
    if(body&&/^[{[]/.test(body)){try{parsedBody=JSON.parse(body);}catch(_err){parsedBody=body;}}
    var result=await api('POST','/api/dev/runtime/request',{sessionId:session.id,method:console_.method,path:console_.path||'/',body:body?parsedBody:null});
    console_.response=result;
    log(session,'info','Anfrage',console_.method+' '+console_.path+' → HTTP '+(result.status||'–')+' ('+(result.durationMs||0)+' ms)',clip(result.body||result.error||'',4000));
  }catch(error){console_.response={status:0,error:error.message,body:''};}
  console_.busy=false;render();
}

async function completeDevelopment(session){
  if(isRunning(session))return;
  startRunner(session,'finalize');
  log(session,'info','Abschluss','Abschluss gestartet: Protokoll, Push, Pull Request und Projektwissen.');
  render();
  try{
    await finalize(session);
    session.status='completed';
    ui.stageView='';
    log(session,'success','Umsetzung','Entwicklung abgeschlossen: '+session.execution.commits.length+' Commits auf '+session.settings.workBranch+'.');
    toast('KI-Entwicklung „'+session.title+'“ abgeschlossen.'+(session.knowledgeReview&&session.knowledgeReview.status==='pending'?' Bitte die Vorschläge zum Projektwissen im Abschluss prüfen.':''));
  }catch(error){
    if(!isAbort(error)){log(session,'error','Abschluss','Abschluss fehlgeschlagen: '+error.message);toast('Abschluss fehlgeschlagen: '+error.message,true);}
  }finally{
    endRunner(session);updateProgress(session);syncTask(session);scheduleSave(session,true);render();
  }
}

async function finishVerification(session,skipped){
  var v=ensureVerification(session);
  var round=currentRound(session);
  if(!skipped&&round&&round.findings.some(function(finding){return finding.decision==='pending';})&&!window.confirm('Es gibt noch nicht entschiedene Befunde. Prüfung trotzdem abschließen?'))return;
  v.finishedAt=nowIso();v.skipped=!!skipped;
  await stopRuntime(session);
  log(session,'info','Prüfung',skipped?'Prüfung übersprungen.':'Prüfung abgeschlossen'+(v.liveUsed?' (Live-Browser genutzt'+(v.marks.length?', '+v.marks.length+' Markierung(en)':'')+')':'')+' nach '+v.rounds.length+' KI-Runde(n).');
  await completeDevelopment(session);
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

var KNOWLEDGE_SAVE_PHASES=[
  {id:'load',title:'Aktuellen Stand laden'},
  {id:'apply',title:'Änderungen einarbeiten'},
  {id:'history',title:'Versionen sichern'},
  {id:'project',title:'Ins Projekt übernehmen'},
  {id:'save',title:'Server-Bestätigung'}
];
var KNOWLEDGE_SLOW_MS=5000;

function setKnowledgeProgress(session,phase,detail,done,total){
  var progress=ui.knowledgeProgress;
  if(!progress)return;
  var index=KNOWLEDGE_SAVE_PHASES.findIndex(function(item){return item.id===phase;});
  if(index>progress.index){
    if(progress.index>=0)log(session,'info','Projektwissen speichern',KNOWLEDGE_SAVE_PHASES[progress.index].title+' abgeschlossen ('+formatDuration(Date.now()-progress.phaseStartedAt)+').');
    progress.index=index;progress.phaseStartedAt=Date.now();
  }
  progress.detail=detail||'';
  if(typeof total==='number'){progress.done=done;progress.total=total;}
  var base=[0,10,15,75,85][progress.index]||0,span=[10,5,60,10,15][progress.index]||0;
  var fraction=progress.index===2&&progress.total?progress.done/progress.total:0.3;
  progress.percent=Math.min(99,Math.round(base+span*fraction));
  render();
}

// Applies all accepted proposals with as few round trips as possible: only affected documents are loaded, the raw
// file save and all history backups run in parallel, and the project is written and confirmed once.
async function applyKnowledgeDecisions(session){
  var review=session.knowledgeReview;
  if(!review||review.status!=='pending'||ui.knowledgeApplying)return;
  var accepted=review.proposals.filter(function(proposal){return proposal.decision==='accepted';});
  var undecided=review.proposals.filter(function(proposal){return proposal.decision==='pending';}).length;
  if(undecided&&!window.confirm(undecided+' Vorschlag/Vorschläge sind noch offen und werden als abgelehnt behandelt. Fortfahren?'))return;
  var project=getProject(session.projectId);
  if(!project){toast('Projekt nicht gefunden.',true);return;}
  var started=Date.now();
  ui.knowledgeApplying=true;
  ui.knowledgeProgress={startedAt:started,index:-1,phaseStartedAt:started,percent:0,detail:'',done:0,total:0};
  if(typeof setInterval==='function'&&typeof document!=='undefined'&&!clockTimer)clockTimer=setInterval(tickClock,1000);
  try{
    var groups={};
    accepted.forEach(function(proposal){(groups[proposal.docKey]=groups[proposal.docKey]||[]).push(proposal);});
    var keys=Object.keys(groups);
    var saved=[];
    if(keys.length){
      setKnowledgeProgress(session,'load',keys.length+' betroffene(s) Dokument(e) werden geladen …');
      var documents=await loadKnowledge(session,project,{raw:!!groups[RAW_DOC_KEY]});
      setKnowledgeProgress(session,'apply',accepted.length+' Änderung(en) werden eingearbeitet …');
      var rawChange=null,areaChanges=[];
      keys.forEach(function(key){
        var doc=documents.find(function(item){return knowledgeDocKey(item)===key;});
        if(key!==RAW_DOC_KEY&&!doc){log(session,'warn','Projektwissen','Dokument „'+groups[key][0].docName+'“ existiert nicht mehr – Änderungen übersprungen.');return;}
        var text=doc?doc.text:'# Projektwissen: '+projectTitle(project)+'\n';
        var updated=groups[key].reduce(applyKnowledgeProposal,text);
        if(updated===text){log(session,'info','Projektwissen','„'+(doc?doc.name:'Rohdatei')+'“ bleibt unverändert.');return;}
        var change={key:key,doc:doc,name:doc?doc.name:'Projektwissen (Rohdatei)',before:text,after:updated,count:groups[key].length};
        if(key===RAW_DOC_KEY)rawChange=change;else areaChanges.push(change);
      });
      var changes=(rawChange?[rawChange]:[]).concat(areaChanges);
      if(changes.length){
        var totalUnits=changes.length;
        setKnowledgeProgress(session,'history',totalUnits+' Dokument(e) werden gesichert …',0,totalUnits);
        var rawSaved=null;
        var rawRequest=rawChange?api('POST','/api/project-knowledge',{projectId:project.id,projectTitle:projectTitle(project),markdown:rawChange.after,expectedMarkdown:rawChange.doc?rawChange.doc.text:null})
          .then(function(result){
            if(!result||!result.filePath)throw new Error('Der Server hat die Wissensdatei nicht bestätigt.');
            rawSaved=result;
            var progress=ui.knowledgeProgress;
            setKnowledgeProgress(session,'history','Rohdatei gespeichert ('+formatChars(rawChange.after.length)+')',(progress?progress.done:0)+1,totalUnits);
          }):null;
        if(!window.ProjectsModule||typeof window.ProjectsModule.saveKnowledgeDocuments!=='function')throw new Error('Wissensdokumente können nicht gespeichert werden.');
        await window.ProjectsModule.saveKnowledgeDocuments(project.id,areaChanges.map(function(change){
          return {documentId:change.doc.documentId,name:change.doc.name,markdown:change.after};
        }),function(phase,info){
          var progress=ui.knowledgeProgress;
          if(phase==='history')setKnowledgeProgress(session,'history',rawChange&&!info.done?totalUnits+' Dokumente (Rohdatei und '+areaChanges.length+' Wissensbereich(e)) werden parallel gesichert …':info.message,Math.min(totalUnits,(rawSaved?1:0)+(info.done||0)),totalUnits);
          else setKnowledgeProgress(session,phase,info.message,progress?progress.done:0,totalUnits);
        },{
          alongside:rawRequest,
          beforeSave:function(latest){
            if(!rawSaved)return;
            latest.aiKnowledge=latest.aiKnowledge&&typeof latest.aiKnowledge==='object'?latest.aiKnowledge:{};
            latest.aiKnowledge.filePath=rawSaved.filePath;
            latest.aiKnowledge.lastKnowledgeSize=Number(rawSaved.bytes)||rawChange.after.length;
            latest.aiKnowledge.lastEditedAt=nowIso();
          }
        });
        changes.forEach(function(change){
          saved.push(change.name+' ('+change.count+')');
          log(session,'success','Projektwissen','Gespeichert: '+change.name+' – '+change.count+' Änderung(en), '+formatChars(change.before.length)+' → '+formatChars(change.after.length)+'.',change.after);
        });
      }
    }
    var finished=ui.knowledgeProgress;
    if(finished&&finished.index>=0)log(session,'info','Projektwissen speichern',KNOWLEDGE_SAVE_PHASES[finished.index].title+' abgeschlossen ('+formatDuration(Date.now()-finished.phaseStartedAt)+').');
    review.proposals.forEach(function(proposal){if(proposal.decision==='pending')proposal.decision='rejected';});
    review.status='applied';review.appliedAt=nowIso();review.savedDocuments=saved;
    var rejected=review.proposals.filter(function(proposal){return proposal.decision==='rejected';}).length;
    log(session,'success','Projektwissen','Projektwissen aktualisiert in '+formatDuration(Date.now()-started)+': '+accepted.length+' übernommen, '+rejected+' abgelehnt'+(saved.length?' · '+saved.join(', '):'')+'.');
    toast(accepted.length?'Projektwissen aktualisiert ('+accepted.length+' Änderungen).':'Vorschläge abgelehnt – Projektwissen unverändert.');
  }catch(error){
    var phase=ui.knowledgeProgress&&KNOWLEDGE_SAVE_PHASES[ui.knowledgeProgress.index];
    review.saveError=(phase?phase.title+': ':'')+error.message;
    log(session,'error','Projektwissen','Projektwissen konnte nicht gespeichert werden'+(phase?' (Phase „'+phase.title+'“)':'')+': '+error.message);
    toast('Projektwissen konnte nicht gespeichert werden: '+error.message,true);
  }finally{
    ui.knowledgeApplying=false;ui.knowledgeProgress=null;
    if(review.status==='applied')review.saveError='';
    syncTask(session);scheduleSave(session,true);render();
  }
}

function renderKnowledgeProgress(){
  var progress=ui.knowledgeProgress;
  if(!progress)return '';
  var elapsed=Date.now()-progress.startedAt;
  return '<div class="ds-kp-progress" role="status" aria-live="polite">'
    +'<div class="ds-kp-progress-head">'+icon('progress_activity','ds-spin')+'<strong>Projektwissen wird gespeichert</strong>'
    +'<span class="ds-kp-progress-time" data-ds-since="'+progress.startedAt+'">'+formatDuration(elapsed)+'</span></div>'
    +'<div class="ds-progress-track"><div class="ds-progress-fill" style="width:'+progress.percent+'%"></div></div>'
    +'<ol class="ds-kp-progress-steps">'+KNOWLEDGE_SAVE_PHASES.map(function(phase,index){
      var state=index<progress.index?'done':index===progress.index?'active':'pending';
      return '<li class="is-'+state+'">'+icon(state==='done'?'check_circle':state==='active'?'progress_activity':'radio_button_unchecked',state==='active'?'ds-spin':'')
        +esc(phase.title)+(phase.id==='history'&&progress.total&&index<=progress.index?' <small>'+progress.done+'/'+progress.total+'</small>':'')+'</li>';
    }).join('')+'</ol>'
    +(progress.detail?'<p class="ds-kp-progress-detail">'+esc(progress.detail)+'</p>':'')
    +(elapsed>=KNOWLEDGE_SLOW_MS?'<p class="ds-kp-progress-slow">'+icon('hourglass_top')+'Das Speichern dauert länger als üblich (große Dokumente oder langsame Verbindung). Der Vorgang läuft weiter – bitte die Seite geöffnet lassen.</p>':'')
    +'</div>';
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
  if(session.status==='planning'||session.status==='executing'||session.status==='paused'||session.status==='failed'||session.status==='verifying')return 'in-progress';
  var review=session.knowledgeReview;
  if(session.status==='completed')return (session.execution&&session.execution.pullRequest&&session.execution.pullRequest.url)||(review&&review.status!=='applied'&&review.status!=='none')?'review':'done';
  return 'todo';
}

function taskStatusDetail(session){
  var failed=session.plan&&session.plan.steps.find(function(step){return step.status==='failed';});
  if(failed)return clip('Schritt „'+failed.title+'“: '+(failed.lastError||'fehlgeschlagen'),240);
  if(session.knowledgeReview&&session.knowledgeReview.status==='pending')return session.knowledgeReview.proposals.length+' Vorschläge zum Projektwissen warten auf Bestätigung';
  if(session.status==='verifying')return verificationSummaryText(session);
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
  if(planned&&session.verification)list.push(subtask('verify','Prüfung: '+verificationSummaryText(session),!!session.verification.finishedAt));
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
  if(session.status==='verifying'&&session.verification){
    var round=currentRound(session);
    if(!round)return {percent:0,label:'Prüfung bereit'};
    var parts=round.phases||[],partsDone=parts.filter(function(phase){return phase.status!=='pending'&&phase.status!=='active';}).length;
    var activePhase=parts.find(function(phase){return phase.status==='active';});
    if(round.status!=='running'){
      var open=round.findings.filter(function(finding){return finding.decision!=='rejected'&&!finding.applied&&findingFixable(session,finding);}).length;
      return {percent:100,label:'Runde '+round.n+': '+(open?open+' Befund(e) zur Freigabe':(round.summary||'abgeschlossen'))};
    }
    return {percent:parts.length?Math.round((partsDone+(activePhase?0.5:0))/parts.length*100):0,
      label:'Prüfrunde '+round.n+(activePhase?' · '+activePhase.title+(activePhase.detail?': '+clip(activePhase.detail,60):''):'')};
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

// Colors of the team calendar legend (modules/calendar.js getEventTypeMeta), so steps read like calendar entries.
var LEGEND_COLORS={blue:'var(--accent-blue)',red:'var(--accent-red)',green:'var(--accent-green)',purple:'var(--accent-purple)',
  cyan:'var(--accent-cyan, #22b8cf)',yellow:'var(--accent-yellow)',muted:'var(--text-muted)'};
var STEP_TYPE_META={
  feature:{label:'Feature',icon:'auto_awesome',color:'blue'},
  fix:{label:'Korrektur',icon:'build',color:'red'},
  refactor:{label:'Refactoring',icon:'tune',color:'purple'},
  test:{label:'Tests',icon:'science',color:'green'},
  docs:{label:'Doku',icon:'menu_book',color:'yellow'},
  config:{label:'Konfiguration',icon:'settings',color:'cyan'},
  chore:{label:'Wartung',icon:'handyman',color:'muted'}
};
var STEP_STATUS_META={
  pending:{label:'Offen',color:'muted'},running:{label:'Läuft',color:'blue'},done:{label:'Erledigt',color:'green'},
  failed:{label:'Fehlgeschlagen',color:'red'},skipped:{label:'Übersprungen',color:'muted'}
};
var EDIT_OP_META={write:{label:'Neu',icon:'note_add',color:'green'},replace:{label:'Geändert',icon:'edit',color:'blue'},delete:{label:'Gelöscht',icon:'delete',color:'red'}};
function legendColor(name){return LEGEND_COLORS[name]||LEGEND_COLORS.blue;}
function stepTypeMeta(type){return STEP_TYPE_META[type]||STEP_TYPE_META.feature;}
function stepStatusMeta(status){return STEP_STATUS_META[status]||STEP_STATUS_META.pending;}
function stepColorStyle(step){
  return ' style="--step-color:'+legendColor(stepTypeMeta(step.type).color)+';--status-color:'+legendColor(stepStatusMeta(step.status).color)+'"';
}
function typeChip(type,count){
  var meta=stepTypeMeta(type);
  return '<span class="ds-type-chip" style="--chip-color:'+legendColor(meta.color)+'">'+icon(meta.icon)+esc(meta.label)+(count?'<b>'+count+'</b>':'')+'</span>';
}
function formatMinutes(minutes){
  minutes=Math.round(Number(minutes)||0);
  return minutes>=60?Math.floor(minutes/60)+' h'+(minutes%60?' '+(minutes%60)+' min':''):minutes+' min';
}
function stepBadge(status){
  return '<span class="ds-step-badge is-'+esc(status)+'" style="--chip-color:'+legendColor(stepStatusMeta(status).color)+'">'+icon(stepStatusIcon(status),status==='running'?'ds-spin':'')+esc(stepStatusMeta(status).label)+'</span>';
}
// Legend of the step types in use, styled like the calendar legend chips.
function stepTypeLegend(steps){
  var used=STEP_TYPES.filter(function(type){return steps.some(function(step){return step.type===type;});});
  if(!used.length)return '';
  return '<div class="ds-type-legend" aria-label="Legende der Schritt-Typen">'+used.map(function(type){
    return typeChip(type,steps.filter(function(step){return step.type===type;}).length);
  }).join('')+'</div>';
}
function sectionLabel(color,name,label,extra){
  return '<span class="ds-sec-label" style="--sec-color:'+legendColor(color)+'">'+icon(name)+esc(label)+(extra||'')+'</span>';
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
    bindSplitters(root);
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
  if(element.getAttribute('data-ds-field'))return {field:element.getAttribute('data-ds-field'),step:element.getAttribute('data-step-id')||'',kp:element.getAttribute('data-kp-id')||'',
    finding:element.getAttribute('data-finding-id')||'',edit:element.getAttribute('data-edit-index')||'',mark:element.getAttribute('data-mark-id')||''};
  return null;
}
function findByKey(root,key){
  if(!key)return null;
  if(key.id)return document.getElementById(key.id);
  return root.querySelector('[data-ds-field="'+key.field+'"]'+(key.step?'[data-step-id="'+key.step+'"]':'')+(key.kp?'[data-kp-id="'+key.kp+'"]':'')
    +(key.finding?'[data-finding-id="'+key.finding+'"]':'')+(key.edit?'[data-edit-index="'+key.edit+'"]':'')+(key.mark?'[data-mark-id="'+key.mark+'"]':''));
}

function renderNow(){
  renderDock();
  var root=ensureRoot();
  if(!ui.open||ui.minimized){root.hidden=true;return;}
  root.hidden=false;
  root.classList.toggle('is-maximized',ui.maximized);
  applyRootLayout(root);
  var main=root.querySelector('.ds-main'),mainScroll=main?main.scrollTop:0;
  var keptScroll={};
  Array.prototype.forEach.call(root.querySelectorAll('[data-ds-scroll]'),function(item){keptScroll[item.getAttribute('data-ds-scroll')]=item.scrollTop;});
  var list=document.getElementById('ds-log-list');
  var logStick=!list||list.scrollHeight-list.scrollTop-list.clientHeight<40,logScroll=list?list.scrollTop:0;
  var liveBox=document.getElementById('ds-live-text');
  var liveStick=!liveBox||liveBox.scrollHeight-liveBox.scrollTop-liveBox.clientHeight<30,liveScroll=liveBox?liveBox.scrollTop:0;
  var active=document.activeElement,key=active&&root.contains(active)?focusKey(active):null;
  var selection=key&&typeof active.selectionStart==='number'?[active.selectionStart,active.selectionEnd]:null;
  var openDetails={};
  Array.prototype.forEach.call(root.querySelectorAll('details[data-ds-keep]'),function(item){openDetails[item.getAttribute('data-ds-keep')]=item.open;});
  var session=currentSession();
  if(session&&liveControllers[session.id])liveControllers[session.id].saveView();
  root.innerHTML=(ui.maximized?'':'<div class="ds-grip" data-ds-split="window" role="separator" tabindex="0" aria-label="Fenstergröße ändern (Pfeiltasten, Doppelklick setzt zurück)" title="Ziehen, um die Fenstergröße zu ändern – Doppelklick setzt zurück"></div>')
    +(ui.view==='list'||!session?renderListView():renderSessionView(session));
  Array.prototype.forEach.call(root.querySelectorAll('details[data-ds-keep]'),function(item){
    var id=item.getAttribute('data-ds-keep');
    if(Object.prototype.hasOwnProperty.call(openDetails,id))item.open=openDetails[id];
  });
  main=root.querySelector('.ds-main');
  if(main)main.scrollTop=mainScroll;
  Array.prototype.forEach.call(root.querySelectorAll('[data-ds-scroll]'),function(item){
    var key=item.getAttribute('data-ds-scroll');
    if(Object.prototype.hasOwnProperty.call(keptScroll,key))item.scrollTop=keptScroll[key];
  });
  list=document.getElementById('ds-log-list');
  if(list)list.scrollTop=logStick?list.scrollHeight:logScroll;
  var restored=findByKey(root,key);
  if(restored){
    restored.focus({preventScroll:true});
    if(selection&&typeof restored.setSelectionRange==='function'){try{restored.setSelectionRange(selection[0],selection[1]);}catch(_err){}}
  }
  if(window.LocalOllama&&typeof window.LocalOllama.bindProviderSelect==='function')window.LocalOllama.bindProviderSelect(root);
  if(session)renderLive(session);
  liveBox=document.getElementById('ds-live-text');
  if(liveBox&&!liveStick)liveBox.scrollTop=liveScroll;
  if(session&&ui.view!=='list')mountLive(session);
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

function executionFinished(session){
  return !!(session.execution&&session.plan&&session.plan.steps.length
    &&session.plan.steps.every(function(step){return step.status==='done'||step.status==='skipped';}));
}

function stageReachable(session,stage){
  if(stage==='request')return true;
  if(stage==='analysis')return session.phases.length>0;
  if(stage==='plan')return !!session.plan;
  if(stage==='execution')return !!session.execution;
  if(stage==='verify')return !!session.verification||session.status==='completed'||executionFinished(session);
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
      +'<span class="ds-stage-num">'+(state==='is-done'?icon('check'):index+1)+'</span>'+icon(item.icon,'ds-stage-icon')+'<span>'+esc(stageTitle(session,item))+'</span></button>';
  }).join('<span class="ds-stage-sep" aria-hidden="true"></span>');
  var main={request:renderRequestStage,analysis:renderAnalysisStage,plan:renderPlanStage,execution:renderExecutionStage,verify:renderVerifyStage,done:renderDoneStage}[stage](session);
  return renderHeader(session)
    +(ui.staleClient?'<p class="ds-error ds-stale">'+icon('system_update')+'<span>Das Dashboard wurde auf dem Server aktualisiert – diese Seite nutzt noch die alte Version. Neue Läufe starten erst nach dem Neuladen.</span>'
      +'<button type="button" class="btn btn-primary" data-ds-action="reload-page"'+(runner?' disabled title="Läuft noch – nach dem Ende neu laden"':'')+'>'+icon('refresh')+'Jetzt neu laden</button></p>':'')
    +'<div class="ds-progress'+(runner?' is-running':'')+'"><div class="ds-progress-track"><div id="ds-progress-fill" class="ds-progress-fill" style="width:'+progress.percent+'%"></div></div>'
    +'<span id="ds-progress-text" class="ds-progress-text">'+progress.percent+' % · '+esc(progress.label)+'</span>'
    +(runner?'<span class="ds-elapsed">'+icon('timer')+'<span data-ds-since="'+runner.startedAt+'">'+formatDuration(Date.now()-runner.startedAt)+'</span></span>':'')
    +'<span id="ds-save-indicator" class="ds-save-indicator">'+(ui.savedAt[session.id]?'Gespeichert '+esc(formatTime(ui.savedAt[session.id])):'')+'</span></div>'
    +'<nav class="ds-stepper" aria-label="Ablauf">'+stepper+'</nav>'
    +'<div class="ds-body"><section class="ds-main">'+main+'</section>'
    +splitter('side','vertical','Breite des Protokolls ändern')+renderSide(session,stage)+'</div>';
}

/* ---------- resizable sections ---------- */

var LAYOUT_LIMITS={sideW:[260,760],liveH:[80,900],roundH:[120,1400],winW:[640,4000],winH:[420,3000]};

function splitter(kind,orientation,label){
  return '<div class="ds-split is-'+orientation+'" data-ds-split="'+kind+'" role="separator" tabindex="0" aria-orientation="'+orientation+'"'
    +' aria-label="'+esc(label)+' (Pfeiltasten, Doppelklick setzt zurück)" title="Ziehen, um die Größe zu ändern – Doppelklick setzt zurück"></div>';
}

function layoutStore(){
  var live=typeof window!=='undefined'&&window.DevLiveBrowser;
  return live&&live.layout?live.layout:null;
}

function layoutState(){
  if(!ui.layout){var store=layoutStore();ui.layout=store?store.read():{};}
  return ui.layout;
}

// Section sizes live as CSS variables on the persistent root, so re-renders keep them without extra work.
function applyRootLayout(root){
  var layout=layoutState();
  root.style.setProperty('--ds-side-w',layout.sideW?layout.sideW+'px':'');
  root.style.setProperty('--ds-live-h',layout.liveH?layout.liveH+'px':'');
  root.style.setProperty('--ds-round-h',layout.roundH?layout.roundH+'px':'');
  root.style.width=!ui.maximized&&layout.winW?Math.min(layout.winW,window.innerWidth-24)+'px':'';
  root.style.height=!ui.maximized&&layout.winH?Math.min(layout.winH,window.innerHeight-24)+'px':'';
}

function setLayout(root,key,value){
  var limits=LAYOUT_LIMITS[key];
  ui.layout[key]=value?Math.round(Math.max(limits[0],Math.min(limits[1],value))):0;
  applyRootLayout(root);
}

function saveLayout(){
  var store=layoutStore();
  if(store)store.write({sideW:ui.layout.sideW||0,liveH:ui.layout.liveH||0,roundH:ui.layout.roundH||0,winW:ui.layout.winW||0,winH:ui.layout.winH||0});
}

// Returns a function that maps the pointer offset (dx, dy) to the new size of the dragged section.
function splitResizer(root,kind){
  layoutState();
  if(kind==='side'){
    var side=root.querySelector('.ds-side'),body=root.querySelector('.ds-body');
    if(!side||!body)return null;
    var width=side.getBoundingClientRect().width,max=body.getBoundingClientRect().width-487;
    return function(dx){setLayout(root,'sideW',Math.min(max,width-dx));};
  }
  if(kind==='round'){
    var panel=root.querySelector('.ds-round-body');
    if(!panel)return null;
    var roundHeight=panel.getBoundingClientRect().height;
    return function(_dx,dy){setLayout(root,'roundH',roundHeight+dy);};
  }
  if(kind==='live'){
    var box=document.getElementById('ds-live-text');
    if(!box)return null;
    var height=box.getBoundingClientRect().height;
    return function(_dx,dy){setLayout(root,'liveH',height+dy);};
  }
  if(kind==='window'){
    var rect=root.getBoundingClientRect();
    // The window is anchored bottom right, so the grip in the top-left corner grows it to the left and up.
    return function(dx,dy){
      setLayout(root,'winW',Math.min(window.innerWidth-24,rect.width-dx));
      setLayout(root,'winH',Math.min(window.innerHeight-24,rect.height-dy));
    };
  }
  return null;
}

function bindSplitters(root){
  root.addEventListener('pointerdown',function(event){
    var handle=event.target.closest('[data-ds-split]');
    var store=layoutStore();
    if(!handle||event.button!==0||!store)return;
    var resize=splitResizer(root,handle.getAttribute('data-ds-split'));
    if(resize)store.drag(handle,event,resize,saveLayout);
  });
  root.addEventListener('dblclick',function(event){
    var handle=event.target.closest('[data-ds-split]');
    if(!handle)return;
    var keys={side:['sideW'],live:['liveH'],round:['roundH'],window:['winW','winH']}[handle.getAttribute('data-ds-split')]||[];
    layoutState();
    keys.forEach(function(key){ui.layout[key]=0;});
    applyRootLayout(root);saveLayout();
  });
  root.addEventListener('keydown',function(event){
    var handle=event.target.closest&&event.target.closest('[data-ds-split]');
    var step={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]}[event.key];
    if(!handle||!step)return;
    event.preventDefault();event.stopPropagation();
    var resize=splitResizer(root,handle.getAttribute('data-ds-split'));
    if(resize){resize(step[0],step[1]);saveLayout();}
  });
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
  var kind=TASK_KINDS[s.taskKind]?s.taskKind:'auto';
  var placeholders={
    auto:'z. B. „Der Speichern-Button im Profil soll grün statt blau sein“ oder „Im Kundenbereich sollen Rechnungen als PDF herunterladbar und nach Datum filterbar sein“ oder „Prüfe die Login-Route auf fehlende Eingabevalidierung“.',
    change:'z. B. Der Speichern-Button im Profil soll grün statt blau sein und „Übernehmen“ heißen.',
    feature:'z. B. Im Kundenbereich soll man Rechnungen als PDF herunterladen können. Die Liste soll nach Datum filterbar sein und Tests sollen ergänzt werden.',
    review:'z. B. Prüfe die Login- und Registrierungsrouten auf fehlende Eingabevalidierung und überarbeite gefundene Schwachstellen.'
  };
  var startLabels={auto:'Analysieren & loslegen',change:'Analysieren & umsetzen',feature:'Analyse & Planung starten',review:'Prüfung starten'};
  var kindOptions=Object.keys(TASK_KINDS).map(function(key){
    var item=TASK_KINDS[key];
    return '<label class="ds-kind'+(key===kind?' is-active':'')+'"><input type="radio" name="ds-task-kind" value="'+key+'" data-ds-field="setting-taskKind"'+(key===kind?' checked':'')+(locked?' disabled':'')+'>'
      +icon(item.icon)+'<span><strong>'+esc(item.label)+'</strong><small>'+esc(item.hint)+'</small></span></label>';
  }).join('');
  return '<div class="ds-stage-intro">'+icon('edit_note')+'<div><h3>Was soll am Projekt gemacht werden?</h3><p>Beschreibe den Auftrag im Klartext – eine kurze Änderung, eine Korrektur, ein neues Feature oder eine Prüfung. Die KI liest Projektwissen, Projektdaten und Code und wählt den passenden Ablauf: direkte Änderungen werden ohne Feature-Planung umgesetzt, größere Entwicklungen schrittweise nach deiner Freigabe, Prüfaufträge liefern Befunde. Gearbeitet wird immer in einem eigenen Branch.</p></div></div>'
    +'<label class="ds-field ds-field-wide"><span>Auftrag</span><textarea data-ds-field="request" rows="8" placeholder="'+esc(placeholders[kind])+'"'+(locked?' disabled':'')+'>'+esc(session.request)+'</textarea></label>'
    +'<section class="ds-card"><h4>'+icon('category')+'Auftragsart</h4><div class="ds-kinds" role="radiogroup" aria-label="Auftragsart">'+kindOptions+'</div>'
    +(kind==='auto'||kind==='change'?'<label class="ds-check"><input type="checkbox" data-ds-field="setting-autoExecute"'+(s.autoExecute!==false?' checked':'')+(locked?' disabled':'')+'><span>Direkte Änderungen ohne Freigabe sofort umsetzen</span></label>':'')
    +'</section>'
    +'<label class="ds-field"><span>Titel (optional)</span><input type="text" data-ds-field="title" value="'+esc(session.title)+'" placeholder="Wird aus dem Auftrag abgeleitet"'+(locked?' disabled':'')+'></label>'
    +'<section class="ds-card"><h4>'+icon('fact_check')+'Voraussetzungen</h4><ul class="ds-ready-list">'
    +readinessItem(!!gh,'GitHub-Repository',gh?gh.owner+'/'+gh.repo:'Am Projekt ist kein Repository hinterlegt.')
    +readinessItem(hasToken,'GitHub Token',hasToken?'Vorhanden – Push und Pull Request möglich.':'Fehlt – Planung möglich, für Push/PR bitte Token hinterlegen.','warn')
    +readinessItem(!!(ai.filePath||areaCount),'Projektwissen',ai.filePath||areaCount?(ai.filePath?'Rohdatei':'')+(ai.filePath&&areaCount?' + ':'')+(areaCount?areaCount+' Wissensbereiche':''):'Noch kein Projektwissen – Empfehlung: „Projektwissen KI erzeugen“.','warn')
    +readinessItem(!!window.LocalOllama,'KI-Schnittstelle',providerLabel())
    +readinessItem(!!(capabilities&&capabilities.checksEnabled),'Automatische Prüfung',capabilities&&capabilities.checksEnabled?'Prüfbefehle sind auf dem Server freigeschaltet.':'Prüfbefehle sind deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1).','warn')
    +'</ul>'+(window.LocalOllama&&window.LocalOllama.providerSelectHtml?window.LocalOllama.providerSelectHtml('ds-provider-select'):'')+'</section>'
    +renderEngineCard(session,locked)
    +'<details class="ds-card ds-settings" data-ds-keep="settings" open><summary>'+icon('tune')+'Branches & Ablauf</summary><div class="ds-settings-grid">'
    +'<label class="ds-field"><span>Basis-Branch</span><input type="text" list="ds-branch-list" data-ds-field="setting-baseBranch" value="'+esc(s.baseBranch)+'" placeholder="Standard-Branch des Repositories"'+(locked?' disabled':'')+'><datalist id="ds-branch-list">'+branches+'</datalist></label>'
    +'<label class="ds-field"><span>Arbeits-Branch</span><input type="text" id="ds-workbranch" data-ds-field="setting-workBranch" value="'+esc(s.workBranch||defaultWorkBranch(session))+'"'+(locked?' disabled':'')+'></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-autoPush"'+(s.autoPush?' checked':'')+'><span>Nach jedem Schritt pushen</span></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-createPullRequest"'+(s.createPullRequest?' checked':'')+'><span>Am Ende Pull Request erstellen</span></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-verify"'+(s.verify!==false?' checked':'')+'><span>Nach der Umsetzung prüfen (isolierter Server im Live-Browser öffnen)</span></label>'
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
    +(session.plan?'<span class="ds-hint">'+icon('info')+'Neu analysieren ersetzt den aktuellen Plan.</span>':'')
    +'<button type="button" class="btn btn-primary" data-ds-action="start-planning"'+(gh&&!locked&&session.request.trim()?'':' disabled')+'>'+icon('play_arrow')+(session.plan?'Neu analysieren':startLabels[kind])+'</button>'
    +'</footer>';
}

function renderEngineCard(session,locked){
  var s=session.settings,copilot=s.engine==='copilot';
  if(copilot&&!copilotStatus&&!copilotStatusLoading&&typeof document!=='undefined')loadCopilotStatus(false);
  var status=copilotStatus;
  var state=copilotStatusLoading||(copilot&&!status)?'<span class="ds-hint">'+icon('progress_activity','ds-spin')+'Copilot wird geprüft (beim ersten Mal startet die Copilot-Laufzeit) …</span>'
    :status&&status.available?'<span class="ds-hint is-ok">'+icon('check_circle')+'Copilot bereit · angemeldet als '+esc(status.login||'GitHub-Nutzer')+'</span>'
    :status?'<span class="ds-hint is-warn">'+icon('warning')+esc(status.reason||'Copilot nicht verfügbar')+'</span>':'';
  var models=(status&&status.models||[]).map(function(model){return '<option value="'+esc(model.id)+'"'+(model.id===s.copilotModel?' selected':'')+'>'+esc(model.name||model.id)+'</option>';}).join('');
  var shellAllowed=!!(capabilities&&capabilities.checksEnabled);
  return '<section class="ds-card ds-engine"><h4>'+icon('smart_toy')+'Umsetzung durch</h4><div class="ds-settings-grid">'
    +'<label class="ds-field"><span>KI für die Umsetzung</span><select data-ds-field="setting-engine"'+(locked?' disabled':'')+'>'
    +'<option value="dashboard"'+(copilot?'':' selected')+'>Dashboard-KI ('+esc(providerLabel())+') – Änderungsblöcke</option>'
    +'<option value="copilot"'+(copilot?' selected':'')+'>GitHub Copilot – Agent bearbeitet die Arbeitskopie</option></select></label>'
    +(copilot?'<label class="ds-field"><span>Copilot-Modell</span><select data-ds-field="setting-copilotModel"><option value="">Standard (auto)</option>'+models+'</select></label>'
      +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-agentShell"'+(s.agentShell&&shellAllowed?' checked':'')+(shellAllowed?'':' disabled')+'><span>Copilot darf auf dem Server Befehle ausführen und aktiv prüfen (Tests, Build, lokale Server, Vorschauseiten'+(capabilities&&capabilities.copilotBrowser?', Browser':'')+') – in Umsetzung und Prüfung'+(shellAllowed?'':' (erfordert PROJECT_DASHBOARD_DEV_CHECKS=1)')+'</span></label>'
      +'<label class="ds-check"><input type="checkbox" data-ds-field="setting-copilotAgents"'+(s.copilotAgents!==false?' checked':'')+(locked?' disabled':'')+'><span>Spezialisierte Agents einsetzen (Implementer, Debugger, Reviewer mit Browser- und Security-Subagents, nach github/awesome-copilot)</span></label>':'')
    +'</div>'+(copilot&&s.copilotAgents!==false?renderCopilotAgents(status):'')
    +(copilot?'<p class="ds-engine-status">'+state+(status&&!copilotStatusLoading?' <button type="button" class="btn btn-secondary btn-sm" data-ds-action="copilot-recheck">'+icon('refresh')+'Erneut prüfen</button>':'')+'</p>'
      +'<p class="ds-hint">'+icon('info')+'Planung, Prüfung und Abschluss laufen weiter mit der Dashboard-KI. Copilot liest und bearbeitet nur Dateien der Arbeitskopie (keine .env/Schlüssel, kein Git, kein Web); Commit und Push übernimmt das Dashboard.</p>':'')
    +'</section>';
}

// Specialised agents reported by the server: which phase each leads and where it helps as subagent.
function renderCopilotAgents(status){
  var agents=status&&status.agents||[];
  if(!agents.length)return status?'<p class="ds-hint">'+icon('info')+'Keine Agent-Dateien gefunden (copilot_agents/*.agent.md) – Copilot arbeitet mit dem Standard-Agenten.</p>':'';
  function roles(list){return (list||[]).map(function(role){return COPILOT_ROLE_LABELS[role]||role;}).join(', ');}
  return '<ul class="ds-agent-list">'+agents.map(function(agent){
    var lead=roles(agent.primary),helper=roles(agent.subagent);
    return '<li><span class="ds-agent-name">'+icon('smart_toy')+esc(agent.displayName||agent.name)+'</span>'
      +(lead?'<span class="ds-agent-role is-lead">leitet '+esc(lead)+'</span>':'')
      +(helper?'<span class="ds-agent-role">Subagent: '+esc(helper)+(agent.browser?' · mit Browser':'')+'</span>':'')
      +'<span class="ds-agent-desc">'+esc(agent.description||'')+'</span></li>';
  }).join('')+'</ul>';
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
  var kind=taskKind(session);
  var html='<div class="ds-stage-intro">'+icon('troubleshoot')+'<div><h3>'+esc(stageTitle(session,STAGES[1]))+(kind?' · '+esc(TASK_KINDS[kind].label):'')+'</h3><p>Die KI verarbeitet Projektdaten, Projektwissen und Code und ordnet den Auftrag ein. Jede Phase zeigt live, welche Dateien gelesen und welche Informationen verwendet werden.</p></div></div>'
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
    +(session.plan&&!running?'<button type="button" class="btn btn-primary" data-ds-action="stage" data-stage="plan">'+icon('checklist')+esc(kind==='review'?'Zu den Befunden':kind==='change'?'Zur Änderung':'Zum Plan')+'</button>':'')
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
    var meta=stepTypeMeta(step.type);
    var count=function(list){return list.length?'<b class="ds-sec-count">'+list.length+'</b>':'';};
    return '<li class="ds-step-card is-'+esc(step.status)+'"'+attr+stepColorStyle(step)+'>'
      +'<div class="ds-step-card-head"><span class="ds-step-num">'+(index+1)+'</span>'
      +'<label class="ds-type-chip ds-type-select" style="--chip-color:'+legendColor(meta.color)+'" title="Schritt-Typ">'+icon(meta.icon)
      +'<select data-ds-field="step-type" aria-label="Schritt-Typ"'+attr+dis+'>'+STEP_TYPES.map(function(type){return '<option value="'+type+'"'+(type===step.type?' selected':'')+'>'+esc(stepTypeMeta(type).label)+'</option>';}).join('')+'</select></label>'
      +'<input type="text" class="ds-step-title-input" data-ds-field="step-title" aria-label="Titel des Schritts"'+attr+' value="'+esc(step.title)+'"'+dis+'>'
      +(step.estimateMinutes?'<span class="ds-step-estimate" title="Geschätzter Aufwand">'+icon('schedule')+'~'+esc(formatMinutes(step.estimateMinutes))+'</span>':'')
      +(step.status!=='pending'?stepBadge(step.status):'')
      +'<span class="ds-step-tools">'
      +(editable?iconButton('step-ai','auto_awesome','Schritt mit KI überarbeiten',attr)+iconButton('step-up','arrow_upward','Nach oben',attr+(index?'':' disabled'))+iconButton('step-down','arrow_downward','Nach unten',attr+(index<plan.steps.length-1?'':' disabled'))+iconButton('step-delete','delete','Schritt entfernen',attr):'')
      +'</span></div>'
      +(stepAiOpen[step.id]&&editable?'<div class="ds-inline-ai"><input type="text" id="ds-step-ai-'+esc(step.id)+'" placeholder="z. B. Validierung ergänzen und in zwei Funktionen aufteilen"><button type="button" class="btn btn-secondary" data-ds-action="refine-step"'+attr+'>'+icon('auto_awesome')+'KI überarbeiten</button></div>':'')
      +'<label class="ds-field ds-sec">'+sectionLabel('blue','description','Was wird gemacht?')+'<textarea rows="3" data-ds-field="step-description"'+attr+dis+'>'+esc(step.description)+'</textarea></label>'
      +'<div class="ds-step-grid">'
      +'<label class="ds-field ds-sec">'+sectionLabel('cyan','folder_open','Dateien',count(step.files))+'<textarea rows="3" class="ds-mono" placeholder="Ein Pfad pro Zeile" data-ds-field="step-files"'+attr+dis+'>'+esc(lines(step.files))+'</textarea></label>'
      +'<label class="ds-field ds-sec">'+sectionLabel('green','task_alt','Fertig, wenn …',count(step.acceptance))+'<textarea rows="3" placeholder="Ein Kriterium pro Zeile" data-ds-field="step-acceptance"'+attr+dis+'>'+esc(lines(step.acceptance))+'</textarea></label>'
      +'</div><div class="ds-step-grid">'
      +'<label class="ds-field ds-sec">'+sectionLabel('purple','commit','Commit-Nachricht')+'<input type="text" class="ds-mono" data-ds-field="step-commitMessage"'+attr+' value="'+esc(step.commitMessage)+'"'+dis+'></label>'
      +'<label class="ds-field ds-sec">'+sectionLabel('yellow','lightbulb','Hinweis an die KI (optional)')+'<input type="text" placeholder="z. B. bestehende Hilfsfunktion wiederverwenden" data-ds-field="step-note"'+attr+' value="'+esc(step.note||'')+'"'+dis+'></label>'
      +'</div>'
      +(step.lastError?'<p class="ds-error ds-step-alert">'+icon('error')+esc(step.lastError)+'</p>':'')
      +'</li>';
  }).join('');
  var executionStarted=!!session.execution;
  var kind=plan.kind||'feature',hasSteps=plan.steps.length>0,dis=lockedPlan?' disabled':'';
  var intro={
    feature:['checklist','Implementierungsplan prüfen & anpassen','Alle Felder sind editierbar. Schritte lassen sich umsortieren, ergänzen oder einzeln mit KI verfeinern. Änderungen werden automatisch gespeichert.'],
    change:['bolt','Direkte Änderung','Der Auftrag wird ohne Feature-Planung als eine Änderung umgesetzt. Beschreibung und Dateien lassen sich vor dem Start anpassen; bei Bedarf weitere Schritte ergänzen.'],
    review:['rule','Prüfergebnis & Befunde',hasSteps?'Die KI hat Befunde ermittelt und Überarbeitungsschritte vorgeschlagen. Schritte anpassen, entfernen oder ohne Änderungen abschließen.':'Die KI hat den Code geprüft. Befunde lassen sich als Umsetzungsschritte übernehmen – oder die Prüfung wird ohne Code-Änderungen abgeschlossen.']
  }[kind]||[];
  var findingsHtml=plan.findings.length||kind==='review'?'<section class="ds-card ds-review-findings"><h4>'+icon('rule')+'Befunde ('+plan.findings.length+')</h4>'
    +(plan.findings.length?'<ul class="ds-findings-list">'+plan.findings.map(function(item){
      return '<li class="is-'+esc(item.severity)+'"><span class="ds-chip">'+esc(SEVERITY_LABELS[item.severity]||item.severity)+'</span><div><strong>'+esc(item.title)+'</strong>'
        +(item.detail?'<p>'+esc(item.detail)+'</p>':'')+(item.recommendation?'<p><em>Empfehlung:</em> '+esc(item.recommendation)+'</p>':'')
        +(item.files.length?'<small>'+item.files.map(function(path){return '<code>'+esc(path)+'</code>';}).join(' ')+'</small>':'')+'</div></li>';
    }).join('')+'</ul>':'<p>'+icon('check_circle')+'Keine Befunde – kein Änderungsbedarf erkannt.</p>')
    +(!hasSteps&&plan.findings.length&&!running?'<div class="ds-actions-inline"><button type="button" class="btn btn-secondary" data-ds-action="findings-to-steps">'+icon('auto_awesome')+'Befunde als Umsetzungsschritte übernehmen</button></div>':'')
    +'</section>':'';
  var listsHtml='<div class="ds-plan-lists">'
    +'<label class="ds-field"><span>'+icon('flag')+'Ziele</span><textarea rows="4" data-ds-field="plan-goals"'+(lockedPlan?' disabled':'')+'>'+esc(lines(plan.goals))+'</textarea></label>'
    +'<label class="ds-field"><span>'+icon('lightbulb')+'Annahmen</span><textarea rows="4" data-ds-field="plan-assumptions"'+(lockedPlan?' disabled':'')+'>'+esc(lines(plan.assumptions))+'</textarea></label>'
    +'<label class="ds-field"><span>'+icon('warning')+'Risiken</span><textarea rows="4" data-ds-field="plan-risks"'+(lockedPlan?' disabled':'')+'>'+esc(lines(plan.risks))+'</textarea></label>'
    +'</div>';
  return '<div class="ds-stage-intro">'+icon(intro[0])+'<div><h3>'+esc(intro[1])+'</h3><p>'+esc(intro[2])+'</p></div></div>'
    +'<section class="ds-card ds-plan-head">'
    +'<label class="ds-field"><span>Titel</span><input type="text" data-ds-field="plan-title" value="'+esc(plan.title)+'"'+dis+'></label>'
    +'<label class="ds-field"><span>'+(kind==='review'?'Prüfergebnis':kind==='change'?'Verständnis der KI':'Zusammenfassung & Vorgehen')+'</span><textarea rows="'+(kind==='change'?2:4)+'" data-ds-field="plan-summary"'+dis+'>'+esc(plan.summary)+'</textarea></label>'
    +(kind==='feature'?listsHtml:'<details class="ds-plan-more" data-ds-keep="plan-lists"><summary>'+icon('tune')+'Ziele, Annahmen & Risiken</summary>'+listsHtml+'</details>')
    +'</section>'
    +findingsHtml
    +(hasSteps?'<div class="ds-plan-meta"><span>'+icon('format_list_numbered')+plan.steps.length+' Schritte</span>'+(minutes?'<span>'+icon('schedule')+'ca. '+formatDuration(minutes*60000)+'</span>':'')+'<span>'+icon('fork_right')+esc(session.settings.baseBranch)+' → '+esc(session.settings.workBranch)+'</span>'+(plan.model?'<span>'+icon('smart_toy')+esc(plan.model)+'</span>':'')+'</div>'
    +stepTypeLegend(plan.steps)+'<ol class="ds-step-cards">'+stepsHtml+'</ol>':'')
    +(running?'':'<button type="button" class="btn btn-secondary ds-add-step" data-ds-action="step-add">'+icon('add')+'Schritt hinzufügen</button>')
    +'<section class="ds-card"><h4>'+icon('auto_awesome')+'Plan mit KI überarbeiten</h4><textarea id="ds-plan-instruction" rows="3" placeholder="z. B. Bitte zuerst die Datenbank-Migration, Tests für jede API ergänzen und den UI-Teil in zwei Schritte aufteilen."'+(running?' disabled':'')+'></textarea>'
    +'<div class="ds-actions-inline"><button type="button" class="btn btn-secondary" data-ds-action="revise-plan"'+(running?' disabled':'')+'>'+icon('auto_awesome')+'Plan überarbeiten lassen</button></div></section>'
    +'<section class="ds-card"><h4>'+icon('sticky_note_2')+'Erkenntnisse & Notizen</h4><textarea rows="4" data-ds-field="notes" placeholder="Eigene Erkenntnisse, Entscheidungen und Rückfragen zu dieser Planung – werden mit der Sitzung gespeichert und im Entwicklungsprotokoll übernommen.">'+esc(session.notes)+'</textarea></section>'
    +(plan.revisions.length?'<details class="ds-card" data-ds-keep="revisions"><summary>'+icon('history')+'Änderungsverlauf ('+plan.revisions.length+')</summary><ul class="ds-revisions">'+plan.revisions.slice().reverse().map(function(item){return '<li><small>'+esc(formatDateTime(item.at))+' · '+(item.by==='ki'?'KI':'Nutzer')+'</small>'+esc(item.text)+'</li>';}).join('')+'</ul></details>':'')
    +'<footer class="ds-actions">'
    +(running?'<button type="button" class="btn btn-secondary" data-ds-action="stop">'+icon('stop_circle')+'Stoppen</button>':'')
    +(!executionStarted&&!running?'<button type="button" class="btn btn-secondary" data-ds-action="start-planning">'+icon('refresh')+(kind==='feature'?'Neu planen':'Neu analysieren')+'</button>':'')
    +'<button type="button" class="btn btn-secondary" data-ds-action="save">'+icon('save')+'Speichern</button>'
    +(kind==='review'&&!executionStarted&&!running?'<button type="button" class="btn '+(hasSteps?'btn-secondary':'btn-primary')+'" data-ds-action="complete-no-changes">'+icon('task_alt')+'Ohne Änderungen abschließen</button>':'')
    +(!running&&hasSteps?'<button type="button" class="btn btn-primary" data-ds-action="start-execution">'+icon('rocket_launch')+(executionStarted?'Umsetzung fortsetzen':kind==='change'?'Änderung umsetzen':'Umsetzung starten')+'</button>':'')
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
    var phases=step.phases||[];
    var body='';
    if(expanded){
      body+='<div class="ds-exec-body">';
      if(phases.length)body+='<ol class="ds-pipeline" aria-label="Ablauf des Schritts">'+phases.map(function(phase){
        var duration=phase.startedAt?formatDuration((phase.finishedAt||Date.now())-phase.startedAt):'';
        return '<li class="ds-pipe is-'+esc(phase.status)+'" title="'+esc(phase.detail||phase.title)+'"><span class="ds-pipe-dot">'+icon(stepStatusIcon(phase.status),phase.status==='active'?'ds-spin':'')+'</span>'
          +'<span class="ds-pipe-text"><strong>'+esc(phase.title)+'</strong>'+(phase.detail?'<small>'+esc(clip(phase.detail,70))+'</small>':duration&&phase.status!=='pending'?'<small>'+esc(duration)+'</small>':'')+'</span></li>';
      }).join('')+'</ol>';
      if(step.lastError)body+='<div class="ds-exec-box is-error">'+sectionLabel('red','error','Fehler')+'<p>'+esc(step.lastError)+'</p></div>';
      if(step.summary)body+='<div class="ds-exec-box is-result">'+sectionLabel(step.status==='skipped'?'yellow':'green','smart_toy','Ergebnis der KI')+'<p>'+esc(step.summary)+'</p></div>';
      body+='<div class="ds-exec-grid">'
        +'<div class="ds-exec-box">'+sectionLabel('blue','description','Was wird gemacht?')+'<p class="ds-exec-desc">'+esc(step.description||'–')+'</p></div>'
        +(step.acceptance.length?'<div class="ds-exec-box">'+sectionLabel('green','task_alt','Fertig, wenn …')+'<ul class="ds-checklist">'+step.acceptance.map(function(item){
          return '<li class="'+(step.status==='done'?'is-met':'')+'">'+icon(step.status==='done'?'check_circle':'radio_button_unchecked')+'<span>'+esc(item)+'</span></li>';
        }).join('')+'</ul></div>':'')
        +'</div>';
      if(step.edits&&step.edits.length)body+='<div class="ds-exec-box">'+sectionLabel('cyan','folder_open','Geänderte Dateien','<b class="ds-sec-count">'+step.edits.length+'</b>')+'<ul class="ds-op-list">'+step.edits.map(function(edit){
        var op=EDIT_OP_META[edit.op]||EDIT_OP_META.replace;
        return '<li style="--chip-color:'+legendColor(op.color)+'"><span class="ds-op-chip">'+icon(op.icon)+esc(op.label)+'</span><code>'+esc(edit.path)+'</code>'+(edit.lines?'<small>'+edit.lines+' Zeilen</small>':'')+'</li>';
      }).join('')+'</ul></div>';
      else if(step.files.length&&step.status!=='done')body+='<div class="ds-exec-box">'+sectionLabel('cyan','folder_open','Geplante Dateien','<b class="ds-sec-count">'+step.files.length+'</b>')+'<p class="ds-file-chips">'+step.files.map(function(path){return '<code>'+esc(path)+'</code>';}).join('')+'</p></div>';
      if(step.diff&&step.diff.patch)body+='<details class="ds-diff-wrap" data-ds-keep="diff-'+esc(step.id)+'"><summary>'+icon('difference')+'Diff: <span class="ds-diffstat"><span class="is-add">+'+step.diff.added+'</span> <span class="is-del">−'+step.diff.removed+'</span></span> in '+step.diff.files.length+' Dateien'+(step.diff.patchTruncated?' (gekürzt)':'')+'</summary>'+renderDiff(step.diff.patch)+'</details>';
      if(step.output)body+='<details class="ds-diff-wrap" data-ds-keep="out-'+esc(step.id)+'"><summary>'+icon('data_object')+'KI-Rohantwort</summary><pre class="ds-raw">'+esc(step.output)+'</pre></details>';
      if(!runner&&(step.status==='failed'||step.status==='pending'))body+='<div class="ds-actions-inline">'
        +(step.status==='failed'?'<button type="button" class="btn btn-primary" data-ds-action="retry-step"'+attr+'>'+icon('refresh')+'Schritt wiederholen</button>':'')
        +'<button type="button" class="btn btn-secondary" data-ds-action="skip-step"'+attr+'>'+icon('skip_next')+'Überspringen</button>'
        +'<button type="button" class="btn btn-secondary" data-ds-action="stage" data-stage="plan">'+icon('edit')+'Schritt bearbeiten</button></div>';
      body+='</div>';
    }
    var phasesDone=phases.filter(function(phase){return phase.status==='done'||phase.status==='skipped';}).length;
    var fileCount=step.diff?step.diff.files.length:step.files.length;
    var mini=step.status==='running'&&phases.length?'<span class="ds-exec-mini" title="'+phasesDone+' von '+phases.length+' Teilschritten"><span style="width:'+Math.round(phasesDone/phases.length*100)+'%"></span></span>':'';
    return '<li class="ds-exec-step is-'+esc(step.status)+(expanded?' is-expanded':'')+'"'+stepColorStyle(step)+'>'
      +'<div class="ds-exec-head"><button type="button" class="ds-exec-toggle" data-ds-action="toggle-step"'+attr+' aria-expanded="'+expanded+'">'
      +'<span class="ds-exec-icon">'+icon(stepStatusIcon(step.status),step.status==='running'?'ds-spin':'')+'</span>'
      +'<span class="ds-exec-title"><span class="ds-exec-name"><span class="ds-exec-num">'+(index+1)+'</span>'+esc(step.title)+'</span>'
      +'<span class="ds-exec-meta">'+typeChip(step.type)+stepBadge(step.status)
      +(step.attempts>1?'<span class="ds-meta-chip" style="--chip-color:'+legendColor('yellow')+'">'+icon('replay')+step.attempts+' Versuche</span>':'')
      +(fileCount?'<span class="ds-meta-chip" style="--chip-color:'+legendColor('cyan')+'">'+icon('folder_open')+fileCount+(fileCount===1?' Datei':' Dateien')+'</span>':'')
      +mini+'</span></span></button>'
      +(step.commit?'<a class="ds-sha" href="'+esc(step.commit.url)+'" target="_blank" rel="noopener noreferrer" title="Commit auf GitHub öffnen">'+icon(step.commit.pushed?'cloud_done':'commit')+esc(step.commit.sha.slice(0,7))+'</a>':'')
      +(step.diff?'<span class="ds-diffstat"><span class="is-add">+'+step.diff.added+'</span> <span class="is-del">−'+step.diff.removed+'</span></span>':'')
      +'<span class="ds-exec-time">'+(step.status==='running'?'<span data-ds-since="'+step.startedAt+'">'+duration+'</span>':esc(duration))+'</span>'
      +iconButton('toggle-step',expanded?'expand_less':'expand_more',expanded?'Details ausblenden':'Details anzeigen',attr)+'</div>'+body+'</li>';
  }).join('');
  var controls='';
  if(running){
    controls='<button type="button" class="btn btn-secondary" data-ds-action="pause"'+(runner.pauseRequested?' disabled':'')+'>'+icon('pause_circle')+(runner.pauseRequested?'Pausiert nach diesem Schritt …':'Nach diesem Schritt pausieren')+'</button>'
      +'<button type="button" class="btn btn-secondary ds-danger" data-ds-action="stop">'+icon('stop_circle')+'Sofort stoppen</button>';
  }else if(session.status==='verifying'){
    controls='<button type="button" class="btn btn-primary" data-ds-action="stage" data-stage="verify">'+icon('bug_report')+'Zur Prüfung</button>';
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
    +stepTypeLegend(plan.steps)+'<ol class="ds-exec-steps">'+stepsHtml+'</ol>'
    +'<footer class="ds-actions">'+controls+'</footer>';
}

var BROWSER_STEP_ICONS={passed:'check_circle',failed:'error',running:'progress_activity',pending:'radio_button_unchecked',skipped:'remove_circle'};

var BROWSER_STEP_LABELS={passed:'bestanden',failed:'fehlgeschlagen',running:'läuft',pending:'ausstehend',skipped:'übersprungen'};

function browserStepsHtml(steps){
  if(!(steps||[]).length)return '<li class="is-empty">'+icon('info')+'<span>Noch keine Browser-Schritte.</span></li>';
  return steps.map(function(step){
    var meta=BROWSER_ACTION_META[step.action]||{label:step.action,icon:'touch_app'};
    var detail=step.expected?'„'+clip(step.expected,120)+'“':step.value?(step.action==='wait'||step.action==='press'?clip(step.value,40):'„'+clip(step.value,80)+'“'):'';
    return '<li class="is-'+esc(step.status)+'" title="'+esc(BROWSER_STEP_LABELS[step.status]||step.status)+'">'
      +'<span class="ds-bstep-state">'+icon(BROWSER_STEP_ICONS[step.status]||'radio_button_unchecked',step.status==='running'?'ds-spin':'')+'</span>'
      +'<span class="ds-bstep-body"><span class="ds-bstep-head"><span class="ds-bstep-num">'+((Number(step.index)||0)+1)+'</span>'
      +'<span class="ds-bstep-action">'+icon(meta.icon)+esc(meta.label)+'</span>'
      +(step.target?'<code title="'+esc(step.target)+'">'+esc(clip(step.target,70))+'</code>':'')
      +(detail?'<span class="ds-bstep-value">'+esc(detail)+'</span>':'')+'</span>'
      +(step.description?'<small>'+esc(step.description)+'</small>':'')
      +(step.error?'<small class="ds-error-text">'+icon('error')+esc(clip(step.error,400))+'</small>':'')+'</span>'
      +(step.durationMs?'<em>'+(step.durationMs<1000?step.durationMs+' ms':(Math.round(step.durationMs/100)/10).toLocaleString('de-DE')+' s')+'</em>':'')+'</li>';
  }).join('');
}

function browserSummaryHtml(steps){
  var counts={passed:0,failed:0,skipped:0,pending:0,running:0};
  (steps||[]).forEach(function(step){counts[step.status]=(counts[step.status]||0)+1;});
  var total=(steps||[]).length;
  if(!total)return '';
  return '<div class="ds-bsummary"><div class="ds-bsummary-bar">'
    +['passed','failed','skipped','running'].map(function(key){return counts[key]?'<span class="is-'+key+'" style="width:'+(counts[key]/total*100)+'%"></span>':'';}).join('')+'</div>'
    +'<span>'+counts.passed+'/'+total+' bestanden'+(counts.failed?' · '+counts.failed+' fehlgeschlagen':'')+(counts.skipped?' · '+counts.skipped+' übersprungen':'')+'</span></div>';
}

// Updates the scenario steps in the side panel without re-rendering the whole window.
function renderLiveBrowser(session){
  if(typeof document==='undefined'||!ui.open||ui.minimized||ui.sessionId!==session.id)return;
  var live=session.liveBrowser;
  if(!live)return;
  var steps=document.getElementById('ds-browser-steps');
  if(!steps){render();return;}
  steps.innerHTML=browserStepsHtml(live.steps);
  var summary=document.getElementById('ds-browser-summary');
  if(summary)summary.innerHTML=browserSummaryHtml(live.steps);
  var issues=document.getElementById('ds-browser-issues');
  if(issues)issues.innerHTML=browserIssuesHtml(live);
}

function browserIssuesHtml(data){
  var items=[];
  (data.pageErrors||[]).slice(0,8).forEach(function(text){items.push('<li class="is-error">'+icon('error')+'JavaScript: '+esc(clip(text,240))+'</li>');});
  (data.console||[]).slice(0,8).forEach(function(item){items.push('<li class="is-'+(item.type==='error'?'error':'warn')+'">'+icon('terminal')+'Konsole ('+esc(item.type)+'): '+esc(clip(item.text,240))+'</li>');});
  (data.network||[]).slice(0,8).forEach(function(item){items.push('<li class="is-warn">'+icon('wifi_off')+esc(item.method)+' '+esc(clip(item.url,160))+' → '+esc(item.status||item.error||'Fehler')+'</li>');});
  return items.join('');
}

function scenarioPanel(session,round){
  var live=session.liveBrowser&&isRunning(session)&&round&&round.status==='running'?session.liveBrowser:null;
  var result=round&&round.browser&&round.browser.result;
  var data=live||result;
  if(!data&&!(round&&round.browser))return '';
  // Planned but never run (e.g. the server did not start): show the plan instead of an endless spinner.
  var notRun=!data&&round.status!=='running';
  data=data||{steps:round.browser.steps.map(function(step,index){return plannedBrowserStep(step,index);})};
  var failedFrames=result?result.steps.filter(function(step){return step.frame;}):[];
  return '<section class="ds-side-sec"><h5>'+icon('travel_explore')+'Browser-Szenario'+(live?'<span class="ds-live-badge">'+icon('fiber_manual_record')+'LIVE</span>':'')+'</h5>'
    +'<p class="ds-side-sub">'+esc(round.browser.name)+(live?' · läuft im Live-Browser':'')+'</p>'
    +(notRun?'<p class="ds-hint">'+icon('block')+'Szenario wurde nicht ausgeführt'+(round.error?': '+esc(clip(round.error,200)):'.')+'</p>':'')
    +(result&&result.error?'<p class="ds-error">'+icon('error')+esc(result.error)+'</p>':'')
    +'<div id="ds-browser-summary">'+browserSummaryHtml(data.steps)+'</div>'
    +'<ol id="ds-browser-steps" class="ds-browser-steps">'+browserStepsHtml(data.steps)+'</ol>'
    +'<ul id="ds-browser-issues" class="ds-browser-issues">'+browserIssuesHtml(data)+'</ul>'
    +(failedFrames.length?'<details data-ds-keep="browser-fails"><summary>'+icon('photo_library')+'Screenshots fehlgeschlagener Schritte ('+failedFrames.length+')</summary><div class="ds-browser-shots">'
      +failedFrames.map(function(step){return '<figure><img src="'+esc(step.frame)+'" alt=""><figcaption>Schritt '+(step.index+1)+': '+esc(clip(step.error||'',140))+'</figcaption></figure>';}).join('')+'</div></details>':'')
    +'</section>';
}

function testsPanel(round){
  if(!round||!round.tests.length)return '';
  var passed=round.tests.filter(function(test){return test.passed;}).length;
  return '<section class="ds-side-sec"><h5>'+icon('api')+'Funktionstests <span class="ds-count">'+passed+'/'+round.tests.length+'</span></h5><ul class="ds-tests">'
    +round.tests.map(function(test){
      var state=!test.result?'pending':test.passed?'passed':'failed';
      return '<li class="is-'+state+'"><details data-ds-keep="test-'+esc(round.id)+'-'+esc(test.id)+'"><summary>'+icon(BROWSER_STEP_ICONS[state]||'radio_button_unchecked')
        +'<span class="ds-test-main"><code>'+esc(test.method)+' '+esc(test.path)+'</code><span class="ds-test-name">'+esc(test.name)+'</span></span>'
        +(test.result?'<span class="ds-test-status">HTTP '+esc(test.result.status||'–')+' · '+esc(test.result.durationMs)+' ms</span>':'')+'</summary>'
        +(test.failures&&test.failures.length?'<p class="ds-error">'+icon('error')+esc(test.failures.join(' · '))+'</p>':'')
        +'<div class="ds-test-detail"><div><span>Anfrage</span><pre>'+esc(test.method+' '+test.path+(test.body!==null&&test.body!==undefined?'\n\n'+(typeof test.body==='string'?test.body:JSON.stringify(test.body,null,2)):''))+'</pre></div>'
        +'<div><span>Erwartung</span><pre>'+esc(JSON.stringify(test.expect,null,2))+'</pre></div>'
        +(test.result?'<div class="ds-test-response"><span>Antwort'+(test.result.contentType?' ('+esc(test.result.contentType)+')':'')+'</span><pre>'+esc(test.result.error||test.result.body||'(leer)')+'</pre></div>':'')
        +'</div></details></li>';
    }).join('')+'</ul></section>';
}

// Prüfrunde, scenario steps and function tests sit in the side panel next to the live view, above KI-Live-Ausgabe.
function renderRoundPanel(session){
  var round=currentRound(session);
  if(!round)return '';
  var status=round.status==='running'?['active','läuft']:round.status==='done'?['ok','abgeschlossen']:round.status==='stopped'?['warn','gestoppt']:['error','fehlgeschlagen'];
  return '<details class="ds-round" data-ds-keep="side-round" open><summary>'+icon(round.kind==='marks'?'auto_fix_high':'fact_check')
    +(round.kind==='marks'?'Korrekturen zu Markierungen':'Prüfrunde '+round.n)+'<span class="ds-round-state is-'+status[0]+'">'+status[1]+'</span></summary>'
    +'<div class="ds-round-body" data-ds-scroll="round">'
    +renderPhaseList(round.phases)+(round.error?'<p class="ds-error">'+icon('error')+esc(round.error)+'</p>':'')
    +(round.fixCommit?'<p class="ds-hint">'+icon('commit')+'Korrekturen: <a class="ds-sha" href="'+esc(round.fixCommit.url)+'" target="_blank" rel="noopener noreferrer">'+esc(round.fixCommit.sha.slice(0,7))+'</a></p>':'')
    +scenarioPanel(session,round)
    +testsPanel(round)
    +'</div></details>'
    +'<div class="ds-split is-horizontal" data-ds-split="round" role="separator" tabindex="0" aria-orientation="horizontal" aria-label="Höhe der Prüfrunde ändern (Pfeiltasten, Doppelklick setzt zurück)" title="Ziehen, um die Größe zu ändern – Doppelklick setzt zurück"></div>';
}

function renderFindings(session,round){
  if(!round||!round.findings.length)return round&&round.status==='done'?'<section class="ds-card ds-findings"><p class="ds-kp-state is-ok">'+icon('check_circle')+esc(round.summary||'Keine Befunde.')+'</p></section>':'';
  var busy=isRunning(session);
  var counts={accepted:0,rejected:0,pending:0,applied:0};
  round.findings.forEach(function(finding){if(finding.applied)counts.applied++;else counts[finding.decision]++;});
  var acceptable=round.findings.filter(function(finding){return finding.decision==='accepted'&&findingFixable(session,finding)&&!finding.applied;}).length;
  return '<section class="ds-card ds-findings"><h4>'+icon('bug_report')+'Befunde & Korrekturvorschläge <span class="ds-count">'+round.findings.length+'</span></h4>'
    +(round.summary?'<p class="ds-kp-summary">'+esc(round.summary)+'</p>':'')
    +'<ol class="ds-kp-list">'+round.findings.map(function(finding){
      var attr=' data-finding-id="'+esc(finding.id)+'"';
      var state=finding.applied?'applied':finding.decision;
      return '<li class="ds-kp-item ds-finding is-'+state+'"><div class="ds-kp-head"><span class="ds-sev is-'+finding.severity+'">'+esc(SEVERITY_LABELS[finding.severity])+'</span>'
        +'<span class="ds-kp-target">'+esc(finding.title)+'</span><span class="ds-kp-decide">'
        +(finding.applied?'<span class="ds-applied">'+icon('task_alt')+'Korrigiert</span>'
          :findingFixable(session,finding)?'<button type="button" class="ds-kp-btn is-accept'+(finding.decision==='accepted'?' is-active':'')+'" data-ds-action="finding-accept"'+attr+(busy?' disabled':'')+'>'+icon(finding.edits.length?'check':'smart_toy')+(finding.edits.length?'Korrigieren':'Von Copilot beheben')+'</button>'
            +'<button type="button" class="ds-kp-btn is-reject'+(finding.decision==='rejected'?' is-active':'')+'" data-ds-action="finding-reject"'+attr+(busy?' disabled':'')+'>'+icon('close')+'Ablehnen</button>'
          :'<span class="ds-hint">ohne Korrektur</span>')
        +'</span></div>'
        +(finding.description?(finding.description.length>500
          ?'<details class="ds-kp-reason ds-long" data-ds-keep="fd-'+esc(finding.id)+'"><summary>'+icon('info')+esc(clip(finding.description,420))+' <span class="ds-more">mehr</span></summary><p>'+esc(finding.description)+'</p></details>'
          :'<p class="ds-kp-reason">'+icon('info')+esc(finding.description)+'</p>'):'')
        +(finding.evidence?'<p class="ds-kp-reason">'+icon('fact_check')+'<span><strong>Beleg:</strong> '+esc(finding.evidence)+'</span></p>':'')
        +(finding.applyError?'<p class="ds-error">'+icon('error')+'Nicht anwendbar: '+esc(finding.applyError)+'</p>':'')
        +finding.edits.map(function(edit,index){
          var editable=!finding.applied&&!busy;
          var value=edit.op==='write'?edit.content:edit.replace;
          return '<div class="ds-fix"><div class="ds-fix-file">'+icon(edit.op==='delete'?'delete':edit.op==='write'?'note_add':'edit')+'<code>'+esc(edit.path)+'</code></div>'
            +(edit.op==='delete'?'<p class="ds-hint">Datei wird gelöscht.</p>':'<div class="ds-kp-compare">'
            +(edit.op==='replace'&&edit.search?'<div class="ds-kp-old"><span>Bisher</span><pre>'+esc(edit.search)+'</pre></div>':'')
            +'<label class="ds-kp-new"><span>'+(edit.op==='write'?'Neue Datei':'Korrektur')+' <small>(bearbeitbar)</small>'+(value!==edit.original?' <em>bearbeitet</em>':'')+'</span>'
            +'<textarea rows="'+Math.min(14,Math.max(3,String(value||'').split('\n').length+1))+'" data-ds-field="finding-edit"'+attr+' data-edit-index="'+index+'"'+(editable?'':' disabled')+'>'+esc(value||'')+'</textarea></label></div>')
            +'</div>';
        }).join('')
        +'</li>';
    }).join('')+'</ol>'
    +'<div class="ds-actions-inline ds-kp-footer"><span class="ds-kp-counts"><span class="is-accepted">'+counts.accepted+' korrigieren</span><span class="is-rejected">'+counts.rejected+' abgelehnt</span><span class="is-pending">'+counts.pending+' offen</span>'+(counts.applied?'<span class="is-accepted">'+counts.applied+' korrigiert</span>':'')+'</span>'
    +'<button type="button" class="btn btn-primary" data-ds-action="findings-apply"'+(busy||!acceptable?' disabled':'')+'>'+icon('build')+'Korrekturen anwenden'+(session.verification.options.autoRecheck?' & erneut prüfen':'')+' ('+acceptable+')</button></div>'
    +'</section>';
}

/* ---------- live browser & marks ---------- */

var liveControllers={};
// Progress of the step-by-step connection check per session: {step, failed, error, doneAt}.
var liveChecks={};
var liveCheckTimer=null;
// Launching Chromium plus the browser's own navigation timeout (60 s) for slow first answers.
var LIVE_READY_WAIT_MS=100000;

var LIVE_CHECK_STEPS=[
  {id:'config',icon:'tune',title:'Startkonfiguration'},
  {id:'data',icon:'badge',title:'Testdaten & Zugänge'},
  {id:'server',icon:'dns',title:'Prüfserver gestartet'},
  {id:'respond',icon:'sync_alt',title:'Prüfserver antwortet'},
  {id:'db',icon:'database',title:'Testdatenbank verbunden'},
  {id:'browser',icon:'travel_explore',title:'Live-Browser verbunden'},
  {id:'page',icon:'web',title:'Seite geladen'},
  {id:'frame',icon:'live_tv',title:'Live-Bild übertragen'}
];

function seconds(ms){return ms<1000?Math.round(ms)+' ms':(Math.round(ms/100)/10).toLocaleString('de-DE')+' s';}

// Pure: derives the state of every connection step from the start configuration, the test server and the live browser.
function liveCheckSteps(input){
  var runtime=input.runtime||{},rt=input.rt||{state:'unknown'},check=input.check||{},live=input.live;
  var phase=rt.phase||rt.state;
  var result={};
  if(check.step==='config')result.config=['active','Startbefehl wird ermittelt (KI-Vorschlag oder Dateibaum) …'];
  else if(check.failed==='config')result.config=['error',check.error||'Kein Startbefehl ermittelbar.'];
  else if(runtime.startCommand)result.config=['ok',clip(runtime.startCommand,90)];
  else result.config=['pending','Noch kein Startbefehl – wird beim Start ermittelt.'];

  var te=input.testEnv||{accounts:[]},accounts=(te.accounts||[]).length,accountText=accounts?' · '+accounts+' Testzugang'+(accounts===1?'':'/-zugänge'):'';
  var setupNeeded=!!(runtime.setupCommand||runtime.setupScript);
  if(check.step==='data')result.data=['active','KI ermittelt Schema, Testdaten und Test-Logins …'];
  else if(phase==='preparing')result.data=['active','Testdaten und Zugänge werden angelegt'+(runtime.setupCommand?': '+clip(runtime.setupCommand,60):'')+' …'];
  else if(rt.setupState==='failed')result.data=['error',rt.error||'Vorbereitung fehlgeschlagen.'];
  else if(te.skipped)result.data=['warn','Ohne Testdaten gestartet – Vorbereitung fehlgeschlagen: '+clip(te.skipped.error,220)];
  else if(te.verified&&te.verified.results.some(function(item){return !item.ok;})){
    var bad=te.verified.results.filter(function(item){return !item.ok;});
    result.data=['warn',bad.length+'/'+te.verified.results.length+' Test-Logins schlagen fehl ('+bad.map(function(item){return item.username+': HTTP '+(item.status||'–');}).join(', ')+')'];
  }
  else if(te.verified&&(rt.setupState==='done'||rt.setupState==='skipped'||rt.setupState==='none'))result.data=['ok',(rt.setupState==='done'?'Angelegt'+(rt.setupMs!==null&&rt.setupMs!==undefined?' in '+seconds(rt.setupMs):'')+' · ':'')+te.verified.results.length+'/'+te.verified.results.length+' Test-Logins geprüft'];
  else if(rt.setupState==='done')result.data=['ok','Angelegt'+(rt.setupMs!==null&&rt.setupMs!==undefined?' in '+seconds(rt.setupMs):'')+(rt.testdataSets?' · '+rt.testdataSets+' Testdatensatz/-sätze':'')+accountText];
  else if(rt.setupState==='skipped')result.data=['ok','Bereits vorbereitet (unverändert)'+accountText];
  else if(phase==='installing'&&setupNeeded)result.data=['pending','Wartet auf die Installation …'];
  else if(te.analyzedAt||accounts)result.data=[setupNeeded&&phase!=='running'&&phase!=='responding'?'pending':'ok',
    (setupNeeded?'Vorbereitung konfiguriert':'Keine Vorbereitung nötig')+accountText+(te.source?' ('+te.source+')':'')];
  else result.data=['pending','Wird beim Start ermittelt.'];

  if(phase==='installing')result.server=['active','Installation läuft'+(runtime.installCommand?': '+clip(runtime.installCommand,60):'')+' …'];
  else if(phase==='preparing')result.server=['active','Installiert – wartet auf die Vorbereitung …'];
  else if(phase==='starting')result.server=['active','Prozess läuft – wartet, bis der Port geöffnet wird …'];
  else if(phase==='responding'||phase==='running')result.server=['ok','Läuft isoliert auf 127.0.0.1:'+rt.port];
  else if(phase==='failed')result.server=['error',rt.error||'Der Prüfserver ist nicht gestartet.'];
  else if(check.step==='server')result.server=['active','Wird gestartet …'];
  else result.server=['pending','Nicht gestartet.'];

  if(phase==='running'){
    var answer=rt.readyStatus?'HTTP '+rt.readyStatus+' auf '+(rt.readyPath||runtime.readyPath||'/')+(rt.readyMs!==null&&rt.readyMs!==undefined?' nach '+seconds(rt.readyMs):''):'Erreichbar';
    result.respond=[rt.readyStatus>=500?'warn':'ok',answer];
  }else if(phase==='responding')result.respond=['active','Port offen – warte auf die erste Antwort. Entwicklungsserver brauchen beim ersten Aufruf oft etwas länger …'];
  else result.respond=['pending','–'];

  result.db=dbCheckState(rt,te,input.testdb);

  var status=live?live.status:'idle';
  if(status==='running')result.browser=live.connectionLost?['error','Verbindung zum Dashboard-Server unterbrochen – neuer Versuch läuft …']:['ok','Chromium auf dem Server ist verbunden.'];
  else if(status==='starting'||(check.step==='browser'&&status!=='failed'))result.browser=['active','Chromium wird gestartet …'];
  else if(status==='failed')result.browser=['error',live.error||check.error||'Live-Browser konnte nicht gestartet werden.'];
  else result.browser=['pending',status==='stopped'?'Beendet.':'Nicht gestartet.'];

  if(status==='running'&&live.phase==='loading'){
    var waited=live.loadSeconds||0;
    result.page=['active','Wartet auf die Antwort des Prüfservers'+(waited?' · '+waited+' s':'')+(waited>=3?' (max. '+(live.navTimeout||60)+' s)':'')+' …'];
  }else if(status==='running'&&live.phase==='error')result.page=['error',live.loadError||'Seite konnte nicht geladen werden.'];
  else if(status==='running'&&live.phase==='ready'){
    var page=(live.pageStatus?'HTTP '+live.pageStatus+' · ':'')+(live.url||'/')+(live.loadMs?' · '+seconds(live.loadMs):'');
    result.page=[live.pageStatus>=400?'warn':'ok',page];
  }else result.page=['pending','–'];

  if(status==='running')result.frame=live.framesSeen?['ok','Bild wird live übertragen.']:['active','Warte auf das erste Bild …'];
  else result.frame=['pending','–'];

  // The step that was running when the check aborted shows the reason, even before the server reported a state.
  if(check.failed&&result[check.failed]&&result[check.failed][0]!=='error')result[check.failed]=['error',check.error||'Fehlgeschlagen.'];

  return LIVE_CHECK_STEPS.map(function(step){
    return {id:step.id,icon:step.icon,title:step.title,state:result[step.id][0],detail:result[step.id][1]};
  });
}

function liveCheckInput(session){
  var v=ensureVerification(session);
  var controller=liveControllers[session.id];
  var td=ui.testdata[session.id];
  return {runtime:v.runtime,rt:v.runtimeState,check:liveChecks[session.id],live:controller?controller.info():null,testEnv:v.testEnv,
    testdb:td&&td.data?{config:td.data.config,connection:td.data.connection,probed:td.probedAt}:null};
}

function dbLabel(db){
  if(!db)return '';
  if(db.remotes&&db.remotes.length)return db.remotes.map(function(remote){return remote+(db.systems&&db.systems.length?'':'');}).join(', ')+(db.systems&&db.systems.length?' ('+db.systems.join(', ')+')':'');
  return (db.files||[]).join(', ');
}

// Whether the running instance really uses the test database (files/connections seen by the probe in the app).
function dbCheckState(rt,te,testdb){
  var phase=rt.phase||rt.state;
  if(phase!=='running')return ['pending',phase==='responding'||phase==='starting'?'Wird geprüft, sobald der Prüfserver läuft …':'–'];
  var db=rt.db||{},target=db.target||(testdb&&testdb.config&&testdb.config.target)||'';
  var loginsOk=te&&te.verified&&te.verified.results.length&&te.verified.results.every(function(item){return item.ok;});
  if(db.verdict==='outside')return ['error','Nutzt eine Datenbank außerhalb der Arbeitskopie: '+db.outside.join(', ')+' – mögliche Produktivdaten! Pfad bzw. DATABASE_URL auf die Testdatenbank setzen.'];
  if(db.verdict==='other')return ['error','Nutzt '+db.files.join(', ')+' statt der Testdatenbank '+target+' – Testdaten werden nicht gesehen.'];
  if(db.verdict==='remote')return ['warn','Verbunden mit '+dbLabel(db)+' – entfernte Datenbank, keine isolierte Testdatenbank.'];
  if(db.verdict==='connected')return ['ok','Nutzt '+(db.remotes&&db.remotes.length?dbLabel(db):(db.files||[]).join(', ')+' (SQLite)')+(target&&db.files.indexOf(target)!==-1?' = Testdatenbank':'')];
  if(db.verdict==='unconfirmed'){
    if(loginsOk)return ['ok','Test-Logins funktionieren – die Instanz liest die Testdatenbank '+target+'.'];
    return testdb&&testdb.probed?['warn','Kein Zugriff auf '+target+' beobachtet – nutzt die Anwendung eine andere Datenbank oder erst nach Anmeldung?']
      :['active','Warte auf den ersten Datenbankzugriff der Anwendung …'];
  }
  return ['ok','Keine Testdatenbank festgelegt und kein Datenbankzugriff beobachtet.'];
}

function renderLiveChecks(session){
  var steps=liveCheckSteps(liveCheckInput(session));
  var failedIndex=steps.findIndex(function(step){return step.state==='error';});
  var activeIndex=steps.findIndex(function(step){return step.state==='active';});
  var okCount=steps.filter(function(step){return step.state==='ok'||step.state==='warn';}).length;
  var summary=failedIndex!==-1?['error','error','Schritt '+(failedIndex+1)+' fehlgeschlagen: '+steps[failedIndex].title]
    :activeIndex!==-1?['active','progress_activity','Prüfe Schritt '+(activeIndex+1)+' von '+steps.length+': '+steps[activeIndex].title+' …']
    :okCount===steps.length?(steps.some(function(step){return step.state==='warn';})?['warn','warning','Verbunden – mit Hinweisen']:['ok','check_circle','Alles verbunden – die Anwendung kann live geprüft werden.'])
    :['pending','radio_button_unchecked','Noch nicht verbunden'];
  return '<div class="ds-conn-head is-'+summary[0]+'">'+icon(summary[1],summary[0]==='active'?'ds-spin':'')+'<span>'+esc(summary[2])+'</span>'
    +'<small>'+okCount+'/'+steps.length+'</small></div>'
    +'<ol class="ds-conn">'+steps.map(function(step,index){
      var stateIcon={ok:'check_circle',warn:'warning',error:'cancel',active:'progress_activity'}[step.state]||step.icon;
      return '<li class="ds-conn-step is-'+step.state+'" title="'+esc(step.title+': '+step.detail)+'">'
        +'<span class="ds-conn-icon">'+icon(stateIcon,step.state==='active'?'ds-spin':'')+'</span>'
        +'<span class="ds-conn-text"><strong><em>'+(index+1)+'</em>'+esc(step.title)+'</strong><small>'+esc(step.detail)+'</small></span></li>';
    }).join('')+'</ol>';
}

function updateLiveChecks(session){
  var box=typeof document!=='undefined'&&document.getElementById('ds-live-checks');
  if(box&&session&&box.getAttribute('data-session')===session.id)box.innerHTML=renderLiveChecks(session);
}

// Elapsed times of active steps tick while the check is visible.
function ensureLiveCheckTicker(){
  if(liveCheckTimer)return;
  liveCheckTimer=setInterval(function(){
    var box=document.getElementById('ds-live-checks');
    if(!box){clearInterval(liveCheckTimer);liveCheckTimer=null;return;}
    var session=sessions[box.getAttribute('data-session')];
    if(session&&box.querySelector('.ds-conn-step.is-active'))updateLiveChecks(session);
  },1000);
}

// The live poll carries the test server's state, so crashes show up without a separate poll.
function syncRuntimeFromLive(session,brief){
  if(!brief)return;
  var v=ensureVerification(session),current=v.runtimeState||{};
  if(current.state===brief.state&&(current.phase||current.state)===(brief.phase||brief.state)&&current.port===brief.port)return;
  if(isRunning(session)&&brief.state==='stopped')return;
  v.runtimeState=Object.assign({},current,runtimeStateOf(brief));
  if(brief.state==='failed'&&current.state==='running')log(session,'error','Prüfserver',brief.error||'Der Prüfserver hat sich beendet.');
  if(!isRunning(session))refreshRuntime(session);
  else render();
}

function liveController(session){
  if(typeof window==='undefined'||!window.DevLiveBrowser||typeof document==='undefined')return null;
  if(!liveControllers[session.id]){
    liveControllers[session.id]=window.DevLiveBrowser.create({
      sessionId:session.id,
      onStartRequest:function(){openLiveVerification(session);},
      onError:function(message){toast('Live-Browser: '+message,true);},
      onState:function(status,error){
        if(status==='failed'&&error)log(session,'error','Live-Browser',error);
        if(status==='running'){ensureVerification(session).liveUsed=true;scheduleSave(session);}
      },
      onInfo:function(info){syncRuntimeFromLive(session,info.runtime);updateLiveChecks(session);},
      onMark:function(mark){addMark(session,mark);}
    });
  }
  return liveControllers[session.id];
}

function mountLive(session){
  var host=document.getElementById('ds-live-host');
  var controller=host&&liveController(session);
  if(controller){controller.attach(host);controller.restoreView();}
  if(document.getElementById('ds-live-checks')){updateLiveChecks(session);ensureLiveCheckTicker();}
}

function liveAccountsStrip(session){
  var accounts=ensureVerification(session).testEnv.accounts;
  if(!accounts.length)return '';
  var shared=sharedLoginPath(accounts);
  function row(item){
    return '<div class="ds-live-acc" style="--acc:'+LEGEND_COLORS[roleColor(item.role)]+'"><span class="ds-acc-role" title="'+esc(item.note||item.role)+'">'+esc(item.role||'Zugang')+'</span>'
      +credential('person',item.username,'Benutzer')+credential('key',item.password,'Passwort')
      +(item.loginPath&&!shared?loginButton(item.loginPath,'Login'):'<span></span>')+'</div>';
  }
  var head=accounts.slice(0,3),rest=accounts.slice(3);
  return '<div class="ds-live-accounts"><div class="ds-live-accounts-head">'+icon('key')+'<strong>Testzugänge</strong><small>zum Anmelden im Live-Browser – kopieren und einfügen</small>'
    +(shared?loginButton(shared,'Login-Seite öffnen'):'')+'</div>'
    +'<div class="ds-live-acc-grid">'+head.map(row).join('')+'</div>'
    +(rest.length?'<details class="ds-acc-more" data-ds-keep="live-accounts-more"><summary>'+icon('expand_more')+rest.length+' weitere Zugänge</summary><div class="ds-live-acc-grid">'+rest.map(row).join('')+'</div></details>':'')
    +'</div>';
}

function renderLiveCard(session,caps){
  var available=caps.liveAvailable!==false&&caps.runtimeEnabled!==false;
  var running=isRunning(session);
  var controller=liveControllers[session.id];
  var connected=controller&&controller.status()==='running';
  return '<section class="ds-card ds-live-card"><h4>'+icon('travel_explore')+'Live-Browser'
    +(available?'<span class="ds-card-actions"><button type="button" class="btn btn-secondary" data-ds-action="live-connect"'+(running?' disabled':'')+'>'
      +icon(connected?'sync':'play_arrow')+(connected?'Verbindung erneut prüfen':'Prüfserver & Live-Browser starten')+'</button></span>':'')+'</h4>'
    +(available?'<div id="ds-live-checks" class="ds-live-checks" data-session="'+esc(session.id)+'" aria-live="polite">'+renderLiveChecks(session)+'</div>'
      +liveAccountsStrip(session)
      +'<div id="ds-live-host" class="ds-live-host"></div>'
      :'<p class="ds-hint">'+icon('info')+(caps.runtimeEnabled===false?'Nicht verfügbar, solange das Ausführen von Projektcode deaktiviert ist.':'Playwright ist auf dem Server nicht installiert (pip install playwright && python3 -m playwright install --with-deps chromium).')+'</p>')
    +'</section>';
}

function addMark(session,mark){
  var v=ensureVerification(session);
  if(v.marks.length>=20){toast('Höchstens 20 Markierungen – bitte erledigte entfernen.',true);return;}
  v.marks.push(Object.assign({id:uid(),at:nowIso(),status:'open'},mark));
  log(session,'info','Live-Browser','Markiert: '+mark.label+' ('+mark.selector+')'+(mark.note?' – '+clip(mark.note,160):'')+' auf '+(mark.url||'/')+'.');
  scheduleSave(session);
  render();
}

function renderMarks(session){
  var v=ensureVerification(session);
  if(!v.marks.length)return '';
  var open=v.marks.filter(function(mark){return mark.status!=='done';});
  var busy=isRunning(session);
  return '<section class="ds-card ds-marks"><h4>'+icon('flag')+'Markierte Elemente <span class="ds-count">'+open.length+' offen</span></h4><ul class="ds-mark-list">'
    +v.marks.map(function(mark){
      return '<li class="is-'+esc(mark.status)+'">'+(mark.shot?'<img src="'+esc(mark.shot)+'" alt="">':'<span class="ds-mark-noshot">'+icon('crop_free')+'</span>')
        +'<div><div class="ds-mark-head"><code>'+esc(mark.label)+'</code><small>'+esc(mark.url||'/')+' · '+esc(mark.viewport||'')+(mark.status==='done'?' · an die KI übergeben':'')+'</small>'
        +iconButton('mark-remove','delete','Markierung entfernen',' data-mark-id="'+esc(mark.id)+'"')+'</div>'
        +'<small class="ds-mono">'+esc(clip(mark.selector,160))+'</small>'
        +'<textarea rows="2" data-ds-field="mark-note" data-mark-id="'+esc(mark.id)+'" placeholder="Was soll sich ändern?">'+esc(mark.note||'')+'</textarea></div></li>';
    }).join('')+'</ul>'
    +'<div class="ds-actions-inline"><button type="button" class="btn btn-primary" data-ds-action="marks-fix"'+(busy||!open.length?' disabled':'')+'>'+icon('auto_fix_high')+'KI-Korrekturen für '+open.length+' Markierung(en) vorschlagen</button></div>'
    +'</section>';
}

// Starts (or reuses) the isolated server and opens the live browser on its ready path. Without a configured start the
// AI proposes one from the repository; if the AI is not reachable the start derived from the files is used.
async function openLiveVerification(session){
  if(isRunning(session)||!await ensureCurrentClient())return;
  await loadCapabilities();
  if(!capabilities.runtimeEnabled){toast('Das Ausführen von Projektcode ist auf dem Server deaktiviert (PROJECT_DASHBOARD_DEV_CHECKS=1).',true);return;}
  var v=ensureVerification(session);
  session.status=session.status==='completed'?'verifying':session.status;
  v.finishedAt=null;v.skipped=false;
  ui.stageView='verify';
  var check=liveChecks[session.id]={step:'config',startedAt:Date.now()};
  function stepTo(id,message){check.step=id;if(message)log(session,'info','Live-Prüfung',message);updateLiveChecks(session);}
  startRunner(session,'verify');
  render();
  var runtimeReady=false;
  try{
    stepTo('config','Schritt 1/7 · Startkonfiguration prüfen …');
    var manifestText=await readProjectSetup(session);
    if(!v.runtime.startCommand){
      try{
        var answer=await aiJson(session,'Prüfserver-Start',buildRuntimeRepairPrompt(session,new Error('Für diese Anwendung ist noch kein Startbefehl konfiguriert. Schlage Installation, Start und Bereit-Pfad vor.'),manifestText),{maxTokens:1500});
        var proposed=normalizeTestPlan({runtime:answer.data}).runtime;
        if(proposed.startCommand)adoptRuntime(session,proposed,'Start vorgeschlagen');
      }catch(aiError){
        if(isAbort(aiError))throw aiError;
        log(session,'warn','Prüfserver','KI-Vorschlag für den Start nicht verfügbar ('+clip(aiError.message,200)+').');
      }
      if(!v.runtime.startCommand){
        var guessed=guessRuntime(session);
        if(!guessed)throw new Error('Kein Startbefehl ermittelbar. Bitte im Bereich „Isolierter Prüfserver“ eintragen.');
        adoptRuntime(session,guessed,'Start aus dem Dateibaum abgeleitet');
      }
    }
    stepTo('data','Schritt 2/7 · Testdaten und Testzugänge ermitteln …');
    await ensureTestEnvironment(session);
    stepTo('server','Schritt 2–4/7 · Prüfserver vorbereiten (Testdaten, Zugänge), starten und auf seine Antwort warten (Startbefehl: '+clip(v.runtime.startCommand,120)+') …');
    var runtime=await ensureRuntime(session,manifestText);
    runtimeReady=true;
    var rt=v.runtimeState||{};
    log(session,'success','Live-Prüfung','Prüfserver antwortet auf 127.0.0.1:'+runtime.port+(rt.readyStatus?' (HTTP '+rt.readyStatus+(rt.readyMs!==null&&rt.readyMs!==undefined?' nach '+seconds(rt.readyMs):'')+')':'')+'.');
    var controller=liveController(session);
    if(!controller)throw new Error('Die Live-Browser-Komponente ist nicht geladen – bitte die Seite neu laden.');
    var path=v.runtime.readyPath||'/';
    stepTo('browser','Schritt 5–7/7 · Live-Browser verbinden und '+path+' laden …');
    await controller.start(path);
    var result=await controller.waitReady(LIVE_READY_WAIT_MS);
    checkAbort(session);
    if(result.status==='failed'){check.failed='browser';throw new Error(result.error||'Der Live-Browser konnte nicht gestartet werden.');}
    if(result.status!=='running'){check.failed='browser';throw new Error('Der Live-Browser wurde beendet, bevor die Seite geladen war.');}
    if(result.timedOut)log(session,'warn','Live-Prüfung','Die Seite lädt nach '+Math.round(LIVE_READY_WAIT_MS/1000)+' s noch – der Prüfserver antwortet sehr langsam. Die Ansicht aktualisiert sich, sobald die Antwort da ist.');
    else if(result.phase==='error')log(session,'error','Live-Prüfung','Live-Browser verbunden, aber '+path+' konnte nicht geladen werden: '+(result.loadError||'unbekannter Fehler')+'. Server-Log prüfen und „Neu laden“ nutzen.');
    else if(result.pageStatus>=400)log(session,'warn','Live-Prüfung','Live-Browser verbunden, der Prüfserver antwortet auf '+path+' aber mit HTTP '+result.pageStatus+'.');
    else log(session,'success','Live-Prüfung','Alle Schritte erfolgreich: Live-Browser verbunden, '+(result.url||path)+' geladen'+(result.pageStatus?' (HTTP '+result.pageStatus+(result.loadMs?' in '+seconds(result.loadMs):'')+')':'')+', Live-Bild wird übertragen.');
    check.step='';check.doneAt=Date.now();
    probeTestDb(session,true);
  }catch(error){
    if(!check.failed&&!isAbort(error))check.failed=check.step;
    check.error=isAbort(error)?'':error.message;check.step='';
    if(!isAbort(error)){log(session,'error','Live-Prüfung',error.message);toast('Live-Browser: '+error.message,true);}
    if(!runtimeReady)await stopRuntime(session,'Gestoppt, weil der Start '+(isAbort(error)?'abgebrochen wurde':'fehlgeschlagen ist')+'.');
  }finally{
    endRunner(session);updateProgress(session);syncTask(session);scheduleSave(session,true);render();
  }
}

function buildMarksFixPrompt(session,marks,codeText,snippetsText){
  return [
    'Du bist Senior-Entwickler. Der Nutzer hat die umgesetzte Entwicklung live im Browser geprüft und Seitenelemente markiert, die nicht stimmen. Finde die Ursache im Code und schlage Korrekturen vor.',
    '','## Auftrag',session.request,'','## Umgesetzte Schritte',implementationSummary(session),
    '','## Markierungen des Nutzers',
    marks.map(function(mark,index){
      var styles=mark.styles?Object.keys(mark.styles).filter(function(key){return ['display','color','background-color','font-size','width','height','margin','padding','visibility','opacity'].indexOf(key)!==-1;})
        .map(function(key){return key+': '+mark.styles[key];}).join('; '):'';
      return '### '+(index+1)+'. '+mark.label+' auf '+(mark.url||'/')+' ('+(mark.viewport||'desktop')+')\nSelektor: '+mark.selector
        +'\nNotiz: '+(mark.note||'(keine – Element prüfen)')+(mark.text?'\nSichtbarer Text: '+clip(mark.text,300):'')+(styles?'\nBerechnete Stile: '+styles:'')
        +'\nHTML:\n'+clip(mark.html||'',1500);
    }).join('\n\n'),
    '','## Relevanter Code',(codeText||'')+(snippetsText?'\n'+snippetsText:'')||'Nicht verfügbar.',
    '','## Ausgabeformat (strikt)',
    'ZUSAMMENFASSUNG: <ein bis zwei Sätze>',
    'Für jede Markierung mit nötiger Änderung ein Befund:',
    'BEFUND: <kurzer Titel>','SCHWERE: hoch|mittel|niedrig','BESCHREIBUNG: <Ursache und Lösung>','BELEG: <Markierung Nr. und Selektor>',
    'KORREKTUR:','DATEI: pfad/zur/datei.ext','<<<<<<< SEARCH','<exakt vorhandene Zeilen>','=======','<korrigierte Zeilen>','>>>>>>> REPLACE','ENDE',
    'Regeln:',
    '- SEARCH muss exakt aus dem gezeigten Code stammen und genau einmal vorkommen; Zeilennummern gehören nicht zum Code.',
    '- Ändere nur, was die Notizen verlangen. Ist keine Änderung nötig, antworte nur: KEINE BEFUNDE'
  ].filter(function(line){return line!=='';}).join('\n');
}

function markSearchTerms(marks){
  var terms=[];
  marks.forEach(function(mark){
    (mark.selector.match(/#[\w-]+/g)||[]).forEach(function(id){terms.push(id.slice(1));});
    (String(mark.label).match(/\.[\w-]+/g)||[]).forEach(function(cls){terms.push(cls.slice(1));});
    var text=String(mark.text||'').trim().split('\n')[0];
    if(text.length>=4&&text.length<=60)terms.push(text);
  });
  return terms.filter(function(term,index){return term&&terms.indexOf(term)===index;}).slice(0,12);
}

async function requestMarkFixes(session){
  var v=ensureVerification(session);
  var marks=v.marks.filter(function(mark){return mark.status!=='done';});
  if(!marks.length||isRunning(session)||!await ensureCurrentClient())return;
  var round={id:uid(),n:v.rounds.length+1,kind:'marks',startedAt:nowIso(),status:'running',tests:[],browser:null,findings:[],summary:'',
    phases:[{id:'analysis',title:'KI-Korrekturen zu Markierungen',icon:'auto_fix_high',status:'pending'}]};
  v.rounds.push(round);
  startRunner(session,'verify');
  log(session,'info','Prüfung','Korrekturvorschläge für '+marks.length+' Markierung(en) angefordert.');
  render();
  try{
    setVerifyPhase(session,round,'analysis','active','Code zu den markierten Elementen suchen …');
    var budget=Math.floor((Number(session.settings.contextChars)||60000)*0.3);
    var codeText=await readFilesBlock(session,changedFiles(session),budget);
    var snippetsText='',terms=markSearchTerms(marks);
    if(terms.length){
      try{snippetsText=snippetsBlock(((await api('POST','/api/dev/search',{sessionId:session.id,terms:terms,maxBytes:12000})).snippets||[]).slice(0,8));}
      catch(searchError){log(session,'debug','Prüfung','Codesuche übersprungen: '+searchError.message);}
    }
    setVerifyPhase(session,round,'analysis','active','KI erstellt Korrekturen …');
    var text,truncated=false;
    try{text=(await ai(session,'Korrekturen zu Markierungen',buildMarksFixPrompt(session,marks,codeText,snippetsText),{maxTokens:session.settings.maxOutputTokens})).text;}
    catch(aiError){
      if(!(isTruncated(aiError)||aiError.code==='AI_LOOP')||!aiError.partial)throw aiError;
      text=aiError.partial;truncated=true;
    }
    var parsed=parseFindings(text);
    if(truncated)parsed.findings=parsed.findings.filter(function(finding){return finding.complete;});
    round.findings=parsed.findings;
    round.summary=parsed.summary||(parsed.findings.length?'':'Keine Änderungen nötig.');
    round.findings.forEach(function(finding){if(finding.edits.length)finding.decision='accepted';});
    marks.forEach(function(mark){mark.status='done';});
    round.status='done';round.finishedAt=nowIso();
    setVerifyPhase(session,round,'analysis','done',round.findings.length+' Vorschlag/Vorschläge');
    log(session,round.findings.length?'warn':'success','Prüfung',round.findings.length+' Korrekturvorschlag/-vorschläge zu den Markierungen – bitte prüfen und anwenden.');
  }catch(error){
    round.status=isAbort(error)?'stopped':'failed';round.error=isAbort(error)?'Gestoppt':error.message;round.finishedAt=nowIso();
    round.phases.forEach(function(phase){if(phase.status==='active')phase.status=isAbort(error)?'skipped':'error';});
    if(!isAbort(error)){log(session,'error','Prüfung','Korrekturvorschläge fehlgeschlagen: '+error.message);toast('Korrekturvorschläge: '+error.message,true);}
  }finally{
    endRunner(session);updateProgress(session);syncTask(session);scheduleSave(session,true);render();
  }
}

function copyButton(text,label){
  return '<button type="button" class="ds-icon-btn ds-copy" data-ds-action="copy-text" data-text="'+esc(text)+'" title="'+esc(label)+'" aria-label="'+esc(label)+'">'+icon('content_copy')+'</button>';
}

// Section of a card: legend color, icon, title and one line on what this part does.
function sectionHtml(color,iconName,title,sub,body,extra,cls){
  return '<section class="ds-sec'+(cls?' '+cls:'')+'" style="--sec:'+(LEGEND_COLORS[color]||color)+'"><header class="ds-sec-head">'+icon(iconName)
    +'<span class="ds-sec-title"><strong>'+title+'</strong>'+(sub?'<small>'+sub+'</small>':'')+'</span>'+(extra||'')+'</header>'+body+'</section>';
}

// Role colors follow the calendar legend: admin red (like deadlines), leads purple, staff blue, QA green, guests muted.
function roleColor(role){
  var text=String(role||'').toLowerCase();
  if(/admin|root|owner|super|inhaber/.test(text))return 'red';
  if(/lead|leit|manager|moderator|chef|pm\b/.test(text))return 'purple';
  if(/qa|test|review|prüf/.test(text))return 'green';
  if(/gast|guest|view|read|leser|anonym/.test(text))return 'muted';
  if(/dev|employee|mitarbeit|user|nutzer|editor|member|staff/.test(text))return 'blue';
  return 'cyan';
}

function sharedLoginPath(accounts){
  var paths=accounts.map(function(item){return item.loginPath||'';});
  return paths[0]&&paths.every(function(path){return path===paths[0];})?paths[0]:'';
}

function loginButton(path,label){
  return '<button type="button" class="ds-link-btn ds-login-btn" data-ds-action="live-goto" data-path="'+esc(path)+'" title="'+esc(path)+' im Live-Browser öffnen">'+icon('login')+esc(label||path)+'</button>';
}

function loginBadge(result){
  return !result?'':result.ok?'<span class="ds-login-state is-ok" title="Anmeldung erfolgreich geprüft">'+icon('check_circle')+'Login ok</span>'
    :'<span class="ds-login-state is-error" title="'+esc('HTTP '+(result.status||'–')+' · '+result.detail)+'">'+icon('cancel')+'Login HTTP '+esc(result.status||'–')+'</span>';
}

function credential(iconName,value,label){
  return '<span class="ds-cred" title="'+esc(label)+'">'+icon(iconName)+'<code>'+esc(value||'–')+'</code>'+(value?copyButton(value,label+' kopieren'):'')+'</span>';
}

function accountsHtml(accounts,verified,visible){
  if(!accounts.length)return '';
  var results=verified&&verified.results||[],shared=sharedLoginPath(accounts);
  function row(item){
    var result=results.find(function(entry){return entry.username===item.username;});
    return '<li class="ds-acc" style="--acc:'+LEGEND_COLORS[roleColor(item.role)]+'"><div class="ds-acc-top"><span class="ds-acc-role">'+esc(item.role||'Zugang')+'</span>'
      +(item.note?'<span class="ds-acc-note" title="'+esc(item.note)+'">'+esc(item.note.replace(/\.$/,''))+'</span>':'')+loginBadge(result)+'</div>'
      +'<div class="ds-acc-cred">'+credential('person',item.username,'Benutzer')+credential('key',item.password,'Passwort')
      +(item.loginPath&&!shared?loginButton(item.loginPath):'')+'</div></li>';
  }
  var limit=visible||4,head=accounts.slice(0,limit),rest=accounts.slice(limit);
  return '<ul class="ds-acc-list">'+head.map(row).join('')+'</ul>'
    +(rest.length?'<details class="ds-acc-more" data-ds-keep="accounts-more"><summary>'+icon('expand_more')+rest.length+' weitere Zugänge</summary><ul class="ds-acc-list">'+rest.map(row).join('')+'</ul></details>':'');
}

function accountsText(accounts){
  return accounts.map(function(item){return [item.role,item.username,item.password,item.loginPath,item.note].join(' | ');}).join('\n');
}
function parseAccountsText(text){
  return normalizeAccounts(String(text||'').split('\n').filter(function(line){return line.trim();}).map(function(line){
    var parts=line.split('|').map(function(part){return part.trim();});
    return {role:parts[0],username:parts[1],password:parts[2],loginPath:parts[3],note:parts.slice(4).join(' | ')};
  }));
}
function afterStartText(list){
  return list.map(function(item){return item.method+' '+item.path+(item.body!==null&&item.body!==undefined?' '+(typeof item.body==='string'?item.body:JSON.stringify(item.body)):'')+(item.name?'  # '+item.name:'');}).join('\n');
}
function parseAfterStartText(text){
  return normalizeAfterStart(String(text||'').split('\n').filter(function(line){return line.trim();}).map(function(line){
    var name=(line.match(/\s#\s*(.*)$/)||[])[1]||'';
    var match=line.replace(/\s#\s*.*$/,'').trim().match(/^([A-Za-z]+)\s+(\S+)\s*([\s\S]*)$/);
    if(!match)return null;
    var body=match[3].trim();
    try{body=body?JSON.parse(body):null;}catch(_err){}
    return {method:match[1],path:match[2],body:body,name:name};
  }).filter(Boolean));
}

// What the instance needs to be usable: preparation (schema, test data), test environment and test logins.
function renderTestEnvCard(session,caps){
  if(caps.runtimeEnabled===false)return '';
  var v=session.verification,te=v.testEnv,rt=v.runtimeState||{};
  var running=isRunning(session),locked=running?' disabled':'';
  var envCount=Object.keys(envObject(v.runtime.env)).length;
  var state=rt.state==='preparing'?['active','wird angelegt …']:rt.setupState==='failed'?['error','Vorbereitung fehlgeschlagen']
    :te.skipped?['error','nicht angelegt']:rt.setupState==='done'?['ok','angelegt']:rt.setupState==='skipped'?['ok','vorbereitet']:te.analyzedAt?['idle','ermittelt']:['idle','noch nicht ermittelt'];
  // Preparation in the order it runs before every start.
  var flow=[];
  var envKeys=Object.keys(envObject(v.runtime.env));
  if(envCount)flow.push(['yellow','key','Testvariablen',esc(envKeys.join(', '))]);
  if(rt.envFile&&rt.envFile.indexOf('created:')===0)flow.push(['yellow','note_add','.env angelegt','aus '+esc(rt.envFile.split(':')[1])+' mit Test-Secrets']);
  if(v.runtime.setupCommand)flow.push(['cyan','terminal','Vorbereitungsbefehl','<code>'+esc(clip(v.runtime.setupCommand,140))+'</code>'+(rt.setupState==='skipped'&&rt.testdata&&rt.testdata.complete?' <em>entfällt – vollständige Testdatenbank</em>':'')]);
  if(v.runtime.setupScript)flow.push(['purple','description','Testdaten-Skript',esc(SCRIPT_LANGUAGES[v.runtime.setupScript.language])+', '+v.runtime.setupScript.content.split('\n').length+' Zeilen – legt Test-Logins und Daten an']);
  if(te.afterStart.length)flow.push(['blue','send','Anfragen nach dem Start',te.afterStart.length+' Anfrage(n), z. B. <code>'+esc(te.afterStart[0].method+' '+te.afterStart[0].path)+'</code>']);
  flow.push(te.loginCheck?['green','login','Login-Prüfung','<code>'+esc(te.loginCheck.method+' '+te.loginCheck.path)+'</code> mit jedem Testzugang']:['muted','login','Login-Prüfung','keine – Zugänge werden nicht automatisch getestet']);
  var results=te.verified&&te.verified.results||[],okLogins=results.filter(function(item){return item.ok;}).length;
  var shared=sharedLoginPath(te.accounts);
  var accountsSub=!te.accounts.length?'Benutzer, mit denen sich Tests, Browser-Szenarien und du anmelden'
    :te.accounts.length+' Zugänge'+(results.length?' · '+okLogins+'/'+results.length+' Logins geprüft':'')+' – auch für KI-Tests und Browser-Szenarien';
  return '<section class="ds-card ds-testenv"><h4>'+icon('badge')+'Testzugänge & Vorbereitung <span class="ds-round-state is-'+state[0]+'">'+esc(state[1])+'</span></h4>'
    +'<p class="ds-card-lead">Was die Prüfinstanz zum Benutzen braucht. Wird vor jedem Start angelegt, nie committet.</p>'
    +'<div class="ds-card-toolbar"><button type="button" class="btn btn-secondary" data-ds-action="testenv-detect"'+locked+' title="Die KI liest den Code und schlägt Vorbereitung, Testzugänge und Login-Prüfung vor">'+icon('auto_awesome')+(te.analyzedAt?'Neu ermitteln':'Mit KI ermitteln')+'</button>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="testenv-reset"'+locked+' title="Vorbereitung beim nächsten Start erneut ausführen – startet einen laufenden Prüfserver neu">'+icon('restart_alt')+'Neu anlegen</button></div>'
    +(te.skipped?'<p class="ds-error">'+icon('error')+'<span>Vorbereitung fehlgeschlagen, der Prüfserver läuft ohne Testdaten – Zugänge funktionieren eventuell nicht. '+esc(te.skipped.error)+' Unter „Bearbeiten“ korrigieren oder „Neu ermitteln“, dann „Neu anlegen“.</span></p>':'')
    +sectionHtml('blue','group','Testzugänge',accountsSub,
      te.accounts.length?accountsHtml(te.accounts,te.verified):'<p class="ds-empty-note">'+icon('info')+(te.analyzedAt?'Keine Anmeldung nötig bzw. keine Test-Logins ermittelt.':'Wird beim Start von Prüfserver und Live-Browser automatisch ermittelt.')+'</p>',
      shared?loginButton(shared,'Login öffnen'):'')
    +sectionHtml('cyan','account_tree','Vorbereitung vor dem Start','läuft in dieser Reihenfolge, bevor die Anwendung startet',
      '<ol class="ds-flow">'+flow.map(function(item){
        return '<li style="--flow:'+LEGEND_COLORS[item[0]]+'">'+icon(item[1])+'<span><strong>'+item[2]+'</strong><small>'+item[3]+'</small></span></li>';
      }).join('')+'</ol>')
    +(te.testData?sectionHtml('yellow','dataset','Testdaten','was nach der Vorbereitung in der Instanz vorhanden ist','<p class="ds-sec-text">'+esc(te.testData)+'</p>'):'')
    +'<details class="ds-diff-wrap ds-edit" data-ds-keep="testenv-edit"><summary>'+icon('edit')+'Bearbeiten'+(te.edited?' <em>(manuell angepasst)</em>':'')+'<small>Befehle, Variablen, Skript, Zugänge</small></summary>'
    +'<label class="ds-field"><span>Vorbereitung vor dem Start (Migrationen, Seeds)</span><input type="text" class="ds-mono" data-ds-field="testenv-setupCommand" value="'+esc(v.runtime.setupCommand)+'" placeholder="z. B. npm run migrate && npm run seed"'+locked+'></label>'
    +'<label class="ds-field"><span>Testumgebung (KEY=Wert je Zeile, nur Testwerte)</span><textarea rows="3" class="ds-mono" data-ds-field="testenv-env" placeholder="DATABASE_URL=sqlite:///./pruef.db"'+locked+'>'+esc(v.runtime.env)+'</textarea></label>'
    +'<div class="ds-field-row ds-field-row-script"><label class="ds-field"><span>Testdaten-Skript (optional, läuft nach der Vorbereitung)</span><textarea rows="5" class="ds-mono" data-ds-field="testenv-scriptContent" placeholder="Legt Test-Logins und Daten an – wiederholbar"'+locked+'>'+esc(v.runtime.setupScript?v.runtime.setupScript.content:'')+'</textarea></label>'
    +'<label class="ds-field ds-field-narrow"><span>Sprache</span><select data-ds-field="testenv-scriptLanguage"'+locked+'>'+Object.keys(SCRIPT_LANGUAGES).map(function(key){return '<option value="'+key+'"'+((v.runtime.setupScript?v.runtime.setupScript.language:'python')===key?' selected':'')+'>'+SCRIPT_LANGUAGES[key]+'</option>';}).join('')+'</select></label></div>'
    +'<label class="ds-field"><span>Testzugänge (je Zeile: Rolle | Benutzer | Passwort | Login-Pfad | Hinweis)</span><textarea rows="3" class="ds-mono" data-ds-field="testenv-accounts" placeholder="Admin | admin@pruef.local | Pruef-Admin-2026! | /login"'+locked+'>'+esc(accountsText(te.accounts))+'</textarea></label>'
    +'<label class="ds-field"><span>Anfragen nach dem Start (je Zeile: METHODE /pfad JSON-Body  # Name)</span><textarea rows="2" class="ds-mono" data-ds-field="testenv-afterStart" placeholder="POST /api/register {&quot;email&quot;:&quot;admin@pruef.local&quot;}  # Admin registrieren"'+locked+'>'+esc(afterStartText(te.afterStart))+'</textarea></label>'
    +'<label class="ds-field"><span>Login-Prüfung (METHODE /pfad JSON-Body mit {{username}} und {{password}})</span><input type="text" class="ds-mono" data-ds-field="testenv-loginCheck" value="'+esc(te.loginCheck?afterStartText([te.loginCheck]):'')+'" placeholder="POST /api/login {&quot;username&quot;:&quot;{{username}}&quot;,&quot;password&quot;:&quot;{{password}}&quot;}"'+locked+'></label>'
    +'<label class="ds-field"><span>Beschreibung der Testdaten</span><textarea rows="2" data-ds-field="testenv-testData"'+locked+'>'+esc(te.testData)+'</textarea></label>'
    +'<p class="ds-hint">'+icon('info')+'Änderungen gelten beim nächsten Start des Prüfservers; die Vorbereitung läuft nur erneut, wenn sie sich geändert hat oder „Neu anlegen“ gewählt wurde.</p>'
    +'</details></section>';
}

function runtimeLogHtml(entries){
  if(!entries.length)return '<span class="ds-log-muted">Noch keine Ausgabe.</span>';
  return entries.map(function(entry){
    var cls=entry.source==='system'?'is-system':/error|exception|traceback|fehler|failed|cannot|refused/i.test(entry.text)?'is-error':/warn/i.test(entry.text)?'is-warn':'';
    return '<span'+(cls?' class="'+cls+'"':'')+'>'+(entry.source==='system'?'▸ ':'')+esc(entry.text)+'</span>';
  }).join('\n');
}

function verifyOverview(session,rt,stateLabels){
  var v=session.verification;
  var openMarks=v.marks.filter(function(mark){return mark.status!=='done';}).length;
  var rounds=v.rounds.filter(function(item){return item.kind!=='marks';});
  var last=rounds[rounds.length-1];
  var problems=last?roundProblems(last).total:0;
  function tile(name,state,label,value,detail){
    return '<div class="ds-ov-tile is-'+state+'">'+icon(name)+'<span><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong>'+(detail?'<em>'+esc(detail)+'</em>':'')+'</span></div>';
  }
  var rtState=rt.state==='running'?'ok':rt.state==='failed'?'error':rt.state==='starting'||rt.state==='installing'||rt.state==='preparing'?'active':'idle';
  return '<div class="ds-verify-overview">'
    +tile('dns',rtState,'Prüfserver',stateLabels[rt.phase||rt.state]||stateLabels[rt.state]||rt.state,rt.state==='running'&&rt.port?'127.0.0.1:'+rt.port:rt.state==='failed'?'Server-Log prüfen':'')
    +tile('flag',openMarks?'warn':'idle','Markierungen',openMarks?openMarks+' offen':'Keine offen',v.marks.length?v.marks.length+' insgesamt':'Im Inspektor markieren')
    +tile('smart_toy',!last?'idle':last.status==='running'?'active':problems?'warn':last.status==='done'?'ok':'error','KI-Prüfung',
      !last?'Nicht gestartet':last.status==='running'?'Runde '+last.n+' läuft':problems?problems+' Auffälligkeit(en)':last.status==='done'?'Bestanden':'Abgebrochen',last?'Runde '+last.n:'Optional')
    +'</div>';
}

function renderVerifyStage(session){
  var v=ensureVerification(session);
  var round=currentRound(session);
  var running=isRunning(session);
  var verifying=running&&runners[session.id].kind==='verify';
  if(!capabilities)loadCapabilities().then(function(){render();});
  if(!ui.runtimeChecked[session.id]&&!running){ui.runtimeChecked[session.id]=true;refreshRuntime(session);}
  var caps=capabilities||{};
  var rt=v.runtimeState||{state:'unknown'};
  var stateLabels={running:'läuft',starting:'startet',responding:'wartet auf Antwort',installing:'installiert',preparing:'legt Testdaten an',failed:'Fehler',stopped:'gestoppt',unknown:'wird geprüft …'};
  var finished=!!v.finishedAt||session.status==='completed';
  var consoleState=Object.assign({method:'GET',path:'/',body:''},v.console||{});
  var history=v.rounds.slice(0,-1).reverse();
  var disabledNote=caps.runtimeEnabled===false?'<p class="ds-error">'+icon('block')+'Das Ausführen von Projektcode ist auf dem Server deaktiviert. Freischalten mit PROJECT_DASHBOARD_DEV_CHECKS=1 – oder die Prüfung überspringen.</p>':'';
  var fieldsLocked=running?' disabled':'';
  return '<div class="ds-stage-intro">'+icon('bug_report')+'<div><h3>Implementierung prüfen</h3><p>Die Anwendung läuft isoliert auf dem Server. Probiere die Umsetzung im Live-Browser aus, markiere Auffälligkeiten für KI-Korrekturen oder lass die KI automatisch prüfen.</p>'
    +'<details class="ds-help" data-ds-keep="verify-help"><summary>'+icon('help')+'So läuft die Prüfung ab</summary><ol>'
    +'<li><strong>Verbinden:</strong> Prüfserver starten, auf seine Antwort warten und den Live-Browser verbinden – jeder Schritt wird einzeln geprüft und angezeigt.</li>'
    +'<li><strong>Ausprobieren:</strong> Im Live-Browser klicken, tippen und scrollen. Konsole, Netzwerk und Speicher helfen beim Debuggen.</li>'
    +'<li><strong>Markieren:</strong> Mit dem Inspektor Elemente auswählen und mit einer Notiz markieren – daraus erstellt die KI Korrekturvorschläge.</li>'
    +'<li><strong>Optional automatisch:</strong> Die KI erstellt Funktionstests und ein Browser-Szenario und wertet Fehler aus.</li>'
    +'<li><strong>Abschließen:</strong> Prüfung abschließen startet Pull Request und Dokumentation.</li></ol></details></div></div>'
    +disabledNote
    +verifyOverview(session,rt,stateLabels)
    +renderLiveCard(session,caps)
    +renderTestEnvCard(session,caps)
    +renderTestDataCard(session,caps)
    +renderMarks(session)
    +'<div class="ds-verify-grid">'
    +'<section class="ds-card ds-runtime-card"><h4>'+icon('dns')+'Isolierter Prüfserver <span class="ds-runtime-state is-'+esc(rt.phase==='responding'||rt.state==='preparing'?'starting':rt.state)+'">'+esc(stateLabels[rt.phase||rt.state]||stateLabels[rt.state]||rt.state)+(rt.state==='running'&&rt.port?' · 127.0.0.1:'+rt.port:'')+'</span></h4>'
    +'<label class="ds-field"><span>Startbefehl ($PORT wird gesetzt)</span><input type="text" class="ds-mono" data-ds-field="runtime-startCommand" value="'+esc(v.runtime.startCommand)+'" placeholder="Wird von der KI vorgeschlagen, z. B. npm start"'+fieldsLocked+'></label>'
    +'<div class="ds-field-row"><label class="ds-field"><span>Installation (optional)</span><input type="text" class="ds-mono" data-ds-field="runtime-installCommand" value="'+esc(v.runtime.installCommand)+'" placeholder="z. B. npm ci"'+fieldsLocked+'></label>'
    +'<label class="ds-field ds-field-narrow"><span>Bereit, wenn erreichbar</span><input type="text" class="ds-mono" data-ds-field="runtime-readyPath" value="'+esc(v.runtime.readyPath)+'"'+fieldsLocked+'></label></div>'
    +(rt.error?'<p class="ds-error">'+icon('error')+esc(rt.error)+'</p>':'')
    +'<div class="ds-actions-inline"><button type="button" class="btn btn-secondary" data-ds-action="runtime-start"'+(running||!v.runtime.startCommand||caps.runtimeEnabled===false?' disabled':'')+'>'+icon(rt.state==='running'?'restart_alt':'play_arrow')+(rt.state==='running'?'Neu starten':'Nur Server starten')+'</button>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="runtime-stop"'+(rt.state==='running'||rt.state==='starting'||rt.state==='installing'||rt.state==='preparing'?'':' disabled')+'>'+icon('stop')+'Stoppen</button></div>'
    +'<details class="ds-diff-wrap ds-runtime-logwrap" data-ds-keep="runtime-logs"'+(rt.state==='failed'?' open':'')+'><summary>'+icon('terminal')+'Server-Log <span class="ds-count">'+(v.runtimeLogs||[]).length+'</span></summary><pre class="ds-raw ds-runtime-log">'+runtimeLogHtml((v.runtimeLogs||[]).slice(-150))+'</pre></details>'
    +'</section>'
    +'<section class="ds-card"><h4>'+icon('smart_toy')+'Automatische KI-Prüfung <span class="ds-chip">optional</span></h4><p class="ds-hint">Die KI erstellt Funktionstests und ein Browser-Szenario, führt sie gegen den Prüfserver aus und wertet Fehler aus.</p>'
    +'<label class="ds-field"><span>Prüfauftrag – was soll die KI besonders prüfen?</span><textarea rows="3" data-ds-field="verify-focus" placeholder="z. B. Liefert /api/login bei falschem Passwort 401? Funktioniert die Suche mit Umlauten?"'+fieldsLocked+'>'+esc(v.focus)+'</textarea></label>'
    +'<fieldset class="ds-optgroup"><legend>Umfang</legend>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="verify-opt-api"'+(v.options.api?' checked':'')+'><span>Funktionstests (Verhalten & Antworten per HTTP)</span></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="verify-opt-browser"'+(v.options.browser?' checked':'')+(caps.browserAvailable?'':' disabled')+'><span>Browser-Szenario'+(caps.browserAvailable?'':' (Playwright auf dem Server nicht verfügbar)')+'</span></label>'
    +'<label class="ds-check"><input type="checkbox" data-ds-field="verify-opt-autoRecheck"'+(v.options.autoRecheck?' checked':'')+'><span>Nach Korrekturen automatisch erneut prüfen</span></label></fieldset>'
    +'<label class="ds-field ds-field-inline"><span>Browser-Tempo zum Zuschauen</span><select data-ds-field="verify-opt-slowMo">'
    +[[900,'Langsam'],[350,'Normal'],[0,'Schnell']].map(function(item){return '<option value="'+item[0]+'"'+(Number(v.options.slowMo)===item[0]?' selected':'')+'>'+item[1]+'</option>';}).join('')+'</select></label>'
    +'<div class="ds-actions-inline">'+(verifying?'<button type="button" class="btn btn-secondary ds-danger" data-ds-action="verify-stop">'+icon('stop_circle')+'Prüfung stoppen</button>'
      :'<button type="button" class="btn btn-primary" data-ds-action="verify-start"'+(running||caps.runtimeEnabled===false?' disabled':'')+'>'+icon('play_arrow')+'KI-Prüfung starten (Runde '+(v.rounds.length+1)+')</button>')+'</div>'
    +'</section></div>'
    +renderFindings(session,round)
    +'<details class="ds-card" data-ds-keep="request-console"><summary>'+icon('send')+'Eigene Anfrage an den Prüfserver</summary>'
    +'<div class="ds-console"><select data-ds-field="console-method">'+['GET','POST','PUT','PATCH','DELETE'].map(function(method){return '<option'+(consoleState.method===method?' selected':'')+'>'+method+'</option>';}).join('')+'</select>'
    +'<input type="text" class="ds-mono" data-ds-field="console-path" value="'+esc(consoleState.path)+'" placeholder="/api/…">'
    +'<button type="button" class="btn btn-secondary" data-ds-action="console-send"'+(rt.state==='running'&&!consoleState.busy?'':' disabled')+'>'+icon(consoleState.busy?'progress_activity':'send',consoleState.busy?'ds-spin':'')+'Senden</button></div>'
    +'<label class="ds-field"><span>Body (JSON oder Text, optional)</span><textarea rows="3" class="ds-mono" data-ds-field="console-body">'+esc(consoleState.body)+'</textarea></label>'
    +(consoleState.response?'<div class="ds-test-response"><span>HTTP '+esc(consoleState.response.status||'–')+(consoleState.response.durationMs!==undefined?' · '+consoleState.response.durationMs+' ms':'')+'</span><pre>'+esc(consoleState.response.error||consoleState.response.body||'(leer)')+'</pre></div>':'')
    +(rt.state==='running'?'':'<p class="ds-hint">Startet, sobald der Prüfserver läuft.</p>')
    +'</details>'
    +(history.length?'<details class="ds-card" data-ds-keep="verify-history"><summary>'+icon('history')+'Frühere Prüfrunden ('+history.length+')</summary><ul class="ds-revisions">'
      +history.map(function(item){
        var problems=roundProblems(item),fixed=item.findings.filter(function(finding){return finding.applied;}).length;
        return '<li><small>Runde '+item.n+' · '+esc(formatDateTime(item.startedAt))+'</small>'+(problems.total?problems.total+' Auffälligkeit(en)':'Alles bestanden')
          +(fixed?' · '+fixed+' korrigiert':'')+(item.fixCommit?' · <a class="ds-sha" href="'+esc(item.fixCommit.url)+'" target="_blank" rel="noopener noreferrer">'+esc(item.fixCommit.sha.slice(0,7))+'</a>':'')+'</li>';
      }).join('')+'</ul></details>':'')
    +'<footer class="ds-actions">'
    +(finished?'<button type="button" class="btn btn-primary" data-ds-action="stage" data-stage="done">'+icon('verified')+'Zum Abschluss</button>'
      :(!v.rounds.length&&!v.marks.length&&!v.liveUsed?'<button type="button" class="btn btn-secondary" data-ds-action="verify-skip"'+(running?' disabled':'')+'>'+icon('skip_next')+'Prüfung überspringen</button>':'')
       +'<button type="button" class="btn btn-primary" data-ds-action="verify-finish"'+(running?' disabled':'')+'>'+icon('verified')+'Prüfung abschließen & Abschluss starten</button>')
    +'</footer>';
}

function renderReviewOnlyDone(session){
  var plan=session.plan;
  return '<div class="ds-stage-intro is-success">'+icon('task_alt')+'<div><h3>Abgeschlossen ohne Code-Änderungen</h3><p>'+esc(plan.title||session.title)+': '+esc(plan.summary||'Kein Änderungsbedarf.')+'</p></div></div>'
    +(plan.findings.length?'<section class="ds-card"><h4>'+icon('rule')+'Befunde ('+plan.findings.length+')</h4><ul class="ds-findings-list">'+plan.findings.map(function(item){
      return '<li class="is-'+esc(item.severity)+'"><span class="ds-chip">'+esc(SEVERITY_LABELS[item.severity]||item.severity)+'</span><div><strong>'+esc(item.title)+'</strong>'+(item.detail?'<p>'+esc(item.detail)+'</p>':'')+(item.recommendation?'<p><em>Empfehlung:</em> '+esc(item.recommendation)+'</p>':'')+'</div></li>';
    }).join('')+'</ul></section>':'')
    +'<section class="ds-card"><h4>'+icon('sticky_note_2')+'Erkenntnisse & Notizen</h4><textarea rows="4" data-ds-field="notes">'+esc(session.notes)+'</textarea></section>'
    +'<footer class="ds-actions"><button type="button" class="btn btn-secondary" data-ds-action="download-report">'+icon('download')+'Bericht (Markdown)</button>'
    +'<button type="button" class="btn btn-secondary" data-ds-action="stage" data-stage="plan">'+icon('rule')+'Befunde ansehen</button>'
    +'<button type="button" class="btn btn-primary" data-ds-action="new">'+icon('add')+'Neuer Auftrag</button></footer>';
}

function renderDoneStage(session){
  if(session.completedWithoutChanges&&!session.execution)return renderReviewOnlyDone(session);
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
    +'<button type="button" class="btn btn-secondary" data-ds-action="stage" data-stage="verify">'+icon('bug_report')+'Prüfung öffnen</button>'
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
  var progressHtml=renderKnowledgeProgress()+(review.saveError&&!ui.knowledgeApplying?'<p class="ds-error">'+icon('error')+'Speichern fehlgeschlagen – '+esc(review.saveError)+' Die Entscheidungen bleiben erhalten; „Entscheidungen anwenden“ versucht es erneut.</p>':'');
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
    +progressHtml
    +'<div class="ds-actions-inline ds-kp-footer">'+rerun
    +'<button type="button" class="btn btn-primary" data-ds-action="kp-apply"'+(busy?' disabled':'')+'>'+icon(ui.knowledgeApplying?'progress_activity':'save',ui.knowledgeApplying?'ds-spin':'')
    +(ui.knowledgeApplying?'Wird gespeichert …':'Entscheidungen anwenden ('+counts.accepted+' übernehmen)')+'</button></div></section>';
}

function renderSide(session,stage){
  var filters=[['all','Alle'],['ai','KI'],['git','Git'],['file','Dateien'],['problems','Probleme']];
  var entries=session.log.filter(logPassesFilter).slice(-LOG_RENDER_LIMIT);
  return '<aside class="ds-side">'
    +(stage==='verify'?renderRoundPanel(session):'')
    +'<details class="ds-live" data-ds-keep="live" open><summary>'+icon('stream')+'KI-Live-Ausgabe <span id="ds-live-meta" class="ds-live-meta"></span></summary><div id="ds-live-text" class="ds-live-text" role="log" aria-live="polite"></div></details>'
    +splitter('live','horizontal','Höhe der KI-Live-Ausgabe ändern')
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
  var box=document.getElementById('ds-live-text'),meta=document.getElementById('ds-live-meta');
  if(!box)return;
  var live=session.live;
  var stick=box.scrollHeight-box.scrollTop-box.clientHeight<30;
  if(live&&live.feed){
    renderFeed(box,liveFeedItems(live));
    box.classList.remove('is-idle');
  }else{
    box.setAttribute('data-mode','text');
    box.textContent=live?(live.text.length>16000?'…'+live.text.slice(-16000):live.text)||'Warte auf erste Antwort der KI …':'Keine laufende KI-Anfrage.';
    box.classList.toggle('is-idle',!live);
  }
  if(stick)box.scrollTop=box.scrollHeight;
  var actions=live&&live.feed?live.feed.filter(function(item){return item.kind==='tool';}).length:0;
  if(meta)meta.textContent=live?live.purpose+(actions?' · '+actions+' Aktion'+(actions===1?'':'en'):'')+' · '+formatChars(live.chars||0)+(live.done?' · fertig':''):'';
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
  var anyRunning=Object.keys(runners).length>0||!!ui.knowledgeApplying;
  if(ui.knowledgeApplying&&ui.knowledgeProgress&&Date.now()-ui.knowledgeProgress.startedAt>=KNOWLEDGE_SLOW_MS&&!document.querySelector('.ds-kp-progress-slow'))render();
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
    var projects=window.ProjectsModule;
    if(!projects||typeof projects.fetchGitHubViaBackend!=='function')throw new Error('GitHub-Schnittstelle nicht verfügbar.');
    var data=await projects.fetchGitHubViaBackend('/api/github/branches?owner='+encodeURIComponent(session.repo.owner)+'&repo='+encodeURIComponent(session.repo.repo),githubToken(session.id));
    if(!Array.isArray(data))throw new Error('GitHub hat keine gültige Branch-Liste geliefert.');
    ui.branches[session.projectId]=data.map(function(item){return String(item&&item.name||'');}).filter(Boolean);
    render();
  }catch(error){
    delete ui.branches[session.projectId];
    toast('GitHub-Branches konnten nicht geladen werden: '+error.message,true);
  }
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
    case 'copilot-recheck':loadCopilotStatus(true);render();return;
    case 'pause':{
      var runner=runners[session.id];
      if(runner){runner.pauseRequested=true;log(session,'warn','Steuerung','Pause angefordert – die Umsetzung hält nach dem laufenden Schritt an.');}
      render();return;
    }
    case 'start-execution':runExecution(session);return;
    case 'complete-no-changes':completeWithoutChanges(session);return;
    case 'findings-to-steps':
      revisePlan(session,'Leite aus den Befunden konkrete Umsetzungsschritte ab, die die Befunde beheben (zusammengehörige Befunde in einem Schritt, höchstens 6 Schritte). Befunde und Prüfergebnis unverändert lassen.');return;
    case 'retry-pr':retryPullRequest(session);return;
    case 'open-task':openTask(session);return;
    case 'verify-start':runVerificationRound(session);return;
    case 'reload-page':reloadPage();return;
    case 'live-open':openLiveVerification(session);return;
    case 'marks-fix':requestMarkFixes(session);return;
    case 'mark-remove':{
      var marks=ensureVerification(session).marks,markId=target.getAttribute('data-mark-id');
      var markIndex=marks.findIndex(function(item){return item.id===markId;});
      if(markIndex!==-1)marks.splice(markIndex,1);
      scheduleSave(session);render();return;
    }
    case 'verify-stop':
      stopRunner(session);
      api('POST','/api/dev/browser/stop',{sessionId:session.id}).catch(function(){});
      render();return;
    case 'verify-skip':
      if(window.confirm('Prüfung überspringen und direkt den Abschluss starten?'))finishVerification(session,true);
      return;
    case 'verify-finish':finishVerification(session,false);return;
    case 'runtime-start':
      if(isRunning(session))return;
      startRunner(session,'verify');render();
      startRuntime(session).catch(function(error){if(!isAbort(error)){log(session,'error','Prüfserver',error.message);toast('Prüfserver: '+error.message,true);}})
        .then(function(){endRunner(session);scheduleSave(session);render();});
      return;
    case 'runtime-stop':
      delete liveChecks[session.id];
      stopRuntime(session).then(function(stopped){if(stopped)log(session,'info','Prüfserver','Gestoppt.');});return;
    case 'live-connect':openLiveVerification(session);return;
    case 'copy-text':
      if(navigator.clipboard)navigator.clipboard.writeText(target.getAttribute('data-text')||'').then(function(){toast('Kopiert.');},function(){toast('Kopieren nicht möglich.',true);});
      return;
    case 'live-goto':{
      var liveCtl=liveControllers[session.id];
      if(!liveCtl||liveCtl.status()!=='running'){toast('Bitte zuerst Prüfserver & Live-Browser starten.',true);return;}
      liveCtl.navigate(target.getAttribute('data-path')||'/');
      return;
    }
    case 'testdata-refresh':loadTestData(session);return;
    case 'testdata-use-sqlite':{
      var sqliteState=testdataState(session);
      if(isRunning(session)||sqliteState.busy||sqliteState.loading)return;
      sqliteState.busy='Zieldatenbank wird auf SQLite umgestellt …';render();
      saveTestDataConfig(session,{engine:'sqlite'}).finally(function(){sqliteState.busy='';render();});return;
    }
    case 'testdata-probe':probeTestDb(session);return;
    case 'testdata-adopt':
      saveTestDataConfig(session,{target:target.getAttribute('data-target')}).then(function(){
        log(session,'info','Testdatenbank','Testdatenbank auf „'+target.getAttribute('data-target')+'“ umgestellt – die Datei, die die Anwendung tatsächlich nutzt.');
        return importTestDataSoon(session);
      });
      return;
    case 'testdata-generate':generateTestData(session);return;
    case 'testdata-import':if(!isRunning(session))importTestDataSoon(session);return;
    case 'testdata-convert':if(!isRunning(session))convertTestData(session,target.getAttribute('data-id'));return;
    case 'testdata-view':viewTestData(session,target.getAttribute('data-id'));return;
    case 'testdata-delete-objects':deleteTestDataObjects(session);return;
    case 'testdata-remove':
      if(isRunning(session))return;
      api('POST','/api/dev/testdata/remove',{sessionId:session.id,id:target.getAttribute('data-id')})
        .then(function(){log(session,'info','Testdatenbank','Testdatensatz entfernt – wirkt beim nächsten Einspielen.');return loadTestData(session);})
        .catch(function(error){toast(error.message,true);});
      return;
    case 'testenv-detect':
      if(isRunning(session))return;
      startRunner(session,'verify');render();
      ensureTestEnvironment(session,true).catch(function(error){if(!isAbort(error)){log(session,'error','Testumgebung',error.message);toast('Testumgebung: '+error.message,true);}})
        .then(function(){endRunner(session);scheduleSave(session);render();});
      return;
    case 'testenv-reset':{
      if(isRunning(session))return;
      var rv=ensureVerification(session);
      rv.testEnv.resetNext=true;rv.testEnv.skipped=null;
      var rstate=rv.runtimeState&&rv.runtimeState.state;
      if(rstate==='running'||rstate==='starting'||rstate==='preparing'){
        log(session,'info','Testumgebung','Testdaten werden neu angelegt – der Prüfserver startet neu.');
        openLiveVerification(session);
      }else{log(session,'info','Testumgebung','Testdaten werden beim nächsten Start neu angelegt.');toast('Testdaten werden beim nächsten Start neu angelegt.');}
      scheduleSave(session);render();
      return;
    }
    case 'console-send':sendManualRequest(session);return;
    case 'findings-apply':applyFindings(session);return;
    case 'finding-accept':case 'finding-reject':{
      var round=currentRound(session);
      var finding=round&&round.findings.find(function(item){return item.id===target.getAttribute('data-finding-id');});
      if(finding&&!finding.applied){
        var wanted=action==='finding-accept'?'accepted':'rejected';
        finding.decision=finding.decision===wanted?'pending':wanted;
        log(session,'info','Befund',(finding.decision==='accepted'?'Korrektur freigegeben':finding.decision==='rejected'?'Abgelehnt':'Entscheidung zurückgesetzt')+': '+finding.title);
        scheduleSave(session);syncTaskSoon(session,1500);render();
      }
      return;
    }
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
    if(key==='engine'){render();if(value==='copilot')loadCopilotStatus(false);}
    if(key==='taskKind')render();
  }else if(field.indexOf('testdata-')===0){
    var tdState=testdataState(session),tdKey=field.slice(9);
    if(tdKey==='object'){
      var type=target.getAttribute('data-object-type'),name=target.getAttribute('data-object-name');
      tdState.selectedObjects=(tdState.selectedObjects||[]).filter(function(item){return item.type!==type||item.name!==name;});
      if(value)tdState.selectedObjects.push({type:type,name:name});
      render();
    }else if(tdKey==='objects-all'){
      var schema=tdState.data&&tdState.data.schema||{};
      tdState.selectedObjects=value?(schema.tables||[]).map(function(table){return {type:'table',name:table.name};})
        .concat((schema.views||[]).map(function(name){return {type:'view',name:name};})):[];
      render();
    }else if(tdKey==='prompt')tdState.prompt=String(value);
    else if(tdKey==='size')tdState.size=String(value);
    else if(tdKey==='mode')tdState.mode=String(value);
    else if(tdKey==='engine'){if(!tdState.data||tdState.data.config.engine!==String(value))saveTestDataConfig(session,{engine:String(value)});}
    else if(tdKey==='target'||tdKey==='command'){
      clearTimeout(tdState.saveTimer);
      tdState.saveTimer=setTimeout(function(){var patch={};patch[tdKey]=String(value).trim();saveTestDataConfig(session,patch);},700);
    }
    return;
  }else if(field.indexOf('testenv-')===0){
    var tv=ensureVerification(session),key=field.slice(8);
    if(key==='setupCommand')tv.runtime.setupCommand=String(value).trim();
    else if(key==='env')tv.runtime.env=String(value);
    else if(key==='scriptContent'||key==='scriptLanguage'){
      var current=tv.runtime.setupScript||{language:'python',content:''};
      if(key==='scriptContent')current.content=String(value);else current.language=String(value);
      tv.runtime.setupScript=current.content.trim()?current:null;
      if(!tv.runtime.setupScript&&key==='scriptLanguage')tv.runtime.setupScript=null;
    }
    else if(key==='accounts')tv.testEnv.accounts=parseAccountsText(value);
    else if(key==='afterStart')tv.testEnv.afterStart=parseAfterStartText(value);
    else if(key==='loginCheck'){tv.testEnv.loginCheck=parseAfterStartText(value)[0]||null;tv.testEnv.verified=null;}
    else if(key==='testData')tv.testEnv.testData=String(value);
    tv.testEnv.edited=true;tv.testEnv.analyzedAt=tv.testEnv.analyzedAt||nowIso();tv.testEnv.skipped=null;
    scheduleSave(session);
    return;
  }else if(field.indexOf('runtime-')===0||field.indexOf('verify-')===0||field.indexOf('console-')===0||field==='finding-edit'||field==='mark-note'){
    var v=ensureVerification(session);
    if(field==='mark-note'){
      var mark=v.marks.find(function(item){return item.id===target.getAttribute('data-mark-id');});
      if(mark){mark.note=String(value);if(mark.status==='done'){mark.status='open';render();}}
    }
    else if(field.indexOf('runtime-')===0)v.runtime[field.slice(8)]=String(value).trim();
    else if(field==='verify-focus')v.focus=String(value);
    else if(field==='verify-opt-slowMo')v.options.slowMo=Number(value)||0;
    else if(field.indexOf('verify-opt-')===0)v.options[field.slice(11)]=!!value;
    else if(field.indexOf('console-')===0){v.console=Object.assign({method:'GET',path:'/',body:''},v.console||{});v.console[field.slice(8)]=String(value);}
    else{
      var round=currentRound(session);
      var finding=round&&round.findings.find(function(item){return item.id===target.getAttribute('data-finding-id');});
      var edit=finding&&finding.edits[Number(target.getAttribute('data-edit-index'))];
      if(edit){
        if(edit.op==='write')edit.content=String(value);else edit.replace=String(value);
        if(finding.decision==='pending'){finding.decision='accepted';render();}
      }
    }
    scheduleSave(session);
    return;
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
    if(stepKey==='type')render();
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
    if(event.target.hasAttribute('data-ds-field')&&event.target.getAttribute('data-ds-field')!=='testdata-object'
      &&event.target.getAttribute('data-ds-field')!=='testdata-objects-all')handleField(event.target);
  });
  root.addEventListener('dragover',function(event){
    var zone=event.target.closest&&event.target.closest('[data-ds-drop]');
    if(!zone)return;
    event.preventDefault();zone.classList.add('is-over');
  });
  root.addEventListener('dragleave',function(event){
    var zone=event.target.closest&&event.target.closest('[data-ds-drop]');
    if(zone&&!zone.contains(event.relatedTarget))zone.classList.remove('is-over');
  });
  root.addEventListener('drop',function(event){
    var zone=event.target.closest&&event.target.closest('[data-ds-drop]');
    var session=currentSession();
    if(!zone||!session)return;
    event.preventDefault();zone.classList.remove('is-over');
    if(isRunning(session)){toast('Bitte warten, bis der laufende Vorgang beendet ist.',true);return;}
    var file=event.dataTransfer&&event.dataTransfer.files&&event.dataTransfer.files[0];
    if(file)uploadTestData(session,file);
  });
  root.addEventListener('change',function(event){
    var target=event.target;
    if(target.getAttribute&&target.getAttribute('data-ds-file')==='testdata'){
      var fileSession=currentSession();
      if(fileSession&&target.files&&target.files[0])uploadTestData(fileSession,target.files[0]);
      target.value='';
      return;
    }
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
  api('GET','/api/dev/capabilities').then(function(caps){capabilities=caps;if(isStaleClient(caps)&&!ui.staleClient){ui.staleClient=true;render();}}).catch(function(){});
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
    if(!Object.keys(runners).length&&!ui.knowledgeApplying)return;
    event.preventDefault();
    event.returnValue='Eine KI-Entwicklung läuft noch.';
  });
}

window.DevStudio={
  clientId:devClientId,
  leaseId:function(sessionId){return runners[sessionId]&&runners[sessionId].leaseId||'';},
  open:open,
  isRunning:function(projectId){return Object.keys(runners).some(function(id){return sessions[id]&&(!projectId||sessions[id].projectId===String(projectId));});},
  buttonHtml:function(projectId,label){
    return '<button type="button" class="btn btn-secondary ds-open-btn" data-dev-studio-open="'+esc(projectId)+'" title="Projekt mit KI weiterentwickeln">'+icon('smart_toy')+esc(label||'KI-Entwicklung')+'</button>';
  },
  _test:{saveSession:saveSession,normalizeSession:normalizeSession,parseEditBlocks:parseEditBlocks,normalizePlan:normalizePlan,digestDocument:digestDocument,buildStepPrompt:buildStepPrompt,
    buildCommitMessage:buildCommitMessage,computeProgress:computeProgress,stepSearchTerms:stepSearchTerms,treeForPrompt:treeForPrompt,
    deleteTestDataObjects:deleteTestDataObjects,bindRoot:bindRoot,
    parseJsonLoose:parseJsonLoose,defaultWorkBranch:defaultWorkBranch,createSession:createSession,runExecution:runExecution,runPlanning:runPlanning,completeWithoutChanges:completeWithoutChanges,detectRepetition:detectRepetition,buildStepPrompt:buildStepPrompt,buildRepairPrompt:buildRepairPrompt,buildFormatFixPrompt:buildFormatFixPrompt,generateStepEdits:generateStepEdits,executeStep:executeStep,buildReport:buildReport,buildCopilotPrompt:buildCopilotPrompt,implementWithCopilot:implementWithCopilot,copilotFeed:copilotFeed,editStreamFeed:editStreamFeed,liveFeedItems:liveFeedItems,selectKnowledge:selectKnowledge,knowledgeSectionsFromDocuments:knowledgeSectionsFromDocuments,stepKnowledge:stepKnowledge,relevanceTerms:relevanceTerms,fitPromptToBudget:fitPromptToBudget,aiBudget:aiBudget,planStepParts:planStepParts,generateEditsChunked:generateEditsChunked,mergeEdits:mergeEdits,evaluateExpectations:evaluateExpectations,parseFindings:parseFindings,normalizeTestPlan:normalizeTestPlan,browserStepsHtml:browserStepsHtml,renderRoundPanel:renderRoundPanel,runVerificationRound:runVerificationRound,applyFindings:applyFindings,requestMarkFixes:requestMarkFixes,openLiveVerification:openLiveVerification,liveCheckSteps:liveCheckSteps,testDbContext:testDbContext,generateTestData:generateTestData,buildGeneratorPrompt:buildGeneratorPrompt,renderTestDataCard:renderTestDataCard,convertTestData:convertTestData,uploadTestData:uploadTestData,renderTestEnvCard:renderTestEnvCard,liveAccountsStrip:liveAccountsStrip,testdataState:testdataState,ensureVerification:ensureVerification,stageReachable:stageReachable,sanitizeRuntime:sanitizeRuntime,guessRuntime:guessRuntime,fullProjectStart:fullProjectStart,entryEnvPrefix:entryEnvPrefix,loadProjectFacts:loadProjectFacts,sessions:sessions,aiJson:aiJson,syncTask:syncTask,runSnapshot:runSnapshot,normalizeKnowledgeProposals:normalizeKnowledgeProposals,applyKnowledgeProposal:applyKnowledgeProposal,applyKnowledgeDecisions:applyKnowledgeDecisions,ui:ui}
};

})();
