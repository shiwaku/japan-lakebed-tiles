import {sites} from './lakes.js';
import {MIN_ZOOM,RELIEF_MODES} from './lake.js';

const lakeName = s => s.prefecture + '/' + s.name;

function nearest([lng,lat]) {
  const scale=Math.cos(lat*Math.PI/180);
  const distance=s=>((s.center[0]-lng)*scale)**2 + (s.center[1]-lat)**2;
  return sites.reduce((a,b)=>distance(b)<distance(a)?b:a);
}

export function parseView(hash) {
  const [path,...options]=hash.replace(/^#/,'').split('&');
  const parts=path.split('/');
  if (parts.length<3) {
    // Links from the original lake picker used #<prefecture>%2F<name>.
    // They carry no camera, so the viewer fits the whole lake.
    let name;
    try { name=decodeURIComponent(path); } catch { return null; }
    const lake=sites.find(s=>lakeName(s)===name);
    return lake ? {lake,camera:null,terrain:true,layers:'both',names:true,relief:'auto'} : null;
  }
  if (parts.length>5 || parts.some(v=>!v.trim() || !Number.isFinite(Number(v)))) return null;
  const [zoom,lat,lng,bearing=0,pitch=0]=parts.map(Number);
  if (zoom<MIN_ZOOM || zoom>17 || lat<20 || lat>46 || lng<122 || lng>154 ||
      Math.abs(bearing)>180 || pitch<0 || pitch>60) return null;
  const params=new URLSearchParams(options.join('&'));
  const center=[lng,lat];
  const lake=sites.find(s=>lakeName(s)===params.get('lake')) || nearest(center);
  const layers=params.get('layers') || 'both';
  const relief=params.get('relief') || 'auto';
  return {lake,camera:{center,zoom,bearing,pitch},terrain:params.get('terrain')!=='0',
    layers:['ground','lake','none'].includes(layers)?layers:'both',
    names:params.get('names')!=='0',relief:RELIEF_MODES.includes(relief)?relief:'auto'};
}

export function viewHash({center,zoom,bearing,pitch},lake,terrain,layers='both',{names=true,relief='auto'}={}) {
  // Keep enough precision for the center pixel even at the lake's native zoom.
  const [lng,lat]=center.map(n=>+n.toFixed(7));
  const path=[+zoom.toFixed(3),lat,lng,+bearing.toFixed(2),+pitch.toFixed(2)].join('/');
  const params=new URLSearchParams();
  if (lake!==nearest([lng,lat])) params.set('lake',lakeName(lake));
  if (!terrain) params.set('terrain','0');
  if (layers!=='both') params.set('layers',layers);
  if (!names) params.set('names','0');
  if (relief!=='auto') params.set('relief',relief);
  return '#'+path+(params.size?'&'+params:'');
}
