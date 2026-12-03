const fs=require('node:fs/promises'),path=require('node:path');
// Cloudflare Workers hosts the public device service. Provider credentials stay
// server-side as Cloudflare secrets and are never included in the desktop app.
const SERVICE_ORIGIN='https://utopia-device-service-staging.eshginpersonal.workers.dev';
class DeviceAccess{
 constructor({dir,fetchImpl=fetch,encrypt,decrypt,secure}){this.file=path.join(dir,'device.encrypted');this.fetch=fetchImpl;this.encrypt=encrypt;this.decrypt=decrypt;this.secure=secure;this.token=null;this.activating=null;}
 async init(){try{const d=JSON.parse(this.decrypt(await fs.readFile(this.file)));if(d.consentVersion===1&&/^[a-f0-9]{64}$/.test(d.token))this.token=d.token;}catch{}return this;}
 async request(route,options={}){const r=await this.fetch(SERVICE_ORIGIN+route,{...options,redirect:'manual',credentials:'omit',headers:{...(options.headers||{}),...(this.token?{authorization:'Bearer '+this.token}:{})},signal:options.signal||AbortSignal.timeout(90000)});if(r.status>=300&&r.status<400)throw Error('Utopia’s connection needs repair. Please update the app.');return r;}
 async activate(){if(this.token)return {connected:true};if(this.activating)return this.activating;this.activating=(async()=>{if(!this.secure())throw Error('Windows secure storage is unavailable. Restart the app and try again.');const r=await this.request('/api/device/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({consent:true,consentVersion:1})});let d;try{d=await r.json();}catch{throw Error('Utopia’s service is unavailable. Please try later.');}if(!r.ok||!/^[a-f0-9]{64}$/.test(d.token||''))throw Error(d.error||'Could not connect this computer.');await fs.mkdir(path.dirname(this.file),{recursive:true});const tmp=this.file+'.tmp';await fs.writeFile(tmp,this.encrypt(JSON.stringify({token:d.token,consentVersion:1})),{mode:0o600});await fs.rename(tmp,this.file);this.token=d.token;return {connected:true};})();try{return await this.activating;}finally{this.activating=null;}}
 async disconnect({timeoutMs=90000}={}){let revoked=true;try{if(this.token){const r=await this.request('/api/device/revoke',{method:'POST',signal:AbortSignal.timeout(timeoutMs)});revoked=r.ok;}}catch{revoked=false;}this.token=null;await fs.rm(this.file,{force:true});return {revoked};}
}
module.exports={DeviceAccess,SERVICE_ORIGIN};
