const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness(events, tasks) {
  function element() {
    let html='';
    return {
      children:[],dataset:{},style:{setProperty(){}},textContent:'',handlers:{},
      classList:{add(){},remove(){},toggle(){}},
      get innerHTML(){return html;},
      set innerHTML(value){html=value;this.children=[];},
      appendChild(child){this.children.push(child);},
      addEventListener(name,fn){this.handlers[name]=fn;},
      setAttribute(){},removeAttribute(){},insertAdjacentHTML(){},click(){}
    };
  }
  const grid=element(),list=element(),legend=element(),downloads=[];
  const document={
    addEventListener(){},createElement:element,createElementNS:element,body:{appendChild(){},removeChild(){}},
    getElementById:id=>id==='calendar-grid'?grid:id==='calendar-events-list'?list:id==='calendar-type-legend'?legend:null
  };
  const window={opened:[],openedTasks:[],openedFlows:[],alerts:[],DataLayer:{
    getCalendarEvents:()=>events,getTasks:()=>tasks,
    getEmployees:()=>[{id:'alice',name:'Alice'},{id:'bob',name:'Bob'}],
    getProjects:()=>[{id:'p1',name:'Atlas'},{id:'p2',name:'Beta'}]
  },KanbanBoard:{openTaskDetail:(id,options)=>window.openedTasks.push({id,sha:options&&options.sha})}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/calendar.js'),'utf8').replace(
    'window.CalendarModule = {',
    'openEventDetailsModal=function(id){window.opened.push(id);}; openTaskFlowModal=function(id,date){window.openedFlows.push({id,date});}; window.testCalendar={groupCommitEvents,createCommitGroup,renderEventList,renderCalendar,eventMatchesEmployeeFilter,buildTaskActivityEntries,buildWorkflowDays,computeTaskSpans,setEmployee:function(id){selectedEmployeeId=id;},hideTaskType:function(){disabledTypeSet.add("task");}}; window.CalendarModule = {'
  );
  const URL={createObjectURL:blob=>{downloads.push(blob.content);return 'blob:test';},revokeObjectURL(){}};
  const Blob=class {constructor(parts){this.content=parts.join('');}};
  vm.runInNewContext(source,{window,document,console,URL,Blob,alert(message){window.alerts.push(message);},requestAnimationFrame(){}});
  return {api:window.testCalendar,grid,list,legend,window,downloads};
}

function fixtures() {
  const commits=Array.from({length:5},(_,i)=>({
    sha:String(i+1).repeat(40),date:`2020-01-02T10:00:0${i}Z`
  }));
  const events=commits.map((commit,i)=>({
    id:'task-t1-github-commit-'+commit.sha,taskId:'t1',projectId:'p1',source:'github-commit',
    type:'task',date:'2020-01-02',startTime:'10:00',title:'GitHub-Commit: Change '+(i+1),
    commitEmployeeId:i%2?'bob':'alice'
  }));
  events.push({id:'other',projectId:'p2',source:'github-commit',type:'task',date:'2020-01-03',startTime:'09:00',title:'Beta'});
  events.push({id:'meeting',type:'meeting',date:'2020-01-02',title:'Meeting'});
  return {events,tasks:[{id:'t1',githubCommitImport:{commits}}]};
}

test('project colors are exposed from the calendar legend mapping',()=>{
  const {window}=harness([],[]);
  assert.equal(window.CalendarModule.getProjectColor('p1'),'var(--accent-blue)');
  assert.equal(window.CalendarModule.getProjectColor('p2'),'var(--accent-red)');
});

test('workflow keeps completion after reopening and retains historical employee attribution',()=>{
  const task={id:'t1',title:'Alte Aufgabe',projectId:'p1',status:'in-progress',assigneeId:'bob',assigneeIds:['bob'],
    history:[
      {id:'h1',type:'completed',at:'2020-01-02T10:00:00Z',status:'done',progress:100,assigneeId:'alice',assigneeIds:['alice']},
      {id:'h2',type:'started',at:'2020-01-02T11:00:00Z',status:'in-progress',progress:50,assigneeId:'bob',assigneeIds:['bob']}
    ],
    completionEvents:[{id:'e1',kind:'task',at:'2020-01-02T10:00:00Z',assigneeIds:['alice']},
      {id:'e2',kind:'task',at:'2019-12-01T10:00:00Z',assigneeIds:['alice']}]};
  const {api}=harness([],[task]);
  api.setEmployee('alice');
  const alice=api.buildTaskActivityEntries();
  assert(alice.some(entry=>entry.date==='2020-01-02'&&entry.type==='completed'&&entry.assigneeIds.includes('alice')));
  assert(alice.some(entry=>entry.date==='2019-12-01'&&entry.type==='completed'));
  api.setEmployee('bob');
  const bob=api.buildTaskActivityEntries();
  assert(bob.some(entry=>entry.date==='2020-01-02'&&entry.type==='started'));
  assert(!bob.some(entry=>entry.type==='completed'));
  api.setEmployee('');
  const all=api.buildTaskActivityEntries();
  assert(all.some(entry=>entry.date==='2020-01-02'&&entry.type==='completed'));
  assert(all.some(entry=>entry.date==='2020-01-02'&&entry.type==='started'));
  assert(api.buildWorkflowDays(all,[],{})['2019-12-01'].items.some(entry=>entry.taskId==='t1'));
  assert.equal(all.find(entry=>entry.date==='2019-12-01').progress,null);
});

