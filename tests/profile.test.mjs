import test from 'node:test';
import assert from 'node:assert/strict';
import {createProtocol,height} from '../viewer/src/lake.js';
import {profileCSV,sampleLine,summarize} from '../viewer/src/profile.js';

const signal=()=>new AbortController().signal;
const tile=()=>new Uint8ClampedArray(512*512*4);
const boundary=7297/8192*360-180;
const start=[boundary-.001,39.72], end=[boundary+.001,39.72];

function filled(meters) {
  const bytes=tile();
  const n=0x800000+Math.round(meters*256);
  for(let p=0;p<bytes.length;p+=4) {
    bytes[p]=n>>16;
    bytes[p+1]=(n>>8)&255;
    bytes[p+2]=n&255;
    bytes[p+3]=255;
  }
  return bytes;
}

test('profiles cross a Z13 tile boundary, reuse map pixels and preserve negative lakebeds',async()=>{
  const hits=[];
  const reader=createProtocol({
    read:async()=>filled(280),encode:a=>a,
    readArchive:async(z,x,y)=>{
      hits.push([z,x,y]);
      return x===7297 ? filled(-174.4) : null;
    }
  });
  const {data}=await reader({url:'lakebed://static/13/7297/3109'},new AbortController());
  const rows=await sampleLine(start,end,(...args)=>reader.profileTile('static',...args),signal());
  assert.deepEqual(hits,[[13,7297,3109],[13,7296,3109]]);
  assert.deepEqual(rows[0],{point:start,distance:0,elevation:280,depth:null});
  assert.deepEqual(rows.at(-1).point,end);
  assert.equal(rows.at(-1).elevation,height(data,0));
  assert.equal(rows.at(-1).depth,423.4);
  assert.ok(Math.abs(rows.at(-1).distance-171.06)<.2);
  assert.ok(rows.every((r,i)=>!i || r.distance>rows[i-1].distance));
  const stats=summarize(rows);
  assert.equal(stats.maxDepth,423.4);
  assert.ok(Math.abs(stats.delta-454.4)<.002);
  const csv=profileCSV(rows).split('\r\n');
  assert.equal(csv.length,rows.length+1);
  assert.match(csv[1],/^0\.00,.*,280\.00,$/);
  assert.match(csv.at(-1),/,-174\.40,423\.40$/);
});

test('lake-only profiles leave gaps off the lake and report absolute elevations',async()=>{
  const reader=createProtocol({
    read:async()=>assert.fail('unexpected Mapterhorn request'),
    readArchive:async(z,x)=>x===7297 ? filled(-174.4) : null
  });
  const rows=await sampleLine(start,end,(...args)=>reader.profileTile('lake',...args),signal());
  assert.equal(rows[0].elevation,null);
  assert.equal(rows[0].depth,null);
  assert.equal(rows.at(-1).depth,423.4);
  assert.ok(Math.abs(rows.at(-1).elevation+174.4)<.002);
  assert.equal(summarize(rows).delta,0);
  const csv=profileCSV(rows).split('\r\n');
  assert.match(csv[1],/,,$/);
  assert.match(csv.at(-1),/,-174\.40,423\.40$/);
});

test('live water at zero depth, terrain only, missing data and unknown water level stay distinct',async()=>{
  const land=filled(12);
  const reader=createProtocol({read:async url=>{
    if(url.endsWith('.webp')) return land;
    const data=new Uint8ClampedArray(256*256*4);
    for(let i=0;i<data.length;i+=4) {
      if(url.includes('_standard')) data[i+2]=125;
      data[i+3]=255;
    }
    return data;
  }});
  const get=mode=>sampleLine(start,end,(...args)=>reader.profileTile(mode,...args),signal());
  const live=await get('live');
  assert.equal(live[0].depth,0);
  assert.equal(live[0].elevation,1.25);
  assert.equal(summarize(live).maxDepth,0);
  const ground=await get('base');
  assert.equal(ground[0].elevation,12);
  assert.equal(summarize(ground).maxDepth,null);
  const missing=await sampleLine(start,end,async()=>({land:tile()}),signal());
  assert.equal(summarize(missing),null);
  assert.match(profileCSV(missing),/,,\s*$/);
  const lake=filled(-3);
  const unknown=await sampleLine(start,end,async()=>({land,lake,depths:null}),signal());
  assert.equal(unknown[0].depth,null);
  assert.equal(unknown[0].elevation,-3);
});

test('a failed profile measurement can be retried without inventing dry land',async()=>{
  let failure=true;
  const reader=createProtocol({read:async()=>filled(50),readArchive:async()=>{
    if(failure) throw Error('503');
    return filled(20);
  }});
  await assert.rejects(reader.profileTile('static',7296,3109,signal()),/503/);
  failure=false;
  const result=await reader.profileTile('static',7296,3109,signal());
  assert.equal(result.depths[0],22900);
});

test('invalid lengths, cancellation and long lines bound the work',async()=>{
  const controller=new AbortController();
  let calls=0;
  const abort=async()=>{calls++; controller.abort();return {land:tile()}};
  await assert.rejects(sampleLine(start,start,abort,signal()),RangeError);
  await assert.rejects(sampleLine(start,[141,42],abort,signal()),RangeError);
  assert.equal(calls,0);
  await assert.rejects(sampleLine(start,end,abort,controller.signal),{name:'AbortError'});
  assert.equal(calls,1);
  const land=filled(0);
  const rows=await sampleLine(start,[141,40],async()=>({land}),signal());
  assert.equal(rows.length,2049);
  assert.equal(summarize(rows).delta,0);
});
