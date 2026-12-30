import {parseView,viewHash} from '../viewer/src/view-hash.js';
import {lakeRange,stretch,visibleRanges} from '../viewer/src/ranges.js';
import {sites} from '../viewer/src/lakes.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createProtocol, convert, cm, height, merge, place, source, alignTerrain, jumpCamera, releaseElevation, updateSources} from '../viewer/src/lake.js';

import {depthsFromBed,hypsometry} from '../viewer/src/colors.js';

const grid = () => new Uint8ClampedArray(256*256*4);
const base = () => new Uint8ClampedArray(512*512*4);
function set(a, i, n) {
  a.set([n >>> 16 & 255, n >>> 8 & 255, n & 255, 255], i);
}

test('signed GSI cm, NoData and negative lakebed', () => {
  const d=grid(), s=grid();
  set(d,0,42340); set(s,0,24900);
  set(d,4,0); set(s,4,-35);
  set(d,8,10); set(s,8,0x800000);
  set(d,12,0x800000); set(s,12,0);
  set(d,16,0); set(s,16,0);
  assert.equal(cm(s,4), -35);
  assert.equal(cm(s,8), null);
  const out=place(base(),d,s,0,0);
  assert.ok(Math.abs(height(out,0)+174.4)<=1/512);
  assert.ok(Math.abs(height(out,4)+0.35)<=1/512);
  assert.equal(height(out,8),null);
  assert.equal(height(out,12),null);
  assert.equal(height(out,16),0);
  const land=base(); land.set([128,20,0,255],8);
  assert.equal(height(merge(land,out),8),20);
  assert.equal(height(land,0),null);
});

test('Z14 to Z13 grid and skips missing water-surface requests', async () => {
  const requests=[];
  const lake=await convert(10,15,undefined,async url=>{
    requests.push(url);
    if(url.endsWith('/20/31.png'))return null;
    const t=grid();
    set(t,0,url.includes('_standard') ? 10000 : 100);
    return t;
  });
  assert.equal(requests.length,7);
  assert.equal(height(lake,0),99);
  assert.equal(height(lake,4*256),99);
  assert.equal(height(lake,4*512*256),null);
  assert.equal(height(lake,4*(512*256+256)),99);
});

test('MapLibre requests, cache, static equivalence, low zoom and abort',async()=>{
  const urls=[];
  const read=async url=>{
    urls.push(url);
    if(url.startsWith('https://tiles.mapterhorn.com/'))return base();
    if(url.startsWith('./tiles')) {
      const a=base(); a.set([128,99,0,255],0); return a;
    }
    if(!url.endsWith('/20/30.png'))return null;
    const t=grid(); set(t,0,url.includes('_standard')?10000:100);
    return t;
  };
  const handler=createProtocol({read,readArchive:(z,x,y)=>read('./tiles/'+z+'/'+x+'/'+y),encode:a=>a});
  const request=(mode,z=13,c=new AbortController())=>handler({url:'lakebed://'+mode+'/'+z+'/10/15'},c);
  const dynamic=await request('live');
  const size=urls.length;
  const tint=await handler({url:'lakebed://depth/live/13/10/15'},new AbortController());
  assert.equal(tint.data[3],255);
  assert.equal(tint.data[4*256*512+3],0);
  assert.equal(urls.length,size);
  await request('live');
  assert.equal(urls.length,size);
  const fixed=await request('static');
  assert.deepEqual(fixed.data,dynamic.data);
  assert.equal(height(fixed.data,0),99);
  await request('live',12);
  assert.ok(urls.at(-1).endsWith('/12/10/15.webp'));
  const c=new AbortController(); c.abort();
  await assert.rejects(request('live',13,c),{name:'AbortError'});
  assert.equal(source().encoding,'terrarium');
});

