(()=>{const $=s=>document.querySelector(s),native=!!window.desktop?.action;let overview,consentShown=false;
 const SETUP_DISMISSED_KEY='uos.setup.dismissed.v1';
 const menu=$('#main-menu'),menuButton=$('#menu-button');function closeMenu(){menu.hidden=true;menuButton.setAttribute('aria-expanded','false');}menuButton.addEventListener('click',()=>{menu.hidden=!menu.hidden;menuButton.setAttribute('aria-expanded',String(!menu.hidden));if(!menu.hidden)refresh();});document.addEventListener('click',e=>{if(!e.target.closest('.menu-wrap'))closeMenu();});menu.addEventListener('click',e=>{if(e.target.closest('button,a')&&!e.target.closest('#setup-widget'))closeMenu();});document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenu();});
 function clock(){const now=new Date();const today=$('#today');if(today){today.textContent=now.toLocaleDateString(undefined,{weekday:'long',month:'long',day:'numeric'});today.dateTime=now.toISOString().slice(0,10);}const localTime=$('#local-time');if(localTime)localTime.textContent=now.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});}clock();setInterval(clock,60000);
 const row=(title,detail)=>{const el=document.createElement('div');el.className='context-item';const h=document.createElement('strong');h.textContent=title;const p=document.createElement('p');p.textContent=detail;el.append(h,p);return el;};const btn=(label,callback)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',callback);return b;};
 const setupWidget=$('#setup-widget'),setupStatus=$('#setup-status');
 const message=text=>{if(setupStatus)setupStatus.textContent=text;};
 const isDismissed=()=>{try{return localStorage.getItem(SETUP_DISMISSED_KEY)==='1';}catch{return false;}};
 const setDismissed=val=>{try{if(val)localStorage.setItem(SETUP_DISMISSED_KEY,'1');else localStorage.removeItem(SETUP_DISMISSED_KEY);}catch{}};
 function openSetup(){setDismissed(false);if(menu){menu.hidden=false;menuButton?.setAttribute('aria-expanded','true');}refresh();}
 async function call(action,value){const r=await window.desktop.action(action,value);if(r?.error)throw Error(r.error);return r;}
 async function run(action,value){try{const r=await call(action,value);await refresh();return r;}catch(e){message(e.message||'That didn’t work just now. Please try again.');return null;}}
 $('#connections')?.addEventListener('click',openSetup);$('#add-context')?.addEventListener('click',openSetup);$('#setup-close')?.addEventListener('click',()=>{setDismissed(true);if(setupWidget)setupWidget.hidden=true;});
 $('#your-day')?.addEventListener('click',()=>{$('#day-dialog').showModal();refresh();});document.querySelectorAll('.dialog-close').forEach(b=>b.addEventListener('click',()=>b.closest('dialog').close()));
 const nvidiaKeyButton=$('#nvidia-key'),nvidiaKeyDialog=$('#nvidia-key-dialog');if(nvidiaKeyButton&&nvidiaKeyDialog){nvidiaKeyButton.addEventListener('click',()=>{$('#nvidia-key-status').textContent='';$('#nvidia-key-input').value='';nvidiaKeyDialog.showModal();});$('#nvidia-key-save').addEventListener('click',async()=>{const status=$('#nvidia-key-status');try{const result=await window.desktop?.setNvidiaKey($('#nvidia-key-input').value);if(result?.error)throw Error(result.error);$('#nvidia-key-input').value='';status.textContent='Saved encrypted on this device.';}catch(error){status.textContent=error.message||'Could not save the key.';}});$('#nvidia-key-clear').addEventListener('click',async()=>{const status=$('#nvidia-key-status');try{const result=await window.desktop?.clearNvidiaKey();if(result?.error)throw Error(result.error);$('#nvidia-key-input').value='';status.textContent='Device key removed.';}catch(error){status.textContent=error.message||'Could not remove the key.';}});}
 $('#fullscreen')?.addEventListener('click',()=>{if(window.desktop)window.desktop.toggleFullscreen();else if(document.fullscreenElement)document.exitFullscreen();else document.documentElement.requestFullscreen().catch(()=>{});});$('#close')?.addEventListener('click',()=>window.desktop?.close());
 $('#your-work')?.addEventListener('click',async()=>{const list=$('#work-list');list.replaceChildren();$('#work-dialog').showModal();try{const tasks=await call('tasks');if(!Array.isArray(tasks)||!tasks.length){list.append(row('A fresh start.','Your requests will appear here as you work.'));return;}for(const task of tasks.slice(0,12)){const label=task.status==='completed'?'Finished':task.status==='running'?'In progress':task.status==='paused'?'Paused':'Needs attention';const el=row(task.goal,label+(task.note?' · '+task.note:''));if(task.status!=='running'&&task.status!=='planning')el.append(btn(task.status==='completed'?'View result':'Continue',()=>{$('#work-dialog').close();window.dispatchEvent(new CustomEvent('utopia:resume',{detail:{id:task.id}}));}));list.append(el);}}catch{list.append(row('Could not load your work.','Please try again.'));}});
 if(!native){if($('#your-work'))$('#your-work').hidden=true;$('#close').hidden=true;$('#add-reminder').hidden=true;if($('#connections'))$('#connections').hidden=true;$('#attention-list').append(row('Nothing here yet.','Your reminders will appear here when you connect Utopia to your computer.'));return;}
 $('#desktop-download').hidden=true;
 async function refresh(){try{overview=await call('overview');render(overview);}catch{}}
 function render(data){
  if(data.connection?.consentRequired&&!consentShown){consentShown=true;if(window.UtopiaIntro)window.UtopiaIntro.offer();else $('#consent-dialog').showModal();}
  if(data.connection?.consented)window.UtopiaIntro?.connected();
  const attention=$('#attention-list');attention.replaceChildren();const reminders=data.reminders.filter(r=>!r.done).sort((a,b)=>Date.parse(a.dueAt)-Date.parse(b.dueAt));
  for(const reminder of reminders){const el=row(reminder.title,new Date(reminder.dueAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}));el.append(btn('Done',()=>run('completeReminder',{id:reminder.id,done:true})));attention.append(el);}
  if(!reminders.length)attention.append(row('A little breathing room.','Nothing to remember just now.'));
  const nudge=$('#gentle-nudge');nudge.replaceChildren();const next=reminders.find(r=>Date.parse(r.dueAt)<=Date.now()+86400000);const change=data.events.find(e=>e.kind==='change'&&Date.now()-Date.parse(e.at)<86400000);
  if(next||change||!data.keys.nvidia){const dot=document.createElement('span');dot.className='nudge-dot';const b=btn(next?next.title:change?change.detail:'Finish setup to connect UOS.',()=>{if(!data.keys.nvidia)openSetup();else $('#day-dialog').showModal();});nudge.append(dot);if(next){const time=document.createElement('span');time.className='nudge-time';time.textContent=Date.parse(next.dueAt)<Date.now()?'A little reminder':new Date(next.dueAt).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});nudge.append(time);}nudge.append(b);nudge.hidden=false;}else nudge.hidden=true;
  const changes=$('#changes-list');changes.replaceChildren();for(const c of data.events.filter(e=>['change','review'].includes(e.kind)).slice(0,4))changes.append(row(c.kind==='review'?'Your daily glance':'Something changed',c.detail));

  // Update the guided Setup Workflow window
  const filesDone=!!data.connection?.consented&&Array.isArray(data.roots)&&data.roots.length>0;
  const browserDone=data.gmail?.mode==='chrome-cdp'||data.gmail?.mode==='oauth';
  const loginDone=!!data.settings?.launchAtLogin;
  const doneCount=[filesDone,browserDone,loginDone].filter(Boolean).length;

  $('#setup-step-files')?.classList.toggle('is-done',filesDone);
  if($('#setup-files-detail'))$('#setup-files-detail').textContent=filesDone?`${data.roots.length} folders connected${data.index?.count?' · '+data.index.count.toLocaleString()+' files':''}`:'Connect Desktop, Documents & Downloads';
  if($('#setup-sync-files')){$('#setup-sync-files').textContent=filesDone?'Done':'Sync now';$('#setup-sync-files').disabled=filesDone;}

  $('#setup-step-browser')?.classList.toggle('is-done',browserDone);
  if(browserDone){
   if($('#setup-browser-detail'))$('#setup-browser-detail').textContent=data.gmail?.email?`Connected (${data.gmail.email})`:'Chrome connected — Gmail & web apps ready';
   if($('#setup-connect-chrome')){$('#setup-connect-chrome').hidden=false;$('#setup-connect-chrome').textContent='Connected';$('#setup-connect-chrome').disabled=true;}
   if($('#setup-continue-chrome'))$('#setup-continue-chrome').hidden=true;
  }else if(chromePending){
   if($('#setup-browser-detail'))$('#setup-browser-detail').textContent='Sign in to Gmail (or your apps) in the Chrome window, then click Continue';
   if($('#setup-connect-chrome'))$('#setup-connect-chrome').hidden=true;
   if($('#setup-continue-chrome')){$('#setup-continue-chrome').hidden=false;$('#setup-continue-chrome').disabled=false;}
  }else{
   if($('#setup-browser-detail'))$('#setup-browser-detail').textContent='Opens Chrome outside UOS — sign in once, then click Continue';
   if($('#setup-connect-chrome')){$('#setup-connect-chrome').hidden=false;$('#setup-connect-chrome').textContent='Connect Chrome';$('#setup-connect-chrome').disabled=false;}
   if($('#setup-continue-chrome'))$('#setup-continue-chrome').hidden=true;
  }

  $('#setup-step-login')?.classList.toggle('is-done',loginDone);
  if($('#setup-login-detail'))$('#setup-login-detail').textContent=loginDone?'Starts automatically when you sign in':'Keep UOS ready when you sign in';
  if($('#setup-enable-login')){$('#setup-enable-login').textContent=loginDone?'On':'Turn on';$('#setup-enable-login').disabled=loginDone;}

  if($('#setup-progress'))$('#setup-progress').textContent=doneCount===3?'All set ✓':`${doneCount} of 3`;
  if($('#setup-finish'))$('#setup-finish').hidden=!(filesDone&&browserDone);
  if($('#setup-disconnect'))$('#setup-disconnect').hidden=!data.connection?.consented;

  if(setupWidget)setupWidget.hidden=false;
 }
 let chromePending=false;
 async function agree(){const buttons=[$('#consent-start'),$('#setup-sync-files')].filter(Boolean);buttons.forEach(b=>b.disabled=true);message('Syncing your computer…');if($('#consent-message'))$('#consent-message').textContent='Connecting…';try{const r=await call('activateDevice');await refresh();const text=r.connected?'Folders synced!':'Permission saved. Try again shortly.';message(text);if($('#consent-message'))$('#consent-message').textContent=text;if(r.connected){$('#consent-dialog')?.close();window.UtopiaIntro?.connected();}}catch(e){message(e.message);if($('#consent-message'))$('#consent-message').textContent=e.message;}finally{buttons.forEach(b=>b.disabled=false);}}
 $('#consent-start')?.addEventListener('click',agree);$('#consent-later')?.addEventListener('click',()=>$('#consent-dialog').close());
 $('#setup-sync-files')?.addEventListener('click',async()=>{if(overview?.connection?.consented)await run('connectComputer');else await agree();});
 $('#setup-connect-chrome')?.addEventListener('click',async()=>{
  const btnEl=$('#setup-connect-chrome');if(btnEl)btnEl.disabled=true;
  message('Opening Chrome…');
  const r=await run('connectChrome');
  if(r?.ok){
   chromePending=true;
   if(overview)render(overview);
   message('Chrome is open! Sign in to Gmail (or any apps you want), then click Continue here.');
  }else if(btnEl){btnEl.disabled=false;}
 });
 $('#setup-continue-chrome')?.addEventListener('click',async()=>{
  const btnEl=$('#setup-continue-chrome');if(btnEl)btnEl.disabled=true;
  message('Checking Chrome connection…');
  const r=await run('verifyChrome');
  if(r?.connected){
   chromePending=false;
   message('Chrome connected! You can now ask UOS about Gmail or your web apps.');
   await refresh();
  }else{
   message(r?.message||'Chrome isn’t detected yet. Make sure Chrome is open, then click Continue.');
   if(btnEl)btnEl.disabled=false;
  }
 });
 $('#setup-finish')?.addEventListener('click',()=>{setDismissed(true);if(setupWidget)setupWidget.hidden=true;});
 $('#setup-enable-login')?.addEventListener('click',()=>run('settings',{launchAtLogin:true}));
 $('#setup-add-folder')?.addEventListener('click',()=>run('connectFolder'));
 $('#setup-open-reports')?.addEventListener('click',()=>run('openReports'));
 $('#setup-disconnect')?.addEventListener('click',()=>run('disconnectDevice'));
 $('#add-reminder')?.addEventListener('click',()=>{$('#reminder-dialog').showModal();$('#reminder-error').textContent='';});
 $('#reminder-form')?.addEventListener('submit',async e=>{e.preventDefault();try{const date=new Date($('#reminder-date').value);if(Number.isNaN(date.getTime()))throw Error();await call('addReminder',{title:$('#reminder-title').value,dueAt:date.toISOString(),evidence:'Reminder entered directly by you in Utopia.'});$('#reminder-dialog').close();e.target.reset();await refresh();}catch{$('#reminder-error').textContent='Choose a title and a future date, then try again.';}});
 window.desktop.onContextChanged(()=>refresh());refresh();setInterval(refresh,15000);
})();
