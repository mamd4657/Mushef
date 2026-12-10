"""Make HisnLabs Tajweed v2 (model-int8.onnx) runnable in onnxruntime-web.

The published int8 model was made with dynamic quantization using signed int8
weights. That turns the convolutions into ConvInteger nodes with int8 weights,
and onnxruntime has no kernel for that combination ("Could not find an
implementation for ConvInteger(10)"). This script replaces each ConvInteger
with an ordinary float Conv on the same numbers:

    ConvInteger(xq, wq, xzp, wzp)  ==  Conv(float(xq) - float(xzp), float(wq) - float(wzp))

The result is exact (integer arithmetic done in float32), and the rest of the
graph (scales, MatMulInteger, ...) is left untouched, so the file stays small.

usage: python convert_model.py model-int8.onnx out.onnx
"""
import sys
from collections import Counter

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

src, dst = sys.argv[1], sys.argv[2]
m = onnx.load(src)
g = m.graph
inits = {i.name: i for i in g.initializer}
print('ops before:', dict(Counter(n.op_type for n in g.node)))

new_nodes, new_inits, changed_outputs = [], [], set()
count = 0
for n in g.node:
    if n.op_type != 'ConvInteger':
        new_nodes.append(n)
        continue
    count += 1
    p = (n.name or n.output[0]).replace('/', '_') + '_f'
    x, w = n.input[0], n.input[1]
    xzp = n.input[2] if len(n.input) > 2 and n.input[2] else None
    wzp = n.input[3] if len(n.input) > 3 and n.input[3] else None

    # input activations: cast to float and remove their zero point
    xf = p + '_x'
    new_nodes.append(helper.make_node('Cast', [x], [xf], to=TensorProto.FLOAT, name=p + '_castx'))
    if xzp:
        zf = p + '_xzp'
        new_nodes.append(helper.make_node('Cast', [xzp], [zf], to=TensorProto.FLOAT, name=p + '_castzp'))
        xs = p + '_xs'
        new_nodes.append(helper.make_node('Sub', [xf, zf], [xs], name=p + '_subx'))
        xf = xs

    # weights: a constant, so done once here
    if w not in inits:
        sys.exit('ConvInteger weight %s is not an initializer' % w)
    wv = numpy_helper.to_array(inits[w]).astype(np.float32)
    if wzp:
        if wzp not in inits:
            sys.exit('ConvInteger weight zero point %s is not an initializer' % wzp)
        zv = numpy_helper.to_array(inits[wzp]).astype(np.float32)
        if zv.size > 1:  # per output channel
            zv = zv.reshape((-1,) + (1,) * (wv.ndim - 1))
        wv = wv - zv
    wname = p + '_w'
    new_inits.append(numpy_helper.from_array(wv, wname))

    conv = helper.make_node('Conv', [xf, wname], list(n.output), name=p + '_conv')
    conv.attribute.extend(n.attribute)
    new_nodes.append(conv)
    changed_outputs.update(n.output)

del g.node[:]
g.node.extend(new_nodes)
g.initializer.extend(new_inits)

# outputs that used to be int32 are now float: drop their old type records
keep = [v for v in g.value_info if v.name not in changed_outputs]
del g.value_info[:]
g.value_info.extend(keep)

# drop initializers nothing uses any more (the int8 conv weights)
used = {i for n in g.node for i in n.input} | {o.name for o in g.output}
keep = [i for i in g.initializer if i.name in used]
del g.initializer[:]
g.initializer.extend(keep)

print('ConvInteger replaced:', count)
print('ops after:', dict(Counter(n.op_type for n in g.node)))
onnx.checker.check_model(m)
onnx.save(m, dst)
