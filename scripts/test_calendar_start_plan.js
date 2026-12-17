const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
require('../modules/start-plan.js');
const plan=globalThis.StartPlanLogic;

function harness(confirmSave){
  let project={id:'atlas',title:'Atlas',status:'planning',executionPlanDraft:{status:'queued',queuedTasks:[
    {id:'a',title:'Konzept',assigneeId:'one',effortHours:8,schedule:{fixedAt:'2026-03-02'}},
    {id:'b',title:'Umsetzung',assigneeId:'two',effortHours:8,planDependencyId:'task:a',schedule:{fixedAt:'2026-03-03'}}
  ],queuedEvents:[],milestoneDraft:{items:[]}}};
  const events=[{id:'sick',type:'sick',date:'2026-03-02',endDate:'2026-03-03',attendeeIds:['one']}];
  let editable=true,updates=0,dialog;
  const status={textContent:''};
  const document={
    addEventListener(){},getElementById(){return null;},
    createElement(){
      const listeners={};
      dialog={innerHTML:'',listeners,setAttribute(){},addEventListener(name,fn){listeners[name]=fn;},showModal(){},remove(){},close(){},
        querySelector(selector){return selector==='.calendar-plan-solution-status'?status:null;},querySelectorAll(){return [];}};
      return dialog;
    },
    body:{appendChild(){}}
  };
  const window={StartPlanLogic:plan,DataLayer:{
    getProjects:()=>[project],getProjectById:()=>project,getCalendarEvents:()=>events,getTasks:()=>[],getEmployees:()=>[{id:'one',name:'Anna'}],
    updateProject:next=>{project=next;updates++;return true;},confirmProjectSave:confirmSave||(async()=>({ok:true}))
  },AuthManager:{getMode:()=> 'admin',getVisibleProjects:projects=>projects,canEditProject:()=>editable}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/calendar.js'),'utf8')
    .replace('window.CalendarModule = {','window.testPlanCalendar = {open:openStartPlanConflict}; window.CalendarModule = {');
  vm.runInNewContext(source,{window,document,console,Date,Promise,requestAnimationFrame(){}});
  const bounds={start:'2026-03-01',end:'2026-03-31'};
  const conflict=plan.calendarConflicts([project],events,[],bounds.start,bounds.end,8)[0];
  window.testPlanCalendar.open(conflict,bounds);
  const button={disabled:false,hasAttribute:name=>name==='data-plan-choice',getAttribute:()=> '0'};
  return {events,status,dialog:()=>dialog,project:()=>project,updates:()=>updates,setEditable:value=>{editable=value;},
    apply:()=>dialog.listeners.click({target:{closest:()=>button}})};
}

test('calendar conflict solution applies a checked proposal and shifts dependent work',async()=>{
  const h=harness();
  assert.match(h.dialog().innerHTML,/data-plan-choice="0"/);
  h.apply();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.updates(),1);
  assert.equal(h.project().executionPlanDraft.queuedTasks[0].schedule.fixedAt,'2026-03-04');
  assert.equal(h.project().executionPlanDraft.queuedTasks[1].schedule.fixedAt,'2026-03-05');
  assert.match(h.status.textContent,/Server-Speicherung bestätigt/);
});

test('calendar conflict solution rejects stale calendar data',()=>{
  const h=harness();
  h.events[0].endDate='2026-03-04';
  h.apply();
  assert.equal(h.updates(),0);
  assert.match(h.status.textContent,/zwischenzeitlich geändert/);
});

test('calendar conflict solution rejects a project that started while the dialog was open',()=>{
  const h=harness();
  h.project().status='active';
  h.apply();
  assert.equal(h.updates(),0);
  assert.match(h.status.textContent,/zwischenzeitlich geändert/);
});

test('calendar conflict solution reports an unconfirmed server save',async()=>{
  const h=harness(async()=>({ok:false,error:'Offline'}));
  h.apply();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.updates(),1);
  assert.match(h.status.textContent,/lokal übernommen.*nicht bestätigt.*Offline/);
});

test('calendar conflict solution rechecks project permissions before applying',()=>{
  const h=harness();
  h.setEditable(false);
  h.apply();
  assert.equal(h.updates(),0);
  assert.match(h.status.textContent,/Berechtigung/);
});

test('milestone review retains attendees and shifts the end date when the start date changes',async()=>{
  const fields={title:'Abnahme',date:'2026-03-05',startTime:'',endTime:'',description:'Prüfung'};
  const row={getAttribute:()=> 'milestone',querySelector:selector=>({value:fields[selector.match(/data-field="([^"]+)"/)[1]]})};
  const listeners={};
  const dialog={innerHTML:'',addEventListener(name,fn){listeners[name]=fn;},querySelectorAll:()=>[row],showModal(){},close(){},parentNode:{removeChild(){}}};
  const document={readyState:'loading',addEventListener(){},createTextNode:value=>String(value),
    createElement:tag=>tag==='dialog'?dialog:{innerHTML:'',appendChild(text){this.innerHTML=String(text);}},body:{appendChild(){}}};
  const window={location:{origin:'http://localhost'},DataLayer:{generateId:()=> 'new'},StartPlanLogic:plan};
  const source=fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{review:openMilestoneReviewDialog},');
  vm.runInNewContext(source,{window,document,console,URL,Date,Promise});
  const pending=window.ProjectsModule._test.review({title:'Atlas'},{items:[{id:'milestone',title:'Abnahme',date:'2026-03-04',endDate:'2026-03-06',allDay:true,attendeeIds:['one']}]});
  listeners.click({target:{closest:()=>({getAttribute:()=> 'confirm'})}});
  const result=await pending;
  assert.equal(result.items[0].id,'milestone');
  assert.equal(result.items[0].endDate,'2026-03-07');
  assert.equal(result.items[0].allDay,true);
  assert.deepEqual(Array.from(result.items[0].attendeeIds),['one']);
});

test('opening a draft from the calendar selects its actual project in the project center',()=>{
  let page='',scrolled=false;
  const marker={hidden:true};
  const button={getAttribute:name=>name==='data-project-select'?'atlas':'',setAttribute(){},querySelector:()=>marker};
  const card={hidden:true,getAttribute:name=>name==='data-project-id'?'atlas':'',scrollIntoView(){scrolled=true;},parentElement:null};
  const center={setAttribute(){},querySelectorAll:selector=>selector==='[data-project-select]'?[button]:[card]};
  const list={querySelector:()=>center,querySelectorAll:()=>[card]};
  const document={readyState:'loading',addEventListener(){},getElementById:id=>id==='project-list'?list:null};
  const window={location:{origin:'http://localhost'},DataLayer:{getProjectById:id=>id==='atlas'?{id}:null},AppShell:{navigateTo:value=>{page=value;}}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8')
    .replace('window[NAMESPACE]={','window[NAMESPACE]={_test:{open:openProjectCenter,disableRender:function(){render=function(){};}},');
  vm.runInNewContext(source,{window,document,console,URL,Date});
  window.ProjectsModule._test.disableRender();
  assert.equal(window.ProjectsModule._test.open('atlas'),true);
  assert.equal(page,'projects');
  assert.equal(card.hidden,false);
  assert.equal(marker.hidden,false);
  assert.equal(scrolled,true);
});