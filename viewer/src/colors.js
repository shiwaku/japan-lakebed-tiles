// Mapterhorn scale and northwest illumination adapted from shiwaku/chuo-shinkansen-3d
// viewer/src/relief.js. Elevations and the legend share the same linear scale.
export const groundRamp = [
  [0, 123, 184, 65],
  [100, 143, 191, 83],
  [250, 179, 196, 134],
  [450, 201, 193, 161],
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
  [0, 72, 144, 122], [480, 109, 162, 117], [1030, 158, 184, 122],
  [1550, 193, 201, 142], [2050, 219, 204, 155], [2660, 209, 167, 121],
  [3120, 194, 146, 112], [3480, 216, 187, 156], [3776, 244, 234, 211]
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

// Broad slopes carry most of the lighting. Keep a little fine relief and
// use the local height residual to distinguish spurs from sheltered valleys.
const shadeRGB=[26,48,76], sunRGB=[255,248,217];
function landLight(out,p,color,dx,dy,strength,grid,i,x,y,step,spacing) {
  if (strength==='off') {
    for (let k=0;k<3;k++) out[p+k]=color[k];
    return;
  }
  let ridge=0;
  const radius=6*step;
  // Taper the broad component into the local slope near tile edges.
  const weight=Math.min(1,x/radius-1,(511-x)/radius-1,y/radius-1,(511-y)/radius-1);
  if (weight>0) {
    const l=grid[i-radius], r=grid[i+radius], n=grid[i-512*radius], s=grid[i+512*radius];
    if (Math.min(l,r,n,s)>0) {
      const width=2*radius*spacing;
      dx+=0.58*weight*((r-l)/width-dx);
      dy+=0.58*weight*((s-n)/width-dy);
      ridge=weight*(4*grid[i]-l-r-n-s)/(2*width);
    }
  }
  const slope2=dx*dx+dy*dy;
  const gain=strength==='auto' ? 1.7+2.4/(1+16*slope2) :
    strength==='strong' ? 3.2 : strength==='normal' ? 1.6 : 0.8;
  const light=(0.47*dx+0.39*dy+0.48)/Math.sqrt(1+slope2)-0.48;
  const contrast=gain*(light+0.65*ridge);
  const tone=contrast/Math.sqrt(1+contrast*contrast);
  const target=tone<0 ? shadeRGB : sunRGB;
  const amount=Math.abs(tone)*(tone<0 ? 0.86 : 0.92);
  for (let k=0;k<3;k++) out[p+k]=color[k]+amount*(target[k]-color[k]);
}

function illuminate(out, offset, c, dx, dy) {
  const light = (0.78 + 0.47 * dx + 0.39 * dy) / Math.sqrt(1 + dx * dx + dy * dy)
  const shade = 0.43 + 0.74 * light
  const highlight = Math.max(0, shade - 1) * 110
  for (let k = 0; k < 3; k++) out[offset + k] = c[k] * shade + highlight
}

// Each legend tick is a physical value. Subdivide each interval into four tints.
export const scales = {
  depth: [[0,'#cff9ef'],[2,'#a0eee4'],[10,'#74dbe2'],[30,'#54c9df'],
          [75,'#36b2d8'],[150,'#2498cc'],[250,'#2784c1'],[400,'#396fb2']],
  elevation: [[-200,'#396fb2'],[-100,'#2784c1'],[0,'#2498cc'],[100,'#36b2d8'],
              [250,'#54c9df'],[500,'#74dbe2'],[900,'#a0eee4'],[1300,'#cff9ef']]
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
  const a=parseInt(scales.depth[j][1].slice(1),16);
  const b=parseInt(scales.depth[j+1][1].slice(1),16);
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

function heights(bytes) {
  const values=new Float32Array(512*512);
  for(let i=0; i<values.length; i++) {
    const p=4*i;
    values[i]=bytes[p+3]===255
      ? bytes[p]*256+bytes[p+1]+bytes[p+2]/256-32768 : NaN;
  }
  return values;
}

// Use the original Mapterhorn slopes on land. On the lake floor only, use
// the merged surface so transparent pixels cannot introduce artificial cliffs.
export function hypsometry(land, lake, depths, metric, z, tileY, ranges=null, landLevel=z, lakeLevel=z, relief='auto') {
  const [landMin,landMax,waterMin,waterMax]=ranges || [0,3776,0,400];
  const landFactor=3776/(landMax-landMin);
  const waterFactor=700/(waterMax-waterMin);
  const out=new Uint8ClampedArray(512*512*4);
  if (!land && !lake) return out;
  const ground=land && heights(land);
  const bed=lake && heights(lake);
  const merged=bed && ground ? ground.slice() : bed;
  if (bed && ground) {
    for (let i=0;i<bed.length;i++) if (Number.isFinite(bed[i])) merged[i]=bed[i];
  }
  const groundStep=2**(z-landLevel), bedStep=2**(z-lakeLevel);
  const palette=ranges ? localPalette : nationalPalette;
  const enhanced=!!ranges || relief!=='auto';
  const slopes=ground && enhanced && relief!=='off' ? smoothLand(ground,groundStep) : ground;
  const spacing=40075016.686/(512*2**z*Math.cosh(Math.PI*(1-2*(tileY+0.5)/2**z)));
  for(let i=0;i<out.length/4;i++) {
    const water=bed && Number.isFinite(bed[i]);
    if (!water && !ground) continue;
    const grid=water ? merged : slopes;
    const h=water ? bed[i] : ground[i], p=4*i;
    if (!Number.isFinite(h)) continue;
    out[p+3]=255;
    if (!water && h<=0) {
      out[p]=83; out[p+1]=194; out[p+2]=242;
      continue;
    }
    const x=i%512, y=i>>9;
    // Differentiate at native spacing. Repeated pixels in an overzoomed
    // source otherwise alternate between flat and exaggerated slopes.
    const step=water ? bedStep : groundStep;
    const left=Math.min(Math.floor(x/step),2)*step;
    const right=Math.min(Math.floor((511-x)/step),2)*step;
    const up=Math.min(Math.floor(y/step),2)*step;
    const down=Math.min(Math.floor((511-y)/step),2)*step;
    const dx=(grid[i+right]-grid[i-left])/((left+right)*spacing);
    const dy=(grid[i+512*down]-grid[i-512*up])/((up+down)*spacing);
    let rgb;
    if (!water) rgb=palette[clamp((h-landMin)*landFactor,3776)];
    else if (metric==='depth' && !depths) rgb=[71,158,211];
    else if (ranges) {
      const value=metric==='elevation' ? waterMax-h : depths[i]/100-waterMin;
      rgb=waterPalette[clamp(value*waterFactor,700)];
    } else rgb=metric==='elevation' ? elevation(Math.round(h*100)) : depth(depths[i]);
    const gx=Number.isFinite(dx)?dx:0, gy=Number.isFinite(dy)?dy:0;
    if (!water && enhanced) landLight(out,p,rgb,gx,gy,relief,grid,i,x,y,step,spacing);
    else illuminate(out,p,rgb,gx,gy);
  }
  return out;
}
