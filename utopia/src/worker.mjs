// ASSETS and answerChat are bundled by build.mjs. Access control is provided by the private Site.
const securityHeaders = {
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: https://upload.wikimedia.org; connect-src 'self' https://en.wikipedia.org; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'"
};
function jsonResponse(data,status=200){return new Response(JSON.stringify(data),{status,headers:{...securityHeaders,'Content-Type':'application/json; charset=utf-8'}});}
function encodeAudioBase64(bytes){
  const chunks=[];
  for(let i=0;i<bytes.length;i+=0x8000)chunks.push(String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000)));
  return btoa(chunks.join(''));
}
async function readBody(request,maxBytes=65536){
  if(Number(request.headers.get('content-length')||0)>maxBytes)throw new ChatError('Request is too large.',413);
  const reader=request.body?.getReader();if(!reader)throw new ChatError('Missing request body.',400);
  const chunks=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel();throw new ChatError('Request is too large.',413);}chunks.push(value)}}finally{reader.releaseLock()}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
  try{return JSON.parse(new TextDecoder().decode(bytes))}catch{throw new ChatError('Invalid request JSON.',400)}
}
export default {
  async fetch(request,env){
    const url=new URL(request.url);
    if(url.pathname.startsWith('/api/desktop/'))return desktopGateway(request,env);
    if(url.pathname==='/api/voice'){
      if(request.method!=='POST')return jsonResponse({error:'Use POST for voice.'},405);
      const origin=request.headers.get('origin');if(origin&&origin!==url.origin)return jsonResponse({error:'Request origin is not allowed.'},403);
      try{const body=await readBody(request);if(typeof body?.text!=='string'||!body.text.trim()||body.text.length>1600)return jsonResponse({error:'Text is empty or too long.'},400);if(!env.ELEVENLABS_API_KEY||!env.ELEVENLABS_VOICE_ID)return jsonResponse({error:'Voice is not configured.'},503);const audio=await fetch('https://api.elevenlabs.io/v1/text-to-speech/'+encodeURIComponent(env.ELEVENLABS_VOICE_ID)+'?output_format=mp3_44100_128',{method:'POST',headers:{'xi-api-key':env.ELEVENLABS_API_KEY,'content-type':'application/json','accept':'audio/mpeg'},body:JSON.stringify({text:body.text,model_id:'eleven_multilingual_v2'}),signal:AbortSignal.any([request.signal,AbortSignal.timeout(30000)])});if(!audio.ok)return jsonResponse({error:'Voice generation failed.'},502);const bytes=new Uint8Array(await audio.arrayBuffer());return jsonResponse({audio:encodeAudioBase64(bytes),contentType:'audio/mpeg'});}catch(error){return jsonResponse({error:'Voice generation is unavailable.'},502);}
    }
    if(url.pathname==='/api/transcribe'){
      if(request.method!=='POST')return jsonResponse({error:'Use POST for transcription.'},405);
      const origin=request.headers.get('origin');if(origin&&origin!==url.origin)return jsonResponse({error:'Request origin is not allowed.'},403);
      try{const body=await readBody(request,180000);if(typeof body?.audio!=='string'||body.audio.length>140000||!/^[A-Za-z0-9+/]+={0,2}$/.test(body.audio))return jsonResponse({error:'Audio is empty or too large.'},400);const contentType=['audio/webm','audio/ogg','audio/mp4','audio/mpeg','audio/wav'].includes(body.contentType)?body.contentType:null;if(!contentType)return jsonResponse({error:'Unsupported audio format.'},415);if(!env.ELEVENLABS_API_KEY)return jsonResponse({error:'Voice is not configured.'},503);const bytes=Uint8Array.from(atob(body.audio),c=>c.charCodeAt(0));if(!bytes.length||bytes.length>100000)return jsonResponse({error:'Audio is empty or too large.'},400);const form=new FormData();form.append('file',new Blob([bytes],{type:contentType}),'speech.'+({'audio/webm':'webm','audio/ogg':'ogg','audio/mp4':'mp4','audio/mpeg':'mp3','audio/wav':'wav'}[contentType]));form.append('model_id','scribe_v2');const transcript=await fetch('https://api.elevenlabs.io/v1/speech-to-text',{method:'POST',headers:{'xi-api-key':env.ELEVENLABS_API_KEY},body:form,signal:AbortSignal.any([request.signal,AbortSignal.timeout(45000)])});if(!transcript.ok)return jsonResponse({error:'Speech could not be transcribed.'},502);const result=await transcript.json();if(typeof result.text!=='string'||!result.text.trim())return jsonResponse({error:'No speech was detected. Try again.'},422);return jsonResponse({text:result.text.slice(0,8000)});}catch(error){return jsonResponse({error:'Speech transcription is unavailable.'},502);}
    }
    if(url.pathname==='/api/chat'){
      if(request.method!=='POST')return jsonResponse({error:'Use POST for chat.'},405);
      const origin=request.headers.get('origin');
      if(origin && origin!==url.origin)return jsonResponse({error:'Request origin is not allowed.'},403);
      if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return jsonResponse({error:'Send JSON.'},415);
      try{return jsonResponse(await answerChat(await readBody(request),env,{signal:request.signal}));}
      catch(error){const code=error instanceof ChatError?error.code:'internal_error';const status=error instanceof ChatError?error.status:500;console.error(JSON.stringify({event:'chat_failed',code,status}));return jsonResponse({error:error instanceof ChatError?error.message:'The service could not complete this request. Please try again.',code},status);}
    }
    if(request.method!=='GET'&&request.method!=='HEAD')return new Response('Method not allowed',{status:405});
    const asset=ASSETS[url.pathname];
    if(!asset)return new Response('Not found',{status:404,headers:securityHeaders});
    const body=asset.encoding==='base64'?Uint8Array.from(atob(asset.body),c=>c.charCodeAt(0)):asset.body;
    return new Response(request.method==='HEAD'?null:body,{headers:{...securityHeaders,'Content-Type':asset.type,...(asset.filename?{'Content-Disposition':`attachment; filename="${asset.filename}"`}:{})}});
  }
};
