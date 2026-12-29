// MapLibre's Mercator camera: 512 px tiles and its default vertical field of view.
const TILE=512, FOV=0.6435011087932844, CIRCUMFERENCE=2*Math.PI*6371008.8;
const MAX_LATITUDE=85.051129, MAX_PITCH=60;
const RADIAN=Math.PI/180;

const mercatorX=lng=>(180+lng)/360;
const mercatorY=lat=>(1-Math.asinh(Math.tan(lat*RADIAN))/Math.PI)/2;

function requireThat(ok, message) {
  if (!ok) throw new RangeError(message);
}
const finite=(...values)=>values.every(Number.isFinite);
const middle=values=>(Math.min(...values)+Math.max(...values))/2;
const span=values=>Math.max(...values)-Math.min(...values);

// Largest value for which test holds, given that it holds only below a threshold.
function bisect(low, high, test) {
  for (let i=0;i<50;i++) {
    const mid=(low+high)/2;
    if (test(mid)) low=mid; else high=mid;
  }
  return low;
}

// Keep MapLibre's geographic center on a surveyed pixel. Project the outline
// around it, then move the optical center with padding to put the lake (which
// may be asymmetric) in the free area. Do not pan the center onto shore.
export function fitLake({bounds,center,width,height,area,bearing,pitch,maxDepth,minZoom=9,maxZoom=15}) {
  requireThat(Array.isArray(bounds) && bounds.length===4 && finite(...bounds),'bounds must be [w,s,e,n]');
  const [w,s,e,n]=bounds;
  requireThat(w<e && s<n && w>=-180 && e<=180 && s>=-MAX_LATITUDE && n<=MAX_LATITUDE,'bounds are reversed or out of range');
  requireThat(Array.isArray(center) && center.length===2 && finite(...center) &&
    center[0]>w && center[0]<e && center[1]>s && center[1]<n,'center must be inside the lake bounds');
  requireThat(finite(width,height) && width>0 && height>0,'map size must be positive');
  const {top,right,bottom,left}=area ?? {};
  requireThat(finite(top,right,bottom,left) && Math.min(top,right,bottom,left)>=0,'padding must not be negative');
  const freeWidth=width-left-right, freeHeight=height-top-bottom;
  requireThat(freeWidth>0 && freeHeight>0,'padding leaves no space for the lake');
  requireThat(finite(bearing,pitch) && pitch>=0 && pitch<=MAX_PITCH,'bearing or pitch is out of range');
  requireThat(finite(maxDepth) && maxDepth>=0,'maxDepth must not be negative');
  requireThat(finite(minZoom,maxZoom) && minZoom<=maxZoom,'zoom range is reversed');

  const cosB=Math.cos(bearing*RADIAN), sinB=Math.sin(bearing*RADIAN);
  const sin=Math.sin(pitch*RADIAN), cos=Math.cos(pitch*RADIAN);
  const distance=height/2/Math.tan(FOV/2);
  const [lng0,lat0]=center;
  const rise=maxDepth/(CIRCUMFERENCE*Math.cos(lat0*RADIAN));
  // Perspective keeps straight edges straight. The corners at the two
  // extreme heights bound the lake even when looking up from the lakebed.
  const corners=[w,e].flatMap(lng=>[s,n].flatMap(lat=>[0,rise].map(z=>{
    const x=mercatorX(lng)-mercatorX(lng0), y=mercatorY(lat)-mercatorY(lat0);
    const up=x*sinB-y*cosB;
    return [x*cosB+y*sinB,-up*cos-z*sin,up*sin-z*cos];
  })));
  function project(zoom) {
    const unit=distance/(TILE*2**zoom);
    if (rise>=unit*cos || corners.some(([,,depth])=>unit+depth<=0)) return null;
    const xs=[], ys=[];
    for (const [x,y,depth] of corners) {
      const scale=distance/(unit+depth);
      xs.push(x*scale);
      ys.push(y*scale);
    }
    return {xs,ys};
  }
  const fits=zoom=>{
    const box=project(zoom);
    return !!box && span(box.xs)<=freeWidth && span(box.ys)<=freeHeight;
  };
  const zoom=fits(maxZoom) ? maxZoom : bisect(minZoom,maxZoom,fits);
  const box=project(zoom);
  requireThat(box,'the map is too small to look down on the lake');
  // The marker must remain visible even if the lake overflows at minZoom.
  const inset=(start,end,size,points)=>Math.round(Math.max(2*start-size,
    Math.min(size-2*end,start-end-2*middle(points))));
  const dx=inset(left,right,width,box.xs), dy=inset(top,bottom,height,box.ys);
  const padding={left:Math.max(0,dx),right:Math.max(0,-dx),top:Math.max(0,dy),bottom:Math.max(0,-dy)};
  return {center,zoom,padding,fits:fits(minZoom)};
}

// Try every free area. One that holds the whole lake comes first, then the one
// that shows it larger, then the roomier one.
export function fitBest({areas,...view}) {
  requireThat(Array.isArray(areas) && areas.length>0,'no free area for the lake');
  const room=p=>(view.width-p.left-p.right)*(view.height-p.top-p.bottom);
  return areas.map(area=>({...fitLake({...view,area}),area}))
    .sort((a,b)=>b.fits-a.fits || b.zoom-a.zoom || room(b.area)-room(a.area))[0];
}

// Height kept for the attribution, which is still empty on the first fit.
const FOOTER=40;

// Padding for the free areas: between the panel and the button column, and below
// both of them. Boxes are measured on screen, so touch sizes are respected.
export function freeAreas({panel,buttons,footer}={}, width, height, margin=12) {
  const {left,top,right,bottom}=panel ?? {};
  requireThat(finite(left,top,right,bottom) && left<=right && top<=bottom,'panel must be a rectangle');
  requireThat(finite(buttons?.left,buttons?.bottom,footer?.top),'buttons and footer must be measured');
  requireThat(finite(width,height,margin) && width>0 && height>0 && margin>=0,'map size must be positive');
  const base=Math.max(FOOTER,height-footer.top)+margin;
  const controls=buttons.bottom>0 ? Math.max(0,width-buttons.left) : 0;
  const areas=[
    {top:margin,right:controls+margin,bottom:base,left:Math.max(0,right)+margin},
    {top:Math.max(bottom,buttons.bottom)+margin,right:margin,bottom:base,left:margin}
  ].filter(p=>width-p.left-p.right>0 && height-p.top-p.bottom>0);
  requireThat(areas.length,'the panel leaves no space for the lake');
  return areas;
}
