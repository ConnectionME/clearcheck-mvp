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
# Wave 2 (Egor, 19.12.2026): EU-27, UK, Switzerland: all national offices, dated terms only
# (Wikidata holds many undated historic office holders for these countries).
WAVE2 = ["Q40", "Q31", "Q219", "Q224", "Q229", "Q213", "Q35", "Q191", "Q33", "Q142", "Q183", "Q41", "Q28",
         "Q27", "Q38", "Q211", "Q37", "Q32", "Q233", "Q55", "Q36", "Q45", "Q218", "Q214", "Q215", "Q29", "Q34",
         "Q145", "Q39", "Q458"]
# Wave 3 (Egor, 19.12.2026): China (incl. Hong Kong, Macau), Taiwan and Southeast Asia: all national
# offices, dated or undated (Wikidata often omits term dates here; details still drop people dead before 2010).
WAVE3 = ["Q148", "Q8646", "Q14773", "Q865", "Q334", "Q833", "Q252", "Q869", "Q881", "Q928", "Q836", "Q424",
         "Q819", "Q921", "Q574"]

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


def q_focus_wide(country: str, dated: bool = False) -> str:
    """Wave 1/2 (deeper coverage) for a country: any office whose jurisdiction is the country itself
    (federal level). Wave 1: dated after CUTOFF or undated. Wave 2 (dated=True): dated terms only."""
    flt = (f'(BOUND(?end) && ?end >= "{CUTOFF}"^^xsd:dateTime) || (!BOUND(?end) && BOUND(?start) && ?start >= "1995-01-01"^^xsd:dateTime)'
           if dated else f'!BOUND(?end) || ?end >= "{CUTOFF}"^^xsd:dateTime')
    return f"""SELECT DISTINCT ?p ?posl ?lvl ?end WHERE {{
  ?pos wdt:P1001 wd:{country} .
  BIND("n" AS ?lvl)
  ?p p:P39 ?st . ?st ps:P39 ?pos .
  OPTIONAL {{ ?st pq:P582 ?end }}
  OPTIONAL {{ ?st pq:P580 ?start }}
  FILTER({flt})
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


CY2LAT = dict(zip("абвгдеёжзийклмнопрстуфхцчшщъыьэюяўқғҳ",
                  ["a", "b", "v", "g", "d", "e", "e", "zh", "z", "i", "y", "k", "l", "m", "n", "o", "p", "r", "s", "t",
                   "u", "f", "kh", "ts", "ch", "sh", "shch", "", "y", "", "e", "yu", "ya", "o", "q", "g", "h"]))


def latin(s: str) -> str:
    return "".join(CY2LAT.get(ch, CY2LAT.get(ch.lower(), ch).capitalize() if ch.isupper() and ch.lower() in CY2LAT else ch)
                   for ch in s)


def norm_name(s: str) -> str:
    import re
    t = latin(s).lower()
    toks = sorted(x for x in re.split(r"[^a-z]+", t) if len(x) > 1)
    return " ".join(toks[:2]) if len(toks) >= 2 else " ".join(toks)


def http_json(url: str):
    for attempt in range(3):
        try:
            r = requests.get(url, headers={"User-Agent": UA, "Accept": "application/json"}, timeout=60)
            r.raise_for_status()
            return r.json()
        except Exception:
            if attempt == 2:
                raise
            time.sleep(10)


def official_uz():
    """Legislative Chamber (parliament.gov.uz) and Senate (senat.uz) of Uzbekistan: official site APIs."""
    out = []
    for d in http_json("https://parliament.gov.uz/api/v1/structure/deputy/list/"):
        cy = " ".join(x for x in (d.get("last_name"), d.get("first_name"), d.get("middle_name")) if x)
        short = " ".join(x for x in (d.get("first_name"), d.get("last_name")) if x)
        out.append({"id": f"UZ-LC-{d['id']}", "names": [latin(cy), latin(short)], "orig": [cy],
                    "country": "Uzbekistan", "url": f"https://parliament.gov.uz/ru/deputies/{d.get('id')}",
                    "role": "Legislative Chamber of Uzbekistan: " + ((d.get("work_place") or "Deputy").strip()[:150])})
    page, n = 1, 0
    while page < 30:
        js = http_json(f"https://senat.uz/api/v1/site/person/list/?page={page}")
        res = (js.get("data") or {}).get("results") or []
        for d in res:
            cy = d.get("full_name", "").strip()
            if not cy:
                continue
            parts = cy.split()
            out.append({"id": f"UZ-SN-{d['id']}", "names": [latin(cy)] + ([latin(parts[1] + " " + parts[0])] if len(parts) > 1 else []),
                        "orig": [cy], "country": "Uzbekistan", "url": "https://senat.uz/ru/senators",
                        "role": "Senate of Uzbekistan: " + ((d.get("work_place") or "Senator").strip()[:150])})
        n += len(res)
        if not res or n >= (js.get("data") or {}).get("count", 0):
            break
        page += 1
    return out


def official_ep():
    """European Parliament open data: current MEPs."""
    out, off = [], 0
    while off < 2000:
        js = http_json(f"https://data.europarl.europa.eu/api/v2/meps/show-current?format=application%2Fld%2Bjson&offset={off}&limit=100")
        rows = js.get("data") or []
        for d in rows:
            name = " ".join(x for x in (d.get("givenName"), d.get("familyName")) if x) or d.get("label", "")
            out.append({"id": f"EP-{d.get('identifier')}", "names": [name], "country": d.get("api:country-of-representation", ""),
                        "url": f"https://www.europarl.europa.eu/meps/en/{d.get('identifier')}",
                        "role": f"Member of the European Parliament ({d.get('api:country-of-representation', '')})"})
        if len(rows) < 100:
            break
        off += 100
    return out


def official_uk():
    """UK Parliament Members API: current MPs (House 1) and members of the House of Lords (House 2)."""
    import re
    out = []
    for house, label in ((1, "UK House of Commons: MP"), (2, "UK House of Lords: member")):
        skip = 0
        while skip < 2000:
            js = http_json(f"https://members-api.parliament.uk/api/Members/Search?House={house}&IsCurrentMember=true&skip={skip}&take=20")
            items = js.get("items") or []
            for it in items:
                m = it.get("value") or {}
                nm = m.get("nameDisplayAs", "")
                nm = re.sub(r"^(Mr|Mrs|Ms|Miss|Dr|Sir|Dame|Lord|Lady|Baroness|Baron|Viscount|Earl|Countess|Marquess|Duke|The)\.?\s+", "", nm)
                nm = re.sub(r"\s+of\s+.*$", "", nm).strip()
                frm = ((m.get("latestHouseMembership") or {}).get("membershipFrom") or "").strip()
                out.append({"id": f"UK-{m.get('id')}", "names": [nm], "country": "United Kingdom",
                            "url": f"https://members.parliament.uk/member/{m.get('id')}/contactinformation",
                            "role": label + (f" for {frm}" if house == 1 and frm else "")})
            if len(items) < 20:
                break
            skip += 20
    return out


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
    for c in WAVE1 + WAVE2 + WAVE3:
        n0 = len(roles)
        res = sparql(q_focus_wide(c, dated=c in WAVE2))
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
        for br in (("soe", "owned") if c in WAVE1 else ()):
            r = sparql(q_soe(c, br))
            if r is None:
                failed += 1
            res += r or []
        for b in res:
            t = {"P169": "CEO", "P488": "Chair", "P1037": "Director"}.get(v(b, "prop").rsplit("/", 1)[-1], "Executive")
            roles.setdefault(v(b, "p").rsplit("/", 1)[-1], set()).add(f"State company: {t}, {v(b, 'orgl')}" + left(b))
        print(f"[wave{1 if c in WAVE1 else 2 if c in WAVE2 else 3} {c}] +{len(roles) - n0} new holders", flush=True)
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

    # Official parliament registers: add sitting members Wikidata does not have yet.
    known = set()
    for e in people.values():
        for nm in list(e["n"]) + list(e["o"]):
            known.add(norm_name(nm))
    for fn in (official_uz, official_ep, official_uk):
        try:
            got = fn()
        except Exception as ex:
            print(f"[{fn.__name__}] failed: {type(ex).__name__}: {ex}"[:200], flush=True)
            continue
        added = 0
        for rec in got:
            rec["names"] = [n for n in rec["names"] if len(n.split()) >= 2]  # one-word names (e.g. peers' titles) cause false hits
            if not rec["names"] or any(norm_name(n) in known for n in rec["names"]):
                continue
            people[rec["id"]] = {"i": rec["id"], "t": "P", "n": set(rec["names"]), "o": set(rec.get("orig", [])),
                                 "d": set(), "c": {rec["country"]}, "p": {rec["role"]}, "u": rec["url"]}
            for n in rec["names"]:
                known.add(norm_name(n))
            added += 1
        print(f"[{fn.__name__}] {len(got)} sitting members, +{added} not in Wikidata", flush=True)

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
        if e.get("u"): rec["u"] = e["u"]
        out.append(rec)
    if len(out) < 1000:
        raise SystemExit(f"only {len(out)} PEPs; refusing to overwrite")
    OUT.mkdir(parents=True, exist_ok=True)
    body = json.dumps(out, ensure_ascii=False, separators=(",", ":"))
    (OUT / "pep.json").write_bytes(body.encode())
    import hashlib
    import datetime as dt
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    # Written to its own file; the workflow merges it into meta.json after pulling the latest
    # list updates, so a long PEP build never overwrites newer sanctions-list metadata.
    (OUT / "pep_meta.json").write_text(json.dumps({"label": "PEP and family members (Wikidata, CC0)", "url": WDQS,
        "count": len(out), "published": now[:10], "fetched_at": now, "status": "ok", "kind": "pep",
        "sha256": hashlib.sha256(body.encode()).hexdigest()}, indent=1))
    print(f"done: {len(out)} PEPs")


if __name__ == "__main__":
    sys.exit(main())
