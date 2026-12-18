#!/usr/bin/env python3
"""Build a PEP (politically exposed persons) index from Wikidata (CC0, free for commercial use).

Covers living people (or died after CUTOFF) who held a public position of these kinds:
head of state, head of government, minister, member of parliament, ambassador, judge,
central bank governor, plus members of the GCC royal families.
Wave 1 (former USSR incl. Central Asia): (Russia, Uzbekistan, Turkey): any federal office and
state-company executives. Everywhere: spouses, children and parents of PEPs.
Output: docs/data/pep.json in the same record format as the sanctions lists.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "data"
WDQS = "https://query.wikidata.org/sparql"
UA = "ClearCheck-MVP-PEP-builder/0.1 (sanctions pre-screening; github.com)"
CUTOFF = "2010-01-01"

# Position classes (any subclass counts) and a short role label for the report.
CLASSES = {
    "Q48352": "Head of state",
    "Q2285706": "Head of government",
    "Q83307": "Minister",
    "Q486839": "Member of parliament",
    "Q121998": "Ambassador",
    "Q16533": "Judge",
    "Q1501926": "Central bank governor",
    "Q132050": "Governor",
}
GCC = ["Q878", "Q851", "Q846", "Q817", "Q398", "Q842"]  # UAE, KSA, Qatar, Kuwait, Bahrain, Oman
# Former USSR states (all post-1991, so any holder of their offices is recent). Wikidata often
# records these terms without dates, so for these countries undated statements are accepted.
FSU = ["Q159", "Q212", "Q184", "Q217", "Q232", "Q265", "Q813", "Q863", "Q874",
       "Q227", "Q399", "Q230", "Q37", "Q211", "Q191"]
# Wave 1 deeper coverage (Egor, 18.12.2026): Russia, Uzbekistan, Turkey; federal level only.
WAVE1 = ["Q159", "Q265", "Q43"]
FOCUS = FSU + GCC + ["Q43"]

PERSON_FIELDS = """
  OPTIONAL { ?p rdfs:label ?en FILTER(LANG(?en)="en") }
  OPTIONAL { ?p rdfs:label ?ar FILTER(LANG(?ar)="ar") }
  OPTIONAL { ?p rdfs:label ?ru FILTER(LANG(?ru)="ru") }
  OPTIONAL { ?p wdt:P569 ?dob }
  OPTIONAL { ?p wdt:P27 ?cty . ?cty rdfs:label ?ctyl FILTER(LANG(?ctyl)="en") }
  FILTER NOT EXISTS { ?p wdt:P570 ?dod FILTER(?dod < "%s"^^xsd:dateTime) }
  FILTER(!BOUND(?dob) || ?dob >= "1925-01-01"^^xsd:dateTime)
