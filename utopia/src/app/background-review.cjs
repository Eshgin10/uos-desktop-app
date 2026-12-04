const crypto=require('node:crypto');
// Read-only, event-driven review while the desktop app is running. Persist the
// attempted fingerprint before work so a restart cannot create an endless loop.
class BackgroundReview{
 constructor(store,{review,ready=()=>true,clock=()=>new Date(),onError=null}={}){this.store=store;this.review=review;this.ready=ready;this.clock=clock;this.onError=typeof onError==='function'?onError:null;this.running=false;}
 async tick(){if(this.running||!this.store.data.settings.backgroundReview||!await this.ready())return;this.running=true;
 try{const now=this.clock(),state=this.store.data.settings.reviewState||{};if(now.getTime()-(state.at||0)<3600000)return;const files=await this.store.scanFiles();const context={files:files.filter(f=>f.readable).slice(0,30),pages:this.store.data.pages.map(p=>({id:p.id,title:p.title,observedAt:p.observedAt})),reminders:this.store.data.reminders.filter(r=>!r.done)};
 const fingerprint=crypto.createHash('sha256').update(JSON.stringify(context)).digest('hex'),day=now.toISOString().slice(0,10),count=state.day===day?state.count||0:0;if(fingerprint===state.fingerprint||count>=4)return;
 this.store.data.settings.reviewState={at:now.getTime(),day,count:count+1,fingerprint};await this.store.persist();
 const result=await this.review(context);if(!this.store.data.settings.backgroundReview)return;
 if(result?.answer){await this.store.event('Your daily glance',result.answer.slice(0,1200),'review');this.store.notify('Your daily glance','Utopia has a short update in Your day.');}
 }catch(err){const reason=String(err?.code||err?.message||'unknown').replace(/[\r\n]+/g,' ').slice(0,160);if(this.onError)try{this.onError({code:err?.code||null,message:reason});}catch{}await this.store.event('Daily glance paused',`The next check will run later. (${reason})`,'info');}finally{this.running=false;}}
}
module.exports={BackgroundReview};
