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
  const projects = [project];
  const calls = [];
  const window = {AuthManager:{getMode:()=>mode}, CalendarModule:{getProjectColor:()=> 'var(--accent-red)'}, DataLayer:{getProjects:()=>projects,getTasks:()=>[],isTaskLinkedToProject:()=>false}};
  const source = fs.readFileSync(path.join(__dirname,'../modules/dashboard.js'),'utf8').replace(
    '// --- Public API ---',
    'window.knowledgeTest={knowledgeLineChanges,readTodayKnowledgeChanges,renderDashboardKnowledgeProgress,refreshDashboardKnowledgeRuns,refreshDashboardKnowledgeChanges,dashboardKnowledge,buildDevProcessHtml};\n  // --- Public API ---'
  );
  const fetch = async url => {
    calls.push(url);
    if (!(url in responses)) throw new Error('Unerwartete Anfrage: '+url);
    return {ok:true,json:async()=>responses[url]};
  };
  vm.runInNewContext(source,{window,document,fetch,console,Date});
  return {api:window.knowledgeTest,project,projects,calls,container,dashboard:window.DashboardManager};
}

test('today compares the earliest and latest saved versions and preserves repeated lines', async()=>{
  const base='/api/project-knowledge/history?dashboard=1&projectId=p1&documentId=d1';
  const h=harness('admin',{
    [base]:{versions:[{id:'new',createdAt:'2026-12-04T14:00:00Z'},{id:'old',createdAt:'2026-12-04T08:00:00Z'}]},
    [base+'&revision=old']:{markdown:'alt\nunverändert\nunverändert'},
    [base+'&revision=new']:{markdown:'neu\nunverändert'}
  });
  const result=await h.api.readTodayKnowledgeChanges(h.project,'d1','Architektur','2026-12-04');
  assert.deepEqual(Array.from(result.added),['neu']);
  assert.deepEqual(Array.from(result.removed),['alt','unverändert']);
});

