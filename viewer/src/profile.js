import {height,LAKE_ZOOM} from './lake.js';

const rad=Math.PI/180;
const size=2**LAKE_ZOOM*512;

function pixel([lng,lat]) {
  return [(lng+180)/360*size,(1-Math.asinh(Math.tan(lat*rad))/Math.PI)/2*size];
}

function distance([x,y],[u,v]) {
  const a=Math.sin((v-y)*rad/2)**2+Math.cos(y*rad)*Math.cos(v*rad)*Math.sin((u-x)*rad/2)**2;
  return 2*6371000*Math.asin(Math.sqrt(a));
}

// Trace the straight line in Web Mercator, accumulating horizontal distance
// on the sphere. Read one native tile at a time, including off-screen tiles.
export async function sampleLine(start,end,readTile,signal) {
  const length=distance(start,end);
  if (!(length>=1 && length<=150000)) throw new RangeError('距離が 1 m〜150 km になるように始点から再指定してください。');
  const count=Math.min(2048,Math.ceil(length/8));
  const [x,y]=pixel(start), [u,v]=pixel(end);
  const rows=[];
  let tile,col,row,meters=0,previous=start;
  for(let i=0;i<=count;i++) {
    const px=x+(u-x)*i/count, py=y+(v-y)*i/count;
    const tx=Math.floor(px/512), ty=Math.floor(py/512);
    if(tx!==col || ty!==row) {
      signal.throwIfAborted();
      tile=await readTile(tx,ty,signal);
      signal.throwIfAborted();
      col=tx;
      row=ty;
    }
    const point=i===0 ? start : i===count ? end :
      [px/size*360-180,Math.atan(Math.sinh(Math.PI*(1-2*py/size)))/rad];
    meters+=distance(previous,point);
    previous=point;
    const p=(Math.floor(py)%512)*512+Math.floor(px)%512;
    const water=tile.lake?.[4*p+3]===255;
    const data=water ? tile.lake : tile.land;
    const elevation=data ? height(data,4*p) : null;
    const depth=water && tile.depths ? tile.depths[p]/100 : null;
    rows.push({point,distance:meters,elevation,depth});
  }
  return rows;
}

export function summarize(rows) {
  const valid=rows.filter(r=>r.elevation!==null);
  if (!valid.length) return null;
  const min=Math.min(...valid.map(r=>r.elevation));
  const max=Math.max(...valid.map(r=>r.elevation));
  const top=Math.max(...valid.map(r=>r.elevation+(r.depth??0)));
  const depths=valid.map(r=>r.depth).filter(d=>d!==null);
  return {min,top,delta:max-min,maxDepth:depths.length?Math.max(...depths):null};
}

export function profileCSV(rows) {
  return ['distance_m,longitude,latitude,elevation_m,depth_m',...rows.map(r=>
    [r.distance.toFixed(2),...r.point.map(v=>v.toFixed(7)),r.elevation?.toFixed(2),r.depth?.toFixed(2)].join(',')
  )].join('\r\n');
}
