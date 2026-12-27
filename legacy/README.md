# GeoTIFF を使う比較用の試作

配信タイルから湖底標高を計算する通常の処理には使用しない。ここでは水深を符号化した旧形式の動作確認を扱う。

## 藻琴湖で試す

Python 3.12 で動作確認。リポジトリ直下で実行する。

```powershell
python -m pip install -r requirements.txt
python -m legacy.lake_tiles legacy/mokotoko.json --download
python -m legacy.preview output/mokotoko
```

`output/mokotoko/preview.html` を開き、湖内を指すと水深と湖底標高が表示される。プレビューは画像全体が 2048 px に収まる最も高いズームを使う。表示値はタイルの画素中心に対応する。

[藻琴湖の公式 ZIP](https://www1.gsi.go.jp/geowww/lake/download/mokotoko/mokotoko-2018.zip) を取得済みなら、2 行目を次のコマンドに置き換える。

```powershell
python -m legacy.lake_tiles legacy/mokotoko.json --input data/mokotoko-2018.zip
```

- `--download` は `data/` に保存した同名 ZIP を再利用する。ZIP 内の `*-dem-*_ras.tif` をメモリ上で読み込む。対象が複数ある場合は該当する水深 GeoTIFF を `--input` で直接指定する。
- 既存の出力は上書きしない。再試行時は `--out output/run2` などを指定し、プレビューにも `output/run2/mokotoko` を渡す。
- 別の湖では [配布一覧](https://www.gsi.go.jp/kankyochiri/lakedatalist.html)と[調査実施湖沼一覧](https://www.gsi.go.jp/kankyochiri/koshouchousa-list.html)に基づいて `legacy/mokotoko.json` を複製・編集する。`bounds_check` は入力の取り違えを検出するための範囲で、西・南・東・北の順に経緯度で記入する。藻琴湖の測量年は 1991 年、基準水面標高は 0.34 m。ファイル名の年と測量年は区別する。

## タイルの読み方

| 項目 | 試作仕様 |
| --- | --- |
| パス | `output/{id}/{z}/{x}/{y}.png` と `output/{id}/metadata.json` |
| 座標系 | Web メルカトル（EPSG:3857）、XYZ、256 × 256 px |
| ズーム | 既定は 10〜15。`--minzoom` と `--maxzoom` で変更できる |
| 水深 | 基準水面から下向きに正。RGB に cm 単位の整数を格納する |
| 有効範囲 | 有効画素は A=255。湖沼外・未測深は A=0。全画素が無効なタイルは生成しない |
| 再サンプリング | 各ズームで元のグリッドから最近傍を取得。低ズームでは小さな水域が消える場合がある |

[国土地理院のファイル仕様](https://www.gsi.go.jp/common/000197655.pdf)にある湖沼外（−9999）と未測深域（−1111）、GeoTIFF の欠測マスクを除外する。水深 0 m は有効。1 cm は符号化の単位であり、測深精度を示すものではない。

```js
function readDepth([r, g, b, a], metadata) {
  if (a === 0) return null;
  const depth = (65536 * r + 256 * g + b) / 100;
  return { depth, bedElevation: metadata.lake.surface_m - depth };
}
```

フロントエンドでは元の PNG の画素を読み、復号してから色を付ける。配信時の画像の再圧縮や、復号前の RGB の線形補間は避ける。水深タイルは単独で配信する。

3D 地形に利用するときは、陸域の Mapterhorn、海域の GEBCO と標高の基準・画素位置をそろえ、有効な湖沼画素に湖底標高を適用する。[MapLibre GL JS の terrain](https://maplibre.org/maplibre-style-spec/terrain/) には合成後に再符号化した 1 つの DEM ソースを渡す。この合成処理は利用側で行う。

## オフラインでのテスト

```powershell
python -m unittest -v
python -c "from pathlib import Path; from tests.test_tiles import fixture; fixture(Path('work/sample'))"
python -m legacy.lake_tiles work/sample/sample.json --input work/sample/sample.zip --out work/check
python -m legacy.preview work/check/sample
```

架空の湖の 10 m 格子を平面直角座標系 XIII 系で作り、タイル境界を含む画素中心を元の座標系に戻して水深を照合する。上の例では `work/check/sample/preview.html` ができる。`data/`、`work/`、`output/` は Git 管理外。

## 旧方式で別途配信する場合の確認

- [ ] 藻琴湖の配布ファイルで座標系・格子間隔・欠測値を確認する。湖岸、深い地点、タイル境界で元データと照合する。国土地理院の[湖水深タイル](https://maps.gsi.go.jp/development/ichiran.html)は平滑化されているため参考値として比較する。
- [ ] 対象湖沼ごとに測量年、基準水面、変換結果、出典を確認し、配信形式・配信先・更新手順を決める。
- [ ] [湖沼データ](https://www.gsi.go.jp/kankyochiri/lakedata.html)は基本測量成果。加工内容と配信方法に応じて[測量成果の利用手続](https://www.gsi.go.jp/LAW/2930-index.html)を確認し、必要な申請と出典・承認番号の表示を済ませる。
