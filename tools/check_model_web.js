// Runs the converted model in onnxruntime-web (the same engine and version
// the app uses) and compares it with the Python onnxruntime result.
const fs = require('fs');
const ort = require('onnxruntime-web');

(async () => {
  ort.env.wasm.numThreads = 1;
  const bytes = new Uint8Array(fs.readFileSync(process.argv[2]));
  const s = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  const mel = new Float32Array(fs.readFileSync('mel.bin').buffer.slice(0));
  const ref = new Float32Array(fs.readFileSync('ref.bin').buffer.slice(0));
  const out = await s.run({
    mel: new ort.Tensor('float32', mel, [1, 80, mel.length / 80]),
    riwaya: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]),
  });
  const lp = out.logprobs || out[Object.keys(out)[0]];
  // int8 rounding differs slightly between engines, so compare what matters:
  // the symbol chosen in each frame
  const T = lp.dims[1], V = lp.dims[2];
  let d = 0, same = 0;
  const am = (a, t) => { let bi = 0; for (let v = 1; v < V; v++) if (a[t * V + v] > a[t * V + bi]) bi = v; return bi; };
  for (let i = 0; i < ref.length; i++) d = Math.max(d, Math.abs(ref[i] - lp.data[i]));
  for (let t = 0; t < T; t++) if (am(ref, t) === am(lp.data, t)) same++;
  console.log('onnxruntime-web ran it; dims', lp.dims, 'max |diff| vs python', d, 'argmax agreement', same / T);
  if (same / T < 0.97) { console.error('mismatch'); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
