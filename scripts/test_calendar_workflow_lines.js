const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness() {
  const tasks = [
    {id:'a', title:'Erste Aufgabe', projectId:'p1', projectIds:['p1','p2']},
    {id:'b', title:'Zweite Aufgabe', projectId:'p1', dependencyTaskIds:['a']}
  ];
  const paths = [];
  const svg = {
    children: paths,
    get firstChild() { return this.children[0]; },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
    appendChild(child) { this.children.push(child); },
    setAttribute() {}
  };
  function node(id, date, week, left, visible = true) {
    return {
      dataset:{taskId:id, flowDate:date, projectId:'p1'},
      classList:{contains:()=>true},
      closest:selector=>selector==='.calendar-day'?{dataset:{flowWeek:week}}:null,
      getBoundingClientRect:()=>({left, right:left+50, top:100, height:visible?40:0, width:visible?50:0})
    };
  }
  const nodes = [
    node('a','2020-01-06','1',0),
    node('a','2020-01-08','1',200),
    node('a','2020-01-13','2',0),
    node('b','2020-01-09','1',300)
  ];
  nodes[0].flowInfo={date:'2020-01-06',time:'09:00',type:'Start',progress:10};
  nodes[1].flowInfo={date:'2020-01-08',time:'14:30',type:'Fortschritt',progress:60};
  nodes[3].flowInfo={date:'2020-01-09',time:'10:00',type:'Neu',progress:null};
  const grid = {
    classList:{contains:()=>true},
    getBoundingClientRect:()=>({left:0,top:0,width:700,height:400}),
    querySelector:()=>svg,
    querySelectorAll:()=>nodes
  };
  const document = {
    addEventListener(){},
    getElementById:id=>id==='calendar-grid'?grid:null,
    createElementNS:()=>({
      attributes:{},dataset:{},style:{setProperty(){}},
      setAttribute(name,value){this.attributes[name]=value;}
    })
  };
  const window = {DataLayer:{getTasks:()=>tasks,getProjects:()=>[{id:'p1'},{id:'p2'}]}};
  const source = fs.readFileSync(path.join(__dirname,'../modules/calendar.js'),'utf8').replace(
    'window.CalendarModule = {',
    'window.testCalendar = {drawWorkflowLines, taskPassesWorkflowFilters, buildInsightTimeline, renderInsightTimeline, setProject:function(id){selectedProjectId=id;}}; window.CalendarModule = {'
  );
  vm.runInNewContext(source,{window,document,console,requestAnimationFrame(){}});
  return {api:window.testCalendar, nodes, paths, tasks};
}

test('workflow lines connect visible task days within a week and explicit dependencies',()=>{
  const {api,paths,nodes}=harness();
  api.drawWorkflowLines();
  const lines=paths.filter(item=>item.attributes.class && item.attributes.class.startsWith('calendar-flow-line '));
  const labels=paths.filter(item=>item.attributes.class==='calendar-flow-line-label');
  // The plain task path has no additional class.
  lines.unshift(paths.find(item=>item.attributes.class==='calendar-flow-line'));
  assert.equal(lines.length,2);
  assert.equal(labels[0].textContent,'10% → 60%');
  assert.equal(labels[1].textContent,'Abh.');
  assert.match(lines[0].flowDescription,/09:00.*10%.*14:30.*60%.*2 Kalendertage/);
  assert.match(lines[1].flowDescription,/Zweite Aufgabe haengt von Erste Aufgabe ab/);
  assert.doesNotMatch(lines[1].flowDescription,/Neu · 0%/);
  assert.equal(lines[0].attributes.class,'calendar-flow-line');
  assert.equal(lines[0].dataset.fromTask,'a');
  assert.equal(lines[0].dataset.toTask,'a');
  assert.equal(lines[1].attributes.class,'calendar-flow-line is-dependency');
  assert.equal(lines[1].attributes['marker-end'],'url(#calendar-flow-arrow)');
  assert.equal(lines[1].dataset.fromTask,'a');
  assert.equal(lines[1].dataset.toTask,'b');
  nodes[1].getBoundingClientRect=()=>({width:0,height:0});
  api.drawWorkflowLines();
  const visible=paths.filter(item=>item.attributes.class && item.attributes.class.startsWith('calendar-flow-line '));
  assert.equal(visible.length,1);
  assert.equal(visible[0].attributes.class,'calendar-flow-line is-dependency');
  nodes[1].closest=selector=>selector==='details:not([open])'?{}:{dataset:{flowWeek:'1'}};
  nodes[1].getBoundingClientRect=()=>({left:200,right:250,top:100,width:50,height:40});
  api.drawWorkflowLines();
  assert.equal(paths.filter(item=>item.attributes.class && item.attributes.class.startsWith('calendar-flow-line ')).length,1);
});

test('workflow project filter includes secondary project assignments',()=>{
  const {api,tasks}=harness();
  api.setProject('p2');
  assert.equal(api.taskPassesWorkflowFilters(tasks[0]),true);
  assert.equal(api.taskPassesWorkflowFilters(tasks[1]),false);
});

