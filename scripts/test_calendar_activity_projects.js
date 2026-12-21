const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness() {
  function element() {
    let html='';
    const classes=new Set();
    return {
      children:[],dataset:{},attributes:{},style:{setProperty(){}},textContent:'',
      get innerHTML(){return html;},
      set innerHTML(value){html=value;this.children=[];},
      appendChild(child){this.children.push(child);},
      setAttribute(name,value){this.attributes[name]=value;},addEventListener(type,fn){(this.listeners||(this.listeners={}))[type]=fn;},
      classList:{add(name){classes.add(name);},contains(name){return classes.has(name);},toggle(name,on){if(on) classes.add(name); else classes.delete(name);}},
      querySelector(selector){
        return findAll(this,child=>selector==='button'?child.type==='button':selector==='[aria-pressed="true"]'&&child.attributes['aria-pressed']==='true')[0] || null;
      },
      focus(){},
      insertAdjacentHTML(position,html){this.innerHTML+=html;}
    };
  }
  const list=element();
  const document={
    addEventListener(){},
    createElement:element,
    getElementById:id=>id==='calendar-events-list'?list:null
  };
  const projects=[{id:'p1',title:'Projekt <Atlas>'},{id:'p2',name:'Projekt Beta'}];
  const window={DataLayer:{getProjects:()=>projects,getEmployees:()=>[{id:'alice',name:'Alice'},{id:'bob',name:'Bob'}]}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/calendar.js'),'utf8').replace(
    'window.CalendarModule = {',
    'window.testCalendar = {createDayActivityChip,renderActivityList}; window.CalendarModule = {'
  );
  vm.runInNewContext(source,{window,document,console,requestAnimationFrame(){}});
  return {api:window.testCalendar,list,window};
}

function activity(projectId) {
  return {taskTitle:'Aufgabe',projectId,date:'2020-01-02',updatedAt:'2020-01-02T10:00:00Z',progress:30,type:'updated'};
}

test('calendar activity chips show the project and distinguish missing assignments',()=>{
  const {api}=harness();
  function badge(id) { return api.createDayActivityChip(activity(id)).children[0]; }
  assert.equal(badge('p1').children[1].textContent,'Projekt: Projekt <Atlas>');
  assert.equal(badge('p1').title,'Projekt: Projekt <Atlas>');
  assert.equal(badge('p2').children[1].textContent,'Projekt: Projekt Beta');
  assert.equal(badge(null).children[1].textContent,'Ohne Projekt');
  assert.equal(badge('deleted').children[1].textContent,'Projekt: Unbekanntes Projekt');
});

test('recovered completion with unknown progress does not invent a percentage',()=>{
  const {api,list}=harness();
  const entry={...activity('p1'),type:'completed',progress:null,completionRecord:true};
  const chip=api.createDayActivityChip(entry);
  assert.match(chip.children[3].innerHTML,/Fortschritt nicht dokumentiert/);
  assert.equal(chip.children.length,4);
  api.renderActivityList(new Date(2020,0,1),[entry]);
  assert.match(list.innerHTML,/Ø Fortschritt<\/span><strong>–</);
});

function graphBodies(list) {
  const wrap=list.children.find(child=>child.className==='calendar-gitgraph-wrap');
  const graph=wrap.children.find(child=>child.className==='calendar-gitgraph');
  return graph ? graph.children.filter(row=>row.children[2].innerHTML.includes('calendar-gitgraph-badge')) : [];
}

test('graph rows display the project independently and escape project names',()=>{
  const {api,list}=harness();
  api.renderActivityList(new Date(2020,0,1),[activity('p1'),activity(null)]);
  const rows=graphBodies(list);
  assert.equal(rows.length,2);
  assert.equal(rows[0].children[0].className,'calendar-gitgraph-details');
  assert.equal(rows[0].children[1].className,'calendar-gitgraph-rail');
  assert.match(rows[0].children[0].innerHTML,/Projekt &lt;Atlas&gt;/);
  assert.doesNotMatch(rows[0].children[0].innerHTML,/Projekt <Atlas>/);
});

test('commit activity displays every assigned employee',()=>{
  const {api,list}=harness();
  const entry={...activity('p1'),type:'github-commit',assigneeId:'alice',assigneeIds:['alice','bob']};
  assert.match(api.createDayActivityChip(entry).children[2].textContent,/Alice, Bob/);
  api.renderActivityList(new Date(2020,0,1),[entry]);
  const details=graphBodies(list)[0].children[0].innerHTML;
  assert.match(details,/calendar-gitgraph-entity is-employee[^>]*>Alice</);
  assert.match(details,/calendar-gitgraph-entity is-employee[^>]*>Bob</);
});

