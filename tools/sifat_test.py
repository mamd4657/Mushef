"""Try the tafkhim / tarqiq head on al-Husary's recitation of the trainer's
surahs (correct reading, so every judged ر / ل / ا should agree with the
expected one), the same way the app does it, and write a report.

usage: python sifat_test.py model.onnx tajweed-data.json audio_dir report.txt
(audio_dir holds SSSAAA.wav, 16 kHz mono)
"""
import json
import sys
import wave

import numpy as np
import onnxruntime as ort

model, data_path, audio_dir, report = sys.argv[1:5]
PHONEMES = ['ء', 'ب', 'ت', 'ث', 'ج', 'ح', 'خ', 'د', 'ذ', 'ر', 'ز', 'س', 'ش', 'ص', 'ض', 'ط', 'ظ', 'ع', 'غ', 'ف', 'ق', 'ك',
            'ل', 'م', 'ن', 'ه', 'و', 'ي', 'ا', 'ۦ', 'ۥ', 'َ', 'ُ', 'ِ', '۪', 'ـ', 'ٲ', 'ڇ', 'ں', '۾', 'ۜ', 'ؙ']
LEAD = int(16000 * 0.4)


def mel_filters(sr=16000, n_fft=400, n_mels=80):
    weights = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    fftfreqs = np.fft.rfftfreq(n=n_fft, d=1.0 / sr)
    mels = np.linspace(0.0, 45.245640471924965, n_mels + 2)
    f_sp = 200.0 / 3
    freqs = f_sp * mels
    min_log_hz = 1000.0
    min_log_mel = min_log_hz / f_sp
    logstep = np.log(6.4) / 27.0
    t = mels >= min_log_mel
    freqs[t] = min_log_hz * np.exp(logstep * (mels[t] - min_log_mel))
    fdiff = np.diff(freqs)
    ramps = np.subtract.outer(freqs, fftfreqs)
    for i in range(n_mels):
        weights[i] = np.maximum(0, np.minimum(-ramps[i] / fdiff[i], ramps[i + 2] / fdiff[i + 1]))
    weights *= (2.0 / (freqs[2:n_mels + 2] - freqs[:n_mels]))[:, None]
    return weights


FB = mel_filters()


def log_mel(x):
    win = np.hanning(401)[:-1].astype(np.float32)
    x = np.pad(x, (200, 200), mode='reflect')
    n = 1 + (len(x) - 400) // 160
    idx = np.arange(400)[None, :] + 160 * np.arange(n)[:, None]
    spec = np.abs(np.fft.rfft(x[idx] * win, axis=1)).T ** 2
    spec = spec[:, :-1]
    ls = np.log10(np.clip(FB @ spec, 1e-10, None))
    ls = np.maximum(ls, ls.max() - 8.0)
    return ((ls + 4.0) / 4.0).astype(np.float32)


def opcodes(a, b):
    # Levenshtein alignment (same costs as the app's engine), as (tag, i1, i2, j1, j2)
    n, m = len(a), len(b)
    d = np.zeros((n + 1, m + 1), dtype=np.int32)
    d[:, 0] = np.arange(n + 1)
    d[0, :] = np.arange(m + 1)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i, j] = min(d[i - 1, j] + 1, d[i, j - 1] + 1, d[i - 1, j - 1] + (a[i - 1] != b[j - 1]))
    i, j, ops = n, m, []
    while i or j:
        if i and j and d[i, j] == d[i - 1, j - 1] + (a[i - 1] != b[j - 1]):
            ops.append(('equal' if a[i - 1] == b[j - 1] else 'replace', i - 1, i, j - 1, j)); i -= 1; j -= 1
        elif i and d[i, j] == d[i - 1, j] + 1:
            ops.append(('delete', i - 1, i, j, j)); i -= 1
        else:
            ops.append(('insert', i, i, j - 1, j)); j -= 1
    return ops[::-1]


