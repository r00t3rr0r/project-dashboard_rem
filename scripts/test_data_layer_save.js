const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {webcrypto,createHash} = require('node:crypto');
const {TextEncoder} = require('node:util');

function makeDataLayer(server) {
  const storage = new Map();
  const alerts=[];
  const window = {
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),
      removeItem:key=>storage.delete(key),clear:()=>storage.clear(),key:index=>Array.from(storage.keys())[index]??null,get length(){return storage.size;}},
    location:{hostname:'dashboard.example',origin:'https://dashboard.example'},
    dispatchEvent(){},addEventListener(){},alert:message=>alerts.push(message),crypto:webcrypto
  };
  let source = fs.readFileSync(path.join(__dirname,'../data.js'),'utf8');
  source = source.replace('window.DataLayer.ready = runStartupHydration();','window.DataLayer.ready = Promise.resolve();');
  source = source.replace(/runStartupHydration\(\)\.finally\(function \(\) \{\s*startRemoteSyncLoop\(\);\s*startRemoteKvStream\(\);\s*\}\);/, '');
  const fetch = (url,options={})=>server(url,options);
  vm.runInNewContext(source,{window,console,URL,Promise,fetch,setTimeout,clearTimeout,AbortController,TextEncoder,CustomEvent:class{}});
  window.DataLayer.testAlerts=alerts;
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

test('Startvorlage behält Vorgänger und Terminteilnehmer bei der Projektnormalisierung',async()=>{
  const server=kvServer(0);
  const data=makeDataLayer(server.handler);
  data.createProject({id:'p1',title:'Projekt',executionPlanDraft:{
    queuedTasks:[{id:'a',title:'Aufgabe',planDependencyId:'milestone:m'}],
    queuedEvents:[{id:'e',title:'Termin',planDependencyId:'task:a',attendeeIds:['person']}],
    milestoneDraft:{items:[{id:'m',title:'Meilenstein',planDependencyId:'event:e'}]}
  }});
  const draft=data.getProjectById('p1').executionPlanDraft;
  assert.equal(draft.queuedTasks[0].planDependencyId,'milestone:m');
  assert.equal(draft.queuedEvents[0].planDependencyId,'task:a');
  assert.deepEqual(Array.from(draft.queuedEvents[0].attendeeIds),['person']);
  assert.equal(draft.milestoneDraft.items[0].planDependencyId,'event:e');
  assert.equal((await data.confirmProjectSave()).ok,true);
  const saved=JSON.parse(server.stored)[0].executionPlanDraft;
  assert.equal(saved.queuedTasks[0].planDependencyId,'milestone:m');
  assert.equal(saved.queuedEvents[0].planDependencyId,'task:a');
  assert.equal(saved.milestoneDraft.items[0].planDependencyId,'event:e');
});

test('Projektstart übernimmt Startvorlagen-Abhängigkeiten in den echten DataLayer',()=>{
  const server=kvServer(0);
  const data=makeDataLayer(server.handler);
  data.createProject({id:'p1',title:'Projekt',status:'planning',executionPlanDraft:{
    queuedTasks:[{id:'a',title:'A',sequenceIndex:1,planDependencyId:'task:b'},{id:'b',title:'B',sequenceIndex:2}],
    queuedEvents:[],milestoneDraft:{items:[]}
  }});
  require('../modules/start-plan.js');
  const window={location:{origin:'http://localhost'},DataLayer:data,StartPlanLogic:globalThis.StartPlanLogic};
  const source=fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{start:applyProjectStart},');
  vm.runInNewContext(source,{window,console,URL,Date,document:{readyState:'loading',addEventListener(){}}});
  window.ProjectsModule._test.start('p1',[]);
  const taskA=data.getTasks().find(task=>task.title==='A');
  const taskB=data.getTasks().find(task=>task.title==='B');
  assert.ok(taskA.dependencyTaskIds.includes(taskB.id));
});

