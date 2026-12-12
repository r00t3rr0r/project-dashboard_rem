const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

// Test-environment prompts get their own answer, so answer sequences of the other prompts stay as written.
function routeTestEnv(overrides){
  const ai=overrides.LocalOllama;
  if(!ai||!ai.generate)return overrides;
  const answer=overrides.testEnvAnswer===undefined?'{}':overrides.testEnvAnswer;
  return {...overrides,LocalOllama:{...ai,generate:async(path,payload,options)=>{
    const prompt=String(payload&&(payload.devPrompt||payload.prompt)||'');
    if(/Du richtest eine isolierte Prüfinstanz/.test(prompt)&&!/Fehlgeschlagene Vorbereitung/.test(prompt))return {text:answer,model:'m'};
    return ai.generate(path,payload,options);
  }}};
}

function load(overrides={}){
  overrides=routeTestEnv(overrides);
  const window={
    DataLayer:{getProjectById:id=>({id,title:'Shop',github:{owner:'acme',repo:'shop',url:'https://github.com/acme/shop'}}),getTasks:()=>[]},
    ProjectsModule:{getGitHubApiToken:()=>'tok'},
    AuthManager:{getMode:()=>'admin',getCurrentUser:()=>({name:'Ada'})},
    ...overrides
  };
  const sandbox={window,console,setTimeout:(fn)=>{fn();return 1;},clearTimeout(){},AbortController,TextDecoder,fetch:overrides.fetch};
  // Only the script's own src is read at load time; without document afterwards the module skips rendering.
  if(overrides.scriptSrc)sandbox.document={currentScript:{src:overrides.scriptSrc},addEventListener(){}};
  const source=fs.readFileSync(path.join(__dirname,'../modules/dev-studio.js'),'utf8')
    .replace('_test:{saveSession:saveSession,','_test:{prepareWorkspace:prepareWorkspace,loadBranches:loadBranches,api:api,saveSession:saveSession,');
  vm.runInNewContext(source,sandbox);
  delete sandbox.document;
  return {api:window.DevStudio._test,window,sandbox};
}

test('workspace retries rejected credentials and uses the successful token for the same user',async()=>{
  const calls=[];
  let userId='u1';
  const {api}=load({
    ProjectsModule:{getGitHubApiToken:()=> 'old-token',getGitHubTokenCandidates:()=>['old-token','user-token','']},
    AuthManager:{getMode:()=> 'admin',getCurrentUser:()=>({id:userId})},
    fetch:async(url,init)=>{
      calls.push({url,token:init.headers['X-GitHub-Token']});
      if(url==='/api/dev/workspace'&&init.headers['X-GitHub-Token']!=='user-token')
        return {ok:false,status:403,json:async()=>({error:'Repository nicht gefunden oder kein Zugriff'})};
      return {ok:true,status:200,json:async()=>({action:'cloned',baseBranch:'main',currentBranch:'main',head:'abc',files:[],totalFiles:0})};
    }
  });
  const session=api.createSession({id:'p1',github:{owner:'acme',repo:'shop'}});
  await api.prepareWorkspace(session);
  await api.api('POST','/api/dev/push',{sessionId:session.id});
  assert.deepEqual(calls.map(call=>call.token),['old-token','user-token','user-token']);
  userId='u2';
  await api.api('POST','/api/dev/push',{sessionId:session.id});
  assert.equal(calls.at(-1).token,'old-token');
});

test('workspace never retries dashboard authorization or unrelated failures',async()=>{
  const calls=[];
  const {api}=load({
    ProjectsModule:{getGitHubApiToken:()=> 'old-token',getGitHubTokenCandidates:()=>['old-token','user-token']},
    fetch:async(_url,init)=>{
      calls.push(init.headers['X-GitHub-Token']);
      return {ok:false,status:403,json:async()=>({error:'Anmeldung erforderlich',authRequired:true})};
    }
  });
  const session=api.createSession({id:'p1',github:{owner:'acme',repo:'shop'}});
  await assert.rejects(api.prepareWorkspace(session),/Anmeldung erforderlich/);
  assert.deepEqual(calls,['old-token']);
});

test('branch loading uses shared GitHub fallback and reports failures',async()=>{
  const errors=[];
  const {api}=load({
    ProjectsModule:{getGitHubApiToken:()=> 'old-token',fetchGitHubViaBackend:async()=>{throw new Error('Zugriff verweigert');}},
    QuickTaskModule:{showToast:(message)=>errors.push(message)}
  });
  const session=api.createSession({id:'p1',github:{owner:'acme',repo:'shop'}});
  await api.loadBranches(session);
  assert.match(errors[0],/Zugriff verweigert/);
  assert.equal(api.ui.branches.p1,undefined);
});

test('parses SEARCH/REPLACE, new-file and delete blocks with decorated headers',()=>{
  const {api}=load();
  const parsed=api.parseEditBlocks([
    '<think>plan</think>ZUSAMMENFASSUNG: Begrüßung angepasst',
    '**DATEI: `src/app.js`**',
    '<<<<<<< SEARCH','  return a;','=======','  return b;','>>>>>>> REPLACE',
    'NEUE DATEI: src/new.js','<<<<<<< CONTENT','export const x = 1;','>>>>>>> END',
    'DATEI LÖSCHEN: old.js',
    'DATEI: src/cut.js','<<<<<<< SEARCH','abgeschnitten'
  ].join('\n'));
  assert.equal(parsed.summary,'Begrüßung angepasst');
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.edits)),[
    {op:'replace',path:'src/app.js',search:'  return a;',replace:'  return b;'},
    {op:'write',path:'src/new.js',content:'export const x = 1;\n'},
    {op:'delete',path:'old.js'}
  ]);
  assert.match(parsed.warnings[0],/Unvollständiger Block für src\/cut\.js/);
  const numbered=api.parseEditBlocks('DATEI: t.js\n<<<<<<< SEARCH\n    1| a\n    2| \n=======\n    1| b\n   10|   c\n>>>>>>> REPLACE');
  assert.equal(numbered.edits[0].search,'a\n');
  assert.equal(numbered.edits[0].replace,'b\n  c');
  const none=api.parseEditBlocks('KEINE ÄNDERUNGEN – bereits umgesetzt');
  assert.equal(none.noChanges,true);
  assert.equal(none.noChangesReason,'bereits umgesetzt');
});

test('normalizes AI plans with defaults and keeps execution state only when asked',()=>{
  const {api}=load();
  const plan=api.normalizePlan({title:'Rechnungen',steps:[{title:'PDF Export',type:'unbekannt',files:['./src/pdf.js',''],status:'done'},{}]});
  assert.equal(plan.steps.length,2);
  assert.equal(plan.steps[0].type,'feature');
  assert.deepEqual(Array.from(plan.steps[0].files),['src/pdf.js']);
  assert.equal(plan.steps[0].commitMessage,'feat: pdf export');
  assert.equal(plan.steps[0].status,'pending');
  const kept=api.normalizePlan({steps:[{id:'s1',title:'x',status:'running',commit:{sha:'abc'}}]},true);
  assert.equal(kept.steps[0].id,'s1');
  assert.equal(kept.steps[0].status,'pending');
  assert.equal(kept.steps[0].commit.sha,'abc');
});

test('knowledge digest keeps every section within the budget',()=>{
  const {api}=load();
  const text=['# A','a'.repeat(5000),'## B','b'.repeat(5000),'## C','kurz'].join('\n');
  const digest=api.digestDocument(text,1500);
  assert.ok(digest.text.length<=1500);
  assert.ok(digest.truncated);
  for(const heading of ['### A','### B','### C'])assert.ok(digest.text.includes(heading));
});

test('session saves serialize, coalesce and acknowledge only the latest revision',async()=>{
  const writes=[],releases=[];
  const {api}=load({fetch:async(url,init)=>{
    assert.equal(url,'/api/dev/session');
    const body=JSON.parse(init.body);
    writes.push(body.session);
    return new Promise(resolve=>releases.push(()=>resolve({ok:true,json:async()=>({revision:writes.length})})));
  }});
  const session=api.createSession({id:'p1',title:'Project'});
  const first=api.saveSession(session);
  await new Promise(resolve=>setImmediate(resolve));
  session.notes='second';
  const second=api.saveSession(session);
  session.notes='latest';
  const third=api.saveSession(session);
  let confirmed=false;
  first.then(()=>{confirmed=true;});
  assert.equal(writes.length,1);
  releases.shift()();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(confirmed,false);
  assert.equal(writes.length,2);
  assert.equal(writes[1].revision,1);
  assert.equal(writes[1].notes,'latest');
  releases.shift()();
  await Promise.all([first,second,third]);
  assert.equal(session.revision,2);
});

test('loading a session does not mark another device planning or verification as failed',()=>{
  const {api}=load();
  const session=api.normalizeSession({id:'other-device',status:'planning',verification:{rounds:[{
    status:'running',phases:[{status:'active'}]
  }]},knowledgeReview:{status:'running'}});
  assert.equal(session.status,'planning');
  assert.equal(session.verification.rounds[0].status,'running');
  assert.equal(session.verification.rounds[0].phases[0].status,'active');
  assert.equal(session.knowledgeReview.status,'running');
});

test('a rejected session reservation prevents AI and workspace operations',async()=>{
  const calls=[];
  let aiCalls=0;
  const {api}=load({fetch:async(url)=>{
    calls.push(url);
    const conflict=url==='/api/dev/lease';
    return {ok:!conflict,status:conflict?409:200,json:async()=>conflict?{error:'Another device is working'}:{}};
  },LocalOllama:{generate:async()=>{aiCalls++;return {text:''};}}});
  const session=api.createSession({id:'p1'});
  session.request='Work';
  session.plan=api.normalizePlan({steps:[{title:'Change',files:['app.js']}]});
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/test',autoPush:false,createPullRequest:false});
  await api.runExecution(session);
  assert.equal(aiCalls,0);
  assert.ok(calls.includes('/api/dev/lease'));
  assert.equal(calls.includes('/api/dev/workspace'),false);
});

