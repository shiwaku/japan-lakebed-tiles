# 地図の使い方

Python 3.12 と Node.js 24、npm を使用する。[初回の準備](../README.md)を済ませて、リポジトリ直下で起動する。Windows PowerShell 以外では `npm.cmd` を `npm` に読み替える。初回はブラウザ用の MapLibre GL JS と PMTiles JS を npm の配布パッケージから `web/vendor/` に配置する。

```powershell
.\.venv\Scripts\python.exe serve.py
```

仮想環境を有効にした状態で `npm.cmd start` を実行すると、ビルドと起動をまとめて行える。

[ローカル地図](http://127.0.0.1:8765/)で 67 湖沼の確認地点を選択できる。初期表示は田沢湖。地図の中心にある水深・湖底標高と同じ地点の Mapterhorn の値を並べて表示する。両者の標高差には水準面や資料の年代の違いも含まれる。

## 地形断面図を見る

1. 地図右上の **断面図** を押す。地図上で始点 A、終点 B の順にタップまたはクリックする。2 点を選ぶ間も地図を動かせる。
2. 画面下のグラフで、茶色の地形と青色の水域を見比べる。横軸は A からの水平距離、縦軸は標高。グラフをなぞると地図上の印が移動し、その地点の距離・標高・水深が表示される。グラフにフォーカスして矢印キー、Home、End でも位置を選べる。
3. **PNG** で断面図を、**CSV** で距離（m）・経度・緯度・標高（m）・水深（m）を保存できる。**再指定** で測り直す。× または Esc で通常の地図に戻る。共有 URL に測線は含まれない。

表示倍率にかかわらず、選択中の地形の Z13 タイルを使う。測線は 1 m〜150 km。地図上の直線に沿って約 8 m 間隔（最大 2,049 点）で標高を読み、水平距離は球面上で積算する。最大水深と標高差は測線上の標本から求めた値で、湖全体の公表値とは異なる。水深がない地点や「Mapterhorn のみ」では水深は「—」、CSV では空欄になる。標高が欠測の区間はグラフをつながない。

## 表示位置を共有する

地図を動かしてからブラウザの URL をコピーすると、同じ視点を共有できる。例は[田沢湖を斜めから見る](https://shiwaku.github.io/japan-lakebed-tiles/#13.05/39.720359/140.66195/-15/44)。末尾は `#ズーム/緯度/経度/方位角/傾斜角` の順。立体表示がオフの場合は `&terrain=0`、選択中の湖と中心に最も近い確認地点が異なる場合は `&lake=都道府県/湖沼名` が付く。従来の湖名だけのリンクも開ける。

## どのデータを表示するか

通常は R2 の公開アーカイブとオンラインの陸域・淡色地図を使う。ほかのリポジトリは不要。

[自分で生成したアーカイブを表示](http://127.0.0.1:8765/?generated)する場合は、[生成と検査](generation.md)の手順で `web/japan-lakebed-tiles.pmtiles` と対応する `web/levels.js` を準備する。陸域と淡色地図はオンラインで取得する。

[保存済みデータの比較画面](http://127.0.0.1:8765/?local) は `output/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles` と、隣接する `../mapterhorn-municipal-dem-validation/japan` の Z6 区画別アーカイブを使う。別の場所のデータを使う場合は `python serve.py --mapterhorn <ディレクトリ>` で起動する。淡色地図は `../raspberry-pi-offline-map/html/public/optimal_bvmap-v1.pmtiles` を参照する。`--names <PMTiles のパス>` で変更できる。ローカルの `glyphs/` と `sprite/std.*` は `public/` と同じ階層に置く。動的変換には地理院への接続が必要。

- **動的変換**　[maplibre-gl-gsi-terrain](https://github.com/mug-jp/maplibre-gl-gsi-terrain)と同じ [addProtocol](https://maplibre.org/maplibre-gl-js/docs/API/functions/addProtocol/) 方式を使う。2 系統の値を引き算する処理は `web/lake.js` に実装した。必要なタイルだけを取得し、最大 32 枚をキャッシュする。
- **事前生成**　初期設定。[R2 の PMTiles](https://catalog.shi-works.com/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles) を Mapterhorn に重ねる。必要な WebP を HTTP Range で読み取る。
- **Mapterhorn のみ**　合成前の地形を確認する。

## 段彩範囲を選ぶ

「段彩範囲」で色に割り当てる値の幅を選ぶ。水深・湖底標高・地形の高さは変わらない。

| モード | 陸域 | 湖底 |
|---|---|---|
| 自動（陸は画面内・湖は全体）・初期値 | 表示範囲の標高 | 選択した湖の公表深度と基準水面 |
| 自動（陸も湖も画面内） | 表示範囲の標高 | 表示範囲の水深または湖底標高 |
| 全国固定 | 0〜3,776 m | 水深 0〜400 m、湖底標高 −200〜1,300 m の従来の配色 |

初期値では[湖沼一覧](lakes.csv)の深度を使い、ウトナイ湖は水深 0〜1 m、田沢湖は 0〜423.4 m に青の濃淡を割り当てる。湖底標高を選ぶと、基準水面から深度を引いた値が下限となる。同時に見える湖には選択中の湖を基準に共通の凡例を適用する。地図を移動して別の水域を見るときは、湖を選び直すか、陸も湖も画面内で調整するモードを使う。

画面内の自動調整は移動・拡大縮小後に [web/ranges.js](../web/ranges.js) で中心点の高さを基準に 64 × 48 点をサンプリングする。陸と湖を分け、欠測と陸域の 0 m 以下を除き、両端を各 2% 切って極端な値の影響を抑える。色の幅は陸で最低 2 m、湖で最低 0.1 m。範囲外は端の色とし、標本が 12 点未満なら陸は全国、湖は選択湖の範囲を使う。凡例は色分けの範囲を表し、実測の最小・最大値とは異なる。複数地点を同じ尺度で見比べる場合は全国固定を使う。

## 陸域の陰影を調整する

「陸域の陰影」は Mapterhorn の陸地だけに適用する。「自動」では緩やかな斜面の明暗を強め、急斜面の白飛びや黒つぶれを抑える。「弱」「標準」「強」で陰影の強さを選べる。「なし」は段彩だけを表示する。段彩の不透明度を下げると陰影と色の両方が薄くなる。

自動の段彩範囲では低地の緑から稜線の黄土色、高地の淡いクリーム色へ滑らかに変化する。陰影用の標高だけを 5 × 5 画素で平滑化し、近くの傾斜とより広い範囲の傾斜を組み合わせる。北西からの光に加えて周囲との高低差で尾根や谷を表現し、日向に暖色、日陰に寒色を重ねる。湖底の色と陰影、標高タイル、立体表示の倍率は変えない。

## 陰影段彩と淡色地図

- **Mapterhorn**　[中央新幹線の立体地図の陰影段彩](https://github.com/shiwaku/chuo-shinkansen-3d/blob/main/viewer/src/relief.js)に合わせ、「全国固定」と陰影「自動」の組み合わせでは従来の陰影を使い、標高 0〜3,776 m の 11 色を 1 m 刻みで補間する。タイル中心の緯度から画素間隔を求め、東西・南北の標高差から北西光の陰影を付ける。湖底データのない 0 m 以下の領域は参照先と同じ水色で示す。
- **湖底**　初期表示は水深が大きいほど濃い青。「陰影段彩図の凡例」で湖底標高による色分けに切り替えられる。どちらも陰影と立体表示には湖底標高を使う。湖底では標高が 0 m 以下でも青系の段彩を優先する。透明な欠測部は Mapterhorn のまま残す。色と区切りは [web/colors.js](../web/colors.js) で設定する。
- **淡色地図**　国土地理院の[最適化ベクトルタイル](https://github.com/gsi-cyberjapan/optimal_bvmap)の淡色地図風スタイル（[pale.json](../web/pale.json)）を加工。背景、行政区画と水面の塗りを外し、山名・湖名を強調する。地形と同じ視点で道路、等高線、注記などを乗算合成する。「段彩の不透明度」は初期値 100% で陸と湖底の両方に適用する。「最適化ベクトルタイル」は初期値 100% で、淡色地図の濃さを独立して調整できる。

地図のズームは 13〜17、傾斜は 0〜60°。Mapterhorn は表示ズームの整数部に応じて Z13〜16 の実タイルを取得する。Z17 では Z16 を拡大する。高精細なタイルがない地点（HTTP 204 / 404）では、Z13 を下限として親タイルを順に探す。「中心点」の横に実際に取得したズームを表示する。

湖底は Z13 の 512 px タイルが原寸。Z14〜16 では対応する部分を切り出し、最近傍で拡大して標高・水深・欠測の値を保つ。動的変換も同じ位置に合成する。MapLibre GL JS 5.24.0 の [地形タイルの設定](../web/lake.js)は内部実装に依存するため、ライブラリ更新時には斜め表示で地形と段彩の位置を確認する。立体表示の標高倍率は陸域・湖底ともに 1 倍。高さは強調しない。

事前生成版の水深は基準水面標高から湖底標高を引いて求める。基準水面は [web/levels.js](../web/levels.js) に cm 単位で記録し、同じタイルに水面の異なる湖がある場合は画素位置で区別する。アーカイブの更新時は同じ入力キャッシュから `python build_levels.py --archive web/japan-lakebed-tiles.pmtiles` で再生成する。動的変換版は地理院の湖水深タイルの値を直接使う。配色・陰影・乗算は Terrarium の数値に影響しない。

## Mapterhorn 日本域との照合

`python compare_mapterhorn.py` は `?local` と同じ保存先を使う。`--mapterhorn` と `--archive` でも指定できる。同じ Z13 の画素中心で、保存済み Mapterhorn と湖底の双方を Terrarium から復号し、`output/mapterhorn-comparison.csv` に書き出す。ローカルの配布目録 `download_urls.json` に記載の版は 0.0.13。各湖沼 1 点、計 67 点でいずれも今回の湖底の方が低かった。[Mapterhorn のデータ配布](https://mapterhorn.com/data-access/)は更新されるため、これは保存済みの版での結果。

| 湖沼 | Mapterhorn (m) | 湖底 (m) |
|---|---:|---:|
| 田沢湖 | 249.00 | −174.39 |
| 摩周湖 | 351.75 | 139.93 |
| 中禅寺湖 | 1268.25 | 1106.01 |

## 出典とソフトウェア

- [Mapterhorn Terrain](https://mapterhorn.com/data-access/) の標高タイルを加工。[データ提供者の一覧](https://mapterhorn.com/attribution/)を参照。
- [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) 5.24.0 のライセンスは `prepare.py` が配布物から `web/vendor/LICENSE.txt` に展開する。[PMTiles JS](https://github.com/protomaps/PMTiles) 4.5.0 の[ライセンス](../web/licenses/pmtiles.txt)も同梱。
- 淡色地図については[国土地理院の最適化ベクトルタイル](https://github.com/gsi-cyberjapan/optimal_bvmap)と [maplibre-multiply-blend-demo](https://github.com/shiwaku/maplibre-multiply-blend-demo) を参照。[参考実装の MIT ライセンス](../web/licenses/maplibre-multiply-blend-demo.txt)は参考実装に適用される。
