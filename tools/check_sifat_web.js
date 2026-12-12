// Runs the model with the tafkhim head in onnxruntime-web (the engine and
// version the app uses) and checks both outputs come out with sane values.
const fs = require('fs');
const ort = require('onnxruntime-web');
(async () => {
  ort.env.wasm.numThreads = 1;
  const s = await ort.InferenceSession.create(new Uint8Array(fs.readFileSync(process.argv[2])), { executionProviders: ['wasm'] });
  console.log('outputs:', s.outputNames);
  const T = 400, mel = new Float32Array(80 * T);
  for (let i = 0; i < mel.length; i++) mel[i] = Math.sin(i * 0.37) * 0.5 - 0.3;
  const out = await s.run({ mel: new ort.Tensor('float32', mel, [1, 80, T]), riwaya: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]) });
  const lp = out.logprobs, tf = out.tafkheem;
  console.log('logprobs', lp.dims, 'tafkheem', tf.dims);
  let ok = tf.dims.length === 3 && tf.dims[1] === lp.dims[1] && tf.dims[2] === 4;
  for (let t = 0; t < tf.dims[1] && ok; t++) {
    let sum = 0; for (let v = 0; v < 4; v++) sum += Math.exp(tf.data[t * 4 + v]);
    if (Math.abs(sum - 1) > 1e-3) ok = false;
  }
  if (!ok) { console.error('tafkheem output malformed'); process.exit(1); }
  console.log('onnxruntime-web ok');
})().catch((e) => { console.error(e); process.exit(1); });
