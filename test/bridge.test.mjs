import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/index.js';

class FakeR2 {
  constructor() { this.records = new Map(); this.version=0; }
  async get(key) {
    const e = this.records.get(key);
    if (!e) return null;
    return { key, etag:e.etag, size: Buffer.byteLength(e.text), uploaded:e.uploaded,
      text: async () => e.text, json: async () => JSON.parse(e.text),
      body:new Blob([e.text]).stream(), httpMetadata:e.httpMetadata, customMetadata:e.customMetadata };
  }
  async head(key) { return this.get(key); }
  async put(key, value, opts = {}) {
    const text = typeof value === 'string' ? value :
      value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? Buffer.from(value.buffer ?? value, value.byteOffset ?? 0, value.byteLength).toString('utf8') :
      await new Response(value).text();
    const old=this.records.get(key);
    if(opts.onlyIf?.etagDoesNotMatch==="*" && old) return null;
    if(opts.onlyIf?.etagMatches!==undefined && old?.etag!==opts.onlyIf.etagMatches) return null;
    const entry = {text, etag:String(++this.version), uploaded:new Date(),httpMetadata:opts.httpMetadata,customMetadata:opts.customMetadata};
    this.records.set(key,entry);
    return {key, etag:entry.etag, size:Buffer.byteLength(text), uploaded:entry.uploaded, httpEtag:'"fake"'};
  }
  async list(opts = {}) {
    const all = [...this.records.keys()].sort().filter(k => k.startsWith(opts.prefix ?? ''));
    const offset = Number(opts.cursor ?? 0);
    const page=all.slice(offset, offset+(opts.limit ?? 1000));
    return {objects:page.map(k=>({key:k,uploaded:this.records.get(k).uploaded,size:Buffer.byteLength(this.records.get(k).text)})), truncated:offset+page.length<all.length, cursor:String(offset+page.length)};
  }
  async delete(key) { for(const k of [key].flat()) this.records.delete(k); }
}
const alice='auth-user-alpha';
const bob='auth-user-bravo';
const base='https://dot-bridge.test';
const names=['list_context','search_context','publish_context','ask_dot','list_questions','get_question','answer_question',
  'submit_task','list_tasks','get_task','claim_task','finish_task'];
function fixture() {
  const store=new FakeR2();
  const env={BRIDGE:store};
  let i=0;
  return {store, async request(path,init,user) {
    const headers=new Headers(init.headers);
    if(user!==undefined) headers.set('oai-authenticated-user-id',user);
    return worker.fetch(new Request(base+path,{...init,headers}),env,{waitUntil:()=>{}});
  }, async rpc(method,params,user=alice) {
    const id=++i;
    const response=await this.request('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id,method,...(params===undefined?{}:{params})})},user);
    let value;
    try{value=await response.json()}catch{value=null}
    return {status:response.status,value,id};
  }, async call(name,args={},user=alice) {
    return this.rpc('tools/call',{name,arguments:args},user);
  }};
}
function result(r) {
  assert.equal(r.status,200,JSON.stringify(r));
  assert.equal(r.value?.jsonrpc,'2.0');
  assert.equal(r.value?.id,r.id);
  assert.ok(!r.value?.error,JSON.stringify(r.value?.error));
  assert.ok(!r.value?.result?.isError,JSON.stringify(r.value?.result));
  assert.ok(r.value?.result,JSON.stringify(r.value));
  return r.value.result;
}
function data(r) {
  const res=result(r);
  if(res.structuredContent!==undefined) return res.structuredContent;
  if(Array.isArray(res.content)) {
    const t=res.content.find(x=>x.type==='text')?.text;
    assert.ok(t,'MCP tool result supplies text or structured data');
    try {return JSON.parse(t)} catch {return t}
  }
  return res;
}
function rejected(r) {
  assert.ok(r.status>=400 || r.value?.error || r.value?.result?.isError,
    'Expected an explicit rejection: '+JSON.stringify(r));
}
function contains(payload,text) { return JSON.stringify(payload).includes(text); }
function findRecord(payload,id) {
  if(payload && typeof payload==='object') {
    if(payload.id===id || payload.request_id===id || payload.requestId===id) return payload;
    for(const v of Object.values(payload)) {const found=findRecord(v,id);if(found)return found;}
  }
  return null;
}

test('discover handshake and all advertised tools', async()=>{
  const f=fixture();
  const d=result(await f.rpc('server/discover',{},alice));
  const discoveryAnonymous=await f.request('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:'discover-guest',method:'server/discover',params:{}})});
  assert.equal(discoveryAnonymous.status,200);
  assert.ok(!(await discoveryAnonymous.json()).error);
  assert.ok(contains(d,'2026-07-28'),'protocol MCP 2026-07-28');
  assert.equal(d.resultType,'complete');
  const l=result(await f.rpc('tools/list',{},alice));
  assert.ok(Array.isArray(l.tools));
  assert.deepEqual(l.tools.map(t=>t.name).sort(),names.slice().sort());
  for(const tool of l.tools) assert.equal(tool.inputSchema?.type,'object');
});

test('all data methods reject missing identity; no writes',async()=>{
  const f=fixture();
  for(const name of names) {
    const r=await f.request('/mcp',{method:'POST',headers:{'content-type':'application/json'},body: JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{topic:'video',title:'X',text:'private',source:'local',query:'private',question:'X',id:'test-1',answer:'X'}}})});
    let value; try{value=await r.json()}catch{}
    rejected({status:r.status,value});
  }
  assert.equal(f.store.records.size,0);
});

