/* ========================================
   Local Ollama Browser Client
   KI-Anfragen laufen immer auf dem Rechner des Besuchers.
   ======================================== */
(function(){'use strict';

var OLLAMA_BASES=['http://127.0.0.1:11434','http://localhost:11434'];
var PROVIDER_KEY='pd_ai_provider';
// Raw-prompt path of the AI development studio; always streamed, with a larger context and output budget.
var DEV_PATH='/api/ai/dev-studio';
// 'ollama-tailscale*' are selections of the ollama provider that the dashboard server proxies to Tailscale instances.
var PROVIDERS={
  ollama:{label:'Ollama (lokal)'},
  'ollama-tailscale':{label:'Ollama (Tailscale 100.68.192.31)',provider:'ollama',instance:'tailscale'},
  'ollama-tailscale-2':{label:'Ollama (Tailscale 100.95.253.36)',provider:'ollama',instance:'tailscale-2'},
  claude:{label:'Claude',keyField:'claude'},
  openai:{label:'ChatGPT',keyField:'openai'}
};
var discoveredModels={};
var modelDiscoverySequence={};
Object.keys(PROVIDERS).forEach(function(key){discoveredModels[key]=[];modelDiscoverySequence[key]=0;});
var INSTANCE_STATUS_INTERVAL_MS=15000;
var instanceStatus={};
var instanceStatusTimer=null;
var instanceStatusPending=null;
var activeOperations=[];
var operationSequence=0;
var providerSelection='ollama';
var progressTimer=null;
var activityState={status:'idle',progress:0,label:'Bereit',activeCount:0,error:'',updatedAt:''};

function operationLabel(path){
  var labels={
    '/api/ai/meeting-to-concept':'Projektkonzept erstellen',
    '/api/ai/concept-to-plan':'Projektplan erstellen',
    '/api/ai/plan-to-tasks':'Aufgaben erzeugen',
    '/api/ai/meeting-task-draft':'Aufgabenentwurf erstellen',
    '/api/ai/dashboard-updates':'Dashboard-Neuerungen erstellen',
    '/api/ai/dashboard-analysis':'Commits lokal analysieren',
    '/api/ai/project-milestones-draft':'Meilensteine erstellen',
    '/api/ai/project-knowledge':'Projektwissen aufbereiten',
    '/api/ai/dev-studio':'KI-Entwicklung'
  };
  return labels[path]||'KI-Anfrage bearbeiten';
}

function publishActivity(next){
  activityState=Object.assign({},activityState,next||{},{updatedAt:new Date().toISOString()});
  window.dispatchEvent(new CustomEvent('localOllamaStatusChanged',{detail:Object.assign({},activityState)}));
}

function refreshInstanceStatusSoon(){
  if(!instanceStatusTimer||typeof setTimeout!=='function')return;
  setTimeout(function(){refreshInstanceStatus().catch(function(){});},800);
}

function stopProgressTimer(){
  if(progressTimer){clearInterval(progressTimer);progressTimer=null;}
}

function syncWorkingActivity(){
  if(!activeOperations.length){stopProgressTimer();return;}
  var current=activeOperations[activeOperations.length-1];
  publishActivity({
    status:current.stopping?'stopping':'working',
    progress:current.progress,
    label:current.label,
    activeCount:activeOperations.length,
    error:''
  });
}

function beginOperation(path,externalSignal){
  var controller=typeof AbortController!=='undefined'?new AbortController():null;
  var employee=currentEmployee();
  var operation={id:++operationSequence,label:operationLabel(path),progress:8,controller:controller,stopping:false,
    employeeId:String(employee&&employee.id||'')};
  if(controller&&externalSignal){
    if(externalSignal.aborted)controller.abort();
    else externalSignal.addEventListener('abort',function(){controller.abort();},{once:true});
  }
  activeOperations.push(operation);
  syncWorkingActivity();
  refreshInstanceStatusSoon();
  if(!progressTimer){
    progressTimer=setInterval(function(){
      activeOperations.forEach(function(item){
        if(!item.stopping)item.progress=Math.min(92,item.progress+(item.progress<40?2:item.progress<70?1.2:0.5));
      });
      syncWorkingActivity();
    },300);
  }
  return operation;
}

function finishOperation(operation,error){
  activeOperations=activeOperations.filter(function(item){return item.id!==operation.id;});
  refreshInstanceStatusSoon();
  if(activeOperations.length){syncWorkingActivity();return;}
  stopProgressTimer();
  var aborted=!!error&&(error.name==='AbortError'||/abort/i.test(String(error.message||'')));
  publishActivity({
    status:error?(aborted?'stopped':'error'):'complete',
    progress:error?0:100,
    label:error?(aborted?'KI-Arbeit gestoppt':'KI-Anfrage fehlgeschlagen'):'KI-Arbeit abgeschlossen',
    activeCount:0,
    error:error&&!aborted?String(error.message||error):''
  });
}

function stopAll(){
  activeOperations.forEach(function(operation){
    operation.stopping=true;
    if(operation.controller)operation.controller.abort();
  });
  if(activeOperations.length)syncWorkingActivity();
}

function globalConfig(){
  if(window.AIConfModule&&typeof window.AIConfModule.getConfiguration==='function')return window.AIConfModule.getConfiguration()||{};
  return {};
}

function configFrom(payload){
  var config=payload&&payload.promptConfig&&typeof payload.promptConfig==='object'?payload.promptConfig:{};
  var temperature=Number(config.temperature);
  var maxTokens=Number(config.maxTokens);
  var contextTokens=Number(config.contextTokens);
  return {
    temperature:isFinite(temperature)?Math.max(0,Math.min(1,temperature)):0.3,
    maxTokens:isFinite(maxTokens)?Math.max(200,Math.min(6000,Math.round(maxTokens))):3200,
    contextTokens:isFinite(contextTokens)?Math.max(8192,Math.min(262144,Math.round(contextTokens))):8192
  };
}

function devBudget(payload){
  var maxTokens=Number(payload&&payload.maxTokens),contextTokens=Number(payload&&payload.contextTokens);
  return {
    maxTokens:isFinite(maxTokens)&&maxTokens>0?Math.max(200,Math.min(16384,Math.round(maxTokens))):8192,
    contextTokens:isFinite(contextTokens)&&contextTokens>0?Math.max(4096,Math.min(262144,Math.round(contextTokens))):32768
  };
}

function jsonContext(payload){
  return JSON.stringify(payload||{},null,2);
}

function buildPrompt(path,payload){
  if(path===DEV_PATH)return String(payload&&payload.devPrompt||'');
  if(path==='/api/ai/project-knowledge'&&payload&&payload.knowledgePrompt)return String(payload.knowledgePrompt);
  var supplied=payload&&payload.promptConfig&&String(payload.promptConfig.prompt||'').trim();
  var context='\n\nEingabedaten (JSON):\n'+jsonContext(payload);
  if(path==='/api/ai/dashboard-updates'&&supplied)return supplied;
  if(supplied)return supplied+context;
  if(payload&&String(payload.draftInput||'').trim())return String(payload.draftInput).trim()+context;

  if(path==='/api/ai/meeting-to-concept'){
    return 'Du bist ein Senior Projektstratege. Erstelle aus den Eingabedaten ein kompaktes Projektkonzept mit Zielbild, Scope, Stakeholdern, Risiken, Annahmen und naechsten Schritten. Antworte nur mit dem finalen Markdown.'+context;
  }
  if(path==='/api/ai/concept-to-plan'){
    return 'Du bist ein erfahrener Projektmanager. Erstelle aus Konzept und Meeting-Notizen einen umsetzbaren Phasenplan mit Meilensteinen, Abhaengigkeiten, Ressourcen, Risiken und einem 6-Wochen-Aktionsplan. Antworte nur mit dem finalen Markdown.'+context;
  }
  if(path==='/api/ai/plan-to-tasks'){
    return 'Du bist Tech-Lead und Product Owner. Zerlege den Projektplan in technisch ausführbare Entwicklungsaufgabenschritte und formuliere jede Aufgabe als konkrete Arbeitseinheit mit klarer Aktion. Erzeuge 6 bis 20 realistische, geordnete Kanban-Aufgaben. Antworte ausschliesslich als JSON mit {"summaryMarkdown":"...","tasks":[{"title":"...","description":"...","status":"todo","priority":"medium","effortHours":4,"labels":[],"subtasks":[],"sequenceIndex":1,"dependsOnPrevious":false,"schedule":{"mode":"none","deadline":"","fixedAt":"","rangeStart":"","rangeEnd":""}}]}.'+context;
  }
  if(path==='/api/ai/meeting-task-draft'){
    return 'Du bist ein zweisprachiger Projektassistent (Deutsch/Englisch) fuer operative IT-Umsetzung. Erzeuge aus Titel, Beschreibung und Projektkontext einen realistischen Aufgabenentwurf. Nutze den Entwicklungsprozess als Leitfaden: Analyse, technisches Design, Implementierung, Tests, Review, Dokumentation/Release. Erzeuge 3 bis 8 konkrete subtasksDe/subtasksEn als Arbeitsschritte in sinnvoller Reihenfolge. Schaetze effortHours plausibel auf Basis der Anzahl der Teilaufgaben und ihrer ungefaehren Dauer; die Summe soll zu den subtasks passen und > 0 sein. Wenn Mitarbeiterdaten im Kontext enthalten sind, darf assigneeId ausschliesslich eine dort vorhandene Mitarbeiter-ID sein. Wenn sinnvoll, fuelle optionale Felder wie labels, schedule und note mit realistischen Werten. Antworte ausschliesslich als JSON mit {"summaryMarkdown":"...","task":{"titleDe":"...","titleEn":"...","descriptionDe":"...","descriptionEn":"...","priority":"medium","urgency":"normal","effortHours":3,"assigneeId":"","labels":[],"schedule":{"mode":"none","deadline":"","fixedAt":"","rangeStart":"","rangeEnd":""},"sequenceIndex":1,"dependsOnPrevious":false,"subtasksDe":[],"subtasksEn":[],"note":""},"taskSuggestions":[],"event":{"create":false,"title":"","description":"","type":"task","date":"","startTime":"","endTime":""}}. Liefere bei mehreren Arbeitspaketen 2 bis 8 taskSuggestions im gleichen Aufgabenformat und setze fuer inhaltliche Folgeaufgaben dependsOnPrevious=true.'+context;
  }
  if(path==='/api/ai/project-milestones-draft'){
    return 'Du bist Senior Delivery Manager. Erzeuge 3 bis 10 realistische Meilensteine aus den Projektdaten. Antworte ausschliesslich als JSON mit {"summaryMarkdown":"...","milestones":[{"title":"...","description":"...","date":"YYYY-MM-DD","startTime":"","endTime":"","type":"release"}]}.'+context;
  }
  if(path==='/api/ai/project-knowledge'){
    return 'Du bist ein technischer Projektanalyst. Verdichte den Projektsnapshot zu einer strukturierten Wissensbasis mit Ueberblick, Architektur, Status, Risiken, offenen Punkten und naechsten Schritten. Antworte nur mit dem finalen Markdown.'+context;
  }
  throw new Error('Nicht unterstuetzte lokale KI-Funktion: '+path);
}

function parseJson(text){
  var cleaned=String(text||'').trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  try{return JSON.parse(cleaned);}catch(_err){
    var start=cleaned.indexOf('{');
    var end=cleaned.lastIndexOf('}');
    if(start!==-1&&end>start)return JSON.parse(cleaned.slice(start,end+1));
    throw new Error('Ollama hat kein gueltiges JSON geliefert.');
  }
}

function isJsonPath(path){
  return path==='/api/ai/plan-to-tasks'||path==='/api/ai/meeting-task-draft'||path==='/api/ai/project-milestones-draft'||path==='/api/ai/dashboard-updates';
}

function generationModels(models){
  return (Array.isArray(models)?models:[]).filter(function(model){
    if(Array.isArray(model&&model.capabilities)&&model.capabilities.length)return model.capabilities.indexOf('completion')!==-1;
    var name=String(model&&(model.name||model.model)||model||'');
    return !!name&&!/embed|(?:^|[\/:_-])(?:bge|e5)(?:[\/:_-]|$)/i.test(name);
  });
}

function localConnectionError(error){
  var detail=error&&error.message?error.message:String(error||'unbekannter Fehler');
  var originHint=(window.location&&window.location.origin)?window.location.origin:'dieser Browser';
  // Browsers block requests from insecure (http://) public pages to 127.0.0.1, so no Ollama setting can fix this case.
  if(window.isSecureContext===false&&window.location&&window.location.host){
    return new Error('Lokales Ollama ist nur erreichbar, wenn das Dashboard ueber HTTPS geoeffnet wird: https://'+window.location.host+window.location.pathname+' (Browser blockieren von http://-Seiten den Zugriff auf diesen Rechner). Details: '+detail);
  }
  return new Error('Lokales Ollama auf diesem Endgeraet ist nicht erreichbar oder hat die Anfrage abgelehnt. Ollama hier starten, OLLAMA_ORIGINS fuer '+originHint+' erlauben und gegebenenfalls den lokalen Netzwerkzugriff im Browser freigeben. Pruefung und Anleitung: Fragezeichen neben „KI-Schnittstelle“. Details: '+detail);
}

function localFetch(path,options){
  if(window.isSecureContext===false)return Promise.reject(localConnectionError('Unsicherer Browser-Kontext.'));
  function tryBase(index,lastError){
    if(index>=OLLAMA_BASES.length){
      return Promise.reject(localConnectionError(lastError));
    }
    return fetch(OLLAMA_BASES[index]+path,Object.assign({redirect:'error',credentials:'omit'},options||{})).then(function(response){
      return response.json().catch(function(){return {};}).then(function(body){
        if(!response.ok)throw new Error(body&&body.error?body.error:'HTTP '+response.status);
        return {body:body,endpoint:OLLAMA_BASES[index]+path};
      });
    }).catch(function(error){
      if(error&&error.name==='AbortError')throw error;
      return tryBase(index+1,error);
    });
  }
  return tryBase(0,null);
}

function health(provider,exactSelection){
  provider=exactSelection?provider:selectionFor(provider);
  var sequence=++modelDiscoverySequence[provider];
  discoveredModels[provider]=[];
  if(isCloudProvider(provider))return cloudHealth(provider,sequence);
  if(PROVIDERS[provider].instance){
    return remoteFetch('/api/ai/health','GET',undefined,{instance:PROVIDERS[provider].instance}).then(function(result){
      var body=Object.assign({},result.body||{status:'error'});
      if(body.status==='error')throw new Error(body.error||'Ollama nicht erreichbar.');
      if(!Array.isArray(body.models))throw new Error('Ollama hat keine gueltige Modellliste geliefert.');
      body.models=generationModels(body.models);
      if(sequence===modelDiscoverySequence[provider])discoveredModels[provider]=body.models.map(function(item){return String(item&&(item.name||item.model)||item||'').trim();}).filter(Boolean);
      return {
        endpoint:result.endpoint,
        body:body
      };
    });
  }
  return localFetch('/api/tags',{method:'GET'}).then(function(result){
    if(!Array.isArray(result.body.models))throw new Error('Ollama hat keine gueltige Modellliste geliefert.');
    var models=generationModels(result.body.models);
    if(sequence===modelDiscoverySequence.ollama)discoveredModels.ollama=models.map(function(item){return String(item&&(item.name||item.model)||item||'').trim();}).filter(Boolean);
    return {
      endpoint:result.endpoint,
      body:{status:'ok',models:models,ollamaBaseUrl:result.endpoint.replace(/\/api\/tags$/,'')}
    };
  });
}

function resolvedPayload(payload){
  var next=Object.assign({},payload||{});
  var supplied=next.promptConfig&&typeof next.promptConfig==='object'?next.promptConfig:{};
  var global=globalConfig();
  var suppliedTemperature=supplied.temperature===''||supplied.temperature===null?NaN:Number(supplied.temperature);
  next.promptConfig=Object.assign({},supplied,{
    temperature:isFinite(suppliedTemperature)?suppliedTemperature:global.temperature,
    maxTokens:global.maxTokens
  });
  if(next.knowledgePrompt){
    next.promptConfig=Object.assign({},next.promptConfig,supplied,{contextTokens:supplied.contextTokens||262144});
  }
  return next;
}

function resolveModels(provider,exactSelection){
  provider=exactSelection?provider:selectionFor(provider);
  return Promise.resolve(window.DataLayer&&window.DataLayer.ready).then(function(){
  var global=globalConfig();
  var routing=String(global.routing||'auto').toLowerCase();
  var selections=global.providerModels&&global.providerModels[provider];
  if(!selections)selections=provider==='ollama'?global:{};
  var primary=String(selections.primaryModel||'').trim();
  var fallback=String(selections.fallbackModel||'').trim();
  var configured=routing==='fixed'?[primary]:(routing==='fallback'?[primary,fallback]:[primary,fallback]);
  configured=configured.filter(function(model,index){return !!model&&configured.indexOf(model)===index;});
  if(provider==='ollama'&&routing==='auto'){
    return health(provider,true).then(function(result){
      var available=result.body.models.map(function(item){return String(item&&(item.name||item.model)||item||'').trim();}).filter(Boolean);
      var matching=configured.filter(function(model){return available.indexOf(model)!==-1;});
      if(matching.length)return matching;
      if(available.length)return [available[0]];
      throw new Error('Kein textgenerierendes Modell fuer '+PROVIDERS.ollama.label+' verfuegbar. Bitte unter Auswahl & Fallback ein Modell auswaehlen.');
    });
  }
  if(configured.length)return Promise.resolve(configured);
  if(providerOf(provider)==='ollama'&&discoveredModels[provider].length)return Promise.resolve([discoveredModels[provider][0]]);
  return health(provider,true).then(function(){
    if(discoveredModels[provider].length)return [discoveredModels[provider][0]];
    throw new Error('Kein textgenerierendes Modell fuer '+PROVIDERS[provider].label+' verfuegbar. Bitte unter Auswahl & Fallback ein Modell auswaehlen.');
  });
  });
}

function applyModel(payload,model){
  payload.model=model;
  payload.promptConfig=Object.assign({},payload.promptConfig||{},{model:model});
  return payload;
}

function isModelUnavailableError(error){
  return error&&(error.code==='model_not_found'||error.code==='not_found_error'&&error.status===404)||/model .+ not found|model.*nicht gefunden|unknown model|does not support generate|does not support completion/i.test(String(error&&error.message||error||''));
}

function wrapResult(path,payload,text){
  var generatedAt=new Date().toISOString();
  var model=String(payload&&payload.model||'').trim();
  if(path===DEV_PATH)return {ok:true,model:model,generatedAt:generatedAt,text:text};
  if(path==='/api/ai/meeting-to-concept')return {ok:true,stage:'concept',model:model,generatedAt:generatedAt,markdown:text,markdownChunks:[text]};
  if(path==='/api/ai/concept-to-plan')return {ok:true,stage:'plan',model:model,generatedAt:generatedAt,markdown:text,markdownChunks:[text]};
  if(path==='/api/ai/project-knowledge')return {ok:true,model:model,generatedAt:generatedAt,markdown:text,filePath:'',bytes:new TextEncoder().encode(text).length};

  var parsed=parseJson(text);
  if(path==='/api/ai/plan-to-tasks')return {ok:true,stage:'tasks',model:model,generatedAt:generatedAt,markdown:parsed.summaryMarkdown||'',tasks:Array.isArray(parsed.tasks)?parsed.tasks:[]};
  if(path==='/api/ai/meeting-task-draft')return {ok:true,stage:'task-draft',model:model,generatedAt:generatedAt,markdown:parsed.summaryMarkdown||'',draft:parsed};
  if(path==='/api/ai/project-milestones-draft')return {ok:true,model:model,generatedAt:generatedAt,markdown:parsed.summaryMarkdown||'',draft:parsed};
  return parsed;
}

function proxyHeaders(instance){
  var headers={'Content-Type':'application/json'};
  if(instance&&instance!=='local')headers['X-Ollama-Instance']=instance;
  return headers;
}

function remoteFetch(path,method,payload,options){
  var url=(window.location&&window.location.origin?window.location.origin:'')+String(path||'');
  var init={
    method:String(method||'GET'),
    headers:proxyHeaders(options&&options.instance)
  };
  if(options&&options.signal)init.signal=options.signal;
  if(method&&String(method).toUpperCase()!=='GET'&&typeof payload!=='undefined'){
    init.body=JSON.stringify(payload||{});
  }
  return fetch(url,init).then(function(response){
    return response.json().catch(function(){return {};}).then(function(body){
      if(!response.ok){
        var error=new Error(body&&body.error?body.error:'HTTP '+response.status+' an '+url);
        if(body&&body.code)error.code=body.code;
        throw error;
      }
      return {body:body,endpoint:url};
    });
  });
}

function readStreamLines(response,onLine){
  if(!response.body||typeof response.body.getReader!=='function')return Promise.reject(new Error('Der KI-Anbieter hat keinen lesbaren Antwortstream geliefert.'));
  var reader=response.body.getReader(),decoder=new TextDecoder(),buffer='';
  function consume(final){
    var lines=buffer.split('\n');
    buffer=final?'':lines.pop();
    lines.forEach(function(line){onLine(line.replace(/\r$/,''));});
  }
  function read(){
    return reader.read().then(function(result){
      buffer+=decoder.decode(result.value||new Uint8Array(),{stream:!result.done});
      if(result.done){consume(true);return;}
      consume(false);
      return read();
    });
  }
  return read().catch(function(error){
    return Promise.resolve(reader.cancel()).catch(function(){}).then(function(){throw error;});
  });
}

function knowledgeStream(response,kind,onProgress){
  var text='',done=false,finished=false,stopReason='';
  function emit(value){
    if(typeof value==='string'&&value){text+=value;onProgress(text);}
  }
  return readStreamLines(response,function(line){
    if(!line||line.charAt(0)===':'||line.indexOf('event:')===0)return;
    if(kind==='claude'||kind==='openai'){
      if(line.indexOf('data:')!==0)return;
      line=line.slice(5).trim();
      if(line==='[DONE]'){done=true;return;}
    }
    var item;
    try{item=JSON.parse(line);}catch(_err){throw new Error('Ungueltige KI-Streamantwort.');}
    if(item.error){
      var error=new Error(String(item.error.message||item.error));
      error.code=item.error.code||item.code;
      throw error;
    }
    if(kind==='ollama'){
      emit(item.response);
      if(item.done){done=true;stopReason=item.done_reason||'';}
    }else if(kind==='remote'){
      if(item.type==='delta')emit(item.text);
      if(item.type==='done'){done=true;finished=true;stopReason=item.model||'';}
      if(item.type==='error'){
        var remoteError=new Error(item.error||'KI-Stream fehlgeschlagen.');
        remoteError.code=item.code;
        throw remoteError;
      }
    }else if(kind==='openai'){
      var choice=Array.isArray(item.choices)?item.choices[0]:null;
      if(choice){
        emit(choice.delta&&choice.delta.content);
        if(choice.finish_reason){finished=true;stopReason=choice.finish_reason;}
      }
    }else{
      if(item.type==='content_block_start'&&item.content_block&&item.content_block.type==='text')emit(item.content_block.text);
      if(item.type==='content_block_delta'&&item.delta&&item.delta.type==='text_delta')emit(item.delta.text);
      if(item.type==='message_delta'&&item.delta&&item.delta.stop_reason){finished=true;stopReason=item.delta.stop_reason;}
      if(item.type==='message_stop')done=true;
    }
  }).then(function(){
    if(stopReason==='length'||stopReason==='max_tokens'){
      var error=new Error('Die KI-Antwort wurde abgeschnitten.');
      error.code='AI_OUTPUT_TRUNCATED';
      throw error;
    }
    if(!done||((kind==='openai'||kind==='claude'||kind==='remote')&&!finished))throw new Error('Die KI-Antwort wurde vorzeitig beendet.');
    return {text:text,model:kind==='remote'?stopReason:''};
  });
}

function localKnowledgeStream(requestBody,options){
  if(window.isSecureContext===false)return Promise.reject(localConnectionError('Unsicherer Browser-Kontext.'));
  function tryBase(index,lastError){
    if(index>=OLLAMA_BASES.length)throw localConnectionError(lastError);
    var emitted=false;
    return fetch(OLLAMA_BASES[index]+'/api/generate',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(requestBody),signal:options.signal,redirect:'error',credentials:'omit'
    }).then(function(response){
      if(!response.ok)return response.json().then(function(body){throw new Error(body.error||'HTTP '+response.status);});
      return knowledgeStream(response,'ollama',function(text){emitted=true;options.onProgress(text);});
    }).catch(function(error){
      if(error.name==='AbortError'||emitted||error.code==='AI_OUTPUT_TRUNCATED')throw error;
      return tryBase(index+1,error);
    });
  }
  return tryBase(0,null);
}

function remoteKnowledgeStream(payload,options,path){
  var url=window.location.origin+(path||'/api/ai/project-knowledge');
  return fetch(url,{method:'POST',headers:proxyHeaders(options.instance),body:JSON.stringify(Object.assign({},payload,{stream:true})),signal:options.signal}).then(function(response){
    if(!response.ok)return response.json().then(function(body){
      var error=new Error(body.error||'HTTP '+response.status);
      error.code=body.code;
      throw error;
    });
    return knowledgeStream(response,'remote',options.onProgress);
  });
}

function requestGeneration(requestBody,options){
  return localFetch('/api/generate',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify(requestBody),
    signal:options&&options.signal?options.signal:undefined
  });
}

