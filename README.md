# Japan Lakebed Tiles

国土地理院の湖水深タイルと基準水面標高タイルから、日本の **67 湖沼の湖底標高**を計算し、1 つの PMTiles にまとめます。付属の地図では周囲の山から湖底までを一続きの立体地形として表示し、オレンジ色の点が示す場所の水深と湖底標高を確認できます。

[3D 地図を開く](https://shiwaku.github.io/japan-lakebed-tiles/) · [湖沼を検索](https://shiwaku.github.io/japan-lakebed-tiles/docs/coverage.html) · [全国版 PMTiles をダウンロード（約 9.3 MB）](https://catalog.shi-works.com/jp-gsi/lakebed/jp-gsi-lakebed.pmtiles) · [対象地域](docs/coverage.md) · [湖沼一覧 CSV](docs/lakes.csv) · [地図の使い方](docs/viewer.md)

![田沢湖の湖底と周辺地形。湖底を水深に応じた青色、陸域を標高に応じた段彩で表示](docs/images/tazawa.png)

田沢湖の確認点では、基準水面の標高 249.00 m から水深 423.39 m を引いた **−174.39 m** が湖底標高です。図は国土地理院の湖水深・基準水面標高タイルと最適化ベクトルタイル（淡色地図）、[Mapterhorn Terrain](https://mapterhorn.com/attribution/) を加工して作成しました。標高倍率は 1 倍で、段彩と淡色地図の不透明度はともに 100% です。

## 手元で地図を起動する

Python 3.12、Node.js 24 と npm を使用します。リポジトリ直下で次のコマンドを実行してください。Windows PowerShell の例です。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm.cmd ci --ignore-scripts
npm.cmd run build
.\.venv\Scripts\python.exe serve.py
```

<details>
<summary>macOS / Linux</summary>

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npm ci --ignore-scripts
npm run build
.venv/bin/python serve.py
```

</details>

[http://127.0.0.1:8765/](http://127.0.0.1:8765/) を開きます。初回は田沢湖を表示します。表示に必要な範囲だけをインターネット経由で取得するため、全国版の変換やクラウドの認証情報は不要です。終了は端末で `Ctrl+C`。依存関係を導入した Python が有効なら、次回からは `npm.cmd start` でも起動できます。

左上で湖を選ぶと、湖全体が画面に収まり、湖内の確認点の水深と湖底標高が表示されます。地図を動かして、オレンジ色の点を調べたい場所に合わせてください。湖の外に出たら「湖全体に戻る」で確認点に戻れます。

ヘッダーの [**地形ガイド**](docs/viewer.md#地形ガイドで湖底をたどる)（スマホは **ガイド**）を開くと、選んだ湖の見どころを 3 場面でたどれます。たとえば田沢湖では、中央の深みから北西の岸へ向かう途中にある湖底の高まりを、3D 地図と断面で見比べられます。

陸域は画面内の標高、湖底は選択した湖の公表深度に合わせて色分けし、[4 方向の陰影](docs/viewer.md#4-方向の陰影で起伏を読む)で起伏を表します。「陸域の陰影」で陸地の陰影の強さを変え、「立体表示」と「淡色地図」で表示を切り替えられます。ブラウザの [URL を共有](docs/viewer.md#表示位置を共有する)すると、視点と表示設定を一緒に復元できます。

ヘッダーの **出典・使用データ**（スマホは **出典**） から、選択した湖の測量年と公表深度、[各表示の原典と加工方法](docs/viewer.md#出典とソフトウェア)を確認できます。地形ガイドや断面図を開いている間も利用できます。

## 全国版を利用する

| 項目 | 内容 |
|---|---|
| 収録値 | 湖底標高（m）。水深は基準水面標高との差から復元 |
| 形式 | PMTiles、可逆 WebP、Terrarium、512 × 512 px |
| タイル | Web メルカトル、XYZ、Z13 のみ、307 枚 |
| 公開ファイル | 9,301,037 バイト、19,351,785 有効画素 |
| SHA-256 | `b26740d46f0908c645f7332f622cac962289d6098bcdd1b35028ef80fe970151` |

ビューアの陸域は Mapterhorn の Z9〜16 を使います。未提供の場所では親タイルを使い、測定点で実際に取得できたズームを表示します。湖底の解像度は Z13 のままで、Z9〜12 の広域表示ではブラウザで縮小します。

全国版 PMTiles は**湖底だけを収めたオーバーレイ**です。陸域や未測深域は透明で、Mapterhorn や淡色地図は含みません。アルファ値 255 の画素を `R × 256 + G + B / 256 − 32768` で復号します。透明画素は欠測として背景の標高を残してください。

国土地理院の調査対象 80 湖沼のうち 13 湖沼は湖沼図のみで、琵琶湖や支笏湖も今回の数値タイルの対象外です。67 湖沼で各 1 点を検査しましたが、離れた水域や湖岸を含む全域の収録は保証していません。測量年は湖ごとに異なり、現在の水位や水深を表すものではありません。

## ドキュメントと構成

| 目的 | ガイド | 関連ファイル |
|---|---|---|
| 対象の湖を調べる | [対象地域](docs/coverage.md) · [検索用地図](https://shiwaku.github.io/japan-lakebed-tiles/docs/coverage.html) | `docs/lakes.csv` |
| 地形を表示する | [地図と段彩の設定](docs/viewer.md) | `viewer/`、`prepare.py`、`serve.py` |
| 元タイルから再生成する | [変換・精度検査・テスト](docs/generation.md) | `lakebed.py`、`verify.py`、`build_levels.py`、`tests/` |
| 配信を管理する | [静的サイトと R2](docs/publishing.md) | `publish_r2.py` |
| 旧方式を参照する | [GeoTIFF 版の試作](legacy/README.md) | `legacy/` |

検索用地図はリポジトリの `docs/coverage.html` をブラウザで直接開けます。全国一括変換は手動実行です。通常のビルドやテストではデータを公開しません。

## 出典と利用条件

- 国土地理院の[地理院タイル](https://maps.gsi.go.jp/development/ichiran.html)、[湖沼データ配布一覧](https://www.gsi.go.jp/kankyochiri/lakedatalist.html)、[調査実施湖沼一覧](https://www.gsi.go.jp/kankyochiri/koshouchousa-list.html)を加工・編集しています。[コンテンツ利用規約](https://www.gsi.go.jp/kikakuchousei/kikakuchousei40182.html)と[測量成果の利用手続](https://www.gsi.go.jp/LAW/2930-index.html)を確認してください。
- 陸域は [Mapterhorn Terrain と各原典](https://mapterhorn.com/attribution/)、地図の注記は国土地理院の[最適化ベクトルタイル](https://github.com/gsi-cyberjapan/optimal_bvmap)を使用しています。対象地域の地図では [Natural Earth](https://www.naturalearthdata.com/) の境界を簡略化しています。
- [地図に使用したソフトウェアと参考実装](docs/viewer.md#出典とソフトウェア)の条件は各提供元に従います。本プロジェクト独自のコードのライセンスは未指定です。
