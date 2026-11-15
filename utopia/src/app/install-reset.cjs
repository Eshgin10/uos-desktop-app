const fs=require('node:fs/promises'),path=require('node:path');
async function resetForInstallation({appDir,dir,clearStorage,disconnect}){
 let generation;try{generation=(await fs.readFile(path.join(appDir,'install-generation'),'utf8')).trim();}catch(e){if(e.code==='ENOENT')return false;throw e;}
 if(!generation||generation.length>200)throw Error('Invalid installation marker.');
 const receipt=path.join(dir,'installation-seen');let seen='';try{seen=(await fs.readFile(receipt,'utf8')).trim();}catch(e){if(e.code!=='ENOENT')throw e;}
 if(seen===generation)return false;
 await fs.mkdir(dir,{recursive:true});
 // Archive app context only. Never touch connected folders, reports or edit backups.
 const backup=await fs.mkdtemp(path.join(dir,'previous-install-'));
 for(const name of ['context.json','tasks.json']){try{await fs.rename(path.join(dir,name),path.join(backup,name));}catch(e){if(e.code!=='ENOENT')throw e;}}
 await disconnect();
 await fs.rm(path.join(dir,'pairing-token'),{force:true});
 await clearStorage();
 await fs.writeFile(receipt,generation,{mode:0o600});
 return true;
}
module.exports={resetForInstallation};