test('publish, search and listing isolate authenticated identities; storage is hashed and scoped',async()=>{
  const f=fixture();
  const secret='alpha-private-'+crypto.randomUUID();
  data(await f.call('publish_context',{topic:'video',title:'QA artifact',text:secret,source:'local QA'},alice));
  assert.ok(contains(data(await f.call('list_context',{},alice)),secret));
  assert.ok(contains(data(await f.call('search_context',{query:secret},alice)),secret));
  assert.ok(!contains(data(await f.call('search_context',{query:secret},bob)),secret));
  assert.ok(!contains(data(await f.call('list_context',{},bob)),secret));
  const keys=[...f.store.records.keys()];
  assert.ok(keys.length>0); 
  for(const key of keys) {
    assert.ok(!key.includes(alice)&&!key.includes(bob),'no raw identity in R2 paths');
    assert.match(key,/[0-9a-f]{32,64}/i,'hash namespace in key');
  }
});

test('ask is pending; cross-identity reads/answers isolated; persistence and answer transition',async()=>{
  const f=fixture();
  const request_id=crypto.randomUUID();
  const qr=data(await f.call('ask_dot',{request_id,question:'Can I render now?'},alice));
  const id=qr.question.id;
  assert.match(id,/^[0-9a-f-]{36}$/i);
  const first=findRecord(qr,id)??qr;
  assert.equal(qr.reused,false);
  const repeat=data(await f.call('ask_dot',{request_id,question:'Can I render now?'},alice));
  assert.equal(repeat.reused,true);
  assert.equal(findRecord(repeat,id).status,'pending');
  assert.equal(first.status,'pending');
  const list=data(await f.call('list_questions',{},alice));
  assert.ok(contains(list,id));
  assert.ok(!contains(data(await f.call('list_questions',{},bob)),id));
  rejected(await f.call('get_question',{id},bob));
  rejected(await f.call('answer_question',{id,answer:'Wrong user',source:'QA'},bob));
  const pending=data(await f.call('get_question',{id},alice));
  assert.equal((findRecord(pending,id)??pending).status,'pending');
  const collision=await f.call('ask_dot',{request_id,question:'DIFFERENT question'},alice);
  if (!(collision.status>=400||collision.value?.error||collision.value?.result?.isError)) assert.equal(findRecord(data(collision),id).question,'Can I render now?');
  const answer='Answer after human check';
  const ar=data(await f.call('answer_question',{id,answer,source:'QA'},alice));
  assert.ok(contains(ar,answer));
  const rr=data(await f.call('get_question',{id},alice));
  assert.ok(contains(rr,answer));
  assert.equal((findRecord(rr,id)??rr).status,'answered');
  rejected(await f.call('answer_question',{id,answer:'Overwrite',source:'QA'},alice));
  assert.ok(contains(data(await f.call('get_question',{id},alice)),answer));
});

