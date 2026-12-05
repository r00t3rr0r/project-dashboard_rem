const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

function load(overrides={}){
  const window={
    DataLayer:{getProjectById:id=>({id,title:'Shop',github:{owner:'acme',repo:'shop',url:'https://github.com/acme/shop'}}),getTasks:()=>[]},
    ProjectsModule:{getGitHubApiToken:()=>'tok'},
    AuthManager:{getMode:()=>'admin',getCurrentUser:()=>({name:'Ada'})},
    ...overrides
  };
  const sandbox={window,console,setTimeout:(fn)=>{fn();return 1;},clearTimeout(){},AbortController,TextDecoder,fetch:overrides.fetch};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/dev-studio.js'),'utf8'),sandbox);
  return {api:window.DevStudio._test,window,sandbox};
}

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

for(const prFails of [false,true])test('executes a step, repairs a non-applicable edit, commits, pushes and '+(prFails?'survives a failing':'opens a')+' pull request',async()=>{
  const calls=[];
  let applyCount=0;
  const fetch=async(url,init)=>{
    const body=init&&init.body?JSON.parse(init.body):{};
    calls.push({url,body});
    const reply=(data,status=200)=>({ok:status<300,status,json:async()=>data});
    if(url==='/api/dev/capabilities')return reply({checksEnabled:false});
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
  Object.assign(session.settings,{baseBranch:'main',workBranch:'ki/test'});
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
