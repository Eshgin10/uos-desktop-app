const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('desktop',{
 toggleFullscreen:()=>ipcRenderer.send('window:fullscreen'),close:()=>ipcRenderer.send('window:close'),
 chat:input=>ipcRenderer.invoke('chat:send',input),speak:text=>ipcRenderer.invoke('voice:speak',text),transcribe:(audio,contentType)=>ipcRenderer.invoke('voice:transcribe',audio,contentType),requestMicrophonePermission:()=>ipcRenderer.invoke('voice:request-microphone'),microphoneStatus:()=>ipcRenderer.invoke('voice:microphone-status'),setMicrophoneActive:active=>ipcRenderer.send('voice:microphone-active',!!active),voiceLog:msg=>ipcRenderer.send('voice:log',String(msg).slice(0,500)),cancelChat:()=>ipcRenderer.send('chat:cancel'),
 sessionBriefing:()=>ipcRenderer.invoke('session:briefing'),endSession:()=>ipcRenderer.invoke('session:end'),
 action:(action,value)=>ipcRenderer.invoke('desktop:action',{action,value}),
 setNvidiaKey:key=>ipcRenderer.invoke('nvidia-key:set',key),clearNvidiaKey:()=>ipcRenderer.invoke('nvidia-key:clear'),
 onUpdate:callback=>{const listener=(_,data)=>callback(data);ipcRenderer.on('update:progress',listener);return ()=>ipcRenderer.removeListener('update:progress',listener);},
 onProgress:callback=>{const listener=(_,data)=>callback(data);ipcRenderer.on('agent:progress',listener);return ()=>ipcRenderer.removeListener('agent:progress',listener);},
 onContextChanged:callback=>{const listener=()=>callback();ipcRenderer.on('context:changed',listener);return ()=>ipcRenderer.removeListener('context:changed',listener);},
 browser:{
  open:opts=>ipcRenderer.invoke('browser:open',opts),
  setBounds:bounds=>ipcRenderer.send('browser:bounds',bounds),
  navigate:input=>ipcRenderer.invoke('browser:navigate',input),
  nav:action=>ipcRenderer.invoke('browser:nav',action),
  close:()=>ipcRenderer.invoke('browser:close'),
  onState:callback=>{const listener=(_,state)=>callback(state);ipcRenderer.on('browser:state',listener);return ()=>ipcRenderer.removeListener('browser:state',listener);}
 }
});
