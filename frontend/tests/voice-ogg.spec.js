// Settings → Voice → "Send recordings as WhatsApp voice notes": voice-ogg.js turns what the browser
// records into Ogg/Opus mono. Served over http (routes) because workers don't run from file://, and
// the encoder worker gets the CSP nginx.conf gives it, so a policy that blocks it fails here.
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sandboxChromium = '/opt/pw-browsers/chromium';
test.use({ launchOptions: { ...(existsSync(sandboxChromium) ? { executablePath: sandboxChromium } : {}), args: ['--autoplay-policy=no-user-gesture-required'] } });

const nginx = readFileSync(path.join(root, 'nginx.conf'), 'utf8');
const pageCsp = nginx.match(/server_name app\.leadvyne\.com[\s\S]*?Content-Security-Policy "([^"]+)"/)[1];
const workerCsp = nginx.match(/location = \/vendor\/opus-recorder[\s\S]*?Content-Security-Policy "([^"]+)"/)[1];

async function open(page) {
  await page.route('**/*', route => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/') return route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': pageCsp }, body: '<script src="voice-ogg.js"></script>' });
    if (p === '/voice-ogg.js' || p.startsWith('/vendor/opus-recorder/')) return route.fulfill({ contentType: 'application/javascript', headers: p.startsWith('/vendor') ? { 'Content-Security-Policy': workerCsp } : {}, body: readFileSync(path.join(root, p)) });
    return route.abort();
  });
  await page.goto('http://localhost/');
  // Records `ms` of a 440 Hz tone, converts it, and plays the result back through the decoder.
  await page.evaluate(() => {
    window.wav = secs => {
      const n = 44100 * secs, b = new ArrayBuffer(44 + n * 2), d = new DataView(b), s = (o, t) => [...t].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
      s(0, 'RIFF'); d.setUint32(4, 36 + n * 2, true); s(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, 44100, true); d.setUint32(28, 88200, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); s(36, 'data'); d.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) d.setInt16(44 + i * 2, Math.sin(i * 2 * Math.PI * 440 / 44100) * 12000, true);
      return new Blob([b], { type: 'audio/wav' });
    };
    window.record = async ms => {
      const ctx = new AudioContext(), osc = ctx.createOscillator(), out = ctx.createMediaStreamDestination(); osc.connect(out); osc.start();
      const mr = new MediaRecorder(out.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 }), parts = [];
      mr.ondataavailable = e => parts.push(e.data); mr.start(250);
      await new Promise(r => setTimeout(r, ms)); await new Promise(r => { mr.onstop = r; mr.stop(); });
      return new Blob(parts, { type: 'audio/webm' });
    };
    window.inspect = async blob => {
      const u = new Uint8Array(await blob.arrayBuffer()), a = await new AudioContext().decodeAudioData(u.slice().buffer), x = a.getChannelData(0);
      let cross = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) cross++;
      return { type: blob.type, magic: String.fromCharCode(...u.subarray(0, 4)), head: String.fromCharCode(...u.subarray(28, 36)), channels: u[37], secs: a.duration, hz: cross / a.duration, bytes: u.length };
    };
  });
}
function check(r, secs) {
  expect(r).toMatchObject({ type: 'audio/ogg', magic: 'OggS', head: 'OpusHead', channels: 1 });
  expect(Math.abs(r.secs - secs)).toBeLessThan(0.4);
  expect(Math.abs(r.hz - 440)).toBeLessThan(15);
}

test('a Chrome recording is repackaged as Ogg/Opus and plays back whole', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(async () => inspect(LVVoiceOgg.webmToOgg(new Uint8Array(await (await record(3000)).arrayBuffer()))));
  check(r, 3);
});

test('audio that is not Opus (Safari) is encoded under the page and worker CSP', async ({ page }) => {
  await open(page);
  const r = await page.evaluate(async () => inspect(await LVVoiceOgg.convert(wav(3))));
  check(r, 3);
  expect(r.bytes).toBeLessThan(40000);
});
