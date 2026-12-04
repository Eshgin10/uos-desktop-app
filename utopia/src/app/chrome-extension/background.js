importScripts('tab-control.js','workspace-apps.js','browser-actions.js');
async function capture(tabId,watch){
 const {token}=await chrome.storage.local.get('token');if(!token)throw Error('Paste the pairing token from UOS first.');
 const tab=await chrome.tabs.get(tabId);if(!/^https?:\/\//.test(tab.url||''))throw Error('Open a normal website first.');
 const result=await chrome.scripting.executeScript({target:{tabId},func:()=>({title:document.title,url:location.href,text:document.body?.innerText.slice(0,24000)||''})});
 const page=result[0]?.result;if(!page?.text.trim())throw Error('This page has no readable text.');
 const response=await fetch('http://127.0.0.1:43127/context/page',{method:'POST',headers:{'Content-Type':'application/json','X-UOS-Token':token},body:JSON.stringify({...page,watch}),signal:AbortSignal.timeout(8000)});
 const data=await response.json();if(!response.ok)throw Error(data.error||'UOS could not accept this page.');return data;
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{if(sender.id!==chrome.runtime.id)return; (async()=>{
 if(message.action==='browser-connect'){await pollBrowserTasks();await startControlPolling();reply({ok:true});}
 else if(message.action==='share'){const data=await capture(message.tabId,!!message.watch);const {watched={}}=await chrome.storage.local.get('watched');if(message.watch)watched[message.tabId]=true;else delete watched[message.tabId];await chrome.storage.local.set({watched});if(Object.keys(watched).length)await chrome.alarms.create('uos-watch',{periodInMinutes:5});reply({ok:true,...data});}
 else if(message.action==='stop'){await chrome.storage.local.set({watched:{}});await chrome.alarms.clear('uos-watch');reply({ok:true});}
 })().catch(e=>reply({error:e.message||'Open UOS and try again.'}));return true;});
chrome.alarms.onAlarm.addListener(async alarm=>{if(alarm.name!=='uos-watch')return;const {watched={}}=await chrome.storage.local.get('watched');for(const id of Object.keys(watched)){try{await capture(Number(id),true)}catch(e){await chrome.storage.local.set({lastWatchError:'A watched page could not be read. Open UOS and share the tab again.'});}}});
chrome.tabs.onRemoved.addListener(async id=>{const {watched={}}=await chrome.storage.local.get('watched');delete watched[id];await chrome.storage.local.set({watched});if(!Object.keys(watched).length)await chrome.alarms.clear('uos-watch');});
