const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

function makeClient(hostname,config={}){
  const calls=[];
  const models=[{name:'qwen3-embedding:0.6b',capabilities:['embedding']},{name:'text-a',capabilities:['completion']},{name:'text-b'}];
  const window={location:{hostname,origin:'http://'+hostname},AIConfModule:{getConfiguration:()=>config},dispatchEvent(){}};
  Object.defineProperty(window,'sessionStorage',{configurable:true,get:()=>window.localStorage});
  const sandbox={
    window,console,AbortController,TextEncoder,TextDecoder,CustomEvent:function(){},setInterval:()=>1,clearInterval(){},
    fetch:async(url,init)=>{
      if(init.method==='GET')return {ok:true,json:async()=>({models})};
      const body=JSON.parse(init.body);
      calls.push({url,body});
      if(body.model==='missing')return {ok:false,status:404,json:async()=>({error:'model missing not found'})};
      if(body.model==='incompatible')return {ok:false,status:400,json:async()=>({error:'model incompatible does not support generate'})};
      return {ok:true,json:async()=>({response:'Hallo'})};
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/local-ollama.js'),'utf8'),sandbox);
  return {api:window.LocalOllama,window,sandbox,calls,models};
}

function stagedStream(first,rest){
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const encoder=new TextEncoder();
  const bytes=encoder.encode(first);
  const unicodeStart=bytes.indexOf(0xc3);
  const split=unicodeStart===-1?bytes.length-1:unicodeStart+1;
  let index=0;
  return {
    release,
    body:{getReader:()=>({
      read:async()=>{
        if(index++===0)return {value:bytes.slice(0,split),done:false};
        if(index===2)return {value:bytes.slice(split),done:false};
        await gate;
        if(index===3)return {value:encoder.encode(rest),done:false};
        return {done:true};
      },
      cancel:async()=>{}
    })}
  };
}

test('provider selections stay tab-local even with shared synchronized storage',()=>{
  const first=makeClient('127.0.0.1'),second=makeClient('127.0.0.1');
  const shared=new Map();
  for(const client of [first,second]){
    const local=new Map();
    client.window.localStorage={getItem:key=>shared.get(key),setItem:(key,value)=>shared.set(key,value)};
    Object.defineProperty(client.window,'sessionStorage',{value:{
      getItem:key=>local.get(key),setItem:(key,value)=>local.set(key,value)
    }});
  }
  first.api.setProvider('ollama-tailscale');
  second.api.setProvider('claude');
  assert.equal(first.api.getSelection(),'ollama-tailscale');
  assert.equal(second.api.getSelection(),'claude');
  assert.equal(shared.size,0);
});

test('an explicitly captured local selection does not follow a later Tailscale choice',async()=>{
  const client=makeClient('127.0.0.1');
  client.sandbox.fetch=async(url,init)=>{
    if(init.method==='GET')return {ok:true,json:async()=>({models:client.models})};
    client.calls.push({url});
    const stream=stagedStream('{"response":"Hello","done":true}\n','');
    stream.release();
    return {ok:true,body:stream.body};
  };
  let release;
  client.window.DataLayer={ready:new Promise(resolve=>{release=resolve;})};
  const pending=client.api.generate('/api/ai/dev-studio',{devPrompt:'Local only'},
    {selection:'ollama'});
  client.api.setProvider('ollama-tailscale');
  release();
  await pending;
  await client.api.generate('/api/ai/dev-studio',{devPrompt:'Still local'},{selection:'ollama'});
  assert.ok(client.calls.length);
  assert.ok(client.calls.every(call=>call.url.startsWith('http://127.0.0.1:11434/')));
});

for(const provider of ['ollama','remote','openai','claude']){
  test(provider+': streamed truncation reports the retryable limit error',async()=>{
    const client=makeClient(provider==='remote'?'dashboard.example':'127.0.0.1',
      {providerModels:{openai:{primaryModel:'gpt-test'},claude:{primaryModel:'claude-test'}}});
    if(provider==='remote')client.window.localStorage={getItem:()=> 'ollama-tailscale'};
    if(provider==='openai'||provider==='claude')client.window.AuthManager={getCurrentUser:()=>({aiKeys:{[provider]:'key'}})};
    const data=provider==='ollama'?{response:'Teil',done:true,done_reason:'length'}:
      provider==='remote'?{type:'error',error:'abgeschnitten',code:'AI_OUTPUT_TRUNCATED'}:
      provider==='openai'?{choices:[{delta:{content:'Teil'},finish_reason:'length'}]}:
      {type:'message_delta',delta:{stop_reason:'max_tokens'}};
    const stream=stagedStream((provider==='openai'||provider==='claude'?'data: ':'')+JSON.stringify(data)+'\n','');
    client.sandbox.fetch=async()=>({ok:true,body:stream.body});
    const pending=client.api.generate('/api/ai/project-knowledge',{model:'test',analysisOnly:true,knowledgePrompt:'Abschnitt'},
      {provider:provider==='remote'?'ollama':provider,onProgress(){}});
    stream.release();
    await assert.rejects(pending,{code:'AI_OUTPUT_TRUNCATED'});
  });
}

for(const provider of ['ollama','remote','openai','claude']){
  test(provider+': knowledge streams output before completion and hides reasoning',async()=>{
    const client=makeClient(provider==='remote'?'dashboard.example':'127.0.0.1',
      {providerModels:{openai:{primaryModel:'gpt-test'},claude:{primaryModel:'claude-test'}}});
    if(provider==='remote')client.window.localStorage={getItem:()=> 'ollama-tailscale'};
    if(provider==='openai'||provider==='claude'){
      client.window.localStorage={getItem:()=>provider};
      client.window.AuthManager={getCurrentUser:()=>({aiKeys:{[provider]:'test-key'}})};
    }
    const actual=provider==='remote'?'ollama':provider;
    const record=value=>JSON.stringify(value)+'\n';
    const event=value=>'data: '+JSON.stringify(value)+'\n\n';
    const first=provider==='ollama'?record({response:'Hallo ä <thi'}):
      provider==='remote'?record({type:'delta',text:'Hallo ä <thi'}):
      provider==='openai'?event({choices:[{delta:{content:'Hallo ä <thi'}}]}):
      event({type:'content_block_delta',delta:{type:'text_delta',text:'Hallo ä <thi'}});
    const rest=provider==='ollama'?record({response:'nk>geheim</think> Welt'})+record({done:true,done_reason:'stop'}):
      provider==='remote'?record({type:'delta',text:'nk>geheim</think> Welt'})+record({type:'done',model:'test'}):
      provider==='openai'?event({choices:[{delta:{content:'nk>geheim</think> Welt'},finish_reason:'stop'}]})+'data: [DONE]\n\n':
      event({type:'content_block_delta',delta:{type:'text_delta',text:'nk>geheim</think> Welt'}})+event({type:'message_delta',delta:{stop_reason:'end_turn'}})+event({type:'message_stop'});
    const stream=stagedStream(first,rest);
    let request;
    client.sandbox.fetch=async(url,init)=>{request=JSON.parse(init.body);return {ok:true,body:stream.body};};
    const updates=[];
    const pending=client.api.generate('/api/ai/project-knowledge',{model:'test',analysisOnly:true,knowledgePrompt:'Abschnitt'},
      {provider:actual,onProgress:text=>updates.push(text)});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(updates.at(-1),'Hallo ä ');
    assert.equal(request.stream,true);
    stream.release();
    const result=await pending;
    assert.equal(result.markdown,'Hallo ä  Welt');
    assert(updates.every(text=>!text.includes('geheim')));
  });
}

for(const provider of ['ollama','remote','openai','claude']){
  test(provider+': incomplete streamed knowledge is rejected',async()=>{
    const client=makeClient(provider==='remote'?'dashboard.example':'127.0.0.1',
      {providerModels:{openai:{primaryModel:'gpt-test'},claude:{primaryModel:'claude-test'}}});
    if(provider==='remote')client.window.localStorage={getItem:()=> 'ollama-tailscale'};
    if(provider==='openai'||provider==='claude')client.window.AuthManager={getCurrentUser:()=>({aiKeys:{[provider]:'key'}})};
    const item=provider==='ollama'?{response:'Teil'}:
      provider==='remote'?{type:'delta',text:'Teil'}:
      provider==='openai'?{choices:[{delta:{content:'Teil'}}]}:
      {type:'content_block_delta',delta:{type:'text_delta',text:'Teil'}};
    const stream=stagedStream((provider==='openai'||provider==='claude'?'data: ':'')+JSON.stringify(item)+'\n','');
    client.sandbox.fetch=async()=>({ok:true,body:stream.body});
    const pending=client.api.generate('/api/ai/project-knowledge',{model:'test',analysisOnly:true,knowledgePrompt:'Abschnitt'},
      {provider:provider==='remote'?'ollama':provider,onProgress(){}});
    stream.release();
    await assert.rejects(pending,/vorzeitig beendet/);
  });
}

for(const hostname of ['127.0.0.1','178.105.213.50']){
  test(hostname+': automatic routing and model selectors exclude embeddings',async()=>{
    const client=makeClient(hostname);
    const health=await client.api.health();
    assert.equal(health.body.models.map(model=>model.name).join(','),'text-a,text-b');
    await client.api.generate('/api/ai/meeting-to-concept',{});
    assert.equal(client.calls[0].body.model,'text-a');
  });

  test(hostname+': configured primary is forwarded to generation',async()=>{
    const client=makeClient(hostname,{routing:'fallback',primaryModel:'text-b',fallbackModel:'text-a'});
    await client.api.generate('/api/ai/meeting-to-concept',{});
    assert.equal(client.calls.length,1);
    assert.equal(client.calls[0].body.model,'text-b');
    assert.equal(client.calls[0].url,'http://127.0.0.1:11434/api/generate');
  });

  for(const primaryModel of ['missing','incompatible']){
    test(hostname+': configured fallback handles '+primaryModel+' primary',async()=>{
      const client=makeClient(hostname,{routing:'fallback',primaryModel,fallbackModel:'text-b'});
      await client.api.generate('/api/ai/meeting-to-concept',{});
      const expected=client.api.bases.map(()=>primaryModel).concat('text-b');
      assert.equal(client.calls.map(call=>call.body.model).join(','),expected.join(','));
    });
  }

  test(hostname+': fixed routing never falls back to another model',async()=>{
    const client=makeClient(hostname,{routing:'fixed',primaryModel:'missing',fallbackModel:'text-b'});
    await assert.rejects(client.api.generate('/api/ai/meeting-to-concept',{}),/not found/);
    assert(client.calls.every(call=>call.body.model==='missing'));
  });

  test(hostname+': automatic routing handles legacy model metadata and embedding-only instances',async()=>{
    const client=makeClient(hostname);
    client.models.splice(0,client.models.length,{name:'qwen3-embedding:0.6b'},{name:'bge-m3:latest'},{name:'text-legacy'});
    await client.api.generate('/api/ai/meeting-to-concept',{});
    assert.equal(client.calls[0].body.model,'text-legacy');
    const empty=makeClient(hostname);
    empty.models.splice(1);
    await assert.rejects(empty.api.generate('/api/ai/meeting-to-concept',{}),/textgenerierendes/);
    assert.equal(empty.calls.length,0);
  });
}

test('routing waits for stored selection to finish hydration',async()=>{
  const config={};
  const client=makeClient('178.105.213.50',config);
  let ready;
  client.window.DataLayer={ready:new Promise(resolve=>{ready=resolve;})};
  const pending=client.api.generate('/api/ai/meeting-to-concept',{});
  assert.equal(client.calls.length,0);
  Object.assign(config,{routing:'fixed',primaryModel:'text-b'});
  ready();
  await pending;
  assert.equal(client.calls[0].body.model,'text-b');
});

test('local dashboard updates request structured JSON with the supplied prompt',async()=>{
  const client=makeClient('127.0.0.1',{routing:'fixed',primaryModel:'text-a'});
  let request;
  client.sandbox.fetch=async(url,init)=>{
    request=JSON.parse(init.body);
    return {ok:true,json:async()=>({response:'{"features":[{"title":"Neu","description":"Einfacher"}]}'})};
  };
  const result=await client.api.generate('/api/ai/dashboard-updates',{promptConfig:{prompt:'Commit-Nachrichten'}});
  assert.equal(request.format,'json');
  assert.match(request.prompt,/Commit-Nachrichten/);
  assert.equal(result.features[0].title,'Neu');
});

test('selected cloud provider generates dashboard updates as JSON',async()=>{
  const client=makeClient('127.0.0.1',{providerModels:{openai:{primaryModel:'gpt-4o-mini'}}});
  client.window.localStorage={getItem:()=> 'openai'};
  client.window.AuthManager={getCurrentUser:()=>({aiKeys:{openai:'test-key'}})};
  let url,request;
  client.sandbox.fetch=async(target,init)=>{
    url=target;
    request=JSON.parse(init.body);
    return {ok:true,json:async()=>({choices:[{message:{content:'{"features":[{"title":"Neu","description":"Einfacher"}]}'}}]})};
  };
  const result=await client.api.generate('/api/ai/dashboard-updates',{promptConfig:{prompt:'Commit-Nachrichten'},privateContext:'not to be sent'});
  assert.equal(url,'https://api.openai.com/v1/chat/completions');
  assert.equal(request.response_format.type,'json_object');
  assert.equal(request.messages[0].content,'Commit-Nachrichten');
  assert.equal(result.features[0].title,'Neu');
});

test('Claude dashboard requests send the supplied prompt only',async()=>{
  const client=makeClient('127.0.0.1',{providerModels:{claude:{primaryModel:'claude-test'}}});
  client.window.localStorage={getItem:()=> 'claude'};
  client.window.AuthManager={getCurrentUser:()=>({aiKeys:{claude:'test-key'}})};
  let url,request;
  client.sandbox.fetch=async(target,init)=>{
    url=target;request=JSON.parse(init.body);
    return {ok:true,json:async()=>({content:[{text:'{"topics":[]}'}]})};
  };
  await client.api.generate('/api/ai/dashboard-updates',{promptConfig:{prompt:'Freigegebener Text'},privateContext:'not to be sent'});
  assert.equal(url,'https://api.anthropic.com/v1/messages');
  assert.equal(request.messages[0].content,'Freigegebener Text');
});

test('Claude lists all pages with the employee key and rejects broken pagination',async()=>{
  const client=makeClient('127.0.0.1');
  client.window.localStorage={getItem:()=> 'claude'};
  client.window.AuthManager={getCurrentUser:()=>({aiKeys:{claude:'test-key'}})};
  const calls=[];
  client.sandbox.fetch=async(url,init)=>{
    calls.push({url,init});
    return {ok:true,json:async()=>calls.length===1
      ?{data:[{id:'claude-a'}],has_more:true,last_id:'claude-a'}
      :{data:[{id:'claude-b'}],has_more:false}};
  };
  const result=await client.api.health();
  assert.equal(result.body.models.map(model=>model.name).join(','),'claude-a,claude-b');
  assert.equal(calls[0].init.headers['x-api-key'],'test-key');
  assert.equal(calls[1].url,'https://api.anthropic.com/v1/models?after_id=claude-a');
  client.sandbox.fetch=async()=>({ok:true,json:async()=>({data:[{id:'claude-a'}],has_more:true,last_id:'claude-a'})});
  await assert.rejects(client.api.health(),/Seitennavigation/);
});

test('OpenAI model listing is real and errors never masquerade as available models',async()=>{
  const client=makeClient('127.0.0.1');
  client.window.localStorage={getItem:()=> 'openai'};
  client.window.AuthManager={getCurrentUser:()=>({aiKeys:{openai:'test-key'}})};
  let init;
  client.sandbox.fetch=async(_url,options)=>{init=options;return {ok:true,json:async()=>({data:[{id:'text-embedding-3-small'},{id:'gpt-5'}]})};};
  const result=await client.api.health();
  assert.equal(result.body.models.map(model=>model.name).join(','),'gpt-5,text-embedding-3-small');
  assert.equal(init.headers.Authorization,'Bearer test-key');
  client.sandbox.fetch=async()=>({ok:false,status:401,json:async()=>({error:{message:'Invalid API key'}})});
  await assert.rejects(client.api.health(),/Invalid API key/);
  client.window.AuthManager.getCurrentUser=()=>({aiKeys:{}});
  await assert.rejects(client.api.health(),/kein API-Schluessel/);
});

test('automatic cloud routing selects a discovered model instead of a previous Ollama model',async()=>{
  const client=makeClient('127.0.0.1');
  let provider='ollama',generated;
  client.window.localStorage={getItem:()=>provider};
  client.window.AuthManager={getCurrentUser:()=>({aiKeys:{openai:'test-key'}})};
  await client.api.health();
  provider='openai';
  client.sandbox.fetch=async(_url,init)=>{
    if(init.method==='GET')return {ok:true,json:async()=>({data:[{id:'gpt-5'}]})};
    generated=JSON.parse(init.body);
    return {ok:true,json:async()=>({choices:[{message:{content:'Antwort'}}]})};
  };
  await client.api.generate('/api/ai/meeting-to-concept',{});
  assert.equal(generated.model,'gpt-5');
});

for(const provider of ['claude','openai']){
  test(provider+': selected primary and fallback control cloud generation',async()=>{
    const config={routing:'fallback',providerModels:{ollama:{primaryModel:'local'},[provider]:{primaryModel:'missing',fallbackModel:provider==='claude'?'claude-opus-5-5':'gpt-5'}}};
    const client=makeClient('127.0.0.1',config),requests=[];
    client.window.localStorage={getItem:()=>provider};
    client.window.AuthManager={getCurrentUser:()=>({aiKeys:{[provider]:'test-key'}})};
    client.sandbox.fetch=async(_url,init)=>{
      const body=JSON.parse(init.body);requests.push(body);
      if(body.model==='missing')return {ok:false,status:404,json:async()=>({error:provider==='claude'?{type:'not_found_error',message:'model: missing'}:{code:'model_not_found',message:'model missing not found'}})};
      return {ok:true,json:async()=>provider==='claude'?{content:[{text:'Antwort'}]}:{choices:[{message:{content:'Antwort'}}]}};
    };
    const result=await client.api.generate('/api/ai/meeting-to-concept',{});
    assert.equal(requests.map(request=>request.model).join(','),'missing,'+config.providerModels[provider].fallbackModel);
    assert.equal(result.model,config.providerModels[provider].fallbackModel);
    assert.equal(requests[1].temperature,undefined);
    if(provider==='openai')assert.equal(requests[1].max_completion_tokens,3200);
    config.routing='fixed';requests.length=0;
    await assert.rejects(client.api.generate('/api/ai/meeting-to-concept',{}),/model/);
    assert.equal(requests.length,1);
  });
}

test('remote Ollama health errors and malformed model lists are explicit',async()=>{
  const client=makeClient('178.105.213.50');
  client.window.localStorage={getItem:()=> 'ollama-tailscale'};
  client.sandbox.fetch=async()=>({ok:true,json:async()=>({status:'error',error:'Ollama offline'})});
  await assert.rejects(client.api.health(),/Ollama offline/);
  client.sandbox.fetch=async()=>({ok:true,json:async()=>({status:'ok'})});
  await assert.rejects(client.api.health(),/Modellliste/);
});

test('remote dashboard checks and uses the browser device, never the server local instance',async()=>{
  const client=makeClient('dashboard.example');
  const requests=[];
  client.sandbox.fetch=async(url,init)=>{
    requests.push({url,init});
    if(url.endsWith('/api/tags'))return {ok:true,json:async()=>({models:[{name:'device-model'}]})};
    return {ok:true,json:async()=>({response:'Lokales Ergebnis'})};
  };
  const health=await client.api.health();
  assert.equal(health.body.models[0].name,'device-model');
  const result=await client.api.generate('/api/ai/meeting-to-concept',{});
  assert.equal(result.markdown,'Lokales Ergebnis');
  assert.deepEqual(requests.map(request=>request.url),['http://127.0.0.1:11434/api/tags','http://127.0.0.1:11434/api/tags','http://127.0.0.1:11434/api/generate']);
  requests.forEach(request=>{assert.equal(request.init.credentials,'omit');assert.equal(request.init.redirect,'error');});
  assert.equal(JSON.parse(requests[2].init.body).model,'device-model');
});

test('an insecure http dashboard explains that local Ollama needs HTTPS',async()=>{
  const client=makeClient('178.105.213.50');
  client.window.isSecureContext=false;
  client.window.location.host='178.105.213.50';
  client.window.location.pathname='/app.html';
  const urls=[];
  client.sandbox.fetch=async(url)=>{urls.push(url);throw new TypeError('Failed to fetch');};
  await assert.rejects(client.api.health(),/https:\/\/178\.105\.213\.50\/app\.html/);
  await assert.rejects(client.api.generate('/api/ai/meeting-to-concept',{model:'test'}),/HTTPS/);
  await assert.rejects(client.api.generate('/api/ai/dev-studio',{model:'test',devPrompt:'Test'}),/HTTPS/);
  await assert.rejects(client.api.privateLocalModels(),/HTTPS/);
  await assert.rejects(client.api.privateLocalGenerate('Test','text-a:latest'),/HTTPS/);
  assert.deepEqual(urls,[]);
});

test('insecure dashboard polling reports local HTTPS requirements without loopback requests',async()=>{
  const client=makeClient('178.105.213.50');
  client.window.isSecureContext=false;
  client.window.location.host='178.105.213.50';
  client.window.location.pathname='/';
  const urls=[];
  client.sandbox.fetch=async(url)=>{
    urls.push(url);
    return {ok:true,json:async()=>({instances:[{id:'tailscale',reachable:true}]})};
  };
  await client.api.refreshInstanceStatus();
  await client.api.refreshInstanceStatus();
  const local=client.api.instanceStatus().find(item=>item.selection==='ollama');
  assert.equal(local.reachable,false);
  assert.match(local.error,/HTTPS/);
  assert.equal(client.api.instanceStatus().find(item=>item.selection==='ollama-tailscale').reachable,true);
  assert.deepEqual(urls,[
    'http://178.105.213.50/api/ai/instances',
    'http://178.105.213.50/api/ai/instances'
  ]);
});

test('secure localhost HTTP and public HTTPS contexts still reach local Ollama',async()=>{
  for(const hostname of ['localhost','178.105.213.50']){
    const client=makeClient(hostname);
    client.window.isSecureContext=true;
    if(hostname!=='localhost')client.window.location.origin='https://'+hostname;
    assert.equal((await client.api.health()).body.status,'ok');
  }
});

test('automatic local routing picks a model installed on each device when the shared choice is unavailable',async()=>{
  for(const name of ['mac-model','windows-model']){
    const client=makeClient('dashboard.example',{routing:'auto',primaryModel:'other-device-model'});
    client.models.splice(0,client.models.length,{name});
    await client.api.generate('/api/ai/meeting-to-concept',{});
    assert.equal(client.calls[0].body.model,name);
  }
});

test('remote dashboard streams development work from the browser device',async()=>{
  const client=makeClient('dashboard.example');
  const stream=stagedStream(JSON.stringify({response:'Fertig',done:true})+'\n','');
  stream.release();
  const urls=[];
  client.sandbox.fetch=async(url,init)=>{
    urls.push(url);
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    return {ok:true,body:stream.body};
  };
  const result=await client.api.generate('/api/ai/dev-studio',{model:'device-model',devPrompt:'Test'});
  assert.equal(result.text,'Fertig');
  assert.deepEqual(urls,['http://127.0.0.1:11434/api/generate']);
});

test('local status is published even while the server status request is pending',async()=>{
  const client=makeClient('dashboard.example');
  let release;
  const server=new Promise(resolve=>{release=resolve;});
  client.sandbox.fetch=async(url)=>{
    if(url.endsWith('/api/ai/instances'))return server;
    return {ok:true,json:async()=>({models:[]})};
  };
  const pending=client.api.refreshInstanceStatus();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(client.api.instanceStatus().find(item=>item.selection==='ollama').reachable,true);
  release({ok:true,json:async()=>({instances:[]})});
  await pending;
});

test('local offline and server status failure are reported independently without proxy fallback',async()=>{
  const client=makeClient('dashboard.example');
  const urls=[];
  client.sandbox.fetch=async(url)=>{
    urls.push(url);
    if(url.endsWith('/api/ai/instances'))return {ok:true,json:async()=>({instances:[
      {id:'local',reachable:true},{id:'tailscale',reachable:true,busy:false},{id:'tailscale-2',reachable:false}]})};
    throw new TypeError('Failed to fetch');
  };
  await client.api.refreshInstanceStatus();
  let local=client.api.instanceStatus().find(item=>item.selection==='ollama');
  assert.equal(local.reachable,false);
  assert.match(local.error,/OLLAMA_ORIGINS/);
  assert.match(client.api.providerSelectHtml('x'),/Ollama \(lokal\) – offline/);
  await assert.rejects(client.api.health(),/Endgeraet/);
  assert(!urls.some(url=>url.endsWith('/api/ai/health')));

  client.sandbox.fetch=async(url)=>{
    if(url.endsWith('/api/ai/instances'))throw new Error('Server offline');
    return {ok:true,json:async()=>({models:url.endsWith('/api/ps')?[{name:'device-model'}]:[]})};
  };
  await client.api.refreshInstanceStatus();
  local=client.api.instanceStatus().find(item=>item.selection==='ollama');
  assert.equal(local.reachable,true);
  assert.deepEqual(Array.from(local.loadedModels),['device-model']);
  const tailscale=client.api.instanceStatus().find(item=>item.selection==='ollama-tailscale');
  assert.equal(tailscale.reachable,false);
  assert.match(tailscale.error,/Server offline/);
});

test('private analysis forces local model resolution without remote fallback',async()=>{
  const client=makeClient('178.105.213.50');
  const calls=[];
  client.sandbox.fetch=async(url,init)=>{
    calls.push({url,init});
    if(url.endsWith('/api/tags'))return {ok:true,json:async()=>({models:[{name:'text-a:latest'},{name:'example:cloud'},{name:'remote:latest',remote_host:'https://remote.invalid'}]})};
    return {ok:true,json:async()=>({response:'{"topics":[]}',done_reason:'stop'})};
  };
  const models=await client.api.privateLocalModels();
  assert.equal(models.join(','),'text-a:latest');
  await client.api.privateLocalGenerate('private source','text-a:latest');
  assert.equal(calls[1].url,'http://127.0.0.1:11434/api/generate');
  assert.equal(calls[1].init.redirect,'error');
  const request=JSON.parse(calls[1].init.body);
  assert.equal(request.model,'text-a:latest:local');
  assert.equal(request.truncate,false);
  assert.equal(request.options.num_ctx,262144);
  await assert.rejects(client.api.privateLocalGenerate('private source','example:cloud'),/Cloud-Modelle/);
  assert.equal(calls.length,2);
});

test('private analysis rejects truncated output and never retries on a remote server',async()=>{
  const client=makeClient('178.105.213.50');
  const urls=[];
  client.sandbox.fetch=async(url)=>{
    urls.push(url);
    return {ok:true,json:async()=>({response:'{"topics":[]}',done_reason:'length'})};
  };
  await assert.rejects(client.api.privateLocalGenerate('private source','text-a:latest'),/abgeschnitten/);
  assert.equal(urls.join(','),'http://127.0.0.1:11434/api/generate');
});

test('project knowledge disables reasoning, preserves the selected model, and rejects truncated answers',async()=>{
  const client=makeClient('127.0.0.1',{routing:'fixed',primaryModel:'text-b'});
  client.sandbox.fetch=async(url,init)=>{
    const request=JSON.parse(init.body);
    assert.equal(request.model,'text-a');
    assert.equal(request.prompt,'Abschnitt');
    assert.equal(request.think,false);
    return {ok:true,json:async()=>({response:'Unvollstaendig',done_reason:'length'})};
  };
  await assert.rejects(client.api.generate('/api/ai/project-knowledge',{model:'text-a',knowledgePrompt:'Abschnitt'}),/abgeschnitten/);
});

test('remote Ollama project knowledge sends the requested section to the backend',async()=>{
  const client=makeClient('178.105.213.50',{routing:'fixed',primaryModel:'text-b'});
  client.window.localStorage={getItem:()=> 'ollama-tailscale'};
  let url,request;
  client.sandbox.fetch=async(target,init)=>{
    url=target;request=JSON.parse(init.body);
    return {ok:true,json:async()=>({markdown:'# Wissen',model:'text-a'})};
  };
  const result=await client.api.generate('/api/ai/project-knowledge',{
    model:'text-a',analysisOnly:true,knowledgePrompt:'Abschnitt'
  });
  assert.equal(url,'http://178.105.213.50/api/ai/project-knowledge');
  assert.equal(request.model,'text-a');
  assert.equal(request.knowledgePrompt,'Abschnitt');
  assert.equal(request.analysisOnly,true);
  assert.equal(result.markdown,'# Wissen');
});

test('cloud project knowledge rejects truncated output',async()=>{
  const client=makeClient('127.0.0.1',{providerModels:{openai:{primaryModel:'gpt-4o-mini'}}});
  client.window.localStorage={getItem:()=> 'openai'};
  client.window.AuthManager={getCurrentUser:()=>({aiKeys:{openai:'test-key'}})};
  client.sandbox.fetch=async()=>({ok:true,json:async()=>({choices:[{finish_reason:'length',message:{content:'unvollstaendig'}}]})});
  await assert.rejects(client.api.generate('/api/ai/project-knowledge',{knowledgePrompt:'Abschnitt'}),{code:'AI_OUTPUT_TRUNCATED'});
});

for(const hostname of ['127.0.0.1','178.105.213.50']){
  test(hostname+': scoped knowledge budget overrides a low global budget',async()=>{
    const client=makeClient(hostname,{maxTokens:200,temperature:0.9});
    let request;
    client.sandbox.fetch=async(url,init)=>{
      request=JSON.parse(init.body);
      return {ok:true,json:async()=>({response:'Wissen'})};
    };
    await client.api.generate('/api/ai/project-knowledge',{model:'test',knowledgePrompt:'Abschnitt',
      promptConfig:{maxTokens:4096,temperature:0.2,contextTokens:262144}});
    assert.equal(request.options.num_predict,4096);
    assert.equal(request.options.num_ctx,262144);
    assert.equal(request.options.temperature,0.2);
  });
}

test('remote knowledge retains structured context limit errors',async()=>{
  const client=makeClient('178.105.213.50');
  client.window.localStorage={getItem:()=> 'ollama-tailscale'};
  client.sandbox.fetch=async()=>({ok:false,status:400,json:async()=>({error:'Kontextlimit',code:'AI_CONTEXT_LIMIT'})});
  await assert.rejects(client.api.generate('/api/ai/project-knowledge',{model:'test',knowledgePrompt:'Abschnitt'}),{code:'AI_CONTEXT_LIMIT'});
});

test('aborted local knowledge requests do not retry other Ollama endpoints',async()=>{
  const client=makeClient('127.0.0.1');
  let calls=0;
  client.sandbox.fetch=async()=>{calls++;throw Object.assign(new Error('Abbruch'),{name:'AbortError'});};
  await assert.rejects(client.api.generate('/api/ai/project-knowledge',{model:'test',knowledgePrompt:'Abschnitt'}),{name:'AbortError'});
  assert.equal(calls,1);
});

for(const provider of ['claude','openai']){
  test(provider+': project knowledge uses the selected provider and returns markdown',async()=>{
    const client=makeClient('127.0.0.1');
    client.window.AIConfModule={getConfiguration:()=>({maxTokens:200,providerModels:{[provider]:{primaryModel:'test-model'}}})};
    client.window.localStorage={getItem:()=>provider};
    client.window.AuthManager={getCurrentUser:()=>({aiKeys:{[provider]:'test-key'}})};
    let url,request;
    client.sandbox.fetch=async(target,init)=>{
      url=target; request=JSON.parse(init.body);
      return {ok:true,json:async()=>provider==='claude'
        ?{stop_reason:'end_turn',content:[{text:'# Wissen'}]}
        :{choices:[{finish_reason:'stop',message:{content:'# Wissen'}}]}};
    };
    const result=await client.api.generate('/api/ai/project-knowledge',{knowledgePrompt:'Abschnitt',promptConfig:{maxTokens:4096}});
    assert.match(url,provider==='claude'?/anthropic\.com/:/openai\.com/);
    assert.equal(request.messages[0].content,'Abschnitt');
    assert.equal(request[provider==='claude'?'max_tokens':'max_completion_tokens'],4096);
    assert.equal(result.markdown,'# Wissen');
    assert(result.bytes>0);
  });
}
test('a temperature supplied by the caller is not replaced by the global temperature',async()=>{
  const client=makeClient('127.0.0.1',{routing:'fixed',primaryModel:'text-a',temperature:0.9});
  client.sandbox.fetch=async(url,init)=>{
    client.calls.push(JSON.parse(init.body));
    return {ok:true,json:async()=>({response:'{"taskSuggestions":[]}'})};
  };
  await client.api.generate('/api/ai/meeting-task-draft',{draftInput:'x',promptConfig:{prompt:'p',temperature:0.1}});
  await client.api.generate('/api/ai/meeting-task-draft',{draftInput:'x',promptConfig:{prompt:'p'}});
  assert.equal(client.calls[0].options.temperature,0.1);
  assert.equal(client.calls[1].options.temperature,0.9);
});
test('the Tailscale Ollama selection is proxied through the server even from localhost',async()=>{
  const client=makeClient('127.0.0.1',{primaryModel:'local-model',providerModels:{'ollama-tailscale':{primaryModel:'ts-model'}}});
  client.window.localStorage={getItem:()=>'ollama-tailscale'};
  const requests=[];
  client.sandbox.fetch=async(url,init)=>{
    requests.push({url,headers:init.headers,body:init.body&&JSON.parse(init.body)});
    return {ok:true,json:async()=>init.method==='GET'?{status:'ok',models:[{name:'ts-model'}]}:{markdown:'# Konzept',model:'ts-model'}};
  };
  assert.equal(client.api.getProvider(),'ollama');
  assert.deepEqual(Array.from((await client.api.health()).body.models,model=>model.name),['ts-model']);
  const result=await client.api.generate('/api/ai/meeting-to-concept',{notes:'x'},{provider:'ollama'});
  assert.equal(result.markdown,'# Konzept');
  assert.deepEqual(requests.map(item=>item.url),['http://127.0.0.1/api/ai/health','http://127.0.0.1/api/ai/meeting-to-concept']);
  requests.forEach(item=>assert.equal(item.headers['X-Ollama-Instance'],'tailscale'));
  assert.equal(requests[1].body.model,'ts-model');
});
test('the second Tailscale instance is routed separately and the select shows instance occupancy',async()=>{
  const client=makeClient('127.0.0.1',{providerModels:{'ollama-tailscale-2':{primaryModel:'ts2-model'}}});
  client.window.localStorage={getItem:()=>'ollama-tailscale-2'};
  const requests=[];
  client.sandbox.fetch=async(url,init)=>{
    requests.push({url,headers:init.headers||{},body:init.body&&JSON.parse(init.body)});
    if(url.endsWith('/api/ai/instances'))return {ok:true,json:async()=>({instances:[
      {id:'tailscale',reachable:true,busy:true,activeRequests:2},
      {id:'tailscale-2',reachable:true,busy:false,activeRequests:0},
      {id:'local',reachable:false,busy:false,activeRequests:0}]})};
    if(url.endsWith('/api/tags')||url.endsWith('/api/ps'))return {ok:true,json:async()=>({models:[]})};
    return {ok:true,json:async()=>({markdown:'# Plan',model:'ts2-model'})};
  };
  await client.api.generate('/api/ai/concept-to-plan',{notes:'x'});
  assert.equal(requests[0].headers['X-Ollama-Instance'],'tailscale-2');
  assert.equal(requests[0].body.model,'ts2-model');
  await client.api.refreshInstanceStatus();
  const html=client.api.providerSelectHtml('x');
  assert.match(html,/Ollama \(Tailscale 100\.68\.192\.31\) – belegt \(2 aktiv\)/);
  assert.match(html,/value="ollama-tailscale-2" selected>Ollama \(Tailscale 100\.95\.253\.36\) – frei/);
  assert.match(html,/>Ollama \(lokal\) – erreichbar</);
  assert.match(html,/data-ollama-setup[^>]* hidden>/);
  client.window.localStorage={getItem:()=>'ollama'};
  assert.doesNotMatch(client.api.providerSelectHtml('y'),/data-ollama-setup[^>]* hidden>/);
});

test('dev-studio path streams raw prompts with the dev budget locally and via the server proxy',async()=>{
  for(const hostname of ['127.0.0.1','dashboard.example']){
    const client=makeClient(hostname,{routing:'fixed',primaryModel:'text-a',providerModels:{'ollama-tailscale':{primaryModel:'text-a'}}});
    if(hostname==='dashboard.example')client.window.localStorage={getItem:()=> 'ollama-tailscale'};
    const requests=[];
    const line=hostname==='127.0.0.1'?JSON.stringify({response:'<think>x</think>DATEI: a.js',done:true})+'\n':
      JSON.stringify({type:'delta',text:'DATEI: a.js'})+'\n'+JSON.stringify({type:'done',model:'text-a'})+'\n';
    const stream=stagedStream(line,'');
    stream.release();
    client.sandbox.fetch=async(url,init)=>{requests.push({url,body:JSON.parse(init.body)});return {ok:true,body:stream.body};};
    const progress=[];
    const result=await client.api.generate('/api/ai/dev-studio',{devPrompt:'Baue X',maxTokens:9000,contextTokens:65536},{onProgress:text=>progress.push(text)});
    assert.equal(result.text,'DATEI: a.js');
    assert.equal(progress.at(-1),'DATEI: a.js');
    if(hostname==='127.0.0.1'){
      assert.equal(requests[0].url,'http://127.0.0.1:11434/api/generate');
      assert.equal(requests[0].body.prompt,'Baue X');
      assert.equal(requests[0].body.options.num_ctx,65536);
      assert.equal(requests[0].body.options.num_predict,9000);
    }else{
      assert.equal(requests[0].url,'http://dashboard.example/api/ai/dev-generate');
      assert.equal(requests[0].body.devPrompt,'Baue X');
    }
  }
});
