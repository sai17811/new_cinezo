"""Capture or compare the legacy screens with deterministic local fixtures."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import time
from urllib.request import urlopen
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--baseline", action="store_true")
args = parser.parse_args()
root = Path(__file__).resolve().parents[2]
baseline = root / "tests/visual/baseline"
baseline.mkdir(exist_ok=True)
port = 39241
origin = f"http://127.0.0.1:{port}"
env = dict(os.environ, PORT=str(port), DB_PATH=":memory:", APP_ENV="local", PAYMENTS_MODE="demo", NODE_ENV="development", OPEN_SEATS="1", OWNER_PIN="4321", SECRET="local-visual-test-only", RAZORPAY_KEY_ID="", RAZORPAY_KEY_SECRET="")
with subprocess.Popen(["node", "server.js"], cwd=root, env=env, stdout=subprocess.DEVNULL) as server, sync_playwright() as pw, TemporaryDirectory() as tmp:
    try:
        for attempt in range(60):
            if server.poll() is not None:
                raise RuntimeError("Visual fixture server exited")
            try:
                urlopen(origin + "/healthz", timeout=1).close()
                break
            except OSError:
                time.sleep(.1)
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_PATH") or shutil.which("chromium"), args=["--no-sandbox"])
        for width, height in [(390,844),(1280,800)]:
            ctx = browser.new_context(viewport={"width":width,"height":height}, service_workers="block",timezone_id="Asia/Kolkata")
            ctx.route("**/*",lambda r: r.continue_() if r.request.url.startswith(origin) else r.abort())
            page=ctx.new_page()
            page.clock.set_fixed_time("2026-11-20T06:00:00Z")
            page.goto(origin + "/#seat-1-A-1")
            page.wait_for_function("typeof render === 'function' && !!seat")
            page.evaluate("""() => {if(es)es.close();live=true;cart={m0:1};pay={amt:158};myId='SAMPLE';orders=[{id:myId,t:Date.now(),screen:'1',seat:'Screen 1 · Row A · Seat 1',row:'A',status:'RECEIVED',paid:'Demo',items:[{q:1,p:150,n:'Salted Popcorn'}],total:158}]; ownerOK=true;rep={orders:1,revenue:158,avg:158,cancelled:0,buckets:[{orders:1,revenue:158,label:'11 am'}],top:[]};}""")
            page.add_style_tag(content="*,*::before,*::after{animation:none!important;transition:none!important}#toasts{display:none!important}")
            for theme in ["dark","light"]:
                page.evaluate("(t)=>document.documentElement.dataset.theme=t",theme)
                for screen in ["menu","cart","pay","track","board","report","qr"]:
                    page.evaluate("""(s)=>{tab=s;view=['board','report','qr'].includes(s)?'owner':s;render();scrollTo(0,0)}""",screen)
                    name=f"{width}-{theme}-{screen}.png"
                    target=baseline/name
                    actual=Path(tmp)/name
                    page.screenshot(path=actual,animations="disabled")
                    if args.baseline:
                        if target.exists(): raise RuntimeError("Baseline already exists: "+name)
                        shutil.copyfile(actual,target)
                    else:
                        diff=ImageChops.difference(Image.open(target).convert("RGB"),Image.open(actual).convert("RGB")).convert("L")
                        if sum(diff.histogram()[1:]) > width*height*.001:
                            shutil.copyfile(actual, Path(tmp).parent / ("cinezo-diff-" + name))
                            raise AssertionError("Visual difference: "+name)
            ctx.close()
        browser.close()
        print("28 screen, theme and viewport combinations checked")
    finally:
        server.terminate()
