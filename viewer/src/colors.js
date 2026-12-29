import {heights, hillshade, lakeLighting, metresPerPixel} from './relief.js';

// Elevations and the legend share the same linear scale.
export const groundRamp = [
  [0, 120, 185, 87],
  [100, 157, 202, 100],
  [250, 188, 212, 119],
  [450, 223, 210, 149],
  [700, 187, 172, 144],
  [1100, 177, 149, 102],
  [1550, 170, 126, 60],
  [2150, 185, 132, 53],
  [2750, 220, 169, 82],
  [3250, 238, 204, 146],
  [3776, 255, 253, 241],
]
// Give lowland greens room even in a short local elevation range.
const localRamp = [
  [0, 120, 185, 87], [480, 150, 201, 95], [1030, 188, 212, 119],
  [1550, 217, 221, 137], [2050, 233, 215, 153], [2660, 213, 176, 122],
  [3120, 184, 139, 99], [3480, 216, 187, 149], [3776, 249, 241, 215]
]
export const elevationGradient = (local=false) =>
  'linear-gradient(90deg,' +
  (local ? localRamp : groundRamp)
    .map(([m, r, g, b]) => 'rgb(' + [r, g, b].join(',') + ') ' + (100 * m) / 3776 + '%')
    .join(',') +
  ')'

const makePalette = ramp => Array.from({ length: 3777 }, (_, h) => {
  let index = 1
  while (h > ramp[index][0]) index++
  const a = ramp[index - 1],
    b = ramp[index]
  return [1, 2, 3].map((k) => a[k] + ((b[k] - a[k]) * (h - a[0])) / (b[0] - a[0]))
})

const nationalPalette=makePalette(groundRamp), localPalette=makePalette(localRamp)

// Separable 1-4-6-4-1 filter on a temporary copy for lighting only.
// Leave edge samples untouched instead of padding tiles with zeros.
function smoothLand(ground, step) {
  const pass=(src,stride,vertical)=>{
    const dst=new Float32Array(src.length);
    for (let i=0;i<src.length;i++) {
      const k=vertical ? i>>9 : i&511;
      const h=src[i];
      if (k<2*step || k>=512-2*step || !(h>0)) {
        dst[i]=h;
        continue;
      }
      const a=src[i-2*stride], b=src[i-stride], c=src[i+stride], d=src[i+2*stride];
      dst[i]=a>0 && b>0 && c>0 && d>0 ? (a+4*b+6*h+4*c+d)/16 : h;
    }
    return dst;
  };
  return pass(pass(ground,step,false),step*512,true);
}

// Use the broad slope to weight the lights, keeping the local slope for detail.
const shadeRGB=[26,48,76], sunRGB=[255,248,217];
const bedShade=[1,7,27], bedSun=[210,248,255];
function landLight(out,p,color,dx,dy,strength,grid,i,x,y,step,spacing) {
  if (strength==='off') {
    for (let k=0;k<3;k++) out[p+k]=color[k];
    return;
  }
  let ridge=0, aspectX=dx, aspectY=dy;
  const radius=6*step;
  // Taper the broad component into the local slope near tile edges.
  const weight=Math.min(1,Math.min(x,511-x,y,511-y)/radius-1);
  if (weight>0) {
    const l=grid[i-radius], r=grid[i+radius], n=grid[i-512*radius], s=grid[i+512*radius];
    if (Math.min(l,r,n,s)>0) {
      const width=2*radius*spacing;
      aspectX+=weight*((r-l)/width-dx);
      aspectY+=weight*((s-n)/width-dy);
      dx+=0.3*(aspectX-dx);
      dy+=0.3*(aspectY-dy);
      ridge=weight*(4*grid[i]-l-r-n-s)/(2*width);
    }
  }
  const slope2=dx*dx+dy*dy;
  const gain=strength==='auto' ? 1.7+2.4/(1+16*slope2) :
    strength==='strong' ? 3.2 : strength==='normal' ? 1.6 : 0.8;
  const light=hillshade(dx,dy,aspectX,aspectY);
  const contrast=gain*(1.45*light+0.85*ridge);
  const tone=contrast/Math.sqrt(1+contrast*contrast);
  const target=tone<0 ? shadeRGB : sunRGB;
  const amount=Math.abs(tone)*(tone<0 ? 0.86 : 0.92);
  for (let k=0;k<3;k++) out[p+k]=color[k]+amount*(target[k]-color[k]);
}

// Each legend tick is a physical value. Subdivide each interval into four tints.
const blues = ['#c8f3f5','#93dfef','#5fbee4','#3da3d9','#278cc9','#1b6cb2','#135298','#123b80'];
export const scales = {
  depth: [0,2,10,30,75,150,250,400].map((value,i)=>[value,blues[i]]),
  elevation: [-200,-100,0,100,250,500,900,1300].map((value,i)=>[value,blues[blues.length-1-i]])
};

