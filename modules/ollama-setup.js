/* ========================================
   Lokales Ollama einrichten
   Prueft auf dem Endgeraet des Browsers HTTPS, Browser, Netzwerk-Berechtigung, Erreichbarkeit,
   OLLAMA_ORIGINS und Modelle und zeigt eine Schritt-fuer-Schritt-Anleitung je Betriebssystem.
   ======================================== */
(function(){'use strict';

var OLLAMA_URL='http://127.0.0.1:11434';
// Chrome names the permission 'loopback-network' (127.0.0.1) or, in older versions, 'local-network-access'.
var PERMISSION_NAMES=['loopback-network','local-network-access','local-network'];
var EXAMPLE_MODEL='qwen3:8b';
var watchedPermissions={};
var dialog=null;
var state={result:null,running:false,os:'',message:''};

function escapeHtml(value){
  return String(value==null?'':value).replace(/[&<>"']/g,function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];});
}

function currentOrigin(){return window.location&&window.location.origin||'';}

function detectOs(){
  var nav=window.navigator||{};
  var text=String(nav.userAgentData&&nav.userAgentData.platform||'')+' '+String(nav.platform||'')+' '+String(nav.userAgent||'');
  if(/Windows|Win32|Win64/i.test(text))return 'windows';
  if(/Mac|iPhone|iPad/i.test(text))return 'macos';
  if(/Linux|X11|CrOS/i.test(text))return 'linux';
  return 'macos';
}

function detectBrowser(){
  var ua=String(window.navigator&&window.navigator.userAgent||'');
  if(/Edg\//.test(ua))return {id:'edge',name:'Microsoft Edge',settings:'edge://settings/content/siteDetails?site='};
  if(/Firefox\/|FxiOS/.test(ua))return {id:'firefox',name:'Firefox',settings:''};
  if(/Chrome\/|Chromium\/|CriOS/.test(ua))return {id:'chrome',name:'Chrome',settings:'chrome://settings/content/siteDetails?site='};
  if(/Safari\//.test(ua))return {id:'safari',name:'Safari',settings:''};
  return {id:'other',name:'Browser',settings:''};
}

function watchPermission(name,status){
  if(!status||watchedPermissions[name])return;
  watchedPermissions[name]=true;
  var onChange=function(){if(dialog&&dialog.open)run(false);};
  if(typeof status.addEventListener==='function')status.addEventListener('change',onChange);
  else status.onchange=onChange;
}

// Reads the permission state without triggering the browser prompt.
function queryPermission(){
  var permissions=window.navigator&&window.navigator.permissions;
  if(!permissions||typeof permissions.query!=='function')return Promise.resolve({name:'',state:'unknown'});
  var index=0;
  function next(){
    if(index>=PERMISSION_NAMES.length)return Promise.resolve({name:'',state:'unknown'});
    var name=PERMISSION_NAMES[index++];
    return Promise.resolve().then(function(){return permissions.query({name:name});}).then(function(status){
      watchPermission(name,status);
      return {name:name,state:String(status&&status.state||'unknown')};
    },next);
  }
  return next();
}

function probe(path,mode){
  return fetch(OLLAMA_URL+path,{method:'GET',mode:mode,credentials:'omit',redirect:'error',cache:'no-store'});
}

// A CORS request fails both when Ollama is down and when it rejects the origin; an opaque no-cors request
// only fails when Ollama is unreachable, which tells the two cases apart.
function checkOllama(){
  return probe('/api/version','cors').then(function(response){
    if(!response.ok)return {state:'rejected',status:response.status};
    return response.json().catch(function(){return {};}).then(function(body){return {state:'ok',version:String(body&&body.version||'')};});
  },function(){
    return probe('/api/version','no-cors').then(function(){return {state:'origin'};},function(){return {state:'offline'};});
  });
}

function checkModels(){
  return probe('/api/tags','cors').then(function(response){
    if(!response.ok)throw new Error('HTTP '+response.status);
    return response.json();
  }).then(function(body){
    if(!body||!Array.isArray(body.models))throw new Error('Ungueltige Modellliste.');
    return body.models.filter(function(model){
      if(Array.isArray(model&&model.capabilities)&&model.capabilities.length)return model.capabilities.indexOf('completion')!==-1;
      return !/embed|(?:^|[\/:_-])(?:bge|e5)(?:[\/:_-]|$)/i.test(String(model&&(model.name||model.model)||''));
    }).map(function(model){return String(model.name||model.model||'');}).filter(Boolean);
  });
}

// Runs all checks; network probes are skipped while the permission is still undecided unless prompt=true,
// so opening the dialog never triggers the browser prompt by itself.
function diagnose(options){
  var prompt=!!(options&&options.prompt);
  var result={origin:currentOrigin(),os:detectOs(),browser:detectBrowser(),secure:window.isSecureContext!==false,
    permission:{name:'',state:'unknown'},ollama:{state:'skipped'},models:null,modelsError:'',checkedAt:new Date().toISOString()};
  if(!result.secure||result.browser.id==='safari')return Promise.resolve(result);
  return queryPermission().then(function(permission){
    result.permission=permission;
    if(permission.state==='denied'&&!prompt)return result;
    if(permission.state==='prompt'&&!prompt)return result;
    return checkOllama().then(function(ollama){
      result.ollama=ollama;
      if(ollama.state!=='ok')return;
      return checkModels().then(function(models){result.models=models;},function(error){result.models=[];result.modelsError=String(error&&error.message||error);});
    }).then(function(){
      if(permission.state==='unknown')return result;
      return queryPermission().then(function(updated){
        result.permission=updated;
        // A blocked request says nothing about Ollama itself.
        if(updated.state==='denied'||updated.state==='prompt'){result.ollama={state:'skipped'};result.models=null;result.modelsError='';}
        return result;
      });
    });
  });
}

function isReady(result){
  return !!(result&&result.secure&&result.browser.id!=='safari'&&result.permission.state!=='denied'&&result.permission.state!=='prompt'
    &&result.ollama.state==='ok'&&result.models&&result.models.length);
}

function checks(result){
  var list=[];
  var host=window.location&&window.location.host||'';
  var path=window.location&&window.location.pathname||'/app.html';
  var https=/^https:/.test(result.origin);
  list.push(result.secure
    ?{id:'https',state:'ok',title:https?'Sichere Verbindung (HTTPS)':'Sichere Verbindung (lokal geöffnet)',detail:'Das Dashboard ist über '+result.origin+' geöffnet.'}
    :{id:'https',state:'error',title:'Dashboard ist über http:// geöffnet',detail:'Browser blockieren von http://-Seiten jeden Zugriff auf diesen Rechner. Bitte das Dashboard über HTTPS öffnen. Erscheint dort eine Zertifikatswarnung, zuerst das Zertifikat installieren.',
      actions:[{type:'link',href:'https://'+host+path,label:'Per HTTPS öffnen',icon:'lock'},{type:'link',href:'/projekt-dashboard.crt',label:'Zertifikat herunterladen',icon:'download'}]});
  list.push(result.browser.id==='safari'
    ?{id:'browser',state:'error',title:'Safari wird nicht unterstützt',detail:'Safari blockiert Aufrufe an lokale Dienste (127.0.0.1) von HTTPS-Seiten. Bitte Chrome, Edge oder Firefox verwenden.'}
    :{id:'browser',state:'ok',title:'Browser: '+result.browser.name,detail:'Unterstützt den direkten Zugriff auf das lokale Ollama.'});
  var blocked=!result.secure||result.browser.id==='safari';
  var permission=result.permission.state;
  if(blocked)list.push({id:'permission',state:'pending',title:'Browser-Berechtigung „Lokales Netzwerk“',detail:'Wird geprüft, sobald die Punkte oben erfüllt sind.'});
  else if(permission==='granted')list.push({id:'permission',state:'ok',title:'Zugriff auf das lokale Netzwerk erlaubt',detail:'Der Browser darf Ollama auf diesem Rechner ansprechen.'});
  else if(permission==='prompt')list.push({id:'permission',state:'warning',title:'Browser-Berechtigung noch nicht erteilt',detail:'Klicken Sie auf „Berechtigung anfragen“ und bestätigen Sie die Abfrage des Browsers mit „Zulassen“.',
    actions:[{type:'request',label:'Berechtigung anfragen',icon:'verified_user',primary:true}]});
  else if(permission==='denied')list.push({id:'permission',state:'error',title:'Zugriff auf das lokale Netzwerk blockiert',detail:'Der Browser fragt nach einer Ablehnung nicht erneut. Erlauben Sie den Zugriff in den Website-Einstellungen und fragen Sie danach erneut an.',
    reset:true,actions:[{type:'request',label:'Erneut anfragen',icon:'refresh'}]});
  else list.push({id:'permission',state:'info',title:'Berechtigungsstatus nicht abfragbar',detail:'Dieser Browser meldet keinen Status. Falls beim Zugriff eine Abfrage erscheint, bitte „Zulassen“ wählen.',
    actions:[{type:'request',label:'Zugriff jetzt testen',icon:'verified_user'}]});
  var ollama=result.ollama.state;
  if(ollama==='ok')list.push({id:'ollama',state:'ok',title:'Ollama erreichbar'+(result.ollama.version?' (Version '+result.ollama.version+')':''),detail:'OLLAMA_ORIGINS erlaubt '+result.origin+'.'});
  else if(ollama==='origin'||ollama==='rejected')list.push({id:'ollama',state:'error',title:'Ollama läuft, lehnt das Dashboard aber ab',detail:'OLLAMA_ORIGINS enthält '+result.origin+' noch nicht. Folgen Sie der Anleitung unten und starten Sie Ollama danach neu.',
    actions:[{type:'guide',label:'Zur Anleitung',icon:'arrow_downward',primary:true}]});
  else if(ollama==='offline')list.push({id:'ollama',state:'error',title:'Ollama nicht erreichbar',detail:'Ollama läuft auf diesem Rechner nicht oder der Browser hat den Zugriff blockiert. Ollama starten (App öffnen bzw. „ollama serve“) und erneut prüfen. Ist Ollama nicht installiert: ollama.com/download.',
    actions:[{type:'link',href:'https://ollama.com/download',label:'Ollama herunterladen',icon:'open_in_new',external:true}]});
  else list.push({id:'ollama',state:'pending',title:'Ollama und OLLAMA_ORIGINS',detail:'Wird geprüft, sobald der Browser den Zugriff erlaubt.'});
  if(result.models&&result.models.length)list.push({id:'models',state:'ok',title:result.models.length+' Textmodell'+(result.models.length===1?'':'e')+' verfügbar',detail:result.models.join(', ')});
  else if(result.models)list.push({id:'models',state:'warning',title:'Kein Textmodell installiert',detail:(result.modelsError?result.modelsError+' – ':'')+'Mindestens ein Modell im Terminal laden, z. B.:',code:'ollama pull '+EXAMPLE_MODEL});
  else list.push({id:'models',state:'pending',title:'Textmodelle',detail:'Wird geprüft, sobald Ollama erreichbar ist.'});
  return list;
}

function launchAgentScript(origin){
  var plist='~/Library/LaunchAgents/de.projekt-dashboard.ollama-origins.plist';
  return 'mkdir -p ~/Library/LaunchAgents\n'
    +"cat > "+plist+" <<'EOF'\n"
    +'<?xml version="1.0" encoding="UTF-8"?>\n'
    +'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
    +'<plist version="1.0"><dict>\n'
    +'  <key>Label</key><string>de.projekt-dashboard.ollama-origins</string>\n'
    +'  <key>ProgramArguments</key><array><string>/bin/launchctl</string><string>setenv</string><string>OLLAMA_ORIGINS</string><string>'+escapeHtml(origin)+'</string></array>\n'
    +'  <key>RunAtLoad</key><true/>\n'
    +'</dict></plist>\n'
    +'EOF\n'
    +'launchctl bootout gui/$(id -u) '+plist+' 2>/dev/null\n'
    +'launchctl bootstrap gui/$(id -u) '+plist+'\n'
    +'launchctl setenv OLLAMA_ORIGINS "'+origin+'"';
}

function guide(os,origin){
  var check='curl -s -o /dev/null -w "%{http_code}\\n" -H "Origin: '+origin+'" http://127.0.0.1:11434/api/tags';
  if(os==='windows')return [
    {text:'Ollama installieren, falls noch nicht vorhanden: ollama.com/download.'},
    {text:'Ollama beenden: Rechtsklick auf das Lama-Symbol im Infobereich der Taskleiste → „Quit Ollama“.'},
    {text:'PowerShell öffnen (Startmenü → „PowerShell“) und diesen Befehl ausführen. Er setzt die Freigabe dauerhaft für Ihr Benutzerkonto:',
      code:'[Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", "'+origin+'", "User")'},
    {text:'Alternativ ohne PowerShell: Startmenü → „Umgebungsvariablen für dieses Konto bearbeiten“ → „Neu…“ → Name „OLLAMA_ORIGINS“, Wert „'+origin+'“ → OK.'},
    {text:'Ollama über das Startmenü neu starten.'},
    {text:'Optional prüfen (in einer neuen PowerShell); die Ausgabe muss 200 sein:',code:'curl.exe -s -o NUL -w "%{http_code}" -H "Origin: '+origin+'" http://127.0.0.1:11434/api/tags'},
    {text:'Hier auf „Neu prüfen“ klicken.'}
  ];
  if(os==='linux')return [
    {text:'Ollama installieren, falls noch nicht vorhanden:',code:'curl -fsSL https://ollama.com/install.sh | sh'},
    {text:'Freigabe dauerhaft für den Ollama-Dienst setzen und den Dienst neu starten:',
      code:'sudo mkdir -p /etc/systemd/system/ollama.service.d\n'
        +"printf '[Service]\\nEnvironment=\"OLLAMA_ORIGINS=%s\"\\n' '"+origin+"' | sudo tee /etc/systemd/system/ollama.service.d/projekt-dashboard-origins.conf\n"
        +'sudo systemctl daemon-reload\nsudo systemctl restart ollama'},
    {text:'Ohne systemd-Dienst Ollama stattdessen so starten:',code:'OLLAMA_ORIGINS="'+origin+'" ollama serve'},
    {text:'Optional prüfen; die Ausgabe muss 200 sein:',code:check},
    {text:'Hier auf „Neu prüfen“ klicken.'}
  ];
  return [
    {text:'Ollama installieren, falls noch nicht vorhanden: ollama.com/download.'},
    {text:'Terminal öffnen (Spotlight: ⌘ + Leertaste → „Terminal“) und diesen Befehl einfügen. Er setzt die Freigabe sofort und dauerhaft, auch nach einem Neustart:',
      code:launchAgentScript(origin)},
    {text:'Ollama vollständig beenden: Lama-Symbol in der Menüleiste → „Quit Ollama“. Danach Ollama aus dem Programme-Ordner neu starten.'},
    {text:'Optional prüfen; die Ausgabe muss 200 sein:',code:check},
    {text:'Hier auf „Neu prüfen“ klicken.'}
  ];
}

function resetSteps(result){
  var browser=result.browser;
  if(browser.id==='firefox')return [
    'Auf das Schloss-Symbol links neben der Adresse klicken.',
    'Unter „Berechtigungen“ den Eintrag für den Zugriff auf das lokale Netzwerk mit „×“ entfernen.',
    'Seite neu laden und hier „Erneut anfragen“ klicken.'
  ];
  return [
    'Auf das Symbol links neben der Adresse klicken (Schloss bzw. Regler).',
    '„Website-Einstellungen“ öffnen – oder die Adresse unten kopieren und in einem neuen Tab öffnen.',
    'Beim Eintrag für den Zugriff auf das lokale Netzwerk (je nach Version „Lokales Netzwerk“ oder „Loopback-Netzwerk“) „Zulassen“ wählen bzw. „Berechtigungen zurücksetzen“ klicken.',
    'Diese Seite neu laden und hier „Erneut anfragen“ klicken.'
  ];
}

var STATE_ICONS={ok:'check_circle',warning:'error',error:'cancel',info:'info',pending:'radio_button_unchecked'};

function codeHtml(code){
  return '<div class="ollama-setup-code"><pre><code>'+escapeHtml(code)+'</code></pre><button type="button" class="toolbar-icon-btn" data-action="copy" data-copy="'+escapeHtml(code)+'" title="Kopieren" aria-label="Kopieren"><span class="material-symbols-rounded" aria-hidden="true">content_copy</span></button></div>';
}

function actionHtml(action){
  var icon='<span class="material-symbols-rounded" aria-hidden="true">'+escapeHtml(action.icon||'arrow_forward')+'</span>';
  var cls='btn '+(action.primary?'btn-primary':'btn-secondary');
  if(action.type==='link')return '<a class="'+cls+'" href="'+escapeHtml(action.href)+'"'+(action.external?' target="_blank" rel="noopener noreferrer"':'')+'>'+icon+'<span>'+escapeHtml(action.label)+'</span></a>';
  return '<button type="button" class="'+cls+'" data-action="'+escapeHtml(action.type)+'"'+(state.running?' disabled':'')+'>'+icon+'<span>'+escapeHtml(action.label)+'</span></button>';
}

function checksHtml(result){
  return checks(result).map(function(item){
    var reset='';
    if(item.reset){
      var settings=result.browser.settings?result.browser.settings+encodeURIComponent(result.origin):'';
      reset='<ol class="ollama-setup-reset">'+resetSteps(result).map(function(step){return '<li>'+escapeHtml(step)+'</li>';}).join('')+'</ol>'+(settings?codeHtml(settings):'');
    }
    return '<li class="ollama-setup-check is-'+item.state+'" data-check="'+item.id+'"><span class="material-symbols-rounded ollama-setup-check-icon" aria-hidden="true">'+STATE_ICONS[item.state]+'</span>'
      +'<div><strong>'+escapeHtml(item.title)+'</strong><p>'+escapeHtml(item.detail)+'</p>'+(item.code?codeHtml(item.code):'')+reset
      +(item.actions&&item.actions.length?'<div class="ollama-setup-actions">'+item.actions.map(actionHtml).join('')+'</div>':'')+'</div></li>';
  }).join('');
}

function summaryHtml(result){
  if(state.running&&!result)return '<span class="ai-conf-state is-checking">Wird geprüft …</span>';
  if(!result)return '';
  if(isReady(result))return '<span class="ai-conf-state is-ready">Bereit – lokales Ollama kann genutzt werden</span>';
  return '<span class="ai-conf-state is-warning">Noch nicht bereit – siehe markierte Punkte</span>';
}

function render(){
  if(!dialog)return;
  var result=state.result;
  var origin=currentOrigin();
  var os=state.os||(result&&result.os)||detectOs();
  var labels={macos:'macOS',windows:'Windows',linux:'Linux'};
  dialog.innerHTML='<div class="ollama-setup">'
    +'<header class="ollama-setup-head"><div><p class="section-kicker">KI-Schnittstelle</p><h2 id="ollama-setup-title">Lokales Ollama einrichten</h2>'
      +'<p>„Ollama (lokal)“ nutzt Ollama auf dem Rechner, an dem Sie gerade arbeiten. Die Prüfung läuft direkt in diesem Browser.</p></div>'
      +'<button type="button" class="toolbar-icon-btn" data-action="close" title="Schließen" aria-label="Schließen"><span class="material-symbols-rounded" aria-hidden="true">close</span></button></header>'
    +'<section class="ollama-setup-status" aria-live="polite"><div class="ollama-setup-status-head"><h3>Status dieses Geräts</h3>'+summaryHtml(result)
      +'<button type="button" class="btn btn-secondary" data-action="recheck"'+(state.running?' disabled':'')+'><span class="material-symbols-rounded" aria-hidden="true">refresh</span><span>'+(state.running?'Prüfe …':'Neu prüfen')+'</span></button></div>'
      +(state.message?'<p class="ollama-setup-message">'+escapeHtml(state.message)+'</p>':'')
      +(result?'<ol class="ollama-setup-checks">'+checksHtml(result)+'</ol>':'')+'</section>'
    +'<section class="ollama-setup-guide" id="ollama-setup-guide"><h3>OLLAMA_ORIGINS setzen – Schritt für Schritt</h3>'
      +'<p>Ollama nimmt nur Anfragen von erlaubten Webseiten an. Erlaubt werden muss genau diese Adresse: <code>'+escapeHtml(origin)+'</code>. Nutzen Sie bereits weitere Adressen, diese kommagetrennt ergänzen.</p>'
      +'<div class="ollama-setup-tabs" role="tablist" aria-label="Betriebssystem">'+Object.keys(labels).map(function(key){
        return '<button type="button" role="tab" aria-selected="'+(key===os)+'" class="'+(key===os?'is-active':'')+'" data-action="os" data-os="'+key+'">'+labels[key]+'</button>';
      }).join('')+'</div>'
      +'<ol class="ollama-setup-steps">'+guide(os,origin).map(function(step){return '<li><p>'+escapeHtml(step.text)+'</p>'+(step.code?codeHtml(step.code):'')+'</li>';}).join('')+'</ol>'
    +'</section></div>';
}

function run(prompt){
  if(state.running)return Promise.resolve(state.result);
  state.running=true;
  state.message=prompt?'Bitte die Abfrage des Browsers mit „Zulassen“ bestätigen.':'';
  render();
  var previous=state.result&&state.result.permission.state;
  return diagnose({prompt:prompt}).then(function(result){
    state.result=result;
    if(prompt&&result.permission.state==='denied')state.message=previous==='denied'
      ?'Der Browser hat die Anfrage blockiert, weil der Zugriff zuvor abgelehnt wurde. Bitte zuerst in den Website-Einstellungen erlauben.'
      :'Der Zugriff wurde abgelehnt. Sie können ihn in den Website-Einstellungen wieder erlauben.';
    else state.message='';
    return result;
  }).catch(function(error){
    state.message='Prüfung fehlgeschlagen: '+String(error&&error.message||error);
    return state.result;
  }).finally(function(){
    state.running=false;
    render();
    if(window.LocalOllama&&typeof window.LocalOllama.refreshInstanceStatus==='function')window.LocalOllama.refreshInstanceStatus().catch(function(){});
  });
}

function copy(button){
  var text=button.getAttribute('data-copy')||'';
  var done=function(ok){
    var icon=button.querySelector('.material-symbols-rounded');
    if(icon)icon.textContent=ok?'check':'error';
    setTimeout(function(){if(icon)icon.textContent='content_copy';},1500);
  };
  if(window.navigator&&navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).then(function(){done(true);},function(){done(false);});
  else done(false);
}

function onClick(event){
  var target=event.target&&event.target.closest?event.target.closest('[data-action]'):null;
  if(event.target===dialog){close();return;}
  if(!target)return;
  var action=target.getAttribute('data-action');
  if(action==='close')close();
  else if(action==='recheck')run(false);
  else if(action==='request')run(true);
  else if(action==='copy')copy(target);
  else if(action==='os'){state.os=target.getAttribute('data-os');render();}
  else if(action==='guide'){var section=dialog.querySelector('#ollama-setup-guide');if(section&&section.scrollIntoView)section.scrollIntoView({behavior:'smooth',block:'start'});}
}

function close(){
  if(!dialog)return;
  try{dialog.close();}catch(_err){}
  if(dialog.parentNode)dialog.parentNode.removeChild(dialog);
  dialog=null;
}

function open(){
  if(dialog&&dialog.open)return run(false);
  dialog=document.createElement('dialog');
  dialog.className='ollama-setup-dialog';
  dialog.setAttribute('aria-labelledby','ollama-setup-title');
  dialog.addEventListener('click',onClick);
  dialog.addEventListener('cancel',function(event){event.preventDefault();close();});
  state.os='';
  render();
  document.body.appendChild(dialog);
  dialog.showModal();
  return run(false);
}

if(typeof document!=='undefined'&&document.addEventListener)document.addEventListener('click',function(event){
  var trigger=event.target&&event.target.closest?event.target.closest('[data-ollama-setup]'):null;
  if(!trigger)return;
  event.preventDefault();
  open();
});

window.OllamaSetup={open:open,diagnose:diagnose,checks:checks,guide:guide,isReady:isReady};

})();
