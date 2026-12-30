// Run against the viewer served at the same subpath as GitHub Pages.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {chromium} from 'playwright-core';
import {build} from 'vite';
import {BASE} from '../viewer/src/lake.js';
import {sites} from '../viewer/src/lakes.js';
import {checkStory} from './story-browser.mjs';

// Capture both maps in a test-only entry, leaving production globals untouched.
await build({
  logLevel:'error',
  build:{outDir:'../work/browser-test'},
  plugins:[{
    name:'observe-map-positions',
    transformIndexHtml: {
      order:'pre',
      handler: html => html.replace('<head>', `<head>
        <script type="module">
          import maplibregl from 'maplibre-gl';
          window.maps = {};
          window.paleStats = {maps:0, tiles:0, sync:0, redraw:0};
          const register = maplibregl.addProtocol;
          maplibregl.addProtocol = (name, load) => register(name, name==='gsianno' ? async () => {
            window.paleStats.tiles++;
            return {data:new ArrayBuffer(0)};
          } : load);
          maplibregl.Map = class extends maplibregl.Map {
            constructor(options) {
              super(options);
              window.maps[options.container] = this;
              if (options.container==='pale') {
                window.paleStats.maps++;
                for (const [method,key] of [['jumpTo','sync'],['redraw','redraw']]) {
                  const original = this[method];
                  this[method] = (...args) => {
                    window.paleStats[key]++;
                    return original.apply(this,args);
                  };
                }
              }
            }
          };
        </script>`),
    },
  }],
});

// Chrome's offline emulation can leave the worker online. Disconnect
// the test origin too, so navigation must use the worker's fallback.
let disconnected = false;
const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css',
  '.webmanifest':'application/manifest+json', '.png':'image/png', '.json':'application/json'};
