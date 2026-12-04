import {toMistralRequest,fromMistralResponse} from './app/mistral-protocol.mjs';
// Hosted only. Site access remains owner-private; provider credentials never leave this service.
const GATEWAY_DEFAULT_MODEL='nvidia/nemotron-3.5-bolt-e4b';
export function resolveGatewayModel(requested,env={}){
 if(requested==='mistralai/mistral-large-4-1t-a52b')return {model:requested,key:env['MISTRAL4LARGE_API_KEY']||env.NVIDIA_DEEP_KEY||env.NVIDIA_API_KEY};
 if(requested==='nvidia/nemotron-3.5-lightning-30b-a3b')return {model:requested,key:env['NEMOTRON3.5_LIGHTNING_API_KEY']||env.NVIDIA_FAST_KEY||env.NVIDIA_API_KEY};
 return {model:GATEWAY_DEFAULT_MODEL,key:env.NVIDIA_ROUTER_KEY||env.NVIDIA_API_KEY};
}
export function bytesToBase64(bytes){
 const chunks=[];
 for(let i=0;i<bytes.length;i+=0x8000)chunks.push(String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000)));
 return btoa(chunks.join(''));
}
export async function desktopGateway(request,env,{fetchImpl=fetch}={}){
 const url=new URL(request.url),route=url.pathname.split('/').at(-1);
 const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'}});
 const relay=request.headers.get('x-utopia-relay');const trustedRelay=!!env.UTOPIA_RELAY_SECRET&&relay===env.UTOPIA_RELAY_SECRET;
 if(!trustedRelay&&!request.headers.get('oai-authenticated-user-id'))return reply({error:'Sign in to Utopia.'},401);
 if(request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return reply({error:'Origin is not allowed.'},403);
 if(route==='status'&&request.method==='GET')return reply({connected:!!(env.NVIDIA_API_KEY||env.NVIDIA_ROUTER_KEY||env['NEMOTRON3.5_LIGHTNING_API_KEY']||env.NVIDIA_FAST_KEY||env['MISTRAL4LARGE_API_KEY']||env.NVIDIA_DEEP_KEY)&&!!env.EXA_API_KEY});
 if(request.method!=='POST')return reply({error:'Use POST.'},405);
 if(!['messages','search','voice','transcribe'].includes(route))return reply({error:'Unknown operation.'},404);
 if(!request.headers.get('content-type')?.startsWith('application/json'))return reply({error:'Send JSON.'},415);
 const reader=request.body?.getReader();if(!reader)return reply({error:'Missing request.'},400);let size=0,chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>180000){await reader.cancel();return reply({error:'Request is too large.'},413);}chunks.push(value);}}finally{reader.releaseLock();}
 let body;try{const bytes=new Uint8Array(size);let i=0;for(const c of chunks){bytes.set(c,i);i+=c.length;}body=JSON.parse(new TextDecoder().decode(bytes));}catch{return reply({error:'Invalid request.'},400);}
 let target,key,payload,headers={'content-type':'application/json'};
 if(route==='voice'){
  if(typeof body?.text!=='string'||!body.text.trim()||body.text.length>1600)return reply({error:'Text is empty or too long.'},400);
  key=env.ELEVENLABS_API_KEY;const voiceId=env.ELEVENLABS_VOICE_ID;if(!key||!voiceId)return reply({error:'Voice is not configured.'},503);
  try{const audio=await fetchImpl('https://api.elevenlabs.io/v1/text-to-speech/'+encodeURIComponent(voiceId)+'?output_format=mp3_44100_128',{method:'POST',headers:{'xi-api-key':key,'content-type':'application/json','accept':'audio/mpeg'},body:JSON.stringify({text:body.text,model_id:'eleven_multilingual_v2'}),signal:AbortSignal.any([request.signal,AbortSignal.timeout(30000)])});if(!audio.ok)return reply({error:'Voice generation failed.'},502);const bytes=new Uint8Array(await audio.arrayBuffer());return reply({audio:bytesToBase64(bytes),contentType:'audio/mpeg'});}catch{return reply({error:'Voice generation is unavailable.'},502);}
 }
 if(route==='transcribe'){
  if(typeof body?.audio!=='string'||body.audio.length>140000||!/^[A-Za-z0-9+/]+={0,2}$/.test(body.audio))return reply({error:'Audio is empty or too large.'},400);
  const contentType=['audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav'].includes(body.contentType)?body.contentType:null;
  if(!contentType)return reply({error:'Unsupported audio format.'},415);
  const key=env.ELEVENLABS_API_KEY;if(!key)return reply({error:'Voice is not configured.'},503);
  try{const bytes=Uint8Array.from(atob(body.audio),c=>c.charCodeAt(0));if(!bytes.length||bytes.length>100000)return reply({error:'Audio is empty or too large.'},400);const form=new FormData();form.append('file',new Blob([bytes],{type:contentType}),'speech.'+({'audio/webm':'webm','audio/ogg':'ogg','audio/mp4':'mp4','audio/mpeg':'mp3','audio/wav':'wav'}[contentType]));form.append('model_id','scribe_v2');const transcript=await fetchImpl('https://api.elevenlabs.io/v1/speech-to-text',{method:'POST',headers:{'xi-api-key':key},body:form,signal:AbortSignal.any([request.signal,AbortSignal.timeout(45000)])});if(!transcript.ok)return reply({error:'Speech could not be transcribed.'},502);const data=await transcript.json();if(typeof data.text!=='string'||!data.text.trim())return reply({error:'No speech was detected. Try again.'},422);return reply({text:data.text.slice(0,8000)});}catch{return reply({error:'Speech transcription is unavailable.'},502);}
 }
 if(route==='messages'){
  if(!Number.isInteger(body?.max_tokens)||body.max_tokens<1||body.max_tokens>6000||!Array.isArray(body.messages)||!body.messages.length||body.messages.length>40)return reply({error:'Unsupported model request.'},400);
  const resolved=resolveGatewayModel(body.model,env);
  key=resolved.key;target='https://integrate.api.nvidia.com/v1/chat/completions';payload=toMistralRequest({...body,model:resolved.model});
 }else{
  if(typeof body?.query!=='string'||!body.query.trim()||body.query.length>2000||body.objective!==undefined&&(typeof body.objective!=='string'||body.objective.length>4000))return reply({error:'Invalid search.'},400);
  target='https://api.exa.ai/search';key=env.EXA_API_KEY;payload={query:body.query,type:'auto',contents:{highlights:true},...(body.objective?{objective:body.objective}:{})};
 }
 if(!key)return reply({error:'Utopia is temporarily unavailable.'},503);headers[route==='messages'?'authorization':'x-api-key']=route==='messages'?'Bearer '+key:key;
 try{const upstream=await fetchImpl(target,{method:'POST',headers,body:JSON.stringify(payload),signal:AbortSignal.any([request.signal,AbortSignal.timeout(55000)])});if(!upstream.ok)return reply({error:'Utopia could not finish this step. Please try again.'},upstream.status===429?429:502);const data=await upstream.json();return reply(route==='messages'?fromMistralResponse(data):data);}catch{return reply({error:'Utopia is temporarily unavailable.'},502);}
}
