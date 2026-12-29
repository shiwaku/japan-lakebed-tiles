import {MIN_ZOOM,MAX_DEM_ZOOM} from './lake.js';

export function gridZoom(map) {
  return Math.max(MIN_ZOOM,Math.min(MAX_DEM_ZOOM,Math.floor(map.getZoom())));
}

// All display ranges are in metres. NoData and the separate water mask are
// excluded before sampling. One range spans every tile, even at high pitch.
export function lakeRange(site, metric) {
  if (metric==='depth') return [0,site.maxDepth];
  return [Math.round((Math.min(...site.levels)-site.maxDepth)*100)/100,Math.max(...site.levels)];
}

export function stretch(values, minimumSpan, nonnegative=false) {
  if (values.length<12) return null;
  values.sort((a,b)=>a-b);
  const drop=Math.floor(values.length*0.02);
  let lo=values[drop], hi=values[values.length-1-drop];
  if (hi===lo) {lo=values[0];hi=values.at(-1);}
  const span=Math.max(minimumSpan,hi-lo);
  const step=10**(Math.floor(Math.log10(span))-1);
  const lower=Math.min(lo,(lo+hi-span)/2);
  const bottom=nonnegative?Math.max(0,lower):lower;
  return [Math.floor(bottom/step+1e-8),Math.ceil((bottom+span)/step-1e-8)]
    .map(n=>Math.round(n*step*100)/100 || 0);
}

// Sample on a screen grid so nearby and distant tiles are weighted by
// their screen area. Project onto the center plane without a GPU read per sample.
export function visibleRanges(map, tiles, metric, includeWater) {
  const {clientWidth:w,clientHeight:h}=map.getCanvas();
  const z=map.getCenterElevation();
  const land=[], water=[];
  const level=gridZoom(map);
  const size=2**level*512;
  for (let row=0;row<48;row++) for(let col=0;col<64;col++) {
    const point={x:(col+.5)*w/64,y:(row+.5)*h/48};
    const pos=map.transform.screenPointToMercatorCoordinateAtZ(point,z);
    const x=Math.floor(pos.x*size), y=Math.floor(pos.y*size);
    const tile=tiles.get(level+'/'+(x>>9)+'/'+(y>>9));
    if (!tile) continue;
    const p=(y&511)*512+(x&511), i=p*4;
    const lake=tile.lake?.[i+3]===255;
    if(lake && !includeWater) continue;
    const data=lake ? tile.lake : tile.ground;
    if (data?.[i+3]!==255) continue;
    const height=data[i]*256+data[i+1]+data[i+2]/256-32768;
    if (!lake) {
      if(height>0) land.push(height);
    } else if (metric==='elevation') water.push(height);
    else if (tile.depths) water.push(tile.depths[p]/100);
  }
  return {land:stretch(land,2,true),water:stretch(water,.1,metric==='depth')};
}