test('Projektstart erhält Teilaufgaben-Mitarbeiter und Aufgabenfelder',()=>{
  const server=kvServer(0);
  const data=makeDataLayer(server.handler);
  data.createLabel({id:'label1',name:'Backend'});
  data.createProject({id:'p1',title:'Projekt',status:'planning',executionPlanDraft:{
    queuedTasks:[{id:'a',title:'Aufgabe',assigneeId:'main',assigneeIds:['main','second'],urgency:'critical',priority:'high',effortHours:4,labels:['Backend','label1','unbekannt'],
      schedule:{mode:'deadline',deadline:'2026-04-04',fixedAt:'',rangeStart:'',rangeEnd:''},
      notes:[{id:'note1',text:'Hinweis',createdAt:'2026-01-01T10:00:00Z'}],
      subtasks:[{id:'sub1',title:'Prüfen',assigneeId:'subuser',completed:true,completedAt:'2026-01-02T10:00:00Z',custom:'erhalten'}]}],
    queuedEvents:[],milestoneDraft:{items:[]}
  }});
  require('../modules/start-plan.js');
  const window={location:{origin:'http://localhost'},DataLayer:data,StartPlanLogic:globalThis.StartPlanLogic};
  const source=fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{start:applyProjectStart},');
  vm.runInNewContext(source,{window,console,URL,Date,document:{readyState:'loading',addEventListener(){}}});
  window.ProjectsModule._test.start('p1',[]);
  const task=data.getTasks().find(item=>item.title==='Aufgabe');
  assert.equal(task.assigneeId,'main');
  assert.deepEqual(Array.from(task.assigneeIds),['main','second']);
  assert.equal(task.urgency,'critical');
  assert.equal(task.priority,'high');
  assert.equal(task.effortHours,4);
  assert.deepEqual(Array.from(task.labels),['label1','unbekannt']);
  assert.equal(task.schedule.mode,'deadline');
  assert.equal(task.schedule.deadline,'2026-04-04');
  assert.equal(task.notes[0].text,'Hinweis');
  assert.equal(task.notes[0].id,'note1');
  assert.equal(task.subtasks[0].assigneeId,'subuser');
  assert.equal(task.subtasks[0].id,'sub1');
  assert.equal(task.subtasks[0].completed,true);
  assert.equal(task.subtasks[0].completedAt,'2026-01-02T10:00:00Z');
  assert.equal(task.subtasks[0].custom,'erhalten');
});

test('Parallelplanung bleibt bis zum Projektstart mit Mitarbeiter und Termin erhalten',()=>{
  const server=kvServer(0);
  const data=makeDataLayer(server.handler);
  data.createProject({id:'p1',title:'Projekt',status:'planning',executionPlanDraft:{
    queuedTasks:[{id:'a',title:'A',effortHours:8},{id:'b',title:'B',effortHours:8}],
    queuedEvents:[],milestoneDraft:{items:[]}
  }});
  require('../modules/start-plan.js');
  const project=data.getProjectById('p1');
  const proposal=globalThis.StartPlanLogic.parallelSchedule(project.executionPlanDraft,[],[],['one','two'],'2026-03-02',8);
  project.executionPlanDraft=proposal.draft;
  data.updateProject(project);
  const window={location:{origin:'http://localhost'},DataLayer:data,StartPlanLogic:globalThis.StartPlanLogic};
  const source=fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{start:applyProjectStart},');
  vm.runInNewContext(source,{window,console,URL,Date,document:{readyState:'loading',addEventListener(){}}});
  window.ProjectsModule._test.start('p1',[]);
  const tasks=data.getTasks().filter(task=>task.title==='A'||task.title==='B');
  assert.equal(tasks.length,2);
  assert.deepEqual(Array.from(tasks,task=>task.schedule.fixedAt),['2026-03-02','2026-03-02']);
  assert.notEqual(tasks[0].assigneeId,tasks[1].assigneeId);
});

