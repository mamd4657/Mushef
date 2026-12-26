"""The halved model against the original: same durations and (noise off) nearly the same sound."""
import json, sys, time
import numpy as np, onnxruntime as ort
a, b = (ort.InferenceSession(p, providers=['CPUExecutionProvider']) for p in sys.argv[1:3])
for t in json.load(open(sys.argv[3], encoding='utf-8'))['tests']:
    f = {'input': np.array([t['ids']], np.int64), 'input_lengths': np.array([len(t['ids'])], np.int64), 'scales': np.array([0, 1, 0], np.float32)}
    names = [o.name for o in a.get_outputs()]
    x = dict(zip(names, a.run(None, f))); t0 = time.time(); y = dict(zip([o.name for o in b.get_outputs()], b.run(None, f)))
    u, v = x['output'].ravel(), y['output'].ravel(); k = min(len(u), len(v))
    snr = 10 * np.log10((u[:k] ** 2).sum() / (((u[:k] - v[:k]) ** 2).sum() + 1e-12))
    print(len(u), len(v), 'snr %.1f dB' % snr, '%.2fs for %.1fs' % (time.time() - t0, k / 22050))
    # a duration on the edge of rounding may move by a frame or two (256 samples each)
    assert abs(len(u) - len(v)) <= 768 and (len(u) != len(v) or snr > 25)
