import {levels} from './levels.js';
import {depthsFromBed, hypsometry} from './colors.js';
import {lakeLighting} from './relief.js';
// Geospatial Information Authority of Japan, signed centimetres (0x800000 = NA).
export function cm(bytes, i) {
  const n = bytes[i] * 65536 + bytes[i + 1] * 256 + bytes[i + 2];
  return !bytes[i + 3] || n === 0x800000 ? null : n > 0x800000 ? n - 0x1000000 : n;
}

export function height(bytes, i) {
  return bytes[i + 3] ? bytes[i] * 256 + bytes[i + 1] + bytes[i + 2] / 256 - 32768 : null;
}

// GSI 14/256 and Terrarium 13/512 share a pixel grid. Round only after subtraction.
export function place(out, depth, surface, dx, dy, depths) {
  if (depth.length !== 256 ** 2 * 4 || depth.length !== surface.length ||
      out.length !== 512 ** 2 * 4) throw Error('タイルサイズが不正です');
  for (let j = 0; j < 256; j++) {
    let p = (j * 256) * 4, q = ((dy * 256 + j) * 512 + dx * 256) * 4;
    for (let k = 0; k < 256; k++, p += 4, q += 4) {
      const d = cm(depth, p), s = cm(surface, p);
      if (d === null || d < 0 || s === null) continue;
      const v = 0x800000 + Math.round((s - d) * 256 / 100);
      if (v < 0 || v > 0xffffff) throw Error('標高が Terrarium の範囲外です');
      if (depths) depths[q/4] = d;
      out[q] = v >>> 16;
      out[q+1] = (v >>> 8) & 255;
      out[q+2] = v & 255;
      out[q+3] = 255;
    }
  }
  return out;
}

export function merge(base, lake) {
  if (!lake) return base;
  if (lake.length !== base.length) throw Error('標高タイルの寸法が一致しません');
  const out = base.slice();
  for (let i = 0; i < lake.length; i += 4) {
    if (lake[i+3] !== 255) continue;
    out[i] = lake[i];
    out[i+1] = lake[i+1];
    out[i+2] = lake[i+2];
    out[i+3] = 255;
  }
  return out;
}

// With no surrounding terrain, place every reference water surface at zero.
// This is only a mesh for rendering. Measurements use the original elevations.
function lakeMesh(depths) {
  const out=new Uint8ClampedArray(512*512*4);
  for (let i=0;i<out.length;i+=4) {
    const v=0x800000-Math.round((depths?.[i/4] ?? 0)*256/100);
    out[i]=v>>>16;
    out[i+1]=(v>>>8)&255;
    out[i+2]=v&255;
    out[i+3]=255;
  }
  return out;
}

export async function readImage(url, size, signal) {
  const response = await fetch(url, {signal});
  if (response.status === 404 || response.status === 204) return null;
  if (!response.ok) throw Error('HTTP ' + response.status + ' ' + url);
  return decodeImage(await response.blob(), size, url);
}

export async function decodeImage(blob, size, url) {
  const img = await createImageBitmap(blob, {
    colorSpaceConversion: 'none', premultiplyAlpha: 'none'
  });
  try {
    if (img.width !== size || img.height !== size) throw Error('予期しない画像サイズ ' + url);
    const ctx = new OffscreenCanvas(size, size).getContext('2d', {willReadFrequently:true});
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, size, size).data;
  } finally { img.close(); }
}

export async function toPng(bytes) {
  const canvas = new OffscreenCanvas(512, 512);
  const data = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.length);
  canvas.getContext('2d').putImageData(new ImageData(data, 512, 512), 0, 0);
  return (await canvas.convertToBlob({type:'image/png'})).arrayBuffer();
}

export const LAKE_ZOOM=13, MAX_DEM_ZOOM=16;
// Below Z13 the static lakebed is reduced in the browser for the overview.
export const MIN_ZOOM=9;

// Average one Z13 tile into its cell of an overview tile. Only valid pixels
// count, and a cell needs at least half its area so shorelines do not grow.
export function shrink(out, {lake,depths}, delta, dx, dy) {
  const step=2**delta, size=512/step;
  for (let j=0;j<size;j++) for (let i=0;i<size;i++) {
    let sum=0, water=0, n=0;
    for (let y=j*step;y<(j+1)*step;y++) for (let x=i*step;x<(i+1)*step;x++) {
      const p=y*512+x;
      if (lake[4*p+3]!==255) continue;
      sum+=lake[4*p]*65536+lake[4*p+1]*256+lake[4*p+2];
      water+=depths[p];
      n++;
    }
    if (2*n<step*step) continue;
    const q=(dy*size+j)*512+dx*size+i, v=Math.round(sum/n);
    out.lake[4*q]=v>>>16;
    out.lake[4*q+1]=(v>>>8)&255;
    out.lake[4*q+2]=v&255;
    out.lake[4*q+3]=255;
    out.depths[q]=Math.round(water/n);
  }
}


