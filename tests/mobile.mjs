// Run against the viewer served at the same subpath as GitHub Pages.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {chromium} from 'playwright-core';
import {BASE} from '../web/lake.js';

// Chrome's offline emulation can leave the worker online. Disconnect
// the test origin too, so navigation must use the worker's fallback.
let disconnected = false;
const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css',
  '.webmanifest':'application/manifest+json', '.png':'image/png', '.json':'application/json'};
const server = createServer(async (req,res) => {
  if (disconnected) return res.destroy();
  const file = req.url.match(/^\/japan-lakebed-tiles\/((?:vendor\/)?[\w.-]*)$/)?.[1];
  if (file === undefined) return res.writeHead(404).end();
  try {
    const name = file || 'index.html';
    const data = await readFile(new URL('../web/' + name, import.meta.url));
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
  for (const [width,height] of [[390,844],[844,390],[320,568],[568,320]]) {
    await page.setViewportSize({width,height});
    const toggle = page.locator('#toggle');
    assert.equal(await page.locator('#mode').isVisible(), false);
    for (const id of ['lake','depth','height','baseHeight']) {
      assert.ok(await page.locator('#'+id).isVisible(), id);
    }
    await toggle.tap();
    await page.waitForSelector('#mode');
    const layout = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const panel = rect('.panel'), settings = rect('#settings');
      const nav = rect('#map .maplibregl-ctrl-group'), start = rect('#profile-start');
      const clear = box => box.right < innerWidth/2 || box.bottom < innerHeight/2 || box.top > innerHeight/2;
      return {
        center:clear(panel) && clear(settings),
        attribution:settings.bottom <= rect('#map .maplibregl-ctrl-attrib').top,
        controls:panel.right <= nav.left,
        profile:start.top >= nav.bottom && start.left >= panel.right &&
          start.bottom <= rect('#map .maplibregl-ctrl-attrib').top &&
          (start.bottom <= settings.top || start.left >= settings.right),
        fits:settings.left >= 0 && settings.right <= innerWidth && settings.height >= 80
      };
    });
    console.log(width, height, layout);
    assert.ok(Object.values(layout).every(Boolean));
    // A profile temporarily replaces the controls, including an open settings panel.
    await page.locator('#profile-start').tap();
    await page.waitForSelector('#profile-help');
    assert.equal(await page.locator('.panel').isVisible(), false);
    assert.equal(await page.locator('#profile-start').isVisible(), false);
    assert.ok(await page.evaluate(() => document.querySelector('#map').getBoundingClientRect().bottom
      <= document.querySelector('#profile').getBoundingClientRect().top + 1));
    await page.locator('#profile-close').tap();
    assert.ok(await page.locator('#mode').isVisible());
    await page.locator('#key summary').tap();
    await page.locator('#shade').fill('45');
    assert.equal(await page.locator('#shadeValue').textContent(), '45%');
    await toggle.tap();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(new URL(page.url()).hash, hash);
  }
  // Selecting a lake, or opening a link by name, must not leave it under the settings.
  await page.setViewportSize({width:390,height:844});
  const open = target => page.evaluate(value => { location.hash = value; }, target);
  const expanded = () => page.locator('#toggle').getAttribute('aria-expanded');
  await page.locator('#toggle').tap();
  await page.locator('#lake').selectOption({label:'猪苗代湖（福島）'});
  assert.equal(await expanded(), 'false');
  assert.equal(await page.locator('#settings').isVisible(), false);
  await page.locator('#toggle').tap();
  await open('#' + encodeURIComponent('山梨/精進湖'));
  await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('精進湖'));
  assert.equal(await expanded(), 'false');

  // Live conversion starts at Z13. A shared overview switches to the archive
  // and says so, instead of changing the shared view and its URL.
  const wide = '#10.479/37.5055563/140.0703347/-15/44';
  const note = page.locator('#zoom-note');
  await page.locator('#toggle').tap();
  await page.locator('#mode').selectOption('live');
  assert.match(await note.textContent(), /ズーム 13 以上/);
  await open(hash);
  await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('田沢湖'));
  assert.equal(await page.locator('#mode').inputValue(), 'live');
  assert.equal(await expanded(), 'true');
  await open(wide);
  await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('猪苗代湖'));
  assert.equal(await page.locator('#mode').inputValue(), 'static');
  assert.equal(new URL(page.url()).hash, wide);
  assert.ok(await note.isVisible());
  assert.match(await note.textContent(), /切り替えました/);
  await page.locator('#lake').selectOption({label:'田沢湖（秋田）'});
  assert.equal(await note.isVisible(), false);
  await open(hash);
  await page.waitForFunction(value => location.hash === value, hash);

  // The whole lake fits beside the panel here, although the area below is larger.
  for (const [width,height] of [[736,414],[768,432]]) {
    await page.setViewportSize({width,height});
    await open('#' + encodeURIComponent('茨城/霞ヶ浦'));
    await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('霞ヶ浦'));
    assert.ok(Number(new URL(page.url()).hash.slice(1).split('/')[0]) > 9);
    assert.doesNotMatch(await page.locator('#warning').textContent(), /画面が小さい/);
    // The fitted center is on land. Switching to live must keep the lake in view.
    await page.locator('#toggle').tap();
    await page.locator('#mode').selectOption('live');
    assert.equal(new URL(page.url()).hash, '#13/36.046913/140.373731/-15/44');
    await page.locator('#mode').selectOption('static');
    await page.locator('#toggle').tap();
    await open(hash);
    await page.waitForFunction(value => location.hash === value, hash);
  }

  // A user who has panned away from the selected lake keeps the current center.
  const away = '#11/39.720359/140.66195/-15/44&lake=' + encodeURIComponent('茨城/霞ヶ浦');
  await open(away);
  await page.waitForFunction(() => document.querySelector('#lake').selectedOptions[0].text.startsWith('霞ヶ浦'));
  await page.locator('#toggle').tap();
  await page.locator('#mode').selectOption('live');
  assert.equal(new URL(page.url()).hash, away.replace('#11/', '#13/'));
  await page.locator('#mode').selectOption('static');
  await page.locator('#toggle').tap();

  // A lake too large for live conversion opens on its checkpoint, not on the
  // middle of its bounds, which can leave every part of the lake off screen.
  await page.setViewportSize({width:844,height:390});
  const turned = '#13/39.720359/140.66195/-135/44&terrain=0';
  await open(turned);
  await page.waitForFunction(value => location.hash === value, turned);
  await page.locator('#toggle').tap();
  await page.locator('#mode').selectOption('live');
  assert.equal(new URL(page.url()).hash, turned);
  await page.locator('#lake').selectOption({label:'北浦（茨城）'});
  assert.equal(new URL(page.url()).hash, '#13/36.009985/140.579982/-135/44&terrain=0');
  await page.locator('#toggle').tap();
  await page.locator('#mode').selectOption('static');
  await page.locator('#toggle').tap();
  await open(hash);
  await page.waitForFunction(value => location.hash === value, hash);
  await page.setViewportSize({width:1280,height:800});
  assert.ok(await page.locator('#mode').isVisible());
  assert.equal(await page.locator('#toggle').isVisible(), false);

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