for(const prFails of [false,true])test('executes a step, repairs a non-applicable edit, commits, pushes and '+(prFails?'survives a failing':'opens a')+' pull request',async()=>{
  const calls=[];
  let applyCount=0;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=(data,status=200)=>({ok:status<300,status,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({checksEnabled:false});
    if(url==='/api/dev/lease')return reply({ok:true});
    if(url==='/api/dev/workspace')return reply({action:'cloned',baseBranch:'main',currentBranch:'main',head:'a'.repeat(40),files:[{path:'src/app.js'}],totalFiles:1,dirty:false});
    if(url==='/api/dev/branch')return reply({ok:true,created:true,head:'a'.repeat(40)});
    if(url==='/api/dev/files')return reply({files:[{path:'src/app.js',exists:true,lines:2,chars:20,content:'const a = 1;\nexport default a;'}]});
    if(url==='/api/dev/search')return reply({snippets:[]});
    if(url==='/api/dev/apply'){
      applyCount++;
      if(applyCount===1)return reply({ok:false,results:[{ok:false,op:'replace',path:'src/app.js',error:'Der SEARCH-Block wurde in der Datei nicht gefunden.'}]},422);
      return reply({ok:true,files:[{path:body.edits[0].path,added:1,removed:1}],added:1,removed:1,patch:'+x'});
    }
    if(url==='/api/dev/revert')return reply({ok:true});
    if(url==='/api/dev/commit')return reply({ok:true,sha:(applyCount===2?'b':'c').repeat(40),branch:'ki/test',files:['src/app.js']});
    if(url==='/api/dev/push')return reply({ok:true});
    if(url==='/api/dev/pull-request')return prFails?reply({error:'Bad credentials'},401):reply({ok:true,created:true,number:7,url:'https://github.com/acme/shop/pull/7'});
    if(url==='/api/dev/session')return reply({ok:true});
    throw new Error('unexpected '+url);
  };
  const prompts=[];
  const answers=[
    'DATEI: src/app.js\n<<<<<<< SEARCH\nconst a = 0;\n=======\nconst a = 2;\n>>>>>>> REPLACE',
    'ZUSAMMENFASSUNG: Wert erhöht\nDATEI: src/app.js\n<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 2;\n>>>>>>> REPLACE'
  ];
  const {api}=load({fetch,LocalOllama:{generate:async(_path,payload,options)=>{
    prompts.push(payload.devPrompt);
    options.onProgress('…');
    return {text:answers[prompts.length-1],model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop',url:'https://github.com/acme/shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Wert erhöhen',title:'Wert',status:'planned'});
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/test',verify:false});
  session.analysis={knowledgeDigest:'Wissen',tree:['src/app.js']};
  session.plan=api.normalizePlan({title:'Wert',summary:'s',steps:[{title:'Wert ändern',description:'In `src/app.js` den Wert ändern',files:['src/app.js'],commitMessage:'feat: raise value'}]});
  await api.runExecution(session);
  assert.equal(session.status,'completed');
  const step=session.plan.steps[0];
  assert.equal(step.status,'done');
  assert.equal(step.summary,'Wert erhöht');
  assert.equal(step.commit.sha,'b'.repeat(40));
  assert.equal(step.commit.pushed,true);
  assert.match(prompts[1],/Der SEARCH-Block wurde in der Datei nicht gefunden/);
  assert.match(prompts[0],/=== Datei: src\/app\.js \(2 Zeilen\) ===\nconst a = 1;/);
  const commitCall=calls.find(call=>call.url==='/api/dev/commit');
  assert.match(commitCall.body.message,/^feat: raise value\n\n[\s\S]*Schritt 1\/1/);
  assert.equal(commitCall.body.authorName,'Ada');
  const docs=calls.filter(call=>call.url==='/api/dev/apply').pop();
  assert.match(docs.body.edits[0].path,/^docs\/ki-entwicklung\/\d{4}-\d{2}-\d{2}-wert\.md$/);
  if(prFails){
    assert.equal(session.execution.pullRequest,undefined);
    assert.equal(session.execution.pullRequestError,'Bad credentials');
  }else assert.equal(session.execution.pullRequest.number,7);
  assert.ok(session.log.some(entry=>entry.level==='error'&&/Nicht anwendbar/.test(entry.msg)));
});

test('JSON planning calls retry invalid and truncated answers with a larger budget',async()=>{
  const budgets=[];
  const answers=[{text:'{"understanding": "x", "searchTerms": ["a" "b"]}'},{error:'Die KI-Antwort wurde abgeschnitten.'},{text:'{"understanding":"ok"}'}];
  const {api}=load({LocalOllama:{generate:async(_path,payload)=>{
    budgets.push(payload.maxTokens);
    const next=answers[budgets.length-1];
    if(next.error){const error=new Error(next.error);error.code='AI_OUTPUT_TRUNCATED';throw error;}
    return {text:next.text,model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  const result=await api.aiJson(session,'Analyse','Prompt',{maxTokens:3000});
  assert.equal(result.data.understanding,'ok');
  assert.deepEqual(budgets,[3000,3000,6000]);
});

test('a step whose edits change nothing is skipped without a commit and gets a unique branch name',async()=>{
  const urls=[];
  const fetch=async(url,init)=>{
    urls.push(url);
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/workspace')return reply({action:'reused',baseBranch:'main',currentBranch:'ki/x',head:'a',files:[],totalFiles:0});
    if(url==='/api/dev/branch')return reply({ok:true,created:false,head:'a'});
    if(url==='/api/dev/files')return reply({files:[{path:'a.js',exists:true,lines:1,chars:5,content:'x = 1'}]});
    if(url==='/api/dev/apply')return reply({ok:true,files:[],added:0,removed:0,patch:''});
    return reply({ok:true});
  };
  const {api}=load({fetch,LocalOllama:{generate:async()=>({text:'DATEI: a.js\n<<<<<<< SEARCH\nx = 1\n=======\nx = 1\n>>>>>>> REPLACE'})}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'r',title:'Gleich'});
  assert.match(api.defaultWorkBranch(session),new RegExp('^ki/\\d{8}-gleich-'+session.id.slice(-5)+'$'));
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/x',docsCommit:false,createPullRequest:false,autoPush:false});
  session.plan=api.normalizePlan({steps:[{title:'Nichts',files:['a.js']}]});
  await api.runExecution(session);
  assert.equal(session.plan.steps[0].status,'skipped');
  assert.ok(!urls.includes('/api/dev/commit'));
});

test('each development keeps one linked task with subtasks, labels, links, notes and effort up to date',()=>{
  const tasks=[],labels=[];
  const DataLayer={
    getProjectById:id=>({id,title:'Shop',github:{owner:'acme',repo:'shop'}}),getTasks:()=>tasks,
    getLabels:()=>labels,createLabel:label=>{label.id='l'+labels.length;labels.push(label);return label;},
    generateId:()=>'id'+Math.random().toString(36).slice(2),
    createTask:task=>{task.id='task1';tasks.push(task);return task;},
    getTaskById:id=>tasks.find(task=>task.id===id),
    updateTask:task=>{tasks[tasks.findIndex(item=>item.id===task.id)]=task;return true;}
  };
  const {api}=load({DataLayer,fetch:async()=>({ok:true,status:200,json:async()=>({})})});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  Object.assign(session,{request:'Login bauen',title:'Login',status:'planning'});
  session.settings.workBranch='ki/login';
  api.syncTask(session);
  assert.equal(session.taskId,'task1');
  assert.equal(tasks[0].status,'in-progress');
  assert.equal(tasks[0].projectId,'p1');
  assert.deepEqual(Array.from(tasks[0].assigneeIds),[]);
  assert.equal(tasks[0].subtasks.length,1);
  session.status='executing';
  session.analysis={understanding:'Formular'};
  session.plan=api.normalizePlan({title:'Login',summary:'s',risks:['Session-Handling'],steps:[
    {title:'Formular',type:'feature',files:['src/login.js'],estimateMinutes:45},{title:'Tests',type:'test',files:['test/login.test.js'],estimateMinutes:30}]});
  session.plan.steps[0].status='done';
  session.plan.steps[0].commit={sha:'abcdef1234',url:'https://github.com/acme/shop/commit/abcdef1234'};
  session.plan.steps[0].diff={files:[{path:'src/login.js',added:3,removed:0}],added:3,removed:0};
  session.execution={commits:[{sha:'abcdef1234'}]};
  session.notes='Passwort-Regeln klären';
  api.syncTask(session);
  const task=tasks[0];
  assert.deepEqual(Array.from(task.subtasks,item=>item.completed),[true,true,false,false,false]);
  assert.equal(task.subtasks[3].title,'Projektwissen prüfen & aktualisieren');
  assert.match(task.subtasks[1].title,/^Schritt 1: Formular – src\/login\.js · abcdef1$/);
  assert.equal(task.effortHours,1.75);
  assert.deepEqual(Array.from(labels,label=>label.name),['KI-Entwicklung','Feature','Tests']);
  assert.deepEqual(Array.from(task.labels),['l0','l1','l2']);
  assert.ok(task.attachments.some(link=>/Commit abcdef1/.test(link.name)&&link.url.endsWith('abcdef1234')));
  assert.ok(task.attachments.some(link=>link.name==='Branch ki/login'));
  assert.match(task.description,/Wichtige Dateien:\n- src\/login\.js/);
  assert.match(task.description,/Session-Handling/);
  assert.ok(task.notes.some(note=>note.text==='Erkenntnisse: Passwort-Regeln klären'));
  session.status='failed';
  session.plan.steps[1].status='failed';session.plan.steps[1].lastError='Exit 1';
  api.syncTask(session);
  assert.equal(tasks[0].status,'in-progress');
  assert.equal(tasks[0].devStatusDetail,'Schritt „Tests“: Exit 1');
  session.plan.steps[1].status='pending';
  session.status='completed';
  session.execution.pullRequest={url:'https://github.com/acme/shop/pull/3',number:3};
  api.syncTask(session);
  assert.equal(tasks[0].status,'review');
  assert.equal(tasks.length,1);
  const snapshot=api.runSnapshot(session);
  assert.equal(snapshot.taskId,'task1');
  assert.equal(snapshot.steps[0].detail,'abcdef1 · +3/−0');
});

test('knowledge proposals are matched to documents and applied in the right section',()=>{
  const {api}=load();
  const raw={name:'Projektwissen (Rohdatei)',kind:'raw',text:'# Wissen\n\n## API\n- GET /a\n\n## Tests\n- node --test\n'};
  const area={name:'Architektur.md',kind:'area',documentId:'d1',text:'# Architektur\n\n## Module\n- `src/calc.js`: add\n'};
  const proposals=api.normalizeKnowledgeProposals({proposals:[
    {document:'Architektur',section:'Module',action:'update',current:'- `src/calc.js`: add',proposed:'- `src/calc.js`: add, multiply',reason:'Commit abc'},
    {document:'unbekannt',section:'API',action:'add',proposed:'- GET /b'},
    {document:'Projektwissen (Rohdatei)',section:'Neu',action:'mention',proposed:'Siehe docs/ki-entwicklung/.'},
    {document:'Projektwissen (Rohdatei)',section:'Tests',action:'remove',current:'gibt es nicht'},
    {document:'Architektur.md',section:'Module',action:'update',current:'veraltet',proposed:'- `src/x.js`'}
  ]},[raw,area]);
  const loose=api.normalizeKnowledgeProposals({proposals:[{document:'Architektur.md',section:'Module',action:'update',current:'src/calc.js: add.',proposed:'`src/calc.js`: add, multiply'}]},[raw,area])[0];
  assert.equal(loose.currentFound,true);
  assert.equal(loose.current,'- `src/calc.js`: add');
  assert.equal(api.applyKnowledgeProposal(area.text,loose),'# Architektur\n\n## Module\n- `src/calc.js`: add, multiply\n');
  const relabeled=api.normalizeKnowledgeProposals({proposals:[
    {document:'Projektwissen (Rohdatei)',section:'Tests',action:'add',current:'node --test',proposed:'node --test (add, multiply)'},
    {document:'Projektwissen (Rohdatei)',section:'Tests',action:'add',current:'gibt es nicht',proposed:'- neu'}]},[raw,area]);
  assert.equal(relabeled[0].action,'update');
  assert.equal(api.applyKnowledgeProposal(raw.text,relabeled[0]),'# Wissen\n\n## API\n- GET /a\n\n## Tests\n- node --test (add, multiply)\n');
  assert.equal(relabeled[1].current,'');
  assert.equal(relabeled[1].currentFound,true);
  assert.equal(proposals.length,4);
  assert.equal(proposals[0].docKey,'doc:d1');
  assert.equal(proposals[1].docKey,'raw');
  assert.equal(proposals[3].currentFound,false);
  assert.equal(api.applyKnowledgeProposal(area.text,proposals[0]),'# Architektur\n\n## Module\n- `src/calc.js`: add, multiply\n');
  assert.equal(api.applyKnowledgeProposal(raw.text,proposals[1]),'# Wissen\n\n## API\n- GET /a\n- GET /b\n\n## Tests\n- node --test\n');
  assert.match(api.applyKnowledgeProposal(raw.text,proposals[2]),/- node --test\n\n## Neu\n\nSiehe docs\/ki-entwicklung\/\.\n$/);
  assert.equal(api.applyKnowledgeProposal(area.text,proposals[3]),'# Architektur\n\n## Module\n- `src/calc.js`: add\n- `src/x.js`\n');
});

test('accepted knowledge changes are saved to the raw file and area documents, rejected ones are skipped',async()=>{
  const posts=[],upserts=[];
  const rawText='# Wissen\n\n## API\n- GET /a\n';
  const project={id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'},aiKnowledge:{filePath:'data/project-knowledge/p.md',buildout:{steps:{stack:{documentId:'d1'}}}},
    infoHub:{attachments:[{id:'d1',name:'Architektur.md',dataUrl:'data:text/markdown;charset=utf-8,'+encodeURIComponent('# Architektur\n\n## Module\n- a\n')}]}};
  const fetch=async(url,init)=>{
    if(url.startsWith('/api/ai/project-knowledge'))return {ok:true,status:200,text:async()=>rawText};
    const body=init&&init.body?JSON.parse(init.body):{};
    if(url==='/api/project-knowledge'){posts.push(body);return {ok:true,status:200,json:async()=>({ok:true,filePath:'data/project-knowledge/p.md',bytes:10})};}
    return {ok:true,status:200,json:async()=>({ok:true})};
  };
  const {api,window}=load({fetch,DataLayer:{getProjectById:()=>project,getTasks:()=>[],updateProject(){}},
    ProjectsModule:{getGitHubApiToken:()=>'',saveKnowledgeDocuments:async(projectId,docs,onPhase,options)=>{
      upserts.push(...docs.map(doc=>[projectId,doc.documentId,doc.name,doc.markdown]));
      onPhase('history',{message:'gesichert',done:docs.length,total:docs.length});
      await options.alongside;
      options.beforeSave(project,[]);
      onPhase('save',{message:'bestätigt'});
      return docs.map(doc=>({id:doc.documentId,name:doc.name}));
    }}});
  window.confirm=()=>true;
  const session=api.createSession(project);
  Object.assign(session,{request:'r',status:'completed'});
  session.knowledgeReview={status:'pending',proposals:[
    {id:'a',action:'add',docKey:'raw',docName:'Projektwissen (Rohdatei)',section:'API',proposed:'- GET /b',decision:'accepted'},
    {id:'b',action:'add',docKey:'doc:d1',docName:'Architektur.md',section:'Module',proposed:'- b',decision:'accepted'},
    {id:'c',action:'add',docKey:'raw',docName:'Projektwissen (Rohdatei)',section:'API',proposed:'- GET /nein',decision:'rejected'}
  ]};
  await api.applyKnowledgeDecisions(session);
  assert.equal(session.knowledgeReview.status,'applied');
  assert.equal(posts.length,1);
  assert.equal(posts[0].markdown,'# Wissen\n\n## API\n- GET /a\n- GET /b\n');
  assert.equal(posts[0].expectedMarkdown,rawText);
  assert.equal(upserts.length,1);
  assert.equal(upserts[0][1],'d1');
  assert.equal(upserts[0][3],'# Architektur\n\n## Module\n- a\n- b\n');
  assert.equal(project.aiKnowledge.filePath,'data/project-knowledge/p.md');
  assert.equal(api.ui.knowledgeProgress,null);
  assert.equal(api.ui.knowledgeApplying,false);
  assert.ok(session.log.some(entry=>/Versionen sichern abgeschlossen/.test(entry.msg)));
});

test('verification evaluates HTTP expectations, parses findings with fixes and normalizes test plans',()=>{
  const {api}=load();
  const test={expect:{status:[200,201],bodyContains:['ok'],bodyNotContains:['Error'],json:{'data.items[0].id':3,count:'2'}}};
  assert.deepEqual(Array.from(api.evaluateExpectations(test,{status:201,body:'{"ok":1,"count":2,"data":{"items":[{"id":3}]}}'})),[]);
  const failures=Array.from(api.evaluateExpectations(test,{status:500,body:'Error'}));
  assert.equal(failures[0],'Status 500 statt 200 oder 201');
  assert.ok(failures.includes('Antwort enthält „ok“ nicht'));
  assert.ok(failures.includes('Antwort ist kein gültiges JSON'));
  assert.deepEqual(Array.from(api.evaluateExpectations({expect:{}},{status:0,error:'Keine Antwort: refused'})),['Keine Antwort: refused']);
  const parsed=api.parseFindings([
    'ZUSAMMENFASSUNG: Division durch 0 stürzt ab.',
    'BEFUND: Division durch 0','SCHWERE: hoch','BESCHREIBUNG: divide(1,0) wirft','statt 400 zu liefern.','BELEG: Test „Division durch 0“ → HTTP 500',
    'KORREKTUR:','DATEI: src/calc.js','<<<<<<< SEARCH','return a / b;','=======','if (b === 0) throw new RangeError("b");\nreturn a / b;','>>>>>>> REPLACE','ENDE',
    '**BEFUND:** Test erwartet falschen Text','SCHWERE: niedrig','BESCHREIBUNG: Test fehlerhaft','ENDE'
  ].join('\n'));
  assert.equal(parsed.summary,'Division durch 0 stürzt ab.');
  assert.equal(parsed.findings.length,2);
  assert.equal(parsed.findings[0].severity,'hoch');
  assert.equal(parsed.findings[0].description,'divide(1,0) wirft\nstatt 400 zu liefern.');
  assert.equal(parsed.findings[0].evidence,'Test „Division durch 0“ → HTTP 500');
  assert.equal(parsed.findings[0].edits[0].search,'return a / b;');
  assert.equal(parsed.findings[1].edits.length,0);
  assert.equal(api.parseFindings('KEINE BEFUNDE').none,true);
  const plan=api.normalizeTestPlan({runtime:{startCommand:'npm start'},apiTests:[{method:'post',path:'http://localhost:3000/api/x',expect:{status:201}},{path:'api/y'}],browser:{steps:[]}});
  assert.equal(plan.tests[0].method,'POST');
  assert.equal(plan.tests[0].path,'/api/x');
  assert.equal(plan.tests[1].path,'/api/y');
  assert.equal(plan.browser,null);
  assert.equal(plan.runtime.readyPath,'/');
  const copied=api.normalizeTestPlan({apiTests:[{path:'/a',expect:{status:200,bodyContains:['Text','ok'],json:{'feld.unterfeld':'Wert',result:2}}}]});
  assert.deepEqual(JSON.parse(JSON.stringify(copied.tests[0].expect)),{status:200,bodyContains:['ok'],json:{result:2}});
  const cut=api.parseFindings('BEFUND: A\nSCHWERE: hoch\nKORREKTUR:\nDATEI: a.js\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE\nENDE\nBEFUND: B\nSCHWERE: mittel\nKORREKTUR:\nDATEI: b.js\n<<<<<<< SEARCH\nx');
  assert.deepEqual(Array.from(cut.findings,finding=>finding.complete),[true,false]);
});

test('a verification round runs AI tests on the isolated server and approved fixes are committed',async()=>{
  const calls=[];
  let runtimeStarted=false;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,browserAvailable:false,checksEnabled:false});
    if(url==='/api/dev/files')return reply({files:body.paths.map(path=>({path,exists:true,lines:1,chars:10,content:'return a / b;'}))});
    if(url==='/api/dev/runtime/start'){runtimeStarted=true;return reply({ok:true,state:'starting'});}
    if(url.startsWith('/api/dev/runtime?'))return reply({state:runtimeStarted?'running':'stopped',port:4321,logs:[{seq:1,source:'system',text:'Erreichbar auf Port 4321'}],logSeq:1});
    if(url==='/api/dev/runtime/request')return reply(body.path==='/div?a=1&b=0'?{status:500,body:'Error: Infinity',durationMs:3}:{status:200,body:'{"result":2}',durationMs:2});
    if(url==='/api/dev/apply')return reply({ok:true,files:[{path:'src/calc.js',added:1,removed:0}],patch:'+if'});
    if(url==='/api/dev/commit')return reply({ok:true,sha:'f'.repeat(40),branch:'ki/x'});
    return reply({ok:true});
  };
  const answers=[
    JSON.stringify({runtime:{startCommand:'node server.js',readyPath:'/'},apiTests:[
      {name:'Division',method:'GET',path:'/div?a=4&b=2',expect:{status:200,json:{result:2}}},
      {name:'Division durch 0',method:'GET',path:'/div?a=1&b=0',expect:{status:400}}],browser:null}),
    'ZUSAMMENFASSUNG: Fehlerfall fehlt.\nBEFUND: Division durch 0 liefert 500\nSCHWERE: hoch\nBESCHREIBUNG: Kein Fehlerfall\nBELEG: Test Division durch 0\nKORREKTUR:\nDATEI: src/calc.js\n<<<<<<< SEARCH\nreturn a / b;\n=======\nif (b === 0) throw new RangeError();\nreturn a / b;\n>>>>>>> REPLACE\nENDE'
  ];
  let aiCalls=0;
  const {api}=load({fetch,LocalOllama:{generate:async()=>({text:answers[aiCalls++],model:'m'})}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Division',title:'Division',status:'verifying'});
  Object.assign(session.settings,{workBranch:'ki/x',autoPush:false});
  session.analysis={tree:['src/calc.js','package.json','server.js']};
  session.plan=api.normalizePlan({steps:[{title:'divide',files:['src/calc.js']}]});
  session.plan.steps[0].status='done';
  session.execution={commits:[]};
  api.ensureVerification(session).options.autoRecheck=false;
  await api.runVerificationRound(session);
  const round=session.verification.rounds[0];
  assert.equal(round.status,'done');
  assert.equal(session.verification.runtime.startCommand,'node server.js');
  assert.deepEqual(Array.from(round.tests,test=>test.passed),[true,false]);
  assert.equal(round.tests[1].failures[0],'Status 500 statt 400');
  assert.equal(round.findings.length,1);
  assert.equal(round.findings[0].decision,'accepted');
  assert.equal(session.status,'verifying');
  await api.applyFindings(session);
  assert.equal(round.findings[0].applied,true);
  assert.equal(round.fixCommit.sha,'f'.repeat(40));
  const commit=calls.find(call=>call.url==='/api/dev/commit');
  assert.match(commit.body.message,/^fix: division durch 0 liefert 500\n\n- Division durch 0 liefert 500/);
  assert.equal(calls.find(call=>call.url==='/api/dev/apply').body.edits[0].replace,'if (b === 0) throw new RangeError();\nreturn a / b;');
  assert.ok(calls.some(call=>call.url==='/api/dev/runtime/stop'));
  assert.equal(session.execution.commits.length,1);
});

test('the verification stage is never skipped and stays usable after completion',async()=>{
  const calls=[];
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:false,browserAvailable:false,checksEnabled:false});
    if(url==='/api/dev/workspace')return reply({action:'reused',baseBranch:'main',currentBranch:'ki/x',head:'a',files:[],totalFiles:0});
    return reply({ok:true});
  };
  const {api}=load({fetch,LocalOllama:{generate:async()=>{throw new Error('AI aus');}}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'X',title:'X'});
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/x',docsCommit:false,createPullRequest:false,autoPush:false});
  session.plan=api.normalizePlan({steps:[{title:'a',files:['a.js']}]});
  session.plan.steps[0].status='done';
  assert.equal(api.stageReachable(session,'verify'),false);
  await api.runExecution(session);
  assert.equal(session.status,'verifying');
  assert.ok(api.stageReachable(session,'verify'));
  assert.ok(session.log.some(entry=>/PROJECT_DASHBOARD_DEV_CHECKS/.test(entry.msg)&&entry.level==='warn'));

  const done=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  Object.assign(done,{status:'completed',execution:{commits:[]}});
  assert.ok(api.stageReachable(done,'verify'));
});

test('a new verification round reopens a completed or skipped verification',async()=>{
  const fetch=async(url)=>({ok:true,status:200,json:async()=>url==='/api/dev/capabilities'?{runtimeEnabled:true,browserAvailable:false}:{ok:true}});
  const {api}=load({fetch,LocalOllama:{generate:async()=>{throw new Error('KI nicht erreichbar');}}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'X',title:'X',status:'completed',execution:{commits:[]},analysis:{tree:[]}});
  session.plan=api.normalizePlan({steps:[{title:'a',files:['a.js']}]});
  session.verification={finishedAt:'2026-01-01T00:00:00Z',skipped:true};
  await api.runVerificationRound(session);
  assert.equal(session.verification.rounds.length,1);
  assert.equal(session.verification.rounds[0].status,'failed');
  assert.equal(session.verification.finishedAt,null);
  assert.equal(session.verification.skipped,false);
  assert.equal(session.status,'verifying');
});

test('after the implementation the server for the live check starts by itself; the AI check stays optional and verifies the UI change',async()=>{
  const calls=[];
  let starts=0;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,browserAvailable:true,liveAvailable:true,checksEnabled:true});
    if(url==='/api/dev/workspace')return reply({action:'reused',baseBranch:'main',currentBranch:'ki/x',head:'a',files:[{path:'public/index.html'}],totalFiles:1});
    if(url==='/api/dev/files')return reply({files:body.paths.map(path=>({path,exists:true,lines:1,chars:40,content:'<button id="dark">Dunkel</button>'}))});
    if(url==='/api/dev/runtime/start'){starts++;return reply({ok:true,state:'starting'});}
    if(url.startsWith('/api/dev/runtime?'))return reply(starts===1?{state:'failed',error:'Port nicht erreichbar',logs:[]}:{state:'running',port:4321,logs:[]});
    if(url.startsWith('/api/dev/browser?'))return reply({state:'done',url:'/',steps:[{index:0,action:'goto',target:'/',status:'passed'},{index:1,action:'click',target:'#dark',status:'passed'}],console:[],pageErrors:[],network:[]});
    return reply({ok:true});
  };
  const prompts=[];
  const answers=[
    JSON.stringify({installCommand:'npm ci',startCommand:'npm start',readyPath:'/'}),
    JSON.stringify({installCommand:'',startCommand:'python3 -m http.server $PORT --bind 127.0.0.1 --directory public',readyPath:'/'}),
    JSON.stringify({runtime:{startCommand:''},apiTests:[],browser:null}),
    JSON.stringify({name:'Dunkelmodus',steps:[{action:'goto',path:'/'},{action:'click',selector:'#dark'},{action:'expectVisible',selector:'body.dark'}]}),
    JSON.stringify({runtime:{startCommand:''},apiTests:[],browser:{name:'Dunkelmodus',steps:[{action:'goto',path:'/'},{action:'click',selector:'#dark'}]}})
  ];
  const {api}=load({fetch,LocalOllama:{generate:async(_path,payload)=>{prompts.push(payload.devPrompt||payload.prompt);return {text:answers[prompts.length-1],model:'m'};}}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Dunkelmodus-Schalter',title:'Dunkelmodus'});
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/x',docsCommit:false,createPullRequest:false,autoPush:false});
  session.analysis={tree:['public/index.html']};
  session.plan=api.normalizePlan({steps:[{title:'Schalter einbauen',description:'Button #dark in public/index.html',files:['public/index.html']}]});
  Object.assign(session.plan.steps[0],{status:'done',diff:{files:[{path:'public/index.html',added:1,removed:0}],patch:'+<button id="dark">Dunkel</button>'}});
  await api.runExecution(session);
  assert.equal(session.status,'verifying');
  assert.equal(session.verification.rounds.length,0,'no automatic AI round');
  const runtimeStarts=calls.filter(call=>call.url==='/api/dev/runtime/start');
  assert.equal(runtimeStarts[0].body.startCommand,'python3 -m http.server $PORT --bind 127.0.0.1');
  assert.equal(runtimeStarts[0].body.installCommand,'');
  assert.equal(runtimeStarts[0].body.readyPath,'/public/');
  assert.equal(session.verification.runtime.startCommand,'python3 -m http.server $PORT --bind 127.0.0.1 --directory public');
  assert.equal(starts,2);
  assert.ok(session.log.some(entry=>/Start aus dem Dateibaum abgeleitet/.test(entry.msg)));

  await api.runVerificationRound(session);
  const round=session.verification.rounds[0];
  assert.equal(round.status,'done',round.error);
  assert.match(prompts[2],/Was die Umsetzung geändert hat[\s\S]*\+<button id="dark">[\s\S]*"browser" ist Pflicht/);
  assert.equal(round.browser.name,'Dunkelmodus');
  assert.equal(calls.find(call=>call.url==='/api/dev/browser/run').body.steps.length,3);
  assert.equal(starts,2,'the running server is reused');

  session.execution.commits.push({sha:'c'.repeat(40),title:'fix'});
  await api.runVerificationRound(session);
  assert.equal(session.verification.rounds[1].status,'done',session.verification.rounds[1].error);
  assert.equal(starts,3,'a server started before the latest commit is restarted');
});

test('with Copilot the verification checks actively with shell and browser, and Copilot fixes approved findings',async()=>{
  const calls=[];
  let diffs=0;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,checksEnabled:true,browserAvailable:false,copilotBrowser:true});
    if(url==='/api/dev/files')return reply({files:[]});
    if(url==='/api/dev/runtime/start')return reply({ok:true,state:'starting'});
    if(url.startsWith('/api/dev/runtime?'))return reply({state:'running',port:4321,logs:[]});
    if(url==='/api/dev/copilot/run')return reply({ok:true,status:'starting',seq:1});
    if(url.startsWith('/api/dev/copilot/job')){
      const verify=calls.filter(call=>call.url==='/api/dev/copilot/run').length===1;
      return reply({ok:true,status:'idle',seq:2,events:[{seq:2,kind:'tool',id:'b',action:'browser',target:'http://127.0.0.1:4321/'}],
        lastMessage:verify?'ZUSAMMENFASSUNG: Division geprüft.\nBEFUND: Division durch null stürzt ab\nSCHWERE: hoch\nBESCHREIBUNG: divide() fängt b == 0 nicht ab.\nBELEG: curl /api/div?a=1&b=0 → 500\nENDE':'ZUSAMMENFASSUNG: Fehler abgefangen'});
    }
    if(url==='/api/dev/diff'){diffs++;return reply({ok:true,files:diffs===2?[{path:'tmp.log'}]:diffs>=3?[{path:'calc.py',added:2,removed:0}]:[],added:2,removed:0,patch:'PATCH'});}
    if(url==='/api/dev/syntax')return reply({ok:true,syntax:[]});
    if(url==='/api/dev/commit')return reply({sha:'f'.repeat(40)});
    if(url==='/api/dev/runtime/stop')return reply({ok:true,portFree:true});
    return reply({ok:true});
  };
  const {api}=load({fetch,LocalOllama:{generate:async()=>({text:JSON.stringify({runtime:{startCommand:'python3 app.py'},apiTests:[],browser:null}),model:'m'})}});
  const session=api.createSession({id:'p1',title:'Rechner',github:{owner:'acme',repo:'calc'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Division ergänzen',title:'Division',status:'verifying',execution:{commits:[]},analysis:{tree:['app.py','calc.py']}});
  Object.assign(session.settings,{engine:'copilot',workBranch:'ki/x',autoPush:false});
  session.plan=api.normalizePlan({steps:[{title:'divide()',files:['calc.py']}]});
  session.plan.steps[0].status='done';
  session.verification={runtime:{startCommand:'python3 app.py',readyPath:'/'},options:{autoRecheck:false}};
  await api.runVerificationRound(session);
  const round=session.verification.rounds[0];
  assert.equal(round.status,'done',round.error);
  const runs=calls.filter(call=>call.url==='/api/dev/copilot/run');
  assert.equal(runs[0].body.mode,'verify');
  assert.equal(runs[0].body.role,'verify');
  assert.equal(runs[0].body.allowShell,true);
  assert.equal(runs[0].body.browser,true);
  assert.match(runs[0].body.prompt,/läuft isoliert unter http:\/\/127\.0\.0\.1:4321[\s\S]*browser_check[\s\S]*Ändere keine Dateien der Arbeitskopie/);
  assert.ok(calls.some(call=>call.url==='/api/dev/revert'),'changes made by check commands are reset');
  assert.equal(round.phases.find(phase=>phase.id==='agent').status,'done');
  assert.equal(round.phases.find(phase=>phase.id==='analysis').status,'skipped');
  assert.equal(round.findings.length,1);
  assert.equal(round.findings[0].decision,'accepted','severe findings without edit blocks are preselected for Copilot');

  await api.applyFindings(session);
  const fix=calls.filter(call=>call.url==='/api/dev/copilot/run')[1];
  assert.equal(fix.body.mode,'implement');
  assert.equal(fix.body.role,'fix');
  assert.match(fix.body.prompt,/Division durch null stürzt ab[\s\S]*Beleg: curl/);
  assert.ok(round.findings[0].applied);
  assert.deepEqual(JSON.parse(JSON.stringify(round.fixCommit.files)),['calc.py']);
});

test('a round whose server never becomes ready stops it instead of leaving it behind',async()=>{
  const calls=[];
  const fetch=async(url,init)=>{
    calls.push(url);
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,browserAvailable:false});
    if(url==='/api/dev/files')return reply({files:[]});
    if(url.startsWith('/api/dev/runtime?'))return reply({state:'failed',error:'Der Server hat sich beendet (Exit 1)',logs:[]});
    if(url==='/api/dev/runtime/stop')return reply({ok:true,state:'stopped',port:4321,portFree:true});
    return reply({ok:true});
  };
  const {api}=load({fetch,LocalOllama:{generate:async()=>{throw new Error('KI aus');}}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'X',title:'X',status:'verifying',execution:{commits:[]},analysis:{tree:['app.py']}});
  session.plan=api.normalizePlan({steps:[{title:'a',files:['app.py']}]});
  session.plan.steps[0].status='done';
  await api.runVerificationRound(session);
  assert.equal(session.verification.rounds[0].status,'failed');
  assert.ok(calls.includes('/api/dev/runtime/stop'));
  assert.equal(session.verification.runtimeState.state,'stopped');
});

test('marked elements become AI correction proposals that reopen the live check after applying',async()=>{
  const calls=[];
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,liveAvailable:true});
    if(url==='/api/dev/files')return reply({files:body.paths.map(path=>({path,exists:true,lines:1,chars:40,content:'<button id="save">Sichern</button>'}))});
    if(url==='/api/dev/search')return reply({snippets:[{path:'app.html',line:3,text:'<button id="save">Sichern</button>'}]});
    if(url==='/api/dev/apply')return reply({ok:true,files:[{path:'app.html',added:1,removed:1}],patch:'-Sichern\n+Speichern'});
    if(url==='/api/dev/commit')return reply({ok:true,sha:'e'.repeat(40)});
    if(url.startsWith('/api/dev/runtime?'))return reply({state:'running',port:4321,logs:[]});
    return reply({ok:true});
  };
  const prompts=[];
  const answer='ZUSAMMENFASSUNG: Beschriftung falsch.\nBEFUND: Button heißt Sichern statt Speichern\nSCHWERE: mittel\nBESCHREIBUNG: Text anpassen\nBELEG: Markierung 1\nKORREKTUR:\nDATEI: app.html\n<<<<<<< SEARCH\n<button id="save">Sichern</button>\n=======\n<button id="save">Speichern</button>\n>>>>>>> REPLACE\nENDE';
  const {api}=load({fetch,LocalOllama:{generate:async(_path,payload)=>{prompts.push(payload.devPrompt);return {text:answer,model:'m'};}}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Speichern-Button',title:'Speichern',status:'verifying',execution:{commits:[]},analysis:{tree:['app.html']}});
  Object.assign(session.settings,{workBranch:'ki/x',autoPush:false});
  session.plan=api.normalizePlan({steps:[{title:'Button',files:['app.html']}]});
  session.plan.steps[0].status='done';
  const v=api.ensureVerification(session);
  v.runtime.startCommand='python3 -m http.server $PORT --bind 127.0.0.1';
  v.runtimeState={state:'running',port:4321};
  v.marks.push({id:'m1',status:'open',selector:'#save',label:'button#save',text:'Sichern',html:'<button id="save">Sichern</button>',url:'/app.html',note:'Soll „Speichern“ heißen'});
  await api.requestMarkFixes(session);
  const round=v.rounds[0];
  assert.equal(round.kind,'marks');
  assert.equal(round.status,'done',round.error);
  assert.match(prompts[0],/Markierungen des Nutzers[\s\S]*Selektor: #save[\s\S]*Notiz: Soll „Speichern“ heißen/);
  assert.deepEqual(calls.find(call=>call.url==='/api/dev/search').body.terms,['save','Sichern']);
  assert.equal(round.findings[0].decision,'accepted');
  assert.equal(v.marks[0].status,'done');
  await api.applyFindings(session);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(round.findings[0].applied,true);
  assert.ok(calls.some(call=>call.url==='/api/dev/runtime/stop'));
  assert.equal(v.rounds.length,1,'no automatic AI round after mark corrections');
  assert.equal(calls.filter(call=>call.url==='/api/dev/runtime/start').length,1,'server restarted for the live check');
});

test('a looping test plan keeps its complete part and a failed plan falls back to a basic check instead of failing the round',async()=>{
  function setup(answers){
    const calls=[];
    const fetch=async(url,init)=>{
      const body=init&&init.body?JSON.parse(init.body):{};
      calls.push({url,body});
      const reply=data=>({ok:true,status:200,json:async()=>data});
      if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,browserAvailable:true});
      if(url==='/api/dev/files')return reply({files:body.paths.map(path=>({path,exists:true,lines:1,chars:10,content:'x = 1'}))});
      if(url.startsWith('/api/dev/runtime?'))return reply({state:'running',port:4321,logs:[]});
      if(url==='/api/dev/runtime/request')return reply({status:200,body:'ok',durationMs:1});
      if(url.startsWith('/api/dev/browser?'))return reply({state:'done',url:'/',steps:[{index:0,action:'goto',target:'/',status:'passed'}],console:[],pageErrors:[],network:[]});
      return reply({ok:true});
    };
    const temperatures=[];
    const {api}=load({fetch,LocalOllama:{generate:async(_path,payload)=>{temperatures.push(payload.temperature);return {text:answers[temperatures.length-1],model:'m'};}}});
    const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
    api.sessions[session.id]=session;
    Object.assign(session,{request:'Rechnen',title:'Rechnen',status:'verifying',execution:{commits:[]},analysis:{tree:['app.py']}});
    session.plan=api.normalizePlan({steps:[{title:'add',files:['app.py']}]});
    session.plan.steps[0].status='done';
    api.ensureVerification(session);
    return {api,session,calls,temperatures};
  }
  const repeated='{"name":"Summe gleich","method":"GET","path":"/sum?a=1&b=1","expect":{"status":200}},\n';
  const looping='{"runtime":{"startCommand":"python3 app.py","readyPath":"/"},"apiTests":[\n{"name":"Startseite","method":"GET","path":"/","expect":{"status":200}},\n'+repeated.repeat(12);
  const first=setup([looping]);
  await first.api.runVerificationRound(first.session);
  const round=first.session.verification.rounds[0];
  assert.equal(round.status,'done',round.error);
  assert.deepEqual(Array.from(round.tests,test=>test.path),['/','/sum?a=1&b=1']);
  assert.equal(first.session.verification.runtime.startCommand,'python3 app.py');
  assert.equal(first.temperatures.length,1);

  const second=setup(['kein json','immer noch nicht','nein']);
  await second.api.runVerificationRound(second.session);
  const fallback=second.session.verification.rounds[0];
  assert.equal(fallback.status,'done',fallback.error);
  assert.equal(second.session.verification.runtime.startCommand,'python3 app.py');
  assert.equal(fallback.tests[0].name,'Startseite erreichbar');
  assert.equal(fallback.browser.steps[0].action,'goto');
  assert.ok(second.session.log.some(entry=>/Basis-Prüfplan/.test(entry.msg)));
});

test('proposed server starts are checked against the repository, use $PORT and start the whole project',async()=>{
  const {api}=load({fetch:async(url,init)=>{
    const body=JSON.parse(init.body);
    const contents={'storage_server.py':"HOST = os.environ.get('PROJECT_DASHBOARD_STORAGE_HOST', '0.0.0.0')\nPORT = int(os.environ.get('PROJECT_DASHBOARD_STORAGE_PORT', '8766'))\nOLLAMA_PORT = os.environ.get('OLLAMA_PORT')\nhttpd.serve_forever()",
      'hosting_server.py':'print(1)','package.json':'{"scripts":{"dev":"vite"}}'};
    return {ok:true,status:200,json:async()=>({files:body.paths.map(path=>({path,exists:path in contents,content:contents[path]}))})};
  }});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'acme',repo:'dash'}});
  session.analysis={tree:['app.html','storage_server.py','modules/app.js']};
  const broken=api.sanitizeRuntime(session,{installCommand:'npm ci',startCommand:'python3 -m http.server 8766',readyPath:'/app.html'});
  assert.equal(broken.runtime.installCommand,'');
  assert.equal(broken.runtime.startCommand,'python3 storage_server.py','a static server would test the UI without its backend');
  assert.equal(broken.runtime.readyPath,'/app.html');
  assert.ok(broken.notes.some(note=>/nur statische Dateien/.test(note)));
  await api.loadProjectFacts(session);
  const full='PROJECT_DASHBOARD_STORAGE_PORT=$PORT PROJECT_DASHBOARD_STORAGE_HOST=127.0.0.1 python3 storage_server.py';
  assert.equal(api.guessRuntime(session).startCommand,full);
  assert.equal(api.sanitizeRuntime(session,{startCommand:'python3 -m http.server $PORT --bind 127.0.0.1'}).runtime.startCommand,full);
  assert.equal(api.sanitizeRuntime(session,{startCommand:full}).notes.length,0);
  assert.equal(api.sanitizeRuntime(session,{startCommand:'python3 manage.py runserver 0.0.0.0:8000'}).runtime.startCommand,'');
  assert.equal(api.sanitizeRuntime(session,{startCommand:'uvicorn app:api --port 8000'}).runtime.startCommand,'uvicorn app:api --port $PORT');
  session.analysis.tree=['package.json','apps/web/package.json','apps/api/server.js','hosting_server.py'];
  await api.loadProjectFacts(session);
  assert.equal(session.verification.projectFacts.entries.length,0,'files without server code are no entry points');
  const sub=api.sanitizeRuntime(session,{installCommand:'npm ci',startCommand:'cd apps/web && npm start'});
  assert.equal(sub.runtime.startCommand,'npm run dev');
  assert.equal(sub.runtime.installCommand,'npm install');
  assert.ok(sub.notes.some(note=>/startet nur „apps\/web“/.test(note)));
  session.analysis.tree=['app.html'];
  session.verification.projectFacts=null;
  assert.deepEqual(JSON.parse(JSON.stringify(api.guessRuntime(session))),{installCommand:'',startCommand:'python3 -m http.server $PORT --bind 127.0.0.1',readyPath:'/app.html'});
  assert.equal(api.sanitizeRuntime(session,{startCommand:'python3 -m http.server $PORT --bind 127.0.0.1'}).notes.length,0,'static projects keep the static server');
});

