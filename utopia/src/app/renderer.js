const messagesEl=document.querySelector('#messages'),welcome=document.querySelector('#welcome'),prompt=document.querySelector('#prompt'),send=document.querySelector('#send'),status=document.querySelector('#status'),stopButton=document.querySelector('#stop'),sessionToggleBtn=document.querySelector('#topbar-session-toggle'),sessionBriefingEl=document.querySelector('#session-briefing'),sessionEndedBarEl=document.querySelector('#session-ended-bar');
const STORAGE_KEY='uos.chat.v2';let messages=[],controller=null,briefingToken=0,sessionActive=true;
let voiceMode=false,voiceStream=null,voiceRecorder=null,voiceChunks=[],voiceAudio=null,voiceContext=null,voiceAnalyser=null,voiceSource=null,voicePcmNode=null,voicePcmSink=null,voicePcmChunks=[],voiceTimer=null,voiceSpeechAt=0,voiceSilenceAt=0,voiceTranscribing=false;
function safeURL(value){try{const u=new URL(value);return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.href:null}catch{return null}}
function cleanSources(sources){return Array.isArray(sources)?sources.filter(s=>s&&Number.isInteger(s.id)&&typeof s.title==='string'&&safeURL(s.url)).map(s=>({...s,url:safeURL(s.url),highlights:Array.isArray(s.highlights)?s.highlights.filter(h=>typeof h==='string'):[]})):[];}
try{localStorage.removeItem(STORAGE_KEY);}catch{}
function save(){}
function link(source,text){const a=document.createElement('a');a.href=source.url;a.textContent=text;a.target='_blank';a.rel='noopener noreferrer';return a;}
function cleanInlineCitations(text){return String(text||'').replace(/\[(?:\[\d+\]|\\\[\d+\\\])\]\([^)]+\)/g,'').replace(/\s*\[(?:\s*\d+(?:\s*[-–]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-–]\s*\d+)?)*)\s*\]/g,'').replace(/\s+([.,;:!?])/g,'$1').replace(/[ \t]{2,}/g,' ');}
function appendInline(parent,text){const clean=cleanInlineCitations(text);const pattern=/\*\*([^*]+)\*\*/g;let cursor=0,match;while((match=pattern.exec(clean))){parent.append(document.createTextNode(clean.slice(cursor,match.index)));const strong=document.createElement('strong');appendInline(strong,match[1]);parent.append(strong);cursor=pattern.lastIndex;}parent.append(document.createTextNode(clean.slice(cursor)));}
function appendAnswer(parent,text,sources){for(const block of text.split(/\n\n+/)){const heading=block.match(/^#{1,3} ([^\n]+)$/);const el=document.createElement(heading?'h3':'p');appendInline(el,heading?heading[1]:block,sources);parent.append(el);}}
function syncSessionToggle(){if(!sessionToggleBtn)return;const label=sessionActive?'End session':'Start session';sessionToggleBtn.textContent=label;sessionToggleBtn.setAttribute('aria-label',label);sessionToggleBtn.classList.toggle('is-start',!sessionActive);}
function showConversation(){sessionActive=true;syncSessionToggle();welcome.hidden=true;if(sessionBriefingEl)sessionBriefingEl.hidden=true;if(sessionEndedBarEl)sessionEndedBarEl.hidden=true;messagesEl.hidden=false;messagesEl.classList.remove('is-preparing');document.body.classList.add('has-conversation');}
function formatFileBytes(bytes){if(!Number.isFinite(bytes)||bytes<=0)return '';return bytes<1024?`${bytes} B`:bytes<1048576?`${(bytes/1024).toFixed(1)} KB`:`${(bytes/1048576).toFixed(1)} MB`;}
function makeFileIconSvg(ext){
 const svgNS='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(svgNS,'svg');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('width','16');svg.setAttribute('height','16');svg.setAttribute('aria-hidden','true');svg.classList.add('file-btn-icon');
 const path=document.createElementNS(svgNS,'path');
 path.setAttribute('d','M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7l-5-5Zm0 2.5L16.5 7H14V4.5ZM12 18l-3.5-3.5h2.25V11h2.5v3.5h2.25L12 18Z');
 path.setAttribute('fill','currentColor');
 svg.append(path);
 return svg;
}
function renderExportControls(article,m){
 if(!window.desktop?.action)return;
 const artifacts=Array.isArray(m.artifacts)?m.artifacts.filter(Boolean):[];
 if(artifacts.length){
  const wrap=document.createElement('div');wrap.className='file-downloads';
  for(const art of artifacts){
   const fileName=art.name||(typeof art.path==='string'?art.path.split(/[\\/]/).pop():'');
   const ext=(art.format||(fileName.includes('.')?fileName.split('.').pop():'')).toLowerCase();
   const b=document.createElement('button');b.type='button';b.className='saved-result file-download-btn';
   b.append(makeFileIconSvg(ext));
   const label=document.createElement('span');label.className='file-btn-label';label.textContent=fileName||'Open saved work';
   b.append(label);
   const metaText=[ext?ext.toUpperCase():'',formatFileBytes(art.bytes)].filter(Boolean).join(' · ');
   if(metaText){const badge=document.createElement('span');badge.className='file-btn-meta';badge.textContent=metaText;b.append(badge);}
   const stateEl=document.createElement('span');stateEl.className='file-btn-action';stateEl.textContent='↓';b.append(stateEl);
   b.addEventListener('click',async()=>{
    if(!art.path){window.desktop.action('openReports');return;}
    b.disabled=true;stateEl.textContent='…';
    const res=await window.desktop.action('downloadArtifact',{path:art.path,name:fileName});
    b.disabled=false;
    if(res?.ok){stateEl.textContent='✓';setTimeout(()=>{stateEl.textContent='↓';},2200);}
    else{stateEl.textContent='↓';}
   });
   wrap.append(b);
  }
  article.append(wrap);
  return;
 }
 const requestedFormats=Array.isArray(m.view?.exportFormats)?m.view.exportFormats:[];
 if(m.role==='assistant'&&!m.welcome&&requestedFormats.length){
  const labels={pdf:'PDF',docx:'Word',pptx:'Slides',xlsx:'Excel',csv:'CSV',md:'MD',txt:'TXT',html:'HTML',json:'JSON'};
  const bar=document.createElement('div');bar.className='export-bar';
  for(const id of requestedFormats){
   const label=labels[id]||id.toUpperCase();
   const btn=document.createElement('button');btn.type='button';btn.className='export-chip';
   btn.title=`Download as ${label} (.${id})`;
   btn.append(makeFileIconSvg(id));
   const txt=document.createElement('span');txt.textContent=label;btn.append(txt);
   btn.addEventListener('click',async()=>{
    btn.disabled=true;const prev=txt.textContent;txt.textContent='Saving…';
    const res=await window.desktop.action('exportMessageFile',{format:id,message:{text:m.text||'',view:m.view||null,sources:m.sources||[]}});
    btn.disabled=false;
    if(res?.ok){txt.textContent='Saved ✓';setTimeout(()=>{txt.textContent=prev;},2200);}
    else{txt.textContent=prev;}
   });
   bar.append(btn);
  }
  article.append(bar);
 }
}
function renderMessage(m){showConversation();const article=document.createElement('article');article.className=`message ${m.role}${m.welcome?' first-agent-welcome':''}`;article.setAttribute('aria-label',m.role==='user'?'Your message':'Utopia');const text=document.createElement('div');text.className='answer';if(m.role==='user')text.textContent=m.text;else if(!renderWorkspace(text,m))renderOverview(text,m);if(m.role==='assistant')article.append(adaptiveShell(text,m));else article.append(text);
 if(m.sources?.length&&text.dataset.layout!=='trips'){const details=document.createElement('details');details.className='sources';const summary=document.createElement('summary');summary.textContent='Where this comes from';details.append(summary);for(const source of m.sources){const card=document.createElement('div');card.className='source';card.append(link(source,source.title));const domain=document.createElement('div');domain.className='source-domain';domain.textContent=new URL(source.url).hostname;card.append(domain);if(source.highlights.length){const excerpts=document.createElement('details');excerpts.className='excerpt-toggle';const label=document.createElement('summary');label.textContent='Read excerpt';const p=document.createElement('p');p.className='excerpt';p.textContent=source.highlights.join('\n\n');excerpts.append(label,p);card.append(excerpts);}details.append(card);}article.append(details);}
 renderExportControls(article,m);
 for(const doc of Array.isArray(m.documents)?m.documents:[]){if(!doc||typeof doc.url!=='string'||!/^https:\/\/docs\.google\.com\/document\/d\/[a-zA-Z0-9_-]+\/edit(?:[?#].*)?$/.test(doc.url))continue;const a=link({url:doc.url},doc.verified?'Open Google Doc ↗':'Review Google Doc ↗');a.className='saved-result document-result';article.append(a);}
 for(const edit of Array.isArray(m.edits)?m.edits:[]){if(!edit?.verified||typeof edit.path!=='string'||!/^[a-f0-9-]{36}$/.test(edit.undoId||''))continue;const b=document.createElement('button');b.className='saved-result';b.textContent='Undo file edit';b.addEventListener('click',()=>sendVisualFollowup('Undo the last Utopia edit to '+edit.path+'. Restore it only if the file has not changed since then.'));article.append(b);}
 if(m.truncated&&text.dataset.layout!=='trips'){const p=document.createElement('p');p.className='search-meta';p.textContent='There’s more to explore. Ask me to continue.';article.append(p);}messagesEl.append(article);messagesEl.scrollTop=messagesEl.scrollHeight;
}
refreshWorkspace();
function resize(){prompt.style.height='auto';prompt.style.height=Math.min(prompt.scrollHeight,145)+'px';send.disabled=!prompt.value.trim()||!!controller;stopButton.hidden=!controller;send.hidden=!!controller;const newChatBtn=document.querySelector('#new-chat');if(newChatBtn)newChatBtn.disabled=!!controller;}
function historyForRequest(){
 const selected=[];let size=0;
 let includedActiveView=false;
 for(const m of [...messages].reverse()){
  let content=m.text.slice(0,8000);
  if(m.role==='assistant'&&m.view){
   let viewNote=`[view: ${m.view.kind||'view'}${m.view.title?' — '+m.view.title:''}]`;
   if(!includedActiveView&&m.view.kind!=='reply'){
    includedActiveView=true;
    const snap={kind:m.view.kind,title:m.view.title,summary:m.view.summary};
    if(Array.isArray(m.view.columns))snap.columns=m.view.columns;
    if(Array.isArray(m.view.rows))snap.rows=m.view.rows.slice(0,24);
    if(Array.isArray(m.view.series))snap.series=m.view.series.slice(0,16);
    if(Array.isArray(m.view.sections)&&m.view.sections.length){
     snap.sections=m.view.sections.slice(0,4).map(s=>({title:s.title,items:(s.items||[]).slice(0,6).map(i=>({label:i.label,meta:i.meta,detail:String(i.detail||'').slice(0,100)}))}));
    }
    viewNote=`[active_view: ${JSON.stringify(snap).slice(0,2200)}]`;
   }
   content=content?`${content.slice(0,6200)}\n${viewNote}`:viewNote;
  }
  if(selected.length>=12||size+content.length>24000)break;
  selected.unshift({role:m.role,content});size+=content.length;
 }
 return selected;
}
function removeTransient(){messagesEl.querySelectorAll('.pending,.request-error').forEach(e=>e.remove());}
function friendlyError(message){if(/connect this computer|agree|disconnected/i.test(message))return 'Open “Finish setup” and sync your computer to begin.';if(/service.*unavailable|connection.*repair/i.test(message))return 'Utopia’s service is temporarily unavailable. Please try again shortly.';if(/key|configur|credential/i.test(message))return 'I need a quick setup before I can help. Open “Finish setup” from the menu.';if(/limit|credits|quota/i.test(message))return 'I’ve reached a usage limit for now. Please try again a little later.';if(/arrang|format/i.test(message))return 'I couldn’t arrange those results. Your request is saved—try again.';if(/time|reach|network|fetch/i.test(message))return 'That took too long to come back. Your request is saved—try again.';if(/cancel/i.test(message))return 'We can pick this up whenever you’re ready.';return 'I couldn’t finish that just now. Give it another try.';}
const START_CUES=["One second, I'm checking that for you","Let me dig into this real quick","Hang on, I'm pulling that up for you"];let startCueIdx=0;
async function submitRequest(override){if(controller)return;removeTransient();controller=new AbortController();const active=controller;showConversation();const pending=document.createElement('div');pending.className='pending';pending.setAttribute('role','status');const initialCue=START_CUES[(startCueIdx++)%START_CUES.length];pending.textContent=initialCue;messagesEl.append(pending);messagesEl.scrollTop=messagesEl.scrollHeight;status.textContent='';resize();
 if(voiceMode){voiceLastCue='';voiceLastCueAt=0;speakProgressCue(initialCue);}
 try{const latest=[...messages].reverse().find(m=>m.role==='user');if(latest&&!latest.requestId){latest.requestId=crypto.randomUUID();save();}const input=override?.messages?override:{messages:historyForRequest(),research:true,agent:false,requestId:latest?.requestId};let data;if(window.desktop?.chat){data=await window.desktop.chat(input);if(data.error)throw Error(data.error);}else{const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input),signal:active.signal});try{data=await r.json()}catch{throw Error('Unavailable')}if(!r.ok)throw Error(data.error||'Unavailable');}
  if(active.signal.aborted)return;if(data.error&&/arrang|format/i.test(data.error))data={answer:'I could not display the results in their usual layout. Your request is saved; please try again.',view:{kind:'reply',title:'',summary:'',sections:[],followups:[]},taskId:data.taskId};else if(data.error)throw Error(data.error);if(typeof data.answer!=='string'||!data.answer.trim())throw Error('No answer');let presentation=data.view?{answer:data.answer,view:data.view}:globalThis.UtopiaPresentation.parse(data.answer);if(presentation.presentationFailed){const recovered=globalThis.UtopiaPresentation.salvageAnswer(data.answer);presentation={answer:recovered||'I retrieved your request, but could not format the answer. Please try again.',view:{kind:'reply',title:'',summary:'',sections:[],followups:[]}};}  const prevAssistant=[...messages].reverse().find(m=>m.role==='assistant'&&m.view&&m.view.kind!=='reply');
  const activeArticle=messagesEl.querySelector('.message.assistant:last-of-type');
  const canPatch=!!(
   presentation.view?.updateMode==='patch'&&
   prevAssistant&&
   prevAssistant.view?.kind===presentation.view?.kind&&
   activeArticle?.querySelector('.adaptive-surface')
  );
  const reply={role:'assistant',text:presentation.answer,sources:cleanSources(data.sources),research:!!data.research,agent:!!data.agent,artifacts:data.artifacts||[],documents:Array.isArray(data.documents)?data.documents:[],edits:Array.isArray(data.edits)?data.edits:[],truncated:!!data.truncated,view:presentation.view||null,taskId:data.taskId,taskStatus:data.taskStatus};
  if(canPatch){
   const prevIdx=messages.lastIndexOf(prevAssistant);
   if(prevIdx>=0)messages[prevIdx]=reply;else messages.push(reply);
   messages=messages.slice(-100);
   removeTransient();
   patchWorkspaceInPlace(activeArticle,prevAssistant,reply);
   save();
   if(voiceMode)speakInVoice(reply.text);
  }else{
   messages.push(reply);messages=messages.slice(-100);removeTransient();refreshWorkspace();save();if(voiceMode)speakInVoice(reply.text);
  }
 }catch(e){if(active.signal.aborted)return;removeTransient();const msg=friendlyError(e.message||'');const box=document.createElement('div');box.className='request-error';box.setAttribute('role','alert');const p=document.createElement('p');p.textContent=msg;const retry=document.createElement('button');retry.type='button';retry.textContent='Try again';retry.addEventListener('click',submitRequest);box.append(p,retry);messagesEl.append(box);messagesEl.scrollTop=messagesEl.scrollHeight;if(voiceMode)speakInVoice(msg);}
 finally{if(controller===active){controller=null;pending.remove();status.textContent='';resize();prompt.focus();}}
}
prompt.addEventListener('input',resize);document.querySelector('#chat-form').addEventListener('submit',e=>{e.preventDefault();if(voiceMode&&!voiceAutoSubmitting){finishVoiceAndSend({keepVoice:true});return;}const text=prompt.value.trim();if(!text||controller)return;const m={role:'user',text};const hasActiveSurface=!!messagesEl.querySelector('.message.assistant .adaptive-surface');messages.push(m);if(hasActiveSurface){const userAns=messagesEl.querySelector('.message.user .answer');if(userAns)userAns.textContent=text;}else{refreshWorkspace();}save();prompt.value='';submitRequest();});prompt.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();document.querySelector('#chat-form').requestSubmit();}});
stopButton.addEventListener('click',()=>{controller?.abort();window.desktop?.cancelChat?.();controller=null;removeTransient();status.textContent='Stopped. We can pick this up later.';resize();prompt.focus();});
const FALLBACK_BRIEFING={greeting:'Hey',headline:"What's up?",hasPending:false,items:[],suggestions:[]};
function submitBriefingPrompt(text){const clean=String(text||'').trim();if(!clean||controller)return;prompt.value=clean;document.querySelector('#chat-form').requestSubmit();}
function renderSessionBriefing(data){
 if(!sessionBriefingEl)return;
 const greeting=typeof data?.greeting==='string'&&data.greeting.trim()?data.greeting.trim():FALLBACK_BRIEFING.greeting;
 const items=Array.isArray(data?.items)?data.items.filter(item=>item&&typeof item.title==='string'&&item.title.trim()).slice(0,4):[];
 const suggestions=Array.isArray(data?.suggestions)?data.suggestions.filter(s=>typeof s==='string'&&s.trim()).slice(0,5):[];
 const hasPending=items.length>0||Boolean(data?.hasPending);
 const headline=typeof data?.headline==='string'&&data.headline.trim()?data.headline.trim():(hasPending?'Here’s what needs your attention.':'What do you want to do today?');
 sessionBriefingEl.replaceChildren();
 sessionBriefingEl.classList.toggle('is-quiet',items.length===0);
 const head=document.createElement('div');head.className='briefing-head';
 const greet=document.createElement('span');greet.className='briefing-greeting';greet.textContent=greeting;
 const title=document.createElement('h2');title.className='briefing-headline';title.textContent=headline;
 head.append(greet,title);sessionBriefingEl.append(head);
 if(items.length>0){
  const grid=document.createElement('div');grid.className='briefing-grid';
  for(const item of items){
   const card=document.createElement('button');card.type='button';card.className='briefing-card';
   if(typeof item.kind==='string'&&item.kind)card.dataset.kind=item.kind;
   if(typeof item.badge==='string'&&item.badge.trim()){const badge=document.createElement('span');badge.className='briefing-badge';badge.textContent=item.badge.trim();card.append(badge);}
   const h3=document.createElement('h3');h3.textContent=item.title.trim();card.append(h3);
   if(typeof item.detail==='string'&&item.detail.trim()){const p=document.createElement('p');p.textContent=item.detail.trim();card.append(p);}
   card.addEventListener('click',()=>submitBriefingPrompt(item.actionPrompt||item.title));
   grid.append(card);
  }
  sessionBriefingEl.append(grid);
 }
 const chipItems=suggestions;
 if(chipItems.length>0){
  const chips=document.createElement('div');chips.className='briefing-chips';
  for(const text of chipItems){
   const chip=document.createElement('button');chip.type='button';chip.className='briefing-chip';chip.textContent=text.trim();
   chip.addEventListener('click',()=>submitBriefingPrompt(text));
   chips.append(chip);
  }
  sessionBriefingEl.append(chips);
 }
 sessionBriefingEl.hidden=false;
}
async function startSession(){
 const token=++briefingToken;
 sessionActive=true;syncSessionToggle();
 if(sessionEndedBarEl)sessionEndedBarEl.hidden=true;
 if(!sessionBriefingEl)return;
 sessionBriefingEl.classList.remove('is-quiet');
 sessionBriefingEl.replaceChildren();
 const loading=document.createElement('p');loading.className='briefing-loading';loading.textContent='Preparing your session…';
 sessionBriefingEl.append(loading);
 sessionBriefingEl.hidden=false;
 let data=FALLBACK_BRIEFING;
 try{
  if(window.desktop?.sessionBriefing){
   const res=await window.desktop.sessionBriefing();
   if(res&&typeof res==='object'&&!res.error)data=res;
  }
 }catch{}
 if(token!==briefingToken||!sessionActive||messages.length>0||welcome.hidden||(sessionEndedBarEl&&!sessionEndedBarEl.hidden))return;
 renderSessionBriefing(data);
}
function endSession(){
 briefingToken++;
 sessionActive=false;syncSessionToggle();
 if(controller){controller.abort();controller=null;}
 window.desktop?.endSession?.();
 window.desktop?.cancelChat?.();
 if(voiceMode)stopVoice();
 messages=[];
 try{localStorage.removeItem(STORAGE_KEY);}catch{}
 const pastWork=document.querySelector('#past-work');if(pastWork)pastWork.hidden=true;
 const pastItems=document.querySelector('#past-items');if(pastItems)pastItems.replaceChildren();
 messagesEl.replaceChildren();
 messagesEl.hidden=true;
 messagesEl.classList.remove('is-preparing');
 document.body.classList.remove('has-conversation');
 const nudge=document.querySelector('#gentle-nudge');if(nudge)nudge.hidden=true;
 welcome.hidden=false;
 if(sessionBriefingEl){sessionBriefingEl.hidden=true;sessionBriefingEl.replaceChildren();}
 if(sessionEndedBarEl)sessionEndedBarEl.hidden=false;
 prompt.value='';status.textContent='';
 resize();prompt.focus();
}
async function reset(){if(controller)return;const restartSetup=!!(window.desktop?.action&&window.UtopiaIntro?.restart);const warning=restartSetup?'Reset setup? This disconnects this computer and returns you to the first-run setup. Saved reports are kept.':'Start fresh? This clears the current conversation.';if(messages.length&&!confirm(warning))return;if(restartSetup){try{await window.desktop.action('disconnectDevice');}catch{status.textContent='I couldn’t disconnect this computer just now. Please try again.';return;}}messages=[];try{localStorage.removeItem(STORAGE_KEY);}catch{}const pastWork=document.querySelector('#past-work');if(pastWork)pastWork.hidden=true;const pastItems=document.querySelector('#past-items');if(pastItems)pastItems.replaceChildren();messagesEl.replaceChildren();messagesEl.hidden=true;welcome.hidden=false;document.body.classList.remove('has-conversation');prompt.value='';status.textContent='';resize();if(restartSetup){window.UtopiaIntro.restart();return;}startSession();prompt.focus();}
document.querySelector('#new-chat')?.addEventListener('click',reset);sessionToggleBtn?.addEventListener('click',()=>{if(sessionActive)endSession();else startSession();});document.querySelector('#home')?.addEventListener('click',()=>{if(messages.length)endSession();});
if(window.desktop?.onProgress)window.desktop.onProgress(event=>{const label=event.label||event.message||(event.stage==='done'?"Give me a moment, I'm preparing the report for you.":"One second, I'm checking that for you.");const p=messagesEl.querySelector('.pending');if(p)p.textContent=label;if(voiceMode)speakProgressCue(label);});
syncSessionToggle();
resize();
startSession();

function refreshWorkspace(){
 fadePreviousResults();
 messagesEl.replaceChildren();const past=document.querySelector('#past-items');past.replaceChildren();
 let start=messages.length-1;if(messages[start]?.role==='assistant'&&messages[start-1]?.role==='user')start--;
 const earlier=messages.slice(0,Math.max(0,start));document.querySelector('#past-work').hidden=!earlier.length;
 for(const m of earlier){const p=document.createElement('p');p.className='history-'+m.role;p.textContent=m.text;past.append(p);}
 messages.slice(Math.max(0,start)).forEach(renderMessage);messagesEl.scrollTop=0;
}
function typeWithCursor(el,fullText,sources=[],{delay=0,speed=16}={}){
 const text=String(fullText??'');
 el.replaceChildren();
 const span=document.createElement('span');
 const cursor=document.createElement('span');cursor.className='edit-cursor';cursor.setAttribute('aria-hidden','true');
 el.append(span,cursor);
 let i=0;
 const step=()=>{
  if(!el.isConnected)return;
  if(i>=text.length){
   cursor.remove();
   el.replaceChildren();
   appendInline(el,text,sources);
   return;
  }
  const chunk=Math.max(1,Math.ceil(text.length/28));
  i=Math.min(text.length,i+chunk);
  span.textContent=text.slice(0,i);
  setTimeout(step,speed);
 };
 setTimeout(step,delay);
}
function patchWorkspaceInPlace(article,prevMsg,nextMsg){
 const prevV=prevMsg?.view||{};
 const nextV=globalThis.UtopiaPresentation.resolve(nextMsg?.view)||nextMsg?.view||{};
 const workspace=article.querySelector('.workspace');
 if(!workspace)return;
 const h2=workspace.querySelector(':scope > h2');
 if(h2&&typeof nextV.title==='string'&&nextV.title!==prevV.title)typeWithCursor(h2,nextV.title,nextMsg.sources||[],{speed:14});
 const sumEl=workspace.querySelector(':scope > .workspace-summary');
 if(sumEl&&typeof nextV.summary==='string'&&nextV.summary!==prevV.summary)typeWithCursor(sumEl,nextV.summary,nextMsg.sources||[],{speed:12});
 const lead=workspace.querySelector(':scope > .visual-answer');
 if(lead&&nextMsg.text!==prevMsg.text){lead.replaceChildren();appendAnswer(lead,nextMsg.text,nextMsg.sources||[]);}

 if(nextV.kind==='table'){
  const table=workspace.querySelector('.data-table');
  const tbody=table?.querySelector('tbody');
  const prevCols=Array.isArray(prevV.columns)?prevV.columns:[];
  const nextCols=Array.isArray(nextV.columns)?nextV.columns:[];
  const sameCols=prevCols.length===nextCols.length&&prevCols.every((c,i)=>c===nextCols[i]);
  if(tbody&&sameCols){
   const prevRows=Array.isArray(prevV.rows)?prevV.rows:[];
   const nextRows=Array.isArray(nextV.rows)?nextV.rows:[];
   const existingTrs=[...tbody.querySelectorAll('tr')];
   nextRows.forEach((row,ri)=>{
    if(ri<existingTrs.length){
     const tr=existingTrs[ri];
     const prevRow=prevRows[ri]||[];
     const tds=[...tr.querySelectorAll('td')];
     nextCols.forEach((_,ci)=>{
      const val=String(row[ci]??'—');
      if(tds[ci]&&String(prevRow[ci]??'—')!==val){
       tr.classList.add('row-editing');
       typeWithCursor(tds[ci],val,nextMsg.sources||[],{delay:ci*70,speed:14});
      }
     });
    }else{
     const addIdx=ri-existingTrs.length;
     const tr=document.createElement('tr');tr.className='row-inserting';
     nextCols.forEach((_,ci)=>{
      const td=document.createElement('td');
      tr.append(td);
      typeWithCursor(td,String(row[ci]??'—'),nextMsg.sources||[],{delay:addIdx*180+ci*75,speed:15});
     });
     tbody.append(tr);
    }
   });
   while(tbody.children.length>nextRows.length)tbody.lastElementChild.remove();
  }else if(workspace.querySelector('.data-table-wrap')){
   workspace.querySelector('.data-table-wrap').remove();
   renderSpecial(workspace,nextV,nextMsg);
  }
 }else if(nextV.kind==='chart'){
  const plot=workspace.querySelector('.bar-chart');
  if(plot){
   const prevSeries=Array.isArray(prevV.series)?prevV.series:[];
   const nextSeries=(nextV.series||[]).filter(d=>typeof d?.value==='number'&&Number.isFinite(d.value));
   const values=nextSeries.map(d=>d.value);
   const min=Math.min(0,...values),max=Math.max(0,...values),range=max-min||1,zero=-min/range*100;
   const existingRows=[...plot.querySelectorAll('.bar-row')];
   nextSeries.forEach((d,idx)=>{
    const left=(d.value<0?(d.value-min)/range*100:zero)+'%';
    const width=Math.abs(d.value)/range*100+'%';
    if(idx<existingRows.length){
     const row=existingRows[idx];
     const bar=row.querySelector('.bar-fill');if(bar){bar.style.left=left;bar.style.width=width;}
     if(prevSeries[idx]?.value!==d.value){
      const valEl=row.querySelector('.bar-value');
      if(valEl)typeWithCursor(valEl,String(d.value)+(nextV.unit?' '+nextV.unit:''),[],{delay:80,speed:14});
     }
    }else{
     const row=document.createElement('div');row.className='bar-row row-inserting';
     const lbl=document.createElement('span');lbl.className='bar-label';
     const track=document.createElement('div');track.className='bar-track';
     const axis=document.createElement('span');axis.className='bar-zero';axis.style.left=zero+'%';
     const bar=document.createElement('span');bar.className='bar-fill';bar.style.left=left;bar.style.width='0%';bar.dataset.sign=d.value<0?'negative':'positive';
     track.append(axis,bar);
     const valEl=document.createElement('strong');valEl.className='bar-value';
     row.append(lbl,track,valEl);plot.append(row);
     const addIdx=idx-existingRows.length;
     typeWithCursor(lbl,d.label,nextMsg.sources||[],{delay:addIdx*160,speed:14});
     typeWithCursor(valEl,String(d.value)+(nextV.unit?' '+nextV.unit:''),[],{delay:addIdx*160+90,speed:14});
     setTimeout(()=>{bar.style.width=width;},addIdx*160+60);
    }
   });
  }
 }else if(Array.isArray(nextV.sections)){
  const existingSections=[...workspace.querySelectorAll(':scope > .work-section')];
  nextV.sections.slice(0,4).forEach((sec,si)=>{
   const secEl=existingSections[si];
   const grid=secEl?.querySelector('.work-items');
   if(grid&&Array.isArray(sec?.items)){
    const existingCards=[...grid.querySelectorAll(':scope > .work-card')];
    const prevItems=prevV.sections?.[si]?.items||[];
    sec.items.slice(0,6).forEach((item,ii)=>{
     if(!item||typeof item.label!=='string')return;
     if(ii<existingCards.length){
      const card=existingCards[ii];
      const prevItem=prevItems[ii]||{};
      if(prevItem.label!==item.label){
       const h=card.querySelector('h4,label span');if(h)typeWithCursor(h,item.label,nextMsg.sources||[],{speed:14});
      }
      if(prevItem.detail!==item.detail&&typeof item.detail==='string'){
       const p=card.querySelector('p');if(p)typeWithCursor(p,item.detail,nextMsg.sources||[],{delay:60,speed:12});
      }
     }else{
      const card=document.createElement('div');card.className='work-card card-inserting';
      const h=document.createElement('h4');card.append(h);
      const p=document.createElement('p');if(typeof item.detail==='string')card.append(p);
      grid.append(card);
      const addIdx=ii-existingCards.length;
      typeWithCursor(h,item.label,nextMsg.sources||[],{delay:addIdx*180,speed:14});
      if(typeof item.detail==='string')typeWithCursor(p,item.detail,nextMsg.sources||[],{delay:addIdx*180+110,speed:12});
     }
    });
   }
  });
 }

 const shell=article.querySelector('.adaptive-surface');
 if(shell){
  shell.querySelector('.adaptive-actions')?.remove();
  const actions=uiNode('div','adaptive-actions');
  const followups=Array.isArray(nextV.followups)?nextV.followups.slice(0,3):[];
  followups.filter(t=>typeof t==='string').forEach(t=>{const b=uiNode('button','adaptive-action',t+' ↗');b.type='button';b.addEventListener('click',()=>sendVisualFollowup(t));actions.append(b);});
  if(actions.childElementCount&&nextV.kind!=='trips')shell.append(actions);
 }
 article.querySelector('.file-downloads')?.remove();
 article.querySelector('.export-bar')?.remove();
 renderExportControls(article,nextMsg);
}
function renderWorkspace(parent,m){
 if(m.view?.kind==='local-files'){renderLocalFiles(parent,m.view);return true;}
 if(m.view?.kind==='reply'){renderOverview(parent,m);return true;}
 const v=globalThis.UtopiaPresentation.resolve(m.view)||travelTableView(m);if(!v||!['trips','plan','comparison','research','checklist','overview','table','chart','icons','process','gallery','diagram','inbox'].includes(v.kind)||typeof v.title!=='string'||!Array.isArray(v.sections))return false;
 parent.classList.add('workspace');parent.dataset.layout=v.kind;
 if(v.kind==='trips'){
  if(m.bookingConfirmation)renderBookingConfirmation(parent,m.bookingConfirmation);
  else{const title=document.createElement('h2');title.className='trip-heading';title.textContent=v.title||'Travel options';parent.append(title);renderTrips(parent,v,m);}
  return true;
 }
 const title=document.createElement('h2');title.textContent=v.title;parent.append(title);
 if(Array.isArray(v.stats)&&v.stats.length){const strip=document.createElement('div');strip.className='kpi-strip';strip.setAttribute('aria-label','Key figures');v.stats.slice(0,4).forEach(s=>{if(!s?.value||!s?.label)return;const tile=document.createElement('div');tile.className='kpi-card';const val=document.createElement('strong');val.className='kpi-value';val.textContent=s.value;const lbl=document.createElement('span');lbl.className='kpi-label';lbl.textContent=s.label;tile.append(val,lbl);if(s.meta){const meta=document.createElement('small');meta.className='kpi-meta';meta.textContent=s.meta;tile.append(meta);}strip.append(tile);});if(strip.childElementCount)parent.append(strip);}
 if(typeof v.summary==='string'&&v.summary){const p=document.createElement('p');p.className='workspace-summary';appendInline(p,v.summary,m.sources||[]);parent.append(p);}
 const lead=document.createElement('div');lead.className='visual-answer';appendAnswer(lead,m.text,m.sources||[]);parent.append(lead);
 if(['table','chart','icons','process','diagram'].includes(v.kind)){renderSpecial(parent,v,m);return true;}
 if(v.kind==='gallery'){renderGallery(parent,v,m);return true;}
 if(v.kind==='inbox'){renderInbox(parent,v,m);return true;}
 v.sections.slice(0,4).forEach((s,si)=>{if(!s||!Array.isArray(s.items))return;const section=document.createElement('section');section.className='work-section';if(typeof s.title==='string'&&s.title){const h=document.createElement('h3');h.textContent=s.title;section.append(h);}const grid=document.createElement('div');grid.className='work-items';
 s.items.slice(0,6).forEach((item,ii)=>{if(!item||typeof item.label!=='string')return;const card=document.createElement('div');card.className='work-card';
 if(v.kind==='checklist'){const label=document.createElement('label');const check=document.createElement('input');check.type='checkbox';const key=si+':'+ii;check.checked=!!m.checked?.[key];check.addEventListener('change',()=>{m.checked={...m.checked,[key]:check.checked};save();});const caption=document.createElement('span');appendInline(caption,item.label,m.sources||[]);label.append(check,caption);card.append(label);}else{const h=document.createElement('h4');appendInline(h,item.label,m.sources||[]);card.append(h);}
 if(typeof item.meta==='string'&&item.meta){const meta=document.createElement('span');meta.className='work-meta';appendInline(meta,item.meta,m.sources||[]);card.append(meta);}if(typeof item.detail==='string'){const p=document.createElement('p');appendInline(p,item.detail.length>220?item.detail.slice(0,217)+'…':item.detail,m.sources||[]);card.append(p);if(item.detail.length>220){const details=document.createElement('details');details.className='card-more';const summary=document.createElement('summary');summary.textContent='Read more';const full=document.createElement('p');appendInline(full,item.detail,m.sources||[]);details.append(summary,full);card.append(details);}}grid.append(card);});section.append(grid);parent.append(section);});
 if(Array.isArray(v.followups)){const row=document.createElement('div');row.className='work-followups';v.followups.slice(0,3).filter(t=>typeof t==='string').forEach(t=>{const b=document.createElement('button');b.type='button';b.textContent=t+' ↗';b.addEventListener('click',()=>{if(controller)return;prompt.value=t;document.querySelector('#chat-form').requestSubmit();});row.append(b);});parent.append(row);}return true;
}

function renderInbox(parent,v){
 const list=document.createElement('div');list.className='inbox-list';
 const viewer=document.createElement('section');viewer.className='mail-viewer';viewer.hidden=true;viewer.setAttribute('aria-live','polite');
 const cards=[];
 const statusLabels={sent:'Sent ✓',draft:'Draft',needs_reply:'Needs reply',info:'Info'};
 const openMail=(mail,card)=>{
  cards.forEach(c=>c.classList.toggle('is-selected',c===card));
  viewer.hidden=false;viewer.replaceChildren();
  const header=document.createElement('div');header.className='mail-viewer-head';
  const subj=document.createElement('h3');subj.textContent=mail.subject||'(No subject)';
  const meta=document.createElement('span');meta.className='mail-viewer-meta';meta.textContent=[mail.from,mail.date].filter(Boolean).join(' · ');
  header.append(subj,meta);viewer.append(header);
  if(mail.sentBody){
   const box=document.createElement('div');box.className='mail-sent-box';
   const tag=document.createElement('strong');tag.textContent='Sent reply ✓';
   const p=document.createElement('p');p.textContent=mail.sentBody;
   box.append(tag,p);viewer.append(box);
  }
  const body=document.createElement('pre');body.className='mail-body';body.textContent=mail.body||mail.summary||'No message body.';
  viewer.append(body);
  const replyBtn=document.createElement('button');replyBtn.type='button';replyBtn.className='adaptive-action';replyBtn.textContent='Reply to this email ↗';
  replyBtn.addEventListener('click',()=>{prompt.value=`Reply to "${mail.subject}" from ${mail.from}: `;resize();prompt.focus();});
  viewer.append(replyBtn);
  viewer.scrollIntoView({block:'nearest',behavior:'smooth'});
 };
 for(const mail of Array.isArray(v.emails)?v.emails.slice(0,12):[]){
  const card=document.createElement('button');card.type='button';card.className='mail-card';
  const top=document.createElement('div');top.className='mail-card-top';
  const sender=document.createElement('span');sender.className='mail-sender';sender.textContent=mail.from||'Unknown sender';
  const right=document.createElement('div');right.className='mail-card-right';
  if(mail.date){const dt=document.createElement('span');dt.className='mail-date';dt.textContent=mail.date;right.append(dt);}
  const badge=document.createElement('span');badge.className='mail-status is-'+(mail.status||'info');badge.textContent=statusLabels[mail.status]||'Info';
  right.append(badge);top.append(sender,right);
  const subj=document.createElement('h4');subj.textContent=mail.subject||'(No subject)';
  const sum=document.createElement('p');sum.textContent=mail.summary||'';
  card.append(top,subj,sum);
  card.addEventListener('click',()=>openMail(mail,card));
  cards.push(card);list.append(card);
 }
 parent.append(list,viewer);
}
function fileSize(bytes){if(!Number.isFinite(bytes))return '—';if(bytes<1024)return `${bytes} B`;if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;return `${(bytes/(1024*1024)).toFixed(1)} MB`;}
function renderLocalFiles(parent,view){
 parent.classList.add('workspace','local-files-workspace');parent.dataset.layout='local-files';
 const title=document.createElement('h2');title.textContent=view.title||'Your files';parent.append(title);
 if(view.summary){const summary=document.createElement('p');summary.className='workspace-summary';summary.textContent=view.summary;parent.append(summary);}
 const grid=document.createElement('div');grid.className='local-file-grid';const inspector=document.createElement('section');inspector.className='file-inspector';inspector.hidden=true;
 const showPreview=async file=>{if(!window.desktop?.action)return;inspector.hidden=false;inspector.replaceChildren();const loading=document.createElement('p');loading.className='file-preview-loading';loading.textContent='Opening inside UOS…';inspector.append(loading);inspector.scrollIntoView({block:'nearest',behavior:'smooth'});const result=await window.desktop.action('previewLocalFile',{folder:view.folder,name:file.name});inspector.replaceChildren();if(result?.error){const note=document.createElement('p');note.className='file-preview-error';note.textContent=result.error;inspector.append(note);return;}const heading=document.createElement('div');heading.className='file-inspector-heading';const h=document.createElement('h3');h.textContent=result.name;const meta=document.createElement('span');meta.textContent=[result.kind==='image'?'Image':result.format||'Document',fileSize(result.bytes)].join(' · ');heading.append(h,meta);inspector.append(heading);if(result.kind==='image'){const intro=document.createElement('p');intro.className='file-preview-intro';intro.textContent='Here is the image from your folders that you wanted.';const image=document.createElement('img');image.className='file-preview-image';image.src=result.dataUrl;image.alt=result.name;inspector.append(intro,image);}else if(result.kind==='document'){const content=document.createElement('pre');content.className='file-preview-text';content.textContent=result.text||'This document does not contain readable text.';inspector.append(content);if(result.truncated){const note=document.createElement('p');note.className='file-preview-note';note.textContent='Preview shortened to keep UOS responsive.';inspector.append(note);}}};
 for(const file of Array.isArray(view.files)?view.files.slice(0,30):[]){if(!file||typeof file.name!=='string')continue;const card=document.createElement('button');card.type='button';card.className='local-file';card.disabled=file.kind==='folder';card.setAttribute('aria-label',file.kind==='folder'?`${file.name}, folder`:`Open ${file.name} in UOS`);const icon=document.createElement('span');icon.className=`local-file-icon ${file.kind==='folder'?'is-folder':file.preview==='image'?'is-image':'is-document'}`;icon.textContent=file.kind==='folder'?'▰':file.preview==='image'?'▧':String(file.extension||'FILE').slice(0,5);const name=document.createElement('span');name.className='local-file-name';name.textContent=file.name;const detail=document.createElement('span');detail.className='local-file-detail';detail.textContent=file.kind==='folder'?'Folder':`${fileSize(file.bytes)} · ${new Date(file.modifiedAt).toLocaleDateString()}`;card.append(icon,name,detail);if(file.preview)card.addEventListener('click',()=>showPreview(file));else if(file.kind!=='folder')card.title='Preview unavailable for this format.';grid.append(card);}
 parent.append(grid,inspector);
 const first=Array.isArray(view.files)&&view.files.find(file=>file?.preview);if(view.autoPreviewFirst&&first){view.autoPreviewFirst=false;save();setTimeout(()=>showPreview(first),0);}
}

function travelTableView(m){
 if(m.role!=='assistant'||typeof m.text!=='string')return null;
 const rows=m.text.split('\n').map(l=>l.trim()).filter(l=>l.startsWith('|')).map(l=>l.replace(/^\||\|$/g,'').split('|').map(c=>c.trim()));
 const h=rows[0]?.map(c=>c.toLowerCase());if(!h)return null;
 const departure=h.indexOf('departure'),arrival=h.indexOf('arrival'),price=h.indexOf('price'),operator=h.indexOf('operator'),ship=h.indexOf('ship');
 if([departure,arrival,price,operator].some(i=>i<0))return null;
 const items=rows.slice(1).filter(r=>!r.every(c=>/^[-: ]+$/.test(c))).slice(0,16).map(r=>({label:[r[operator],r[ship]].filter(Boolean).join(' · '),departure:r[departure],arrival:r[arrival],price:r[price],detail:'From the earlier answer; date, fare and availability need confirmation.'}));
 return items.length?{kind:'trips',title:'Your travel options',summary:'Compare the options from this answer. Check the source for your travel date before booking.',sections:[{title:'Departures',items}]}:null;
}
function renderBookingConfirmation(parent,booking){
 const card=document.createElement('section');card.className='booking-confirmation';card.setAttribute('aria-live','polite');
 const seal=document.createElement('div');seal.className='booking-seal';seal.setAttribute('aria-hidden','true');seal.textContent='✓';
 const heading=document.createElement('h3');heading.textContent='I booked your ticket';
 const email=document.createElement('p');email.className='booking-email';email.textContent='You can check it in your email.';
 const badge=document.createElement('span');badge.className='booking-demo-badge';badge.textContent='DEMO BOOKING';
 const summary=document.createElement('div');summary.className='booking-summary';
 const route=document.createElement('strong');route.className='booking-route';route.textContent=booking.route||'Your selected trip';summary.append(route);
 const detail=document.createElement('span');detail.textContent=[booking.date,booking.operator,[booking.departure,booking.arrival].filter(Boolean).join(' → '),booking.price].filter(Boolean).join(' · ');summary.append(detail);
 const note=document.createElement('small');note.className='booking-demo-note';note.textContent='Demo only · no real ticket was purchased or email sent.';
 card.append(seal,badge,heading,email,summary,note);parent.append(card);
}
function renderTrips(parent,v,m){
 const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;el.textContent=typeof text==='string'?text:'';return el;};
 const route=node('div','trip-route','');if(v.origin&&v.destination){route.append(node('span','trip-route-place',v.origin),node('span','route-arrow','→'),node('span','trip-route-place',v.destination));}if(v.date)route.append(node('span','trip-date',v.date));if(route.childElementCount)parent.append(route);
 const items=v.sections.slice(0,4).flatMap(section=>Array.isArray(section?.items)?section.items:[]).filter(item=>item&&typeof item.label==='string').slice(0,16);
 const list=node('div','trip-list','');list.setAttribute('aria-label','Travel options');parent.append(list);
 const book=item=>{if(controller||m.bookingConfirmation)return;m.bookingConfirmation={route:v.origin&&v.destination?`${v.origin} → ${v.destination}`:v.title,date:v.date||'',operator:item.label,departure:item.departure||'',arrival:item.arrival||'',price:item.price||''};m.text='I booked your ticket. You can check it in your email.';save();refreshWorkspace();};
 for(const item of items){const card=node('article','trip-card','');card.tabIndex=0;card.setAttribute('role','button');card.setAttribute('aria-label',`Book demo ticket: ${item.label}, ${item.departure||'departure to confirm'}, ${item.price||'price unavailable'}`);
  const top=node('div','trip-card-top','');top.append(node('span','trip-operator',item.label));top.append(node('span','trip-price',item.price||'Price unavailable'));card.append(top);
  const journey=node('div','trip-journey','');const from=node('div','trip-endpoint','');from.append(node('strong','trip-time',item.departure||'—'),node('span','trip-place',v.origin||'Depart'));const line=node('div','trip-line','');line.append(node('span','trip-duration',item.duration||'Duration unavailable'),node('span','trip-track','→'));const to=node('div','trip-endpoint','');to.append(node('strong','trip-time',item.arrival||'—'),node('span','trip-place',v.destination||'Arrive'));journey.append(from,line,to);card.append(journey);
  const meta=node('div','trip-card-meta','');const source=(m.sources||[]).find(candidate=>candidate.id===item.sourceId);if(source){const anchor=link(source,'↗');anchor.className='trip-source-icon';anchor.setAttribute('aria-label','Open travel source');anchor.title='Open travel source';anchor.addEventListener('click',event=>event.stopPropagation());meta.append(anchor);}if(meta.childElementCount)card.append(meta);
  card.addEventListener('click',()=>book(item));card.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();book(item);}});list.append(card);
 }
}
// Fade only the edges that have more content beyond them.
function updateScrollEdges(){
 const overflowing=messagesEl.scrollHeight>messagesEl.clientHeight+4;
 messagesEl.classList.toggle('fade-top',overflowing&&messagesEl.scrollTop>3);
 messagesEl.classList.toggle('fade-bottom',overflowing&&messagesEl.scrollHeight-messagesEl.clientHeight-messagesEl.scrollTop>3);
}
messagesEl.addEventListener('scroll',updateScrollEdges,{passive:true});
messagesEl.addEventListener('toggle',updateScrollEdges,true);
window.addEventListener('resize',updateScrollEdges);
new MutationObserver(updateScrollEdges).observe(messagesEl,{childList:true,subtree:true,characterData:true});
if(typeof ResizeObserver!=='undefined'){const edgesObserver=new ResizeObserver(updateScrollEdges);edgesObserver.observe(messagesEl);edgesObserver.observe(document.querySelector('#main'));}
if(document.fonts?.ready)document.fonts.ready.then(updateScrollEdges);
updateScrollEdges();

