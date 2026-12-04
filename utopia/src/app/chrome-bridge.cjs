const http=require('node:http');
const crypto=require('node:crypto');
function startBridge({token,store,browserJobs,port=43127}){
 const server=http.createServer(async(req,res)=>{
  const origin=req.headers.origin||'';
  const finish=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',...( /^chrome-extension:\/\/[a-p]{32}$/.test(origin)?{'Access-Control-Allow-Origin':origin,'Vary':'Origin'}:{})});res.end(JSON.stringify(data));};
  if(!/^chrome-extension:\/\/[a-p]{32}$/.test(origin))return finish(403,{error:'Only the paired Chrome extension can connect.'});
  if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST','Access-Control-Allow-Headers':'Content-Type, X-UOS-Token','Access-Control-Max-Age':'600'});return res.end();}
  const actual=Buffer.from(String(req.headers['x-uos-token']||''));const expected=Buffer.from(token);
  if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return finish(401,{error:'Pairing token is incorrect.'});
  if(req.method!=='POST'||!['/context/page','/browser/poll','/browser/status','/browser/clipboard','/browser/result'].includes(req.url))return finish(404,{error:'Not found.'});
  if(!req.headers['content-type']?.startsWith('application/json'))return finish(415,{error:'JSON required.'});
  try{let body='',bytes=0;for await(const chunk of req){bytes+=chunk.length;if(bytes>250000){finish(413,{error:'Page is too large.'});req.destroy();return;}body+=chunk.toString('utf8');}const input=JSON.parse(body);let result;
 if(req.url==='/context/page')result=await store.sharePage(input);
 else if(!browserJobs)return finish(503,{error:'Browser actions unavailable.'});
 else if(req.url==='/browser/poll')result={job:browserJobs.poll(input.enabled,input.workspaceEnabled)};
 else if(req.url==='/browser/status')result={active:browserJobs.active(input.id)};
 else if(req.url==='/browser/clipboard')result=browserJobs.clipboard(input.id);
 else result=browserJobs.complete(input.id,input.result);
 finish(200,{ok:true,...result});}catch{if(!res.headersSent)finish(400,{error:'Could not read this page. Share a normal webpage with visible text.'});}
 });
 server.on('clientError',(_,socket)=>socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
 return new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolve(server));});
}
module.exports={startBridge};