test('Projektstart übernimmt Teilnehmer und Zeiträume von Terminen und Meilensteinen',()=>{
  const server=kvServer(0);
  const data=makeDataLayer(server.handler);
  data.createProject({id:'p1',title:'Projekt',status:'planning',executionPlanDraft:{
    queuedTasks:[],queuedEvents:[{id:'event',title:'Workshop',date:'2026-03-02',endDate:'2026-03-03',allDay:true,attendeeIds:['one']}],
    milestoneDraft:{items:[{id:'milestone',title:'Abnahme',date:'2026-03-04',endDate:'2026-03-05',allDay:true,attendeeIds:['two']}]}
  }});
  require('../modules/start-plan.js');
  const window={location:{origin:'http://localhost'},DataLayer:data,StartPlanLogic:globalThis.StartPlanLogic};
  const source=fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{start:applyProjectStart},');
  vm.runInNewContext(source,{window,console,URL,Date,document:{readyState:'loading',addEventListener(){}}});
  const milestones=data.getProjectById('p1').executionPlanDraft.milestoneDraft.items;
  window.ProjectsModule._test.start('p1',milestones);
  const workshop=data.getCalendarEvents().find(event=>event.title==='Workshop');
  const milestone=data.getCalendarEvents().find(event=>event.title==='Meilenstein: Abnahme');
  assert.equal(workshop.endDate,'2026-03-03');
  assert.equal(workshop.allDay,true);
  assert.deepEqual(Array.from(workshop.attendeeIds),['one']);
  assert.equal(milestone.endDate,'2026-03-05');
  assert.equal(milestone.allDay,true);
  assert.deepEqual(Array.from(milestone.attendeeIds),['two']);
});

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

test('große Projektänderungen übertragen nur die Differenz und bestätigen den vollständigen Stand',async()=>{
  let stored=null;
  const posts=[];
  const data=makeDataLayer((url,options)=>{
    const body=JSON.parse(options.body);
    posts.push(body);
    if(body.patch){
      assert.equal(body.patch.baseHash,createHash('sha256').update(stored).digest('hex'));
      stored=stored.slice(0,body.patch.prefix)+body.patch.text+stored.slice(stored.length-body.patch.suffix);
    }else stored=body.value;
    return Promise.resolve({ok:true,status:200,headers:{get:name=>name==='X-PD-KV-Patch'?'1':''},
      json:()=>Promise.resolve(body.patch?{ok:true,key:body.key}:{ok:true,value:stored})});
  });
  const original='😀'+'a'.repeat(10*1024*1024)+'😀ende';
  data.setStoredValue('pd_projects',original);
  assert.equal((await data.confirmProjectSave()).ok,true);
  const changed=original.replace('😀','😁');
  data.setStoredValue('pd_projects',changed);
  assert.equal((await data.confirmProjectSave()).ok,true);
  assert.equal(stored,changed);
  assert.ok(JSON.stringify(posts[1]).length < 500);
  assert.equal(data.getStorageStatus().unsavedKeys.length,0);
});

test('geänderter Serverstand löst bei einer Differenz die vollständige Zusammenführung aus',async()=>{
  let stored=null;
  const posts=[];
  const data=makeDataLayer((url,options)=>{
    const body=JSON.parse(options.body);
    posts.push(body);
    const headers={get:name=>name==='X-PD-KV-Patch'?'1':''};
    if(body.patch)return Promise.resolve({ok:false,status:409,headers,json:()=>Promise.resolve({code:'base_mismatch'})});
    stored=body.value;
    return Promise.resolve({ok:true,status:200,headers,json:()=>Promise.resolve({ok:true,value:stored})});
  });
  const original='x'.repeat(300000);
  data.setStoredValue('pd_projects',original);
  assert.equal((await data.confirmProjectSave()).ok,true);
  data.setStoredValue('pd_projects',original+'!');
  assert.equal((await data.confirmProjectSave()).ok,true);
  assert.ok(posts[1].patch);
  assert.equal(posts[2].baseValue,original);
  assert.equal(stored,original+'!');
});