test('lake-only rendering skips ground, preserves the bed and uses a relative mesh',async()=>{
  const lake=base(), reads=[], seen=[];
  set(lake,0,0x800000-10*256);
  set(lake,4,0x800000+90*256);
  const protocol=createProtocol({
    index:{'13/10/15':[0,5000,1,10000]},
    read:async url=>{reads.push(url);return base();},
    readArchive:async(z,x,y)=>{reads.push([z,x,y]);return x===10?lake:null;},
    onLake:(mode,key,bed,land,depths)=>seen.push({mode,key,bed,land,depths}),
    encode:a=>a
  });
  const request=async path=>(await protocol({url:'lakebed://'+path},new AbortController())).data;
  const dem=await request('lake/13/10/15');
  assert.deepEqual([0,4,8].map(i=>height(dem,i)),[-60,-10,0]);
  assert.equal(seen[0].land,null);
  assert.deepEqual([0,4].map(i=>height(seen[0].bed,i)),[-10,90]);
  const tint=await request('depth/lake/13/10/15?range=0,1000,0,100');
  assert.deepEqual([tint[3],tint[7],tint[11]],[255,255,0]);
  assert.equal(height(await request('lake/14/20/30'),0),-60);
  assert.deepEqual(reads,[[13,10,15]]);
  const empty=await request('depth/lake/13/11/15');
  assert.ok(empty.every(v=>v===0));
  assert.equal(height(await request('lake/13/11/15'),0),0);
  assert.deepEqual(reads,[[13,10,15],[13,11,15]]);
  const both=await request('static/13/10/15');
  assert.equal(height(both,0),-10);
  assert.deepEqual(reads.slice(2),['https://tiles.mapterhorn.com/13/10/15.webp']);
});

test('lake-only overviews reduce depth without requesting ground or flattening valid samples',async()=>{
  const lake=base();
  for (const i of [0,4,2048,2052]) set(lake,i,0x800000+25*256);
  const protocol=createProtocol({index:{'13/10/14':3550},encode:a=>a,
    read:async()=>assert.fail('unexpected Mapterhorn request'),readArchive:async()=>lake});
  const {data}=await protocol({url:'lakebed://lake/12/5/7'},new AbortController());
  assert.equal(height(data,0),-10.5);
  assert.equal(height(data,4),0);
});

test('network failures do not erase the base or persist as cached missing data', async()=>{
  let errors=0;
  const ground=base(); ground.set([128,30,0,255]);
  const handler=createProtocol({read:async url=>{
    if(url.endsWith('.webp')) return ground;
    throw Error('503');
  }, encode:a=>a, onError:()=>errors++});
  for (let i=0;i<2;i++) {
    const {data}=await handler({url:'lakebed://live/13/10/20'},new AbortController());
    assert.equal(height(data,0),30);
  }
  assert.equal(errors,2);
});

test('separate land, depth and lake elevation tints preserve terrain including zero and NoData',()=>{
  const tile=base(), land=base();
  tile.set([128,0,0,255, 127,156,0,255, 128,0,0,255, 130,20,0,0, 128,5,0,127]);
  land.set([128,100,0,255,128,100,0,255,128,100,0,255,128,0,0,255,128,0,0,255]);
  const original=tile.slice();
  const depths=depthsFromBed(tile,[0,10000,2,200]);
  assert.deepEqual([...depths.slice(0,5)],[10000,20000,200,0,0]);
  const tint=hypsometry(land,tile,depths,'depth',13,3109);
  assert.deepEqual([...tint.slice(8,12)],[147,223,239,255]);
  assert.deepEqual([...tint.slice(12,16)],[83,194,242,255]);
  const landOnly=hypsometry(land,null,null,'depth',13,3109);
  assert.deepEqual(tint.slice(16,20),landOnly.slice(16,20));
  assert.notDeepEqual(tint.slice(0,4),tint.slice(4,8));
  const alt=hypsometry(land,tile,depths,'elevation',13,3109);
  assert.deepEqual([...alt.slice(0,4)],[27,108,178,255]);
  assert.deepEqual(alt.slice(0,4),alt.slice(8,12));
  assert.deepEqual(tile,original);
  assert.equal(landOnly[23],0);
});

test('concurrent color and DEM requests share lake bytes and cancel independently',async()=>{
  const tile=base();
  tile.set([127,23,0,255]);
  let reads=0, landReads=0;
  const handler=createProtocol({
    async readArchive(z,x,y,signal){
      reads++;
      await new Promise(resolve=>setTimeout(resolve,5));
      signal.throwIfAborted();
      return tile;
    },
    read:async()=>{landReads++;return base()},encode:a=>a
  });
  const mask={url:'lakebed://depth/static/13/10/15'};
  const ctrl=new AbortController();
  const color=handler(mask,ctrl);
  const dem=handler({url:'lakebed://static/13/10/15'},new AbortController());
  ctrl.abort();
  await assert.rejects(color,{name:'AbortError'});
  assert.equal(height((await dem).data,0),-233);
  assert.deepEqual((await handler(mask,new AbortController())).data,hypsometry(base(),tile,null,'depth',13,15));
  assert.equal(reads,1);
  assert.equal(landReads,1);
});

