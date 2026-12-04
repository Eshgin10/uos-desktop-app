// Fixed, bounded browser actions. No model-generated scripts or arbitrary page commands.
const BRIDGE='http://127.0.0.1:43127';
async function bridgeRequest(path,body){const {token}=await chrome.storage.local.get('token');if(!token)throw Error('Pair with Utopia first.');const r=await fetch(BRIDGE+path,{method:'POST',headers:{'Content-Type':'application/json','X-UOS-Token':token},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});const data=await r.json();if(!r.ok)throw Error(data.error||'Utopia is unavailable.');return data;}
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function browserAllowed(){return chrome.permissions.contains({permissions:['debugger'],origins:['https://docs.google.com/*']});}
async function activeJob(id){const r=await bridgeRequest('/browser/status',{id});if(!r.active)throw Error('The task was cancelled. Check any open document before retrying.');}
async function createGoogleDoc(job){
 let tabId,url,attached=false;
 try{
  if(!await browserAllowed())return {verified:false,status:'setup_required',message:'Enable browser actions in the Chrome companion.'};
  await activeJob(job.id);
  const window=await chrome.windows.create({url:'https://docs.google.com/document/create',focused:true,type:'normal'});tabId=window.tabs?.[0]?.id;if(!Number.isInteger(tabId))throw Error('Chrome did not open a document tab.');
  // Save the new tab before touching it. A restarted worker never replays this job.
  await chrome.storage.session.set({activeDocumentTask:{id:job.id,tabId}});
  const deadline=Date.now()+75000;let docId;
  while(Date.now()<deadline){await activeJob(job.id);const tab=await chrome.tabs.get(tabId);if(/^https:\/\/accounts\.google\.com\//.test(tab.url||''))return {verified:false,status:'signin_required',message:'Sign in to Google in the new window, then ask Utopia to create the document again.'};const match=(tab.url||'').match(/^https:\/\/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)\/edit/);if(match&&tab.status==='complete'){docId=match[1];url='https://docs.google.com/document/d/'+docId+'/edit';break;}await pause(800);}
  if(!docId)throw Error('Google Docs did not become ready. Sign in or dismiss any Google welcome screen in the new window.');
  await chrome.debugger.attach({tabId},'1.3');attached=true;
  const guard=async()=>{await activeJob(job.id);const tab=await chrome.tabs.get(tabId);if(!(tab.url||'').startsWith(url))throw Error('The document tab changed. Stopping to avoid typing into another page.');};
  const command=async(method,params)=>{await guard();return chrome.debugger.sendCommand({tabId},method,params);};
  // Wait for the editor rather than guessing a fixed load delay.
  let ready=false;for(let attempt=0;attempt<30;attempt++){
   await guard();const [r]=await chrome.scripting.executeScript({target:{tabId},func:()=>!!document.querySelector('.docs-title-input')&&!!document.querySelector('.kix-appview-editor')});if(r?.result){ready=true;break;}await pause(500);
  }if(!ready)throw Error('The editor is not ready. Dismiss any Google dialog and inspect the new document.');
  await guard();const [titled]=await chrome.scripting.executeScript({target:{tabId},args:[docId,job.args.title],func:(id,title)=>{if(!location.pathname.startsWith('/document/d/'+id+'/edit'))return false;const input=document.querySelector('.docs-title-input');if(!input)return false;input.focus();input.select();return true;}});if(!titled?.result)throw Error('Could not focus the document title.');
  await command('Input.insertText',{text:job.args.title});
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  // Focus the fresh document editor; never select or replace text in an existing document.
  await guard();const [editor]=await chrome.scripting.executeScript({target:{tabId},args:[docId],func:id=>{if(!location.pathname.startsWith('/document/d/'+id+'/edit'))return null;const canvas=document.querySelector('.kix-page-paginated')||document.querySelector('.kix-appview-editor');if(!canvas)return null;const r=canvas.getBoundingClientRect();return {x:Math.max(5,Math.min(innerWidth-10,r.left+120)),y:Math.max(5,Math.min(innerHeight-10,r.top+100))};}});if(!editor?.result)throw Error('Could not find the editor.');
  await command('Input.dispatchMouseEvent',{type:'mousePressed',...editor.result,button:'left',clickCount:1});await command('Input.dispatchMouseEvent',{type:'mouseReleased',...editor.result,button:'left',clickCount:1});
  await guard();await bridgeRequest('/browser/clipboard',{id:job.id});
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'v',code:'KeyV',windowsVirtualKeyCode:86,modifiers:2});await command('Input.dispatchKeyEvent',{type:'keyUp',key:'v',code:'KeyV',windowsVirtualKeyCode:86,modifiers:2});
  // Read the newly created document's ordinary text export, with its existing browser session.
  // Only this new document is read; account cookies never leave Chrome.
  for(let attempt=0;attempt<12;attempt++){
   await pause(1500);await guard();const [check]=await chrome.scripting.executeScript({target:{tabId},args:[docId,job.args.title,job.args.content],func:async(id,title,content)=>{if(!location.pathname.startsWith('/document/d/'+id+'/edit'))return false;const norm=s=>s.replace(/\r\n/g,'\n').replace(/^\uFEFF/,'').trim();const field=document.querySelector('.docs-title-input');if(field?.value!==title)return false;try{const response=await fetch('/document/d/'+encodeURIComponent(id)+'/export?format=txt',{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(8000)});if(!response.ok)return false;const text=await response.text();return norm(text)===norm(content);}catch{return false;}}});if(check?.result===true)return {verified:true,status:'created',url};
  }
  return {verified:false,status:'needs_review',url,message:'The document is open, but its saved text could not be verified. Review it before asking for another copy.'};
 }catch(error){return {verified:false,status:'needs_review',...(url?{url}:{}),message:error.message||'The browser action stopped. Check the new window.'};}
 finally{if(attached)try{await chrome.debugger.detach({tabId})}catch{}await chrome.storage.session.remove('activeDocumentTask');}
}
let browserBusy=false;
async function pollBrowserTasks(){
 if(browserBusy)return;browserBusy=true;
 try{
  const wsEnabled=typeof workspaceAllowed==='function'&&await workspaceAllowed();
  const enabled=await browserAllowed()||wsEnabled||(typeof controlledTabs==='function'&&(await controlledTabs()).length>0);
  const {job}=await bridgeRequest('/browser/poll',{enabled,workspaceEnabled:wsEnabled});if(!job)return;
  let result;
  if(['gmail_list','gmail_read','gmail_send_reply','web_app_read'].includes(job.type)){try{result=await runWorkspaceJob(job);}catch(error){result={status:'needs_review',verified:false,source:'chrome-companion',message:error.message};}}
  else if(['browser_tabs','browser_read','browser_act'].includes(job.type)){try{result=await controlTabJob(job);}catch(error){result={status:'needs_review',verified:false,message:error.message};}}
  else if(job.type==='create_google_doc')result=await createGoogleDoc(job);
  else if(job.type==='open_browser_window'){await activeJob(job.id);const u=new URL(job.args.url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password)throw Error('Invalid web address.');await chrome.windows.create({url:u.href,focused:true,type:'normal'});result={status:'opened'};}
  else result={verified:false,status:'needs_review',message:'Unsupported browser action.'};
  await bridgeRequest('/browser/result',{id:job.id,result});
 }catch{ /* Utopia may be closed. Keep the companion quiet until the next poll. */ }
 finally{browserBusy=false;}
}
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='utopia-browser')pollBrowserTasks();});
chrome.runtime.onStartup.addListener(()=>chrome.alarms.create('utopia-browser',{periodInMinutes:.5}));
chrome.runtime.onInstalled.addListener(()=>chrome.alarms.create('utopia-browser',{periodInMinutes:.5}));
chrome.alarms.create('utopia-browser',{periodInMinutes:.5});
// Recover an interrupted task as uncertain, never create a second document.
(async()=>{const {activeDocumentTask}=await chrome.storage.session.get('activeDocumentTask');if(activeDocumentTask){try{const tab=await chrome.tabs.get(activeDocumentTask.tabId);await bridgeRequest('/browser/result',{id:activeDocumentTask.id,result:{verified:false,status:'needs_review',url:tab.url,message:'The browser companion restarted. Review this document before retrying.'}});}catch{}await chrome.storage.session.remove('activeDocumentTask');}await pollBrowserTasks();})();

// Local polling while workspace access or a tab is explicitly granted; no model calls are made here.
let controlPollTimer;
async function startControlPolling(){
 if(controlPollTimer)return;
 const hasTabs=typeof controlledTabs==='function'&&(await controlledTabs()).length>0;
 const hasWs=typeof workspaceAllowed==='function'&&await workspaceAllowed();
 if(!hasTabs&&!hasWs)return;
 controlPollTimer=setTimeout(async()=>{controlPollTimer=null;await pollBrowserTasks();await startControlPolling();},1500);
}
startControlPolling();
