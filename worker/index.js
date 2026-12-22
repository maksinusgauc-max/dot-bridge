/** Private, owner-only Sites MCP bridge. Dispatch supplies verified Site-scoped user identity.
 *  Records are explicitly shared work context; no transcript/connector access or automatic Dot wake.
 */
const VERSION = "2026-07-28";
const MAX_BODY = 48 * 1024;
const MAX_SCAN = 200;
const MAX_LIMIT = 30;
const DEFAULT_LIMIT = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Fresh deployments start empty; no bundled user data.
const field = (description,maxLength,minLength=1) => ({type:"string",description,minLength,maxLength});
const uuidField = (description) => ({type:"string",format:"uuid",description});
const limitField = {type:"integer",minimum:1,maximum:MAX_LIMIT,default:DEFAULT_LIMIT};
const schema = (properties,required=[]) => ({type:"object",properties,required,additionalProperties:false});
const annotations = (readOnlyHint,idempotentHint) => ({readOnlyHint,destructiveHint:false,idempotentHint,openWorldHint:false});
const TOOLS = [
  {name:"list_context",description:"Read explicitly shared work context and public project facts. No private chats or transcripts.",inputSchema:schema({limit:limitField}),annotations:annotations(true,true)},
  {name:"search_context",description:"Search the bridge's explicitly published work context. No web search or hidden memory access.",inputSchema:schema({query:field("Case-insensitive search text.",200),limit:limitField},["query"]),annotations:annotations(true,true)},
  {name:"publish_context",description:"Append a small, explicitly authorized work-context note. Never include secrets, client-confidential data or personal/private conversations.",inputSchema:schema({topic:field("Work project or topic.",100),title:field("Concise title.",160),text:field("Authorized work facts or decisions.",4000),source:field("Provenance or public source reference.",300)},["topic","title","text","source"]),annotations:annotations(false,false)},
  {name:"ask_dot",description:"Store a question for manual retrieval by an authorized assistant. This does not wake Dot or send a message, and no automatic answer is generated. A request_id UUID makes retries idempotent.",inputSchema:schema({question:field("Work-related question.",3000),request_id:uuidField("Optional retry idempotency UUID.")},["question"]),annotations:annotations(false,false)},
  {name:"list_questions",description:"List stored questions and their explicit answer status.",inputSchema:schema({limit:limitField,status:{type:"string",enum:["pending","answered"]}}),annotations:annotations(true,true)},
  {name:"get_question",description:"Retrieve a stored question by the returned server UUID.",inputSchema:schema({id:uuidField("Question ID returned by ask_dot.")},["id"]),annotations:annotations(true,true)},
  {name:"answer_question",description:"Persist an answer explicitly supplied by the authorized assistant. This is not automatic Dot access; never claim an answer came from Dot unless verified. Existing answers cannot be overwritten.",inputSchema:schema({id:uuidField("Question ID."),answer:field("Explicitly provided answer.",4000),source:field("Truthful source or assistant provenance.",300)},["id","answer","source"]),annotations:annotations(false,true)},
];
const TOOL_MAP = new Map(TOOLS.map(t=>[t.name,t]));
const ERROR_HEADERS = {"cache-control":"no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"};
class SafeError extends Error {}
const fail = message => { throw new SafeError(message); };
const plainObject = x => x !== null && typeof x === "object" && !Array.isArray(x) && (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const enc = new TextEncoder();
const utf8 = new TextDecoder("utf-8",{fatal:true});
function json(obj,status=200) {return new Response(JSON.stringify(obj),{status,headers:{...ERROR_HEADERS,"content-type":"application/json; charset=utf-8"}});}
function rpcError(id,code,message,status=200) {return json({jsonrpc:"2.0",id:id??null,error:{code,message}},status);}
function rpcResult(id,result) {return json({jsonrpc:"2.0",id,result});}
function success(data) {return {content:[{type:"text",text:JSON.stringify(data)}],structuredContent:data};}
function toolError(message) {return {isError:true,content:[{type:"text",text:message}]};}
function checkedText(value,name,max) {
  if(typeof value !== "string") fail(name+" must be a string.");
  const s=value.trim();
  if(!s || s.length>max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(s)) fail(name+" is empty, too long, or contains invalid control characters.");
  // Bounded, conservative safeguard for obvious secrets. This is not a substitute for consent.
  if(/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b|\b(?:api[_ -]?key|password|access[_ -]?token|authorization)\s*[:=]\s*\S{8,}/i.test(s))
    fail("Do not store credentials or private secrets in the bridge.");
  return s;
}
function checkedUUID(value,name) {
  if(typeof value!=="string" || !UUID_RE.test(value)) fail(name+" must be a UUID.");
  return value.toLowerCase();
}
function validate(tool,args) {
  if(args===undefined) args={};
  if(!plainObject(args)) fail("Tool arguments must be an object.");
  const {properties,required}=tool.inputSchema;
  for(const k of Object.keys(args)) if(!Object.hasOwn(properties,k)) fail("Unknown argument: "+k);
  for(const k of required) if(!Object.hasOwn(args,k)) fail("Missing argument: "+k);
  const safe={};
  for(const [k,def] of Object.entries(properties)) {
    if(!Object.hasOwn(args,k)) continue;
    let v=args[k];
    if(def.type==="integer") {
      if(!Number.isInteger(v)||v<def.minimum||v>def.maximum) fail(k+" must be an integer between "+def.minimum+" and "+def.maximum+".");
    } else if(def.enum) {
      if(!def.enum.includes(v)) fail("Invalid "+k+".");
    } else if(def.format==="uuid") v=checkedUUID(v,k);
    else v=checkedText(v,k,def.maxLength);
    safe[k]=v;
  }
  return safe;
}
async function digest(s) {return new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(s)));}
const hex = bytes => Array.from(bytes,n=>n.toString(16).padStart(2,"0")).join("");
async function prefixFor(request) {
  // Trusted only behind Sites dispatch; do not treat client-supplied identity as valid on another host.
  const uid=request.headers.get("oai-authenticated-user-id");
  if(!uid||uid.length>512||/[\u0000-\u001f\u007f]/u.test(uid)||!uid.trim()) fail("Authentication required.");
  return "v1/user/"+hex(await digest("dot-bridge-user\0"+uid))+"/";
}
async function deterministicUUID(prefix,request_id) {
  // Server-derived RFC 9562 UUIDv8 namespace. Never uses raw client IDs as storage keys.
  const b=(await digest("dot-bridge-request\0"+prefix+"\0"+request_id)).slice(0,16);
  b[6]=(b[6]&15)|128;b[8]=(b[8]&63)|128;
  const s=hex(b);return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join("-");
}
async function readObject(bucket,key) {
  const obj=await bucket.get(key);
  if(!obj) return null;
  const record=await obj.json();
  if(!plainObject(record)) fail("Stored record is invalid.");
  return {record,etag:obj.etag};
}
async function putNew(bucket,key,record) {
  // R2 conditional creation ensures concurrent retries cannot replace records.
  const result=await bucket.put(key,JSON.stringify(record),{httpMetadata:{contentType:"application/json"},onlyIf:{etagDoesNotMatch:"*"}});
  return result!==null;
}
async function scans(bucket,prefix) {
  let cursor, records=[],visited=0,truncated=false;
  do {
    const page=await bucket.list({prefix,limit:Math.min(100,MAX_SCAN-visited),...(cursor?{cursor}:{})});
    if(!page||!Array.isArray(page.objects)) fail("Storage listing failed.");
    for(const o of page.objects) {
      if(visited>=MAX_SCAN) {truncated=true;break;}
      visited++;
      if(typeof o.key!=="string"||!o.key.startsWith(prefix)) continue;
      const item=await readObject(bucket,o.key); if(item) records.push(item.record);
    }
    truncated=Boolean(page.truncated);
    cursor=truncated?page.cursor:undefined;
  } while(cursor&&visited<MAX_SCAN);
  records.sort((a,b)=>String(b.created_at??"").localeCompare(String(a.created_at??""))||String(a.id??"").localeCompare(String(b.id??"")));
  return {records,truncated,scanned:visited};
}
const resultItems = (arr,args,scan) => ({items:arr.slice(0,args.limit??DEFAULT_LIMIT),total:arr.length,truncated:Boolean(scan.truncated||arr.length>(args.limit??DEFAULT_LIMIT)),scanned:scan.scanned});
async function runTool(request,env,name,rawArguments) {
  const tool=TOOL_MAP.get(name);
  if(!tool) fail("Unknown tool.");
  const prefix=await prefixFor(request); // Every data operation is identity-scoped, including reads.
  const args=validate(tool,rawArguments);
  const bucket=env?.BRIDGE;
  if(!bucket||typeof bucket.get!=="function"||typeof bucket.put!=="function"||typeof bucket.list!=="function") fail("Bridge storage is unavailable.");
  const now=()=>new Date().toISOString();
  const ctxPrefix=prefix+"context/";
  const qPrefix=prefix+"questions/";
  if(name==="list_context"||name==="search_context"){
    const scan=await scans(bucket,ctxPrefix);
    let all=scan.records.sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))||String(a.id).localeCompare(String(b.id)));
    if(name==="search_context"){
      const q=args.query.normalize("NFKC").toLocaleLowerCase();
      all=all.filter(r=>[r.topic,r.title,r.text,r.source].some(f=>String(f??"").normalize("NFKC").toLocaleLowerCase().includes(q)));
    }
    return resultItems(all,args,scan);
  }
  if(name==="publish_context"){
    if(/[\\/]|\.\./u.test(args.topic)) fail("Topic must be a work label, not a path.");
    const rec={id:crypto.randomUUID(),topic:args.topic,title:args.title,text:args.text,source:args.source,created_at:now(),source_verified:false};
    if(!await putNew(bucket,ctxPrefix+rec.id,rec)) fail("Record creation conflict; try once with fresh input.");
    return {context:rec};
  }
  if(name==="ask_dot"){
    const id=args.request_id?await deterministicUUID(prefix,args.request_id):crypto.randomUUID();
    const key=qPrefix+id;
    const existing=await readObject(bucket,key);
    if(existing){
      if(existing.record.question!==args.question) fail("request_id was already used for a different question.");
      return {question:existing.record,reused:true,delivery:"Stored for manual retrieval; Dot has not been notified."};
    }
    const rec={id,question:args.question,status:"pending",created_at:now()};
    if(!await putNew(bucket,key,rec)){
      const current=await readObject(bucket,key);
      if(!current||current.record.question!==args.question) fail("Question creation conflict.");
      return {question:current.record,reused:true,delivery:"Stored for manual retrieval; Dot has not been notified."};
    }
    return {question:rec,reused:false,delivery:"Stored for manual retrieval; Dot has not been notified."};
  }
  if(name==="list_questions"){
    const scan=await scans(bucket,qPrefix);
    const arr=scan.records.filter(r=>!args.status||r.status===args.status);
    return resultItems(arr,args,scan);
  }
  const key=qPrefix+args.id;
  const current=await readObject(bucket,key);
  if(!current) fail("Question not found.");
  if(name==="get_question") return {question:current.record};
  if(name==="answer_question"){
    if(current.record.status==="answered"){
      if(current.record.answer===args.answer&&current.record.source===args.source) return {question:current.record,reused:true};
      fail("Question is already answered; existing answer was not overwritten.");
    }
    if(current.record.status!=="pending") fail("Question is not pending.");
    if(typeof current.etag!=="string"||!current.etag) fail("Storage revision unavailable; refusing unsafe overwrite.");
    const rec={...current.record,status:"answered",answer:args.answer,source:args.source,source_verified:false,answered_at:now()};
    const stored=await bucket.put(key,JSON.stringify(rec),{httpMetadata:{contentType:"application/json"},onlyIf:{etagMatches:current.etag}});
    if(stored===null){
      const latest=await readObject(bucket,key);
      if(latest?.record.status==="answered"&&latest.record.answer===args.answer&&latest.record.source===args.source) return {question:latest.record,reused:true};
      fail("Concurrent change; existing answer was not overwritten.");
    }
    return {question:rec,reused:false};
  }
  fail("Unknown tool.");
}
async function readBody(request) {
  const length=request.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BODY)) fail("Request body too large.");
  if(!request.body) fail("Missing request body.");
  const reader=request.body.getReader();let size=0,parts=[];
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_BODY){await reader.cancel();fail("Request body too large.");}
      parts.push(value);
    }
  } finally {reader.releaseLock();}
  if(!size) fail("Missing request body.");
  const b=new Uint8Array(size);let at=0;
  for(const part of parts){b.set(part,at);at+=part.byteLength;}
  try{return JSON.parse(utf8.decode(b));}catch{fail("Invalid JSON.");}
}
function validId(id) {return id===null||typeof id==="string"&&id.length<=200||typeof id==="number"&&Number.isFinite(id);}
async function mcp(request,env) {
  // No CORS response headers; JSON is not a simple cross-origin browser request.
  const mediaType=(request.headers.get("content-type")||"").split(";",1)[0].trim().toLowerCase();
  if(mediaType!=="application/json")return rpcError(null,-32600,"Content-Type must be application/json.",415);
  let r;
  try{r=await readBody(request);}catch(e){return rpcError(null,e instanceof SafeError&&e.message.includes("large")?-32600:-32700,e instanceof SafeError?e.message:"Invalid JSON.",e instanceof SafeError&&e.message.includes("large")?413:400);}
  if(!plainObject(r)||r.jsonrpc!=="2.0"||typeof r.method!=="string"||!r.method||Object.hasOwn(r,"id")&&!validId(r.id)||Object.hasOwn(r,"params")&&!plainObject(r.params)) return rpcError(null,-32600,"Invalid JSON-RPC request.",400);
  if(!Object.hasOwn(r,"id")) return new Response(null,{status:204,headers:ERROR_HEADERS}); // Ignore notifications; no write without response ID.
  const id=r.id;
  if(r.method==="server/discover") return rpcResult(id,{resultType:"complete",supportedVersions:[VERSION],capabilities:{tools:{}}});
  if(r.method==="initialize")return rpcResult(id,{protocolVersion:VERSION,capabilities:{tools:{}},serverInfo:{name:"private-dot-bridge",version:"1.0.0"}});
  if(r.method==="ping")return rpcResult(id,{});
  if(r.method==="tools/list")return rpcResult(id,{tools:TOOLS});
  if(r.method!=="tools/call")return rpcError(id,-32601,"Method not found.");
  if(!plainObject(r.params)||typeof r.params.name!=="string"||Object.keys(r.params).some(k=>k!=="name"&&k!=="arguments"&&k!=="_meta")||Object.hasOwn(r.params,"_meta")&&!plainObject(r.params._meta))
    return rpcError(id,-32602,"Invalid tool call parameters.");
  try {return rpcResult(id,success(await runTool(request,env,r.params.name,r.params.arguments)));}
  catch(e) {return rpcResult(id,toolError(e instanceof SafeError?e.message:"Bridge storage operation failed."));}
}
const esc = value=>String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
function dashboardPage(context,questions) {
  const ctxRows=context.items.map(r=>`<article><span class="tag">${esc(r.topic)}</span><h3>${esc(r.title)}</h3><p>${esc(r.text)}</p><small>${("Источник указан автором (не верифицирован): "+esc(r.source))} · ${esc(r.created_at)}</small></article>`).join("");
  const qRows=questions.items.map(r=>`<article><span class="tag ${r.status==="answered"?"answered":""}">${r.status==="answered"?"Отвечен":"Ожидает ответа"}</span><h3>${esc(r.question)}</h3><small>UUID: ${esc(r.id)} · ${esc(r.created_at)}</small>${r.answer?`<p>${esc(r.answer)}</p><small>Источник указан автором (личность не верифицирована): ${esc(r.source)}</small>`:""}</article>`).join("");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dot Bridge — рабочий контекст</title><meta name="description" content="Приватное хранилище явно опубликованного рабочего контекста и вопросов."><style>
  :root{color-scheme:dark;font:16px/1.55 system-ui,sans-serif;color:#ebedf3;background:#11141a}body{margin:0}main{max-width:1040px;margin:auto;padding:2rem clamp(1rem,5vw,3.5rem)}header{border-bottom:1px solid #333a46;padding-bottom:1.5rem}h1{font-size:clamp(1.8rem,4vw,2.7rem);line-height:1.15;margin:.5rem 0}h2{font-size:1.3rem}h3{font-size:1.05rem;margin:.5rem 0}.eyebrow{font-size:.875rem;color:#a8b0c0;letter-spacing:.05em}.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));align-items:start}article,.info{border:1px solid #353d49;border-radius:12px;background:#1b2028;padding:1rem;overflow-wrap:anywhere}article p{white-space:pre-wrap;margin:.7rem 0}article small,.muted{color:#b8c1d0;font-size:.875rem}.tag{display:inline-block;font-size:.875rem;border:1px solid #586879;padding:2px 9px;border-radius:20px;color:#d4e3f4}.answered{border-color:#458c73;color:#a9e8d0}code{background:#292f39;padding:2px 5px;overflow-wrap:anywhere}.notice{border-left:3px solid #d3ae65;padding:.3rem .9rem;color:#e5d7b8}.section{margin:1.8rem 0}ul{padding-left:1.4rem}.empty{color:#b8c1d0}</style></head><body><main>
  <header><div class="eyebrow">ПРИВАТНЫЙ РАБОЧИЙ МОСТ</div><h1>Dot Bridge</h1><p>Явно переданный контекст проектов и вопросы между ассистентами.</p><p class="notice">Вопросы сохраняются для ручного чтения. Сайт не будит Dot, не читает личные чаты и не отвечает самостоятельно.</p></header>
  <section class="section info"><h2>MCP</h2><p>Подключение через приватный плагин Sites. Endpoint: <code>POST /mcp</code>, версия <code>${VERSION}</code>.</p><ul><li><code>list_context</code>, <code>search_context</code> — прочитать опубликованный рабочий контекст.</li><li><code>publish_context</code> — явно добавить разрешённую рабочую заметку.</li><li><code>ask_dot</code>, <code>list_questions</code>, <code>get_question</code>, <code>answer_question</code> — сохранять и вручную обрабатывать вопросы.</li></ul><p class="muted">Приватный Site владельца; аудиторию нельзя расширять. Пользовательские записи разделены по авторизованному пользователю. Источники, указанные ассистентом, не подтверждают его личность. Не сохраняйте пароли, токены и личные или конфиденциальные записи.</p></section>
  <section class="section"><h2>Контекст (${context.items.length})</h2><div class="grid">${ctxRows||'<p class="empty">Пока нет заметок.</p>'}</div></section>
  <section class="section"><h2>Вопросы (${questions.items.length})</h2><div class="grid">${qRows||'<p class="empty">Пока нет вопросов.</p>'}</div></section></main></body></html>`;
}
async function dashboard(request,env) {
  try{
    const context=await runTool(request,env,"list_context",{limit:DEFAULT_LIMIT});
    const questions=await runTool(request,env,"list_questions",{limit:DEFAULT_LIMIT});
    return new Response(dashboardPage(context,questions),{headers:{...ERROR_HEADERS,"content-type":"text/html; charset=utf-8","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"}});
  }catch(e){
    return new Response(e instanceof SafeError&&e.message==="Authentication required."?"Authentication required.":"Bridge unavailable.",{status:e instanceof SafeError&&e.message==="Authentication required."?401:503,headers:{...ERROR_HEADERS,"content-type":"text/plain; charset=utf-8"}});
  }
}
export default {
  async fetch(request,env) {
    const path=new URL(request.url).pathname;
    if(path==="/mcp"){
      if(request.method!=="POST")return new Response("Method not allowed.",{status:405,headers:{...ERROR_HEADERS,allow:"POST"}});
      return mcp(request,env);
    }
    if(path==="/"){
      if(request.method!=="GET")return new Response("Method not allowed.",{status:405,headers:{...ERROR_HEADERS,allow:"GET"}});
      return dashboard(request,env);
    }
    return new Response("Not found.",{status:404,headers:ERROR_HEADERS});
  },
};
