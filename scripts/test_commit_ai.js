const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

function harness(){
  const listeners={};
  let init,globalStops=0,removed=false;
  const overlay={remove(){removed=true;}};
  const window={AuthManager:{getCurrentUser:()=>null},addEventListener:(name,fn)=>{listeners[name]=fn;},
    LocalOllama:{stopAll(){globalStops++;}}};
  const document={readyState:'loading',addEventListener:(_name,fn)=>{init=fn;},
    querySelector:()=>null,
    getElementById:id=>id==='commit-ai-modal'?overlay:null};
  const source=fs.readFileSync(path.join(__dirname,'../modules/commit-ai.js'),'utf8').replace(
    'window.CommitAiAssistant={open:openDialog,refresh:updateToolbarButton};',
    'window.CommitAiAssistant={stopRun:stopRun,state:function(){return state;}};');
  vm.runInNewContext(source,{window,document,console,AbortController});
  init();
  return {api:window.CommitAiAssistant,listeners,globalStops:()=>globalStops,removed:()=>removed};
}

test('stopping commit AI leaves unrelated AI operations running',()=>{
  const h=harness(),own=new AbortController(),other=new AbortController();
  Object.assign(h.api.state(),{running:true,controller:own});
  h.api.stopRun();
  assert.equal(own.signal.aborted,true);
  assert.equal(other.signal.aborted,false);
  assert.equal(h.globalStops(),0);
});

test('switching accounts discards commit drafts and aborts their operation',()=>{
  const h=harness(),controller=new AbortController();
  Object.assign(h.api.state(),{controller,projectId:'old-project',groups:[{title:'Old draft'}]});
  h.listeners.authChanged();
  assert.equal(controller.signal.aborted,true);
  assert.equal(h.api.state().projectId,'');
  assert.equal(h.api.state().groups,null);
  assert.equal(h.removed(),true);
});
