// SPDX-License-Identifier: GPL-3.0-or-later  (it loads GPL-3.0 parts; see NOTICE.txt)
// The Arabic reading voice, off the main thread: text -> diacritics (libtashkeel)
// -> phonemes (espeak-ng) -> Kareem (VITS, onnxruntime-web) -> a WAV file.
import * as ort from './ort.wasm.min.mjs';
import { KareemG2P, Tashkeel, phonemesToIds } from './kareem-g2p.js';

const BASE = new URL('./', import.meta.url).href;
ort.env.wasm.wasmPaths = BASE;
ort.env.wasm.numThreads = 1;
let cfg = null, g2p = null, session = null;

async function get(url) {
  let r = null;
  try { r = await caches.match(url); } catch (e) { /* no cache here */ }
  if (!r) r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return r.arrayBuffer();
}
async function load() {
  cfg = JSON.parse(new TextDecoder().decode(await get(BASE + 'kareem_config.json')));
  const tashkeel = await Tashkeel.create(ort, BASE + 'tashkeel/', get);
  g2p = await KareemG2P.create({ espeakUrl: BASE + 'espeak-ng.mjs', tashkeel, wasmBinary: new Uint8Array(await get(BASE + 'espeak-ng.wasm')) });
  session = await ort.InferenceSession.create(new Uint8Array(await get(BASE + 'kareem-w16.onnx')), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  await synth('نعم', 1); // the first run is the slowest: done now, not on the first reply
}
async function synth(text, speed) {
  const sents = await g2p.phonemize(text, { tashkeel: true, tashkeelFix: true, ellipsisPause: true });
  const parts = [];
  for (const ps of sents) {
    const { ids } = phonemesToIds(ps, cfg.phoneme_id_map);
    const out = await session.run({
      input: new ort.Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
      scales: new ort.Tensor('float32', Float32Array.from([0.667, 1 / speed, 0.8]), [3]),
    });
    parts.push(out.output.data);
  }
  return wav(parts, cfg.sample_rate, 0.2);
}
function wav(parts, rate, gap) {
  const quiet = Math.round(gap * rate);
  const n = parts.reduce((a, p) => a + p.length, 0) + quiet * parts.length;
  const buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  const pcm = new Int16Array(buf, 44);
  let o = 0;
  for (const p of parts) {
    let peak = 1e-6;
    for (let i = 0; i < p.length; i++) { const a = Math.abs(p[i]); if (a > peak) peak = a; }
    const k = 31000 / peak;
    for (let i = 0; i < p.length; i++) pcm[o + i] = p[i] * k;
    o += p.length + quiet;
  }
  return buf;
}
// one piece at a time; what is no longer wanted is passed over
const queue = [];
let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const j = queue.shift();
    const t0 = performance.now();
    try { const b = await synth(j.text, j.speed); self.postMessage({ id: j.id, wav: b, ms: performance.now() - t0 }, [b]); }
    catch (e) { self.postMessage({ id: j.id, error: String((e && e.message) || e) }); }
    await new Promise((r) => setTimeout(r, 0)); // lets a «drop» in
  }
  busy = false;
}
self.onmessage = ({ data }) => {
  if (data.load) { load().then(() => self.postMessage({ ready: true }), (e) => self.postMessage({ failed: String((e && e.message) || e) })); return; }
  if (data.drop) { queue.length = 0; return; }
  if (data.urgent) queue.unshift(data); else queue.push(data);
  pump();
};