function privateLocalRequest(path,options){
  if(window.isSecureContext===false)return Promise.reject(localConnectionError('Unsicherer Browser-Kontext.'));
  return fetch('http://127.0.0.1:11434'+path,Object.assign({redirect:'error',credentials:'omit'},options||{})).then(function(response){
    return response.json().then(function(body){
      if(!response.ok)throw new Error(body.error||'HTTP '+response.status);
      return body;
    });
  }).catch(function(error){
    if(error&&error.name==='AbortError')throw error;
    throw new Error('Lokales Ollama auf diesem Rechner ist nicht erreichbar oder hat die Anfrage abgelehnt: '+String(error&&error.message||error));
  });
}

function privateLocalModels(){
  return privateLocalRequest('/api/tags',{method:'GET'}).then(function(body){
    return generationModels(body.models).filter(function(item){
      var name=String(item&&(item.name||item.model)||item||'').trim();
      return name&&!/(?:^|:|-)cloud$/i.test(name)&&!(item&&item.remote_host)&&!(item&&item.remote_model);
    }).map(function(item){return String(item&&(item.name||item.model)||item||'').trim();});
  });
}

function privateLocalGenerate(prompt,model,options){
  if(!model)return Promise.reject(new Error('Bitte ein lokales Textmodell auswählen.'));
  if(/(?:^|:|-)cloud$/i.test(model))return Promise.reject(new Error('Cloud-Modelle sind für diese Analyse nicht erlaubt.'));
  var taggedModel=model.lastIndexOf(':')>model.lastIndexOf('/')?model:model+':latest';
  var operation=beginOperation('/api/ai/dashboard-analysis',options&&options.signal);
  return privateLocalRequest('/api/generate',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({model:taggedModel+':local',prompt:prompt,stream:false,format:options&&options.schema||'json',truncate:false,
      options:{temperature:0.1,num_predict:4096,num_ctx:262144}}),
    signal:operation.controller?operation.controller.signal:undefined
  }).then(function(body){
    if(body.done_reason==='length')throw new Error('Die lokale KI-Ausgabe wurde abgeschnitten. Bitte ein geeignetes Modell wählen.');
    var result=parseJson(body.response);
    finishOperation(operation,null);
    return result;
  }).catch(function(error){finishOperation(operation,error);throw error;});
}