test('front-end scripts are no server entry points and fixed *_PORT values become $PORT',async()=>{
  const {api}=load({fetch:async(url,init)=>{
    const body=JSON.parse(init.body);
    const contents={'app.js':"window.App={};\nif (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', init); }",
      'server.js':"const http=require('http');http.createServer(handler).listen(process.env.APP_PORT||3000);"};
    return {ok:true,status:200,json:async()=>({files:body.paths.map(path=>({path,exists:path in contents,content:contents[path]}))})};
  }});
  const session=api.createSession({id:'p2',title:'Web',github:{owner:'acme',repo:'web'}});
  session.analysis={tree:['index.html','app.js']};
  await api.loadProjectFacts(session);
  assert.equal(session.verification.projectFacts.entries.length,0);
  const browser=api.sanitizeRuntime(session,{startCommand:'APP_PORT=39001 APP_HOST=127.0.0.1 node app.js'});
  assert.equal(browser.runtime.startCommand,'');
  assert.ok(browser.notes.some(note=>/Browser-Skript/.test(note)));
  assert.equal(api.guessRuntime(session).startCommand,'python3 -m http.server $PORT --bind 127.0.0.1');
  session.analysis.tree=['index.html','app.js','server.js'];
  await api.loadProjectFacts(session);
  assert.equal(api.guessRuntime(session).startCommand,'APP_PORT=$PORT node server.js');
  assert.equal(api.sanitizeRuntime(session,{startCommand:'APP_PORT=39001 APP_HOST=127.0.0.1 node server.js'}).runtime.startCommand,'APP_PORT=$PORT APP_HOST=127.0.0.1 node server.js');
});

