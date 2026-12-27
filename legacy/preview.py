"""Build a self-contained local preview by decoding generated XYZ tiles."""
import argparse
import base64
import html
from io import BytesIO
import json
from pathlib import Path

import numpy as np
from PIL import Image

from legacy.lake_tiles import SIZE, decode


def make_preview(folder):
    metadata = json.loads((folder / "metadata.json").read_text(encoding="utf-8"))
    lake = metadata["lake"]
    for z in sorted(map(int, metadata["zoom_counts"]), reverse=True):
        paths = list((folder / str(z)).glob("*/*.png"))
        if not paths:
            continue
        xs = [int(p.parent.name) for p in paths]
        ys = [int(p.stem) for p in paths]
        width = (max(xs)-min(xs)+1)*SIZE
        height = (max(ys)-min(ys)+1)*SIZE
        if max(width, height) <= 2048:
            break
    else:
        raise ValueError("プレビュー用の低ズームタイルが必要です")
    data = np.full((height, width), np.nan, dtype="float32")
    for p, tx, ty in zip(paths, xs, ys):
        x, y = (tx-min(xs))*SIZE, (ty-min(ys))*SIZE
        with Image.open(p) as tile:
            data[y:y+SIZE, x:x+SIZE] = decode(np.asarray(tile))
    rows, cols = np.where(np.isfinite(data))
    x0, y0 = int(cols.min()), int(rows.min())
    d = data[y0:rows.max()+1, x0:cols.max()+1]
    maximum = float(np.nanmax(d))
    # Interpolate a colour ramp for display only. Preserve original values for inspection.
    palette = np.array([[178,239,220],[71,198,197],[12,146,180],[14,93,153],[19,47,104]])
    stops = np.linspace(0, max(maximum, 0.01), len(palette))
    rgb = [np.interp(np.nan_to_num(d), stops, channel) for channel in palette.T]
    rgba = np.stack(rgb + [np.isfinite(d)*255], axis=-1).astype("uint8")
    buffer = BytesIO()
    Image.fromarray(rgba).save(buffer, format="PNG")
    png = base64.b64encode(buffer.getvalue()).decode()
    cm = np.rint(np.nan_to_num(d, nan=-1)*100).astype("<i4")
    deepest = int(np.nanargmax(d))
    params = dict(w=d.shape[1], h=d.shape[0], ox=min(xs)*SIZE+x0, oy=min(ys)*SIZE+y0,
                  size=SIZE*2**z, surface=lake["surface_m"], initial=deepest,
                  values=base64.b64encode(cm.tobytes()).decode())
    name = html.escape(lake["name"])
    source = html.escape(lake["source"])
    year = f'{int(lake["survey_year"])} 年測量' if lake["survey_year"] else "テスト用"
    doc = f"""<!DOCTYPE html>
<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{name} | 水深タイル</title>
<style>
*{{box-sizing:border-box}}body{{margin:0;background:#edf2f2;color:#163348;font:15px/1.6 system-ui,sans-serif}}
main{{max-width:1024px;margin:auto;padding:4vh 5vw}}h1{{margin:6px 0 18px;font-size:clamp(24px,4vw,36px)}}
small,footer{{color:#456276;font-size:13px}}header,section,.legend{{display:flex;justify-content:space-between;gap:12px;align-items:center}}
section{{flex-wrap:wrap;background:white;border-radius:12px;padding:16px 24px;margin:16px 0}}
strong{{font:600 22px/1.5 system-ui;font-variant-numeric:tabular-nums;display:block}}
figure{{margin:0;position:relative;text-align:center;padding:24px 0;background-color:#dae6e7;border-radius:12px;
background-image:radial-gradient(#b9cdd0 1px,transparent 1px);background-size:16px 16px}}
img{{display:block;margin:auto;width:min(92%,{d.shape[1]/d.shape[0]*49:.3f}vh);cursor:crosshair;touch-action:pinch-zoom}}
#pin{{width:12px;height:12px;border:2px solid white;box-shadow:0 0 0 2px #123a50;border-radius:50%;
position:absolute;pointer-events:none;transform:translate(-50%,-50%);background:#f9ad40}}
.legend{{padding:10px 20px 0;font-size:13px}}.bar{{height:8px;flex:1;border-radius:6px;background:linear-gradient(to right,#b2efdc,#47c6c5,#0c92b4,#0e5d99,#132f68)}}
footer{{margin-top:14px}}p{{margin:0 0 10px}}
</style><main>
<header><small>JAPAN LAKEBED TILES</small><small>{year}　/　Z{z}</small></header>
<h1>{name}</h1>
<p>湖内を指すと、その地点の水深と湖底標高を表示します。</p>
<figure><img id="lake" alt="{name}の水深分布" src="data:image/png;base64,{png}"><span id="pin"></span>
<div class="legend"><span>0 m</span><span class="bar"></span><span>{maximum:.2f} m</span></div></figure>
<section><div>水深<strong id="depth"></strong></div><div>湖底標高<strong id="bed"></strong></div>
<div>基準水面標高<strong>{lake["surface_m"]:.2f} m</strong></div><div id="location"></div></section>
<footer>{source}　／　背景の格子は湖沼外または未測深域です。表示値はタイルの画素中心に対応します。</footer>
</main><script>const grid={json.dumps(params, allow_nan=False)};
""" + """
const el = id => document.getElementById(id);
const image = el('lake'), pin = el('pin');
const view = new DataView(Uint8Array.from(atob(grid.values), c => c.charCodeAt(0)).buffer);
let selected = grid.initial;
function show(i) {
  const x = i % grid.w, y = Math.floor(i / grid.w);
  const d = view.getInt32(i*4, true)/100;
  selected = i;
  pin.style.left = image.offsetLeft + (x+.5)*image.clientWidth/grid.w + 'px';
  pin.style.top = image.offsetTop + (y+.5)*image.clientHeight/grid.h + 'px';
  el('depth').textContent = d<0 ? 'データなし' : d.toFixed(2)+' m';
  el('bed').textContent = d<0 ? '—' : (grid.surface-d).toFixed(2)+' m';
  const lon = (grid.ox+x+.5)/grid.size*360-180;
  const lat = Math.atan(Math.sinh(Math.PI*(1-2*(grid.oy+y+.5)/grid.size)))*180/Math.PI;
  el('location').textContent = lat.toFixed(5)+'° N　'+lon.toFixed(5)+'° E';
}
function pick(e) {
  const r=image.getBoundingClientRect();
  const x=Math.floor((e.clientX-r.left)*grid.w/r.width);
  const y=Math.floor((e.clientY-r.top)*grid.h/r.height);
  if(x>=0 && y>=0 && x<grid.w && y<grid.h) show(y*grid.w+x);
}
image.onpointermove=pick;
image.onpointerdown=pick;
image.onload=window.onresize=()=>show(selected);
show(selected);
</script></html>"""
    output = folder / "preview.html"
    output.write_text(doc, encoding="utf-8")
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    print(make_preview(parser.parse_args().folder).resolve())
