import {fitBest,freeAreas} from './fit.js';
import {parseView,viewHash} from './view-hash.js';
import {lakeRange,visibleRanges,gridZoom} from './ranges.js';
import {PMTiles} from './vendor/pmtiles.js';
import {archiveUrl, local, generated, baseUrl} from './config.js';
import {sites} from './lakes.js';
import {decodeImage,createProtocol, height, source, LAKE_ZOOM, MIN_ZOOM, MAX_DEM_ZOOM, alignTerrain, jumpCamera, updateSources} from './lake.js';
import {scales,bands,elevationGradient} from './colors.js';
import {mountPale} from './names.js';
import {mountProfile} from './profile-view.js';
const el = id => document.getElementById(id);
function linearTicks(id,[min,max]) {
  const ticks=el(id).nextElementSibling;
  ticks.className='ticks linear';
  const decimals=max-min<.4?3:2;
  const count=Math.max(Math.abs(max),Math.abs(min))>=1000 && max-min<100?2:4;
  ticks.replaceChildren(...Array.from({length:count+1},(_,i)=>{
    const tick=document.createElement('span');
    tick.textContent=Number((min+(max-min)*i/count).toFixed(decimals));
    if(i===count) tick.style.right='0';
    else tick.style.left=i*100/count+'%';
    return tick;
  }));
}

function legend(id,scale) {
  const strip=el(id);
  strip.style.background='';
  strip.nextElementSibling.className='ticks';
  strip.replaceChildren();
  for(const {rgb,value} of bands(scale)) {
    const chip=document.createElement('i');
    chip.style.background='rgb('+rgb.join(',')+')';
    chip.title=value+' m 以上';
    strip.append(chip);
  }
  strip.nextElementSibling.replaceChildren(...scale.map(([value])=>{
    const tick=document.createElement('span');
    tick.textContent=value;
    return tick;
  }));
}
const groups = new Map();
for (const [i, site] of sites.entries()) {
  if (!groups.has(site.region)) {
    const group = document.createElement('optgroup');
    group.label = site.region;
    groups.set(site.region, group);
    el('lake').append(group);
  }
  groups.get(site.region).append(new Option(site.name + '（' + site.prefecture + '）', String(i)));
}
const initial=parseView(location.hash);
el('lake').value=String(initial ? sites.indexOf(initial.lake) : sites.findIndex(s=>s.name==='田沢湖'));
el('terrain').checked=initial?.terrain ?? true;
const site = () => sites[Number(el('lake').value)];
el('archive').href = archiveUrl;
el('archive').textContent = generated ? '生成した PMTiles' : local ? 'ローカル PMTiles' : 'R2 · PMTiles';
el('static').textContent = generated ? '生成版 ＋ Mapterhorn' : local ? 'ローカル ＋ Mapterhorn' : '湖底 ＋ Mapterhorn';
const archive = new PMTiles(archiveUrl);
// Chrome can return truncated bodies for cached range requests. PMTiles JS skips
// the HTTP cache for this on Windows only, but macOS is affected too.
archive.source.chromeWindowsNoCache=true;
const lakes = new Map();
let centerKey;
const mode = () => el('mode').value;
const warn = () => el('warning').textContent = 'タイルの取得に失敗しました。接続と配信範囲を確認してください。';
const protocol = createProtocol({
  base: baseUrl,
  async readArchive(z,x,y,signal) {
    const hit = await archive.getZxy(z,x,y,signal);
    if (!hit) return null;
    return decodeImage(new Blob([hit.data],{type:'image/webp'}),512,archiveUrl);
  },
  onError:error=>{console.error(error);warn();},
  onLake(m, key, lake, ground, depths, level) {
    if (m !== mode()) return;
    lakes.delete(key);
    if (lakes.size >= 28) {
      // Hidden parent tiles go first, and the center tile stays.
      const others=[...lakes.keys()].filter(k=>k!==centerKey);
      const level=gridZoom(map)+'/';
      lakes.delete(others.find(k=>!k.startsWith(level)) || others[0]);
    }
    lakes.set(key, {lake,ground,depths,level});
    inspect();
  }
});
maplibregl.addProtocol('lakebed',protocol);

function inspect() {
  const {lng,lat}=map.getCenter();
  const z=gridZoom(map);
  const u = Math.floor((lng+180)/360 * 2**z*512);
  const v = Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2 * 2**z*512);
  const key = z+'/'+Math.floor(u/512)+'/'+Math.floor(v/512);
  centerKey=key;
  const tile=lakes.get(key);
  const offset=4*((v%512)*512+u%512);
  const h=tile?.lake ? height(tile.lake,offset) : null;
  const base=tile ? height(tile.ground,offset) : null;
  el('depth').textContent=h===null||!tile.depths?'—':(tile.depths[offset/4]/100).toFixed(2)+' m';
  el('baseHeight').textContent=base===null?'—':base.toFixed(2)+' m';
  el('height').textContent=h===null?'—':h.toFixed(2)+' m';
  const label=mode()==='base'?'湖底合成オフ':h!==null?'湖底 Z13'+(z<LAKE_ZOOM?' を縮小':''):'湖底データなし';
  el('status').textContent=tile ? '中心点　Mapterhorn Z'+tile.level+' ／ '+label :
    '中心点のタイルを読み込んでいます';
}

