import {alignTerrain,updateSources} from './lake.js';
import {PMTiles} from 'pmtiles';
import {local} from './config.js';
import {paleLayers} from './pale-style.js';

async function loadPale(lib,signal) {
  const response=await fetch('./pale.json',{signal});
  if (!response.ok) throw Error('淡色地図スタイルを取得できません');
  const pale=await response.json();
  signal.throwIfAborted();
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
  pale.layers=paleLayers(pale.layers);
  return pale;
}

// Keep the loaded tiles across toggles. While hidden the overlay has no camera
// listeners and receives no source changes, even when switching terrain modes.
export function mountPale(map,lib,terrainStyle) {
  const container=document.getElementById('pale');
  const warning=document.getElementById('pale-warning');
  const lifetime=new AbortController();
  let pale, overlay, loading=false, ready=false, needsSync=true, pending=false;
  const camera=()=>({center:map.getCenter(),zoom:map.getZoom(),pitch:map.getPitch(),
    bearing:map.getBearing(),roll:map.getRoll(),padding:map.getPadding(),elevation:map.getCenterElevation()});

  function moved() { needsSync=true; }
  function resize() { overlay.resize(); moved(); }
  function sync() {
    // A DEM load can change the center elevation without a move. Paint in the
    // same frame as the main map so the linework keeps up while dragging.
    if (!needsSync && overlay.getCenterElevation()===map.getCenterElevation()) return;
    needsSync=false;
    overlay.jumpTo(camera()).redraw();
  }
  function pause() {
    map.off('move',moved);
    map.off('resize',resize);
    map.off('render',sync);
  }
  function resume() {
    if (pending) {
      updateTerrain(terrainStyle(),'mode');
      pending=false;
    }
    resize();
    sync();
    map.on('move',moved);
    map.on('resize',resize);
    map.on('render',sync);
  }
  function updateTerrain(view,changed) {
    if (!overlay) return; // Its initial style will use the latest selection.
    if (!ready || container.hidden) {
      pending=true;
      return;
    }
    updateSources(overlay,{sources:{dem:view.sources.dem},terrain:view.terrain},changed);
    moved();
  }
  async function setVisible(visible) {
    container.hidden=warning.hidden=!visible;
    if (!visible) return pause();
    if (ready) return resume();
    if (loading || overlay) return;
    loading=true;
    warning.textContent='';
    try {
      pale ??= await loadPale(lib,lifetime.signal);
      if (container.hidden || lifetime.signal.aborted) return;
      const {sources,terrain}=terrainStyle();
      const style={...pale,sources:{...pale.sources,...(sources.dem?{dem:sources.dem}:{})},
        ...(terrain?{terrain}:{})};
      overlay=new lib.Map({container:'pale',style,...camera(),maxPitch:60,
        centerClampedToGround:false,trackResize:false,
        interactive:false,attributionControl:false,renderWorldCopies:false,fadeDuration:0});
      overlay.on('error',e=>{
        console.warn(e.error);
        warning.textContent='淡色地図の一部を読み込めませんでした。';
      });
      overlay.once('style.load',()=>{
        ready=true;
        alignTerrain(overlay);
        if (!container.hidden) resume();
      });
    } catch (error) {
      if (lifetime.signal.aborted) return;
      console.error(error);
      warning.textContent='淡色地図を読み込めませんでした。';
    } finally {
      loading=false;
    }
  }
  map.once('remove',()=>{
    lifetime.abort();
    pause();
    overlay?.remove();
    if (pale) lib.removeProtocol('gsianno');
  });
  return {setVisible,updateTerrain};
}