test('workflow employee filter respects historical unassigned entries',()=>{
  const task={id:'t1',title:'Aufgabe',status:'in-progress',assigneeId:'bob',assigneeIds:['bob'],
    history:[{type:'created',at:'2020-01-02T10:00:00Z',status:'todo',progress:0,assigneeId:'',assigneeIds:[]},
      {type:'reassigned',at:'2020-01-03T10:00:00Z',status:'in-progress',progress:0,assigneeId:'bob',assigneeIds:['bob']}]};
  const {api}=harness([],[task]);
  api.setEmployee('__unassigned__');
  const entries=api.buildTaskActivityEntries();
  assert.equal(entries.length,1);
  assert.equal(entries[0].date,'2020-01-02');
  assert.equal(entries[0].assigneeIds.length,0);
});

test('branch task is visible on each commit day and spans the same task across days',()=>{
  const commits=[
    {sha:'a'.repeat(40),date:'2020-01-02T10:00:00Z',calendarDate:'2020-01-02',calendarTime:'10:00',employeeId:'alice'},
    {sha:'b'.repeat(40),date:'2020-01-04T10:00:00Z',calendarDate:'2020-01-04',calendarTime:'10:00',employeeId:'bob'}
  ];
  const task={id:'t1',title:'feature/login',projectId:'p1',assigneeId:'alice',assigneeIds:['alice','bob'],
    status:'todo',progress:40,history:[{type:'created',at:'2020-02-01T10:00:00Z'}],githubCommitImport:{taskBranch:'feature/login',commits}};
  const events=commits.map((commit,i)=>({id:'c'+i,taskId:'t1',projectId:'p1',source:'github-commit',
    date:commit.calendarDate,startTime:commit.calendarTime,commitEmployeeId:i?'bob':'alice'}));
  const {api}=harness(events,[task]);
  const activities=api.buildTaskActivityEntries();
  assert.equal(activities.length,2);
  assert(activities.every(activity=>activity.taskId==='t1'&&activity.status==='todo'&&activity.progress===40&&activity.dayProgressGain===0));
  assert.equal(activities[0].assigneeIds.join(','),'alice');
  assert.equal(activities[1].assigneeIds.join(','),'bob');
  const days=api.buildWorkflowDays(activities,events,{});
  assert(days['2020-01-02'].items.some(item=>item.taskId==='t1'));
  assert(days['2020-01-04'].items.some(item=>item.taskId==='t1'));
  const span=api.computeTaskSpans(days).t1;
  assert.equal(span.first,'2020-01-02');
  assert.equal(span.last,'2020-01-04');
  api.setEmployee('bob');
  const filtered=api.buildWorkflowDays(api.buildTaskActivityEntries(),events,{});
  assert.equal(filtered['2020-01-02'],undefined);
  assert(filtered['2020-01-04'].items.some(item=>item.taskId==='t1'));
});

test('project groups show the three latest commits and expand the rest without losing detail links',()=>{
  const {events,tasks}=fixtures();
  const {api,window}=harness(events,tasks);
  const groups=api.groupCommitEvents(events);
  assert.equal(groups.length,3);
  assert.equal(groups[0].events.length,5);
  assert.equal(groups[1].projectId,'p2');
  assert.equal(groups[2].id,'meeting');
  const card=api.createCommitGroup(groups[0],false);
  assert.equal(card.children[0].children[0].className,'calendar-activity-project');
  assert.equal(card.children[0].children[0].children[0].textContent,'folder');
  assert.equal(card.children[0].children[0].children[1].textContent,'Projekt: Atlas');
  assert.equal(card.children[0].children[1].textContent,'5 Commits');
  assert.deepEqual(card.children.slice(1,4).map(button=>button.children[0].textContent),['Change 5','Change 4','Change 3']);
  const details=card.children[4];
  assert.equal(details.children[0].textContent,'2 weitere Commits anzeigen');
  assert.deepEqual(details.children.slice(1).map(button=>button.children[0].textContent),['Change 2','Change 1']);
  assert.match(card.children[1].children[1].textContent,/02\.01\.2020 · 10:00 · Alice/);
  card.children[1].handlers.click({stopPropagation(){}});
  assert.equal(window.opened[0],events[4].id);
  let stopped=false;
  card.handlers.dblclick({stopPropagation(){stopped=true;}});
  assert(stopped);
});