const server = createServer(async (req,res) => {
  if (disconnected) return res.destroy();
  const file = req.url.match(/^\/japan-lakebed-tiles\/((?:assets\/)?[\w.-]*)$/)?.[1];
  if (file === undefined) return res.writeHead(404).end();
  try {
    const name = file || 'index.html';
    const data = await readFile(new URL('../work/browser-test/' + name, import.meta.url));
    res.writeHead(200, {'Content-Type':types[extname(name)], 'Cache-Control':'no-store'}).end(data);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const root = `http://127.0.0.1:${server.address().port}/japan-lakebed-tiles/`;
const hash = '#13.05/39.720359/140.66195/-15/44';
let browser;
try {
  browser = await chromium.launch({channel:'chrome', args:['--enable-unsafe-swiftshader']});
  const context = await browser.newContext({isMobile:true, hasTouch:true,
    viewport:{width:390, height:844}});
  const page = await context.newPage();
  page.on('pageerror', error => console.error(error));
  // MapLibre must load terrain before the profile button becomes available.
  // Serve a flat Terrarium tile (0 m) without contacting external services.
  const terrain = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    const context = canvas.getContext('2d');
    context.fillStyle = '#800000';
    context.fillRect(0, 0, 512, 512);
    return canvas.toDataURL().split(',')[1];
  });
  await page.route(/^https:\/\//, route => route.request().url().startsWith(BASE + '/')
    ? route.fulfill({contentType:'image/png', body:Buffer.from(terrain, 'base64'),
        headers:{'Access-Control-Allow-Origin':'*'}})
    : route.abort());
  await page.goto(root + hash);
  await page.waitForSelector('#map .maplibregl-ctrl-group');
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), root);
  assert.equal(await page.locator('#lake option').count(), 67);
  await page.waitForSelector('#profile-start:enabled');
  assert.deepEqual(await page.locator('.panel select, .panel input').evaluateAll(
    controls => controls.map(c => c.id)), ['lake','ground','lakebed','relief','terrain','names']);
  assert.equal(await page.locator('#lake-ramp + .ticks span').last().textContent(), '423.4');
  await page.waitForFunction(() => window.maps?.pale?.getSource('dem'));
  // Compare the last painted position, not just the camera scheduled for the next frame.
  const offsets = await page.evaluate(() => {
    const {map,pale} = window.maps;
    const anchor = map.getCenter();
    let painted;
    const record = () => { painted = pale.project(anchor); };
    pale.on('render',record);
    pale.redraw();
    const errors = [];
    for (const delta of [0.002,-0.001,0]) {
      map.jumpTo({center:[anchor.lng+delta,anchor.lat]}).redraw();
      errors.push(map.project(anchor).dist(painted));
    }
    pale.off('render',record);
    return errors;
  });
  assert.ok(offsets.every(px => px < 0.01), 'Pale map offset in pixels: ' + offsets);
  const sources = page.getByRole('dialog', {name:'出典・使用データ'});
  const credits = page.locator('#map .maplibregl-ctrl-attrib');
  const creditButton = credits.locator('summary.maplibregl-ctrl-attrib-button');
  const creditText = credits.locator('.maplibregl-ctrl-attrib-inner');
  const sourceButton = page.getByRole('button', {name:'出典・使用データ', exact:true});
  async function checkSources({keyboard=false, year='1966年', pale='オン', ground='オン', lakebed='オン'}={}) {
    const before = page.url();
    assert.equal(await page.locator('.maplibregl-ctrl-attrib').count(), 1);
    assert.equal(await creditButton.getAttribute('aria-label'), '地図の出典を開閉');
    const toggleCredits = () => keyboard ? creditButton.press('Enter') : creditButton.tap();
    if (!await creditText.isVisible()) await toggleCredits();
    await creditText.waitFor({state:'visible'});
    // The text can be visible before ResizeObserver has moved the portrait
    // sheet. Require the entire sheet to clear the expanded control.
    await page.waitForFunction(() => {
      const sheet = document.querySelector('#settings');
      const footer = document.querySelector('#map .maplibregl-ctrl-bottom-right');
      return getComputedStyle(sheet).position !== 'fixed' ||
        sheet.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top;
    });
    const expected = [['MapLibre','https://maplibre.org/']];
    if (ground==='オン') expected.push(['© Mapterhorn','https://mapterhorn.com/attribution/']);
    if (lakebed==='オン') expected.push(
      ['湖水深タイル','https://maps.gsi.go.jp/development/ichiran.html#lakedepth'],
      ['基準水面標高タイル','https://maps.gsi.go.jp/development/ichiran.html#lakedepth_standard']);
    if (pale==='オン') expected.push(['最適化ベクトルタイル','https://github.com/gsi-cyberjapan/optimal_bvmap']);
    const actual = await creditText.locator('a').evaluateAll(links => links.map(a => [a.textContent,a.href]));
    assert.deepEqual(actual.sort(),expected.sort());
    const text = await creditText.innerText();
    assert.equal(text.includes('国土地理院'), lakebed==='オン' || pale==='オン');
    assert.doesNotMatch(text,/国土地理院（加工）/);
    const layout = await page.evaluate(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const bar = bounds('#map .maplibregl-ctrl-bottom-right');
      const nav = bounds('#map .maplibregl-ctrl-group');
      const control = bounds('#sources-open');
      const credit = bounds('#map .maplibregl-ctrl-attrib');
      const links = [...document.querySelectorAll('#map .maplibregl-ctrl-attrib a')];
      const clickable = element => {
        const {left,right,top,bottom} = element.getBoundingClientRect();
        return [left+2,(left+right)/2,right-2].every(x =>
          element.contains(document.elementFromPoint(x,(top+bottom)/2)));
      };
      return {
        scale: bar.left >= bounds('#map .maplibregl-ctrl-scale').right,
        visible: bar.right <= innerWidth && bar.bottom <= bounds('#map').bottom,
        navigation: bar.top >= nav.bottom || bar.right <= nav.left,
        header: control.bottom <= bounds('#map').top && control.left >= bounds('.toolbar h1').right &&
          control.right + 4 <= bounds('#profile-start').left && bounds('#profile-start').right <= innerWidth,
        separated: credit.top - control.bottom >= 8 && control.height >= (innerWidth <= 740 ? 44 : 38),
        links: links.every(clickable),
        toggle: clickable(document.querySelector('#map .maplibregl-ctrl-attrib-button')),
        button: clickable(document.querySelector('#sources-open'))
      };
    });
    if (!Object.values(layout).every(Boolean)) {
      const boxes = await page.evaluate(() => ['#map','#settings','.maplibregl-ctrl-attrib',
        '.maplibregl-ctrl-attrib-button','.maplibregl-ctrl-bottom-right'].map(selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return [selector, box.toJSON(), hit?.id || hit?.className];
      }));
      assert.fail(JSON.stringify({viewport:page.viewportSize(),layout,boxes}));
    }
    await toggleCredits();
    await creditText.waitFor({state:'hidden'});
    assert.ok(await creditButton.isVisible());
    if (keyboard) await sourceButton.press('Enter');
    else await sourceButton.tap();
    await sources.waitFor();
    assert.equal(await sources.locator('#sources-year').innerText(), year);
    assert.equal(await sources.locator('a[href*="#lakedepth"]').count(), 2);
    assert.equal(await sources.locator('a[href*="mapterhorn.com/attribution"]').count(), 1);
    assert.equal(await sources.locator('a[href*="optimal_bvmap"]').count(), 1);
    assert.equal(await sources.locator('#sources-pale').innerText(), pale);
    assert.equal(await sources.locator('#sources-ground').innerText(), ground);
    assert.equal(await sources.locator('#sources-lakebed').innerText(), lakebed);
    assert.ok(await sources.locator('#sources-body').evaluate(body =>
      body.scrollWidth <= body.clientWidth && body.scrollTop === 0));
    await sources.locator('#archive').scrollIntoViewIfNeeded();
    if (keyboard) await page.keyboard.press('Escape');
    else await sources.getByRole('button', {name:/閉じる/}).tap();
    await sources.waitFor({state:'hidden'});
    assert.ok(await sourceButton.evaluate(btn => btn === document.activeElement));
    assert.equal(page.url(), before);
  }
  for (const [width,height] of [[390,844],[844,390],[320,568],[568,320]]) {
    await page.setViewportSize({width,height});
    await checkSources();
    const toggle = page.locator('#toggle');
    assert.equal(await page.locator('#relief').isVisible(), false);
    for (const id of ['lake','depth','height','baseHeight']) {
      assert.ok(await page.locator('#'+id).isVisible(), id);
    }
    await toggle.tap();
    await page.waitForSelector('#relief');
    const layout = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const panel = rect('.panel'), settings = rect('#settings');
      const nav = rect('#map .maplibregl-ctrl-group'), start = rect('#profile-start');
      const footer = rect('#map .maplibregl-ctrl-bottom-right');
      // Landscape settings scroll inside the panel. Portrait settings have their own fixed box.
      const separate = getComputedStyle(document.querySelector('#settings')).position === 'fixed';
      const map = rect('#map'), target = rect('#target');
      const clear = box => box.right < target.left || box.bottom < target.top || box.top > target.bottom;
      return {
        center:clear(panel) && clear(settings) &&
          Math.abs(target.left + target.width/2 - map.left - map.width/2) <= 0.5 &&
          Math.abs(target.top + target.height/2 - map.top - map.height/2) <= 0.5,
        attribution:(panel.right <= footer.left || panel.bottom <= footer.top) &&
          (!separate || settings.bottom <= footer.top),
        controls:panel.right <= nav.left || (nav.bottom <= map.top &&
          nav.left >= rect('.toolbar h1').right && nav.right < rect('#sources-open').left),
        profile:start.bottom <= map.top && start.right <= innerWidth,
        switches:['#ground','#lakebed'].every(id=>{
          const input=document.querySelector(id), box=rect(id);
          return input.closest('label').getBoundingClientRect().height>=44 &&
            document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===input;
        }),
        fits:settings.left >= 0 && settings.right <= innerWidth && settings.height >= 80
      };
    });
    console.log(width, height, layout);
    assert.ok(Object.values(layout).every(Boolean));
    // A profile temporarily replaces the controls, including an open settings panel.
    const sourcePosition = await sourceButton.boundingBox();
    await page.locator('#profile-start').tap();
    await page.waitForSelector('#profile-help');
    assert.ok(await page.locator('#story-start').isDisabled());
    assert.equal(await page.locator('.panel').isVisible(), false);
    assert.deepEqual(await sourceButton.boundingBox(), sourcePosition);
    assert.equal(await page.locator('#profile-start').getAttribute('aria-expanded'), 'true');
    assert.ok(await page.evaluate(() => document.querySelector('#map').getBoundingClientRect().bottom
      <= document.querySelector('#profile').getBoundingClientRect().top + 1));
    const mapBox = await page.locator('#map').boundingBox();
    await page.touchscreen.tap(Math.floor(width/2), Math.floor(mapBox.y + mapBox.height/2));
    await page.getByText(/地図で終点 B/).waitFor();
    if (width === 568) {
      const nav = await page.locator('#map .maplibregl-ctrl-group').boundingBox();
      assert.ok(nav.y + nav.height <= mapBox.y && nav.x + nav.width < sourcePosition.x);
      assert.ok(await page.evaluate(() => document.elementFromPoint(426, 102)?.matches('#map canvas')));
    }
    await checkSources({keyboard:true});
    assert.ok(await page.getByText(/地図で終点 B/).isVisible());
    await page.locator(width === 390 ? '#profile-start' : '#profile-close').tap();
    assert.equal(await page.locator('#profile-start').getAttribute('aria-expanded'), 'false');
    assert.ok(await page.locator('#relief').isVisible());
    await page.locator('#key summary').tap();
    await page.locator('#relief').selectOption('weak');
    assert.equal(new URL(page.url()).hash, hash+'&relief=weak');
    await page.locator('#names').uncheck();
    assert.equal(new URL(page.url()).hash, hash+'&names=0&relief=weak');
    assert.equal(await page.locator('#pale').isVisible(), false);
    assert.equal(await creditText.isVisible(), false);
    await checkSources({pale:'オフ'});
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await page.locator('#names').check();
    assert.ok(await page.locator('#pale').isVisible());
    assert.equal(new URL(page.url()).hash, hash+'&relief=weak');
    await page.locator('#relief').selectOption('auto');
    await toggle.tap();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(new URL(page.url()).hash, hash);
  }
  // Check the geographic position, the visible marker and the pale overlay
  // independently. Both maps use the same non-zero padding after a lake fit.
  async function checkTarget(name) {
    const {center} = sites.find(site => site.name === name);
    await page.waitForFunction(([lng,lat]) => {
      const {map,pale} = window.maps;
      const here = map.getCenter();
      if (Math.abs(here.lng-lng) > 1e-7 || Math.abs(here.lat-lat) > 1e-7) return false;
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const target = rect('#target'), bounds = rect('#map');
      const x = target.x + target.width/2 - bounds.x, y = target.y + target.height/2 - bounds.y;
      const clear = selector => {
        const box = rect(selector);
        return box.bottom < target.top || box.top > target.bottom ||
          box.right < target.left || box.left > target.right;
      };
      return ['.panel','#settings','#map .maplibregl-ctrl-group','#map .maplibregl-ctrl-bottom-right',
        '#map .maplibregl-ctrl-scale'].every(clear) && [map,pale].every(layer => {
        const pixel = layer.project([lng,lat]);
        return Math.hypot(pixel.x-x,pixel.y-y) < 0.5;
      });
    }, center);
  }

  // Selecting a lake, or opening a link by name, must not leave it under the settings.
  await page.setViewportSize({width:390,height:844});
  const open = target => page.evaluate(value => { location.hash = value; }, target);
  const expanded = () => page.locator('#toggle').getAttribute('aria-expanded');
  await page.locator('#toggle').tap();
  await page.locator('#lake').selectOption({label:'猪苗代湖（福島）'});
  assert.equal(await expanded(), 'false');
  assert.equal(await page.locator('#settings').isVisible(), false);
  await checkTarget('猪苗代湖');
  await checkSources({year:'1966–1967年'});
  const fitted = page.url();
  await page.locator('#toggle').tap();
  await checkTarget('猪苗代湖');
  await page.waitForFunction(()=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const top=Math.max(rect('.panel').bottom,rect('#map .maplibregl-ctrl-top-right').bottom);
    const target=rect('#target');
    return Math.abs(top+rect('#settings').top-target.top-target.bottom)<1;
  });
  assert.equal(page.url(),fitted);
  await open('#' + encodeURIComponent('山梨/精進湖'));
  await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('精進湖'));
  assert.equal(await expanded(), 'false');
  await checkTarget('精進湖');

  // A shared overview must retain the requested center and zoom.
  const wide = '#10.479/37.5055563/140.0703347/-15/44';
  await open(wide);
  await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('猪苗代湖'));
  assert.equal(new URL(page.url()).hash, wide);
  assert.deepEqual(await page.evaluate(() => window.maps.map.getPadding()), {top:0,right:0,bottom:0,left:0});
  await open(hash);
  await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('田沢湖'));

  // Check the widest lake, including the smallest landscape phone.
  for (const [width,height] of [[568,320],[736,414],[768,432],[844,390],[768,1024],[1440,900]]) {
    await page.setViewportSize({width,height});
    await open('#' + encodeURIComponent('茨城/霞ヶ浦'));
    await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('霞ヶ浦'));
    await checkTarget('霞ヶ浦');
    assert.ok(Number(new URL(page.url()).hash.slice(1).split('/')[0]) > 9);
    assert.doesNotMatch(await page.locator('#warning').textContent(), /画面が小さい/);
    await open(hash);
    await page.waitForFunction(value => location.hash === value, hash);
  }

  // Selecting a different lake in 2D preserves the viewing angle and fits its bounds.
  await page.setViewportSize({width:844,height:390});
  const turned = '#13/39.720359/140.66195/-135/44&terrain=0';
  await open(turned);
  await page.waitForFunction(() => !document.querySelector('#terrain').checked);
  await checkSources();
  await page.locator('#lake').selectOption({label:'北浦（茨城）'});
  await checkTarget('北浦');
  assert.match(new URL(page.url()).hash, /\/-135\/44&terrain=0/);
  assert.ok(Number(new URL(page.url()).hash.slice(1).split('/')[0]) < 13);
  await open(hash);
  await page.waitForFunction(() => document.querySelector('#terrain').checked);
  await page.setViewportSize({width:1280,height:800});
  await page.locator('#relief').waitFor();
  assert.equal(await expanded(), 'true');
  await page.locator('#toggle').press('Enter');
  assert.equal(await page.locator('#relief').isVisible(), false);
  await page.locator('#toggle').press('Enter');
  assert.equal(await page.locator('#relief').isVisible(), true);
  await checkSources({keyboard:true});

  // Shared view from the attribution overlap report.
  const reported = '#12.502/39.7121744/140.6475438/-15/44';
  await open(reported);
  await page.waitForFunction(value => location.hash === value, reported);
  await checkSources({keyboard:true});
  await open(hash);
  await page.waitForFunction(value => location.hash === value, hash);

  // A fresh load must not contact a disabled data provider, even for metadata
  // or the terrain beneath the second (annotation) map.
  await page.setViewportSize({width:800,height:600});
  const requests=[];
  page.on('request',r=>{
    if (r.url().startsWith(BASE+'/')) requests.push('ground');
    if (r.url().endsWith('/jp-gsi-lakebed.pmtiles')) requests.push('lake');
    if (/\/(pale\.json|optimal_bvmap-v1\.pmtiles)$/.test(r.url())) requests.push('pale');
  });
  async function checkLayers(ground,lakebed) {
    const active=ground || lakebed;
    const mode=ground ? (lakebed?'static':'base') : (lakebed?'lake':null);
    const selection=ground ? (lakebed?'':'&layers=ground') : (lakebed?'&layers=lake':'&layers=none');
    console.log('Checking layers',selection || 'both');
    // External label requests are intentionally aborted. Wait for both styles
    // and the current terrain sample, independently of unrelated vector tiles.
    await page.waitForFunction(active=>{
      const {map,pale}=window.maps ?? {};
      if (!map?.getSource('transect') || !pale?.getSource('v')) return false;
      if (!active) return !map.getTerrain() && !pale.getTerrain() &&
        !map.getSource('dem') && !pale.getSource('dem');
      return [map,pale].every(m=>m.getSource('dem')?.tiles?.length) &&
        document.querySelector('#status').textContent.startsWith('測定点　');
    },active);
    assert.equal(new URL(page.url()).hash,hash+selection);
    assert.equal(await page.locator('#ground').isChecked(),ground);
    assert.equal(await page.locator('#lakebed').isChecked(),lakebed);
    assert.equal(await page.locator('#profile-start').isEnabled(),active);
    assert.equal(await page.locator('#relief').isEnabled(),ground);
    assert.equal(await page.locator('#terrain').isEnabled(),active);
    for(const id of ['#baseHeight','#ground-ramp']) assert.equal(await page.isVisible(id),ground,id);
    for(const id of ['#height','#depth','#lake-ramp']) assert.equal(await page.isVisible(id),lakebed,id);
    assert.equal(await page.isVisible('#key'),active);
    const urls=await page.evaluate(()=>Object.values(window.maps).map(m=>m.getSource('dem')?.tiles?.[0]??null));
    assert.deepEqual(urls,Array(2).fill(mode?'lakebed://'+mode+'/{z}/{x}/{y}':null));
    await checkSources({ground:ground?'オン':'オフ',lakebed:lakebed?'オン':'オフ'});
  }
  for(const [layer,ground,lakebed] of [['ground',true,false],['lake',false,true],['none',false,false]]){
    await page.goto('about:blank');
    requests.length=0;
    await page.goto(root+hash+'&layers='+layer);
    await checkLayers(ground,lakebed);
    assert.equal(requests.includes('ground'),ground);
    assert.equal(requests.includes('lake'),lakebed);
  }
  const groundToggle=page.getByRole('checkbox',{name:'地表（Mapterhorn）'});
  const lakeToggle=page.getByRole('checkbox',{name:'湖底地形（国土地理院）'});
  await lakeToggle.tap();
  await checkLayers(false,true);
  await groundToggle.press('Space');
  await checkLayers(true,true);
  await lakeToggle.tap();
  await checkLayers(true,false);
  await groundToggle.tap();
  await checkLayers(false,false);
  await page.locator('#names').uncheck();
  await checkSources({ground:'オフ',lakebed:'オフ',pale:'オフ'});
  await page.locator('#names').check();
  await open(hash);
  await page.waitForFunction(()=>document.querySelector('#ground').checked);
  await checkLayers(true,true);

  // A direct link with labels off must skip even the style fetch. Restore
  // controls, attribution and the raster URL without waiting for a manual pan.
  await page.goto('about:blank');
  requests.length=0;
  const hidden=hash+'&names=0&relief=strong';
  await page.goto(root+hidden);
  async function checkDisplay(expected,names,relief) {
    await page.waitForFunction(([expected,names,relief])=>
      location.hash===expected && document.querySelector('#names').checked===names &&
      document.querySelector('#relief').value===relief &&
      // MapLibre exposes the replacement source before its tile list is ready.
      window.maps?.map?.getSource('tint')?.tiles?.[0]?.includes('?relief='+relief+'&'),
      [expected,names,relief]);
    assert.equal(await page.isVisible('#pale'),names);
  }
  await checkDisplay(hidden,false,'strong');
  await checkSources({pale:'オフ'});
  assert.equal(requests.includes('pale'),false);
  const stats=()=>page.evaluate(()=>window.paleStats);
  assert.deepEqual(await stats(),{maps:0,tiles:0,sync:0,redraw:0});
  await open(hash);
  await checkDisplay(hash,true,'auto');
  await page.waitForFunction(()=>window.paleStats.tiles>0);
  await checkSources();

  // Change camera, viewport, terrain and relief while hidden. No work should
  // reach the overlay until re-enabled. Only one map and one sync per move
  // should remain after toggling repeatedly.
  await page.locator('#names').uncheck();
  const paused=await stats();
  const changed='#14.05/39.75/140.78/-15/0&terrain=0&layers=ground';
  await open(changed+'&names=0&relief=off');
  await checkDisplay(changed+'&names=0&relief=off',false,'off');
  await page.setViewportSize({width:960,height:640});
  await checkSources({pale:'オフ',lakebed:'オフ'});
  assert.deepEqual(await stats(),paused);
  await page.locator('#names').check();
  await checkDisplay(changed+'&relief=off',true,'off');
  await page.waitForFunction(()=> {
    const {map,pale}=window.maps;
    return pale.getSource('dem')?.tiles?.[0]?.includes('://base/') && !pale.getTerrain() &&
      pale.getZoom()===map.getZoom() && pale.getBearing()===map.getBearing() &&
      pale.getPitch()===map.getPitch() && pale.getCenter().distanceTo(map.getCenter())<0.01 &&
      pale.getCanvas().width===map.getCanvas().width && pale.getCanvas().height===map.getCanvas().height;
  });
  await page.waitForFunction(before=>window.paleStats.tiles>before,paused.tiles);
  const moved=await page.evaluate(()=>{
    const names=document.querySelector('#names');
    for (let i=0;i<3;i++) { names.click(); names.click(); }
    const {sync,redraw}=window.paleStats;
    window.maps.map.jumpTo({center:[140.781,39.75]}).redraw();
    return [window.paleStats.maps,window.paleStats.sync-sync,window.paleStats.redraw-redraw];
  });
  assert.deepEqual(moved,[1,1,1]);
  await open(hash+'&names=0&relief=normal');
  await checkDisplay(hash+'&names=0&relief=normal',false,'normal');
  await open(hash+'&names=unknown&relief=unknown');
  await checkDisplay(hash,true,'auto');
  await checkLayers(true,true);
  assert.equal(requests.filter(r=>r==='pale').length,1);

  await checkStory(page,hash);
  await context.setOffline(true);
  await page.waitForSelector('#connection button');
  disconnected = true;
  const fallback = await page.reload();
  assert.ok(fallback.fromServiceWorker());
  await page.getByText(/インターネット接続/).waitFor();
  disconnected = false;
  await context.setOffline(false);
  await page.getByRole('button', {name:'再読み込み'}).click();
  await page.waitForSelector('#map .maplibregl-ctrl-group');
  assert.equal(new URL(page.url()).hash, hash);
} finally {
  server.close();
  await browser?.close();
}
