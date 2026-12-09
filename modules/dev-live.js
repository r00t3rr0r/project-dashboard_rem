/* Live-Browser der KI-Entwicklung (Prüfung).
 *
 * Shows the screencast of the server-side Chromium that runs the session's isolated app and forwards mouse, wheel
 * and keyboard input, so the user can try the implementation like in a normal browser window. A small web inspector
 * sits next to it: inspect mode (hover highlights with the DevTools overlay, click picks), an Elements panel
 * (breadcrumb, box model, attributes, computed and inline styles, markup, children), a Console (log output, errors,
 * JavaScript evaluation with history), a Network list with headers and bodies and a Storage panel. Picked elements
 * can be marked with a note; the host (dev-studio.js) turns marks into AI correction proposals.
 *
 * The component builds its DOM once; the host re-attaches `controller.el` after each re-render.
 */
(function(){
'use strict';

var POLL_ACTIVE_MS=110,POLL_IDLE_MS=1200,LOST_AFTER_FAILURES=3,SLOW_LOAD_MS=3000;
var LAYOUT_KEY='devStudioLayout';
var VIEWPORT_LABELS={desktop:'Desktop 1280×800',laptop:'Laptop 1024×700',tablet:'Tablet 820×1100',mobile:'Smartphone 390×780'};
var CONSOLE_FILTERS={all:'Alle',error:'Fehler',warning:'Warnungen',log:'Logs & Infos'};
var NETWORK_TYPES={all:'Alle',fetch:'Fetch/XHR',document:'Dokument',script:'JS',stylesheet:'CSS',image:'Bilder',other:'Andere'};

function esc(value){
  return String(value===undefined||value===null?'':value).replace(/[&<>"']/g,function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];});
}
function icon(name,extra){return '<span class="material-symbols-rounded'+(extra?' '+extra:'')+'" aria-hidden="true">'+name+'</span>';}
function button(action,name,label,extra){
  return '<button type="button" class="dl-btn" data-dl="'+action+'" title="'+esc(label)+'" aria-label="'+esc(label)+'"'+(extra||'')+'>'+icon(name)+'</button>';
}
function clip(text,max){text=String(text||'');return text.length>max?text.slice(0,max-1)+'…':text;}
function shortUrl(url){
  try{var parsed=new URL(url);return parsed.pathname+parsed.search+parsed.hash;}catch(_err){return url||'';}
}
function formatSize(bytes){
  if(bytes===null||bytes===undefined)return '–';
  return bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(1)+' kB':(bytes/1048576).toFixed(1)+' MB';
}
function formatTime(ms){
  var date=new Date(ms);
  return [date.getHours(),date.getMinutes(),date.getSeconds()].map(function(part){return String(part).padStart(2,'0');}).join(':');
}
function networkKind(type){
  if(type==='fetch'||type==='xhr')return 'fetch';
  return ['document','script','stylesheet','image'].indexOf(type)!==-1?type:'other';
}

// Section sizes the user dragged; read once and written only when a drag ends (localStorage is synced to the server).
function readLayout(){
  try{var data=JSON.parse(window.localStorage.getItem(LAYOUT_KEY)||'{}');return data&&typeof data==='object'?data:{};}catch(_err){return {};}
}
function writeLayout(patch){
  try{window.localStorage.setItem(LAYOUT_KEY,JSON.stringify(Object.assign(readLayout(),patch)));}catch(_err){}
}

// Drags a separator; `apply` receives the pointer offset since the drag started, `done` runs once on release.
function dragSeparator(handle,event,apply,done){
  event.preventDefault();
  var startX=event.clientX,startY=event.clientY;
  handle.classList.add('is-dragging');
  document.body.classList.add('dl-resizing');
  function move(moveEvent){apply(moveEvent.clientX-startX,moveEvent.clientY-startY);}
  function up(){
    window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);
    handle.classList.remove('is-dragging');document.body.classList.remove('dl-resizing');
    if(done)done();
  }
  window.addEventListener('pointermove',move);window.addEventListener('pointerup',up);window.addEventListener('pointercancel',up);
}

async function request(method,path,body){
  var init={method:method,headers:{'Content-Type':'application/json'},credentials:'same-origin'};
  if(window.DevStudio){
    init.headers['X-Dev-Client']=window.DevStudio.clientId;
    if(body&&body.sessionId)init.headers['X-Dev-Lease']=window.DevStudio.leaseId(body.sessionId);
  }
  if(body!==undefined)init.body=JSON.stringify(body);
  var response=await fetch(path,init);
  var data={};
  try{data=await response.json();}catch(_err){data={};}
  if(!response.ok){var error=new Error(data&&data.error?data.error:'HTTP '+response.status);error.status=response.status;throw error;}
  return data;
}

function create(options){
  var opts=options||{};
  var sessionId=opts.sessionId;
  var state={status:'idle',error:'',url:'',title:'',viewport:{name:'desktop',width:1280,height:800},frameSeq:-1,consoleSeq:0,networkSeq:0,
    console:[],network:[],networkIndex:{},selected:null,inspect:false,tab:'elements',consoleFilter:'all',networkFilter:'',networkType:'all',
    networkSelected:null,networkDetail:null,storage:null,history:[],historyIndex:-1,markOpen:false,busy:'',polling:false,timer:null,destroyed:false,
    phase:'',pageStatus:null,loadError:'',loadMs:null,navTimeout:60,framesSeen:false,pollFailures:0,runtime:null,waiting:0,lastInfo:''};
  var el=document.createElement('div');
  el.className='dl';
  el.innerHTML=''
    +'<div class="dl-toolbar">'
    +button('back','arrow_back','Zurück')+button('forward','arrow_forward','Vorwärts')+button('reload','refresh','Neu laden')
    +'<form class="dl-url" data-dl-form="url"><span class="dl-url-lock">'+icon('dns')+'</span><input type="text" data-dl-input="url" spellcheck="false" autocomplete="off" placeholder="/pfad der geprüften Anwendung" aria-label="Adresse"></form>'
    +'<select class="dl-select" data-dl-input="viewport" aria-label="Geräteansicht">'+Object.keys(VIEWPORT_LABELS).map(function(key){return '<option value="'+key+'">'+VIEWPORT_LABELS[key]+'</option>';}).join('')+'</select>'
    +button('inspect','frame_inspect','Element auswählen (Inspektor)',' aria-pressed="false"')
    +'<span class="dl-state" data-dl-ref="state"></span>'
    +button('stop','power_settings_new','Live-Browser beenden')
    +'</div>'
    +'<div class="dl-loadbar" data-dl-ref="loadbar" hidden></div>'
    +'<div class="dl-body">'
    +'<div class="dl-screen-wrap"><div class="dl-banner" data-dl-ref="banner" role="status" hidden></div>'
    +'<div class="dl-screen" tabindex="0" data-dl-ref="screen" aria-label="Live-Ansicht der geprüften Anwendung – klicken und tippen wie im Browser">'
    +'<img class="dl-frame" data-dl-ref="frame" alt="" draggable="false" hidden><div class="dl-placeholder" data-dl-ref="placeholder"></div></div>'
    +'<p class="dl-hint">'+icon('mouse')+'Klicken, scrollen und tippen wie im Browser. '+icon('frame_inspect')+' wählt Elemente aus; Esc beendet die Auswahl.</p></div>'
    +'<div class="dl-split" data-dl-ref="split" role="separator" tabindex="0" aria-label="Größe von Live-Ansicht und Entwicklerwerkzeugen ändern (Pfeiltasten, Doppelklick setzt zurück)" title="Ziehen, um die Größe zu ändern – Doppelklick setzt zurück"></div>'
    +'<div class="dl-devtools"><div class="dl-tabs" role="tablist">'
    +'<button type="button" class="dl-tab" data-dl-tab="elements" role="tab">'+icon('code')+'Elemente</button>'
    +'<button type="button" class="dl-tab" data-dl-tab="console" role="tab">'+icon('terminal')+'Konsole<span class="dl-badge" data-dl-ref="console-badge"></span></button>'
    +'<button type="button" class="dl-tab" data-dl-tab="network" role="tab">'+icon('swap_vert')+'Netzwerk<span class="dl-badge" data-dl-ref="network-badge"></span></button>'
    +'<button type="button" class="dl-tab" data-dl-tab="storage" role="tab">'+icon('database')+'Speicher</button>'
    +'</div><div class="dl-panel" data-dl-ref="panel"></div></div>'
    +'</div>';
  function ref(name){return el.querySelector('[data-dl-ref="'+name+'"]');}
  var screen=ref('screen'),frame=ref('frame');

  /* ----- resizable split between live view and devtools ----- */

  var layout=readLayout();
  function applyLayout(){
    el.style.setProperty('--dl-tools-w',layout.dlToolsW?layout.dlToolsW+'px':'');
    el.style.setProperty('--dl-screen-h',layout.dlScreenH?layout.dlScreenH+'px':'');
  }
  applyLayout();
  // Side by side (maximized window) the separator sets the devtools width; stacked it sets the height of the live view.
  function sideBySide(){
    var tools=el.querySelector('.dl-devtools'),wrap=el.querySelector('.dl-screen-wrap');
    return Math.abs(tools.getBoundingClientRect().top-wrap.getBoundingClientRect().top)<24;
  }
  function resizeBy(dx,dy,base){
    var body=el.querySelector('.dl-body').getBoundingClientRect();
    if(base.side)layout.dlToolsW=Math.round(Math.max(260,Math.min(body.width-427,base.size-dx)));
    else layout.dlScreenH=Math.round(Math.max(180,Math.min(window.innerHeight*0.9,base.size+dy)));
    applyLayout();
  }
  function splitBase(){
    var side=sideBySide();
    return {side:side,size:side?el.querySelector('.dl-devtools').getBoundingClientRect().width:screen.getBoundingClientRect().height};
  }
  var split=ref('split');
  split.addEventListener('pointerdown',function(event){
    if(event.button!==0)return;
    var base=splitBase();
    dragSeparator(split,event,function(dx,dy){resizeBy(dx,dy,base);},function(){writeLayout({dlToolsW:layout.dlToolsW,dlScreenH:layout.dlScreenH});});
  });
  split.addEventListener('dblclick',function(){layout.dlToolsW=0;layout.dlScreenH=0;applyLayout();writeLayout({dlToolsW:0,dlScreenH:0});});
  split.addEventListener('keydown',function(event){
    var step={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]}[event.key];
    if(!step)return;
    event.preventDefault();event.stopPropagation();
    resizeBy(step[0],step[1],splitBase());
    writeLayout({dlToolsW:layout.dlToolsW,dlScreenH:layout.dlScreenH});
  });

  /* ----- polling ----- */

  function active(){return state.status==='starting'||state.status==='running';}
  function schedule(){
    clearTimeout(state.timer);
    if(state.destroyed||!state.polling)return;
    var visible=el.isConnected&&(typeof document.hidden!=='boolean'||!document.hidden);
    state.timer=setTimeout(poll,(active()&&visible)||state.waiting?POLL_ACTIVE_MS:POLL_IDLE_MS);
  }
  var pollBusy=false;
  async function poll(){
    if(state.destroyed||pollBusy)return;
    // A pending waitReady() keeps polling while the host shows another stage.
    if(!el.isConnected&&!state.waiting){schedule();return;}
    clearTimeout(state.timer);
    pollBusy=true;
    try{
      var data=await request('GET','/api/dev/live?sessionId='+encodeURIComponent(sessionId)+'&sinceFrame='+state.frameSeq
        +'&sinceConsole='+state.consoleSeq+'&sinceNetwork='+state.networkSeq);
      state.pollFailures=0;
      apply(data);
    }catch(error){
      if(error.status===401||error.status===403){state.status='failed';state.error=error.message;state.polling=false;}
      else state.pollFailures++;
    }
    pollBusy=false;
    // Keeps polling through connection losses so the view recovers on its own.
    if(!active()&&state.status!=='idle'&&!state.pollFailures)state.polling=false;
    renderChrome();
    notifyInfo();
    schedule();
  }
  function connectionLost(){return state.pollFailures>=LOST_AFTER_FAILURES;}
  function info(){
    return {status:state.status,error:state.error,phase:state.phase,pageStatus:state.pageStatus,loadError:state.loadError,
      loadSeconds:state.loadMs===null?null:Math.floor(state.loadMs/1000),loadMs:state.phase==='loading'?null:state.loadMs,navTimeout:state.navTimeout,
      framesSeen:state.framesSeen,connectionLost:connectionLost(),runtime:state.runtime,url:shortUrl(state.url)};
  }
  function notifyInfo(){
    if(!opts.onInfo)return;
    var current=info(),key=JSON.stringify(current);
    if(key===state.lastInfo)return;
    state.lastInfo=key;
    opts.onInfo(current);
  }
  function resetLogs(){
    state.console=[];state.consoleSeq=0;state.network=[];state.networkIndex={};state.networkSeq=0;
    state.networkSelected=null;state.networkDetail=null;state.storage=null;state.frameSeq=-1;state.framesSeen=false;
  }
  function apply(data){
    var previous=state.status;
    // A new server-side browser starts its sequence numbers at zero again.
    if(data.consoleSeq!==undefined&&(data.consoleSeq<state.consoleSeq||data.networkSeq<state.networkSeq))resetLogs();
    state.status=data.state||'idle';
    state.error=data.error||'';
    if(data.viewport)state.viewport=data.viewport;
    if(data.url!==undefined)state.url=data.url;
    state.title=data.title||'';
    state.phase=data.phase||'';
    state.pageStatus=data.pageStatus===undefined?null:data.pageStatus;
    state.loadError=data.loadError||'';
    state.loadMs=data.loadMs===undefined?null:data.loadMs;
    if(data.navTimeout)state.navTimeout=data.navTimeout;
    if(data.runtime)state.runtime=data.runtime;
    state.scenario=data.scenario||null;
    if(data.frame){frame.src='data:image/jpeg;base64,'+data.frame;frame.hidden=false;state.framesSeen=true;}
    if(data.frameSeq!==undefined)state.frameSeq=data.frameSeq;
    var fresh=(data.console||[]).filter(function(item){return item.seq>state.consoleSeq;});
    if(fresh.length){
      state.console=state.console.concat(fresh).slice(-500);
      if(state.tab==='console')renderPanel();
    }
    if(data.consoleSeq!==undefined)state.consoleSeq=data.consoleSeq;
    if(data.network&&data.network.length){
      data.network.forEach(function(item){
        var existing=state.networkIndex[item.id];
        if(existing)Object.assign(existing,item);
        else{state.network.push(item);state.networkIndex[item.id]=item;}
      });
      if(state.network.length>400){state.network.splice(0,state.network.length-400).forEach(function(item){delete state.networkIndex[item.id];});}
      if(state.tab==='network')renderPanel();
    }
    if(data.networkSeq!==undefined)state.networkSeq=data.networkSeq;
    if(previous!==state.status&&opts.onState)opts.onState(state.status,state.error);
  }

  /* ----- commands ----- */

  async function command(name,args){
    return request('POST','/api/dev/live/command',{sessionId:sessionId,command:name,args:args||{}});
  }
  async function runCommand(name,args,label){
    state.busy=label||'';renderChrome();
    try{return await command(name,args);}
    catch(error){toast(error.message);return null;}
    finally{state.busy='';renderChrome();}
  }
  function toast(message){if(opts.onError)opts.onError(message);}

  var inputQueue=[],inputTimer=null,inputBusy=false;
  function queueInput(event){
    inputQueue.push(event);
    if(inputQueue.length>=20)flushInput();
    else if(!inputTimer)inputTimer=setTimeout(flushInput,35);
  }
  async function flushInput(){
    clearTimeout(inputTimer);inputTimer=null;
    if(inputBusy||!inputQueue.length||!active())return;
    inputBusy=true;
    var events=inputQueue.splice(0,60);
    try{await request('POST','/api/dev/live/input',{sessionId:sessionId,events:events});}
    catch(error){if(error.status===409){state.status='stopped';renderChrome();}}
    inputBusy=false;
    if(inputQueue.length)flushInput();
    if(!state.polling&&active()){state.polling=true;schedule();}
  }

  /* ----- screen input ----- */

  function point(event){
    var rect=frame.getBoundingClientRect();
    if(!rect.width||!rect.height)return null;
    return {x:Math.round((event.clientX-rect.left)*state.viewport.width/rect.width),y:Math.round((event.clientY-rect.top)*state.viewport.height/rect.height)};
  }
  function modifiers(event){
    var list=[];
    if(event.altKey)list.push('Alt');if(event.ctrlKey)list.push('Control');if(event.metaKey)list.push('Meta');if(event.shiftKey)list.push('Shift');
    return list;
  }
  var BUTTONS=['left','middle','right'];
  var moveAt=0,hoverAt=0,hoverBusy=false,wheel=null,textBuffer='',textTimer=null;

  async function hover(event){
    var now=Date.now();
    if(hoverBusy||now-hoverAt<120)return;
    var at=point(event);if(!at)return;
    hoverAt=now;hoverBusy=true;
    try{await command('inspect',{x:at.x,y:at.y,full:false});}catch(_err){}
    hoverBusy=false;
  }
  async function pick(event){
    var at=point(event);if(!at)return;
    var result=await runCommand('inspect',{x:at.x,y:at.y,full:true},'Element wird gelesen …');
    setInspect(false,true);
    if(result&&result.element){state.selected=result.element;state.tab='elements';state.markOpen=false;renderPanel();flashHighlight();}
  }
  // Picked/edited elements stay highlighted briefly; the overlay is fixed-positioned and would drift on scroll.
  var highlightTimer=null;
  function flashHighlight(){
    clearTimeout(highlightTimer);
    highlightTimer=setTimeout(hideHighlight,2500);
  }
  function hideHighlight(){
    if(!highlightTimer)return;
    clearTimeout(highlightTimer);highlightTimer=null;
    if(active()&&!state.inspect)command('unhighlight').catch(function(){});
  }
  function setInspect(on,keepHighlight){
    state.inspect=!!on;
    screen.classList.toggle('is-inspecting',state.inspect);
    var toggle=el.querySelector('[data-dl="inspect"]');
    if(toggle){toggle.setAttribute('aria-pressed',String(state.inspect));toggle.classList.toggle('is-on',state.inspect);}
    if(!state.inspect&&!keepHighlight&&active())command('unhighlight').catch(function(){});
  }

  screen.addEventListener('mousedown',function(event){
    if(!active())return;
    event.preventDefault();
    screen.focus({preventScroll:true});
    if(state.inspect){pick(event);return;}
    hideHighlight();
    var at=point(event);if(!at)return;
    queueInput({type:'down',x:at.x,y:at.y,button:BUTTONS[event.button]||'left',clickCount:Math.min(3,event.detail||1),modifiers:modifiers(event)});
  });
  screen.addEventListener('mouseup',function(event){
    if(!active()||state.inspect)return;
    var at=point(event);if(!at)return;
    queueInput({type:'up',x:at.x,y:at.y,button:BUTTONS[event.button]||'left',clickCount:Math.min(3,event.detail||1),modifiers:modifiers(event)});
  });
  screen.addEventListener('mousemove',function(event){
    if(!active())return;
    if(state.inspect){hover(event);return;}
    var now=Date.now();
    if(now-moveAt<(event.buttons?40:90))return;
    moveAt=now;
    var at=point(event);if(at)queueInput({type:'move',x:at.x,y:at.y});
  });
  screen.addEventListener('mouseleave',function(){if(state.inspect&&active())command('unhighlight').catch(function(){});});
  screen.addEventListener('wheel',function(event){
    if(!active())return;
    event.preventDefault();
    hideHighlight();
    var at=point(event);if(!at)return;
    var scale=event.deltaMode===1?32:event.deltaMode===2?state.viewport.height:1;
    if(!wheel){wheel={x:at.x,y:at.y,dx:0,dy:0};setTimeout(function(){var item=wheel;wheel=null;queueInput({type:'wheel',x:item.x,y:item.y,dx:item.dx,dy:item.dy});},50);}
    wheel.dx+=event.deltaX*scale;wheel.dy+=event.deltaY*scale;
  },{passive:false});
  screen.addEventListener('contextmenu',function(event){event.preventDefault();});
  function flushText(){
    clearTimeout(textTimer);textTimer=null;
    if(textBuffer){queueInput({type:'text',text:textBuffer});textBuffer='';}
  }
  screen.addEventListener('keydown',function(event){
    event.stopPropagation();
    if(state.inspect&&event.key==='Escape'){event.preventDefault();setInspect(false);return;}
    if(!active())return;
    if(['Shift','Control','Alt','Meta','CapsLock'].indexOf(event.key)!==-1)return;
    // Leaves paste shortcuts to the browser so the paste event can forward the clipboard text.
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='v')return;
    event.preventDefault();
    if(event.key.length===1&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
      textBuffer+=event.key;
      if(!textTimer)textTimer=setTimeout(flushText,40);
      return;
    }
    flushText();
    queueInput({type:'key',key:event.key===' '?'Space':event.key,modifiers:modifiers(event)});
  });
  screen.addEventListener('keyup',function(event){event.stopPropagation();});
  screen.addEventListener('paste',function(event){
    event.preventDefault();
    var text=event.clipboardData&&event.clipboardData.getData('text/plain');
    if(text&&active()){flushText();queueInput({type:'text',text:text.slice(0,2000)});}
  });

  /* ----- toolbar and panel events ----- */

  el.addEventListener('keydown',function(event){event.stopPropagation();});
  el.addEventListener('click',function(event){
    var tab=event.target.closest('[data-dl-tab]');
    if(tab){state.tab=tab.getAttribute('data-dl-tab');renderPanel();if(state.tab==='storage'&&!state.storage)loadStorage();return;}
    var target=event.target.closest('[data-dl]');
    if(!target||target.disabled)return;
    event.preventDefault();
    var action=target.getAttribute('data-dl');
    if(action==='back'||action==='forward'||action==='reload')runCommand(action,{},action==='reload'?'Lädt neu …':'Navigiert …');
    else if(action==='inspect')setInspect(!state.inspect);
    else if(action==='stop')controller.stop();
    else if(action==='start'&&opts.onStartRequest)opts.onStartRequest();
    else if(action==='select')selectElement(target.getAttribute('data-selector'));
    else if(action==='select-query'){var query=el.querySelector('[data-dl-input="query"]');if(query&&query.value.trim())selectElement(query.value.trim());}
    else if(action==='copy-selector'&&state.selected)copy(state.selected.selector);
    else if(action==='style-pick'){setValue('style-prop',target.getAttribute('data-prop'));setValue('style-value',target.getAttribute('data-value'));}
    else if(action==='style-apply')applyStyle();
    else if(action==='mark-open'){state.markOpen=true;renderPanel();var note=el.querySelector('[data-dl-input="mark-note"]');if(note)note.focus();}
    else if(action==='mark-cancel'){state.markOpen=false;renderPanel();}
    else if(action==='mark-save')saveMark();
    else if(action==='console-clear'){state.console=[];runCommand('clear-console');renderPanel();}
    else if(action==='console-run')runConsole();
    else if(action==='network-clear'){state.network=[];state.networkIndex={};state.networkSelected=null;state.networkDetail=null;renderPanel();}
    else if(action==='network-row')openNetwork(Number(target.getAttribute('data-id')));
    else if(action==='storage-refresh')loadStorage();
  });
  el.addEventListener('submit',function(event){
    event.preventDefault();
    var input=el.querySelector('[data-dl-input="url"]');
    var value=input.value.trim()||'/';
    if(!/^\//.test(value)){try{var parsed=new URL(value);value=parsed.pathname+parsed.search+parsed.hash;}catch(_err){value='/'+value;}}
    runCommand('goto',{target:value},'Navigiert …');
    screen.focus({preventScroll:true});
  });
  el.addEventListener('change',function(event){
    var name=event.target.getAttribute('data-dl-input');
    if(name==='viewport')runCommand('viewport',{name:event.target.value},'Ansicht wird umgestellt …');
    else if(name==='console-filter'){state.consoleFilter=event.target.value;renderPanel();}
    else if(name==='network-type'){state.networkType=event.target.value;renderPanel();}
  });
  el.addEventListener('input',function(event){
    if(event.target.getAttribute('data-dl-input')==='network-filter'){state.networkFilter=event.target.value;renderNetworkRows();}
  });
  el.addEventListener('keydown',function(event){
    var name=event.target.getAttribute&&event.target.getAttribute('data-dl-input');
    if(name==='console-input'){
      if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();runConsole();}
      else if(event.key==='ArrowUp'&&!event.target.value.includes('\n')&&state.history.length){
        event.preventDefault();state.historyIndex=Math.max(0,(state.historyIndex<0?state.history.length:state.historyIndex)-1);event.target.value=state.history[state.historyIndex];
      }else if(event.key==='ArrowDown'&&state.historyIndex>=0){
        event.preventDefault();state.historyIndex++;
        if(state.historyIndex>=state.history.length){state.historyIndex=-1;event.target.value='';}else event.target.value=state.history[state.historyIndex];
      }
    }else if((name==='style-value'||name==='style-prop')&&event.key==='Enter'){event.preventDefault();applyStyle();}
    else if(name==='query'&&event.key==='Enter'){event.preventDefault();if(event.target.value.trim())selectElement(event.target.value.trim());}
  },true);

  function setValue(name,value){var input=el.querySelector('[data-dl-input="'+name+'"]');if(input)input.value=value||'';}
  function getValue(name){var input=el.querySelector('[data-dl-input="'+name+'"]');return input?input.value:'';}
  function copy(text){
    if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).catch(function(){});
  }

  async function selectElement(selector){
    var result=await runCommand('select',{selector:selector},'Element wird gelesen …');
    if(result){
      if(!result.element){toast('Kein Element für „'+selector+'“ gefunden.');return;}
      state.selected=result.element;state.tab='elements';state.markOpen=false;renderPanel();flashHighlight();
    }
  }
  async function applyStyle(){
    if(!state.selected)return;
    var prop=getValue('style-prop').trim(),value=getValue('style-value').trim();
    if(!prop)return;
    var result=await runCommand('style',{selector:state.selected.selector,property:prop,value:value},'Stil wird gesetzt …');
    if(result&&result.element){state.selected=result.element;renderPanel();flashHighlight();}
  }
  async function saveMark(){
    var element=state.selected;
    if(!element||!opts.onMark)return;
    var note=getValue('mark-note').trim();
    var shot=await runCommand('element-shot',{selector:element.selector},'Ausschnitt wird aufgenommen …');
    opts.onMark({selector:element.selector,label:element.label,text:element.text,html:clip(element.html,3000),url:shortUrl(state.url),
      viewport:state.viewport.name,styles:element.styles,rect:element.rect,note:note,
      shot:shot&&shot.image&&shot.image.length<120000?'data:image/jpeg;base64,'+shot.image:''});
    state.markOpen=false;renderPanel();
  }
  async function runConsole(){
    var input=el.querySelector('[data-dl-input="console-input"]');
    var expression=input?input.value.trim():'';
    if(!expression||!active())return;
    state.history.push(expression);state.historyIndex=-1;
    input.value='';
    await runCommand('evaluate',{expression:expression});
    poll();
  }
  async function openNetwork(id){
    state.networkSelected=id;state.networkDetail={loading:true};renderPanel();
    var result=await runCommand('network-body',{id:id});
    if(state.networkSelected===id){state.networkDetail=result||{error:'Details nicht verfügbar.'};renderPanel();}
  }
  async function loadStorage(){
    if(!active())return;
    var result=await runCommand('storage',{},'Speicher wird gelesen …');
    if(result){state.storage=result;if(state.tab==='storage')renderPanel();}
  }

  /* ----- rendering ----- */

  function stateLabel(){
    if(connectionLost())return ['Verbindung unterbrochen','warn'];
    if(state.status==='running'){
      if(state.phase==='loading')return ['Lädt …'+(state.loadMs>=1000?' '+Math.floor(state.loadMs/1000)+' s':''),'loading'];
      if(state.phase==='error')return ['Ladefehler','failed'];
      if(state.pageStatus>=400)return ['Live · HTTP '+state.pageStatus,'warn'];
      return ['Live','running'];
    }
    return [{idle:'Nicht gestartet',starting:'Browser startet …',stopped:'Beendet',failed:'Fehler'}[state.status]||state.status,state.status];
  }
  // Explains slow answers, load errors and a stopped test server above the view (outside the clickable screen).
  function bannerState(){
    if(connectionLost())return {kind:'warn',icon:'wifi_off',text:'Keine Verbindung zum Dashboard-Server – es wird weiter versucht …'};
    if(!active())return null;
    var runtime=state.runtime;
    if(runtime&&runtime.state!=='running'&&runtime.state!=='starting'&&runtime.state!=='installing'){
      return {kind:'error',icon:'dns',text:runtime.state==='failed'?'Der Prüfserver ist ausgefallen'+(runtime.error?': '+runtime.error:'.')+' Die Ansicht zeigt den letzten Stand.'
        :'Der Prüfserver ist gestoppt – die Anwendung antwortet nicht mehr.',action:opts.onStartRequest?['start','restart_alt','Neu starten']:null};
    }
    var run=state.scenario;
    if(run&&run.state==='running'){
      return {kind:'scenario',icon:'smart_toy',text:'KI-Prüfszenario'+(run.name?' „'+run.name+'“':'')+' läuft – Schritt '+Math.min(run.total,run.done+1)+'/'+run.total
        +(run.current?': '+run.current:'')+(run.failed?' · '+run.failed+' fehlgeschlagen':'')+'. Bitte nicht eingreifen.'};
    }
    if(state.phase==='loading'&&state.loadMs>=SLOW_LOAD_MS){
      return {kind:'info',icon:'hourglass_top',text:'Warte auf die Antwort des Prüfservers – erste Aufrufe können dauern (max. '+state.navTimeout+' s).',seconds:true};
    }
    if(state.phase==='error')return {kind:'error',icon:'error',text:'Seite konnte nicht geladen werden: '+(state.loadError||'unbekannter Fehler'),action:['reload','refresh','Neu laden']};
    if(state.pageStatus>=400)return {kind:'warn',icon:'warning',text:'Der Prüfserver antwortet mit HTTP '+state.pageStatus+' – die Seite zeigt vermutlich eine Fehlermeldung.',action:['reload','refresh','Neu laden']};
    return null;
  }
  function renderBanner(){
    var banner=ref('banner'),item=bannerState();
    var key=item?JSON.stringify(item):'';
    if(banner.getAttribute('data-key')!==key){
      banner.setAttribute('data-key',key);
      banner.hidden=!item;
      banner.className='dl-banner'+(item?' is-'+item.kind:'');
      banner.innerHTML=item?icon(item.icon)+'<span>'+esc(item.text)+(item.seconds?' <strong data-dl-ref="banner-secs"></strong>':'')+'</span>'
        +(item.action?'<button type="button" class="btn btn-secondary" data-dl="'+item.action[0]+'">'+icon(item.action[1])+item.action[2]+'</button>':''):'';
    }
    var secs=banner.querySelector('[data-dl-ref="banner-secs"]');
    if(secs)secs.textContent=Math.floor((state.loadMs||0)/1000)+' s';
    var loadbar=ref('loadbar');
    loadbar.hidden=!(active()&&state.phase==='loading');
  }

  function renderChrome(){
    var label=stateLabel();
    var stateEl=ref('state');
    stateEl.className='dl-state is-'+label[1];
    stateEl.innerHTML=(label[1]==='running'?'<span class="dl-dot"></span>':label[1]==='loading'?icon('progress_activity'):'')+esc(state.busy||label[0]);
    stateEl.title=state.error||state.loadError||state.title||'';
    var url=el.querySelector('[data-dl-input="url"]');
    if(url&&document.activeElement!==url)url.value=shortUrl(state.url);
    var viewport=el.querySelector('[data-dl-input="viewport"]');
    if(viewport&&viewport.value!==state.viewport.name)viewport.value=state.viewport.name;
    Array.prototype.forEach.call(el.querySelectorAll('.dl-toolbar [data-dl]'),function(item){
      if(item.getAttribute('data-dl')!=='start')item.disabled=!active();
    });
    renderBanner();
    var placeholder=ref('placeholder');
    var showFrame=active()&&!frame.hidden;
    placeholder.hidden=showFrame;
    screen.classList.toggle('is-off',!active());
    if(!showFrame){
      var html=state.status==='starting'?icon('progress_activity','dl-spin')+'<span>Chromium wird auf dem Server gestartet …</span>'
        :active()&&frame.hidden?icon('progress_activity','dl-spin')+'<span>Verbunden – warte auf das erste Bild der Anwendung …</span>'
        :state.status==='failed'?icon('error')+'<span>'+esc(state.error||'Live-Browser fehlgeschlagen.')+'</span>'+(opts.onStartRequest?'<button type="button" class="btn btn-primary" data-dl="start">'+icon('refresh')+'Erneut starten</button>':'')
        :icon('travel_explore')+'<span>'+(state.status==='stopped'?'Live-Browser beendet.':'Live-Browser ist noch nicht gestartet.')+'</span>'+(opts.onStartRequest?'<button type="button" class="btn btn-primary" data-dl="start">'+icon('play_arrow')+'Prüfserver & Live-Browser starten</button>':'');
      // Rewriting unchanged markup on every poll would replace the button under the user's pointer.
      if(placeholder.getAttribute('data-html')!==html){placeholder.innerHTML=html;placeholder.setAttribute('data-html',html);}
    }
    frame.hidden=frame.hidden||!active();
    if(!active()&&state.inspect)setInspect(false);
    var errors=state.console.filter(function(item){return item.type==='error'||item.type==='exception';}).length;
    ref('console-badge').textContent=errors?String(errors):'';
    var failed=state.network.filter(function(item){return item.error||item.status>=400;}).length;
    ref('network-badge').textContent=failed?String(failed):'';
    Array.prototype.forEach.call(el.querySelectorAll('[data-dl-tab]'),function(item){
      var on=item.getAttribute('data-dl-tab')===state.tab;
      item.classList.toggle('is-active',on);item.setAttribute('aria-selected',String(on));
    });
  }

  function renderPanel(){
    var panel=ref('panel');
    var keep=panel.querySelector('[data-dl-input="console-input"]');
    var draft=keep?keep.value:'';
    var focused=document.activeElement&&panel.contains(document.activeElement)?document.activeElement.getAttribute('data-dl-input'):'';
    var scrollList=panel.querySelector('.dl-console-list');
    var stick=!scrollList||scrollList.scrollHeight-scrollList.scrollTop-scrollList.clientHeight<30;
    panel.innerHTML=state.tab==='console'?consoleHtml():state.tab==='network'?networkHtml():state.tab==='storage'?storageHtml():elementsHtml();
    var input=panel.querySelector('[data-dl-input="console-input"]');
    if(input&&draft)input.value=draft;
    if(focused){var again=panel.querySelector('[data-dl-input="'+focused+'"]');if(again)again.focus();}
    var list=panel.querySelector('.dl-console-list');
    if(list&&stick)list.scrollTop=list.scrollHeight;
    renderChrome();
  }

  function elementsHtml(){
    var item=state.selected;
    var finder='<div class="dl-row"><input type="text" class="dl-input" data-dl-input="query" placeholder="CSS-Selektor, z. B. #login .btn" spellcheck="false">'
      +button('select-query','search','Element per Selektor auswählen')+'</div>';
    if(!item)return finder+'<p class="dl-empty">'+icon('frame_inspect')+'Mit dem Inspektor ein Element in der Ansicht anklicken oder einen Selektor eingeben.</p>';
    var box=item.box||{margin:[],padding:[],border:[]};
    function sides(values){return (values||[]).map(function(value){return esc(String(value).replace(/px$/,''));}).join(' ');}
    return finder
      +'<nav class="dl-crumbs">'+(item.ancestors||[]).slice(-6).map(function(node){return '<button type="button" data-dl="select" data-selector="'+esc(node.selector)+'">'+esc(node.label)+'</button>';}).join('<span>›</span>')
      +'<span>›</span><strong>'+esc(item.label)+'</strong></nav>'
      +'<div class="dl-selector"><code>'+esc(item.selector)+'</code>'+button('copy-selector','content_copy','Selektor kopieren')+'</div>'
      +'<div class="dl-actions">'+(opts.onMark?'<button type="button" class="btn btn-primary" data-dl="mark-open">'+icon('flag')+'Markieren</button>':'')
      +'<button type="button" class="btn btn-secondary" data-dl="select" data-selector="'+esc(item.selector)+'">'+icon('refresh')+'Aktualisieren</button></div>'
      +(state.markOpen?'<div class="dl-mark"><label><span>Was stimmt hier nicht bzw. was soll sich ändern?</span><textarea rows="3" data-dl-input="mark-note" placeholder="z. B. Der Button reagiert nicht; Text sollte „Speichern“ heißen; Abstand zu groß"></textarea></label>'
        +'<div class="dl-actions"><button type="button" class="btn btn-primary" data-dl="mark-save">'+icon('check')+'Markierung speichern</button><button type="button" class="btn btn-secondary" data-dl="mark-cancel">Abbrechen</button></div></div>':'')
      +'<div class="dl-box" title="Box-Modell: Margin › Border › Padding › Inhalt">'
      +'<div class="dl-box-margin"><span>margin</span><em>'+sides(box.margin)+'</em><div class="dl-box-border"><span>border</span><em>'+sides(box.border)+'</em>'
      +'<div class="dl-box-padding"><span>padding</span><em>'+sides(box.padding)+'</em><div class="dl-box-content">'+esc(item.rect.width)+' × '+esc(item.rect.height)+'</div></div></div></div></div>'
      +(item.text?'<details class="dl-section" open><summary>Text</summary><p class="dl-text">'+esc(item.text)+'</p></details>':'')
      +'<details class="dl-section" open><summary>Attribute ('+(item.attributes||[]).length+')</summary><table class="dl-table">'
      +(item.attributes||[]).map(function(pair){return '<tr><th>'+esc(pair[0])+'</th><td>'+esc(pair[1])+'</td></tr>';}).join('')+'</table></details>'
      +'<details class="dl-section" open><summary>Stile</summary>'
      +'<div class="dl-row dl-style-edit"><input type="text" class="dl-input" data-dl-input="style-prop" placeholder="Eigenschaft" spellcheck="false"><input type="text" class="dl-input" data-dl-input="style-value" placeholder="Wert (leer = entfernen)" spellcheck="false">'
      +button('style-apply','check','Inline-Stil setzen')+'</div>'
      +(item.inlineStyle?'<p class="dl-inline"><span>style=</span><code>'+esc(item.inlineStyle)+'</code></p>':'')
      +'<table class="dl-table dl-styles">'+Object.keys(item.styles||{}).map(function(prop){
        var value=item.styles[prop];
        return '<tr data-dl="style-pick" data-prop="'+esc(prop)+'" data-value="'+esc(value)+'" title="Zum Bearbeiten übernehmen"><th>'+esc(prop)+'</th><td>'
          +(/^rgba?\(/.test(value)?'<i class="dl-swatch" style="background:'+esc(value)+'"></i>':'')+esc(value)+'</td></tr>';
      }).join('')+'</table></details>'
      +((item.children||[]).length?'<details class="dl-section"><summary>Kindelemente ('+item.childCount+')</summary><ul class="dl-children">'
        +item.children.map(function(child){return '<li><button type="button" data-dl="select" data-selector="'+esc(child.selector)+'"><code>'+esc(child.label)+'</code>'+(child.text?'<span>'+esc(child.text)+'</span>':'')+'</button></li>';}).join('')+'</ul></details>':'')
      +'<details class="dl-section"><summary>HTML'+(item.htmlTruncated?' (gekürzt)':'')+'</summary><pre class="dl-pre">'+esc(item.html)+'</pre></details>';
  }

  function consoleHtml(){
    var filter=state.consoleFilter;
    var items=state.console.filter(function(item){
      if(filter==='error')return item.type==='error'||item.type==='exception';
      if(filter==='warning')return item.type==='warning';
      if(filter==='log')return ['log','info','debug','input','result','dir','table','trace'].indexOf(item.type)!==-1;
      return true;
    });
    return '<div class="dl-row dl-panel-head"><select class="dl-select" data-dl-input="console-filter">'+Object.keys(CONSOLE_FILTERS).map(function(key){return '<option value="'+key+'"'+(key===filter?' selected':'')+'>'+CONSOLE_FILTERS[key]+'</option>';}).join('')+'</select>'
      +'<span class="dl-count">'+items.length+' Einträge</span>'+button('console-clear','block','Konsole leeren')+'</div>'
      +'<ol class="dl-console-list">'+(items.length?items.map(function(item){
        var marker={input:'chevron_right',result:'chevron_left',error:'error',exception:'error',warning:'warning',info:'info'}[item.type];
        return '<li class="is-'+esc(item.type)+'">'+(marker?icon(marker):'<span class="dl-gap"></span>')+'<pre>'+esc(item.text)+'</pre>'
          +'<small>'+esc(item.location?shortUrl(item.location):'')+' '+formatTime(item.t)+'</small></li>';
      }).join(''):'<li class="dl-empty">Noch keine Ausgaben.</li>')+'</ol>'
      +'<div class="dl-console-input">'+icon('chevron_right')+'<textarea rows="1" data-dl-input="console-input" placeholder="JavaScript im Seitenkontext ausführen (Enter), z. B. document.title" spellcheck="false"'+(active()?'':' disabled')+'></textarea>'
      +button('console-run','play_arrow','Ausführen')+'</div>';
  }

  function networkRows(){
    var filter=state.networkFilter.toLowerCase(),type=state.networkType;
    return state.network.filter(function(item){
      return (type==='all'||networkKind(item.type)===type)&&(!filter||item.url.toLowerCase().indexOf(filter)!==-1);
    }).slice(-250).map(function(item){
      var status=item.blocked?'blockiert':item.error?'Fehler':item.status===null?'…':item.status;
      var bad=item.error||item.status>=400;
      return '<tr data-dl="network-row" data-id="'+item.id+'" class="'+(bad?'is-bad':'')+(state.networkSelected===item.id?' is-selected':'')+'" title="'+esc(item.url)+(item.error?'\n'+esc(item.error):'')+'">'
        +'<td>'+esc(status)+'</td><td>'+esc(item.method)+'</td><td class="dl-name">'+esc(shortUrl(item.url))+'</td><td>'+esc(item.type)+'</td>'
        +'<td>'+(item.durationMs===null||item.durationMs===undefined?'–':item.durationMs+' ms')+'</td><td>'+formatSize(item.size)+'</td></tr>';
    }).join('');
  }
  function renderNetworkRows(){var body=el.querySelector('[data-dl-ref="network-rows"]');if(body)body.innerHTML=networkRows();}
  function headersTable(headers){
    var keys=Object.keys(headers||{});
    return keys.length?'<table class="dl-table">'+keys.map(function(key){return '<tr><th>'+esc(key)+'</th><td>'+esc(headers[key])+'</td></tr>';}).join('')+'</table>':'<p class="dl-empty">Keine.</p>';
  }
  function networkHtml(){
    var detail=state.networkDetail,selected=state.networkSelected?state.networkIndex[state.networkSelected]:null;
    var body=detail&&detail.body||'';
    if(body&&/json/i.test(selected&&selected.mime||'')){try{body=JSON.stringify(JSON.parse(body),null,2);}catch(_err){}}
    return '<div class="dl-row dl-panel-head"><input type="text" class="dl-input" data-dl-input="network-filter" placeholder="URL filtern" value="'+esc(state.networkFilter)+'" spellcheck="false">'
      +'<select class="dl-select" data-dl-input="network-type">'+Object.keys(NETWORK_TYPES).map(function(key){return '<option value="'+key+'"'+(key===state.networkType?' selected':'')+'>'+NETWORK_TYPES[key]+'</option>';}).join('')+'</select>'
      +button('network-clear','block','Liste leeren')+'</div>'
      +'<div class="dl-network-wrap"><table class="dl-table dl-network"><thead><tr><th>Status</th><th>Methode</th><th>Name</th><th>Typ</th><th>Zeit</th><th>Größe</th></tr></thead><tbody data-dl-ref="network-rows">'+networkRows()+'</tbody></table></div>'
      +(selected?'<div class="dl-network-detail"><h5>'+esc(selected.method)+' '+esc(selected.url)+'</h5>'
        +(selected.error?'<p class="dl-error">'+esc(selected.error)+'</p>':'')
        +(detail&&detail.loading?'<p class="dl-empty">Lädt …</p>':detail&&detail.error?'<p class="dl-error">'+esc(detail.error)+'</p>'
          :'<details class="dl-section" open><summary>Antwort'+(detail.bodyTruncated?' (gekürzt)':'')+'</summary><pre class="dl-pre">'+esc(body||'(leer)')+'</pre></details>'
          +(detail.postData?'<details class="dl-section"><summary>Anfrage-Body</summary><pre class="dl-pre">'+esc(detail.postData)+'</pre></details>':'')
          +'<details class="dl-section"><summary>Antwort-Header</summary>'+headersTable(detail.responseHeaders)+'</details>'
          +'<details class="dl-section"><summary>Anfrage-Header</summary>'+headersTable(detail.requestHeaders)+'</details>')
        +'</div>':'');
  }

  function storageHtml(){
    var data=state.storage;
    function pairs(list){
      return list&&list.length?'<table class="dl-table">'+list.map(function(pair){return '<tr><th>'+esc(pair[0])+'</th><td>'+esc(pair[1])+'</td></tr>';}).join('')+'</table>':'<p class="dl-empty">Leer.</p>';
    }
    return '<div class="dl-row dl-panel-head"><span class="dl-count">Speicher der Seite '+esc(shortUrl(state.url))+'</span>'+button('storage-refresh','refresh','Neu laden')+'</div>'
      +(!data?'<p class="dl-empty">Wird geladen …</p>'
        :'<details class="dl-section" open><summary>localStorage ('+data.local.length+')</summary>'+pairs(data.local)+'</details>'
        +'<details class="dl-section" open><summary>sessionStorage ('+data.session.length+')</summary>'+pairs(data.session)+'</details>'
        +'<details class="dl-section" open><summary>Cookies ('+data.cookies.length+')</summary>'
        +(data.cookies.length?'<table class="dl-table">'+data.cookies.map(function(cookie){
          return '<tr><th>'+esc(cookie.name)+'</th><td>'+esc(cookie.value)+'<small>'+esc(cookie.path)+(cookie.httpOnly?' · HttpOnly':'')+(cookie.secure?' · Secure':'')+'</small></td></tr>';
        }).join('')+'</table>':'<p class="dl-empty">Keine.</p>')+'</details>');
  }

  var controller={
    el:el,
    attach:function(host){
      if(el.parentNode!==host)host.appendChild(el);
      renderChrome();
      if(!el.querySelector('.dl-panel').childNodes.length)renderPanel();
      if(!state.polling){state.polling=true;poll();}
    },
    start:async function(path){
      state.status='starting';state.error='';state.phase='launching';state.pageStatus=null;state.loadError='';state.loadMs=null;state.pollFailures=0;
      frame.hidden=true;resetLogs();renderPanel();
      try{
        apply(await request('POST','/api/dev/live/start',{sessionId:sessionId,path:path||'/',viewport:state.viewport.name}));
      }catch(error){state.status='failed';state.error=error.message;}
      state.polling=true;
      renderChrome();notifyInfo();poll();
    },
    info:info,
    navigate:function(path){return runCommand('goto',{target:path||'/'},'Navigiert …');},
    // Resolves once the browser shows the loaded page (or failed); never rejects, the host judges the result.
    waitReady:function(timeoutMs){
      var until=Date.now()+(timeoutMs||90000);
      state.waiting++;
      return new Promise(function(resolve){
        (function check(){
          var current=info();
          var done=current.status==='failed'||current.status==='stopped'||current.status==='idle'
            ||(current.status==='running'&&(current.phase==='error'||(current.phase==='ready'&&current.framesSeen)));
          if(done||Date.now()>=until){
            state.waiting--;
            resolve(done?current:Object.assign(current,{timedOut:true}));
            return;
          }
          setTimeout(check,250);
        })();
      });
    },
    stop:async function(){
      try{await request('POST','/api/dev/live/stop',{sessionId:sessionId});}catch(_err){}
      state.status='stopped';setInspect(false);renderChrome();notifyInfo();
      if(opts.onState)opts.onState(state.status,'');
    },
    status:function(){return state.status;},
    // The host re-renders its markup around the component; detaching resets focus and scroll positions.
    saveView:function(){
      var focused=document.activeElement&&el.contains(document.activeElement)?document.activeElement:null;
      state.view={focused:focused,selection:focused&&typeof focused.selectionStart==='number'?[focused.selectionStart,focused.selectionEnd]:null,
        scroll:Array.prototype.map.call(el.querySelectorAll('.dl-panel,.dl-console-list,.dl-network-wrap'),function(node){return [node,node.scrollTop];})};
    },
    restoreView:function(){
      var view=state.view;state.view=null;
      if(!view||!el.isConnected)return;
      view.scroll.forEach(function(item){if(el.contains(item[0]))item[0].scrollTop=item[1];});
      if(view.focused&&el.contains(view.focused)){
        view.focused.focus({preventScroll:true});
        if(view.selection&&typeof view.focused.setSelectionRange==='function'){try{view.focused.setSelectionRange(view.selection[0],view.selection[1]);}catch(_err){}}
      }
    },
    destroy:function(){state.destroyed=true;clearTimeout(state.timer);if(el.parentNode)el.parentNode.removeChild(el);}
  };
  renderChrome();
  renderPanel();
  return controller;
}

window.DevLiveBrowser={create:create,layout:{read:readLayout,write:writeLayout,drag:dragSeparator}};
})();
