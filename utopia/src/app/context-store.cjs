const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {RICH_DOCS,extractDocumentText}=require('./file-readers.cjs');
const BLOCKED=new Set(['.git','node_modules','AppData','OneDriveTemp','$Recycle.Bin','System Volume Information','.ssh','.aws','.azure','.gnupg','.config','.env','credentials','secrets']);
const SKIP_INDEX_DIRS=new Set(['steamlibrary','steamapps','epic games','riot games','gog games','ubisoft game launcher','ea games','overwatch','unreal projects','venv','.venv','__pycache__','site-packages','target','vendor','shadercache','gpucache','code cache','crashdumps','temp','tmp']);
const GAME_NAME_RE=/\b(age[\s._-]*of[\s._-]*history|aoh\s*[23]|aocii+|oyunindir|fitgirl|dodi[\s._-]*repack|steamrip)\b/i;
const BUNDLE_SUBDIRS=new Set(['jre','jdk','mono','monobleedingedge','il2cpp_data','engine','binaries','content','paks','gamedata','saves','mods','flags','flagsh','shaders','textures','sprites','streamingassets']);
const BUNDLE_FILES=new Set(['steam_appid.txt','steam_api.dll','steam_api64.dll','unityplayer.dll','nw.dll','libcef.dll','lwjgl.dll','lwjgl64.dll']);
const RAW_ASSET_EXTS=new Set(['.dll','.pak','.pck','.wad','.bin','.dat','.dds','.tga','.ogg','.wav','.atlas','.fnt','.class','.shader','.spr','.vpk','.bsa']);
const LAUNCHER_EXTS=new Set(['.exe','.jar','.appx','.apk']);
const STOPWORDS=new Set(['a','an','the','my','our','your','me','i','you','can','could','would','should','what','which','who','how','why','when','where','kind','sort','type','of','to','in','on','at','for','from','with','by','about','according','based','apply','jobs','job','work','role','roles','tell','say','show','find','search','read','open','check','look','into','please','file','files','folder','folders','document','documents','is','are','was','were','be','do','does','have','has','this','that','these','those','and','or']);
const SYNONYMS={
 cv:['cv','resume','curriculum','vitae'],
 resume:['cv','resume','curriculum','vitae'],
 curriculum:['cv','resume','curriculum','vitae'],
 vitae:['cv','resume','curriculum','vitae'],
 cover:['cover','letter','motivation'],
 motivation:['cover','letter','motivation'],
 invoice:['invoice','receipt','bill','statement'],
 receipt:['invoice','receipt','bill','statement'],
 bill:['invoice','receipt','bill','statement'],
 slides:['presentation','slides','deck','pptx'],
 deck:['presentation','slides','deck','pptx'],
 presentation:['presentation','slides','deck','pptx'],
 spreadsheet:['xlsx','csv','spreadsheet','sheet'],
 excel:['xlsx','csv','spreadsheet','sheet'],
 sheet:['xlsx','csv','spreadsheet','sheet']
};
const excluded=name=>BLOCKED.has(name)||[...BLOCKED].some(v=>v.toLowerCase()===name.toLowerCase())||name.startsWith('.')||/^(secrets|credentials)(\.|$)/i.test(name)||/\.(pem|key|pfx|p12|kdbx)$/i.test(name);
const TEXT=new Set(['.txt','.md','.csv','.json','.log','.ics']);
const isReadableExt=name=>{const ext=path.extname(name).toLowerCase();return TEXT.has(ext)||RICH_DOCS.has(ext);};
function tokenize(text){return String(text||'').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);}
function isGameOrBundleDirectory(dirName,entries,depth){
 if(depth<1)return false;
 const lower=String(dirName||'').toLowerCase();
 if(SKIP_INDEX_DIRS.has(lower)||/_files$/i.test(lower)||GAME_NAME_RE.test(dirName))return true;
 let hasLauncher=false,hasBundleSubdir=false,hasBundleFile=false,dllCount=0,fileCount=0,readableCount=0,assetCount=0;
 for(const e of entries){
  const n=e.name,nl=n.toLowerCase();
  if(e.isDirectory()){
   if(BUNDLE_SUBDIRS.has(nl)||/_data$/i.test(nl))hasBundleSubdir=true;
  }else if(e.isFile()){
   fileCount++;
   const ext=path.extname(nl);
   if(LAUNCHER_EXTS.has(ext))hasLauncher=true;
   if(ext==='.dll')dllCount++;
   if(BUNDLE_FILES.has(nl))hasBundleFile=true;
   if(isReadableExt(n))readableCount++;
   if(RAW_ASSET_EXTS.has(ext))assetCount++;
  }
 }
 if(hasLauncher&&(hasBundleSubdir||hasBundleFile||dllCount>=2))return true;
 if(depth>=2&&fileCount>=40&&readableCount===0&&assetCount/fileCount>=0.8)return true;
 return false;
}
function bounded(value,max=500){if(typeof value!=='string'||!value.trim()||value.length>max)throw Error('Invalid or oversized text.');return value.trim();}
function inside(root,target){const rel=path.relative(root,target);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
function safeWebURL(value){try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:null}catch{return null}}
class ContextStore{
 constructor(dir,{notify=()=>{},onChange=()=>{},clock=()=>new Date()}={}){this.dir=dir;this.file=path.join(dir,'context.json');this.notify=notify;this.onChange=onChange;this.clock=clock;this.queue=Promise.resolve();this.fileIndex=[];this.indexAt=0;this.scanning=null;this.indexLimited=false;this.skippedBundles=new Set();this.docCache=new Map();this.data={roots:[],pages:[],reminders:[],facts:[],events:[],settings:{background:true,launchAtLogin:false}};}
 isSkippedBundlePath(target){
  for(const bundleDir of this.skippedBundles)if(inside(bundleDir,target))return true;
  const root=this.data.roots.find(r=>inside(r,target));
  if(!root)return false;
  const rel=path.relative(root,target);
  if(!rel)return false;
  const parts=rel.split(path.sep).filter(Boolean);
  for(let i=0;i<parts.length-1;i++){
   const seg=parts[i],low=seg.toLowerCase();
   if(SKIP_INDEX_DIRS.has(low)||/_files$/i.test(low)||GAME_NAME_RE.test(seg))return true;
  }
  return false;
 }
 async scanFiles(){if(this.scanning)return this.scanning;this.scanning=(async()=>{const items=[],seen=new Set(),nextSkipped=new Set(),roots=[...this.data.roots],started=Date.now();let visited=0,limited=false;const queue=roots.map(r=>({dir:r,depth:0}));while(queue.length){const {dir,depth}=queue.shift();if(depth>7||visited>=18000||items.length>=12000||Date.now()-started>4500){limited=true;break;}let entries;try{entries=await fs.readdir(dir,{withFileTypes:true});}catch{continue;}if(depth>=1&&isGameOrBundleDirectory(path.basename(dir),entries,depth)){nextSkipped.add(dir);try{nextSkipped.add(await fs.realpath(dir));}catch{}continue;}if(depth===0)entries.sort((a,b)=>Number(b.isFile()&&isReadableExt(b.name))-Number(a.isFile()&&isReadableExt(a.name)));let dirFiles=0;const perDirCap=depth===0?1500:200;for(const e of entries){if(++visited>18000||items.length>=12000||Date.now()-started>4500){limited=true;break;}if(e.isSymbolicLink()||excluded(e.name))continue;const p=path.join(dir,e.name);if(e.isDirectory()){if(depth<7)queue.push({dir:p,depth:depth+1});}else if(e.isFile()){if(dirFiles>=perDirCap)continue;try{const real=await this.resolveAllowed(p);if(seen.has(real))continue;seen.add(real);const stat=await fs.stat(real);dirFiles++;items.push({path:real,name:e.name,bytes:stat.size,modifiedAt:stat.mtime.toISOString(),readable:isReadableExt(e.name)});}catch{}}}if(limited)break;}this.skippedBundles=nextSkipped;this.fileIndex=items.filter(f=>this.data.roots.some(r=>inside(r,f.path))).sort((a,b)=>b.modifiedAt.localeCompare(a.modifiedAt));this.indexAt=Date.now();this.indexLimited=limited;this.onChange();return this.fileIndex;})();try{return await this.scanning;}finally{this.scanning=null;}}
 async getSnippetMeta(item,maxChars=1600){
  if(!item?.readable)return {text:'',complete:false};
  const key=`${item.path}|${item.modifiedAt}|${item.bytes}`;
  let cached=this.docCache.get(key);
  if(!cached){
   try{
    const res=await this.readFile(item.path);
    const fullNorm=String(res.text||'').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
    cached={text:fullNorm.slice(0,6000),complete:!res.truncated&&fullNorm.length<=6000};
    if(this.docCache.size>=40)this.docCache.delete(this.docCache.keys().next().value);
    this.docCache.set(key,cached);
   }catch{return {text:'',complete:false};}
  }
  return {text:cached.text.slice(0,maxChars),complete:cached.complete&&cached.text.length<=maxChars};
 }
 async getSnippet(item,maxChars=1600){return (await this.getSnippetMeta(item,maxChars)).text;}
 rankFiles(query){
  const rawTokens=tokenize(query);
  const primaryTokens=rawTokens.filter(t=>!STOPWORDS.has(t));
  const allowedFiles=this.fileIndex.filter(f=>this.data.roots.some(r=>inside(r,f.path))&&!this.isSkippedBundlePath(f.path));
  if(!primaryTokens.length){
   const needle=String(query||'').trim().toLowerCase();
   if(!needle)return allowedFiles.map(f=>({item:f,score:0}));
   return allowedFiles.filter(f=>f.path.toLowerCase().includes(needle)).map(f=>({item:f,score:f.readable?90:20}));
  }
  const synTokens=new Set();
  for(const t of primaryTokens){for(const s of SYNONYMS[t]||[])if(!primaryTokens.includes(s))synTokens.add(s);}
  const lookingForCv=(primaryTokens.includes('cv')||primaryTokens.includes('resume'))&&!primaryTokens.includes('cover');
  const ownerTokens=lookingForCv?tokenize(path.basename(os.homedir())).filter(t=>t.length>=3):[];
  const now=Date.now();
  const scored=[];
  for(const f of allowedFiles){
   const baseNoExt=path.basename(f.name,path.extname(f.name));
   const nameTokens=tokenize(baseNoExt);
   const extToken=path.extname(f.name).slice(1).toLowerCase();
   const nameLow=baseNoExt.toLowerCase();
   const root=this.data.roots.find(r=>inside(r,f.path));
   const rel=root?path.relative(root,f.path):f.path;
   const dirTokens=tokenize(path.dirname(rel));
   const relDepth=Math.max(0,rel.split(path.sep).length-1);
   let score=0,matchedToken=false;
   for(const t of primaryTokens){
    if(nameTokens.includes(t)||extToken===t){score+=90;matchedToken=true;}
    else if((t.length>=3||f.readable&&t.length>=2)&&nameLow.includes(t)){score+=35;matchedToken=true;}
    else if(dirTokens.includes(t)){score+=15;matchedToken=true;}
   }
   for(const s of synTokens){
    if(nameTokens.includes(s)){score+=65;matchedToken=true;}
    else if(s.length>=3&&nameLow.includes(s)){score+=25;matchedToken=true;}
   }
   if(!matchedToken)continue;
   if(lookingForCv){
    if(nameTokens.includes('cover'))score-=35;
    if(nameTokens.includes('master')||nameTokens.includes('printed'))score+=15;
    if(ownerTokens.some(ot=>nameTokens.includes(ot)||nameLow.includes(ot)))score+=50;
   }
   score+=f.readable?45:-30;
   const ageDays=Math.max(0,(now-(Date.parse(f.modifiedAt)||now))/86400000);
   score+=Math.max(0,25-ageDays*0.08);
   score+=Math.max(0,14-relDepth*3);
   scored.push({item:f,score});
  }
  scored.sort((a,b)=>b.score-a.score||b.item.modifiedAt.localeCompare(a.item.modifiedAt));
  return scored;
 }
 async listFiles(query='',offset=0){
  if(typeof query!=='string'||query.length>200||!Number.isInteger(offset)||offset<0)throw Error('Invalid search.');
  if(!this.fileIndex.length)await this.scanFiles();
  else if(Date.now()-this.indexAt>300000)this.scanFiles().catch(()=>{});
  const q=query.trim();
  if(!q){
   const matches=this.fileIndex.filter(f=>this.data.roots.some(r=>inside(r,f.path))&&!this.isSkippedBundlePath(f.path));
   const files=matches.slice(offset,offset+25);
   return {files,total:matches.length,nextOffset:offset+25<matches.length?offset+25:null,limited:this.indexLimited,indexedAt:new Date(this.indexAt||Date.now()).toISOString()};
  }
  const ranked=this.rankFiles(q);
  const pageSize=12;
  const page=ranked.slice(offset,offset+pageSize).map(r=>({...r.item}));
  if(offset===0){
   let attached=0;
   for(const file of page){
    if(file.readable&&attached<2){
     const snippet=await this.getSnippet(file,1600);
     if(snippet){file.preview=snippet;attached++;}
    }
   }
  }
  return {files:page,total:ranked.length,nextOffset:offset+pageSize<ranked.length?offset+pageSize:null,limited:this.indexLimited,indexedAt:new Date(this.indexAt||Date.now()).toISOString()};
 }
 async quickContext(question){
  if(!this.data.roots.length||typeof question!=='string'||!question.trim())return null;
  if(!this.fileIndex.length)await this.scanFiles();
  const ranked=this.rankFiles(question).filter(r=>r.item.readable&&r.score>=110);
  if(!ranked.length)return null;
  const top=ranked.slice(0,5);
  const matches=[];
  for(let i=0;i<top.length;i++){
   const {item}=top[i];
   const entry={path:item.path,name:item.name,modifiedAt:item.modifiedAt,readable:item.readable};
   if(i===0){
    const meta=await this.getSnippetMeta(item,5500);
    if(meta.text){entry.preview=meta.text;entry.complete=meta.complete;}
   }
   matches.push(entry);
  }
  return {matches};
 }
 async init(){await fs.mkdir(this.dir,{recursive:true});try{const d=JSON.parse(await fs.readFile(this.file,'utf8'));for(const k of ['roots','pages','reminders','facts','events'])if(Array.isArray(d[k]))this.data[k]=d[k];Object.assign(this.data.settings,d.settings||{});}catch(e){if(e.code!=='ENOENT')throw Error('Could not read saved context. Your data was left intact.');}return this;}
 persist(){const snapshot=JSON.stringify(this.data,null,2);this.queue=this.queue.catch(()=>{}).then(async()=>{const tmp=this.file+'.tmp';await fs.writeFile(tmp,snapshot,{mode:0o600});await fs.rename(tmp,this.file);});this.onChange();return this.queue;}
 async event(title,detail,kind='info'){this.data.events.unshift({id:crypto.randomUUID(),title,detail,kind,at:this.clock().toISOString()});this.data.events=this.data.events.slice(0,60);await this.persist();}
 async eventOnce(id,title,detail,kind='info'){const key='context-'+String(id).slice(0,200);if(this.data.events.some(e=>e.id===key))return false;this.data.events.unshift({id:key,title:String(title).slice(0,240),detail:String(detail).slice(0,2000),kind,at:this.clock().toISOString()});this.data.events=this.data.events.slice(0,60);await this.persist();return true;}
 async addRoot(directory){this.indexAt=0;const real=await fs.realpath(directory);if(!(await fs.stat(real)).isDirectory())throw Error('Choose a folder.');if(!this.data.roots.includes(real))this.data.roots.push(real);await this.persist();return real;}
 async resolveAllowed(filename){const real=await fs.realpath(bounded(filename,1500));if(!this.data.roots.some(r=>inside(r,real)))throw Error('This file is outside the folders you connected.');const parts=real.split(path.sep);if(parts.some(p=>excluded(p)))throw Error('Credential and application-private files are excluded.');return real;}
 async listDirectory(directory,offset=0){
  if(!Number.isInteger(offset)||offset<0)throw Error('Invalid folder page.');
  const real=await this.resolveAllowed(directory);
  if(this.isSkippedBundlePath(real))throw Error('Installed game and application bundle folders are skipped.');
  if(!(await fs.stat(real)).isDirectory())throw Error('Choose a connected folder, not a file.');
  const dirEntries=(await fs.readdir(real,{withFileTypes:true})).filter(e=>!e.isSymbolicLink()&&!excluded(e.name)&&(e.isDirectory()||e.isFile()));
  if(this.data.roots.every(r=>r!==real)&&isGameOrBundleDirectory(path.basename(real),dirEntries,1)){this.skippedBundles.add(real);throw Error('Installed game and application bundle folders are skipped.');}
  const candidates=dirEntries.filter(e=>!(e.isDirectory()&&(SKIP_INDEX_DIRS.has(e.name.toLowerCase())||/_files$/i.test(e.name)||GAME_NAME_RE.test(e.name)))).sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory())||a.name.localeCompare(b.name,undefined,{numeric:true}));
  const entries=[];let cursor=offset,skipped=0,size=0;
  while(cursor<candidates.length&&entries.length<30){
   const e=candidates[cursor];let item;
   try{const full=await this.resolveAllowed(path.join(real,e.name));if(this.isSkippedBundlePath(full)){skipped++;cursor++;continue;}const st=await fs.stat(full);item={name:e.name,path:full,kind:st.isDirectory()?'folder':'file',bytes:st.isFile()?st.size:null,modifiedAt:st.mtime.toISOString(),readable:st.isFile()&&isReadableExt(e.name)};}catch{skipped++;cursor++;continue;}
   const bytes=JSON.stringify(item).length;if(entries.length&&size+bytes>18000)break;entries.push(item);size+=bytes;cursor++;
  }
  // Recheck permission in case the user disconnected this root during I/O.
  await this.resolveAllowed(real);
  return {path:real,entries,totalCandidates:candidates.length,nextOffset:cursor<candidates.length?cursor:null,skipped,observedAt:this.clock().toISOString(),note:'Direct children only. Hidden, credential, game/application-private entries and symbolic links are excluded. Listing a filename does not mean its contents were read.'};
 }
 async readFile(filename){const real=await this.resolveAllowed(filename),ext=path.extname(real).toLowerCase();if(this.isSkippedBundlePath(real))throw Error('Installed game and application bundle files are skipped.');if(RICH_DOCS.has(ext)){const h=await fs.open(real,'r');try{const stat=await h.stat();if(!stat.isFile()||stat.size>12*1024*1024)throw Error('Choose a document smaller than 12 MB.');const buf=await h.readFile();const parsed=extractDocumentText(real,buf,18000);return {path:real,revision:crypto.createHash('sha256').update(buf).digest('hex'),editable:false,text:parsed.text,truncated:parsed.truncated,format:parsed.format,modifiedAt:stat.mtime.toISOString(),observedAt:this.clock().toISOString()};}finally{await h.close();}}if(!TEXT.has(ext))throw Error('This version reads TXT, Markdown, CSV, JSON, LOG, ICS, PDF, DOCX, XLSX and PPTX files.');const h=await fs.open(real,'r');try{const stat=await h.stat();if(!stat.isFile()||stat.size>256000)throw Error('Choose a text file smaller than 256 KB.');const content=await h.readFile('utf8');return {path:real,revision:crypto.createHash('sha256').update(content).digest('hex'),editable:content.length<=18000&&['.txt','.md','.csv','.json'].includes(ext),text:content.slice(0,18000),truncated:content.length>18000,modifiedAt:stat.mtime.toISOString(),observedAt:this.clock().toISOString()};}finally{await h.close();}}
 async saveReport(name,content){name=bounded(name,100);if(!/^[a-zA-Z0-9][a-zA-Z0-9 _.-]*\.(md|txt)$/i.test(name)||name.includes('..'))throw Error('Use a simple .md or .txt filename.');bounded(content,40000);const dir=path.join(this.dir,'Reports');await fs.mkdir(dir,{recursive:true});const file=path.join(dir,name);await fs.writeFile(file,content,{flag:'wx',mode:0o600}).catch(e=>{if(e.code==='EEXIST')throw Error('A report with that name already exists. Choose a new name; existing files are never overwritten.');throw e;});const stat=await fs.stat(file);await this.event('Report saved',file,'done');return {path:file,bytes:stat.size,verified:true};}
 async editFile(input){
  const real=await this.resolveAllowed(input.path);if(!['.txt','.md','.csv','.json'].includes(path.extname(real).toLowerCase()))throw Error('Editing supports TXT, Markdown, CSV and JSON files only.');
  if(typeof input.content!=='string'||input.content.length>18000||!/^([a-f0-9]{64})$/.test(input.expectedRevision||''))throw Error('Read the complete file first and provide its revision.');
  const hash=text=>crypto.createHash('sha256').update(text).digest('hex');if((await fs.stat(real)).size>256000)throw Error('This file is too large for safe editing.');const original=await fs.readFile(real,'utf8');if(original.length>18000)throw Error('This file is too large for safe editing.');if(hash(original)!==input.expectedRevision)throw Error('The file changed since it was read. Read it again before editing.');
  if(path.extname(real).toLowerCase()==='.json'){try{JSON.parse(input.content)}catch{throw Error('The replacement is not valid JSON.');}}
  const id=crypto.randomUUID(),dir=path.join(this.dir,'Edits');await fs.mkdir(dir,{recursive:true});const after=hash(input.content);const receipt={id,path:real,before:input.expectedRevision,after,original,at:this.clock().toISOString()};await fs.writeFile(path.join(dir,id+'.json'),JSON.stringify(receipt),{flag:'wx',mode:0o600});
  const tmp=real+'.utopia-'+id+'.tmp';try{const stat=await fs.stat(real);await fs.writeFile(tmp,input.content,{flag:'wx',mode:stat.mode});if(await this.resolveAllowed(real)!==real||hash(await fs.readFile(real,'utf8'))!==input.expectedRevision)throw Error('The file changed during editing. No replacement was made.');await fs.rename(tmp,real);this.indexAt=0;}finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
  const verified=hash(await fs.readFile(real,'utf8'))===after;await this.event('File updated',real,verified?'done':'info');return {path:real,verified,revision:after,undoId:id,bytes:Buffer.byteLength(input.content)};
 }
 async undoEdit(id){
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid edit reference.');const receipt=JSON.parse(await fs.readFile(path.join(this.dir,'Edits',id+'.json'),'utf8'));const real=await this.resolveAllowed(receipt.path);const hash=text=>crypto.createHash('sha256').update(text).digest('hex');if(hash(await fs.readFile(real,'utf8'))!==receipt.after)throw Error('This file changed after the edit. Automatic undo would overwrite newer work.');
  const tmp=real+'.utopia-undo-'+id+'.tmp';try{await fs.writeFile(tmp,receipt.original,{flag:'wx',mode:(await fs.stat(real)).mode});if(await this.resolveAllowed(real)!==real||hash(await fs.readFile(real,'utf8'))!==receipt.after)throw Error('The file changed during undo.');await fs.rename(tmp,real);this.indexAt=0;}finally{await fs.rm(tmp,{force:true}).catch(()=>{});}
  const verified=hash(await fs.readFile(real,'utf8'))===receipt.before;await this.event('File edit undone',real,'done');return {path:real,verified,revision:receipt.before,restored:true};
 }
 async sharePage(input){const url=safeWebURL(input.url);if(!url)throw Error('Only HTTP or HTTPS pages can be shared.');const title=bounded(input.title||url,500),text=bounded(input.text,24000);const hash=crypto.createHash('sha256').update(text).digest('hex');let page=this.data.pages.find(p=>p.url===url);const changed=!!page&&page.hash!==hash;const previous=page?.text||'';if(!page){page={id:crypto.randomUUID(),url};this.data.pages.unshift(page);}Object.assign(page,{title,text,hash,watch:!!input.watch,observedAt:this.clock().toISOString()});this.data.pages=this.data.pages.slice(0,20);if(changed&&input.watch){await this.event('A watched page changed',`${title}: review the new page content before relying on an earlier plan.`,'change');this.notify('A watched page changed',title);page.previousExcerpt=previous.slice(0,1200);}await this.persist();return {id:page.id,changed,observedAt:page.observedAt};}
 async addReminder(input){const title=bounded(input.title,200),evidence=bounded(input.evidence,1000),due=Date.parse(input.dueAt);if(!Number.isFinite(due)||!/[Zz]|[+-]\d\d:\d\d$/.test(input.dueAt)||due<this.clock().getTime()-60000||due>this.clock().getTime()+366*86400000)throw Error('Use a future ISO date with timezone, within one year.');const existing=this.data.reminders.find(r=>!r.done&&r.title===title&&r.dueAt===new Date(due).toISOString());if(existing)return existing;const r={id:crypto.randomUUID(),title,evidence,dueAt:new Date(due).toISOString(),done:false,notified:[],createdAt:this.clock().toISOString()};this.data.reminders.push(r);await this.persist();return r;}
 async tick(){let changed=false;for(const r of this.data.reminders){if(r.done)continue;const remaining=Date.parse(r.dueAt)-this.clock().getTime();const stage=remaining<=0?'due':remaining<=86400000?'tomorrow':null;if(stage&&!r.notified.includes(stage)){r.notified.push(stage);changed=true;this.notify(stage==='due'?'Due now':'Due within 24 hours',r.title);this.data.events.unshift({id:crypto.randomUUID(),title:stage==='due'?'Due now':'Due within 24 hours',detail:r.title,kind:'reminder',at:this.clock().toISOString()});}}if(changed){this.data.events=this.data.events.slice(0,60);await this.persist();}}
 async updateReminder(id,done){const r=this.data.reminders.find(x=>x.id===id);if(!r)throw Error('Reminder not found.');r.done=!!done;await this.persist();return r;}
 async remember(input){const fact=bounded(input.fact,500),evidence=bounded(input.evidence,1000);const item={id:crypto.randomUUID(),fact,evidence,observedAt:this.clock().toISOString()};this.data.facts.unshift(item);this.data.facts=this.data.facts.slice(0,30);await this.persist();return item;}
 overview(){return {index:{count:this.fileIndex.length,scanning:!!this.scanning,limited:this.indexLimited},roots:this.data.roots,pages:this.data.pages.map(({text,hash,previousExcerpt,...p})=>p),reminders:this.data.reminders,facts:this.data.facts,events:this.data.events,settings:this.data.settings,reportsDirectory:path.join(this.dir,'Reports'),now:this.clock().toISOString()};}
}
module.exports={ContextStore,inside,safeWebURL};
