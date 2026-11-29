(()=>{
 const boot=document.querySelector('#boot-screen'),syncStep=document.querySelector('#boot-sync-step'),languageStep=document.querySelector('#boot-language-step'),syncButton=document.querySelector('#boot-sync-button'),startButton=document.querySelector('#boot-start-button'),syncStatus=document.querySelector('#boot-sync-status'),startSound=document.querySelector('#boot-start-sound'),legacyConsent=document.querySelector('#consent-dialog');
 const BOOT_KEY='uos.boot.v1';
 if(startSound){startSound.preload='auto';startSound.load();}
 const complete=()=>{try{return localStorage.getItem(BOOT_KEY)==='complete';}catch{return false;}};
 const show=stage=>{if(!boot||complete())return;boot.hidden=false;document.body.classList.add('booting');syncStep.hidden=stage!=='sync';languageStep.hidden=stage!=='language';};
 // Start -> UOS: sound now, a sun point blooms to white (~1s), UOS forms in place behind it, the light settles (~2s), then the welcome.
 // CSS timings in style.css ("sunrise transition") share this clock, starting when interface-crafting is applied by prepareWelcome().
 const SUN_PEAK=1000,SUN_SETTLED=2000;let sun=null;
 const removeSun=()=>{sun?.remove();sun=null;};
 const finish=()=>{if(startSound){startSound.currentTime=0;startSound.volume=.62;startSound.play()?.catch?.(()=>{});}startButton.disabled=true;
  const calm=!!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  removeSun();sun=document.createElement('div');sun.className='uos-sun';sun.setAttribute('aria-hidden','true');
  for(const cls of ['uos-sun-wash','uos-sun-rays','uos-sun-prism','uos-sun-prism is-inner','uos-sun-core']){const layer=document.createElement('i');layer.className=cls;sun.append(layer);}
  document.body.append(sun);window.UtopiaChat?.prepareWelcome?.();
  window.setTimeout(()=>{try{localStorage.setItem(BOOT_KEY,'complete');localStorage.setItem('uos.language','en');}catch{}boot.hidden=true;languageStep.hidden=true;},calm?0:SUN_PEAK);
  window.setTimeout(()=>{removeSun();document.body.classList.remove('booting','interface-crafting');document.body.classList.add('interface-ready');window.UtopiaChat?.welcome();},calm?0:SUN_SETTLED);};
 const showWelcome=()=>{if(!complete())return;window.UtopiaChat?.welcome();};
 if(complete()){boot.hidden=true;showWelcome();}
 else show('sync');
 syncButton?.addEventListener('click',()=>{syncButton.disabled=true;syncStatus.textContent='Syncing your computer…';document.querySelector('#consent-start')?.click();});
 startButton?.addEventListener('click',finish);
 new MutationObserver(()=>{if(!legacyConsent||!syncButton?.disabled)return;const text=document.querySelector('#consent-message')?.textContent?.trim();if(text&&text!=='Connecting…'){syncStatus.textContent=text;syncButton.disabled=false;}}).observe(document.querySelector('#consent-message')||document.body,{childList:true,subtree:true,characterData:true});
 window.UtopiaIntro={
  offer(){show('sync');},
  connected(){legacyConsent?.close();if(complete())showWelcome();else show('language');},
  restart(){try{localStorage.removeItem(BOOT_KEY);localStorage.removeItem('uos.welcome.v2');}catch{}window.UtopiaChat?.resetWelcome?.();startSound?.pause();removeSun();boot?.classList.remove('is-leaving','is-starting','is-crafting');document.body.classList.remove('interface-crafting','interface-ready');if(syncButton)syncButton.disabled=false;if(startButton)startButton.disabled=false;if(syncStatus)syncStatus.textContent='';show('sync');}
 };
})();
