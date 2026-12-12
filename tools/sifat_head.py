"""Give the web model a second output: the tafkhim / tarqiq head.

HisnLabs Tajweed v2 has 11 CTC heads on one encoder (phonemes + 10 sifat),
but its ONNX files only carry the phoneme head. The other heads are in
model.safetensors. Each head is one Linear layer on the encoder's last hidden
state, so this script finds that hidden state in the web model (the input of
the phoneme head) and adds the tafkheem_or_taqeeq head next to it:

    tafkheem = log_softmax(hidden @ W.T + b)      [1, T, 4]  (0 = blank,
               then mofakham, moraqaq, low_mofakham)

It checks that the tensor it found really is the hidden state, by rebuilding
the phoneme head from the safetensors weights on it and comparing with the
model's own output.

usage: python sifat_head.py web.onnx model.safetensors out.onnx
"""
import sys

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper
from safetensors.numpy import load_file

src, st_path, dst = sys.argv[1], sys.argv[2], sys.argv[3]
W = load_file(st_path)
print('safetensors keys (heads):', sorted(k for k in W if 'head' in k))


def pick(suffix):
    ks = [k for k in W if k.endswith(suffix)]
    if len(ks) != 1:
        sys.exit('expected one key ending in %s, got %s' % (suffix, ks))
    return W[ks[0]].astype(np.float32)


tw, tb = pick('heads.tafkheem_or_taqeeq.weight'), pick('heads.tafkheem_or_taqeeq.bias')
pw, pb = pick('heads.phonemes.weight'), pick('heads.phonemes.bias')
print('tafkheem head', tw.shape, 'phoneme head', pw.shape)

m = onnx.load(src)
g = m.graph
inits = {i.name for i in g.initializer}
prod = {o: n for n in g.node for o in n.output}
out_name = g.output[0].name
print('model outputs:', [o.name for o in g.output])

# walk back from the output to the head's matrix product
hidden, n, seen = None, prod.get(out_name), 0
while n is not None and seen < 20:
    seen += 1
    if n.op_type in ('MatMul', 'MatMulInteger', 'Gemm'):
        x = n.input[0]
        if n.op_type == 'MatMulInteger':
            q = prod.get(x)
            if q is None or q.op_type != 'DynamicQuantizeLinear':
                sys.exit('unexpected input to MatMulInteger: %s' % (q and q.op_type))
            x = q.input[0]
        hidden = x
        break
    nxt = [i for i in n.input if i and i not in inits and i in prod]
    n = prod[nxt[0]] if nxt else None
if not hidden:
    sys.exit('hidden state not found')
print('hidden state tensor:', hidden)

wt = numpy_helper.from_array(tw.T.copy(), 'tafkheem_head_w')
bt = numpy_helper.from_array(tb, 'tafkheem_head_b')
g.initializer.extend([wt, bt])
g.node.extend([
    helper.make_node('MatMul', [hidden, 'tafkheem_head_w'], ['tafkheem_mm'], name='tafkheem_mm'),
    helper.make_node('Add', ['tafkheem_mm', 'tafkheem_head_b'], ['tafkheem_logits'], name='tafkheem_add'),
    helper.make_node('LogSoftmax', ['tafkheem_logits'], ['tafkheem'], axis=-1, name='tafkheem_lsm'),
])
g.output.append(helper.make_tensor_value_info('tafkheem', TensorProto.FLOAT, ['batch', 'frames', 4]))

# check: the phoneme head rebuilt on the hidden state matches the model's output
chk = onnx.ModelProto()
chk.CopyFrom(m)
chk.graph.output.append(helper.make_tensor_value_info(hidden, TensorProto.FLOAT, None))
s = ort.InferenceSession(chk.SerializeToString(), providers=['CPUExecutionProvider'])
rng = np.random.default_rng(0)
mel = (rng.standard_normal((1, 80, 600)) * 0.5 - 0.3).astype(np.float32)
lp, tf, h = s.run([out_name, 'tafkheem', hidden], {'mel': mel, 'riwaya': np.array([0], np.int64)})
mine = h @ pw.T + pb
agree = float((mine.argmax(-1) == lp.argmax(-1)).mean())
print('hidden', h.shape, 'tafkheem', tf.shape, 'phoneme head rebuilt: argmax agreement', agree)
if agree < 0.9:
    sys.exit('the tensor found is not the hidden state the heads read')

onnx.checker.check_model(m)
onnx.save(m, dst)
print('saved', dst)