test('appointment view and export hide commit documentation but retain scheduled and manual events',()=>{
  const {events,tasks}=fixtures();
  ['deadline','fixed','range-start','range-end','asap'].forEach(suffix=>events.push({
    id:'task-t1-'+suffix,source:'task',taskId:'t1',type:'task',date:'2020-01-02',title:'Termin '+suffix
  }));
  events.push({id:'manual',type:'task',date:'2020-01-02',title:'Manueller Termin'});
  const {api,list,grid,legend,window,downloads}=harness(events,tasks);
  api.renderCalendar(new Date(2020,0,1));
  assert.equal(list.children.filter(child=>child.className==='calendar-commit-group').length,0);
  assert.equal(list.children.filter(child=>child.className==='calendar-event-card').length,7);
  const dayCells=grid.children.filter(child=>child.children.some(item=>item.className==='calendar-event-list'));
  const day2=dayCells[1].children.find(child=>child.className==='calendar-event-list');
  const day3=dayCells[2].children.find(child=>child.className==='calendar-event-list');
  assert.equal(day2.children.filter(child=>child.className==='calendar-commit-group calendar-commit-group--compact').length,0);
  assert(day2.children.some(child=>child.className==='calendar-event-chip'));
  assert.equal(day3.children.length,0);
  assert.match(legend.children.find(child=>child.innerHTML.includes('<span>Task</span>')).innerHTML,/<span class="calendar-legend-count">6<\/span>/);
  window.CalendarModule.exportICS();
  assert.equal((downloads[0].match(/BEGIN:VEVENT/g)||[]).length,7);
  assert.doesNotMatch(downloads[0],/github-commit/);
  assert.match(downloads[0],/SUMMARY:Termin deadline/);
});

test('scheduled task cards delete the task only after confirmation, without opening event details',()=>{
  const tasks=[{id:'one',title:'Aufgabe eins'},{id:'two',title:'Aufgabe zwei'}];
  const events=[
    {id:'task-one-range-start',source:'task',taskId:'one',type:'task',date:'2020-01-02',title:'Start: Aufgabe eins'},
    {id:'task-one-range-end',source:'task',taskId:'one',type:'task',date:'2020-01-03',title:'Ende: Aufgabe eins'},
    {id:'task-two-deadline',source:'task',taskId:'two',type:'task',date:'2020-01-03',title:'Deadline: Aufgabe zwei'},
    {id:'manual',type:'task',date:'2020-01-03',title:'Manueller Termin'}
  ];
  const {api,list,window}=harness(events,tasks);
  let confirmed=false, message='';
  window.confirm=text=>{message=text;return confirmed;};
  window.DataLayer.deleteTask=id=>{
    tasks.splice(tasks.findIndex(task=>task.id===id),1);
    for(let i=events.length-1;i>=0;i--) if(events[i].taskId===id) events.splice(i,1);
    return true;
  };
  api.renderEventList(new Date(2020,0,1),events);
  const cards=list.children.filter(child=>child.className==='calendar-event-card');
  const card=cards.find(child=>child.innerHTML.includes('Start: Aufgabe eins'));
  const button=card.children.find(child=>child.className.includes('calendar-task-delete'));
  assert.equal(button.textContent,'Aufgabe löschen');
  assert.equal(button.disabled,false);
  assert.equal(cards.find(child=>child.innerHTML.includes('Manueller Termin')).children.length,0);
  let stopped=false;
  button.handlers.click({stopPropagation(){stopped=true;}});
  assert(stopped);
  assert.match(message,/Aufgabe eins[\s\S]*Aufgabe und alle zugehörigen Kalendereinträge/);
  assert.equal(tasks.length,2);
  assert.equal(window.opened.length,0);
  confirmed=true;
  button.handlers.click({stopPropagation(){}});
  assert.deepEqual(tasks.map(task=>task.id),['two']);
  assert.deepEqual(events.map(event=>event.id),['task-two-deadline','manual']);
});

