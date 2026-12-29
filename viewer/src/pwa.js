// The viewer must also work in ordinary tabs without service worker support.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(error => console.warn(error));
}

const connection = document.getElementById('connection');
const message = connection.querySelector('span');
connection.querySelector('button').onclick = () => location.reload();
function disconnected() {
  message.textContent = '地図の表示にはインターネット接続が必要です。';
  connection.hidden = false;
}
if (!navigator.onLine) disconnected();
window.addEventListener('offline', disconnected);
window.addEventListener('online', () => {
  if (!connection.hidden) message.textContent = '接続が復旧しました。地図を再読み込みできます。';
});
