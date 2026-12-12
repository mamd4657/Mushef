// Tajweed checking engine for the mushaf's recitation trainer (التصحيح).
// A JavaScript port of the rule engine ("imam") of HisnLabs Tajweed v2
// (https://github.com/HisnLabs/tajweed, Apache-2.0) and of the pure-Python
// Levenshtein port bundled with quran-muaalem (rapidfuzz-compatible opcodes).
// Hafs only. The expected phonetic scripts come precomputed (tajweed-data.json,
// made with quran-transcript, MIT) for every run of words of each ayah, so a
// stop in the middle of an ayah (waqf) is judged against its own pausal form.
(function (root) {
  'use strict';

  // ---------------- Levenshtein (distance + rapidfuzz-style opcodes) ----------------
  function distance(a, b) {
    if (a.length < b.length) { const t = a; a = b; b = t; }
    if (!b.length) return a.length;
    let prev = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++) prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      const ca = a[i - 1];
      for (let j = 1; j <= b.length; j++) {
        cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca !== b[j - 1] ? 1 : 0)));
      }
      prev = cur;
    }
    return prev[b.length];
  }
  function hyrroe(s1, s2) {
    const n = s1.length;
    if (n === 0) return [s2.length, [], []];
    const maskAll = (1n << BigInt(n)) - 1n;
    let VP = maskAll, VN = 0n;
    const mask = 1n << BigInt(n - 1);
    let dist = n;
    const pm = new Map();
    for (let i = 0; i < n; i++) pm.set(s1[i], (pm.get(s1[i]) || 0n) | (1n << BigInt(i)));
    const VPr = [], VNr = [];
    for (const ch of s2) {
      const X = pm.get(ch) || 0n;
      const D0 = ((((X & VP) + VP) ^ VP) | X | VN);
      let HP = (VN | (~(D0 | VP) & maskAll)) & maskAll;
      let HN = D0 & VP;
      if (HP & mask) dist += 1;
      if (HN & mask) dist -= 1;
      HP = ((HP << 1n) | 1n) & maskAll;
      HN = (HN << 1n) & maskAll;
      VP = (HN | (~(D0 | HP) & maskAll)) & maskAll;
      VN = HP & D0;
      VPr.push(VP); VNr.push(VN);
    }
    return [dist, VPr, VNr];
  }
  function alignEditops(s1, s2) {
    const [dist, VP, VN] = hyrroe(s1, s2);
    const ops = new Array(dist);
    let col = s1.length, row = s2.length, d = dist;
    while (row && col) {
      if ((VP[row - 1] >> BigInt(col - 1)) & 1n) {
        d--; col--; ops[d] = ['delete', col, row];
      } else {
        row--;
        if (row && ((VN[row - 1] >> BigInt(col - 1)) & 1n)) {
          d--; ops[d] = ['insert', col, row];
        } else {
          col--;
          if (s1[col] !== s2[row]) { d--; ops[d] = ['replace', col, row]; }
        }
      }
    }
    while (col) { d--; col--; ops[d] = ['delete', col, row]; }
    while (row) { d--; row--; ops[d] = ['insert', col, row]; }
    return ops;
  }
  function editops(s1, s2) {
    const n = s1.length, m = s2.length;
    let plen = 0;
    while (plen < Math.min(n, m) && s1[plen] === s2[plen]) plen++;
    let slen = 0;
    while (slen < Math.min(n - plen, m - plen) && s1[n - 1 - slen] === s2[m - 1 - slen]) slen++;
    const a = s1.slice(plen, n - slen), b = s2.slice(plen, m - slen);
    if (!a.length || !b.length) {
      if (!a.length) { const o = []; for (let j = 0; j < b.length; j++) o.push(['insert', plen, plen + j]); return o; }
      const o = []; for (let i = 0; i < a.length; i++) o.push(['delete', plen + i, plen]); return o;
    }
    return alignEditops(a, b).map(([t, sp, dp]) => [t, sp + plen, dp + plen]);
  }
  function opcodes(a, b) {
    const ops = editops(a, b);
    const n = a.length, m = b.length, out = [];
    let ps = 0, pd = 0, i = 0;
    while (i < ops.length) {
      const [tag, src, dst] = ops[i];
      if (src > ps || dst > pd) out.push(['equal', ps, src, pd, dst]);
      let j = i + 1;
      while (j < ops.length && ops[j][0] === tag) {
        const ss = tag !== 'insert' ? 1 : 0, sd = tag !== 'delete' ? 1 : 0, k = j - i;
        if (ops[j][1] === src + ss * k && ops[j][2] === dst + sd * k) j++; else break;
      }
      const cnt = j - i;
      const es = (tag === 'replace' || tag === 'delete') ? src + cnt : src;
      const ed = (tag === 'replace' || tag === 'insert') ? dst + cnt : dst;
      out.push([tag, src, es, dst, ed]);
      ps = es; pd = ed; i = j;
    }
    if (ps < n || pd < m) out.push(['equal', ps, n, pd, m]);
    return out;
  }

  // ---------------- the rule engine ----------------
  const LONG = new Set(['ا', 'ۥ', 'ۦ']);
  const ONSET = 3;
  const HARAKAT = new Set(['َ', 'ُ', 'ِ']);
  const NASAL = new Set(['ن', 'م']);
  const MADD = {
    NormalMaddRule: 'المد الطبيعي', MonfaselMaddRule: 'المد المنفصل', MottaselMaddRule: 'المد المتصل',
    MottaselMaddPauseRule: 'المد المتصل وقفا', LazemMaddRule: 'المد اللازم', AaredMaddRule: 'المد العارض للسكون',
    LeenMaddRule: 'مد اللين', BadalMadd: 'مد البدل', LeenHamzaMadd: 'مد اللين المهموز',
  };
  const TIME_SIX = 8.3, TIME_FIVE = 7.0;
  const WORDS_AR = { 2: 'حركتان', 3: 'ثلاث حركات', 4: 'أربع حركات', 5: 'خمس حركات', 6: 'ست حركات' };
  const counts = (n) => (n ? (WORDS_AR[n] || n + ' حركات') : 'بلا مد');
  const VOWEL_NAME = { 'َ': 'فتحة', 'ُ': 'ضمة', 'ِ': 'كسرة' };

  // a precomputed reference for words [a, b) of an ayah
  function refOf(ayah, a, b) {
    const r = ayah.r[a + '-' + b];
    return {
      words: ayah.w.slice(a, b), phonemes: r.ph, spans: r.sp.map((x) => x.slice()),
      units: r.u.map((u) => ({ s: u[0], e: u[1], kind: u[2], word: u[3], golden: u[4], allowed: u[5].slice(), rule: u[6], char: u[7] })),
      sf: (r.sf || []).map((x) => x.slice()),
    };
  }
  function join(parts) {
    let words = [], ph = '', spans = [], units = [], index = [], sf = [];
    for (const [r, a] of parts) {
      const o = ph.length, w0 = words.length;
      words = words.concat(r.words);
      r.words.forEach((_, k) => index.push(a + k));
      r.spans.forEach(([x, y]) => spans.push([x + o, y + o]));
      r.units.forEach((u) => units.push(Object.assign({}, u, { s: u.s + o, e: u.e + o, word: u.word + w0 })));
      (r.sf || []).forEach(([x, y, t]) => sf.push([x + o, y + o, t]));
      ph += r.phonemes;
    }
    const ends = []; let k = 0;
    for (const [r] of parts) { k += r.words.length; ends.push(k - 1); }
    return { words, phonemes: ph, spans, units, index, sf, stops: ends.slice(0, -1).map((e) => index[e]),
      restarts: parts.map((p) => p[1]), ends, riwaya: 'hafs' };
  }
  function lexLess(x, y) {
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      if (x[i][0] !== y[i][0]) return x[i][0] < y[i][0];
      if (x[i][1] !== y[i][1]) return x[i][1] < y[i][1];
    }
    return x.length < y.length;
  }
  // the passage as actually delivered: where the reciter stopped and restarted
  // times (optional, one per heard symbol plus the end, in seconds) lets a
  // stop that saves only one or two edits still count, when the reader really
  // paused there: «بِسمْ | ءَللَاه…» differs from the joined reading by just
  // a vowel and a hamza, under the usual margin of three. Without times the
  // result is exactly the reference rule engine's.
  function recited(ayah, heard, back = 4, margin = 3, times = null, pause = 0.3) {
    heard = heard.replace(/ /g, '');
    const nW = ayah.w.length;
    const cache = {};
    const ref = (a, b) => cache[a + '-' + b] || (cache[a + '-' + b] = refOf(ayah, a, b));
    const cost = (phr) => distance(phr.map(([a, b]) => ref(a, b).phonemes).join(''), heard);
    let phr = [[0, nW]];
    let best = cost(phr);
    if (times) {
      // the reader may have read only a part of the ayah (its start, its
      // middle or its end): then only what was read is judged
      let ab = null, cb = best;
      for (let a = 0; a < nW; a++) {
        for (let k = a + 1; k <= nW; k++) {
          if (a === 0 && k === nW) continue;
          const c = cost([[a, k]]);
          if (c < cb) { cb = c; ab = [a, k]; }
        }
      }
      if (ab && cb <= best - margin) { phr = [ab]; best = cb; }
    }
    for (;;) {
      const cands = [];
      const at = [];   // index of the new segment in each candidate
      phr.forEach(([a, b], i) => {
        for (let k = a + 1; k < b; k++) {
          for (let j = Math.max(a + 1, k - back); j <= k; j++) {
            cands.push(phr.slice(0, i).concat([[a, k], [j, b]], phr.slice(i + 1)));
            at.push(i + 1);
          }
        }
      });
      if (!cands.length) break;
      // min over (cost, candidate) as Python compares tuples
      let bc = null, bx = null;
      for (const x of cands) {
        const c = cost(x);
        if (bc === null || c < bc || (c === bc && lexLess(x, bx))) { bc = c; bx = x; }
      }
      if (bc > best - margin) {
        if (!times || times.length !== heard.length + 1) break;
        // a two-edit stop, accepted only where the recording has a pause
        // madd lengths are left out here: at a stop the madd may be 2, 4 or 6
        const sq = (t) => t.replace(/([اۥۦ])\1+/g, '$1');
        const hq = sq(heard);
        const costQ = (x) => distance(sq(x.map(([a, b]) => ref(a, b).phonemes).join('')), hq);
        const bestQ = costQ(phr);
        let pc = null, px = null;
        cands.forEach((x, n) => {
          const c = costQ(x);
          if (c > bestQ - 1 || (pc !== null && !(c < pc || (c === pc && lexLess(x, px))))) return;
          const pre = x.slice(0, at[n]).map(([a, b]) => ref(a, b).phonemes).join('');
          const full = pre + x.slice(at[n]).map(([a, b]) => ref(a, b).phonemes).join('');
          const h = boundaries(full, heard)[pre.length];
          for (let q = Math.max(1, h - 2); q <= Math.min(heard.length, h + 1); q++) {
            if (times[q] - times[q - 1] >= pause) { pc = c; px = x; break; }
          }
        });
        if (px === null) break;
        bc = cost(px); bx = px;
      }
      best = bc; phr = bx;
    }
    return join(phr.map(([a, b]) => [ref(a, b), a]));
  }
  function boundaries(ref, heard) {
    const b = new Array(ref.length + 1).fill(0);
    for (const [, i1, i2, j1, j2] of opcodes(ref, heard)) {
      for (let k = i1; k <= i2; k++) {
        b[k] = j1 + (i2 > i1 ? pyRound((k - i1) * (j2 - j1) / (i2 - i1)) : 0);
      }
    }
    b[ref.length] = heard.length;
    return b;
  }
  // Python's round(): halves to even
  function pyRound(x) {
    const f = Math.floor(x), d = x - f;
    if (Math.abs(d - 0.5) < 1e-12) return f % 2 === 0 ? f : f + 1;
    return Math.round(x);
  }
  function run(heard, a, b, c) {
    let k = null;
    for (let x = a; x < b; x++) if (heard[x] === c) { k = x; break; }
    if (k === null) return [0, a, a];
    let s = k, e = k;
    while (s > 0 && heard[s - 1] === c) s--;
    while (e < heard.length && heard[e] === c) e++;
    return [e - s, s, e];
  }
  function dur(heard, times, s, e) {
    const a = (s && HARAKAT.has(heard[s - 1])) ? times[s - 1] : times[s];
    return Math.max(0, times[Math.min(e, times.length - 1)] - a);
  }
  function tempoOf(ref, heard, b, times, tempo) {
    if (!times || times.length !== heard.length + 1) return null;
    const ends = new Set(ref.ends && ref.ends.length ? ref.ends : [ref.words.length - 1]);
    let nat = [];
    for (const u of ref.units) {
      if (u.kind === 'madd' && u.rule === 'NormalMaddRule' && !ends.has(u.word)) {
        const [n, s, e] = run(heard, Math.max(0, b[u.s] - 1), Math.min(heard.length, b[u.e] + 1), u.char);
        if (n >= 1 && n <= 3) nat.push(dur(heard, times, s, e));
      }
    }
    nat = nat.filter((d) => d > 0.08 && d < 2.0);
    if (tempo) { tempo.push(...nat); tempo.splice(0, Math.max(0, tempo.length - 40)); }
    const src = nat.length >= 2 ? nat : (tempo && tempo.length >= 3 ? tempo : []);
    if (!src.length) return null;
    const srt = src.slice().sort((x, y) => x - y);
    return srt[Math.floor(srt.length / 2)] / 2;
  }
  function stripLen(s) {
    const out = [];
    for (const c of s) { if (out.length && out[out.length - 1] === c) continue; out.push(c); }
    return out.filter((c) => !LONG.has(c) && !'ںڇ۾'.includes(c)).join('');
  }
  const subset = (str, set) => { for (const c of str) if (!set.has(c)) return false; return true; };
  const MSG = {
    madd_short: (k) => `${k.name}: ${k.heard} بدل ${k.want}`,
    madd_long: (k) => `${k.name}: ${k.heard} بدل ${k.want}`,
    madd_missing: (k) => `${k.name}: المد محذوف`,
    madd_added: () => 'مد زائد في غير موضعه',
    madd_uneven: (k) => `${k.name}: سوِّ بين المدود (${k.lens})`,
    ghunnah_short: () => 'الغنة ناقصة: أطِل الغنة حركتين',
    ikhfa_izhar: () => 'إخفاء: أظهرتَ النون، والصواب إخفاؤها مع الغنة',
    ikhfa_short: () => 'إخفاء: الغنة قصيرة',
    iqlab_missed: () => 'إقلاب: تُقلب النون ميمًا مخفاة مع الغنة',
    idgham_missed: (k) => `إدغام: أظهرتَ النون، والصواب إدغامها في ${k.letter}`,
    idgham_ghunnah_short: () => 'إدغام بغنة: الغنة ناقصة',
    shadda_missing: (k) => `الشدة على ${k.letter} غير ظاهرة`,
    qalqalah_missing: (k) => `القلقلة غير ظاهرة على ${k.letter}`,
    letter: (k) => `نطقتَ ${k.heard} بدل ${k.want}`,
    vowel: (k) => `الحركة: ${k.heard} بدل ${k.want}`,
    qalqala_missing: (k) => `لم تُقلقل «${k.letter}» عند الوقف، فخرجت كأنها «${k.heard}»`,
    stop_vowel: () => 'وقفتَ على هذه الكلمة بحركة، والصواب الوقف بالسكون',
    vowel_added: (k) => `حرّكتَ الساكن: قرأتَ «${k.letter}» ب${k.heard}، والصواب أنها ساكنة`,
    dropped: (k) => `سقط حرف: ${k.want}`,
    added: (k) => `زيادة: ${k.heard}`,
    word_missing: () => 'لم تُقرأ هذه الكلمة',
  };

  function listen(ref, heard, opts = {}) {
    const heardProbs = opts.heardProbs || null, minProb = opts.minProb != null ? opts.minProb : 0.7;
    const minProbJali = opts.minProbJali != null ? opts.minProbJali : null;
    const heardTimes = opts.heardTimes || null, tempo = opts.tempo || null;
    // strict (the app's choice): the recording starts with silence, so the
    // first sounds are judged too (only the very first letter is spared, for a
    // clipped start), and a vowel put on a sakin letter is reported. Without
    // it the result is exactly the reference rule engine's.
    const strict = !!opts.strict;
    const QALQ = new Set(['ق', 'ط', 'ب', 'ج', 'د']);
    const HAMS_OF = { 'د': 'ت', 'ق': 'ك', 'ط': 'ت', 'ب': 'پ', 'ج': 'ش' };
    heard = heard.replace(/ /g, '');
    const b = boundaries(ref.phonemes, heard);
    const notes = ref.words.map(() => []);
    const covered = new Array(ref.phonemes.length).fill(false);
    let pos = null, span = [0, 0];
    const unsure = (hs, he, thr) => {
      if (!heardProbs || !heardProbs.length) return false;
      const seg = heardProbs.slice(Math.max(0, hs - 1), Math.min(heardProbs.length, he + 1));
      return seg.length > 0 && Math.min(...seg) < (thr != null ? thr : minProb);
    };
    const jaliThr = minProbJali != null ? minProbJali : minProb;
    const add = (w, rule, sev, exp, got, kind, k = {}) => {
      if (unsure(span[0], span[1])) return;
      notes[w].push({ rule, severity: sev, expected: exp, heard: got, pos, msg: MSG[kind](k) });
    };
    const count = (s, ch) => { let n = 0; for (const c of s) if (c === ch) n++; return n; };
    const moreNun = (u, hs, he) => count(heard.slice(Math.max(0, hs - 2), he), 'ن') > count(ref.phonemes.slice(Math.max(0, u.s - 2), u.e), 'ن');

    const maddSeen = {}, maddOrder = [];
    const maddHeard = ref.words.map(() => []);
    const unit = tempoOf(ref, heard, b, heardTimes, tempo);
    for (const u of ref.units) {
      for (let x = u.s; x < u.e; x++) covered[x] = true;
      const hs = b[u.s], he = b[u.e];
      pos = u.s; span = [hs, he];
      if (u.kind === 'madd') {
        let [n, rs, re] = run(heard, Math.max(0, hs - 1), Math.min(heard.length, he + 1), u.char);
        if (u.rule.startsWith('Leen') && n > 0) n += 1;
        const sym = n;
        let allowed = u.allowed;
        let shown = n ? (n <= 3 ? 2 : n <= 5 ? 4 : 6) : 0;
        if (unit && (n === 4 || n === 5)) {
          const tc = dur(heard, heardTimes, rs, re) / unit;
          n = tc >= TIME_SIX ? 6 : tc >= TIME_FIVE ? 5 : 4;
          shown = tc >= TIME_SIX ? 6 : 4;
        }
        const name = MADD[u.rule];
        let near = allowed[0];
        for (const a of allowed) if (Math.abs(a - n) < Math.abs(near - n)) near = a;
        if (!maddSeen[u.rule]) { maddSeen[u.rule] = []; maddOrder.push(u.rule); }
        maddSeen[u.rule].push([u.word, sym]);
        if (shown && u.rule !== 'NormalMaddRule') maddHeard[u.word].push({ rule: u.rule, heard: shown, name });
        if (n === 0 && !u.rule.startsWith('Leen')) {
          add(u.word, u.rule, 'jali', u.golden, 0, 'madd_missing', { name });
        } else if (Math.abs(n - near) > 1 && !unsure(hs, he)) {
          const longer = n > near;
          const want = u.allowed.includes(u.golden) ? u.golden : near;
          notes[u.word].push({ rule: u.rule, severity: 'khafi', expected: allowed.slice().sort((x, y) => x - y), heard: n, pos: u.s,
            msg: MSG[longer ? 'madd_long' : 'madd_short']({ name, heard: counts(n), want: counts(want) }) });
        }
      } else if (u.kind === 'qalqalah') {
        if (!heard.slice(Math.max(0, hs - 1), he + 1).includes('ڇ')) {
          const letter = u.s ? ref.phonemes[u.s - 1] : '';
          add(u.word, 'qalqalah', 'khafi', 'ڇ', '', 'qalqalah_missing', { letter });
        }
      } else if (u.kind === 'ikhfa') {
        const [n] = run(heard, hs, Math.max(he, hs + 1), 'ں');
        if (n === 0 && heard.slice(hs, he + 1).includes('ن')) add(u.word, 'ikhfa', 'khafi', u.golden, 0, 'ikhfa_izhar');
        else if (n && n < u.golden - 1) add(u.word, 'ikhfa', 'khafi', u.golden, n, 'ikhfa_short');
      } else if (u.kind === 'iqlab') {
        if (!heard.slice(Math.max(0, hs - 1), he + 1).includes('۾')) add(u.word, 'iqlab', 'khafi', u.golden, 0, 'iqlab_missed');
      } else if (u.kind === 'ghunnah' || u.kind === 'idgham_ghunnah') {
        const [n] = run(heard, Math.max(0, hs - 1), Math.min(heard.length, he + 1), u.char);
        if (u.kind === 'idgham_ghunnah' && u.char !== 'ن' && moreNun(u, hs, he)) {
          add(u.word, 'idgham', 'khafi', u.golden, n, 'idgham_missed', { letter: u.char });
        } else if (n < u.golden) {
          add(u.word, u.kind, 'khafi', u.golden, n, u.kind === 'ghunnah' ? 'ghunnah_short' : 'idgham_ghunnah_short');
        }
      } else if (u.kind === 'shadda' || u.kind === 'idgham') {
        const [n] = run(heard, Math.max(0, hs - 1), Math.min(heard.length, he + 1), u.char);
        if (u.kind === 'idgham' && moreNun(u, hs, he)) add(u.word, 'idgham', 'khafi', 2, n, 'idgham_missed', { letter: u.char });
        else if (n === 1) add(u.word, 'shadda', 'jali', 2, 1, 'shadda_missing', { letter: u.char });
      }
    }

    const okSet = new Set([...LONG, 'ڇ', 'ں', '۾', 'ن', 'م']);
    for (const [tag, i1, i2, j1, j2] of opcodes(ref.phonemes, heard)) {
      if (tag === 'equal') continue;
      const exp = ref.phonemes.slice(i1, i2), got = heard.slice(j1, j2);
      if (i2 > i1 && covered.slice(i1, i2).every(Boolean)) {
        const allow = new Set([...exp, ...okSet]);
        if (!got || subset(got, allow)) continue;
      }
      if (tag === 'insert' && ref.units.some((u) => u.kind === 'madd' && u.s <= i1 && i1 <= u.e && subset(got, new Set([u.char])))) continue;
      let w = ref.words.length - 1;
      for (let k = 0; k < ref.spans.length; k++) { const [a, z] = ref.spans[k]; if (a <= i1 && i1 < z) { w = k; break; } }
      pos = i1; span = [j1, j2];
      if (strict ? (i1 < 1 && (tag === 'delete' || (tag === 'replace' && !HARAKAT.has(exp)))) : i1 < ONSET) continue;
      const eCore = stripLen(exp), gCore = stripLen(got);
      if (eCore === gCore) continue;
      if (unsure(j1, j2, jaliThr)) continue;
      if (strict && tag === 'insert' && got.length === 1 && HARAKAT.has(got) && i1 > 0 &&
          (ref.ends || []).some((e) => ref.spans[e] && ref.spans[e][1] === i1) && !LONG.has(ref.phonemes[i1 - 1])) {
        const we = ref.spans.findIndex((sp) => sp[1] === i1);
        notes[we >= 0 ? we : w].push({ rule: 'stop_vowel', severity: 'jali', expected: '', heard: got, pos: i1, msg: MSG.stop_vowel() });
        continue;
      }
      if (strict && tag === 'insert' && got.length === 1 && HARAKAT.has(got) && i1 > 0 && i1 < ref.phonemes.length) {
        const before = ref.phonemes[i1 - 1], after = ref.phonemes[i1];
        const cons = (c) => c && !HARAKAT.has(c) && !LONG.has(c) && !okSet.has(c) && c !== 'ء' ? true : /[بتثجحخدذرزسشصضطظعغفقكلهوي]/.test(c || '');
        // a vowel between two letters where the text has the first one sakin;
        // a qalqalah letter's echo and the letter before a stop are left alone
        if (cons(before) && !HARAKAT.has(after) && !LONG.has(after) && after !== 'ڇ' && !QALQ.has(before) &&
            !(ref.ends || []).some((e) => ref.spans[e] && ref.spans[e][1] === i1)) {
          notes[w].push({ rule: 'vowel_added', severity: 'jali', expected: '', heard: got, pos: i1,
            msg: MSG.vowel_added({ letter: before, heard: VOWEL_NAME[got] }) });
          continue;
        }
      }
      if (tag === 'replace' && eCore.length === 1 && gCore.length === 1 && HARAKAT.has(eCore) && HARAKAT.has(gCore)) {
        notes[w].push({ rule: 'vowel', severity: 'jali', expected: exp, heard: got, pos: i1,
          msg: MSG.vowel({ want: VOWEL_NAME[eCore], heard: VOWEL_NAME[gCore] }) });
      } else if (strict && tag === 'replace' && QALQ.has(exp) && ref.phonemes[i2] === 'ڇ' && HAMS_OF[exp] && got === HAMS_OF[exp]) {
        // a qalqalah letter stopped on without its echo sounds like its whispered twin (د → ت)
        notes[w].push({ rule: 'qalqala_missing', severity: 'jali', expected: exp, heard: got, pos: i1,
          msg: MSG.qalqala_missing({ letter: exp, heard: got }) });
      } else if (tag === 'replace') {
        add(w, 'letter', 'jali', exp, got, 'letter', { want: exp, heard: got });
      } else if (tag === 'delete') {
        if (exp.length === 1 && (LONG.has(exp) || HARAKAT.has(exp))) continue;
        add(w, 'dropped', 'jali', exp, '', 'dropped', { want: exp });
      } else if (tag === 'insert') {
        if (i1 === 0 || i1 === ref.phonemes.length) continue;
        if (subset(got, LONG)) {
          if (got.length >= 2) add(w, 'madd_added', 'khafi', '', got, 'madd_added');
          continue;
        }
        if (got.length === 1 && HARAKAT.has(got)) continue;
        add(w, 'added', 'jali', '', got, 'added', { heard: got });
      }
    }

    ref.spans.forEach(([a, z], k) => {
      if (z > a && b[z] - b[a] <= Math.max(0, Math.floor((z - a) / 4))) {
        notes[k] = [{ rule: 'word', severity: 'jali', expected: ref.phonemes.slice(a, z), heard: heard.slice(b[a], b[z]), pos: a, msg: MSG.word_missing() }];
      }
    });

    for (const rule of maddOrder) {
      const seen = maddSeen[rule];
      if (['MonfaselMaddRule', 'MottaselMaddRule', 'AaredMaddRule', 'BadalMadd'].includes(rule) && seen.length >= 2) {
        const lens = seen.map((x) => x[1]).filter((n) => n);
        if (lens.length && Math.max(...lens) - Math.min(...lens) >= 2) {
          const avg = pyRound(lens.reduce((x, y) => x + y, 0) / lens.length);
          let w = seen[0][0], bd = -1;
          for (const [ww, n] of seen) { const d = Math.abs(n - avg); if (d > bd) { bd = d; w = ww; } }
          notes[w].push({ rule: rule + ':uneven', severity: 'khafi', expected: 'same', heard: lens, pos: null,
            msg: MSG.madd_uneven({ name: MADD[rule], lens: lens.join(' / ') }) });
        }
      }
    }

    const idx = ref.index || ref.words.map((_, k) => k);
    const stopsAt = new Set((ref.ends || []).slice(0, -1));
    return ref.words.map((w, k) => ({ word: w, index: idx[k], stop: stopsAt.has(k),
      ok: !notes[k].some((n) => n.severity === 'jali') && !notes[k].length, notes: notes[k], madd: maddHeard[k] }));
  }

  const api = { distance, opcodes, recited, listen, refOf, join, boundaries, stripLen };
  // tafkhim / tarqiq of ر and ل, from the model's tafkhim head.
  // tf: log probs per frame [T x 4] (0 blank, 1 mofakham, 2 moraqaq,
  // 3 low_mofakham); frames: the frame of each heard symbol. For each ر / ل
  // sound group the head's heavy share is averaged over the frames of the
  // heard group; a remark is made only when it clearly says the opposite of
  // the text (under 0.3 for a heavy letter, over 0.7 for a light one). The
  // alif is left out: it follows the letter before it, which is judged.
  // Tried on al-Husary's Fatiha and Ikhlas: every ر and ل agreed.
  function tafkhimNotes(ref, heard, frames, tf) {
    const out = ref.words.map(() => []);
    out.info = ref.words.map(() => []);   // the heavy share of every judged ر / ل, for the trial's display
    if (!tf || !ref.sf || !frames || frames.length !== heard.length) return out;
    const T = tf.length / 4, bd = boundaries(ref.phonemes, heard);
    for (const [s0, e0, want] of ref.sf) {
      const letter = ref.phonemes[s0];
      if (letter !== 'ر' && letter !== 'ل') continue;
      const hs = bd[s0], he = bd[e0];
      if (he <= hs || heard.slice(hs, he).indexOf(letter) < 0) continue;   // a wrong letter is already a remark
      const a = frames[hs], z = Math.min(T, Math.max(a + 1, he < frames.length ? frames[he] : frames[he - 1] + 4));
      let heavy = 0, light = 0, peak = 0;
      for (let t = a; t < z; t++) {
        const pb = Math.exp(tf[t * 4]), pm = Math.exp(tf[t * 4 + 1]) + Math.exp(tf[t * 4 + 3]), pr = Math.exp(tf[t * 4 + 2]);
        heavy += pm; light += pr; peak = Math.max(peak, 1 - pb);
      }
      if (peak < 0.3 || heavy + light <= 0) continue;
      const share = heavy / (heavy + light);
      const w = ref.spans.findIndex(([x, y]) => x <= s0 && s0 < y);
      if (w < 0) continue;
      const name = letter === 'ر' ? 'الراء' : /لله/.test(ref.words[w].replace(/[^\u0621-\u064A]/g, '')) && ref.phonemes[s0 + 1] === 'ل' ? 'لام لفظ الجلالة' : 'اللام';
      out.info[w].push({ name, share, want });
      // ر: al-Husary's heavy ر all came out at 1.00, so half is a safe line;
      // ل: his heavy ل of «الله» came out at 0.69 and 0.77, so 0.3
      if (want ? share >= (letter === 'ر' ? 0.5 : 0.3) : share <= 0.7) continue;
      out[w].push({ rule: 'tafkheem_or_taqeeq', severity: 'khafi', expected: want ? 'mofakham' : 'moraqaq', heard: want ? 'moraqaq' : 'mofakham', pos: s0,
        msg: name + ': ' + (want ? 'ترقيق بدل تفخيم' : 'تفخيم بدل ترقيق') });
    }
    return out;
  }
  api.tafkhimNotes = tafkhimNotes;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TajweedEngine = api;
})(typeof self !== 'undefined' ? self : this);
// Whisper's 80-bin log-mel spectrogram (as faster-whisper's FeatureExtractor
// with padding=0): 25 ms Hann window, 10 ms hop, centred frames (reflect
// padding), power spectrum, Slaney mel filters, log10, floor at max-8,
// then (x+4)/4. Returns { data: Float32Array [80 x frames], frames }.
(function (root) {
  const N_FFT = 400, HOP = 160, N_MELS = 80, SR = 16000, NB = N_FFT / 2 + 1;
  let filters = null, win = null, cosT = null, sinT = null;
  function setup() {
    if (filters) return;
    win = new Float64Array(N_FFT);
    for (let i = 0; i < N_FFT; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N_FFT); // np.hanning(401)[:-1]
    // Slaney mel filters (librosa, htk=False, norm='slaney')
    const fftfreqs = new Float64Array(NB);
    for (let i = 0; i < NB; i++) fftfreqs[i] = i * SR / N_FFT;
    const minMel = 0, maxMel = 45.245640471924965;
    const mels = new Float64Array(N_MELS + 2);
    for (let i = 0; i < N_MELS + 2; i++) mels[i] = minMel + (maxMel - minMel) * i / (N_MELS + 1);
    const fSp = 200 / 3, minLogHz = 1000, minLogMel = minLogHz / fSp, logstep = Math.log(6.4) / 27;
    const melF = new Float64Array(N_MELS + 2);
    for (let i = 0; i < N_MELS + 2; i++) melF[i] = mels[i] >= minLogMel ? minLogHz * Math.exp(logstep * (mels[i] - minLogMel)) : fSp * mels[i];
    filters = [];
    for (let m = 0; m < N_MELS; m++) {
      const row = new Float64Array(NB);
      const enorm = 2 / (melF[m + 2] - melF[m]);
      for (let k = 0; k < NB; k++) {
        const lower = -(melF[m] - fftfreqs[k]) / (melF[m + 1] - melF[m]);
        const upper = (melF[m + 2] - fftfreqs[k]) / (melF[m + 2] - melF[m + 1]);
        row[k] = Math.max(0, Math.min(lower, upper)) * enorm;
      }
      filters.push(row);
    }
    cosT = new Float64Array(N_FFT * NB); sinT = new Float64Array(N_FFT * NB);
    for (let k = 0; k < NB; k++) for (let n = 0; n < N_FFT; n++) {
      const ang = 2 * Math.PI * ((k * n) % N_FFT) / N_FFT;
      cosT[k * N_FFT + n] = Math.cos(ang); sinT[k * N_FFT + n] = Math.sin(ang);
    }
  }
  function logMel(audio) {
    setup();
    const L = audio.length, pad = N_FFT / 2;
    const padded = new Float64Array(L + 2 * pad);
    for (let i = 0; i < L; i++) padded[pad + i] = audio[i];
    for (let i = 1; i <= pad; i++) { padded[pad - i] = audio[Math.min(L - 1, i)]; padded[pad + L - 1 + i] = audio[Math.max(0, L - 1 - i)]; }
    const frames = Math.floor(L / HOP); // 1 + L/HOP frames, the last one dropped
    const out = new Float32Array(N_MELS * frames);
    const fr = new Float64Array(N_FFT), pw = new Float64Array(NB);
    let mx = -Infinity;
    const tmp = new Float64Array(N_MELS * frames);
    for (let t = 0; t < frames; t++) {
      const o = t * HOP;
      for (let n = 0; n < N_FFT; n++) fr[n] = padded[o + n] * win[n];
      for (let k = 0; k < NB; k++) {
        let re = 0, im = 0; const base = k * N_FFT;
        for (let n = 0; n < N_FFT; n++) { re += fr[n] * cosT[base + n]; im -= fr[n] * sinT[base + n]; }
        pw[k] = re * re + im * im;
      }
      for (let m = 0; m < N_MELS; m++) {
        const row = filters[m]; let s = 0;
        for (let k = 0; k < NB; k++) s += row[k] * pw[k];
        const v = Math.log10(Math.max(s, 1e-10));
        tmp[m * frames + t] = v; if (v > mx) mx = v;
      }
    }
    for (let i = 0; i < tmp.length; i++) out[i] = (Math.max(tmp[i], mx - 8) + 4) / 4;
    return { data: out, frames };
  }
  const api = { logMel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.WhisperMel = api;
})(typeof self !== 'undefined' ? self : this);
// ---- vowel resonance (trial): the second formant F2 of a sound, from LPC ----
// Tafkhim draws the tongue back, which lowers F2 of the vowel after the
// letter; so a ر's vowel is compared with the reader's own plain vowels.
const Formant = (() => {
  const SR = 16000, N = 400, ORDER = 14;
  function lpc(seg) {
    const x = new Float64Array(N);
    for (let i = 0; i < N; i++) x[i] = (seg[i] - (i ? 0.97 * seg[i - 1] : 0)) * (0.54 - 0.46 * Math.cos(2 * Math.PI * i / (N - 1)));
    const r = new Float64Array(ORDER + 1);
    for (let k = 0; k <= ORDER; k++) { let s = 0; for (let i = k; i < N; i++) s += x[i] * x[i - k]; r[k] = s; }
    if (r[0] <= 1e-9) return null;
    r[0] *= 1.0001;
    const a = new Float64Array(ORDER + 1); a[0] = 1; let e = r[0];
    for (let i = 1; i <= ORDER; i++) {
      let acc = r[i]; for (let j = 1; j < i; j++) acc += a[j] * r[i - j];
      const k = -acc / e; const prev = a.slice();
      for (let j = 1; j < i; j++) a[j] = prev[j] + k * prev[i - j];
      a[i] = k; e *= 1 - k * k; if (e <= 0) return null;
    }
    return a;
  }
  // peaks of the LPC envelope between 200 and 3500 Hz
  function peaks(a) {
    const out = [], step = 10, env = [];
    for (let f = 0; f <= 3600; f += step) {
      const w = 2 * Math.PI * f / SR; let re = 0, im = 0;
      for (let k = 0; k <= ORDER; k++) { re += a[k] * Math.cos(w * k); im -= a[k] * Math.sin(w * k); }
      env.push(1 / (re * re + im * im));
    }
    for (let i = 1; i < env.length - 1; i++) {
      const f = i * step;
      if (f >= 200 && f <= 3500 && env[i] > env[i - 1] && env[i] >= env[i + 1]) out.push(f);
    }
    return out;
  }
  // F1 and F2 around time t (seconds into the samples), median of a few frames
  function at(samples, t) {
    const f1s = [], f2s = [];
    for (let d = -0.02; d <= 0.0201; d += 0.01) {
      const s0 = Math.round((t + d) * SR) - N / 2;
      if (s0 < 0 || s0 + N > samples.length) continue;
      const a = lpc(samples.subarray(s0, s0 + N));
      if (!a) continue;
      const p = peaks(a);
      const f1 = p.find((f) => f >= 250 && f <= 1000);
      if (f1 === undefined) continue;
      const f2 = p.find((f) => f >= f1 + 250 && f <= 3000);
      if (f2 === undefined) continue;
      f1s.push(f1); f2s.push(f2);
    }
    const med = (v) => { if (!v.length) return null; const s = v.slice().sort((x, y) => x - y); return s[s.length >> 1]; };
    return f2s.length ? { f1: med(f1s), f2: med(f2s) } : null;
  }
  return { at };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = Formant;
// ---- مصحّح التلاوة (تجريبي): the recitation trainer ----
// The reader picks a surah (الفاتحة or الإخلاص in this trial), a level
// (التأسيسي: clear mistakes only - a wrong letter or vowel, a dropped or
// added sound, a skipped word; المتوسط: also madd, ghunnah, ikhfa, iqlab,
// idgham, shadda, qalqalah), reads an ayah into the microphone, and gets the
// words read wrongly underlined in red, with a warning tone. Tapping such a
// word shows what was heard and plays the word in al-Husary's voice (the
// app's own قراءة الكلمات timings).
// Listening is done on the phone itself by HisnLabs Tajweed v2 (Apache-2.0,
// 26 MB, downloaded once from this site (model/) and kept for offline use) run with
// onnxruntime-web; its remarks come from TajweedEngine (tajweed-engine part
// below) checked against precomputed Hafs references (tajweed-data.json).
(function () {
  'use strict';
  const ORT_VER = '1.20.1';
  // two copies of the runtime and of the model, tried in turn
  const ORT_BASES = ['https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VER + '/dist/',
    'https://unpkg.com/onnxruntime-web@' + ORT_VER + '/dist/'];
  // HisnLabs' own int8 file uses ConvInteger with int8 weights, which
  // onnxruntime cannot run; model/ holds the same model with those layers
  // turned into ordinary Conv (tools/convert_model.py, built by the
  // convert-model workflow), served from this site.
  // the same model with the tafkhim / tarqiq head added as a second output
  // (tools/sifat_head.py, built by the sifat-head workflow)
  const MODEL_URLS = ['model/tajweed-v2-sifat.onnx'];
  const PHONEMES = ['ء', 'ب', 'ت', 'ث', 'ج', 'ح', 'خ', 'د', 'ذ', 'ر', 'ز', 'س', 'ش', 'ص', 'ض', 'ط', 'ظ', 'ع', 'غ', 'ف', 'ق', 'ك', 'ل', 'م', 'ن', 'ه', 'و', 'ي', 'ا', 'ۦ', 'ۥ', 'َ', 'ُ', 'ِ', '۪', 'ـ', 'ٲ', 'ڇ', 'ں', '۾', 'ۜ', 'ؙ'];
  const LEAD = Math.round(16000 * 0.4);
  const SURAHS = [[1, 'الفاتحة'], [112, 'الإخلاص']];
  const LEVELS = [['basic', 'المستوى التأسيسي'], ['mid', 'المستوى المتوسط']];
  // the advisory notice the model's licence asks for (the teacher model it
  // was distilled from is under the Quran Muaalem Licence): shown before the
  // first use and always at the foot of the trainer
  const NOTICE = 'هذا المعلّم القرآني نموذج ذكاء اصطناعي قد يخطئ؛ فهو للإعانة فقط ولا يُعتمد عليه، وليس بديلاً عن معلّمٍ مُتقِنٍ مُجاز؛ لأنّ القرآن لا يُؤخذ إلا بالمشافهة.';
  const A = (n) => String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);

  let data = null, session = null, ortReady = null;
  let surah = 1, ayahIdx = 0;
  let level = 'basic';
  try { if (typeof store !== 'undefined' && store.get('tj-level')) level = store.get('tj-level'); } catch (e) { /* ignore */ }
  const results = {};      // 's:a' -> [{index, notes:[...] }]
  const tempo = [];         // natural madds heard this session
  let rec = null;           // { stream, recorder, chunks, t0, timer }
  let busy = false;
  let starting = false;     // between the tap on «اقرأ الآية» and the microphone opening
  let box = null;

  function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function say(t, err) { const s = box && box.querySelector('.tjStatus'); if (s) { s.textContent = t || ''; s.classList.toggle('err', !!err); } }

  // says which step failed and the browser's own reason, so a screenshot is enough to diagnose
  function modelErr(e) {
    const st = e && e.tjStage;
    const what = st === 'ort' ? 'تعذّر تحميل محرّك التشغيل.' : st === 'model' ? 'تعذّر تنزيل نموذج الاستماع.' : st === 'session' ? 'نُزّل النموذج لكن تعذّر تشغيله على هذا الجهاز.' : 'تعذّر تجهيز نموذج الاستماع.';
    return what + ' (السبب: ' + ((e && e.message) || e) + ')';
  }
  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.crossOrigin = 'anonymous'; s.src = src; s.onload = res; s.onerror = () => rej(new Error('script ' + src));
      document.head.appendChild(s);
    });
  }
  async function fetchWithProgress(url, onP) {
    const r = await fetch(url);
    if (!r.ok) throw new Error('http ' + r.status);
    const total = +r.headers.get('content-length') || 0;
    if (!r.body || !total) return new Uint8Array(await r.arrayBuffer());
    const reader = r.body.getReader(); const parts = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length; onP(got / total);
    }
    const out = new Uint8Array(got); let o = 0;
    parts.forEach((p) => { out.set(p, o); o += p.length; });
    return out;
  }
  function ensureModel() {
    if (ortReady) return ortReady;
    ortReady = (async () => {
      say('جارٍ تجهيز المصحّح…');
      const fail = (stage, errs) => { const e = new Error(stage + ': ' + errs.map((x) => (x && x.message) || String(x)).join(' | ')); e.tjStage = stage; return e; };
      let base = null; const errs = [];
      for (const b of ORT_BASES) {
        try { if (!window.ort) await loadScript(b + 'ort.min.js'); base = b; break; } catch (e) { errs.push(e); }
      }
      if (!base || !window.ort) throw fail('ort', errs);
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1;
      let bytes = null; const errs2 = [];
      for (const u of MODEL_URLS) {
        try { bytes = await fetchWithProgress(u, (p) => say('تحميل نموذج الاستماع (مرة واحدة، نحو ٢٦ ميغابايت): ' + A(Math.round(p * 100)) + '٪')); break; } catch (e) { errs2.push(e); }
      }
      if (!bytes) throw fail('model', errs2);
      say('جارٍ تشغيل النموذج…');
      try { session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }); } catch (e) { throw fail('session', [e]); }
      say('');
      return session;
    })();
    ortReady.catch(() => { ortReady = null; });
    return ortReady;
  }
  async function ensureData() {
    if (data) return data;
    const r = await fetch('tajweed-data.json');
    data = await r.json();
    return data;
  }

  // ---- hearing: audio (16 kHz mono) -> phonetic script, per-symbol confidence and time ----
  async function hear(audio) {
    const x = new Float32Array(audio.length + 2 * LEAD);
    x.set(audio, LEAD);
    const mel = WhisperMel.logMel(x);
    const frames = Math.min(3000, Math.floor(mel.frames / 2) * 2);
    const m = new Float32Array(80 * frames);
    for (let r = 0; r < 80; r++) m.set(mel.data.subarray(r * mel.frames, r * mel.frames + frames), r * frames);
    const feeds = {
      mel: new ort.Tensor('float32', m, [1, 80, frames]),
      riwaya: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]),
    };
    const outMap = await session.run(feeds);
    const lp = outMap.logprobs || outMap[Object.keys(outMap)[0]];
    const T = lp.dims[1], V = lp.dims[2], d = lp.data;
    const step = x.length / 16000 / T;
    let out = '', probs = [], times = [], fr = [], prev = 0, last = -1;
    for (let t = 0; t < T; t++) {
      let bi = 0, bv = -Infinity;
      for (let v = 0; v < V; v++) { const z = d[t * V + v]; if (z > bv) { bv = z; bi = v; } }
      if (bi !== 0) last = t;
      if (bi !== prev && bi !== 0) {
        out += PHONEMES[bi - 1]; probs.push(Math.exp(bv)); times.push((t + 0.5) * step - LEAD / 16000); fr.push(t);
      }
      prev = bi;
    }
    times.push(last >= 0 ? (last + 1) * step - LEAD / 16000 : 0);
    const tf = outMap.tafkheem && outMap.tafkheem.dims[1] === T ? outMap.tafkheem.data : null;
    return { heard: out, probs, times, frames: fr, tf, x, step };
  }

  // ---- trial: the resonance (F2) of each ر's vowel against the reader's plain vowels ----
  const PLAIN = new Set(['ب', 'ت', 'ث', 'د', 'ذ', 'ز', 'س', 'ش', 'ف', 'ك', 'م', 'ن', 'ه', 'و', 'ي', 'ج', 'ء']);
  const VOWELS = new Set(['َ', 'ُ', 'ِ']);
  function raResonance(ref, h, bd) {
    const out = ref.words.map(() => []);
    if (!h.x || !h.step || !ref.sf) return out;
    const tOf = (i) => (h.frames[i] + 0.5) * h.step;
    const base = {};
    const baseOf = (v) => {
      if (v in base) return base[v];
      const f2 = [];
      for (let i = 1; i < h.heard.length; i++) {
        if (h.heard[i] !== v || !PLAIN.has(h.heard[i - 1])) continue;
        const m = Formant.at(h.x, tOf(i));
        if (m) f2.push(m.f2);
      }
      f2.sort((a, b) => a - b);
      return (base[v] = f2.length ? { f2: f2[f2.length >> 1], n: f2.length } : null);
    };
    for (const [s0, e0, want] of ref.sf) {
      if (ref.phonemes[s0] !== 'ر') continue;
      const hs = bd[s0], he = bd[e0];
      if (he <= hs) continue;
      let vi = -1, ri = -1;
      for (let i = hs; i < he; i++) { if (VOWELS.has(h.heard[i])) vi = i; if (h.heard[i] === 'ر') ri = i; }
      const idx = vi >= 0 ? vi : ri;
      if (idx < 0) continue;
      const m = Formant.at(h.x, tOf(idx));
      if (!m) continue;
      const v = vi >= 0 ? h.heard[vi] : 'َ';
      const w = ref.spans.findIndex(([x, y]) => x <= s0 && s0 < y);
      if (w >= 0) out[w].push({ f2: m.f2, vowel: vi >= 0 ? v : '', base: baseOf(v), want });
    }
    return out;
  }

  // ---- the microphone ----
  async function startRec() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.start();
    const r = { stream, recorder, chunks, t0: Date.now(), timer: 0 };
    r.timer = setInterval(() => {
      if (rec !== r) { clearInterval(r.timer); return; }
      const s = Math.floor((Date.now() - r.t0) / 1000);
      say('تسجيل… ' + A(s) + ' ث — اقرأ الآية ثم اضغط «انتهيت»');
      if (s >= 30) onRec();
    }, 250);
    rec = r;
  }
  function stopRec() {
    return new Promise((resolve) => {
      if (!rec) { resolve(null); return; }
      const r = rec; rec = null;
      clearInterval(r.timer);
      r.recorder.onstop = async () => {
        r.stream.getTracks().forEach((t) => t.stop());
        try {
          const blob = new Blob(r.chunks, { type: r.recorder.mimeType || 'audio/webm' });
          const buf = await blob.arrayBuffer();
          const ac = new (window.AudioContext || window.webkitAudioContext)();
          const decoded = await ac.decodeAudioData(buf);
          try { ac.close(); } catch (e) { /* ignore */ }
          const len = Math.ceil(decoded.duration * 16000);
          const off = new OfflineAudioContext(1, Math.max(1, len), 16000);
          const src = off.createBufferSource(); src.buffer = decoded; src.connect(off.destination); src.start();
          const out = await off.startRendering();
          resolve(out.getChannelData(0).slice());
        } catch (e) { resolve(null); }
      };
      setTimeout(() => resolve(null), 8000);  // if the phone never reports the end of the recording
      try { r.recorder.stop(); } catch (e) { resolve(null); }
    });
  }

  function beep() {
    try {
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine'; o.frequency.value = 520;
      g.gain.setValueAtTime(0.0001, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.35, ac.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.35);
      o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.4);
      setTimeout(() => { try { ac.close(); } catch (e) { /* ignore */ } }, 600);
    } catch (e) { /* ignore */ }
  }

  // ---- what is shown for the chosen level ----
  function shownNotes(notes) {
    return level === 'basic' ? notes.filter((n) => n.severity === 'jali') : notes;
  }
  function wordNotes(key) {
    const per = {};
    (results[key] || []).forEach((w) => { (per[w.index] = per[w.index] || []).push(...w.notes); });
    return per;
  }

  // ---- the panel ----
  function render() {
    try { renderInner(); } catch (e) { say('خطأ في العرض: ' + ((e && e.message) || e), true); }
    const btn = box && box.querySelector('.tjRec');
    if (btn) {
      const key = data ? surah + ':' + data[surah][ayahIdx].a : '';
      btn.textContent = starting ? 'جارٍ التجهيز…' : rec ? 'انتهيت' : (results[key] ? 'أعد قراءة الآية' : 'اقرأ الآية');
      btn.classList.toggle('recording', !!rec);
      btn.disabled = busy || starting;
    }
  }
  function renderInner() {
    if (!box || !data) return;
    const ayat = data[surah];
    const ay = ayat[ayahIdx];
    const key = surah + ':' + ay.a;
    box.querySelectorAll('.tjSurahBtn').forEach((b) => b.classList.toggle('on', +b.dataset.s === surah));
    box.querySelectorAll('.tjLevelBtn').forEach((b) => b.classList.toggle('on', b.dataset.l === level));
    const per = wordNotes(key);
    const read = new Set((results[key] || []).map((w) => w.index));   // words the reader got to
    const text = box.querySelector('.tjText');
    text.innerHTML = '';
    ay.w.forEach((w, i) => {
      const s = el('span', 'tjWord', '');
      s.textContent = w;
      s.dataset.i = i;
      const ns = shownNotes(per[i] || []);
      if (results[key] && read.has(i)) s.classList.add(ns.length ? 'bad' : 'good');
      text.appendChild(s);
      text.appendChild(document.createTextNode(' '));
    });
    text.appendChild(el('span', 'tjNum', '(' + A(ay.a) + ')'));
    box.querySelector('.tjAyahLabel').textContent = 'سورة ' + SURAHS.find((x) => x[0] === surah)[1] + ' — الآية ' + A(ay.a) + ' من ' + A(ayat.length);
    box.querySelector('.tjPrev').disabled = ayahIdx === 0;
    box.querySelector('.tjNext').disabled = ayahIdx === ayat.length - 1;
    const sum = box.querySelector('.tjSummary');
    if (results[key]) {
      const bad = Object.keys(per).filter((i) => shownNotes(per[i]).length).length;
      sum.textContent = bad ? ('كلمات تحتاج مراجعة: ' + A(bad) + ' — اضغط على الكلمة الحمراء لترى الملاحظة وتسمع لفظها') : 'أحسنت، لم يُلحظ خطأ في هذه الآية';
      sum.className = 'tjSummary ' + (bad ? 'bad' : 'good');
    } else { sum.textContent = ''; sum.className = 'tjSummary'; }
    box.querySelector('.tjNote').innerHTML = '';
  }
  // the model's symbols in plain letters, for showing what was heard
  function readable(t) {
    return (t || '').replace(/ۥ/g, 'و').replace(/ۦ/g, 'ي').replace(/ں/g, 'ن').replace(/۾/g, 'م').replace(/ٲ/g, 'ا').replace(/[ڇـؙ۪ۜ]/g, '');
  }
  function showWord(i) {
    const ay = data[surah][ayahIdx];
    const key = surah + ':' + ay.a;
    const ns = shownNotes(wordNotes(key)[i] || []);
    const note = box.querySelector('.tjNote');
    note.innerHTML = '';
    const head = el('div', 'tjNoteWord'); head.textContent = ay.w[i]; note.appendChild(head);
    const read = (results[key] || []).some((w) => w.index === i);
    if (results[key] && !read) { /* outside the part read: not judged */ }
    else if (ns.length) ns.forEach((n) => note.appendChild(el('div', 'tjNoteLine', '• ' + n.msg)));
    else if (results[key]) note.appendChild(el('div', 'tjNoteLine ok', 'قُرئت صحيحة'));
    const mine = (results[key] || []).filter((w) => w.index === i);
    const heard = mine.map((w) => readable(w.heard)).filter(Boolean).join(' | ');
    if (results[key] && read) note.appendChild(el('div', 'tjNoteHeard', 'سمعتُ: ' + (heard || '—')));
    // for the trial: how heavy the model heard each ر / ل of the word
    [].concat(...mine.map((w) => w.tk || [])).forEach((t) => note.appendChild(el('div', 'tjNoteHeard',
      'تفخيم ' + t.name + ' كما سمعتُه: ' + A(Math.round(t.share * 100)) + '٪ (الصواب: ' + (t.want ? 'تفخيم' : 'ترقيق') + ')')));
    const VN = { 'َ': 'الفتحة', 'ُ': 'الضمة', 'ِ': 'الكسرة' };
    [].concat(...mine.map((w) => w.fm || [])).forEach((m) => note.appendChild(el('div', 'tjNoteHeard',
      'رنين ' + (m.vowel ? VN[m.vowel] + ' بعد الراء' : 'الراء الساكنة') + ': ' + A(Math.round(m.f2)) + ' هرتز' +
      (m.base ? '، و' + VN[m.vowel || 'َ'] + ' بعد حرف مرقّق في قراءتك: ' + A(Math.round(m.base.f2)) + ' هرتز (النسبة ' + A(Math.round(m.f2 / m.base.f2 * 100)) + '٪)' : ''))));
    const doubt = shownNotes([].concat(...mine.map((w) => w.doubt || [])));
    doubt.forEach((n) => note.appendChild(el('div', 'tjNoteLine doubt', '• ' + n.msg + ' (غير متأكد)')));
    // the word in al-Husary's voice (the app's قراءة الكلمات)
    try {
      if (typeof wbwPlayGroup === 'function') {
        if (typeof wbwStop === 'function') wbwStop();
        wbwToken++; wbwPending = [{ surah, ayah: ay.a, idx: i, range: null }];
        wbwPlayGroup(wbwToken);
      }
    } catch (e) { /* ignore */ }
  }

  async function onRec() {
    if (busy || starting) return;
    const ay = data[surah][ayahIdx];
    const key = surah + ':' + ay.a;
    if (!rec) {
      starting = true; render();
      try {
        try { await ensureModel(); } catch (e) { say(modelErr(e), true); return; }
        if (!box || !box.classList.contains('show')) return;   // closed while it was getting ready
        try { await startRec(); } catch (e) { say('تعذّر فتح الميكروفون. اسمح للتطبيق باستعماله من إعدادات الهاتف ثم أعد المحاولة. (السبب: ' + ((e && e.message) || e) + ')', true); return; }
        say('تسجيل… ٠ ث — اقرأ الآية ثم اضغط «انتهيت»');
      } finally { starting = false; render(); }
      return;
    }
    busy = true; render();
    say('جارٍ الاستماع إلى قراءتك…');
    const audio = await stopRec();
    if (!audio || audio.length < 16000 * 0.5) { busy = false; say('التسجيل قصير جداً أو تعذّرت قراءته، أعد المحاولة.', true); render(); return; }
    try {
      const h = await hear(audio);
      if (!h.heard || h.heard.length < 3) { busy = false; say('لم يُسمع كلام واضح. اقترب من الميكروفون وأعد المحاولة.', true); render(); return; }
      const ref = TajweedEngine.recited(ay, h.heard, 4, 3, h.times);
      const res = TajweedEngine.listen(ref, h.heard, { heardProbs: h.probs, minProb: 0.3, minProbJali: 0.7, heardTimes: h.times, tempo, strict: true });
      // for the trial: what was heard in each word, and remarks left out only
      // because the model was unsure (shown greyed, not counted)
      const all = TajweedEngine.listen(ref, h.heard, { heardProbs: null, heardTimes: h.times, tempo, strict: true });
      const bd = TajweedEngine.boundaries(ref.phonemes, h.heard);
      const tk = TajweedEngine.tafkhimNotes(ref, h.heard, h.frames, h.tf);
      res.forEach((w, k) => { if (tk[k] && tk[k].length) w.notes = w.notes.concat(tk[k]); });
      let fm = [];
      try { fm = raResonance(ref, h, bd); } catch (e) { fm = []; }
      results[key] = res.map((w, k) => {
        const sp = ref.spans[k] || [0, 0];
        const doubt = (all[k] ? all[k].notes : []).filter((n) => !w.notes.some((m) => m.msg === n.msg));
        return { index: w.index, notes: w.notes, doubt, heard: h.heard.slice(bd[sp[0]], bd[sp[1]]), tk: (tk.info && tk.info[k]) || [], fm: fm[k] || [] };
      });
      busy = false; say('');
      render();
      const per = wordNotes(key);
      if (Object.keys(per).some((i) => shownNotes(per[i]).length)) beep();
    } catch (e) {
      busy = false; say('حدث خطأ أثناء التحليل: ' + (e && e.message ? e.message : e), true); render();
    }
  }

  function build() {
    box = el('div', '', '');
    box.id = 'tjOverlay';
    box.innerHTML =
      '<div class="tjHead"><span class="tjTitle">مصحّح التلاوة <small>(تجريبي)</small></span><button class="tjClose" aria-label="إغلاق">✕</button></div>' +
      '<div class="tjBody">' +
      '<div class="tjRow">' + SURAHS.map(([s, n]) => '<button class="tjSurahBtn" data-s="' + s + '">' + n + '</button>').join('') + '</div>' +
      '<div class="tjRow">' + LEVELS.map(([l, n]) => '<button class="tjLevelBtn" data-l="' + l + '">' + n + '</button>').join('') + '</div>' +
      '<div class="tjAyahLabel"></div>' +
      '<div class="tjCard"><div class="tjText"></div></div>' +
      '<div class="tjNav"><button class="tjPrev">→ السابقة</button><button class="tjRec">اقرأ الآية</button><button class="tjNext">التالية ←</button></div>' +
      '<div class="tjStatus"></div>' +
      '<div class="tjSummary"></div>' +
      '<div class="tjNote"></div>' +
      '<div class="tjNotice">' + NOTICE + '</div>' +
      '<div class="tjFoot">قراءة حفص. يعمل دون إنترنت بعد تحميل نموذج الاستماع أول مرة. نموذج الاستماع: HisnLabs Tajweed v2 (المستخلص من نموذج «المعلّم القرآني» لـ obadx).</div>' +
      '<div class="tjFirst"><div class="tjFirstCard"><div class="tjFirstTitle">تنبيه قبل الاستعمال</div><div class="tjFirstText">' + NOTICE + '</div><button class="tjFirstOk">فهمت</button></div></div>' +
      '</div>';
    document.body.appendChild(box);
    box.querySelector('.tjClose').addEventListener('click', () => close(true));
    box.querySelectorAll('.tjSurahBtn').forEach((b) => b.addEventListener('click', () => { if (rec || busy) return; surah = +b.dataset.s; ayahIdx = 0; render(); }));
    box.querySelectorAll('.tjLevelBtn').forEach((b) => b.addEventListener('click', () => { level = b.dataset.l; try { store.set('tj-level', level); } catch (e) { /* ignore */ } render(); }));
    box.querySelector('.tjPrev').addEventListener('click', () => { if (rec || busy) return; ayahIdx = Math.max(0, ayahIdx - 1); render(); });
    box.querySelector('.tjNext').addEventListener('click', () => { if (rec || busy) return; ayahIdx = Math.min(data[surah].length - 1, ayahIdx + 1); render(); });
    box.querySelector('.tjRec').addEventListener('click', onRec);
    box.querySelector('.tjFirstOk').addEventListener('click', () => {
      box.querySelector('.tjFirst').style.display = 'none';
      try { store.set('tj-notice', '1'); } catch (e) { /* ignore */ }
    });
    let seen = false;
    try { seen = store.get('tj-notice') === '1'; } catch (e) { /* ignore */ }
    if (seen) box.querySelector('.tjFirst').style.display = 'none';
    box.querySelector('.tjText').addEventListener('click', (e) => { const w = e.target.closest('.tjWord'); if (w) showWord(+w.dataset.i); });
  }
  function layer() { close(false); }
  async function open() {
    if (!box) build();
    box.classList.add('show');
    try { if (typeof pushBackLayer === 'function') pushBackLayer(layer); } catch (e) { /* ignore */ }
    try { await ensureData(); } catch (e) { say('تعذّر تحميل بيانات السور.', true); return; }
    render();
    // start fetching the model in the background, so the first reading doesn't wait for it
    ensureModel().catch((e) => say(modelErr(e) + ' سيُعاد المحاولة عند الضغط على «اقرأ الآية».', true));
  }
  function close(dropStep) {
    if (rec) stopRec();
    if (box) box.classList.remove('show');
    try { if (typeof wbwStop === 'function') wbwStop(); } catch (e) { /* ignore */ }
    if (dropStep) { try { dropBackLayer(layer); } catch (e) { /* ignore */ } }
  }
  window.TajweedTrainer = { open };
})();