test('task card deletion respects permissions, missing tasks and deletion errors',()=>{
  const tasks=[{id:'one',title:'Aufgabe eins'}];
  const events=[
    {id:'task-one-asap',source:'task',taskId:'one',type:'task',date:'2020-01-02',title:'Sofort: Aufgabe eins'},
    {id:'task-missing-asap',source:'task',taskId:'missing',type:'task',date:'2020-01-02',title:'Sofort: Verwaist'}
  ];
  const {api,list,window}=harness(events,tasks);
  window.AuthManager={canEditTask:()=>false};
  window.confirm=()=>true;
  api.renderEventList(new Date(2020,0,1),events);
  const cards=list.children.filter(child=>child.className==='calendar-event-card');
  const button=cards.find(card=>card.innerHTML.includes('Aufgabe eins')).children[0];
  const orphan=cards.find(card=>card.innerHTML.includes('Verwaist')).children[0];
  assert.equal(button.disabled,true);
  assert.match(button.title,/Berechtigung/);
  assert.equal(orphan.disabled,true);
  assert.match(orphan.title,/nicht gefunden/);
  button.handlers.click({stopPropagation(){}});
  assert.match(window.alerts.pop(),/darf nicht/);
  window.AuthManager.canEditTask=()=>true;
  window.DataLayer.deleteTask=()=>false;
  button.handlers.click({stopPropagation(){}});
  assert.match(window.alerts.pop(),/konnte nicht/);
  assert.equal(tasks.length,1);
  tasks.length=0;
  button.handlers.click({stopPropagation(){}});
  assert.match(window.alerts.pop(),/nicht gefunden/);
});

test('multi-day employee status appears on each day and in the next month with employee filtering',()=>{
  const event={id:'leave',type:'holiday',employeeStatus:true,date:'2020-01-30',endDate:'2020-02-02',allDay:true,title:'Urlaub',attendeeIds:['alice']};
  const {api,grid,list,legend}=harness([event],[]);
  api.setEmployee('alice');
  api.renderCalendar(new Date(2020,1,1));
  const days=grid.children.filter(child=>child.children.some(item=>item.className==='calendar-event-list'));
  assert.equal(days[0].children.find(child=>child.className==='calendar-event-list').children.length,1);
  assert.equal(days[1].children.find(child=>child.className==='calendar-event-list').children.length,1);
  assert.equal(days[2].children.find(child=>child.className==='calendar-event-list').children.length,0);
  assert.equal(list.children.filter(child=>child.className==='calendar-event-card').length,1);
  assert.match(legend.children.find(child=>child.innerHTML.includes('<span>Urlaub</span>')).innerHTML,/<span class="calendar-legend-count">1<\/span>/);
  api.setEmployee('bob');
  api.renderCalendar(new Date(2020,1,1));
  assert.equal(list.children.filter(child=>child.className==='calendar-event-card').length,0);
});

test('group counts follow the employee filter and keep missing projects separate',()=>{
  const {events,tasks}=fixtures();
  events.push({id:'unassigned',source:'github-commit',type:'task',date:'2020-01-02'});
  const {api}=harness(events,tasks);
  const filtered=events.filter(event=>api.eventMatchesEmployeeFilter(event,'alice'));
  const groups=api.groupCommitEvents(filtered);
  assert.equal(groups[0].events.length,3);
  assert.equal(api.groupCommitEvents(events).find(group=>group.commitGroup&&!group.projectId).events.length,1);
  assert.equal(api.createCommitGroup(api.groupCommitEvents(events).find(group=>group.commitGroup&&!group.projectId),true).children[0].children[0].children[1].textContent,'Ohne Projekt');
});

function graphRows(list) {
  const wrap=list.children.find(child=>child.className==='calendar-gitgraph-wrap');
  return wrap?wrap.children.find(child=>child.className==='calendar-gitgraph').children.filter(row=>row.children[2].innerHTML.includes('calendar-gitgraph-badge')):[];
}

