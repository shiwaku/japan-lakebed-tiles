# 配信手順（管理者向け）

PMTiles はカタログ用の R2 に配置済み。地図だけを別途配信する場合は `npm.cmd ci --ignore-scripts`、`npm.cmd run build` の順に実行し、`web/` の `index.html`、`assets/`、`pale.json`、`sw.js`、`manifest.webmanifest`、アイコン、`licenses.md` と `licenses/` を配置する。公開 URL は [viewer/src/config.js](../viewer/src/config.js) で設定する。ブラウザに認証情報は置かない。

出典表示例　[国土地理院の湖水深タイル・基準水面標高タイル](https://maps.gsi.go.jp/development/ichiran.html)を加工して作成。[国土地理院コンテンツ利用規約](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html)を確認し、地形表示では [Mapterhorn の帰属表示](https://mapterhorn.com/attribution)も残す。

静的サイトに `*.pmtiles`、作業ディレクトリ、認証情報を含めない。サイトを別のオリジンで公開した場合はブラウザで実際の公開元から HTTP Range と CORS を確認する。`publish_r2.py --check` が送る Origin はローカルの `http://127.0.0.1:8765`。

## GitHub Pages

[3D 地図](https://shiwaku.github.io/japan-lakebed-tiles/)と[対象地域の検索用地図](https://shiwaku.github.io/japan-lakebed-tiles/docs/coverage.html)を配信する。初回のみ、リポジトリの Settings → Pages → Build and deployment → Source で GitHub Actions を選択する。

`main` へのプッシュで [Pages ワークフロー](../.github/workflows/pages.yml) がビルドとテストを実行し、地図・ライセンス・検索用 HTML と CSV を `_site/` に集めて公開する。公開後は [配信検査](../tests/check_pages.py) が実際の公開 URL から取得した各ファイルの SHA-256 をビルド結果と照合し、公開元から R2 の PMTiles ヘッダーを取得できるか HTTP Range と CORS を確認する。Actions の `verify` が成功したことを確認する。再配信は Actions → Publish viewer to GitHub Pages → Run workflow から `main` を選ぶ。湖底標高は R2 から読み込むため、Pages の更新で PMTiles を再生成・上書きすることはない。

## shi-works-catalog への新規配置

`jp-gsi/lakebed/jp-gsi-lakebed.pmtiles` を `shi-works-catalog` バケットに 1 件だけ配置する。公開済みの同名ファイルは更新できない。`--publish` は新規配置専用。手元の AWS CLI の専用プロファイル `r2-shiworks-catalog` に R2 の S3 エンドポイントが設定されている環境で実行する。認証情報とアカウント ID はリポジトリに保存しない。

全モードで `output/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles` と入力キャッシュ `data/gsi/`、`docs/lakes.csv` が必要。`--dry-run` と `--check` では AWS CLI を使用しない。

```powershell
# 配置用ファイルがまだない場合のみ、全国取得済みのキャッシュから生成
python lakebed.py --local --out output/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles
# ローカル検査のみ
python publish_r2.py --dry-run
# 公開する場合のみ実行
python publish_r2.py --publish
# 配置後の公開 URL を再検査
python publish_r2.py --check
```

`--publish` は検査後に [条件付き PutObject](https://developers.cloudflare.com/r2/api/s3/api/) を行う。同名のオブジェクトがあれば上書きしない。公開先 `https://catalog.shi-works.com/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles` の HTTP Range、CORS、全バイトの一致を検査する。アップロード成功後に公開検査だけが失敗した場合は `--check` で再確認できる。STAC のカタログ・コレクションやバケット設定は変更しない。
