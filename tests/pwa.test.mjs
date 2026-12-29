import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const scope = 'https://shiwaku.github.io/japan-lakebed-tiles/';
const read = name => readFileSync(new URL('../web/' + name, import.meta.url));

test('home screen assets resolve under the Pages subpath', () => {
  const html = read('index.html').toString();
  const manifestURL = new URL(html.match(/rel="manifest" href="([^"]+)"/)[1], scope);
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifestURL.href, scope + 'manifest.webmanifest');
  for (const key of ['id', 'scope', 'start_url']) {
    assert.equal(new URL(manifest[key], manifestURL).href, scope);
  }
  assert.equal(manifest.display, 'standalone');
  const apple = html.match(/rel="apple-touch-icon" sizes="180x180" href="([^"]+)"/)[1];
  assert.equal(new URL(apple, scope).href, scope + 'apple-touch-icon.png');
  const icons = [...manifest.icons, {src:'apple-touch-icon.png', sizes:'180x180'}];
  assert.deepEqual(icons.map(icon => icon.sizes).sort(), ['180x180', '192x192', '512x512']);
  for (const icon of icons) {
    assert.equal(new URL(icon.src, scope).href, scope + icon.src);
    const data = read(icon.src);
    assert.equal(data.toString('hex', 0, 8), '89504e470d0a1a0a');
    assert.equal(data.readUInt32BE(16) + 'x' + data.readUInt32BE(20), icon.sizes);
  }
});

function worker(fetch) {
  let handle;
  const self = {registration:{scope}, addEventListener(name, listener) {
    if (name === 'fetch') handle = listener;
  }};
  runInNewContext(read('sw.js').toString(), {self, fetch, URL, Response});
  return (path, options = {}) => {
    const request = {url:new URL(path, scope).href, headers:new Headers(),
      method:'GET', mode:'navigate', ...options};
    let result;
    handle({request, respondWith(response) { result = response; }});
    return result;
  };
}

test('offline fallback only replaces failed viewer navigations', async () => {
  const online = worker(async request => new Response(request.url));
  const shared = 'index.html?generated#13/39/140';
  assert.equal(await (await online(shared)).text(), scope + shared);
  const offline = worker(async () => {throw new TypeError('offline');});
  for (const path of ['', shared]) {
    const response = await offline(path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(await response.text(), /インターネット接続.*再読み込み/s);
  }
  for (const path of ['../', 'docs/coverage.html', 'tiles.pmtiles', 'https://example.org/']) {
    assert.equal(offline(path), undefined);
  }
  assert.equal(offline('', {mode:'cors'}), undefined);
  assert.equal(offline('', {headers:new Headers({Range:'bytes=0-126'})}), undefined);
});