test('eine ungültige Differenzantwort wird nicht als Speicherung bestätigt',async()=>{
  let stored=null;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='GET')return response(200,{key:'pd_projects',exists:true,value:stored});
    const body=JSON.parse(options.body);
    if(!body.patch)stored=body.value;
    return Promise.resolve({ok:true,status:200,headers:{get:name=>name==='X-PD-KV-Patch'?'1':''},
      json:()=>Promise.resolve(body.patch?{}:{ok:true,value:stored})});
  });
  const original='x'.repeat(300000);
  data.setStoredValue('pd_projects',original);
  assert.equal((await data.confirmProjectSave()).ok,true);
  data.setStoredValue('pd_projects',original+'!');
  const result=await data.confirmProjectSave({attempts:1});
  assert.equal(result.ok,false);
  assert.match(result.error,/Ungueltige Speicherbestaetigung/);
  assert.deepEqual(Array.from(data.getStorageStatus().unsavedKeys),['pd_projects']);
});

test('HTTP 413 wird sofort als Ablehnung statt als wiederholter Verbindungsfehler gemeldet',async()=>{
  let calls=0;
  const data=makeDataLayer(()=>{calls++;return response(413,{});});
  data.createProject({id:'p1'});
  const result=await data.confirmProjectSave({retryDelayMs:0});
  assert.equal(result.ok,false);
  assert.match(result.error,/HTTP 413/);
  assert.equal(calls,1);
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
  assert.deepEqual(Array.from(data.testAlerts),[]);
});

test('fachlich abgewiesene Schreibvorgänge werden nicht als Synchronisationskonflikt markiert',async()=>{
  let posts=0;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST'){posts++;return response(409,{error:'Commit bereits importiert',conflict:false});}
    return response(200,{key:'pd_projects',exists:false,value:null});
  });
  data.createProject({id:'p1',title:'Projekt'});
  const result=await data.confirmProjectSave({retryDelayMs:0,attempts:1});
  assert.equal(result.ok,false);
  assert.equal(posts,1);
  assert.deepEqual(Array.from(data.getStorageStatus().conflicts),[]);
  assert.deepEqual(Array.from(data.getStorageStatus().unsavedKeys),['pd_projects']);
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

test('Server-Merges bleiben bei weiteren Änderungen während eines laufenden Schreibens erhalten',async()=>{
  let releaseFirst;
  const posts=[];
  const data=makeDataLayer((url,options)=>{
    const body=JSON.parse(options.body);
    posts.push(body);
    if(posts.length===1)return new Promise(resolve=>{releaseFirst=()=>resolve({
      ok:true,status:200,headers:{get:()=>''},
      json:()=>Promise.resolve({value:JSON.stringify([...JSON.parse(body.value),{id:'p2',title:'Anderes Gerät'}])})
    });});
    const saved=JSON.stringify([...JSON.parse(body.value),{id:'p2',title:'Anderes Gerät'}]);
    return response(200,{value:saved});
  });
  data.createProject({id:'p1',title:'A'});
  data.updateProject({...data.getProjectById('p1'),title:'B'});
  releaseFirst();
  assert.equal((await data.confirmProjectSave()).ok,true);
  assert.equal(posts[1].baseValue,posts[0].value);
  assert.equal(data.getProjectById('p1').title,'B');
  assert.equal(data.getProjectById('p2').title,'Anderes Gerät');
});

