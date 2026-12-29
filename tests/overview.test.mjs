import test from 'node:test';
import assert from 'node:assert/strict';
import {createProtocol,height,shrink,source,alignTerrain,MIN_ZOOM} from '../viewer/src/lake.js';
import {gridZoom} from '../viewer/src/ranges.js';

const blank=()=>new Uint8ClampedArray(512*512*4);
function set(a,x,y,metres) {
  const n=0x800000+Math.round(metres*256);
  a.set([n>>>16,n>>>8&255,n&255,255],4*(y*512+x));
}
const signal=()=>new AbortController();

test('shrink averages valid pixels only and leaves minority coverage empty',()=>{
  const child=blank(), depths=new Int32Array(512*512);
  [[0,0,10,200],[1,0,20,400],[0,1,30,600]].forEach(([x,y,h,d])=>{set(child,x,y,h);depths[y*512+x]=d;});
  set(child,2,0,50); // one of four pixels
  set(child,4,0,-7);set(child,5,0,-8); // exactly half, below sea level
  const before=child.slice();
  const out={lake:blank(),depths:new Int32Array(512*512)};
  shrink(out,{lake:child,depths},1,1,0);
  assert.equal(height(out.lake,4*256),20);
  assert.equal(out.depths[256],400);
  assert.equal(height(out.lake,4*257),null);
  assert.equal(height(out.lake,4*258),-7.5);
  assert.equal(height(out.lake,0),null);
  assert.deepEqual(child,before);
});

test('a Z11 tile requests only archived descendants and places them on the grid',async()=>{
  const reads=[], seen=[];
  const index={'13/40/60':10000,'13/43/63':10000,'13/44/60':10000};
  const handler=createProtocol({index,encode:a=>a,read:async()=>{const a=blank();set(a,0,0,500);return a;},
    readArchive:async(z,x,y)=>{
      reads.push([z,x,y].join('/'));
      const a=blank();
      for(let j=0;j<4;j++) for(let i=0;i<4;i++) set(a,i,j,x===40?60:80);
      return a;
    },
    onLake:(mode,key,lake,ground,depths,level)=>seen.push({mode,key,level,depth:depths[0]})});
  const {data}=await handler({url:'lakebed://static/11/10/15'},signal());
  assert.deepEqual(reads.sort(),['13/40/60','13/43/63']);
  assert.equal(height(data,0),60);
  assert.equal(height(data,4*(384*512+384)),80);
  assert.deepEqual(seen,[{mode:'static',key:'11/10/15',level:11,depth:4000}]);
  await handler({url:'lakebed://depth/static/11/10/15'},signal());
  assert.equal(reads.length,2);
});

test('low zoom live and base modes never touch the lake sources',async()=>{
  const urls=[];
  const handler=createProtocol({index:{'13/40/60':0},encode:a=>a,
    read:async url=>{urls.push(url);return blank();},
    readArchive:async()=>{throw Error('unexpected')}});
  for(const mode of ['live','base']) await handler({url:'lakebed://'+mode+'/11/10/15'},signal());
  assert.ok(urls.every(u=>u.startsWith('https://tiles.mapterhorn.com/11/')));
});

test('a missing archive tile listed in the index is reported, not hidden',async()=>{
  const errors=[];
  const handler=createProtocol({index:{'13/40/60':0},encode:a=>a,onError:e=>errors.push(e),
    read:async()=>blank(),readArchive:async()=>null});
  await handler({url:'lakebed://static/12/20/30'},signal());
  assert.equal(errors.length,1);
});

test('sources and the sampling grid cover the overview without changing Z13 and above',()=>{
  assert.equal(MIN_ZOOM,9);
  assert.equal(source('static').minzoom,9);
  const src={};
  alignTerrain({getSource:()=>src});
  assert.deepEqual([8,9.32,11,13.05,15].map(src.calculateTileZoom),[9,9.32,11,13.05,15]);
  assert.deepEqual([9.32,12.9,13.05,17].map(z=>gridZoom({getZoom:()=>z})),[9,12,13,16]);
});