function currentEmployee(){
  try{
    var auth=window.AuthManager||window.AuthModule;
    return auth&&typeof auth.getCurrentUser==='function'?auth.getCurrentUser():null;
  }catch(_err){return null;}
}

function getSelection(){
  var value=providerSelection;
  try{if(window.sessionStorage)value=window.sessionStorage.getItem(PROVIDER_KEY)||value;}
  catch(error){console.warn('[LocalOllama] Sitzungsauswahl nicht lesbar:',error);}
  return PROVIDERS[value]?value:'ollama';
}

function providerOf(selection){
  return PROVIDERS[selection]&&PROVIDERS[selection].provider||(PROVIDERS[selection]?selection:'ollama');
}

function getProvider(){return providerOf(getSelection());}

// Maps a provider or selection id to the concrete selection; plain 'ollama' follows the chosen Ollama instance.
function selectionFor(value){
  var current=getSelection();
  if(!value)return current;
  if(value==='ollama'&&providerOf(current)==='ollama')return current;
  return PROVIDERS[value]?value:'ollama';
}

function ollamaInstance(selection){
  var entry=PROVIDERS[selectionFor(selection)];
  return entry&&entry.instance||'local';
}

function usesServerProxy(selection){
  return ollamaInstance(selection)!=='local';
}