test('pitched terrain keeps one level per zoom down to the Z9 overview and palette changes leave terrain intact',()=>{
  const touched=[];
  const sources=Object.fromEntries(['dem','tint'].map(id=>
    [id,{setTiles:()=>touched.push(id)}]));
  const mesh={deltaZoom:1,tileSize:1024,tileManager:{tileSize:1024}};
  const map={getSource:id=>sources[id],terrain:{tileManager:mesh}};
  alignTerrain(map);
  assert.equal(mesh.deltaZoom,0);
  assert.equal(mesh.tileSize,512);
  assert.equal(mesh.tileManager.tileSize,512);
  for (const src of Object.values(sources)) {
    assert.equal(src.calculateTileZoom(8),9);
    assert.equal(src.calculateTileZoom(11),11);
    assert.equal(src.calculateTileZoom(15),15);
  }
  // Hidden parents are requested as they were with a Z13 floor, never below it.
  const id=z=>({canonical:{z},scaledTo:id});
  const levels=z=>mesh.tileManager._addTerrainIdealTiles([id(z)]).map(t=>t.canonical.z);
  assert.deepEqual([9,12,13,14,16].map(levels),[[9],[12],[13],[14,13,13],[16,15,13]]);
  updateSources(map,{sources},'metric');
  assert.deepEqual(touched,['tint']);
});

test('a finished pan resumes the terrain under the marker and repaints only once',()=>{
  let frames=0;
  const map={_elevationFreeze:true,triggerRepaint(){frames++;}};
  releaseElevation(map);
  assert.equal(map._elevationFreeze,false);
  releaseElevation(map);
  assert.equal(frames,1);
});

test('jumps release the terrain elevation that MapLibre eases leave frozen',()=>{
  const calls=[];
  const map={_elevationFreeze:true,stop(){calls.push('stop');this._elevationFreeze=true;},
    jumpTo(view){calls.push(view,this._elevationFreeze);}};
  const view={center:[140,38],zoom:10};
  jumpCamera(map,view);
  assert.deepEqual(calls,['stop',view,false]);
});

test('Mapterhorn uses the national ramp and four lights at the edges and center',()=>{
  const land=base();
  for (let i=0;i<512*512;i++) {
    const h=100+3*(i%512)+2*(i>>9);
    set(land,4*i,0x800000+h*256);
  }
  const original=land.slice();
  const result=hypsometry(land,null,null,'depth',13,3109);
  const pixel=i=>[...result.subarray(i*4,i*4+4)];
  assert.deepEqual(pixel(0),[188,216,137,255]);
  assert.deepEqual(pixel(256*513),[199,170,120,255]);
  assert.deepEqual(pixel(512*512-1),[227,190,121,255]);
  assert.deepEqual(land,original);
});

test('all lake scales include their reference levels and published depths',()=>{
  assert.equal(sites.length,67);
  for(const site of sites) {
    const [low,high]=lakeRange(site,'elevation');
    assert.ok(Number.isFinite(low) && Number.isFinite(high) && high>low);
    assert.ok(high-low>=site.maxDepth-1e-6);
  }
  const range=(name,m)=>lakeRange(sites.find(s=>s.name===name),m);
  assert.deepEqual(range('田沢湖','elevation'),[-174.4,249]);
  assert.deepEqual(range('ウトナイ湖','depth'),[0,1]);
  assert.deepEqual(range('北潟湖','elevation'),[-3.44,.38]);
});

test('view stretch rejects outliers, handles flat terrain and separates lake pixels',()=>{
  assert.deepEqual(stretch([0,...Array(50).fill(100),...Array(50).fill(200),9000],2),[100,200]);
  assert.deepEqual(stretch(Array(32).fill(0),.1,true),[0,.1]);
  assert.equal(stretch([],2),null);
  const ground=base(), lake=base(), depths=new Int32Array(512*512);
  for (let x=0;x<64;x++) {
    set(ground,4*x,0x800000+256*(x<32?1000:100+x));
    if (x<32) {
      set(lake,4*x,0x800000-256*x);
      depths[x]=x;
    }
  }
  const map={getZoom:()=>13,getCanvas:()=>({clientWidth:64,clientHeight:48}),getCenterElevation:()=>0,
    transform:{screenPointToMercatorCoordinateAtZ:({x})=>({x:x/(512*8192),y:0})}};
  const tiles=new Map([['13/0/0',{ground,lake,depths}]]);
  assert.deepEqual(visibleRanges(map,tiles,'depth',true),{land:[132,163],water:[0,.31]});
  assert.deepEqual(visibleRanges(map,tiles,'elevation',true).water,[-31,0]);
});

