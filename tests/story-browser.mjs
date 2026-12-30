import assert from 'node:assert/strict';
import {sites} from '../viewer/src/lakes.js';
import {storyFor} from '../viewer/src/story.js';

export async function checkStory(page,hash) {
  const tazawa=sites.find(l=>l.name==='田沢湖');
  const {a,b}=storyFor(tazawa);
  const start=page.locator('#story-start'), next=page.locator('#story-next');
  const view=()=>new URL(page.url()).hash;
  const open=target=>page.evaluate(value=>{location.hash=value},target);
  const camera=()=>page.evaluate(()=>{
    const {map}=window.maps;
    const values=[...map.getCenter().toArray(),map.getZoom(),map.getPitch(),map.getBearing()];
    return [values.map(n=>n.toFixed(8)),map.getPadding()];
  });
  async function at(point) {
    await page.waitForFunction(([lng,lat])=>{
      const {map}=window.maps;
      const center=map.getCenter();
      return !map.isMoving() && Math.abs(center.lng-lng)<1e-7 && Math.abs(center.lat-lat)<1e-7;
    },point);
  }
  async function closed() {
    assert.ok(await page.isHidden('#story'));
    assert.ok(await page.isVisible('.panel'));
    assert.equal(await page.locator('.story-pin').count(),0);
    assert.ok(await page.evaluate(()=>!window.maps.map.getSource('story-route')));
    assert.equal(await start.getAttribute('aria-expanded'),'false');
  }

  await page.emulateMedia({reducedMotion:'reduce'});
  for (const [width,height] of [[960,640],[390,844],[320,568],[568,320]]) {
    await page.setViewportSize({width,height});
    await page.waitForFunction(()=>window.maps.map.getContainer().clientWidth===innerWidth);
    assert.ok(await start.isEnabled());
    assert.ok(await page.evaluate(()=>{
      const box=id=>document.getElementById(id).getBoundingClientRect();
      return box('sources-open').right<box('story-start').left &&
        box('story-start').right<box('profile-start').left && box('profile-start').right<=innerWidth;
    }));
    const saved=await camera();
    await start.tap();
    await at(tazawa.center);
    assert.equal(await page.locator('#story-lake').innerText(),'田沢湖');
    assert.equal(await page.locator('#story-step').innerText(),'1 / 3');
    assert.ok(await page.isHidden('.panel') && await page.isHidden('#profile-start'));
    assert.ok(await page.locator('#story-prev').isDisabled());
    // The harness blocks the external lake archive. The tour still works.
    await page.getByText(/断面の水深を取得できませんでした/).waitFor();
    const layout=await page.evaluate(()=>{
      const box=s=>document.querySelector(s).getBoundingClientRect();
      const guide=box('#story'),map=box('#map');
      const visible=selector=>{
        const node=document.querySelector(selector),b=box(selector);
        return b.width>0 && b.height>0 && b.left>=0 && b.right<=innerWidth && b.bottom<=innerHeight &&
          node.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
      };
      return {separate:guide.right<=map.left+1 || map.bottom<=guide.top+1,
        fits:document.documentElement.scrollWidth<=innerWidth && guide.bottom<=innerHeight,
        controls:['#story-start','#sources-open','#story-prev','#story-replay','#story-next',
          '.maplibregl-ctrl-attrib-button'].every(visible)};
    });
    console.log('Guide',width,height,layout);
    assert.ok(Object.values(layout).every(Boolean));
    await next.tap();
    await at(a);
    assert.ok(await page.isVisible('.story-pin.current'));
    assert.equal(await page.locator('.story-pin.current').textContent(),'A');
    if (width===390) {
      await page.locator('#sources-open').tap();
      await page.locator('#sources').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#sources').waitFor({state:'hidden'});
      assert.equal(await page.locator('#story-step').innerText(),'2 / 3');
      await page.evaluate(()=>{window.maps.map.jumpTo({center:[140.68,39.7]})});
      await page.locator('#story-replay').tap();
      await at(a);
      await page.locator('#story-prev').tap();
      await at(tazawa.center);
      await next.tap();
    }
    await next.tap();
    await at(b);
    assert.ok(await page.isVisible('.story-pin.current'));
    assert.equal(await page.locator('.story-pin.current').textContent(),'B');
    assert.equal(view(),hash);
    await next.tap();
    await closed();
    assert.equal(view(),hash);
    assert.deepEqual(await camera(),saved);
  }

  // A long lake needs the space occupied by the expanded credits on small phones.
  await page.setViewportSize({width:320,height:568});
  const credits=page.locator('#map .maplibregl-ctrl-attrib-inner');
  const button=page.locator('#map .maplibregl-ctrl-attrib-button');
  if (!await credits.isVisible()) await button.tap();
  await open('#'+encodeURIComponent('茨城/北浦'));
  const kitaura=sites.find(l=>l.name==='北浦');
  await at(kitaura.center);
  const fitted=await camera();
  await start.tap();
  assert.ok(await credits.isHidden() && await button.isVisible());
  assert.ok(await page.evaluate(([w,s,e,n])=>{
    const {map}=window.maps;
    const {clientWidth,clientHeight}=map.getContainer();
    const top=map.project([w,n]), bottom=map.project([e,s]);
    return top.x>=0 && top.y>=0 && bottom.x<=clientWidth && bottom.y<=clientHeight;
  },kitaura.bounds));
  await start.tap();
  await closed();
  assert.ok(await credits.isVisible());
  assert.deepEqual(await camera(),fitted);

  // Enable lake/terrain temporarily and leave disabled providers untouched.
  const none=hash+'&terrain=0&layers=none&names=0&relief=weak';
  await open(none);
  await page.waitForFunction(()=>!document.querySelector('#lakebed').checked);
  await start.tap();
  assert.ok(await page.locator('#lakebed').isChecked() && await page.locator('#terrain').isChecked());
  assert.ok(!await page.locator('#ground').isChecked() && !await page.locator('#names').isChecked());
  await page.keyboard.press('Escape');
  await closed();
  assert.equal(view(),none);
  assert.ok(!await page.locator('#lakebed').isChecked() && !await page.locator('#terrain').isChecked());
  assert.ok(!await page.evaluate(()=>!!window.maps.map.getTerrain()));
  await start.tap();
  await open(hash);
  await page.waitForFunction(()=>document.querySelector('#ground').checked);
  await closed();
  assert.equal(view(),hash);
}