test('the progress widget shows running steps and escaped live data to all signed-in roles',()=>{
  const h=harness('admin',{});
  h.api.dashboardKnowledge.loading=false;
  h.api.dashboardKnowledge.runs=[{projectId:'p1',displayId:'run-1',percent:2,percentBasis:'sections',message:'<läuft>',
    progressLabel:'Schritt 5/7 · KI erstellt die Abschnitte (28 von 332)',elapsedSeconds:73,
    logs:'<Log>',preview:'<Wissen>',previewTruncated:true,steps:[{title:'Dateibaum',status:'active'}]}];
  h.api.dashboardKnowledge.changes=[{projectId:'p1',name:'Rohdatei',added:['<Fakt>'],removed:['alt']}];
  const html=h.api.renderDashboardKnowledgeProgress([h.project]);
  assert.match(html,/&lt;Projekt&gt;/);
  assert.match(html,/2 %/);
  assert.match(html,/aria-label="Abschnittsfortschritt &lt;Projekt&gt;".*aria-valuenow="2"/);
  assert.match(html,/Fortschritt der KI-Abschnitte/);
  assert.match(html,/Dateibaum.*Läuft/);
  assert.match(html,/kw-phase is-active" aria-current="step"/);
  assert.match(html,/--knowledge-color:var\(--accent-red\)/);
  assert.match(html,/3 erfasste Fakten/);
  assert.match(html,/Wissen &lt;gesamt&gt;/);
  assert.match(html,/&lt;Fakt&gt;/);
  assert.match(html,/Schritt 5\/7 · KI erstellt die Abschnitte \(28 von 332\)/);
  assert.match(html,/Laufzeit 1 min 13 s/);
  assert.match(html,/Ablaufprotokoll/);
  assert.match(html,/Erzeugte Wissensdatei \(Live-Vorschau\)/);
  assert.match(html,/&lt;Log&gt;/);
  assert.match(html,/&lt;Wissen&gt;/);
  assert.match(html,/Nur der neueste Teil wird angezeigt/);
  assert.match(html,/dashboard-knowledge-spinner/);
  const employee=harness('employee',{});
  employee.api.dashboardKnowledge.runs=h.api.dashboardKnowledge.runs;
  assert.match(employee.api.renderDashboardKnowledgeProgress([employee.project]),/&lt;Wissen&gt;/);
  const management=harness('management',{});
  management.api.dashboardKnowledge.runs=h.api.dashboardKnowledge.runs;
  assert.match(management.api.renderDashboardKnowledgeProgress([management.project]),/&lt;Log&gt;/);
  const guest=harness('guest',{});
  guest.api.dashboardKnowledge.runs=h.api.dashboardKnowledge.runs;
  assert.equal(guest.api.renderDashboardKnowledgeProgress([guest.project]),'');
});

test('knowledge activity remains visible when there are no active tasks',()=>{
  const h=harness('admin',{});
  h.api.dashboardKnowledge.runs=[{projectId:'p1',percent:25,message:'Wird bearbeitet',steps:[]}];
  h.dashboard.renderProjectProgress();
  assert.match(h.container.innerHTML,/Keine Aufgaben in Bearbeitung/);
  assert.match(h.container.innerHTML,/Wird bearbeitet/);
});

test('manual knowledge work shows area progress and draft answers independently of AI runs',()=>{
  const h=harness('employee',{});
  h.api.dashboardKnowledge.runs=[{projectId:'p1',kind:'workspace',percent:30,percentBasis:'areas',employeeName:'Max <Admin>',
    progressLabel:'Bereich 2/10 · Architektur',message:'1 von 2 Rückfragen ausgefüllt',elapsedSeconds:15,
    steps:[],interactions:[{status:'draft',question:'Welche <URL>?',answer:''},{status:'open',question:'Wer?',answer:''}]}];
  h.dashboard.renderProjectProgress();
  assert.match(h.container.innerHTML,/Arbeit am Projektwissen/);
  assert.match(h.container.innerHTML,/Bearbeitet von <strong>Max &lt;Admin&gt;<\/strong>/);
  assert.match(h.container.innerHTML,/Fortschritt der Wissensbereiche &lt;Projekt&gt;/);
  assert.match(h.container.innerHTML,/1 von 2 Rückfragen ausgefüllt/);
  assert.match(h.container.innerHTML,/Welche &lt;URL&gt;\?.*Antwort ausgefüllt – noch nicht gesendet/);
  assert.match(h.container.innerHTML,/Wer\?.*Noch offen/);
  assert.doesNotMatch(h.container.innerHTML,/Ablaufprotokoll|KI-Antwort abwarten/);
});

test('generation and buildout runs are distinguished and show buildout phase errors safely',()=>{
  const h=harness('employee',{});
  h.api.dashboardKnowledge.runs=[
    {projectId:'p1',displayId:'generation',percent:2,steps:[]},
    {projectId:'p1',displayId:'buildout',kind:'buildout',employeeName:'Erika',percent:40,progressLabel:'Bereich 1/10 · Projektziel <Umfang>',elapsedSeconds:73,
      message:'KI-Antwort abwarten',preview:'<Antwort>',logs:'<Protokoll>',steps:[
        {title:'Repository',status:'error',icon:'cloud_download',detail:'<Fehler>',elapsedSeconds:73},
        {title:'Quellen',status:'done',logCount:10,log:[{elapsedSeconds:1,text:'Quelle <1>'},{elapsedSeconds:2,text:'Quelle 2'}]},
        {title:'Lücken',status:'skipped'},
        {title:'KI',status:'active',icon:'smart_toy',hint:'Bitte <warten>',logCount:2,
            log:[{elapsedSeconds:3,text:'Auftrag gesendet'},{elapsedSeconds:65,text:'Ausgabe <Live>'}]}
        ],interactions:[
          {status:'open',question:'Welche <URL> soll gelten?',answer:''},
          {status:'answered',question:'Wer ist zuständig?',answer:'Das <Team> in Berlin.'}
      ]}
  ];
  const html=h.api.renderDashboardKnowledgeProgress([h.project]);
  assert.match(html,/2 aktiv/);
  assert.match(html,/Projektwissen erzeugen/);
  assert.match(html,/Wissensaufbau/);
  assert.match(html,/Gestartet von <strong>Erika<\/strong>/);
  assert.match(html,/Ablauf: Projektziel &lt;Umfang&gt;/);
  assert.match(html,/Läuft · 1 min 13 s/);
  assert.match(html,/kw-process dashboard-knowledge-steps/);
  assert.match(html,/kw-phase is-error.*?cloud_download.*?Repository.*?Fehler.*?&lt;Fehler&gt;.*?1 min 13 s/);
  assert.match(html,/kw-phase is-skipped.*?übersprungen/);
  assert.match(html,/kw-phase is-active" aria-current="step".*?progress_activity.*?smart_toy/);
  assert.match(html,/kw-phase-hint.*?Bitte &lt;warten&gt;/);
  assert.match(html,/\+1 min 5 s.*?Ausgabe &lt;Live&gt;/);
  assert.match(html,/<details class="kw-phase-log-details".*?Ablaufdetails \(10\).*?Quelle &lt;1&gt;/);
  assert.match(html,/KI-Antwort \/ Bereichsdokument \(Live-Vorschau\)/);
  assert.match(html,/Rückfragen der KI.*?Welche &lt;URL&gt; soll gelten\?.*?Noch offen – wartet auf eine Antwort/);
  assert.match(html,/Wer ist zuständig\?.*?Gegebene Antwort.*?Das &lt;Team&gt; in Berlin\./);
  assert.match(html,/&lt;Antwort&gt;/);
  assert.match(html,/&lt;Protokoll&gt;/);
});

test('employees see the knowledge section when there are no active runs',async()=>{
  const h=harness('employee',{'/api/project-knowledge/runs':{runs:[]}});
  h.api.refreshDashboardKnowledgeRuns();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.container.innerHTML,/Projektwissen/);
  assert.match(h.container.innerHTML,/Keine laufende Projektwissen-Erzeugung/);
});

test('an active run stays visible when its project has not loaded in this browser',()=>{
  const h=harness('employee',{});
  h.projects.length=0;
  h.api.dashboardKnowledge.runs=[{projectId:'p2',percent:42,message:'Wird bearbeitet',steps:[]}];
  h.dashboard.renderProjectProgress();
  assert.match(h.container.innerHTML,/Projekt p2/);
  assert.match(h.container.innerHTML,/Wird bearbeitet/);
  assert.match(h.container.innerHTML,/Projektinformationen sind noch nicht geladen/);
  assert.doesNotMatch(h.container.innerHTML,/Keine Rohdatei/);
});

test('live details keep their open and scroll state per run when the widget updates',()=>{
  const h=harness('employee',{});
  const detail=(key,open,top,left)=>({open,getAttribute:()=>key,
    pre:{scrollTop:top,scrollLeft:left},querySelector(){return this.pre;}});
  const previous=[detail('run-one',true,50,12),detail('run-two',true,80,3)];
  const next=[detail('run-one',false,0,0),detail('run-two',false,0,0)];
  const phaseBefore={open:true,getAttribute:()=> 'phase-one'};
  const phaseAfter={open:false,getAttribute:()=> 'phase-one'};
  let html='',replaced=false;
  Object.defineProperty(h.container,'innerHTML',{get:()=>html,set:value=>{html=value;replaced=true;}});
  h.container.querySelectorAll=selector=>{
    if(selector==='[data-knowledge-live][open]') return replaced?[]:previous;
    if(selector==='[data-knowledge-live]') return replaced?next:[];
    if(selector==='[data-knowledge-phase-log][open]') return replaced?[]:[phaseBefore];
    if(selector==='[data-knowledge-phase-log]') return replaced?[phaseAfter]:[];
    return [];
  };
  h.api.dashboardKnowledge.runs=[{projectId:'p1',displayId:'run-one',percent:2,steps:[]}];
  h.dashboard.renderProjectProgress();
  assert.equal(next[0].open,true);
  assert.equal(next[0].pre.scrollTop,50);
  assert.equal(next[0].pre.scrollLeft,12);
  assert.equal(next[1].open,true);
  assert.equal(next[1].pre.scrollTop,80);
  assert.equal(phaseAfter.open,true);
});

test('live contents are fetched only while a detail is open',async()=>{
  const h=harness('employee',{
    '/api/project-knowledge/runs':{runs:[{projectId:'p1'}]},
    '/api/project-knowledge/runs?details=1':{runs:[{projectId:'p1',preview:'Live'}]},
    '/api/project-knowledge/document-history?dashboard=1&projectId=p1':{documents:[]}
  });
  h.project.aiKnowledge={};
  let open=false;
  h.container.querySelectorAll=selector=>selector==='[data-knowledge-live][open]'&&open
    ?[{getAttribute:()=> 'preview',querySelector:()=>null}] : [];
  h.api.refreshDashboardKnowledgeRuns();
  await new Promise(resolve=>setImmediate(resolve));
  open=true;
  h.api.refreshDashboardKnowledgeRuns();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(h.calls.includes('/api/project-knowledge/runs'));
  assert.ok(h.calls.includes('/api/project-knowledge/runs?details=1'));
  assert.equal(h.api.dashboardKnowledge.runs[0].preview,'Live');
});

test('one new version is compared to the prior day and unchanged versions are omitted',async()=>{
  const base='/api/project-knowledge/history?dashboard=1&projectId=p1';
  const h=harness('admin',{
    [base]:{versions:[{id:'new',createdAt:'2026-12-04T14:00:00Z'},{id:'old',createdAt:'2026-12-03T08:00:00Z'}]},
    [base+'&revision=old']:{markdown:'Gleich'},
    [base+'&revision=new']:{markdown:'Gleich'}
  });
  assert.equal(await h.api.readTodayKnowledgeChanges(h.project,'','Rohdatei','2026-12-04'),null);
});

test('today includes other archived KI documents, not only buildout documents',async()=>{
  const timestamp=new Date().toISOString();
  const raw='/api/project-knowledge/history?dashboard=1&projectId=p1';
  const extra=raw+'&documentId=other';
  const h=harness('admin',{
    [raw]:{versions:[]},
    ['/api/project-knowledge/document-history?dashboard=1&projectId=p1']:{documents:[{id:'other',name:'Notizen.md'}]},
    [extra]:{versions:[{id:'new',createdAt:timestamp}]},
    [extra+'&revision=new']:{markdown:'Neuer Inhalt'}
  });
  h.api.dashboardKnowledge.runs=[{projectId:'p1'}];
  h.api.refreshDashboardKnowledgeChanges();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.api.dashboardKnowledge.changes.length,1);
  assert.equal(h.api.dashboardKnowledge.changes[0].name,'Notizen.md');
  assert.equal(h.api.dashboardKnowledge.changes[0].added[0],'Neuer Inhalt');
});