function setProvider(selection){
  if(!PROVIDERS[selection])return;
  providerSelection=selection;
  try{if(window.sessionStorage)window.sessionStorage.setItem(PROVIDER_KEY,selection);}
  catch(error){console.warn('[LocalOllama] KI-Auswahl bleibt nur bis zum Neuladen erhalten:',error);}
  window.dispatchEvent(new CustomEvent('aiProviderChanged',{detail:{provider:providerOf(selection),selection:selection}}));
}

function isCloudProvider(provider){return !!(PROVIDERS[provider]&&PROVIDERS[provider].keyField);}

function providerKey(provider){
  var user=currentEmployee();
  var keys=user&&user.aiKeys&&typeof user.aiKeys==='object'?user.aiKeys:{};
  return String(keys[PROVIDERS[provider].keyField]||'').trim();
}

function statusInstanceFor(key){
  var entry=PROVIDERS[key];
  if(!entry||entry.keyField)return '';
  if(entry.instance)return entry.instance;
  return 'browser-local';
}

function instanceStatusText(key){
  var status=instanceStatus[statusInstanceFor(key)];
  if(!status)return '';
  if(!status.reachable)return 'offline';
  if(key==='ollama')return 'erreichbar';
  if(status.busy)return 'belegt ('+status.activeRequests+' aktiv)';
  return 'frei';
}

