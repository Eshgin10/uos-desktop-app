(()=>{
 if(!window.desktop?.action)return;
 const consent=document.querySelector('#consent-dialog');
 function showWelcome(){
  let seen=false;try{seen=localStorage.getItem('uos.welcome.v2')==='seen';}catch{}
  if(!seen)window.UtopiaChat?.welcome();
 }
 window.UtopiaIntro={
  offer(){if(!consent.open)consent.showModal();},
  connected(){consent.close();showWelcome();},
  restart(){}
 };
})();
