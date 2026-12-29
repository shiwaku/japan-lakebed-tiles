import test from 'node:test';
import assert from 'node:assert/strict';
import {fitBest,fitLake,freeAreas} from '../viewer/src/fit.js';
import {sites} from '../viewer/src/lakes.js';

const lakes={
  inawashiro:{bounds:[140.0187,37.413,140.1553,37.5342],maxDepth:93.5},
  kasumigaura:{bounds:[140.2154,35.9527,140.5093,36.1614],maxDepth:11.9},
  tazawa:{bounds:[140.6277,39.6979,140.7002,39.7518],maxDepth:423.4},
  shoji:{bounds:[138.6035,35.4839,138.6179,35.4937],maxDepth:15.2}
};
const screens={
  desktop:{width:1440,height:900,panel:{left:18,top:18,right:372,bottom:567},buttons:{left:1330,bottom:151},footer:{top:868}},
  portrait:{width:390,height:844,panel:{left:8,top:8,right:328,bottom:140},buttons:{left:334,bottom:206},footer:{top:812}},
  landscape:{width:844,height:390,panel:{left:8,top:8,right:362,bottom:140},buttons:{left:750,bottom:196},footer:{top:358}},
  // Between a phone and a tablet, where the wider area below the panel is too low.
  middle:{width:736,height:414,panel:{left:8,top:8,right:356,bottom:138},buttons:{left:631,bottom:196},footer:{top:382}},
  large:{width:768,height:432,panel:{left:8,top:8,right:362,bottom:138},buttons:{left:663,bottom:196},footer:{top:400}}
};
const none={top:0,right:0,bottom:0,left:0};
const request=(lake,screen,more={})=>{
  const {width,height,...boxes}=screens[screen];
  return {...lakes[lake],width,height,padding:freeAreas(boxes,width,height)[0],bearing:-15,pitch:44,...more};
};

// Independent check: a pinhole camera placed in local metres, looking along a
// 3D view vector, instead of the ground-plane formulas used by fit.js.
const R=6371008.8, rad=Math.PI/180;
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const north=lat=>R*Math.asinh(Math.tan(lat*rad));
function project([lng,lat],altitude,{center,zoom},{width,height,bearing,pitch}) {
  const k=Math.cos(center[1]*rad);
  const metres=2*Math.PI*R*k/(512*2**zoom);
  const distance=height/2/Math.tan(36.86989764584402*rad/2)*metres;
  const b=bearing*rad, p=pitch*rad;
  const forward=[Math.sin(p)*Math.sin(b),Math.sin(p)*Math.cos(b),-Math.cos(p)];
  const right=[Math.cos(b),-Math.sin(b),0];
  const up=[Math.cos(p)*Math.sin(b),Math.cos(p)*Math.cos(b),Math.sin(p)];
  const ray=[(lng-center[0])*rad*R*k,(north(lat)-north(center[1]))*k,altitude]
    .map((n,i)=>n+forward[i]*distance);
  const depth=dot(ray,forward);
  assert.ok(depth>0);
  const focal=distance/metres;
  return [width/2+dot(ray,right)/depth*focal,height/2-dot(ray,up)/depth*focal];
}
function box(view,input) {
  const [w,s,e,n]=input.bounds, points=[];
  for (const t of Array.from({length:21},(_,i)=>i/20)) {
    const lng=w+(e-w)*t, lat=s+(n-s)*t;
    for (const edge of [[lng,s],[lng,n],[w,lat],[e,lat]])
      for (const f of [0,.5,1]) points.push(project(edge,input.maxDepth*f,view,input));
  }
  const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
}
function check(input,limit) {
  const view=fitLake(input), {width,height,padding:p}=input;
  const [left,top,right,bottom]=box(view,input);
  const slack=[width-p.left-p.right-(right-left),height-p.top-p.bottom-(bottom-top)];
  if (limit!=='min') assert.ok(Math.min(...slack)>-.01,`outside by ${-Math.min(...slack)}px`);
  if (!limit) assert.ok(Math.min(...slack)<.01,`not the largest zoom: ${slack}`);
  assert.ok(Math.abs(left+right-width-p.left+p.right)<.02);
  assert.ok(Math.abs(top+bottom-height-p.top+p.bottom)<.02);
  return view;
}

test('every lake is centred and as large as fits on every screen',()=>{
  for (const lake of Object.keys(lakes)) for (const screen of Object.keys(screens)) {
    const limit=lake==='shoji' && screen==='desktop' ? 'max' : undefined;
    const {zoom}=check(request(lake,screen),limit);
    assert.ok(zoom>=9 && zoom<=15);
  }
});

test('all 67 published lakes fit in the area where they are largest on every screen',()=>{
  assert.equal(sites.length,67);
  for (const {name,bounds,maxDepth} of sites) for (const [screen,{width,height,...boxes}] of Object.entries(screens)) {
    const input={bounds,maxDepth,width,height,bearing:-15,pitch:44}, areas=freeAreas(boxes,width,height);
    const best=fitBest({...input,areas});
    assert.ok(best.fits,name+' '+screen);
    check({...input,padding:best.padding},best.zoom===15 ? 'max' : undefined);
    for (const padding of areas) {
      const other=fitLake({...input,padding});
      assert.ok(!other.fits || other.zoom<=best.zoom,name+' '+screen);
    }
  }
});

