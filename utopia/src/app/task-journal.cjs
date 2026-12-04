const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const EFFECTS=new Set(['browser_act','open_file','create_google_doc','save_report','edit_file','undo_edit','add_reminder','remember_fact','open_app','open_website','open_browser_window','mail_send_reply','set_fact','delete_fact','create_workflow','update_workflow','complete_workflow','abandon_workflow','add_record','amend_record']);
function fingerprint(tool,args){const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;return crypto.createHash('sha256').update(tool+'\n'+JSON.stringify(canonical(args))).digest('hex');}
class TaskJournal{
 constructor(dir){this.file=path.join(dir,'tasks.json');this.tasks=[];this.active=new Set();this.queue=Promise.resolve();}
 async init(){await fs.mkdir(path.dirname(this.file),{recursive:true});try{const d=JSON.parse(await fs.readFile(this.file,'utf8'));if(!Array.isArray(d))throw Error();this.tasks=d.slice(0,30);}catch(e){if(e.code!=='ENOENT')throw Error('Saved tasks could not be read. They were left untouched.');}
  for(const t of this.tasks){if(['planning','running'].includes(t.status)){t.status='paused';t.note='Utopia closed during this task. Review progress before continuing.';}for(const a of t.actions||[])if(a.status==='started'){a.status='uncertain';t.status='needs_attention';t.note='An action was interrupted. Check its result before repeating it.';}}
  await this.persist();return this;
 }
 persist(){const data=JSON.stringify(this.tasks);this.queue=this.queue.catch(()=>{}).then(async()=>{await fs.writeFile(this.file+'.tmp',data,{mode:0o600});await fs.rename(this.file+'.tmp',this.file);});return this.queue;}
 get(id){return this.tasks.find(t=>t.id===id);}
 async start(input){const id=typeof input.requestId==='string'&&/^[\w-]{8,80}$/.test(input.requestId)?input.requestId:crypto.randomUUID();let t=this.get(id);if(t)return t;const messages=input.messages.map(m=>({role:m.role,content:m.content}));t={id,goal:messages.at(-1).content,input:{messages,research:input.research,agent:true,requestId:id},status:'planning',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),plan:[],actions:[],stages:[],attempts:0};this.tasks.unshift(t);this.tasks=this.tasks.slice(0,30);await this.persist();return t;}
 async update(t,patch){Object.assign(t,patch,{updatedAt:new Date().toISOString()});await this.persist();}
 list(){return this.tasks.map(t=>({id:t.id,goal:t.goal.slice(0,200),status:t.status,note:t.note||'',updatedAt:t.updatedAt,hasResult:!!t.result}));}
 async execute(t,tool,args,execute,signal){
  if(signal?.aborted)throw Error('Cancelled.');if(!EFFECTS.has(tool)){const result=await execute(tool,args,signal);if(tool==='browser_read'&&result?.status==='observed'){for(const a of t.actions)if(a.tool==='browser_act'&&a.tabId===args.tabId&&a.status==='done')a.result.observedAfter=true;await this.persist();}return result;}
  if(tool==='browser_act'&&t.actions.some(a=>a.tool==='browser_act'&&a.status==='uncertain'))return {status:'needs_review',verified:false,message:'A previous browser input is uncertain. Stop and inspect the tab before starting a new request.'};
  const key=fingerprint(tool,args);const existing=t.actions.find(a=>a.key===key||(tool==='create_google_doc'&&a.tool===tool));
  if(existing){if(existing.status==='verified'||existing.status==='done')return {...existing.result,reused:true};return {verified:false,status:'needs_review',...(existing.result||{}),message:'This action was already attempted. Review its existing result; Utopia will not repeat an uncertain write.'};}
  const action={key,tool,...(tool==='browser_act'?{tabId:args.tabId}:{}),status:'started',at:new Date().toISOString()};t.actions.push(action);await this.persist();
  try{const result=await execute(tool,args,signal);action.result=result;action.status=result?.verified===true?'verified':result?.status==='setup_required'?'blocked':result?.status==='signin_required'||result?.status==='needs_review'||result?.status==='timeout'||result?.status==='cancelled'?'uncertain':result?.error?'failed':['create_google_doc','save_report','edit_file','undo_edit'].includes(tool)?'uncertain':'done';await this.persist();return result;}
  catch(error){action.status='uncertain';action.result={verified:false,status:'needs_review',message:'The action did not return a confirmed result. Check the destination before trying it again.'};await this.persist();throw error;}
 }
 async allowBlocked(t){t.actions=t.actions.filter(a=>a.status!=='blocked');await this.persist();}
 receipts(t){return t.actions.map(({tool,status,result})=>({tool,status,result}));}
}
module.exports={TaskJournal,EFFECTS};
