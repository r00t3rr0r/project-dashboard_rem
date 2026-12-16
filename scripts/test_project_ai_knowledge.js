const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function harness(provider, tree) {
  let selectedProvider=provider;
  const project = {id:'p1', name:'Demo', github:{url:'https://github.com/acme/demo'}};
  const saved = [];
  const drafts = [];
  const documentHistory = [];
  const requests = [];
  const dialogs = [];
  const notifications = [];
  const runStatuses = [];
  const githubRequests = [];
  const tasks = [];
  let storedKnowledge = '';
  let storedDraft = {scope:'',items:{}};
  let storedResume = null;
  const resumeRequests = [];
  let interval;
  let timeOffset = 0;
  class TestDate extends Date {
    static now(){return Date.now()+timeOffset;}
  }
  const elements = {
    'knowledge-progress-p1':{textContent:''},
    'knowledge-preview-p1':{textContent:''}
  };
  const window = {
    location:{origin:'http://localhost'},
    addEventListener(){},
    AuthManager:{getMode:()=> 'admin',getCurrentUser:()=>({id:'e1',name:'Alex'})},
    DataLayer:{getProjectById:()=>project, updateProject:()=>true, waitForProjectSave:()=>Promise.resolve(true),
      generateId:()=> 'document-1',getTasks:()=>tasks,
      createTask:task=>{const created=Object.assign({id:'task-'+(tasks.length+1)},task);tasks.push(created);return created;},
      updateTask:task=>{const index=tasks.findIndex(entry=>entry.id===task.id);if(index<0)return false;tasks[index]=task;return true;},
      waitForTaskAndCalendarSave:()=>Promise.resolve(true)},
    confirm:()=>true,
    LocalOllama:{
      getProvider:()=>selectedProvider,
      resolveModels:async()=>[provider+'-model'],
      generate:async(path, payload, options)=>{
        requests.push({path,payload,options});
        return {markdown:'Dokumentierter Abschnitt '+requests.length,model:provider+'-model'};
      }
    },
    testOverrides:{
      render(){}, refreshAiHealthStatus:()=>Promise.resolve(), notify:(message)=>notifications.push(message), openAiKnowledgeTaskDialog(){},
      buildProjectKnowledgeSnapshot:()=>({project:{title:'Demo'},github:{recentCommits:project.githubCommits||[]}}),
      fetchRepoMeta:async()=>({default_branch:'main'}),
      fetchGitHubJson:async(url)=>url.includes('/commits/')?{sha:'commit-123',commit:{tree:{sha:'tree-123'}}}:tree,
      readKnowledge:async()=>!storedKnowledge&&!project.aiKnowledge?.filePath
        ?{ok:false,status:404}:{ok:true,text:async()=>storedKnowledge},
      postBackendJson:async(url,payload)=>{
        if(url==='/api/project-knowledge/runs'){runStatuses.push(payload);return {ok:true};}
        if(url==='/api/project-knowledge/resume'){
          resumeRequests.push(payload);
          if(payload.clear)storedResume=null;
          else if(payload.split){
            if(!storedResume)throw new Error('Kein Zwischenstand');
            storedResume=Object.assign({},storedResume,{splits:(storedResume.splits||[]).concat([payload.split])});
          }else storedResume=JSON.parse(JSON.stringify(payload.checkpoint));
          return {ok:true};
        }
        if(url==='/api/project-knowledge/document-history'){
          documentHistory.push(payload);
          return {ok:true};
        }
        if(url==='/api/project-knowledge/draft'){
          drafts.push(payload);
          if(payload.clear)storedDraft={scope:'',items:{}};
          else storedDraft={scope:payload.scope,items:Object.assign({},
            !payload.replace&&payload.scope===storedDraft.scope?storedDraft.items:{},payload.items)};
          return {ok:true};
        }
        storedKnowledge=payload.markdown;
        saved.push({url,payload}); return {filePath:'data/project-knowledge/p1.md',bytes:123};}
    }
  };
  function element(){
    const listeners={},children={};
    return {innerHTML:'',textContent:'',open:false,disabled:false,hidden:false,listeners,style:{},
      classList:{toggle(){},add(){},remove(){}},
      setAttribute(){},addEventListener:(name,fn)=>{listeners[name]=fn;},
      appendChild(text){this.innerHTML=String(text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');},
      querySelector(selector){return children[selector]||(children[selector]=element());},
      showModal(){this.open=true;},close(){this.open=false;listeners.close?.();},remove(){this.removed=true;}
    };
  }
  const document = {readyState:'loading',addEventListener(){},getElementById:id=>elements[id]||null,
    createElement:()=>element(),createTextNode:text=>text,body:{appendChild:node=>dialogs.push(node)}};
  const source = fs.readFileSync(path.join(__dirname,'../modules/projects.js'),'utf8').replace(
    'window[NAMESPACE]={',
    `render=window.testOverrides.render; refreshAiHealthStatus=window.testOverrides.refreshAiHealthStatus;
     notify=window.testOverrides.notify; openAiKnowledgeTaskDialog=window.testOverrides.openAiKnowledgeTaskDialog;
     buildProjectKnowledgeSnapshot=function(){return window.testOverrides.buildProjectKnowledgeSnapshot.apply(null,arguments);};
     fetchRepoMeta=window.testOverrides.fetchRepoMeta;
     fetchGitHubJson=function(){return window.testOverrides.fetchGitHubJson.apply(null,arguments);};
     postBackendJson=function(){return window.testOverrides.postBackendJson.apply(null,arguments);};
     window.testRuns=KNOWLEDGE_RUNS;
     window.testPublishKnowledgeRun=publishKnowledgeRun;
     window.testSections=buildKnowledgeSections; window.testPrompt=knowledgePrompt;
     window.testBuildKnowledgeContinuationPrompt=buildKnowledgeContinuationPrompt;
     window.testOpenProjectKnowledgeEditor=openProjectKnowledgeEditor;
     window.testSplitKnowledgeForChat=splitKnowledgeForChat;
     window.testKnowledgeChatPrompt=knowledgeChatPrompt;
     window.testKnowledgeChatSources=knowledgeChatSources;
     window.testParseKnowledgeChatAnswer=parseKnowledgeChatAnswer;
     window.testRemoveAttachment=removeAttachment;
     window.testBuildKnowledgeWorkbenchPrompt=buildKnowledgeWorkbenchPrompt;
     window.testParseKnowledgeInsights=parseKnowledgeInsights;
     window.testStoreKnowledgeInsights=storeKnowledgeInsights;
     window.testCollectKnowledgeContextSources=collectKnowledgeContextSources;
     window.testHandleInfoHubAction=handleInfoHubAction;
     window.testInfoHubAiStatus=infohubAiStatus;
     window.testBuildout={parse:parseKnowledgeBuildoutResult,prompt:buildKnowledgeBuildoutPrompt,ensure:ensureKnowledgeBuildout,steps:KNOWLEDGE_BUILDOUT_STEPS,
       catalog:buildKnowledgeBuildoutCatalog,select:selectKnowledgeBuildoutSources,repoFiles:selectRepoKnowledgeFiles,loadRepo:loadRepoKnowledge,merge:mergeKnowledgeSections,join:joinKnowledgeContinuation,codeAnswer:parseKnowledgeCodeAnswer,
       chunks:rawKnowledgeChunks,pending:pendingRawKnowledge,dedupe:dedupeKnowledgeDocument};
     window[NAMESPACE]={`
  );
  const sandbox={window,document,URL,URLSearchParams,Date:TestDate,console,TextEncoder,TextDecoder,atob,AbortController,
    fetch:(url,options)=>{
      if(url.startsWith('/api/project-knowledge/document-history'))return window.testOverrides.backupFetch(url);
      if(url.startsWith('/api/project-knowledge/history'))return window.testOverrides.historyFetch(url);
      if(url.startsWith('/api/project-knowledge/draft')){
        const scope=new URL(url,'http://localhost').searchParams.get('scope');
        return Promise.resolve({ok:true,json:async()=>({items:scope===storedDraft.scope?storedDraft.items:{}})});
      }
      if(url.startsWith('/api/project-knowledge/resume'))
        return Promise.resolve({ok:true,json:async()=>({checkpoint:storedResume?JSON.parse(JSON.stringify(storedResume)):null})});
      if(url.startsWith('/api/ai/project-knowledge?'))return window.testOverrides.readKnowledge();
      githubRequests.push({url,options});
      return window.testOverrides.githubFetch(url,options);
    },
    setInterval:fn=>{interval=fn;return 1;},clearInterval(){},setTimeout,clearTimeout};
  window.testOverrides.githubFetch=async url=>({ok:true,json:async()=>url.startsWith('/api/github/branches')?[{name:'main'}]:[]});
  window.testOverrides.historyFetch=async()=>({ok:true,json:async()=>({versions:[]})});
  window.testOverrides.backupFetch=async()=>({ok:true,json:async()=>({documents:[]})});
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/ai-conf.js'),'utf8'),sandbox);
  vm.runInNewContext(source,sandbox);
  return {window,project,saved,drafts,documentHistory,requests,githubRequests,elements,dialogs,notifications,runStatuses,resumeRequests,tasks,
    getResume:()=>storedResume,
    setResume:value=>{storedResume=value;},setProvider:value=>{selectedProvider=value;},
    setKnowledge:value=>{storedKnowledge=value;},tick:()=>interval(),advance:ms=>{timeOffset+=ms;}};
}

test('Projektwissen meldet den Prozess und entfernt ihn nach Abschluss',async()=>{
  const h=harness('ollama',{tree:[],truncated:false});
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.runStatuses[0].projectId,'p1');
  assert.equal(h.runStatuses[0].steps.length,7);
  assert.equal(h.runStatuses.at(-1).finished,true);
  assert.equal(h.runStatuses.at(-1).runId,h.runStatuses[0].runId);
  assert.equal(h.runStatuses[0].preview,'');
  assert.match(h.runStatuses[0].progressLabel,/^Schritt 1\/7/);
  assert.equal(typeof h.runStatuses[0].elapsedSeconds,'number');
});

test('Projektwissen startet erst nach ausdrücklicher Bestätigung und zeigt pausierten Status',async()=>{
  const h=harness('ollama',{tree:[],truncated:false});
  h.project.aiKnowledge={lastStatus:'stopped'};
  const status=h.window.testInfoHubAiStatus(h.project.aiKnowledge,null);
  assert.equal(status.cls,'warning');
  assert.equal(status.text,'Pausiert');
  h.window.testHandleInfoHubAction({closest:()=>null},'generate-ai-knowledge','p1');
  const startDialog=h.dialogs[0];
  assert.match(startDialog.innerHTML,/Projektwissen fortsetzen/);
  assert.match(startDialog.innerHTML,/Der gespeicherte Zwischenstand wird verwendet/);
  assert.match(startDialog.innerHTML,/Fortsetzen/);
  assert.equal(h.requests.length,0);
  assert.equal(h.saved.length,0);

  startDialog.querySelector('[data-knowledge-start]').listeners.click();
  for(let i=0;i<100&&!h.saved.length;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.saved.length,1);
  assert.equal(h.dialogs.length,2);
});

test('Live-Status überträgt Schritt, Protokoll und UTF-8-begrenzte Vorschau',async()=>{
  const h=harness('ollama',{tree:[],truncated:false});
  const run={statusId:'test',startedAt:Date.now()-62000,current:4,
    steps:{prepare:'done',tree:'done',commits:'done',files:'done',ai:'active'},completed:8,total:332,
    preview:'😀'.repeat(2621441),logs:['ä'.repeat(131073)]};
  h.window.testPublishKnowledgeRun('p1',run,false);
  await run.statusPending;
  const status=h.runStatuses[0];
  assert.match(status.progressLabel,/^Schritt 5\/7 · .* \(8 von 332\)$/);
  assert.equal(status.percent,57);
  assert.equal(status.percentBasis,'steps');
  assert.ok(status.elapsedSeconds>=62);
  assert.equal(Buffer.byteLength(status.preview),10*1024*1024);
  assert.equal(Buffer.byteLength(status.logs),256*1024);
  assert.equal(status.previewTruncated,true);
  assert.equal(status.logsTruncated,true);
  assert.ok(!status.preview.includes('\ufffd') && !status.logs.includes('\ufffd'));
  run.preview='';
  run.logs=[];
  run.completed=331;
  h.window.testPublishKnowledgeRun('p1',run,false);
  await run.statusPending;
  assert.equal(h.runStatuses.at(-1).percent,71);
  run.completed=332;
  h.window.testPublishKnowledgeRun('p1',run,false);
  await run.statusPending;
  assert.equal(h.runStatuses.at(-1).percent,71);
  run.current=5;
  run.steps.ai='done';
  run.steps.save='active';
  h.window.testPublishKnowledgeRun('p1',run,false);
  await run.statusPending;
  assert.equal(h.runStatuses.at(-1).percentBasis,'steps');
  assert.equal(h.runStatuses.at(-1).percent,71);
});

test('geöffneter Wissensaufbau meldet Rückfragenentwürfe und endet beim Schließen',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={buildout:{currentStep:'goal',steps:{goal:{status:'questions',
    questions:[{question:'Welche Zielgruppe?'},{question:'Welcher Zweck?'}],answers:[]}}}};
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const latest=()=>h.runStatuses.filter(run=>run.kind==='workspace').at(-1);
  assert.match(latest().message,/0 von 2 Rückfragen ausgefüllt/);
  assert.equal(latest().interactions[0].status,'open');
  const answer=value=>dialog.listeners.input({target:{value,getAttribute:name=>name==='data-buildout-answer'?'0':null}});
  answer('Vertraulicher Entwurf');
  await flush();
  assert.match(latest().message,/1 von 2 Rückfragen ausgefüllt/);
  assert.equal(latest().interactions[0].status,'draft');
  assert.equal(latest().interactions[0].answer,'');
  assert.doesNotMatch(JSON.stringify(latest()),/Vertraulicher Entwurf/);
  answer('');
  await flush();
  assert.equal(latest().interactions[0].status,'open');
  const runId=latest().runId;
  dialog.close();
  await flush();
  assert.ok(h.runStatuses.some(run=>run.runId===runId&&run.finished));
});

test('Wissenseditor meldet Moduswechsel und erneuert den Status ohne KI-Lauf',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'mode':name==='data-mode'?'editor':null})}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.runStatuses.filter(run=>run.kind==='workspace').at(-1).message,/Editor geöffnet/);
  const field=dialog.querySelector('[data-knowledge-workbench-instruction]');
  field.value='Nicht übertragen';
  dialog.listeners.input({target:field});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.runStatuses.at(-1).message,/KI-Werkbank bearbeiten/);
  assert.doesNotMatch(JSON.stringify(h.runStatuses.at(-1)),/Nicht übertragen/);
  const before=h.runStatuses.length;
  h.tick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.runStatuses.length,before+1);
  assert.equal(h.runStatuses.at(-1).kind,'workspace');
  dialog.close();
});

for (const provider of ['ollama','claude','openai']) {
  test(provider+': erstellt und speichert alle Strukturabschnitte', async()=>{
    const tree = {tree:Array.from({length:101},(_,i)=>({path:'src/file'+i+'.js',type:'blob'})),truncated:false};
    const h = harness(provider,tree);
    await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
    assert(h.requests.length>3);
    assert(h.requests.every(request=>request.options.provider===provider));
    assert.equal(h.saved[0].url,'/api/project-knowledge');
    assert.match(h.saved[0].payload.markdown,/src\/file100\.js/);
    assert.match(h.saved[0].payload.markdown,/Dateiinhalte.*nicht gelesen/);
    assert.equal(h.project.aiKnowledge.filePath,'data/project-knowledge/p1.md');
    assert.equal(h.project.aiKnowledge.sourceCommitSha,'commit-123');
    assert.equal(h.project.aiKnowledge.lastModel,provider+'-model');
    assert.equal(h.dialogs[0].querySelector('[data-run-close]').disabled,false);
    assert.match(h.dialogs[0].querySelector('[data-run-log]').textContent,/erfolgreich gespeichert/);
  });
}

test('Projektwissen KI erzeugen liefert dem Wissensaufbau belegte Fakten für die Bereiche 2 bis 7',async()=>{
  const files={
    'README.md':'# Demo\n\n## Installation\nnpm install und npm start; Konfiguration über .env\n\n## Architektur\nExpress-Server mit SQLite-Datenbank',
    'package.json':JSON.stringify({name:'demo',author:'Max',dependencies:{express:'^4.19.0','better-sqlite3':'^9.0.0'},scripts:{start:'node server.js'}},null,2),
    'docker-compose.yml':'services:\n  db:\n    environment:\n      POSTGRES_PASSWORD: supergeheim\n',
    '.github/workflows/deploy.yml':'name: Deploy\non: push\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n'
  };
  const tree={tree:[...Object.keys(files),'server.js','src/api/routes.js','migrations/001_init.sql'].map(path=>({path,type:'blob',size:200})),truncated:false};
  const h=harness('ollama',tree);
  h.window.testOverrides.fetchGitHubJson=async url=>{
    if(url.includes('/commits/'))return {sha:'commit-123',commit:{tree:{sha:'tree-123'}}};
    const match=url.match(/\/contents\/(.+)\?ref=/);
    if(match)return {encoding:'base64',content:Buffer.from(files[match[1].split('/').map(decodeURIComponent).join('/')],'utf8').toString('base64')};
    return tree;
  };
  h.window.LocalOllama.generate=async(path,payload)=>{
    h.requests.push(payload.knowledgePrompt);
    const area=payload.knowledgePrompt.match(/Bereich "([^"]+)"/);
    return {markdown:area?'### '+area[1]+' Fakten\n- belegt ('+h.requests.length+')':'Kontext '+h.requests.length,model:'m'};
  };
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert(h.requests.every(prompt=>new TextEncoder().encode(prompt).length+4096+1024<=8192));
  assert(h.requests.every(prompt=>!/supergeheim/.test(prompt)));
  assert(h.requests.some(prompt=>/POSTGRES_PASSWORD: \*\*\*/.test(prompt)));
  assert(h.requests.some(prompt=>/Bereich "Datenmodell & Speicherung"[^]*migrations\/001_init\.sql/.test(prompt)));
  assert(h.requests.some(prompt=>/Bereich "Schnittstellen & Integrationen"[^]*src\/api\/routes\.js/.test(prompt)));
  assert(h.requests.some(prompt=>/Bereich "Architektur & Tech-Stack"[^]*better-sqlite3/.test(prompt)));
  assert(h.requests.some(prompt=>/Bereich "Setup, Build & Konfiguration"[^]*npm install/.test(prompt)));
  const markdown=h.saved[0].payload.markdown;
  assert.match(markdown,/Wissens- und Konfigurationsdateien \(README\.md, package\.json/);
  const {chunks,pending,ensure,steps}=h.window.testBuildout;
  const open=pending(ensure({}),chunks(markdown));
  for(const id of ['stack','structure','data','interfaces','setup','deploy']){
    const title=steps.find(step=>step.id===id).title;
    assert.match(markdown,new RegExp('## '+title.replace(/[&,]/g,m=>'\\'+m)+'\\n\\n#### '+title.replace(/[&,]/g,m=>'\\'+m)+' Fakten'));
    assert(open[id].some(chunk=>chunk.heading===title),id);
  }
  chunks(markdown).filter(chunk=>steps.some(step=>step.title===chunk.heading)).forEach(chunk=>{
    assert.deepEqual(Array.from(chunk.steps),[steps.find(step=>step.title===chunk.heading).id]);
  });
  const panel=h.dialogs[0].querySelector('[data-run-areas]').innerHTML;
  assert.equal((panel.match(/class="kw-phase is-done"/g)||[]).length,6);
  assert.match(panel,/data-area-step="deploy"[^]*?Quelle\(n\)[^]*?docker-compose\.yml[^]*?Abschnitt 1 von 1 · 1 Fakt\(en\)[^]*?Fertig/);
  assert.equal(h.dialogs[0].querySelector('[data-run-area-fill]').style.width,'100%');
  const summary=h.dialogs[0].querySelector('[data-run-area-summary]').textContent.match(/^6 von 6 Bereichen mit Quellen · (\d+) von (\d+) Abschnitten verarbeitet · (\d+) Fakt\(en\) gefunden$/);
  assert(summary&&Number(summary[1])>=6&&summary[1]===summary[2]&&summary[2]===summary[3]);
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.match(h.dialogs[1].querySelector('[data-run-areas]').innerHTML,/data-area-step="stack"[^]*?aus dem Zwischenstand[^]*?Fertig/);
});