test('reject invalid arguments, oversize text, unknown tool and invalid JSON',async()=>{
  const f=fixture();
  const cases=[
    ['publish_context',{topic:'../bad',title:'X',text:'X',source:'QA'}],
    ['publish_context',{topic:'',title:'X',text:'X',source:'QA'}],
    ['publish_context',{topic:'video',title:'X',text:'password: syntheticFake123456',source:'QA'}],
    ['publish_context',{topic:'video',title:'X',text:'X',source:'QA',user_id:bob}],
    ['publish_context',{topic:'video',title:'',text:'X',source:'QA'}],
    ['publish_context',{topic:'video',title:'X',text:'a'.repeat(100001),source:'QA'}],
    ['search_context',{query:''}],
    ['search_context',{query:'ok',limit:31}],
    ['search_context',{query:'x'.repeat(10000)}],
    ['ask_dot',{request_id:'../bad',question:'X'}],
    ['ask_dot',{question:''}],
    ['get_question',{id:'../bad'}],
    ['answer_question',{id:'../bad',answer:'X',source:'QA'}],
    ['not_a_tool',{}]
  ];
  for (const [name,args] of cases) rejected(await f.call(name,args,alice));
  rejected(await f.rpc('unexpected_method',{},alice));
  const r=await f.request('/mcp',{method:'POST',headers:{'content-type':'application/json'},body:'{bad json'},alice);
  let value;try{value=await r.json()}catch{}
  rejected({status:r.status,value});
  assert.equal(f.store.records.size,0);
});

test('dashboard escapes record data and does not expose private context to other user',async()=>{
  const f=fixture();
  const marker='<img src=x onerror=alert(92377)>';
  data(await f.call('publish_context',{topic:'video',title:marker,text:marker,source:'QA'},alice));
  const a=await f.request('/',{method:'GET'},alice);
  assert.equal(a.status,200);
  const html=await a.text();
  assert.ok(!html.includes(marker),'dashboard must not inject raw user HTML');
  assert.ok(html.includes('92377'),'dashboard should display authorized record');
  const anon=await f.request('/',{method:'GET'});
  assert.equal(anon.status,401);
  assert.ok(!(await anon.text()).includes('92377'));
  const b=await f.request('/',{method:'GET'},bob);
  assert.ok(!(await b.text()).includes('92377'));
});

test('fresh authenticated namespaces contain no bundled context or questions', async()=>{
  const f=fixture();
  for(const uid of [alice,bob]){
    assert.deepEqual(data(await f.call('list_context',{},uid)).items,[]);
    assert.deepEqual(data(await f.call('search_context',{query:'example'},uid)).items,[]);
    assert.deepEqual(data(await f.call('list_questions',{},uid)).items,[]);
  }
  assert.equal(f.store.records.size,0);
});

test('conditional writes prevent concurrent different answers overwriting each other', async()=>{
  const f=fixture();
  const submit=data(await f.call('ask_dot',{question:'Which answer won?'},alice));
  const id=submit.question.id;
  const incoming=await Promise.all([
    f.call('answer_question',{id,answer:'Answer A',source:'QA'},alice),
    f.call('answer_question',{id,answer:'Answer B',source:'QA'},alice)
  ]);
  const good=incoming.filter(x=>!x.value?.result?.isError&&!x.value?.error&&x.status===200);
  assert.equal(good.length,1);
  const actual=data(await f.call('get_question',{id},alice)).question;
  assert.equal(actual.answer,data(good[0]).question.answer);
});

test('require JSON media type, ignore inert metadata and preserve source trust label',async()=>{
  const f=fixture();
  const wrong=await f.request('/mcp',{method:'POST',headers:{'content-type':'text/plain'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})},alice);
  assert.equal(wrong.status,415);
  const r=await f.rpc('tools/call',{name:'publish_context',arguments:{topic:'QA',title:'Safe',text:'test',source:'Claimed provenance'},_meta:{'oai-authenticated-user-id':bob}},alice);
  assert.equal(data(r).context.source_verified,false);
  assert.ok(contains(data(await f.call('list_context',{},alice)),'Claimed provenance'));
  assert.ok(!contains(data(await f.call('list_context',{},bob)),'Claimed provenance'));
});

const newTask=async(f,brief='Test task',request_id=crypto.randomUUID())=>
  data(await f.call('submit_task',{brief,request_id})).task;