test('graph highlights employees and projects with legend colors and shows task labels',()=>{
  const {api,list,window}=harness();
  window.DataLayer.getTasks=()=>[{id:'t1',title:'Aufgabe',labels:['l1','l2']}];
  window.DataLayer.getLabels=()=>[{id:'l1',name:'Frontend',color:'#ff0000'},{id:'l2',name:'<UX>'}];
  api.renderActivityList(new Date(2020,0,1),[{...activity('p1'),taskId:'t1',assigneeIds:['alice']}]);
  const row=graphBodies(list)[0];
  assert.match(row.children[0].innerHTML,/is-employee" style="--entity-color:var\(--accent-[a-z]+[^"]*"[^>]*>Alice</);
  assert.match(row.children[0].innerHTML,/is-project" style="--entity-color:var\(--accent-[a-z]+[^"]*"[^>]*>Projekt &lt;Atlas&gt;</);
  assert.match(row.children[2].innerHTML,/--label-color:#ff0000[^>]*>Frontend</);
  assert.match(row.children[2].innerHTML,/>&lt;UX&gt;</);
});

test('graph entries show current subtask, chain and dependency context safely and update the cache',()=>{
  const {api,list,window}=harness();
  const predecessor={id:'prev',title:'Vorbereitung <Plan>'};
  const task={id:'t1',title:'Aufgabe',dependsOnPrevious:true,sequenceIndex:4,dependencyTaskIds:['prev','missing'],
    subtasks:[{title:'Erledigt <Test>',completed:true},{title:'Noch offen',done:false},'Dokumentieren']};
  const next={id:'next',title:'Nacharbeit',dependsOnPrevious:true,dependencyTaskIds:['t1']};
  window.DataLayer.getTasks=()=>[predecessor,task,next];
  const entries=[{...activity('p1'),taskId:'t1'}];
  api.renderActivityList(new Date(2020,0,1),entries);
  let row=graphBodies(list)[0], html=row.children[2].innerHTML;
  assert.match(html,/Teilaufgaben 1\/3/);
  assert.match(html,/Offen: Noch offen/);
  assert.match(html,/\+1 weitere/);
  assert.match(html,/Erledigt &lt;Test&gt;/);
  assert.doesNotMatch(html,/<Test>/);
  assert.match(html,/Kettenaufgabe · Reihenfolge 4/);
  assert.match(html,/2 Voraussetzungen/);
  assert.match(html,/Vorbereitung &lt;Plan&gt;/);
  assert.match(html,/Nicht verfuegbare Aufgabe \(missing\)/);
  assert.match(html,/Folgeaufgabe: Nacharbeit/);
  assert.match(row.attributes['aria-label'],/Aktueller Aufgabenstand/);
  task.subtasks[1].done=true;
  api.renderActivityList(new Date(2020,0,1),entries);
  row=graphBodies(list)[0];
  assert.match(row.children[2].innerHTML,/Teilaufgaben 2\/3/);
  const firstHtml=row.children[2].innerHTML;
  next.title='Aktualisierte Folge';
  api.renderActivityList(new Date(2020,0,1),entries);
  assert.notEqual(graphBodies(list)[0].children[2].innerHTML,firstHtml);
  assert.match(graphBodies(list)[0].children[2].innerHTML,/Aktualisierte Folge/);
});

test('ordinary dependencies are not described as chain tasks',()=>{
  const {api,list,window}=harness();
  window.DataLayer.getTasks=()=>[{id:'t1',sequenceIndex:5,dependencyTaskIds:['t0']},{id:'t0',title:'Vorgaenger'}];
  api.renderActivityList(new Date(2020,0,1),[{...activity('p1'),taskId:'t1'}]);
  const html=graphBodies(list)[0].children[2].innerHTML;
  assert.match(html,/Voraussetzung: Vorgaenger/);
  assert.doesNotMatch(html,/Kettenaufgabe/);
});

test('graph explorer highlights historical employees, current projects, task and day without filtering',()=>{
  const {api,list,window}=harness();
  window.DataLayer.getTasks=()=>[
    {id:'t1',title:'Erste',projectId:'p1',projectIds:['p1','p2']},
    {id:'t2',title:'Zweite',projectId:'p2',projectIds:['p2']}
  ];
  const entries=[
    {...activity('p1'),taskId:'t1',taskTitle:'Erste',assigneeIds:['alice']},
    {...activity('p1'),taskId:'t1',taskTitle:'Erste',date:'2020-01-03',assigneeIds:['bob']},
    {...activity('p2'),taskId:'t2',taskTitle:'Zweite',assigneeIds:['bob']}
  ];
  api.renderActivityList(new Date(2020,0,1),entries);
  const rows=graphBodies(list);
  const wrap=list.children.find(child=>child.className==='calendar-gitgraph-wrap');
  const explorer=wrap.children.find(child=>child.className==='calendar-gitgraph-explorer');
  const target=rows.find(row=>row.children[0].innerHTML.includes('Alice'));
  target.listeners.focus();
  assert.equal(rows.filter(row=>row.classList.contains('is-related')).length,2);
  const choice=label=>findAll(explorer,child=>child.textContent===label)[0];
  choice('Projekt: Projekt Beta').listeners.click();
  assert.equal(rows.filter(row=>row.classList.contains('is-related')).length,3);
  assert.match(findAll(explorer,child=>child.className==='calendar-gitgraph-explorer-summary')[0].textContent,/3 von 3 sichtbaren Eintraegen.*02\.01\.2020.*03\.01\.2020/);
  choice('Mitarbeiter: Alice').listeners.click();
  assert.equal(rows.filter(row=>row.classList.contains('is-related')).length,1);
  choice('Tag: 02.01.2020').listeners.click();
  assert.equal(rows.filter(row=>row.classList.contains('is-related')).length,2);
  choice('Aufgabe').listeners.click();
  assert.equal(rows.filter(row=>row.classList.contains('is-related')).length,2);
  target.listeners.blur();
  assert.equal(rows.filter(row=>row.classList.contains('is-related')).length,2);
  choice('Hervorhebung loesen').listeners.click();
  assert.equal(rows.filter(row=>row.classList.contains('is-related')).length,0);
  assert.equal(rows.length,3);
});

test('graph cache updates when secondary project assignments change',()=>{
  const {api,list,window}=harness();
  const task={id:'t1',projectId:'p1',projectIds:['p1']};
  window.DataLayer.getTasks=()=>[task];
  const entries=[{...activity('p1'),taskId:'t1'}];
  api.renderActivityList(new Date(2020,0,1),entries);
  const first=list.children.find(child=>child.className==='calendar-gitgraph-wrap');
  task.projectIds.push('p2');
  api.renderActivityList(new Date(2020,0,1),entries);
  const second=list.children.find(child=>child.className==='calendar-gitgraph-wrap');
  assert.notEqual(first,second);
  graphBodies(list)[0].listeners.focus();
  assert.ok(findAll(second,child=>child.textContent==='Projekt: Projekt Beta').length);
});

test('overlapping tasks have distinct graph lanes beyond six',()=>{
  const {api,list}=harness();
  const entries=[];
  for(let i=0;i<8;i++) {
    entries.push({...activity('p1'),taskId:'task'+i,date:'2020-01-02'});
    entries.push({...activity('p1'),taskId:'task'+i,date:'2020-01-03'});
  }
  api.renderActivityList(new Date(2020,0,1),entries);
  const rows=graphBodies(list);
  assert.equal(rows[0].children[1].children.length,8);
});

test('projects get legend colors by position and legend keys filter graph rows on click',()=>{
  const {api,list}=harness();
  const month=new Date(2020,0,1);
  const entries=[activity('p1'),activity('p2'),{...activity('p1'),type:'completed'}];
  api.renderActivityList(month,entries);
  const rows=graphBodies(list);
  assert.match(rows[0].children[0].innerHTML,/is-project" style="--entity-color:var\(--accent-blue\)"[^>]*>Projekt &lt;Atlas&gt;/);
  assert.match(rows.find(r=>/Projekt Beta/.test(r.children[0].innerHTML)).children[0].innerHTML,/--entity-color:var\(--accent-red\)/);
  const legend=()=>list.children.find(c=>c.className==='calendar-gitgraph-wrap').children[0];
  const key=k=>findAll(legend(),c=>c.dataset&&c.dataset.filterKey===k)[0];
  assert.match(key('project:p1').innerHTML,/key-count">2</);
  try { key('project:p1').listeners.click(); } catch (e) { /* renderCalendar needs the full DOM */ }
  list.children=[];
  api.renderActivityList(month,entries);
  assert.equal(graphBodies(list).length,1);
  assert.match(graphBodies(list)[0].children[0].innerHTML,/Projekt Beta/);
  assert.match(key('project:p1').className,/is-filter(?! active)/);
  try { key('project:p1').listeners.click(); } catch (e) { /* see above */ }
  try { key('type:completed').listeners.click(); } catch (e) { /* see above */ }
  list.children=[];
  api.renderActivityList(month,entries);
  assert.equal(graphBodies(list).length,2);
  assert.doesNotMatch(graphBodies(list).map(r=>r.children[2].innerHTML).join(''),/Erledigt/);
});

function findAll(node,pred,out=[]) {
  (node.children||[]).forEach(child=>{ if(pred(child)) out.push(child); findAll(child,pred,out); });
  return out;
}

function click(node,type='click') {
  try { node.listeners[type](); } catch (e) { /* renderCalendar needs the full DOM; filter state is already updated */ }
}

test('legend quick filters hide everything, restore all projects and filter by employee',()=>{
  const {api,list}=harness();
  const month=new Date(2020,0,1);
  const entries=[{...activity('p1'),assigneeIds:['alice']},{...activity('p2'),assigneeIds:['bob']},{...activity('p1'),assigneeIds:['alice','bob'],type:'completed'}];
  const render=()=>{ list.children=[]; api.renderActivityList(month,entries); return list.children.find(c=>c.className==='calendar-gitgraph-wrap'); };
  const quick=(wrap,label)=>findAll(wrap.children[0],c=>c.className==='calendar-gitgraph-quick'&&c.innerHTML.includes(label))[0];
  const select=wrap=>findAll(wrap.children[0],c=>c.className==='calendar-gitgraph-employee-select')[0];

  let wrap=render();
  assert.match(select(wrap).innerHTML,/>Nur Alice</);
  select(wrap).value='employee:bob';
  click(select(wrap),'change');
  wrap=render();
  // Gemeinsame Eintraege bleiben sichtbar, solange ein beteiligter Mitarbeiter eingeblendet ist
  assert.equal(graphBodies(list).length,2);
  assert.equal(select(wrap).value,'employee:bob');
  assert.ok(graphBodies(list).every(r=>/Bob/.test(r.children[0].innerHTML)));

  click(findAll(wrap.children[0],c=>c.dataset&&c.dataset.filterKey==='project:p2')[0]);
  wrap=render();
  assert.equal(graphBodies(list).length,1);
  click(quick(wrap,'Alle Projekte'));
  wrap=render();
  assert.equal(graphBodies(list).length,2);

  click(quick(wrap,'Alle ausblenden'));
  wrap=render();
  assert.equal(graphBodies(list).length,0);
  assert.equal(wrap.children[1].textContent,'Keine Eintraege fuer die gewaehlten Legendenfilter.');
  assert.match(wrap.children[0].children[0].children[0].innerHTML,/ausgeblendet/);
  click(quick(wrap,'Alle anzeigen'));
  render();
  assert.equal(graphBodies(list).length,3);
});

test('legend section collapses and expands without re-rendering',()=>{
  const {api,list}=harness();
  api.renderActivityList(new Date(2020,0,1),[activity('p1')]);
  const legend=list.children.find(c=>c.className==='calendar-gitgraph-wrap').children[0];
  const toggled=[];
  legend.classList.toggle=(cls,state)=>toggled.push([cls,state]);
  const toggle=legend.children[0].children[0];
  toggle.listeners.click();
  toggle.listeners.click();
  assert.deepEqual(toggled,[['is-collapsed',true],['is-collapsed',false]]);
});

test('unchanged workflow data reuses the cached graph node',()=>{
  const {api,list}=harness();
  const entries=[activity('p1')];
  api.renderActivityList(new Date(2020,0,1),entries);
  const first=list.children.find(child=>child.className==='calendar-gitgraph-wrap');
  list.children=[];
  api.renderActivityList(new Date(2020,0,1),entries);
  assert.equal(list.children.find(child=>child.className==='calendar-gitgraph-wrap'),first);
  list.children=[];
  api.renderActivityList(new Date(2020,0,1),[activity('p2')]);
  assert.notEqual(list.children.find(child=>child.className==='calendar-gitgraph-wrap'),first);
});