// Select the child's footprint in the original parent tile. Copy complete
// 32-bit samples (RGBA, signed centimetres or float lighting) without interpolation.
function childPixels(bytes, delta, x, y) {
  if (!bytes || !delta) return bytes;
  const size=512>>delta;
  const origin=(y%2**delta)*size*512+(x%2**delta)*size;
  const src=new Uint32Array(bytes.buffer,bytes.byteOffset,512*512);
  const out=new bytes.constructor(bytes.length);
  const dest=new Uint32Array(out.buffer);
  for(let j=0;j<512;j++) {
    const start=origin+(j>>delta)*512;
    for(let i=0;i<512;i++) dest[j*512+i]=src[start+(i>>delta)];
  }
  return out;
}

export const GSI = 'https://cyberjapandata.gsi.go.jp/xyz';
export const BASE = 'https://tiles.mapterhorn.com';

export async function convert(x, y, signal, read = readImage, root = GSI, depths) {
  const lake = new Uint8ClampedArray(512 * 512 * 4);
  // Do not request a surface for missing depth tiles.
  for (const dy of [0, 1]) {
    await Promise.all([0, 1].map(async dx => {
      signal?.throwIfAborted();
      const path = '/14/' + (2*x+dx) + '/' + (2*y+dy) + '.png';
      const d = await read(root + '/lakedepth' + path, 256, signal);
      if (!d) return;
      const s = await read(root + '/lakedepth_standard' + path, 256, signal);
      if (!s) throw Error("基準水面タイルがありません " + path);
      place(lake, d, s, dx, dy, depths);
    }));
  }
  return lake;
}

// Share the same numeric pixels between the relief and its colored raster.
// Cancel a fetch only when both layers have abandoned it.
function sharedTiles(limit) {
  const cache=new Map(), pending=new Map();
  return async (key, signal, load) => {
    signal.throwIfAborted();
    if (cache.has(key)) return cache.get(key);
    let job=pending.get(key);
    if (!job) {
      const ctrl=new AbortController();
      job={ctrl,users:0};
      pending.set(key,job);
      job.promise=Promise.resolve().then(()=>load(ctrl.signal)).then(result=>{
        ctrl.signal.throwIfAborted();
        if (cache.size>=limit) cache.delete(cache.keys().next().value);
        cache.set(key,result);
        return result;
      }).finally(()=>{
        if (pending.get(key)===job) pending.delete(key);
      });
    }
    job.users++;
    const cancel=()=>{
      if (--job.users===0 && pending.get(key)===job) {
        pending.delete(key);
        job.ctrl.abort();
      }
    };
    signal.addEventListener('abort',cancel,{once:true});
    try { return await job.promise; }
    finally { signal.removeEventListener('abort',cancel); }
  };
}

// Run at most limit jobs at once and skip the ones abandoned while waiting.
function limiter(limit) {
  const waiting=[];
  let active=0;
  return async (signal, run) => {
    if (active<limit) active++;
    else await new Promise(resolve=>waiting.push(resolve));
    try {
      signal.throwIfAborted();
      return await run();
    } finally {
      const next=waiting.shift();
      if (next) next(); else active--;
    }
  };
}

/**
 * @param {object} [options]
 * @param {typeof readImage} [options.read]
 * @param {typeof toPng} [options.encode]
 * @param {string} [options.base]
 * @param {string} [options.gsi]
 * @param {typeof levels} [options.index]
 * @param {(z:number,x:number,y:number,signal:AbortSignal)=>Promise<Uint8ClampedArray|null>} [options.readArchive]
 * @param {(mode:string,key:string,lake:Uint8ClampedArray|null,ground:Uint8ClampedArray|null,depths:Int32Array|null,level:number)=>void} [options.onLake]
 * @param {(error:unknown)=>void} [options.onError]
 */
