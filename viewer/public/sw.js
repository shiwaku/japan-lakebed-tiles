// Only handle entry into the viewer. Let the browser stream PMTiles ranges,
// terrain, scripts and other Pages sites directly, without a tile cache.
const entry = new URL(self.registration.scope);
self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.mode !== 'navigate' || request.method !== 'GET' || request.headers.has('Range')) return;
  const url = new URL(request.url);
  if (url.origin !== entry.origin ||
      (url.pathname !== entry.pathname && url.pathname !== entry.pathname + 'index.html')) return;

  event.respondWith(fetch(request, {cache:'no-store'}).catch(() => new Response(`<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>接続を確認してください | 湖底地形</title>
<style>
  body{margin:0;min-height:100dvh;display:grid;place-items:center;
    background:#e7f0ed;color:#102f39;font:16px/1.6 system-ui,sans-serif}
  main{max-width:22em;padding:24px}
  h1{font-size:21px}
  button{background:#08665d;color:white;font:inherit;border:0;border-radius:8px;padding:12px 24px}
</style>
<main>
  <h1>湖底の地形をみる</h1>
  <p>地図の表示にはインターネット接続が必要です。接続を確認してから再読み込みしてください。</p>
  <button onclick="location.reload()">再読み込み</button>
</main>
</html>`, {headers: {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})));
});