test('Fortschritt der Bereichsfakten zeigt Bereiche ohne Quellen und bricht sichtbar ab',async()=>{
  const h=harness('ollama',{tree:[{path:'app.js',type:'blob'}]});
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const panel=h.dialogs[0].querySelector('[data-run-areas]').innerHTML;
  for(const id of ['data','interfaces','setup','deploy'])assert.match(panel,new RegExp('is-skipped" data-area-step="'+id+'"[^]*?Keine passenden Dateien[^]*?Keine Quellen'));
  assert.match(panel,/is-done" data-area-step="stack"/);
  assert.match(h.dialogs[0].querySelector('[data-run-area-summary]').textContent,/^2 von 6 Bereichen mit Quellen/);
  const failing=harness('ollama',{tree:[{path:'app.js',type:'blob'}]});
  failing.window.LocalOllama.generate=async(path,payload)=>{
    if(/Bereich "/.test(payload.knowledgePrompt))throw new Error('Modell weg');
    return {markdown:'Kontext',model:'m'};
  };
  await assert.rejects(failing.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Modell weg/);
  const failed=failing.dialogs[0].querySelector('[data-run-areas]').innerHTML;
  assert.match(failed,/is-error" data-area-step="stack"[^]*?Abgebrochen/);
  assert.match(failed,/is-error" data-area-step="structure"[^]*?Abgebrochen/);
});

test('ein unvollstaendiger GitHub-Dateibaum wird nicht als vollstaendig gespeichert',async()=>{
  const h=harness('openai',{tree:[],truncated:true});
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/unvollstaendigen Repository-Dateibaum/);
  assert.equal(h.saved.length,0);
  assert.equal(h.project.aiKnowledge.lastStatus,'error');
});

test('vorhandenes Wissen bleibt erhalten und der automatische Bereich wird bei erneuter Aktualisierung ersetzt',async()=>{
  const h=harness('ollama',{tree:[{path:'app.js',type:'blob'}]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Bisheriges Wissen\n\n## Manuell\n\nWichtige Entscheidung 🧑‍💻\n');
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const first=h.saved[0].payload.markdown;
  assert(first.startsWith('# Bisheriges Wissen\n\n## Manuell\n\nWichtige Entscheidung 🧑‍💻'));
  assert.match(first,/projektwissen-automatisch:/);
  const firstCalls=h.requests.length;
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const second=h.saved[1].payload.markdown;
  assert(second.startsWith('# Bisheriges Wissen\n\n## Manuell\n\nWichtige Entscheidung 🧑‍💻'));
  assert.equal((second.match(/<!-- projektwissen-automatisch:/g)||[]).length,1);
  assert.equal((second.match(/Vollstaendiger Repository-Dateibaum/g)||[]).length,1);
  assert.equal(h.requests.length,firstCalls);
  assert.equal(h.drafts.at(-1).replace,true);
});

test('nur geaenderte Abschnitte werden nach einem neuen Commit erneut verarbeitet',async()=>{
  const h=harness('ollama',{tree:[{path:'app.js',type:'blob'}]});
  let title='Erster Stand',sha='one';
  h.window.testOverrides.buildProjectKnowledgeSnapshot=()=>({project:{title},github:{}});
  h.window.testOverrides.fetchGitHubJson=async url=>url.includes('/commits/')
    ?{sha,commit:{tree:{sha:'tree-123'}}}:{tree:[{path:'app.js',type:'blob'}]};
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const firstCalls=h.requests.length;
  assert.equal(firstCalls,4);
  title='Neuer Stand';
  sha='two';
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(h.requests.length,firstCalls+1);
  assert.match(h.saved[1].payload.markdown,/Dokumentierter Abschnitt 5/);
  assert.match(h.saved[1].payload.markdown,/Dokumentierter Abschnitt 2/);
  assert.equal(Object.keys(h.drafts.at(-1).items).length,4);
});

test('ein anderes Cloud-Modell verwendet keine Abschnitte des vorherigen Modells',async()=>{
  const h=harness('openai',{tree:[]});
  let model='modell-eins';
  h.window.LocalOllama.resolveModels=async()=>[model];
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const count=h.requests.length;
  model='modell-zwei';
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(h.requests.length,count*2);
});

test('manuelle Bearbeitung im automatischen Bereich bleibt bei der Aktualisierung erhalten',async()=>{
  const h=harness('ollama',{tree:[]});
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  h.setKnowledge(h.saved[0].payload.markdown.replace('Dokumentierter Abschnitt 1','Manuell ergaenzte Entscheidung'));
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const markdown=h.saved[1].payload.markdown;
  assert.match(markdown,/Manuell ergaenzte Entscheidung/);
  assert.equal((markdown.match(/<!-- projektwissen-automatisch:/g)||[]).length,1);
});

test('Lese- und zwischenzeitliche Bearbeitungsfehler verhindern das Ueberschreiben',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.window.testOverrides.readKnowledge=async()=>({ok:false,status:500,json:async()=>({error:'Lesefehler'})});
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/konnte nicht geladen werden/);
  assert.equal(h.saved.length,0);
  let reads=0;
  h.window.testOverrides.readKnowledge=async()=>({ok:true,text:async()=>++reads===1?'Original':'Zwischenzeitlich bearbeitet'});
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/zwischenzeitlich geaendert/);
  assert.equal(h.saved.length,0);
});

test('fehlende Wissensdatei meldet die Ursache und wird nicht ueberschrieben',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'/data/project-knowledge/missing.md'};
  h.window.testOverrides.readKnowledge=async()=>({ok:false,status:404,json:async()=>({
    error:'Die hinterlegte Wissensdatei wurde auf dem Server nicht gefunden. Bitte aus einer Sicherung wiederherstellen.'
  })});
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Sicherung wiederherstellen/);
  assert.equal(h.saved.length,0);
  assert.equal(h.project.aiKnowledge.filePath,'/data/project-knowledge/missing.md');
  assert.doesNotMatch(h.dialogs[0].querySelector('[data-run-log]').textContent,/Der Fortschritt ist auf dem Server gespeichert/);
});

test('beschaedigte Markierungen verhindern das Ueberschreiben',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Wissen\n<!-- projektwissen-automatisch:kaputt -->\nManuelle Inhalte');
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Markierungen/);
  assert.equal(h.saved.length,0);
});

test('gekuerzter rekursiver Dateibaum wird verzeichnisweise vollstaendig nachgeladen',async()=>{
  const h=harness('ollama',{tree:[],truncated:true});
  h.window.testOverrides.fetchGitHubJson=async(url)=>{
    if(url.includes('/commits/'))return {sha:'commit-123',commit:{tree:{sha:'root'}}};
    if(url.includes('?recursive=1'))return {tree:[],truncated:true};
    if(url.endsWith('/root'))return {tree:[{path:'src',type:'tree',sha:'sub'}]};
    return {tree:[{path:'index.js',type:'blob'}]};
  };
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.match(h.saved[0].payload.markdown,/src\/index\.js/);
});

test('Projektwissen laedt nur aktuelle main-Commits ueber alle Seiten statt gespeicherter Commits',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.githubCommits=[{sha:'stale',message:'Veralteter Commit'}];
  const commit=(id,date)=>({sha:'sha-'+id,commit:{message:'Commit '+id,committer:{date},author:{name:'Dev'}}});
  h.window.testOverrides.githubFetch=async url=>{
    const parsed=new URL(url,'http://localhost');
    if(parsed.pathname==='/api/github/branches')return {ok:true,json:async()=>[{name:'main'},{name:'feature/a+b'}]};
    const branch=parsed.searchParams.get('sha'),page=parsed.searchParams.get('page');
    const items=branch==='main'
      ?(page==='1'?Array.from({length:100},(_,i)=>commit(i,'2026-01-01T00:00:00Z')):[commit('later-page','2026-02-01T00:00:00Z')])
      :[commit('feature','2026-03-01T00:00:00Z'),commit(0,'2026-01-01T00:00:00Z')];
    return {ok:true,json:async()=>items};
  };
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const records=h.requests.flatMap(request=>JSON.parse(request.payload.knowledgePrompt.split('\n\n').pop()));
  const commits=records.filter(record=>record.path[0]==='github'&&record.path[1]==='recentCommits');
  const shas=commits.filter(record=>record.path[3]==='sha');
  assert.equal(shas.length,25);
  assert.equal(shas[0].text,'"sha-later-page"');
  assert.equal(shas[0].path[2],'sha-later-page');
  assert(!JSON.stringify(records).includes('sha-feature'));
  assert(!JSON.stringify(records).includes('Veralteter Commit'));
  assert.equal(h.project.githubCommits[0].sha,'stale');
  assert(h.githubRequests.some(request=>request.url.includes('sha=main')&&request.url.includes('page=2')));
  assert(h.githubRequests.every(request=>{
    const parsed=new URL(request.url,'http://localhost');
    return parsed.pathname==='/api/github/commits'&&parsed.searchParams.get('sha')==='main';
  }));
});

test('fehlender main-Branch bricht die Erstellung ohne Fallback ab',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.testOverrides.githubFetch=async()=>({ok:false,status:404,json:async()=>({message:'Not Found'})});
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/404/);
  assert.equal(h.githubRequests.length,1);
  assert.equal(new URL(h.githubRequests[0].url,'http://localhost').searchParams.get('sha'),'main');
  assert.equal(h.requests.length,0);
  assert.equal(h.saved.length,0);
});

test('fehlgeschlagener Commit-Abruf verhindert die Erzeugung und Speicherung',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.testOverrides.githubFetch=async url=>{
    const parsed=new URL(url,'http://localhost');
    if(parsed.pathname==='/api/github/branches')return {ok:true,json:async()=>[{name:'main'}]};
    if(parsed.searchParams.get('page')==='1')return {ok:true,json:async()=>Array.from({length:100},(_,i)=>({
      sha:'sha-'+i,commit:{committer:{date:'2026-01-01T00:00:00Z'}}
    }))};
    return {ok:false,status:403,json:async()=>({message:'Rate limit'})};
  };
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Rate limit/);
  assert.equal(h.requests.length,0);
  assert.equal(h.saved.length,0);
  assert.equal(h.project.aiKnowledge.lastStatus,'error');
});

test('Projektwissen nutzt beim Commit-Abruf den Token-Fallback von AI Conf',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.AuthManager.getCurrentUser=()=>({id:'e1',github:{privateAccessToken:'invalid'}});
  h.window.DataLayer.getStoredValue=()=> 'central';
  h.window.testOverrides.githubFetch=async(url,options)=>{
    if(options.headers['X-GitHub-Token']==='invalid')return {ok:false,status:401,json:async()=>({message:'Bad credentials'})};
    return {ok:true,json:async()=>url.startsWith('/api/github/branches')?[{name:'main'}]:[]};
  };
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(h.githubRequests[0].options.headers['X-GitHub-Token'],'invalid');
  assert.equal(h.githubRequests[1].options.headers['X-GitHub-Token'],'central');
  assert.equal(h.saved.length,1);
});

test('Fortschritt und vorhandene Abschnitte bleiben waehrend langer KI-Anfragen sichtbar',async()=>{
  const h=harness('ollama',{tree:[{path:'app.js',type:'blob'}]});
  let finish,progress;
  h.window.LocalOllama.generate=(path,payload,options)=>new Promise(resolve=>{finish=resolve;progress=options.onProgress;});
  const pending=h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const preview=h.dialogs[0].querySelector('[data-run-preview]');
  const body=h.dialogs[0].querySelector('.knowledge-generation-body');
  body.scrollHeight=600;
  preview.scrollHeight=400;
  h.elements['knowledge-preview-p1'].scrollHeight=200;
  h.window.testRuns.p1.startedAt=Date.now()-31000;
  h.tick();
  assert.match(h.elements['knowledge-progress-p1'].textContent,/Abschnitt 1 von 4.*31 Sekunden/);
  progress('Live <code>');
  assert.match(preview.textContent,/Live <code>/);
  assert.equal(preview.scrollTop,400);
  assert.equal(h.saved.length,0);
  finish({markdown:'Erster Abschnitt <code>',model:'test'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.elements['knowledge-preview-p1'].textContent,/Erster Abschnitt/);
  assert.match(preview.textContent,/Erster Abschnitt <code>/);
  assert.equal(preview.scrollTop,400);
  assert.equal(body.scrollTop,undefined);
  assert.equal(h.elements['knowledge-preview-p1'].scrollTop,200);
  preview.scrollTop=10;
  body.scrollTop=20;
  h.elements['knowledge-preview-p1'].scrollTop=5;
  h.tick();
  assert.equal(preview.scrollTop,10);
  assert.equal(body.scrollTop,20);
  assert.equal(h.elements['knowledge-preview-p1'].scrollTop,5);
  preview.scrollHeight=800;
  body.scrollHeight=900;
  finish({markdown:'Zweiter Abschnitt',model:'test'});
  for(const text of ['Architektur-Fakt','Struktur-Fakt']){
    await new Promise(resolve=>setImmediate(resolve));
    finish({markdown:text,model:'test'});
  }
  await pending;
  assert.equal(preview.textContent,h.saved[0].payload.markdown);
  assert.match(preview.textContent,/Erster Abschnitt <code>[\s\S]*Zweiter Abschnitt/);
  assert.equal(preview.scrollTop,800);
  assert.equal(body.scrollTop,20);
});

test('abgeschnittene Live-Ausgabe wird vor der Wiederholung entfernt und nicht gespeichert',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.testOverrides.buildProjectKnowledgeSnapshot=()=>({github:{},description:'x'.repeat(500)});
  let calls=0;
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    if(++calls===1){
      options.onProgress('Unvollstaendige Ausgabe');
      assert.match(h.dialogs[0].querySelector('[data-run-preview]').textContent,/Unvollstaendige Ausgabe/);
      throw Object.assign(new Error('abgeschnitten'),{code:'AI_OUTPUT_TRUNCATED'});
    }
    assert.doesNotMatch(h.dialogs[0].querySelector('[data-run-preview]').textContent,/Unvollstaendige Ausgabe/);
    return {markdown:'Vollstaendig',model:'test'};
  };
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.doesNotMatch(h.saved[0].payload.markdown,/Unvollstaendige Ausgabe/);
});

test('grosser Kontext mit Unicode wird ohne Datenverlust innerhalb des Kontextbudgets zerlegt',async()=>{
  const h=harness('openai',{tree:[]});
  const long='Text 🧑‍💻 ä漢字 '.repeat(1200);
  const data={description:long,tasks:Array.from({length:25},(_,i)=>({id:i,title:'Aufgabe '+i}))};
  const sections=h.window.testSections(data,[]);
  assert(sections.length>10);
  const records=sections.flatMap(section=>section.data);
  assert.equal(records.filter(record=>record.path.join('.')==='description').map(record=>record.text).join(''),JSON.stringify(long));
  assert.equal(records.filter(record=>record.path[0]==='tasks').length,50);
  for(const section of sections){
    const bytes=new TextEncoder().encode(h.window.testPrompt(section)).length;
    assert(bytes+4096+1024<=8192,bytes);
    assert(section.data.length<=16);
  }
});

for(const code of ['AI_OUTPUT_TRUNCATED','AI_CONTEXT_LIMIT']){
  test(code+': teilt nur den fehlgeschlagenen Chunk und speichert keine Teilantwort',async()=>{
    const h=harness('openai',{tree:[{path:'app.js',type:'blob'}]});
    h.window.testOverrides.buildProjectKnowledgeSnapshot=()=>({github:{},a:'eins',b:'zwei',c:'drei',d:'vier'});
    let calls=0;
    h.window.LocalOllama.generate=async()=>{
      if(++calls===1)throw Object.assign(new Error('Limit'),{code});
      return {markdown:'Erfolg '+calls,model:'test'};
    };
    await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
    assert.equal(calls,6);
    assert.match(h.dialogs[0].querySelector('[data-run-log]').textContent,/halbiert/);
    assert.match(h.saved[0].payload.markdown,/Erfolg 2/);
    assert.match(h.saved[0].payload.markdown,/Erfolg 3/);
    assert.doesNotMatch(h.saved[0].payload.markdown,/Limit/);
  });
}

test('wiederholte Kuerzung endet begrenzt mit sichtbarem Fehler ohne Speicherung',async()=>{
  const h=harness('claude',{tree:[]});
  h.window.testOverrides.buildProjectKnowledgeSnapshot=()=>({github:{},description:'x'.repeat(5000)});
  let calls=0;
  h.window.LocalOllama.generate=async()=>{calls++;throw Object.assign(new Error('abgeschnitten'),{code:'AI_OUTPUT_TRUNCATED'});};
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/abgeschnitten/);
  assert(calls<=5);
  assert.equal(h.saved.length,0);
  assert.match(h.dialogs[0].querySelector('[data-run-log]').textContent,/Fehler: abgeschnitten/);
  assert.equal(h.dialogs[0].querySelector('[data-run-close]').disabled,false);
});