test('auto contrast uses full blue scale and never modifies DEM or fixed colors',async()=>{
  const ground=base(),lake=base();
  for(let i=0;i<3;i++) {
    set(ground,4*i,0x800000+256*20);
    set(lake,4*i,0x800000-256*i);
  }
  const original=lake.slice();
  const handler=createProtocol({read:async()=>ground,readArchive:async()=>lake,encode:a=>a});
  const request=s=>handler({url:'lakebed://'+s},new AbortController());
  const uri='elevation/static/13/7296/3109';
  const fixed=await request(uri);
  const auto=await request(uri+'?range=10,30,-2,0');
  assert.ok(auto.data[0]-auto.data[8]>80);
  assert.deepEqual((await request(uri)).data,fixed.data);
  assert.deepEqual(lake,original);
  assert.deepEqual((await request('static/13/7296/3109')).data,merge(ground,lake));
  await assert.rejects(request(uri+'?range=10,10,-2,0'));
});

test('Z16 land and the matching Z13 lake pixels stay aligned at sub-tile edges',async()=>{
  const land=base(), lake=base(), reads=[];
  const origin=4*(64*3+512*64*5);
  set(lake,origin,0x800000-256);
  set(lake,origin+4*(63+63*512),0x800000+3*256);
  set(land,4*8,0x800000+118*256+255);
  const handler=createProtocol({
    read:async url=>{reads.push(url);return land;},
    readArchive:async(z,x,y)=>{assert.deepEqual([z,x,y],[13,10,15]);return lake;},
    encode:a=>a
  });
  const {data}=await handler({url:'lakebed://static/16/83/125'},new AbortController());
  assert.deepEqual(reads,['https://tiles.mapterhorn.com/16/83/125.webp']);
  assert.equal(source().maxzoom,16);
  assert.equal(height(data,0),-1);
  assert.equal(height(data,4*(7+512*7)),-1);
  assert.equal(height(data,4*8),118+255/256);
  assert.equal(height(data,data.length-4),3);
});

test('a missing Z16 and Z15 use the correct Z14 quadrant, preserving live depth',async()=>{
  const attempts=[], land=base();
  set(land,4*(128*3+512*128),0x800000+50*256);
  let observed;
  const handler=createProtocol({
    read:async url=>{
      if(url.endsWith('.webp')){
        attempts.push(url.split('/').slice(-3).join('/'));
        return url.includes('/14/')?land:null;
      }
      if(!url.endsWith('/20/31.png'))return null;
      const bytes=grid();
      set(bytes,4*(192+256*64),url.includes('_standard')?2000:500);
      return bytes;
    },encode:a=>a,
    onLake:(m,k,l,g,d,z)=>{observed=[height(g,0),d[0],z];}
  });
  const {data}=await handler({url:'lakebed://live/16/83/125'},new AbortController());
  assert.deepEqual(attempts,['16/83/125.webp','15/41/62.webp','14/20/31.webp']);
  assert.deepEqual(observed,[50,500,14]);
  assert.equal(height(data,0),15);
  assert.equal(height(data,4*7),15);
});

test('an absent coastal Z13 background falls back on the map but not in profiles',async()=>{
  const attempts=[], parent=base();
  set(parent,4*(256+512*256),0x800000+8*256);
  let level;
  const handler=createProtocol({
    read:async url=>{
      const path=url.split('/').slice(-3).join('/');
      attempts.push(path);
      return path==='12/3601/1597.webp' ? parent : null;
    },
    readArchive:async()=>null,encode:a=>a,
    onLake:(_mode,_key,_lake,_land,_depths,z)=>{level=z;}
  });
  const {data}=await handler({url:'lakebed://static/13/7203/3195'},new AbortController());
  assert.deepEqual(attempts,['13/7203/3195.webp','12/3601/1597.webp']);
  assert.equal(level,12);
  assert.equal(height(data,0),8);
  await assert.rejects(handler.profileTile('static',7203,3195,new AbortController().signal),/13\/7203\/3195/);
});

test('terrain fallback stops at Z9 and does not hide network errors',async()=>{
  const attempts=[];
  const handler=createProtocol({read:async url=>{
    attempts.push(url.split('/').at(-3));
    if (url.endsWith('/1.webp')) throw Error('HTTP 503');
    return null;
  }});
  const request=y=>handler({url:'lakebed://base/11/0/'+y},new AbortController());
  await assert.rejects(request(1),/HTTP 503/);
  assert.deepEqual(attempts,['11']);
  await assert.rejects(request(0),/9\/0\/0/);
  assert.deepEqual(attempts,['11','11','10','9']);
});