const executor=id=>({id,source:'Test worker',run:crypto.randomUUID()});
test('task retries, cross-user isolation, no automatic wake',async()=>{
  const f=fixture(), request_id=crypto.randomUUID();
  const task=await newTask(f,'Example',request_id);
  assert.equal(task.state,'queued');
  assert.equal((await newTask(f,'Example',request_id)).id,task.id);
  rejected(await f.call('submit_task',{brief:'Changed',request_id}));
  rejected(await f.call('get_task',{id:task.id},bob));
  rejected(await f.call('claim_task',executor(task.id),bob));
  assert.deepEqual(data(await f.call('list_tasks',{},bob)).items,[]);
  rejected(await f.call('finish_task',{...executor(task.id),state:'done',summary:'fake'}));
});
test('race to accept and finish, safe retries',async()=>{
  const f=fixture(),{id}=await newTask(f);
  const runs=[executor(id),executor(id)];
  const calls=await Promise.all(runs.map(args=>f.call('claim_task',args)));
  const winners=calls.filter(r=>!r.value.result.isError);
  assert.equal(winners.length,1);
  const receipt=data(winners[0]).task;
  assert.equal(receipt.state,'accepted');
  const winner=runs.find(x=>x.run===receipt.run);
  assert.equal(data(await f.call('claim_task',winner)).reused,true);
  rejected(await f.call('finish_task',{...executor(id),state:'done',summary:'wrong run'}));
  const outcomes=['done','blocked'].map(state=>({...winner,state,summary:'Tested'}));
  const finished=await Promise.all(outcomes.map(args=>f.call('finish_task',args)));
  assert.equal(finished.filter(r=>!r.value.result.isError).length,1);
  const task=data(await f.call('get_task',{id})).task;
  assert.equal(data(await f.call('finish_task',outcomes.find(x=>x.state===task.state))).reused,true);
  assert.equal(task.source_verified,false);
  assert.equal(f.store.records.size,2);
});
test('legacy DB1 records render with escaped text and a linked outcome',async()=>{
  const f=fixture();
  const {id}=data(await f.call('ask_dot',{question:'[DB1 TASK] <b>Legacy</b>'})).question;
  const {id:slot}=data(await f.call('ask_dot',{question:'[DB1 RESULT] '+id,request_id:id})).question;
  const {run,source}=executor(id);
  data(await f.call('answer_question',{id,source,answer:JSON.stringify({db:1,state:'accepted',run,result:slot})}));
  const r=data(await f.call('finish_task',{id,source,run,state:'blocked',summary:'<script>blocked</script>'}));
  assert.equal(r.task.state,'blocked');
  const html=await (await f.request('/',{},alice)).text();
  assert.ok(html.includes('Заблокировано')&&html.includes('&lt;script&gt;blocked'));
  assert.ok(!html.includes('<b>Legacy')&&!html.includes('[DB1 RESULT]'));
});
test('task pagination skips questions and result slots, including empty pages',async()=>{
  const f=fixture(),expected=[];
  for(let i=0;i<15;i++)await f.call('ask_dot',{question:'Legacy '+i});
  for(let i=0;i<4;i++)expected.push((await newTask(f)).id);
  data(await f.call('claim_task',executor(expected.shift())));
  const actual=[];
  let cursor;
  do{
    const page=data(await f.call('list_tasks',{state:'queued',limit:1,...(cursor?{cursor}:{})}));
    actual.push(...page.items.map(t=>t.id));
    cursor=page.next_cursor;
  }while(cursor);
  assert.deepEqual(actual.sort(),expected.sort());
});
test('broken receipt cannot be used to finalize another question',async()=>{
  const f=fixture(),{id}=await newTask(f), {source,run}=executor(id);
  const {id:other}=data(await f.call('ask_dot',{question:'Other content'})).question;
  data(await f.call('answer_question',{id,source,answer:JSON.stringify({db:1,state:'accepted',run,result:other})}));
  rejected(await f.call('finish_task',{id,source,run,state:'done',summary:'no'}));
  assert.equal(data(await f.call('get_question',{id:other})).question.status,'pending');
  assert.equal(data(await f.call('list_tasks')).items[0].state,'invalid');
});