test('overlapping overview levels share child reads under one limit',async()=>{
  const index=Object.fromEntries(Array.from({length:40},(_,i)=>['13/'+(40+i%8)+'/'+(56+(i>>3)),0]));
  let active=0, peak=0, reads=0;
  const handler=createProtocol({index,encode:a=>a,read:async()=>blank(),readArchive:async()=>{
    reads++; peak=Math.max(peak,++active);
    await new Promise(resolve=>setTimeout(resolve,1));
    active--;
    return blank();
  }});
  await Promise.all(['9/2/3','9/2/4'].concat(['10/5/7'],['depth/static/9/2/3'])
    .map(k=>handler({url:'lakebed://'+(k.startsWith('depth')?k:'static/'+k)},signal())));
  assert.ok(peak<=8,'peak '+peak);
  assert.ok(reads<=Object.keys(index).length,'reads '+reads);
});

test('one failed child keeps the other lakes, warns and is retried',async()=>{
  let broken=true, errors=0;
  const handler=createProtocol({index:{'13/40/60':0,'13/41/60':0},encode:a=>a,onError:()=>errors++,
    read:async()=>blank(),readArchive:async(z,x)=>{
      if(x===41 && broken) throw Error('503');
      const a=blank();
      for(let j=0;j<2;j++) for(let i=0;i<2;i++) set(a,i,j,x);
      return a;
    }});
  const request=async()=>(await handler({url:'lakebed://static/12/20/30'},signal())).data;
  const first=await request();
  assert.equal(height(first,0),40);
  assert.equal(first[4*256+3],0);
  assert.equal(errors,1);
  broken=false;
  assert.equal(height(await request(),4*256),41);
  assert.equal(errors,1);
});

test('a shared child failure keeps each overview on its own pixel grid',async()=>{
  let reads=0, errors=0;
  const tiles=new Map();
  const handler=createProtocol({index:{'13/40/60':10000,'13/41/60':10000},
    read:async()=>blank(),encode:a=>a,onError:()=>errors++,
    onLake:(mode,key,lake,ground,depths)=>tiles.set(key,{lake,depths}),
    readArchive:async(z,x)=>{
      reads++;
      if (x===40) throw Error('503');
      const a=blank();
      for (let j=0;j<4;j++) for (let i=0;i<4;i++) set(a,i,j,60);
      return a;
    }});
  const keys=['11/10/15','12/20/30'];
  await Promise.all(keys.map(key=>handler({url:'lakebed://static/'+key},signal())));
  assert.equal(reads,2);
  assert.equal(errors,2);
  // The second child's left edge is 128 pixels from the origin at Z11, 256 at Z12.
  for (const [key,x,empty] of [[keys[0],128,256],[keys[1],256,128]]) {
    const {lake,depths}=tiles.get(key);
    assert.equal(height(lake,4*x),60,key);
    assert.equal(depths[x],4000,key);
    assert.equal(height(lake,4*empty),null,key);
  }
});

test('aborting an overview stops its remaining child reads',async()=>{
  const index=Object.fromEntries(Array.from({length:64},(_,i)=>['13/'+(40+i%8)+'/'+(56+(i>>3)),0]));
  let reads=0, errors=0;
  const handler=createProtocol({index,encode:a=>a,onError:()=>errors++,read:async()=>blank(),
    readArchive:async()=>{reads++;await new Promise(r=>setTimeout(r,2));return blank();}});
  const ctrl=signal();
  const job=handler({url:'lakebed://static/10/5/7'},ctrl);
  await new Promise(r=>setTimeout(r,1));
  ctrl.abort();
  await assert.rejects(job,{name:'AbortError'});
  await new Promise(r=>setTimeout(r,20));
  assert.ok(reads<=8,'reads '+reads);
  assert.equal(errors,0);
});