function providerOptionLabel(key){
  var text=instanceStatusText(key);
  return PROVIDERS[key].label+(text?' – '+text:'');
}

function updateProviderOptionLabels(){
  if(typeof document==='undefined')return;
  Array.prototype.forEach.call(document.querySelectorAll('[data-ai-provider-select] option'),function(option){
    if(PROVIDERS[option.value])option.textContent=providerOptionLabel(option.value);
  });
}

function publishInstanceStatus(){
  updateProviderOptionLabels();
  window.dispatchEvent(new CustomEvent('ollamaInstanceStatusChanged',{detail:{instances:instanceList()}}));
}

function hasProviderSelects(){
  return typeof document!=='undefined'&&!!document.querySelector&&!!document.querySelector('[data-ai-provider-select]');
}

function refreshInstanceStatus(){
  if(instanceStatusPending)return instanceStatusPending;
  var origin=window.location&&window.location.origin?window.location.origin:'';
  var serverStatus=fetch(origin+'/api/ai/instances',{method:'GET',credentials:'same-origin'}).then(function(response){
    return response.json().then(function(body){
      if(!response.ok)throw new Error(body&&body.error||'HTTP '+response.status);
      if(!Array.isArray(body.instances))throw new Error('Ungueltige Instanzliste.');
      var next={};
      body.instances.forEach(function(item){if(item&&item.id&&item.id!=='local')next[item.id]=item;});
      return next;
    });
  }).catch(function(error){
    var message='Instanzstatus nicht verfuegbar: '+String(error&&error.message||error);
    return {tailscale:{id:'tailscale',reachable:false,error:message},'tailscale-2':{id:'tailscale-2',reachable:false,error:message}};
  });
  var localStatus=localFetch('/api/tags',{method:'GET'}).then(function(result){
    if(!Array.isArray(result.body.models))throw new Error('Ollama hat keine gueltige Modellliste geliefert.');
    var status={id:'browser-local',reachable:true};
    return localFetch('/api/ps',{method:'GET'}).then(function(running){
      if(!Array.isArray(running.body.models))throw new Error('Ungueltige Liste geladener Modelle.');
      status.loadedModels=running.body.models.map(function(model){return String(model.name||model.model||'');}).filter(Boolean);
      return status;
    }).catch(function(error){
      status.loadedModelsError='Geladene Modelle nicht verfuegbar: '+String(error&&error.message||error);
      return status;
    });
  }).catch(function(error){
    return {id:'browser-local',reachable:false,error:String(error&&error.message||error)};
  });
  serverStatus=serverStatus.then(function(status){
    instanceStatus.tailscale=status.tailscale;
    instanceStatus['tailscale-2']=status['tailscale-2'];
    publishInstanceStatus();
  });
  localStatus=localStatus.then(function(status){
    instanceStatus['browser-local']=status;
    publishInstanceStatus();
  });
  instanceStatusPending=Promise.all([serverStatus,localStatus]).then(function(){
    return instanceList();
  }).finally(function(){instanceStatusPending=null;});
  return instanceStatusPending;
}

