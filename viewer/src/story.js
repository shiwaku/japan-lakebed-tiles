import {fitLake} from './fit.js';
import {stories} from './stories.js';

export const storyFor = lake => stories[lake.prefecture+'/'+lake.name];

// The guide has its own column (or row), so the supplied map dimensions
// exclude the entire reading panel. Keep north up for the written directions.
export function storyView(lake,step,width,height,area) {
  const {a,b}=storyFor(lake);
  const overview=fitLake({bounds:lake.bounds,center:lake.center,
    width,height,area,bearing:0,pitch:0,maxDepth:lake.maxDepth});
  if (step===0) return {...overview,bearing:0,pitch:0};

  // At the two stops show a local detail, scaled to the length of the route.
  // The deep stop needs extra room to see over the nearer shore in 3D.
  const latitude=a[1]*Math.PI/180;
  const span=Math.hypot(b[0]-a[0],(b[1]-a[1])/Math.cos(latitude));
  const space=Math.min(width-area.left-area.right,height-area.top-area.bottom);
  const zoom=Math.log2(360*space/(512*span));
  const cap=lake.maxDepth>150 ? 14 : 15.5;
  return {center:step===1?a:b,zoom:Math.min(cap,Math.max(overview.zoom+0.8,zoom)),
    pitch:step===1?42:34,bearing:0,padding:area};
}

export function sectionPath(rows) {
  if (rows.length<2 || rows.some(r=>r.depth===null)) return null;
  const depth=Math.max(...rows.map(r=>r.depth));
  const length=rows.at(-1).distance;
  if (!depth || !length) return null;
  return rows.map(({depth:d,distance},i)=>
    (i?'L':'M')+(300*distance/length).toFixed(2)+' '+(75*d/depth).toFixed(2)).join(' ');
}
