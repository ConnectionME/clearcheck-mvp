/* ClearCheck name matcher.
 * Runs fully in the browser: the name being checked never leaves the user's device.
 *
 * Pipeline for every name (query and list records):
 *   1. transliterate Arabic and Cyrillic to Latin, strip accents
 *   2. drop legal forms (LLC, FZE, Ltd...) and particles (al, el, bin, ibn...)
 *   3. tokenise; build a "skeleton" per token (consonants only, similar sounds merged)
 *      so Mohamed / Muhammad / محمد / Мухаммад all become "mhmd"
 *   4. score = order-independent token alignment (Jaro-Winkler on spelling and skeleton)
 *      + a joined-string comparison so "Abdulrahman" == "Abdul Rahman"
 *   5. date of birth (if given) raises or lowers the score
 */
(function (root) {
  "use strict";

  const AR = {
    "ا": "a", "أ": "a", "إ": "i", "آ": "a", "ٱ": "a", "ب": "b", "ت": "t", "ث": "th", "ج": "j", "ح": "h",
    "خ": "kh", "د": "d", "ذ": "dh", "ر": "r", "ز": "z", "س": "s", "ش": "sh", "ص": "s", "ض": "d",
    "ط": "t", "ظ": "z", "ع": "a", "غ": "gh", "ف": "f", "ق": "q", "ك": "k", "ل": "l", "م": "m",
    "ن": "n", "ه": "h", "و": "w", "ي": "y", "ى": "a", "ة": "a", "ء": "", "ئ": "y", "ؤ": "w",
    "پ": "p", "چ": "ch", "ژ": "zh", "گ": "g", "ک": "k", "ی": "y", "ـ": "",
  };
  const CY = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh", "з": "z", "и": "i",
    "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t",
    "у": "u", "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "y",
    "ь": "", "э": "e", "ю": "yu", "я": "ya", "і": "i", "ї": "yi", "є": "ye", "ґ": "g", "ў": "u",
  };

  const LEGAL = new Set(("llc fzco fze fz dmcc ltd limited inc incorporated corp corporation co company plc gmbh ag sa sarl srl bv nv " +
    "ooo zao oao pao ao jsc pjsc ojsc cjsc llp lp spa sas kft doo ad as oy ab est establishment " +
    "aktsionernoe aktsionernoye aktsionernogo akcionernoe obshchestvo obschestvo obshestvo obshchestva tovarishchestvo " +
    "zakrytoe zakrytoye otkrytoe otkrytoye publichnoe publichnoye nepublichnoe " +
    "ogranichennoy ogranichennoi otvetstvennostyu otvetstvennostiu unitarnoe unitarnoye gosudarstvennoe predpriyatie fgup mup gup " +
    "tov pp tdv ip chp " +
    "ооо зао оао пао ао").split(" "));
  // Particles and honorifics: ignored when aligning tokens.
  const PARTICLES = new Set("al el ul ad ar as at az ash bin ben ibn bint abd abu um umm de da di del van von der la le mr mrs ms dr sheikh shaikh".split(" "));
  // Abu/Abd/Umm carry meaning in kunyas ("Abu Saeed"), keep them only when they are glued: abdulrahman.

  const THRESHOLDS = { red: 0.9, yellow: 0.78, show: 0.7 };

  // Arabic / Russian legal-form words, removed before transliteration.
  const AR_LEGAL = /(^|\s)(شركة|مؤسسة|مجموعة|ش\.?م\.?م|ذ\.?م\.?م|ش\.?ذ\.?م\.?م|م\.?د\.?م\.?س)(?=\s|$)/g;

  function translit(s) {
    s = String(s || "").normalize("NFKC").replace(AR_LEGAL, " ");
    // Arabic definite article at the start of a word: "الراشدي" -> "al rashdy" (article split off).
    s = s.replace(/(^|\s)ال(?=[؀-ۿ]{2,})/g, "$1al ");
    s = s.replace(/[ً-ٰٟ]/g, ""); // Arabic diacritics (harakat)
    let out = "";
    for (const ch of s) {
      const lower = ch.toLowerCase();
      if (AR[ch] !== undefined) out += AR[ch];
      else if (CY[lower] !== undefined) out += CY[lower];
      else out += lower;
    }
    return out.normalize("NFD").replace(/[̀-ͯ]/g, "");
  }

  function skeleton(tok) {
    let s = tok
      .replace(/dzh|dj/g, "j").replace(/sch|shch/g, "s").replace(/kh/g, "h").replace(/gh/g, "g").replace(/sh/g, "s")
      .replace(/ch/g, "c").replace(/th/g, "t").replace(/dh/g, "d").replace(/zh/g, "z").replace(/ph/g, "f")
      .replace(/ts|tz/g, "c").replace(/ck/g, "k")
      .replace(/q|c(?=[aou]|$)/g, "k").replace(/x/g, "ks").replace(/v/g, "f").replace(/j/g, "j")
      .replace(/ee|ou|oo/g, "u");
    skeleton.head = s[0] || "";
    skeleton.len = s.length;
    s = s.replace(/[aeiouyw'`h]/g, (m, i) => (m === "h" && i === 0 ? "h" : ""));
    s = s.replace(/(.)\1+/g, "$1");
    return s;
  }

  function tokens(name) {
    // Dotted abbreviations are one token: "S.R.L." == "SRL", "S.A. de C.V." == "SA de CV".
    const raw = translit(name).replace(/\b(?:[a-z]\.){2,}/g, (m) => m.replace(/\./g, "")).replace(/[^a-z0-9\s-]/g, " ").replace(/-/g, " ").split(/\s+/).filter(Boolean);
    const toks = raw.filter((t) => !LEGAL.has(t) && !PARTICLES.has(t));
    let use = toks.length ? toks : raw;
    // Glued Arabic article: "Alketbi" == "Al Ketbi" == "Ketbi".
    use = use.map((t) => (/^(al|el)[^aeiouy]/.test(t) && t.length >= 6 ? t.slice(2) : t));
    return use.map((t) => { const s = skeleton(t); return { t, s, h: skeleton.head, l: skeleton.len }; });
  }

  function prep(name) {
    const toks = tokens(name);
    return { name, toks, joined: toks.map((x) => x.t).join(""), sorted: toks.map((x) => x.t).sort().join("") };
  }

  function jaroWinkler(a, b) {
    if (a === b) return 1;
    const la = a.length, lb = b.length;
    if (!la || !lb) return 0;
    const range = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
    const ma = new Array(la).fill(false), mb = new Array(lb).fill(false);
    let m = 0;
    for (let i = 0; i < la; i++) {
      const lo = Math.max(0, i - range), hi = Math.min(i + range + 1, lb);
      for (let j = lo; j < hi; j++) {
        if (!mb[j] && a[i] === b[j]) { ma[i] = mb[j] = true; m++; break; }
      }
    }
    if (!m) return 0;
    let tr = 0, k = 0;
    for (let i = 0; i < la; i++) {
      if (!ma[i]) continue;
      while (!mb[k]) k++;
      if (a[i] !== b[k]) tr++;
      k++;
    }
    const jaro = (m / la + m / lb + (m - tr / 2) / m) / 3;
    let p = 0;
    while (p < 4 && p < la && p < lb && a[p] === b[p]) p++;
    return jaro + p * 0.1 * (1 - jaro);
  }

  const PATRO = /(ovich|evich|ovych|evych|ovna|evna|ichna|ogly|kyzy)$/;

  function tokenSim(x, y) {
    // A patronymic (Viktorovna) is not the same name as a first name (Viktor).
    if (PATRO.test(x.t) !== PATRO.test(y.t)) return Math.min(0.7, jaroWinkler(x.t, y.t));
    let s = jaroWinkler(x.t, y.t);
    // Short tokens: Jaro-Winkler is too generous ("ywsf" vs "ywns"); allow at most one edit.
    if (s < 1 && Math.min(x.t.length, y.t.length) <= 5 && lev1(x.t, y.t) === false) s = Math.min(s, 0.8);
    if (s < 0.75 && x.t.length <= 2) return s; // initials / very short tokens
    if (x.s && x.s === y.s) s = Math.max(s, x.s.length >= 4 ? 0.95 : x.h === y.h && (x.s.length === 3 || (Math.abs(x.l - y.l) <= 1 || !/[aeiou].*[aeiou]/.test(x.t) || !/[aeiou].*[aeiou]/.test(y.t))) ? (x.s.length === 3 ? 0.93 : 0.88) : 0.84);
    else if (x.s.length >= 3 && y.s.length >= 3) s = Math.max(s, jaroWinkler(x.s, y.s) * 0.9);
    return s;
  }

  // true when a and b differ by at most one insertion, deletion, substitution or adjacent swap.
  function lev1(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (i === a.length || i === b.length) return true;
    const ra = a.slice(i + 1), rb = b.slice(i + 1);
    if (a.length === b.length) return ra === rb || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
    return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  }

  // Greedy best alignment between two token lists (order-independent).
  function align(q, c) {
    const pairs = [];
    for (let i = 0; i < q.length; i++) for (let j = 0; j < c.length; j++) pairs.push([tokenSim(q[i], c[j]), i, j]);
    pairs.sort((a, b) => b[0] - a[0]);
    const uq = new Set(), uc = new Set();
    let sum = 0;
    const matched = [];
    for (const [s, i, j] of pairs) {
      if (uq.has(i) || uc.has(j)) continue;
      uq.add(i); uc.add(j);
      const w = s >= 0.85 ? s : 0; // weak token similarity counts as a miss
      sum += w;
      matched.push(s);
    }
    return { sum, matched };
  }

  function nameScore(Q, C) {
    const q = Q.toks, c = C.toks;
    if (!q.length || !c.length) return 0;
    const { sum } = align(q, c);
    const candCov = sum / c.length;           // how much of the listed name is present in the query
    const queryCov = sum / q.length;          // how much of the query is explained by the listed name
    let s = 0.7 * candCov + 0.3 * queryCov;
    // Single-token listed names ("Ali") must not light up every query containing that token.
    if (c.length === 1 && q.length > 1) s *= 0.75;
    if (q.length === 1 && c.length > 1) s *= 0.8;
    // Every query token found in a longer listed name (Arab names often skip the father's name):
    // never lower than "possible match".
    // "Ramzan Kadyrov" vs "Ramzan Akhmatovich Kadyrov": patronymic / middle names missing in the query.
    if (q.length >= 2 && queryCov >= 0.95 && candCov >= 0.5) s = Math.max(s, 0.86 + 0.07 * candCov);
    // Long Arab names ("Hajjaj bin Fahd Hajjaj Muhammad Al-Ajmi") checked as first + last name only:
    // every query token is found and both the first and the last listed names match -> possible match.
    else if (q.length >= 2 && queryCov >= 0.9 && c.length >= 3) {
      const first = Math.max(...q.map((x) => tokenSim(x, c[0])));
      const last = Math.max(...q.map((x) => tokenSim(x, c[c.length - 1])));
      if (first >= 0.85 && last >= 0.85) s = Math.max(s, THRESHOLDS.yellow + 0.04);
    }
    // Glued vs split spellings: "Abdulrahman" vs "Abdul Rahman".
    if (q.length !== c.length) {
      const jj = Math.max(jaroWinkler(Q.joined, C.joined), jaroWinkler(Q.sorted, C.sorted));
      if (jj >= 0.93 && Math.abs(Q.joined.length - C.joined.length) <= 2) s = Math.max(s, jj * 0.97);
    }
    return Math.min(1, s);
  }

  function parseYear(d) {
    const m = String(d || "").match(/(19|20)\d{2}/);
    return m ? +m[0] : null;
  }

  // dob: 'YYYY' or 'YYYY-MM-DD' (or empty). Returns {delta, note}.
  function dobAdjust(queryDob, recDobs) {
    const qy = parseYear(queryDob);
    if (!qy || !recDobs || !recDobs.length) return { delta: 0, note: "" };
    const ys = recDobs.map(parseYear).filter(Boolean);
    if (!ys.length) return { delta: 0, note: "" };
    const best = Math.min(...ys.map((y) => Math.abs(y - qy)));
    if (best === 0) return { delta: 0.05, note: "DOB year matches" };
    if (best <= 1) return { delta: 0, note: "DOB year ±1" };
    if (best <= 3) return { delta: -0.08, note: "DOB year differs by " + best };
    return { delta: -0.2, note: "DOB year differs by " + best };
  }


  function verdictFor(score) {
    if (score >= THRESHOLDS.red) return "red";
    if (score >= THRESHOLDS.yellow) return "yellow";
    return "green";
  }

  /* Index: array of records {i, t, n[], o[], d[], c[], p[], l, src}. */
  function buildIndex(records) {
    const items = [];
    for (const r of records) {
      const all = [...(r.n || []), ...(r.o || [])];
      const names = all.map(prep).filter((x) => x.toks.length);
      const firsts = new Set();
      for (const nm of names) for (const tk of nm.toks) { firsts.add(tk.t[0]); if (tk.s) firsts.add(tk.s[0]); }
      items.push({ r, names, firsts });
    }
    return items;
  }

  /* opts: {type: 'P'|'E'|'any', dob, limit} */
  function search(index, query, opts) {
    opts = opts || {};
    const Q = prep(query);
    if (!Q.toks.length) return { query, verdict: "green", results: [] };
    const qFirst = new Set();
    for (const tk of Q.toks) { qFirst.add(tk.t[0]); if (tk.s) qFirst.add(tk.s[0]); }
    const out = [];
    for (const it of index) {
      const r = it.r;
      if (opts.type === "P" && r.t !== "P" && r.t !== "U") continue; // U = type not given by the list
      if (opts.type === "E" && r.t === "P") continue;
      let hit = false;
      for (const f of qFirst) if (it.firsts.has(f)) { hit = true; break; }
      if (!hit) continue;
      let best = 0, bestName = "";
      for (const nm of it.names) {
        const s = nameScore(Q, nm);
        if (s > best) { best = s; bestName = nm.name; }
      }
      if (best < THRESHOLDS.show - 0.15) continue;
      const adj = dobAdjust(opts.dob, r.d);
      const score = Math.max(0, Math.min(1, best + adj.delta));
      if (score < THRESHOLDS.show) continue;
      out.push({ record: r, score, nameScore: best, matchedName: bestName, dobNote: adj.note });
    }
    out.sort((a, b) => b.score - a.score);
    // Collapse the same person listed by several authorities only for display ordering; keep all sources.
    const results = out.slice(0, opts.limit || 10);
    const verdict = results.length ? verdictFor(results[0].score) : "green";
    return { query, verdict, results };
  }

  const api = { translit, skeleton, tokens, prep, jaroWinkler, nameScore, buildIndex, search, verdictFor, THRESHOLDS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CCMatcher = api;
})(typeof self !== "undefined" ? self : this);
