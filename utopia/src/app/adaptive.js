function uiNode(tag,cls,text=''){const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;}
function adaptiveShell(content,m){
 const kind=content.dataset.layout||'overview';
 const shell=uiNode('section','adaptive-surface surface-'+kind);shell.dataset.presentation=kind;
 if(['plan','checklist','overview'].includes(kind)){const icon=visualIcon(kind==='plan'?'compass':kind==='checklist'?'note':'spark','surface-icon');shell.append(icon);}
 shell.append(content);
 const actions=uiNode('div','adaptive-actions');
 const followups=Array.isArray(m.view?.followups)&&m.view.followups.length?m.view.followups.slice(0,3):[];
 followups.filter(t=>typeof t==='string').forEach(t=>{const b=uiNode('button','adaptive-action',t+' ↗');b.type='button';b.addEventListener('click',()=>sendVisualFollowup(t));actions.append(b);});if(actions.childElementCount&&kind!=='trips')shell.append(actions);
 if(kind==='reply')return shell;
 return shell;
}
function renderSpecial(parent,v,m){
 if(v.kind==='table')renderDataTable(parent,v.columns||[],v.rows||[],m);
 if(v.kind==='chart')renderChart(parent,v,m);
 if(v.kind==='icons')renderIconChoices(parent,v,m);
 if(v.kind==='process')renderProcess(parent,v,m);
 if(v.kind==='diagram')renderDiagram(parent,v,m);
}
function renderDataTable(parent,columns,rows,m){
 const wrap=uiNode('div','data-table-wrap');wrap.tabIndex=0;wrap.setAttribute('role','region');wrap.setAttribute('aria-label','Comparison table');const table=uiNode('table','data-table');const head=document.createElement('thead'),tr=document.createElement('tr'),body=document.createElement('tbody');let order=[...rows],direction=1,last=-1;
 const draw=()=>{body.replaceChildren();order.forEach(row=>{const r=document.createElement('tr');columns.forEach((_,i)=>{const cell=document.createElement('td');appendInline(cell,String(row[i]??'—'),m.sources||[]);r.append(cell);});body.append(r);});};
 columns.forEach((name,i)=>{const th=document.createElement('th');th.scope='col';th.setAttribute('aria-sort','none');const b=uiNode('button','',name+' ↕');b.type='button';b.addEventListener('click',()=>{direction=last===i?-direction:1;last=i;head.querySelectorAll('th').forEach(h=>h.setAttribute('aria-sort','none'));th.setAttribute('aria-sort',direction===1?'ascending':'descending');const number=x=>{const str=String(x??'').trim().replace(/^[€£$]\s*|\s*%$/g,'');return /^-?\d+(?:\.\d+)?$/.test(str)?Number(str):null;};order=[...rows].sort((a,z)=>{const x=number(a[i]),y=number(z[i]);return direction*(x!==null&&y!==null?x-y:String(a[i]??'').localeCompare(String(z[i]??''),undefined,{numeric:true}));});draw();});th.append(b);tr.append(th);});head.append(tr);table.append(head,body);wrap.append(table);parent.append(wrap);draw();
}
function renderChart(parent,v,m){
 let descending=false;const series=(v.series||[]).filter(d=>typeof d?.value==='number'&&Number.isFinite(d.value));
 const controls=uiNode('div','chart-controls');const sort=uiNode('button','adaptive-action','Sort by value');sort.type='button';sort.setAttribute('aria-pressed','false');const toggle=uiNode('button','adaptive-action','Show data');toggle.type='button';toggle.setAttribute('aria-expanded','false');controls.append(sort,toggle);parent.append(controls);
 const plot=uiNode('div','bar-chart');plot.setAttribute('role','img');plot.setAttribute('aria-label',series.map(d=>`${d.label}: ${d.value} ${v.unit||''}`).join('; '));parent.append(plot);
 const table=uiNode('div','chart-data');table.hidden=true;renderDataTable(table,['Name',v.unit||'Value'],series.map(d=>[d.label,String(d.value)]),m);parent.append(table);
 function draw(){plot.replaceChildren();const values=series.map(d=>d.value);const min=Math.min(0,...values),max=Math.max(0,...values),range=max-min||1,zero=-min/range*100;const scale=uiNode('div','chart-scale');scale.append(uiNode('span','',String(min)),uiNode('span','',String(max)+' '+(v.unit||'')));plot.append(scale);
 const ordered=descending?[...series].sort((a,b)=>b.value-a.value):series;
 ordered.forEach(d=>{const row=uiNode('div','bar-row');const label=uiNode('span','bar-label');appendInline(label,d.label+(d.sourceId?' ['+d.sourceId+']':''),m.sources||[]);const track=uiNode('div','bar-track');const axis=uiNode('span','bar-zero');axis.style.left=zero+'%';const bar=uiNode('span','bar-fill');bar.style.left=(d.value<0?(d.value-min)/range*100:zero)+'%';bar.style.width=Math.abs(d.value)/range*100+'%';bar.dataset.sign=d.value<0?'negative':'positive';track.append(axis,bar);row.append(label,track,uiNode('strong','bar-value',String(d.value)+(v.unit?' '+v.unit:'')));plot.append(row);});}
 sort.addEventListener('click',()=>{descending=!descending;sort.setAttribute('aria-pressed',String(descending));sort.textContent=descending?'Original order':'Sort by value';draw();});toggle.addEventListener('click',()=>{table.hidden=!table.hidden;toggle.textContent=table.hidden?'Show data':'Hide data';toggle.setAttribute('aria-expanded',String(!table.hidden));});draw();
}
function renderIconChoices(parent,v,m){
 const grid=uiNode('div','icon-choice-grid');const items=v.sections.flatMap(s=>s.items||[]).slice(0,12);items.forEach(i=>{const tile=uiNode('button','icon-choice');tile.type='button';const icon=['ticket','compass','note','spark','cursor'].includes(i.icon)?i.icon:'spark';tile.append(visualIcon(icon,'choice-illustration'),uiNode('span','choice-title',i.label),uiNode('span','choice-description',i.detail||''));tile.addEventListener('click',()=>sendVisualFollowup(i.action||'Explore this option further: '+i.label));grid.append(tile);});parent.append(grid);
}
function renderProcess(parent,v,m){
 const steps=v.sections.flatMap(s=>s.items||[]).slice(0,12);if(!steps.length)return;let current=0,timer=null;
 const stage=uiNode('div','process-stage');const dots=uiNode('div','process-dots');dots.setAttribute('role','group');dots.setAttribute('aria-label','Stages');const scene=uiNode('div','process-scene');scene.setAttribute('aria-live','polite');const controls=uiNode('div','process-controls');const prev=uiNode('button','adaptive-action','← Back'),play=uiNode('button','adaptive-action','Play'),next=uiNode('button','adaptive-action','Next →');for(const b of [prev,play,next])b.type='button';controls.append(prev,play,next);stage.append(dots,scene,controls);parent.append(stage);
 function stop(){clearTimeout(timer);timer=null;play.textContent='Play';play.setAttribute('aria-pressed','false');}
 function draw(){scene.replaceChildren();scene.append(visualIcon('compass','process-illustration'),uiNode('span','process-counter',`${current+1} / ${steps.length}`),uiNode('h3','',steps[current].label));const p=uiNode('p','');appendInline(p,steps[current].detail||'',m.sources||[]);scene.append(p);prev.disabled=current===0;next.disabled=current===steps.length-1;dots.querySelectorAll('button').forEach((b,i)=>b.setAttribute('aria-pressed',String(i===current)));}
 steps.forEach((s,i)=>{const b=uiNode('button','process-dot',String(i+1));b.type='button';b.setAttribute('aria-label',s.label);b.addEventListener('click',()=>{stop();current=i;draw();});dots.append(b);});
 prev.addEventListener('click',()=>{stop();current=Math.max(0,current-1);draw();});next.addEventListener('click',()=>{stop();current=Math.min(steps.length-1,current+1);draw();});
 function advance(){timer=setTimeout(()=>{if(!stage.isConnected||current===steps.length-1){stop();return;}current++;draw();if(current===steps.length-1)stop();else advance();},2400);}
 play.setAttribute('aria-pressed','false');play.addEventListener('click',()=>{if(timer){stop();return;}if(current===steps.length-1)current=0;draw();play.textContent='Pause';play.setAttribute('aria-pressed','true');advance();});draw();
}

