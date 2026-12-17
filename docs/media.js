/* ClearCheck adverse media check.
 * Runs only when the user presses "Search news": the name is then sent to the
 * GDELT DOC 2.0 API (free, worldwide news in 65 languages, machine-translated
 * to English, rolling last 3 months). Older coverage: one-click web searches
 * with risk keywords in English, Arabic and Russian.
 */
(function (root) {
  "use strict";
  const LEGAL = /\b(llc|l\.l\.c|fzco|fze|fz|dmcc|ltd|limited|inc|corp|plc|gmbh|ag|sa|sarl|srl|bv|nv|jsc|ojsc|pjsc|ooo|oao|zao|pao|ao|tov|too|co)\b\.?/gi;
  const RISK_EN = ["fraud", "laundering", "bribery", "corruption", "sanctions", "sanctioned", "arrested", "convicted",
    "indicted", "charged", "terrorism", "terrorist", "smuggling", "embezzlement", "scam", "lawsuit", "investigation", "seized"];
  const RISK_AR = ["احتيال", "غسل الأموال", "رشوة", "فساد", "عقوبات", "اعتقال", "إرهاب", "تهريب", "اختلاس"];
  const RISK_RU = ["мошенничество", "отмывание", "взятка", "коррупция", "санкции", "арест", "уголовное дело", "контрабанда", "растрата"];

  function clean(s) {
    return String(s || "").replace(LEGAL, " ").replace(/["“”«»()]/g, " ").replace(/\s+/g, " ").trim();
  }
  function latin(s, translit) {
    const t = /[^\u0000-\u024f]/.test(s) ? translit(s) : s;
    return clean(t.replace(/[^A-Za-z0-9\u00c0-\u024f'\s-]/g, " "));
  }
  const q = (s) => `"${s}"`;

  function phrases(name, extra, translit) {
    const out = [];
    for (const s of [name, ...(extra || [])]) {
      const l = latin(s, translit);
      if (l.replace(/\s/g, "").length >= 4 && !out.some((x) => x.toLowerCase() === l.toLowerCase())) out.push(l);
    }
    return out.slice(0, 3);
  }

  function gdeltQuery(ph) {
    const names = ph.length > 1 ? `(${ph.map(q).join(" OR ")})` : q(ph[0]);
    return `${names} (${RISK_EN.join(" OR ")})`;
  }

  async function searchGdelt(name, extra, translit) {
    const ph = phrases(name, extra, translit);
    if (!ph.length) return { status: "error", error: "Name too short for a news search", count: 0, articles: [] };
    const query = gdeltQuery(ph);
    const url = "https://api.gdeltproject.org/api/v2/doc/doc?mode=artlist&format=json&maxrecords=75&sort=datedesc&timespan=3months&query=" + encodeURIComponent(query);
    let text = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await fetch(url);
      text = await r.text();
      if (!/limit requests/i.test(text)) break;
      await new Promise((ok) => setTimeout(ok, 6000)); // GDELT allows 1 request per 5 s
    }
    let data;
    try { data = JSON.parse(text || "{}"); } catch (e) { return { status: "error", error: text.slice(0, 200), query, count: 0, articles: [] }; }
    const seen = new Set();
    const arts = (data.articles || []).filter((a) => {
      const k = (a.title || "").toLowerCase().slice(0, 80);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).map((a) => ({
      title: a.title, url: a.url, domain: a.domain, language: a.language, country: a.sourcecountry,
      date: a.seendate ? `${a.seendate.slice(0, 4)}-${a.seendate.slice(4, 6)}-${a.seendate.slice(6, 8)}` : "",
      keywords: RISK_EN.filter((k) => (a.title || "").toLowerCase().includes(k)),
    }));
    return { status: "done", at: new Date().toISOString(), query, phrases: ph, count: arts.length, articles: arts.slice(0, 15) };
  }

  function webLinks(name, extra, translit) {
    const ph = phrases(name, extra, translit);
    const lat = ph.length ? ph.map(q).join(" OR ") : q(name);
    const orig = /[\u0600-\u06ff]/.test(name) || /[\u0400-\u04ff]/.test(name) ? q(clean(name)) : null;
    const g = (s) => "https://www.google.com/search?q=" + encodeURIComponent(s);
    return [
      { id: "en", label: "Web search · English", url: g(`${lat} (${RISK_EN.slice(0, 10).map((k) => k === "laundering" ? '"money laundering"' : k).join(" OR ")})`) },
      { id: "ar", label: "Web search · Arabic", url: g(`${orig && /[\u0600-\u06ff]/.test(name) ? orig : lat} (${RISK_AR.map((k) => k.includes(" ") ? q(k) : k).join(" OR ")})`) },
      { id: "ru", label: "Web search · Russian", url: g(`${orig && /[\u0400-\u04ff]/.test(name) ? orig : lat} (${RISK_RU.map((k) => k.includes(" ") ? q(k) : k).join(" OR ")})`) },
    ];
  }

  const api = { searchGdelt, webLinks, phrases, gdeltQuery };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CCMedia = api;
})(typeof self !== "undefined" ? self : this);
