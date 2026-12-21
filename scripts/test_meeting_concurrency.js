const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

function harness(){
  const pending={},storage=new Map(),messages=[];
  const window={location:{origin:'http://localhost'},DataLayer:{getProjectById:id=>({id})},
    QuickTaskModule:{showToast:message=>messages.push(message)},
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/meeting.js'),'utf8').replace(
    'window[NAMESPACE]={',
    'window[NAMESPACE]={_test:{load:loadStateForProject,state:state,prompt:openPromptAdapter,setFetch:function(fn){fetchEntriesFromServer=fn;}},');
  vm.runInNewContext(source,{window,console,document:{readyState:'loading',addEventListener(){},getElementById:()=>null}});
  const api=window.MeetingModule._test;
  api.setFetch(id=>new Promise(resolve=>{pending[id]=resolve;}));
  return {api,window,pending,storage,messages};
}

test('late meeting notes cannot be written into another project',async()=>{
  const h=harness();
  h.api.load('first');
  h.api.load('second');
  h.pending.first([{id:'first-note',text:'From first'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.api.state.projectId,'second');
  assert.equal(h.api.state.entries.length,0);
  h.pending.second([{id:'second-note',text:'From second'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.api.state.entries[0].id,'second-note');
});

test('a late notes response does not overwrite edits made while loading',async()=>{
  const h=harness();
  h.api.load('first');
  h.api.state.entries.push({id:'local-note',text:'New note'});
  h.pending.first([{id:'old-note',text:'Old note'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.api.state.entries[0].id,'local-note');
});

test('a running meeting AI action prevents switching its project',()=>{
  const h=harness();
  h.api.load('first');
  h.api.state.busy=true;
  h.api.load('second');
  assert.equal(h.api.state.projectId,'first');
  assert.equal(h.pending.second,undefined);
  assert.equal(h.messages.length,1);
});

test('a project change invalidates pending prompt preparation',async()=>{
  const h=harness();
  h.api.load('first');
  let release,opened=false;
  h.window.KIWorkflow={listAvailableModels:()=>new Promise(resolve=>{release=resolve;})};
  h.window.PromptConfig={open:()=>{opened=true;}};
  const pending=h.api.prompt('concept','Concept','creative');
  h.api.load('second');
  release([]);
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(opened,false);
});

test('meeting analysis accepts saved notes and targets the selected project',()=>{
  const elements={
    'meeting-note-input':{value:''},
    'meeting-task-draft-input':{value:''},
    'meeting-draft-project-select':{value:'other'},
    'meeting-task-draft-subtasks':{},
    'meeting-task-draft-multi':{},
    'meeting-task-draft-schedule-mode':{},
    'meeting-task-draft-collapsible':{}
  };
  const window={location:{origin:'http://localhost'},DataLayer:{getProjectById:id=>({id})}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/meeting.js'),'utf8')
    .replace('  runTaskDraft();\n}\n\nfunction applyTaskDraft()', '  window.analysisStarted=true;\n}\n\nfunction applyTaskDraft()')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{analyze:analyzeNoteInput,state:state},');
  vm.runInNewContext(source,{window,console,document:{readyState:'loading',addEventListener(){},getElementById:id=>elements[id]||null}});
  const api=window.MeetingModule._test;
  api.state.projectId='selected';
  api.state.entries=[{text:'Gespeicherter Stichpunkt'}];
  api.analyze();
  assert.equal(window.analysisStarted,true);
  assert.equal(elements['meeting-draft-project-select'].value,'selected');
  assert.equal(elements['meeting-task-draft-input'].value,'Gespeicherter Stichpunkt');
});

test('empty AI draft does not invent an appointment and is persisted',async()=>{
  const storage=new Map();
  const elements={'meeting-task-draft-input':{value:'Entscheidung dokumentieren'}};
  const project={id:'selected'};
  const window={location:{origin:'http://localhost'},
    localStorage:{getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value)},
    DataLayer:{getProjectById:()=>project,updateProject:()=>{}},
    KIWorkflow:{runTaskDraft:async()=>({draft:{summaryMarkdown:'Keine Termine erkannt',task:{},events:[]}})}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/meeting.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{run:runTaskDraft,state:state},');
  vm.runInNewContext(source,{window,console,setInterval,clearInterval,setTimeout,clearTimeout,
    document:{readyState:'loading',addEventListener(){},getElementById:id=>elements[id]||null}});
  const api=window.MeetingModule._test;
  api.state.projectId='selected';
  api.state.draftProjectId='selected';
  api.run();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(api.state.taskDraft.event.date,'');
  assert.equal(api.state.taskDraft.event.create,false);
  assert.equal(api.state.taskDraft.task.titleDe,'');
  assert.ok(storage.has('meeting_workflow_selected'));
});

test('meeting draft transfers selected employees to planned subtasks',()=>{
  const project={id:'project',title:'Projekt'};
  const elements={
    'meeting-draft-title-de':{value:'Hauptaufgabe'},
    'meeting-draft-subtasks-de':{value:'Erste Teilaufgabe'},
    'meeting-draft-assignee-mode':{value:'per-task'},
    'meeting-draft-assignee-main':{value:'main'},
    'meeting-draft-assignee-subtasks':{value:'bulk'},
    'meeting-draft-sugg-use-0':{checked:true},
    'meeting-draft-sugg-title-de-0':{value:'Vorgeschlagene Teilaufgabe'},
    'meeting-draft-sugg-assignee-0':{value:'individual'}
  };
  const window={location:{origin:'http://localhost'},
    DataLayer:{getProjectById:()=>project,updateProject:()=>true,getLabels:()=>[],getEmployees:()=>[{id:'main'},{id:'bulk'},{id:'individual'}]},
    QuickTaskModule:{showToast:()=>{}}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/meeting.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{state:state,bulk:applyTaskDraftBulk,suggested:applySuggestedTasks},');
  vm.runInNewContext(source,{window,console,document:{readyState:'loading',addEventListener(){},getElementById:id=>elements[id]||null}});
  const api=window.MeetingModule._test;
  api.state.projectId='project';
  api.state.taskDraft={task:{},events:[],taskSuggestions:[{}]};
  api.bulk();
  api.suggested();
  assert.equal(project.executionPlanDraft.queuedTasks[0].assigneeId,'main');
  assert.equal(project.executionPlanDraft.queuedTasks[0].subtasks[0].assigneeId,'bulk');
  assert.equal(project.executionPlanDraft.queuedTasks[1].subtasks[0].assigneeId,'individual');
});