let visible={};
let needsRange=true;
function tintUrl() {
  const metric=el('metric').value;
  const choice=el('range').value;
  const auto=choice!=='fixed';
  const land=auto && visible.land || [0,3776];
  const localWater=choice==='view' && visible.water;
  const water=localWater || lakeRange(site(),metric);
  el('water-legend').hidden=mode()==='base';
  el('ground-ramp').style.background=elevationGradient(auto);
  linearTicks('ground-ramp',land);
  el('land-source').textContent=auto && visible.land?' · 画面内':' · 全国';
  const strip=el('lake-ramp');
  if(auto) {
    strip.replaceChildren();
    strip.style.background='linear-gradient(90deg,'+scales[metric].map(s=>s[1]).join(',')+')';
    linearTicks('lake-ramp',water);
  } else legend('lake-ramp',scales[metric]);
  el('water-source').textContent=!auto?'全国固定':localWater?'画面内の湖底を基準':site().name+'の公表深度を基準';
  const suffix='?relief='+el('relief').value+(auto?'&range='+[...land,...water].join(','):'');
  return 'lakebed://'+metric+'/'+mode()+'/{z}/{x}/{y}'+suffix;
}

let currentUrl=tintUrl();
function refreshTint() {
  const url=tintUrl();
  if (url===currentUrl) return;
  currentUrl=url;
  map.getSource('tint').setTiles([url]);
}

function style() {
  const view={
    version:8,
    sources:{dem:source(mode()), tint:{
      type:'raster', tileSize:512,minzoom:MIN_ZOOM,maxzoom:MAX_DEM_ZOOM,
      tiles:[currentUrl]
    }},
    layers:[
      {id:'paper',type:'background',paint:{'background-color':'#ffffff'}},
      {id:'hypsometry',type:'raster',source:'tint',
        paint:{'raster-opacity':Number(el('shade').value)/100,'raster-fade-duration':0,
          'raster-opacity-transition':{duration:0,delay:0}}}
    ],
    ...(el('terrain').checked?{terrain:{source:'dem',exaggeration:1}}:{})
  };
  return view;
}

// Live conversion would need hundreds of GSI requests for an overview.
const minZoom=()=>mode()==='live' ? LAKE_ZOOM : MIN_ZOOM;

function fitView({bearing,pitch}) {
  const {clientWidth:width,clientHeight:height}=el('map');
  const lake=site();
  const small=()=>{el('warning').textContent='画面が小さいため、湖全体を表示できません。'};
  let areas;
  try {
    const box=selector=>document.querySelector(selector).getBoundingClientRect();
    areas=freeAreas({panel:box('.panel'),buttons:box('#map .maplibregl-ctrl-top-right'),
      footer:box('#map .maplibregl-ctrl-scale')},width,height);
  } catch(error) {
    if (!(error instanceof RangeError)) throw error;
    console.error(error);
    small();
    return {bearing,pitch,center:lake.center,zoom:LAKE_ZOOM};
  }
  const {center,zoom,fits}=fitBest({bounds:lake.bounds,width,height,areas,bearing,pitch,
    maxDepth:el('terrain').checked?lake.maxDepth:0,minZoom:minZoom()});
  // Too large for Z13: the middle of the bounds may be far from the water, so
  // show the lake around its checkpoint.
  if (!fits && mode()==='live') return {bearing,pitch,center:lake.center,zoom};
  if (!fits) small();
  return {bearing,pitch,center,zoom};
}
const defaultAngle={bearing:-15,pitch:44};

const map=new maplibregl.Map({container:'map',style:style(),minZoom:minZoom(),maxZoom:17,maxPitch:60,
  renderWorldCopies:false,maxBounds:[[122,20],[154,46]],attributionControl:false,
  center:site().center,zoom:LAKE_ZOOM,...defaultAngle,...initial?.camera});
