import maplibregl from 'maplibre-gl';
import {jumpCamera} from './lake.js';
import {sampleLine} from './profile.js';
import {storyFor,storyView,sectionPath} from './story.js';

const el=id=>document.getElementById('story-'+id);

export function mountStory(map,currentLake,readTile,begin) {
  const panel=document.getElementById('story');
  const start=el('start'), prev=el('prev'), next=el('next'), replay=el('replay');
  const content=panel.querySelector('.story-content');
  const markers=[];
  let lake, story, step, restore, request;
  let frame;
  map.once('style.load',()=>{ start.disabled=false; });

  function focusStop(animate) {
    const box=map.getContainer().getBoundingClientRect();
    const controls=map.getContainer().querySelector('.maplibregl-ctrl-group').getBoundingClientRect();
    const footer=map.getContainer().querySelector('.maplibregl-ctrl-bottom-right');
    const area={left:16,top:16,
      right:controls.bottom>box.top?Math.min(box.width/3,box.right-controls.left+12):16,
      bottom:Math.min(box.height/2,Math.max(40,footer.offsetHeight)+12)};
    if (box.width<=area.left+area.right || box.height<=area.top+area.bottom) return;
    const credits=footer.getBoundingClientRect();
    frame={width:box.width,height:box.height,
      navLeft:controls.left-box.left,navBottom:controls.bottom-box.top,
      creditsLeft:credits.left-box.left,creditsTop:credits.top-box.top};
    const view=storyView(lake,step,box.width,box.height,area);
    if (animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      map.easeTo({...view,duration:700});
    } else jumpCamera(map,view);
  }
  const resize=()=>focusStop(false);

  function placeLabels() {
    if (!frame) return;
    const {width,height,navLeft,navBottom,creditsLeft,creditsTop}=frame;
    const pins=[map.project(story.a),map.project(story.b)];
    const crowded=pins[0].dist(pins[1])<36;
    markers.forEach((marker,i)=>{
      // The other end of the line can lie beyond a close-up or behind the controls.
      const {x,y}=pins[i];
      const clipped=x<16 || y<16 || x>width-16 || y>height-16 ||
        (x>navLeft-16 && y<navBottom+16) || (x>creditsLeft-16 && y>creditsTop-16);
      marker.getElement().hidden=clipped || (crowded && i!==(step===2?1:0));
    });
  }
  function show(index,animate=true) {
    step=index;
    const [title,text]=story.chapters[step];
    el('step').textContent=(step+1)+' / '+story.chapters.length;
    el('title').textContent=title;
    el('text').textContent=text;
    panel.querySelectorAll('.story-progress i').forEach((bar,i)=>bar.classList.toggle('filled',i<=step));
    markers.forEach((marker,i)=>{
      marker.getElement().classList.toggle('current',i+1===step);
      el(i?'b':'a').parentElement.classList.toggle('current',i+1===step);
    });
    prev.disabled=step===0;
    const final=step===story.chapters.length-1;
    next.querySelector('span').textContent=final?'地図に戻る':'次へ';
    next.querySelector('svg').style.display=final?'none':'';
    content.scrollTop=0;
    focusStop(animate);
  }

  async function section(signal) {
    el('data').hidden=true;
    el('distance').textContent='';
    el('status').textContent='水深を読み込んでいます…';
    try {
      const rows=await sampleLine(story.a,story.b,readTile,signal);
      signal.throwIfAborted();
      const line=sectionPath(rows);
      if (!line) throw Error('断面に欠測があります');
      const metres=rows.at(-1).distance;
      el('distance').textContent='約'+(metres<1000?Math.round(metres)+' m':(metres/1000).toFixed(2)+' km');
      el('a').textContent=rows[0].depth.toFixed(2)+' m';
      el('b').textContent=rows.at(-1).depth.toFixed(2)+' m';
      el('line').setAttribute('d',line);
      el('fill').setAttribute('d','M0 0 '+line.replace(/^M/,'L')+' L300 0 Z');
      el('status').textContent='';
      el('data').hidden=false;
    } catch (error) {
      if (!signal.aborted) {
        console.warn(error);
        el('status').textContent='断面の水深を取得できませんでした。';
      }
    }
  }

  function open() {
    lake=currentLake();
    story=storyFor(lake);
    restore=begin();
    el('lake').textContent=lake.name;
    el('area').textContent=lake.prefecture;
    el('source').textContent='国土地理院　'+lake.surveyYears+'年測量';
    start.setAttribute('aria-expanded','true');
    start.setAttribute('aria-label','地図に戻る');
    document.body.classList.add('guiding');
    panel.hidden=false;
    map.resize();
    map.addSource('story-route',{type:'geojson',data:{
      type:'Feature',properties:{},geometry:{type:'LineString',coordinates:[story.a,story.b]},
    }});
    map.addLayer({id:'story-route',type:'line',source:'story-route',
      paint:{'line-color':'#fff','line-width':2,'line-dasharray':[3,2]}});
    for (const [i,point] of [story.a,story.b].entries()) {
      const element=document.createElement('span');
      element.className=i?'story-pin end':'story-pin';
      element.textContent=i?'B':'A';
      element.setAttribute('aria-hidden','true');
      markers.push(new maplibregl.Marker({element}).setLngLat(point).addTo(map));
    }
    request=new AbortController();
    section(request.signal);
    show(0,false);
    map.on('move',placeLabels);
    map.on('idle',placeLabels);
    map.on('resize',resize);
    placeLabels();
    next.focus({preventScroll:true});
  }

  function close(returnToStart=true) {
    if (panel.hidden) return;
    request.abort();
    map.off('move',placeLabels);
    map.off('idle',placeLabels);
    map.off('resize',resize);
    map.stop();
    for (const marker of markers) marker.remove();
    markers.length=0;
    map.removeLayer('story-route');
    map.removeSource('story-route');
    document.body.classList.remove('guiding');
    panel.hidden=true;
    start.setAttribute('aria-expanded','false');
    start.setAttribute('aria-label','地形ガイド');
    map.resize();
    restore(returnToStart);
    start.focus({preventScroll:true});
  }
  start.onclick=()=>panel.hidden?open():close();
  next.onclick=()=>step===story.chapters.length-1?close():show(step+1);
  prev.onclick=()=>{
    show(step-1);
    if (prev.disabled) next.focus({preventScroll:true});
  };
  replay.onclick=()=>focusStop(true);
  window.addEventListener('keydown',e=>{ if (e.key==='Escape') close(); });
  return close;
}