test('eine Speicherbestätigung wartet auch auf zwischenzeitlich hinzugekommene Änderungen',async()=>{
  const releases=[];
  const data=makeDataLayer((url,options)=>new Promise(resolve=>{
    const body=JSON.parse(options.body);
    releases.push(()=>resolve({ok:true,status:200,headers:{get:()=>''},json:()=>Promise.resolve({value:body.value})}));
  }));
  data.createProject({id:'p1',title:'A'});
  let confirmed=false;
  const confirmation=data.confirmProjectSave().then(result=>{confirmed=true;return result;});
  data.updateProject({...data.getProjectById('p1'),title:'B'});
  releases[0]();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(confirmed,false);
  releases[1]();
  assert.equal((await confirmation).ok,true);
  assert.equal(data.getStorageStatus().unsavedKeys.length,0);
});

test('ein Konflikt stoppt auch bereits vorgemerkte Folgeschreibvorgänge',async()=>{
  let release;
  let posts=0;
  const data=makeDataLayer((url,options)=>{
    posts++;
    return new Promise(resolve=>{release=()=>resolve({
      ok:false,status:409,headers:{get:()=>''},json:()=>Promise.resolve({error:'Speicherkonflikt'})
    });});
  });
  data.createProject({id:'p1',title:'A'});
  data.updateProject({...data.getProjectById('p1'),title:'B'});
  const confirmation=data.confirmProjectSave({retryDelayMs:0});
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(posts,1);
  assert.equal((await confirmation).ok,false);
  assert.equal(data.getProjectById('p1').title,'B');
});

test('manuelle Synchronisierung wiederholt fehlgeschlagene Schlüssel und lädt den Serverstand',async()=>{
  const stored={};
  let fail=true;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST'){
      const body=JSON.parse(options.body);
      if(fail)return response(503,{});
      stored[body.key]=body.value;
      return response(200,{value:body.value});
    }
    if(url.includes('?key=')){
      const key=new URL(url,'https://dashboard.example').searchParams.get('key');
      return response(200,{key,exists:key in stored,value:stored[key]});
    }
    return response(200,stored);
  });
  data.setStoredValue('pd_example','local');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(Array.from(data.getStorageStatus().unsavedKeys),['pd_example']);
  fail=false;
  assert.equal((await data.synchronizeStorage()).ok,true);
  assert.equal(stored.pd_example,'local');
  assert.equal(data.getStorageStatus().unsavedKeys.length,0);
});

test('manuelle Synchronisierung erhält Konflikte und meldet sie statt erneut zu schreiben',async()=>{
  let posts=0;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST'){posts++;return response(409,{error:'Speicherkonflikt'});}
    return response(200,{});
  });
  data.setStoredValue('pd_example','local');
  await new Promise(resolve=>setImmediate(resolve));
  const result=await data.synchronizeStorage();
  assert.equal(result.ok,false);
  assert.match(result.error,/Speicherkonflikt/);
  assert.equal(posts,1);
  assert.equal(data.getStoredValue('pd_example'),'local');
});

test('eine Änderung während der Serverprüfung bleibt bis zu ihrer eigenen Speicherbestätigung offen',async()=>{
  let posts=0, releaseCheck, releaseWrite;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST'){
      posts++;
      if(posts<=2)return response(503,{});
      const body=JSON.parse(options.body);
      return new Promise(resolve=>{releaseWrite=()=>resolve({
        ok:true,status:200,headers:{get:()=>''},json:()=>Promise.resolve({value:body.value})
      });});
    }
    return new Promise(resolve=>{releaseCheck=value=>resolve({
      ok:true,status:200,headers:{get:()=>''},json:()=>Promise.resolve({key:'pd_projects',exists:true,value})
    });});
  });
  data.createProject({id:'p1',title:'A'});
  let confirmed=false;
  const confirmation=data.confirmProjectSave({retryDelayMs:0}).then(result=>{confirmed=true;return result;});
  await new Promise(resolve=>setImmediate(resolve));
  data.updateProject({...data.getProjectById('p1'),title:'B'});
  releaseCheck(JSON.stringify(data.getProjects()));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(confirmed,false);
  assert.deepEqual(Array.from(data.getStorageStatus().unsavedKeys),['pd_projects']);
  releaseWrite();
  assert.equal((await confirmation).ok,true);
});