test('ein neuer Commit und eine neue Datei erzeugen nur wenige Abschnitte neu',async()=>{
  let commits=Array.from({length:25},(_,i)=>({sha:'sha-'+(100+i),message:'Commit '+(100+i)+' aendert Modul '+i,author:'Dev'}));
  let files=Array.from({length:200},(_,i)=>({path:'src/module'+i+'/index.js',type:'blob',size:i}));
  const h=harness('ollama',{tree:[]});
  h.window.testOverrides.buildProjectKnowledgeSnapshot=()=>({project:{title:'Demo'},
    tasks:Array.from({length:30},(_,i)=>({id:'t'+i,title:'Aufgabe '+i,status:'todo'})),github:{recentCommits:commits}});
  h.window.testOverrides.fetchGitHubJson=async url=>url.includes('/commits/')
    ?{sha:'c1',commit:{tree:{sha:'tree'}}}:{tree:files};
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const firstCalls=h.requests.length;
  assert(firstCalls>15,firstCalls);
  assert(h.requests.every(request=>!/"size"/.test(request.payload.knowledgePrompt)));
  commits=[{sha:'sha-new',message:'Neuer Commit',author:'Dev'}].concat(commits.slice(0,24));
  files=[{path:'src/aaa/new.js',type:'blob',size:1}].concat(files.map(file=>Object.assign({},file,{size:file.size+7})));
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  const newCalls=h.requests.length-firstCalls;
  assert(newCalls>=1&&newCalls<=4,'neu erzeugt: '+newCalls+' von '+firstCalls);
  assert.match(h.dialogs.at(-1).querySelector('[data-run-log]').textContent,/wiederverwendet/);
  assert(Object.keys(h.drafts.at(-1).items).every(key=>/^v2:[a-f0-9]{16}:\d+$/.test(key)));
});

test('Rohdatei wird zeilenweise systematisch den Wissensaufbau-Phasen zugeordnet',()=>{
  const {chunks,steps}=harness('ollama',{tree:[]}).window.testBuildout;
  const raw=['# Projektwissen: Demo','',
    '## Projektkontext',
    '- Zweck: Planung von Events für Agenturen (Zielgruppe: Eventagenturen)',
    '- Offene Aufgabe: Export als PDF [todo, high, fällig 2026-12-20]',
    '- Nächster Meilenstein: Beta-Release am 2026-12-15',
    '- Team: Anna (Backend), Ben (Frontend)',
    '',
    '## Technik',
    '- Express-Server mit SQLite-Datenbank, Tabellen tasks und projects',
    '- REST-API unter /api/tasks mit Token-Authentifizierung',
    '- Tests laufen mit Jest über npm test',
    '',
    '## Architektur & Tech-Stack',
    '#### Fakten','- Node.js 20 (package.json)'].join('\n');
  const list=chunks(raw);
  const context=list.find(chunk=>chunk.heading==='Projektkontext');
  assert.deepEqual(Array.from(context.steps).sort(),['goal','roadmap']);
  assert(context.facts.roadmap>=2&&context.facts.goal>=1);
  const tech=list.find(chunk=>chunk.heading==='Technik');
  for(const id of ['data','interfaces','quality'])assert(tech.steps.includes(id),id);
  assert(tech.steps.length<=4);
  assert.equal(tech.facts.quality,1);
  const area=list.find(chunk=>chunk.heading==='Architektur & Tech-Stack');
  assert.deepEqual(Array.from(area.steps),['stack']);
  assert.equal(area.facts.stack,1);
  const preamble=chunks('# Projektwissen: Demo\n- Repository: https://github.com/acme/demo\n> Grundlage: Dashboard-Daten und 3 Wissens- und Konfigurationsdateien')[0];
  assert(!preamble.steps.includes('agent'));
  assert(!chunks('## Projektkontext\n- Offene Aufgabe: Export als PDF\n- Offene Aufgabe: Import aus CSV')[0].steps.includes('agent'));
  assert.equal(steps.length,10);
});

test('Erzeugungsdialog zeigt Prozessschritte, Hinweis und passende Aktionen',async()=>{
  const h=harness('ollama',{tree:[{path:'app.js',type:'blob'}]});
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  let calls=0;
  h.window.LocalOllama.generate=async()=>{if(++calls===1)await gate;return {markdown:'- Abschnitt '+calls,model:'m'};};
  const pending=h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  const el=selector=>dialog.querySelector(selector);
  assert.match(dialog.innerHTML,/KI-Projektwissen erzeugen[^]*Demo · acme\/demo · Ollama \(lokal\) · \S+<\/p>/);
  assert.match(el('[data-run-steps]').innerHTML,/is-done[^]*Vorbereiten[^]*is-done[^]*Dateibaum[^]*is-done[^]*Commits[^]*is-done[^]*Dateien[^]*is-active" aria-current="step"[^]*KI-Abschnitte[^]*is-pending[^]*Speichern[^]*is-pending[^]*Zuordnen/);
  assert.match(el('[data-run-progress-label]').textContent,/^Schritt 5\/7 · KI erstellt die Abschnitte \(0 von 4\)$/);
  assert.equal(el('[data-run-percent]').textContent,'57 %');
  assert.equal(el('[data-run-scan]').hidden,true);
  assert.match(el('[data-run-callout]').innerHTML,/Bitte warten:[^]*Der Schritt „KI-Abschnitte“ läuft automatisch/);
  assert.equal(el('[data-run-stop]').hidden,false);
  assert.equal(el('[data-run-buildout]').hidden,true);
  assert.equal(el('[data-run-x]').disabled,true);
  release();
  await pending;
  assert.match(el('[data-run-steps]').innerHTML,/^(?:(?!is-active|is-pending)[^])*$/);
  assert.equal(el('[data-run-percent]').textContent,'100 %');
  assert.match(el('[data-run-callout]').className,/is-done/);
  assert.match(el('[data-run-callout]').innerHTML,/vollständig durchsucht: \d+ Fakten in \d+ von 10 Phasen erkannt[^]*Wissensaufbau öffnen/);
  assert.equal(el('[data-run-scan]').hidden,false);
  assert.equal((el('[data-run-scan-list]').innerHTML.match(/data-scan-step=/g)||[]).length,10);
  const scan=h.project.aiKnowledge.buildout.rawScan;
  assert(scan&&scan.sections>0&&scan.pending===scan.sections);
  assert.match(el('[data-run-scan-summary]').textContent,new RegExp('^'+scan.sections+' Abschnitt\\(e\\) · '+scan.facts+' Fakt\\(en\\) · '+scan.areas+' von 10 Phasen zugeordnet'));
  assert.equal(el('[data-run-stop]').hidden,true);
  assert.equal(el('[data-run-restart]').hidden,true);
  assert.equal(el('[data-run-tasks]').hidden,false);
  assert.equal(el('[data-run-buildout]').hidden,false);
  assert.equal(el('[data-run-x]').disabled,false);
  el('[data-run-buildout]').listeners.click();
  assert.equal(dialog.removed,true);
  assert.equal(h.dialogs.length,2);
  assert.match(h.dialogs[1].innerHTML,/data-knowledge-editor-action="mode" data-mode="buildout"/);
  for(let i=0;i<40;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.match(h.dialogs[1].querySelector('[data-buildout-sources]').innerHTML,
    new RegExp(scan.sections+' Abschnitt\\(e\\) · '+scan.pending+' neu/geändert, noch nicht eingearbeitet · zuletzt vollständig durchsucht .+ \\('+scan.facts+' Fakten in '+scan.areas+' Phasen\\)'));
  assert.match(h.dialogs[1].querySelector('[data-buildout-current]').innerHTML,/Rohdatei: \d+ Abschnitt\(e\) mit \d+ Fakt\(en\) diesem Bereich zugeordnet/);
});

test('Abbrechen im Popup beendet die Anfrage und speichert keine Datei',async()=>{
  const h=harness('ollama',{tree:[]});
  let signal;
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    signal=options.signal;
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Object.assign(new Error('Abbruch'),{name:'AbortError'}))));
  };
  const pending=h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  assert(dialog.open);
  assert.equal(dialog.querySelector('[data-run-close]').disabled,true);
  dialog.querySelector('[data-run-stop]').listeners.click();
  await assert.rejects(pending,/abgebrochen/);
  assert(signal.aborted);
  assert.match(dialog.querySelector('[data-run-callout]').innerHTML,/Pausiert:[^]*„Fortsetzen“/);
  assert.equal(dialog.querySelector('[data-run-restart]').hidden,false);
  assert.equal(dialog.querySelector('[data-run-restart-label]').textContent,'Fortsetzen');
  assert.match(dialog.querySelector('[data-run-steps]').innerHTML,/is-waiting[^]*KI-Abschnitte/);
  assert.equal(h.project.aiKnowledge.lastStatus,'stopped');
  assert.equal(h.saved.length,0);
});

test('ein Fehler beim Speichern laesst die bisherige Wissensdatei bestehen',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/old.md'};
  h.window.testOverrides.postBackendJson=async()=>{throw new Error('Speicherfehler');};
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Speicherfehler/);
  assert.equal(h.project.aiKnowledge.filePath,'data/project-knowledge/old.md');
  assert.equal(h.project.aiKnowledge.lastStatus,'error');
});

test('fertige Abschnitte werden bei KI-Ausfall auf dem Server zwischengespeichert',async()=>{
  const tree={tree:Array.from({length:101},(_,i)=>({path:'src/file'+i+'.js',type:'blob'})),truncated:false};
  const h=harness('ollama',tree);
  const generate=h.window.LocalOllama.generate;
  let calls=0;
  h.window.LocalOllama.generate=async(...args)=>{
    if(++calls===3)throw new Error('KI nicht erreichbar');
    return generate(...args);
  };
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/KI nicht erreichbar/);
  assert.equal(h.drafts.length,2);
  assert.equal(h.drafts[0].scope,'ollama|'+JSON.stringify([h.project.aiKnowledge.preferredModel])+'|https://github.com/acme/demo');
  assert.equal(h.saved.length,0);
  assert.equal(h.project.aiKnowledge.lastStatus,'error');
});

test('Fortsetzen nach einer Pause lädt weder Dateibaum noch Commits erneut und setzt beim nächsten Abschnitt fort',async()=>{
  const tree={tree:Array.from({length:101},(_,i)=>({path:'src/file'+i+'.js',type:'blob'})),truncated:false};
  const h=harness('ollama',tree);
  const generate=h.window.LocalOllama.generate;
  let calls=0,pauseAt=3;
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    if(++calls===pauseAt){
      h.dialogs[0].querySelector('[data-run-stop]').listeners.click();
      throw Object.assign(new Error('Abbruch'),{name:'AbortError'});
    }
    return generate(path,payload,options);
  };
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/abgebrochen/);
  const checkpoint=h.getResume();
  assert.equal(checkpoint.commit,'commit-123');
  assert(checkpoint.sections.length>3);
  const firstPrompts=h.requests.map(request=>request.payload.knowledgePrompt);
  assert.equal(firstPrompts.length,2);
  // Changed dashboard data and an unreachable GitHub must not matter for the resume.
  h.project.description='Geänderte Beschreibung';
  const githubBefore=h.githubRequests.length;
  h.window.testOverrides.githubFetch=async()=>{throw new Error('GitHub darf nicht erneut abgefragt werden');};
  h.window.testOverrides.fetchGitHubJson=async()=>{throw new Error('Dateibaum darf nicht erneut geladen werden');};
  pauseAt=Infinity;
  const done=await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(h.githubRequests.length,githubBefore);
  const resumedPrompts=h.requests.slice(2).map(request=>request.payload.knowledgePrompt);
  assert.equal(resumedPrompts.length,checkpoint.sections.length-2);
  assert(resumedPrompts.every(prompt=>!firstPrompts.includes(prompt)));
  assert(resumedPrompts.every(prompt=>!prompt.includes('Geänderte Beschreibung')));
  assert.match(done.markdown,/Commit: commit-123/);
  assert.match(done.markdown,/src\/file100\.js/);
  assert.equal(h.getResume(),null);
  assert.equal(h.project.aiKnowledge.lastStatus,'ready');
});

for(const nextProvider of ['claude','openai','ollama-tailscale','ollama-tailscale-2']){
  test('Fortsetzen mit '+nextProvider+' übernimmt serverseitige Abschnitte des vorherigen Modells',async()=>{
    const tree={tree:Array.from({length:80},(_,i)=>({path:'src/file'+i+'.js',type:'blob'})),truncated:false};
    const h=harness('ollama',tree);
    let calls=0;
    h.window.LocalOllama.generate=async(path,payload,options)=>{
      if(++calls===3){
        h.dialogs[0].querySelector('[data-run-stop]').listeners.click();
        throw Object.assign(new Error('Abbruch'),{name:'AbortError'});
      }
      h.requests.push({path,payload,options});
      return {markdown:'Fakt '+calls,model:options.provider+'-model'};
    };
    await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/abgebrochen/);
    const checkpoint=h.getResume();
    const first=h.requests.map(request=>request.payload.knowledgePrompt);
    h.setProvider(nextProvider);
    h.window.testOverrides.githubFetch=async()=>{throw new Error('GitHub darf nicht erneut abgefragt werden');};
    h.window.testOverrides.fetchGitHubJson=async()=>{throw new Error('Dateibaum darf nicht erneut geladen werden');};
    const result=await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
    assert.equal(h.requests.length-2,checkpoint.sections.length-2);
    assert(h.requests.slice(2).every(request=>request.options.provider===nextProvider&&!first.includes(request.payload.knowledgePrompt)));
    assert.match(result.markdown,/Fakt 1/);
    assert.match(result.markdown,new RegExp('Verwendete Modelle: .*ollama-model.*'+nextProvider+'-model'));
  });
}

test('ein zweiter Browser setzt einen auf dem Server gespeicherten Lauf fort',async()=>{
  const tree={tree:Array.from({length:80},(_,i)=>({path:'src/device'+i+'.js',type:'blob'})),truncated:false};
  const tablet=harness('ollama',tree);
  const generate=tablet.window.LocalOllama.generate;
  let calls=0;
  tablet.window.LocalOllama.generate=async(...args)=>{
    if(++calls===3){
      tablet.dialogs[0].querySelector('[data-run-stop]').listeners.click();
      throw Object.assign(new Error('Abbruch'),{name:'AbortError'});
    }
    return generate(...args);
  };
  await assert.rejects(tablet.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/abgebrochen/);
  const checkpoint=tablet.getResume();
  const desktop=harness('openai',tree);
  desktop.setResume(JSON.parse(JSON.stringify(checkpoint)));
  for(const draft of tablet.drafts)await desktop.window.testOverrides.postBackendJson('/api/project-knowledge/draft',draft);
  desktop.window.testOverrides.fetchGitHubJson=async()=>{throw new Error('Dateibaum darf nicht erneut geladen werden');};
  await desktop.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(desktop.requests.length,checkpoint.sections.length-2);
  assert.match(desktop.saved[0].payload.markdown,/Dokumentierter Abschnitt 1/);
  assert.equal(desktop.getResume(),null);
});

test('vorhandene Zwischenstände mit altem Modell-Scope bleiben beim Anbieterwechsel nutzbar',async()=>{
  const h=harness('ollama',{tree:Array.from({length:30},(_,i)=>({path:'src/f'+i,type:'blob'}))});
  let calls=0;
  const generate=h.window.LocalOllama.generate;
  h.window.LocalOllama.generate=async(...args)=>{
    if(++calls===2)throw new Error('Pause');
    return generate(...args);
  };
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Pause/);
  const checkpoint=h.getResume();
  const oldScope='ollama|["old-model"]|https://github.com/acme/demo';
  const oldItems=Object.assign({},...h.drafts.map(draft=>draft.items));
  await h.window.testOverrides.postBackendJson('/api/project-knowledge/draft',{projectId:'p1',scope:oldScope,items:oldItems});
  checkpoint.scope=oldScope;
  h.setResume(checkpoint);
  h.setProvider('claude');
  h.window.testOverrides.fetchGitHubJson=async()=>{throw new Error('Dateibaum darf nicht erneut geladen werden');};
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(h.requests.length,checkpoint.sections.length);
});

test('lange Erzeugung begrenzt Vorschau und KI-Kontext, erhält aber alle Abschnitte',async()=>{
  const h=harness('ollama',{tree:Array.from({length:180},(_,i)=>({path:'src/file'+i+'.js',type:'blob'}))});
  let count=0,maxPreview=0;
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    assert(Buffer.byteLength(payload.knowledgePrompt)+4096+1024<=8192);
    maxPreview=Math.max(maxPreview,Buffer.byteLength(h.elements['knowledge-preview-p1'].textContent));
    options.onProgress('Live '+('ä'.repeat(5000)));
    maxPreview=Math.max(maxPreview,Buffer.byteLength(h.elements['knowledge-preview-p1'].textContent));
    return {markdown:'Fakt '+(++count)+' '+('ä'.repeat(5000)),model:'m'};
  };
  const result=await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert(count>10);
  assert(maxPreview<=64*1024);
  assert(Buffer.byteLength(h.dialogs[0].querySelector('[data-run-preview]').textContent)<=64*1024);
  assert.match(result.markdown,/Fakt 1 /);
  assert.match(result.markdown,new RegExp('Fakt '+count+' '));
});

test('Speicherfehler des Zwischenstands stoppt den Lauf sichtbar vor weiteren KI-Aufrufen',async()=>{
  const h=harness('ollama',{tree:[]});
  const post=h.window.testOverrides.postBackendJson;
  h.window.testOverrides.postBackendJson=async(url,payload)=>{
    if(url==='/api/project-knowledge/draft')throw new Error('Zwischenstand nicht speicherbar');
    return post(url,payload);
  };
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Zwischenstand nicht speicherbar/);
  assert.equal(h.requests.length,1);
  assert.equal(h.saved.length,0);
});

test('nicht speicherbare Eingaben verhindern KI-Aufrufe und eine falsche Fortsetzungsmeldung',async()=>{
  const h=harness('ollama',{tree:[]});
  const post=h.window.testOverrides.postBackendJson;
  h.window.testOverrides.postBackendJson=async(url,payload)=>{
    if(url==='/api/project-knowledge/resume'&&payload.checkpoint)throw new Error('Datenträger voll');
    return post(url,payload);
  };
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Datenträger voll/);
  assert.equal(h.requests.length,0);
  assert.match(h.dialogs[0].querySelector('[data-run-log]').textContent,/Vorbereitung wird bei einem erneuten Start wiederholt/);
});