test('timeline includes full saved history, deduplicated completions and commits across months',()=>{
  const {api}=harness();
  const task={id:'a',title:'Aufgabe',status:'in-progress',progress:40,createdAt:'2019-12-01T10:00:00Z',
    history:[
      {type:'progress',at:'2020-01-03T11:00:00Z',progress:30,assigneeId:'old'},
      {type:'completed',at:'2020-02-01T12:00:00Z',status:'done',progress:100},
      {type:'started',at:'2020-03-01T10:00:00Z',status:'in-progress'}
    ],
    completionEvents:[{kind:'task',at:'2020-02-01T12:00:00Z'},{kind:'task',at:'2019-12-15T10:00:00Z'}],
    githubCommitImport:{commits:[{sha:'abc123456',calendarDate:'2020-01-04',calendarTime:'09:15',title:'<Fix>',date:'2020-01-04T09:15:00Z'}]}};
  const events=[{source:'github-commit',taskId:'a',id:'task-a-github-commit-abc123456',date:'2020-01-04'},
    {source:'github-commit',taskId:'a',id:'task-a-github-commit-def456789',date:'2020-04-04',title:'GitHub-Commit: Weiter'},
    {source:'github-commit',taskId:'other',id:'other',date:'2019-01-01'}];
  const entries=api.buildInsightTimeline(task,events);
  assert.equal(entries.length,7);
  assert.deepEqual(Array.from(entries,entry=>entry.date),['2019-12-01','2019-12-15','2020-01-03','2020-01-04','2020-02-01','2020-03-01','2020-04-04']);
  assert.equal(entries.find(entry=>entry.date==='2019-12-15').progress,undefined);
  assert.equal(entries.find(entry=>entry.date==='2020-03-01').progress,null);
  assert.equal(entries.filter(entry=>entry.type==='completed').length,2);
  assert.equal(entries.filter(entry=>entry.type==='commit').length,2);
  const html=api.renderInsightTimeline(task,'2020-01-03');
  assert.match(html,/2019/);
  assert.match(html,/03\.01\.2020 · Auswahl/);
  assert.match(html,/&lt;Fix&gt;/);
  assert.doesNotMatch(html,/<Fix>/);
  assert.match(html,/Aktueller Stand<\/strong><span>In Bearbeitung · 40%/);
});

test('timeline does not invent historic values for fallback timestamps',()=>{
  const {api}=harness();
  const entries=api.buildInsightTimeline({id:'a',createdAt:'2020-01-01T10:00:00Z',updatedAt:'2020-02-01T10:00:00Z',status:'done',progress:100},[]);
  assert.equal(entries.length,2);
  assert(entries.every(entry=>entry.progress===undefined && !entry.status));
});

test('hover and keyboard focus highlight direct dependencies and dim unrelated entries',()=>{
  function classes() {
    const values=new Set();
    return {toggle(name,on){if(on) values.add(name); else values.delete(name);},contains(name){return values.has(name);}};
  }
  function entry(id) {
    return {dataset:{taskId:id},classList:classes(),handlers:{},
      addEventListener(name,fn){this.handlers[name]=fn;}};
  }
  const first=entry('a'), dependent=entry('b'), unrelated=entry('c');
  const line={dataset:{fromTask:'a',toTask:'b',projectId:'p1'},classList:classes(),flowDescription:'Abhaengigkeit'};
  const label={dataset:{fromTask:'a',toTask:'b',projectId:'p1'},classList:classes()};
  const panel={children:[],textContent:'',set innerHTML(value){this.children=[];},appendChild(item){this.children.push(item);}};
  const grid={classList:classes(),querySelectorAll(selector){
    if(selector==='.calendar-activity-chip, .calendar-commit-item') return [first,dependent,unrelated];
    if(selector==='.calendar-flow-line, .calendar-flow-line-label') return [line,label];
    return [];
  }};
  const tasks=[{id:'a',timeTracking:{minutesByDate:{'2020-01-06':35}}},{id:'b',dependencyTaskIds:['a']},{id:'c'}];
  const window={DataLayer:{getTasks:()=>tasks}};
  const document={addEventListener(){},getElementById(id){return id==='calendar-grid'?grid:id==='calendar-flow-insight'?panel:null;},
    createElement(){return {textContent:'',className:''};}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/calendar.js'),'utf8').replace(
    'window.CalendarModule = {',
    'window.testCalendar={bindWorkflowHighlight}; window.CalendarModule = {'
  );
  vm.runInNewContext(source,{window,document,console,requestAnimationFrame(){}});
  first.flowInfo={title:'Erste',date:'2020-01-06',type:'Start',progress:10,employee:'Anna'};
  window.testCalendar.bindWorkflowHighlight(first,'a','p1');
  first.handlers.focus();
  assert(first.classList.contains('span-highlight'));
  assert(dependent.classList.contains('flow-dependent'));
  assert(unrelated.classList.contains('flow-unrelated'));
  assert(line.classList.contains('is-highlighted'));
  assert(label.classList.contains('is-highlighted'));
  assert(panel.children.some(item=>item.textContent==='Abhaengigkeit'));
  assert(panel.children.some(item=>item.textContent.includes('35 Min.') && item.textContent.includes('ohne laufenden Timer')));
  first.handlers.mouseenter();
  first.handlers.mouseleave();
  assert(first.classList.contains('span-highlight'));
  first.handlers.blur();
  assert(!first.classList.contains('span-highlight'));
  assert(!unrelated.classList.contains('flow-unrelated'));
  assert(!line.classList.contains('is-highlighted'));
});