function instanceList(){
  return Object.keys(PROVIDERS).filter(function(key){return !!statusInstanceFor(key);}).map(function(key){
    return Object.assign({selection:key,label:PROVIDERS[key].label,statusText:instanceStatusText(key)},instanceStatus[statusInstanceFor(key)]||{});
  });
}

function ensureInstanceStatusPolling(){
  if(typeof document==='undefined'||instanceStatusTimer)return;
  var tick=function(){
    if(!hasProviderSelects()&&!document.getElementById('ai-conf-instances')){clearInterval(instanceStatusTimer);instanceStatusTimer=null;return;}
    if(document.hidden)return;
    refreshInstanceStatus().catch(function(){});
  };
  instanceStatusTimer=setInterval(tick,INSTANCE_STATUS_INTERVAL_MS);
  if(typeof setTimeout==='function')setTimeout(tick,0);
}

function providerSelectHtml(id){
  var current=getSelection();
  ensureInstanceStatusPolling();
  return '<label class="form-group ai-provider-select"><span>KI-Schnittstelle</span><span class="ai-provider-select-row"><select id="'+id+'" data-ai-provider-select>'
    +Object.keys(PROVIDERS).map(function(key){return '<option value="'+key+'"'+(key===current?' selected':'')+'>'+providerOptionLabel(key)+'</option>';}).join('')
    +'</select><button type="button" class="toolbar-icon-btn ai-provider-setup" data-ollama-setup title="Lokales Ollama einrichten und prüfen" aria-label="Lokales Ollama einrichten und prüfen"'+(current==='ollama'?'':' hidden')+'><span class="material-symbols-rounded" aria-hidden="true">help</span></button></span></label>';
}

function syncSetupButtons(root,selection){
  Array.prototype.forEach.call((root||document).querySelectorAll('[data-ai-provider-select]'),function(select){
    var button=select.parentNode&&select.parentNode.querySelector?select.parentNode.querySelector('[data-ollama-setup]'):null;
    if(button)button.hidden=(selection||select.value)!=='ollama';
  });
}

function bindProviderSelect(root){
  Array.prototype.forEach.call((root||document).querySelectorAll('[data-ai-provider-select]'),function(select){
    select.value=getSelection();
  });
  syncSetupButtons(root,getSelection());
  ensureInstanceStatusPolling();
}

if(typeof document!=='undefined')document.addEventListener('change',function(event){
  var target=event.target;
  if(target&&target.hasAttribute&&target.hasAttribute('data-ai-provider-select')&&getSelection()!==target.value)setProvider(target.value);
});

if(typeof document!=='undefined'&&window.addEventListener)window.addEventListener('aiProviderChanged',function(event){
  var detail=event&&event.detail||{};
  var selection=detail.selection||detail.provider;
  Array.prototype.forEach.call(document.querySelectorAll('[data-ai-provider-select]'),function(select){select.value=selection;});
  syncSetupButtons(document,selection);
});

function missingKeyError(provider){
  return new Error('Fuer '+PROVIDERS[provider].label+' ist im Mitarbeiterprofil kein API-Schluessel hinterlegt. Bitte unter Mitarbeiter > KI-Schluessel eintragen oder eine andere KI-Schnittstelle waehlen.');
}