export function createProtocol({read = readImage, encode = toPng, base = BASE,
    gsi = GSI, index = levels, readArchive, onLake = () => {}, onError = () => {}} = {}) {
  const ground=sharedTiles(32), overlays=sharedTiles(32);
  // Neighbouring zoom levels read the same Z13 tiles, often at the same time.
  const details=sharedTiles(16), queue=limiter(8);
  const archived=Object.keys(index).map(key=>key.split('/').slice(1).map(Number));
  async function archiveTile(x,y,signal) {
    const key=[LAKE_ZOOM,x,y].join('/');
    const lake=await readArchive(LAKE_ZOOM,x,y,signal);
    return {lake,depths:depthsFromBed(lake,index[key])};
  }
  // The index names every archived tile, so empty children are never requested.
  async function overview(z,x,y,signal) {
    const delta=LAKE_ZOOM-z;
    const children=archived.filter(([i,j])=>i>>delta===x && j>>delta===y);
    if (!children.length) return null;
    const out={lake:new Uint8ClampedArray(512*512*4),depths:new Int32Array(512*512)};
    const errors=[];
    await Promise.all(children.map(async([i,j])=>{
      const key=[LAKE_ZOOM,i,j].join('/');
      try {
        const tile=await details(key,signal,s=>queue(s,()=>archiveTile(i,j,s)));
        if (!tile.lake) throw Error('湖底タイルがありません '+key);
        shrink(out,tile,delta,i-(x<<delta),j-(y<<delta));
      } catch(error) {
        signal.throwIfAborted();
        errors.push(error);
      }
    }));
    // A failed child read can be shared by several zooms. Keep the partial
    // pixels on this overview's own error so other grids cannot overwrite them.
    if (errors.length) {
      const error=new AggregateError(errors,'湖底タイルの一部を取得できません '+[z,x,y].join('/'));
      error.partial=out;
      throw error;
    }
    return out;
  }
  async function terrain(z,x,y,signal,minZoom=MIN_ZOOM) {
    const key=[z,x,y].join('/');
    const data=await ground(key,signal,s=>read(base+'/'+key+'.webp',512,s));
    if(data) return {land:data,level:z};
    if(z<=minZoom) throw Error('背景の標高を取得できません '+key);
    // Only a missing tile (204/404) falls back. Keep the actual source zoom.
    const parent=await terrain(z-1,x>>1,y>>1,signal,minZoom);
    return {land:childPixels(parent.land,1,x,y),level:parent.level};
  }
  function water(mode,z,x,y,signal) {
    if (mode==='lake') mode='static'; // The archive and its cache are shared.
    return overlays([mode,z,x,y].join('/'),signal,async s=>{
      if (z<LAKE_ZOOM) return overview(z,x,y,s);
      if (mode==='static') return archiveTile(x,y,s);
      const depths=new Int32Array(512*512);
      const lake=await convert(x,y,s,read,gsi,depths);
      return {lake,depths};
    });
  }
  async function protocol({url}, {signal}) {
    const [address,query]=url.split('?');
    const match = /^lakebed:\/\/(?:(depth|elevation)\/)?(live|static|base|lake)\/(\d+)\/(\d+)\/(\d+)$/.exec(address);
    if (!match) throw Error('不正なタイル URL');
    const [, metric, mode, z, x, y] = match;
    const params=new URLSearchParams(query);
    const bounds=params.get('range');
    const relief=params.get('relief') || 'auto';
    if (!['auto','weak','normal','strong','off'].includes(relief)) throw Error('陸域の陰影が不正です');
    const ranges=bounds ? bounds.split(',').map(Number) : null;
    if (ranges && (ranges.length!==4 || !ranges.every(Number.isFinite) ||
        ranges[0]>=ranges[1] || ranges[2]>=ranges[3])) throw Error('段彩の範囲が不正です');
    if (+z > MAX_DEM_ZOOM || +x >= 2**z || +y >= 2**z) throw Error('タイル範囲外');
    signal.throwIfAborted();
    const key = [z,x,y].join('/');
    const landPromise=mode==='lake' ? {land:null,level:0} : terrain(+z,+x,+y,signal);
    const delta=Math.max(0,+z-LAKE_ZOOM);
    const px=x>>delta, py=y>>delta;
    const lakeLevel=Math.min(+z,LAKE_ZOOM);
    const lakePromise=mode==='base' || mode==='live' && +z<LAKE_ZOOM ? null :
      water(mode,lakeLevel,px,py,signal).catch(error=>{
        signal.throwIfAborted();
        onError(error);
        return error.partial || null;
      });
    const [{land,level},overlay]=await Promise.all([landPromise,lakePromise]);
    signal.throwIfAborted();
    const lake=childPixels(overlay?.lake || null,delta,+x,+y);
    const depths=childPixels(overlay?.depths || null,delta,+x,+y);
    onLake(mode,key,lake,land,depths,level);
    // Shade once on the source grid, before cropping Z14–16 children. Adjacent
    // children then see the same slopes on either side of their shared edge.
    let bedLight=null;
    if (metric && overlay?.lake) {
      overlay.light ??= lakeLighting(overlay.lake,lakeLevel,py);
      bedLight=childPixels(overlay.light,delta,+x,+y);
    }
    const data=await encode(metric
      ? hypsometry(land,lake,depths,metric,+z,+y,ranges,level,lakeLevel,relief,bedLight)
      : land ? merge(land,lake) : lakeMesh(depths));
    signal.throwIfAborted();
    return {data};
  }

  // Profiles use the same native pixels and cache as the map. A failed
  // lake request must not silently turn into a land-only measurement.
  protocol.profileTile=async (mode,x,y,signal)=>{
    const [{land},overlay]=await Promise.all([
      // Profiles require the native Z13 samples, even over missing terrain.
      mode==='lake' ? {land:null} : terrain(LAKE_ZOOM,x,y,signal,LAKE_ZOOM),
      mode==='base' ? null : water(mode,LAKE_ZOOM,x,y,signal)
    ]);
    return {land,...overlay};
  };
  return protocol;
}