test('only projects with running knowledge generation are shown',()=>{
  const h=harness('admin',{});
  const inactive={id:'p2',name:'Inaktives Projekt',aiKnowledge:{filePath:'x',buildout:{steps:{}}}};
  h.api.dashboardKnowledge.runs=[{projectId:'p1',percent:42,steps:[]}];
  h.api.dashboardKnowledge.changes=[
    {projectId:'p1',name:'Aktive Datei',added:['Aktiv'],removed:[]},
    {projectId:'p2',name:'Inaktive Datei',added:['Geheim'],removed:[]}
  ];
  h.api.dashboardKnowledge.loading=false;
  const html=h.api.renderDashboardKnowledgeProgress([h.project,inactive]);
  assert.match(html,/Aktive Datei/);
  assert.doesNotMatch(html,/Inaktives Projekt|Inaktive Datei|Geheim/);
  h.api.dashboardKnowledge.runs=[];
  assert.doesNotMatch(h.api.renderDashboardKnowledgeProgress([h.project,inactive]),/Aktive Datei|Inaktives Projekt|Inaktive Datei/);
});

test('history is requested only for active projects',async()=>{
  const raw='/api/project-knowledge/history?dashboard=1&projectId=p1';
  const h=harness('admin',{
    [raw]:{versions:[]},
    ['/api/project-knowledge/document-history?dashboard=1&projectId=p1']:{documents:[]}
  });
  h.projects.push({id:'p2',name:'Inaktiv',aiKnowledge:{filePath:'p2.md'}});
  h.api.dashboardKnowledge.runs=[{projectId:'p1'}];
  h.api.refreshDashboardKnowledgeChanges();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.api.dashboardKnowledge.changesError,'');
  assert.equal(h.calls.length,2);
  assert.ok(h.calls.every(url=>url.includes('projectId=p1')));
});