function renderDiagram(parent,v,m){
 const panel=uiNode('div','relationship-diagram');const nodes=new Map((v.nodes||[]).map(n=>[n.id,n]));
 const inspector=uiNode('div','diagram-inspector');inspector.setAttribute('aria-live','polite');
 const buttons=[];function select(id){const node=nodes.get(id);if(!node)return;buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.node===id)));inspector.replaceChildren(uiNode('h3','',node.label));const detail=uiNode('p','');appendInline(detail,node.detail||'',m.sources||[]);inspector.append(detail);}
 const list=uiNode('div','diagram-relationships');list.setAttribute('role','list');
 for(const edge of (v.edges||[]).slice(0,12)){if(!nodes.has(edge.from)||!nodes.has(edge.to))continue;
  const row=uiNode('div','diagram-relationship');row.setAttribute('role','listitem');
  for(const [i,id] of [edge.from,edge.to].entries()){if(i){const connector=uiNode('div','diagram-connector');connector.append(uiNode('span','',edge.label),uiNode('span','diagram-arrow','→'));row.append(connector);}const button=uiNode('button','diagram-node',nodes.get(id).label);button.type='button';button.dataset.node=id;button.addEventListener('click',()=>select(id));buttons.push(button);row.append(button);}list.append(row);
 }
 panel.append(list,inspector);parent.append(panel);if(v.nodes?.length)select(v.nodes[0].id);
}
