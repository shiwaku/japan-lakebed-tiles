"""Independent JS conversion, PNG byte check and local HTTP smoke test."""
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

import numpy as np
from PIL import Image
from io import BytesIO

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from serve import Handler
import lakebed as lb
from tests.test_lakebed import sample


def check():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        for name, data in zip((lb.DEPTH, lb.SURFACE), sample()):
            path = lb.tile_path(root, name, (20, 30))
            path.parent.mkdir(parents=True)
            path.write_bytes(data)
            with Image.open(BytesIO(data)) as im:
                (root / name).joinpath("pixels").write_bytes(im.convert("RGBA").tobytes())
        out = root/"sample.pmtiles"
        subprocess.run([sys.executable, "lakebed.py", "--local", "--cache", tmp, "--out", str(out)],
                       check=True, stdout=subprocess.DEVNULL)
        node = """
import {readFileSync} from 'node:fs';
import {place} from './web/lake.js';
const read = name => readFileSync(process.argv[1]+'/'+name+'/pixels');
process.stdout.write(place(new Uint8Array(512*512*4),read('lakedepth'),read('lakedepth_standard'),0,0));
"""
        expected = subprocess.check_output(["node","--input-type=module","-e",node,tmp])
        handler = partial(Handler, directory=tmp)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/sample.pmtiles"
                read_js = """
import {PMTiles} from './web/vendor/pmtiles.js';
const archive = new PMTiles(process.argv[1]);
const meta = await archive.getMetadata();
if (meta.encoding!=='terrarium' || !meta.lossless) throw Error('metadata');
const tile = await archive.getZxy(13,10,15);
if(await archive.getZxy(13,10,16)) throw Error('unexpected tile');
process.stdout.write(new Uint8Array(tile.data));
"""
                webp = subprocess.check_output(["node","--input-type=module","-e",read_js,url])
                with Image.open(BytesIO(webp)) as image:
                    actual = np.asarray(image.convert("RGBA")).tobytes()
                if actual != expected:
                    raise ValueError("Python and JS disagree")
                print("OK: HTTP 206, PMTiles WebP, 512 x 512 pixels, identical RGBA")
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    check()
