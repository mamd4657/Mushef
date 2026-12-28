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

  // sounds told in words: a haraka or a madd sign drawn on its own can't be read
  const LETTER_NAME = {
    'ء': 'همزة', 'ب': 'باء', 'ت': 'تاء', 'ث': 'ثاء', 'ج': 'جيم', 'ح': 'حاء', 'خ': 'خاء', 'د': 'دال', 'ذ': 'ذال', 'ر': 'راء',
    'ز': 'زاي', 'س': 'سين', 'ش': 'شين', 'ص': 'صاد', 'ض': 'ضاد', 'ط': 'طاء', 'ظ': 'ظاء', 'ع': 'عين', 'غ': 'غين', 'ف': 'فاء',
    'ق': 'قاف', 'ك': 'كاف', 'ل': 'لام', 'م': 'ميم', 'ن': 'نون', 'ه': 'هاء', 'و': 'واو', 'ي': 'ياء', 'ٲ': 'همزة مسهلة',
    'ں': 'نون مخفاة', '۾': 'ميم مخفاة', 'ۢ': 'ميم', 'پ': 'باء',
  };
  const LONG_NAME = { 'ا': 'ألف مد', 'ۥ': 'واو مد', 'ۦ': 'ياء مد' };
  const WITH_VOWEL = { 'َ': 'مفتوحة', 'ُ': 'مضمومة', 'ِ': 'مكسورة' };
  const theLetter = (c) => (LETTER_NAME[c] || LONG_NAME[c] ? 'ال' + (LETTER_NAME[c] || LONG_NAME[c]) : c);
  // «عَا» -> «عين مفتوحة بعدها ألف مد», «ِۦ» -> «كسرة بعدها ياء مد»
  function inWords(t) {
    const parts = [];
    for (let i = 0; i < t.length;) {
      const c = t[i]; let j = i + 1;
      while (t[j] === c) j++;
      if (LETTER_NAME[c]) {
        let p = LETTER_NAME[c];
        if (j - i > 1 && c !== 'ں' && c !== '۾') p += ' مشددة';
        if (t[j] === 'ڇ') { p += ' مقلقلة'; j++; }
        if (WITH_VOWEL[t[j]]) { p += ' ' + WITH_VOWEL[t[j]]; j++; }
        parts.push(p);
      } else if (VOWEL_NAME[c]) parts.push(VOWEL_NAME[c]);
      else if (LONG_NAME[c]) parts.push(LONG_NAME[c]);
      else if (c === 'ڇ') parts.push('قلقلة');
      i = j;
    }
    return parts.join(' بعدها ');
  }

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
      // (chosen by cost relative to the lengths, so a short stretch does not
      // win just by being short when the reading has some noise in it)
      let ab = null, cb = best, nb = Infinity;
      for (let a = 0; a < nW; a++) {
        for (let k = a + 1; k <= nW; k++) {
          if (a === 0 && k === nW) continue;
          const c = cost([[a, k]]);
          const n = c / (ref(a, k).phonemes.length + heard.length);
          if (n < nb) { nb = n; cb = c; ab = [a, k]; }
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
    iqlab_shar: () => 'إقلاب: نطقتَ النون، والصواب قلبها ميمًا',
    idgham_missed: (k) => `إدغام: أظهرتَ النون، والصواب إدغامها في ${theLetter(k.letter)}`,
    idgham_ghunnah_short: () => 'إدغام بغنة: الغنة ناقصة',
    shadda_missing: (k) => `الشدة على ${theLetter(k.letter)} غير ظاهرة`,
    qalqalah_missing: (k) => `القلقلة غير ظاهرة على ${theLetter(k.letter)}`,
    letter: (k) => `نطقتَ: ${inWords(k.heard)}، والصواب: ${inWords(k.want)}`,
    vowel: (k) => `الحركة: ${k.heard} بدل ${k.want}`,
    qalqala_missing: (k) => `لم تُقلقل ${theLetter(k.letter)} عند الوقف، فخرجت كأنها ${inWords(k.heard)}`,
    stop_vowel: () => 'وقفتَ على هذه الكلمة بحركة، والصواب الوقف بالسكون',
    vowel_added: (k) => `حرّكتَ الساكن: قرأتَ ${theLetter(k.letter)} ب${k.heard}، والصواب أنها ساكنة`,
    dropped: (k) => `سقط من نطقك: ${inWords(k.want)}`,
    added: (k) => `زدتَ: ${inWords(k.heard)}`,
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
        // opts.shar (what is acceptable, not the refinements): only a nun
        // said where it turns into a meem; its hidden (ikhfa) form isn't asked
        const seg = heard.slice(Math.max(0, hs - 1), he + 1);
        if (opts.shar ? (seg.includes('ن') && !/[م۾]/.test(seg)) : !seg.includes('۾')) add(u.word, 'iqlab', 'khafi', u.golden, 0, 'iqlab_missed');
      } else if (strict && u.kind === 'idgham_ghunnah' && (u.char === 'ي' || u.char === 'و') && ref.phonemes[u.s - 1] === 'َ' &&
                 ref.spans[u.word] && ref.spans[u.word][0] <= u.s && u.e <= ref.spans[u.word][1]) {
        // a ي / و after a fatha inside one word («غَيْرْ» stopped on) is madd al-lin,
        // not an idgham: any of its lengths is right
        continue;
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
      // opts.shar: a madd letter dropped altogether («قَالَ» read «قَلَ») is a
      // letter missing, though its length is not judged
      if (opts.shar && (tag === 'delete' || tag === 'replace') && exp.length >= 2 && subset(exp, LONG) && !/[اۥۦ]/.test(heard.slice(Math.max(0, j1 - 1), j2 + 1)) &&
          !(ref.ends || []).some((e) => ref.spans[e] && ref.spans[e][1] === i2)) {
        if (!unsure(j1, j2, jaliThr)) notes[w].push({ rule: 'madd_letter', severity: 'jali', expected: exp, heard: got, pos: i1, msg: 'سقط حرف المد' });
        continue;
      }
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

  const api = { distance, opcodes, recited, listen, refOf, join, boundaries, stripLen, inWords };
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
// ---- تصحيح القراءة: the reading checked as it is read, on the page itself ----
// Switched on and off by a long press on the bookmark's box in the gold bar.
// The reader taps the ayah he starts from and reads on in the mushaf; the
// phone listens (the model runs on the phone itself), cuts the reading at
// its pauses, finds which words each stretch was, and underlines in red the
// words read wrongly. Only what makes a reading acceptable is judged: the
// letters (a wrong, dropped or added letter, a skipped word), the vowels,
// sukun and shadda, idgham and iqlab. Madd lengths, ghunnah, ikhfa,
// qalqalah and tafkhim are left out. A tap on a red word shows what was
// wrong; each further tap on it (while that box shows) plays the word in
// the chosen reciter's voice; the back button closes the box.
// References for every ayah come from tajweed/NNN.json (one per surah, made
// with quran-transcript, MIT): the ayah read through, and each word as read
// first after a pause, last before one, and alone, from which any stretch
// of an ayah is put together (checked equal to quran-transcript's own
// output on 3,387 random stretches).
(function () {
  'use strict';
  const ORT_VER = '1.20.1';
  const ORT_BASES = ['https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VER + '/dist/',
    'https://unpkg.com/onnxruntime-web@' + ORT_VER + '/dist/'];
  const MODEL_URLS = ['model/tajweed-v2-sifat.onnx'];
  const PHONEMES = ['ء', 'ب', 'ت', 'ث', 'ج', 'ح', 'خ', 'د', 'ذ', 'ر', 'ز', 'س', 'ش', 'ص', 'ض', 'ط', 'ظ', 'ع', 'غ', 'ف', 'ق', 'ك', 'ل', 'م', 'ن', 'ه', 'و', 'ي', 'ا', 'ۦ', 'ۥ', 'َ', 'ُ', 'ِ', '۪', 'ـ', 'ٲ', 'ڇ', 'ں', '۾', 'ۜ', 'ؙ'];
  const LEAD = Math.round(16000 * 0.4);
  const NOTICE = 'هذا المعلّم القرآني نموذج ذكاء اصطناعي قد يخطئ؛ فهو للإعانة فقط ولا يُعتمد عليه، وليس بديلاً عن معلّمٍ مُتقِنٍ مُجاز؛ لأنّ القرآن لا يُؤخذ إلا بالمشافهة.';
  const A = (n) => String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
  const E = () => window.TajweedEngine;
  const SNAME = (s) => (typeof SURAH_NAMES !== 'undefined' && SURAH_NAMES[s]) || ('سورة ' + A(s));

  let on = false;
  let session = null, ortReady = null;
  const surahData = {};          // surah -> Promise of its ayat
  let lastForced = false;        // the stretch before was cut (too long), not ended by a pause
  const errors = new Map();      // 's:a:u' -> { s, a, u, notes, heard }
  let mic = null;                // { stream, ctx, src, proc }
  const queue = [];
  let working = false;
  let pill = null, box = null, boxKey = null;
  let lastMatch = null, lastHeard = '', lastAt = null;

  // ---------------- the model ----------------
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
      let base = null;
      for (const b of ORT_BASES) { try { if (!window.ort) await loadScript(b + 'ort.min.js'); base = b; break; } catch (e) { /* next */ } }
      if (!base || !window.ort) throw new Error('تعذّر تحميل محرّك التشغيل');
      ort.env.wasm.wasmPaths = base;
      ort.env.wasm.numThreads = 1;
      let bytes = null;
      for (const u of MODEL_URLS) {
        try { bytes = await fetchWithProgress(u, (p) => status('تحميل نموذج الاستماع (مرة واحدة، نحو ٢٦ ميغابايت): ' + A(Math.round(p * 100)) + '٪')); break; } catch (e) { /* next */ }
      }
      if (!bytes) throw new Error('تعذّر تنزيل نموذج الاستماع');
      session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
      return session;
    })();
    ortReady.catch(() => { ortReady = null; });
    return ortReady;
  }
  // audio (16 kHz mono) -> the phonetic script heard, with each symbol's confidence and time
  async function hear(audio) {
    const x = new Float32Array(audio.length + 2 * LEAD);
    x.set(audio, LEAD);
    const mel = WhisperMel.logMel(x);
    const frames = Math.min(3000, Math.floor(mel.frames / 2) * 2);
    const m = new Float32Array(80 * frames);
    for (let r = 0; r < 80; r++) m.set(mel.data.subarray(r * mel.frames, r * mel.frames + frames), r * frames);
    const outMap = await session.run({
      mel: new ort.Tensor('float32', m, [1, 80, frames]),
      riwaya: new ort.Tensor('int64', BigInt64Array.from([0n]), [1]),
    });
    const lp = outMap.logprobs || outMap[Object.keys(outMap)[0]];
    const T = lp.dims[1], V = lp.dims[2], d = lp.data;
    const step = x.length / 16000 / T;
    let out = '', probs = [], times = [], fr = [], prev = 0, last = -1;
    for (let t = 0; t < T; t++) {
      let bi = 0, bv = -Infinity;
      for (let v = 0; v < V; v++) { const z = d[t * V + v]; if (z > bv) { bv = z; bi = v; } }
      if (bi !== 0) last = t;
      if (bi !== prev && bi !== 0) { out += PHONEMES[bi - 1]; probs.push(Math.exp(bv)); times.push((t + 0.5) * step - LEAD / 16000); fr.push(t); }
      prev = bi;
    }
    times.push(last >= 0 ? (last + 1) * step - LEAD / 16000 : 0);
    // the model's second head: heavy / light, frame by frame
    const tf = outMap.tafkheem && outMap.tafkheem.dims[1] === T ? outMap.tafkheem.data : null;
    return { heard: out, probs, times, frames: fr, tf };
  }

  // ---------------- the references ----------------
  function loadSurah(s) {
    if (!surahData[s]) {
      surahData[s] = fetch('tajweed/' + String(s).padStart(3, '0') + '.json').then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); });
      surahData[s].catch(() => { delete surahData[s]; });
    }
    return surahData[s];
  }
  // the surah's ayat indexed by their number, its basmala (al-Fatiha's
  // first ayah, read the same) as ayah 0 - for every surah but al-Fatiha
  // (where it is ayah 1) and at-Tawbah (none)
  const hasBasmala = (s) => s !== 1 && s !== 9;
  function ayatOf(s) {
    if (surahData[s] && surahData[s].__l) return Promise.resolve(surahData[s].__l);
    return Promise.all([loadSurah(s), hasBasmala(s) ? loadSurah(1) : null]).then(([v, f]) => {
      const l = [f ? f[0] : undefined].concat(v);
      if (surahData[s]) surahData[s].__l = l;
      return l;
    });
  }
  // words [a, b) of an ayah, put together from its pieces
  function packed(Ay, a, b) {
    const n = Ay.w.length, F = Ay.F;
    if (a === 0 && b === n) return F;
    if (b - a === 1) { const e = Ay.E[a]; return { ph: e.ph, sp: e.sp, u: e.u.map((x) => [x[0], x[1], x[2], 0].concat(x.slice(4))) }; }
    const sa = Ay.S[a], tb = Ay.T[b - 1];
    const m0 = F.sp[a + 1][0], m1 = F.sp[b - 1][0];
    const la = sa.ph.length, mid = F.ph.slice(m0, m1), me = la + mid.length;
    const ph = sa.ph + mid + tb.ph;
    const sp = [[0, la]].concat(F.sp.slice(a + 1, b - 1).map(([x, y]) => [x - m0 + la, y - m0 + la]), [[me, me + tb.ph.length]]);
    const W = b - a;
    const mp = (p) => (p < m0 ? Math.max(0, la - (m0 - p)) : p <= m1 ? la + p - m0 : Math.min(ph.length, me + p - m1));
    const u = sa.u.map((x) => [x[0], x[1], x[2], 0].concat(x.slice(4)));
    const lastEnd = b === n ? F.ph.length : F.sp[b - 1][1] - m1;
    for (const x of F.u) {
      const s = x[0], e = x[1], w = x[3];
      if ((e <= m0 && w === a) || (s >= m1 && w === b - 1)) continue;
      if (e <= m0 && w < a) continue;
      if (s >= m1 && w > b - 1) continue;
      if ((w < a || w > b - 1) && !(s < m1 && e > m0)) continue;
      if (e <= m0 && w !== a) continue;
      if (s >= m1 + lastEnd) continue;
      const ns = mp(s), ne = mp(e);
      if (ne <= ns) continue;
      u.push([ns, ne, x[2], Math.min(Math.max(w - a, 0), W - 1)].concat(x.slice(4)));
    }
    tb.u.forEach((x) => u.push([x[0] + me, x[1] + me, x[2], W - 1].concat(x.slice(4))));
    u.sort((p, q) => (p[0] - q[0]) || (p[1] - q[1]));
    return { ph, sp, u };
  }
  function refOf(Ay, a, b) {
    const r = packed(Ay, a, b);
    return { words: Ay.w.slice(a, b), phonemes: r.ph, spans: r.sp.map((x) => x.slice()),
      units: r.u.map((u) => ({ s: u[0], e: u[1], kind: u[2], word: u[3], golden: u[4], allowed: u[5].slice(), rule: u[6], char: u[7] })), sf: [] };
  }
  // the phonetic script of words [a, b) of an ayah, quickly (for choosing
  // where a stretch ends: the ayah's own connected reading, the first word
  // as after a pause)
  function quickPh(Ay, a, b) {
    if (b - a === 1) return Ay.E[a].ph;
    const F = Ay.F, m0 = F.sp[a + 1][0], m1 = b === Ay.w.length ? F.ph.length : F.sp[b - 1][1];
    return Ay.S[a].ph + F.ph.slice(m0, m1);
  }

  // edit distance of the heard script to every prefix of exp (one table)
  function prefixCosts(exp, heard) {
    const m = heard.length;
    let row = new Int32Array(m + 1);
    for (let j = 0; j <= m; j++) row[j] = j;
    const out = new Int32Array(exp.length + 1);
    out[0] = m;
    for (let i = 1; i <= exp.length; i++) {
      const nr = new Int32Array(m + 1); nr[0] = i;
      const c = exp[i - 1];
      for (let j = 1; j <= m; j++) {
        const v = row[j - 1] + (heard[j - 1] === c ? 0 : 1);
        const a = row[j] + 1, b = nr[j - 1] + 1;
        nr[j] = v < a ? (v < b ? v : b) : (a < b ? a : b);
      }
      row = nr; out[i] = row[m];
    }
    return out;
  }
  // The same, for a reader who goes back: a word begun and left («يَحكُ…
  // يَحكُم»), or a few words said again to put them right, without a pause.
  // At any moment the reading may return to the beginning of an earlier word
  // (starts[i]: a word begins at exp[i]), which costs a little (GO_BACK), so
  // it is only seen where at least two sounds really are said again.
  // path: also tells where he went back: [{ j, s, i }] - at heard[j], having
  // reached exp[i], he returned to exp[s].
  const GO_BACK = 1.5;
  function backCosts(exp, starts, heard, path) {
    const n = exp.length, m = heard.length;
    let P = new Float32Array(n + 1);
    for (let i = 0; i <= n; i++) P[i] = i;
    const op = path ? new Uint8Array((n + 1) * (m + 1)) : null, from = path ? new Map() : null;
    if (op) for (let i = 1; i <= n; i++) op[i] = 2;
    for (let j = 1; j <= m; j++) {
      const N = new Float32Array(n + 1), c = heard[j - 1], o = j * (n + 1);
      N[0] = P[0] + 1; if (op) op[o] = 1;
      for (let i = 1; i <= n; i++) {
        let v = P[i - 1] + (exp[i - 1] === c ? 0 : 1), k = 0;
        if (P[i] + 1 < v) { v = P[i] + 1; k = 1; }
        if (N[i - 1] + 1 < v) { v = N[i - 1] + 1; k = 2; }
        N[i] = v; if (op) op[o + i] = k;
      }
      if (j < m) {
        let mn = Infinity, mi = -1, any = false;
        const back = [];
        for (let i = n; i >= 0; i--) {
          if (starts[i] && mn + GO_BACK < N[i]) { back.push([i, mn + GO_BACK, mi]); any = true; }
          if (N[i] < mn) { mn = N[i]; mi = i; }
        }
        if (any) {
          for (const [i, v, src] of back) { N[i] = v; if (op) { op[o + i] = 3; from.set(o + i, src); } }
          for (let i = 1; i <= n; i++) if (N[i - 1] + 1 < N[i]) { N[i] = N[i - 1] + 1; if (op) op[o + i] = 2; }
        }
      }
      P = N;
    }
    if (!path) return P;
    let i = n, j = m;
    while (i > 0 || j > 0) {
      const at = j * (n + 1) + i, k = op[at];
      if (k === 3) { const src = from.get(at); path.unshift({ j, s: i, i: src }); i = src; }
      else if (k === 2) i--;
      else if (k === 1) j--;
      else { i--; j--; }
    }
    return P;
  }
  // for choosing where a stretch is (not for judging it): madd lengths,
  // ghunnah / ikhfa / qalqalah marks and the like don't count
  const sq = (t) => t.replace(/[ڇؙۜـ۪]/g, '').replace(/ں/g, 'ن').replace(/۾/g, 'م').replace(/ٲ/g, 'ا').replace(/([اۥۦ])\1+/g, '$1');
  // where each sound of sq(t) is in t
  function sqAt(t) {
    const at = []; let last = '';
    for (let i = 0; i < t.length; i++) {
      const c = sq(t[i]); if (!c) continue;
      if (c === last && 'اۥۦ'.includes(c)) continue;
      at.push(i); last = c;
    }
    return at;
  }
  // the words of a reference by where they begin in sq(its script): place -> word
  function wordStarts(ref) {
    const at = sqAt(ref.phonemes), out = [];
    ref.spans.forEach(([x], k) => { let i = 0; while (i < at.length && at[i] < x) i++; if (i < at.length) out[i] = k; });
    return out;
  }
  const ISTIADHA = 'ءَعُوذُبِللَااهِمِنَششَيطَاانِررَجِۦۦم';

  // the ayat on the screen now (the basmala over a surah as its ayah 0), in order
  function visibleAyat() {
    const wrap = document.querySelector(document.body.classList.contains('layout-free') || (typeof layoutMode !== 'undefined' && layoutMode === 'free') ? '#freeScrollWrap' : '#vScrollWrap');
    if (!wrap) return [];
    const vr = wrap.getBoundingClientRect();
    const seen = new Set(), out = [];
    wrap.querySelectorAll('.ayah-seg, .qbsm[data-surah], .qcombo[data-surah] .cbsm').forEach((el) => {
      if (el.closest('#swipeOverlay')) return;
      const r = el.getBoundingClientRect();
      if (!r.height || r.bottom < vr.top || r.top > vr.bottom || r.right < vr.left || r.left > vr.right) return;
      let sN, aN;
      if (el.classList.contains('ayah-seg')) { sN = parseInt(el.dataset.surah, 10); aN = parseInt(el.dataset.ayah, 10); }
      else { sN = parseInt(el.closest('[data-surah]').dataset.surah, 10); aN = 0; if (!hasBasmala(sN)) return; }
      const k = sN + ':' + aN;
      if (!sN || seen.has(k)) return;
      seen.add(k); out.push({ s: sN, a: aN });
    });
    return out;
  }
  // Which words a stretch of reading was: any run of words of the text on
  // the screen (an ayah, part of one, one word, running on into the ayah
  // after it), in any order from one stretch to the next - read again, an
  // ayah before, one after; within the stretch the words keep their order.
  async function placeStretch(heard) {
    const h = sq(heard);
    const vis = visibleAyat();
    if (!vis.length) return null;
    const lists = {};
    for (const v of vis) if (!lists[v.s]) lists[v.s] = await ayatOf(v.s);
    let best = null, bestB = null;      // bestB: allowing for words said again
    const maxLen = Math.round(h.length * 1.7) + 12;
    // (the same words in two places - the basmala, «ٱلرَّحۡمَٰنِ ٱلرَّحِيمِ» -
    // go to the one nearer the last stretch)
    const lastI = lastAt ? vis.findIndex((v) => v.s === lastAt.s && v.a === lastAt.a) : -1;
    for (let vi = 0; vi < vis.length; vi++) {
      const v = vis[vi];
      const L = lists[v.s], nA = L.length - 1;
      if (!L[v.a]) continue;
      const near = lastI < 0 ? 0 : Math.abs(vi - lastI) * 0.001;
      for (let w0 = 0; w0 < L[v.a].w.length; w0++) {
        // the words from here on, ayah by ayah (into the next two at most),
        // as one script; a prefix of it ending at a word's end stands for a
        // stretch ending there
        let exp = '';
        const ends = [];
        for (let a = v.a, from = w0; a <= Math.min(nA, v.a + 2) && exp.length < maxLen; a++, from = 0) {
          const Ay = L[a]; if (!Ay) break;
          const n = Ay.w.length, F = Ay.F;
          const base = exp.length;
          const whole = quickPh(Ay, from, n);
          const la = Ay.S[from] ? Ay.S[from].ph.length : whole.length;
          for (let k = from + 1; k <= n; k++) {
            const end = k === n ? whole.length : (k === from + 1 ? la : la + F.sp[k - 1][1] - F.sp[from + 1][0]);
            ends.push([base + end, a, k]);
          }
          exp += whole;
        }
        const sexp = sq(exp), cost = prefixCosts(sexp, h);
        const starts = []; starts[0] = true;
        const at = ends.map(([len]) => { const x = Math.min(cost.length - 1, sq(exp.slice(0, len)).length); starts[x] = true; return x; });
        const costB = backCosts(sexp, starts, h);
        ends.forEach(([, ea, ek], q) => {
          const c = cost[at[q]] + near, cb = costB[at[q]] + near;
          if (!best || c < best.c) best = { c, s: v.s, a0: v.a, w0, ea, ek };
          if (!bestB || cb < bestB.c) bestB = { c: cb, s: v.s, a0: v.a, w0, ea, ek };
        });
      }
    }
    if (!best) return null;
    // the exact reading of the best few ends, the last word as stopped on
    const settle = (best, back) => {
      const L = lists[best.s], nA = L.length - 1;
      const exact = (a0, w0, ea, ek) => {
        const parts = [];
        for (let a = a0; a <= ea; a++) {
          const Ay = L[a];
          const from = a === a0 ? w0 : 0, to = a === ea ? ek : Ay.w.length;
          if (to > from) parts.push({ a, from, to, ref: refOf(Ay, from, to) });
        }
        return parts;
      };
      let pick = null;
      for (let dk = -1; dk <= 1; dk++) {
        let ea = best.ea, ek = best.ek + dk;
        if (ek < 1) { if (ea - 1 < best.a0) continue; ea -= 1; ek = L[ea].w.length; }
        if (ek > L[ea].w.length) { if (ea + 1 > nA || !L[ea + 1]) continue; ea += 1; ek = 1; }
        if (ea === best.a0 && ek <= best.w0) continue;
        const parts = exact(best.a0, best.w0, ea, ek);
        const exp = sq(parts.map((p) => p.ref.phonemes).join(''));
        let c, cuts = [];
        if (back) {
          const starts = wordStarts(E().join(parts.map((p) => [p.ref, p.from])));
          c = backCosts(exp, starts.map((k) => k !== undefined), h, cuts)[exp.length];
        } else c = E().distance(exp, h);
        if (!pick || c < pick.c) pick = { c, parts, ea, ek, cuts };
      }
      return pick && { c: pick.c, cost: pick.c / Math.max(1, h.length), s: best.s, parts: pick.parts, end: { a: pick.ea, k: pick.ek }, cuts: pick.cuts };
    };
    const plain = settle(best, false);
    // read again: only where that explains what was heard clearly better, and well
    if (bestB && plain && bestB.c < Math.min(best.c, plain.c) - 0.4) {
      const again = settle(bestB, true);
      if (again && again.cuts.length && again.c < plain.c - 0.4 && again.cost <= 0.3) return again;
    }
    return plain;
  }

  // The lam: always light (tarqiq), except the lam of the divine name after
  // a fatha or a damma, or with the reading begun on the name (its hamzat
  // al-wasl is then read with a fatha): heavy (tafkhim). Judged from the
  // model's heavy / light head over the frames of the heard lam; a remark
  // only when the head clearly says the opposite (as the old trainer did:
  // al-Husary's heavy lams of «الله» came out at 0.69 and 0.77).
  function lamWanted(ph, i, word) {
    // the divine name's lam: a word spelt with «لله», and there a doubled
    // lam, a fatha and the long alif before the ha («للَاا…ه»)
    if (!/لله/.test((word || '').replace(/[^\u0621-\u064A\u0671]/g, '').replace(/\u0671/g, 'ا'))) return 0;
    if (!/^لل[َ]?ا+ه/.test(ph.slice(i, i + 12))) return 0;
    let j = i - 1;
    while (j >= 0 && /[ٲ]/.test(ph[j])) j--;
    if (j < 0) return 1;                         // begun on the name
    return /[َُاۥ]/.test(ph[j]) ? 1 : 0;           // after a fatha or a damma (and their long vowels)
  }
  function lamNotes(ref, heard, frames, tf) {
    const out = ref.words.map(() => []);
    if (!tf || !frames || frames.length !== heard.length) return out;
    const T = tf.length / 4, ph = ref.phonemes, bd = E().boundaries(ph, heard);
    for (let i = 0; i < ph.length; i++) {
      if (ph[i] !== 'ل' || ph[i - 1] === 'ل') continue;
      let e = i; while (ph[e] === 'ل') e++;
      const wi = ref.spans.findIndex(([x, y]) => x <= i && i < y);
      const want = lamWanted(ph, i, wi >= 0 ? ref.words[wi] : '');
      const hs = bd[i], he = bd[e];
      if (he <= hs || heard.slice(hs, he).indexOf('ل') < 0) continue;   // a wrong letter is already a remark
      const a = frames[hs], z = Math.min(T, Math.max(a + 1, he < frames.length ? frames[he] : frames[he - 1] + 4));
      let heavy = 0, light = 0, peak = 0;
      for (let t = a; t < z; t++) {
        const pb = Math.exp(tf[t * 4]), pm = Math.exp(tf[t * 4 + 1]) + Math.exp(tf[t * 4 + 3]), pr = Math.exp(tf[t * 4 + 2]);
        heavy += pm; light += pr; peak = Math.max(peak, 1 - pb);
      }
      if (peak < 0.3 || heavy + light <= 0) continue;
      const share = heavy / (heavy + light);
      if (want ? share >= 0.3 : share <= 0.7) continue;
      const w = ref.spans.findIndex(([x, y]) => x <= i && i < y);
      if (w < 0) continue;
      out[w].push({ rule: 'lam', severity: 'jali', pos: i,
        msg: want ? 'لام لفظ الجلالة: رُقّقت، والصواب تفخيمها (بعد فتح أو ضم)' : 'اللام: فُخّمت، والصواب ترقيقها' });
    }
    return out;
  }
  // the remarks kept: what makes a reading acceptable
  const KEEP = new Set(['letter', 'vowel', 'vowel_added', 'dropped', 'added', 'word', 'shadda', 'idgham', 'iqlab', 'madd_letter', 'lam']);
  function keepNote(n) {
    if (n.rule === 'NormalMaddRule' && /محذوف/.test(n.msg)) { n.msg = 'سقط حرف المد'; return true; }
    if (n.rule === 'iqlab') n.msg = 'إقلاب: نطقتَ النون، والصواب قلبها ميمًا';
    return KEEP.has(n.rule);
  }

  // Every word of a stretch with what was wrong in it. Where the reader went
  // back, each going is judged on its own, and a word counts as it was read
  // the last time: what was left or said again is passed over.
  function judgeWords(h, place, owner, L) {
    const eng = E(), out = new Array(owner.length).fill(null);
    const whole = eng.join(place.parts.map((p) => [p.ref, p.from]));
    const goes = [];
    if (place.cuts && place.cuts.length) {
      const starts = wordStarts(whole), at = sqAt(h.heard);
      const wordAt = (i) => { let k = 0; for (let x = 0; x < i; x++) if (starts[x] !== undefined) k = starts[x]; return k; };
      let w = 0, j = 0;
      for (const c of place.cuts) { goes.push({ w, z: wordAt(c.i) + 1, j, e: at[c.j] }); w = starts[c.s]; j = at[c.j]; }
      goes.push({ w, z: owner.length, j, e: h.heard.length });
    } else goes.push({ w: 0, z: owner.length, j: 0, e: h.heard.length });
    let until = Infinity;
    for (let g = goes.length - 1; g >= 0; g--) {
      const { w, z, j, e } = goes[g];
      const stop = Math.min(z, until);          // the words from here on were read again later
      until = Math.min(until, w);
      if (stop <= w) continue;
      let ref = whole;
      if (goes.length > 1) {
        const parts = [];
        for (let k = w; k < z;) { const [a, u] = owner[k]; let q = k; while (q < z && owner[q][0] === a) q++; parts.push([refOf(L[a], u, u + q - k), u]); k = q; }
        ref = eng.join(parts);
      }
      const cut = (v) => (v ? v.slice(j, e) : v);
      const heard = h.heard.slice(j, e), frames = cut(h.frames);
      const res = eng.listen(ref, heard, { heardProbs: cut(h.probs), minProb: 0.3, minProbJali: 0.7, heardTimes: cut(h.times), strict: true, shar: true });
      const lams = lamNotes(ref, heard, frames, h.tf), bd = eng.boundaries(ref.phonemes, heard);
      for (let k = w; k < stop; k++) {
        const x = k - w, sp = ref.spans[x] || [0, 0];
        if (!res[x]) continue;
        out[k] = { notes: res[x].notes.concat(lams[x] || []).filter(keepNote), heard: heard.slice(bd[sp[0]], bd[sp[1]]), want: ref.phonemes.slice(sp[0], sp[1]) };
      }
    }
    return out;
  }
  // a last word left unfinished, until it is read again or the reading goes on
  // without it (or stops)
  let unfinished = null, voiceNow = false;
  function dropUnfinished() { if (unfinished) clearTimeout(unfinished.t); unfinished = null; }
  function holdUnfinished(key, er) {
    dropUnfinished();
    const look = () => {
      if (voiceNow || working || queue.length) { unfinished.t = setTimeout(look, 700); return; }
      errors.set(key, er); unfinished = null; paint();
    };
    unfinished = { key, er, t: setTimeout(look, 3500) };
  }

  // ---- Back takes a red line away ----
  // Once a word's box has been opened, its line is a step of Back beneath the
  // box: the first Back (or the arrow) closes the box, the next one takes the
  // line under that word away.
  const lineLayers = new Map();
  function clearError(key) {
    errors.delete(key);
    const fn = lineLayers.get(key);
    if (fn) { lineLayers.delete(key); try { dropBackLayer(fn); } catch (e) { /* ignore */ } }
  }
  function armLine(key) {
    let fn = lineLayers.get(key);
    if (!fn) {
      fn = () => {
        lineLayers.delete(key);
        const er = errors.get(key);
        errors.delete(key); paint();
        // a line on a page no longer in view goes too, but Back does what it
        // would have done without it
        if (er && visibleAyat().some((v) => v.s === er.s && v.a === er.a)) return;
        const below = backLayerStack[backLayerStack.length - 1];
        if (below) { dropBackLayer(below); below(); }
      };
      fn.tjLine = true;
      lineLayers.set(key, fn);
      pushBackLayer(fn);
    } else {
      const i = backLayerStack.lastIndexOf(fn);
      if (i !== -1) { backLayerStack.splice(i, 1); backLayerStack.push(fn); }
    }
    const b = backLayerStack.lastIndexOf(boxLayer);      // (another word's box was showing)
    if (b !== -1) { backLayerStack.splice(b, 1); backLayerStack.push(boxLayer); }
  }

  async function judge(seg) {
    const h = seg._h || await hear(seg.audio);
    if (!h.heard || h.heard.length < 2) return;
    const place = await placeStretch(h.heard);
    // (shown on the status line for now, to see how well what is heard
    // matches the text on the reader's own phone)
    lastMatch = place ? Math.max(0, Math.round((1 - place.cost) * 100)) : 0;
    lastHeard = h.heard;
    // a short stretch (a word or two) must match closely - a cough or a
    // stray sound is short too and would otherwise find some word
    const hl = sq(h.heard).length;
    const thr = hl < 8 ? 0.2 : hl < 16 ? 0.34 : 0.5;
    if (!place || place.cost > thr) {
      // anything else not made out is taken as read correctly, quietly
      status(''); return;
    }
    // which ayah each word of the stretch belongs to
    const owner = [];
    place.parts.forEach((p) => { for (let k = p.from; k < p.to; k++) owner.push([p.a, k]); });
    const judged = judgeWords(h, place, owner, await ayatOf(place.s));
    // The red lines stay until put right: a word of this stretch read well
    // loses its line, one read wrongly gets (or keeps) one; words not in
    // this stretch keep theirs. (A cough or any other sound that isn't the
    // text changes nothing.) The box goes with × or back, or once the last
    // red word has been put right.
    const hadErrors = errors.size;
    const seenNow = new Set();
    let held = null;
    judged.forEach((w, k) => {
      if (!w || !owner[k]) return;
      if (lastForced && k === 0) return;                         // the word cut off before
      if (seg.forced && k === owner.length - 1) return;          // the word cut off now
      const [a, u] = owner[k];
      const key = place.s + ':' + a + ':' + u;
      seenNow.add(key);
      if (!w.notes.length) { clearError(key); return; }
      const er = { s: place.s, a, u, notes: w.notes, heard: w.heard };
      // the last word left unfinished: he may be about to say it again, so it
      // waits for what comes next
      const x = sq(w.heard), y = sq(w.want);
      if (k === owner.length - 1 && x.length < y.length && y.startsWith(x)) held = [key, er];
      else errors.set(key, er);
    });
    if (unfinished) {
      if (!seenNow.has(unfinished.key)) errors.set(unfinished.key, unfinished.er);
      dropUnfinished();
    }
    if (held) holdUnfinished(held[0], held[1]);
    if (hadErrors && !errors.size && box) closeBox(true);
    lastForced = !!seg.forced;
    lastAt = { s: place.s, a: place.end.a };
    paint();
    status('');
  }
  async function work() {
    if (working) return;
    working = true;
    try {
      while (queue.length && on) {
        const seg = queue.shift();
        try { await ensureModel(); } catch (e) { status((e && e.message) || 'تعذّر تجهيز نموذج الاستماع', true); queue.length = 0; break; }
        try { await judge(seg); } catch (e) { status('حدث خطأ أثناء التحليل: ' + ((e && e.message) || e), true); }
      }
    } finally { working = false; }
  }

  // ---------------- the microphone: stretches of reading between pauses ----------------
  async function startMic() {
    if (mic) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true } });
    const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const rate = ctx.sampleRate;
    const FR = Math.round(rate * 0.02);     // 20 ms frames
    let floor = 0.004, cur = [], speech = 0, silent = 0, started = false, pre = [], cleared = false;
    const frames = [];
    let acc = new Float32Array(0);
    proc.onaudioprocess = (ev) => {
      const inp = ev.inputBuffer.getChannelData(0);
      // the app's own voice (a word played from the box, a recitation) is not the reader's
      if (appSounding()) { acc = new Float32Array(0); started = false; cur = []; speech = 0; silent = 0; pre = []; voiceNow = false; ev.outputBuffer.getChannelData(0).fill(0); return; }
      const all = new Float32Array(acc.length + inp.length); all.set(acc); all.set(inp, acc.length);
      let o = 0;
      for (; o + FR <= all.length; o += FR) {
        const f = all.slice(o, o + FR);
        let e = 0; for (let i = 0; i < FR; i++) e += f[i] * f[i];
        const rms = Math.sqrt(e / FR);
        const loud = rms > Math.max(0.012, floor * 3.2);
        if (!loud) floor = floor * 0.97 + rms * 0.03; else floor = Math.min(floor * 1.002, 0.05);
        if (!started) {
          pre.push(f); if (pre.length > 15) pre.shift();     // 300 ms before the voice
          speech = loud ? speech + 1 : 0;
          if (speech >= 3) { started = true; cur = pre.slice(); pre = []; silent = 0; cleared = false; }
        } else {
          cur.push(f);
          silent = loud ? 0 : silent + 1;
          const len = cur.length * 0.02;
          // a pause of 0.36 s ends the stretch (each stretch is judged as soon
          // as it ends, even a single word); one over 24 s is cut at the next
          // quiet moment (at 26 s anyway)
          const cut = silent >= 18 || (len > 24 && !loud) || len > 26;
          if (cut) {
            const forced = silent < 18;
            const keep = forced ? cur : cur.slice(0, cur.length - Math.max(0, silent - 10));
            if (keep.length * 0.02 >= 0.3) {
              const audio = new Float32Array(keep.length * FR);
              keep.forEach((x, i) => audio.set(x, i * FR));
              queue.push({ audio: rate === 16000 ? audio : resample(audio, rate), forced });
              status('جارٍ التحقق…');
              work();
            }
            started = false; cur = []; speech = 0; silent = 0;
          }
        }
      }
      acc = all.slice(o); voiceNow = started;
      ev.outputBuffer.getChannelData(0).fill(0);
    };
    src.connect(proc); proc.connect(ctx.destination);
    mic = { stream, ctx, src, proc };
  }
  let muteUntil = 0;
  function appSounding() {
    if (Date.now() < muteUntil) return true;
    try { if (typeof wbwAudio !== 'undefined' && !wbwAudio.paused) { muteUntil = Date.now() + 500; return true; } } catch (e) { /* ignore */ }
    for (const a of document.querySelectorAll('audio')) if (!a.paused) { muteUntil = Date.now() + 500; return true; }
    return false;
  }
  function resample(x, rate) {
    const n = Math.round(x.length * 16000 / rate), y = new Float32Array(n);
    for (let i = 0; i < n; i++) { const t = i * rate / 16000, k = Math.floor(t), f = t - k; y[i] = (x[k] || 0) * (1 - f) + (x[k + 1] || 0) * f; }
    return y;
  }
  function stopMic() {
    if (!mic) return;
    try { mic.proc.disconnect(); mic.src.disconnect(); } catch (e) { /* ignore */ }
    mic.stream.getTracks().forEach((t) => t.stop());
    try { mic.ctx.close(); } catch (e) { /* ignore */ }
    mic = null; voiceNow = false;
  }

  // ---------------- on the page: red lines under the words ----------------
  // app word index -> the reference's word (they differ only where the app
  // writes «يَآ ءَادَمُ» as two words)
  function refIndexOf(Ay, appIdx) { return Ay && Ay.m ? Ay.m[appIdx] : appIdx; }
  function appIndicesOf(Ay, u) {
    if (!Ay || !Ay.m) return [u];
    const out = []; Ay.m.forEach((v, i) => { if (v === u) out.push(i); }); return out;
  }
  const ayahRec = (s, a) => { const d = surahData[s]; return d && d.__l ? d.__l[a] || null : null; };
  function rememberLoaded(s) { ayatOf(s).catch(() => {}); }
  function paint() {
    if (!window.CSS || !CSS.highlights || typeof Highlight === 'undefined') return;
    const hl = new Highlight();
    errors.forEach((er) => {
      const Ay = ayahRec(er.s, er.a);
      const want = new Set(appIndicesOf(Ay, er.u));
      const sel = er.a === 0 ? '.qbsm[data-surah="' + er.s + '"], .qcombo[data-surah="' + er.s + '"] .cbsm'
        : '.ayah-seg[data-surah="' + er.s + '"][data-ayah="' + er.a + '"]';
      document.querySelectorAll(sel).forEach((el) => {
        if (el.closest('#swipeOverlay')) return;
        const wo = parseInt(el.dataset.wo || '0', 10) || 0;
        wbwTokensOf(el).forEach((tok, k) => { if (want.has(wo + k)) hl.add(wbwRangeOf(tok)); });
      });
    });
    CSS.highlights.set('tj-err', hl);
  }
  let paintTimer = 0;

  // ---------------- the box that says what was wrong ----------------
  function readable(t) {
    return (t || '').replace(/ۥ/g, 'و').replace(/ۦ/g, 'ي').replace(/ں/g, 'ن').replace(/۾/g, 'م').replace(/ٲ/g, 'ا').replace(/[ڇـؙ۪ۜ]/g, '').replace(/^[َُِ]+/, '');
  }
  function closeBox(drop) {
    if (!box) return;
    box.remove(); box = null; boxKey = null;
    if (drop) { try { dropBackLayer(boxLayer); } catch (e) { /* ignore */ } }
  }
  function boxLayer() { closeBox(false); }
  function playWord(er, appIdx) {
    muteUntil = Date.now() + 1200;
    try {
      if (typeof wbwStop === 'function') wbwStop();
      // (a surah's basmala is read as al-Fatiha's first ayah)
      wbwToken++; wbwPending = [er.a === 0 ? { surah: 1, ayah: 1, idx: appIdx, range: null } : { surah: er.s, ayah: er.a, idx: appIdx, range: null }];
      wbwPlayGroup(wbwToken);
    } catch (e) { /* ignore */ }
  }
  function showBox(er, rect) {
    const had = !!box;
    if (box) box.remove();
    box = document.createElement('div');
    box.id = 'tjBox';
    const Ay = ayahRec(er.s, er.a);
    const word = Ay ? Ay.w[er.u] : '';
    box.innerHTML = '<button class="tjBoxX" aria-label="إغلاق">×</button><div class="tjBoxWord"></div><div class="tjBoxWhere"></div><div class="tjBoxNotes"></div><div class="tjBoxHeard"></div><div class="tjBoxHint">انقر الكلمة لتسمعها</div>';
    box.querySelector('.tjBoxWord').textContent = word;
    box.querySelector('.tjBoxWhere').textContent = er.a === 0 ? 'البسملة في أول سورة ' + SNAME(er.s) : 'سورة ' + SNAME(er.s) + '، الآية ' + A(er.a);
    const ul = box.querySelector('.tjBoxNotes');
    er.notes.forEach((n) => { const d = document.createElement('div'); d.textContent = '• ' + n.msg; ul.appendChild(d); });
    box.querySelector('.tjBoxHeard').textContent = 'سمعتُ: ' + (readable(er.heard) || '—');
    document.body.appendChild(box);
    // under the word, or over it when there is no room below
    const bw = box.offsetWidth, bh = box.offsetHeight;
    const vw = window.innerWidth, vh = window.innerHeight;
    let top = rect.bottom + 8;
    if (top + bh > vh - 8) top = Math.max(8, rect.top - bh - 8);
    const left = Math.min(vw - bw - 8, Math.max(8, (rect.left + rect.right) / 2 - bw / 2));
    if (!document.body.classList.contains('landscape-lock')) { box.style.top = top + 'px'; box.style.left = left + 'px'; }
    else { box.style.top = '50%'; box.style.left = '50%'; box.style.transform = 'translate(-50%,-50%)'; }
    boxKey = er.s + ':' + er.a + ':' + er.u;
    try { armLine(boxKey); } catch (e) { /* ignore */ }
    if (!had) { try { pushBackLayer(boxLayer); } catch (e) { /* ignore */ } }
    box.querySelector('.tjBoxX').addEventListener('click', (e) => { e.stopPropagation(); closeBox(true); });
    // moved anywhere with a finger
    let drag = null;
    box.addEventListener('touchstart', (e) => {
      if (e.target.closest('.tjBoxX') || e.touches.length !== 1) return;
      // (in the page's own terms: turned sideways the whole page is rotated)
      const lp = (x, y) => (typeof localPoint === 'function' ? localPoint(x, y) : { x, y });
      const p0 = lp(e.touches[0].clientX, e.touches[0].clientY);
      const l0 = box.offsetLeft, t0 = box.offsetTop;
      box.style.transform = ''; box.style.left = l0 + 'px'; box.style.top = t0 + 'px';
      drag = { lp, x: p0.x, y: p0.y, l: l0, t: t0 };
      e.stopPropagation();
    }, { passive: true });
    box.addEventListener('touchmove', (e) => {
      if (!drag) return;
      const t = drag.lp(e.touches[0].clientX, e.touches[0].clientY);
      const W = document.body.clientWidth || window.innerWidth, H = document.body.clientHeight || window.innerHeight;
      const l = Math.min(W - 40, Math.max(40 - box.offsetWidth, drag.l + t.x - drag.x));
      const tp = Math.min(H - 40, Math.max(0, drag.t + t.y - drag.y));
      box.style.left = l + 'px'; box.style.top = tp + 'px';
      e.preventDefault(); e.stopPropagation();
    }, { passive: false });
    box.addEventListener('touchend', (e) => { drag = null; e.stopPropagation(); });
  }

  // ---------------- the status line ----------------
  function status(t, err) {
    if (!pill) return;
    let txt = t;
    if (!txt) txt = (mic ? 'يستمع — اقرأ ما تشاء من النص الظاهر' : 'جارٍ التجهيز…') + (lastMatch !== null ? ' · مطابقة آخر مقطع ' + A(lastMatch) + '٪' : '');
    pill.textContent = 'تصحيح القراءة: ' + txt;
    pill.classList.toggle('err', !!err);
    // just under the gold bar (upright)
    const bar = document.getElementById('floatingFrameBar');
    if (bar && !document.body.classList.contains('landscape-lock')) {
      const r = bar.getBoundingClientRect();
      if (r.height) pill.style.top = Math.round(r.bottom + 6) + 'px';
    }
  }

  // ---------------- switching on and off; taps ----------------
  function setOn(v) {
    if (v === on) return;
    on = v;
    document.body.classList.toggle('tj-live', on);
    if (on) {
      pill = document.createElement('div'); pill.id = 'tjPill';
      document.body.appendChild(pill);
      status('');
      openMic(); prefetchVisible();
      let seen = false;
      try { seen = store.get('tj-notice') === '1'; } catch (e) { /* ignore */ }
      if (!seen) {
        const n = document.createElement('div'); n.id = 'tjNotice';
        n.innerHTML = '<div class="tjNoticeCard"><div class="tjNoticeTitle">تنبيه قبل الاستعمال</div><div class="tjNoticeText"></div><button>فهمت</button></div>';
        n.querySelector('.tjNoticeText').textContent = NOTICE;
        n.querySelector('button').addEventListener('click', () => { n.remove(); try { store.set('tj-notice', '1'); } catch (e) { /* ignore */ } });
        document.body.appendChild(n);
      } else toast('تصحيح القراءة مفعّل: اقرأ ما تشاء من النص الظاهر');
      ensureModel().then(() => status(''), (e) => status((e && e.message) || 'تعذّر تجهيز نموذج الاستماع', true));
      clearInterval(paintTimer); paintTimer = setInterval(() => { if (errors.size) paint(); prefetchVisible(); }, 1200);
    } else {
      stopMic(); queue.length = 0;
      dropUnfinished(); voiceNow = false;
      closeBox(true);
      [...lineLayers.keys()].forEach(clearError);
      errors.clear(); paint();
      clearInterval(paintTimer);
      if (pill) { pill.remove(); pill = null; }
      toast('أُوقف تصحيح القراءة');
    }
  }
  // a tap on the text while it is on: true when it was used here
  function onTextTap(target) {
    if (!on) return false;
    const pt = typeof wbwTapPt !== 'undefined' ? wbwTapPt : null;
    let hit = target && pt ? wbwWordAt(target, pt.x, pt.y) : null;
    // the basmala over a surah (al-Fatiha's own is its first ayah): ayah 0 of that surah
    const bas = target && target.closest ? target.closest('.qbsm, .cbsm') : null;
    const basS = bas ? parseInt((bas.closest('[data-surah]') || {}).dataset ? bas.closest('[data-surah]').dataset.surah : '0', 10) : 0;
    if (bas && basS && hasBasmala(basS)) hit = hit ? { surah: basS, ayah: 0, idx: hit.idx, range: hit.range } : null;
    if (hit) {
      const Ay = ayahRec(hit.surah, hit.ayah);
      const u = refIndexOf(Ay, hit.idx);
      const key = hit.surah + ':' + hit.ayah + ':' + u;
      const er = errors.get(key);
      if (er) {
        if (box && boxKey === key) playWord(er, hit.idx);
        else { const r = hit.range.getBoundingClientRect(); showBox(er, r); }
        return true;
      }
    }
    if (box) return true;       // while the box shows, only red words answer
    if (!mic) openMic();         // (if the microphone was refused or closed)
    return false;                // the rest of the text works as usual
  }
  function openMic() {
    startMic().then(() => status(''), (e) => status('تعذّر فتح الميكروفون. اسمح للتطبيق باستعماله من إعدادات الهاتف. (' + ((e && e.message) || e) + ')', true));
  }
  // the references of the surahs on the screen, fetched ahead
  function prefetchVisible() { const seen = {}; visibleAyat().forEach((v) => { if (!seen[v.s]) { seen[v.s] = 1; ayatOf(v.s).catch(() => {}); } }); }
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopMic(); else if (on) startMic().catch(() => {}); });
  window.TajweedLive = { toggle: () => setOn(!on), setOn, isOn: () => on, onTextTap, paint,
    // for tests: judge a heard script as if it had been read
    _test: { judgeHeard: (heard, forced) => judge({ _h: { heard, probs: null, times: null }, forced }),
      errors, loadSurah, refOf, rememberLoaded, placeStretch, visibleAyat, ayatOf } };
})();
