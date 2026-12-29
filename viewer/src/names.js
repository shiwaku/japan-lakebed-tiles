import {alignTerrain,updateSources} from './lake.js';
import {PMTiles} from 'pmtiles';
import {local} from './config.js';

// The GSI pale style is rendered with the same terrain and camera. Multiplication
// only affects the display, never the Terrarium colors used to compute elevations.
export async function mountPale(map,lib,terrainStyle) {
  const response=await fetch('./pale.json');
  if (!response.ok) throw Error('淡色地図スタイルを取得できません');
  const pale=await response.json();
  const archive=new PMTiles(local
    ? new URL('/local/optimal_bvmap-v1.pmtiles',location.href).href
    : pale.sources.v.tiles[0].replace(/^pmtiles:\/\//,'').split('/{z}')[0]);
  lib.addProtocol('gsianno',async ({url},{signal})=>{
    const [z,x,y]=url.slice('gsianno://'.length).split('/').map(Number);
    const tile=await archive.getZxy(z,x,y,signal);
    return {data:tile?.data || new ArrayBuffer(0)};
  });
  pale.sources.v.tiles=['gsianno://{z}/{x}/{y}'];
  pale.sources.v.minzoom=4;
  if(local) {
    pale.glyphs=location.origin+'/local/glyphs/{fontstack}/{range}.pbf';
    pale.sprite=location.origin+'/local/sprite/std';
  }
  // Omit the solid land/water areas. Keep the pale linework, buildings,
  // contours, symbols and annotations; boost only lake and mountain labels.
  pale.layers=pale.layers.filter(l=>!['background','行政区画','水域'].includes(l.id));
  for (const l of pale.layers) {
    if(l['source-layer']==='Anno' && l.paint?.['text-color'] && !JSON.stringify(l.paint['text-color']).includes('"zoom"')) {
      l.paint['text-color']=['match',['get','vt_code'],321,'#0d3454',
        [311,312,313,314,315,316],'#34312b',l.paint['text-color']];
    }
  }
  function style() {
    const {sources,terrain}=terrainStyle();
    return {...pale,sources:{...pale.sources,...(sources.dem?{dem:sources.dem}:{})},...(terrain?{terrain}:{})};
  }
  const camera=()=>({center:map.getCenter(),zoom:map.getZoom(),pitch:map.getPitch(),
    bearing:map.getBearing(),roll:map.getRoll(),padding:map.getPadding(),elevation:map.getCenterElevation()});
  const overlay=new lib.Map({container:'pale',style:style(),...camera(),maxPitch:60,
    centerClampedToGround:false,trackResize:false,
    interactive:false,attributionControl:false,renderWorldCopies:false,fadeDuration:0});
  overlay.on('error',e=>{
    console.warn(e.error);
    document.getElementById('pale-warning').textContent='淡色地図の一部を読み込めませんでした。';
  });
  // During a drag, move fires inside the main map's animation frame. Waiting
  // for a second frame to paint the overlay leaves the linework one step behind.
  let needsSync=true;
  map.on('move',()=>{needsSync=true});
  map.on('resize',()=>{overlay.resize();needsSync=true});
  let ready=false, pending;
  overlay.once('style.load',()=>{
    ready=true;
    if (pending) updateSources(overlay,pending,'mode');
    else alignTerrain(overlay);
    overlay.jumpTo(camera());
    map.on('render',()=>{
      // DEM loads can change the main map's center elevation without a move.
      if (!needsSync && overlay.getCenterElevation()===map.getCenterElevation()) return;
      needsSync=false;
      overlay.jumpTo(camera()).redraw();
    });
  });
  map.on('remove',()=>overlay.remove());
  return (view,changed)=>{
    const next={sources:{dem:view.sources.dem},terrain:view.terrain};
    if (ready) updateSources(overlay,next,changed);
    else pending=next;
    needsSync=true;
  };
}
