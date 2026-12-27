// Run against the viewer served at the same subpath as GitHub Pages.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

const root = 'http://127.0.0.1:8765/japan-lakebed-tiles/';
const hash = '#13.05/39.720359/140.66195/-15/44';
const browser = await chromium.launch({channel:'chrome', args:['--enable-unsafe-swiftshader']});
try {
  const context = await browser.newContext({isMobile:true, hasTouch:true,
    viewport:{width:390, height:844}});
  const page = await context.newPage();
  page.on('pageerror', error => console.error(error));
  // Keep the real MapLibre controls, but do not depend on external tile servers.
  await page.route(/^https:\/\//, route => route.abort());
  await page.goto(root + hash);
  await page.waitForSelector('#map .maplibregl-ctrl-group');
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), root);
  assert.equal(await page.locator('#lake option').count(), 67);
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
      const clear = box => box.right < innerWidth/2 || box.bottom < innerHeight/2 || box.top > innerHeight/2;
      return {
        center:clear(panel) && clear(settings),
        attribution:settings.bottom <= rect('#map .maplibregl-ctrl-attrib').top,
        controls:panel.right <= rect('#map .maplibregl-ctrl-group').left,
        fits:settings.left >= 0 && settings.right <= innerWidth && settings.height >= 80
      };
    });
    console.log(width, height, layout);
    assert.ok(Object.values(layout).every(Boolean));
    await page.locator('#key summary').tap();
    await page.locator('#shade').fill('45');
    assert.equal(await page.locator('#shadeValue').textContent(), '45%');
    await toggle.tap();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(new URL(page.url()).hash, hash);
  }
  await page.setViewportSize({width:1280,height:800});
  assert.ok(await page.locator('#mode').isVisible());
  assert.equal(await page.locator('#toggle').isVisible(), false);

  await context.setOffline(true);
  await page.waitForSelector('#connection button');
  await page.reload();
  await page.getByText(/インターネット接続/).waitFor();
  await context.setOffline(false);
  await page.getByRole('button', {name:'再読み込み'}).click();
  await page.waitForSelector('#map .maplibregl-ctrl-group');
  assert.equal(new URL(page.url()).hash, hash);
} finally {
  await browser.close();
}
