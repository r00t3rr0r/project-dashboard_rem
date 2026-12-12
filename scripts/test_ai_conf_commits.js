const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

function makeHarness() {
  const project = {id:'p1',title:'Testprojekt',github:{owner:'acme',repo:'app'}};
  const tasks = [], requests = [], notifications = [], openedDrafts = [];
  const controls={},choices=[],listeners={};
  function control(selector){
    return controls[selector]||(controls[selector]={value:selector==='[data-commit-limit]'?'20':'',textContent:'',disabled:false,listeners:{},dataset:{},style:{},setAttribute(){},classList:{add(){},remove(){}},
      addEventListener(event,listener){this.listeners[event]=listener;},
      click(){if(this.listeners.click)this.listeners.click.call(this);}});
  }
  const host = {hidden:false,textContent:'',_html:'',
    set innerHTML(value){
      this._html=value;
      if(value.includes('data-commit-choice=')){
        choices.length=0;
        for(const match of value.matchAll(/data-commit-choice="([^"]+)"( checked)?/g)){
          choices.push({sha:match[1],checked:!!match[2],addEventListener(){}});
        }
      }
    },
    get innerHTML(){return this._html;},
    querySelector:control,
    querySelectorAll:selector=>selector==='[data-commit-choice]'?choices:[]};
  const select = {value:project.id,disabled:false};
  const button = {disabled:false};
  const root = {
    isConnected:true,
    querySelector:selector=>selector==='#ai-assistant-project'?select:selector==='#ai-assistant-import'?button:host,
    querySelectorAll:selector=>selector==='[data-assistant]'?[button]:[]
  };
  const window = {
    addEventListener(name,fn){listeners[name]=fn;},
    dispatchEvent(){},
    DataLayer:{getTasks:()=>tasks,getProjects:()=>[project],isTaskLinkedToProject:(task,id)=>task.projectId===id,createTask:task=>{tasks.push(task);return task;}},
    AuthManager:{getCurrentUser:()=>({github:{privateAccessToken:'test-token'}})},
    QuickTaskModule:{showToast:message=>notifications.push(message),open:draft=>openedDrafts.push(draft)},
    LocalOllama:{generate:async(endpoint,payload)=>({draft:{taskSuggestions:aiSuggestions(payload)}})}
  };
  const sandbox = {
    window,URLSearchParams,Set,console,
    CustomEvent:function(){},
    document:{addEventListener(){},createTextNode:value=>value,createElement:()=>({appendChild(value){this.innerHTML=value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');}})},
    fetch:async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>[]};}
  };
  const source = fs.readFileSync(path.join(__dirname,'../modules/ai-conf.js'),'utf8').replace(
    'window.AIConfModule={render:render,getConfiguration:readConfig};',
    'window.AIConfModule={fetchProjectKnowledge,fetchRecentCommits,fetchCommitFootprints,commitFootprint,translateCommitBatch,groupCommitTopics,importCommitTask,importCommitTopicTasks,importedCommitShas,runCommitAssistant,refreshModels,bindEvents,setModelProvider:function(provider){activeModelProvider=provider;},saveConfig,getConfiguration:readConfig,setDraft:function(value){assistantDraft=value;}};'
  );
  vm.runInNewContext(source,sandbox);
  return {api:window.AIConfModule,window,sandbox,project,tasks,requests,notifications,openedDrafts,root,host,select,button,controls,choices,listeners};
}
async function translateSelection(harness){
  harness.host.querySelector('[data-commit-translate]').click();
  await new Promise(resolve=>setImmediate(resolve));
}

const since = '2026-11-16T12:00:00.000Z', until = '2026-11-17T12:00:00.000Z';
test('commit assistant retries a token that cannot access the private repository',async()=>{
  const h=makeHarness();
  h.window.DataLayer.getStoredValue=()=> 'central-token';
  h.sandbox.fetch=async(url,options)=>{
    h.requests.push(options.headers['X-GitHub-Token']);
    return options.headers['X-GitHub-Token']==='central-token'
      ?{ok:true,json:async()=>url.startsWith('/api/github/branches')?[{name:'main'}]:[]}
      :{ok:false,status:404,json:async()=>({error:'Repository nicht gefunden oder kein Zugriff (privat ohne gueltigen Token).'})};
  };
  await h.api.fetchRecentCommits(h.project,'',until);
  assert.deepEqual(h.requests,['test-token','central-token','central-token']);
});

test('parallel commit file reads do not skip a token after concurrent access failures',async()=>{
  const h=makeHarness();
  h.window.DataLayer.getStoredValue=()=> 'central-token';
  h.sandbox.fetch=async(_url,options)=>{
    h.requests.push(options.headers['X-GitHub-Token']);
    return options.headers['X-GitHub-Token']==='central-token'
      ?{ok:true,json:async()=>({files:[]})}
      :{ok:false,status:401,json:async()=>({error:'Bad credentials'})};
  };
  const result=await h.api.fetchCommitFootprints(h.project,[{sha:'a'.repeat(40)},{sha:'b'.repeat(40)}]);
  assert.equal(Object.keys(result).length,2);
  assert.deepEqual(h.requests,['test-token','test-token','central-token','central-token']);
});

function translatedSuggestion(commit){
  return {note:commit.sha,titleDe:'Anmeldung verbessert',titleEn:'Improved login',descriptionDe:'Anmeldung verbessert',descriptionEn:'Improved login'};
}
function aiSuggestions(payload){
  const input=JSON.parse(payload.draftInput);
  if(input.reconcileTopics)return input.reconcileTopics.map(topic=>({note:topic.id,titleDe:topic.topic,titleEn:'none'}));
  if(input.labelTopics)return input.labelTopics.map(topic=>({note:topic.id,titleDe:topic.topic,labels:[]}));
  if(input.commits)return input.commits.map(commit=>({note:commit.id,titleDe:'Anmeldung',titleEn:input.existingTopics[0]?.id||'new:login'}));
  if(payload.promptConfig.prompt.startsWith('Summarize'))return [{titleDe:'Anmeldung mit verbesserter Sitzungsprüfung',titleEn:'Improved login and session handling',descriptionDe:'Anmeldung aktualisiert',descriptionEn:'Updated login'}];
  return input.map(translatedSuggestion);
}
test('groups related commits across batches by content and summarizes each topic',async()=>{
  const h=makeHarness();
  const commits=Array.from({length:6},(_,i)=>({sha:String(i+1).repeat(40),message:i===4?'Login follow-up':i===1?'Calendar fix':'Login work',title:'Titel',titleEn:'Title',descriptionDe:'Beschreibung',descriptionEn:'Description'}));
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.reconcileTopics||data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
    if(data.commits){
      assert(!payload.promptConfig.prompt.includes('test-token'));
      return {draft:{taskSuggestions:data.commits.map(c=>({note:c.id,titleDe:c.message.includes('Calendar')?'Kalender':'Anmeldung',titleEn:c.message.includes('Calendar')?'new:calendar':data.existingTopics[0]?.id||'new:login'}))}};
    }
    return {draft:{taskSuggestions:[{titleDe:'Zusammenfassung der thematisch verwandten Änderungen',titleEn:'Summary of related implementation changes',descriptionDe:'Gemeinsame Aenderungen',descriptionEn:'Combined changes'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits);
  assert.equal(groups.length,2);
  assert.equal(groups[0].commits.length,5);
  assert.equal(groups[1].commits[0].sha,commits[1].sha);
  assert.equal(groups[0].title,'Zusammenfassung der thematisch verwandten Änderungen');
});

test('reconciles early single commits with later related topics and labels the resulting tasks',async()=>{
  const h=makeHarness();
  h.window.DataLayer.getLabels=()=>[{id:'ux',name:'UX'}, {id:'db',name:'Database'}];
  const commits=Array.from({length:6},(_,i)=>({sha:String(i+1).repeat(40),message:['Login validation','Calendar fix','Docs','Build','Login session','Login UI'][i],title:'Titel '+i,titleEn:'Title',descriptionDe:'Beschreibung',descriptionEn:'Description'}));
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.commits)return {draft:{taskSuggestions:data.commits.map(c=>({note:c.id,titleDe:c.title,titleEn:c.id==='commit-1'?'none':c.id==='commit-5'||c.id==='commit-6'?'new:login':'none'}))}};
    if(data.reconcileTopics){
      const single=data.candidates.find(topic=>topic.commits.some(c=>c.sha===commits[0].sha));
      const later=data.candidates.find(topic=>topic.commits.some(c=>c.sha===commits[4].sha));
      return {draft:{taskSuggestions:data.reconcileTopics.map(topic=>({note:topic.id,titleDe:topic.topic,titleEn:topic.id===later.id?single.id:'none'}))}};
    }
    if(data.labelTopics){
      assert(data.availableLabels.includes('Database'));
      assert(data.availableLabels.includes('Security'));
      assert(data.availableLabels.includes('CI/CD'));
      return {draft:{taskSuggestions:data.labelTopics.map(topic=>({note:topic.id,titleDe:topic.topic,labels:topic.commits.length===3?['frontend','UX','unknown']:['Database']}))}};
    }
    return {draft:{taskSuggestions:[{titleDe:'Anmeldung mit verbesserter Sitzungsprüfung',titleEn:'Improved login and session handling',descriptionDe:'Anmeldung verbessert',descriptionEn:'Improved login'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits);
  const login=groups.find(group=>group.commits.some(commit=>commit.sha===commits[0].sha));
  assert.equal(login.commits.length,3);
  assert.equal(login.standalone,false);
  assert.equal(login.title,'Anmeldung mit verbesserter Sitzungsprüfung');
  assert.equal(login.labelNames.join(','),'Frontend,UX');
  assert(groups.filter(group=>group!==login).every(group=>group.labelNames.join(',')==='Database'));
  assert.equal(new Set(groups.flatMap(group=>Array.from(group.commits,c=>c.sha))).size,6);
});

test('merges forward reconciliation targets and ignores ambiguous or unknown targets without losing commits',async()=>{
  const h=makeHarness();
  const commits=Array.from({length:4},(_,i)=>({sha:String(i+1).repeat(40),message:'Commit '+i,title:'Titel '+i,titleEn:'Title',descriptionDe:'Beschreibung',descriptionEn:'Description'}));
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.commits)return {draft:{taskSuggestions:data.commits.map(c=>({note:c.id,titleDe:c.title,titleEn:'none'}))}};
    if(data.reconcileTopics)return {draft:{taskSuggestions:[
      {note:data.candidates[0].id,titleDe:'A',titleEn:data.candidates[1].id},
      {note:data.candidates[1].id,titleDe:'B',titleEn:'unbekannt'},
      {note:data.candidates[2].id,titleDe:'C',titleEn:data.candidates[0].id},
      {note:data.candidates[2].id,titleDe:'C',titleEn:data.candidates[1].id}
    ]}};
    return {draft:{taskSuggestions:aiSuggestions(payload)}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits);
  assert.equal(groups.length,3);
  assert.deepEqual(Array.from(groups[0].commits,c=>c.sha),[commits[0].sha,commits[1].sha]);
  assert.equal(groups[0].standalone,false);
  assert(groups.slice(1).every(group=>group.standalone&&group.commits.length===1));
  assert.equal(groups.reduce((sum,group)=>sum+group.commits.length,0),4);
});

test('later commits can join a single-commit topic from an earlier batch',async()=>{
  const h=makeHarness();
  const commits=Array.from({length:17},(_,i)=>({sha:i.toString(16).padStart(2,'0').repeat(20),message:i%8===0?'Graph change '+i:'Other '+i,title:i%8===0?'Graph '+i:'Sonstiges '+i,titleEn:'Title'}));
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.reconcileTopics||data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
    if(data.commits)return {draft:{taskSuggestions:data.commits.map(c=>{
      const graph=data.existingTopics.find(topic=>topic.topic.startsWith('Graph'));
      return {note:c.id,titleDe:c.title,titleEn:c.message.startsWith('Graph')&&graph?graph.id:'none'};
    })}};
    return {draft:{taskSuggestions:[{titleDe:'Graphdarstellung im Dashboard schrittweise erweitert',titleEn:'Extended the dashboard graph rendering step by step',descriptionDe:'Graph',descriptionEn:'Graph'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits);
  const graph=groups.find(group=>group.commits.some(c=>c.sha===commits[0].sha));
  assert.deepEqual(Array.from(graph.commits,c=>c.sha),[commits[0].sha,commits[8].sha,commits[16].sha]);
  assert.equal(graph.standalone,false);
  assert.equal(graph.title,'Graphdarstellung im Dashboard schrittweise erweitert');
});

function graphPatch(extra){
  return [
    {filename:'modules/calendar.js',patch:'@@ -1,2 +1,3 @@ function renderGitGraph(rows){\n+  row.className=\'calendar-gitgraph-row\';\n+  legend.className=\'calendar-gitgraph-key '+extra+'\';\n+  buildGraphLegend(rows);'},
    {filename:'styles.css',patch:'@@ -1 +1,2 @@\n+.calendar-gitgraph-row:hover {\n+  font-size: 12px;'}
  ];
}
test('groups commits that change the same code areas before asking the AI',async()=>{
  const h=makeHarness(),assigned=[];
  const commits=Array.from({length:17},(_,i)=>({sha:i.toString(16).padStart(2,'0').repeat(20),message:'Commit '+i,title:'Titel '+i,titleEn:'Title '+i}));
  const footprints={};
  for(const i of [0,8,16])footprints[commits[i].sha]={tokens:Array.from(h.api.commitFootprint(graphPatch('variant-'+i))),files:['modules/calendar.js','styles.css']};
  footprints[commits[3].sha]={tokens:Array.from(h.api.commitFootprint([{filename:'styles.css',patch:'@@ -1 +1 @@\n+.blocker-card-zone { font-size: 12px; }'}])),files:['styles.css']};
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.reconcileTopics||data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
    if(data.commits){
      assigned.push(...data.commits.map(c=>c.title));
      if(data.existingTopics.length)assert.deepEqual(data.existingTopics[0].commits[0].files,['modules/calendar.js','styles.css']);
      return {draft:{taskSuggestions:data.commits.map(c=>({note:c.id,titleDe:c.title,titleEn:'none'}))}};
    }
    return {draft:{taskSuggestions:[{titleDe:'Git-Graph im Teamkalender mit Legende erweitert',titleEn:'Extended the team calendar git graph legend',descriptionDe:'Graph',descriptionEn:'Graph'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits,null,footprints);
  const graph=groups.find(group=>group.commits.length>1);
  assert.deepEqual(Array.from(graph.commits,c=>c.sha),[commits[0].sha,commits[8].sha,commits[16].sha]);
  assert.equal(graph.title,'Git-Graph im Teamkalender mit Legende erweitert');
  assert.equal(assigned.length,14);
  assert(!assigned.includes('Titel 8'));
  assert(groups.find(group=>group.commits[0].sha===commits[3].sha).standalone);
});

test('loads changed files per commit through the proxy and tolerates missing file lists',async()=>{
  const h=makeHarness(),messages=[];
  const commits=[{sha:'a'.repeat(40)},{sha:'b'.repeat(40)}];
  h.sandbox.fetch=async url=>{
    h.requests.push(url);
    return url.includes('b'.repeat(40))?{ok:false,status:404,json:async()=>({error:'Not Found'})}:{ok:true,json:async()=>({sha:'a'.repeat(40),files:graphPatch('x')})};
  };
  const footprints=await h.api.fetchCommitFootprints(h.project,commits,message=>messages.push(message));
  assert(h.requests.every(url=>url.startsWith('/api/github/commit?')&&url.includes('owner=acme')&&url.includes('repo=app')));
  const tokens=Array.from(footprints['a'.repeat(40)].tokens);
  for(const token of ['file:modules/calendar.js','fn:renderGitGraph','k:calendar-gitgraph','k:calendar-gitgraph-row','id:buildGraphLegend'])assert(tokens.includes(token),token);
  assert(!tokens.includes('k:font-size'));
  assert.equal(footprints['b'.repeat(40)],undefined);
  assert(messages.some(message=>message.includes('bbbbbbb')&&message.includes('nicht abrufbar')));
  h.requests.length=0;
  await h.api.fetchCommitFootprints(h.project,[commits[0]]);
  assert.equal(h.requests.length,0);
});

test('marks topics with shared technical terms as reconciliation candidates without AI',async()=>{
  const h=makeHarness();
  const titles=['Graph-Legende ergänzt','Kalenderexport korrigiert','Graphansicht verbessert','Anmeldung abgesichert','Graph Achsen skaliert'];
  const commits=titles.map((title,i)=>({sha:String(i+1).repeat(40),message:title,title,titleEn:'Title'}));
  let hints;
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
    if(data.commits)return {draft:{taskSuggestions:data.commits.map(c=>({note:c.id,titleDe:c.title,titleEn:'none'}))}};
    if(data.reconcileTopics){
      hints=Object.fromEntries(data.reconcileTopics.map(topic=>[topic.topic,topic.sharedTermCandidates]));
      return {draft:{taskSuggestions:data.reconcileTopics.map(topic=>({note:topic.id,titleDe:topic.topic,titleEn:topic.sharedTermCandidates[0]?.id||'none'}))}};
    }
    return {draft:{taskSuggestions:[{titleDe:'Graphdarstellung mit Legende und Achsen überarbeitet',titleEn:'Reworked graph display with legend and axes',descriptionDe:'Graph',descriptionEn:'Graph'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits);
  assert.deepEqual(hints['Graph-Legende ergänzt'].map(c=>Array.from(c.sharedTerms)),[['graph'],['graph']]);
  assert.equal(hints['Kalenderexport korrigiert'].length,0);
  assert.equal(hints['Anmeldung abgesichert'].length,0);
  assert.equal(groups.length,3);
  assert.deepEqual(Array.from(groups[0].commits,c=>c.message),['Graph-Legende ergänzt','Graphansicht verbessert','Graph Achsen skaliert']);
});

test('unassigned or ambiguous commits become separate tasks using their existing translations',async()=>{
  const h=makeHarness(),messages=[];
  const commits=Array.from({length:6},(_,i)=>({sha:String(i+1).repeat(40),message:'Original '+i,title:'Titel '+i,titleEn:'Title '+i,descriptionDe:'Beschreibung '+i,descriptionEn:'Description '+i}));
  let summaryCalls=0,assignCalls=0;
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.reconcileTopics||data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
    if(!data.commits){
      summaryCalls++;
      return {draft:{taskSuggestions:[{titleDe:'Gemeinsame Verbesserungen an der Anmeldung',titleEn:'Shared improvements to account access',descriptionDe:'Gemeinsame Arbeit',descriptionEn:'Shared work'}]}};
    }
    assignCalls++;
    if(assignCalls===1)return {draft:{taskSuggestions:[
      {note:'commit-1',titleDe:'Gemeinsam',titleEn:'new:shared'},
      {note:'commit-2',titleDe:'Ohne Thema',titleEn:'none'},
      {note:'commit-3',titleDe:'Gemeinsam',titleEn:'new:shared'},
      {note:'commit-4',titleDe:'Gemeinsam',titleEn:'new:shared'},
      {note:'commit-5',titleDe:'Mehrdeutig',titleEn:'new:x'},
      {note:'commit-5',titleDe:'Mehrdeutig',titleEn:'new:y'}
    ]}};
    assert.deepEqual(data.commits.map(item=>item.id),['commit-5','commit-6']);
    return {draft:{taskSuggestions:[{note:'commit-5',titleDe:'Gemeinsam',titleEn:'new:shared'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits,message=>messages.push(message));
  assert.equal(groups.length,3);
  const standalone=groups.filter(group=>group.standalone);
  assert.equal(standalone.length,2);
  for(const group of standalone){
    const commit=group.commits[0];
    assert.equal(group.commits.length,1);
    assert.equal(group.title,commit.title);
    assert.equal(group.titleEn,commit.titleEn);
    assert.equal(group.descriptionDe,commit.descriptionDe);
    assert.equal(group.descriptionEn,commit.descriptionEn);
  }
  assert.equal(groups.find(group=>!group.standalone).commits.length,4);
  assert.equal(summaryCalls,1);
  assert.equal(assignCalls,2);
  assert.equal(groups.reduce((sum,group)=>sum+group.commits.length,0),commits.length);
  assert(messages.some(message=>message.includes(commits[1].sha.slice(0,7))&&message.includes('einzeln')));
  assert(messages.some(message=>message.includes('erneut angefragt')));
});

test('incomplete summaries and failed AI requests are still reported',async()=>{
  const h=makeHarness(),commits=[{sha:'a'.repeat(40),message:'A',title:'A'}];
  h.window.LocalOllama.generate=async(_path,payload)=>({draft:{taskSuggestions:JSON.parse(payload.draftInput).commits?[{note:'commit-1',titleDe:'A',titleEn:'new:a'}]:[{titleDe:'A'}]}});
  await assert.rejects(h.api.groupCommitTopics(h.project,commits),/Aufgabentitel|Zusammenfassung/);
  h.window.LocalOllama.generate=async()=>{throw new Error('Modell nicht erreichbar');};
  await assert.rejects(h.api.groupCommitTopics(h.project,commits),/Modell nicht erreichbar/);
});

test('retries short task titles and accepts a descriptive correction',async()=>{
  const h=makeHarness(),commits=[{sha:'a'.repeat(40),message:'Improve API security',title:'API-Sicherheit verbessert'}];
  let summaryCalls=0;
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.commits)return {draft:{taskSuggestions:data.commits.map(item=>({note:item.id,titleDe:item.title,titleEn:'new:api-security'}))}};
    if(data.labelTopics)return {draft:{taskSuggestions:data.labelTopics.map(topic=>({note:topic.id,titleDe:topic.topic,labels:['Security']}))}};
    summaryCalls++;
    if(summaryCalls===1)return {draft:{taskSuggestions:[{titleDe:'Security',titleEn:'Security',descriptionDe:'API-Zugriffe werden abgesichert.',descriptionEn:'API access is secured.'}]}};
    assert(payload.promptConfig.prompt.includes('6-12 words'));
    return {draft:{taskSuggestions:[{titleDe:'Sicherheitsprüfung für API-Zugriffe verbessert',titleEn:'Improved security checks for API access',descriptionDe:'API-Zugriffe werden abgesichert.',descriptionEn:'API access is secured.'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits);
  assert.equal(summaryCalls,2);
  assert.equal(groups[0].title,'Sicherheitsprüfung für API-Zugriffe verbessert');
  assert.equal(groups[0].titleEn,'Improved security checks for API access');
});

test('summary titles count hyphenated German compounds and keep a short complete title instead of aborting',async()=>{
  const commits=[{sha:'a'.repeat(40),message:'Graph legend',title:'Graph-Legende'},{sha:'b'.repeat(40),message:'Graph colors',title:'Graph-Farben'}];
  async function run(answers){
    const h=makeHarness(),prompts=[],messages=[];
    h.window.LocalOllama.generate=async(_path,payload)=>{
      const data=JSON.parse(payload.draftInput);
      if(data.commits)return {draft:{taskSuggestions:data.commits.map(c=>({note:c.id,titleDe:'Graph',titleEn:'new:graph'}))}};
      if(data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
      prompts.push(payload.promptConfig.prompt);
      return {draft:{taskSuggestions:answers[prompts.length-1]}};
    };
    const groups=await h.api.groupCommitTopics(h.project,commits,message=>messages.push(message));
    return {group:groups[0],prompts,messages};
  }
  const compound={titleDe:'Kalender-Graph-Legende überarbeitet',titleEn:'Calendar graph legend reworked',descriptionDe:'Graph',descriptionEn:'Graph'};
  let result=await run([[compound]]);
  assert.equal(result.prompts.length,1);
  assert.equal(result.group.title,compound.titleDe);

  const short={titleDe:'Kalender-Graph',titleEn:'Graph',descriptionDe:'Graph überarbeitet',descriptionEn:'Graph reworked'};
  result=await run([[compound,short],[short]]);
  assert.equal(result.prompts.length,2);
  assert.match(result.prompts[1],/rejected: 2 entries were returned instead of one/);
  assert.equal(result.group.title,compound.titleDe);

  result=await run([[short],[short]]);
  assert.match(result.prompts[1],/"Kalender-Graph" \/ "Graph" have fewer than 4 words/);
  assert.equal(result.group.title,'Kalender-Graph');
  assert.equal(result.group.commits.length,2);
  assert(result.messages.some(message=>message.includes('bleibt knapp')&&message.includes('Vorschau')));
});

test('cached translations survive a failed grouping and an unknown topic imports as one commit task',async()=>{
  const h=makeHarness(),sha='a'.repeat(40),message='Fix AI configuration';
  h.window.localStorage={};
  const date=new Date(Date.now()-1000).toISOString();
  h.sandbox.fetch=async(url)=>githubResponse(url,[{sha,commit:{message,committer:{date},author:{name:'Dev'}}}]);
  let translationCalls=0,groupCalls=0;
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
    if(Array.isArray(data)){
      translationCalls++;
      return {draft:{taskSuggestions:data.map(translatedSuggestion)}};
    }
    groupCalls++;
    if(groupCalls===1)throw new Error('Verbindung unterbrochen');
    return {draft:{taskSuggestions:[{note:'commit-1',titleDe:'Konfiguration',titleEn:'AI-Configuration and Model Management Improvement'}]}};
  };
  await h.api.runCommitAssistant(h.root);
  await translateSelection(h);
  assert.match(h.controls['[data-commit-status]'].textContent,/Verbindung unterbrochen/);
  await translateSelection(h);
  assert.equal(translationCalls,1);
  assert.equal(groupCalls,3);
  assert.match(h.host.innerHTML,/Einzelaufgabe: keine eindeutige thematische Zuordnung/);
  h.root.querySelectorAll=selector=>selector==='[data-topic-choice]:checked'?[{getAttribute:()=>0}]:[];
  h.api.importCommitTopicTasks(h.root);
  const group=h.openedDrafts[0].githubCommitGroups[0];
  assert.equal(group.title,'Anmeldung verbessert');
  assert.equal(group.descriptionDe,'Anmeldung verbessert');
  assert.equal(group.commits.length,1);
  assert.equal(group.commits[0].sha,sha);
  assert.equal(group.commits[0].message,message);
});

test('supports more than eight distinct topics without dropping commits',async()=>{
  const h=makeHarness(),batchSizes=[];
  const commits=Array.from({length:10},(_,i)=>({sha:i.toString(16).repeat(40),message:'Topic '+i,title:'Thema '+i}));
  h.window.LocalOllama.generate=async(_path,payload)=>{
    const data=JSON.parse(payload.draftInput);
    if(data.reconcileTopics||data.labelTopics)return {draft:{taskSuggestions:aiSuggestions(payload)}};
    if(data.commits)batchSizes.push(data.commits.length);
    return {draft:{taskSuggestions:data.commits
      ?data.commits.map(c=>({note:c.id,titleDe:c.title,titleEn:'new:'+c.id}))
      :[{titleDe:'Thema mit konkreten Änderungen',titleEn:'Topic with specific changes',descriptionDe:'Arbeit',descriptionEn:'Work'}]}};
  };
  const groups=await h.api.groupCommitTopics(h.project,commits);
  assert.equal(groups.length,10);
  assert.deepEqual(batchSizes,[8,2]);
  assert.equal(groups.reduce((sum,group)=>sum+group.commits.length,0),10);
});

for(const hostname of ['127.0.0.1','dashboard.example']){
  test(hostname+': topic grouping uses the real Ollama client and keeps assignment identifiers',async()=>{
    const h=makeHarness();
    h.window.location={hostname,origin:'http://'+hostname};
    h.window.AIConfModule.getConfiguration=()=>({routing:'fixed',primaryModel:'text-model',temperature:0.1,maxTokens:4000});
    Object.assign(h.sandbox,{AbortController,setInterval:()=>1,clearInterval(){}});
    const sha='a'.repeat(40);
    let calls=0;
    h.sandbox.fetch=async()=>{
      const suggestions=calls++===0
        ?[{note:'commit-1',titleDe:'Anmeldung',titleEn:'new:login'}]
        :[{titleDe:'Anmeldung mit verbesserter Sitzungsprüfung',titleEn:'Improved login and session handling',descriptionDe:'Anmeldung korrigiert',descriptionEn:'Fixed login'}];
      return {ok:true,json:async()=>({response:JSON.stringify({taskSuggestions:suggestions})})};
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/local-ollama.js'),'utf8'),h.sandbox);
    const groups=await h.api.groupCommitTopics(h.project,[{sha,message:'Login fix',title:'Anmeldung',titleEn:'Login',descriptionDe:'Korrigiert',descriptionEn:'Fixed'}]);
    assert.equal(groups[0].commits[0].sha,sha);
    assert.equal(groups[0].title,'Anmeldung mit verbesserter Sitzungsprüfung');
    assert.equal(calls,3);
  });
}

test('only selected topics open for import and stale commits abort the entire selection',()=>{
  const h=makeHarness();
  const commit=sha=>({sha,message:'Original',date:'2020-01-01T10:00:00Z',author:'Dev',title:'Titel',titleEn:'Title',descriptionDe:'Deutsch',descriptionEn:'English'});
  const first=commit('a'.repeat(40)),second=commit('b'.repeat(40));
  const group=c=>({title:'Thema',titleEn:'Topic',descriptionDe:'Arbeit',descriptionEn:'Work',labelNames:['Frontend','UX'],commits:[c]});
  h.api.setDraft({projectId:'p1',mode:'githubCommits',thematic:true,repository:'acme/app',items:[group(first),group(second)]});
  h.root.querySelectorAll=()=>[{getAttribute:()=>1}];
  h.api.importCommitTopicTasks(h.root);
  assert.equal(h.openedDrafts[0].githubCommitGroups.length,1);
  assert.equal(h.openedDrafts[0].githubCommitGroups[0].commits[0].sha,second.sha);
  assert.equal(h.openedDrafts[0].githubCommitGroups[0].labelNames.join(','),'Frontend,UX');
  h.tasks.push({projectId:'p1',githubCommitImport:{repository:'acme/app',shas:[second.sha]}});
  h.api.importCommitTopicTasks(h.root);
  assert.equal(h.openedDrafts.length,1);
  assert(h.notifications.some(message=>message.includes('inzwischen dokumentiert')));
});

test('model selection survives string-backed storage and reload',()=>{
  const harness=makeHarness();
  let stored='[object Object]';
  harness.window.DataLayer.getStoredValue=()=>stored;
  harness.window.DataLayer.setStoredValue=(key,value)=>{stored=String(value);};
  harness.api.saveConfig({routing:'fallback',primaryModel:'text-primary',fallbackModel:'text-fallback'});
  assert.equal(JSON.parse(stored).routing,'fallback');
  assert.equal(harness.api.getConfiguration().primaryModel,'text-primary');
  assert.equal(harness.api.getConfiguration().fallbackModel,'text-fallback');
});

test('switching providers while a model request is pending displays only the new provider',async()=>{
  const h=makeHarness(),pending={};
  const config={providerModels:{ollama:{primaryModel:'local-model'},openai:{primaryModel:'gpt-model'}}};
  h.window.DataLayer.getStoredValue=()=>config;
  h.window.LocalOllama.health=provider=>new Promise(resolve=>{pending[provider]=resolve;});
  h.root.querySelector=selector=>selector==='.ai-conf-layout'?{}:h.host.querySelector(selector);
  h.sandbox.document.getElementById=()=>h.root;
  h.api.setModelProvider('ollama');
  const old=h.api.refreshModels(h.root,config,true);
  h.listeners.aiProviderChanged({detail:{provider:'openai'}});
  pending.openai({body:{status:'ok',models:[{name:'gpt-model'}]}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.controls['#ai-primary-model'].value,'gpt-model');
  pending.ollama({body:{status:'ok',models:[{name:'local-model'}]}});
  await old;
  assert.equal(h.controls['#ai-primary-model'].value,'gpt-model');
  assert(!h.controls['#ai-primary-model'].innerHTML.includes('local-model'));
});

test('model list errors are visible rather than reporting a successful connection',async()=>{
  const h=makeHarness();
  h.root.querySelector=selector=>h.host.querySelector(selector);
  h.api.setModelProvider('openai');
  h.window.LocalOllama.health=async()=>({body:{status:'error',error:'API-Schluessel abgelehnt'}});
  await h.api.refreshModels(h.root,{},true);
  assert.match(h.controls['#ai-conf-runtime-state'].outerHTML,/API-Schluessel abgelehnt/);
});

test('model selections are saved independently per provider and temperature zero is preserved',async()=>{
  const h=makeHarness(),config={templates:[],primaryModel:'local-old'};
  let stored;
  h.window.DataLayer.setStoredValue=(_key,value)=>{stored=JSON.parse(value);};
  h.window.LocalOllama.health=async provider=>({body:{status:'ok',models:[{name:provider==='ollama'?'local-new':'gpt-new'}]}});
  h.root.querySelector=selector=>selector==='.ai-conf-layout'?{}:h.host.querySelector(selector);
  h.root.querySelectorAll=()=>[];
  h.sandbox.document.getElementById=()=>h.root;
  h.api.setModelProvider('ollama');
  h.api.bindEvents(h.root,config,[]);
  await h.api.refreshModels(h.root,config,true);
  h.controls['#ai-primary-model'].value='local-new';
  h.controls['#ai-primary-model'].listeners.change.call(h.controls['#ai-primary-model']);
  h.listeners.aiProviderChanged({detail:{provider:'openai'}});
  await new Promise(resolve=>setImmediate(resolve));
  h.controls['#ai-primary-model'].value='gpt-new';
  h.controls['#ai-primary-model'].listeners.change.call(h.controls['#ai-primary-model']);
  h.controls['#ai-temperature'].value='0';
  h.controls['#ai-conf-save'].click();
  assert.equal(stored.primaryModel,'local-new');
  assert.equal(stored.providerModels.ollama.primaryModel,'local-new');
  assert.equal(stored.providerModels.openai.primaryModel,'gpt-new');
  assert.equal(stored.temperature,0);
});

test('AI workflows retrieve project knowledge only for admins through the protected endpoint',async()=>{
  const harness=makeHarness();
  harness.project.aiKnowledge={filePath:'data/project-knowledge/p1-ki-wissen.md'};
  harness.window.AuthManager.getMode=()=> 'employee';
  assert.equal(await harness.api.fetchProjectKnowledge(harness.project),'');
  assert.equal(harness.requests.length,0);

  harness.window.AuthManager.getMode=()=> 'admin';
  harness.sandbox.fetch=async(url,options)=>{
    harness.requests.push({url,options});
    return {ok:true,text:async()=>'# Verifiziertes Wissen'};
  };
  assert.equal(await harness.api.fetchProjectKnowledge(harness.project),'# Verifiziertes Wissen');
  assert.equal(harness.requests[0].url,'/api/ai/project-knowledge?projectId=p1');
  assert.equal(harness.requests[0].options.cache,'no-store');
});

function githubCommit(number,date='2026-11-17T11:00:00Z') {
  return {sha:String(number).padStart(40,'0'),commit:{message:'Improve login',committer:{date},author:{name:'Dev'}}};
}
function githubResponse(url,items){
  return {ok:true,json:async()=>url.startsWith('/api/github/branches')?[{name:'main'}]:items};
}

function makeDataLayer() {
  const storage = new Map();
  const localStorage = {
    getItem:key=>storage.get(key)??null,
    setItem:(key,value)=>storage.set(key,String(value)),
    removeItem:key=>storage.delete(key),
    clear:()=>storage.clear(),
    key:index=>Array.from(storage.keys())[index]??null
  };
  const window = {localStorage};
  let source = fs.readFileSync(path.join(__dirname,'../data.js'),'utf8');
  source = source.replace('window.DataLayer.ready = runStartupHydration();',
    'window.DataLayer.rehydrate = hydrateCollections; window.DataLayer.ready = Promise.resolve();');
  source = source.replace(/runStartupHydration\(\)\.finally\(function \(\) \{\s*startRemoteSyncLoop\(\);\s*startRemoteKvStream\(\);\s*\}\);/, '');
  source = source.replace("return fetchRemoteKv('POST', { key: key, value: value }).then(function (result) {",
    "return Promise.resolve({ok:true}).then(function (result) {");
  vm.runInNewContext(source,{window,console,URL,Promise});
  return window.DataLayer;
}

test('only scheduled task modes generate appointment events; commit documentation remains separate',()=>{
  const data=makeDataLayer();
  const schedules=[
    ['deadline',{mode:'deadline',deadline:'2026-11-18'},['deadline']],
    ['fixed',{mode:'fixed',fixedAt:'2026-11-18T10:00'},['fixed']],
    ['range',{mode:'range',rangeStart:'2026-11-18',rangeEnd:'2026-11-19'},['range-start','range-end']],
    ['asap',{mode:'asap'},['asap']],
    ['none',{mode:'none'},[]]
  ];
  schedules.forEach(([id,schedule])=>data.createTask({id,title:id,schedule}));
  const events=data.getCalendarEvents();
  schedules.forEach(([id,,suffixes])=>{
    const taskEvents=events.filter(event=>event.taskId===id);
    assert.equal(taskEvents.length,suffixes.length);
    suffixes.forEach(suffix=>assert(taskEvents.some(event=>event.id==='task-'+id+'-'+suffix&&event.source==='task')));
  });
  const task=data.getTaskById('deadline');
  task.githubCommitImport={commits:[{
    sha:'a'.repeat(40),calendarDate:'2026-11-17',calendarTime:'10:00',
    date:'2026-11-17T10:00:00Z',title:'Commit'
  }]};
  data.updateTask(task);
  const linked=data.getCalendarEvents().filter(event=>event.taskId==='deadline');
  assert.equal(linked.length,2);
  assert(linked.some(event=>event.source==='task'&&event.id==='task-deadline-deadline'));
  assert(linked.some(event=>event.source==='github-commit'&&event.id==='task-deadline-github-commit-'+'a'.repeat(40)));
});

test('selected commits persist as separate linked calendar entries and follow task lifecycle',()=>{
  const previousTz=process.env.TZ;
  process.env.TZ='Europe/Berlin';
  try {
    const harness=makeHarness();
    const commits=[
      {sha:'a'.repeat(40),title:'Anmeldung verbessert',titleEn:'Improved login',descriptionDe:'Anmeldung verbessert',descriptionEn:'Improved login',message:'Improve login',author:'Alice',date:'2026-11-16T23:30:00Z',url:'https://github.com/acme/app/commit/a'},
      {sha:'b'.repeat(40),title:'Fehler korrigiert',titleEn:'Fixed bug',descriptionDe:'Fehler korrigiert',descriptionEn:'Fixed bug',message:'Fix bug',author:'Bob',date:'2026-11-17T12:15:00Z',url:'https://github.com/acme/app/commit/b'},
      {sha:'c'.repeat(40),title:'Dokumentation verbessert',titleEn:'Improved documentation',descriptionDe:'Dokumentation verbessert',descriptionEn:'Improved documentation',message:'Improve docs',author:'Alice',date:'2026-10-01T10:00:00Z',url:'https://github.com/acme/app/commit/c'},
      {sha:'d'.repeat(40),title:'Nicht ausgewaehlt',message:'Other work',author:'Bob',date:'2026-09-01T10:00:00Z',url:'https://github.com/acme/app/commit/d'}
    ];
    harness.root.querySelectorAll=()=>commits.slice(0,3).map(commit=>({getAttribute:()=>commit.sha}));
    harness.api.setDraft({projectId:'p1',mode:'githubCommits',repository:'acme/app',since,until,items:[{title:'Erledigte Entwicklung',commits}]});
    harness.api.importCommitTask(harness.root);
    const prefill=harness.openedDrafts[0];
    const data=makeDataLayer();
    const task=data.createTask({...prefill.task,...prefill.taskMetadata,id:'task1',schedule:{mode:'none'}});
    let events=data.getCalendarEvents();
    assert.equal(events.length,3);
    assert.equal(events[0].date,'2026-11-17');
    assert.equal(events[0].startTime,'00:30');
    assert.equal(events[1].date,'2026-11-17');
    assert.equal(events[1].startTime,'13:15');
    assert.equal(events[2].date,'2026-10-01');
    assert(events[0].title.includes('Alice'));
    assert(events[0].title.includes('Improved login'));
    assert(events[0].description.includes('Improve login'));
    assert(events[0].description.includes('DE: Anmeldung verbessert'));
    assert(events[0].description.includes('EN: Improved login'));
    assert(events[0].description.includes(commits[0].url));
    assert(events.every(event=>event.taskId===task.id&&event.projectId==='p1'&&event.source==='github-commit'&&!event.endTime));
    assert.equal(task.githubCommitImport.commits.length,3);

    const calendarWindow={DataLayer:data};
    const calendarSource=fs.readFileSync(path.join(__dirname,'../modules/calendar.js'),'utf8')
      .replace('window.CalendarModule = {','window.calendarDetails = buildEventDetailsHtml; window.CalendarModule = {');
    vm.runInNewContext(calendarSource,{window:calendarWindow,document:{addEventListener(){}},console});
    const details=calendarWindow.calendarDetails(events[0]);
    assert(details.includes('Alice'));
    assert(details.includes('Improve login'));
    assert(!details.includes('id="calendar-modal-edit"'));

    data.tasks.length=0;
    data.calendarEvents.length=0;
    data.rehydrate();
    events=data.getCalendarEvents();
    assert.equal(events.length,3);
    assert.equal(events[0].date,'2026-11-17');
    const restored=data.getTaskById('task1');
    restored.title='Neue Aufgabenbezeichnung';
    data.updateTask(restored);
    assert.equal(events.length,3);
    assert(events[0].description.includes('Neue Aufgabenbezeichnung'));
    data.deleteTask('task1');
    assert.equal(events.length,0);
  } finally {
    if(previousTz===undefined)delete process.env.TZ;
    else process.env.TZ=previousTz;
  }
});

test('legacy imports and existing scheduled task events retain their behavior',()=>{
  const data=makeDataLayer();
  const task=data.createTask({id:'legacy',title:'Alt',projectId:'p1',schedule:{mode:'deadline',deadline:'2026-11-18'},githubCommitImport:{repository:'acme/app',shas:['a'.repeat(40)]}});
  const events=data.getCalendarEvents();
  assert.equal(events.length,1);
  assert.equal(events[0].date,'2026-11-18');
  assert.equal(events[0].source,'task');
  task.title='Aktualisiert';
  data.updateTask(task);
  assert.equal(events.length,1);
  assert.equal(events[0].title,'Deadline: Aktualisiert');
});

test('deleting a scheduled task removes all its calendar entries permanently',()=>{
  const data=makeDataLayer();
  data.createTask({id:'one',title:'Zeitraum',schedule:{mode:'range',rangeStart:'2026-11-18',rangeEnd:'2026-11-19'}});
  data.createTask({id:'two',title:'Deadline',schedule:{mode:'deadline',deadline:'2026-11-20'}});
  assert.equal(data.getCalendarEvents().length,3);
  assert.equal(data.deleteTask('one'),true);
  data.rehydrate();
  assert.equal(data.getTaskById('one'),null);
  assert.deepEqual(Array.from(data.getCalendarEvents(), event=>event.id),['task-two-deadline']);
});

test('invalid selected commit data stops the import with a notification',()=>{
  const harness=makeHarness();
  const commit={sha:'invalid',date:'invalid',title:'Test',titleEn:'Test',descriptionDe:'Test',descriptionEn:'Test'};
  harness.root.querySelectorAll=()=>[{getAttribute:()=>commit.sha}];
  harness.api.setDraft({projectId:'p1',mode:'githubCommits',repository:'acme/app',items:[{title:'Test',commits:[commit]}]});
  harness.api.importCommitTask(harness.root);
  assert.equal(harness.openedDrafts.length,0);
  assert.match(harness.notifications[0],/Ungueltige Commit-SHA oder Commit-Zeitpunkt/);
});

test('paginates, forwards fixed time filters/token and filters dates and repeated SHAs',async()=>{
  const harness = makeHarness();
  harness.sandbox.fetch = async(url,options)=>{
    if(url.startsWith('/api/github/branches'))return githubResponse(url,[]);
    harness.requests.push({url,options});
    const page = new URL(url,'http://localhost').searchParams.get('page');
    return {ok:true,json:async()=>page==='1'?Array.from({length:100},(_,index)=>githubCommit(index)):[githubCommit(100),githubCommit(0),githubCommit(101,'2026-11-15T00:00:00Z'),githubCommit(102,'2026-11-18T00:00:00Z')]};
  };
  const commits = await harness.api.fetchRecentCommits(harness.project,since,until);
  assert.equal(commits.length,101);
  assert.equal(harness.requests.length,2);
  for(const request of harness.requests){
    const query = new URL(request.url,'http://localhost').searchParams;
    assert.equal(query.get('since'),since);
    assert.equal(query.get('until'),until);
    assert.equal(request.options.headers['X-GitHub-Token'],'test-token');
  }
});

test('omits missing time filters and keeps commits outside a 24h window',async()=>{
  const harness = makeHarness();
  harness.sandbox.fetch = async(url,options)=>{
    if(url.startsWith('/api/github/branches'))return githubResponse(url,[]);
    harness.requests.push({url,options});
    return {ok:true,json:async()=>[githubCommit(0,'2020-01-01T00:00:00Z'),githubCommit(1,'2026-11-17T11:00:00Z')]};
  };
  const commits = await harness.api.fetchRecentCommits(harness.project,'',until);
  assert.equal(commits.length,2);
  const query = new URL(harness.requests[0].url,'http://localhost').searchParams;
  assert.equal(query.has('since'),false);
  assert.equal(query.get('until'),until);
});

test('collects commits from every branch and records branch names per commit',async()=>{
  const harness = makeHarness();
  const shared=githubCommit(1),onlyFeature=githubCommit(2);
  harness.sandbox.fetch = async(url)=>{
    const parsed=new URL(url,'http://localhost');
    if(parsed.pathname==='/api/github/branches')return {ok:true,json:async()=>[{name:'main'},{name:'feature/x'}]};
    return {ok:true,json:async()=>parsed.searchParams.get('sha')==='main'?[shared]:[shared,onlyFeature]};
  };
  const commits = await harness.api.fetchRecentCommits(harness.project,'',until);
  assert.equal(commits.length,2);
  assert.equal(commits.find(c=>c.sha===shared.sha).branches.join(','),'main,feature/x');
  assert.equal(commits.find(c=>c.sha===shared.sha).branch,'main');
  assert.equal(commits.find(c=>c.sha===onlyFeature.sha).branches.join(','),'feature/x');
});

test('paginates branch and commit lists and forwards slash-containing branch names',async()=>{
  const harness=makeHarness(),requests=[];
  harness.sandbox.fetch=async(url)=>{
    const parsed=new URL(url,'http://localhost'),params=parsed.searchParams;
    requests.push(parsed);
    if(parsed.pathname==='/api/github/branches'){
      return {ok:true,json:async()=>params.get('page')==='1'
        ?Array.from({length:100},(_,i)=>({name:'branch-'+i}))
        :[{name:'feature/a+b'}]};
    }
    const branch=params.get('sha'),page=Number(params.get('page'));
    return {ok:true,json:async()=>branch==='feature/a+b'
      ?(page===1?Array.from({length:100},(_,i)=>githubCommit(i)):[githubCommit(100)])
      :[]};
  };
  const commits=await harness.api.fetchRecentCommits(harness.project,'',until);
  assert.equal(commits.length,101);
  assert(commits.every(commit=>commit.branches.join(',')==='feature/a+b'));
  assert.equal(requests.filter(request=>request.pathname==='/api/github/branches').length,2);
  assert.equal(requests.filter(request=>request.searchParams.get('sha')==='feature/a+b').length,2);
});

test('branch listing failures or malformed responses never return a partial history',async()=>{
  const harness=makeHarness();
  harness.sandbox.fetch=async(url)=>{
    const page=new URL(url,'http://localhost').searchParams.get('page');
    if(page==='1')return {ok:true,json:async()=>Array.from({length:100},(_,i)=>({name:'branch-'+i}))};
    return {ok:false,status:403,json:async()=>({message:'Rate limit'})};
  };
  await assert.rejects(harness.api.fetchRecentCommits(harness.project,'',until),/Rate limit/);
  harness.sandbox.fetch=async(url)=>{
    const page=new URL(url,'http://localhost').searchParams.get('page');
    return page==='1'
      ?{ok:true,json:async()=>Array.from({length:100},(_,i)=>({name:'branch-'+i}))}
      :{ok:false,status:409,json:async()=>({message:'Branch list changed'})};
  };
  await assert.rejects(harness.api.fetchRecentCommits(harness.project,'',until),/Branch list changed/);
  harness.sandbox.fetch=async()=>({ok:true,json:async()=>({})});
  await assert.rejects(harness.api.fetchRecentCommits(harness.project,'',until),/Branch-Liste/);
  harness.sandbox.fetch=async(url)=>url.startsWith('/api/github/branches')
    ?githubResponse(url,[]):{ok:false,status:409,json:async()=>({message:'Branch unavailable'})};
  await assert.rejects(harness.api.fetchRecentCommits(harness.project,'',until),/Branch unavailable/);
  harness.sandbox.fetch=async(url)=>{
    const parsed=new URL(url,'http://localhost');
    if(parsed.pathname==='/api/github/branches')return {ok:true,json:async()=>[{name:'main'},{name:'feature'}]};
    if(parsed.searchParams.get('sha')==='main')return {ok:true,json:async()=>[githubCommit(1)]};
    return {ok:false,status:404,json:async()=>({message:'Branch deleted'})};
  };
  await assert.rejects(harness.api.fetchRecentCommits(harness.project,'',until),/Branch deleted/);
});

test('commit rows keep branch names in collapsed details outside the selection label',()=>{
  const h=makeHarness();
  const commits=[
    {sha:'a'.repeat(40),message:'First',author:'Alice',date:'2020-01-03T10:00:00Z',branches:['main','feature/<test>','third']},
    {sha:'b'.repeat(40),message:'Second',author:'Bob',date:'2020-01-02T10:00:00Z',branches:['single']},
    {sha:'c'.repeat(40),message:'Third',author:'Carol',date:'2020-01-01T10:00:00Z',branches:[]}
  ];
  h.window.AIConfModule.renderCommitSelection(h.host,commits,()=>{});
  const rows=Array.from(h.host.innerHTML.matchAll(/<div class="commit-selection-item" data-commit-row="(\d+)"[^>]*>([\s\S]*?)<\/div>/g),match=>match[2]);
  assert.equal(rows.length,3);
  assert.match(rows[0],/<\/label><details class="commit-branch-details"><summary title="main\nfeature\/&lt;test>\nthird">3 Branches<\/summary>/);
  assert.match(rows[0],/<li>feature\/&lt;test><\/li>/);
  assert.doesNotMatch(rows[0],/<details[^>]* open/);
  assert.match(rows[1],/<summary title="single">1 Branch<\/summary><ul><li>single<\/li><\/ul>/);
  assert.doesNotMatch(rows[2],/<details/);
  assert(h.choices.every(choice=>choice.checked));
});

test('branch filter and search translate only visible selected commits',async()=>{
  const h=makeHarness(),selected=[],rows=[{},{}];
  const chips=['','main','feature/x'].map(name=>({
    listeners:{},classList:{toggle(){}},getAttribute:()=>name,
    addEventListener(event,listener){this.listeners[event]=listener;},
    click(){this.listeners.click();}
  }));
  const originalQuery=h.host.querySelector;
  h.host.querySelector=selector=>{
    const match=selector.match(/^\[data-commit-row="(\d+)"\]$/);
    return match?rows[Number(match[1])]:originalQuery(selector);
  };
  h.host.querySelectorAll=selector=>selector==='[data-commit-choice]'?h.choices:
    selector==='[data-commit-branch-chip]'?chips:[];
  const commits=[
    {sha:'a'.repeat(40),message:'First',author:'Alice',date:'2020-01-02T10:00:00Z',branches:['main']},
    {sha:'b'.repeat(40),message:'Second',author:'Bob',date:'2020-01-01T10:00:00Z',branches:['feature/x']}
  ];
  h.window.AIConfModule.renderCommitSelection(h.host,commits,items=>{selected.push(...items);});
  chips[2].click();
  assert.equal(rows[0].hidden,true);
  assert.equal(rows[1].hidden,false);
  assert.match(h.controls['[data-commit-count]'].textContent,/1 von 1/);
  h.controls['[data-commit-translate]'].click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(selected.length,1);
  assert.equal(selected[0].sha,commits[1].sha);
  chips[0].click();
  h.controls['[data-commit-search]'].value='alice';
  h.controls['[data-commit-search]'].listeners.input();
  assert.equal(rows[0].hidden,false);
  assert.equal(rows[1].hidden,true);
  h.controls['[data-commit-translate]'].click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(selected[1].sha,commits[0].sha);
});

test('preserves the GitHub author login through fetching and calendar prefill',async()=>{
  const harness=makeHarness();
  const item=githubCommit(1);
  item.author={login:'AliceGH'};
  harness.sandbox.fetch=async(url)=>githubResponse(url,[item]);
  const commits=await harness.api.fetchRecentCommits(harness.project,'',until);
  assert.equal(commits[0].authorLogin,'AliceGH');
  Object.assign(commits[0],{title:'Titel',titleEn:'Title',descriptionDe:'Beschreibung',descriptionEn:'Description'});
  harness.root.querySelectorAll=()=>[{getAttribute:()=>item.sha}];
  harness.api.setDraft({projectId:'p1',mode:'githubCommits',repository:'acme/app',since:'',until,items:[{title:'Entwurf',commits}]});
  harness.api.importCommitTask(harness.root);
  assert.equal(harness.openedDrafts[0].githubCommits[0].authorLogin,'AliceGH');
});

test('queries the entire history even after an import so unselected commits remain available',async()=>{
  const harness = makeHarness();
  const old=githubCommit(1,'2020-01-01T10:00:00Z');
  const already=githubCommit(2,'2020-01-02T10:00:00Z');
  harness.tasks.push({projectId:'p1',githubCommitImport:{repository:'acme/app',until:'2026-11-14T09:30:00.000Z',shas:[already.sha]}});
  harness.sandbox.fetch=async(url,options)=>{
    if(url.startsWith('/api/github/branches'))return githubResponse(url,[]);
    harness.requests.push({url,options});
    return {ok:true,json:async()=>[old,already]};
  };
  await harness.api.runCommitAssistant(harness.root);
  const query = new URL(harness.requests[0].url,'http://localhost').searchParams;
  assert.equal(query.has('since'),false);
  assert(query.get('until'));
  assert(harness.host.innerHTML.includes(old.sha));
  assert(!harness.host.innerHTML.includes(already.sha));
});

test('rejects missing repository and GitHub errors; handles empty repository',async()=>{
  const {api,sandbox,project} = makeHarness();
  await assert.rejects(api.fetchRecentCommits({},since,until),/verknuepfen/);
  sandbox.fetch = async()=>({ok:false,status:404,json:async()=>({message:'Not Found'})});
  await assert.rejects(api.fetchRecentCommits(project,since,until),/GitHub-Token/);
  sandbox.fetch = async()=>({ok:false,status:409,json:async()=>({message:'Git Repository is empty.'})});
  assert.equal((await api.fetchRecentCommits(project,since,until)).length,0);
});

test('maps English and Turkish commit translations by full SHA',async()=>{
  const {api,window} = makeHarness();
  const commits = [{sha:'aaa',message:'Fix login\n\nPrevent expired sessions.'},{sha:'bbb',message:'Giriş hatasını düzelt\n\nSüresi dolmuş oturumları engelle.'}];
  window.LocalOllama.generate = async(endpoint,payload)=>{
    assert(!JSON.stringify(payload).includes('test-token'));
    assert(payload.promptConfig.prompt.includes('Giriş hatasını düzelt'));
    assert(payload.promptConfig.prompt.includes('Fix login'));
    return {draft:{taskSuggestions:[
      {note:'bbb',titleDe:'Anmeldung korrigiert',titleEn:'Fixed login',descriptionDe:'Anmeldefehler behoben.\nAbgelaufene Sitzungen verhindern.',descriptionEn:'Fixed login error.\nPrevent expired sessions.'},
      {note:'aaa',titleDe:'Anmeldung korrigiert',titleEn:'Fixed login',descriptionDe:'Anmeldung korrigiert.\nAbgelaufene Sitzungen verhindern.',descriptionEn:'Fix login\n\nPrevent expired sessions.'}
    ]}};
  };
  const result=await api.translateCommitBatch({},commits);
  assert.equal(result[0].title,'Anmeldung korrigiert');
  assert.equal(result[1].titleEn,'Fixed login');
  assert(result[1].descriptionDe.includes('Abgelaufene Sitzungen'));
  assert(result[1].descriptionEn.includes('expired sessions'));
  assert.equal(result[1].message,commits[1].message);
});

for(const hostname of ['127.0.0.1','dashboard.example']){
  test(hostname+': translation input and output pass through the real Ollama client',async()=>{
    const harness=makeHarness();
    const requests=[];
    harness.window.location={hostname,origin:'http://'+hostname};
    harness.window.AIConfModule.getConfiguration=()=>({routing:'fixed',primaryModel:'text-model',temperature:0.1,maxTokens:4000});
    Object.assign(harness.sandbox,{AbortController,setInterval:()=>1,clearInterval(){}});
    const commit={sha:'a'.repeat(40),message:'Giriş hatasını düzelt\n\nSüresi dolmuş oturumları engelle.'};
    const suggestion={note:commit.sha,titleDe:'Anmeldefehler behoben',titleEn:'Fixed login error',descriptionDe:'Abgelaufene Sitzungen verhindern.',descriptionEn:'Prevent expired sessions.'};
    harness.sandbox.fetch=async(url,init)=>{
      const request=JSON.parse(init.body);
      requests.push({url,request});
      const body={response:JSON.stringify({taskSuggestions:[suggestion]})};
      return {ok:true,json:async()=>body};
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/local-ollama.js'),'utf8'),harness.sandbox);
    const result=await harness.api.translateCommitBatch(harness.project,[commit]);
    const prompt=requests[0].request.prompt;
    assert(prompt.includes(commit.message.replace('\n\n','\\n\\n')));
    assert(prompt.includes(commit.sha));
    assert.equal(result[0].title,'Anmeldefehler behoben');
    assert.equal(result[0].titleEn,'Fixed login error');
    assert.equal(result[0].descriptionEn,'Prevent expired sessions.');
  });
}

test('rejects missing, incomplete, duplicate or unmatched translations',async()=>{
  const {api,window}=makeHarness();
  const commits=[{sha:'aaa',message:'Fix login'},{sha:'bbb',message:'Giriş hatasını düzelt'}];
  const first=translatedSuggestion(commits[0]),second=translatedSuggestion(commits[1]);
  for(const entries of [[],[first],[first,first],[first,{...second,note:'other'}],[first,{...second,descriptionEn:' '}]]){
    window.LocalOllama.generate=async()=>({draft:{taskSuggestions:entries}});
    await assert.rejects(api.translateCommitBatch({},commits),/Uebersetzung/);
  }
});

test('reports translation errors and respects cancellation',async()=>{
  const {api,window}=makeHarness();
  const commits=[{sha:'aaa',message:'Fix login'}];
  window.LocalOllama.generate=async()=>{throw new Error('Translation unavailable');};
  await assert.rejects(api.translateCommitBatch({},commits),/Translation unavailable/);
  window.LocalOllama.generate=async()=>{const error=new Error('aborted');error.name='AbortError';throw error;};
  await assert.rejects(api.translateCommitBatch({},commits),{name:'AbortError'});
});

test('automatically reworks only incomplete translations and reports the completed progress',async()=>{
  const h=makeHarness(),calls=[],events=[];
  h.window.localStorage={};
  const commits=[{sha:'a'.repeat(40),message:'First'},{sha:'b'.repeat(40),message:'Second'}];
  h.window.LocalOllama.generate=async(_endpoint,payload)=>{
    const entries=JSON.parse(payload.draftInput);
    calls.push(entries.map(entry=>entry.sha));
    if(calls.length===1)return {draft:{taskSuggestions:[translatedSuggestion(entries[0])]}};
    if(calls.length===2)return {draft:{taskSuggestions:[]}};
    return {draft:{taskSuggestions:entries.map(translatedSuggestion)}};
  };
  const result=await h.api.translateCommitBatch(h.project,commits,(message,done,total)=>events.push({message,done,total}));
  assert.deepEqual(calls,[[commits[0].sha,commits[1].sha],[commits[1].sha],[commits[1].sha]]);
  assert.equal(result.length,2);
  assert(events.some(event=>event.message.includes('Versuch 2 / 2')));
  assert.equal(events.at(-1).done,2);
  assert.equal(events.at(-1).total,2);
});

test('preserves partial translations across retries and reloads, and retries only missing commits',async()=>{
  const storage={getItem(){throw new Error('patched storage method');},setItem(){throw new Error('patched storage method');}};
  const h=makeHarness(),calls=[],events=[];
  h.window.localStorage=storage;
  const commits=Array.from({length:6},(_,index)=>({sha:String(index+1).repeat(40),message:'Message '+index}));
  h.window.LocalOllama.generate=async(_endpoint,payload)=>{
    const entries=JSON.parse(payload.draftInput);
    calls.push(entries.map(entry=>entry.sha));
    return {draft:{taskSuggestions:entries.filter(entry=>entry.sha!==commits[1].sha).map(translatedSuggestion)}};
  };
  await assert.rejects(h.api.translateCommitBatch(h.project,commits,(message,done,total)=>events.push({message,done,total})),/1 Commit\(s\) nicht uebersetzt/);
  assert.deepEqual(calls.map(batch=>batch.length),[4,2,1,1]);
  assert.equal(Object.keys(storage).filter(key=>key.startsWith('commitTranslationCache.v1:')).length,5);
  assert(events.some(event=>event.message.includes('ueberarbeitet')&&event.total===6));
  assert(events.some(event=>event.done===5));

  const restarted=makeHarness(),retried=[];
  restarted.window.localStorage=storage;
  restarted.window.LocalOllama.generate=async(_endpoint,payload)=>{
    const entries=JSON.parse(payload.draftInput);
    retried.push(...entries.map(entry=>entry.sha));
    return {draft:{taskSuggestions:entries.map(translatedSuggestion)}};
  };
  const result=await restarted.api.translateCommitBatch(restarted.project,commits);
  assert.deepEqual(retried,[commits[1].sha]);
  assert.deepEqual(Array.from(result,item=>item.sha),commits.map(item=>item.sha));
  await restarted.api.translateCommitBatch({...restarted.project,github:{owner:'other',repo:'app'}},[commits[0]]);
  await restarted.api.translateCommitBatch(restarted.project,[{...commits[0],message:'Changed'}]);
  assert.equal(retried.length,3);
});

test('retains completed translations after cancellation and reports unavailable browser storage',async()=>{
  const h=makeHarness(),messages=[],calls=[];
  Object.defineProperty(h.window,'localStorage',{get(){throw new Error('Zugriff verweigert');}});
  const commits=Array.from({length:5},(_,index)=>({sha:String(index+1).repeat(40),message:'Message '+index}));
  h.window.LocalOllama.generate=async(_endpoint,payload)=>{
    const entries=JSON.parse(payload.draftInput);
    calls.push(entries.length);
    if(calls.length===2){const error=new Error('aborted');error.name='AbortError';throw error;}
    return {draft:{taskSuggestions:entries.map(translatedSuggestion)}};
  };
  await assert.rejects(h.api.translateCommitBatch(h.project,commits,message=>messages.push(message)),{name:'AbortError'});
  assert(messages.some(message=>message.includes('Zugriff verweigert')&&message.includes('Neuladen')));
  const result=await h.api.translateCommitBatch(h.project,commits);
  assert.equal(result.length,5);
  assert.deepEqual(calls,[4,1,1]);
});

test('opens the editable task dialog with selected completed GitHub work prefilled',()=>{
  const harness = makeHarness();
  const commits = [{sha:'aaaaaaa',title:'Anmeldung korrigiert',titleEn:'Fixed login',descriptionDe:'Anmeldung korrigiert',descriptionEn:'Fixed login',url:'https://github.com/acme/app/commit/aaa',message:'Giriş hatasını düzelt',date:'2026-11-17T11:00:00Z',author:'Dev'}, {sha:'bbbbbbb',title:'Abmeldung korrigiert',message:'Fix logout',date:'2026-11-16T11:00:00Z'}];
  const draft = {projectId:'p1',mode:'githubCommits',repository:'acme/app',since,until,items:[{title:'Erledigte Entwicklung',commits}]};
  harness.root.querySelectorAll = ()=>[{getAttribute:()=>commits[0].sha}];
  harness.api.setDraft(draft);
  harness.api.importCommitTask(harness.root);
  assert.equal(harness.tasks.length,0);
  assert.equal(harness.openedDrafts.length,1);
  const prefill=harness.openedDrafts[0];
  assert.equal(prefill.task.title,'Erledigte Entwicklung');
  assert.equal(prefill.task.projectId,'p1');
  assert.equal(prefill.task.status,'done');
  assert(prefill.task.description.includes(commits[0].url));
  assert(prefill.task.description.includes('DE: Anmeldung korrigiert'));
  assert(prefill.task.description.includes('EN: Fixed login'));
  assert(prefill.task.description.includes('Original: Giriş hatasını düzelt'));
  assert.deepEqual(prefill.subtasks,['DE: Anmeldung korrigiert · EN: Fixed login [aaaaaaa]']);
  assert.equal(prefill.completedSubtasks,true);
  assert.equal(prefill.taskMetadata.progress,100);
  assert.equal(prefill.taskMetadata.githubCommitImport.shas.join(','),'aaaaaaa');
  assert.equal(prefill.taskMetadata.githubCommitImport.commits.length,1);
  assert.equal(prefill.taskMetadata.githubCommitImport.commits[0].date,commits[0].date);
  assert.equal(prefill.taskMetadata.githubCommitImport.commits[0].author,'Dev');
  assert.equal(prefill.submitLabel,'Speichern');
  prefill.onCreated();
  assert.equal(harness.host.innerHTML,'');
  assert.equal(harness.api.importedCommitShas('other','acme/app').size,0);
  assert.equal(harness.api.importedCommitShas('p1','acme/other').size,0);
});

test('does not open the task dialog when no new selected commits remain',()=>{
  const harness = makeHarness();
  const commit={sha:'aaa',title:'Anmeldung korrigiert'};
  harness.tasks.push({projectId:'p1',githubCommitImport:{repository:'acme/app',shas:['aaa']}});
  harness.root.querySelectorAll=()=>[{getAttribute:()=>commit.sha}];
  harness.api.setDraft({projectId:'p1',mode:'githubCommits',repository:'ACME/APP',items:[{title:'Erledigte Entwicklung',commits:[commit]}]});
  harness.api.importCommitTask(harness.root);
  assert.equal(harness.openedDrafts.length,0);
  assert.equal(harness.tasks.length,1);
});

test('batches AI requests and creates only a preview until confirmation',async()=>{
  const harness = makeHarness();
  let batchCount = 0;
  const date = new Date(Date.now()-1000).toISOString();
  harness.sandbox.fetch = async(url)=>githubResponse(url,Array.from({length:13},(_,index)=>githubCommit(index,date)));
  harness.window.LocalOllama.generate = async(endpoint,payload)=>{
    batchCount++;
    assert(harness.select.disabled);
    return {draft:{taskSuggestions:aiSuggestions(payload)}};
  };
  await harness.api.runCommitAssistant(harness.root);
  assert.equal(batchCount,0);
  await translateSelection(harness);
  assert.equal(batchCount,8);
  assert.equal(harness.tasks.length,0);
  assert(harness.host.innerHTML.includes('Als erledigt uebernehmen'));
  assert.equal((harness.host.innerHTML.match(/data-translation-sha=/g)||[]).length,52);
  assert.equal(harness.select.disabled,false);
  assert.equal(harness.button.disabled,false);
});

test('preselects newest 20 and applies local date and quantity filters before translating',async()=>{
  const harness=makeHarness(),translated=[];
  const entries=Array.from({length:25},(_,index)=>githubCommit(index,new Date(2020,0,index+1,12).toISOString()));
  harness.sandbox.fetch=async(url)=>githubResponse(url,entries);
  harness.window.LocalOllama.generate=async(endpoint,payload)=>{
    const batch=JSON.parse(payload.draftInput);
    translated.push(...batch.map(item=>item.sha));
    return {draft:{taskSuggestions:batch.map(translatedSuggestion)}};
  };
  await harness.api.runCommitAssistant(harness.root);
  assert.equal(translated.length,0);
  assert.equal(harness.choices.filter(item=>item.checked).length,20);
  assert.equal(harness.choices[0].sha,entries[24].sha);
  harness.host.querySelector('[data-commit-from]').value='2020-01-05';
  harness.host.querySelector('[data-commit-until]').value='2020-01-10';
  harness.host.querySelector('[data-commit-limit]').value='';
  harness.controls['[data-commit-apply]'].click();
  assert.equal(harness.choices.filter(item=>item.checked).length,6);
  harness.host.querySelector('[data-commit-limit]').value='3';
  harness.controls['[data-commit-apply]'].click();
  assert.deepEqual(harness.choices.filter(item=>item.checked).map(item=>item.sha),[entries[9].sha,entries[8].sha,entries[7].sha]);
  harness.choices[1].checked=true;
  harness.choices.find(item=>item.sha===entries[8].sha).checked=false;
  await translateSelection(harness);
  assert.deepEqual(translated,[entries[23].sha,entries[9].sha,entries[7].sha]);
});

test('invalid filters and empty selection do not start translation; errors retain selection',async()=>{
  const harness=makeHarness();
  harness.sandbox.fetch=async(url)=>githubResponse(url,[githubCommit(1,'2020-01-01T10:00:00Z')]);
  let calls=0;
  harness.window.LocalOllama.generate=async()=>{calls++;throw new Error('Modell nicht erreichbar');};
  await harness.api.runCommitAssistant(harness.root);
  harness.host.querySelector('[data-commit-from]').value='2020-02-01';
  harness.host.querySelector('[data-commit-until]').value='2020-01-01';
  harness.controls['[data-commit-apply]'].click();
  assert.match(harness.controls['[data-commit-status]'].textContent,/gueltigen Zeitraum/);
  assert.equal(harness.choices[0].checked,true);
  harness.controls['[data-commit-none]'].click();
  await translateSelection(harness);
  assert.equal(calls,0);
  assert.match(harness.controls['[data-commit-status]'].textContent,/mindestens einen/);
  harness.choices[0].checked=true;
  await translateSelection(harness);
  assert.equal(calls,3);
  assert.equal(harness.choices[0].checked,true);
  assert.match(harness.controls['[data-commit-status]'].textContent,/Modell nicht erreichbar/);
  assert.match(harness.controls['[data-commit-status]'].textContent,/ueberarbeitet/);
  assert.equal(harness.controls['[data-commit-progress]'].value,0);
  assert.equal(harness.controls['[data-commit-progress]'].max,1);
  assert.equal(harness.controls['.commit-selection'].disabled,false);
});

test('translation corrections in the preview are used in the task and calendar metadata',async()=>{
  const harness=makeHarness();
  const sha='a'.repeat(40);
  const input={
    value:'Korrigierter deutscher Titel',
    getAttribute:name=>name==='data-translation-sha'?sha:'title',
    addEventListener:(event,listener)=>{input.onInput=listener;}
  };
  harness.sandbox.fetch=async(url)=>githubResponse(url,[{sha,commit:{message:'Giriş hatasını düzelt',committer:{date:new Date(Date.now()-1000).toISOString()},author:{name:'Dev'}}}]);
  await harness.api.runCommitAssistant(harness.root);
  harness.host.querySelectorAll=selector=>selector==='[data-commit-choice]'?harness.choices:selector==='[data-translation-sha]'?[input]:[];
  await translateSelection(harness);
  input.onInput.call(input);
  harness.root.querySelectorAll=selector=>selector==='[data-topic-choice]:checked'?[{getAttribute:()=>0}]:[];
  harness.api.importCommitTopicTasks(harness.root);
  const prefill=harness.openedDrafts[0];
  assert.equal(prefill.githubCommitGroups[0].commits[0].title,'Korrigierter deutscher Titel');
  assert.equal(prefill.githubCommitGroups[0].commits[0].message,'Giriş hatasını düzelt');
});

test('empty results and AI cancellation never create tasks and release controls',async()=>{
  const harness = makeHarness();
  await harness.api.runCommitAssistant(harness.root);
  assert(harness.host.textContent.includes('Keine neuen Commits'));
  harness.sandbox.fetch = async(url)=>githubResponse(url,[githubCommit(1,new Date(Date.now()-1000).toISOString())]);
  harness.window.LocalOllama.generate = async()=>{const error=new Error('aborted');error.name='AbortError';throw error;};
  await harness.api.runCommitAssistant(harness.root);
  await translateSelection(harness);
  assert.equal(harness.tasks.length,0);
  assert.match(harness.controls['[data-commit-status]'].textContent,/KI-Arbeit wurde gestoppt\./);
  assert.equal(harness.button.disabled,false);
});