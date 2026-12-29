import test from 'node:test';
import assert from 'node:assert/strict';
import {hillshade, lakeLighting} from '../viewer/src/relief.js';
import {hypsometry, scales} from '../viewer/src/colors.js';
import {createProtocol} from '../viewer/src/lake.js';

const tile = () => new Uint8ClampedArray(512 * 512 * 4);
function put(bytes, x, y, h) {
  const encoded = 0x800000 + Math.round(h * 256);
  bytes.set([encoded >>> 16, encoded >>> 8 & 255, encoded & 255, 255], 4 * (512 * y + x));
}

test('four-light projection matches the trigonometric USGS weights', () => {
  assert.equal(hillshade(0, 0), 0);
  for (const angle of [0, 0.4, 1.2, 2.8, 3.2, 4.1, 5.9]) {
    for (const slope of [0.005, 0.5, 2]) {
      for (const aspect of [angle, angle + 0.3]) {
        let sum = 0;
        for (const azimuth of [225, 270, 315, 360]) {
          const az = azimuth * Math.PI / 180;
          const light = Math.sin(Math.PI / 6) + slope * Math.cos(Math.PI / 6) * Math.cos(az - angle);
          sum += Math.max(0, light) * Math.sin(aspect - az) ** 2;
        }
        const expected = sum / (2 * Math.hypot(1, slope)) - 0.5;
        const actual = hillshade(-slope * Math.sin(angle), slope * Math.cos(angle),
          -Math.sin(aspect), Math.cos(aspect));
        assert.ok(Math.abs(expected - actual) < 1e-12);
      }
    }
  }
});

test('a flat bed matches the legend, even beside high land and gaps', () => {
  const bed = tile(), land = tile(), depths = new Int32Array(512 * 512);
  for (let x = 0; x < 16; x++) {
    put(land, x, 0, 800);
    if (x % 2 === 0) {
      put(bed, x, 0, -100);
      depths[x] = x / 2 * 100;
    }
  }
  const render = ground => hypsometry(ground, bed, depths, 'depth', 13, 3109, [0, 1000, 0, 7]);
  const lake = render(null), both = render(land);
  scales.depth.forEach(([, colour], i) => {
    const p = 8 * i;
    const rgb = Buffer.from(colour.slice(1), 'hex');
    assert.deepEqual([...lake.slice(p, p + 4)], [...rgb, 255]);
    assert.deepEqual(both.slice(p, p + 4), lake.slice(p, p + 4));
    assert.equal(lake[p + 7], 0);
  });
});

test('underwater detail distinguishes a rise from a hollow with identical slopes', () => {
  const bed = tile();
  for (let y = 50; y < 90; y++) for (let x = 50; x < 90; x++) put(bed, x, y, -10);
  put(bed, 60, 60, -9);
  put(bed, 70, 70, -11);
  const before = bed.slice();
  const light = lakeLighting(bed, 13, 3109);
  assert.ok(light[60 * 513] > 0);
  assert.ok(light[70 * 513] < 0);
  assert.equal(light[80 * 513], 0);
  assert.deepEqual(bed, before);
  // An island one pixel wide separates the centre from a much higher bed.
  bed[4 * (80 * 513 + 3) + 3] = 0;
  put(bed, 84, 80, 90);
  assert.equal(lakeLighting(bed, 13, 3109)[80 * 513], 0);
});

test('Z14–16 keep the native lighting on both sides of a child boundary', async () => {
  const bed = tile();
  for (let y = 235; y < 270; y++) for (let x = 235; x < 270; x++) {
    put(bed, x, y, 15 - Math.abs(x - 256) - (y - 256) / 4);
  }
  let reads = 0;
  const protocol = createProtocol({
    index: {'13/10/15': 2000},
    read: async () => assert.fail('unexpected terrain request'),
    readArchive: async () => { reads++; return bed; },
    encode: bytes => bytes
  });
  const get = async path => (await protocol({url: 'lakebed://depth/lake/' + path + '?range=0,100,0,30'},
    new AbortController())).data;
  const native = await get('13/10/15');
  for (const z of [14, 15, 16]) {
    const scale = 2 ** (z - 13);
    for (const offset of [-1, 0]) {
      const x = 10.5 * scale + offset, y = 15.5 * scale;
      const child = await get([z, x, y].join('/'));
      const start = offset < 0 ? 512 - 6 * scale : 0;
      for (let j = 0; j < scale; j++) for (let i = start; i < start + 6 * scale; i++) {
        const p = 4 * (512 * 256 + 256 + offset * 512 / scale + Math.floor(i / scale));
        const q = 4 * (512 * j + i);
        assert.deepEqual(child.slice(q, q + 4), native.slice(p, p + 4));
      }
    }
  }
  assert.equal(reads, 1);
});
