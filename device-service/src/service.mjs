const enc=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const digest=async text=>hex(await crypto.subtle.digest('SHA-256',enc.encode(text)));
const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
const safeText=(value,max=180)=>typeof value==='string'&&value.trim().length>0&&value.trim().length<=max?value.trim():null;
const randomHex=(size=32)=>hex(crypto.getRandomValues(new Uint8Array(size)));
function publicHttpsURL(value){try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.port||u.href.length>2048)return null;const h=u.hostname.toLowerCase();if(h==='localhost'||h.endsWith('.localhost')||h.endsWith('.local')||/^\d+(?:\.\d+){3}$/.test(h)||h.includes(':'))return null;return u.href;}catch{return null;}}
async function webhookKey(secret){const material=await crypto.subtle.importKey('raw',enc.encode(secret),'HKDF',false,['deriveKey']);return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:enc.encode('Utopia Context.dev webhook storage v1'),info:enc.encode('context-webhook-secret')},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);}
async function encryptWebhookSecret(secret,relaySecret){const iv=crypto.getRandomValues(new Uint8Array(12)),key=await webhookKey(relaySecret),data=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,enc.encode(secret));return hex(iv)+'.'+hex(data);}
async function decryptWebhookSecret(value,relaySecret){const [ivHex,dataHex]=String(value).split('.'),fromHex=s=>Uint8Array.from(s.match(/.{2}/g)||[],x=>parseInt(x,16));const key=await webhookKey(relaySecret),plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:fromHex(ivHex)},key,fromHex(dataHex));return new TextDecoder().decode(plain);}
async function contextFetch(env,path,{method='GET',body,fetchImpl=fetch}={}){if(!env.CONTEXT_DEV_API_KEY)return null;const response=await fetchImpl('https://api.context.dev/v1'+path,{method,headers:{authorization:'Bearer '+env.CONTEXT_DEV_API_KEY,accept:'application/json',...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'manual',signal:AbortSignal.timeout(20000)});if(response.status>=300&&response.status<400)throw Error('Context.dev redirect denied');return response;}
async function boundedBody(request,max){const reader=request.body?.getReader();if(!reader)throw Error('Missing request');let size=0,out='';const decoder=new TextDecoder();try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('Request too large');}out+=decoder.decode(value,{stream:true});}return out+decoder.decode();}finally{reader.releaseLock();}}
async function quota(db,key,amount,limit){if(amount>limit)return false;const r=await db.prepare('INSERT INTO quotas (key, used) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET used = used + ? WHERE used + ? <= ? RETURNING used').bind(key,amount,amount,amount,limit).first();return !!r;}
export async function handle(request,env,{fetchImpl=fetch}={}){
 const url=new URL(request.url),route=url.pathname,day=new Date().toISOString().slice(0,10);
 if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return reply({error:'Origin not allowed.'},403);
 const resources=['/updates/latest.json','/downloads/Utopia-Setup.exe','/downloads/UOS-Chrome-Extension.zip'];
 if(resources.includes(route)&&['GET','HEAD'].includes(request.method))return relay(request,env,route,null,fetchImpl);
 if(route==='/'&&request.method==='GET')return reply({service:'Utopia',message:'Use the Utopia desktop app. Device access starts only after you agree.'});
 if(!env.DB||!env.RELAY_SECRET||!env.SITE_SERVICE_TOKEN)return reply({error:'Utopia is not ready yet. Please try later.'},503);
 if(route.startsWith('/api/context/webhook/'))return contextWebhook(request,env,route.slice('/api/context/webhook/'.length));
 if(route==='/api/device/register'&&request.method==='POST'){
  let body;try{body=JSON.parse(await boundedBody(request,1000));}catch{return reply({error:'Invalid registration.'},400);}if(body.consent!==true||body.consentVersion!==1)return reply({error:'Please agree before connecting this computer.'},400);
  const token=hex(crypto.getRandomValues(new Uint8Array(32))),id=await digest(token);await env.DB.prepare('INSERT INTO devices (id, created_at, revoked) VALUES (?, ?, 0)').bind(id,new Date().toISOString()).run();
  return reply({token,consentVersion:1});
 }
 const token=request.headers.get('authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];if(!token)return reply({error:'Connect this computer to get started.'},401);
 const id=await digest(token),device=await env.DB.prepare('SELECT id FROM devices WHERE id = ? AND revoked = 0').bind(id).first();if(!device)return reply({error:'This computer is disconnected. Connect it again.'},401);
 if(route==='/api/device/revoke'&&request.method==='POST'){await env.DB.prepare('UPDATE devices SET revoked = 1 WHERE id = ?').bind(id).run();return reply({ok:true});}
 if(route==='/api/context/monitors'&&request.method==='POST')return createContextMonitor(request,env,id,fetchImpl,url.origin);
 if(route==='/api/context/monitors'&&request.method==='GET')return listContextMonitors(env,id);
 if(route==='/api/context/events'&&request.method==='GET')return listContextEvents(env,id);
 if(route==='/api/context/events/ack'&&request.method==='POST')return ackContextEvents(request,env,id);
 const monitorMatch=route.match(/^\/api\/context\/monitors\/([A-Za-z0-9_-]{1,200})$/);
 if(monitorMatch&&request.method==='DELETE')return deleteContextMonitor(env,id,monitorMatch[1],fetchImpl);
 if(route==='/api/desktop/status'&&request.method==='GET')return relay(request,env,route,null,fetchImpl);
 if(!['/api/desktop/messages','/api/desktop/search','/api/desktop/voice'].includes(route)||request.method!=='POST')return reply({error:'Not found.'},404);
 let body;try{body=await boundedBody(request,180000);JSON.parse(body);}catch{return reply({error:'Invalid or oversized request.'},400);}
 const search=route.endsWith('/search'),voice=route.endsWith('/voice'),type=search?'search':voice?'voice':'model';
 if(!await quota(env.DB,day+'|'+type+'|'+id,1,search?8:voice?30:60)||!await quota(env.DB,day+'|'+type+'|global',1,search?20:voice?300:150))return reply({error:'Today’s work limit is reached. Please try again tomorrow.'},429);
 if(!search){const parsed=JSON.parse(body);if(!Number.isInteger(parsed.max_tokens)||parsed.max_tokens<1||parsed.max_tokens>6000)return reply({error:'Invalid response size.'},400);const units=enc.encode(body).length+parsed.max_tokens*6;if(!await quota(env.DB,day+'|units|'+id,units,2000000)||!await quota(env.DB,day+'|units|global',units,4000000))return reply({error:'Today’s work limit is reached. Please try again tomorrow.'},429);}
 return relay(request,env,route,body,fetchImpl);
}
async function createContextMonitor(request,env,deviceId,fetchImpl,origin){
 if(!env.CONTEXT_DEV_API_KEY)return reply({error:'Change monitoring is not configured yet.'},503);
 let input;try{input=JSON.parse(await boundedBody(request,5000));}catch{return reply({error:'Invalid monitor request.'},400);}
 const target=publicHttpsURL(input.url);const name=safeText(input.name,120)||(target?new URL(target).hostname:'');const detection=input.changeDetection==='exact'?'exact':'semantic';const frequency=Number.isInteger(input.frequency)?input.frequency:6,unit=input.unit==='days'?'days':'hours';
 if(!target||!unit||frequency<1||frequency>(unit==='hours'?24:30))return reply({error:'Choose a public HTTPS page and a supported check interval.'},400);
 const count=await env.DB.prepare('SELECT COUNT(*) AS count FROM context_monitors WHERE device_id = ? AND monitor_id NOT LIKE \'pending-%\'').bind(deviceId).first(),globalCount=await env.DB.prepare("SELECT COUNT(*) AS count FROM context_monitors WHERE monitor_id NOT LIKE 'pending-%'").first();if((count?.count||0)>=20||(globalCount?.count||0)>=100)return reply({error:'The active change alert limit has been reached.'},429);
 const day=new Date().toISOString().slice(0,10);if(!await quota(env.DB,day+'|context-monitor|'+deviceId,1,5)||!await quota(env.DB,day+'|context-monitor|global',1,100))return reply({error:'Today’s change alert setup limit has been reached. Try again tomorrow.'},429);
 const receiver=randomHex(24),receiverHash=await digest(receiver),pendingId='pending-'+randomHex(16);
 await env.DB.prepare('INSERT INTO context_monitors (monitor_id,device_id,receiver_hash,webhook_secret,name,url,created_at) VALUES (?,?,?,?,?,?,?)').bind(pendingId,deviceId,receiverHash,'',name,target,new Date().toISOString()).run();
 let upstream;try{upstream=await contextFetch(env,'/monitors',{method:'POST',body:{mode:'web',name,target:{type:'page',url:target},change_detection:{type:detection},schedule:{type:'interval',frequency,unit},webhook:{url:origin+'/api/context/webhook/'+receiver,events:['change.detected'],retry:{}}},fetchImpl});}catch{await env.DB.prepare('DELETE FROM context_monitors WHERE monitor_id = ?').bind(pendingId).run();return reply({error:'Context.dev could not create this monitor. Try again later.'},502);}
 if(!upstream){await env.DB.prepare('DELETE FROM context_monitors WHERE monitor_id = ?').bind(pendingId).run();return reply({error:'Change monitoring is not configured yet.'},503);}
 if(!upstream.ok){await env.DB.prepare('DELETE FROM context_monitors WHERE monitor_id = ?').bind(pendingId).run();return reply({error:'Context.dev could not create this monitor. Check the service configuration and try again.'},502);}
 let created;try{created=await upstream.json();}catch{await env.DB.prepare('DELETE FROM context_monitors WHERE monitor_id = ?').bind(pendingId).run();return reply({error:'Context.dev returned an invalid monitor response.'},502);}const monitor=created.monitor||created.data||created,id=monitor.id||monitor.monitor_id,webhookSecret=monitor.webhook?.secret;if(typeof id!=='string'||id.length>200||typeof webhookSecret!=='string'||webhookSecret.length>500){await env.DB.prepare('DELETE FROM context_monitors WHERE monitor_id = ?').bind(pendingId).run();return reply({error:'Context.dev did not return a usable change alert configuration.'},502);}
 try{
  const encrypted=await encryptWebhookSecret(webhookSecret,env.RELAY_SECRET);
  await env.DB.prepare('UPDATE context_monitors SET monitor_id = ?, webhook_secret = ? WHERE monitor_id = ? AND device_id = ?').bind(id,encrypted,pendingId,deviceId).run();
  return reply({id,name,url:target,changeDetection:detection,frequency,unit,createdAt:new Date().toISOString()});
 }catch{
  await env.DB.prepare('DELETE FROM context_monitors WHERE receiver_hash = ? AND device_id = ?').bind(receiverHash,deviceId).run().catch(()=>{});
  try{await contextFetch(env,'/monitors/'+encodeURIComponent(id),{method:'DELETE',fetchImpl});}catch{}
  return reply({error:'The monitor could not be safely connected for change alerts.'},502);
 }
}
async function listContextMonitors(env,deviceId){const rows=await env.DB.prepare('SELECT monitor_id AS id,name,url,created_at AS createdAt FROM context_monitors WHERE device_id = ? ORDER BY created_at DESC').bind(deviceId).all();return reply({monitors:rows.results||[]});}
async function listContextEvents(env,deviceId){const rows=await env.DB.prepare('SELECT e.event_id AS id,e.monitor_id AS monitorId,m.name AS monitorName,e.title,e.summary,e.url,e.detected_at AS detectedAt FROM context_events e LEFT JOIN context_monitors m ON m.monitor_id = e.monitor_id WHERE e.device_id = ? AND e.delivered_at IS NULL ORDER BY e.detected_at ASC LIMIT 25').bind(deviceId).all();return reply({events:rows.results||[]});}
async function ackContextEvents(request,env,deviceId){let input;try{input=JSON.parse(await boundedBody(request,3000));}catch{return reply({error:'Invalid acknowledgement.'},400);}if(!Array.isArray(input.ids)||input.ids.length>25||input.ids.some(x=>typeof x!=='string'||x.length>200))return reply({error:'Invalid acknowledgement.'},400);for(const eventId of input.ids)await env.DB.prepare('UPDATE context_events SET delivered_at = ? WHERE event_id = ? AND device_id = ? AND delivered_at IS NULL').bind(new Date().toISOString(),eventId,deviceId).run();return reply({ok:true});}
async function deleteContextMonitor(env,deviceId,id,fetchImpl){const row=await env.DB.prepare('SELECT monitor_id FROM context_monitors WHERE monitor_id = ? AND device_id = ?').bind(id,deviceId).first();if(!row)return reply({error:'Monitor not found.'},404);if(env.CONTEXT_DEV_API_KEY){try{const r=await contextFetch(env,'/monitors/'+encodeURIComponent(id),{method:'DELETE',fetchImpl});if(r&&!r.ok&&r.status!==404)return reply({error:'Context.dev could not stop this monitor. Try again.'},502);}catch{return reply({error:'Context.dev could not stop this monitor. Try again.'},502);}}await env.DB.prepare('DELETE FROM context_monitors WHERE monitor_id = ? AND device_id = ?').bind(id,deviceId).run();return reply({ok:true});}
async function contextWebhook(request,env,receiver){
 if(request.method!=='POST'||! /^[a-f0-9]{48}$/.test(receiver))return reply({error:'Not found.'},404);
 const raw=await boundedBody(request,128000),receiverHash=await digest(receiver),row=await env.DB.prepare('SELECT monitor_id,device_id,webhook_secret FROM context_monitors WHERE receiver_hash = ?').bind(receiverHash).first();if(!row)return reply({error:'Not found.'},404);
 const signature=request.headers.get('x-context-signature')||'',match=signature.match(/^t=(\d+),v1=([a-f0-9]{64})$/);if(!match||Math.abs(Date.now()/1000-Number(match[1]))>300)return reply({error:'Invalid signature.'},401);
 if(!row.webhook_secret||row.monitor_id.startsWith('pending-'))return reply({error:'Webhook setup is still being saved.'},503);
 let secret;try{secret=await decryptWebhookSecret(row.webhook_secret,env.RELAY_SECRET);}catch{return reply({error:'Invalid signature.'},401);}
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']),expected=hex(await crypto.subtle.sign('HMAC',key,enc.encode(match[1]+'.'+raw)));if(!constantTimeEqual(match[2],expected))return reply({error:'Invalid signature.'},401);
 let envelope;try{envelope=JSON.parse(raw);}catch{return reply({error:'Invalid event.'},400);}const eventId=request.headers.get('x-context-id')||envelope.id,eventType=request.headers.get('x-context-event')||envelope.event,data=envelope.data||{};if(typeof eventId!=='string'||eventId!==envelope.id||eventId.length>200||eventType!=='change.detected'||envelope.event!==eventType)return reply({error:'Invalid event.'},400);
 const change=data.change;if(!change||typeof change!=='object'||change.monitor_id!==row.monitor_id)return reply({error:'Invalid event.'},400);
 const title=safeText(change.title,240)||'A page changed';const summary=safeText(change.summary,2000)||'Context.dev detected a change. Review the source before relying on it.';const source=publicHttpsURL(change.url||change.target_url)||null;const detectedAt=safeText(change.detected_at,80)||safeText(envelope.created_at,80)||new Date().toISOString();
 await env.DB.prepare('INSERT INTO context_events (event_id,monitor_id,device_id,title,summary,url,detected_at,received_at,delivered_at) VALUES (?,?,?,?,?,?,?,?,NULL) ON CONFLICT(event_id) DO NOTHING').bind(eventId,row.monitor_id,row.device_id,title,summary,source,detectedAt,new Date().toISOString()).run();return reply({received:true});
}
function constantTimeEqual(a,b){if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
async function relay(request,env,path,body,fetchImpl){
 if(!env.PRIVATE_SERVICE_ORIGIN||!env.SITE_SERVICE_TOKEN||!env.RELAY_SECRET)return reply({error:'Utopia is not ready yet.'},503);
 try{const r=await fetchImpl(env.PRIVATE_SERVICE_ORIGIN+path,{method:request.method,headers:{'OAI-Sites-Authorization':'Bearer '+env.SITE_SERVICE_TOKEN,'X-Utopia-Relay':env.RELAY_SECRET,...(body?{'content-type':'application/json'}:{})},...(body?{body}:{}),redirect:'manual',signal:AbortSignal.any([request.signal,AbortSignal.timeout(65000)])});if(r.status>=300&&r.status<400)return reply({error:'Utopia’s service connection needs repair.'},503);const type=r.headers.get('content-type')||'';if(!type.includes('application/'))return reply({error:'Utopia’s service connection needs repair.'},503);return new Response(r.body,{status:r.status,headers:{'content-type':type,'cache-control':'no-store',...(r.headers.has('content-disposition')?{'content-disposition':r.headers.get('content-disposition')}:{})}});}catch{return reply({error:'Utopia is temporarily unavailable.'},503);}
}
export default {async fetch(request,env){try{return await handle(request,env);}catch{return reply({error:'Utopia is temporarily unavailable.'},503);}}};
