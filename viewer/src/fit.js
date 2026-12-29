// MapLibre's Mercator camera: 512 px tiles and its default vertical field of view.
const TILE=512, FOV=0.6435011087932844, CIRCUMFERENCE=2*Math.PI*6371008.8;
const MAX_LATITUDE=85.051129, MAX_PITCH=60;
const RADIAN=Math.PI/180;

const mercatorX=lng=>(180+lng)/360;
const mercatorY=lat=>(1-Math.asinh(Math.tan(lat*RADIAN))/Math.PI)/2;
const latitude=y=>Math.atan(Math.sinh(Math.PI*(1-2*y)))/RADIAN;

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

// Find the camera center that puts the points' screen box in the middle of the
// free area. Points are [right,up,height] in pixels on the ground plane,
// relative to the lake. Returns null when the camera is not above every point.
function place(points, {width,height,x,y,sin,cos}) {
  const distance=height/2/Math.tan(FOV/2);
  if (points.some(p=>p[2]>=distance*cos)) return null;
  const depth=(p,up)=>distance+(p[1]-up)*sin-p[2]*cos;
  const screenY=(p,up)=>{
    const d=depth(p,up);
    return d>0 ? height/2-((p[1]-up)*cos+p[2]*sin)*distance/d : Infinity;
  };
  // Screen positions are monotonic in the center, so the answer lies between
  // the centers that put each single point on the target.
  const t=(height/2-y)/distance;
  const ups=points.map(p=>p[1]-(t*distance-p[2]*(t*cos+sin))/(cos-t*sin));
  const up=bisect(Math.min(...ups),Math.max(...ups),n=>middle(points.map(p=>screenY(p,n)))<=y);
  const scales=points.map(p=>distance/depth(p,up));
  const rights=points.map((p,i)=>p[0]-(x-width/2)/scales[i]);
  const screenX=n=>points.map((p,i)=>width/2+(p[0]-n)*scales[i]);
  const right=bisect(Math.min(...rights),Math.max(...rights),n=>middle(screenX(n))>=x);
  return {right,up,width:span(screenX(right)),height:span(points.map(p=>screenY(p,up)))};
}

// Center and largest zoom that keep the whole bounds inside the padded area,
// centred there, with the lake surface 0 to maxDepth metres above the terrain
// elevation at the map center. The center is MapLibre's camera center, without
// map padding. fits is false when the lake overflows even at minZoom.
export function fitLake({bounds,width,height,padding,bearing,pitch,maxDepth,minZoom=9,maxZoom=15}) {
  requireThat(Array.isArray(bounds) && bounds.length===4 && finite(...bounds),'bounds must be [w,s,e,n]');
  const [w,s,e,n]=bounds;
  requireThat(w<e && s<n && w>=-180 && e<=180 && s>=-MAX_LATITUDE && n<=MAX_LATITUDE,'bounds are reversed or out of range');
  requireThat(finite(width,height) && width>0 && height>0,'map size must be positive');
  const {top,right,bottom,left}=padding ?? {};
  requireThat(finite(top,right,bottom,left) && Math.min(top,right,bottom,left)>=0,'padding must not be negative');
  const freeWidth=width-left-right, freeHeight=height-top-bottom;
  requireThat(freeWidth>0 && freeHeight>0,'padding leaves no space for the lake');
  requireThat(finite(bearing,pitch) && pitch>=0 && pitch<=MAX_PITCH,'bearing or pitch is out of range');
  requireThat(finite(maxDepth) && maxDepth>=0,'maxDepth must not be negative');
  requireThat(finite(minZoom,maxZoom) && minZoom<=maxZoom,'zoom range is reversed');

  const cosB=Math.cos(bearing*RADIAN), sinB=Math.sin(bearing*RADIAN);
  const screen={width,height,x:left+freeWidth/2,y:top+freeHeight/2,
    sin:Math.sin(pitch*RADIAN),cos:Math.cos(pitch*RADIAN)};
  const x0=mercatorX((w+e)/2), y0=(mercatorY(s)+mercatorY(n))/2;
  // Straight edges stay straight on screen, so the corners at both extreme
  // heights bound the whole outline at every height.
  const corners=[w,e].flatMap(lng=>[s,n].flatMap(lat=>[0,maxDepth].map(z=>{
    const x=mercatorX(lng)-x0, y=mercatorY(lat)-y0;
    return [x*cosB+y*sinB,x*sinB-y*cosB,z];
  })));
  const at=(zoom,lat)=>{
    const size=TILE*2**zoom, perMetre=1/(CIRCUMFERENCE*Math.cos(lat*RADIAN));
    return place(corners.map(([r,u,z])=>[r*size,u*size,z*perMetre*size]),screen);
  };
  const fits=placed=>!!placed && placed.width<=freeWidth && placed.height<=freeHeight;

  // Height in pixels depends on the center latitude, which moves only slightly.
  let lat=latitude(y0), zoom, center, inside;
  for (let i=0;i<5;i++) {
    zoom=fits(at(maxZoom,lat)) ? maxZoom : bisect(minZoom,maxZoom,z=>fits(at(z,lat)));
    const placed=at(zoom,lat);
    requireThat(placed,'the map is too small to look down on the lake');
    inside=fits(at(minZoom,lat));
    const size=TILE*2**zoom;
    const x=x0+(placed.right*cosB+placed.up*sinB)/size;
    const y=y0+(placed.right*sinB-placed.up*cosB)/size;
    lat=latitude(y);
    center=[x*360-180,lat];
  }
  return {center,zoom,fits:inside};
}

// Try every free area. One that holds the whole lake comes first, then the one
// that shows it larger, then the roomier one.
export function fitBest({areas,...view}) {
  requireThat(Array.isArray(areas) && areas.length>0,'no free area for the lake');
  const room=p=>(view.width-p.left-p.right)*(view.height-p.top-p.bottom);
  return areas.map(padding=>({...fitLake({...view,padding}),padding}))
    .sort((a,b)=>b.fits-a.fits || b.zoom-a.zoom || room(b.padding)-room(a.padding))[0];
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
  const areas=[
    {top:margin,right:Math.max(0,width-buttons.left)+margin,bottom:base,left:Math.max(0,right)+margin},
    {top:Math.max(bottom,buttons.bottom)+margin,right:margin,bottom:base,left:margin}
  ].filter(p=>width-p.left-p.right>0 && height-p.top-p.bottom>0);
  requireThat(areas.length,'the panel leaves no space for the lake');
  return areas;
}
