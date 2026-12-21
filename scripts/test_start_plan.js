const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
require('../modules/start-plan.js');
const plan=globalThis.StartPlanLogic;

function plannerUiHarness(generateSchedule){
  const project={id:'p',title:'Projekt',status:'planning',executionPlanDraft:{queuedTasks:[{id:'a',title:'A',effortHours:4,assigneeId:'one',schedule:{mode:'none'}}],queuedEvents:[],milestoneDraft:{items:[]}}};
  const listeners={},elements={};
  function element(){return {innerHTML:'',textContent:'',value:'',classList:{toggle(){}},setAttribute(){},querySelector(){return null;}};}
  const dialog={className:'',setAttribute(){},showModal(){},close(){},remove(){},
    addEventListener(name,handler){listeners[name]=handler;},
    querySelector(selector){return elements[selector]||(elements[selector]=element());}};
  const document={querySelector:()=>null,createElement:()=>dialog,body:{appendChild(){}}};
  const window={StartPlanLogic:plan,DataLayer:{getProjectById:()=>project,getEmployees:()=>[{id:'one'}],getTasks:()=>[],getCalendarEvents:()=>[]}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/start-plan-ui.js'),'utf8'),{window,document,console,Date,Promise});
  window.StartPlanUI.open('p',{generateSchedule});
  const button={dataset:{action:'ai-schedule'},disabled:false};
  return {click:()=>listeners.click({target:{closest:()=>button}}),button,elements};
}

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

test('moving a multi-day draft event preserves its duration',()=>{
  const draft={queuedTasks:[],queuedEvents:[{id:'e',title:'Termin',date:'2026-03-02',endDate:'2026-03-04',allDay:true}],milestoneDraft:{items:[]}};
  const result=plan.shift(draft,'event:e','2026-03-03');
  assert.equal(result.draft.queuedEvents[0].date,'2026-03-03');
  assert.equal(result.draft.queuedEvents[0].endDate,'2026-03-05');
  assert.equal(result.draft.queuedEvents[0].allDay,true);
});

test('calendar projection includes only dated unstarted project drafts without mutating them',()=>{
  const project={id:'atlas',title:'Atlas',status:'planning',executionPlanDraft:{status:'queued',queuedTasks:[
    {id:'a',title:'Arbeit',assigneeId:'one',subtasks:[{assigneeId:'two'}],schedule:{rangeStart:'2026-03-02',rangeEnd:'2026-03-04'}},
    {id:'undated',title:'Offen',schedule:{mode:'none'}}
  ],queuedEvents:[{id:'e',title:'Abnahme',date:'2026-03-03',startTime:'10:00',endTime:'11:00'}],milestoneDraft:{items:[{id:'m',title:'Ziel',date:'2026-03-05'}]}}};
  const original=JSON.stringify(project);
  const result=plan.calendarItems([project,{...project,id:'active',status:'active'},{...project,id:'archived',status:'archived'},{...project,id:'started',startDate:'2026-03-01'}]);
  assert.equal(result.length,3);
  assert.deepEqual(result.map(item=>item.planKind),['task','event','milestone']);
  assert.deepEqual(result[0].attendeeIds,['one','two']);
  assert.equal(result[0].endDate,'2026-03-04');
  assert.equal(result[1].startTime,'10:00');
  assert.equal(plan.calendarItems([project],true).filter(item=>!item.date).length,1);
  assert.equal(JSON.stringify(project),original);
});

test('calendar conflicts detect cross-project workload, real absences and timed event overlap',()=>{
  const project=(id,title,task,event)=>({id,title,status:'planning',executionPlanDraft:{queuedTasks:task?[task]:[],queuedEvents:event?[event]:[],milestoneDraft:{items:[]}}});
  const projects=[
    project('a','Atlas',{id:'a',title:'Arbeit',assigneeId:'one',effortHours:6,schedule:{fixedAt:'2026-03-02'}},{id:'meeting',title:'Review',date:'2026-03-02',startTime:'10:00',endTime:'11:00',attendeeIds:['two']}),
    project('b','Beta',{id:'b',title:'Arbeit',assigneeId:'one',effortHours:4,schedule:{fixedAt:'2026-03-02'}})
  ];
  const events=[{id:'sick',type:'sick',date:'2026-03-02',attendeeIds:['one']},{id:'real',type:'meeting',date:'2026-03-02',startTime:'10:30',endTime:'11:30',attendeeIds:['two']}];
  const conflicts=plan.calendarConflicts(projects,events,[],'2026-03-01','2026-03-31',8);
  assert.ok(conflicts.some(item=>item.kind==='absence'&&item.items.length===2));
  assert.ok(conflicts.some(item=>item.kind==='capacity'&&item.items.length===2));
  assert.ok(conflicts.some(item=>item.kind==='overlap'&&item.items[0].planItemKey==='event:meeting'));
});

test('calendar conflicts mark missing times as uncertain and respect declined invitations',()=>{
  const projects=[{id:'a',status:'planning',executionPlanDraft:{queuedTasks:[],queuedEvents:[{id:'e',title:'Termin',date:'2026-03-02',attendeeIds:['one']}],milestoneDraft:{items:[]}}}];
  const event={id:'real',type:'meeting',date:'2026-03-02',startTime:'10:00',endTime:'11:00',attendeeIds:['one']};
  assert.equal(plan.calendarConflicts(projects,[event],[],'2026-03-01','2026-03-31',8)[0].kind,'uncertain');
  event.responses={one:{status:'declined'}};
  assert.equal(plan.calendarConflicts(projects,[event],[],'2026-03-01','2026-03-31',8).length,0);
});

test('calendar conflict details do not expose illness titles and flag weekend work',()=>{
  const project={id:'a',status:'planning',executionPlanDraft:{queuedTasks:[{id:'a',title:'Arbeit',assigneeId:'one',effortHours:4,schedule:{fixedAt:'2026-03-07'}}],queuedEvents:[{id:'e',title:'Review',date:'2026-03-07',startTime:'10:00',endTime:'11:00',attendeeIds:['two']}],milestoneDraft:{items:[]}}};
  const events=[{id:'sick',type:'sick',title:'Vertrauliche Angabe',allDay:true,date:'2026-03-07',attendeeIds:['two']}];
  const conflicts=plan.calendarConflicts([project],events,[],'2026-03-01','2026-03-31',8);
  assert.ok(conflicts.some(conflict=>/Wochenende/.test(conflict.detail)));
  assert.ok(conflicts.some(conflict=>/Abwesenheit/.test(conflict.detail)));
  assert.doesNotMatch(JSON.stringify(conflicts),/Vertrauliche Angabe/);
});

test('calendar proposals avoid absences and cross-project load while shifting dependent work',()=>{
  const projects=[
    {id:'a',status:'planning',executionPlanDraft:{queuedTasks:[{id:'one',title:'A',assigneeId:'one',effortHours:8,schedule:{fixedAt:'2026-03-02'}},{id:'next',title:'B',assigneeId:'two',effortHours:8,planDependencyId:'task:one',schedule:{fixedAt:'2026-03-03'}}],queuedEvents:[],milestoneDraft:{items:[]}}},
    {id:'b',status:'planning',executionPlanDraft:{queuedTasks:[{id:'other',title:'Anderes Projekt',assigneeId:'one',effortHours:8,schedule:{fixedAt:'2026-03-04'}}],queuedEvents:[],milestoneDraft:{items:[]}}}
  ];
  const events=[{type:'sick',date:'2026-03-03',attendeeIds:['one']}];
  const proposals=plan.calendarProposals(projects,events,[],'a','task:one',8);
  assert.equal(proposals[0].date,'2026-03-05');
  assert.equal(proposals[0].draft.queuedTasks[1].schedule.fixedAt,'2026-03-06');
  assert.equal(projects[0].executionPlanDraft.queuedTasks[0].schedule.fixedAt,'2026-03-02');
});

test('calendar proposals refuse incomplete timing, estimates and undated dependent work',()=>{
  const project={id:'a',status:'planning',executionPlanDraft:{queuedTasks:[{id:'one',assigneeId:'one',effortHours:8,schedule:{fixedAt:'2026-03-02'}},{id:'next',planDependencyId:'task:one',schedule:{mode:'none'}}],queuedEvents:[{id:'e',date:'2026-03-02',attendeeIds:['one']}],milestoneDraft:{items:[]}}};
  assert.equal(plan.calendarProposals([project],[],[],'a','task:one',8).length,0);
  assert.equal(plan.calendarProposals([project],[],[],'a','event:e',8).length,0);
});

test('calendar proposals do not hide missing participants or times on moved dependents',()=>{
  const project={id:'a',status:'planning',executionPlanDraft:{queuedTasks:[{id:'one',title:'A',assigneeId:'one',effortHours:8,schedule:{fixedAt:'2026-03-02'}}],queuedEvents:[{id:'e',title:'Abnahme',date:'2026-03-03',planDependencyId:'task:one',attendeeIds:[]}],milestoneDraft:{items:[]}}};
  assert.equal(plan.calendarProposals([project],[],[],'a','task:one',8).length,0);
  project.executionPlanDraft.queuedEvents[0].attendeeIds=['two'];
  assert.equal(plan.calendarProposals([project],[],[],'a','task:one',8).length,0);
  project.executionPlanDraft.queuedEvents[0].allDay=true;
  assert.ok(plan.calendarProposals([project],[],[],'a','task:one',8).length>0);
});

test('calendar proposals account for regular task capacity when moving a draft event',()=>{
  const project={id:'a',status:'planning',executionPlanDraft:{queuedTasks:[],queuedEvents:[{id:'e',title:'Review',date:'2026-03-02',startTime:'10:00',endTime:'11:00',attendeeIds:['one']}],milestoneDraft:{items:[]}}};
  const existing=[{id:'live',title:'Bestehende Aufgabe',status:'todo',assigneeId:'one',effortHours:8,schedule:{fixedAt:'2026-03-03'}}];
  const proposals=plan.calendarProposals([project],[],existing,'a','event:e',8);
  assert.equal(proposals[0].date,'2026-03-04');
  project.executionPlanDraft.queuedEvents[0].date='2026-03-03';
  assert.ok(plan.calendarConflicts([project],[],existing,'2026-03-01','2026-03-31',8).some(conflict=>conflict.kind==='capacity'&&conflict.items[0].planItemKey==='event:e'));
});

test('calendar proposals do not shift dependent work onto a weekend',()=>{
  const project={id:'a',status:'planning',executionPlanDraft:{queuedTasks:[
    {id:'one',assigneeId:'one',effortHours:8,schedule:{fixedAt:'2026-03-05'}},
    {id:'next',assigneeId:'two',effortHours:8,planDependencyId:'task:one',schedule:{fixedAt:'2026-03-06'}}
  ],queuedEvents:[],milestoneDraft:{items:[]}}};
  const proposals=plan.calendarProposals([project],[],[],'a','task:one',8);
  assert.equal(proposals[0].date,'2026-03-09');
  assert.equal(proposals[0].draft.queuedTasks[1].schedule.fixedAt,'2026-03-10');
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

test('resource insights account for parallel assignees, meetings and absences without changing the plan',()=>{
  const draft={queuedTasks:[
    {id:'a',assigneeIds:['one','two'],effortHours:16,schedule:{mode:'range',rangeStart:'2026-03-02',rangeEnd:'2026-03-03'}},
    {id:'b',assigneeId:'one',effortHours:8,schedule:{mode:'fixed',fixedAt:'2026-03-02'}},
    {id:'c',effortHours:2,schedule:{mode:'fixed',fixedAt:'2026-03-02'}}
  ],queuedEvents:[],milestoneDraft:{items:[]}};
  const events=[{type:'sick',date:'2026-03-03',attendeeIds:['two']},{type:'meeting',date:'2026-03-02',startTime:'09:00',endTime:'10:30',attendeeIds:['one']}];
  const result=plan.resourceInsights(draft,events,[],'2026-03-01','2026-03-31');
  assert.equal(result.resources.one.days['2026-03-02'].taskHours,12);
  assert.equal(result.resources.one.days['2026-03-02'].meetingHours,1.5);
  assert.equal(result.resources.two.days['2026-03-03'].absent,true);
  assert.deepEqual(result.unassigned,['task:c']);
  assert.equal(draft.queuedTasks[0].schedule.rangeStart,'2026-03-02');
});

test('resource insights clip long intervals while distributing effort over their full duration',()=>{
  const draft={queuedTasks:[{id:'a',assigneeId:'one',effortHours:100,schedule:{rangeStart:'2026-03-02',rangeEnd:'2026-04-03'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const result=plan.resourceInsights(draft,[{type:'sick',date:'2000-01-01',endDate:'2050-01-01',attendeeIds:['two']}],[],'2026-03-01','2026-03-31');
  assert.equal(result.resources.one.days['2026-03-02'].taskHours,4);
  assert.equal(result.resources.two.days['2026-03-02'].absent,true);
});

test('recorded time is not attributed to an individual when multiple people share a task',()=>{
  const tasks=[{assigneeId:'one',timeTracking:{minutesByDate:{'2026-03-02':90,'2026-04-02':30}}},{assigneeIds:['one','two'],timeTracking:{minutesByDate:{'2026-03-03':60}}},{timeTracking:{minutesByDate:{'2026-03-04':15}}}];
  assert.deepEqual(plan.recordedTime(tasks,'2026-03-01','2026-03-31','one'),{minutes:90,ambiguous:1});
  assert.deepEqual(plan.recordedTime(tasks,'2026-03-01','2026-03-31',''),{minutes:165,ambiguous:0});
  assert.deepEqual(plan.recordedTime(tasks,'2026-03-01','2026-03-31','__unassigned__'),{minutes:15,ambiguous:0});
});

test('calendar holiday events are absences only when marked as employee status',()=>{
  const draft={queuedTasks:[],queuedEvents:[],milestoneDraft:{items:[]}};
  const events=[{type:'holiday',employeeStatus:false,date:'2026-03-02',attendeeIds:['one']},{type:'holiday',employeeStatus:true,date:'2026-03-03',attendeeIds:['one']}];
  const result=plan.resourceInsights(draft,events,[],'2026-03-01','2026-03-31');
  assert.equal(result.resources.one.days['2026-03-02'].absent,false);
  assert.equal(result.resources.one.days['2026-03-02'].unknownEvents,1);
  assert.equal(result.resources.one.days['2026-03-03'].absent,true);
});

test('declined meetings do not block employee capacity',()=>{
  const draft={queuedTasks:[],queuedEvents:[],milestoneDraft:{items:[]}};
  const events=[{type:'meeting',date:'2026-03-02',attendeeIds:['one','two'],startTime:'09:00',endTime:'10:00',responses:{one:{status:'declined'},two:{status:'accepted'}}}];
  const result=plan.resourceInsights(draft,events,[],'2026-03-01','2026-03-31');
  assert.equal(result.resources.one,undefined);
  assert.equal(result.resources.two.days['2026-03-02'].meetingHours,1);
});

test('AI capacity context omits employee names, absence reasons and event titles',()=>{
  const draft={queuedTasks:[],queuedEvents:[],milestoneDraft:{items:[]}};
  const events=[{type:'sick',title:'Private Notiz',date:'2026-03-02',attendeeIds:['alice']}];
  const context=plan.aiCapacityContext(draft,events,[],[{id:'alice',name:'Alice'}],'2026-03-01',8);
  assert.equal(context.references.alice,'M1');
  assert.equal(context.members[0].days[0].freeHours,0);
  assert.doesNotMatch(JSON.stringify(context.members),/Alice|alice|Private Notiz|sick/);
});

test('AI scheduling receives capacity and releases the button after a synchronous failure',async()=>{
  let context;
  const ui=plannerUiHarness((_id,_draft,value)=>{context=value;throw new Error('Backend nicht erreichbar');});
  ui.click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(context.references.one,'M1');
  assert.equal(ui.button.disabled,false);
  assert.match(ui.elements['.start-plan-notice'].textContent,/Backend nicht erreichbar/);
});

test('parallel proposal separates independent work and avoids known sick days',()=>{
  const draft={queuedTasks:[
    {id:'a',title:'A',effortHours:8,schedule:{mode:'none'}},
    {id:'b',title:'B',effortHours:8,schedule:{mode:'none'}},
    {id:'c',title:'C',effortHours:8,planDependencyId:'task:a',schedule:{mode:'none'}}
  ],queuedEvents:[],milestoneDraft:{items:[]}};
  const events=[{type:'sick',date:'2026-03-03',attendeeIds:['one']}];
  const result=plan.parallelSchedule(draft,events,[],['one','two'],'2026-03-02',8);
  assert.equal(result.draft.queuedTasks[0].schedule.fixedAt,'2026-03-02');
  assert.equal(result.draft.queuedTasks[1].schedule.fixedAt,'2026-03-02');
  assert.notEqual(result.draft.queuedTasks[0].assigneeId,result.draft.queuedTasks[1].assigneeId);
  assert.equal(result.draft.queuedTasks[2].assigneeId,'two');
  assert.equal(result.draft.queuedTasks[2].schedule.fixedAt,'2026-03-03');
  assert.equal(draft.queuedTasks[0].schedule.mode,'none');
});

test('parallel proposal respects assignments, missing effort and unknown calendar time',()=>{
  const draft={queuedTasks:[{id:'a',effortHours:4,assigneeId:'one',schedule:{mode:'none'}},{id:'b',effortHours:0,schedule:{mode:'none'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const events=[{type:'meeting',date:'2026-03-02',attendeeIds:['one']}];
  const result=plan.parallelSchedule(draft,events,[],['one','two'],'2026-03-02',8);
  assert.equal(result.draft.queuedTasks[0].schedule.fixedAt,'2026-03-03');
  assert.equal(result.draft.queuedTasks[0].assigneeId,'one');
  assert.equal(result.skipped[0].id,'task:b');
});

test('parallel proposal does not silently promote a subtask assignee to the parent task',()=>{
  const draft={queuedTasks:[{id:'a',assigneeId:'one',effortHours:4,subtasks:[{title:'Teil',assigneeId:'two'}],schedule:{mode:'none'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const result=plan.parallelSchedule(draft,[],[],['one','two'],'2026-03-02',8);
  assert.equal(result.affected.length,0);
  assert.match(result.skipped[0].reason,/Teilaufgaben/);
  assert.equal(result.draft.queuedTasks[0].assigneeId,'one');
});

test('parallel proposal avoids active work without dates and scheduled work without effort',()=>{
  const draft={queuedTasks:[{id:'a',effortHours:4,schedule:{mode:'none'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const existing=[{id:'live',status:'in-progress',assigneeId:'one',schedule:{mode:'none'}},{id:'planned',status:'todo',assigneeId:'two',effortHours:0,schedule:{fixedAt:'2026-03-02'}}];
  const result=plan.parallelSchedule(draft,[],existing,['one','two'],'2026-03-02',8);
  assert.equal(result.draft.queuedTasks[0].assigneeId,'two');
  assert.equal(result.draft.queuedTasks[0].schedule.fixedAt,'2026-03-03');
});

test('undated active subtasks reserve individually assigned employees conservatively',()=>{
  const draft={queuedTasks:[{id:'a',effortHours:4,schedule:{mode:'none'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const existing=[{id:'live',status:'in-progress',subtasks:[{assigneeId:'one'}],schedule:{mode:'none'}}];
  const result=plan.parallelSchedule(draft,[],existing,['one','two'],'2026-03-02',8);
  assert.equal(result.draft.queuedTasks[0].assigneeId,'two');
});

test('resource warnings identify absence and overload for proposed dates',()=>{
  const draft={queuedTasks:[{id:'a',title:'A',effortHours:8,assigneeId:'one',schedule:{fixedAt:'2026-03-02'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const events=[{type:'sick',date:'2026-03-02',attendeeIds:['one']}];
  assert.match(plan.conflictsFor(draft,events,[],['task:a'],8)[0],/abwesend/);
  assert.match(plan.conflictsFor(draft,[{type:'meeting',date:'2026-03-02',startTime:'10:00',endTime:'11:00',attendeeIds:['one']}],[],['task:a'],8)[0],/Tageskapazitaet/);
});

test('resource warnings include absences of individually assigned subtask owners',()=>{
  const draft={queuedTasks:[{id:'a',title:'A',effortHours:8,assigneeId:'one',subtasks:[{title:'Teil',assigneeId:'two'}],schedule:{fixedAt:'2026-03-02'}}],queuedEvents:[],milestoneDraft:{items:[]}};
  const warnings=plan.conflictsFor(draft,[{type:'sick',date:'2026-03-02',attendeeIds:['two']}],[],['task:a'],8);
  assert.ok(warnings.some(warning=>/abwesend/.test(warning)));
});

test('single-owner dependencies reveal transitive bottlenecks without double-counting cycles',()=>{
  const draft={queuedTasks:[{id:'a',assigneeId:'one'},{id:'b',assigneeId:'two',planDependencyId:'task:a'},{id:'c',assigneeIds:['one','two'],planDependencyId:'task:b'}],queuedEvents:[],milestoneDraft:{items:[]}};
  assert.deepEqual(plan.dependencyRisks(draft),[{id:'task:a',assigneeId:'one',successors:2},{id:'task:b',assigneeId:'two',successors:1}]);
});

test('AI schedule suggestions only date unplanned tasks after their predecessors',()=>{
  const draft={queuedTasks:[
    {id:'a',schedule:{mode:'range',rangeStart:'2026-03-01',rangeEnd:'2026-03-05'}},
    {id:'b',planDependencyId:'task:a',schedule:{mode:'none'}},
    {id:'c',planDependencyId:'task:b',schedule:{mode:'none'}}
  ],queuedEvents:[],milestoneDraft:{items:[]}};
  const result=plan.scheduleSuggestions(draft,[{id:'task:a',date:'2026-04-01'},{id:'task:b',date:'2026-03-04'},{id:'task:c',date:'2026-03-06'}]);
  assert.equal(result.affected.length,0);
  const accepted=plan.scheduleSuggestions(draft,[{id:'task:b',date:'2026-03-06'},{id:'task:c',date:'2026-03-09'}]);
  assert.deepEqual(accepted.affected,['task:b','task:c']);
  assert.equal(accepted.draft.queuedTasks[1].schedule.fixedAt,'2026-03-06');
  assert.equal(draft.queuedTasks[1].schedule.mode,'none');
  assert.equal(plan.scheduleSuggestions(draft,[{id:'task:b',date:'2026-03-05'}]).affected.length,0);
  assert.equal(plan.scheduleSuggestions(draft,[{id:'task:b',date:'2026-03-07'}]).affected.length,0);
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