function fadePreviousResults(){
 document.querySelectorAll('.results-outgoing').forEach(el=>el.remove());
 if(!messagesEl.children.length||messagesEl.hidden||typeof messagesEl.animate!=='function'||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
 const rect=messagesEl.getBoundingClientRect();if(!rect.width||!rect.height)return;
 const snapshot=messagesEl.cloneNode(true);snapshot.removeAttribute('id');snapshot.removeAttribute('aria-live');snapshot.setAttribute('aria-hidden','true');snapshot.inert=true;snapshot.classList.add('results-outgoing');
 Object.assign(snapshot.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});document.body.append(snapshot);snapshot.scrollTop=messagesEl.scrollTop;
 const exit=snapshot.animate([{opacity:.7,transform:'translateY(0)'},{opacity:0,transform:'translateY(-6px)'}],{duration:160,easing:'ease-out'});exit.finished.then(()=>snapshot.remove(),()=>snapshot.remove());
}

function sendVisualFollowup(text){if(controller)return;prompt.value=text;document.querySelector('#chat-form').requestSubmit();}
const vlog=m=>{try{window.desktop?.voiceLog?.(m);}catch{}};
let voiceRaf=0,voiceSmoothedLevel=0,voiceNoiseFloor=0.0003,voicePeakRef=0.006,voicePreRoll=[],voicePlaySource=null,voicePlayAnalyser=null;
let voiceCommittedText='',voiceInterimText='',voiceLiveInFlight=false,voiceLastLiveAt=0,voiceLastLiveChunks=0,voiceSampleRate=48000,voiceAutoSubmitting=false,voiceSpeechSeq=0,voiceLastCue='',voiceLastCueAt=0;
function renderVoiceTranscript(){
 const combined=[voiceCommittedText,voiceInterimText].filter(Boolean).join(' ').trim();
 if(voiceMode){
  prompt.value=combined;
  resize();
  prompt.scrollTop=prompt.scrollHeight;
 }
 const el=document.querySelector('#voice-transcript');
 if(!el)return;
 if(!combined){
  el.textContent='Start speaking — your words will appear here…';
  el.classList.add('is-empty');
  return;
 }
 el.textContent=combined;
 el.classList.remove('is-empty');
 const box=el.parentElement;
 if(box)box.scrollTop=box.scrollHeight;
}
async function transcribePcmChunks(chunks,sampleRate){
 if(!chunks||!chunks.length)return '';
 const blob=pcmWav(chunks,sampleRate);
 if(blob.size<2000)return '';
 const bytes=new Uint8Array(await blob.arrayBuffer());
 const encoded=bytesToBase64Chunked(bytes);
 const result=window.desktop?.transcribe
  ?await window.desktop.transcribe(encoded,'audio/wav')
  :await fetch('/api/transcribe',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({audio:encoded,contentType:'audio/wav'})}).then(r=>r.json());
 if(result?.error)throw Error(result.error);
 return String(result?.text||'').trim();
}
async function refreshLiveTranscript(sampleRate){
 if(!voiceMode||voiceLiveInFlight||!voiceSpeechAt||!voicePcmChunks.length)return;
 if(voicePcmChunks.length<=voiceLastLiveChunks+4)return;
 voiceLiveInFlight=true;
 voiceLastLiveAt=Date.now();
 voiceLastLiveChunks=voicePcmChunks.length;
 const snap=voicePcmChunks.slice();
 try{
  const text=await transcribePcmChunks(snap,sampleRate);
  if(voiceMode&&text){
   voiceInterimText=text;
   renderVoiceTranscript();
  }
 }catch(err){
  vlog(`liveTranscribe error: ${err?.message||'unknown'}`);
 }finally{
  voiceLiveInFlight=false;
 }
}
async function commitCurrentPhrase(chunks,sampleRate){
 if(!chunks||!chunks.length)return;
 try{
  const text=await transcribePcmChunks(chunks,sampleRate);
  if(text){
   voiceCommittedText=[voiceCommittedText,text].filter(Boolean).join(' ').trim();
   voiceInterimText='';
   renderVoiceTranscript();
   vlog(`phrase committed textLen=${text.length}`);
  }
 }catch(err){
  vlog(`commitPhrase error: ${err?.message||'unknown'}`);
  document.querySelector('#voice-status').textContent=err?.message||'Could not transcribe that part.';
 }
}
async function finishVoiceAndSend({ keepVoice = false } = {}){
 const doneBtn=document.querySelector('#voice-end');
 if(doneBtn)doneBtn.disabled=true;
 const remainingChunks=voiceSpeechAt&&voicePcmChunks.length?voicePcmChunks.slice():[];
 const sr=voiceSampleRate||voiceContext?.sampleRate||48000;
 clearInterval(voiceTimer);voiceTimer=null;
 clearPcmCapture();
 stopOrbLoop();
 if(remainingChunks.length){
  status.textContent='Finishing transcription…';
  try{
   const tail=await transcribePcmChunks(remainingChunks,sr);
   if(tail){
    voiceCommittedText=[voiceCommittedText,tail].filter(Boolean).join(' ').trim();
    voiceInterimText='';
    renderVoiceTranscript();
   }
  }catch(err){
   vlog(`finishVoice transcribe error: ${err?.message||'unknown'}`);
  }
 }
 const finalText=(prompt.value||[voiceCommittedText,voiceInterimText].filter(Boolean).join(' ')).trim();
 voiceCommittedText='';voiceInterimText='';voiceSpeechAt=0;voiceSilenceAt=0;voiceLastLiveChunks=0;
 if(!keepVoice)stopVoice();
 if(doneBtn)doneBtn.disabled=false;
 if(finalText){
  vlog(`finishVoiceAndSend sending len=${finalText.length} keepVoice=${keepVoice}`);
  voiceAutoSubmitting=true;
  try{sendVisualFollowup(finalText);}finally{voiceAutoSubmitting=false;}
 }else if(keepVoice&&voiceMode){
  status.textContent='';
  startVoiceCapture();
 }else{
  status.textContent='I didn’t hear anything to send. Click the mic and try again.';
 }
}
function resetOrbVisual(){
 const form=document.querySelector('#chat-form');
 if(form){form.style.setProperty('--voice-level','0');form.style.setProperty('--voice-jitter','0');}
 const orb=document.querySelector('.voice-orb');
 if(!orb)return;
 orb.style.setProperty('--orb-scale','1');
 orb.style.setProperty('--orb-bright','1');
 orb.style.setProperty('--orb-sat','1');
 orb.style.setProperty('--orb-glow','0px');
 orb.style.setProperty('--orb-glow-outer','0px');
 orb.querySelectorAll('.voice-wave i').forEach(bar=>{bar.style.setProperty('--bar-h','6px');bar.style.setProperty('--bar-op','0.42');});
}
function applyOrbLevel(level,freqBins){
 const clamped=Math.max(0,Math.min(1,level));
 const form=document.querySelector('#chat-form');
 if(form){
  form.style.setProperty('--voice-level',clamped.toFixed(3));
 }
 const orb=document.querySelector('.voice-orb');
 if(!orb)return;
 const scale=(1+clamped*0.22).toFixed(3);
 const bright=(1+clamped*0.24).toFixed(3);
 const sat=(1+clamped*0.38).toFixed(3);
 const glow=Math.round(clamped*60)+'px';
 const glowOuter=Math.round(clamped*92)+'px';
 orb.style.setProperty('--orb-scale',scale);
 orb.style.setProperty('--orb-bright',bright);
 orb.style.setProperty('--orb-sat',sat);
 orb.style.setProperty('--orb-glow',glow);
 orb.style.setProperty('--orb-glow-outer',glowOuter);
 const bars=orb.querySelectorAll('.voice-wave i');
 const weights=[0.45,0.70,0.92,1.0,0.92,0.70,0.45];
 bars.forEach((bar,idx)=>{
  if(clamped<0.012){
   bar.style.setProperty('--bar-h','6px');
   bar.style.setProperty('--bar-op','0.42');
   return;
  }
  const binVal=freqBins?freqBins[idx]:clamped;
  const h=Math.round(6+Math.min(1,clamped*0.68+binVal*0.52)*58*weights[idx]);
  const op=(0.46+Math.min(0.54,clamped*0.7)).toFixed(2);
  bar.style.setProperty('--bar-h',h+'px');
  bar.style.setProperty('--bar-op',op);
 });
}
function stopOrbLoop(){if(voiceRaf){cancelAnimationFrame(voiceRaf);voiceRaf=0;}voiceSmoothedLevel=0;resetOrbVisual();}
function startOrbLoop(getActiveAnalyser,isPlayback=false){
 stopOrbLoop();
 const timeBuf=new Float32Array(1024);
 const freqBuf=new Uint8Array(128);
 const tick=()=>{
  if(!voiceMode){stopOrbLoop();return;}
  const analyser=getActiveAnalyser();
  if(!analyser){resetOrbVisual();voiceRaf=requestAnimationFrame(tick);return;}
  analyser.getFloatTimeDomainData(timeBuf);
  let sum=0;
  for(let i=0;i<timeBuf.length;i++)sum+=timeBuf[i]*timeBuf[i];
  const rms=Math.sqrt(sum/timeBuf.length);
  let raw=0;
  if(isPlayback){
   raw=rms<=0.003?0:Math.min(1,Math.pow((rms-0.003)/0.12,0.7));
  }else{
   const gate=Math.max(0.00055,voiceNoiseFloor*2.15);
   if(rms>gate){
    voicePeakRef=Math.min(0.25,Math.max(voicePeakRef*0.996,rms*1.15,gate*4));
    const span=Math.max(0.002,voicePeakRef-gate);
    raw=Math.min(1,Math.pow((rms-gate)/span,0.68));
   }else{
    voicePeakRef=Math.max(0.004,voicePeakRef*0.999);
   }
  }
  const alpha=raw>voiceSmoothedLevel?0.46:0.17;
  voiceSmoothedLevel=voiceSmoothedLevel+(raw-voiceSmoothedLevel)*alpha;
  if(voiceSmoothedLevel<0.01)voiceSmoothedLevel=0;
  let bands=null;
  if(voiceSmoothedLevel>0){
   analyser.getByteFrequencyData(freqBuf);
   const indices=[2,5,9,14,20,28,38];
   bands=indices.map(b=>Math.min(1,Math.max(0,(freqBuf[Math.min(freqBuf.length-1,b)]-20)/170)));
  }
  applyOrbLevel(voiceSmoothedLevel,bands);
  voiceRaf=requestAnimationFrame(tick);
 };
 voiceRaf=requestAnimationFrame(tick);
}
function bytesToBase64Chunked(bytes){
 const chunks=[];
 for(let i=0;i<bytes.length;i+=0x8000)chunks.push(String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000)));
 return btoa(chunks.join(''));
}
function cleanSpokenText(raw){
 return cleanInlineCitations(String(raw||''))
  .replace(/https?:\/\/\S+/g,'')
  .replace(/[*_`#>~]/g,'')
  .replace(/\s+/g,' ')
  .trim();
}
let voiceCueEpoch=0,voiceCueInFlight=false,voiceActivePlayback=null,voiceActiveResolve=null;
function finishActivePlayback(){
 if(voiceActiveResolve){const r=voiceActiveResolve;voiceActiveResolve=null;voiceActivePlayback=null;r();}
}
function stopVoicePlayback(){
 voiceSpeechSeq++;
 voiceCueEpoch++;
 voiceCueInFlight=false;
 try{voiceAudio?.pause();}catch{}
 if(voiceAudio?.src)try{URL.revokeObjectURL(voiceAudio.src);}catch{}
 voiceAudio=null;
 finishActivePlayback();
 try{voicePlaySource?.disconnect();voicePlayAnalyser?.disconnect();}catch{}
 voicePlaySource=null;voicePlayAnalyser=null;
}
async function playSpokenAudio(text,{isCue=false}={}){
 const spoken=cleanSpokenText(text).slice(0,isCue?120:1200);
 if(!voiceMode||!spoken)return;
 if(isCue){
  if(voiceAudio||voiceCueInFlight||!controller)return;
  voiceCueInFlight=true;
 }else{
  voiceCueEpoch++;
 }
 const myCueEpoch=voiceCueEpoch;
 const seq=isCue?voiceSpeechSeq:++voiceSpeechSeq;
 try{
  if(!isCue)status.textContent='Speaking…';
  const data=window.desktop?.speak?await window.desktop.speak(spoken):await fetch('/api/voice',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({text:spoken})}).then(r=>r.json());
  if(isCue){
   voiceCueInFlight=false;
   if(!voiceMode||myCueEpoch!==voiceCueEpoch||!controller||voiceAudio)return;
  }else{
   if(voiceActivePlayback)await voiceActivePlayback;
   if(!voiceMode||seq!==voiceSpeechSeq)return;
  }
  if(data?.error)throw Error(data.error);
  const audio=new Audio(URL.createObjectURL(new Blob([Uint8Array.from(atob(data.audio),c=>c.charCodeAt(0))],{type:data.contentType||'audio/mpeg'})));
  voiceAudio=audio;
  voiceActivePlayback=new Promise(resolve=>{voiceActiveResolve=resolve;});
  try{
   if(voiceContext){
    if(voiceContext.state==='suspended')await voiceContext.resume();
    voicePlayAnalyser=voiceContext.createAnalyser();
    voicePlayAnalyser.fftSize=1024;
    voicePlayAnalyser.minDecibels=-90;
    voicePlayAnalyser.maxDecibels=-15;
    voicePlaySource=voiceContext.createMediaElementSource(audio);
    voicePlaySource.connect(voicePlayAnalyser);
    voicePlayAnalyser.connect(voiceContext.destination);
    startOrbLoop(()=>voicePlayAnalyser,true);
   }
  }catch{voicePlayAnalyser=null;voicePlaySource=null;}
  audio.onerror=()=>{
   try{voicePlaySource?.disconnect();voicePlayAnalyser?.disconnect();}catch{}
   voicePlaySource=null;voicePlayAnalyser=null;
   URL.revokeObjectURL(audio.src);
   if(voiceAudio===audio)voiceAudio=null;
   finishActivePlayback();
  };
  audio.onended=()=>{
   try{voicePlaySource?.disconnect();voicePlayAnalyser?.disconnect();}catch{}
   voicePlaySource=null;voicePlayAnalyser=null;
   URL.revokeObjectURL(audio.src);
   if(voiceAudio===audio)voiceAudio=null;
   finishActivePlayback();
   if(!isCue){
    resetOrbVisual();
    status.textContent='';
    if(voiceMode&&!controller){
     prompt.value='';resize();
     startVoiceCapture();
    }
   }
  };
  await audio.play();
 }catch(err){
  if(isCue)voiceCueInFlight=false;
  vlog(`playSpokenAudio error: ${err?.name||'Error'}: ${err?.message||'unknown'}`);
  if(voiceAudio)voiceAudio=null;
  finishActivePlayback();
  if(!isCue){
   status.textContent='';
   if(voiceMode&&!controller)startVoiceCapture();
  }
 }
}
function speakProgressCue(label){
 const clean=String(label||'').replace(/[.…]+$/,'').trim();
 if(!voiceMode||!clean)return;
 const now=Date.now();
 if(clean===voiceLastCue||now-voiceLastCueAt<1800)return;
 voiceLastCue=clean;
 voiceLastCueAt=now;
 playSpokenAudio(clean,{isCue:true});
}
async function speakInVoice(text){
 return playSpokenAudio(text,{isCue:false});
}
function clearPcmCapture(){try{voicePcmNode?.disconnect();voicePcmSink?.disconnect();}catch{}voicePcmNode=null;voicePcmSink=null;voicePcmChunks=[];voicePreRoll=[];}
function showVoicePanel(){
 const form=document.querySelector('#chat-form'),panel=document.querySelector('#voice-panel'),btn=document.querySelector('#voice-mode');
 if(panel)panel.hidden=true;
 if(!form)return;
 form.hidden=false;
 form.classList.remove('is-leaving');
 form.classList.add('is-voice-active');
 prompt.placeholder='Listening… speak now, then press ↑ to send';
 if(btn){btn.disabled=false;btn.title='Stop voice mode';}
}
function hideVoicePanel(){
 const form=document.querySelector('#chat-form'),panel=document.querySelector('#voice-panel'),btn=document.querySelector('#voice-mode');
 btn?.classList.remove('is-activating');
 if(panel){panel.hidden=true;panel.classList.remove('is-entering','is-leaving');}
 if(form){
  form.hidden=false;
  form.classList.remove('is-voice-active','is-leaving');
  form.style.setProperty('--voice-level','0');
  form.style.setProperty('--voice-jitter','0');
 }
 prompt.placeholder='What can I take off your mind?';
 if(btn)btn.title='Voice mode';
}
function stopVoice(){voiceMode=false;stopOrbLoop();stopVoicePlayback();window.desktop?.setMicrophoneActive?.(false);clearInterval(voiceTimer);voiceTimer=null;try{voiceRecorder?.stop();}catch{}voiceRecorder=null;clearPcmCapture();voiceChunks=[];voiceCommittedText='';voiceInterimText='';voiceLiveInFlight=false;voiceLastLiveChunks=0;renderVoiceTranscript();voiceStream?.getTracks().forEach(track=>track.stop());voiceStream=null;voiceContext?.close().catch(()=>{});voiceContext=null;voiceSource=null;voiceAnalyser=null;voiceTranscribing=false;document.querySelector('.voice-orb')?.classList.remove('listening','speaking');hideVoicePanel();const button=document.querySelector('#voice-mode');button.disabled=false;button.setAttribute('aria-label','Start voice mode');button.setAttribute('aria-pressed','false');}
function microphoneError(error){if(error?.name==='NotFoundError'||error?.name==='DevicesNotFoundError')return 'No microphone was found. Connect a microphone and try again.';if(error?.name==='NotAllowedError'||error?.name==='PermissionDeniedError')return 'Microphone access was denied. Allow it in Windows microphone privacy settings, then try again.';if(error?.name==='NotReadableError'||error?.name==='TrackStartError')return 'The microphone is busy in another app. Close that app and try again.';const detail=String(error?.message||'').replace(/[\r\n]+/g,' ').slice(0,140);return `Microphone capture failed${error?.name?` (${error.name})`:''}${detail?`: ${detail}`:''}.`;}
function pcmWav(chunks,sampleRate){
 const count=chunks.reduce((n,chunk)=>n+chunk.length,0),source=new Float32Array(count);
 let offset=0,peak=0;
 for(const chunk of chunks){
  source.set(chunk,offset);offset+=chunk.length;
  for(let i=0;i<chunk.length;i++){const a=Math.abs(chunk[i]);if(a>peak)peak=a;}
 }
 const gain=peak>0.0002&&peak<0.55?Math.min(45,0.65/peak):1;
 const rate=16000,length=Math.max(1,Math.floor(source.length*rate/sampleRate)),buffer=new ArrayBuffer(44+length*2),view=new DataView(buffer),text=(at,value)=>{for(let i=0;i<value.length;i++)view.setUint8(at+i,value.charCodeAt(i));};
 text(0,'RIFF');view.setUint32(4,36+length*2,true);text(8,'WAVE');text(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,length*2,true);
 for(let i=0;i<length;i++){
  const rawSample=(source[Math.min(source.length-1,Math.floor(i*sampleRate/rate))]||0)*gain;
  const sample=Math.max(-1,Math.min(1,rawSample));
  view.setInt16(44+i*2,sample<0?sample*32768:sample*32767,true);
 }
 vlog(`pcmWav encoded samples=${length} peak=${peak.toFixed(5)} gain=${gain.toFixed(1)}x`);
 return new Blob([buffer],{type:'audio/wav'});
}
async function transcribeVoiceBlob(blob){
 if(!voiceMode)return;
 vlog(`transcribeVoiceBlob size=${blob.size} type=${blob.type||'unknown'} speechAt=${voiceSpeechAt}`);
 if(blob.size<2400||!voiceSpeechAt){vlog(`transcribeVoiceBlob skipped reason=${blob.size<2400?'size<2400':'no_speech_detected'}`);setTimeout(startVoiceCapture,180);return;}
 voiceTranscribing=true;clearInterval(voiceTimer);voiceTimer=null;stopOrbLoop();
 document.querySelector('.voice-orb')?.classList.remove('listening');
 document.querySelector('#voice-status').textContent='Transcribing…';
 try{
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const encoded=bytesToBase64Chunked(bytes),contentType=(blob.type.split(';')[0]||'audio/wav');
  const result=window.desktop?.transcribe?await window.desktop.transcribe(encoded,contentType):await fetch('/api/transcribe',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({audio:encoded,contentType})}).then(r=>r.json());
  if(result.error){vlog(`transcribeVoiceBlob result error: ${result.error}`);throw Error(result.error);}
  const transcript=String(result.text||'').trim();
  if(!transcript){vlog('transcribeVoiceBlob empty transcript');throw Error('I didn’t catch that. Please try again.');}
  vlog(`transcribeVoiceBlob ok textLen=${transcript.length}`);
  document.querySelector('#voice-status').textContent=transcript;
  voiceTranscribing=false;
  sendVisualFollowup(transcript);
 }catch(error){
  vlog(`transcribeVoiceBlob catch: ${error?.message||'unknown'}`);
  voiceTranscribing=false;
  document.querySelector('#voice-status').textContent=error.message||'I couldn’t hear that clearly. Please try again.';
  if(voiceMode)setTimeout(startVoiceCapture,900);
 }
}
function startVoiceCapture(){
 if(!voiceMode||!voiceStream||controller||voiceAudio||voicePcmNode||voiceTranscribing||!voiceContext||!voiceSource)return;
 if(voiceContext.state==='suspended')voiceContext.resume().catch(()=>{});
 voicePcmChunks=[];voicePreRoll=[];voiceSpeechAt=0;voiceSilenceAt=0;voiceLastLiveAt=0;voiceLastLiveChunks=0;
 const sampleRate=voiceContext.sampleRate||48000;
 voiceSampleRate=sampleRate;
 const maxPreRollChunks=Math.max(4,Math.ceil((sampleRate*0.35)/2048));
 const inChannels=Math.max(1,Math.min(2,voiceSource.channelCount||2));
 voicePcmNode=voiceContext.createScriptProcessor(2048,inChannels,1);
 voicePcmSink=voiceContext.createGain();
 voicePcmSink.gain.value=0.00001;
 const started=Date.now();
 let windowPeakRms=0,calibLogged=false;
 voicePcmNode.onaudioprocess=e=>{
  if(!voiceMode)return;
  const nCh=e.inputBuffer.numberOfChannels||1;
  const len=e.inputBuffer.length;
  const copy=new Float32Array(len);
  if(nCh===1){
   copy.set(e.inputBuffer.getChannelData(0));
  }else{
   const c0=e.inputBuffer.getChannelData(0),c1=e.inputBuffer.getChannelData(1);
   for(let i=0;i<len;i++)copy[i]=(c0[i]+c1[i])*0.5;
  }
  let sum=0;
  for(let i=0;i<len;i++)sum+=copy[i]*copy[i];
  const rms=Math.sqrt(sum/len);
  if(rms>windowPeakRms)windowPeakRms=rms;
  const now=Date.now();
  if(now-started<220&&!voiceSpeechAt){
   voiceNoiseFloor=Math.max(0.00008,Math.min(0.02,voiceNoiseFloor*0.6+rms*0.4));
   voicePreRoll.push(copy);
   if(voicePreRoll.length>maxPreRollChunks)voicePreRoll.shift();
   return;
  }
  if(!calibLogged){calibLogged=true;vlog(`mic calibrated floor=${voiceNoiseFloor.toFixed(5)} rms=${rms.toFixed(5)}`);}
  const threshold=Math.max(0.00065,voiceNoiseFloor*2.5);
  if(rms>=threshold){
   if(!voiceSpeechAt){
    voiceSpeechAt=now;
    voicePcmChunks=voicePreRoll.slice();
    voicePreRoll=[];
    vlog(`speech onset rms=${rms.toFixed(5)} floor=${voiceNoiseFloor.toFixed(5)} thr=${threshold.toFixed(5)}`);
   }
   voiceSilenceAt=0;
   voicePcmChunks.push(copy);
  }else if(voiceSpeechAt){
   voicePcmChunks.push(copy);
   if(!voiceSilenceAt)voiceSilenceAt=now;
  }else{
   voiceNoiseFloor=Math.max(0.00008,Math.min(0.02,voiceNoiseFloor*0.94+rms*0.06));
   voicePreRoll.push(copy);
   if(voicePreRoll.length>maxPreRollChunks)voicePreRoll.shift();
  }
 };
 voiceSource.connect(voicePcmNode);
 voicePcmNode.connect(voicePcmSink);
 voicePcmSink.connect(voiceContext.destination);
 const orb=document.querySelector('.voice-orb');
 orb.classList.remove('speaking');
 orb.classList.add('listening');
 document.querySelector('#voice-status').textContent='Listening… Click Done to send';
 startOrbLoop(()=>voiceAnalyser,false);
 vlog(`startVoiceCapture pcm16k ready sampleRate=${sampleRate} state=${voiceContext.state}`);
 let ticks=0;
 voiceTimer=setInterval(()=>{
  if(!voiceMode||!voicePcmNode)return;
  ticks++;
  const now=Date.now();
  if(ticks%20===0&&!voiceSpeechAt){vlog(`mic idle peakRms=${windowPeakRms.toFixed(5)} floor=${voiceNoiseFloor.toFixed(5)}`);windowPeakRms=0;}
  if(voiceSpeechAt){
   const spokenMs=now-voiceSpeechAt;
   const silentMs=voiceSilenceAt?now-voiceSilenceAt:0;
   if(now-voiceLastLiveAt>=1400&&spokenMs>=450){
    refreshLiveTranscript(sampleRate);
   }
   if((silentMs>=1100&&spokenMs>=320)||spokenMs>=16000){
    const phraseChunks=voicePcmChunks.slice();
    clearInterval(voiceTimer);voiceTimer=null;
    clearPcmCapture();
    stopOrbLoop();
    voiceSpeechAt=0;
    voiceSilenceAt=0;
    voiceLastLiveChunks=0;
    commitCurrentPhrase(phraseChunks,sampleRate).then(()=>{
     if(!voiceMode)return;
     const finalText=(prompt.value||[voiceCommittedText,voiceInterimText].filter(Boolean).join(' ')).trim();
     voiceCommittedText='';voiceInterimText='';
     if(finalText){
      vlog(`autoSendVoiceTurn len=${finalText.length}`);
      voiceAutoSubmitting=true;
      try{sendVisualFollowup(finalText);}finally{voiceAutoSubmitting=false;}
     }else{
      startVoiceCapture();
     }
    });
   }
  }else if(now-started>30000&&!voiceCommittedText){
   document.querySelector('#voice-status').textContent='Still listening. Speak now and click Done when ready.';
  }
 },100);
}
async function startVoice(){const button=document.querySelector('#voice-mode');vlog('startVoice begin');if(!navigator.mediaDevices?.getUserMedia){vlog('startVoice unsupported');status.textContent='Voice input is not available in this version.';return;}button.disabled=true;status.textContent='Opening microphone…';let stream,permissionTimer,micTimedOut=false;try{if(window.desktop?.requestMicrophonePermission){const allowed=await window.desktop.requestMicrophonePermission();vlog(`requestMicrophonePermission -> ${allowed}`);if(!allowed){status.textContent='Microphone access was not allowed.';button.disabled=false;return;}}const access=await window.desktop?.microphoneStatus?.();vlog(`microphoneStatus -> ${access}`);if(access==='denied'||access==='restricted'){status.textContent='Windows is blocking microphone access. Turn on Settings → Privacy & security → Microphone → Let desktop apps access your microphone, then try again.';button.disabled=false;return;}window.desktop?.setMicrophoneActive?.(true);vlog('calling getUserMedia');const openMic=()=>navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:true}}).catch(()=>navigator.mediaDevices.getUserMedia({audio:true}));const media=openMic();media.then(late=>{if(micTimedOut)late.getTracks().forEach(track=>track.stop());}).catch(()=>{});stream=await Promise.race([media,new Promise((_,reject)=>{permissionTimer=setTimeout(()=>{micTimedOut=true;reject(Object.assign(Error('Microphone took too long to open. Check your Windows microphone device and try again.'),{name:'NotReadableError'}));},15000);})]);clearTimeout(permissionTimer);const tracks=stream.getAudioTracks();const t0=tracks[0];vlog(`getUserMedia opened tracks=${tracks.length} state=${t0?.readyState} muted=${t0?.muted} label=${t0?.label||'none'}`);voiceStream=stream;voiceMode=true;voiceCommittedText='';voiceInterimText='';voiceLiveInFlight=false;renderVoiceTranscript();voiceNoiseFloor=0.0003;voicePeakRef=0.005;status.textContent='';voiceContext=new AudioContext();if(voiceContext.state==='suspended'){try{await voiceContext.resume();}catch{}}voiceSource=voiceContext.createMediaStreamSource(stream);voiceAnalyser=voiceContext.createAnalyser();voiceAnalyser.fftSize=1024;voiceAnalyser.minDecibels=-95;voiceAnalyser.maxDecibels=-25;voiceAnalyser.smoothingTimeConstant=0.62;voiceSource.connect(voiceAnalyser);showVoicePanel();button.setAttribute('aria-label','Voice mode active');button.setAttribute('aria-pressed','true');startVoiceCapture();}catch(error){vlog(`startVoice catch ${error?.name||'Error'}: ${error?.message||'unknown'}`);clearTimeout(permissionTimer);window.desktop?.setMicrophoneActive?.(false);stream?.getTracks().forEach(track=>track.stop());voiceStream=null;voiceMode=false;button.disabled=false;status.textContent=microphoneError(error);}}
document.querySelector('#voice-mode').addEventListener('click',()=>{if(voiceMode)stopVoice();else startVoice();});
document.querySelector('#voice-end').addEventListener('click',finishVoiceAndSend);
document.querySelector('#voice-cancel')?.addEventListener('click',stopVoice);
let welcomeStarted=false,welcomePrepared=false;
window.UtopiaChat={prepareWelcome(){welcomePrepared=true;welcome.hidden=true;if(sessionBriefingEl)sessionBriefingEl.hidden=true;if(sessionEndedBarEl)sessionEndedBarEl.hidden=true;messagesEl.replaceChildren();messagesEl.hidden=false;messagesEl.classList.add('is-preparing');document.body.classList.add('has-conversation','interface-crafting');},welcome(){if(welcomeStarted)return;let seen=false;try{seen=localStorage.getItem('uos.welcome.v2')==='seen';}catch{}if(seen){welcomeStarted=true;return;}welcomeStarted=true;const reveal=()=>{messages.push({role:'assistant',welcome:true,text:'Welcome to UOS. I can help you organise work, explore ideas, research questions and take care of everyday plans — all from one place. What would you like to do first?',view:{kind:'reply',title:'',sections:[],followups:[]}});save();try{localStorage.setItem('uos.welcome.v2','seen');}catch{}refreshWorkspace();};const delay=welcomePrepared?240:0;welcomePrepared=false;window.setTimeout(reveal,delay);},resetWelcome(){welcomeStarted=false;welcomePrepared=false;}};
function visualIcon(name,cls='visual-icon'){
 const img=document.createElement('img');img.src='assets/icon-'+name+'.svg';img.alt='';img.className=cls;img.setAttribute('aria-hidden','true');return img;
}
function renderOverview(parent,m){
 parent.classList.add('workspace','reply-workspace');parent.dataset.layout='reply';
 const body=document.createElement('div');body.className='reply-copy';if(m.welcome){const p=document.createElement('p');p.className='welcome-copy';p.setAttribute('aria-label',m.text);let word=0;for(const token of m.text.split(/(\s+)/)){if(/^\s+$/.test(token)){p.append(document.createTextNode(token));continue;}const span=document.createElement('span');span.className='welcome-word';span.style.setProperty('--word',word++);span.setAttribute('aria-hidden','true');span.textContent=token;p.append(span);}body.append(p);}else appendAnswer(body,m.text,m.sources||[]);parent.append(body);
}
function visualFolder(content,m){
 const shell=document.createElement('section');shell.className='visual-folder';
 const tabs=document.createElement('div');tabs.className='folder-tabs';tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','Explore this result');
 const body=document.createElement('div');body.className='folder-body';const art=document.createElement('div');art.className='folder-art';const kind=m.view?.kind||(content.dataset.layout||'overview');art.append(visualIcon(kind==='trips'?'ticket':kind==='plan'?'compass':kind==='checklist'?'note':'spark','folder-illustration'));body.append(art);
 const panels=[content,document.createElement('div'),document.createElement('div')];
 panels[1].className='folder-details';const detailsTitle=document.createElement('h2');detailsTitle.textContent='A closer look.';panels[1].append(detailsTitle);
 m.text.split(/\n\n+/).filter(Boolean).forEach((block,index)=>{const d=document.createElement('details');d.className='detail-note';const label=document.createElement('summary');label.textContent=index===0?'The answer':`More detail · ${index+1}`;const p=document.createElement('div');appendAnswer(p,block,m.sources||[]);d.append(label,p);panels[1].append(d);});
 panels[2].className='folder-next';const nextTitle=document.createElement('h2');nextTitle.textContent='Where next?';panels[2].append(nextTitle);
 const followups=Array.isArray(m.view?.followups)&&m.view.followups.length?m.view.followups.slice(0,3):['Turn this into a practical plan','Show me the alternatives','Help me choose the next step'];
 followups.filter(t=>typeof t==='string').forEach(t=>{const b=document.createElement('button');b.type='button';b.className='next-step-card';b.append(visualIcon('cursor'));const span=document.createElement('span');span.textContent=t;b.append(span);b.addEventListener('click',()=>sendVisualFollowup(t));panels[2].append(b);});
 const uid='result-'+Math.random().toString(36).slice(2);
 const buttons=[];function activate(index,focus=false){panels.forEach((p,i)=>{p.hidden=i!==index;buttons[i].setAttribute('aria-selected',String(i===index));buttons[i].tabIndex=i===index?0:-1;});if(focus)buttons[index].focus();updateScrollEdges();}
 ['Explore','Details','Next steps'].forEach((label,i)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.setAttribute('role','tab');b.id=uid+'-tab-'+i;b.setAttribute('aria-controls',uid+'-panel-'+i);b.addEventListener('click',()=>activate(i));b.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();activate(e.key==='Home'?0:e.key==='End'?2:(i+(e.key==='ArrowRight'?1:2))%3,true);});buttons.push(b);tabs.append(b);const panel=panels[i];panel.id=uid+'-panel-'+i;panel.setAttribute('role','tabpanel');panel.setAttribute('aria-labelledby',b.id);panel.tabIndex=0;body.append(panel);});
 shell.append(tabs,body);activate(0);return shell;
}

window.addEventListener('utopia:resume',async event=>{
 if(controller||!window.desktop?.action)return;
 try{const task=await window.desktop.action('taskInput',event.detail?.id);if(task.error||!task.input)throw Error();messages.push({role:'user',text:'Continue: '+task.goal,requestId:task.input.requestId});refreshWorkspace();save();await submitRequest(task.input);}catch{status.textContent='That saved task could not be opened.';}
});

