// Toolbar-Assistent: Mitarbeiter mit hinterlegtem GitHub-Konto erstellen per KI erledigte Aufgaben aus neuen Commits.
(function(){
'use strict';

var GROUP_ID='commit-ai-toolbar-group';
var BUTTON_ID='commit-ai-btn';
var OVERLAY_ID='commit-ai-modal';
var STEPS=[
  {id:'check',short:'Pruefen',title:'Voraussetzungen pruefen'},
  {id:'fetch',short:'Abrufen',title:'Commits abrufen'},
  {id:'select',short:'Auswaehlen',title:'Commits auswaehlen'},
  {id:'translate',short:'Uebersetzen',title:'KI-Uebersetzung'},
  {id:'group',short:'Themen',title:'Themen bilden'},
  {id:'review',short:'Speichern',title:'Pruefen und speichern'}
];
// Teilschritte der Themenbildung (Meldungen aus AIConfModule.prepareCommitTopics) mit Fortschrittsanteil.
var GROUP_PHASES=[
  {match:/Codestellen|Dateiliste|Dateien fuer Commit/,label:'Geaenderte Codestellen laden',from:0,to:0.25},
  {match:/thematisch zugeordnet|einzeln uebernommen|KI-Zuordnungen|dieselben Codestellen/,label:'Commits thematisch zuordnen',from:0.25,to:0.55},
  {match:/abgeglichen|Abgleich|Themenpaar/,label:'Themen abgleichen',from:0.55,to:0.65},
  {match:/zusammengefasst|Aufgabentitel/,label:'Themen zusammenfassen',from:0.65,to:0.9},
  {match:/Label/i,label:'Labels vorschlagen',from:0.9,to:1}
];

var state=freshState();
var escapeBound=false;

function freshState(){
  return {projectId:'',statuses:{},details:{},current:-1,sub:0,subLabel:'',log:[],running:false,
    onlyOwn:true,project:null,meta:null,groups:null,savedCount:0,finished:false,handedOff:false,lastError:''};
}
function escapeHtml(value){
  return String(value===undefined||value===null?'':value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function byId(id){return document.getElementById(id);}
function auth(){return window.AuthManager||null;}
function currentUser(){var manager=auth();return manager&&typeof manager.getCurrentUser==='function'?manager.getCurrentUser():null;}
function mode(){var manager=auth();return manager&&typeof manager.getMode==='function'?String(manager.getMode()||''):'';}
function isPrivileged(){return ['admin','management','setup'].indexOf(mode())!==-1;}

function githubHandle(user){
  var github=user&&user.github||{};
  var username=String(github.username||'').trim().replace(/^@+/,'');
  if(username)return username;
  var profile=String(github.profileUrl||'').trim().match(/^https?:\/\/(?:www\.)?github\.com\/([a-z0-9-]+)\/?(?:[?#].*)?$/i);
  return profile?profile[1]:'';
}
function isEligible(){
  var user=currentUser(),manager=auth();
  if(!user||!githubHandle(user))return false;
  if(['admin','management','setup','employee'].indexOf(mode())===-1)return false;
  return !manager||typeof manager.canCreateTask!=='function'||manager.canCreateTask();
}
function projectTitle(project){return String(project&&(project.title||project.name)||'Unbenanntes Projekt');}
function githubProjects(){
  if(!window.DataLayer||typeof window.DataLayer.getProjects!=='function')return [];
  var projects=window.DataLayer.getProjects()||[],manager=auth();
  if(manager&&typeof manager.getVisibleProjects==='function')projects=manager.getVisibleProjects(projects);
  return projects.filter(function(project){return project&&project.github&&project.github.owner&&project.github.repo;})
    .sort(function(a,b){return projectTitle(a).localeCompare(projectTitle(b),'de');});
}
function repositoryOf(project){return String(project.github.owner)+'/'+String(project.github.repo);}

// ---------- Toolbar ----------
function ensureToolbarButton(){
  var actions=document.querySelector('.toolbar-actions');
  if(!actions)return null;
  var group=byId(GROUP_ID);
  if(!group){
    group=document.createElement('div');
    group.id=GROUP_ID;
    group.className='toolbar-group toolbar-group-commit-ai';
    group.hidden=true;
    group.innerHTML='<button id="'+BUTTON_ID+'" class="btn btn-secondary commit-ai-toolbar-btn" type="button" title="Erledigte Aufgaben per KI aus neuen GitHub-Commits erstellen" aria-haspopup="dialog">'
      +'<span class="material-symbols-rounded" aria-hidden="true">auto_awesome</span><span class="commit-ai-toolbar-label">KI-Aufgaben aus Commits</span></button>';
    var anchor=byId('workplace-toolbar-group')||byId('auth-toolbar-group');
    if(anchor&&anchor.parentNode===actions)actions.insertBefore(group,anchor);else actions.appendChild(group);
    byId(BUTTON_ID).addEventListener('click',openDialog);
  }
  return group;
}
function updateToolbarButton(){
  var group=ensureToolbarButton();
  if(!group)return;
  var eligible=isEligible();
  group.hidden=!eligible;
  if(!eligible&&byId(OVERLAY_ID)&&!byId(OVERLAY_ID).classList.contains('hidden'))closeDialog();
  var button=byId(BUTTON_ID);
  var pending=!!(state.groups&&!state.finished);
  button.classList.toggle('is-running',state.running);
  button.classList.toggle('is-pending',pending&&!state.running);
  button.title=state.running?'KI-Assistent arbeitet – Fortschritt anzeigen':pending?'Vorbereitete Aufgaben warten auf Pruefung – fortsetzen':'Erledigte Aufgaben per KI aus neuen GitHub-Commits erstellen';
}

// ---------- Dialog ----------
function ensureOverlay(){
  var overlay=byId(OVERLAY_ID);
  if(overlay)return overlay;
  overlay=document.createElement('div');
  overlay.id=OVERLAY_ID;
  overlay.className='modal-overlay update-overlay commit-ai-overlay hidden';
  overlay.setAttribute('role','dialog');
  overlay.setAttribute('aria-modal','true');
  overlay.setAttribute('aria-labelledby','commit-ai-title');
  overlay.innerHTML='<div class="modal update-dialog commit-ai-dialog">'
    +'<div class="update-header"><span class="material-symbols-rounded" aria-hidden="true">auto_awesome</span><div><h2 id="commit-ai-title">KI-Aufgaben aus GitHub-Commits</h2><p id="commit-ai-subtitle"></p></div>'
    +'<button type="button" class="btn btn-secondary commit-ai-close" id="commit-ai-close" aria-label="Dialog schliessen"><span class="material-symbols-rounded" aria-hidden="true">close</span></button></div>'
    +'<div class="commit-ai-status" id="commit-ai-status">'
    +'<ol class="commit-ai-steps" id="commit-ai-steps" aria-label="Prozessschritte"></ol>'
    +'<div class="commit-ai-progress" id="commit-ai-progress" data-state="idle"><div class="commit-ai-progress-head"><span id="commit-ai-progress-label">Bereit</span><span class="update-progress-value" id="commit-ai-progress-value">0 %</span></div>'
    +'<div class="update-progress-track" role="progressbar" aria-labelledby="commit-ai-progress-label" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" id="commit-ai-progress-track"><span class="update-progress-fill" id="commit-ai-progress-fill"></span></div>'
    +'<small class="commit-ai-substatus" id="commit-ai-substatus"></small></div>'
    +'<div class="commit-ai-callout" id="commit-ai-callout" role="status" aria-live="polite"></div>'
    +'</div>'
    +'<div class="commit-ai-stage" id="commit-ai-stage"></div>'
    +'<details class="commit-ai-log" id="commit-ai-log-wrap"><summary><span class="material-symbols-rounded" aria-hidden="true">terminal</span><span>Ablaufprotokoll</span><span class="commit-ai-log-count" id="commit-ai-log-count"></span><span class="commit-ai-log-last" id="commit-ai-log-last"></span></summary><div class="update-console" id="commit-ai-log" role="log"></div></details>'
    +'<div class="update-actions"><button type="button" class="btn btn-secondary" id="commit-ai-stop" hidden><span class="material-symbols-rounded" aria-hidden="true">stop_circle</span><span>KI-Arbeit stoppen</span></button>'
    +'<button type="button" class="btn btn-secondary" id="commit-ai-restart" hidden><span class="material-symbols-rounded" aria-hidden="true">restart_alt</span><span>Neu starten</span></button>'
    +'<button type="button" class="btn btn-secondary" id="commit-ai-dismiss">Schliessen</button></div>'
    +'</div>';
  document.body.appendChild(overlay);
  byId('commit-ai-close').addEventListener('click',closeDialog);
  byId('commit-ai-dismiss').addEventListener('click',closeDialog);
  byId('commit-ai-stop').addEventListener('click',stopRun);
  byId('commit-ai-restart').addEventListener('click',function(){
    if(state.running)return;
    var previousProject=state.projectId;
    state=freshState();
    state.projectId=previousProject;
    renderAll();
    renderStart();
  });
  overlay.addEventListener('click',function(event){if(event.target===overlay)closeDialog();});
  if(!escapeBound){
    escapeBound=true;
    document.addEventListener('keydown',function(event){
      var current=byId(OVERLAY_ID);
      if(event.key==='Escape'&&current&&!current.classList.contains('hidden'))closeDialog();
    });
  }
  return overlay;
}
function openDialog(){
  if(!isEligible()){notify('Bitte im Mitarbeiterprofil ein GitHub-Konto hinterlegen.',true);return;}
  var overlay=ensureOverlay();
  overlay.classList.remove('hidden');
  overlay.setAttribute('aria-hidden','false');
  var user=currentUser();
  byId('commit-ai-subtitle').textContent='Angemeldet als '+String(user&&user.name||'Mitarbeiter')+' · GitHub @'+githubHandle(user);
  renderAll();
  if(!state.finished)state.handedOff=false;
  if(state.running)return;
  if(state.finished)renderFinished();
  else if(state.groups)renderReview();
  else if(state.current<0)renderStart();
  renderCallout();
  var focusTarget=overlay.querySelector('#commit-ai-project')||overlay.querySelector('#commit-ai-open-tasks')||byId('commit-ai-close');
  if(focusTarget)focusTarget.focus();
}
function closeDialog(){
  var overlay=byId(OVERLAY_ID);
  if(!overlay)return;
  overlay.classList.add('hidden');
  overlay.setAttribute('aria-hidden','true');
  if(state.running)log('Dialog geschlossen – der Ablauf laeuft im Hintergrund weiter. Ueber den Toolbar-Button jederzeit wieder einblendbar.');
  updateToolbarButton();
}
function notify(message,isError){
  if(window.QuickTaskModule&&typeof window.QuickTaskModule.showToast==='function')window.QuickTaskModule.showToast(message,!!isError);
  else if(isError)window.alert(message);
}

// ---------- Fortschritt ----------
function logLine(entry){
  var line=document.createElement('div');
  line.className='commit-ai-log-line is-'+entry.level;
  line.textContent='['+entry.time+'] '+entry.message;
  return line;
}
function renderLogSummary(){
  var count=byId('commit-ai-log-count'),last=byId('commit-ai-log-last');
  if(!count||!last)return;
  var entry=state.log[state.log.length-1];
  count.textContent=state.log.length?'('+state.log.length+')':'';
  last.textContent=entry?entry.message:'';
  last.className='commit-ai-log-last is-'+(entry?entry.level:'info');
}
function log(message,level){
  var entry={time:new Date().toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'}),message:String(message),level:level||'info'};
  state.log.push(entry);
  var host=byId('commit-ai-log');
  if(host){host.appendChild(logLine(entry));host.scrollTop=host.scrollHeight;}
  renderLogSummary();
}
function stepIndex(id){for(var index=0;index<STEPS.length;index++)if(STEPS[index].id===id)return index;return -1;}
function setStep(id,status,detail){
  state.statuses[id]=status;
  if(detail!==undefined)state.details[id]=detail;
  if(status==='active'||status==='waiting'){state.current=stepIndex(id);state.sub=0;state.subLabel='';}
  if(status==='error')state.lastError=detail||'';
  else if(status==='active')state.lastError='';
  var step=STEPS[stepIndex(id)];
  if(status==='active')log('Schritt '+(stepIndex(id)+1)+'/'+STEPS.length+' gestartet: '+step.title+(detail?' – '+detail:''));
  else if(status==='done')log('Schritt '+(stepIndex(id)+1)+'/'+STEPS.length+' abgeschlossen: '+step.title+(detail?' – '+detail:''),'success');
  else if(status==='error')log('Schritt '+(stepIndex(id)+1)+'/'+STEPS.length+' fehlgeschlagen: '+step.title+(detail?' – '+detail:''),'error');
  renderSteps();
  renderProgress();
}
function setSub(fraction,label){
  if(typeof fraction==='number'&&isFinite(fraction))state.sub=Math.max(state.sub,Math.min(1,Math.max(0,fraction)));
  if(label!==undefined)state.subLabel=label;
  renderProgress();
}
function overallPercent(){
  var done=STEPS.filter(function(step){return state.statuses[step.id]==='done';}).length;
  var activeStep=STEPS[state.current];
  var partial=activeStep&&state.statuses[activeStep.id]==='active'?state.sub:0;
  return Math.round(Math.min(1,(done+partial)/STEPS.length)*100);
}
function renderSteps(){
  var host=byId('commit-ai-steps');
  if(!host)return;
  var marks={done:'check',error:'priority_high',skipped:'remove',waiting:'touch_app'};
  var labels={pending:'ausstehend',active:'laeuft',waiting:'Ihre Eingabe noetig',done:'erledigt',error:'Fehler',skipped:'uebersprungen'};
  host.innerHTML=STEPS.map(function(step,index){
    var status=state.statuses[step.id]||'pending';
    var mark=marks[status]?'<span class="material-symbols-rounded" aria-hidden="true">'+marks[status]+'</span>':'<span aria-hidden="true">'+(index+1)+'</span>';
    return '<li class="commit-ai-step is-'+status+'"'+(index===state.current?' aria-current="step"':'')+' title="'+escapeHtml(step.title+': '+(state.details[step.id]||labels[status]))+'">'
      +'<span class="commit-ai-step-dot">'+mark+'</span><span class="commit-ai-step-label">'+escapeHtml(step.short)+'</span>'
      +'<span class="sr-only">'+escapeHtml(step.title)+' – '+labels[status]+'</span></li>';
  }).join('');
}
// Klare Ansage, ob der Nutzer gerade warten muss oder etwas tun soll.
function calloutInfo(){
  var current=STEPS[state.current],status=current?state.statuses[current.id]:'';
  var errorPrefix=state.lastError?'Fehler: '+state.lastError+' ':'';
  if(state.finished)return {kind:'done',icon:'check_circle',title:'Fertig',text:state.savedCount?state.savedCount+' Aufgabe(n) gespeichert. Sie muessen nichts weiter tun.':'Keine neuen Commits vorhanden. Sie muessen nichts tun.'};
  if(state.handedOff)return {kind:'action',icon:'touch_app',title:'Ihre Aktion',text:'Im geoeffneten Aufgabendialog die Mitarbeiterzuordnung pruefen und "Speichern" klicken.'};
  if(state.running)return {kind:'wait',icon:'hourglass_top',title:'Bitte warten',text:(current?current.title:'Vorgang')+' laeuft automatisch'+(state.subLabel?' ('+state.subLabel+')':'')+'. Sie muessen nichts tun.'};
  if(current&&current.id==='select'&&status==='waiting')return {kind:state.lastError?'error':'action',icon:'touch_app',title:'Ihre Aktion',text:errorPrefix+'Commits in der Liste an- oder abwaehlen und unten auf "Commits uebersetzen" klicken.',target:'[data-commit-translate]',button:'Zur Auswahl'};
  if(current&&current.id==='review'&&(status==='waiting'||status==='error'))return {kind:state.lastError?'error':'action',icon:'touch_app',title:'Ihre Aktion',text:errorPrefix+'Vorgeschlagene Aufgaben pruefen, ggf. abwaehlen und "Im Aufgabendialog pruefen und speichern" klicken.',target:'#commit-ai-open-tasks',button:'Zu den Aufgaben'};
  return {kind:state.lastError?'error':'action',icon:'touch_app',title:'Ihre Aktion',text:errorPrefix+'Projekt waehlen und "Commits abrufen" klicken.',target:'#commit-ai-start',button:'Zum Start'};
}
function renderCallout(){
  var host=byId('commit-ai-callout');
  if(!host)return;
  var info=calloutInfo();
  var target=info.target?stage()&&stage().querySelector(info.target):null;
  host.className='commit-ai-callout is-'+info.kind;
  host.innerHTML='<span class="material-symbols-rounded" aria-hidden="true">'+info.icon+'</span><span><strong>'+escapeHtml(info.title)+':</strong> '+escapeHtml(info.text)+'</span>'
    +(target?'<button type="button" class="btn btn-secondary commit-ai-jump">'+escapeHtml(info.button)+'<span class="material-symbols-rounded" aria-hidden="true">arrow_downward</span></button>':'');
  var jump=host.querySelector('.commit-ai-jump');
  if(jump)jump.addEventListener('click',function(){
    target.scrollIntoView({behavior:'smooth',block:'center'});
    target.focus({preventScroll:true});
  });
}
function renderProgress(){
  var box=byId('commit-ai-progress');
  if(!box)return;
  var percent=overallPercent();
  var activeStep=STEPS[state.current];
  var status=activeStep?state.statuses[activeStep.id]:'';
  box.setAttribute('data-state',state.lastError?'error':state.running?'running':percent>=100?'done':'idle');
  byId('commit-ai-progress-fill').style.width=percent+'%';
  byId('commit-ai-progress-value').textContent=percent+' %';
  byId('commit-ai-progress-track').setAttribute('aria-valuenow',String(percent));
  byId('commit-ai-progress-label').textContent=state.finished?'Abgeschlossen'
    :activeStep?'Schritt '+(state.current+1)+'/'+STEPS.length+' · '+activeStep.title
    :'Bereit zum Start';
  byId('commit-ai-substatus').textContent=status==='active'&&state.subLabel?state.subLabel+(state.sub>0?' · '+Math.round(state.sub*100)+' %':''):'';
  byId('commit-ai-stop').hidden=!state.running;
  byId('commit-ai-restart').hidden=state.running||state.current<0;
  renderCallout();
  updateToolbarButton();
}
function renderLog(){
  var host=byId('commit-ai-log');
  if(!host)return;
  host.innerHTML='';
  state.log.forEach(function(entry){host.appendChild(logLine(entry));});
  host.scrollTop=host.scrollHeight;
  renderLogSummary();
}
function renderAll(){renderSteps();renderProgress();renderLog();}
function stage(){return byId('commit-ai-stage');}
function setRunning(running){state.running=running;renderProgress();}
function errorText(error){return error&&error.name==='AbortError'?'KI-Arbeit wurde gestoppt.':String(error&&error.message||error);}
function stopRun(){
  if(!state.running)return;
  log('Stopp angefordert – laufende KI-Anfragen werden abgebrochen ...','warn');
  if(state.controller)state.controller.abort();
}

// ---------- Schritt 0: Start ----------
function renderStart(){
  var host=stage();
  if(!host)return;
  var projects=githubProjects();
  if(!state.projectId&&projects.length===1)state.projectId=String(projects[0].id);
  var providerHtml=window.LocalOllama&&typeof window.LocalOllama.providerSelectHtml==='function'?window.LocalOllama.providerSelectHtml('commit-ai-provider'):'';
  host.innerHTML='<div class="commit-ai-start">'
    +'<p class="commit-ai-intro">Neue Commits werden geladen, per KI uebersetzt, zu Aufgaben gebuendelt und anschliessend zur Pruefung im Aufgabendialog geoeffnet.</p>'
    +(projects.length
      ?'<label class="form-group"><span>Projekt mit GitHub-Repository</span><select id="commit-ai-project"><option value="">Projekt auswaehlen</option>'
        +projects.map(function(project){return '<option value="'+escapeHtml(project.id)+'"'+(String(project.id)===state.projectId?' selected':'')+'>'+escapeHtml(projectTitle(project))+' ('+escapeHtml(repositoryOf(project))+')</option>';}).join('')+'</select></label>'
      :'<p class="commit-ai-warning">Keines Ihrer sichtbaren Projekte ist mit einem GitHub-Repository verknuepft. Bitte zuerst im Projekt ein Repository hinterlegen.</p>')
    +providerHtml
    +(isPrivileged()
      ?'<label class="commit-ai-check"><input type="checkbox" id="commit-ai-only-own"'+(state.onlyOwn?' checked':'')+'> Nur meine eigenen Commits (GitHub @'+escapeHtml(githubHandle(currentUser()))+')</label>'
      :'<p class="commit-ai-hint"><span class="material-symbols-rounded" aria-hidden="true">info</span>Es werden nur Commits angezeigt, die Ihrem GitHub-Konto @'+escapeHtml(githubHandle(currentUser()))+' bzw. Ihren Commit-Aliasen zugeordnet sind.</p>')
    +'<div class="update-actions"><button type="button" class="btn btn-primary" id="commit-ai-start"'+(projects.length?'':' disabled')+'><span class="material-symbols-rounded" aria-hidden="true">play_arrow</span><span>Commits abrufen</span></button></div>'
    +'</div>';
  if(window.LocalOllama&&typeof window.LocalOllama.bindProviderSelect==='function')window.LocalOllama.bindProviderSelect(host);
  var select=byId('commit-ai-project');
  if(select)select.addEventListener('change',function(){state.projectId=String(this.value||'');});
  var own=byId('commit-ai-only-own');
  if(own)own.addEventListener('change',function(){state.onlyOwn=!!this.checked;});
  byId('commit-ai-start').addEventListener('click',startRun);
  renderCallout();
}

// ---------- Schritte 1-2: Pruefen und Abrufen ----------
function startRun(){
  if(state.running)return;
  var keepProject=state.projectId,keepOwn=state.onlyOwn,previousLog=[];
  state=freshState();
  state.projectId=keepProject;state.onlyOwn=isPrivileged()?keepOwn:true;state.log=previousLog;
  renderAll();
  stage().innerHTML='';
  setRunning(true);
  setStep('check','active');
  var user=currentUser();
  try{
    if(!user||!githubHandle(user))throw new Error('Im Mitarbeiterprofil ist kein GitHub-Konto hinterlegt.');
    log('GitHub-Konto erkannt: @'+githubHandle(user));
    var project=githubProjects().find(function(item){return String(item.id)===state.projectId;});
    if(!project)throw new Error('Bitte ein Projekt mit verknuepftem GitHub-Repository auswaehlen.');
    state.project=project;
    log('Projekt: '+projectTitle(project)+' · Repository '+repositoryOf(project));
    setSub(0.4);
    if(!window.AIConfModule||typeof window.AIConfModule.fetchRecentCommits!=='function'||typeof window.AIConfModule.translateCommitBatch!=='function'||typeof window.AIConfModule.prepareCommitTopics!=='function'||typeof window.AIConfModule.openCommitTopicTasks!=='function')throw new Error('Das KI-Modul fuer Commits ist nicht geladen.');
    if(!window.LocalOllama||typeof window.LocalOllama.generate!=='function')throw new Error('Die KI-Schnittstelle ist nicht verfuegbar.');
    if(!window.QuickTaskModule||typeof window.QuickTaskModule.open!=='function')throw new Error('Der Aufgabendialog ist nicht verfuegbar.');
    var providerId=typeof window.LocalOllama.getSelection==='function'?window.LocalOllama.getSelection():(typeof window.LocalOllama.getProvider==='function'?window.LocalOllama.getProvider():'');
    var provider=(typeof window.LocalOllama.providers==='function'?window.LocalOllama.providers():[]).find(function(item){return item.id===providerId;});
    log('KI-Schnittstelle: '+(provider?provider.label:providerId||'Standard'));
    log(user.github&&String(user.github.privateAccessToken||'').trim()?'Persoenlicher GitHub-Token wird fuer den Abruf verwendet (wird nicht an die KI gesendet).':'Kein persoenlicher GitHub-Token hinterlegt – Abruf ueber zentralen Token bzw. oeffentlichen Zugriff.');
    log(state.onlyOwn?'Filter: nur eigene Commits.':'Filter: Commits aller Autoren.');
    setStep('check','done','@'+githubHandle(user)+' · '+repositoryOf(project));
  }catch(error){
    setStep('check','error',errorText(error));
    setRunning(false);
    renderStart();
    return;
  }
  fetchStep();
}
function fetchStep(){
  var runState=state;
  var project=state.project,repository=repositoryOf(project),until=new Date().toISOString();
  state.meta={repository:repository,since:'',until:until};
  setStep('fetch','active','Branches und Commit-Historien von '+repository+' werden geladen ...');
  setSub(0.1,'GitHub-Abruf laeuft (alle Branches, alle Seiten)');
  var startedAt=Date.now();
  window.AIConfModule.fetchRecentCommits(project,'',until).then(function(commits){
    if(state!==runState)return;
    var branches={};
    commits.forEach(function(commit){(commit.branches||[]).forEach(function(name){branches[name]=true;});});
    log(commits.length+' Commit(s) aus '+Object.keys(branches).length+' Branch(es) geladen ('+Math.round((Date.now()-startedAt)/100)/10+' s).');
    setSub(0.7,'Abgleich mit bereits dokumentierten Commits');
    var imported=typeof window.AIConfModule.importedCommitShas==='function'?window.AIConfModule.importedCommitShas(project.id,repository):new Set();
    var fresh=commits.filter(function(commit){return !imported.has(commit.sha);});
    if(commits.length-fresh.length)log((commits.length-fresh.length)+' Commit(s) sind bereits als Aufgabe dokumentiert und werden ausgelassen.');
    var visible=fresh;
    if(state.onlyOwn){
      var user=currentUser(),employees=window.DataLayer&&window.DataLayer.getEmployees?window.DataLayer.getEmployees()||[]:[];
      var matcher=window.QuickTaskModule&&window.QuickTaskModule.findGitHubCommitEmployee;
      if(typeof matcher!=='function')throw new Error('Die Zuordnung von Commits zu Mitarbeitern ist nicht verfuegbar.');
      visible=fresh.filter(function(commit){return matcher(commit,employees)===String(user&&user.id||'');});
      if(fresh.length-visible.length)log((fresh.length-visible.length)+' Commit(s) anderer Autoren bzw. ohne eindeutige Zuordnung ausgeblendet.');
    }
    if(!visible.length){
      setStep('fetch','done','Keine neuen Commits vorhanden');
      ['select','translate','group','review'].forEach(function(id){state.statuses[id]='skipped';});
      state.finished=true;
      log('Keine neuen, noch nicht dokumentierten Commits gefunden. Es ist nichts zu tun.','success');
      setRunning(false);
      renderSteps();renderProgress();
      stage().innerHTML='<p class="commit-ai-empty"><span class="material-symbols-rounded" aria-hidden="true">inbox</span>Keine neuen Commits'+(state.onlyOwn?' von Ihnen':'')+' in '+escapeHtml(repository)+' gefunden.</p>';
      return;
    }
    setStep('fetch','done',visible.length+' neue Commit(s) bereit');
    setRunning(false);
    selectStep(visible);
  }).catch(function(error){
    if(state!==runState)return;
    setStep('fetch','error',errorText(error));
    setRunning(false);
    renderStart();
  });
}

// ---------- Schritte 3-5: Auswahl, Uebersetzung, Themen ----------
function selectStep(commits){
  setStep('select','waiting','Bitte Commits auswaehlen und Uebersetzung starten');
  log('Bitte die zu uebernehmenden Commits auswaehlen (standardmaessig die neuesten 20).');
  var host=stage();
  host.innerHTML='<div class="commit-ai-selection" id="commit-ai-selection"></div>';
  window.AIConfModule.renderCommitSelection(byId('commit-ai-selection'),commits,processSelection,{repository:state.meta.repository});
  renderCallout();
}
function processSelection(selected){
  var runState=state;
  state.controller=new AbortController();
  var options={signal:state.controller.signal,
    selection:window.LocalOllama.getSelection&&window.LocalOllama.getSelection()};
  function checkRun(){
    if(state!==runState||options.signal.aborted)throw Object.assign(new Error('Abgebrochen'),{name:'AbortError'});
  }
  var project=state.project;
  var imported=window.AIConfModule.importedCommitShas(project.id,state.meta.repository);
  if(selected.some(function(commit){return imported.has(commit.sha);})){
    var conflict=new Error('Mindestens ein ausgewaehlter Commit wurde inzwischen uebernommen. Bitte neu starten.');
    log(conflict.message,'error');
    throw conflict;
  }
  setStep('select','done',selected.length+' Commit(s) ausgewaehlt');
  ['translate','group'].forEach(function(id){state.statuses[id]='pending';delete state.details[id];});
  setRunning(true);
  setStep('translate','active',selected.length+' Commit(s) werden uebersetzt');
  return window.AIConfModule.translateCommitBatch(project,selected,function(message,done,total){
    checkRun();
    log(message);
    if(typeof done==='number'&&total)setSub(done/total,'Uebersetzt: '+done+' / '+total+' Commit(s)');
  },options).then(function(translated){
    checkRun();
    setStep('translate','done',translated.length+' Commit(s) zweisprachig uebersetzt');
    setStep('group','active','Codestellen werden analysiert');
    var phaseIndex=-1;
    return window.AIConfModule.prepareCommitTopics(project,translated,function(message){
      checkRun();
      log(message);
      var phase=-1;
      GROUP_PHASES.forEach(function(item,index){if(phase===-1&&item.match.test(message))phase=index;});
      if(phase>phaseIndex)phaseIndex=phase;
      var current=GROUP_PHASES[Math.max(0,phaseIndex)];
      var counts=String(message).match(/(\d+)\s*\/\s*(\d+)/);
      var inner=counts&&Number(counts[2])?Number(counts[1])/Number(counts[2]):0;
      if(phase===phaseIndex&&phase!==-1)setSub(current.from+(current.to-current.from)*inner,current.label);
      else setSub(current.from,current.label);
      state.details.group=current.label+' ...';
      renderSteps();
    },options);
  }).then(function(groups){
    checkRun();
    var standalone=groups.filter(function(group){return group.standalone;}).length;
    setStep('group','done',groups.length+' Thema/Themen'+(standalone?' (davon '+standalone+' Einzelaufgabe(n))':''));
    state.groups=groups.map(function(group){return Object.assign({},group,{selected:true});});
    setRunning(false);
    renderReview();
  }).catch(function(error){
    if(state!==runState)throw error;
    var active=state.statuses.group==='active'?'group':'translate';
    setStep(active,'error',errorText(error));
    log('Auswahl anpassen und erneut starten. Bereits erfolgreiche Uebersetzungen bleiben zwischengespeichert.','warn');
    state.statuses.select='waiting';
    state.current=stepIndex('select');
    state.sub=0;state.subLabel='';
    setRunning(false);
    renderSteps();
    throw error;
  });
}

// ---------- Schritt 6: Pruefen und speichern ----------
function renderReview(){
  setStep('review','waiting','Themen pruefen und in den Aufgabendialog uebernehmen');
  var host=stage();
  host.innerHTML='<div class="commit-ai-review"><p class="commit-ai-intro"><strong>'+state.groups.length+' Aufgabe(n) vorbereitet.</strong> Titel, Labels und Mitarbeiterzuordnung lassen sich im Aufgabendialog noch anpassen. KI-Ergebnisse bitte pruefen.</p>'
    +'<div class="commit-ai-topic-list">'+state.groups.map(function(group,index){
      return '<label class="commit-ai-topic"><input type="checkbox" data-commit-ai-topic="'+index+'"'+(group.selected?' checked':'')+'>'
        +'<span><strong>'+escapeHtml(group.title)+'</strong><small>EN: '+escapeHtml(group.titleEn)+'</small>'
        +'<small class="commit-ai-topic-desc">'+escapeHtml(group.descriptionDe)+'</small>'
        +'<span class="commit-ai-topic-meta"><span><span class="material-symbols-rounded" aria-hidden="true">commit</span>'+group.commits.length+' Commit(s)</span>'
        +(group.standalone?'<span class="commit-ai-badge">Einzelaufgabe</span>':'')
        +(Array.isArray(group.labelNames)?group.labelNames.map(function(name){return '<span class="commit-ai-badge">'+escapeHtml(name)+'</span>';}).join(''):'')
        +'</span></span></label>';
    }).join('')+'</div>'
    +'<div class="commit-selection-actionbar"><span class="commit-selection-count" id="commit-ai-topic-count"></span><button type="button" class="btn btn-primary" id="commit-ai-open-tasks"><span class="material-symbols-rounded" aria-hidden="true">playlist_add_check</span><span>Im Aufgabendialog pruefen und speichern</span></button></div>'
    +'<small class="commit-ai-hint">Wird der Aufgabendialog abgebrochen, laesst sich der Entwurf ueber den Toolbar-Button fortsetzen.</small></div>';
  function updateTopicCount(){
    var count=state.groups.filter(function(group){return group.selected;}).length;
    byId('commit-ai-topic-count').textContent=count+' von '+state.groups.length+' Aufgabe(n) ausgewaehlt';
    byId('commit-ai-open-tasks').disabled=!count;
  }
  host.querySelectorAll('[data-commit-ai-topic]').forEach(function(input){
    input.addEventListener('change',function(){state.groups[Number(this.getAttribute('data-commit-ai-topic'))].selected=this.checked;updateTopicCount();});
  });
  byId('commit-ai-open-tasks').addEventListener('click',handOff);
  updateTopicCount();
  renderCallout();
}
function handOff(){
  var chosen=state.groups.filter(function(group){return group.selected;});
  if(!chosen.length){log('Bitte mindestens ein Thema auswaehlen.','warn');notify('Bitte mindestens ein Thema auswaehlen.',true);return;}
  var project=githubProjects().find(function(item){return String(item.id)===String(state.project.id);})||state.project;
  try{
    window.AIConfModule.openCommitTopicTasks(project,state.meta,chosen,function(_task,tasks){
      state.savedCount=(tasks||[]).length;
      state.finished=true;
      state.handedOff=false;
      setStep('review','done',state.savedCount+' Aufgabe(n) gespeichert');
      log(state.savedCount+' erledigte Aufgabe(n) mit Commit-Teilaufgaben und Kalendereintraegen gespeichert.','success');
      notify(state.savedCount+' Aufgabe(n) aus GitHub-Commits gespeichert.',false);
      openDialog();
    });
  }catch(error){
    setStep('review','error',errorText(error));
    return;
  }
  log(chosen.length+' Thema/Themen an den Aufgabendialog uebergeben – bitte dort Zuordnung pruefen und speichern.');
  state.details.review='Aufgabendialog geoeffnet – bitte dort speichern';
  state.handedOff=true;
  renderSteps();
  renderProgress();
  var overlay=byId(OVERLAY_ID);
  if(overlay){overlay.classList.add('hidden');overlay.setAttribute('aria-hidden','true');}
  updateToolbarButton();
}
function renderFinished(){
  var host=stage();
  if(!host||!state.savedCount)return;
  host.innerHTML='<p class="commit-ai-empty is-success"><span class="material-symbols-rounded" aria-hidden="true">celebration</span>'+state.savedCount+' Aufgabe(n) aus '+escapeHtml(state.meta.repository)+' als erledigt gespeichert. Sie erscheinen in Aufgaben, Arbeitsfluss und Kalender.</p>';
  renderCallout();
}

function init(){
  updateToolbarButton();
  window.addEventListener('authChanged',function(){
    if(state.controller)state.controller.abort();
    state=freshState();
    var overlay=byId(OVERLAY_ID);
    if(overlay)overlay.remove();
    updateToolbarButton();
  });
  if(window.DataLayer&&typeof window.DataLayer.on==='function')window.DataLayer.on('dataChanged',updateToolbarButton);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();

window.CommitAiAssistant={open:openDialog,refresh:updateToolbarButton};
})();