test('ein vor der Pause zu großer Abschnitt wird beim Fortsetzen direkt geteilt',async()=>{
  const h=harness('ollama',{tree:[{path:'README.md',type:'blob'}],truncated:false});
  const generate=h.window.LocalOllama.generate;
  let truncatedPrompt='',pause=true;
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    if(!truncatedPrompt){
      truncatedPrompt=payload.knowledgePrompt;
      throw Object.assign(new Error('Die KI-Antwort wurde abgeschnitten.'),{code:'AI_OUTPUT_TRUNCATED'});
    }
    if(pause){
      pause=false;
      h.dialogs[0].querySelector('[data-run-stop]').listeners.click();
      throw Object.assign(new Error('Abbruch'),{name:'AbortError'});
    }
    return generate(path,payload,options);
  };
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/abgebrochen/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.getResume().splits.length,1);
  const before=h.requests.length;
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert(h.requests.slice(before).every(request=>request.payload.knowledgePrompt!==truncatedPrompt));
  assert.equal(h.getResume(),null);
});

test('Projektwissen ist in der KI-Aufbereitung auf Admins beschraenkt',()=>{
  const h=harness('ollama',{tree:[]});
  h.window.AuthManager.getMode=()=> 'employee';
  assert.throws(()=>h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Nur Administratoren/);
  assert.equal(h.requests.length,0);
  assert.equal(h.saved.length,0);
});

test('KI-Ergaenzungen beruecksichtigen den Bereich und begrenzen Unicode-Wissen ohne Kontextueberlauf',()=>{
  const h=harness('ollama',{tree:[]});
  const existing=('Anfang 🧑‍💻 '.repeat(1000))+'Ende des Projektwissens';
  const result=h.window.testBuildKnowledgeContinuationPrompt(
    h.project,'Fehleranalyse','Reproduktionsschritte und Hypothesen','Fehler seit dem Release',existing
  );
  assert.equal(result.truncated,true);
  assert.match(result.prompt,/Fehleranalyse/);
  assert.match(result.prompt,/Reproduktionsschritte und Hypothesen/);
  assert.match(result.prompt,/Fehler seit dem Release/);
  assert.match(result.prompt,/gekuerzt/);
  assert.match(result.prompt,/Ende des Projektwissens/);
  assert(Buffer.byteLength(result.prompt,'utf8')+2048+1024<=8192);
});

test('Admin-Editor fuegt einen pruefbaren Entwurf ein und speichert erst nach Klick',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  const area=dialog.querySelector('[data-knowledge-area]');
  const markdown=dialog.querySelector('[data-knowledge-markdown]');
  area.value='errors';
  markdown.value='# Bisheriges Wissen';
  const click=(action)=>dialog.listeners.click({
    target:{closest:()=>({getAttribute:()=>action})}
  });
  click('generate');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(markdown.value,/## KI-Ergaenzung: Fehleranalyse/);
  assert.match(markdown.value,/Dokumentierter Abschnitt/);
  assert.equal(h.saved.length,0);
  click('save');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.saved[0].url,'/api/project-knowledge');
  assert.match(h.saved[0].payload.markdown,/KI-Ergaenzung: Fehleranalyse/);
  assert.equal(h.project.aiKnowledge.filePath,'data/project-knowledge/p1.md');
});

test('Separate Dokumente überschreiben die Rohdatei nicht und ungespeicherte Eingaben bleiben erhalten',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohdatei\n');
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0], markdown=dialog.querySelector('[data-knowledge-markdown]');
  const status=dialog.querySelector('[data-knowledge-editor-status]');
  const click=(action,extra={})=>dialog.listeners.click({target:{closest:()=>({
    getAttribute:name=>name==='data-knowledge-editor-action'?action:extra[name]
  })}});
  markdown.value='# Separates Dokument\n';
  dialog.querySelector('[data-knowledge-doc-name]').value='Analyse';
  click('save-document');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.project.infoHub.attachments[0].name,'Analyse.md');
  assert.equal(h.documentHistory[0].markdown,'# Separates Dokument\n');
  assert.equal(decodeURIComponent(h.project.infoHub.attachments[0].dataUrl.split(',')[1]),'# Separates Dokument\n');
  click('save');
  assert.equal(h.saved.length,0);
  assert.match(status.textContent,/Separate Dokumente/);
  markdown.value='Ungespeicherte Änderung';
  h.window.confirm=()=>false;
  click('load-raw');
  assert.equal(markdown.value,'Ungespeicherte Änderung');
  h.window.confirm=()=>true;
  click('load-raw');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(markdown.value,'# Rohdatei\n');
});

test('Nicht bestätigte Dokumentspeicherung wird als Fehler angezeigt',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('Rohwissen');
  h.window.DataLayer.waitForProjectSave=()=>Promise.resolve(false);
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  dialog.querySelector('[data-knowledge-markdown]').value='Dokumentinhalt';
  dialog.listeners.click({target:{closest:()=>({getAttribute:()=> 'save-document'})}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(dialog.querySelector('[data-knowledge-editor-status]').textContent,/nicht gespeichert/);
  dialog.listeners.click({target:{closest:()=>({getAttribute:()=> 'save'})}});
  assert.equal(h.saved.length,0);
});

test('Entfernte KI-Dokumente werden vorher gesichert und können als neues Dokument geladen werden',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('Rohwissen');
  h.project.infoHub={attachments:[{id:'d1',kind:'ki-dokument',name:'Analyse.md',size:4,dataUrl:'data:text/markdown,Alt!'}]};
  h.window.testRemoveAttachment('p1','d1');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.project.infoHub.attachments.length,0);
  assert.equal(h.documentHistory[0].markdown,'Alt!');
  h.window.testOverrides.backupFetch=async()=>({ok:true,json:async()=>({documents:[{id:'d1',name:'Analyse.md'}]})});
  h.window.testOverrides.historyFetch=async url=>({ok:true,json:async()=>
    url.includes('&revision=')?{markdown:'Alt!'}:{versions:[{id:'revision-1'}]}});
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  assert.match(dialog.querySelector('[data-knowledge-orphans]').innerHTML,/Analyse.md/);
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>({
    'data-knowledge-editor-action':'restore-document-backup','data-document-id':'d1','data-document-name':'Analyse.md'
  })[name]})}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(dialog.querySelector('[data-knowledge-markdown]').value,'Alt!');
  assert.equal(dialog.querySelector('[data-knowledge-doc-name]').value,'Analyse');
  dialog.listeners.click({target:{closest:()=>({getAttribute:()=> 'save-document'})}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.project.infoHub.attachments[0].name,'Analyse.md');
  assert.equal(h.saved.length,0);
});

test('Frühere Dokumentstände werden getrennt von der Rohdatei wiederhergestellt',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('Rohwissen');
  h.project.infoHub={attachments:[{id:'d1',kind:'ki-dokument',name:'Analyse.md',size:3,dataUrl:'data:text/markdown,Neu'}]};
  h.window.testOverrides.historyFetch=async url=>({ok:true,json:async()=>
    url.includes('&revision=')?{markdown:'Alt'}:{versions:[{id:'rev-1',createdAt:'2026-01-01'}]}});
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0], markdown=dialog.querySelector('[data-knowledge-markdown]');
  const click=(action,extra={})=>dialog.listeners.click({target:{closest:()=>({
    getAttribute:name=>name==='data-knowledge-editor-action'?action:extra[name]
  })}});
  click('load-document',{'data-document-id':'d1'});
  await new Promise(resolve=>setImmediate(resolve));
  click('load-revision',{'data-revision':'rev-1'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(markdown.value,'Alt');
  click('save-document');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.documentHistory[0].previousMarkdown,'Neu');
  assert.equal(h.documentHistory[0].markdown,'Alt');
  assert.equal(h.project.infoHub.attachments[0].dataUrl,'data:text/markdown;charset=utf-8,Alt');
  assert.equal(h.saved.length,0);
});

test('Separate Dokumente benötigen eine vorhandene Rohdatei',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  dialog.querySelector('[data-knowledge-markdown]').value='Noch ungespeichertes Wissen';
  dialog.listeners.click({target:{closest:()=>({getAttribute:()=> 'save-document'})}});
  assert.match(dialog.querySelector('[data-knowledge-editor-status]').textContent,/zuerst das Rohprojektwissen speichern/);
  assert.equal(h.documentHistory.length,0);
});

test('Ein früherer Rohstand wird erst nach Bestätigung mit Konfliktschutz wiederhergestellt',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('Aktueller Stand');
  h.window.testOverrides.historyFetch=async url=>({ok:true,json:async()=>
    url.includes('&revision=')?{markdown:'Alter Stand'}:{versions:[{id:'rev-1',createdAt:'2026-01-01'}]}});
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0], markdown=dialog.querySelector('[data-knowledge-markdown]');
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>({
    'data-knowledge-editor-action':'load-revision','data-revision':'rev-1'
  })[name]})}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(markdown.value,'Alter Stand');
  assert.equal(h.saved.length,0);
  dialog.listeners.click({target:{closest:()=>({getAttribute:()=> 'save'})}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.saved[0].payload.expectedMarkdown,'Aktueller Stand');
  assert.equal(h.saved[0].payload.markdown,'Alter Stand');
});

test('Der Wissenseditor bleibt Nicht-Admins verborgen',()=>{
  const h=harness('ollama',{tree:[]});
  h.window.AuthManager.getMode=()=> 'employee';
  h.window.testOpenProjectKnowledgeEditor('p1');
  assert.equal(h.dialogs.length,0);
  assert.match(h.notifications[0],/Nur Administratoren/);
});

test('Dialogabschnitte bewahren den gesamten Unicode-Inhalt und Quellzeilen',()=>{
  const h=harness('ollama',{tree:[]});
  const text=('Überschrift 🧑‍💻\n'+'Fakten und Details\n'.repeat(150)).repeat(3);
  const chunks=h.window.testSplitKnowledgeForChat(text);
  assert(chunks.length>1);
  assert.equal(chunks.map(chunk=>chunk.text).join(''),text);
  for(const chunk of chunks){
    assert(Buffer.byteLength(chunk.text,'utf8')<=3000);
    const before=text.slice(0,text.indexOf(chunk.text));
    if(text.indexOf(chunk.text)===text.lastIndexOf(chunk.text))assert.equal(chunk.line,1+(before.match(/\n/g)||[]).length);
  }
  const sources=h.window.testKnowledgeChatSources(chunks[0]);
  const answer=h.window.testParseKnowledgeChatAnswer(JSON.stringify({found:true,answer:'Fakt',sourceIds:[2]}),sources);
  assert.equal(answer.quotes[0].text,text.slice(answer.quotes[0].start,answer.quotes[0].start+answer.quotes[0].text.length));
  assert.equal(answer.quotes[0].line,1+(text.slice(0,answer.quotes[0].start).match(/\n/g)||[]).length);
  assert.throws(()=>h.window.testParseKnowledgeChatAnswer(JSON.stringify({found:true,answer:'Fakt',sourceIds:[999]}),sources),/ungültige Quellenkennung/);
  assert.throws(()=>h.window.testParseKnowledgeChatAnswer(JSON.stringify({found:true,answer:'Fakt',sourceIds:[]}),sources),/Quellenangabe/);
});

test('Dialogbudget berücksichtigt JSON-Escaping und Gesprächskontext',()=>{
  const h=harness('ollama',{tree:[]});
  const history=[{frage:'Ä'.repeat(200),antwort:'"'.repeat(400)}];
  const question='Frage '.repeat(100);
  const available=Math.min(2000,Math.floor((8192-2048-1024-Buffer.byteLength(h.window.testKnowledgeChatPrompt(question,history,[]),'utf8'))/2));
  const text='"\n\\'.repeat(3000);
  const chunks=h.window.testSplitKnowledgeForChat(text,available);
  assert.equal(chunks.map(chunk=>chunk.text).join(''),text);
  for(const chunk of chunks){
    const prompt=h.window.testKnowledgeChatPrompt(question,history,h.window.testKnowledgeChatSources(chunk));
    assert(Buffer.byteLength(prompt,'utf8')+2048+1024<=8192);
  }
  const manyLines='a\n'.repeat(3000);
  for(const chunk of h.window.testSplitKnowledgeForChat(manyLines,available)){
    const prompt=h.window.testKnowledgeChatPrompt(question,history,h.window.testKnowledgeChatSources(chunk));
    assert(Buffer.byteLength(prompt,'utf8')+2048+1024<=8192);
  }
});

test('Ungültige Quellenkennungen werden erneut angefordert und durch Originaltext ersetzt',async()=>{
  const h=harness('ollama',{tree:[]});
  const calls=[];
  h.window.LocalOllama.generate=async(path,payload)=>{
    calls.push(payload.promptConfig.temperature);
    return {markdown:JSON.stringify(calls.length===1
      ?{found:true,answer:'Fehler',sourceIds:[99]}
      :{found:true,answer:'Antwort',sourceIds:[1]})};
  };
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  dialog.querySelector('[data-knowledge-markdown]').value='Original mit Zeilenumbruch\nund <Markierung>.';
  dialog.querySelector('[data-knowledge-chat-question]').value='Was steht dort?';
  dialog.listeners.click({target:{closest:()=>({getAttribute:()=> 'chat-send'})}});
  await new Promise(resolve=>setImmediate(resolve));
  const html=dialog.querySelector('[data-knowledge-chat-messages]').innerHTML;
  assert.deepEqual(calls,[0.2,0]);
  assert.match(html,/Antwort/);
  assert.match(html,/Original mit Zeilenumbruch\nund &lt;Markierung&gt;\./);
  assert.doesNotMatch(html,/Fehler/);
});

test('Projektwissen-Dialog belegt Antworten, führt Anschlussfragen und schützt geänderten Editorstand',async()=>{
  const h=harness('ollama',{tree:[]});
  const prompts=[];
  const options=[];
  h.window.LocalOllama.generate=async(path,payload,requestOptions)=>{
    prompts.push(payload.knowledgePrompt);
    options.push(requestOptions);
    return {markdown:JSON.stringify({found:true,answer:'Die Entscheidung war A.',sourceIds:[1]})};
  };
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0], markdown=dialog.querySelector('[data-knowledge-markdown]');
  const question=dialog.querySelector('[data-knowledge-chat-question]');
  const messages=dialog.querySelector('[data-knowledge-chat-messages]');
  const status=dialog.querySelector('[data-knowledge-chat-status]');
  const click=action=>dialog.listeners.click({target:{closest:()=>({getAttribute:()=>action})}});
  markdown.value='# Wissen\nEntscheidung A\n';
  question.value='Was wurde entschieden?';
  click('chat-send');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(messages.innerHTML,/Entscheidung A/);
  assert.match(messages.innerHTML,/Zeile 1/);
  assert.equal(typeof options[0].onProgress,'function');
  assert.equal(options[0].signal.aborted,false);
  let selection;
  markdown.focus=()=>{};
  markdown.setSelectionRange=(start,end)=>{selection=[start,end];};
  markdown.scrollIntoView=()=>{};
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>({
    'data-knowledge-editor-action':'chat-source','data-start':'9','data-length':'14'
  })[name]})}});
  assert.deepEqual(selection,[9,23]);
  assert.match(status.textContent,/Alle 1 Abschnitte/);
  assert.equal(h.saved.length,0);
  question.value='Warum?';
  click('chat-send');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(prompts[1],/Was wurde entschieden/);
  markdown.value+='Neuer Fakt';
  question.value='Und jetzt?';
  click('chat-send');
  assert.match(status.textContent,/neues Gespräch/);
  assert.equal(prompts.length,2);
  click('chat-clear');
  question.value='Was nun?';
  click('chat-send');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(prompts.length,3);
  assert.doesNotMatch(prompts[2],/Was wurde entschieden/);
});

test('Projektwissen-Dialog prüft alle Abschnitte und verknüpft belegte Quellen',async()=>{
  const h=harness('ollama',{tree:[]});
  const requests=[];
  h.window.LocalOllama.generate=async(path,payload)=>{
    requests.push(payload.knowledgePrompt);
    const data=JSON.parse(payload.knowledgePrompt.slice(payload.knowledgePrompt.indexOf('\n{')+1));
    const selected=data.quellen.filter(source=>/Entscheidung A|Grund B/.test(source.text));
    const both=selected.length===2;
    return {markdown:JSON.stringify(selected.length
      ?{found:true,answer:both?'A hängt mit B zusammen.':'Fundstelle',sourceIds:selected.map(source=>source.id)}
      :{found:false})};
  };
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0], markdown=dialog.querySelector('[data-knowledge-markdown]');
  markdown.value='Entscheidung A\n'+'x'.repeat(2800)+'\n'+'y'.repeat(400)+' Grund B';
  dialog.querySelector('[data-knowledge-chat-question]').value='Warum A?';
  dialog.listeners.click({target:{closest:()=>({getAttribute:()=> 'chat-send'})}});
  await new Promise(resolve=>setImmediate(resolve));
  const html=dialog.querySelector('[data-knowledge-chat-messages]').innerHTML;
  assert(requests.length>=3);
  assert.match(html,/A hängt mit B zusammen/);
  assert.match(html,/Grund B/);
  assert.match(html,/Im Editor anzeigen/);
  assert(requests.every(prompt=>Buffer.byteLength(prompt,'utf8')+2048+1024<=8192));
});

test('Projektwissen-Dialog verwirft unbelegte und abgebrochene Antworten',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0], markdown=dialog.querySelector('[data-knowledge-markdown]');
  const question=dialog.querySelector('[data-knowledge-chat-question]');
  const messages=dialog.querySelector('[data-knowledge-chat-messages]');
  const status=dialog.querySelector('[data-knowledge-chat-status]');
  const click=action=>dialog.listeners.click({target:{closest:()=>({getAttribute:()=>action})}});
  markdown.value='Nur dieser Fakt.'; question.value='Was ist bekannt?';
  h.window.LocalOllama.generate=async()=>({markdown:JSON.stringify({found:true,answer:'Falsch',sourceIds:[999]})});
  click('chat-send');
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(status.textContent,/ungültige Quellenkennung/);
  assert.doesNotMatch(messages.innerHTML,/Falsch/);
  let finish;
  h.window.LocalOllama.generate=()=>new Promise(resolve=>{finish=resolve;});
  click('chat-send');
  await new Promise(resolve=>setImmediate(resolve));
  click('chat-stop');
  finish({markdown:JSON.stringify({found:true,answer:'Fakt',sourceIds:[1]})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(status.textContent,/Abgebrochen/);
  assert.doesNotMatch(messages.innerHTML,/Fakt/);
});

