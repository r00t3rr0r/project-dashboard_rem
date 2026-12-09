const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

const CHROME='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const SAFARI='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';

function load({secure=true,userAgent=CHROME,permission='granted',fetch}={}){
  const requests=[];
  const window={
    location:{origin:(secure?'https':'http')+'://178.105.213.50',host:'178.105.213.50',pathname:'/app.html'},
    isSecureContext:secure,
    navigator:{userAgent,platform:'MacIntel',permissions:permission===null?undefined:{query:async({name})=>{
      if(name!=='loopback-network')throw new TypeError('unsupported');
      return {state:typeof permission==='function'?permission():permission,addEventListener(){}};
    }}}
  };
  const sandbox={window,console,setTimeout,clearTimeout,fetch:async(url,init)=>{requests.push({url,mode:init.mode});return fetch(url,init);}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../modules/ollama-setup.js'),'utf8'),sandbox);
  return {api:window.OllamaSetup,requests};
}

const json=body=>({ok:true,status:200,json:async()=>body});
const healthy=async url=>url.endsWith('/api/version')?json({version:'0.40.21'}):json({models:[{name:'nomic-embed-text',capabilities:['embedding']},{name:'qwen3:8b'}]});
const byId=(list,id)=>list.find(item=>item.id===id);

test('an http dashboard asks for HTTPS and never probes the device',async()=>{
  const {api,requests}=load({secure:false,fetch:healthy});
  const result=await api.diagnose();
  const checks=api.checks(result);
  assert.equal(byId(checks,'https').state,'error');
  assert.equal(byId(checks,'https').actions[0].href,'https://178.105.213.50/app.html');
  assert.equal(byId(checks,'permission').state,'pending');
  assert.equal(requests.length,0);
});

test('Safari is reported as unsupported',async()=>{
  const {api,requests}=load({userAgent:SAFARI,fetch:healthy});
  const result=await api.diagnose();
  assert.equal(byId(api.checks(result),'browser').state,'error');
  assert.equal(requests.length,0);
});

test('an undecided permission is only requested on demand',async()=>{
  let current='prompt';
  const {api,requests}=load({permission:()=>current,fetch:async(...args)=>{current='granted';return healthy(...args);}});
  const first=await api.diagnose();
  assert.equal(requests.length,0);
  assert.equal(byId(api.checks(first),'permission').actions[0].type,'request');
  const second=await api.diagnose({prompt:true});
  assert.equal(second.permission.state,'granted');
  assert.equal(second.ollama.state,'ok');
  assert(api.isReady(second));
});

test('a denied permission explains how to reset it and can be requested again',async()=>{
  const {api,requests}=load({permission:'denied',fetch:async()=>{throw new TypeError('Failed to fetch');}});
  const result=await api.diagnose();
  assert.equal(requests.length,0);
  const check=byId(api.checks(result),'permission');
  assert.equal(check.state,'error');
  assert(check.reset);
  assert.equal(check.actions[0].type,'request');
  await api.diagnose({prompt:true});
  assert(requests.length>0);
  assert.equal((await api.diagnose({prompt:true})).ollama.state,'skipped');
});

test('a running Ollama that rejects the origin is told apart from an offline one',async()=>{
  const origin=load({fetch:async(url,init)=>{if(init.mode==='cors')throw new TypeError('Failed to fetch');return {ok:false,status:0,type:'opaque'};}});
  const rejected=await origin.api.diagnose();
  assert.equal(rejected.ollama.state,'origin');
  assert.match(byId(origin.api.checks(rejected),'ollama').detail,/OLLAMA_ORIGINS enthält https:\/\/178\.105\.213\.50/);
  assert.deepEqual(origin.requests.map(item=>item.mode),['cors','no-cors']);
  const offline=load({fetch:async()=>{throw new TypeError('Failed to fetch');}});
  assert.equal((await offline.api.diagnose()).ollama.state,'offline');
});

test('ready status lists only text models; an empty list suggests a pull command',async()=>{
  const {api}=load({fetch:healthy});
  const result=await api.diagnose();
  assert(api.isReady(result));
  assert.deepEqual(Array.from(result.models),['qwen3:8b']);
  const empty=load({fetch:async url=>url.endsWith('/api/version')?json({version:'1'}):json({models:[]})});
  const none=await empty.api.diagnose();
  assert(!empty.api.isReady(none));
  assert.match(byId(empty.api.checks(none),'models').code,/^ollama pull /);
});

test('the step-by-step guides set OLLAMA_ORIGINS to the current dashboard origin on every OS',()=>{
  const {api}=load();
  const origin='https://178.105.213.50';
  for(const [os,pattern] of [['macos',/launchctl setenv OLLAMA_ORIGINS "https:\/\/178\.105\.213\.50"/],
    ['windows',/SetEnvironmentVariable\("OLLAMA_ORIGINS", "https:\/\/178\.105\.213\.50", "User"\)/],
    ['linux',/OLLAMA_ORIGINS=%s.*'https:\/\/178\.105\.213\.50'/]]){
    const code=api.guide(os,origin).map(step=>step.code||'').join('\n');
    assert.match(code,pattern);
    assert(code.includes('Origin: '+origin));
  }
});
