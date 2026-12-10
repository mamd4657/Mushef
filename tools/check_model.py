"""Compare the converted int8 model with the full-precision model on the same
input, and save that input and the result for the onnxruntime-web check."""
import sys

import numpy as np
import onnxruntime as ort

conv_path, fp32_path = sys.argv[1], sys.argv[2]
rng = np.random.default_rng(0)
frames = 600
mel = (rng.standard_normal((1, 80, frames)) * 0.5 - 0.3).astype(np.float32)
feeds = {'mel': mel, 'riwaya': np.array([0], dtype=np.int64)}

a = ort.InferenceSession(conv_path, providers=['CPUExecutionProvider']).run(None, feeds)[0]
b = ort.InferenceSession(fp32_path, providers=['CPUExecutionProvider']).run(None, feeds)[0]
agree = float((a.argmax(-1) == b.argmax(-1)).mean())
print('output shape', a.shape, 'max |diff| vs fp32', float(np.abs(a - b).max()), 'argmax agreement', agree)
if agree < 0.9:
    sys.exit('converted model disagrees with fp32 too much')
mel.tofile('mel.bin')
a.astype(np.float32).tofile('ref.bin')
print('ok')
