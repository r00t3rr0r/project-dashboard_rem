const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness(mode, responses) {
  const project = {id:'p1', name:'<Projekt>', aiKnowledge:{
    filePath:'data/project-knowledge/p1.md', lastKnowledgeSize:100,
    buildout:{rawScan:{facts:3}, steps:{architecture:{documentId:'d1',fileName:'Architektur',status:'done',summary:'Wissen <gesamt>'}}}
  }};
  const container = {dataset:{},innerHTML:'',addEventListener(){},classList:{toggle(){}},querySelectorAll(){return [];}};
  const document = {addEventListener(){}, getElementById(id){return id==='chart-progress-bar'?container:null;},
    createTextNode(value){return value;},
    createElement(){return {appendChild(value){this.innerHTML=String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}};}};
  const window = {AuthManager:{getMode:()=>mode}, DataLayer:{getProjects:()=>[project],getTasks:()=>[],isTaskLinkedToProject:()=>false}};
  const source = fs.readFileSync(path.join(__dirname,'../modules/dashboard.js'),'utf8').replace(
    '// --- Public API ---',
    'window.knowledgeTest={knowledgeLineChanges,readTodayKnowledgeChanges,renderDashboardKnowledgeProgress,refreshDashboardKnowledgeChanges,dashboardKnowledge};\n  // --- Public API ---'
  );
  const fetch = async url => {
    if (!(url in responses)) throw new Error('Unerwartete Anfrage: '+url);
    return {ok:true,json:async()=>responses[url]};
  };
  vm.runInNewContext(source,{window,document,fetch,console,Date});
  return {api:window.knowledgeTest,project,container,dashboard:window.DashboardManager};
}

test('today compares the earliest and latest saved versions and preserves repeated lines', async()=>{
  const base='/api/project-knowledge/history?projectId=p1&documentId=d1';
  const h=harness('admin',{
    [base]:{versions:[{id:'new',createdAt:'2026-12-04T14:00:00Z'},{id:'old',createdAt:'2026-12-04T08:00:00Z'}]},
    [base+'&revision=old']:{markdown:'alt\nunverändert\nunverändert'},
    [base+'&revision=new']:{markdown:'neu\nunverändert'}
  });
  const result=await h.api.readTodayKnowledgeChanges(h.project,'d1','Architektur','2026-12-04');
  assert.deepEqual(Array.from(result.added),['neu']);
  assert.deepEqual(Array.from(result.removed),['alt','unverändert']);
});

test('the progress widget shows running steps, project totals and escaped changes only to admins',()=>{
  const h=harness('admin',{});
  h.api.dashboardKnowledge.loading=false;
  h.api.dashboardKnowledge.runs=[{projectId:'p1',percent:42,message:'<läuft>',steps:[{title:'Dateibaum',status:'active'}]}];
  h.api.dashboardKnowledge.changes=[{projectId:'p1',name:'Rohdatei',added:['<Fakt>'],removed:['alt']}];
  const html=h.api.renderDashboardKnowledgeProgress([h.project]);
  assert.match(html,/&lt;Projekt&gt;/);
  assert.match(html,/42 %/);
  assert.match(html,/Dateibaum.*Läuft/);
  assert.match(html,/3 erfasste Fakten/);
  assert.match(html,/Wissen &lt;gesamt&gt;/);
  assert.match(html,/&lt;Fakt&gt;/);
  const employee=harness('employee',{});
  employee.api.dashboardKnowledge.runs=h.api.dashboardKnowledge.runs;
  assert.equal(employee.api.renderDashboardKnowledgeProgress([employee.project]),'');
});

test('knowledge activity remains visible when there are no active tasks',()=>{
  const h=harness('admin',{});
  h.api.dashboardKnowledge.runs=[{projectId:'p1',percent:25,message:'Wird bearbeitet',steps:[]}];
  h.dashboard.renderProjectProgress();
  assert.match(h.container.innerHTML,/Keine Aufgaben in Bearbeitung/);
  assert.match(h.container.innerHTML,/Wird bearbeitet/);
});

test('one new version is compared to the prior day and unchanged versions are omitted',async()=>{
  const base='/api/project-knowledge/history?projectId=p1';
  const h=harness('admin',{
    [base]:{versions:[{id:'new',createdAt:'2026-12-04T14:00:00Z'},{id:'old',createdAt:'2026-12-03T08:00:00Z'}]},
    [base+'&revision=old']:{markdown:'Gleich'},
    [base+'&revision=new']:{markdown:'Gleich'}
  });
  assert.equal(await h.api.readTodayKnowledgeChanges(h.project,'','Rohdatei','2026-12-04'),null);
});

test('today includes other archived KI documents, not only buildout documents',async()=>{
  const timestamp=new Date().toISOString();
  const raw='/api/project-knowledge/history?projectId=p1';
  const extra=raw+'&documentId=other';
  const h=harness('admin',{
    [raw]:{versions:[]},
    ['/api/project-knowledge/document-history?projectId=p1']:{documents:[{id:'other',name:'Notizen.md'}]},
    [extra]:{versions:[{id:'new',createdAt:timestamp}]},
    [extra+'&revision=new']:{markdown:'Neuer Inhalt'}
  });
  h.api.refreshDashboardKnowledgeChanges();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.api.dashboardKnowledge.changes.length,1);
  assert.equal(h.api.dashboardKnowledge.changes[0].name,'Notizen.md');
  assert.equal(h.api.dashboardKnowledge.changes[0].added[0],'Neuer Inhalt');
});
