import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createExpression,validateStyleMin} from '@maplibre/maplibre-gl-style-spec';
import {paleLayers} from '../viewer/src/pale-style.js';

const original=JSON.parse(await readFile(new URL('../viewer/public/pale.json',import.meta.url)));
const layers=paleLayers(structuredClone(original.layers));
const layer=id=>layers.find(l=>l.id===id);
const value=(expression,code)=>createExpression(expression).value.evaluate(
  {zoom:14},{type:1,properties:{vt_code:code}});

test('the transparent overlay keeps GSI depth features, labels and their original depths',()=>{
  assert.deepEqual(validateStyleMin({...original,layers}),[]);
  for (const id of ['background','行政区画','水域']) assert.equal(layer(id),undefined);
  const contours=layers.filter(l=>l['source-layer']==='Isbt' && l.type==='line');
  assert.equal(contours.length,2);
  const [edge,line]=contours;
  assert.ok(edge.paint['line-width']>line.paint['line-width']);
  assert.ok(contours.every(l=>l.paint['line-opacity']<1));
  const depth=layer('等深線数値部');
  assert.equal(depth['source-layer'],'Isbt');
  assert.deepEqual(depth.layout['text-field'],['get','vt_depth']);
  assert.deepEqual(depth.filter,original.layers.find(l=>l.id===depth.id).filter);
  assert.ok(depth.paint['text-halo-width']>0);
});

test('vertical and horizontal lake names have a halo and leave room for the marker',()=>{
  const depth=layer('等深線数値部').paint;
  for (const direction of ['縦','横']) for (const order of ['以上','未満']) {
    const {paint,layout}=layer('注記シンボルなし'+direction+'ソート順100'+order);
    assert.equal(value(paint['text-color'],321),depth['text-color']);
    assert.equal(value(paint['text-halo-color'],321),depth['text-halo-color']);
    assert.ok(value(paint['text-halo-width'],321)>0);
    assert.notDeepEqual(value(layout['text-offset'],321),[0,0]);
    assert.deepEqual(value(layout['text-offset'],311),[0,0]);
  }
});
