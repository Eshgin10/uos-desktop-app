// Shared by the browser, Windows app and research service. Never evaluate model output.
(()=>{
 const failure=()=>({answer:'I couldn’t finish arranging those results. Please try again.',view:null,presentationFailed:true});
 function decode(raw){
  if(typeof raw!=='string'||raw.length>2000000)return null;
  const trimmed=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  try{const value=JSON.parse(trimmed);if(typeof value==='string'){try{return JSON.parse(value)}catch{return null}}return value;}catch{}
  // The model may put prose before/after its object. Track strings so braces in text do not end it.
  let start=-1,depth=0,quoted=false,escaped=false;
  for(let i=0;i<raw.length;i++){
   const c=raw[i];if(start<0){if(c==='{'){start=i;depth=1;}continue;}
   if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
   if(c==='"'){quoted=true;continue;}if(c==='{')depth++;if(c==='}')depth--;
   if(depth===0){try{const value=JSON.parse(raw.slice(start,i+1));if(value&&typeof value==='object'&&('answer' in value||'view' in value||('sections' in value&&'title' in value)))return value;}catch{}start=-1;}
  }return null;
 }
 function recoverTrips(raw){
  if(typeof raw!=='string'||raw.length>2000000)return null;
  const candidates=[];let start=-1,depth=0,quoted=false,escaped=false;
  for(let i=0;i<raw.length;i++){const c=raw[i];if(start<0){if(c==='['){start=i;depth=1;}continue;}if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}if(c==='"'){quoted=true;continue;}if(c==='[')depth++;if(c===']')depth--;if(depth===0){try{const value=JSON.parse(raw.slice(start,i+1));if(Array.isArray(value))candidates.push(value);}catch{}start=-1;}}
  for(const list of candidates){const items=list.filter(x=>x&&typeof x==='object'&&typeof x.label==='string'&&(['departure','arrival','duration','price','detail'].some(k=>typeof x[k]==='string'))).slice(0,16);if(items.length){const joined=items.map(x=>[x.label,x.detail].join(' ')).join(' '),route=joined.match(/(?:Terminal|Helsinki|Tallinn|Stockholm|Turku|Mariehamn)[^.!?]{0,80}/i)?.[0]||'Travel options';return {answer:'Here are the available travel options.',view:{kind:'trips',title:route.slice(0,100),sections:[{title:'Options',items}]}};}}
  return null;
 }
 function parse(raw){
  const parsed=decode(raw);
  if(!parsed){const recovered=recoverTrips(raw);if(recovered)return parse(JSON.stringify(recovered));return typeof raw==='string'&&!/^[\s`]*\{|["'](?:answer|view|sections)["']\s*:|\\"(?:answer|view)\\"/.test(raw)&&raw.trim()!=='null'?{answer:raw,view:null}:failure();}
 const text=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'';
 const answer=text(parsed?.answer,8000);const v=parsed?.view;
 if(!answer&&parsed?.sections){const recovered={answer:'Here are the travel options.',view:{kind:'trips',title:text(parsed.title,120)||'Travel options',origin:parsed.origin,destination:parsed.destination,date:parsed.date,sections:parsed.sections}};return parse(JSON.stringify(recovered));}
 if(!answer)return {answer:'I couldn’t finish arranging that. Please try again.',view:null};
 const followups=Array.isArray(v?.followups)?v.followups.slice(0,3).map(t=>text(t,180)).filter(Boolean):[];
 const base=v?{kind:v.kind,title:text(v.title,120),summary:text(v.summary,600),followups}:null;
 if(v?.kind==='reply')return {answer,view:{...base,sections:[]}};
 if(base?.title&&v.kind==='table'&&Array.isArray(v.columns)&&Array.isArray(v.rows)){
  const columns=v.columns.slice(0,6).map(c=>text(c,80));const rows=v.rows.slice(0,24).filter(Array.isArray).map(row=>columns.map((_,i)=>typeof row[i]==='number'&&Number.isFinite(row[i])?String(row[i]):text(row[i],240)));
  if(columns.length>=2&&columns.every(Boolean)&&rows.length)return {answer,view:{...base,sections:[],columns,rows}};
 }
 if(base?.title&&v.kind==='chart'&&Array.isArray(v.series)){
  const series=v.series.slice(0,16).filter(d=>d&&text(d.label,100)&&typeof d.value==='number'&&Number.isFinite(d.value)&&Math.abs(d.value)<=1e12).map(d=>({label:text(d.label,100),value:d.value,...(Number.isInteger(d.sourceId)?{sourceId:d.sourceId}:{})}));
  if(series.length)return {answer,view:{...base,sections:[],unit:text(v.unit,40),series}};
 }
 if(base?.title&&v.kind==='diagram'&&Array.isArray(v.nodes)&&Array.isArray(v.edges)){
  const ids=new Set();const nodes=v.nodes.slice(0,8).filter(n=>n&&text(n.id,60)&&text(n.label,100)&&!ids.has(text(n.id,60))&&ids.add(text(n.id,60))).map(n=>({id:text(n.id,60),label:text(n.label,100),detail:text(n.detail,800)}));
  const edges=v.edges.slice(0,12).filter(e=>e&&ids.has(e.from)&&ids.has(e.to)&&e.from!==e.to).map(e=>({from:e.from,to:e.to,label:text(e.label,100)}));
  if(nodes.length>1&&edges.length)return {answer,view:{...base,sections:[],nodes,edges}};
 }
 if(!v||!['trips','plan','comparison','research','checklist','overview','icons','process','gallery'].includes(v.kind)||!text(v.title,120)||!Array.isArray(v.sections))return {answer,view:null};
 const sections=v.sections.slice(0,4).map(s=>({title:text(s?.title,120),items:Array.isArray(s?.items)?s.items.slice(0,v.kind==='trips'?16:6).map(i=>({...(v.kind==='trips'?Object.fromEntries(['departure','arrival','duration','price'].map(k=>[k,text(i?.[k],100)])):{}),...(v.kind==='trips'&&Number.isInteger(i?.sourceId)?{sourceId:i.sourceId}:{}),...(v.kind==='icons'?{icon:['ticket','compass','note','spark','cursor'].includes(i?.icon)?i.icon:'spark',action:text(i?.action,400)}:{}),...(v.kind==='gallery'?{wikipediaTitle:text(i?.wikipediaTitle,180)}:{}),label:text(i?.label,180),detail:text(i?.detail,1600),meta:text(i?.meta,100)})).filter(i=>i.label):[]})).filter(s=>s.items.length);
 if(!sections.length)return {answer,view:null};
 return {answer,view:{...(v.kind==='trips'?Object.fromEntries(['origin','destination','date'].map(k=>[k,text(v[k],120)])):{}),kind:v.kind,title:text(v.title,120),summary:text(v.summary,600),sections,followups:Array.isArray(v.followups)?v.followups.slice(0,3).map(t=>text(t,180)).filter(Boolean):[]}};
}

 function salvageAnswer(raw){
  if(typeof raw!=='string')return '';
  const match=raw.match(/\"answer\"\s*:\s*\"((?:\\.|[^\"\\])*)/s);
  if(match){try{return JSON.parse('"'+match[1]+'"').trim();}catch{return match[1].replace(/\\n/g,'\n').replace(/\\r/g,'').replace(/\\t/g,' ').replace(/\\\"/g,'"').replace(/\\\\/g,'\\').trim();}}
  const text=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
  return text&&!/^[\s`]*\{|^[\s`]*\[/.test(text)?text.slice(0,8000):'';
 }

 function resolve(view){
  if(!view||!['comparison','overview','research'].includes(view.kind)||!Array.isArray(view.sections))return view;
  // A travel offer cannot use a generic comparison card: it needs selection controls.
  if(!/\b(flight|ferry|train|bus|sailing)s?\b/i.test(view.title||'')||!/\b(options?|fares?|tickets?|departures?|to|from)\b/i.test(view.title||''))return view;
  return {...view,kind:'trips',sections:view.sections.map(s=>({...s,items:(s.items||[]).map(i=>({...i,label:[s.title,i.label].filter(Boolean).join(' · '),departure:i.departure||'',arrival:i.arrival||'',price:i.price||'Fare to confirm',detail:[i.detail,i.meta,'Confirm date, departure and final fare with the operator.'].filter(Boolean).join(' ')}))}))};
 }
 globalThis.UtopiaPresentation={parse,resolve,salvageAnswer};
})();