export function bands(scale) {
  const result = [];
  for (const [i,[lower,color]] of scale.entries()) {
    const [upper,next] = scale[i+1] || [lower,color];
    const a = parseInt(color.slice(1),16), b = parseInt(next.slice(1),16);
    for (let q=0; q<(i===scale.length-1?1:4); ++q) {
      const rgb = [16,8,0].map(shift=>Math.round(((a>>shift)&255)*(1-q/4)+((b>>shift)&255)*q/4));
      result.push({value:lower+(upper-lower)*q/4, rgb});
    }
  }
  return result;
}

function lookup(scale) {
  const stops = bands(scale);
  const low = stops[0].value*100, high = stops.at(-1).value*100;
  const table = new Uint8Array(high-low+1);
  let i=0;
  for (let cm=low; cm<=high; ++cm) {
    if (i+1<stops.length && cm>=stops[i+1].value*100) ++i;
    table[cm-low]=i;
  }
  return cm=>stops[table[Math.max(low,Math.min(high,cm))-low]].rgb;
}

// Equal spacing gives shallow lakes the same color contrast as deep lakes.
const waterPalette = Array.from({length:701},(_,i)=>{
  const j=Math.min(6,Math.floor(i/100)), t=i/100-j;
  const a=parseInt(blues[j].slice(1),16);
  const b=parseInt(blues[j+1].slice(1),16);
  return [16,8,0].map(k=>((a>>k)&255)*(1-t)+((b>>k)&255)*t);
});
const clamp=(index,limit)=>Math.max(0,Math.min(limit,Math.round(index)));

const depth = lookup(scales.depth);
const elevation = lookup(scales.elevation);

// Decode the GSI reference level only where lake pixels exist. Multi-level
// tiles store [first pixel, level in cm, ...] runs in row-major order.
export function depthsFromBed(lake, entry) {
  if (entry===undefined || !lake) return null;
  const depths=new Int32Array(lake.length/4);
  const runs=Array.isArray(entry) ? entry : [0,entry];
  let j=0;
  for (let p=0; p<depths.length; ++p) {
    if (j+2<runs.length && p===runs[j+2]) j+=2;
    if (lake[4*p+3]===255) {
      const h=(lake[4*p]*256+lake[4*p+1]-32768)+lake[4*p+2]/256;
      depths[p]=Math.max(0,runs[j+1]-Math.round(h*100));
    }
  }
  return depths;
}

// Shade the two surfaces independently, including when both layers are on.
export function hypsometry(land, lake, depths, metric, z, tileY, ranges=null, landLevel=z, lakeLevel=z, relief='auto', bedLight=null) {
  const [landMin,landMax,waterMin,waterMax]=ranges || [0,3776,0,400];
  const landFactor=3776/(landMax-landMin);
  const waterFactor=700/(waterMax-waterMin);
  const out=new Uint8ClampedArray(512*512*4);
  if (!land && !lake) return out;
  const ground=land && heights(land);
  if (lake && !bedLight) bedLight=lakeLighting(lake,z,tileY,2**(z-lakeLevel));
  const step=2**(z-landLevel);
  const palette=ranges ? localPalette : nationalPalette;
  const slopes=ground && relief!=='off' ? smoothLand(ground,step) : ground;
  const spacing=metresPerPixel(z,tileY);
  for(let i=0;i<out.length/4;i++) {
    const p=4*i;
    if (lake && lake[p+3]===255) {
      const h=lake[p]*256+lake[p+1]+lake[p+2]/256-32768;
      let rgb;
      if (metric==='depth' && !depths) rgb=[71,158,211];
      else if (ranges) {
        const value=metric==='elevation' ? waterMax-h : depths[i]/100-waterMin;
        rgb=waterPalette[clamp(value*waterFactor,700)];
      } else rgb=metric==='elevation' ? elevation(Math.round(h*100)) : depth(depths[i]);
      const light=bedLight[i];
      const target=light<0 ? bedShade : bedSun;
      const amount=Math.abs(light)/Math.sqrt(1+light*light);
      for (let k=0;k<3;k++) out[p+k]=rgb[k]+amount*(target[k]-rgb[k]);
      out[p+3]=255;
      continue;
    }
    if (!ground || !Number.isFinite(ground[i])) continue;
    const h=ground[i];
    out[p+3]=255;
    if (h<=0) {
      out[p]=83; out[p+1]=194; out[p+2]=242;
      continue;
    }
    const x=i%512, y=i>>9;
    // Differentiate at native spacing. Repeated pixels in an overzoomed
    // source otherwise alternate between flat and exaggerated slopes.
    const left=Math.min(Math.floor(x/step),2)*step;
    const right=Math.min(Math.floor((511-x)/step),2)*step;
    const up=Math.min(Math.floor(y/step),2)*step;
    const down=Math.min(Math.floor((511-y)/step),2)*step;
    const dx=(slopes[i+right]-slopes[i-left])/((left+right)*spacing);
    const dy=(slopes[i+512*down]-slopes[i-512*up])/((up+down)*spacing);
    const rgb=palette[clamp((h-landMin)*landFactor,3776)];
    const gx=Number.isFinite(dx)?dx:0, gy=Number.isFinite(dy)?dy:0;
    landLight(out,p,rgb,gx,gy,relief,slopes,i,x,y,step,spacing);
  }
  return out;
}
