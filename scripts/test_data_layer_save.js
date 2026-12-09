const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function makeDataLayer(server) {
  const storage = new Map();
  const window = {
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),
      removeItem:key=>storage.delete(key),clear:()=>storage.clear(),key:index=>Array.from(storage.keys())[index]??null,get length(){return storage.size;}},
    location:{hostname:'dashboard.example',origin:'https://dashboard.example'},
    dispatchEvent(){},addEventListener(){},alert(){}
  };
  let source = fs.readFileSync(path.join(__dirname,'../data.js'),'utf8');
  source = source.replace('window.DataLayer.ready = runStartupHydration();','window.DataLayer.ready = Promise.resolve();');
  source = source.replace(/runStartupHydration\(\)\.finally\(function \(\) \{\s*startRemoteSyncLoop\(\);\s*startRemoteKvStream\(\);\s*\}\);/, '');
  const fetch = (url,options={})=>server(url,options);
  vm.runInNewContext(source,{window,console,URL,Promise,fetch,setTimeout,clearTimeout,AbortController,CustomEvent:class{}});
  return window.DataLayer;
}

function response(status,body){
  return Promise.resolve({ok:status>=200&&status<300,status,headers:{get:()=>''},json:()=>Promise.resolve(body)});
}

function kvServer(failPosts){
  const state={stored:null,posts:[],failPosts};
  state.handler=(url,options)=>{
    if(options.method==='POST'){
      const body=JSON.parse(options.body);
      state.posts.push(body.value);
      if(state.failPosts>0){state.failPosts-=1;return response(500,{});}
      state.stored=body.value;
      return response(200,{ok:true});
    }
    return response(200,{key:'pd_projects',exists:state.stored!==null,value:state.stored});
  };
  return state;
}

test('confirmProjectSave sendet einen unbestätigten Projektstand erneut und meldet jeden Schritt',async()=>{
  // Each attempt tries both KV endpoints (relative path and origin URL); the first two attempts fail completely.
  const server=kvServer(4);
  const data=makeDataLayer(server.handler);
  data.createProject({id:'p1',title:'Projekt'});
  const messages=[];
  const result=await data.confirmProjectSave({onProgress:message=>messages.push(message),retryDelayMs:0});
  assert.equal(result.ok,true);
  assert.equal(server.stored,server.posts.at(-1));
  assert.equal(server.posts.length,5);
  assert.match(messages.join('\n'),/Keine Bestätigung \(HTTP 500[^]*Erneuter Versuch 2 von 3[^]*Versuch 3 von 3/);
});

test('confirmProjectSave erkennt einen Stand, den der Server trotz fehlender Bestätigung gespeichert hat',async()=>{
  const server=kvServer(0);
  const original=server.handler;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST'){original(url,options);return response(502,{});}
    return original(url,options);
  });
  data.createProject({id:'p1',title:'Projekt'});
  const messages=[];
  const result=await data.confirmProjectSave({onProgress:message=>messages.push(message),retryDelayMs:0});
  assert.equal(result.ok,true);
  assert.equal(server.posts.length,2);
  assert.match(messages.at(-1),/bereits gespeichert/);
});

test('confirmProjectSave gibt nach allen Versuchen den Grund zurück',async()=>{
  const server=kvServer(99);
  const data=makeDataLayer(server.handler);
  data.createProject({id:'p1',title:'Projekt'});
  const result=await data.confirmProjectSave({retryDelayMs:0});
  assert.equal(result.ok,false);
  assert.match(result.error,/HTTP 500/);
  assert.equal(server.posts.length,6);
});

test('schnell aufeinanderfolgende Projektänderungen werden nacheinander und mit dem neuesten Stand übertragen',async()=>{
  const server=kvServer(0);
  let inFlight=0,maxInFlight=0;
  const data=makeDataLayer((url,options)=>{
    if(options.method!=='POST')return server.handler(url,options);
    inFlight+=1;maxInFlight=Math.max(maxInFlight,inFlight);
    return new Promise(resolve=>setTimeout(resolve,5)).then(()=>{inFlight-=1;return server.handler(url,options);});
  });
  data.createProject({id:'p1',title:'A'});
  for(const title of ['B','C','D']){
    const project=data.getProjectById('p1');
    project.title=title;
    data.updateProject(project);
  }
  assert.equal((await data.confirmProjectSave()).ok,true);
  assert.equal(maxInFlight,1);
  assert.equal(server.posts.length,2);
  assert.equal(JSON.parse(server.stored)[0].title,'D');
});

test('zusammengeführter Serverstand wird übernommen und als Basis der nächsten Änderung verwendet',async()=>{
  const posts=[];
  let merged;
  const data=makeDataLayer((url,options)=>{
    if(options.method!=='POST')return response(200,{});
    const body=JSON.parse(options.body);
    posts.push(body);
    if(posts.length===1){
      merged=JSON.stringify([...JSON.parse(body.value),{id:'p2',title:'Anderes Gerät'}]);
      return response(200,{ok:true,value:merged});
    }
    return response(200,{ok:true,value:body.value});
  });
  data.createProject({id:'p1',title:'Lokal'});
  assert.equal((await data.confirmProjectSave()).ok,true);
  assert.equal(data.getProjectById('p2').title,'Anderes Gerät');
  data.updateProject({...data.getProjectById('p1'),title:'Erneut'});
  assert.equal((await data.confirmProjectSave()).ok,true);
  assert.equal(posts[1].baseValue,merged);
  assert.equal(data.getStorageStatus().unsavedKeys.length,0);
});

test('Konflikte werden nicht erneut gesendet oder als gespeichert bestätigt',async()=>{
  let posts=0;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST'){posts++;return response(409,{error:'Speicherkonflikt'});}
    return response(200,{key:'pd_projects',exists:false,value:null});
  });
  data.createProject({id:'p1',title:'Lokal'});
  const result=await data.confirmProjectSave({retryDelayMs:0});
  assert.equal(result.ok,false);
  assert.match(result.error,/Speicherkonflikt/);
  assert.equal(posts,1);
  assert.deepEqual(Array.from(data.getStorageStatus().conflicts),['pd_projects']);
  assert.equal(data.getProjectById('p1').title,'Lokal');
});

test('ein vor dem Speichern gestarteter Snapshot überschreibt den neuen Stand nicht und setzt keinen ETag',async()=>{
  let releaseSnapshot;
  const headers=[];
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST')return response(200,{ok:true,value:JSON.parse(options.body).value});
    headers.push(options.headers);
    if(headers.length===1)return new Promise(resolve=>{releaseSnapshot=resolve;});
    return response(200,{});
  });
  const refresh=data.refreshFromRemote();
  data.createProject({id:'p1',title:'Neu'});
  assert.equal((await data.confirmProjectSave()).ok,true);
  releaseSnapshot({ok:true,status:200,headers:{get:()=>'"old"'},json:()=>Promise.resolve({})});
  await refresh;
  assert.equal(data.getProjectById('p1').title,'Neu');
  await data.refreshFromRemote();
  assert.equal(headers[1]['If-None-Match'],undefined);
});