def boundaries(ref, heard):
    b = [0] * (len(ref) + 1)
    for tag, i1, i2, j1, j2 in opcodes(ref, heard):
        for k in range(i1, i2 + 1):
            b[k] = j1 + (round((k - i1) * (j2 - j1) / (i2 - i1)) if i2 > i1 else 0)
    b[len(ref)] = len(heard)
    return b


def judge(tf, frames, hs, he):
    """tf: [T, 4] log probs; frames: frame of each heard symbol; heard symbols hs..he-1 make the group.
    Returns (heard tafkhim 1/0, confidence, non-blank mass) at the frame where the head speaks most."""
    if he <= hs:
        return None
    a = frames[hs]
    z = frames[he] if he < len(frames) else frames[he - 1] + 4
    z = max(z, a + 1)
    p = np.exp(tf[a:z])
    t = int(np.argmax(1 - p[:, 0]))
    nb = float(1 - p[t, 0])
    pm, pr = float(p[t, 1] + p[t, 3]), float(p[t, 2])
    s = pm + pr
    if s <= 0:
        return None
    # the window's average too, for comparison
    avg_m = float((p[:, 1] + p[:, 3]).sum() / max(1e-9, (1 - p[:, 0]).sum()))
    return (1 if pm > pr else 0), max(pm, pr) / s, nb, avg_m


sess = ort.InferenceSession(model, providers=['CPUExecutionProvider'])
data = json.load(open(data_path))
lines, tot, agree, conf_bad = [], 0, 0, 0
hist = {0.6: [0, 0], 0.7: [0, 0], 0.8: [0, 0], 0.9: [0, 0]}
for su, ayat in data.items():
    for ay in ayat:
        fn = '%s/%03d%03d.wav' % (audio_dir, int(su), ay['a'])
        try:
            with wave.open(fn) as f:
                x = np.frombuffer(f.readframes(f.getnframes()), '<i2').astype(np.float32) / 32768
        except Exception as e:
            lines.append('%s:%s no audio (%s)' % (su, ay['a'], e)); continue
        x = np.concatenate([np.zeros(LEAD, np.float32), x, np.zeros(LEAD, np.float32)])
        mel = log_mel(x)
        mel = mel[:, :min(3000, mel.shape[1] // 2 * 2)]
        lp, tf = sess.run(['logprobs', 'tafkheem'], {'mel': mel[None], 'riwaya': np.array([0], np.int64)})
        lp, tf = lp[0], tf[0]
        ids = lp.argmax(-1)
        heard, frames, prev = '', [], 0
        for t, i in enumerate(ids):
            if i != prev and i != 0:
                heard += PHONEMES[i - 1]; frames.append(t)
            prev = i
        r = ay['r']['0-%d' % len(ay['w'])]
        ref = r['ph']
        b = boundaries(ref, heard)
        lines.append('%s:%s  %s' % (su, ay['a'], ' '.join(ay['w'])))
        lines.append('  ref:   ' + ref)
        lines.append('  heard: ' + heard + ('   (same)' if heard == ref else ''))
        for s0, e0, want in r['sf']:
            res = judge(tf, frames, b[s0], b[e0])
            grp = ref[s0:e0]
            if res is None:
                lines.append('    %-8s want %s  -> not heard' % (grp, 'تفخيم' if want else 'ترقيق')); continue
            got, conf, nb, avg_m = res
            tot += 1; agree += (got == want)
            for th in hist:
                if conf >= th:
                    hist[th][0] += 1; hist[th][1] += (got != want)
            lines.append('    %-8s want %s  heard %s  conf %.2f  nonblank %.2f  avg-heavy %.2f  %s' % (
                grp, 'تفخيم' if want else 'ترقيق', 'تفخيم' if got else 'ترقيق', conf, nb, avg_m,
                'ok' if got == want else 'WRONG'))
summary = ['groups judged %d, agreeing with the expected %d' % (tot, agree)]
for th, (n, bad) in hist.items():
    summary.append('  confidence >= %.1f: %d judged, %d would be false remarks' % (th, n, bad))
open(report, 'w').write('\n'.join(summary + [''] + lines) + '\n')
print('\n'.join(summary))