test('a tab opened before a server update does not start runs with outdated code',async()=>{
  for(const [serverVersion,expectStart] of [['20261206z',false],['20261206i',true]]){
    const calls=[];
    const fetch=async(url,init)=>{
      calls.push(url);
      const reply=data=>({ok:true,status:200,json:async()=>data});
      if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,browserAvailable:false,clientVersion:serverVersion});
      if(url.startsWith('/api/dev/runtime?'))return reply({state:'running',port:4321,logs:[]});
      return reply({ok:true});
    };
    const {api,window}=load({fetch,scriptSrc:'https://dash.example/modules/dev-studio.js?v=20261206i',addEventListener(){},
      confirm:()=>false,LocalOllama:{generate:async()=>{throw new Error('KI aus');}}});
    const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
    api.sessions[session.id]=session;
    Object.assign(session,{request:'X',title:'X',status:'verifying',execution:{commits:[]},analysis:{tree:['app.html']}});
    session.plan=api.normalizePlan({steps:[{title:'a',files:['app.html']}]});
    session.plan.steps[0].status='done';
    await api.runVerificationRound(session);
    assert.equal(session.verification?session.verification.rounds.length:0,expectStart?1:0,serverVersion);
    assert.equal(api.ui.staleClient===true,!expectStart);
    assert.equal(typeof window.confirm,'function');
  }
});

test('repetition detection catches looping output but not ordinary code',()=>{
  const {api}=load();
  const head='DATEI: a.js\n<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 2;\n>>>>>>> REPLACE\n';
  const line=api.detectRepetition(head+'console.log("wiederholt sich");\n'.repeat(12)+'cons');
  assert.match(line.reason,/Zeile 12-mal/);
  assert.equal(line.clean,head+'console.log("wiederholt sich");\n');
  const unit='if (value) {\n  doSomethingImportant(value, other, third);\n}\n';
  const block=api.detectRepetition(head+unit.repeat(8));
  assert.match(block.reason,/Block aus 3 Zeilen 8-mal/);
  assert.equal(block.clean,head+unit);
  const code=['function a() {','  return 1;','}','','function b() {','  return 2;','}',''].join('\n').repeat(1)+Array.from({length:40},(_,i)=>'  const value'+i+' = compute('+i+');\n  }\n').join('');
  assert.equal(api.detectRepetition(head+code+'x'),null);
});

