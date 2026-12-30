import maplibregl from 'maplibre-gl';
import {sampleLine,summarize,profileCSV} from './profile.js';
import {drawProfile,metres,summaryText} from './profile-chart.js';

const el=id=>document.getElementById('profile-'+id);
const empty={type:'FeatureCollection',features:[]};

function download(blob,name) {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

function marker(map,point,label) {
  const element=document.createElement('span');
  element.className='profile-point'+(label?'':' cursor');
  element.textContent=label;
  return new maplibregl.Marker({element}).setLngLat(point).addTo(map);
}

export function mountProfile(map,readTile,available) {
  const dock=document.getElementById('profile');
  const story=document.getElementById('story-start');
  const canvas=el('canvas'), start=el('start'), help=el('help');
  const points=[], markers=[];
  let request,rows,stats,plot,cursor,index;
  let ready=false;
  function refresh() {
    start.disabled=!ready || !available();
  }

  map.once('load',()=>{
    map.addSource('transect',{type:'geojson',data:empty});
    for(const [id,width,color] of [['outline',6,'#fff'],['line',3,'#bf411e']]) {
      map.addLayer({id:'transect-'+id,type:'line',source:'transect',
        paint:{'line-color':color,'line-width':width}});
    }
    ready=true;
    refresh();
  });

  function reset() {
    request?.abort();
    for(const m of markers) m.remove();
    markers.length=points.length=0;
    cursor?.remove();
    cursor=rows=plot=null;
    map.getSource('transect').setData(empty);
    el('data').hidden=true;
    el('png').disabled=el('csv').disabled=true;
    help.hidden=false;
    help.textContent='地図で始点 A を選択してください';
    map.getCanvas().style.cursor='crosshair';
  }

  function close() {
    if(dock.hidden) return;
    reset();
    dock.hidden=true;
    story.disabled=false;
    start.setAttribute('aria-expanded','false');
    document.body.classList.remove('profiling');
    map.getCanvas().style.cursor='';
    map.resize();
    start.focus({preventScroll:true});
  }

  start.onclick=()=>{
    if(!dock.hidden) return close();
    reset();
    start.setAttribute('aria-expanded','true');
    dock.hidden=false;
    story.disabled=true;
    document.body.classList.add('profiling');
    map.resize();
    el('close').focus({preventScroll:true});
  };
  el('reset').onclick=reset;
  el('close').onclick=close;
  document.getElementById('lake').addEventListener('change',close);
  window.addEventListener('hashchange',close);
  window.addEventListener('keydown',e=>{if(e.key==='Escape') close()});

  function select(i) {
    index=Math.max(0,Math.min(rows.length-1,i));
    const r=rows[index];
    cursor??=marker(map,r.point,'');
    cursor.setLngLat(r.point);
    const atEnd=index===0 || index===rows.length-1;
    cursor.getElement().style.display=atEnd?'none':'';
    markers[0].getElement().classList.toggle('current',index===0);
    markers[1].getElement().classList.toggle('current',index===rows.length-1);
    const guide=el('guide');
    guide.style.left=plot.x(r)+'px';
    guide.style.top=plot.top+'px';
    guide.style.height=plot.bottom-plot.top+'px';
    const value='距離 '+metres(r.distance)+'　標高 '+metres(r.elevation)+'　水深 '+metres(r.depth);
    el('reading').textContent=value;
    canvas.setAttribute('aria-valuenow',index);
    canvas.setAttribute('aria-valuetext',value);
  }

  function redraw() {
    if(!rows) return;
    plot=drawProfile(canvas,rows,stats);
    select(index);
  }
  new ResizeObserver(redraw).observe(el('graph'));

  map.on('click',async e=>{
    if(dock.hidden || points.length===2) return;
    const point=e.lngLat.toArray();
    markers.push(marker(map,point,points.length?'B':'A'));
    points.push(point);
    if(points.length===1) {
      help.textContent='地図で終点 B を選択してください';
      return;
    }
    map.getCanvas().style.cursor='';
    map.getSource('transect').setData({type:'LineString',coordinates:[...points]});
    help.textContent='断面を計算しています…';
    request=new AbortController();
    const {signal}=request;
    try {
      const result=await sampleLine(points[0],points[1],readTile,signal);
      if(signal.aborted) return;
      stats=summarize(result);
      if(!stats) {
        help.textContent='測線上に標高データがありません。2点を再指定してください。';
        return;
      }
      rows=result;
      // Open on the deepest sampled point, or the midpoint of a land profile.
      index=stats.maxDepth===null ? Math.floor(rows.length/2) :
        rows.findIndex(r=>r.depth===stats.maxDepth);
      help.hidden=true;
      el('data').hidden=false;
      el('summary').textContent=summaryText(stats);
      canvas.setAttribute('aria-valuemax',rows.length-1);
      redraw();
      el('png').disabled=el('csv').disabled=false;
    } catch(error) {
      if(signal.aborted) return;
      reset();
      help.textContent=error instanceof RangeError ? error.message :
        '断面を取得できません。通信を確認して始点から再指定してください。';
    }
  });

  function scrub(event) {
    const x=event.clientX-canvas.getBoundingClientRect().left;
    let lo=0,hi=rows.length-1;
    while(lo<hi) {
      const mid=(lo+hi)>>1;
      if(x<(plot.x(rows[mid])+plot.x(rows[mid+1]))/2) hi=mid;
      else lo=mid+1;
    }
    select(lo);
  }
  canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);scrub(e)};
  canvas.onpointermove=e=>{if(rows && (e.pointerType==='mouse'||canvas.hasPointerCapture(e.pointerId))) scrub(e)};
  canvas.onkeydown=e=>{
    const next={ArrowLeft:index-1,ArrowRight:index+1,ArrowDown:index-1,ArrowUp:index+1,Home:0,End:rows.length-1};
    if(Object.hasOwn(next,e.key)) {e.preventDefault();select(next[e.key]);}
  };
  el('csv').onclick=()=>download(new Blob([profileCSV(rows)],{type:'text/csv;charset=utf-8'}),'profile.csv');
  el('png').onclick=()=>{
    const image=document.createElement('canvas');
    drawProfile(image,rows,stats,true);
    image.toBlob(blob=>{
      if(blob) download(blob,'profile.png');
      else el('reading').textContent='画像を作成できませんでした。';
    });
  };
  return refresh;
}
