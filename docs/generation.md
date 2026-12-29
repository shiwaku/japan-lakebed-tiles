# 湖底標高タイルの生成と検査

[README](../README.md) の手順で環境を準備し、Python 3.12 でリポジトリ直下から実行する。仮想環境を有効にしていない場合は、以下の `python` を Windows では `.\.venv\Scripts\python.exe`、macOS / Linux では `.venv/bin/python` に読み替える。全国探索は国土地理院に多数のリクエストを送る。地図を見るだけの場合は公開版を使える。

```powershell
python -m pip install -r requirements.txt
python lakebed.py --discover
python verify.py --lakes docs/lakes.csv
python build_levels.py --archive web/japan-lakebed-tiles.pmtiles
```

Windows で Python が `UNSAFE_LEGACY_RENEGOTIATION_DISABLED` を返す場合、そのホストの取得だけを Windows 標準の `curl.exe` に切り替える。証明書の検証は有効のまま。湖沼一覧の取得に失敗した場合は[国土地理院の別の配信元](https://web2.gsi.go.jp/kankyochiri/lakedatalist.html)も試す。

最後のコマンドは地図の水深復元に使う `viewer/src/levels.js` を更新する。別ファイルに保存する場合は `--out work/levels.js` のように既存ディレクトリを指定する。`npm.cmd start` で起動し、[生成版を表示](http://127.0.0.1:8765/?generated)する。通常の `/` は R2 の公開版を参照する。

アーカイブの出力は `web/japan-lakebed-tiles.pmtiles`。入力キャッシュは `data/gsi/{レイヤー名}/14/{x}/{y}.png`。取得は直列でリクエスト間隔は最低 0.25 秒。途中で中断した場合も同じコマンドで再開できる。探索の件数は最初から数え直し、保存済みの画像を再利用する。更新時に再取得する場合は別の `--cache` を指定する。既存のアーカイブは上書きしない。

| オプション | 対象 |
|---|---|
| `--discover` | [湖沼データの配布一覧](https://www.gsi.go.jp/kankyochiri/lakedatalist.html)の各地図リンクを起点に、周囲 3 × 3 枚を確認し、有効な水深画素のあるタイルから隣接 8 方向に探索する |
| `--manifest data/index.csv.gz` | 先頭列が `14/x/y.png` の CSV または gzip 圧縮 CSV で指定した全座標。湖水深タイルの目録を別途用意できる場合に使う |
| `--local` | キャッシュ内の全ペア。片方が欠けていれば中断する |
| `--out output/v2.pmtiles` | 出力先の変更。上の 3 方式のいずれかと併用する |

**全件の確認**　探索は一覧のリンク座標から離れた孤立水域を見落とす可能性がある。[調査実施湖沼一覧](https://www.gsi.go.jp/kankyochiri/koshouchousa-list.html)の湖沼データ提供対象と出力範囲を照合する。未検出の起点があると終了コード 2 を返す。探索が成功しただけでは全件取得の証明にならない。

入力座標、取得ペア数、有効画素数、出力枚数、未検出の湖沼名、出典は PMTiles 内のメタデータに入る。実行結果の `archive_bytes` がアーカイブの実サイズ。`webp_bytes` は重複排除前の画像の合計。

[GitHub Actions の手動実行設定](../.github/workflows/lakebed.yml)はテスト後に全国探索を行い、成功時に PMTiles と対応する `levels.js` を確認用アーティファクトとして 7 日間保存する。外部へのデプロイは含まない。

## 数値と位置

[地理院タイル一覧](https://maps.gsi.go.jp/development/ichiran.html)に掲載された Z14 の数値 PNG を使う。地図画像の `lakedata` は使わない。

| データ | 配信パス | 形式 |
|---|---|---|
| 湖水深 | `lakedepth/14/{x}/{y}.png` | 256 px、基準水面から下向きに正 |
| 基準水面標高 | `lakedepth_standard/14/{x}/{y}.png` | 256 px、負の標高にも対応 |
| 湖底標高 | PMTiles 内の Z13 | 512 px、Terrarium、可逆 WebP、欠測は透明 |

[地理院の数値 PNG 仕様](https://maps.gsi.go.jp/development/demtile.html)に従い符号付きの cm 単位で読み、基準水面標高から湖水深を引く。無効値（RGB 128, 0, 0）、透明画素、負の水深は除き、水深 0 m は残す。Z14 の 2 × 2 区画を Z13 の 1 枚に配置する。補間はせず、全画素が欠測のタイルは省略する。可逆圧縮後に RGBA 値が変わっていないことを確認する。

復号式は `標高(m) = R × 256 + G + B / 256 − 32768`。A=0 は欠測。Terrarium の量子化幅は 1/256 m。これは測量精度を意味しない。国土地理院の湖水深タイルはすでに平滑化されている。

## 湖沼の範囲

```powershell
python build_bounds.py
python prepare.py
```

`build_bounds.py` は公開版の PMTiles をメモリに読み、`docs/lakes.csv` の確認点から有効画素を隣接 8 方向にたどって、67 湖沼の外縁を `docs/lake-bounds.csv` に保存する。手元のアーカイブを使う場合は `--archive web/japan-lakebed-tiles.pmtiles` を指定する。続けて `prepare.py` を実行すると `viewer/src/lakes.js` に反映される。アーカイブか確認点を更新したときに実行し、両方の差分をコミットする。

水面がつながっている湖沼は、最も狭い箇所の区切り線（`CUTS`）で分ける。対象はクッチャロ湖の大沼と小沼、北海道の大沼と小沼、水月湖と菅湖、水月湖と三方湖。確認点が欠測の場合や、別の湖沼の確認点に到達した場合は中断する。確認点とつながらない孤立水域は範囲に含まない。例外は北潟湖の橋より下流側と、精進湖の南にある同じ基準水面の水域で、`PARTS` に起点を加えて範囲に含める。実行結果に表示する画素面積は公表値との照合用。

## 生成した PMTiles の検査

```powershell
python verify.py --lakes docs/lakes.csv --footprints output/coverage.geojson
```

アーカイブを読み戻し、入力と全画素の欠測位置、標高差（許容値 1/512 m）、タイル数を照合する。`--lakes` を指定すると、各湖沼の確認点で有効画素と基準水面の値を検査する。`--footprints` の GeoJSON は QGIS などで確認するための Z14 入力タイル外枠。実際の湖岸線とは異なる。別のアーカイブや入力を検査する場合は `--archive` と `--cache` を使う。

## テスト

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run build
python -m unittest -v
npm.cmd test
npm.cmd run test:browser
python tests/compare.py
python benchmark.py
```

`test:browser` は Chrome を使って画面の配置、タッチ操作、キーボード操作、オフライン起動を検査する。`compare.py` は合成した PMTiles を一時サーバーから JavaScript で読み出し、動的変換結果と全画素を比較する。`benchmark.py` は同じ合成入力を繰り返すため、アーカイブ内の重複排除が効く。全国分の容量推計には使えない。

テスト用の一時ファイルは自動で片付ける。通常のテストに地理院や R2 への接続は不要。ブラウザ用パッケージを新たに取得するときは npm レジストリへの接続が必要。

[GitHub Actions](../.github/workflows/check.yml) は push とプルリクエストでビルドとテストを実行する。全国探索と R2 への配置は実行しない。

## 公開版の検査記録

**2026-12-27 の実データ検証**　探索で保存された Z14 の 734 組から `--local` で再生成したアーカイブは、Z13 の 307 枚、9,301,037 バイト。有効な 19,351,785 画素と欠測マスクを照合し、入力との差は最大 0.001875 m。67 湖沼の各確認点を検査し、全 307 枚をローカル HTTP Range 経由で読み出して JavaScript の動的変換結果との RGBA 一致も確認した。公開した R2 の全バイト一致、CORS と HTTP 206 を確認。保存済みの Mapterhorn v0.0.13 との合成を Chromium で確認した。孤立水域を含む全タイルの網羅性は未確認。
