(()=>{
 const assets=[
  {id:'food',src:'assets/library/food.png',alt:'A colourful burger and drink',terms:['food','meal','recipe','cook','cooking','restaurant','lunch','dinner','breakfast','eat','eating','menu']},
  {id:'writing',src:'assets/library/writing.png',alt:'A translucent fountain pen',terms:['write','writing','draft','essay','copy','letter','email','story','journal','rewrite']},
  {id:'document',src:'assets/library/document.png',alt:'A translucent document',terms:['document','report','brief','proposal','resume','cv','contract','file','notes']},
  {id:'travel',src:'assets/library/travel.png',alt:'A small aeroplane',terms:['flight','fly','flying','trip','travel','holiday','vacation','airport','plane','journey']},
  {id:'transport',src:'assets/library/transport.png',alt:'A small vehicle',terms:['car','drive','driving','taxi','vehicle','road','commute','parking','bus']},
  {id:'city',src:'assets/library/city.png',alt:'A group of stylised buildings',terms:['city','place','neighborhood','neighbourhood','home','house','apartment','property','local','where']},
  {id:'ideas',src:'assets/library/ideas.png',alt:'A stylised brain',terms:['idea','ideas','think','thinking','brainstorm','research','learn','learned','understand','strategy','creative']},
  {id:'next-steps',src:'assets/library/next-steps.png',alt:'Forward and back arrows',terms:['next','steps','plan','progress','continue','start','goal','action','actions','move']}
 ];
 function choose(text='',view={}){
  const value=`${text} ${view?.title||''} ${view?.summary||''}`.toLowerCase();
  let selected=null,best=0;
  for(const asset of assets){const score=asset.terms.reduce((total,term)=>total+(value.match(new RegExp(`\\b${term.replace(/[.*+?^${}()|[\\]\\]/g,'\\$&')}\\b`,'g'))||[]).length,0);if(score>best){selected=asset;best=score;}}
  return selected;
 }
 window.UtopiaAssets={choose,all:assets.map(({terms,...asset})=>asset)};
})();
