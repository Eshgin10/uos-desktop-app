// Resolve real artwork from a public encyclopedia page; never invent image URLs.
const posterCache=new Map();
async function movieArtwork(title){
 if(typeof title!=='string'||!title.trim()||title.length>180)return null;
 if(posterCache.has(title))return posterCache.get(title);
 const request=(async()=>{try{
  const response=await fetch('https://en.wikipedia.org/api/rest_v1/page/summary/'+encodeURIComponent(title),{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(8000)});
  if(!response.ok)return null;const page=await response.json();
  if(page.type!=='standard'||!page.thumbnail?.source)return null;
  const url=new URL(page.thumbnail.source);
  if(url.protocol!=='https:'||url.hostname!=='upload.wikimedia.org'||url.username||url.password)return null;
  return {src:url.href,source:'https://en.wikipedia.org/wiki/'+encodeURIComponent(page.title||title)};
 }catch{return null;}})();posterCache.set(title,request);if(posterCache.size>60)posterCache.delete(posterCache.keys().next().value);return request;
}
function renderGallery(parent,v,m){
 const grid=uiNode('div','movie-gallery');
 for(const item of v.sections.flatMap(s=>s.items||[]).slice(0,6)){
  const card=uiNode('article','movie-card');const art=uiNode('div','movie-art');
  const fallback=uiNode('div','movie-placeholder');fallback.append(visualIcon('spark'),uiNode('span','',item.label));art.append(fallback);
  const image=document.createElement('img');image.className='movie-poster';image.alt=item.label+' — poster';image.loading='lazy';image.decoding='async';image.referrerPolicy='no-referrer';image.hidden=true;
  image.addEventListener('load',()=>{image.hidden=false;fallback.hidden=true;});image.addEventListener('error',()=>{image.hidden=true;fallback.hidden=false;});art.append(image);card.append(art);
  card.append(uiNode('h3','movie-title',item.label));if(item.meta)card.append(uiNode('p','movie-meta',item.meta));
  const detail=uiNode('p','movie-description');appendInline(detail,item.detail||'',m.sources||[]);card.append(detail);
  const actions=uiNode('div','movie-actions');for(const [label,request] of [['Where to watch','Where can I watch '+item.label+'? Ask my country if you do not know it; verify current availability.'],['More like this','Recommend more movies like '+item.label+'.']]){const button=uiNode('button','adaptive-action',label);button.type='button';button.addEventListener('click',()=>sendVisualFollowup(request));actions.append(button);}card.append(actions);grid.append(card);
  movieArtwork(item.wikipediaTitle).then(result=>{if(!result)return;image.src=result.src;const credit=link({url:result.source},'Poster source ↗');credit.className='poster-credit';card.append(credit);});
 }
 parent.append(grid);
}