map.addControl(new maplibregl.AttributionControl({compact:false}));
map.addControl(new maplibregl.NavigationControl());
map.addControl(new maplibregl.ScaleControl({unit:'metric'}));
const liveNote='「地理院から動的変換」はズーム 13 以上で表示します。大きな湖は全体が収まりません。';
function noteZoom(text=mode()==='live' ? liveNote : '') {
  el('zoom-note').textContent=text;
  el('zoom-note').hidden=!text;
}
noteZoom();
const toggle=el('toggle');
function showSettings(open) {
  toggle.setAttribute('aria-expanded',String(open));
  toggle.closest('.panel').classList.toggle('expanded',open);
}
toggle.onclick=()=>showSettings(toggle.getAttribute('aria-expanded')!=='true');
el('settings').addEventListener('keydown',event=>{
  if(event.key==='Escape' && toggle.getAttribute('aria-expanded')==='true') {
    showSettings(false);
    toggle.focus();
  }
});
if (toggle.offsetWidth || matchMedia('(max-height:620px)').matches) el('key').open=false;
map.on('style.load',()=>alignTerrain(map));
let resetPale;
mountPale(map,maplibregl,style).then(reset=>{resetPale=reset}).catch(error=>{
  console.error(error);el('pale-warning').textContent='淡色地図を読み込めませんでした。';
});
mountProfile(map,protocol.profileTile,mode);
// Fit after every control is in place, because the free area depends on them.
if (!initial?.camera) jumpCamera(map,fitView(defaultAngle));
map.on('move',inspect);
// Recolor just once after the camera and DEM settle. Replacing the tint
// source also fires idle, so do not measure again until the next move.
function saveView() {
  const hash=viewHash({center:map.getCenter().toArray(),zoom:map.getZoom(),
    bearing:map.getBearing(),pitch:map.getPitch()},site(),el('terrain').checked);
  if (location.hash!==hash) history.replaceState(history.state,'',hash);
}
map.on('moveend',()=>{needsRange=true;saveView()});
saveView();
map.on('resize',()=>{needsRange=true});
function measure() {
  const choice=el('range').value;
  if(choice!=='fixed') {
    visible=visibleRanges(map,lakes,el('metric').value,choice==='view');
  }
  needsRange=false;
  refreshTint();
}
map.on('idle',()=>{
  inspect();
  if(needsRange) measure();
});
el('relief').onchange=refreshTint;
el('range').onchange=el('metric').onchange=()=>{
  if (map.areTilesLoaded() && !map.isMoving()) measure();
  else needsRange=true;
};
map.on('error',e=>{
  console.error(e.error);
  warn();
});
el('lake').onchange=()=>{
  el('warning').textContent='';
  noteZoom();
  // On a phone the open settings would cover the lake that was just chosen.
  showSettings(false);
  visible={};
  needsRange=true;
  // Wait for the new location before recoloring. Updating the previous
  // tiles here can race with their cancellation during a long jump.
  jumpCamera(map,fitView({bearing:map.getBearing(),pitch:map.getPitch()}));
  saveView();
  inspect();
};
el('names').onchange=()=>{el('pale').style.visibility=el('names').checked?'visible':'hidden'};
el('shade').oninput=()=>{
  el('shadeValue').textContent=el('shade').value+'%';
  map.setPaintProperty('hypsometry','raster-opacity',el('shade').value/100);
};
el('opacity').oninput=()=>{
  el('pale').style.opacity=el('opacity').value/100;
  el('opacityValue').textContent=el('opacity').value+'%';
};
function applySource(changed) {
  if(changed==='mode') {
    // Zooming in on the panel-offset center can put the entire lake off screen.
    // Keep the user's center if they have already moved away from this lake.
    if (mode()==='live' && map.getZoom()<LAKE_ZOOM && map.getBounds().contains(site().center)) {
      jumpCamera(map,{center:site().center,zoom:LAKE_ZOOM});
    }
    // Raise the limit before requesting tiles from the new source.
    map.setMinZoom(minZoom());
    noteZoom();
    lakes.clear();
    visible={};
    currentUrl=tintUrl();
  }
  const view=style();
  updateSources(map,view,changed);
  resetPale?.(view,changed);
}
el('mode').onchange=el('terrain').onchange=e=>{
  needsRange=true;
  el('warning').textContent='';
  applySource(e.target.id);
  if(e.target.id==='terrain')map.easeTo({pitch:el('terrain').checked?44:0,duration:400});
  inspect();
};
window.addEventListener('hashchange',event=>{
  // Closing an open profile resizes the map and saves the old view over
  // location.hash before this runs, so read the address that was requested.
  const view=parseView(new URL(event.newURL).hash);
  if (!view) return;
  el('lake').value=String(sites.indexOf(view.lake));
  el('warning').textContent='';
  if (el('terrain').checked!==view.terrain) {
    el('terrain').checked=view.terrain;
    applySource('terrain');
  }
  noteZoom();
  // Live conversion cannot show a shared overview. Use the archive instead of
  // changing the zoom and the URL that were shared.
  if (mode()==='live' && view.camera?.zoom<LAKE_ZOOM) {
    el('mode').value='static';
    applySource('mode');
    noteZoom('共有された広域の視点を表示するため、地形を「湖底 ＋ Mapterhorn」に切り替えました。');
  }
  if (!view.camera) showSettings(false);
  visible={};
  needsRange=true;
  jumpCamera(map,view.camera || fitView(defaultAngle));
  saveView();
  inspect();
});
archive.getMetadata().then(meta=>{
  if (meta?.encoding==='terrarium' && meta.format==='webp' && meta.zoom===13 && meta.tileSize===512) {
    el('count').textContent='湖底 Z13 · ' + meta.tiles + ' 枚';
  } else {
    throw Error('Unexpected PMTiles metadata');
  }
}).catch(e=>{
  console.error(e);
  if (mode()==='static') el('warning').textContent='PMTiles を読めません。接続を確認するか、動的変換を選んでください。';
});
