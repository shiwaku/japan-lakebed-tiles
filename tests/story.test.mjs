import test from 'node:test';
import assert from 'node:assert/strict';
import {sites} from '../viewer/src/lakes.js';
import {stories} from '../viewer/src/stories.js';
import {storyFor,storyView,sectionPath} from '../viewer/src/story.js';

test('one guide per lake, including both 内沼, with distinct observations and stops',()=>{
  assert.equal(Object.keys(stories).length,sites.length);
  const texts=new Set();
  for (const lake of sites) {
    const story=storyFor(lake);
    assert.ok(story,lake.prefecture+lake.name);
    assert.equal(story.chapters.length,3);
    for (const [title,text] of story.chapters) {
      assert.ok(title.trim() && text.trim());
      assert.ok(!texts.has(text),text);
      texts.add(text);
    }
    const [w,s,e,n]=lake.bounds;
    for (const [lng,lat] of [story.a,story.b]) {
      assert.ok(lng>w && lng<e && lat>s && lat<n,lake.name);
    }
    assert.notDeepEqual(story.a,story.b);
  }
});

test('all guide cameras fit a separate map area and focus the correct point',()=>{
  for (const lake of sites) {
    for (const [width,height,area] of [
      [900,680,{top:16,left:16,right:51,bottom:52}],
      [390,435,{top:16,left:16,right:66,bottom:86}],
      [320,257,{top:12,left:16,right:66,bottom:46}],
      [301,266,{top:16,left:16,right:16,bottom:52}],
    ]) {
      const view=step=>storyView(lake,step,width,height,area);
      const overview=view(0);
      assert.deepEqual(overview.center,lake.center);
      assert.ok(overview.fits,lake.name+' '+width);
      assert.equal(overview.pitch,0);
      const {a,b}=storyFor(lake);
      for (const [step,point] of [[1,a],[2,b]]) {
        const stop=view(step);
        assert.deepEqual(stop.center,point);
        assert.equal(stop.bearing,0);
        assert.deepEqual(stop.padding,area);
        assert.ok(stop.pitch>0 && stop.pitch<=60);
        assert.ok(stop.zoom>overview.zoom && stop.zoom<=17,lake.name);
      }
    }
  }
});

test('section runs from A to B by horizontal distance and increases downwards',()=>{
  const rows=[{distance:0,depth:8},{distance:25,depth:4},{distance:100,depth:1}];
  assert.equal(sectionPath(rows),'M0.00 75.00 L75.00 37.50 L300.00 9.38');
  assert.equal(sectionPath([]),null);
  assert.equal(sectionPath(rows.map(r=>({...r,depth:0}))),null);
  rows[1].depth=null;
  assert.equal(sectionPath(rows),null);
});