test('KI-Werkbank verteilt das Kontextbudget fair und überträgt keine Secrets',()=>{
  const h=harness('ollama',{tree:[]});
  h.project.infoHub={
    attachments:[
      {id:'a1',name:'deploy.md',type:'text/markdown',size:20,dataUrl:'data:text/markdown;base64,'+Buffer.from('# Deploy\nÜber SSH').toString('base64')},
      {id:'a2',name:'bild.png',type:'image/png',size:10,dataUrl:'data:image/png;base64,AAAA'}
    ],
    notes:[{id:'n1',title:'Merker',text:'Port 8080'}],links:[],secrets:[{id:'s1',label:'Token',value:'geheim'}],
    scratchpad:'',envText:'API_KEY=geheim'
  };
  const sources=h.window.testCollectKnowledgeContextSources(h.project);
  assert.deepEqual(Array.from(sources,source=>source.id),['attachment:a1','note:n1']);
  assert.equal(sources[0].read(),'# Deploy\nÜber SSH');
  const built=h.window.testBuildKnowledgeWorkbenchPrompt({project:h.project,instruction:'Fasse zusammen',
    input:{label:'Editor',text:'x'.repeat(20000)},contexts:[{label:'deploy.md',text:sources[0].read()}],maxBytes:5120});
  assert(new TextEncoder().encode(built.prompt).length<=5120);
  assert.match(built.prompt,/# Deploy\nÜber SSH/);
  assert.deepEqual(Array.from(built.truncated),['Arbeitsgrundlage: Editor']);
  assert.doesNotMatch(built.prompt,/geheim/);
  assert.throws(()=>h.window.testBuildKnowledgeWorkbenchPrompt({project:h.project,instruction:'x',input:null,contexts:[]}),/Arbeitsgrundlage/);
});

test('Eingesortierte Erkenntnisse landen geprüft in den Projektablagen',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.infoHub={attachments:[],notes:[],links:[{id:'l0',url:'https://alt.example'}],secrets:[],scratchpad:'Alt',envText:'PORT=1\nDEBUG=0\n'};
  const items=h.window.testParseKnowledgeInsights('```json\n'+JSON.stringify({items:[
    {target:'note',title:'Server',text:'Läuft auf Hetzner'},
    {target:'link',title:'Prod',url:'https://app.example',kind:'deployment'},
    {target:'link',title:'Kaputt',url:'ftp://x'},
    {target:'link',title:'Doppelt',url:'https://alt.example'},
    {target:'env',key:'PORT',value:'8080'},
    {target:'env',key:'NAME',value:'mit leerzeichen'},
    {target:'secret',title:'DB',value:'pw',kind:'login'},
    {target:'scratchpad',text:'Backup klären'},
    {target:'unbekannt',text:'x'}
  ]})+'\n```');
  assert.deepEqual(Array.from(items,item=>item.target),['note','link','link','env','env','secret','scratchpad']);
  const counts=await h.window.testStoreKnowledgeInsights('p1',items);
  const hub=h.project.infoHub;
  assert.equal(hub.notes[0].text,'Läuft auf Hetzner');
  assert.deepEqual(Array.from(hub.links,link=>link.url),['https://alt.example','https://app.example']);
  assert.equal(hub.envText,'PORT=8080\nDEBUG=0\nNAME="mit leerzeichen"\n');
  assert.equal(hub.secrets[0].category,'login');
  assert.match(hub.scratchpad,/^Alt\n\n--- KI-Erkenntnisse .*\nBackup klären$/);
  assert.equal(counts.link,1);
  assert.equal(counts.env,2);
  assert.throws(()=>h.window.testParseKnowledgeInsights('keine Daten'),/keine gueltige Einsortierung/);
});

test('KI-Werkbank setzt abgeschnittene Antworten fort und hält das Kontextbudget ein',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen\n'+'Kontext '.repeat(2000));
  const prompts=[];
  const promptConfigs=[];
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    prompts.push(payload.knowledgePrompt);
    promptConfigs.push(payload.promptConfig);
    if(prompts.length===1){
      options.onProgress('# Ergebnis\n\n## Erster Teil\nVollständig.\n\n## Zweiter Teil\nUnvollst');
      throw Object.assign(new Error('Die Ollama-Antwort wurde abgeschnitten.'),{code:'AI_OUTPUT_TRUNCATED'});
    }
    if(prompts.length===2){
      options.onProgress('## Zweiter Teil\nWeiter geht es.\n\n## Dritter Teil\nUnvollst');
      throw Object.assign(new Error('Die KI-Antwort wurde abgeschnitten.'),{code:'AI_OUTPUT_TRUNCATED'});
    }
    return {markdown:'## Dritter Teil\nAbgeschlossen.'};
  };
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0],q=selector=>dialog.querySelector(selector);
  q('[data-knowledge-workbench-instruction]').value='Erstelle ein ausführliches Dokument';
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'workbench-run':null})}});
  for(let i=0;i<10;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(prompts.length,3);
  assert(promptConfigs.every(config=>config.maxTokens===4096&&config.contextTokens===262144));
  assert(prompts.every(prompt=>new TextEncoder().encode(prompt).length<=5120));
  assert.match(prompts[1],/Fortsetzung \(Teil 2\)/);
  assert.match(prompts[2],/Weiter geht es/);
  assert.equal(q('[data-knowledge-answer]').value,
    '# Ergebnis\n\n## Erster Teil\nVollständig.\n\n## Zweiter Teil\nWeiter geht es.\n\n## Dritter Teil\nAbgeschlossen.');
});

test('KI-Werkbank behält die vorherige Antwort bei fehlgeschlagener Fortsetzung',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0],q=selector=>dialog.querySelector(selector);
  const click=()=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'workbench-run':null})}});
  q('[data-knowledge-workbench-instruction]').value='Bearbeiten';
  click();
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  const answer=q('[data-knowledge-answer]');
  assert.equal(answer.value,'Dokumentierter Abschnitt 1');
  let calls=0;
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    calls++;
    options.onProgress('Einzelne unvollständige Zeile');
    throw Object.assign(new Error('abgeschnitten'),{code:'AI_OUTPUT_TRUNCATED'});
  };
  click();
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,1);
  assert.equal(answer.value,'Dokumentierter Abschnitt 1');
  assert.match(q('[data-knowledge-workbench-status]').textContent,/nicht vollständig fortgesetzt/);
});

test('KI-Werkbank nutzt gewählte Dateien, verkettet Antworten und legt Ergebnisse ab',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  h.project.infoHub={attachments:[{id:'a1',name:'notizen.txt',type:'text/plain',size:12,dataUrl:'data:text/plain,Kontextinhalt'}],
    notes:[],links:[],secrets:[],scratchpad:'',envText:''};
  h.window.testOpenProjectKnowledgeEditor('p1');
  await new Promise(resolve=>setImmediate(resolve));
  const dialog=h.dialogs[0];
  const q=selector=>dialog.querySelector(selector);
  const click=(action,extra={})=>dialog.listeners.click({target:{closest:()=>({
    getAttribute:name=>name==='data-knowledge-editor-action'?action:extra[name]})}});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  assert.match(q('[data-knowledge-context-list]').innerHTML,/notizen\.txt/);
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-knowledge-context',
    getAttribute:()=> 'attachment:a1',checked:true}});
  q('[data-knowledge-workbench-instruction]').value='Fasse zusammen';
  click('workbench-run');
  await flush();
  assert.match(h.requests[0].payload.knowledgePrompt,/# Rohwissen/);
  assert.match(h.requests[0].payload.knowledgePrompt,/Kontextdatei: notizen\.txt ===\nKontextinhalt/);
  const answer=q('[data-knowledge-answer]');
  assert.equal(answer.value,'Dokumentierter Abschnitt 1');
  click('answer-continue');
  assert.equal(q('[data-knowledge-workbench-source]').value,'answer');
  q('[data-knowledge-workbench-instruction]').value='Kürzen';
  click('workbench-run');
  await flush();
  assert.match(h.requests[1].payload.knowledgePrompt,/Vorherige KI-Antwort ===\nDokumentierter Abschnitt 1/);
  assert.equal(answer.value,'Dokumentierter Abschnitt 2');
  click('answer-back');
  assert.equal(answer.value,'Dokumentierter Abschnitt 1');
  q('[data-knowledge-store-target]').value='note';
  q('[data-knowledge-store-name]').value='Kurzfassung';
  click('store-answer');
  await flush();
  assert.equal(h.project.infoHub.notes[0].title,'Kurzfassung');
  assert.equal(h.project.infoHub.notes[0].text,'Dokumentierter Abschnitt 1');
  assert.equal(h.saved.length,0);

  h.window.LocalOllama.generate=async()=>({markdown:JSON.stringify({items:[
    {target:'knowledge',title:'Hosting',text:'Läuft auf Hetzner'},{target:'secret',title:'DB',value:'pw'}]})});
  click('answer-insights');
  await flush();
  assert.match(q('[data-knowledge-insights]').innerHTML,/Hosting/);
  assert.doesNotMatch(q('[data-knowledge-insights]').innerHTML,/>pw</);
  click('insights-store');
  await flush();
  assert.match(q('[data-knowledge-markdown]').value,/## KI-Erkenntnisse .*\n\n### Hosting\n\nLäuft auf Hetzner/);
  assert.equal(h.project.infoHub.secrets.length,0);
});

