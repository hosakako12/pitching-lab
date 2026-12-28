// node scripts/shoot.mjs <url> <out-prefix> <shot> [<shot> ...]
// Screenshots of the running app @2x through the Chrome DevTools protocol (no dependencies), 390x844 unless size is given.
// shot = name:key=value,key=value   e.g.  sweeper0:pitch=sweeper,t=0,view=fingers,size=844x390
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, prefix, ...shots] = process.argv.slice(2);
const bin = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const chrome = spawn(bin, [
  '--headless=new', '--remote-debugging-port=0', '--use-angle=metal', '--hide-scrollbars', '--mute-audio',
  '--no-first-run', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'shoot-'))}`, 'about:blank',
]);
const stop = setTimeout(() => { console.error('timeout'); chrome.kill(); process.exit(2); }, 55000);
chrome.on('error', (e) => { console.error(String(e)); process.exit(3); });
const ws = await new Promise((ok) => {
  let b = '';
  chrome.stderr.on('data', (d) => {
    b += d;
    const m = b.match(/ws:\/\/\S+/);
    if (m) ok(m[0]);
  });
});
const port = new URL(ws).port;
const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
const sock = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok) => { sock.onopen = ok; });
let id = 0;
const wait = new Map();
sock.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id) { wait.get(m.id)?.(m); wait.delete(m.id); return; }
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
    console.log(`[${m.params.type}]`, m.params.args.map((a) => a.value ?? a.description).join(' ').slice(0, 900));
  }
  if (m.method === 'Runtime.exceptionThrown') console.log('[exception]', m.params.exceptionDetails.exception?.description?.slice(0, 900));
};
const send = (method, params = {}) => new Promise((ok) => {
  wait.set(++id, ok);
  sock.send(JSON.stringify({ id, method, params }));
});
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await send('Page.navigate', { url });
await sleep(3500);
for (const s of shots) {
  const [name, args = ''] = s.split(':');
  const o = Object.fromEntries(args.split(',').filter(Boolean).map((a) => a.split('=')));
  const [width, height] = (o.size ?? '390x844').split('x').map(Number);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 1000 });
  const r = await send('Runtime.evaluate', {
    awaitPromise: true,
    returnByValue: true,
    expression: `(async () => {
      const o = ${JSON.stringify(o)}; const st = window.__pitch; if (!st) return 'no store';
      const g = () => st.getState();
      if (o.pitch) g().applyRecipe(o.pitch);
      if (o.lefty !== undefined && g().input.lefty !== (o.lefty === '1')) g().toggleLefty();
      if (o.view) g().setReleaseCamAngle(o.view);
      if (o.cam) g().setCameraView(o.cam);
      // 投げる / 打つ fullscreen: enter=pitch|bat, auto=0|1 (自動投球), menu=1 (☰ drawer), tune=1 (握り・調整 sheet)
      if (o.auto !== undefined) g().setBattingAutoPitch(o.auto === '1');
      if (o.enter) g().enterBullpen(o.enter);
      if (o.tune !== undefined) g().setTuneOpen(o.tune === '1');
      if (o.tab) g().setActiveTab(o.tab);
      g().setShowProfileSheet(o.sheet === 'profile'); g().setShowMovementMap(o.sheet === 'map');
      if (o.t !== undefined) { g().setReleasePlaying(false); g().setReleaseTimeMs(Number(o.t)); }
      if (o.tx !== undefined) g().setTarget(Number(o.tx), Number(o.tz ?? 0.78));
      if (o.mode) g().setBullpenAimMode(o.mode);
      if (o.grip) g().setGripStyle(o.grip);
      for (let i = 0; i < Number(o.throws ?? 0); i++) { g().throwBullpen(); g().bullpenLaunch(); g().bullpenReady(); }
      if (o.alpha !== undefined) g().setInputPartial({ alpha: Number(o.alpha) });
      if (o.menu !== undefined) g().setMenuOpen(o.menu === '1');
      await new Promise(r => setTimeout(r, Number(o.wait ?? 1100)));
      // bullpen: throws= pitches are thrown beforehand; act= starts a delivery and shoots that many ms later
      if (o.act !== undefined) {
        g().throwBullpen();
        await new Promise(r => setTimeout(r, Number(o.act)));
      }
      const box = (q) => document.querySelector(q).getBoundingClientRect();
      const [v, d, deck] = [box('.view'), box('.device'), document.querySelector('.deck')];
      // controls that stick out of the frame sideways, and text that is wider than its box
      const out = [...document.querySelectorAll('.device button, .device p, .device span, .device dd, .device em')].filter((e) => {
        if (e.closest('.pitches, .grip-row:not(.five)')) return false;
        const b = e.getBoundingClientRect();
        return b.width && (b.left < d.left - 0.5 || b.right > d.right + 0.5);
      }).map((e) => (e.className || e.tagName) + ':' + e.textContent.slice(0, 12));
      return 'view ' + Math.round(v.width) + 'x' + Math.round(v.height) + ' (' + Math.round((v.height / innerHeight) * 100) + '%), deck scrolls '
        + (deck ? deck.scrollHeight - deck.clientHeight + 'px' : '(fullscreen, no deck)') + ', page overflow '
        + (document.documentElement.scrollWidth - innerWidth) + 'px, phase ' + g().bullpenPhase + ', outside: ' + JSON.stringify(out);
    })()`,
  });
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${prefix}${name}.png`, Buffer.from(shot.result.data, 'base64'));
  console.log(name, r.result.result?.value);
}
clearTimeout(stop);
chrome.kill();
process.exit(0);