function cloudComplete(provider,requestBody,options){
  if(options&&options.signal&&options.signal.aborted)return Promise.reject(Object.assign(new Error('KI-Anfrage wurde abgebrochen.'),{name:'AbortError'}));
  var key=providerKey(provider);
  if(!key)return Promise.reject(missingKeyError(provider));
  var url,headers,body;
  if(provider==='claude'){
    url='https://api.anthropic.com/v1/messages';
    headers={'Content-Type':'application/json','x-api-key':key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'};
    body={model:requestBody.model,max_tokens:requestBody.maxTokens,messages:[{role:'user',content:requestBody.prompt}]};
    var claudeVersion=requestBody.model.match(/^claude-(?:[a-z]+-)?(\d+)[.-](\d+)/i);
    if(!/^claude-mythos/i.test(requestBody.model)&&(!claudeVersion||Number(claudeVersion[1])<4||(Number(claudeVersion[1])===4&&Number(claudeVersion[2])<7)))body.temperature=requestBody.temperature;
  }else{
    url='https://api.openai.com/v1/chat/completions';
    headers={'Content-Type':'application/json','Authorization':'Bearer '+key};
    body={model:requestBody.model,max_completion_tokens:requestBody.maxTokens,messages:[{role:'user',content:requestBody.prompt}]};
    if(!/^(?:o[1-9]|gpt-5)(?:[-.]|$)/i.test(requestBody.model))body.temperature=requestBody.temperature;
    if(requestBody.json)body.response_format={type:'json_object'};
  }
  if(options&&typeof options.onProgress==='function')body.stream=true;
  return fetch(url,{method:'POST',headers:headers,body:JSON.stringify(body),signal:options&&options.signal?options.signal:undefined}).then(function(response){
    if(response.ok&&body.stream)return knowledgeStream(response,provider,options.onProgress).then(function(result){return result.text;});
    return response.json().catch(function(){return {};}).then(function(data){
      if(!response.ok){
        var message=data&&data.error&&(data.error.message||data.error)||'HTTP '+response.status;
        var apiError=new Error(PROVIDERS[provider].label+': '+(typeof message==='string'?message:JSON.stringify(message)));
        apiError.code=data&&data.error&&(data.error.code||data.error.type);
        apiError.status=response.status;
        throw apiError;
      }
      if(requestBody.requireComplete&&((provider==='claude'&&data.stop_reason==='max_tokens')||(provider==='openai'&&data.choices&&data.choices[0]&&data.choices[0].finish_reason==='length'))){
        var error=new Error('Die KI-Antwort wurde abgeschnitten.');
        error.code='AI_OUTPUT_TRUNCATED';
        throw error;
      }
      if(provider==='claude')return (Array.isArray(data.content)?data.content:[]).map(function(part){return part&&part.text||'';}).join('');
      return String(data&&data.choices&&data.choices[0]&&data.choices[0].message&&data.choices[0].message.content||'');
    });
  },function(error){
    if(error&&error.name==='AbortError')throw error;
    throw new Error(PROVIDERS[provider].label+' nicht erreichbar: '+String(error&&error.message||error));
  });
}

function cloudHealth(provider,sequence){
  var key=providerKey(provider);
  if(!key)return Promise.reject(missingKeyError(provider));
  var base=provider==='claude'?'https://api.anthropic.com/v1/models':'https://api.openai.com/v1/models';
  var headers=provider==='claude'?{'x-api-key':key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'}:{'Authorization':'Bearer '+key};
  var models=[],seen=Object.create(null),cursors=Object.create(null);
  function page(cursor){
    var url=base+(cursor?'?after_id='+encodeURIComponent(cursor):'');
    return fetch(url,{method:'GET',headers:headers,credentials:'omit',redirect:'error'}).then(function(response){
      return response.json().then(function(data){
        if(!response.ok)throw new Error(PROVIDERS[provider].label+': '+String(data&&data.error&&data.error.message||'HTTP '+response.status));
        if(!data||!Array.isArray(data.data))throw new Error(PROVIDERS[provider].label+': Ungueltige Modellliste.');
        data.data.forEach(function(model){
          var id=String(model&&model.id||'').trim();
          if(!id)throw new Error(PROVIDERS[provider].label+': Modell ohne Kennung.');
          if(!seen[id]){seen[id]=true;models.push({name:id});}
        });
        if(provider==='claude'&&data.has_more){
          var next=String(data.last_id||'').trim();
          if(!next||cursors[next])throw new Error('Claude: Ungueltige Seitennavigation der Modellliste.');
          cursors[next]=true;return page(next);
        }
        if(provider==='openai')models.sort(function(a,b){
          function rank(name){return /^(gpt-|o[1-9])/i.test(name)&&!/audio|realtime|transcri|tts|embedding/i.test(name)?0:1;}
          return rank(a.name)-rank(b.name)||a.name.localeCompare(b.name);
        });
        if(sequence===modelDiscoverySequence[provider])discoveredModels[provider]=models.map(function(model){return model.name;});
        return {endpoint:base,body:{status:'ok',provider:provider,models:models}};
      });
    });
  }
  return page('');
}

function generateCloud(provider,path,payload,options){
  payload=resolvedPayload(payload);
  var config=configFrom(payload);
  return resolveModels(provider).then(function(models){
  var requestBody={model:models[0],prompt:'',temperature:config.temperature,maxTokens:path===DEV_PATH?devBudget(payload).maxTokens:config.maxTokens,json:isJsonPath(path),requireComplete:path==='/api/ai/project-knowledge'||path===DEV_PATH};
  function complete(model){applyModel(payload,model);requestBody.model=model;requestBody.prompt=buildPrompt(path,payload);return cloudComplete(provider,requestBody,options);}
  return complete(models[0]).catch(function(error){
    if(models.length<2||!isModelUnavailableError(error))throw error;
    return complete(models[1]);
  }).then(function(text){
    try{return wrapResult(path,payload,text);}catch(firstError){
      if(!isJsonPath(path))throw firstError;
      var retry=Object.assign({},requestBody,{temperature:0,maxTokens:Math.min(6000,Math.max(3600,config.maxTokens*2))});
      retry.prompt+='\n\nDie vorige Ausgabe war unvollstaendig oder syntaktisch ungueltig. Gib ausschliesslich ein einziges gueltiges JSON-Objekt aus.';
      return cloudComplete(provider,retry,options).then(function(retryText){return wrapResult(path,payload,retryText);});
    }
  });
  });
}

function generateCore(path,payload,options){
  var provider=options.provider;
  if(isCloudProvider(provider))return generateCloud(provider,path,payload,options);
  payload=resolvedPayload(payload);
  var config=configFrom(payload||{});
  return ((path==='/api/ai/project-knowledge'||path===DEV_PATH)&&payload.model?Promise.resolve([payload.model]):resolveModels(provider,true)).then(function(models){
    var selectedModel=models[0];
    applyModel(payload,selectedModel);
    if(PROVIDERS[provider].instance){
      var proxyOptions=Object.assign({},options||{},{instance:PROVIDERS[provider].instance});
      if(path===DEV_PATH){
        if(typeof proxyOptions.onProgress!=='function')proxyOptions.onProgress=function(){};
        return remoteKnowledgeStream(payload,proxyOptions,'/api/ai/dev-generate').then(function(result){
          if(result.model)applyModel(payload,result.model);
          return wrapResult(path,payload,result.text);
        });
      }
      if(path==='/api/ai/project-knowledge'&&options&&typeof options.onProgress==='function'){
        return remoteKnowledgeStream(payload,proxyOptions).then(function(result){
          if(result.model)applyModel(payload,result.model);
          return wrapResult(path,payload,result.text);
        });
      }
      return remoteFetch(path,'POST',payload||{},proxyOptions).then(function(result){
        return result.body||{};
      }).catch(function(error){
        if(models.length<2||!isModelUnavailableError(error))throw error;
        applyModel(payload,models[1]);
        return remoteFetch(path,'POST',payload||{},proxyOptions).then(function(result){return result.body||{};});
      });
    }
    var requestBody={
      model:selectedModel,
      prompt:buildPrompt(path,payload||{}),
      stream:false,
      options:{temperature:config.temperature,num_predict:config.maxTokens}
    };
    if(path===DEV_PATH){
      var budget=devBudget(payload);
      requestBody.stream=true;
      requestBody.think=false;
      requestBody.truncate=false;
      requestBody.options.num_ctx=budget.contextTokens;
      requestBody.options.num_predict=budget.maxTokens;
      return localKnowledgeStream(requestBody,Object.assign({},options||{},{onProgress:options&&typeof options.onProgress==='function'?options.onProgress:function(){}}))
        .then(function(result){return wrapResult(path,payload,result.text);});
    }
    if(path==='/api/ai/project-knowledge'){
      requestBody.truncate=false;
      requestBody.options.num_ctx=config.contextTokens;
      if(options&&typeof options.onProgress==='function'){
        requestBody.stream=true;
        requestBody.think=false;
        return localKnowledgeStream(requestBody,options).then(function(result){return wrapResult(path,payload,result.text);});
      }
    }
    if(isJsonPath(path))requestBody.format='json';
    function generateWithModel(model){
      requestBody.model=model;
      applyModel(payload,model);
      return requestGeneration(requestBody,options||{});
    }
    return generateWithModel(selectedModel).catch(function(error){
      if(models.length<2||!isModelUnavailableError(error))throw error;
      return generateWithModel(models[1]);
    }).then(function(result){
    if(path==='/api/ai/project-knowledge'&&result.body.done_reason==='length'){
      var error=new Error('Die Ollama-Antwort wurde abgeschnitten.');
      error.code='AI_OUTPUT_TRUNCATED';
      throw error;
    }
    try{
      return wrapResult(path,payload||{},String(result.body.response||''));
    }catch(firstError){
      if(!isJsonPath(path))throw firstError;
      var retryBody=JSON.parse(JSON.stringify(requestBody));
      retryBody.prompt+='\n\nDie vorige Ausgabe war unvollstaendig oder syntaktisch ungueltig. Erzeuge das JSON erneut, kompakt und vollstaendig. Validiere intern alle Klammern, Arrays, Kommata und Anfuehrungszeichen. Gib ausschliesslich ein einziges gueltiges JSON-Objekt aus.';
      retryBody.options.temperature=0;
      retryBody.options.num_predict=Math.min(6000,Math.max(3600,config.maxTokens*2));
      return requestGeneration(retryBody,options||{}).then(function(retryResult){
        try{
          return wrapResult(path,payload||{},String(retryResult.body.response||''));
        }catch(retryError){
          throw new Error('Ollama hat auch beim zweiten Versuch kein vollstaendiges JSON geliefert. Bitte den Entwurf erneut starten oder den Projektkontext verkleinern. Details: '+String(retryError&&retryError.message?retryError.message:retryError));
        }
      });
    }
    });
  });
}

function visibleKnowledgeText(text){
  var input=String(text||''),lower=input.toLowerCase(),output='',position=0,opening='<think>',closing='</think>';
  while(position<input.length){
    var start=lower.indexOf(opening,position);
    if(start===-1){
      var rest=input.slice(position),lowerRest=rest.toLowerCase();
      for(var length=Math.min(opening.length-1,rest.length);length>0;length--){
        if(lowerRest.slice(-length)===opening.slice(0,length)){rest=rest.slice(0,-length);break;}
      }
      return output+rest;
    }
    output+=input.slice(position,start);
    var end=lower.indexOf(closing,start+opening.length);
    if(end===-1)return output;
    position=end+closing.length;
  }
  return output;
}

function generate(path,payload,options){
  var suppliedOptions=options||{};
  var operation=beginOperation(path,suppliedOptions.signal);
  var trackedOptions=Object.assign({},suppliedOptions);
  trackedOptions.provider=PROVIDERS[suppliedOptions.selection]?suppliedOptions.selection:selectionFor(suppliedOptions.provider);
  if(operation.controller)trackedOptions.signal=operation.controller.signal;
  if((path==='/api/ai/project-knowledge'||path===DEV_PATH)&&typeof suppliedOptions.onProgress==='function'){
    trackedOptions.onProgress=function(text){suppliedOptions.onProgress(visibleKnowledgeText(text));};
  }
  return generateCore(path,payload,trackedOptions).then(function(result){
    if(operation.controller&&operation.controller.signal.aborted)throw Object.assign(new Error('KI-Anfrage wurde abgebrochen.'),{name:'AbortError'});
    if(path==='/api/ai/project-knowledge'&&typeof suppliedOptions.onProgress==='function')result.markdown=visibleKnowledgeText(result.markdown);
    if(path===DEV_PATH)result.text=visibleKnowledgeText(result.text);
    finishOperation(operation,null);
    return result;
  }).catch(function(error){
    finishOperation(operation,error);
    throw error;
  });
}

function request(path,method,payload,options){
  if(path==='/api/ai/health'&&method==='GET')return health();
  if(isCloudProvider(getProvider())){
    if(method!=='POST')return Promise.reject(new Error('Nicht unterstuetzte KI-Methode: '+method));
    return generate(path,payload||{},options||{}).then(function(body){return {endpoint:getProvider(),body:body};});
  }
  if(method!=='POST')return Promise.reject(new Error('Nicht unterstuetzte lokale Ollama-Methode: '+method));
  return generate(path,payload||{},options||{}).then(function(body){return {endpoint:OLLAMA_BASES[0]+'/api/generate',body:body};});
}

if(window.addEventListener)window.addEventListener('authChanged',function(){
  var employee=currentEmployee(),employeeId=String(employee&&employee.id||'');
  activeOperations.forEach(function(operation){
    if(operation.employeeId!==employeeId&&operation.controller)operation.controller.abort();
  });
});

window.LocalOllama={
  bases:OLLAMA_BASES.slice(),
  request:request,
  generate:function(path,payload,options){return generate(path,payload||{},options||{});},
  health:health,
  resolveModels:resolveModels,
  getProvider:getProvider,
  getSelection:getSelection,
  getOllamaInstance:function(){return ollamaInstance();},
  setProvider:setProvider,
  providers:function(){return Object.keys(PROVIDERS).map(function(key){return {id:key,label:PROVIDERS[key].label};});},
  providerSelectHtml:providerSelectHtml,
  bindProviderSelect:bindProviderSelect,
  instanceStatus:instanceList,
  refreshInstanceStatus:refreshInstanceStatus,
  ensureInstanceStatusPolling:ensureInstanceStatusPolling,
  privateLocalModels:privateLocalModels,
  privateLocalGenerate:privateLocalGenerate,
  getStatus:function(){return Object.assign({},activityState);},
  stopAll:stopAll
};

})();