test('workflow graph shows every commit as a node without hiding other activity or employee filtering',()=>{
  const {events,tasks}=fixtures();
  Object.assign(tasks[0],{title:'Tagesaufgabe',projectId:'p1',assigneeId:'alice',assigneeIds:['alice','bob'],
    status:'done',progress:100,subtasks:[{title:'Review',completed:true}],history:[{type:'updated',at:'2020-01-02T11:00:00Z',progress:100}],
  });
  tasks[0].githubCommitImport.dailyTaskDate='2020-01-02';
  tasks[0].githubCommitImport.commits.forEach(commit=>{commit.calendarDate='2020-01-02';commit.calendarTime='10:00';});
  const {api,list,grid,window}=harness(events,tasks);
  window.CalendarModule.setMode('activity');
  api.renderCalendar(new Date(2020,0,1));
  const rows=graphRows(list);
  assert.equal(rows.filter(r=>/>Commit</.test(r.children[2].innerHTML)).length,6);
  assert(rows.some(r=>/Tagesaufgabe/.test(r.children[2].innerHTML)&&!/>Commit</.test(r.children[2].innerHTML)));
  const commit=rows.find(r=>/>Commit</.test(r.children[2].innerHTML) && r.children[0].innerHTML.includes('calendar-gitgraph-lane-chip'));
  assert(commit);
  assert.equal(commit.type,'button');
  assert.match(commit.children[0].innerHTML,/calendar-gitgraph-meta/);
  assert.match(commit.children[0].innerHTML,/calendar-gitgraph-lane-chip[^>]*>Tagesaufgabe/);
  assert.equal(commit.children[1].className,'calendar-gitgraph-rail');
  assert.doesNotMatch(commit.children[2].innerHTML,/calendar-gitgraph-(meta|lane-chip)/);
  assert.match(commit.children[2].innerHTML,/Teilaufgaben 1\/1/);
  assert.match(commit.children[2].innerHTML,/Erledigt: Review/);
  commit.handlers.click();
  assert.equal(window.openedTasks[0].id,'t1');
  assert(tasks[0].githubCommitImport.commits.some(item=>item.sha===window.openedTasks[0].sha));
  const activity=rows.find(r=>/Tagesaufgabe/.test(r.children[2].innerHTML)&&!/>Commit</.test(r.children[2].innerHTML));
  assert.equal(activity.type,'button');
  activity.handlers.click();
  assert.deepEqual(window.openedTasks[1],{id:'t1',sha:undefined});
  const dayCells=grid.children.filter(child=>child.children.some(item=>item.className==='calendar-event-list'));
  const day2=dayCells[1].children.find(child=>child.className==='calendar-event-list');
  const project=day2.children.find(child=>child.className==='calendar-flow-project');
  assert(project);
  assert(project.children[1].children.some(child=>child.className==='calendar-commit-group calendar-commit-group--compact'));
  api.setEmployee('bob');
  api.renderCalendar(new Date(2020,0,1));
  const filtered=graphRows(list).filter(r=>/>Commit</.test(r.children[2].innerHTML));
  assert.equal(filtered.length,2);
  assert(filtered.every(r=>r.children[0].innerHTML.includes('Bob')));
});

test('graph opens retroactive commit activity as a task and reports missing task links',()=>{
  const commit={sha:'a'.repeat(40),date:'2020-01-02T10:00:00Z',calendarDate:'2020-01-02',calendarTime:'10:00'};
  const task={id:'t1',title:'Importierte Aufgabe',projectId:'p1',status:'done',
    githubCommitImport:{dailyTaskDate:'2020-01-02',commits:[commit]}};
  const orphan={id:'orphan',source:'github-commit',type:'task',date:'2020-01-02',title:'GitHub-Commit: Verwaist'};
  const {api,list,window}=harness([orphan],[task]);
  window.CalendarModule.setMode('activity');
  api.renderCalendar(new Date(2020,0,1));
  const rows=graphRows(list);
  const activity=rows.find(row=>row.children[2].innerHTML.includes('Importierte Aufgabe'));
  assert.equal(activity.type,'button');
  activity.handlers.click();
  assert.deepEqual(window.openedTasks[0],{id:'t1',sha:undefined});
  delete window.KanbanBoard;
  activity.handlers.click();
  assert.equal(window.openedFlows[0].id,'t1');
  assert.equal(window.openedFlows[0].date,'2020-01-02');
  const orphanRow=rows.find(row=>row.children[2].innerHTML.includes('Verwaist'));
  orphanRow.handlers.click();
  assert.equal(window.alerts.length,0);
  assert.equal(window.opened[0],'orphan');
});

test('calendar applies employee and event type filters before grouping',()=>{
  const {events,tasks}=fixtures();
  const {api,list}=harness(events,tasks);
  api.setEmployee('alice');
  api.hideTaskType();
  api.setEmployee('bob');
  api.renderCalendar(new Date(2020,0,1));
  assert.equal(list.children.filter(child=>child.className==='calendar-commit-group').length,0);
  const workflow=harness(events,tasks);
  workflow.window.CalendarModule.setMode('activity');
  workflow.api.setEmployee('alice');
  workflow.api.hideTaskType();
  workflow.api.renderCalendar(new Date(2020,0,1));
  assert.equal(graphRows(workflow.list).filter(r=>/>Commit</.test(r.children[2].innerHTML)).length,3);
});