test('gültige Serversitzung lädt das Benutzerprofil auch während anderer Speichervorgänge',async()=>{
  const employee={id:'alice',name:'Alice',auth:{login:{enabled:true,passwordHash:'hash'}}};
  const values=new Map();
  const storage={
    getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),
    removeItem:key=>values.delete(key),clear:()=>values.clear(),
    key:index=>Array.from(values.keys())[index]??null,get length(){return values.size;}
  };
  let releaseSnapshot, releaseWrite;
  const window={localStorage:storage,sessionStorage:storage,navigator:{userAgent:'test'},
    location:{hostname:'dashboard.example',origin:'https://dashboard.example'},
    dispatchEvent(){},addEventListener(){},setInterval(){},setTimeout,clearTimeout};
  const fetch=(url,options={})=>{
    if(options.method==='POST')return new Promise(resolve=>{releaseWrite=()=>resolve({
      ok:true,status:200,headers:{get:()=>''},json:()=>Promise.resolve({})
    });});
    if(url.includes('?key=pd_employees'))return response(200,{
      key:'pd_employees',exists:true,value:JSON.stringify([employee])
    });
    if(!releaseSnapshot)return new Promise(resolve=>{releaseSnapshot=()=>resolve({
      ok:true,status:200,headers:{get:()=>''},json:()=>Promise.resolve({pd_employees:JSON.stringify([employee])})
    });});
    return response(200,{pd_employees:JSON.stringify([employee])});
  };
  let dataSource=fs.readFileSync(path.join(__dirname,'../data.js'),'utf8');
  dataSource=dataSource.replace(/runStartupHydration\(\)\.finally\(function \(\) \{\s*startRemoteSyncLoop\(\);\s*startRemoteKvStream\(\);\s*\}\);/, '');
  const document={readyState:'loading',addEventListener(){}};
  const context={window,document,console,URL,Promise,fetch,setTimeout,clearTimeout,AbortController,CustomEvent:class{}};
  vm.runInNewContext(dataSource,context);
  const authSource=fs.readFileSync(path.join(__dirname,'../modules/auth.js'),'utf8').replace(
    'window.AuthManager = {',
    'touchDashboardPresence=function(){}; window.restoreServerSessionForTest=restoreServerSession; window.AuthManager = {'
  );
  vm.runInNewContext(authSource,context);
  await new Promise(resolve=>setImmediate(resolve));
  window.DataLayer.setStoredValue('pd_theme','dark');
  releaseSnapshot();
  await window.DataLayer.ready;
  try {
    await window.restoreServerSessionForTest({employeeId:'alice',remember:true});
    assert.equal(window.AuthManager.getCurrentUser()?.id,'alice');
  } finally {
    releaseWrite();
  }
});

test('gezielter Profilabruf überschreibt keine zwischenzeitlichen lokalen Mitarbeiteränderungen',async()=>{
  let releaseRead, releaseWrite;
  const data=makeDataLayer((url,options)=>{
    if(options.method==='POST')return new Promise(resolve=>{releaseWrite=()=>resolve({
      ok:true,status:200,headers:{get:()=>''},json:()=>Promise.resolve({})
    });});
    return new Promise(resolve=>{releaseRead=()=>resolve({
      ok:true,status:200,headers:{get:()=>''},
      json:()=>Promise.resolve({key:'pd_employees',exists:true,value:'[{"id":"old"}]'})
    });});
  });
  const read=data.refreshEmployeesFromRemote();
  data.setStoredValue('pd_employees','[{"id":"new"}]');
  releaseRead();
  assert.equal(await read,false);
  assert.equal(data.getStoredValue('pd_employees'),'[{"id":"new"}]');
  releaseWrite();
});