export const attribution = '<a href="https://maps.gsi.go.jp/development/ichiran.html#lakedepth" target="_blank" rel="noopener">国土地理院（加工）</a> <a href="https://mapterhorn.com/attribution/" target="_blank" rel="noopener">© Mapterhorn</a>';

/** @returns {import('maplibre-gl').RasterDEMSourceSpecification} */
export function source(mode = 'live') {
  return {type:'raster-dem', encoding:'terrarium', tileSize:512, minzoom:MIN_ZOOM, maxzoom:MAX_DEM_ZOOM,
    tiles:['lakebed://' + mode + '/{z}/{x}/{y}'], attribution};
}

// MapLibre GL JS 5.24 uses an extra parent level for the terrain mesh.
// Match the mesh and raster sources at each zoom. Far tiles use the level of
// the map zoom too, so they never fall below minzoom at high pitch.
export function alignTerrain(map) {
  for (const id of ['dem','tint']) {
    const src=map.getSource(id);
    if (src) {
      src.roundZoom=false;
      src.calculateTileZoom=zoom=>Math.max(MIN_ZOOM,zoom);
    }
  }
  const mesh=map.terrain?.tileManager;
  if (mesh) {
    mesh.deltaZoom=0;
    mesh.tileSize=mesh.tileManager.tileSize=512;
    // MapLibre also loads hidden parents of the mesh tiles down to minzoom. Keep
    // the ones used at Z14 and above, without building overviews for them.
    mesh.tileManager._addTerrainIdealTiles=ids=>ids.concat(ids.flatMap(id=>
      id.canonical.z>LAKE_ZOOM ? [id.scaledTo(id.canonical.z-1),id.scaledTo(LAKE_ZOOM)] : []));
  }
}

// In 5.24 an ease can leave the center elevation frozen. At the end of a
// pan or zoom allow newly loaded terrain to meet the marker at map.getCenter().
export function releaseElevation(map) {
  if (!map._elevationFreeze) return;
  map._elevationFreeze=false;
  map.triggerRepaint();
}

// A jump can also interrupt a running ease.
export function jumpCamera(map, view) {
  map.stop();
  map._elevationFreeze=false;
  map.jumpTo(view);
}

// Keep the GL style and camera intact while swapping the numeric source.
export function updateSources(map, view, changed) {
  if (changed==='metric') {
    map.getSource('tint')?.setTiles(view.sources.tint.tiles);
    return;
  }
  if (changed==='mode') {
    // Detach both old sources to cancel outstanding requests and discard cached
    // meshes. Keep the camera, controls and any profile layers in place.
    if (map.getTerrain()) map.setTerrain(null);
    if (map.getLayer('hypsometry')) map.removeLayer('hypsometry');
    for (const id of ['dem','tint']) {
      if (map.getSource(id)) map.removeSource(id);
      if (view.sources[id]) map.addSource(id,view.sources[id]);
    }
    if (view.sources.tint) {
      const layer=view.layers.find(l=>l.id==='hypsometry');
      map.addLayer(layer,map.getLayer('transect-outline') ? 'transect-outline' : undefined);
    }
  }
  if (view.terrain || changed==='terrain') map.setTerrain(view.terrain || null);
  alignTerrain(map);
}