test('Projektwissen-Aktionen lesen Formularfelder aus dem angeklickten Bereich (Dashboard-Spiegel ohne IDs)',()=>{
  const h=harness('ollama',{tree:[]});
  h.project.infoHub={attachments:[],notes:[],links:[],secrets:[],scratchpad:'',envText:''};
  const fields={'note-title':{value:'Dashboard-Notiz'},'note-text':{value:'Vom Dashboard erfasst'},'env-text':{value:'PORT=1'}};
  const root={querySelector:selector=>fields[selector.match(/data-hub-field="([^"]+)"/)[1]]||null};
  const button=action=>({dataset:{action,id:'p1'},closest:selector=>selector==='.project-infohub'?root:null});
  assert.equal(h.window.testHandleInfoHubAction(button('add-note'),'add-note','p1'),true);
  assert.equal(h.window.testHandleInfoHubAction(button('save-env'),'save-env','p1'),true);
  assert.equal(h.project.infoHub.notes[0].title,'Dashboard-Notiz');
  assert.equal(h.project.infoHub.notes[0].text,'Vom Dashboard erfasst');
  assert.equal(h.project.infoHub.envText,'PORT=1');
  assert.equal(h.window.testHandleInfoHubAction(button('save-hosting'),'save-hosting','p1'),false);
});

test('Wissensaufbau liest das Antwortformat robust und erkennt Rückfragen',()=>{
  const {parse}=harness('ollama',{tree:[]}).window.testBuildout;
  const result=parse('Vorspann\n=== DOKUMENT ===\n```markdown\n# Projektziel\n\nInhalt\n```\n===ZUSAMMENFASSUNG===\nZiel ist klar.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\n- Wer nutzt das System? | Zielgruppe fehlt\n- keine');
  assert.equal(result.document,'# Projektziel\n\nInhalt');
  assert.equal(result.summary,'Ziel ist klar.');
  assert.deepEqual(JSON.parse(JSON.stringify(result.questions)),[{question:'Wer nutzt das System?',reason:'Zielgruppe fehlt'}]);
  assert.equal(result.complete,false);
  assert.equal(parse('===DOKUMENT===\n# A\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine').complete,true);
  assert.equal(parse('===DOKUMENT===\n# A\n===STATUS===\nunvollständig\n===RUECKFRAGEN===\nkeine').complete,false);
  assert.throws(()=>parse('Nur Freitext'),/kein Bereichsdokument im erwarteten Format geliefert\. Antwortbeginn: „Nur Freitext“/);
});

test('Wissensaufbau akzeptiert abweichende Markierungen, fehlende DOKUMENT-Zeile und "keine Änderungen"',()=>{
  const {parse}=harness('ollama',{tree:[]}).window.testBuildout;
  const bold=parse('**===DOKUMENT===**\n# Ziel\n\n## Zweck\nApp\n## ===ZUSAMMENFASSUNG===\nKlar.\n=== STATUS: === vollständig\n**=== Rückfragen ===**\nkeine');
  assert.equal(bold.document,'# Ziel\n\n## Zweck\nApp');
  assert.equal(bold.summary,'Klar.');
  assert.equal(bold.complete,true);
  const unmarked=parse('<think>Format ===DOKUMENT=== überlegen</think>\nHier ist das Dokument:\n\n# Ziel\n\n## Zweck\nApp\n\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nunvollständig\n===RÜCKFRAGEN===\n- Wer nutzt es? | fehlt');
  assert.equal(unmarked.document,'# Ziel\n\n## Zweck\nApp');
  assert.equal(unmarked.questions.length,1);
  assert.equal(parse('```markdown\n# Ziel\n\n## Zweck\nNur Markdown\n```').document,'# Ziel\n\n## Zweck\nNur Markdown');
  assert.equal(parse('Keine Änderungen.\n===ZUSAMMENFASSUNG===\nUnverändert.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine',{allowEmpty:true}).document,'');
  assert.throws(()=>parse('keine Änderungen'),/kein Bereichsdokument/);
  assert.equal(parse('===DOKUMENT===\n## Status\nIn Arbeit\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine').document,'## Status\nIn Arbeit');
});

test('Wissensaufbau hält das Kontextbudget ein und überträgt Antworten, aber keine Secrets',()=>{
  const h=harness('ollama',{tree:[]});
  const {prompt,ensure,steps,catalog,select}=h.window.testBuildout;
  h.project.infoHub={attachments:[],notes:[],links:[],secrets:[{id:'s',value:'geheim-123'}],scratchpad:'',envText:'TOKEN=geheim-456'};
  const buildout=ensure({});
  buildout.steps.goal.answers.push({question:'Zielgruppe?',answer:'Eventagenturen'});
  buildout.steps.stack.summary='Node.js mit SQLite.';
  const sources=select(catalog({project:h.project,rawMarkdown:'## Projektziel und Zweck\n'+'ä'.repeat(9000)}),'goal',4);
  const built=prompt({project:h.project,step:steps[0],buildout,sources,stepDocument:'# Projektziel\nAlt',maxBytes:5120});
  assert(new TextEncoder().encode(built.prompt).length<=5120);
  assert.match(built.prompt,/Eventagenturen/);
  assert.match(built.prompt,/# Projektziel\nAlt/);
  assert.match(built.prompt,/Node\.js mit SQLite/);
  assert.match(built.prompt,/Quelle: Rohprojektwissen › Projektziel und Zweck \(Teil 1\/\d+\)/);
  assert.match(built.prompt,/===RÜCKFRAGEN===/);
  assert.deepEqual(Array.from(built.truncated),[]);
  assert.doesNotMatch(built.prompt,/geheim/);
});

test('Wissensaufbau kürzt das bisherige Bereichsdokument nie mitten im Text und mischt Antworten verlustfrei ein',()=>{
  const h=harness('ollama',{tree:[]});
  const {prompt,ensure,steps,merge}=h.window.testBuildout;
  const buildout=ensure({});
  const long=n=>Array.from({length:n},(_,i)=>'- Fakt '+i+' '+'x'.repeat(60)).join('\n');
  const previous='# Projektziel & Umfang\nEinleitung\n\n## Zweck\n'+long(40)+'\n\n## Zielgruppe\nAgenturen\n\n## Offene Punkte\n- Budget?';
  const built=prompt({project:h.project,step:steps[0],buildout,sources:[],stepDocument:previous,maxBytes:3000});
  assert.doesNotMatch(built.prompt,/gekuerzt/);
  assert.match(built.prompt,/## Zweck\n\[Inhalt vorhanden, nicht mitgesendet\]/);
  assert.match(built.prompt,/## Zielgruppe\nAgenturen/);
  assert.match(built.prompt,/## Offene Punkte\n- Budget\?/);
  const answer='## Zielgruppe\nEventagenturen und Messen\n\n## Zweck\n- Neuer Fakt\n\n## Offene Punkte\nKeine.\n\n## Erfolgskriterien\n- 100 Nutzer';
  const merged=merge(previous,answer,built.documentPlan.visibleKeys);
  assert.match(merged.markdown,/^# Projektziel & Umfang\nEinleitung/);
  assert.match(merged.markdown,/- Fakt 39 x+\n- Neuer Fakt/);
  assert.match(merged.markdown,/## Zielgruppe\nEventagenturen und Messen/);
  assert.doesNotMatch(merged.markdown,/Budget\?/);
  assert.match(merged.markdown,/## Erfolgskriterien\n- 100 Nutzer$/);
  assert.deepEqual({...merged.stats},{replaced:2,extended:1,added:1,unchanged:0,deduplicated:0,updated:0,conflicts:0});
  assert.equal(merge(previous,'keine Änderungen',built.documentPlan.visibleKeys).markdown,previous);
  assert.match(merge(previous,'## Zielgruppe\nB2B',['zielgruppe']).markdown,/## Zielgruppe\nAgenturen\nB2B/);
});

test('Wissensaufbau begrenzt auch sehr viele und sehr lange Dokumentüberschriften',()=>{
  const h=harness('ollama',{tree:[]});
  const {prompt,ensure,steps,merge}=h.window.testBuildout;
  const previous='# Projektziel\n\n'+Array.from({length:200},(_,i)=>'## Abschnitt '+i+' '+('ü'.repeat(100))+'\n- Fakt '+i).join('\n\n');
  const built=prompt({project:h.project,step:steps[0],buildout:ensure({}),sources:[],stepDocument:previous,maxBytes:5120});
  assert(Buffer.byteLength(built.prompt)<=5120);
  assert.equal(built.documentPlan.complete,false);
  assert.match(merge(previous,'## Neuer Bereich\n- Neuer Fakt',built.documentPlan.visibleKeys).markdown,/- Fakt 199/);
  const duplicates='# Projektziel\n\n## Gleich\nKurz\n\n## Gleich\n'+('x'.repeat(10000));
  const repeated=prompt({project:h.project,step:steps[0],buildout:ensure({}),sources:[],stepDocument:duplicates,maxBytes:3000});
  assert(Buffer.byteLength(repeated.prompt)<=3000);
  assert(!Array.from(repeated.documentPlan.visibleKeys).includes('gleich'));
});

test('Wissensaufbau verarbeitet übergroße Projektinformationen und Antworten vollständig in verbundenen Portionen',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  const answer='Anfang '+('ä'.repeat(3000))+' Ende';
  h.project.hosting={url:'https://example.test/'+('x'.repeat(15000))};
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md',buildout:{steps:{goal:{
    answers:[{question:'Welche Details?',answer}]
  }}}};
  h.setKnowledge('# Rohwissen');
  const prompts=[];
  h.window.LocalOllama.generate=async(_path,payload)=>{
    prompts.push(payload.knowledgePrompt);
    const n=prompts.length;
    return {markdown:'===DOKUMENT===\n'+(n===1?'# Projektziel & Umfang\n\n':'')+'## Abschnitt'+n+'\n- Inhalt'+n
      +'\n===ZUSAMMENFASSUNG===\nStand '+n+'.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'};
  };
  const flush=async()=>{for(let i=0;i<200;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert(prompts.length>5);
  assert(prompts.every(prompt=>Buffer.byteLength(prompt)<=8192-2048-1024));
  const fragments=prompts.map(prompt=>prompt.match(/=== Quelle: Antwort 1 \(Teil \d+\/\d+\) ===\n([\s\S]*?)\n=== Ende ===/))
    .filter(Boolean).map(match=>match[1].replace(/^Kontext vom Ende des vorigen Teils:\n[\s\S]*?\n\nFortsetzung:\n/,''));
  assert.equal(fragments.join(''),'- Frage: Welche Details?\n  Antwort: '+answer);
  assert(prompts.some(prompt=>/Kontext vom Ende des vorigen Teils/.test(prompt)));
  assert.match(prompts[1],/Bisheriges Bereichsdokument/);
  const saved=h.documentHistory.find(entry=>entry.name==='Wissensbasis-01-Projektziel-und-Umfang.md');
  assert(saved);
  assert.match(saved.markdown,/## Abschnitt1\n- Inhalt1/);
  assert.match(saved.markdown,new RegExp('## Abschnitt'+prompts.length+'\\n- Inhalt'+prompts.length));
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.status,'done');
});

test('Wissensaufbau markiert bei Fehler in einer Kontextportion keine Rohdaten als verarbeitet',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.hosting={url:'https://example.test/'+('x'.repeat(5000))};
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('## Projektziel und Zweck\nZiel ist eine Plattform.');
  let calls=0;
  h.window.LocalOllama.generate=async()=>{
    calls++;
    throw new Error('Anbieter nicht erreichbar');
  };
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(calls,1);
  assert.equal(h.documentHistory.filter(entry=>/^Wissensbasis-01/.test(entry.name)).length,0);
  assert.match(dialog.querySelector('[data-buildout-status]').textContent,/Anbieter nicht erreichbar/);
});

test('Wissensaufbau reagiert auf ein kleineres Modell-Kontextfenster mit kleineren Portionen',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('## Projektziel und Zweck\nZiel ist eine Plattform.');
  const prompts=[];
  h.window.LocalOllama.generate=async(_path,payload)=>{
    prompts.push(payload.knowledgePrompt);
    if(prompts.length===1)throw new Error('maximum context length exceeded');
    const n=prompts.length;
    return {markdown:'===DOKUMENT===\n'+(n===2?'# Projektziel\n\n':'')+'## Abschnitt'+n+'\n- Inhalt'+n
      +'\n===ZUSAMMENFASSUNG===\nStand.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'};
  };
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert(prompts.length>=3);
  assert(prompts.slice(1).every(prompt=>Buffer.byteLength(prompt)<=Math.floor((8192-2048-1024)*0.75)));
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.status,'done');
  assert(Object.keys(h.project.aiKnowledge.buildout.steps.goal.rawSeen).length>0);
  assert(h.documentHistory.some(entry=>/^Wissensbasis-01/.test(entry.name)));
});

test('Bereichsdokumente führen doppelte Fakten zusammen statt sie zu wiederholen',()=>{
  const {dedupe}=harness('ollama',{tree:[]}).window.testBuildout;
  const doc=['# Architektur','',
    '## Komponenten','- Express-Server liefert die REST-API aus (server.js)','- **Express-Server** liefert die REST-API aus','- Express-Server liefert die REST-API und statische Dateien aus (README.md)','- Port: 8080','- Port: 8080',
    '','## Datenfluss','- Express-Server liefert die REST-API aus','- Port: 8080','',
    '## Offene Punkte','- Express-Server liefert die REST-API aus?','',
    '## Befehle','```bash','npm start','npm start','```'].join('\n');
  const result=dedupe(doc);
  assert.equal(result.markdown,['# Architektur','',
    '## Komponenten','- Express-Server liefert die REST-API und statische Dateien aus (README.md)','- Port: 8080',
    '','## Datenfluss','- Port: 8080','',
    '## Offene Punkte','- Express-Server liefert die REST-API aus?','',
    '## Befehle','```bash','npm start','npm start','```'].join('\n'));
  assert.equal(result.removed,4);
  assert.match(dedupe('# A\n\n## Eins\n- Express-Server liefert die REST-API aus\n\n## Zwei\n- Express-Server liefert die REST-API aus').markdown,
    /## Zwei\n- Express-Server liefert die REST-API aus$/);
  assert.deepEqual({...dedupe(result.markdown)},{markdown:result.markdown,removed:0,updated:0,conflicts:0});
});

test('Wissensaufbau vervollständigt Abschnitte mit ähnlicher Überschrift und wächst bei Wiederholung nicht',()=>{
  const {merge}=harness('ollama',{tree:[]}).window.testBuildout;
  const previous='# Architektur & Tech-Stack\n\n## Sprachen, Frameworks und Versionen\n- Node.js 18 mit Express (package.json)\n\n## Komponenten\n'
    +Array.from({length:12},(_,i)=>'- Modul '+i+' verarbeitet Daten der Stufe '+i).join('\n');
  const answer='## Sprachen und Frameworks\n- Node.js 20 mit Express (package.json)\n\n## Komponenten\n- Modul 3 verarbeitet Daten der Stufe 3\n- Modul 12 verarbeitet Daten der Stufe 12';
  const merged=merge(previous,answer,['sprachen, frameworks und versionen']);
  assert.equal((merged.markdown.match(/^## /gm)||[]).length,2);
  assert.match(merged.markdown,/## Sprachen, Frameworks und Versionen\n- Node\.js 20 mit Express \(package\.json\)\n\n## Komponenten/);
  assert.doesNotMatch(merged.markdown,/Node\.js 18/);
  assert.equal((merged.markdown.match(/Modul 3 verarbeitet/g)||[]).length,1);
  assert.match(merged.markdown,/- Modul 11 verarbeitet Daten der Stufe 11\n- Modul 12 verarbeitet Daten der Stufe 12$/);
  assert.equal(merge(merged.markdown,answer,['sprachen, frameworks und versionen','komponenten']).markdown,merged.markdown);
});

test('Inhaltsvergleich erkennt gleiche Aussagen trotz Schreibweise und trennt Werte, Quellen und Aufzählungen',()=>{
  const {dedupe}=harness('ollama',{tree:[]}).window.testBuildout;
  const section=lines=>dedupe('# T\n\n## A\n'+lines.join('\n')).markdown.replace('# T\n\n## A\n','');
  assert.equal(section(['- Abhängigkeiten werden mit npm installiert (package.json)','* Abhaengigkeit wird mit **npm** installiert (Quelle: README)']),
    '- Abhängigkeiten werden mit npm installiert (package.json)');
  assert.equal(section(['- Webserver ist Express (package.json)','- Webserver ist Express 4.19 (package.json)']),'- Webserver ist Express 4.19 (package.json)');
  assert.equal(section(['- Port 8080 (Frontend)','- Port 3000 (Backend)']),'- Port 8080 (Frontend)\n- Port 3000 (Backend)');
  const steps=['- Schritt 1 installiert die Abhängigkeiten','- Schritt 2 installiert die Abhängigkeiten','- Schritt 3 installiert die Abhängigkeiten'];
  assert.equal(section(steps),steps.join('\n'));
  assert.equal(section(['| Name | Wert |','|---|---|','| Port | 8080 |','| Port | 8080 |']),'| Name | Wert |\n|---|---|\n| Port | 8080 |');
  const endpoints=['- GET /api/items liefert alle Einträge (routes.js)','- GET /api/users liefert alle Einträge (routes.js)'];
  assert.deepEqual({...dedupe('# T\n\n## A\n'+endpoints.join('\n'))},{markdown:'# T\n\n## A\n'+endpoints.join('\n'),removed:0,updated:0,conflicts:0});
});

test('Wissensaufbau ersetzt überholte Werte, ergänzt Aufzählungen und vermerkt offene Widersprüche',()=>{
  const {merge,dedupe}=harness('ollama',{tree:[]}).window.testBuildout;
  const previous='# Setup\n\n## Laufzeit\n- Node.js 18 als Laufzeitumgebung (package.json)\n- Datenbank liegt unter data/app.db\n\n## Module\n- Modul 1 verarbeitet Importe\n- Modul 2 verarbeitet Importe\n- Modul 3 verarbeitet Importe';
  const merged=merge(previous,'## Laufzeit\n- Node.js 20 als Laufzeitumgebung (.nvmrc)\n\n## Module\n- Modul 4 verarbeitet Importe',[]);
  assert.match(merged.markdown,/## Laufzeit\n- Node\.js 20 als Laufzeitumgebung \(\.nvmrc\)\n- Datenbank liegt unter data\/app\.db\n/);
  assert.doesNotMatch(merged.markdown,/Node\.js 18/);
  assert.match(merged.markdown,/- Modul 3 verarbeitet Importe\n- Modul 4 verarbeitet Importe$/);
  assert.equal(merged.stats.updated,1);
  assert.equal(merged.stats.conflicts,0);
  const conflicting=dedupe('# Setup\n\n## Laufzeit\n- Node.js 18 als Laufzeitumgebung\n\n## Betrieb\n- Node.js 20 als Laufzeitumgebung auf dem Server');
  assert.equal(conflicting.conflicts,1);
  assert.match(conflicting.markdown,/## Offene Punkte\n- Widersprüchliche Angaben prüfen: „Node\.js 18 als Laufzeitumgebung“ ↔ „Node\.js 20 als Laufzeitumgebung auf dem Server“$/);
  assert.equal(dedupe(conflicting.markdown).markdown,conflicting.markdown);
  const resolved=merge(conflicting.markdown,'## Laufzeit\n- Node.js 20 als Laufzeitumgebung',['laufzeit']);
  assert.doesNotMatch(resolved.markdown,/Widersprüchliche Angaben|Offene Punkte|Node\.js 18/);
  assert.equal(resolved.stats.conflicts,0);
});

test('Verbesserungsdurchlauf schließt Lücken, ergänzt Querverweise und behält vorhandene Inhalte',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const prompts=[];
  h.window.LocalOllama.generate=async(path,payload)=>{
    prompts.push(payload.knowledgePrompt);
    const title=payload.knowledgePrompt.match(/Aktueller Bereich \(\d+\/10\): ([^–]+) –/)[1].trim();
    if(prompts.length===1)return {markdown:'===DOKUMENT===\n# '+title+'\n\n## Zweck\nAlter Fakt\n\n## Offene Punkte\n- Zielgruppe unklar\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nunvollständig\n===RÜCKFRAGEN===\nkeine'};
    return {markdown:'===DOKUMENT===\n## Querverweise\n- Datenhaltung → Wissensbasis-04 › Persistenz\n===ZUSAMMENFASSUNG===\nVerknüpft.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'};
  };
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const click=action=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?action:null})}});
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  click('buildout-run');
  await flush();
  click('buildout-refine-all');
  await flush();
  assert.equal(prompts.length,11);
  assert.match(prompts[1],/Verbesserungsdurchlauf/);
  assert.match(prompts[1],/=== Mögliche Lücken ===\n- Pflichtpunkt ohne eigenen Abschnitt: Zielgruppe und Nutzerrollen[^]*- Offener Punkt: Zielgruppe unklar/);
  assert.match(prompts[2],/=== Andere Bereichsdokumente \(für Querverweise\) ===\n- Wissensbasis-01-Projektziel-und-Umfang\.md \(Projektziel & Umfang\): Zweck; Offene Punkte; Querverweise/);
  const goal=h.documentHistory.filter(entry=>entry.name==='Wissensbasis-01-Projektziel-und-Umfang.md').at(-1).markdown;
  assert.match(goal,/## Zweck\nAlter Fakt[^]*## Offene Punkte\n- Zielgruppe unklar[^]*## Querverweise\n- Datenhaltung → Wissensbasis-04 › Persistenz/);
  const buildout=h.project.aiKnowledge.buildout;
  assert.equal(buildout.refinements,1);
  assert.equal(buildout.steps.goal.refineRounds,1);
  assert.equal(buildout.steps.goal.status,'done');
  assert.match(h.documentHistory.filter(entry=>entry.name==='Wissensbasis-00-Index.md').at(-1).markdown,/Verbesserungsdurchläufe: 1/);
});

test('Rohdatei wird vollständig in begrenzte Abschnitte zerlegt, Bereichen zugeordnet und Änderungen werden erkannt',()=>{
  const {chunks,pending,ensure}=harness('ollama',{tree:[]}).window.testBuildout;
  const raw='Einleitung ohne Stichwort\n\n## API-Endpunkte\nGET /api/items liefert alle Einträge\n\n## Deployment\nDeploy per Docker auf Hetzner\n\n## Notizen\n'
    +'Zeile mit Inhalt\n'.repeat(120)+'\n## Langtext\n'+'ä'.repeat(3000);
  const list=chunks(raw);
  assert(list.every(chunk=>chunk.steps.length>=1));
  assert(list.every(chunk=>new TextEncoder().encode(chunk.text).length<=900));
  assert(list.find(chunk=>chunk.heading==='API-Endpunkte').steps.includes('interfaces'));
  assert(list.find(chunk=>chunk.heading==='Deployment').steps.includes('deploy'));
  assert.deepEqual(Array.from(list.find(chunk=>!chunk.heading).steps),['goal']);
  const notes=list.filter(chunk=>chunk.heading==='Notizen');
  assert(notes.length>1);
  assert.match(notes[1].text,/^## Notizen \(Teil 2\/\d+\)\n/);
  assert.equal(notes.map(chunk=>chunk.text.split('\n').filter(line=>line==='Zeile mit Inhalt').length).reduce((a,b)=>a+b),120);
  assert.equal(list.filter(chunk=>chunk.heading==='Langtext').map(chunk=>chunk.text.replace(/^## Langtext.*\n/,'')).join(''),'ä'.repeat(3000));
  const buildout=ensure({});
  assert(Object.values(pending(buildout,list)).every(items=>items.every(chunk=>chunk.change==='new')));
  list.forEach(chunk=>chunk.steps.forEach(stepId=>{buildout.steps[stepId].rawSeen[chunk.key]=chunk.hash;}));
  assert(Object.values(pending(buildout,chunks(raw))).every(items=>!items.length));
  const open=pending(buildout,chunks(raw.replace('Hetzner','Hetzner Cloud')+'\n\n## Tests\nnpm test mit Jest'));
  assert.deepEqual(Array.from(open.deploy,chunk=>chunk.change),['changed']);
  assert.deepEqual(Array.from(open.quality,chunk=>chunk.change),['new']);
  assert.equal(open.interfaces.length,0);
});

test('Wissensaufbau arbeitet die Rohdatei beim ersten Durchlauf vollständig ein und übernimmt später nur neue Inhalte',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  const raw='## API-Endpunkte\nGET /api/items liefert alle Einträge\n\n## Projektziel\n'+'Zweck der App für Eventagenturen.\n'.repeat(60)
    +'\n## Deployment\nDeploy per Docker auf Hetzner';
  h.setKnowledge(raw);
  const goalChunks=h.window.testBuildout.chunks(raw).filter(chunk=>chunk.steps.includes('goal')).length;
  assert(goalChunks>1);
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const prompts=[];
  h.window.LocalOllama.generate=async(path,payload)=>{
    prompts.push(payload.knowledgePrompt);
    const title=payload.knowledgePrompt.match(/Aktueller Bereich \(\d+\/10\): ([^–]+) –/)[1].trim();
    return {markdown:'===DOKUMENT===\n# '+title+'\n\n## Stand\nLauf '+prompts.length+'\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'};
  };
  const flush=async()=>{for(let i=0;i<200;i++)await new Promise(resolve=>setImmediate(resolve));};
  const open=async()=>{h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});await flush();return h.dialogs.at(-1);};
  const click=(dialog,action)=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?action:null})}});
  let dialog=await open();
  click(dialog,'buildout-assign');
  await flush();
  const firstPass=prompts.length;
  const goalRuns=prompts.filter(prompt=>/Aktueller Bereich \(1\/10\)/.test(prompt)).length;
  assert(goalRuns>=1&&goalRuns<=goalChunks);
  assert.equal(firstPass,9+goalRuns);
  assert(prompts.every(prompt=>new TextEncoder().encode(prompt).length<=11264));
  assert.match(prompts.find(prompt=>/Aktueller Bereich \(5\/10\)/.test(prompt)),/\[Neu in der Rohdatei\]\n## API-Endpunkte\nGET \/api\/items/);
  const buildout=h.project.aiKnowledge.buildout;
  assert.equal(Object.keys(buildout.steps.goal.rawSeen).length,goalChunks);
  assert.match(dialog.querySelector('[data-buildout-sources]').innerHTML,/vollständig eingearbeitet/);
  dialog.close();

  h.setKnowledge(raw.replace('Hetzner','Hetzner Cloud')+'\n\n## Tests\nnpm test mit Jest');
  dialog=await open();
  const assign=dialog.querySelector('[data-knowledge-editor-action="buildout-assign"]');
  assert.match(assign.innerHTML,/Neue Rohdaten einarbeiten \(2\)/);
  assert.match(dialog.querySelector('[data-buildout-sources]').innerHTML,/2 neu\/geändert, noch nicht eingearbeitet/);
  click(dialog,'buildout-assign');
  await flush();
  assert.equal(prompts.length,firstPass+2);
  assert.match(prompts.at(-2),/Aktueller Bereich \(7\/10\)[^]*\[Geändert in der Rohdatei\]\n## Deployment\nDeploy per Docker auf Hetzner Cloud/);
  assert.match(prompts.at(-2),/gilt die Rohdatei/);
  assert.match(prompts.at(-1),/Aktueller Bereich \(8\/10\)[^]*\[Neu in der Rohdatei\]\n## Tests\nnpm test mit Jest/);
  assert.match(assign.innerHTML,/Vorhandenes Wissen zuordnen/);
  assert.match(dialog.querySelector('[data-buildout-sources]').innerHTML,/vollständig eingearbeitet/);
});

test('Wissensaufbau speichert Antworten mit abweichenden Markierungen ohne Wiederholung oder Fortsetzung',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const prompts=[];
  h.window.LocalOllama.generate=async(path,payload)=>{
    prompts.push(payload.knowledgePrompt);
    return {markdown:'Gern, hier das Ergebnis:\n\n# Projektziel & Umfang\n\n## Zweck\nPlanung\n\n**===ZUSAMMENFASSUNG===**\nZweck beschrieben.\n### === STATUS ===\nvollständig\n**===RÜCKFRAGEN===**\nkeine'};
  };
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(prompts.length,1);
  const goal=h.project.aiKnowledge.buildout.steps.goal;
  assert.equal(goal.status,'done');
  assert.equal(goal.summary,'Zweck beschrieben.');
  assert.equal(h.documentHistory.filter(entry=>entry.name==='Wissensbasis-01-Projektziel-und-Umfang.md').at(-1).markdown,'# Projektziel & Umfang\n\n## Zweck\nPlanung');
});

test('Wissensaufbau übernimmt nur vollständige Abschnitte, wenn die Fortsetzung keinen Fortschritt bringt',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    options.onProgress('===DOKUMENT===\n# Projektziel & Umfang\n\n## Zweck\nVollständig beschrieben.\n\n## Zielgruppe\nAgentu');
    throw Object.assign(new Error('Die KI-Antwort wurde abgeschnitten.'),{code:'AI_OUTPUT_TRUNCATED'});
  };
  const flush=async()=>{for(let i=0;i<40;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  const saved=h.documentHistory.find(entry=>entry.name==='Wissensbasis-01-Projektziel-und-Umfang.md');
  assert.equal(saved.markdown,'# Projektziel & Umfang\n\n## Zweck\nVollständig beschrieben.');
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.status,'in-progress');
  assert.match(dialog.querySelector('[data-buildout-process]').innerHTML,/nicht vollständig fortgesetzt/);
});

test('Wissensaufbau setzt abgeschnittene KI-Antworten in Teilen fort und speichert das vollständige Dokument',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const prompts=[];
  const parts=[
    '===DOKUMENT===\n# Projektziel & Umfang\n\n## Zweck\nVollständig beschrieben.\n\n## Zielgruppe\nAgenturen und',
    // The AI repeats the DOKUMENT marker and the last complete line before continuing.
    '===DOKUMENT===\n## Zielgruppe\nAgenturen und Messeveranstalter.\n\n## Erfolgskriterien\n- 100 Nutzer\n- Umsa',
    '- Umsatz 10 k€\n\n## Offene Punkte\nKeine.\n===ZUSAMMENFASSUNG===\nAlles beschrieben.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'
  ];
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    prompts.push(payload.knowledgePrompt);
    const text=parts[prompts.length-1];
    options.onProgress(text);
    if(prompts.length<parts.length)throw Object.assign(new Error('Die KI-Antwort wurde abgeschnitten.'),{code:'AI_OUTPUT_TRUNCATED'});
    return {markdown:text};
  };
  const flush=async()=>{for(let i=0;i<60;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(prompts.length,3);
  assert.match(prompts[1],/=== Fortsetzung \(Teil 2\) ===[^]*Bereits vollständig ausgegebene Abschnitte \(nicht wiederholen\): Zweck\.[^]*<<<\n[^]*## Zielgruppe\n>>>/);
  assert.doesNotMatch(prompts[1],/Agenturen und\n>>>/);
  assert.match(prompts[2],/- 100 Nutzer\n>>>/);
  assert(prompts.every(prompt=>new TextEncoder().encode(prompt).length<=8192-2048-1024));
  const saved=h.documentHistory.find(entry=>entry.name==='Wissensbasis-01-Projektziel-und-Umfang.md');
  assert.equal(saved.markdown,'# Projektziel & Umfang\n\n## Zweck\nVollständig beschrieben.\n\n## Zielgruppe\nAgenturen und Messeveranstalter.\n\n'
    +'## Erfolgskriterien\n- 100 Nutzer\n- Umsatz 10 k€\n\n## Offene Punkte\nKeine.');
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.status,'done');
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.summary,'Alles beschrieben.');
});

test('Wissensaufbau fordert den Rest an, wenn eine Antwort ohne Abschlussblöcke endet',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const parts=['===DOKUMENT===\n# Projektziel & Umfang\n\n## Zweck\nTeil eins.',
    '## Zielgruppe\nAgenturen.\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'];
  let calls=0;
  h.window.LocalOllama.generate=async()=>({markdown:parts[calls++]});
  const flush=async()=>{for(let i=0;i<60;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(calls,2);
  const saved=h.documentHistory.find(entry=>entry.name==='Wissensbasis-01-Projektziel-und-Umfang.md');
  assert.equal(saved.markdown,'# Projektziel & Umfang\n\n## Zweck\nTeil eins.\n\n## Zielgruppe\nAgenturen.');
});

test('Rückfrage wird per Codesuche im verknüpften Repository beantwortet und nur als Entwurf eingetragen',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const prompts=[];
  const answers=[
    '===DOKUMENT===\n# Projektziel & Umfang\n\n## Zweck\nPlattform.\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nunvollständig\n===RÜCKFRAGEN===\n- Welche Datenbank wird genutzt? | Persistenz unklar',
    '- createPool\nDATABASE_URL\nDas ist keine: Erklärung',
    '===ANTWORT===\nPostgreSQL über einen Connection-Pool.\n===BELEGE===\n- src/db.js:2\n- unbelegt'
  ];
  h.window.LocalOllama.generate=async(path,payload)=>{prompts.push(payload.knowledgePrompt);return {markdown:answers[prompts.length-1]};};
  let searchRequest=null;
  h.window.testOverrides.githubFetch=async(url,options)=>{
    if(url!=='/api/github/repo-search')return {ok:true,json:async()=>[]};
    searchRequest={options,body:JSON.parse(options.body)};
    return {ok:true,json:async()=>({ok:true,branch:'main',commit:'abcdef1234567',matchedFiles:1,totalFiles:9,
      snippets:[{path:'src/db.js',startLine:1,endLine:3,text:'    1| const { Pool } = require("pg");\n    2| const pool = new Pool();',terms:['createPool']}]})};
  };
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const click=(action,attrs={})=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?action:(attrs[name]??null)})}});
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  click('buildout-run');
  await flush();
  const current=dialog.querySelector('[data-buildout-current]');
  assert.match(current.innerHTML,/data-knowledge-editor-action="buildout-code-search" data-question-index="0"/);
  dialog.listeners.input({target:{value:'Eigene Notiz',getAttribute:name=>name==='data-buildout-answer'?'0':null}});
  click('buildout-code-search',{'data-question-index':'0'});
  await flush();
  assert.equal(prompts.length,3);
  assert.match(prompts[1],/Frage: Welche Datenbank wird genutzt\?/);
  assert.deepEqual(searchRequest.body.terms.slice(0,2),['createPool','DATABASE_URL']);
  assert(searchRequest.body.terms.includes('Datenbank'));
  assert(!searchRequest.body.terms.some(term=>/Erklärung/.test(term)));
  assert.equal(searchRequest.body.owner,'acme');
  assert.equal(searchRequest.body.repo,'demo');
  assert.match(prompts[2],/=== Fundstelle: src\/db\.js ===\n    1\| const \{ Pool \}/);
  assert.match(current.innerHTML,/Eigene Notiz\n\nPostgreSQL über einen Connection-Pool\.\n\(Quelle: Repository acme\/demo @ abcdef1 – src\/db\.js:2\)<\/textarea>/);
  assert.match(current.innerHTML,/Antwort aus dem Code eingetragen/);
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.questions.length,1);
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.answers.length,0);
});

