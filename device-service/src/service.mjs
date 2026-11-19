const enc=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const digest=async text=>hex(await crypto.subtle.digest('SHA-256',enc.encode(text)));
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
async function boundedBody(request,max){const reader=request.body?.getReader();if(!reader)throw Error('Missing request');let size=0,out='';const decoder=new TextDecoder();try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('Request too large');}out+=decoder.decode(value,{stream:true});}return out+decoder.decode();}finally{reader.releaseLock();}}
async function quota(db,key,amount,limit){if(amount>limit)return false;const r=await db.prepare('INSERT INTO quotas (key, used) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET used = used + ? WHERE used + ? <= ? RETURNING used').bind(key,amount,amount,amount,limit).first();return !!r;}
async function relay(request,env,path,body,fetchImpl){if(!env.PRIVATE_SERVICE_ORIGIN||!env.SITE_SERVICE_TOKEN||!env.RELAY_SECRET)return reply({error:'Utopia is not ready yet.'},503);try{const r=await fetchImpl(env.PRIVATE_SERVICE_ORIGIN+path,{method:request.method,headers:{'OAI-Sites-Authorization':'Bearer '+env.SITE_SERVICE_TOKEN,'X-Utopia-Relay':env.RELAY_SECRET,...(body?{'content-type':'application/json'}:{})},...(body?{body}:{}),redirect:'manual',signal:AbortSignal.any([request.signal,AbortSignal.timeout(65000)])});if(r.status>=300&&r.status<400)return reply({error:'Utopia’s service connection needs repair.'},503);const type=r.headers.get('content-type')||'';if(!type.includes('application/'))return reply({error:'Utopia’s service connection needs repair.'},503);return new Response(r.body,{status:r.status,headers:{'content-type':type,'cache-control':'no-store',...(r.headers.has('content-disposition')?{'content-disposition':r.headers.get('content-disposition')}:{})}});}catch{return reply({error:'Utopia is temporarily unavailable.'},503);}}
export async function handle(request,env,{fetchImpl=fetch}={}){
 const url=new URL(request.url),route=url.pathname,day=new Date().toISOString().slice(0,10);
 if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return reply({error:'Origin not allowed.'},403);
 const resources=['/updates/latest.json','/downloads/Utopia-Setup.exe','/downloads/UOS-Chrome-Extension.zip'];
 if(resources.includes(route)&&['GET','HEAD'].includes(request.method))return relay(request,env,route,null,fetchImpl);
 if(route==='/'&&request.method==='GET')return reply({service:'Utopia',message:'Use the Utopia desktop app. Device access starts only after you agree.'});
 if(!env.DB||!env.RELAY_SECRET||!env.SITE_SERVICE_TOKEN)return reply({error:'Utopia is not ready yet. Please try later.'},503);
 if(route==='/api/device/register'&&request.method==='POST'){
  let body;try{body=JSON.parse(await boundedBody(request,1000));}catch{return reply({error:'Invalid registration.'},400);}
  if(body.consent!==true||body.consentVersion!==1)return reply({error:'Please agree before connecting this computer.'},400);
  const token=hex(crypto.getRandomValues(new Uint8Array(32))),id=await digest(token);await env.DB.prepare('INSERT INTO devices (id, created_at, revoked) VALUES (?, ?, 0)').bind(id,new Date().toISOString()).run();return reply({token,consentVersion:1});
 }
 const token=request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];if(!token)return reply({error:'Connect this computer to get started.'},401);
 const id=await digest(token),device=await env.DB.prepare('SELECT id FROM devices WHERE id = ? AND revoked = 0').bind(id).first();if(!device)return reply({error:'This computer is disconnected. Connect it again.'},401);
 if(route==='/api/device/revoke'&&request.method==='POST'){await env.DB.prepare('UPDATE devices SET revoked = 1 WHERE id = ?').bind(id).run();return reply({ok:true});}
 if(route==='/api/desktop/status'&&request.method==='GET')return relay(request,env,route,null,fetchImpl);
 if(!['/api/desktop/messages','/api/desktop/search','/api/desktop/voice','/api/desktop/transcribe'].includes(route)||request.method!=='POST')return reply({error:'Not found.'},404);
 let body;try{body=await boundedBody(request,180000);JSON.parse(body);}catch{return reply({error:'Invalid or oversized request.'},400);}
 const search=route.endsWith('/search'),voice=route.endsWith('/voice'),transcribe=route.endsWith('/transcribe'),type=search?'search':(voice||transcribe)?'voice':'model';
 if(!await quota(env.DB,day+'|'+type+'|'+id,1,search?8:voice?30:60)||!await quota(env.DB,day+'|'+type+'|global',1,search?20:voice?300:150))return reply({error:'Today’s work limit is reached. Please try again tomorrow.'},429);
 if(!search&&!voice&&!transcribe){const parsed=JSON.parse(body);if(!Number.isInteger(parsed.max_tokens)||parsed.max_tokens<1||parsed.max_tokens>6000)return reply({error:'Invalid response size.'},400);const units=enc.encode(body).length+parsed.max_tokens*6;if(!await quota(env.DB,day+'|units|'+id,units,2000000)||!await quota(env.DB,day+'|units|global',units,4000000))return reply({error:'Today’s work limit is reached. Please try again tomorrow.'},429);}
 return relay(request,env,route,body,fetchImpl);
}
export default {async fetch(request,env){try{return await handle(request,env);}catch{return reply({error:'Utopia is temporarily unavailable.'},503);}}};