""" % CUTOFF


def q_positions(cls: str) -> str:
    return f"""SELECT DISTINCT ?pos WHERE {{ ?pos wdt:P31?/wdt:P279* wd:{cls} . }}"""


def q_holders(positions: list[str]) -> str:
    """Light query: who held these positions after CUTOFF (no labels)."""
    vals = " ".join(f"wd:{p}" for p in positions)
    return f"""SELECT DISTINCT ?p ?posl ?end WHERE {{
  VALUES ?pos {{ {vals} }}
  # National level only: the position's jurisdiction/country is a sovereign state (or the EU).
  ?pos wdt:P1001|wdt:P17 ?j .
  {{ ?j wdt:P31 wd:Q3624078 }} UNION {{ ?j wdt:P31 wd:Q6256 }} UNION {{ VALUES ?j {{ wd:Q458 }} }}
  ?p p:P39 ?st . ?st ps:P39 ?pos .
  OPTIONAL {{ ?st pq:P582 ?end }}
  OPTIONAL {{ ?st pq:P580 ?start }}
  # Held the office in 2010 or later: ended 2010+, or started 1995+ with no end recorded.
  FILTER((BOUND(?end) && ?end >= "{CUTOFF}"^^xsd:dateTime) || (!BOUND(?end) && BOUND(?start) && ?start >= "1995-01-01"^^xsd:dateTime))
  OPTIONAL {{ ?pos rdfs:label ?posl FILTER(LANG(?posl)="en") }}
}}"""


def q_holders_focus(country: str) -> str:
    """Focus country: holders of its national positions of any PEP class, dated or not."""
    cls = " ".join(f"wd:{c}" for c in CLASSES)
    return f"""SELECT DISTINCT ?p ?posl ?cls ?end WHERE {{
  VALUES ?cls {{ {cls} }}
  ?pos wdt:P1001|wdt:P17 wd:{country} .
  ?pos wdt:P31?/wdt:P279* ?cls .
  ?p p:P39 ?st . ?st ps:P39 ?pos .
  OPTIONAL {{ ?st pq:P582 ?end }}
  FILTER(!BOUND(?end) || ?end >= "{CUTOFF}"^^xsd:dateTime)
  OPTIONAL {{ ?pos rdfs:label ?posl FILTER(LANG(?posl)="en") }}
}}"""


HEAD_WORDS = ("governor", "head of", "mayor", "akim", "hokim", "khokim", "president", "chairman", "chair of",
              "premier", "prime minister", "leader", "chief", "governor-general")
REL = {"P26": "spouse", "P40": "child", "P22": "father", "P25": "mother"}


def q_focus_wide(country: str) -> str:
    """Wave 1 (deeper coverage) for a country: any office whose jurisdiction is the country itself
    (federal level). Dated after CUTOFF or undated."""
    return f"""SELECT DISTINCT ?p ?posl ?lvl ?end WHERE {{
  ?pos wdt:P1001 wd:{country} .
  BIND("n" AS ?lvl)
  ?p p:P39 ?st . ?st ps:P39 ?pos .
  OPTIONAL {{ ?st pq:P582 ?end }}
  FILTER(!BOUND(?end) || ?end >= "{CUTOFF}"^^xsd:dateTime)
  ?pos rdfs:label ?posl FILTER(LANG(?posl)="en")
}}"""


def q_soe(country: str, branch: str) -> str:
    """Wave 1: CEOs, chairpersons and directors of state-owned companies of a country.
    Two light queries instead of one heavy one (WDQS times out on the union)."""
    org = (f"?org wdt:P31 wd:Q270791 ; wdt:P17 wd:{country} ." if branch == "soe"
           else f"?org wdt:P127 wd:{country} .")
    return f"""SELECT DISTINCT ?p ?orgl ?prop ?end WHERE {{
  {org}
  VALUES (?prop ?ps) {{ (p:P169 ps:P169) (p:P488 ps:P488) (p:P1037 ps:P1037) }}
  ?org ?prop ?st . ?st ?ps ?p .
  OPTIONAL {{ ?st pq:P582 ?end }}
  FILTER(!BOUND(?end) || ?end >= "{CUTOFF}"^^xsd:dateTime)
  ?org rdfs:label ?orgl FILTER(LANG(?orgl)="en")
}}"""


def q_relatives(qids: list[str]) -> str:
    vals = " ".join(f"wd:{q}" for q in qids)
    return f"""SELECT ?pep ?rel ?kind WHERE {{
  VALUES ?pep {{ {vals} }}
  {{ ?pep wdt:P26 ?rel . BIND("spouse" AS ?kind) }}
  UNION {{ ?rel wdt:P26 ?pep . BIND("spouse" AS ?kind) }}
  UNION {{ ?pep wdt:P40 ?rel . BIND("child" AS ?kind) }}
  UNION {{ ?rel wdt:P22|wdt:P25 ?pep . BIND("child" AS ?kind) }}
  UNION {{ ?pep wdt:P22 ?rel . BIND("father" AS ?kind) }}
  UNION {{ ?pep wdt:P25 ?rel . BIND("mother" AS ?kind) }}
}}"""


def q_details(qids: list[str]) -> str:
    vals = " ".join(f"wd:{q}" for q in qids)
    return f"""SELECT ?p ?en ?ar ?ru ?dob ?ctyl WHERE {{
  VALUES ?p {{ {vals} }}
  ?p wdt:P31 wd:Q5 .
{PERSON_FIELDS}
}}"""


def q_royals() -> str:
    vals = " ".join(f"wd:{c}" for c in GCC)
    return f"""SELECT ?p ?en ?ar ?ru ?dob ?ctyl ?posl WHERE {{
  VALUES ?c {{ {vals} }}
  ?p wdt:P31 wd:Q5 ; wdt:P27 ?c .
  {{ ?p wdt:P53 ?fam . }} UNION {{ ?p wdt:P97 ?title . }}
  BIND("Royal family member (GCC)" AS ?posl)
{PERSON_FIELDS}
}}"""


def sparql(query: str):
    for attempt in range(4):
        try:
            r = requests.post(WDQS, data={"query": query, "format": "json"},
                              headers={"User-Agent": UA, "Accept": "application/sparql-results+json"}, timeout=300)
            if r.status_code == 429:
                time.sleep(int(r.headers.get("Retry-After", "30")))
                continue
            r.raise_for_status()
            return r.json()["results"]["bindings"]
        except Exception as ex:
            print("   retry:", type(ex).__name__, str(ex)[:150])
            time.sleep(15 * (attempt + 1))
    return None


def v(b, k):
    return b[k]["value"] if k in b else ""


def left(b):
    """' (left 2018)' when the term has an end date; former PEPs stay PEPs (UAE CR 134/2025)."""
    e = v(b, "end")[:4]
    return f" (left {e})" if e.isdigit() and int(e) < 2026 else ""


def main():
    people: dict[str, dict] = {}

    def add(rows, role):
        for b in rows:
            qid = v(b, "p").rsplit("/", 1)[-1]
            e = people.setdefault(qid, {"i": qid, "t": "P", "n": set(), "o": set(), "d": set(), "c": set(), "p": set()})
            if v(b, "en"): e["n"].add(v(b, "en"))
            for k in ("ar", "ru"):
                if v(b, k): e["o"].add(v(b, k))
            if v(b, "dob"): e["d"].add(v(b, "dob")[:10])
            if v(b, "ctyl"): e["c"].add(v(b, "ctyl"))
            e["p"].add(role)

    roles: dict[str, set] = {}
    failed = 0
    for cls, role in CLASSES.items():
        rows = sparql(q_positions(cls)) or []
        pos = [v(b, "pos").rsplit("/", 1)[-1] for b in rows]
        pos = [p for p in pos if p.startswith("Q")]
        print(f"[{role}] {len(pos)} positions", flush=True)
        for i in range(0, len(pos), 60):
            res = sparql(q_holders(pos[i:i + 60]))
            if res is None:
                failed += 1
            for b in (res or []):
                qid = v(b, "p").rsplit("/", 1)[-1]
                pl = v(b, "posl")
                if any(w in pl.lower() for w in ("mayor", "burgomaster", "alcalde", "municipal", "city ", "district", "county", "provincial", "regional")):
                    continue
                roles.setdefault(qid, set()).add((f"{role}: {pl}" if pl and pl.lower() != role.lower() else role) + left(b))
        print(f"   holders so far: {len(roles)}", flush=True)
    for c in FOCUS:
        res = sparql(q_holders_focus(c))
        if res is None:
            failed += 1
            print(f"[focus {c}] failed", flush=True)
            continue
        n0 = len(roles)
        for b in res:
            qid = v(b, "p").rsplit("/", 1)[-1]
            role = CLASSES.get(v(b, "cls").rsplit("/", 1)[-1], "Public office")
            pl = v(b, "posl")
            if any(w in pl.lower() for w in ("mayor", "burgomaster", "municipal", "city ", "district", "county")):
                continue
            roles.setdefault(qid, set()).add((f"{role}: {pl}" if pl and pl.lower() != role.lower() else role) + left(b))
        print(f"[focus {c}] {len(res)} rows, +{len(roles) - n0} new holders", flush=True)
    for c in WAVE1:
        n0 = len(roles)
        res = sparql(q_focus_wide(c))
        if res is None:
            failed += 1
        for b in (res or []):
            pl = v(b, "posl")
            low = pl.lower()
            if v(b, "lvl") == "r":
                if not any(w in low for w in HEAD_WORDS) or "deputy" in low:
                    continue
                role = "Regional head"
            else:
                if any(w in low for w in ("municipal", "city council", "district", "county", "village")):
                    continue
                role = "Public office"
            roles.setdefault(v(b, "p").rsplit("/", 1)[-1], set()).add(f"{role}: {pl}" + left(b))
        res = []
        for br in ("soe", "owned"):
            r = sparql(q_soe(c, br))
            if r is None:
                failed += 1
            res += r or []
        for b in res:
            t = {"P169": "CEO", "P488": "Chair", "P1037": "Director"}.get(v(b, "prop").rsplit("/", 1)[-1], "Executive")
            roles.setdefault(v(b, "p").rsplit("/", 1)[-1], set()).add(f"State company: {t}, {v(b, 'orgl')}" + left(b))
        print(f"[wave1 {c}] +{len(roles) - n0} new holders", flush=True)
    qids = list(roles)
    for i in range(0, len(qids), 300):
        res = sparql(q_details(qids[i:i + 300]))
        if res is None:
            failed += 1
            continue
        for b in res:
            qid = v(b, "p").rsplit("/", 1)[-1]
            for r in roles.get(qid, ()):
                add([b], r)
    n0 = len(people)
    add(sparql(q_royals()) or [], "Royal family member (GCC)")
    print(f"[GCC royals] +{len(people) - n0} people; failed batches: {failed}")

    # Level 7: family members (spouse, children, parents) of every PEP found above.
    pep_ids = list(people)
    rel_of: dict[str, set] = {}
    for i in range(0, len(pep_ids), 400):
        res = sparql(q_relatives(pep_ids[i:i + 400]))
        if res is None:
            failed += 1
            continue
        for b in res:
            rq = v(b, "rel").rsplit("/", 1)[-1]
            pq = v(b, "pep").rsplit("/", 1)[-1]
            if rq in people or not rq.startswith("Q"):
                continue
            pe = people[pq]
            who = sorted(pe["n"])[0] if pe["n"] else pq
            rel_of.setdefault(rq, set()).add((v(b, "kind"), f"{v(b, 'kind').capitalize()} of {who} ({sorted(pe['p'])[0]})"))
    rids = list(rel_of)
    n0 = len(people)
    for i in range(0, len(rids), 300):
        res = sparql(q_details(rids[i:i + 300]))
        if res is None:
            failed += 1
            continue
        for b in res:
            rq = v(b, "p").rsplit("/", 1)[-1]
            for kind, txt in rel_of.get(rq, ()):
                add([b], "Family member: " + txt)
                people[rq]["r"] = kind
    print(f"[relatives] +{len(people) - n0} family members; failed batches: {failed}", flush=True)

    out = []
    for e in people.values():
        names = sorted(e["n"]) or sorted(e["o"])
        if not names:
            continue
        rec = {"i": e["i"], "t": "P", "n": names}
        if e["o"] and e["n"]: rec["o"] = sorted(e["o"])
        if e["d"]: rec["d"] = sorted(e["d"])[:3]
        if e["c"]: rec["c"] = sorted(e["c"])[:3]
        ps = {r for r in e["p"] if not (" (left " in r and r.split(" (left ")[0] in e["p"])}
        rec["p"] = sorted(ps, key=lambda r: (" (left " in r, r))[:2]
        if e.get("r"): rec["r"] = e["r"]
        out.append(rec)
    if len(out) < 1000:
        raise SystemExit(f"only {len(out)} PEPs; refusing to overwrite")
    OUT.mkdir(parents=True, exist_ok=True)
    body = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
    (OUT / "pep.json").write_bytes(body.encode())
    import hashlib
    meta_p = OUT / "meta.json"
    meta = json.loads(meta_p.read_text()) if meta_p.exists() else {"sources": {}}
    import datetime as dt
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    meta["sources"]["pep"] = {"label": "PEP and family members (Wikidata, CC0)", "url": WDQS, "count": len(out),
                              "published": now[:10], "fetched_at": now, "status": "ok", "kind": "pep",
                              "sha256": hashlib.sha256(body.encode()).hexdigest()}
    meta_p.write_text(json.dumps(meta, ensure_ascii=False, indent=1))
    print(f"done: {len(out)} PEPs")


if __name__ == "__main__":
    sys.exit(main())