test('beantwortete Rückfragen eines erledigten Bereichs werden als erledigte Aufgabe mit Teilaufgaben erfasst',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  const tasks=[];
  h.window.DataLayer.getTasks=()=>tasks;
  h.window.DataLayer.getEmployees=()=>[{id:'e1',name:'Alex'}];
  h.window.DataLayer.createTask=task=>{const created=Object.assign({id:'task-'+(tasks.length+1)},task);tasks.push(created);return created;};
  h.window.DataLayer.updateTask=task=>{const index=tasks.findIndex(entry=>entry.id===task.id);if(index<0)return false;tasks[index]=task;return true;};
  h.window.AuthManager.getCurrentUser=()=>({id:'e1',name:'Alex'});
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const answers=[
    '===DOKUMENT===\n# Projektziel & Umfang\n\n## Zweck\nPlattform.\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nunvollständig\n===RÜCKFRAGEN===\n- Wer ist die Zielgruppe? | unklar\n- Was ist das Ziel? | unklar',
    '===DOKUMENT===\n# Projektziel & Umfang\n\n## Zweck\nPlattform für Agenturen.\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'
  ];
  let calls=0;
  h.window.LocalOllama.generate=async()=>({markdown:answers[Math.min(calls++,answers.length-1)]});
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const click=action=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?action:null})}});
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  click('buildout-run');
  await flush();
  assert.equal(tasks.length,1);
  const answer=(index,value)=>dialog.listeners.input({target:{value,getAttribute:name=>name==='data-buildout-answer'?String(index):null}});
  answer(0,'Eventagenturen');
  answer(1,'Buchungen vereinfachen');
  click('buildout-answer');
  await flush();
  assert.equal(h.project.aiKnowledge.buildout.steps.goal.status,'done');
  assert.equal(tasks.length,2);
  const task=tasks.find(entry=>entry.source==='knowledge-buildout');
  assert.match(task.title,/Projektwissen „Projektziel & Umfang“: Rückfragen der KI beantwortet/);
  assert.equal(task.status,'done');
  assert.equal(task.projectId,'p1');
  assert.equal(task.assigneeId,'e1');
  assert.equal(task.employeeName,'Alex');
  assert.ok(task.completedAt);
  assert.equal(JSON.stringify(task.subtasks.map(subtask=>[subtask.title,subtask.completed,subtask.answer,subtask.assigneeId])),JSON.stringify([
    ['Wer ist die Zielgruppe?',true,'Eventagenturen','e1'],['Was ist das Ziel?',true,'Buchungen vereinfachen','e1']]));
  assert.equal(JSON.stringify(task.knowledgeQuestions.map(entry=>[entry.question,entry.answer])),
    JSON.stringify([['Wer ist die Zielgruppe?','Eventagenturen'],['Was ist das Ziel?','Buchungen vereinfachen']]));
  assert.match(task.description,/Frage: Wer ist die Zielgruppe\?\n   Antwort: Eventagenturen/);
  const saved=h.project.aiKnowledge.buildout.steps.goal.answers;
  assert.ok(saved.every(entry=>entry.taskId===task.id&&entry.employeeId==='e1'));
  // Marking it done again or losing the taskId link must not create a duplicate task.
  saved.forEach(entry=>{delete entry.taskId;});
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const second=h.dialogs.at(-1);
  second.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(tasks.length,2);
});

test('Erzeugung und Wissensaufbau dokumentieren Fortschritt und Dateien in der Aufgabe des Starters',async()=>{
  const h=harness('ollama',{tree:[]});
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(h.tasks.length,1);
  let task=h.tasks[0];
  assert.equal(task.title,'Projektwissen "Demo"');
  assert.equal(task.assigneeId,'e1');
  assert.equal(task.status,'in-progress');
  assert(task.subtasks.filter(entry=>entry.knowledgeKey.startsWith('generation:')).every(entry=>entry.completed));
  assert(task.subtasks.filter(entry=>entry.knowledgeKey.startsWith('buildout:')).every(entry=>!entry.completed));
  const raw=task.attachments.find(entry=>entry.knowledgeDocumentId==='raw');
  assert.equal(raw.url,'/api/ai/project-knowledge?projectId=p1');
  assert.equal(raw.dataUrl,'');
  assert(task.knowledgeActivity.some(entry=>entry.key==='generation:save'&&entry.employeeId==='e1'&&entry.at));
  task.description+='\n\nEigene Notiz';

  delete h.project.github;
  h.window.LocalOllama.generate=async()=>({markdown:'===DOKUMENT===\n# Ziel\nProjektziel.\n===ZUSAMMENFASSUNG===\nZiel erfasst.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'});
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs.at(-1);
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(h.tasks.length,1);
  task=h.tasks[0];
  assert.equal(task.subtasks.find(entry=>entry.knowledgeKey==='buildout:goal').completed,true);
  assert(task.subtasks.filter(entry=>entry.knowledgeKey.startsWith('phase:goal:')).every(entry=>entry.completed));
  assert.equal(task.subtasks.filter(entry=>entry.knowledgeKey.startsWith('phase:goal:')).length,10);
  assert.match(task.description,/Ziel erfasst/);
  assert.match(task.description,/Eigene Notiz/);
  assert(task.attachments.some(entry=>/Wissensbasis-01-/.test(entry.name)&&decodeURIComponent(entry.dataUrl).includes('Projektziel.')));
  assert(task.attachments.some(entry=>entry.name==='Wissensbasis-00-Index.md'));
  assert(task.attachments.some(entry=>entry.knowledgeDocumentId==='raw'));
  assert(task.knowledgeActivity.some(entry=>entry.key==='phase:goal:document'&&/erstellt/.test(entry.detail)));
  assert(task.knowledgeActivity.some(entry=>entry.key==='phase:goal:progress'&&/Ziel erfasst/.test(entry.detail)));
  assert(!task.knowledgeActivity.some(entry=>/^skipped\b/.test(entry.detail)));

  h.window.LocalOllama.generate=async()=>({markdown:'===DOKUMENT===\n# Ziel\nProjektziel erweitert.\n===ZUSAMMENFASSUNG===\nZiel erweitert.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  const documents=h.tasks[0].knowledgeActivity.filter(entry=>entry.key==='phase:goal:document');
  assert.equal(documents.length,2);
  assert.match(documents[1].detail,/aktualisiert/);
});

test('Prozessaufgabe wird erst nach Abschluss aller Wissensbereiche erledigt',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  const buildout=h.window.testBuildout.ensure(h.project.aiKnowledge);
  h.window.testBuildout.steps.forEach(step=>{buildout.steps[step.id].status=step.id==='goal'?'open':'done';});
  h.window.LocalOllama.generate=async()=>({markdown:'===DOKUMENT===\n# Ziel\nProjektziel.\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'});
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(h.tasks[0].status,'done');
  assert(h.tasks[0].subtasks.every(entry=>entry.completed));
  assert(h.tasks[0].completedAt);
});

test('Manueller Abschluss kennzeichnet fehlgeschlagene Prozessphasen und schließt die Aufgabe',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  const buildout=h.window.testBuildout.ensure(h.project.aiKnowledge);
  h.window.testBuildout.steps.forEach(step=>{buildout.steps[step.id].status=step.id==='goal'?'open':'done';});
  h.window.LocalOllama.generate=async()=>{throw new Error('KI nicht verfügbar');};
  const flush=async()=>{for(let i=0;i<80;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const click=action=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?action:null})}});
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  click('buildout-run');
  await flush();
  assert.equal(h.tasks[0].status,'in-progress');
  assert.match(h.tasks[0].description,/KI nicht verfügbar/);
  click('buildout-done');
  await flush();
  assert.equal(h.tasks[0].status,'done');
  assert(h.tasks[0].subtasks.every(entry=>entry.completed));
  assert.match(h.tasks[0].description,/Bereich manuell abgeschlossen/);
  assert(!h.tasks[0].knowledgeActivity.some(entry=>entry.key==='phase:goal:document'));
});

test('Fehler und nicht bestätigte Projektverknüpfungen bleiben in der Prozessaufgabe offen',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.DataLayer.waitForProjectSave=()=>Promise.resolve(false);
  await assert.rejects(h.window.ProjectsModule.generateAiKnowledgeForProject('p1'),/Projektverknüpfung wurde nicht bestätigt/);
  const task=h.tasks[0];
  assert.equal(task.status,'in-progress');
  assert.equal(task.subtasks.find(entry=>entry.knowledgeKey==='generation:scan').completed,false);
  assert.match(task.description,/Projektverknüpfung wurde nicht bestätigt/);
  assert(task.attachments.some(entry=>entry.knowledgeDocumentId==='raw'));
});

test('Wissensaufgaben werden pro startendem Mitarbeiter getrennt und Speicherfehler gemeldet',async()=>{
  const h=harness('ollama',{tree:[]});
  h.window.DataLayer.waitForTaskAndCalendarSave=()=>Promise.resolve(false);
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert(h.notifications.some(message=>message.includes('Projektwissen-Aufgabe konnte nicht')));
  h.window.AuthManager.getCurrentUser=()=>({id:'e2',name:'Sam'});
  await h.window.ProjectsModule.generateAiKnowledgeForProject('p1');
  assert.equal(h.tasks.length,2);
  assert.equal(h.tasks[0].assigneeId,'e1');
  assert.equal(h.tasks[1].assigneeId,'e2');
});

test('Codesuche übernimmt nichts, wenn die Fundstellen die Frage nicht belegen',()=>{
  const {codeAnswer}=harness('ollama',{tree:[]}).window.testBuildout;
  assert.equal(codeAnswer('===ANTWORT===\nNICHT GEFUNDEN\n===BELEGE===\n').found,false);
  assert.equal(codeAnswer('===ANTWORT===\n**Nicht gefunden.**').found,false);
  const found=codeAnswer('===ANTWORT===\nExpress 4.\n===BELEGE===\n- package.json:12\n- Begründung ohne Pfad');
  assert.equal(found.answer,'Express 4.');
  assert.deepEqual(Array.from(found.evidence),['package.json:12']);
});

test('Fortsetzungsteile werden ohne Wiederholungen angefügt',()=>{
  const {join}=harness('ollama',{tree:[]}).window.testBuildout;
  assert.equal(join('===DOKUMENT===\n## A\nx\n','```markdown\n## A\nx\ny'),'===DOKUMENT===\n## A\nx\ny');
  assert.equal(join('## A\nx\n','\n\n## B\nz'),'## A\nx\n\n## B\nz');
  assert.equal(join('## A\nx\n',''),'## A\nx\n');
});