test('switching active projects discards an older pending history response',async()=>{
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const h=harness('admin',{
    ['/api/project-knowledge/history?dashboard=1&projectId=p1']:pending,
    ['/api/project-knowledge/document-history?dashboard=1&projectId=p1']:{documents:[]},
    ['/api/project-knowledge/history?dashboard=1&projectId=p2']:{versions:[]},
    ['/api/project-knowledge/document-history?dashboard=1&projectId=p2']:{documents:[]}
  });
  h.projects.push({id:'p2',name:'Aktiv',aiKnowledge:{filePath:'p2.md'}});
  h.api.dashboardKnowledge.runs=[{projectId:'p1'}];
  h.api.refreshDashboardKnowledgeChanges();
  h.api.dashboardKnowledge.runs=[{projectId:'p2'}];
  release({versions:[]});
  await new Promise(resolve=>setImmediate(resolve));
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(h.calls.includes('/api/project-knowledge/history?dashboard=1&projectId=p2'));
  assert.equal(h.api.dashboardKnowledge.changesError,'');
  assert.equal(h.api.dashboardKnowledge.loading,false);
});

test('a KI-Entwicklung task shows its live process, or a hint when no process is running',()=>{
  const h=harness('employee',{});
  const task={id:'t1',devSessionId:'s1'};
  assert.match(h.api.buildDevProcessHtml(task,false),/Derzeit kein laufender KI-Prozess/);
  const failed=h.api.buildDevProcessHtml({id:'t3',devSessionId:'s3',devStatus:'failed',devStatusDetail:'Schritt „<Tests>“: Exit 1'},false);
  assert.match(failed,/is-error">Fehler – Schritt prüfen.*Schritt „&lt;Tests&gt;“: Exit 1/);
  assert.equal(h.api.buildDevProcessHtml({id:'t2'},false),'');
  h.api.dashboardKnowledge.devRuns=[{sessionId:'s1',taskId:'t1',kind:'execution',percent:40,label:'Schritt 2/3 · KI generiert',elapsedSeconds:75,
    live:{purpose:'Schritt 2/3',chars:120},steps:[{title:'<Login>',status:'done',detail:'abc1234'},{title:'Tests',status:'running',detail:'KI generiert'}],
    logs:[{t:0,level:'git',msg:'Commit abc1234'}]}];
  const html=h.api.buildDevProcessHtml(task,false);
  assert.match(html,/KI-Entwicklung · Umsetzung/);
  assert.match(html,/1 min 15 s/);
  assert.match(html,/width:40%/);
  assert.match(html,/KI schreibt · 120 Zeichen/);
  assert.match(html,/&lt;Login&gt;.*abc1234/);
  assert.match(html,/class="is-running">.*Tests/);
  assert.match(html,/Commit abc1234/);
  assert.doesNotMatch(h.api.buildDevProcessHtml(task,true),/dashboard-dev-process-steps/);
});
