const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
require('../modules/start-plan.js');
const plan=globalThis.StartPlanLogic;

test('moving an item shifts transitive dependencies and preserves ranges',()=>{
  const draft={queuedTasks:[
    {id:'a',sequenceIndex:1,schedule:{mode:'range',rangeStart:'2026-03-28',rangeEnd:'2026-03-30'}},
    {id:'b',sequenceIndex:2,chainWithPrevious:true,schedule:{mode:'deadline',deadline:'2026-04-02'}},
    {id:'c',planDependencyId:'event:e',schedule:{mode:'fixed',fixedAt:'2026-04-05'}}
  ],queuedEvents:[{id:'e',date:'2026-04-04',planDependencyId:'task:b'}],milestoneDraft:{items:[]}};
  const result=plan.shift(draft,'task:a','2026-03-30');
  assert.equal(result.draft.queuedTasks[0].schedule.rangeEnd,'2026-04-01');
  assert.equal(result.draft.queuedTasks[1].schedule.deadline,'2026-04-04');
  assert.equal(result.draft.queuedEvents[0].date,'2026-04-06');
  assert.equal(result.draft.queuedTasks[2].schedule.fixedAt,'2026-04-07');
  assert.equal(draft.queuedTasks[0].schedule.rangeStart,'2026-03-28');
  assert.equal(result.affected.length,4);
});

test('cycles are rejected without mutating the draft',()=>{
  const draft={queuedTasks:[{id:'a',planDependencyId:'task:b',schedule:{fixedAt:'2026-01-01'}},{id:'b',planDependencyId:'task:a',schedule:{fixedAt:'2026-01-02'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  assert.throws(()=>plan.shift(draft,'task:a','2026-01-03'),/Zirkulaere/);
  assert.equal(draft.queuedTasks[0].schedule.fixedAt,'2026-01-01');
});

test('undated successors are reported and not given invented dates',()=>{
  const draft={queuedTasks:[{id:'a',schedule:{fixedAt:'20220201'}},{id:'b',planDependencyId:'task:a',schedule:{mode:'none'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const initial=plan.shift(draft,'task:a','2026-02-01');
  assert.equal(initial.draft.queuedTasks[0].schedule.fixedAt,'2026-02-01');
  const moved=plan.shift(initial.draft,'task:a','2026-02-02');
  assert.deepEqual(moved.undated,['task:b']);
  assert.equal(moved.draft.queuedTasks[1].schedule.mode,'none');
  assert.throws(()=>plan.shift(draft,'task:a','2026-02-30'),/gueltiges/);
});

test('validation rejects missing and circular predecessors',()=>{
  const draft={queuedTasks:[{id:'a',planDependencyId:'task:missing'}],queuedEvents:[],milestoneDraft:{items:[]}};
  assert.throws(()=>plan.validate(draft),/nicht mehr vorhanden/);
  draft.queuedTasks[0].planDependencyId='task:a';
  assert.throws(()=>plan.validate(draft),/Zirkulaere/);
});

test('AI schedule suggestions only date unplanned tasks after their predecessors',()=>{
  const draft={queuedTasks:[
    {id:'a',schedule:{mode:'range',rangeStart:'2026-03-01',rangeEnd:'2026-03-05'}},
    {id:'b',planDependencyId:'task:a',schedule:{mode:'none'}},
    {id:'c',planDependencyId:'task:b',schedule:{mode:'none'}}
  ],queuedEvents:[],milestoneDraft:{items:[]}};
  const result=plan.scheduleSuggestions(draft,[{id:'task:a',date:'2026-04-01'},{id:'task:b',date:'2026-03-04'},{id:'task:c',date:'2026-03-06'}]);
  assert.equal(result.affected.length,0);
  const accepted=plan.scheduleSuggestions(draft,[{id:'task:b',date:'2026-03-06'},{id:'task:c',date:'2026-03-07'}]);
  assert.deepEqual(accepted.affected,['task:b','task:c']);
  assert.equal(accepted.draft.queuedTasks[1].schedule.fixedAt,'2026-03-06');
  assert.equal(draft.queuedTasks[1].schedule.mode,'none');
  draft.queuedTasks[2].schedule={mode:'fixed',fixedAt:'2026-03-07'};
  assert.equal(plan.scheduleSuggestions(draft,[{id:'task:b',date:'2026-03-08'}]).affected.length,0);
});

test('project start transfers planned task dependencies even when the predecessor is created later',()=>{
  const project={id:'p',status:'planning',executionPlanDraft:{queuedTasks:[
    {id:'a',title:'A',sequenceIndex:1,planDependencyId:'task:b',schedule:{mode:'none'}},
    {id:'b',title:'B',sequenceIndex:2,schedule:{mode:'none'}}
  ],queuedEvents:[],milestoneDraft:{items:[]}}};
  const tasks=[];
  const window={location:{origin:'http://localhost'},StartPlanLogic:plan,DataLayer:{
    getProjectById:()=>project,createTask:task=>{const created={...task,id:'created-'+tasks.length};tasks.push(created);return created;},
    updateTask:()=>true,updateProject:()=>true
  }};
  const source=fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{start:applyProjectStart},');
  vm.runInNewContext(source,{window,console,URL,Date,document:{readyState:'loading',addEventListener(){}}});
  window.ProjectsModule._test.start('p',[]);
  assert.deepEqual(Array.from(tasks[0].dependencyTaskIds),['created-1']);
  assert.equal(project.status,'active');
});