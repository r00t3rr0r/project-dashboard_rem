const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {test}=require('node:test');

function harness(){
  const pending=[],messages=[],tasks=[];
  const window={
    location:{origin:'http://localhost'},
    AuthManager:{getCurrentUser:()=>({id:'first'})},
    QuickTaskModule:{showToast:message=>messages.push(message)},
    LocalOllama:{request:(_path,_method,_payload,options)=>new Promise(resolve=>pending.push({resolve,options}))},
    DataLayer:{getTasks:()=>[],getCalendarEvents:()=>[],getReleases:()=>[],
      createTask:task=>{tasks.push(task);return task;},waitForTaskAndCalendarSave:async()=>true}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/ki-workflow.js'),'utf8'),
    {window,console,AbortController});
  return {api:window.KIWorkflow,window,pending,messages,tasks,project:{id:'p1'}};
}

test('an earlier request finishing does not clear a newer request cancellation controller',async()=>{
  const h=harness();
  h.api.beginRequest();
  const first=h.api.runTaskDraft(h.project,[],'first');
  h.api.beginRequest();
  const second=h.api.runTaskDraft(h.project,[],'second');
  h.pending[0].resolve({body:{}});
  await first;
  h.api.cancelActiveRequest();
  assert.equal(h.pending[1].options.signal.aborted,true);
  h.pending[1].resolve({body:{}});
  await assert.rejects(second,{name:'AbortError'});
});

test('task import waits for server acknowledgement and reports persistence failure',async()=>{
  const h=harness();
  let confirm;
  h.window.DataLayer.waitForTaskAndCalendarSave=()=>new Promise(resolve=>{confirm=resolve;});
  const operation=h.api.runTasks(h.project,[],'','');
  h.pending[0].resolve({body:{tasks:[{title:'New task'}]}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.tasks.length,1);
  assert.equal(h.messages.length,0);
  confirm(false);
  await assert.rejects(operation,/nicht auf dem Server bestätigt/);
  assert.equal(h.messages.length,0);
});

test('a late AI result cannot import tasks after switching accounts',async()=>{
  const h=harness();
  const operation=h.api.runTasks(h.project,[],'','');
  h.window.AuthManager.getCurrentUser=()=>({id:'second'});
  h.pending[0].resolve({body:{tasks:[{title:'Old account result'}]}});
  await assert.rejects(operation,{name:'AbortError'});
  assert.equal(h.tasks.length,0);
});

test('draft-only task generation does not import tasks',async()=>{
  const h=harness();
  const operation=h.api.runTasks(h.project,[],'','',{}, {draftOnly:true});
  h.pending[0].resolve({body:{tasks:[{title:'Proposed task'}]}});
  const result=await operation;
  assert.equal(result.tasks[0].title,'Proposed task');
  assert.equal(h.tasks.length,0);
});
