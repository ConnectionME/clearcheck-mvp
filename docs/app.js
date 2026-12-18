/* ClearCheck MVP app: loads lists, runs the matcher locally, records the decision, prints the report. */
(function () {
  "use strict";
  const M = window.CCMatcher, AM = window.CCMedia;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const HKEY = "cc_history_v1", UKEY = "cc_user";

  let META = null, INDEX = null, PEPIDX = null, PEP_LOADING = null, current = null;
  const PEP_MIN = 0.85; // PEP data is large and noisy: show only close name matches.
  const isPep = (k) => k === "pep" || (META && META.sources[k] && META.sources[k].kind === "pep");
  const PEP_TXT = {
    hit: { big: "PEP match", sub: "The name matches a politically exposed person. Apply enhanced due diligence (source of wealth, senior approval) or escalate." },
    possible: { big: "Possible PEP", sub: "A similar name belongs to a politically exposed person. Compare DOB and nationality." },
  };

  const VERDICT = {
    green: { big: "No match found", sub: "No close match in the screened lists. You can proceed." },
    yellow: { big: "Possible match", sub: "A similar name is listed. Review the records below and decide, or escalate." },
    red: { big: "Likely match", sub: "A listed name matches closely. Do not proceed without review." },
  };
  const TYPE = { P: "Individual", E: "Entity", V: "Vessel", A: "Aircraft", U: "Type not stated" };

  function show(v) {
    document.querySelectorAll(".view").forEach((x) => x.classList.add("hidden"));
    $("#v-" + v).classList.remove("hidden");
    window.scrollTo(0, 0);
    if (v === "history") renderHistory();
    if (v === "sources") renderSources();
  }
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-go]");
    if (!a) return;
    e.preventDefault();
    if (a.dataset.go === "result" && !current) return show("home");
    show(a.dataset.go);
  });

  // ------------------------------------------------------------ data
  async function load() {
    const bust = "?v=" + Math.floor(Date.now() / 3600e3);
    META = await (await fetch("data/meta.json" + bust)).json();
    const recs = [], peps = [];
    let pepReady;
    PEP_LOADING = new Promise((r) => (pepReady = r));
    // Sanctions first (small), PEP afterwards in the background (large).
    const keys = Object.keys(META.sources);
    const loadKey = async (k) => {
      try {
        const rows = await (await fetch(`data/${k}.json${bust}`)).json();
        for (const r of rows) { r.src = k; (isPep(k) ? peps : recs).push(r); }
      } catch (e) { META.sources[k].status = "missing"; }
    };
    await Promise.all(keys.filter((k) => !isPep(k)).map(loadKey));
    INDEX = M.buildIndex(recs);
    PEPIDX = M.buildIndex([]);
    Promise.all(keys.filter(isPep).map(loadKey)).then(() => {
      PEPIDX = M.buildIndex(peps);
      $("#lists-line").innerHTML = $("#lists-line").innerHTML.replace(/[\d,]+ PEPs|PEPs loading…/, peps.length.toLocaleString() + " PEPs");
      pepReady();
    });
    const btn = $("#btn-check");
    btn.disabled = false; btn.textContent = "Check";
    const ok = Object.values(META.sources).filter((s) => s.status === "ok").length;
    $("#lists-line").innerHTML = `${recs.length.toLocaleString()} sanctioned records · PEPs loading… · ${ok}/${Object.keys(META.sources).length} lists current · updated ${esc((META.built_at || "").slice(0, 10))} · <a href="#" data-go="sources">details</a>`;
  }

  // ------------------------------------------------------------ search
  $("#f-search").user.value = localStorage.getItem(UKEY) || "";
  $("#f-search").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const input = {
      name: f.name.value.trim(), type: f.type.value, dob: f.dob.value.trim(),
      country: f.country.value.trim(), ref: f.ref.value.trim(), user: f.user.value.trim(),
    };
    if (!input.name) return;
    localStorage.setItem(UKEY, input.user);
    show("scan");
    $("#scan-text").textContent = `Checking "${input.name}" against ${Object.keys(META.sources).length} lists…`;
    if (input.type === "P") $("#scan-text").textContent += " (PEP list)";
    Promise.resolve(input.type === "P" ? PEP_LOADING : null).then(() => setTimeout(() => {
      const t0 = performance.now();
      const opts = { type: input.type, dob: input.type === "P" ? input.dob : "", limit: 8 };
      const res = M.search(INDEX, input.name, opts);
      const pres = input.type === "P" ? M.search(PEPIDX, input.name, { ...opts, limit: 5 }) : { results: [] };
      const pep = pres.results.filter((x) => x.score >= PEP_MIN);
      // Alias bridge: a strong PEP match carries the person's names in other scripts (Wikidata
      // labels). Re-screen sanctions with them, so "Ким Чен Ын" finds the Latin "KIM Jong Un".
      const seen = new Map(res.results.map((x) => [x.record.src + x.record.i, x]));
      for (const pp of pep.filter((x) => x.score >= M.THRESHOLDS.red)) {
        for (const alt of [...(pp.record.n || []), ...(pp.record.o || [])].slice(0, 6)) {
          if (alt === input.name) continue;
          for (const x of M.search(INDEX, alt, opts).results) {
            const score = Math.min(x.score, pp.score);
            const key = x.record.src + x.record.i, prev = seen.get(key);
            if (!prev || prev.score < score) {
              seen.set(key, { ...x, score, matchedName: `${x.matchedName} (via alias "${alt}" of the same person in Wikidata)` });
            }
          }
        }
      }
      res.results = [...seen.values()].sort((a, b) => b.score - a.score).slice(0, 8);
      res.verdict = res.results.reduce((v, x) => (RANK[verdictOf(x)] > RANK[v] ? verdictOf(x) : v), "green");
      const pepLevel = !pep.length ? "" : pep[0].score >= M.THRESHOLDS.red ? "hit" : "possible";
      current = {
        id: reportId(), at: new Date().toISOString(), input, verdict: res.verdict,
        results: res.results.map((x) => ({ score: x.score, matchedName: x.matchedName, dobNote: x.dobNote, record: x.record })),
        pep: pep.map((x) => ({ score: x.score, matchedName: x.matchedName, dobNote: x.dobNote, record: x.record })), pepLevel,
        ms: Math.round(performance.now() - t0), decision: null, rationale: "", media: { status: "not run", count: 0, articles: [], opened: [] },
        lists: snapshotLists(),
      };
      renderResult();
      show("result");
    }, 50));
  });
  document.querySelectorAll("input[name=type]").forEach((r) => r.addEventListener("change", () => {
    document.querySelector(".dobonly").style.display = $("#f-search").type.value === "P" ? "" : "none";
  }));

  function reportId() {
    const d = new Date(), a = new Uint8Array(3);
    crypto.getRandomValues(a);
    return "CC-" + d.toISOString().slice(0, 10).replace(/-/g, "") + "-" + Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  }
  function snapshotLists() {
    return Object.entries(META.sources).map(([k, s]) => ({ key: k, label: s.label, published: s.published || "", fetched: (s.fetched_at || "").slice(0, 10), count: s.count || 0, status: s.status }));
  }

  // ------------------------------------------------------------ result
  function srcLabel(k) { return (META.sources[k] && META.sources[k].label) || k; }
  // Where a hit came from: publisher, version of the list and link, for the report and CSV.
  function srcVersion(k) { const s = META.sources[k] || {}; return s.published || (s.fetched_at || "").slice(0, 10); }
  function srcLink(k) { const s = META.sources[k] || {}; return /^https?:/.test(s.url || "") ? s.url.split(" ")[0] : ""; }
  // Some lists (e.g. development-bank debarments) are risk indicators, not sanctions: a match
  // there is escalated for review (yellow) but never turns the result red on its own.
  const RANK = { green: 0, yellow: 1, red: 2 };
  function verdictOf(x) {
    const v = M.verdictFor(x.score), cap = META.sources[x.record.src] && META.sources[x.record.src].cap;
    return cap && RANK[v] > RANK[cap] ? cap : v;
  }

  function candHtml(x, i, pep) {
    const r = x.record, v = pep ? "pep" : verdictOf(x);
    return `<li class="${v}" data-${pep ? "p" : "i"}="${i}"><span class="score">${Math.round(x.score * 100)}</span>
      <b>${esc(r.n[0])}</b>${r.o ? ` <span dir="auto">· ${esc(r.o[0])}</span>` : ""}<br>
      <span class="tag">${esc(srcLabel(r.src))}</span><span class="tag">${TYPE[r.t] || r.t}</span>
      ${r.d ? `<span class="tag">DOB ${esc(r.d.slice(0, 2).join(", "))}</span>` : ""}
      ${r.c ? `<span class="tag">${esc(r.c.slice(0, 2).join(", "))}</span>` : ""}
      ${pep && r.p ? `<br><span class="small">${esc(r.p.slice(0, 2).join("; "))}</span>` : ""}
      ${x.matchedName !== r.n[0] ? `<br><span class="muted small">Matched name: <span dir="auto">${esc(x.matchedName)}</span></span>` : ""}
      ${x.dobNote ? `<br><span class="muted small">${esc(x.dobNote)}</span>` : ""}</li>`;
  }

  function renderResult() {
    const c = current, v = VERDICT[c.verdict];
    $("#verdict").className = "verdict " + c.verdict;
    $("#verdict").innerHTML = `<div class="big">${v.big}</div><div class="sub">${v.sub}</div>
      <div class="sub small">"${esc(c.input.name)}" · ${c.lists.length} lists · ${c.ms} ms</div>`;
    $("#cand-title").textContent = c.results.length ? "Closest records (score 0–100)" : "No records scored above 70";
    $("#cands").innerHTML = c.results.map((x, i) => candHtml(x, i, false)).join("");
    const pv = c.pepLevel && PEP_TXT[c.pepLevel];
    $("#pep-box").classList.toggle("hidden", !pv);
    if (pv) {
      $("#pep-box").innerHTML = `<div class="verdict pep"><div class="big">${pv.big}</div><div class="sub">${pv.sub}</div></div>
        <ol class="cands">${c.pep.map((x, i) => candHtml(x, i, true)).join("")}</ol>`;
    }
    renderMedia();
    $("#rationale").value = "";
    $("#dec-err").textContent = "";
    document.querySelectorAll(".dec").forEach((b) => b.classList.remove("sel"));
  }

  // ------------------------------------------------------------ adverse media
  function mediaNames(c) {
    const extra = [];
    if (c.results[0] && c.results[0].score >= M.THRESHOLDS.red) extra.push(c.results[0].record.n[0]);
    if (c.pep && c.pep[0] && c.pep[0].score >= M.THRESHOLDS.red) extra.push(c.pep[0].record.n[0]);
    return extra;
  }
  function mediaSummary(m) {
    if (!m || m.status === "not run") return "Not checked";
    if (m.status === "error") return "Search failed: " + (m.error || "");
    return m.count ? `${m.count} article${m.count > 1 ? "s" : ""} with risk words (last 3 months) — review` : "No articles with risk words found (last 3 months)";
  }
  function renderMedia() {
    const c = current, m = c.media || (c.media = { status: "not run", count: 0, articles: [], opened: [] });
    const links = AM.webLinks(c.input.name, mediaNames(c), M.translit);
    $("#media-links").innerHTML = "Older coverage, one click each: " + links.map((l) =>
      `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" data-ml="${l.id}">${esc(l.label)}</a>${m.opened.includes(l.id) ? " ✓" : ""}`).join(" · ");
    $("#btn-media").disabled = m.status === "running";
    $("#btn-media").textContent = m.status === "running" ? "Searching…" : m.status === "not run" ? "Search news" : "Search again";
    if (m.status === "not run" || m.status === "running") { $("#media-res").innerHTML = ""; return; }
    $("#media-res").innerHTML = `<p class="${m.count ? "media-hit" : "media-clear"}"><b>${esc(mediaSummary(m))}</b></p>` +
      (m.articles.length ? `<ol class="media-list">${m.articles.map((a) => `<li><a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${esc(a.title)}</a>
        <br><span class="muted small">${esc(a.domain)} · ${esc(a.date)} · ${esc(a.language || "")}${a.keywords.length ? " · " + esc(a.keywords.join(", ")) : ""}</span></li>`).join("")}</ol>
        <p class="muted small">Check whether each article is about the same person or company (age, location, role). Name matches in news are often namesakes.</p>` : "");
  }
  $("#btn-media").addEventListener("click", async () => {
    const c = current;
    c.media = { ...c.media, status: "running" };
    renderMedia();
    try {
      const r = await AM.searchGdelt(c.input.name, mediaNames(c), M.translit);
      c.media = { ...r, opened: c.media.opened || [] };
    } catch (e) {
      c.media = { status: "error", error: "news service unreachable (" + e.message + ")", count: 0, articles: [], opened: c.media.opened || [] };
    }
    if (c === current) renderMedia();
  });
  $("#media-links").addEventListener("click", (e) => {
    const a = e.target.closest("[data-ml]");
    if (!a || !current) return;
    const m = current.media;
    if (!m.opened.includes(a.dataset.ml)) m.opened.push(a.dataset.ml);
    setTimeout(renderMedia, 0);
  });

  document.addEventListener("click", (e) => {
    const li = e.target.closest("#cands li[data-i], #pep-box li[data-p]");
    if (!li) return;
    renderDetail(li.dataset.p !== undefined ? current.pep[+li.dataset.p] : current.results[+li.dataset.i]);
    show("detail");
  });

  function renderDetail(x) {
    const r = x.record;
    const names = [...r.n, ...(r.o || [])];
    $("#detail").innerHTML = `<div class="card"><h2>${esc(r.n[0])}</h2>
      <dl class="kv">
        <dt>Score</dt><dd>${Math.round(x.score * 100)} / 100 ${x.dobNote ? "(" + esc(x.dobNote) + ")" : ""}</dd>
        <dt>Matched name</dt><dd dir="auto">${esc(x.matchedName)}</dd>
        <dt>List</dt><dd>${esc(srcLabel(r.src))}</dd>
        <dt>Source</dt><dd>${esc((META.sources[r.src] || {}).publisher || "—")}${srcLink(r.src) ? ` · <a href="${esc(srcLink(r.src))}" target="_blank" rel="noopener">official list</a>` : ""} · version ${esc(srcVersion(r.src) || "—")}</dd>
        <dt>List reference</dt><dd>${esc(r.i)}</dd>
        <dt>Type</dt><dd>${TYPE[r.t] || esc(r.t)}</dd>
        <dt>${isPep(r.src) ? "Public position" : "Programme / regime"}</dt><dd>${esc((r.p || []).join("; ")) || "—"}</dd>
        <dt>Listed on</dt><dd>${esc(r.l || "—")}</dd>
        ${r.x ? `<dt>Details</dt><dd dir="auto">${esc(r.x)}</dd>` : ""}
        <dt>Date of birth</dt><dd>${esc((r.d || []).join("; ")) || "—"}</dd>
        <dt>Nationality</dt><dd>${esc((r.c || []).join("; ")) || "—"}</dd>
        <dt>All names (${names.length})</dt><dd dir="auto">${names.map(esc).join("<br>")}</dd>
      </dl>
      <p class="muted small">Compare DOB, nationality and full name with the client's ID document. Different DOB or nationality usually means a false positive; record that in the rationale.</p></div>`;
  }

  // ------------------------------------------------------------ decision
  document.querySelectorAll(".dec").forEach((b) => b.addEventListener("click", () => {
    const d = b.dataset.dec, rat = $("#rationale").value.trim();
    const mediaHit = current.media && current.media.count > 0;
    const needs = d !== "Proceed" || current.verdict !== "green" || current.pepLevel || mediaHit;
    if (needs && rat.length < 10) {
      $("#dec-err").textContent = d === "Reject" ? "Record the reason for rejection (at least 10 characters)."
        : d === "Escalate" ? "Record what needs review and by whom (at least 10 characters)."
        : current.verdict !== "green" ? "Explain why this is a false positive (at least 10 characters) before proceeding."
        : mediaHit && !current.pepLevel ? "Adverse media found: record why it does not concern this client, or what you checked (at least 10 characters)."
        : "PEP: record the enhanced due diligence done (at least 10 characters) before proceeding.";
      return;
    }
    current.decision = d;
    current.rationale = rat;
    current.decidedAt = new Date().toISOString();
    saveHistory(current);
    renderReport(current);
    show("report");
  }));

  // ------------------------------------------------------------ report
  function fmt(iso) { return iso ? new Date(iso).toLocaleString("en-GB", { timeZoneName: "short" }) : "—"; }

  function reportMedia(c) {
    const m = c.media;
    if (!m || m.status === "not run") return "<p>Not checked in this screening.</p>" + openedLine(m);
    if (m.status === "error") return `<p>News search failed: ${esc(m.error)}</p>` + openedLine(m);
    return `<p><b>${esc(mediaSummary(m))}</b><br><span class="muted small">Searched ${fmt(m.at)} · GDELT DOC 2.0 · query: ${esc(m.query)}</span></p>` +
      (m.articles.length ? `<table class="tbl"><thead><tr><th>Date</th><th>Headline</th><th>Source</th></tr></thead><tbody>
        ${m.articles.map((a) => `<tr><td>${esc(a.date)}</td><td>${esc(a.title)}<br><span class="muted small">${esc(a.url)}</span></td><td>${esc(a.domain)}</td></tr>`).join("")}
        </tbody></table>` : "") + openedLine(m);
  }
  function openedLine(m) {
    const o = (m && m.opened) || [];
    const L = { en: "English", ar: "Arabic", ru: "Russian" };
    return o.length ? `<p class="small">Web searches with risk keywords opened by the user: ${o.map((x) => L[x] || x).join(", ")}.</p>` : "";
  }

  function renderReport(c) {
    const v = VERDICT[c.verdict];
    $("#report").innerHTML = `
      <h1>Sanctions pre-screening report</h1>
      <dl class="kv">
        <dt>Report ID</dt><dd>${esc(c.id)}</dd>
        <dt>Screened at</dt><dd>${fmt(c.at)}</dd>
        <dt>Screened by</dt><dd>${esc(c.input.user || "—")}</dd>
        <dt>Client reference</dt><dd>${esc(c.input.ref || "—")}</dd>
      </dl>
      <h2>Subject</h2>
      <dl class="kv">
        <dt>Name as entered</dt><dd dir="auto">${esc(c.input.name)}</dd>
        <dt>Type</dt><dd>${c.input.type === "P" ? "Individual" : "Company / entity"}</dd>
        <dt>Date of birth</dt><dd>${esc(c.input.dob || "—")}</dd>
        <dt>Nationality / country</dt><dd>${esc(c.input.country || "—")}</dd>
      </dl>
      <h2>Result</h2>
      <div class="verdict ${c.verdict}"><b>${v.big}</b> — ${v.sub}</div>
      ${c.results.length ? `<table class="tbl"><thead><tr><th>Score</th><th>Listed name</th><th>List / ref</th><th>DOB · Nationality</th></tr></thead><tbody>
        ${c.results.map((x) => `<tr><td>${Math.round(x.score * 100)}</td><td dir="auto">${esc(x.record.n[0])}${x.matchedName !== x.record.n[0] ? `<br><span class="muted small">matched: ${esc(x.matchedName)}</span>` : ""}</td>
        <td>${esc(srcLabel(x.record.src))}<br><span class="muted small">${esc(x.record.i)} · list version ${esc((c.lists.find((l) => l.key === x.record.src) || {}).published || srcVersion(x.record.src) || "—")}</span></td>
        <td>${esc((x.record.d || []).slice(0, 2).join(", ") || "—")} · ${esc((x.record.c || []).slice(0, 2).join(", ") || "—")}</td></tr>`).join("")}
        </tbody></table>` : `<p>No listed record scored 70 or above.</p>`}
      <h2>PEP screening</h2>
      ${c.pep && c.pep.length ? `<p><b>${PEP_TXT[c.pepLevel].big}</b> — ${PEP_TXT[c.pepLevel].sub}</p>
        <table class="tbl"><thead><tr><th>Score</th><th>Name</th><th>Position</th><th>DOB · Nationality</th></tr></thead><tbody>
        ${c.pep.map((x) => `<tr><td>${Math.round(x.score * 100)}</td><td dir="auto">${esc(x.record.n[0])}<br><span class="muted small">Wikidata ${esc(x.record.i)}</span></td>
        <td>${esc((x.record.p || []).join("; "))}</td><td>${esc((x.record.d || []).slice(0, 2).join(", ") || "—")} · ${esc((x.record.c || []).slice(0, 2).join(", ") || "—")}</td></tr>`).join("")}
        </tbody></table>` : c.input.type === "P" ? "<p>No PEP match scored 85 or above.</p>" : "<p>Not applicable (company).</p>"}
      <h2>Adverse media</h2>
      ${reportMedia(c)}
      <h2>Decision</h2>
      <dl class="kv">
        <dt>Decision</dt><dd><b>${esc(c.decision || "—")}</b></dd>
        <dt>Decided at</dt><dd>${fmt(c.decidedAt)}</dd>
        <dt>Rationale</dt><dd>${esc(c.rationale || "—")}</dd>
      </dl>
      <h2>Lists screened</h2>
      <table class="tbl"><thead><tr><th>List</th><th>Publisher date</th><th>Downloaded</th><th>Records</th><th>Status</th></tr></thead><tbody>
        ${c.lists.map((s) => `<tr><td>${esc(s.label)}</td><td>${esc(s.published || "—")}</td><td>${esc(s.fetched || "—")}</td><td>${s.count.toLocaleString()}</td><td>${esc(s.status)}</td></tr>`).join("")}
      </tbody></table>
      <h2>Method and limitations</h2>
      <p class="small">Names are transliterated (Arabic, Cyrillic → Latin), legal forms and particles (LLC, FZE, Al-, bin) are ignored, and tokens are compared in any order using spelling and phonetic similarity. Score ≥ 90: likely match; 78–89: possible match; below 78: no match. Date of birth, if given, adjusts the score. Screening covers the official lists above as published on the dates shown. PEP data comes from Wikidata (heads of state and government, ministers, members of parliament, ambassadors, judges, central bank governors, GCC royal families; in office since 2010) and does not cover family members or close associates unless listed there. Adverse media: keyword search of world news from the last 3 months via the GDELT Project (machine-translated from 65 languages); older or non-indexed coverage is only reviewed if the user opened the web searches noted above. Screening does not cover beneficial owners not entered separately, or lists not shown above. This report supports, and does not replace, the firm's own risk assessment.</p>`;
  }

  // ------------------------------------------------------------ history
  function getHistory() { try { return JSON.parse(localStorage.getItem(HKEY) || "[]"); } catch (e) { return []; } }
  function saveHistory(c) {
    const h = getHistory().filter((x) => x.id !== c.id);
    h.unshift(c);
    localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 2000)));
  }
  function renderHistory() {
    const h = getHistory();
    $("#hist").innerHTML = h.length ? h.map((c, i) => `<tr><td>${esc(c.at.slice(0, 10))}</td><td dir="auto">${esc(c.input.name)}</td>
      <td><span class="dot ${c.verdict}"></span>${VERDICT[c.verdict].big}${c.pepLevel ? ` · <b>${PEP_TXT[c.pepLevel].big}</b>` : ""}${c.media && c.media.count ? " · <b>Adverse media</b>" : ""}</td><td>${esc(c.decision || "—")}</td><td>${esc(c.input.user || "")}</td>
      <td><a href="#" data-h="${i}">Report</a></td></tr>`).join("") : `<tr><td colspan="6" class="muted">No checks yet.</td></tr>`;
  }
  $("#hist").addEventListener("click", (e) => {
    const a = e.target.closest("[data-h]");
    if (!a) return;
    e.preventDefault();
    current = getHistory()[+a.dataset.h];
    renderReport(current);
    show("report");
  });
  $("#btn-export").addEventListener("click", () => {
    const rows = [["report_id", "screened_at", "name", "type", "dob", "country", "client_ref", "user", "result", "top_score", "top_match", "top_list", "top_list_version", "top_list_url", "pep", "adverse_media", "decision", "rationale"]];
    for (const c of getHistory()) {
      const t = c.results[0];
      rows.push([c.id, c.at, c.input.name, c.input.type, c.input.dob, c.input.country, c.input.ref, c.input.user, c.verdict,
        t ? Math.round(t.score * 100) : "", t ? t.record.n[0] : "", t ? srcLabel(t.record.src) : "", t ? srcVersion(t.record.src) : "", t ? srcLink(t.record.src) : "", c.pepLevel || "", c.media ? mediaSummary(c.media) : "Not checked", c.decision || "", c.rationale || ""]);
    }
    const csv = rows.map((r) => r.map((x) => `"${String(x == null ? "" : x).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
    a.download = "clearcheck-history-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
  });

  function renderSources() {
    if (!META) return;
    const dt = (x) => (x ? new Date(x).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—");
    $("#src").innerHTML = Object.values(META.sources).map((s) => `<tr><td>${esc(s.label)}${s.manual ? ` <span class="tag">uploaded file</span>` : ""}<br><span class="muted small">${esc(s.publisher || "")}${s.licence ? " · " + esc(s.licence) : ""}${/^https?:/.test(s.url || "") ? ` · <a href="${esc(s.url.split(" ")[0])}" target="_blank" rel="noopener">source</a>` : ""}</span></td><td>${(s.count || 0).toLocaleString()}</td>
      <td>${esc(s.published || "—")}</td><td>${dt(s.fetched_at)}</td>
      <td>${s.status === "ok" ? "✓ current" : `<b>${esc(s.status || "—")}</b>`}${s.error ? `<br><span class="muted small">Last attempt ${dt(s.last_attempt)}: ${esc(s.error)}</span>` : ""}</td></tr>`).join("");
  }

  load().catch((e) => { $("#btn-check").textContent = "Could not load lists"; $("#lists-line").textContent = String(e); });
})();
