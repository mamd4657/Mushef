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
  let d = 0;
  for (let i = 0; i < ref.length; i++) d = Math.max(d, Math.abs(ref[i] - lp.data[i]));
  console.log('onnxruntime-web ran it; dims', lp.dims, 'max |diff| vs python', d);
  if (!(d < 1e-2)) { console.error('mismatch'); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