test('camera hashes restore all lake centers and orientation; name links leave the camera to the fit',()=>{
  for (const lake of sites) {
    const camera={center:lake.center,zoom:13.05,bearing:-15,pitch:44};
    const view={lake,camera,terrain:true,layers:'both',names:true,relief:'auto'};
    assert.deepEqual(parseView(viewHash(camera,lake,true)),view);
    assert.deepEqual(parseView('#'+encodeURIComponent(lake.prefecture+'/'+lake.name)),{...view,camera:null});
  }
});

test('shared cameras restore active terrain layers and default to both on old or unknown links',()=>{
  const lake=sites[0], camera={center:lake.center,zoom:13,bearing:0,pitch:0};
  for (const layers of ['both','ground','lake','none']) {
    const hash=viewHash(camera,lake,false,layers);
    assert.deepEqual(parseView(hash),{camera,lake,terrain:false,layers,names:true,relief:'auto'});
    assert.equal(hash.includes('&layers='),layers!=='both');
  }
  assert.equal(parseView('#13/39.72/140.66&layers=unknown').layers,'both');
});

test('shared links restore overlay and relief with any terrain selection and omit defaults',()=>{
  const lake=sites[0];
  const camera={center:[140.66195,39.720359],zoom:13.05,bearing:-15,pitch:44};
  for (const layers of ['both','ground','lake','none']) {
    for (const terrain of [false,true]) for (const names of [false,true]) {
      for (const relief of ['auto','weak','normal','strong','off']) {
        const hash=viewHash(camera,lake,terrain,layers,{names,relief});
        assert.deepEqual(parseView(hash),{camera,lake,terrain,layers,names,relief});
        assert.equal(hash.includes('&names='),!names);
        assert.equal(hash.includes('&relief='),relief!=='auto');
      }
    }
  }
  const original='#13.05/39.720359/140.66195/-15/44';
  const defaults=parseView(original);
  assert.equal(viewHash(camera,defaults.lake,true),original);
  for (const extra of ['&names=2&relief=high','&names=&relief=','&names=1&relief=auto']) {
    assert.deepEqual(parseView(original+extra),defaults);
  }
  assert.deepEqual(parseView(original+'&names=0&relief=invalid'),{...defaults,names:false});
  assert.deepEqual(parseView(original+'&names=off&relief=off'),{...defaults,relief:'off'});
});

test('panning away preserves the selected lake and 2D mode',()=>{
  const camera={center:[140.66195,39.720359],zoom:16.5,bearing:32,pitch:0};
  const lake=sites[0];
  assert.deepEqual(parseView(viewHash(camera,lake,false)),{camera,lake,terrain:false,layers:'both',names:true,relief:'auto'});
  assert.equal(parseView('#13/39.720359/140.66195').lake.name,'田沢湖');
  assert.equal(parseView('#9/39.720359/140.66195').camera.zoom,9);
  for (const bad of ['#%zz','#13//140','#13/NaN/140','#8.9/39/140','#17.1/39/140','#13/39/140/0/90','#13/39/10']) {
    assert.equal(parseView(bad),null);
  }
});

test('directional relief changes land contrast only and preserves a planar slope across edges',async()=>{
  const land=base(),lake=base();
  for(let y=0;y<512;++y) for(let x=0;x<512;++x) {
    const h=100+Math.abs(256-x);
    set(land,4*(512*y+x),0x800000+256*h);
  }
  const center=4*(256*512+256);
  set(lake,center,0x800000-256);
  const original=land.slice();
  const handler=createProtocol({read:async()=>land,readArchive:async()=>lake,encode:a=>a});
  const url='lakebed://elevation/static/13/7296/3109';
  const sample=async relief=>(await handler({url:url+'?relief='+relief+'&range=100,360,-2,0'},new AbortController())).data;
  const [off,weak,normal,strong,auto]=await Promise.all(['off','weak','normal','strong','auto'].map(sample));
  const contrast=p=>p[center+512]-p[center-512];
  assert.equal(contrast(off),0);
  assert.ok(contrast(strong)>contrast(normal) && contrast(normal)>contrast(weak) && contrast(weak)>0);
  assert.ok(contrast(auto)>contrast(normal));
  for (const p of [weak,normal,strong,auto]) {
    assert.deepEqual(p.slice(center,center+4),off.slice(center,center+4));
    assert.deepEqual(p.slice(0,4),p.slice(512*4,512*4+4));
  }
  assert.deepEqual(land,original);
  await assert.rejects(sample('invalid'));
});
