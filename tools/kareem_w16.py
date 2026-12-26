"""kareem.onnx with its big float32 weights stored as float16 (each behind a Cast back to float32).
Half the download; onnxruntime folds the Casts on loading, so it runs in float32 at full speed.
usage: python kareem_w16.py in.onnx out.onnx"""
import sys
import numpy as np, onnx
from onnx import TensorProto, helper, numpy_helper
m = onnx.load(sys.argv[1]); g = m.graph
keep, casts, n = [], [], 0
for t in g.initializer:
    a = numpy_helper.to_array(t) if t.data_type == TensorProto.FLOAT else None
    if a is None or a.size < 256 or np.abs(a).max() > 60000: keep.append(t); continue
    keep.append(numpy_helper.from_array(a.astype(np.float16), t.name + '_h'))
    casts.append(helper.make_node('Cast', [t.name + '_h'], [t.name], to=TensorProto.FLOAT)); n += 1
nodes = casts + list(g.node)
del g.initializer[:], g.node[:]
g.initializer.extend(keep); g.node.extend(nodes)
onnx.save(m, sys.argv[2]); print('halved', n, 'weights')
