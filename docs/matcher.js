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
  // A pair of name parts counts as "the same part" from this similarity up.
  const TOK_MIN = 0.88;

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

  // Legal form, also with one typo for long words ("Compnay", "Limitde", "obschesstvo").
  const LEGAL_LONG = [...LEGAL].filter((w) => w.length >= 6 && /^[a-z]+$/.test(w));
  function isLegal(t) {
    if (LEGAL.has(t)) return true;
    if (t.length < 6) return false;
    for (const w of LEGAL_LONG) if (Math.abs(w.length - t.length) <= 1 && w[0] === t[0] && lev1(t, w)) return true;
    return false;
  }

  // Spelling variants of the most common Arabic / Muslim names, folded to one form. Keeps
  // Mohamed = Muhammad = Magomed exact, and Hussein != Hassan.
  const VARIANTS = Object.create(null);
  for (const line of [
    "muhammad mohammed mohamed mohammad muhammed mohamad mohamud muhamad mukhammad mukhammed mokhamed mokhammed mukhamed mokhammad magomed mohd mhd mohamma muhammadu mehmet",
    "ahmad ahmed akhmad akhmed achmed akhmet ahmet",
    "husayn hussein husain hussain hossein husein hussien hosein huseyn guseyn gusein",
    "hasan hassan khasan gasan",
    "abdullah abdallah abdulla abdellah abdula abdollah",
    "yusuf yousef youssef yousif yusef yousuf youssouf yusif jusuf",
    "ibrahim ebrahim ibragim brahim",
    "mahmud mahmoud mahmood makhmud",
    "mustafa mostafa moustafa mustapha mostapha",
    "khalid khaled halid khaleed",
    "said saeed saeid sayed sayeed saied",
    "umar omar omer",
    "uthman othman osman usman utman",
    "abdulrahman abdelrahman abdurrahman abdurakhman abdulrakhman abderrahmane abdalrahman",
    "abdulaziz abdelaziz abdulazeez",
    "salih saleh salah",
  ]) { const w = line.split(" "); for (const x of w) VARIANTS[x] = w[0]; }

  function tokens(name) {
    const raw = translit(name).replace(/[^a-z0-9\s-]/g, " ").replace(/-/g, " ").split(/\s+/).filter(Boolean);
    const toks = raw.filter((t) => !isLegal(t) && !PARTICLES.has(t));
    let use = toks.length ? toks : raw;
    // Glued Arabic article: "Alketbi" == "Al Ketbi" == "Ketbi".
    use = use.map((t) => (/^(al|el)[^aeiouy]/.test(t) && t.length >= 6 ? t.slice(2) : t));
    use = use.map((t) => VARIANTS[t] || t);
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

  const PATRO = /((ov|ev|ov|yev)(ich|itch|ic|its|itj|itsj|ych)|ovna|evna|ichna|ogly|kyzy)$/;
  const SLAVIC = (t) => (t.length < 6 ? "" : /(enko|anka)$/.test(t) ? "enko" : /(chuk|chyk|yuk|iuk)$/.test(t) ? "uk" :
    /(ovich|evich|ovych|evych|vich)$/.test(t) ? "vich" : /(ov|ev|ova|eva|off|eff)$/.test(t) ? "ov" : /(in|ina|yn|yna)$/.test(t) ? "in" :
    /(sky|skiy|skii|ski|skaya)$/.test(t) ? "sky" : "");
  const ABD = /^abd(?:ul|el|al|ol|ur|ar|u|e|a)?(.*)$/;
  // m = masculine form, f = feminine form of the same Russian surname (Volkov/Volkova, Sokolovsky/Sokolovskaya).
  const GENDER_PAIR = (m, f) => (f === m + "a" && /(ov|ev|in|yn)$/.test(m)) ||
    (/sk(a|o)ya$/.test(f) && /sk(iy|ii|y|i)$/.test(m) && f.replace(/sk(a|o)ya$/, "") === m.replace(/sk(iy|ii|y|i)$/, ""));

  function tokenSim(x, y) {
    // A patronymic (Viktorovna) is not the same name as a first name (Viktor).
    let s = jaroWinkler(x.t, y.t);
    const jw = s;
    // (a typo inside a patronymic, "Vladimirovicch", is still the same patronymic)
    if (PATRO.test(x.t) !== PATRO.test(y.t) && !(s >= 0.93 && Math.min(x.t.length, y.t.length) >= 8)) return Math.min(0.7, s);
    // Russian surnames: Volkov / Volkova are a man and a woman of the same family, not one person.
    if (GENDER_PAIR(x.t, y.t) || GENDER_PAIR(y.t, x.t)) return 0.8;
    // Different Slavic surname endings on the same root: Petrov / Petrenko, Pavlov / Pavlenko.
    const fx = SLAVIC(x.t), fy = SLAVIC(y.t);
    if (fx && fy && fx !== fy) return Math.min(s, 0.8);
    // Abd-names differ in the second half: Abdullah / Abdulrahman / Abdulaziz.
    const ax = x.t.match(ABD), ay = y.t.match(ABD);
    if (ax && ay && ax[1].length >= 2 && ay[1].length >= 2 && jaroWinkler(ax[1], ay[1]) < 0.85) return Math.min(s, 0.8);
    // One spelling is the start of a much longer one: "Silver" / "Silverarc", "Abdul" / "Abdulaziz".
    if (s < 1 && Math.abs(x.t.length - y.t.length) >= 3 && (x.t.startsWith(y.t) || y.t.startsWith(x.t))) return Math.min(s, 0.84);
    // Short tokens: Jaro-Winkler is too generous ("ywsf" vs "ywns"); allow at most one edit.
    if (s < 1 && Math.min(x.t.length, y.t.length) <= 5 && lev1(x.t, y.t) === false) s = Math.min(s, 0.8);
    if (s < 0.75 && x.t.length <= 2) return s; // initials / very short tokens
    // Same consonant skeleton. Trusted fully when one side has no written vowels (Arabic script:
    // "hsyn" = Hussein) or the spellings are close. Two Latin spellings that only share consonants are
    // often different names: Hussein / Hassan, Hashimi / Hashem, Mazrouei / Maziar -> weak match.
    if (x.s && x.s === y.s) {
      const latin = /[aeiou].*[aeiou]/.test(x.t) && /[aeiou].*[aeiou]/.test(y.t);
      const nisba = latin && /[iy]$/.test(x.t) !== /[iy]$/.test(y.t); // Karimi vs Karim, Mansoori vs Mansur
      const loose = latin && ((jw < 0.84 && x.s.length <= 3) || jw < 0.8 || nisba);
      const k = x.s.length >= 4 ? 0.95 : x.h === y.h && (x.s.length === 3 || (Math.abs(x.l - y.l) <= 1 || !latin)) ? (x.s.length === 3 ? 0.93 : 0.88) : 0.84;
      s = Math.max(s, loose ? Math.min(k, TOK_MIN) : k);
    } else if (x.s.length >= 3 && y.s.length >= 3) s = Math.max(s, jaroWinkler(x.s, y.s) * 0.9);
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
  function align(q, c, W) {
    const pairs = [];
    for (let i = 0; i < q.length; i++) for (let j = 0; j < c.length; j++) pairs.push([tokenSim(q[i], c[j]), i, j]);
    pairs.sort((a, b) => b[0] - a[0]);
    const uq = new Set(), uc = new Set();
    let sum = 0, wsum = 0, qw = 0, cw = 0;
    const matched = [];
    for (const [s, i, j] of pairs) {
      if (uq.has(i) || uc.has(j)) continue;
      uq.add(i); uc.add(j);
      const w = s >= TOK_MIN ? s : 0; // weak token similarity counts as a miss
      sum += w;
      if (W) { const wt = W(c[j].t); wsum += w * wt; }
      matched.push(s);
    }
    if (W) {
      // Token weights (rarity in the lists): an unmatched "Prince" in "Prince Global Holdings" costs
      // far more than an unmatched "Trading". A query token takes the weight of its listed partner.
      for (let j = 0; j < c.length; j++) cw += W(c[j].t);
      const partner = new Map();
      for (const [s, i, j] of pairs) if (!partner.has(i) && s >= TOK_MIN) partner.set(i, j);
      for (let i = 0; i < q.length; i++) qw += partner.has(i) ? W(c[partner.get(i)].t) : W(q[i].t);
    }
    const qMatched = new Set();
    for (const [s, i] of pairs) if (s >= TOK_MIN) qMatched.add(i);
    return { sum, matched, wsum, qw, cw, qMatched };
  }

  /* W: optional token weight function (rarity in the lists, 0.1..1). kind: 'P' person, 'E' entity. */
  function nameScore(Q, C, W, kind) {
    const q = Q.toks, c = C.toks;
    if (!q.length || !c.length) return 0;
    const al = align(q, c, W);
    const sum = al.sum;
    const candCov = sum / c.length;           // how much of the listed name is present in the query
    const queryCov = sum / q.length;          // how much of the query is explained by the listed name
    const wCand = W ? al.wsum / al.cw : candCov, wQuery = W ? al.wsum / al.qw : queryCov;
    let s = 0.7 * wCand + 0.3 * wQuery;
    if (kind === "E") s = Math.min(s, 0.7 * candCov + 0.3 * queryCov + 0.04); // common words never add much
    // Single-token listed names ("Ali") must not light up every query containing that token.
    if (c.length === 1 && q.length > 1) s *= 0.75;
    if (q.length === 1 && c.length > 1) s *= 0.8;
    // Every query token found in a longer listed name (Arab names often skip the father's name):
    // never lower than "possible match".
    // "Ramzan Kadyrov" vs "Ramzan Akhmatovich Kadyrov": patronymic / middle names missing in the query.
    // A part of a longer name is a possible match (yellow), not a likely one: red needs the full name
    // or a matching date of birth. Companies: a missing distinctive word is a different company.
    if (kind !== "E" && q.length >= 2 && queryCov >= 0.95 && candCov >= 0.5 && candCov < 0.99) s = Math.max(s, Math.min(0.89, 0.8 + 0.1 * wCand));
    else if (q.length >= 2 && queryCov >= 0.95 && candCov >= 0.99) s = Math.max(s, 0.86 + 0.07 * candCov);
    // Long Arab names ("Hajjaj bin Fahd Hajjaj Muhammad Al-Ajmi") checked as first + last name only:
    // every query token is found and both the first and the last listed names match -> possible match.
    else if (kind !== "E" && q.length >= 2 && queryCov >= 0.9 && c.length >= 3) {
      const first = Math.max(...q.map((x) => tokenSim(x, c[0])));
      const last = Math.max(...q.map((x) => tokenSim(x, c[c.length - 1])));
      if (first >= TOK_MIN && last >= TOK_MIN) s = Math.max(s, THRESHOLDS.yellow + 0.04);
    }
    // Only very common name parts match (Ali Mohammed) while the query has a distinctive part that is
    // not in the listed name (Al Zaabi): not a match worth flagging.
    if (W && kind !== "E" && q.length > c.length) {
      const info = al.wsum, extra = q.length - c.length;
      let rareMissing = 0;
      for (let i = 0; i < q.length; i++) if (!al.qMatched.has(i) && W(q[i].t) >= 0.6) rareMissing++;
      if (info < 0.6 && rareMissing >= 1 && extra >= 1) s = Math.min(s, THRESHOLDS.yellow - 0.01);
    }
    // "Likely match" (red) needs every matched part of the name to be a close match: Hasan Hashem is
    // not Hassan Al Hashimi.
    const counted = al.matched.filter((x) => x >= TOK_MIN);
    if (counted.length && Math.min(...counted) < (kind === "E" ? 0.94 : 0.9)) s = Math.min(s, THRESHOLDS.red - 0.01);
    // Glued vs split spellings, same word order: "Abdulrahman" vs "Abdul Rahman".
    if (q.length !== c.length) {
      const jj = jaroWinkler(Q.joined, C.joined);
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

  /* Index: array of records {i, t, n[], o[], d[], c[], p[], l, src}.
   * Besides the records, the index keeps a vocabulary of distinct name tokens with the records that
   * use them. A search compares the query tokens with the vocabulary once (tens of thousands of
   * tokens) instead of comparing whole names with every record: same results, ~20x faster. */
  function buildIndex(records) {
    const items = [], vocab = new Map(), glued = new Map();
    const post = (m, k, id) => { let a = m.get(k); if (!a) m.set(k, (a = [])); if (a[a.length - 1] !== id) a.push(id); };
    for (const r of records) {
      const all = [...(r.n || []), ...(r.o || [])];
      const names = all.map(prep).filter((x) => x.toks.length);
      const id = items.length;
      for (const nm of names) {
        for (const tk of nm.toks) {
          let v = vocab.get(tk.t);
          if (!v) vocab.set(tk.t, (v = { tok: tk, ids: [] }));
          if (v.ids[v.ids.length - 1] !== id) v.ids.push(id);
        }
        post(glued, nm.joined.slice(0, 4), id);
        post(glued, nm.sorted.slice(0, 4), id);
      }
      items.push({ r, names });
    }
    // The same person is often on several lists and only some of them give the date of birth (the EU
    // fallback source gives none). Records without a DOB borrow the DOBs of records with exactly the
    // same name (2+ name parts) on other lists; dobAdjust uses them when the record has none.
    const dobByName = new Map();
    for (const it of items) {
      if (!(it.r.d && it.r.d.length)) continue;
      for (const nm of it.names) if (nm.toks.length >= 2) {
        let a = dobByName.get(nm.sorted);
        if (!a) dobByName.set(nm.sorted, (a = new Set()));
        for (const d of it.r.d) a.add(d);
      }
    }
    for (const it of items) {
      if (it.r.d && it.r.d.length) continue;
      const ds = new Set();
      for (const nm of it.names) for (const d of dobByName.get(nm.sorted) || []) ds.add(d);
      if (ds.size) it.dInf = [...ds];
    }
    // Vocabulary grouped by first letter of spelling and of skeleton (a token similar enough to count
    // shares one of them).
    const byHead = new Map();
    for (const v of vocab.values()) {
      const keys = new Set([v.tok.t[0], v.tok.s && v.tok.s[0]].filter(Boolean));
      for (const k of keys) post(byHead, k, v);
    }
    // Token weight = rarity: 1 for tokens in <= 15 records; Muhammad ~0.15, Trading ~0.25, Holdings ~0.6.
    const N = Math.max(items.length, 2), weight = new Map();
    for (const [t, v] of vocab) weight.set(t, Math.max(0.05, Math.min(1, Math.log(N / v.ids.length) / Math.log(N / 15)) ** 2));
    items.W = (t) => (weight.has(t) ? weight.get(t) : 1);
    items.byHead = byHead;
    items.glued = glued;
    return items;
  }

  // Records sharing at least one similar token with the query (or a glued spelling).
  function candidates(index, Q) {
    if (!index.byHead) return index.map((_, i) => i);
    const ids = new Set();
    for (const q of Q.toks) {
      const seen = new Set();
      for (const k of [q.t[0], q.s && q.s[0]]) {
        if (!k) continue;
        for (const v of index.byHead.get(k) || []) {
          if (seen.has(v)) continue;
          seen.add(v);
          if (tokenSim(q, v.tok) >= TOK_MIN) for (const id of v.ids) ids.add(id);
        }
      }
    }
    for (const k of [Q.joined.slice(0, 4), Q.sorted.slice(0, 4)]) for (const id of index.glued.get(k) || []) ids.add(id);
    return ids;
  }

  /* opts: {type: 'P'|'E'|'any', dob, limit} */
  function search(index, query, opts) {
    opts = opts || {};
    const Q = prep(query);
    if (!Q.toks.length) return { query, verdict: "green", results: [] };
    const out = [];
    for (const id of candidates(index, Q)) {
      const it = index[id], r = it.r;
      if (opts.type === "P" && r.t !== "P" && r.t !== "U") continue; // U = type not given by the list
      if (opts.type === "E" && r.t === "P") continue;
      let best = 0, bestName = "";
      for (const nm of it.names) {
        const s = nameScore(Q, nm, index.W, r.t === "E" ? "E" : opts.type === "E" ? "E" : "P");
        if (s > best) { best = s; bestName = nm.name; }
      }
      if (best < THRESHOLDS.show - 0.15) continue;
      const adj = dobAdjust(opts.dob, r.d && r.d.length ? r.d : it.dInf);
      if (adj.note && !(r.d && r.d.length)) adj.note += " (DOB from the same name on another list)";
      const score = Math.max(0, Math.min(1, best + adj.delta));
      if (score < THRESHOLDS.show) continue;
      out.push({ record: r, score, nameScore: best, matchedName: bestName, dobNote: adj.note });
    }
    out.sort((a, b) => b.score - a.score);
    const results = out.slice(0, opts.limit || 10);
    const verdict = results.length ? verdictFor(results[0].score) : "green";
    return { query, verdict, results };
  }

  const api = { translit, skeleton, tokens, prep, jaroWinkler, nameScore, buildIndex, search, verdictFor, THRESHOLDS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CCMatcher = api;
})(typeof self !== "undefined" ? self : this);