test('an area that holds the whole lake wins over a larger one that does not',()=>{
  const {width,height,...boxes}=screens.middle, {bounds,maxDepth}=sites.find(s=>s.name==='霞ヶ浦');
  const input={bounds,maxDepth,width,height,bearing:-15,pitch:44};
  const [beside,below]=freeAreas(boxes,width,height);
  assert.equal(fitLake({...input,padding:below}).fits,false);
  assert.deepEqual(fitBest({...input,areas:[beside,below]}).padding,beside);
  assert.deepEqual(fitBest({...input,areas:[below,beside]}).padding,beside);
  assert.throws(()=>fitBest({...input,areas:[]}),RangeError);
});

test('zoom agrees with the planned estimate',()=>{
  for (const [screen,expected] of [['desktop',12.1],['portrait',10.4],['landscape',10.8]])
    assert.ok(Math.abs(fitLake(request('inawashiro',screen)).zoom-expected)<.35,screen);
});

test('flat, rotated and pitched views fit',()=>{
  for (const pitch of [0,30,60]) for (const bearing of [-180,-90,0,37,180])
    check(request('inawashiro','desktop',{pitch,bearing}));
  const input=request('inawashiro','desktop',{pitch:0,bearing:0,maxDepth:0,padding:none});
  const [w,s,e,n]=input.bounds;
  const {center,zoom}=check(input);
  assert.ok(Math.abs(center[0]-(w+e)/2)<1e-9);
  assert.ok(Math.abs(north(center[1])-(north(s)+north(n))/2)<.01);
  assert.ok(Math.abs(zoom-Math.log2(900*2*Math.PI*R/512/(north(n)-north(s))))<1e-6);
});

test('a possible rise of the lake surface reduces the zoom',()=>{
  const deep=check(request('tazawa','desktop'));
  const shallow=check(request('tazawa','desktop',{maxDepth:0}));
  assert.ok(deep.zoom<shallow.zoom-.01);
});

test('zoom limits still centre the lake',()=>{
  assert.equal(check(request('shoji','desktop',{maxZoom:12}),'max').zoom,12);
  const crowded=check(request('kasumigaura','portrait',{minZoom:13}),'min');
  assert.equal(crowded.zoom,13);
  assert.equal(crowded.fits,false);
  assert.equal(fitLake(request('shoji','desktop')).fits,true);
  assert.equal(fitLake(request('kasumigaura','portrait')).fits,true);
  assert.equal(fitLake(request('shoji','desktop',{minZoom:11,maxZoom:11})).zoom,11);
});

test('fitLake is deterministic and leaves its input alone',()=>{
  const input=request('tazawa','portrait'), copy=structuredClone(input);
  assert.deepEqual(fitLake(input),fitLake(input));
  assert.deepEqual(input,copy);
});

test('fitLake rejects a broken contract',()=>{
  const bad=[
    {bounds:[140.2,37.4,140.1,37.5]},{bounds:[140.1,37.5,140.2,37.4]},{bounds:[140.1,37.4,140.1,37.5]},
    {bounds:[140.1,37.4,NaN,37.5]},{bounds:[140.1,37.4,140.2]},{bounds:[140.1,37.4,140.2,89]},{bounds:undefined},
    {width:0},{height:Infinity},{width:'1440'},
    {padding:{...none,left:720,right:720}},{padding:{...none,top:900}},{padding:{...none,top:-1}},{padding:{top:0}},{padding:undefined},
    {bearing:NaN},{pitch:-1},{pitch:61},{pitch:undefined},{maxDepth:-1},{maxDepth:undefined},{minZoom:12,maxZoom:11},{maxZoom:NaN}
  ];
  for (const change of bad)
    assert.throws(()=>fitLake(request('inawashiro','desktop',change)),RangeError,JSON.stringify(change));
});

test('freeAreas offers the space beside the panel and below it',()=>{
  const {width,height,...boxes}=screens.landscape, {panel,buttons}=boxes;
  assert.deepEqual(freeAreas(boxes,width,height),[
    {top:12,right:width-buttons.left+12,bottom:52,left:panel.right+12},
    {top:buttons.bottom+12,right:12,bottom:52,left:12}
  ]);
  // On a phone held upright there is no room beside the panel.
  const {width:w,height:h,...phone}=screens.portrait;
  assert.deepEqual(freeAreas(phone,w,h),[{top:phone.buttons.bottom+12,right:12,bottom:52,left:12}]);
  assert.equal(freeAreas({...phone,panel:{...phone.panel,bottom:300}},w,h)[0].top,312);
  // The attribution is still empty on the first fit, so keep room for it.
  assert.equal(freeAreas({...phone,footer:{top:h}},w,h)[0].bottom,52);
  assert.equal(freeAreas({...phone,footer:{top:780}},w,h)[0].bottom,76);
  assert.equal(freeAreas(phone,w,h,30)[0].left,30);
});

test('freeAreas rejects unusable sizes',()=>{
  const {width,height,...boxes}=screens.portrait;
  for (const args of [[boxes,340,250],[boxes,NaN,height],[boxes,width,0],[boxes,width,height,-1],
    [undefined,width,height],[{...boxes,buttons:undefined},width,height],[{...boxes,footer:{top:NaN}},width,height],
    [{...boxes,panel:{...boxes.panel,right:NaN}},width,height],[{...boxes,panel:{...boxes.panel,right:0}},width,height]])
    assert.throws(()=>freeAreas(...args),RangeError);
});