test('Wissensaufbau ordnet App-Daten, Wissensdateien und Repository-Inhalte den passenden Bereichen zu',()=>{
  const h=harness('ollama',{tree:[]});
  const {catalog,select}=h.window.testBuildout;
  Object.assign(h.project,{description:'Einladungsplattform',hosting:{url:'https://app.example',provider:'Hetzner'},
    infoHub:{attachments:[{id:'k1',kind:'ki-dokument',name:'Analyse.md',size:80,
      dataUrl:'data:text/markdown,'+encodeURIComponent('## Datenbank-Schema\nTabellen users und events in SQLite.')},
      {id:'w1',kind:'ki-dokument',name:'Wissensbasis-01-Projektziel-und-Umfang.md',size:5,dataUrl:'data:text/markdown,eigen'}],
      notes:[{id:'n1',title:'Deploy',text:'Deployment per GitHub Actions auf Hetzner.'}],links:[],secrets:[{id:'s',value:'geheim'}],scratchpad:'',envText:'DB_URL=geheim\nPORT=1'}});
  h.window.DataLayer.getTasks=()=>[{id:'t',projectId:'p1',title:'Login bauen',status:'todo'}];
  h.window.DataLayer.isTaskLinkedToProject=(task,id)=>task.projectId===id;
  const repo={branch:'main',entries:[{path:'src/api/routes.js',type:'blob'},{path:'db/migrations/001.sql',type:'blob'},{path:'tests/app.test.js',type:'blob'}],
    files:[{path:'AGENTS.md',text:'# Regeln für Agenten\nImmer Tests ausführen.',label:'KI-Wissensdatei',tags:['agent'],boost:1.5},
      {path:'package.json',text:'{"dependencies":{"express":"4"}}',label:'Manifest',tags:['stack','setup'],boost:1}]};
  const built=catalog({project:h.project,rawMarkdown:'## Architektur\nExpress-Server mit Modulen.\n## Deployment\nDocker auf Hetzner.',repo});
  const labels=step=>select(built,step,6).map(source=>source.label);
  assert.equal(built.stats.documents,1);
  assert.ok(labels('stack').includes('Rohprojektwissen › Architektur'));
  assert.ok(labels('stack').includes('Repository: package.json'));
  assert.ok(!labels('stack').includes('Rohprojektwissen › Deployment'));
  assert.ok(labels('data').includes('KI-Dokument: Analyse.md › Datenbank-Schema'));
  assert.ok(labels('data').includes('Repository: relevante Pfade (data)'));
  assert.ok(labels('deploy').includes('App: Hosting & Live-Status'));
  assert.ok(labels('deploy').includes('Notiz: Deploy'));
  assert.ok(labels('roadmap').includes('App: Offene Aufgaben'));
  assert.equal(labels('agent')[0],'Repository: AGENTS.md › Regeln für Agenten');
  const all=JSON.stringify(built.items);
  assert.doesNotMatch(all,/geheim|Wissensbasis-01/);
  assert.match(built.items.find(item=>item.label==='App: .env-Schlüssel (nur Namen)').text,/^DB_URL\nPORT$/);
});

test('Wissensaufbau liest Wissens- und Konfigurationsdateien aus dem Repository',async()=>{
  const h=harness('ollama',{tree:[
    {path:'AGENTS.md',type:'blob',size:20},{path:'README.md',type:'blob',size:20},{path:'package.json',type:'blob',size:20},
    {path:'.env.example',type:'blob',size:20},{path:'node_modules/x/README.md',type:'blob',size:20},{path:'logo.png',type:'blob',size:20}
  ]});
  const {repoFiles,loadRepo}=h.window.testBuildout;
  const tree0=(await h.window.testOverrides.fetchGitHubJson('tree')).tree.map(entry=>Object.assign({},entry));
  assert.deepEqual(Array.from(repoFiles(tree0),file=>file.path),['AGENTS.md','README.md','package.json','.env.example']);
  const contents={'AGENTS.md':'# Agenten\nRegeln','README.md':'# Demo','package.json':'{}','.env.example':'API_KEY=beispiel\nPORT=3000'};
  const tree=await h.window.testOverrides.fetchGitHubJson('tree');
  h.window.testOverrides.fetchGitHubJson=async url=>{
    if(url.includes('/contents/')){
      const path=decodeURIComponent(url.split('/contents/')[1].split('?')[0]);
      return {encoding:'base64',content:Buffer.from(contents[path]).toString('base64')};
    }
    return url.includes('/commits/')?{sha:'c1',commit:{tree:{sha:'t1'}}}:tree;
  };
  const repo=await loadRepo(h.project.github);
  assert.deepEqual(Array.from(repo.files,file=>file.path),['AGENTS.md','README.md','package.json','.env.example']);
  assert.equal(repo.files.find(file=>file.path==='.env.example').text,'API_KEY\nPORT');
  assert.ok(!repo.entries.some(entry=>entry.path.startsWith('node_modules/')));
  assert.equal(repo.branch,'main');
});

test('Wissensaufbau legt Dateien an, fragt nach, arbeitet weiter und setzt nach erneutem Öffnen fort',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  const replies=[
    '===DOKUMENT===\n# Projektziel & Umfang\nEntwurf\n===ZUSAMMENFASSUNG===\nZweck bekannt.\n===STATUS===\nunvollständig\n===RÜCKFRAGEN===\n- Wer ist die Zielgruppe? | Fehlt im Wissen',
    '===DOKUMENT===\n# Projektziel & Umfang\nZielgruppe: Agenturen\n===ZUSAMMENFASSUNG===\nVollständig.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine',
    '===DOKUMENT===\n# Architektur & Tech-Stack\nEntwurf\n===ZUSAMMENFASSUNG===\nStack offen.\n===STATUS===\nunvollständig\n===RÜCKFRAGEN===\n- Welche Datenbank? | Nicht dokumentiert'
  ];
  const prompts=[];
  h.window.LocalOllama.generate=async(path,payload)=>{prompts.push(payload.knowledgePrompt);return {markdown:replies.shift()};};
  const flush=async()=>{for(let i=0;i<40;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const click=(action,extra={})=>dialog.listeners.click({target:{closest:()=>({
    getAttribute:name=>name==='data-knowledge-editor-action'?action:(extra[name]??null)})}});
  click('buildout-run');
  await flush();
  const goal=h.project.aiKnowledge.buildout.steps.goal;
  assert.equal(goal.status,'questions');
  assert.equal(goal.fileName,'Wissensbasis-01-Projektziel-und-Umfang.md');
  assert.match(dialog.querySelector('[data-buildout-current]').innerHTML,/Wer ist die Zielgruppe\?/);
  assert.deepEqual(h.documentHistory.map(entry=>entry.name),['Wissensbasis-01-Projektziel-und-Umfang.md','Wissensbasis-00-Index.md']);
  assert.match(h.documentHistory[1].markdown,/\| 1 \| Projektziel & Umfang \| Rückfragen \|[\s\S]*Wer ist die Zielgruppe\?/);

  dialog.listeners.input({target:{getAttribute:name=>name==='data-buildout-answer'?'0':null,value:'Eventagenturen'}});
  click('buildout-answer');
  await flush();
  assert.match(prompts[1],/Antwort: Eventagenturen/);
  assert.match(prompts[1],/Bisheriges Bereichsdokument ===\n# Projektziel & Umfang\nEntwurf/);
  const goalUpdate=h.documentHistory.filter(entry=>entry.name==='Wissensbasis-01-Projektziel-und-Umfang.md');
  assert.equal(goalUpdate.at(-1).previousMarkdown,'# Projektziel & Umfang\nEntwurf');
  const saved=h.project.aiKnowledge.buildout;
  assert.equal(saved.steps.goal.status,'done');
  assert.equal(saved.steps.stack.status,'questions');
  assert.equal(saved.currentStep,'stack');
  assert.equal(h.project.infoHub.attachments.filter(item=>item.kind==='ki-dokument').length,3);

  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const reopened=h.dialogs[1].querySelector('[data-buildout-current]').innerHTML;
  assert.match(reopened,/Schritt 2 von 10: Architektur &amp; Tech-Stack/);
  assert.match(reopened,/Welche Datenbank\?/);
  assert.equal(h.dialogs[1].querySelector('[data-buildout-tab-count]').textContent,'1/10');
});

test('Wissensaufbau zeigt jede Phase eines Schritts und meldet einen fehlgeschlagenen Speichervorgang statt zu hängen',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  h.window.LocalOllama.generate=async(path,payload,options)=>{
    options.onProgress?.('===DOKUMENT===\n# Teil');
    return {markdown:'===DOKUMENT===\n# Projektziel & Umfang\nInhalt\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'};
  };
  const flush=async()=>{for(let i=0;i<40;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const click=action=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?action:null})}});
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  click('buildout-run');
  await flush();
  const process=dialog.querySelector('[data-buildout-process]').innerHTML;
  for(const phase of ['Quellen zuordnen','KI-Auftrag erstellen','KI-Antwort abwarten','Antwort prüfen','Dokumentversion auf dem Server sichern',
    'Bereichsdokument im Projekt speichern','Index-Dokument aktualisieren','Fortschritt speichern']){
    assert.match(process,new RegExp('kw-phase is-done[^]*?'+phase.replace(/[-]/g,'\\-')),phase);
  }
  assert.match(process,/kw-phase is-skipped[^]*?Repository einlesen[^]*?Kein Repository verknüpft/);
  assert.match(process,/Abgeschlossen/);

  h.window.DataLayer.waitForProjectSave=()=>Promise.resolve(false);
  click('buildout-select');
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-select':(name==='data-step'?'stack':null)})}});
  click('buildout-run');
  await flush();
  const failed=dialog.querySelector('[data-buildout-process]').innerHTML;
  assert.match(failed,/kw-phase is-error[^]*?Bereichsdokument im Projekt speichern[^]*?nicht bestätigt/);
  assert.match(failed,/Abgebrochen mit Fehler/);
  assert.match(dialog.querySelector('[data-buildout-status]').textContent,/fehlgeschlagen bei „Bereichsdokument im Projekt speichern“/);
  assert.equal(dialog.querySelector('[data-knowledge-editor-action="buildout-stop"]').hidden,true);
  assert.equal(h.project.aiKnowledge.buildout.steps.stack.status,'open');
});

test('Wissensaufbau meldet laufende Phasen und Live-Ausgabe und entfernt abgeschlossene und abgebrochene Läufe',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0,release;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  h.window.LocalOllama.generate=(path,payload,options)=>new Promise((resolve,reject)=>{
    options.onProgress('===DOKUMENT===\n# Live <Text>');
    release=()=>resolve({markdown:'===DOKUMENT===\n# Projektziel & Umfang\nInhalt\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'});
    options.signal.addEventListener('abort',()=>reject(Object.assign(new Error('Abgebrochen'),{name:'AbortError'})));
  });
  const flush=async()=>{for(let i=0;i<30;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  const click=action=>dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?action:null})}});
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  click('buildout-run');
  await flush();
  h.advance(5000);
  h.tick();
  await flush();
  const status=h.runStatuses.at(-1);
  assert.equal(status.kind,'buildout');
  assert.match(status.progressLabel,/Bereich 1\/10 · Projektziel & Umfang/);
  assert.equal(status.steps.length,10);
  assert.equal(status.steps[4].status,'active');
  assert.equal(status.steps[4].icon,'smart_toy');
  assert.match(status.steps[4].detail,/28 Zeichen empfangen/);
  assert.equal(status.steps[4].elapsedSeconds,5);
  assert.equal(status.steps[0].status,'skipped');
  assert.match(status.steps[0].detail,/Kein Repository/);
  assert.equal(status.steps[9].elapsedSeconds,undefined);
  assert.equal(status.percent,40);
  assert.match(status.message,/KI-Antwort abwarten/);
  assert.match(status.logs,/Quellen zuordnen/);
  assert.match(status.preview,/# Live <Text>/);
  assert.equal(status.steps[4].logCount,2);
  assert.match(status.steps[4].log[0].text,/Auftrag/);
  assert.match(status.steps[4].log[1].text,/Erste Ausgabe/);
  assert.equal(status.steps[4].hint,'');
  h.advance(15000);
  h.tick();
  await flush();
  assert.match(h.runStatuses.at(-1).steps[4].hint,/Die KI schreibt noch/);
  release();
  await flush();
  assert.ok(h.runStatuses.some(run=>run.runId===status.runId&&run.finished));
  click('buildout-run');
  await flush();
  const secondId=h.runStatuses.filter(run=>run.kind==='buildout').at(-1).runId;
  assert.notEqual(secondId,status.runId);
  click('buildout-stop');
  await flush();
  assert.ok(h.runStatuses.some(run=>run.runId===secondId&&run.finished));
});

test('Wissensaufbau speichert Index und Fortschritt gemeinsam und zeigt Wiederholungsversuche beim Fortschritt',async()=>{
  const h=harness('ollama',{tree:[]});
  delete h.project.github;
  h.project.aiKnowledge={filePath:'data/project-knowledge/p1.md'};
  h.setKnowledge('# Rohwissen');
  let id=0;
  h.window.DataLayer.generateId=()=> 'doc-'+(++id);
  let writes=0;
  h.window.DataLayer.updateProject=()=>{writes+=1;return true;};
  let confirms=0;
  h.window.DataLayer.confirmProjectSave=async({onProgress})=>{
    confirms+=1;
    if(confirms===1)return {ok:true,error:''};
    onProgress('3,6 MB werden an den Server übertragen – warte auf Bestätigung (Zeitlimit 118 s) …');
    onProgress('Erneuter Versuch 2 von 3 in 2 s …');
    return {ok:false,error:'Zeitüberschreitung nach 118 s'};
  };
  h.window.LocalOllama.generate=async()=>({markdown:'===DOKUMENT===\n# Projektziel & Umfang\nInhalt\n===ZUSAMMENFASSUNG===\nOk.\n===STATUS===\nvollständig\n===RÜCKFRAGEN===\nkeine'});
  const flush=async()=>{for(let i=0;i<40;i++)await new Promise(resolve=>setImmediate(resolve));};
  h.window.testOpenProjectKnowledgeEditor('p1',{mode:'buildout'});
  await flush();
  const dialog=h.dialogs[0];
  dialog.listeners.change({target:{hasAttribute:name=>name==='data-buildout-auto',checked:false}});
  dialog.listeners.click({target:{closest:()=>({getAttribute:name=>name==='data-knowledge-editor-action'?'buildout-run':null})}});
  await flush();
  assert.equal(writes,2);
  const failed=dialog.querySelector('[data-buildout-process]').innerHTML;
  assert.match(failed,/kw-phase is-done[^]*?Index-Dokument aktualisieren/);
  assert.match(failed,/kw-phase is-error[^]*?Fortschritt speichern[^]*?kw-phase-log[^]*?Erneuter Versuch 2 von 3[^]*?Zeitüberschreitung nach 118 s/);
  assert.match(dialog.querySelector('[data-buildout-status]').textContent,/fehlgeschlagen bei „Fortschritt speichern“: .*Zeitüberschreitung nach 118 s/);
});

test('mehrere KI-Dokumente werden parallel gesichert und mit einem Projekt-Schreibvorgang bestätigt',async()=>{
  const h=harness('ollama',{tree:[]});
  h.project.infoHub={attachments:[{id:'d1',kind:'ki-dokument',name:'Architektur.md',size:10,dataUrl:'data:text/markdown;charset=utf-8,'+encodeURIComponent('# Alt')}]};
  let writes=0,confirms=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  const history=[];
  h.window.testOverrides.postBackendJson=async(url,payload)=>{history.push(payload);await gate;return {ok:true};};
  h.window.DataLayer.updateProject=()=>{writes+=1;return true;};
  h.window.DataLayer.confirmProjectSave=async({onProgress})=>{confirms+=1;onProgress('12 KB werden übertragen …');return {ok:true,error:''};};
  h.window.DataLayer.generateId=()=> 'd2';
  let alongsideDone=false;
  const phases=[];
  const pending=h.window.ProjectsModule.saveKnowledgeDocuments('p1',[
    {documentId:'d1',name:'Architektur.md',markdown:'# Neu'},{documentId:'',name:'Tests',markdown:'# Tests'}
  ],(phase,info)=>phases.push(phase+':'+info.done+'/'+info.total+':'+info.message),{
    alongside:new Promise(resolve=>setTimeout(()=>{alongsideDone=true;resolve();},5)),
    beforeSave:(project,items)=>{project.aiKnowledge={filePath:'x'};assert.equal(items.length,2);}
  });

  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(history.length,2);
  assert.equal(history[0].previousMarkdown,'# Alt');
  release();
  const saved=await pending;
  assert.ok(alongsideDone);
  assert.deepEqual(saved.map(item=>item.name),['Architektur.md','Tests.md']);
  assert.equal(writes,1);
  assert.equal(confirms,1);
  assert.equal(h.project.infoHub.attachments.length,2);
  assert.match(decodeURIComponent(h.project.infoHub.attachments[0].dataUrl.split(',')[1]),/# Neu/);
  assert.equal(h.project.aiKnowledge.filePath,'x');
  assert.match(phases[0],/^history:0\/2:2 Dokumente .* parallel/);
  assert.ok(phases.some(entry=>/^history:2\/2:Versionen gesichert: 2 von 2/.test(entry)));
  assert.ok(phases.some(entry=>/^project:/.test(entry)));
  assert.ok(phases.some(entry=>/^save:.*12 KB/.test(entry)));
});

test('KI-Dokumente weisen veraltete Generierung und Änderungen während der Sicherung ab',async()=>{
  const h=harness('ollama',{tree:[]});
  const attachment={id:'d1',kind:'ki-dokument',name:'Architektur.md',size:10,
    dataUrl:'data:text/markdown;charset=utf-8,'+encodeURIComponent('# Aktuell')};
  h.project.infoHub={attachments:[attachment]};
  let writes=0,release;
  h.window.DataLayer.updateProject=()=>{writes++;return true;};
  await assert.rejects(h.window.ProjectsModule.saveKnowledgeDocuments('p1',[
    {documentId:'d1',name:'Architektur.md',markdown:'# KI',expectedMarkdown:'# Veraltet'}
  ]),/während der KI-Verarbeitung geändert/);
  assert.equal(writes,0);
  h.window.testOverrides.postBackendJson=()=>new Promise(resolve=>{release=resolve;});
  const pending=h.window.ProjectsModule.saveKnowledgeDocuments('p1',[
    {documentId:'d1',name:'Architektur.md',markdown:'# KI',expectedMarkdown:'# Aktuell'}
  ]);
  await new Promise(resolve=>setImmediate(resolve));
  attachment.dataUrl='data:text/markdown;charset=utf-8,'+encodeURIComponent('# Anderes Gerät');
  release({ok:true});
  await assert.rejects(pending,/zwischenzeitlich geändert oder entfernt/);
  assert.equal(writes,0);
  assert.match(decodeURIComponent(attachment.dataUrl),/# Anderes Gerät/);
});