test('prompts are fitted to the context window, keeping the final instructions',()=>{
  const {api}=load();
  const prompt='Intro\n## Wissen\n'+'w'.repeat(5000)+'\n## Code\n'+'c'.repeat(2000)+'\n## Ausgabeformat\nREGELN';
  const fitted=api.fitPromptToBudget(prompt,4000);
  assert.ok(fitted.prompt.length<=4000);
  assert.ok(fitted.trimmed>0);
  assert.match(fitted.prompt,/## Ausgabeformat\nREGELN$/);
  assert.match(fitted.prompt,/## Wissen\nw+\n\[… \d+ Zeichen aus Platzgründen gekürzt …\]/);
  assert.throws(()=>api.fitPromptToBudget('## A\n'+'x'.repeat(100)+'\n## B\n'+'y'.repeat(5000),1000),error=>error.code==='AI_CONTEXT_LIMIT');
  const session=api.createSession({id:'p1',title:'S',github:{owner:'a',repo:'b'}});
  Object.assign(session.settings,{contextTokens:8192,maxOutputTokens:16000});
  const budget=api.aiBudget(session);
  assert.equal(budget.outputTokens,3686);
  assert.equal(budget.promptChars,(8192-3686-768)*3);
});

test('truncated and looping answers are continued in chunks without duplicate edits',async()=>{
  const prompts=[];
  const block=(file,from,to)=>'DATEI: '+file+'\n<<<<<<< SEARCH\n'+from+'\n=======\n'+to+'\n>>>>>>> REPLACE\n';
  const answers=[
    {partial:'ZUSAMMENFASSUNG: drei Dateien\n'+block('a.js','a1','a2')+'DATEI: b.js\n<<<<<<< SEARCH\nb1',code:'AI_OUTPUT_TRUNCATED'},
    {loop:block('b.js','b1','b2')+'// wiederholt diese Zeile endlos\n'.repeat(14)},
    {text:block('a.js','a1','a2')+block('c.js','c1','c2')}
  ];
  const {api}=load({LocalOllama:{generate:async(_path,payload,options)=>{
    prompts.push(payload.devPrompt);
    const answer=answers[prompts.length-1];
    if(answer.code){options.onProgress(answer.partial);const error=new Error('Die KI-Antwort wurde abgeschnitten.');error.code=answer.code;throw error;}
    if(answer.loop){
      let text='';
      for(const part of answer.loop.match(/[\s\S]{1,200}/g)){text+=part;options.onProgress(text);if(options.signal.aborted)break;}
      assert.ok(options.signal.aborted,'Schleife wurde nicht abgebrochen');
      const error=new Error('aborted');error.name='AbortError';throw error;
    }
    options.onProgress(answer.text);
    return {text:answer.text,model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'S',github:{owner:'a',repo:'b'}});
  api.sessions[session.id]=session;
  const result=await api.generateEditsChunked(session,'Schritt 1/1','BASIS-PROMPT',{});
  assert.deepEqual(Array.from(result.edits,edit=>edit.path),['a.js','b.js','c.js']);
  assert.equal(result.summary,'drei Dateien');
  assert.equal(result.parts,3);
  assert.match(prompts[1],/abgeschnitten\. Diese Änderungen sind bereits vollständig übernommen – NICHT wiederholen:\n- Ersetzen a\.js \(SEARCH beginnt mit: a1\)/);
  assert.match(prompts[2],/hat sich wiederholt[\s\S]*- Ersetzen b\.js/);
  assert.ok(session.log.some(entry=>/Wiederholungsschleife erkannt/.test(entry.msg)));
  assert.ok(!result.warnings.some(warning=>/Doppelte/.test(warning)));
});

test('steps whose files exceed the context are split into parts that each edit only their own files',()=>{
  const {api}=load();
  const session=api.createSession({id:'p1',title:'S',github:{owner:'a',repo:'b'}});
  Object.assign(session,{request:'r'});
  Object.assign(session.settings,{contextTokens:8192,maxOutputTokens:2000,knowledgeChars:2000});
  session.analysis={knowledgeDigest:''};
  session.plan=api.normalizePlan({steps:[{title:'Großer Schritt',files:['a.js','b.js','c.js','new.js']}]});
  const step=session.plan.steps[0];
  const file=(path,size)=>({path,lines:10,chars:size,content:'x'.repeat(size)});
  const context={files:[file('a.js',7000),file('b.js',7000),file('c.js',40000)],missing:['new.js'],snippets:[],snippetsText:''};
  const budget=api.aiBudget(session);
  const parts=api.planStepParts(session,step,context,budget,null);
  assert.equal(parts.length,3);
  assert.deepEqual(Array.from(parts,part=>Array.from(part.files,item=>item.path).join(',')),['a.js','b.js','c.js']);
  assert.equal(parts[2].files[0].truncated,true);
  assert.deepEqual(Array.from(parts[2].missing),['new.js']);
  assert.deepEqual(Array.from(parts[0].missing),[]);
  assert.deepEqual(Array.from(parts[0].otherFiles),['b.js','c.js']);
  const prompt=api.buildStepPrompt(session,step,parts[0]);
  assert.match(prompt,/## Teil 1 von 3 dieses Schritts\nBearbeite in diesem Teil ausschließlich: a\.js\./);
  parts.forEach(part=>assert.ok(api.buildStepPrompt(session,step,part).length<=budget.promptChars));
});

test('edit parser accepts common format deviations of smaller models',()=>{
  const {api}=load();
  const fenced=api.parseEditBlocks([
    'Hier die Änderungen:','','### `src/app.js`','```javascript','<<<<<<< SEARCH','const a = 1;','=======','const a = 2;','>>>>>>> REPLACE','```',
    '**lib/util.js:**','<<<< ORIGINAL','x();','=======','y();','>>>> UPDATED'
  ].join('\n'));
  assert.deepEqual(Array.from(fenced.edits,edit=>[edit.op,edit.path,edit.search,edit.replace].join('|')),['replace|src/app.js|const a = 1;|const a = 2;','replace|lib/util.js|x();|y();']);
  const pathNextLine=api.parseEditBlocks('DATEI:\nsrc/a.js\n<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE');
  assert.equal(pathNextLine.edits[0].path,'src/a.js');
  const missingEnd=api.parseEditBlocks('DATEI: a.js\n<<<<<<< SEARCH\nold\n=======\nnew\nDATEI: b.js\n<<<<<<< SEARCH\nb\n=======\nc',{complete:true});
  assert.deepEqual(Array.from(missingEnd.edits,edit=>edit.path+':'+edit.replace),['a.js:new','b.js:c']);
  assert.match(missingEnd.recovered.join(),/Endmarkierung/);
  assert.equal(api.parseEditBlocks('DATEI: a.js\n<<<<<<< SEARCH\nold\n=======\nne').edits.length,0);
  const diff=api.parseEditBlocks(['```diff','--- a/src/app.js','+++ b/src/app.js','@@ -1,3 +1,3 @@',' function a() {','-  return 1;','+  return 2;',' }','```'].join('\n'));
  assert.deepEqual(Array.from(diff.edits,edit=>[edit.op,edit.path,edit.search,edit.replace].join('|')),['replace|src/app.js|function a() {\n  return 1;\n}|function a() {\n  return 2;\n}']);
  const created=api.parseEditBlocks('NEUE DATEI: src/neu.js\n```js\nexport const x = 1;\n```\n\n`docs/a.md`\n```markdown\n# Titel\n```',{newFiles:['docs/a.md']});
  assert.deepEqual(Array.from(created.edits,edit=>edit.op+'|'+edit.path+'|'+edit.content),['write|src/neu.js|export const x = 1;\n','write|docs/a.md|# Titel\n']);
  assert.equal(api.parseEditBlocks('Ich würde die Funktion so ändern:\n```js\nfunction a(){}\n```').edits.length,0);
});

test('answers without edit blocks are converted by a format correction before regenerating',async()=>{
  const prompts=[];
  const answers=[
    'Ich ändere die Rückgabe in a.js:\n```js\nfunction a() {\n  return 2;\n}\n```',
    'ZUSAMMENFASSUNG: Rückgabe geändert\nDATEI: a.js\n<<<<<<< SEARCH\n  return 1;\n=======\n  return 2;\n>>>>>>> REPLACE'
  ];
  const {api}=load({LocalOllama:{generate:async(_path,payload,options)=>{
    prompts.push(payload);
    const text=answers[prompts.length-1];options.onProgress(text);return {text,model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'S',github:{owner:'a',repo:'b'}});
  api.sessions[session.id]=session;session.request='r';session.analysis={knowledgeDigest:''};
  session.plan=api.normalizePlan({steps:[{title:'Rückgabe',files:['a.js']}]});
  const step=session.plan.steps[0];step.phases=[{id:'generate',title:'Code',status:'active'}];
  const context={files:[{path:'a.js',lines:3,chars:30,content:'function a() {\n  return 1;\n}'}],missing:[],snippets:[],snippetsText:''};
  context.filesText='DATEI a.js\nfunction a() {\n  return 1;\n}';
  const result=await api.generateStepEdits(session,step,context,'Schritt 1/1',null,0.2);
  assert.equal(prompts.length,2);
  assert.equal(prompts[1].temperature,0);
  assert.match(prompts[1].devPrompt,/^Du bist ein Formatkonverter[\s\S]*## Umzuwandelnde Antwort\nIch ändere die Rückgabe[\s\S]*## Ausgabeformat/);
  assert.deepEqual(Array.from(result.edits,edit=>edit.path+':'+edit.replace),['a.js:  return 2;']);
  assert.ok(session.log.some(entry=>/Formatkorrektur erfolgreich: 1 Änderung/.test(entry.msg)));
  const repair=api.buildRepairPrompt(session,step,context,'Problem','vorher');
  assert.match(repair,/## Deine vorige Antwort \(gekürzt\)\nvorher\n\n## Ausgabeformat[\s\S]*Gib ALLE Änderungen[^\n]*$/);
  assert.equal((repair.match(/## Ausgabeformat/g)||[]).length,1);
});

test('empty or think-only answers are retried once instead of failing the step',async()=>{
  const answers=['<think>überlege lange</think>','DATEI: a.js\n<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE'];
  let calls=0,lastPrompt='';
  const {api}=load({LocalOllama:{generate:async(_path,payload)=>{lastPrompt=payload.devPrompt;return {text:answers[calls++],model:'m'};}}});
  const session=api.createSession({id:'p1',title:'S',github:{owner:'a',repo:'b'}});
  api.sessions[session.id]=session;
  const result=await api.generateEditsChunked(session,'Schritt','PROMPT',{});
  assert.equal(calls,2);
  assert.match(lastPrompt,/^PROMPT\n\nDeine vorige Antwort war leer\./);
  assert.equal(result.edits.length,1);
});

test('implementation prompts only carry the project knowledge relevant to the step',()=>{
  const {api}=load();
  const session=api.createSession({id:'p1',title:'S',github:{owner:'a',repo:'b'}});
  session.request='Login absichern';
  const filler=Array.from({length:30},(_,i)=>'- Allgemeiner Hinweis '+i+' zur Kundenbetreuung und Abrechnung.').join('\n');
  const knowledge=[
    '# Projektwissen','## Authentifizierung','Die Anmeldung läuft über `AuthService.login` in src/auth/service.js.\n'+filler+'\n- Sessions verfallen nach 30 Minuten (SESSION_TTL).',
    '## Abrechnung','Rechnungen werden monatlich als PDF erzeugt und per E-Mail versendet.',
    '## Marketing','Newsletter erscheinen quartalsweise.',
    '## Code-Konventionen','- Zwei Leerzeichen Einrückung, keine Semikolons.',
    '## Bereitstellung','Deployment über Docker Compose.'
  ].join('\n');
  session.analysis={knowledgeSections:api.knowledgeSectionsFromDocuments([{name:'Rohdatei',text:knowledge},{name:'Kopie',text:knowledge}]),knowledgeDigest:'VOLLSTÄNDIGER DIGEST'};
  assert.equal(session.analysis.knowledgeSections.length,5);
  session.plan=api.normalizePlan({steps:[{title:'Sitzungsablauf in AuthService prüfen',description:'AuthService.login soll abgelaufene Sessions (SESSION_TTL) ablehnen.',files:['src/auth/service.js']}]});
  const step=session.plan.steps[0];
  const selected=api.stepKnowledge(session,step);
  assert.deepEqual(Array.from(selected.sections),['Authentifizierung','Code-Konventionen']);
  assert.match(selected.text,/AuthService\.login/);
  assert.match(selected.text,/SESSION_TTL/);
  assert.doesNotMatch(selected.text,/Rechnungen|Newsletter|Docker|Allgemeiner Hinweis 1\b/);
  const prompt=api.buildStepPrompt(session,step,{files:[],missing:[],snippets:[],snippetsText:'',filesText:''});
  assert.match(prompt,/## Projektwissen zu diesem Schritt\n### Authentifizierung/);
  assert.doesNotMatch(prompt,/VOLLSTÄNDIGER DIGEST|Newsletter/);
  session.plan.steps[0]=step;
  const unrelated=api.normalizePlan({steps:[{title:'Farbschema anpassen',description:'Primärfarbe auf Blau setzen.',files:['styles/theme.css']}]}).steps[0];
  session.plan.steps.push(unrelated);
  const unrelatedKnowledge=api.stepKnowledge(session,unrelated);
  assert.deepEqual(Array.from(unrelatedKnowledge.sections),['Code-Konventionen']);
  session.analysis.knowledgeSections=api.knowledgeSectionsFromDocuments([{name:'R',text:'## Marketing\nNewsletter erscheinen quartalsweise.'}]);
  assert.doesNotMatch(api.buildStepPrompt(session,unrelated,{files:[],missing:[],snippets:[],snippetsText:'',filesText:''}),/Projektwissen/);
});

test('a step iterates like an agent: requested files, partial apply, targeted fixes and syntax repair',async()=>{
  const calls=[],prompts=[];
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/workspace')return reply({action:'reused',baseBranch:'main',currentBranch:'ki/x',head:'a',files:[],totalFiles:0});
    if(url==='/api/dev/files')return reply({files:body.paths.map(path=>({path,exists:true,lines:1,chars:9,content:'// '+path}))});
    if(url==='/api/dev/apply'){
      const applies=calls.filter(call=>call.url==='/api/dev/apply').length;
      if(applies===1)return reply({ok:false,results:[{index:0,op:'replace',path:'a.js',ok:true},{index:1,op:'replace',path:'b.js',ok:false,error:'Der SEARCH-Block wurde in der Datei nicht gefunden. Aehnlichste Stelle (Zeilen 1-1, 90 %)'}]});
      if(applies===2)return reply({ok:true,files:[{path:'a.js'}],added:1,removed:1,patch:'PATCH-A',results:[{index:0,ok:true,mode:'exact'}],syntax:[]});
      if(applies===3)return reply({ok:true,files:[{path:'a.js'},{path:'b.js'}],added:2,removed:2,patch:'PATCH-AB',results:[{index:0,ok:true,mode:'fuzzy',path:'b.js'}],
        syntax:[{path:'b.js',line:3,message:'SyntaxError: Unexpected token',excerpt:'    3| }}'}]});
      return reply({ok:true,files:[{path:'a.js'},{path:'b.js'}],added:2,removed:2,patch:'PATCH-FINAL',results:[{index:0,ok:true,mode:'exact'}],syntax:[]});
    }
    if(url==='/api/dev/commit')return reply({sha:'abcdef1234',branch:'ki/x',files:['a.js','b.js']});
    return reply({ok:true});
  };
  const answers=[
    'BENÖTIGE DATEIEN: lib/helper.js',
    'DATEI: a.js\n<<<<<<< SEARCH\n// a.js\n=======\n// a2\n>>>>>>> REPLACE\nDATEI: b.js\n<<<<<<< SEARCH\n// falsch\n=======\n// b2\n>>>>>>> REPLACE',
    'DATEI: b.js\n<<<<<<< SEARCH\n// b.js\n=======\n// b2 }}\n>>>>>>> REPLACE',
    'DATEI: b.js\n<<<<<<< SEARCH\n// b2 }}\n=======\n// b2\n>>>>>>> REPLACE'
  ];
  const {api}=load({fetch,LocalOllama:{generate:async(_path,payload)=>{prompts.push(payload.devPrompt);return {text:answers[prompts.length-1],model:'m'};}}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'r'});
  session.analysis={tree:['a.js','b.js','lib/helper.js'],knowledgeDigest:''};
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/x',docsCommit:false,createPullRequest:false,autoPush:false,maxRepairAttempts:3});
  session.plan=api.normalizePlan({steps:[{title:'Zwei Dateien',files:['a.js','b.js']}]});
  await api.runExecution(session);
  const step=session.plan.steps[0];
  assert.equal(step.status,'done',step.lastError);
  assert.equal(prompts.filter(prompt=>/setzt den folgenden Auftrag/.test(prompt)).length,4);
  assert.match(prompts[1],/=== Datei: lib\/helper\.js/);
  const applies=calls.filter(call=>call.url==='/api/dev/apply');
  assert.deepEqual(applies[1].body.edits.map(edit=>edit.path),['a.js']);
  assert.match(prompts[2],/## Bereits angewendete Änderungen dieses Schritts[^\n]*\nPATCH-A/);
  assert.match(prompts[2],/b\.js: Der SEARCH-Block wurde in der Datei nicht gefunden\. Aehnlichste Stelle[\s\S]*Dein SEARCH-Block war:\n\/\/ falsch/);
  assert.match(prompts[2],/Gib NUR die zusätzlich nötigen Korrektur-Blöcke aus/);
  assert.doesNotMatch(prompts[2],/Deine vorige Antwort/);
  assert.match(prompts[3],/Syntaxfehler:\n- b\.js Zeile 3: SyntaxError: Unexpected token\n    3\| }}/);
  assert.ok(!calls.some(call=>call.url==='/api/dev/revert'));
  assert.ok(calls.some(call=>call.url==='/api/dev/commit'));
  assert.ok(session.log.some(entry=>/1 von 2 Änderungen angewendet/.test(entry.msg)));
  assert.ok(session.log.some(entry=>/nahezu identische Stelle/.test(entry.msg)));
});

test('with GitHub Copilot as engine a step is implemented by the agent, validated and corrected via follow-ups',async()=>{
  const calls=[];
  let turn=0;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/workspace')return reply({action:'reused',baseBranch:'main',currentBranch:'ki/x',head:'a',files:[],totalFiles:0});
    if(url==='/api/dev/copilot/run'){turn++;return reply({ok:true,status:'starting',seq:0});}
    if(url.startsWith('/api/dev/copilot/job'))return reply({ok:true,status:'idle',seq:3,model:'claude-sonnet-5',usage:{input:1000,output:50,requests:2},edited:['calc.py'],
      lastMessage:turn===1?'Erledigt.\nZUSAMMENFASSUNG: divide() ergänzt':'Syntax korrigiert.',
      events:[{seq:1,kind:'tool',title:'view: calc.py'},{seq:2,kind:'permission',title:'Abgelehnt – Geheimnis-Dateien',ok:false},{seq:3,kind:'message',title:'Fertig'}]});
    if(url==='/api/dev/syntax')return reply({ok:true,syntax:turn===1?[{path:'calc.py',line:4,message:'invalid syntax',excerpt:'    4| def x(:'}]:[]});
    if(url==='/api/dev/diff')return reply({ok:true,files:[{path:'calc.py',added:4,removed:0}],added:4,removed:0,patch:'PATCH'});
    if(url==='/api/dev/commit')return reply({sha:'abcdef1234',branch:'ki/x',files:['calc.py']});
    return reply({ok:true});
  };
  const {api}=load({fetch,LocalOllama:{generate:async()=>({text:'KEINE ÄNDERUNGEN – nicht genutzt'})}});
  const session=api.createSession({id:'p1',title:'Rechner',github:{owner:'acme',repo:'calc'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Division ergänzen'});
  session.analysis={tree:['calc.py'],knowledgeSections:[{source:'R',heading:'Rechenfunktionen',text:'calc.py enthält add() und soll divide() erhalten.'}]};
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/x',docsCommit:false,createPullRequest:false,autoPush:false,verify:false,
    engine:'copilot',copilotModel:'claude-sonnet-5'});
  session.plan=api.normalizePlan({steps:[{title:'divide() ergänzen',description:'calc.py um divide() erweitern',files:['calc.py']}]});
  await api.runExecution(session);
  const step=session.plan.steps[0];
  assert.equal(step.status,'done',step.lastError);
  const runs=calls.filter(call=>call.url==='/api/dev/copilot/run');
  assert.equal(runs.length,2);
  assert.equal(runs[0].body.model,'claude-sonnet-5');
  assert.equal(runs[0].body.followUp,false);
  assert.deepEqual([runs[0].body.role,runs[1].body.role,runs[0].body.agents],['implement','fix',true],'the debugger takes over corrections');
  assert.match(runs[0].body.prompt,/## Umsetzung: divide\(\) ergänzen[\s\S]*## Projektwissen zu diesem Schritt\n### Rechenfunktionen[\s\S]*Keine Git-Befehle/);
  assert.equal(runs[1].body.followUp,true);
  assert.match(runs[1].body.prompt,/^Nach deinen Änderungen enthält der Code Syntaxfehler:\n- calc\.py Zeile 4: invalid syntax/);
  assert.equal(step.summary,'divide() ergänzt');
  assert.ok(calls.some(call=>call.url==='/api/dev/commit'));
  assert.ok(calls.some(call=>call.url==='/api/dev/copilot/close'));
  assert.ok(!calls.some(call=>call.url==='/api/dev/apply'));
  assert.ok(session.log.some(entry=>entry.phase==='Schritt 1/1 · Copilot'&&entry.level==='warn'&&/Geheimnis/.test(entry.msg)));
  assert.match(api.buildReport(session),/- Umsetzung: GitHub Copilot \(Agent\) · Modell claude-sonnet-5/);
});

test('live feed shows thoughts, file reads/edits, commands and messages like Copilot Chat',()=>{
  const {api}=load();
  const plain=value=>JSON.parse(JSON.stringify(value));
  const feed=api.copilotFeed([],[
    {seq:1,kind:'prompt',title:'Auftrag an Copilot',detail:'Bitte divide()'},
    {seq:2,kind:'reasoning',title:'**Datei prüfen**',detail:'**Datei prüfen**\nIch lese calc.py.'},
    {seq:3,kind:'tool',id:'a',action:'read',target:'calc.py',title:'view: calc.py'},
    {seq:4,kind:'tool',id:'b',action:'edit',target:'calc.py',title:'edit: calc.py'},
    {seq:5,kind:'tool-result',id:'a',ok:true,detail:'1| def add'},
    {seq:6,kind:'tool-result',id:'b',ok:true,diff:'-a\n+b\n+c',edits:[{kind:'edit',path:'calc.py'}]},
    {seq:7,kind:'tool',id:'n',action:'create',target:'new.py'},
    {seq:8,kind:'tool',id:'c',action:'shell',target:'pytest'},
    {seq:9,kind:'permission',ok:false,title:'Abgelehnt – Shell'},
    {seq:10,kind:'message',title:'Erledigt',detail:'Erledigt.\nZUSAMMENFASSUNG: divide()'}
  ]);
  assert.deepEqual(plain(feed.map(item=>item.kind)),['prompt','thought','tool','tool','tool','tool','note','message']);
  assert.deepEqual(plain(feed.slice(2,4).map(item=>[item.action,item.target,item.status])),[['read','calc.py','ok'],['edit','calc.py','ok']]);
  assert.equal(feed[3].diff,'-a\n+b\n+c');
  const items=api.liveFeedItems({feed,stream:{reasoning:'Nächster Gedanke',message:'Ich ',intent:'Running tests',running:[{id:'c',output:'1 passed'}]}});
  assert.equal(items.find(item=>item.id==='c').output,'1 passed');
  assert.deepEqual(plain(items.slice(-3).map(item=>[item.kind,!!item.live])),[['thought',true],['message',true],['status',false]]);
  const agentFeed=api.copilotFeed([],[{seq:1,kind:'agent',title:'Subagent Reviewer übernimmt',detail:'Prüft'},{seq:2,kind:'agent',title:'Subagent Debugger fehlgeschlagen',ok:false}]);
  assert.deepEqual(plain(agentFeed.map(item=>[item.kind,item.level,item.text])),
    [['note','agent','Subagent Reviewer übernimmt – Prüft'],['note','error','Subagent Debugger fehlgeschlagen']]);
  assert.equal(items[items.length-1].text,'Running tests …');
  const finished=api.liveFeedItems({feed,done:true,stream:null});
  assert.equal(finished.find(item=>item.id==='n').status,'fail','unfinished tools are not shown as running after the turn');
  assert.ok(!finished.some(item=>item.kind==='status'));

  const streamed=api.editStreamFeed('<think>Plan</think>Ich ergänze divide().\nDATEI: calc.py\n<<<<<<< SEARCH\nx = 1\n=======\nx = 2\n>>>>>>> REPLACE\nNEUE DATEI: util.py\n<<<<<<< CONTENT\nprint(1)',false);
  assert.deepEqual(plain(streamed.map(item=>[item.kind,item.action||'',item.target||'',item.status||''])),
    [['thought','','',''],['message','','',''],['tool','edit','calc.py','ok'],['tool','create','util.py','running']]);
  assert.equal(streamed[2].diff,'@@\n-x = 1\n+x = 2');
  assert.equal(api.editStreamFeed('NEUE DATEI: util.py\n<<<<<<< CONTENT\nprint(1)',true)[0].status,'fail');
});

function planningFetch(calls){
  return async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=(data,status=200)=>({ok:status<300,status,json:async()=>data,text:async()=>''});
    if(url==='/api/dev/capabilities')return reply({checksEnabled:false});
    if(url.startsWith('/api/ai/project-knowledge'))return reply({},404);
    if(url==='/api/dev/workspace')return reply({action:'cloned',baseBranch:'main',currentBranch:'main',head:'a'.repeat(40),files:[{path:'src/app.js'}],totalFiles:1,dirty:false});
    if(url==='/api/dev/branch')return reply({ok:true,created:true,head:'a'.repeat(40)});
    if(url==='/api/dev/files')return reply({files:[{path:'src/app.js',exists:true,lines:2,chars:20,content:'const a = 1;\nexport default a;'}]});
    if(url==='/api/dev/search')return reply({snippets:[]});
    if(url==='/api/dev/apply')return reply({ok:true,files:[{path:'src/app.js',added:1,removed:1}],added:1,removed:1,patch:'+x'});
    if(url==='/api/dev/commit')return reply({ok:true,sha:'b'.repeat(40),branch:'ki/x',files:['src/app.js']});
    return reply({ok:true});
  };
}

test('a direct change skips the feature plan and is implemented right away as one step',async()=>{
  const calls=[],prompts=[];
  const answers=[
    JSON.stringify({kind:'change',understanding:'Wert anheben',relevantFiles:['src/app.js'],searchTerms:[],step:{title:'Wert anheben',type:'fix',description:'In src/app.js a auf 2 setzen',commitMessage:'fix: raise value'}}),
    'ZUSAMMENFASSUNG: Wert erhöht\nDATEI: src/app.js\n<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 2;\n>>>>>>> REPLACE'
  ];
  const {api}=load({fetch:planningFetch(calls),LocalOllama:{generate:async(_path,payload)=>{
    prompts.push(payload.devPrompt);
    return {text:answers[prompts.length-1],model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  session.request='Setze a auf 2';
  Object.assign(session.settings,{baseBranch:'main',docsCommit:false,createPullRequest:false,autoPush:false,verify:false});
  await api.runPlanning(session);
  const work=prompts.filter(prompt=>!/Projektwissen eines Software-Projekts/.test(prompt));
  assert.equal(work.length,2,'analysis and implementation only – no planning call');
  assert.match(prompts[0],/"kind":"change\|feature\|review"/);
  assert.equal(session.plan.kind,'change');
  assert.deepEqual(Array.from(session.phases,phase=>phase.id),['project','knowledge','workspace','analysis','direct']);
  assert.deepEqual(Array.from(session.plan.steps[0].files),['src/app.js']);
  assert.equal(session.plan.steps[0].commitMessage,'fix: raise value');
  assert.match(prompts[1],/setzt den folgenden Auftrag .* direkt und vollständig um/);
  assert.doesNotMatch(prompts[1],/## Plan:/);
  assert.equal(session.plan.steps[0].status,'done');
  assert.equal(session.status,'completed');
  assert.ok(calls.some(call=>call.url==='/api/dev/commit'));
});

test('a review without changes yields findings and completes without branch or commits',async()=>{
  const calls=[],prompts=[];
  const answers=[
    JSON.stringify({kind:'feature',understanding:'Validierung prüfen',relevantFiles:['src/app.js'],searchTerms:['login']}),
    JSON.stringify({title:'Login-Prüfung',summary:'Eine Lücke gefunden.',findings:[{title:'Keine Längenprüfung',severity:'hoch',detail:'a wird ungeprüft übernommen',files:['src/app.js']}],steps:[]})
  ];
  const {api}=load({fetch:planningFetch(calls),LocalOllama:{generate:async(_path,payload)=>{
    prompts.push(payload.devPrompt);
    return {text:answers[prompts.length-1],model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  session.request='Prüfe die Login-Validierung';
  Object.assign(session.settings,{baseBranch:'main',taskKind:'review'});
  await api.runPlanning(session);
  assert.match(prompts[0],/vom Nutzer festgelegt: kind="review"/);
  assert.match(prompts[1],/Senior-Reviewer/);
  assert.equal(session.analysis.kind,'review','the user choice wins over the AI classification');
  assert.equal(session.status,'planned');
  assert.equal(session.plan.kind,'review');
  assert.equal(session.plan.steps.length,0);
  assert.equal(session.plan.findings[0].severity,'hoch');
  api.completeWithoutChanges(session);
  assert.equal(session.status,'completed');
  assert.ok(!calls.some(call=>call.url==='/api/dev/branch'||call.url==='/api/dev/commit'));
  const report=api.buildReport(session);
  assert.match(report,/## Befunde\n\n- \*\*\[Hoch\]\*\* Keine Längenprüfung \(`src\/app\.js`\)/);
  assert.match(report,/abgeschlossen ohne Code-Änderungen/);
  assert.doesNotMatch(report,/## Umsetzungsschritte/);
});

test('browser scenarios map common action and field names, get readable steps and never use the AI role as name',()=>{
  const {api}=load();
  const plan=api.normalizeTestPlan({browser:{name:'QA-Ingenieur',steps:[
    {action:'navigate',url:'http://localhost:3000/settings'},
    {type:'click',target:'#dark'},
    {action:'type',selector:'#name',value:'Ada'},
    {action:'assertText',expected:'Gespeichert',description:'Bestätigung erscheint'},
    {action:'click'},
    {action:'fly',selector:'#x'}
  ]}},'Prüfung: Dunkelmodus');
  const steps=JSON.parse(JSON.stringify(plan.browser.steps));
  assert.equal(plan.browser.name,'Prüfung: Dunkelmodus');
  assert.equal(plan.browser.dropped,2);
  assert.deepEqual(steps.map(step=>step.action),['goto','click','fill','expectText']);
  assert.equal(steps[0].path,'/settings');
  assert.equal(steps[1].selector,'#dark');
  assert.equal(steps[2].description,'Gibt „Ada“ in #name ein');
  assert.equal(steps[3].text,'Gespeichert');
  assert.equal(steps[3].description,'Bestätigung erscheint');
  assert.equal(api.normalizeTestPlan({tests:[{path:'/a'}],browser:{name:'Dunkelmodus umschalten',steps:[{action:'goto'}]}}).browser.name,'Dunkelmodus umschalten');
  const html=api.browserStepsHtml([{index:3,action:'expectText',target:'',expected:'Gespeichert',description:'Bestätigung erscheint',status:'failed',error:'nicht gefunden',durationMs:8012}]);
  assert.match(html,/Text prüfen[\s\S]*„Gespeichert“[\s\S]*Bestätigung erscheint[\s\S]*nicht gefunden[\s\S]*<em>8 s<\/em>/);
  assert.match(html,/ds-bstep-num">4</);
});

test('a lost browser run fails the round and the side panel shows the planned steps instead of an endless spinner',async()=>{
  const fetch=async(url)=>{
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,browserAvailable:true});
    if(url==='/api/dev/files')return reply({files:[]});
    if(url==='/api/dev/runtime/start')return reply({ok:true,state:'starting'});
    if(url.startsWith('/api/dev/runtime?'))return reply({state:'running',port:4321,logs:[]});
    if(url.startsWith('/api/dev/browser?'))return reply({ok:true,state:'idle',steps:[]});
    return reply({ok:true});
  };
  const answers=[JSON.stringify({runtime:{startCommand:'npm start'},apiTests:[],browser:{name:'QA-Ingenieur',steps:[{action:'goto',path:'/'},{action:'click',selector:'#dark',description:'Dunkelmodus einschalten'}]}})];
  let calls=0;
  const {api}=load({fetch,LocalOllama:{generate:async()=>({text:answers[calls++]||'ZUSAMMENFASSUNG: ok',model:'m'})}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Dunkelmodus',title:'Dunkelmodus',status:'verifying'});
  session.analysis={tree:['index.html']};
  session.plan=api.normalizePlan({title:'Dunkelmodus',steps:[{title:'x',files:['index.html']}]});
  Object.assign(session.plan.steps[0],{status:'done',diff:{files:[{path:'index.html',added:1,removed:0}],patch:'+<button id="dark">'}});
  await api.runVerificationRound(session);
  const round=session.verification.rounds[0];
  assert.equal(round.browser.name,'Prüfung: Dunkelmodus');
  assert.equal(round.status,'failed');
  assert.match(round.error,/nicht mehr vorhanden/);
  const card=api.renderRoundPanel(session);
  assert.match(card,/Prüfrunde 1[\s\S]*fehlgeschlagen/);
  assert.match(card,/nicht mehr vorhanden/);
  delete round.browser.result;
  const unrun=api.renderRoundPanel(session);
  assert.match(unrun,/Szenario wurde nicht ausgeführt/);
  assert.match(unrun,/Klicken[\s\S]*#dark[\s\S]*Dunkelmodus einschalten/);
});

test('connection check reports each step from config to live frame and explains slow answers and failures',()=>{
  const {api}=load();
  const states=input=>Object.fromEntries(api.liveCheckSteps(input).map(step=>[step.id,step.state+': '+step.detail]));
  const runtime={startCommand:'npm start',installCommand:'',readyPath:'/'};
  const waiting=states({runtime,rt:{state:'starting',phase:'responding',port:4100},check:{step:'server'},live:null});
  assert.match(waiting.config,/^ok: npm start/);
  assert.match(waiting.server,/^ok: .*127\.0\.0\.1:4100/);
  assert.match(waiting.respond,/^active: Port offen/);
  assert.match(waiting.browser,/^pending/);
  const loading=states({runtime,rt:{state:'running',phase:'running',port:4100,readyStatus:200,readyMs:4500,readyPath:'/'},check:{step:'browser'},
    live:{status:'running',phase:'loading',loadSeconds:12,navTimeout:60,framesSeen:false,connectionLost:false}});
  assert.match(loading.respond,/^ok: HTTP 200 auf \/ nach 4,5 s/);
  assert.match(loading.browser,/^ok/);
  assert.match(loading.page,/^active: .*12 s \(max\. 60 s\)/);
  assert.match(loading.frame,/^active/);
  const ready=states({runtime,rt:{state:'running',port:4100,readyStatus:200},check:{},
    live:{status:'running',phase:'ready',pageStatus:500,url:'/app',loadMs:800,framesSeen:true,connectionLost:false}});
  assert.match(ready.page,/^warn: HTTP 500 · \/app/);
  assert.match(ready.frame,/^ok/);
  const broken=states({runtime:{startCommand:''},rt:{state:'failed',error:'Exit 1'},check:{failed:'config',error:'Kein Startbefehl'},
    live:{status:'running',phase:'error',loadError:'net::ERR_CONNECTION_REFUSED',connectionLost:true}});
  assert.equal(broken.config,'error: Kein Startbefehl');
  assert.equal(broken.server,'error: Exit 1');
  assert.match(broken.browser,/^error: Verbindung/);
  assert.equal(broken.page,'error: net::ERR_CONNECTION_REFUSED');
  const rejected=states({runtime,rt:{state:'stopped'},check:{failed:'server',error:'Kein gültiger Startbefehl'},live:null});
  assert.equal(rejected.server,'error: Kein gültiger Startbefehl');
});

test('the test instance gets test data and logins: proposed once, sent with the start, used by the test plan and shown as a check step',async()=>{
  const calls=[];
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):null;
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true,browserAvailable:false});
    if(url==='/api/dev/files')return reply({files:[{path:'.env.example',exists:true,content:'SECRET_KEY=change-me'}]});
    if(url==='/api/dev/search')return reply({snippets:body.terms.length===1?[{path:'server.js',startLine:1,endLine:2,text:'app.post("'+body.terms[0]+'")'}]:[]});
    if(url==='/api/dev/runtime/start')return reply({ok:true,state:'installing'});
    if(url.startsWith('/api/dev/runtime?'))return reply({state:'running',phase:'running',port:4400,setupState:'done',setupMs:1200,logs:[],logSeq:1});
    if(url==='/api/dev/runtime/request')return reply({ok:true,status:body.path==='/api/register'?201:200,body:'ok',headers:{}});
    return reply({ok:true});
  };
  const testEnvAnswer=JSON.stringify({setupCommand:'npm run migrate',env:{DATABASE_URL:'sqlite:./pruef.db',PORT:'1'},
    setupScript:{language:'node',content:'console.log("seed")'},accounts:[{role:'Admin',username:'admin@pruef.local',password:'Pruef-2026!',loginPath:'/login'}],
    afterStart:[{name:'Admin registrieren',method:'POST',path:'/api/register',body:{email:'admin@pruef.local'}}],testData:'Ein Admin und drei Produkte.'});
  const prompts=[];
  const {api}=load({fetch,testEnvAnswer,LocalOllama:{generate:async(_path,payload)=>{
    prompts.push(payload.devPrompt||payload.prompt);
    return {text:prompts.length===1?JSON.stringify({runtime:{startCommand:'npm start'},apiTests:[{name:'Start',method:'GET',path:'/',expect:{status:200}}],browser:null}):'ZUSAMMENFASSUNG: ok\nKEINE BEFUNDE',model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Login',title:'Login',status:'verifying'});
  session.analysis={tree:['package.json','.env.example','server.js']};
  session.plan=api.normalizePlan({title:'Login',steps:[{title:'x',files:['server.js']}]});
  Object.assign(session.plan.steps[0],{status:'done',diff:{files:[{path:'server.js',added:1,removed:0}],patch:'+x'}});
  await api.runVerificationRound(session);
  const v=session.verification;
  assert.equal(v.runtime.setupCommand,'npm run migrate');
  assert.equal(v.runtime.env,'DATABASE_URL=sqlite:./pruef.db');
  assert.deepEqual(JSON.parse(JSON.stringify(v.testEnv.accounts)),[{role:'Admin',username:'admin@pruef.local',password:'Pruef-2026!',loginPath:'/login',note:''}]);
  const start=calls.find(call=>call.url==='/api/dev/runtime/start').body;
  assert.equal(start.setupCommand,'npm run migrate');
  assert.deepEqual(start.env,{DATABASE_URL:'sqlite:./pruef.db'});
  assert.equal(start.setupScript.language,'node');
  assert.match(prompts[0],/Testzugänge[\s\S]*admin@pruef\.local[\s\S]*Pruef-2026!/);
  assert.equal(calls.filter(call=>call.url==='/api/dev/runtime/request'&&call.body.path==='/api/register').length,1);
  assert.ok(!session.log.some(entry=>/Pruef-2026!/.test(entry.msg+' '+(entry.detail||''))),'passwords stay out of the protocol');
  const steps=Object.fromEntries(api.liveCheckSteps({runtime:v.runtime,rt:v.runtimeState,check:{},live:null,testEnv:v.testEnv}).map(step=>[step.id,step.state+': '+step.detail]));
  assert.match(steps.data,/^ok: Angelegt in 1,2 s · 1 Testzugang/);
  const preparing=Object.fromEntries(api.liveCheckSteps({runtime:v.runtime,rt:{state:'preparing',phase:'preparing'},check:{},live:null,testEnv:v.testEnv}).map(step=>[step.id,step.state]));
  assert.deepEqual([preparing.data,preparing.server],['active','active']);
});

test('a failing preparation is repaired by the AI with its output; if that fails too, the instance starts without test data',async()=>{
  function setup(failures,repairs){
    const starts=[],prompts=[];
    let runtimeState=null;
    const fetch=async(url,init)=>{
      const body=init&&init.body?JSON.parse(init.body):null;
      const reply=data=>({ok:true,status:200,json:async()=>data});
      if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true});
      if(url==='/api/dev/runtime/start'){
        starts.push(body);
        const fail=starts.length<=failures&&(body.setupCommand||body.setupScript);
        runtimeState=fail?{state:'failed',phase:'failed',setupState:'failed',error:'Vorbereitung (Testdaten/Zugänge) fehlgeschlagen (Exit 1): bash .pd-testdata/setup.sh',
          logs:[{source:'setup',text:'Seed abgeschlossen.'},{source:'setup',text:'Traceback: KeyError: auth'}],logSeq:2}
          :{state:'running',phase:'running',port:4500,setupState:body.setupCommand||body.setupScript?'done':'none',logs:[],logSeq:3};
        return reply({ok:true,state:'installing'});
      }
      if(url.startsWith('/api/dev/runtime?'))return reply(runtimeState);
      if(url==='/api/dev/files')return reply({files:[]});
      if(url==='/api/dev/search')return reply({snippets:[]});
      return reply({ok:true});
    };
    const {api}=load({fetch,testEnvAnswer:JSON.stringify({setupScript:{language:'bash',content:'python3 scripts/seed_database.py && exit 1'},accounts:[{role:'Admin',username:'admin',password:'Pruef-1234'}]}),
      LocalOllama:{generate:async(_path,payload)=>{
        const prompt=payload.devPrompt||payload.prompt;prompts.push(prompt);
        if(/Fehlgeschlagene Vorbereitung/.test(prompt))return {text:repairs.shift()||'{}',model:'m'};
        return {text:'{}',model:'m'};
      }}});
    const session=api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
    api.sessions[session.id]=session;
    Object.assign(session,{request:'Login',title:'Login',status:'verifying'});
    session.analysis={tree:['storage_server.py','scripts/seed_database.py']};
    session.plan=api.normalizePlan({title:'Login',steps:[{title:'x',files:['storage_server.py']}]});
    api.ensureVerification(session).runtime={startCommand:'python3 storage_server.py',installCommand:'',readyPath:'/'};
    return {api,session,starts,prompts};
  }
  const fixed=setup(1,[JSON.stringify({setupScript:{language:'python',content:'print("ok")'},accounts:[{role:'Admin',username:'admin',password:'Pruef-1234'}]})]);
  await fixed.api.openLiveVerification(fixed.session);
  assert.equal(fixed.starts.length,2);
  assert.equal(fixed.starts[1].setupScript.content,'print("ok")');
  assert.match(fixed.prompts.find(prompt=>/Fehlgeschlagene Vorbereitung/.test(prompt)),/Traceback: KeyError: auth[\s\S]*/);
  assert.equal(fixed.session.verification.testEnv.skipped,null);
  assert.equal(fixed.session.verification.runtimeState.state,'running');

  const broken=setup(99,[]);
  await broken.api.openLiveVerification(broken.session);
  const last=broken.starts[broken.starts.length-1];
  assert.deepEqual([last.setupCommand,last.setupScript],['',null]);
  assert.equal(broken.session.verification.runtimeState.state,'running');
  assert.match(broken.session.verification.testEnv.skipped.error,/Traceback: KeyError: auth[\s\S]*Testzugänge & Vorbereitung/);
  const steps=Object.fromEntries(broken.api.liveCheckSteps({runtime:broken.session.verification.runtime,rt:broken.session.verification.runtimeState,check:{},live:null,testEnv:broken.session.verification.testEnv}).map(step=>[step.id,step.state]));
  assert.equal(steps.data,'warn');
});

test('invented scripts, foreign paths and port variables are removed and test logins are verified, repaired and re-checked',async()=>{
  const starts=[],logins=[],prompts=[];
  let loginWorks=false;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):null;
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true});
    if(url==='/api/dev/files')return reply({files:[]});
    if(url==='/api/dev/search'){
      const known=['/api/auth/login'];
      return reply({snippets:body.terms.length===1&&known.includes(body.terms[0])?[{path:'storage_server.py',startLine:1,endLine:1,text:"if parsed.path == '/api/auth/login':"}]:[]});
    }
    if(url==='/api/dev/runtime/start'){starts.push(body);if(starts.length>1)loginWorks=true;return reply({ok:true,state:'installing'});}
    if(url.startsWith('/api/dev/runtime?'))return reply({state:'running',phase:'running',port:4600,setupState:'done',setupMs:900,logs:[],logSeq:1});
    if(url==='/api/dev/runtime/request'){logins.push(body);return reply({ok:true,status:loginWorks?200:401,body:loginWorks?'{"ok":true}':'{"error":"Anmeldung fehlgeschlagen"}',headers:{}});}
    return reply({ok:true});
  };
  const invented=JSON.stringify({setupCommand:'python3 scripts/seed_database.py && python3 scripts/seed_auth.py && python3 scripts/seed_projects.py',
    env:{DATABASE_URL:'sqlite:///data/projekt-dashboard.sqlite',API_BASE:'http://127.0.0.1:8766/api',AUTH_SECRET:'test',APP_PORT:'8766',APP_HOST:'127.0.0.1'},
    setupScript:{language:'bash',content:'cd /Users/DNS/Projects/projekt-dashboard && python3 scripts/seed_database.py && python3 scripts/seed_auth.py'},
    accounts:[{role:'admin',username:'admin',password:'admin123',loginPath:'/api/auth/login'}],
    afterStart:[{name:'Admin registrieren',method:'POST',path:'/api/auth/register',body:{username:'admin'}}],
    loginCheck:{method:'POST',path:'/api/auth/login',body:{username:'{{username}}',password:'{{password}}'}},
    testData:'Admin-Login: http://127.0.0.1:8766/app.html mit admin.'});
  const {api}=load({fetch,testEnvAnswer:invented,LocalOllama:{generate:async(_path,payload)=>{
    const prompt=payload.devPrompt||payload.prompt;prompts.push(prompt);
    if(/Fehlgeschlagene Vorbereitung/.test(prompt))return {text:JSON.stringify({setupScript:{language:'python',content:'print("logins gesetzt")'},
      accounts:[{role:'Admin',username:'admin',password:'Pruef-Admin-2026!',loginPath:'/'}],loginCheck:{method:'POST',path:'/api/auth/login',body:{username:'{{username}}',password:'{{password}}'}}}),model:'m'};
    return {text:'{}',model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'acme',repo:'dash'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Login',title:'Login',status:'verifying'});
  session.analysis={tree:['storage_server.py','scripts/seed_database.py','app.html']};
  session.plan=api.normalizePlan({title:'Login',steps:[{title:'x',files:['app.html']}]});
  api.ensureVerification(session).runtime={startCommand:'APP_PORT=$PORT python3 storage_server.py',installCommand:'',readyPath:'/'};
  await api.openLiveVerification(session);
  const first=starts[0];
  assert.equal(first.setupCommand,'python3 scripts/seed_database.py');
  assert.equal(first.setupScript.content,'python3 scripts/seed_database.py');
  assert.deepEqual(JSON.parse(JSON.stringify(first.env)),{DATABASE_URL:'sqlite:///data/projekt-dashboard.sqlite',AUTH_SECRET:'test'});
  assert.match(prompts[0]||'',/Vorhandene Skripte[\s\S]*scripts\/seed_database\.py/);
  assert.ok(!logins.some(call=>call.path==='/api/auth/register'),'invented routes are not called');
  assert.deepEqual(JSON.parse(JSON.stringify(logins[0].body)),{username:'admin',password:'admin123'});
  assert.match(prompts.find(prompt=>/Fehlgeschlagene Vorbereitung/.test(prompt)),/Login-Prüfung[\s\S]*HTTP 401/);
  assert.equal(starts.length,2);
  assert.equal(starts[1].resetSetup,true);
  const te=session.verification.testEnv;
  assert.deepEqual(JSON.parse(JSON.stringify(te.verified.results.map(item=>[item.username,item.ok]))),[['admin',true]]);
  const steps=Object.fromEntries(api.liveCheckSteps({runtime:session.verification.runtime,rt:session.verification.runtimeState,check:{},live:null,testEnv:te}).map(step=>[step.id,step.state+': '+step.detail]));
  assert.match(steps.data,/^ok: Angelegt in 900 ms · 1\/1 Test-Logins geprüft/);
});

test('the AI test data generator sees schema and samples, is tried on a copy, repaired with its output and then imported',async()=>{
  const calls=[],prompts=[];
  let trials=0;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):null;
    calls.push({url,body});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({runtimeEnabled:true});
    if(url.startsWith('/api/dev/testdata?'))return reply({ok:true,config:{target:'data/app.sqlite',engine:'sqlite',command:''},datasets:[],targets:['data/app.sqlite'],
      schema:{exists:true,size:8192,tables:[{name:'kv_store',rows:11,columns:[{name:'key',type:'TEXT',pk:true},{name:'value',type:'TEXT',pk:false}],foreignKeys:[]}]},
      samples:url.includes('samples=1')?'kv_store: {"key": "pd_projects", "value": "[{\\"id\\": \\"prj-1\\"}]"}':undefined});
    if(url==='/api/dev/search')return reply({snippets:[]});
    if(url==='/api/dev/testdata/try'){trials++;return reply(trials===1?{ok:true,passed:false,exitCode:1,output:'KeyError: pd_tasks',tables:[]}
      :{ok:true,passed:true,exitCode:0,output:'pd_projects: 30',durationMs:420,tables:[{name:'kv_store',rows:11,added:0}]});}
    if(url==='/api/dev/testdata/script')return reply({ok:true,dataset:{id:'td-1'},config:{},datasets:[]});
    return reply({ok:true});
  };
  const {api}=load({fetch,LocalOllama:{generate:async(_path,payload)=>{
    const prompt=payload.devPrompt||payload.prompt;prompts.push(prompt);
    return {text:JSON.stringify({name:'projekte',description:'30 Projekte',script:prompts.length===1?'raise KeyError':'print("ok")'}),model:'m'};
  }}});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'acme',repo:'dash'}});
  api.sessions[session.id]=session;
  Object.assign(session,{request:'Projekte',title:'Projekte',status:'verifying'});
  session.analysis={tree:['storage_server.py']};
  session.plan=api.normalizePlan({title:'x',steps:[{title:'x',files:['storage_server.py']}]});
  const v=api.ensureVerification(session);
  v.testEnv.accounts=[{role:'Admin',username:'pruef.admin',password:'Pruef-1234',loginPath:'/',note:''}];
  Object.assign(api.testdataState(session),{prompt:'30 Projekte mit Aufgaben',size:'small'});
  await api.generateTestData(session);
  assert.equal(prompts.length,2);
  assert.match(prompts[0],/30 Projekte mit Aufgaben[\s\S]*kv_store \(11 Zeilen\): key TEXT PK, value TEXT[\s\S]*Beispielzeilen[\s\S]*pd_projects[\s\S]*pruef\.admin[\s\S]*nicht löschen/);
  assert.match(prompts[1],/letztes Skript ist fehlgeschlagen[\s\S]*raise KeyError[\s\S]*KeyError: pd_tasks/);
  const saved=calls.filter(call=>call.url==='/api/dev/testdata/script');
  assert.equal(saved.length,1);
  assert.equal(saved[0].body.content,'print("ok")');
  assert.equal(v.testEnv.resetNext,true,'imported with the next preparation');
  assert.ok(session.log.some(entry=>/Generator „projekte“ erstellt und erprobt/.test(entry.msg)));
});

test('a JSON upload in "complete database" mode is turned into a database, its mapping is shown and it is imported',async()=>{
  const calls=[];
  const report={strategy:'mixed',reference:'data/app.sqlite',summary:{kv_store:3,orders:1,orders_items:2},notes:[],kept:['users'],
    tables:[{name:'orders',rows:1,source:'orders',origin:'new',primaryKey:'id',references:[{column:'userId',table:'users'}]}],
    kv:{table:'kv_store',entries:[{source:'projects',key:'pd_projects',status:'ersetzt',items:2}],kept:['pd_theme']}};
  const dataset={id:'td-2',name:'project-data.sqlite',kind:'sqlite',mode:'replace',size:8192,report};
  const fetch=async(url,init)=>{
    calls.push({url,body:init&&typeof init.body==='string'?JSON.parse(init.body):null});
    const reply=data=>({ok:true,status:200,json:async()=>data});
    if(url.startsWith('/api/dev/testdata/upload'))return reply({ok:true,dataset:{id:'td-1',name:'project-data.json',kind:'json',mode:'merge',size:300}});
    if(url==='/api/dev/testdata/convert')return reply({ok:true,dataset,report,datasets:[dataset],config:{target:'data/app.sqlite'}});
    if(url.startsWith('/api/dev/testdata?'))return reply({ok:true,config:{target:'data/app.sqlite',engine:'sqlite',command:''},datasets:[dataset],targets:[],schema:{exists:false,tables:[]}});
    return reply({ok:true});
  };
  const {api}=load({fetch});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'acme',repo:'dash'}});
  api.sessions[session.id]=session;
  api.ensureVerification(session);
  api.testdataState(session).mode='replace';
  await api.uploadTestData(session,{name:'project-data.json',size:300});
  const convert=calls.find(call=>call.url==='/api/dev/testdata/convert');
  assert.equal(convert.body.id,'td-1');
  assert.equal(session.verification.testEnv.resetNext,true,'imported with the next preparation');
  assert.ok(session.log.some(entry=>/Datenbank „project-data\.sqlite“ erstellt – teils ins Projektschema übernommen, teils neue Tabellen · 3 Tabellen, 6 Zeilen · Basis: data\/app\.sqlite/.test(entry.msg)));
  const html=api.renderTestDataCard(session,{runtimeEnabled:true});
  assert.match(html,/<code>projects<\/code> → kv_store <code>pd_projects<\/code> \(ersetzt, 2 Einträge\)/);
  assert.match(html,/neue Tabelle <code>orders<\/code> \(1 Zeile, PK id, FK userId→users\)/);
  assert.match(html,/Unverändert aus der Projekt-Datenbank übernommen: users · kv_store: pd_theme/);
  assert.ok(html.includes('/api/dev/testdata/download?sessionId='+session.id+'&amp;id=td-2'));
});

test('missing external import command offers SQLite and does not restart the running server',async()=>{
  const calls=[];
  const data={ok:true,config:{target:'data/app.sqlite',engine:'command',command:''},datasets:[],
    targets:['data/app.sqlite'],schema:{exists:false,tables:[]}};
  const fetch=async(url,init)=>{
    const body=init&&typeof init.body==='string'?JSON.parse(init.body):null;
    calls.push({url,body});
    if(url.startsWith('/api/dev/testdata/upload')){
      data.datasets=[{id:'one',name:'base.sqlite',kind:'sqlite',mode:'replace',size:8192}];
      return {ok:true,status:200,json:async()=>({ok:true,dataset:data.datasets[0]})};
    }
    if(url==='/api/dev/testdata/config')data.config.engine=body.engine;
    return {ok:true,status:200,json:async()=>data};
  };
  const {api}=load({fetch});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'a',repo:'b'}});
  api.sessions[session.id]=session;api.ui.sessionId=session.id;
  api.ensureVerification(session).runtimeState={state:'running'};
  await api.uploadTestData(session,{name:'base.sqlite',size:8192});
  assert.equal(session.verification.testEnv.resetNext,true);
  assert.ok(!calls.some(call=>call.url.startsWith('/api/dev/runtime/')));
  assert.ok(!calls.some(call=>call.url==='/api/dev/capabilities'),'no live verification was started');
  const html=api.renderTestDataCard(session,{runtimeEnabled:true});
  assert.match(html,/Import-Befehl fehlt/);
  assert.match(html,/SQLite als Zieldatenbank verwenden/);
  assert.ok(session.log.some(entry=>/Import-Befehl fehlt/.test(entry.msg)));
  const listeners={};
  api.bindRoot({addEventListener:(name,fn)=>{listeners[name]=fn;},contains:()=>true});
  const target={disabled:false,getAttribute:name=>name==='data-ds-action'?'testdata-use-sqlite':null};
  target.closest=()=>target;
  listeners.click({target,preventDefault(){}});
  await new Promise(setImmediate);
  assert.equal(data.config.engine,'sqlite');
  assert.deepEqual(calls.find(call=>call.url==='/api/dev/testdata/config').body,{sessionId:session.id,engine:'sqlite'});
});

test('test logins and test data are grouped into labelled sections in calendar legend colors',()=>{
  const {api}=load({fetch:async()=>({ok:true,status:200,json:async()=>({ok:true,config:{},datasets:[],targets:[],schema:{exists:false,tables:[]}})})});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'acme',repo:'dash'}});
  const te=api.ensureVerification(session).testEnv;
  te.accounts=['admin','lead','employee','qa','gast'].map((role,index)=>({role,username:'u'+index+'@pruef.local',password:'pw'+index,loginPath:'/login',note:''}));
  te.loginCheck={method:'POST',path:'/api/auth/login',body:{}};
  te.verified={results:[{username:'u0@pruef.local',ok:true}]};
  const card=api.renderTestEnvCard(session,{runtimeEnabled:true});
  assert.match(card,/Testzugänge<\/strong><small>5 Zugänge · 1\/1 Logins geprüft[\s\S]*Vorbereitung vor dem Start[\s\S]*Login-Prüfung/);
  assert.match(card,/--acc:var\(--accent-red\)"><div class="ds-acc-top"><span class="ds-acc-role">admin<\/span>/);
  assert.match(card,/--acc:var\(--accent-purple\)[\s\S]*>lead</);
  assert.equal((card.match(/data-path="\/login"/g)||[]).length,1,'a login page shared by all accounts is offered once');
  assert.match(card,/data-ds-keep="accounts-more"><summary>[\s\S]*1 weitere Zugänge/);
  const strip=api.liveAccountsStrip(session);
  assert.match(strip,/Login-Seite öffnen[\s\S]*2 weitere Zugänge/);
  const db=api.renderTestDataCard(session,{runtimeEnabled:true});
  assert.deepEqual(db.match(/ds-sec-title"><strong>[^<]+/g).map(item=>item.split('<strong>')[1]),['Zieldatenbank','Testdaten hinzufügen','Einspielreihenfolge','Aktueller Inhalt']);
});

test('selected test database objects require confirmation and deletion is disabled while the server runs',async()=>{
  const calls=[],confirmations=[];
  let confirmed=false;
  const data={ok:true,config:{target:'data/app.sqlite',engine:'sqlite',command:''},datasets:[],targets:[],
    schema:{exists:true,size:8192,tables:[{name:'orders',rows:2,columns:[],foreignKeys:[]},{name:'keep',rows:1,columns:[],foreignKeys:[]}],views:['order_view']}};
  const fetch=async(url,init)=>{
    calls.push({url,body:init&&init.body?JSON.parse(init.body):null});
    return {ok:true,status:200,json:async()=>url.startsWith('/api/dev/testdata?')?data:{ok:true}};
  };
  const {api}=load({fetch,confirm:message=>{confirmations.push(message);return confirmed;}});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'acme',repo:'dash'}});
  api.ensureVerification(session);
  const state=api.testdataState(session);
  state.data=data;
  state.selectedObjects=[{type:'table',name:'orders'},{type:'view',name:'order_view'}];
  const html=api.renderTestDataCard(session,{runtimeEnabled:true});
  assert.match(html,/data-object-name="orders" checked/);
  assert.match(html,/data-object-name="order_view" checked/);
  assert.match(html,/Auswahl löschen \(2\)/);
  await api.deleteTestDataObjects(session);
  assert.equal(calls.length,0);
  assert.match(confirmations[0],/Tabelle: orders[\s\S]*View: order_view[\s\S]*Importe und Vorbereitungsskripte bleiben erhalten/);
  session.verification.runtimeState={state:'running'};
  assert.match(api.renderTestDataCard(session,{runtimeEnabled:true}),/Prüfserver zuerst stoppen/);
  await api.deleteTestDataObjects(session);
  assert.equal(calls.length,0);
  session.verification.runtimeState={state:'stopped'};
  confirmed=true;
  await api.deleteTestDataObjects(session);
  const request=calls.find(call=>call.url==='/api/dev/testdata/delete-objects');
  assert.deepEqual(request.body.objects,[{type:'table',name:'orders'},{type:'view',name:'order_view'}]);
  assert.equal(request.body.target,'data/app.sqlite');
  assert.equal(state.selectedObjects.length,0);
});

test('schema selections remain usable while deletion is blocked and can be deleted after resolving blockers',async()=>{
  const calls=[];
  const data={ok:true,config:{target:'data/app.sqlite',engine:'command',command:'import'},datasets:[],targets:[],
    schema:{exists:true,size:8192,tables:['auth_sessions','hosting_checks','kv_store'].map(name=>({name,rows:0,columns:[],foreignKeys:[]})),views:[]}};
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):null;
    calls.push({url,body});
    if(url==='/api/dev/testdata/config')data.config.engine=body.engine;
    return {ok:true,status:200,json:async()=>url==='/api/dev/runtime/stop'?{state:'stopped',portFree:true}:url.startsWith('/api/dev/testdata?')?data:{ok:true}};
  };
  const {api}=load({fetch,confirm:()=>true});
  const session=api.createSession({id:'p1',title:'Dashboard',github:{owner:'acme',repo:'dash'}});
  api.sessions[session.id]=session;api.ui.sessionId=session.id;
  api.ensureVerification(session).runtimeState={state:'running'};
  const state=api.testdataState(session);
  state.data=data;state.selectionTarget=data.config.target;
  const listeners={};
  const root={addEventListener:(name,fn)=>{listeners[name]=fn;},contains:()=>true};
  api.bindRoot(root);
  const checkbox=(field,checked,extra={})=>{
    const attrs={'data-ds-field':field,...extra};
    return {type:'checkbox',checked,getAttribute:name=>attrs[name]||null,hasAttribute:name=>name in attrs};
  };
  const click=action=>{
    const target={disabled:false,getAttribute:name=>name==='data-ds-action'?action:null};
    target.closest=()=>target;
    listeners.click({target,preventDefault(){}});
  };
  let html=api.renderTestDataCard(session,{runtimeEnabled:true});
  for(const name of ['auth_sessions','hosting_checks','kv_store']){
    assert.doesNotMatch(html.match(new RegExp('<input[^>]*data-object-name="'+name+'"[^>]*>'))[0],/disabled/);
  }
  assert.doesNotMatch(html.match(/<input[^>]*data-ds-field="testdata-objects-all"[^>]*>/)[0],/disabled/);
  assert.match(html,/Prüfserver zuerst stoppen/);
  assert.match(html,/SQLite-Datei „data\/app\.sqlite“/);
  listeners.change({target:checkbox('testdata-object',true,{'data-object-type':'table','data-object-name':'kv_store'})});
  assert.equal(state.selectedObjects.length,1);
  listeners.change({target:checkbox('testdata-objects-all',true)});
  assert.equal(state.selectedObjects.length,3);
  listeners.change({target:checkbox('testdata-object',false,{'data-object-type':'table','data-object-name':'hosting_checks'})});
  assert.equal(state.selectedObjects.length,2);
  state.busy='Vorgang läuft';
  html=api.renderTestDataCard(session,{runtimeEnabled:true});
  assert.match(html,/Testdatenbank-Vorgang abgeschlossen/);
  assert.doesNotMatch(html.match(/<input[^>]*data-object-name="kv_store"[^>]*>/)[0],/disabled/);
  state.busy='';
  await api.deleteTestDataObjects(session);
  assert.equal(calls.length,0);
  session.verification.runtimeState={state:'stopped'};
  await api.deleteTestDataObjects(session);
  assert.equal(calls.length,0);
  session.verification.runtimeState={state:'running'};
  click('testdata-use-sqlite');
  await new Promise(setImmediate);
  assert.equal(data.config.engine,'sqlite');
  assert.equal(state.selectedObjects.length,2);
  click('runtime-stop');
  await new Promise(setImmediate);
  assert.equal(session.verification.runtimeState.state,'stopped');
  html=api.renderTestDataCard(session,{runtimeEnabled:true});
  assert.doesNotMatch(html.match(/<button[^>]*data-ds-action="testdata-delete-objects"[^>]*>/)[0],/disabled/);
  await api.deleteTestDataObjects(session);
  assert.deepEqual(calls.find(call=>call.url==='/api/dev/testdata/delete-objects').body.objects,
    [{type:'table',name:'auth_sessions'},{type:'table',name:'kv_store'}]);
  assert.equal(state.selectedObjects.length,0);
});

test('the check step tells whether the instance uses the test database and the test plan sees its current tables',async()=>{
  const {api}=load();
  const check=(db,extra={})=>Object.fromEntries(api.liveCheckSteps(Object.assign({runtime:{startCommand:'npm start'},rt:{state:'running',phase:'running',port:4700,db},check:{},live:null,testEnv:{accounts:[]}},extra)).map(step=>[step.id,step.state+': '+step.detail])).db;
  assert.match(check({target:'data/app.sqlite',files:['data/app.sqlite'],remotes:[],verdict:'connected'}),/^ok: Nutzt data\/app\.sqlite \(SQLite\) = Testdatenbank/);
  assert.match(check({target:'data/app.sqlite',files:['data/other.sqlite'],remotes:[],verdict:'other'}),/^error: Nutzt data\/other\.sqlite statt der Testdatenbank data\/app\.sqlite/);
  assert.match(check({target:'data/app.sqlite',files:['/opt/app/data/prod.sqlite'],outside:['/opt/app/data/prod.sqlite'],remotes:[],verdict:'outside'}),/^error: .*außerhalb der Arbeitskopie: \/opt\/app\/data\/prod\.sqlite – mögliche Produktivdaten/);
  assert.match(check({target:'',files:[],remotes:['10.0.0.5:5432'],systems:['PostgreSQL'],verdict:'remote'}),/^warn: Verbunden mit 10\.0\.0\.5:5432 \(PostgreSQL\)/);
  assert.match(check({target:'data/app.sqlite',files:[],remotes:[],verdict:'unconfirmed'},{testEnv:{accounts:[{}],verified:{results:[{ok:true}]}}}),/^ok: Test-Logins funktionieren/);
  assert.match(check({target:'data/app.sqlite',files:[],remotes:[],verdict:'unconfirmed'},{testdb:{config:{target:'data/app.sqlite'},probed:Date.now()}}),/^warn: Kein Zugriff auf data\/app\.sqlite beobachtet/);

  const fetch=async(url)=>({ok:true,status:200,json:async()=>url.startsWith('/api/dev/testdata?')?{ok:true,config:{target:'data/app.sqlite',engine:'sqlite'},datasets:[{kind:'sqlite',mode:'replace'}],
    schema:{exists:true,tables:[{name:'orders',rows:120,columns:[{name:'id',type:'INTEGER',pk:true},{name:'customer_id',type:'INTEGER'}],foreignKeys:[{column:'customer_id',table:'customers',to:'id'}]}]},connection:{}}:{ok:true}});
  const loaded=load({fetch});
  const session=loaded.api.createSession({id:'p1',title:'Shop',github:{owner:'acme',repo:'shop'}});
  const text=await loaded.api.testDbContext(session,false);
  assert.match(text,/SQLite-Datei data\/app\.sqlite \(vollständige Datenbank importiert[\s\S]*orders \(120 Zeilen\): id INTEGER PK, customer_id INTEGER \| FK: customer_id → customers\.id/);
});
