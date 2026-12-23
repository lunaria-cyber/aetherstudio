"""Headless smoke test for Aether Studio.

Builds the development host (no window), opens the app in headless Chrome with
software WebGL and checks the core systems: drawing + undo, blend-mode maths,
FX, project save/load, export and Canvas Focus Mode.

    pip install playwright && python -m playwright install chromium
    python tests/smoke_test.py            # uses Playwright's Chromium
    CHROME=/usr/bin/google-chrome python tests/smoke_test.py
"""
import os, subprocess, sys, tempfile
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
results = []

def check(name, cond, info=''):
    results.append(bool(cond))
    print(('PASS ' if cond else 'FAIL ') + name + (f'  {info}' if info and not cond else ''), flush=True)

def main():
    exe = os.path.join(tempfile.gettempdir(), 'aether-devhost')
    subprocess.run(['go', 'build', '-o', exe, '.'], cwd=ROOT, check=True)
    env = dict(os.environ, XDG_CONFIG_HOME=tempfile.mkdtemp())  # fresh app data
    host = subprocess.Popen([exe], stdout=subprocess.PIPE, text=True, env=env)
    url, token = host.stdout.readline().split()
    try:
        with sync_playwright() as pw:
            kw = {'executable_path': os.environ['CHROME']} if os.environ.get('CHROME') else {}
            b = pw.chromium.launch(args=['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'], **kw)
            page = b.new_context(viewport={'width': 1400, 'height': 900}).new_page()
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.add_init_script(f'window.__AETHER_HOST = {{"token": "{token}", "native": false}};')
            page.goto(url)
            page.wait_for_function('document.body.classList.contains("ready")', timeout=30000)
            page.evaluate("""() => {
              window.T = {
                ev: (x, y) => ({ x, y, sx: 0, sy: 0, p: 1, tx: 0, ty: 0, t: performance.now(), coalesced: [{ x, y, p: 1, tx: 0, ty: 0, t: performance.now() }] }),
                drag(tool, pts) { aether.setTool(tool); const t = aether.tool; t.down(T.ev(...pts[0])); for (const p of pts.slice(1)) { t.move(T.ev(...p)); t.frame?.(); } t.up(T.ev(...pts.at(-1))); aether.frame(); },
                alpha() { const d = aether.doc.active.ctx.getImageData(0, 0, aether.doc.width, aether.doc.height).data; let s = 0; for (let i = 3; i < d.length; i += 4) s += d[i]; return s; },
                px(x, y) { aether.markDirty(); aether.frame(); const c = aether.renderer.samplePixel(x, y); return [Math.round(c.r), Math.round(c.g), Math.round(c.b)]; },
              };
            }""")
            page.evaluate("aether.newDocument(400, 300, {silent: true})")
            page.evaluate("T.drag('brush', Array.from({length: 20}, (_, i) => [40 + i * 15, 150]))")
            a = page.evaluate('T.alpha()')
            check('brush stroke paints pixels', a > 0)
            page.evaluate('aether.doc.history.undo()')
            check('undo reverts the stroke', page.evaluate('T.alpha()') == 0)
            page.evaluate('aether.doc.history.redo()')
            check('redo restores the stroke', page.evaluate('T.alpha()') == a)
            res = page.evaluate("""() => {
              aether.newDocument(32, 32, {silent: true});
              const d = aether.doc, base = d.active;
              base.ctx.fillStyle = 'rgb(200,120,40)'; base.ctx.fillRect(0, 0, 32, 32); d.touch(base);
              d.addLayer('raster'); const top = d.active; top.ctx.fillStyle = 'rgb(60,140,220)'; top.ctx.fillRect(0, 0, 32, 32); d.touch(top);
              const out = {}; for (const m of ['multiply', 'screen', 'difference']) { top.blend = m; top.version++; out[m] = T.px(5, 5); } return out; }""")
            check('multiply blend maths', res['multiply'] == [47, 66, 35], res)
            check('screen blend maths', res['screen'] == [213, 194, 225], res)
            check('difference blend maths', res['difference'] == [140, 20, 180], res)
            fx = page.evaluate("""async () => {
              const { EFFECTS } = await import('/js/engine/fx.js');
              aether.newDocument(96, 64, {silent: true});
              const l = aether.doc.active, g = l.ctx.createLinearGradient(0, 0, 96, 64);
              g.addColorStop(0, '#ff3366'); g.addColorStop(1, '#33ccff'); l.ctx.fillStyle = g; l.ctx.fillRect(0, 0, 96, 64);
              l.ctx.clearRect(70, 40, 26, 24); aether.doc.touch(l);
              const before = l.ctx.getImageData(0, 0, 96, 64).data, bad = [];
              for (const e of EFFECTS) {
                aether.fxSession.start(e.id); aether.fxSession.update(true);
                const img = aether.renderer.texToImageData(aether.fxSession.result);
                let diff = 0; for (let i = 0; i < img.data.length; i++) diff += Math.abs(img.data[i] - before[i]);
                if (!diff) bad.push(e.id); aether.fxSession.cancel();
              }
              return { n: EFFECTS.length, bad }; }""")
            check(f"all {fx['n']} FX change pixels", not fx['bad'], fx['bad'])
            rt = page.evaluate("""async () => {
              const P = await import('/js/engine/project.js'), d = aether.doc;
              d.addLayer('folder'); d.addLayer('raster'); d.active.blend = 'overlay'; d.active.clip = true;
              d.addLayer('text', { text: { content: 'Hi', size: 20, x: 5, y: 5 } });
              const sig = (dd) => [...dd.walk()].map((l) => [l.type, l.name, l.blend, l.clip, l.text?.content].join('|')).join(';');
              const { doc } = await P.deserializeProject(await P.serializeProject(d));
              const png = await P.exportImage(d, aether.renderer, { format: 'png' });
              return { same: sig(d) === sig(doc), png: png.size > 0 }; }""")
            check('project save/load keeps layers', rt['same'])
            check('PNG export', rt['png'])
            v0 = page.evaluate('JSON.stringify(aether.view.snapshot())')
            page.mouse.move(600, 400); page.keyboard.press('Tab'); page.wait_for_timeout(600)
            check('Tab enters Canvas Focus Mode', page.evaluate("document.body.classList.contains('focus-mode')"))
            check('Focus Mode keeps the view', page.evaluate('JSON.stringify(aether.view.snapshot())') == v0)
            page.keyboard.press('Tab'); page.wait_for_timeout(600)
            check('Tab restores the workstation', not page.evaluate("document.body.classList.contains('focus-mode')"))
            check('no page errors', not errors, errors)
            b.close()
    finally:
        host.kill()
    print(f'\n{sum(results)}/{len(results)} passed')
    sys.exit(0 if all(results) else 1)

if __name__ == '__main__':
    main()
