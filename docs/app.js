/* ClearCheck MVP app: loads lists, runs the matcher locally, records the decision, prints the report. */
(function () {
  "use strict";
  const M = window.CCMatcher, AM = window.CCMedia, SRC = window.CCSources;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const HKEY = "cc_history_v1", UKEY = "cc_user";

  let META = null, INDEX = null, PEPIDX = null, PEP_LOADING = null, current = null;
  // PEP data is large (120k people, many with common names): flag only close name matches. A date of
  // birth that differs from the PEP's lowers the score below this line.
  const PEP_MIN = 0.9;
  const isPep = (k) => k === "pep" || (META && META.sources[k] && META.sources[k].kind === "pep");
  const PEP_TXT = {
    hit: { big: "PEP match", sub: "The name matches a politically exposed person. Apply enhanced due diligence (source of wealth, senior approval) or escalate." },
    possible: { big: "Possible PEP", sub: "A similar name belongs to a politically exposed person. Compare DOB and nationality." },
  };

  const PEP_YEARS = 10;
  /* current = a role with no end date; former = left within 10 years (still a PEP);
     info = left more than 10 years ago (note only). Heads of state never drop to "info". */
  function pepStatus(r) {
    const roles = r.p || [];
    const years = roles.map((p) => (p.match(/\(left (\d{4})\)/) || [])[1]).map(Number);
    if (roles.some((p, i) => !years[i])) return { flag: true, kind: "current" };
    const last = Math.max(...years), ago = new Date().getFullYear() - last;
    if (roles.some((p) => /head of state/i.test(p))) return { flag: true, kind: "former", left: last };
    return ago <= PEP_YEARS ? { flag: true, kind: "former", left: last } : { flag: false, kind: "info", left: last };
  }
  // Top PEP record is a family member rather than the office holder.
  function pepText(c) {
    const t = PEP_TXT[c.pepLevel];
    if (!t || !c.pep[0] || !c.pep[0].record.r) return t;
    return { big: c.pepLevel === "hit" ? "PEP family member" : "Possible PEP family member",
      sub: "The name matches a family member (" + c.pep[0].record.r + ") of a politically exposed person. Family members are treated as PEPs: apply enhanced due diligence or escalate." };
  }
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
    const fr = freshCounts();
    $("#lists-line").className = "small fresh-" + fr.worst;
    $("#lists-line").innerHTML = `${recs.length.toLocaleString()} sanctioned records · PEPs loading… · ${fr.text} · updated ${ago(META.built_at)} · <a href="#sources" data-go="sources">see sources</a>`;
    if (location.hash === "#sources") show("sources");
  }

  // ------------------------------------------------------------ search
  $("#f-search").user.value = localStorage.getItem(UKEY) || "";
  function showWho() {
    const u = localStorage.getItem(UKEY);
    $("#who").textContent = u ? "· " + u : "";
  }
  showWho();
  $("#f-search").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    const input = {
      name: f.name.value.trim(), type: f.type.value, dob: f.dob.value.trim(),
      country: f.country.value.trim(), ref: f.ref.value.trim(), user: f.user.value.trim(),
    };
    if (!input.name) return;
    localStorage.setItem(UKEY, input.user);
    showWho();
    show("scan");
    $("#scan-text").textContent = `Checking "${input.name}" against ${Object.keys(META.sources).length} lists…`;
    if (input.type === "P") $("#scan-text").textContent += " (PEP list)";
    Promise.resolve(input.type === "P" ? PEP_LOADING : null).then(() => setTimeout(() => {
      const t0 = performance.now();
      const opts = { type: input.type, dob: input.type === "P" ? input.dob : "", limit: 8 };
      const res = M.search(INDEX, input.name, opts);
      const pres = input.type === "P" ? M.search(PEPIDX, input.name, { ...opts, limit: 5 }) : { results: [] };
      const pepAll = pres.results.filter((x) => x.score >= PEP_MIN);
      // Former PEPs (Egor, 19.12.2026): left office 10+ years ago -> information note only, no flag;
      // heads of state stay flagged for life.
      const pep = pepAll.filter((x) => pepStatus(x.record).flag);
      const pepInfo = pepAll.filter((x) => !pepStatus(x.record).flag);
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
      res.verdict = res.results.length ? M.verdictFor(res.results[0].score) : "green";
      const pepLevel = !pep.length ? "" : pep[0].score >= M.THRESHOLDS.red ? "hit" : "possible";
      current = {
        id: reportId(), at: new Date().toISOString(), input, verdict: res.verdict,
        results: res.results.map((x) => ({ score: x.score, matchedName: x.matchedName, dobNote: x.dobNote, record: x.record })),
        pep: pep.map((x) => ({ score: x.score, matchedName: x.matchedName, dobNote: x.dobNote, record: x.record })), pepLevel,
        pepInfo: pepInfo.map((x) => ({ score: x.score, matchedName: x.matchedName, record: x.record })),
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
    return Object.entries(META.sources).map(([k, s]) => ({ key: k, label: s.label, published: s.published || "", fetched: (s.fetched_at || "").slice(0, 10), count: s.count || 0, status: s.status, owner: SRC.info(k).owner,
      fetchedAt: s.fetched_at || "", fresh: SRC.freshness(k, s), sha: s.sha256 || "", note: s.note || "" }));
  }

  // ------------------------------------------------------------ result
  function srcLabel(k) { return (META.sources[k] && META.sources[k].label) || k; }
  const FRESH_RANK = { current: 0, partial: 1, delayed: 1, stale: 2, failed: 2 };
  function freshCounts() {
    const by = {};
    let worst = "current";
    for (const [k, s] of Object.entries(META.sources)) {
      const f = SRC.freshness(k, s);
      by[f] = (by[f] || 0) + 1;
      if (FRESH_RANK[f] > FRESH_RANK[worst]) worst = f;
    }
    const n = Object.keys(META.sources).length;
    const extra = ["partial", "delayed", "stale", "failed"].filter((f) => by[f]).map((f) => `${by[f]} ${f}`);
    return { worst: FRESH_RANK[worst] === 2 ? "red" : FRESH_RANK[worst] === 1 ? "yellow" : "green",
      text: `${by.current || 0}/${n} sources current` + (extra.length ? ", " + extra.join(", ") : "") };
  }
  /* UAE law requires the UAE Local Terrorist List and UN list: warn if either is older than 24 h. */
  function mandatoryWarnings(lists) {
    return lists.filter((s) => SRC.info(s.key).mandatory && s.fresh && s.fresh !== "current")
      .map((s) => `Warning: ${s.label} last updated ${s.fetchedAt ? new Date(s.fetchedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "never"}, older than 24 h.`);
  }
  function srcDate(k) {
    const s = META.sources[k] || {};
    return s.published || (s.fetched_at || "").slice(0, 10) || "—";
  }
  function ago(iso) {
    if (!iso) return "—";
    const h = (Date.now() - new Date(iso).getTime()) / 36e5;
    return h < 1 ? "less than 1 hour ago" : h < 48 ? Math.round(h) + " hours ago" : Math.round(h / 24) + " days ago";
  }
  function recLinkHtml(k, id, url) {
    const l = SRC.recordLink(k, id, url);
    if (!l) return "";
    return l.exact ? `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">Open original record ↗</a>`
      : `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">Publisher's search ↗</a> <span class="muted">(look up ref ${esc(id)})</span>`;
  }

  function candHtml(x, i, pep) {
    const r = x.record, v = pep ? "pep" : M.verdictFor(x.score);
    return `<li class="${v}" data-${pep ? "p" : "i"}="${i}"><span class="score">${Math.round(x.score * 100)}</span>
      <b>${esc(r.n[0])}</b>${r.o ? ` <span dir="auto">· ${esc(r.o[0])}</span>` : ""}<br>
      <span class="tag">${esc(srcLabel(r.src))}</span><span class="tag">${TYPE[r.t] || r.t}</span>${r.r ? `<span class="tag">Family member of PEP</span>` : ""}
      ${r.d ? `<span class="tag">DOB ${esc(r.d.slice(0, 2).join(", "))}</span>` : ""}
      ${r.c ? `<span class="tag">${esc(r.c.slice(0, 2).join(", "))}</span>` : ""}
      ${pep && r.p ? `<br><span class="small">${esc(r.p.slice(0, 2).join("; "))}</span>` : ""}
      ${x.matchedName !== r.n[0] ? `<br><span class="muted small">Matched name: <span dir="auto">${esc(x.matchedName)}</span></span>` : ""}
      ${x.dobNote ? `<br><span class="muted small">${esc(x.dobNote)}</span>` : ""}
      <br><span class="muted small">Source: ${esc(SRC.info(r.src).owner)} · list version ${esc(srcDate(r.src))} · ref ${esc(r.i)}</span></li>`;
  }

  function renderResult() {
    const c = current, v = VERDICT[c.verdict];
    $("#verdict").className = "verdict " + c.verdict;
    $("#verdict").innerHTML = `<div class="big">${v.big}</div><div class="sub">${v.sub}</div>
      <div class="sub small">"${esc(c.input.name)}" · ${c.lists.length} lists · ${c.ms} ms</div>`;
    $("#cand-title").textContent = c.results.length ? "Closest records (score 0–100)" : "No records scored above 70";
    $("#cands").innerHTML = c.results.map((x, i) => candHtml(x, i, false)).join("");
    const pv = c.pepLevel && pepText(c);
    const info = c.pepInfo || [];
    $("#pep-box").classList.toggle("hidden", !pv && !info.length);
    $("#pep-box").innerHTML = (pv ? `<div class="verdict pep"><div class="big">${pv.big}</div><div class="sub">${pv.sub}</div></div>
        <ol class="cands">${c.pep.map((x, i) => candHtml(x, i, true)).join("")}</ol>` : "") +
      (info.length ? `<p class="small muted"><b>For information:</b> ${info.map((x) => `${esc(x.record.n[0])} held ${esc((x.record.p || [])[0] || "a public office")}`).join("; ")}. Left office more than ${PEP_YEARS} years ago, so not flagged as a PEP.</p>` : "");
    $("#edd-box").classList.toggle("hidden", !c.pepLevel);
    document.querySelectorAll("#edd-box input[type=checkbox]").forEach((x) => (x.checked = false));
    $("#approver").value = "";
    const sanc = c.lists.filter((s) => s.key !== "pep");
    const oldest = sanc.map((s) => s.fetchedAt).filter(Boolean).sort()[0];
    const warn = mandatoryWarnings(c.lists);
    $("#trust").innerHTML = (warn.length ? `<div class="warnbox">${warn.map(esc).join("<br>")}</div>` : "") +
      `<details><summary>Checked against <b>${sanc.length} sanctions lists</b> · ${sanc.reduce((a, s) => a + s.count, 0).toLocaleString()} records${c.input.type === "P" ? " + PEP" : ""} · data as of ${oldest ? new Date(oldest).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—"}</summary>
      <table class="tbl small"><thead><tr><th>Source</th><th>Published by</th><th>Version</th><th>Downloaded</th><th>Records</th><th>Status</th></tr></thead><tbody>
      ${c.lists.map((s) => `<tr><td>${esc(s.label)}${SRC.info(s.key).mandatory ? ' <span class="tag mand">Mandatory in UAE</span>' : ""}</td><td>${esc(s.owner)}</td><td>${esc(s.published || "—")}</td><td>${esc(s.fetched || "—")}</td><td>${s.count.toLocaleString()}</td><td>${esc(s.fresh || s.status)}</td></tr>`).join("")}
      </tbody></table><p class="small"><a href="#sources" data-go="sources">About these sources</a></p></details>`;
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
        <dt>Source list</dt><dd>${esc(srcLabel(r.src))}</dd>
        <dt>Published by</dt><dd>${esc(SRC.info(r.src).owner)}</dd>
        <dt>List version</dt><dd>${esc(srcDate(r.src))} · downloaded ${fmt((META.sources[r.src] || {}).fetched_at)}</dd>
        <dt>Reference</dt><dd>${esc(r.i)} · ${recLinkHtml(r.src, r.i, r.u)}</dd>
        <dt>Type</dt><dd>${TYPE[r.t] || esc(r.t)}</dd>
        <dt>${isPep(r.src) ? (r.r ? "Relation" : "Public position") : "Programme / regime"}</dt><dd>${esc((r.p || []).join("; ")) || "—"}</dd>
        <dt>Listed on</dt><dd>${esc(r.l || "—")}</dd>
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
    if (current.pepLevel && d === "Proceed") {
      const boxes = [...document.querySelectorAll("#edd-box input[type=checkbox]")];
      const appr = $("#approver").value.trim();
      if (boxes.some((x) => !x.checked) || appr.length < 2) {
        $("#dec-err").textContent = "PEP: tick all enhanced due diligence steps and enter who approved (senior management / compliance officer) before proceeding.";
        return;
      }
      current.edd = { steps: boxes.map((x) => x.dataset.step), approver: appr, at: new Date().toISOString() };
    } else if (current.pepLevel && d === "Escalate") {
      current.edd = { steps: [], approver: "", escalatedTo: $("#approver").value.trim(), at: new Date().toISOString() };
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
        <td>${esc(srcLabel(x.record.src))}<br><span class="muted small">${esc(SRC.info(x.record.src).owner)} · ref ${esc(x.record.i)}</span>${SRC.recordLink(x.record.src, x.record.i) && SRC.recordLink(x.record.src, x.record.i).exact ? `<br><span class="muted small">${esc(SRC.recordLink(x.record.src, x.record.i).url)}</span>` : ""}</td>
        <td>${esc((x.record.d || []).slice(0, 2).join(", ") || "—")} · ${esc((x.record.c || []).slice(0, 2).join(", ") || "—")}</td></tr>`).join("")}
        </tbody></table>` : `<p>No listed record scored 70 or above.</p>`}
      <h2>PEP screening</h2>
      ${c.pep && c.pep.length ? `<p><b>${pepText(c).big}</b> — ${pepText(c).sub}</p>
        <table class="tbl"><thead><tr><th>Score</th><th>Name</th><th>Position</th><th>DOB · Nationality</th></tr></thead><tbody>
        ${c.pep.map((x) => `<tr><td>${Math.round(x.score * 100)}</td><td dir="auto">${esc(x.record.n[0])}<br><span class="muted small">${x.record.u ? "Official register" : "Wikidata"} ${esc(x.record.i)}</span></td>
        <td>${esc((x.record.p || []).join("; "))}<br><span class="muted small">${esc(x.record.u || "https://www.wikidata.org/wiki/" + x.record.i)}</span></td><td>${esc((x.record.d || []).slice(0, 2).join(", ") || "—")} · ${esc((x.record.c || []).slice(0, 2).join(", ") || "—")}</td></tr>`).join("")}
        </tbody></table>` : c.input.type === "P" ? "<p>No PEP match scored 85 or above.</p>" : "<p>Not applicable (company).</p>"}
      <h2>Adverse media</h2>
      ${reportMedia(c)}
      ${c.pepInfo && c.pepInfo.length ? `<p class="small">For information: ${c.pepInfo.map((x) => `${esc(x.record.n[0])} held ${esc((x.record.p || [])[0] || "a public office")}`).join("; ")} (left office more than ${PEP_YEARS} years ago; not flagged).</p>` : ""}
      ${c.edd && c.edd.approver ? `<h2>Enhanced due diligence (PEP)</h2>
        <p class="small">Cabinet Resolution No. 134 of 2025, Art. 16 measures confirmed before proceeding:</p>
        <ul class="small">${c.edd.steps.map((s) => `<li>✓ ${esc(s)}</li>`).join("")}</ul>
        <dl class="kv"><dt>Approved by</dt><dd><b>${esc(c.edd.approver)}</b></dd><dt>Approved at</dt><dd>${fmt(c.edd.at)}</dd></dl>` : ""}
      ${c.edd && c.edd.escalatedTo ? `<p><b>Escalated to:</b> ${esc(c.edd.escalatedTo)}</p>` : ""}
      <h2>Decision</h2>
      <dl class="kv">
        <dt>Decision</dt><dd><b>${esc(c.decision || "—")}</b></dd>
        <dt>Decided at</dt><dd>${fmt(c.decidedAt)}</dd>
        <dt>Rationale</dt><dd>${esc(c.rationale || "—")}</dd>
      </dl>
      <h2>Checked against</h2>
      ${mandatoryWarnings(c.lists).map((w) => `<p class="warnbox">${esc(w)}</p>`).join("")}
      <table class="tbl"><thead><tr><th>Source</th><th>Published by</th><th>Version date</th><th>Downloaded</th><th>Records</th><th>Snapshot</th><th>Matches</th></tr></thead><tbody>
        ${c.lists.map((s) => {
          const n = [...c.results, ...(c.pep || [])].filter((x) => x.record.src === s.key).length;
          const pepNA = s.key === "pep" && c.input.type !== "P";
          const st = s.fresh && s.fresh !== "current" ? s.fresh : s.status !== "ok" ? s.status : "";
          return `<tr><td>${esc(s.label)}${st ? ` <b>— ${esc(st)}</b>` : ""}${s.note ? `<br><span class="muted small">${esc(s.note)}</span>` : ""}</td><td>${esc(s.owner || SRC.info(s.key).owner)}</td><td>${esc(s.published || "—")}</td><td>${esc(s.fetched || "—")}</td><td>${s.count.toLocaleString()}</td><td><code>${esc((s.sha || "").slice(0, 12) || "—")}</code></td><td>${pepNA ? "n/a" : n ? "<b>" + n + "</b>" : "0"}</td></tr>`;
        }).join("")}
        <tr><td>Adverse media (news, last 3 months)</td><td>GDELT Project</td><td>${c.media && c.media.at ? esc(c.media.at.slice(0, 10)) : "—"}</td><td>—</td><td>—</td><td>—</td><td>${c.media && c.media.status === "done" ? c.media.count : "not run"}</td></tr>
      </tbody></table>
      <h2>Method and limitations</h2>
      <p class="small">Names are transliterated (Arabic, Cyrillic → Latin), legal forms and particles (LLC, FZE, Al-, bin) are ignored, and tokens are compared in any order using spelling and phonetic similarity. Common name parts (Mohammed, Trading, Holdings) weigh less than rare ones; a name that matches only part of a longer listed name is at most a possible match. Score ≥ 90: likely match; 78–89: possible match; below 78: no match. Date of birth, if given, adjusts the score; where a list gives no date of birth, the date given for the same name on another list is used. PEP: flagged from score 90. Screening covers the official lists above as published on the dates shown. PEP data comes from Wikidata (heads of state and government, ministers, members of parliament, ambassadors, judges, central bank governors, GCC royal families; in office since 2010; Russia, Uzbekistan and Turkey: all federal offices and state-company executives; EU-27, UK and Switzerland, China and Southeast Asia: all national offices) plus their spouses, children and parents recorded in Wikidata, and sitting members from the official registers of the European Parliament, the UK Parliament and the Parliament of Uzbekistan. Business associates are not covered. Adverse media: keyword search of world news from the last 3 months via the GDELT Project (machine-translated from 65 languages); older or non-indexed coverage is only reviewed if the user opened the web searches noted above. Screening does not cover beneficial owners not entered separately, or lists not shown above. Snapshot = first 12 characters of the SHA-256 of the list file used; every version is archived in the public repository history (github.com/ConnectionME/clearcheck-mvp, folder docs/data), so the exact data behind this report can be re-checked. Source details: <a href="${esc(location.origin + location.pathname)}#sources" target="_blank" rel="noopener">${esc(location.origin + location.pathname)}#sources</a>. This report supports, and does not replace, the firm's own risk assessment.</p>`;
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
      <td><span class="dot ${c.verdict}"></span>${VERDICT[c.verdict].big}${c.pepLevel ? ` · <b>${pepText(c).big}</b>` : ""}${c.media && c.media.count ? " · <b>Adverse media</b>" : ""}</td><td>${esc(c.decision || "—")}</td><td>${esc(c.input.user || "")}</td>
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
    const rows = [["report_id", "screened_at", "name", "type", "dob", "country", "client_ref", "user", "result", "top_score", "top_match", "top_list", "pep", "adverse_media", "decision", "rationale", "approved_by"]];
    for (const c of getHistory()) {
      const t = c.results[0];
      rows.push([c.id, c.at, c.input.name, c.input.type, c.input.dob, c.input.country, c.input.ref, c.input.user, c.verdict,
        t ? Math.round(t.score * 100) : "", t ? t.record.n[0] : "", t ? srcLabel(t.record.src) : "", c.pepLevel || "", c.media ? mediaSummary(c.media) : "Not checked", c.decision || "", c.rationale || "", (c.edd && (c.edd.approver || c.edd.escalatedTo)) || ""]);
    }
    const csv = rows.map((r) => r.map((x) => `"${String(x == null ? "" : x).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
    a.download = "clearcheck-history-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
  });

  function renderSources() {
    if (!META) return;
    const d = (x) => (x ? new Date(x).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—");
    const ents = Object.entries(META.sources);
    const total = ents.reduce((a, [, s]) => a + (s.count || 0), 0);
    const lastChecked = ents.map(([, s]) => s.fetched_at || "").filter(Boolean).sort().pop();
    $("#src-stats").innerHTML = `<div class="stat"><b>${ents.length}</b><span>official sources</span></div>
      <div class="stat"><b>${total.toLocaleString()}</b><span>records</span></div>
      <div class="stat"><b>${ago(lastChecked)}</b><span>last checked</span></div>`;
    const mand = ents.filter(([k]) => SRC.info(k).mandatory);
    const mandOk = mand.every(([k, s]) => SRC.freshness(k, s) === "current");
    $("#src-sum").innerHTML = `<b>Mandatory in UAE:</b> ${mand.map(([, s]) => esc(s.label)).join(", ")} — ${mandOk ? '<span class="fresh-green">all current</span>' : '<span class="fresh-yellow">check status below</span>'}`;
    const ICON = { current: ["✓", "green"], partial: ["◐", "yellow"], delayed: ["⚠", "yellow"], stale: ["⚠", "red"], failed: ["✕", "red"] };
    $("#src").innerHTML = ents.map(([k, s]) => {
      const I = SRC.info(k), f = SRC.freshness(k, s), ch = s.changes, h = s.history || [];
      const [ic, col] = ICON[f] || ["?", "yellow"];
      const changed = s.content_changed_at || s.published || "";
      const tech = s.mode === "snapshot" ? `Checked ${ago(s.fetched_at)} · official server down: last full file ${esc(s.published || "")} + new listings` : f === "current" || f === "partial" ? `Checked ${ago(s.fetched_at)} · download ok` : f === "failed" ? "Not downloaded yet" : `Last successful download ${ago(s.fetched_at)}`;
      return `<tr><td><b>${esc(s.label)}</b>${I.mandatory ? ' <span class="tag mand">Mandatory in UAE</span>' : ""}<br><span class="small">${esc(I.owner)}</span>${I.home ? ` · <a class="small" href="${esc(I.home)}" target="_blank" rel="noopener noreferrer">official page ↗</a>` : ""}
        <details class="small"><summary>Details</summary>
          ${I.coverage ? `<p><b>Coverage:</b> ${esc(I.coverage)}</p>` : ""}
          ${s.note ? `<p><b>Note:</b> ${esc(s.note)}</p>` : ""}
          <p>${esc(I.terms)} · ${esc(I.freq)}${s.published ? ` · publisher's version ${esc(s.published)}` : ""}</p>
          ${ch && k !== "pep" ? `<p>Changes in 7 days: +${ch.added} / −${ch.removed}</p>` : ""}
          ${h.length ? `<p>${h.filter((x) => x[1] === "ok").length} of last ${h.length} update attempts succeeded</p>` : ""}
          ${s.error && f !== "current" ? `<p class="muted">Last error: ${esc(s.error)}</p>` : ""}
        </details></td>
        <td>${(s.count || 0).toLocaleString()}</td>
        <td>${d(changed)}</td>
        <td class="fresh-${col}"><span class="big-ic">${ic}</span> <span class="small">${esc(tech)}</span></td></tr>`;
    }).join("");
  }
  window.addEventListener("hashchange", () => { if (location.hash === "#sources" && META) show("sources"); });

  load().catch((e) => { $("#btn-check").textContent = "Could not load lists"; $("#lists-line").textContent = String(e); });
})();
