#!/usr/bin/env python3
"""Download official sanctions lists and build compact JSON indexes for the web app.

Sources (all official, free to use):
  ofac_sdn   US Treasury OFAC SDN list (public domain)
  ofac_cons  US Treasury OFAC Consolidated non-SDN list (public domain)
  un         UN Security Council Consolidated List
  eu         EU Financial Sanctions Files (consolidated list)
  uk         UK Sanctions List (FCDO), the single UK list since 28 Jan 2026
  uae        UAE Local Terrorist List (EOCN / Executive Office for Control & Non-Proliferation)

Each source is written to docs/data/<source>.json. If a download or parse fails, the
previous file is kept and meta.json marks that source as stale, so one broken
publisher never empties the index.

Usage:
  python scripts/build_index.py                 # download everything
  python scripts/build_index.py --offline DIR   # parse local files from DIR (tests)
"""
from __future__ import annotations

import argparse
import hashlib
import csv
import datetime as dt
import io
import json
import re
import sys
import traceback
from pathlib import Path
from urllib.parse import urljoin

from lxml import etree, html

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "data"
MANUAL = ROOT / "data" / "manual"

UA = "Mozilla/5.0 (compatible; ClearCheck-MVP list updater; +https://github.com)"

SOURCES = {
    "ofac_sdn": {
        "label": "OFAC SDN (USA)",
        "url": "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML",
        "file": "SDN.XML",
    },
    "ofac_cons": {
        "label": "OFAC Consolidated non-SDN (USA)",
        "url": "https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/CONSOLIDATED.XML",
        "file": "CONSOLIDATED.XML",
    },
    "un": {
        "label": "UN Security Council Consolidated List",
        "url": "https://scsanctions.un.org/resources/xml/en/consolidated.xml",
        "file": "un.xml",
    },
    "eu": {
        "label": "EU Consolidated Financial Sanctions",
        "url": "https://webgate.ec.europa.eu/fsd/fsf/public/files/xmlFullSanctionsList_1_1/content?token=dG9rZW4tMjAxNw",
        "file": "eu.xml",
    },
    "uk": {
        "label": "UK Sanctions List (FCDO)",
        "url": "https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.csv",
        "file": "uk.csv",
    },
    "us_trade": {
        "label": "US export control lists (BIS Entity, Denied Persons, Unverified, MEU; State Dept.)",
        "url": "https://data.trade.gov/downloadable_consolidated_screening_list/v1/consolidated.json",
        "file": "csl.json",
    },
    "ch_seco": {
        "label": "Switzerland SECO sanctions",
        "url": "https://www.sesam.search.admin.ch/sesam-search-web/pages/downloadXmlGesamtliste.xhtml?lang=en&action=downloadXmlGesamtlisteAction",
        "file": "seco.xml",
    },
    "ca_sema": {
        "label": "Canada Consolidated Autonomous Sanctions",
        "url": "https://www.international.gc.ca/world-monde/assets/office_docs/international_relations-relations_internationales/sanctions/sema-lmes.xml",
        "file": "ca.xml",
    },
    "au_dfat": {
        "label": "Australia DFAT Consolidated List",
        "url": "https://www.dfat.gov.au/sites/default/files/Australian_Sanctions_Consolidated_List.xlsx",
        "file": "dfat.xlsx",
    },
    "uae": {
        "label": "UAE Local Terrorist List (EOCN)",
        "url": "https://www.uaeiec.gov.ae/en-us/un-page?p=2",
        "file": "uae.xlsx",
    },
}


# ---------------------------------------------------------------- helpers

def clean(s) -> str:
    if s is None:
        return ""
    s = str(s).replace("\xa0", " ")
    return re.sub(r"\s+", " ", s).strip()


def uniq(items):
    seen, out = set(), []
    for x in items:
        x = clean(x)
        if x and x.lower() not in seen:
            seen.add(x.lower())
            out.append(x)
    return out


def has_non_latin(s: str) -> bool:
    return bool(re.search(r"[Ѐ-ӿ؀-ۿݐ-ݿ一-鿿]", s or ""))


def entry(id_, type_, names, dobs=(), countries=(), programs=(), listed="", extra=""):
    names = uniq(names)
    if not names:
        return None
    latin = [n for n in names if not has_non_latin(n)]
    orig = [n for n in names if has_non_latin(n)]
    e = {"i": str(id_), "t": type_, "n": latin or orig}
    if latin and orig:
        e["o"] = orig
    d = uniq(dobs)
    if d:
        e["d"] = d
    c = uniq(countries)
    if c:
        e["c"] = c
    p = uniq(programs)
    if p:
        e["p"] = p
    if listed:
        e["l"] = clean(listed)[:10]
    if extra:
        e["x"] = clean(extra)[:300]
    return e


def strip_ns(tree):
    for el in tree.iter():
        if isinstance(el.tag, str) and "}" in el.tag:
            el.tag = el.tag.split("}", 1)[1]
    return tree


def parse_xml(data: bytes):
    parser = etree.XMLParser(recover=True, huge_tree=True, resolve_entities=False, no_network=True)
    return strip_ns(etree.fromstring(data, parser))


def t(el, path):
    x = el.find(path)
    return clean(x.text) if x is not None and x.text else ""


# ---------------------------------------------------------------- OFAC

def parse_ofac(data: bytes):
    root = parse_xml(data)
    published = t(root, "publshInformation/Publish_Date")
    out = []
    for e in root.iter("sdnEntry"):
        typ = {"Individual": "P", "Entity": "E", "Vessel": "V", "Aircraft": "A"}.get(t(e, "sdnType"), "E")
        def full(node):
            first, last = t(node, "firstName"), t(node, "lastName")
            return clean(f"{first} {last}")
        names = [full(e)]
        for a in e.iter("aka"):
            names.append(full(a))
        dobs = [t(x, "dateOfBirth") for x in e.iter("dateOfBirthItem")]
        countries = [t(x, "country") for x in e.iter("nationality")]
        countries += [t(x, "country") for x in e.iter("citizenship")]
        programs = [clean(p.text) for p in e.iter("program")]
        en = entry(t(e, "uid"), typ, names, dobs, countries, programs)
        if en:
            out.append(en)
    return out, normalize_date(published)


# ---------------------------------------------------------------- UN

def parse_un(data: bytes):
    root = parse_xml(data)
    published = root.get("dateGenerated", "")
    out = []
    for kind, tag, alias_tag in (("P", "INDIVIDUAL", "INDIVIDUAL_ALIAS"), ("E", "ENTITY", "ENTITY_ALIAS")):
        for e in root.iter(tag):
            parts = [t(e, f) for f in ("FIRST_NAME", "SECOND_NAME", "THIRD_NAME", "FOURTH_NAME")]
            names = [" ".join(p for p in parts if p)]
            orig = t(e, "NAME_ORIGINAL_SCRIPT")
            if orig:
                names.append(orig)
            for a in e.iter(alias_tag):
                names.append(t(a, "ALIAS_NAME"))
            dobs = []
            for d in e.iter("INDIVIDUAL_DATE_OF_BIRTH"):
                dobs.append(t(d, "DATE") or t(d, "YEAR"))
            countries = [clean(v.text) for n in e.iter("NATIONALITY") for v in n.iter("VALUE") if v.text]
            ref = t(e, "REFERENCE_NUMBER") or t(e, "DATAID")
            en = entry(ref, kind, names, dobs, countries, [t(e, "UN_LIST_TYPE")], t(e, "LISTED_ON"))
            if en:
                out.append(en)
    return out, normalize_date(published)


# ---------------------------------------------------------------- EU

EU_MAP_API = "https://www.sanctionsmap.eu/api/v1/regime"


def fetch_eu_map() -> bytes:
    """Fallback when the EC FSF server (webgate) is down: the EU Sanctions Map,
    the Council/Commission's official site, publishes the same FSD persons and
    entities per regime (names and aliases; no birth dates)."""
    regimes = json.loads(fetch(EU_MAP_API))["data"]
    members: dict[str, dict] = {}
    for rg in regimes:
        if not (rg.get("has_fsd_members") or rg.get("has_members")):
            continue
        det = json.loads(fetch(f"{EU_MAP_API}/{rg['id']}"))["data"]
        for ms in det.get("measures", {}).get("data", []):
            for ls in ms.get("lists", {}).get("data", []):
                for m in ls.get("members", {}).get("data", []):
                    d = m.get("data") or {}
                    if not d.get("name"):
                        continue
                    key = str(d.get("FSD_ID") or d["name"])
                    cur = members.setdefault(key, {**d, "programmes": set()})
                    cur["programmes"].add(d.get("programme") or ",".join(rg.get("programme") or []))
    out = [{**v, "programmes": sorted(x for x in v["programmes"] if x)} for v in members.values()]
    return json.dumps({"sanctionsmap": out}).encode()


def parse_eu_map(obj):
    out, latest = [], 0
    for d in obj["sanctionsmap"]:
        parts = [p.strip() for p in d["name"].split(",") if p.strip()]
        typ = "P" if d.get("type") == "P" else "E"
        if len(parts) == 2:  # "Last, First" or two aliases: keep both readings
            parts.append(" ".join(parts))
        multi = [p for p in parts if len(p.split()) > 1]
        # A lone one-word alias of a person (e.g. a nickname) only adds noise
        # when the record already has full names.
        names = multi if typ == "P" and multi else parts
        cd = d.get("creation_date") or 0
        latest = max(latest, cd)
        listed = dt.datetime.fromtimestamp(cd, dt.timezone.utc).date().isoformat() if cd else ""
        en = entry(f"EU-{d.get('FSD_ID') or ''}", typ, names, [], [], d.get("programmes") or [], listed)
        if en:
            out.append(en)
    return out, ""


def parse_eu(data: bytes):
    if data[:20].lstrip().startswith(b'{"sanctionsmap"'):
        return parse_eu_map(json.loads(data))
    root = parse_xml(data)
    published = root.get("generationDate", "")
    out = []
    for e in root.iter("sanctionEntity"):
        st = e.find("subjectType")
        code = st.get("code", "") if st is not None else ""
        typ = "P" if code == "person" else "E"
        names = []
        for na in e.iter("nameAlias"):
            whole = na.get("wholeName") or " ".join(
                x for x in (na.get("firstName"), na.get("middleName"), na.get("lastName")) if x)
            names.append(whole)
        dobs = [b.get("birthdate") or b.get("year") or "" for b in e.iter("birthdate")]
        countries = [c.get("countryDescription", "") for c in e.iter("citizenship")]
        progs = [r.get("programme", "") for r in e.iter("regulation")]
        ref = e.get("euReferenceNumber") or e.get("logicalId", "")
        listed = e.get("designationDate", "")
        en = entry(ref, typ, names, dobs, countries, progs, listed)
        if en:
            out.append(en)
    return out, normalize_date(published)


# ---------------------------------------------------------------- UK

def _col(headers, *needles, exclude=()):
    for i, h in enumerate(headers):
        hl = h.lower()
        if all(n in hl for n in needles) and not any(x in hl for x in exclude):
            return i
    return None


def parse_uk(data: bytes):
    text = data.decode("utf-8-sig", errors="replace")
    rows = list(csv.reader(io.StringIO(text)))
    published = ""
    hdr_i = None
    for i, r in enumerate(rows[:10]):
        joined = " ".join(r).lower()
        if "unique id" in joined and "name 6" in joined:
            hdr_i = i
            break
        m = re.search(r"(\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}-[A-Za-z]{3}-\d{4})", " ".join(r))
        if m and not published:
            published = m.group(1)
    if hdr_i is None:
        raise ValueError("UK CSV: header row with 'Unique ID' and 'Name 6' not found")
    h = [clean(x) for x in rows[hdr_i]]
    c_id = _col(h, "unique id")
    c_names = [_col(h, f"name {k}") for k in range(1, 7)]
    c_nonlat = _col(h, "non-latin script", exclude=("type", "language"))
    c_type = _col(h, "individual", "entity") or _col(h, "designation type")
    c_dob = _col(h, "d.o.b") if _col(h, "d.o.b") is not None else _col(h, "birth")
    c_nat = _col(h, "nationalit")
    c_regime = _col(h, "regime")
    c_desig = _col(h, "date designated")
    c_upd = _col(h, "last updated")

    groups: dict[str, dict] = {}
    for r in rows[hdr_i + 1:]:
        if not r or c_id is None or c_id >= len(r):
            continue
        uid = clean(r[c_id])
        if not uid:
            continue
        g = groups.setdefault(uid, {"names": [], "dobs": [], "nat": [], "prog": [], "type": "E", "listed": ""})
        get = lambda c: clean(r[c]) if c is not None and c < len(r) else ""
        # Name 6 is the surname / full entity name, Name 1..5 are given names.
        given = [get(c) for c in c_names[:5]]
        name = " ".join([x for x in given if x] + [get(c_names[5])])
        g["names"].append(name)
        if get(c_nonlat):
            g["names"].append(get(c_nonlat))
        typ = get(c_type).lower()
        if typ.startswith("indiv"):
            g["type"] = "P"
        elif typ.startswith("ship"):
            g["type"] = "V"
        for d in re.split(r"[|;]", get(c_dob)):
            g["dobs"].append(d)
        g["nat"] += re.split(r"[|;]|\(\d+\)", get(c_nat))
        g["prog"].append(get(c_regime))
        g["listed"] = g["listed"] or get(c_desig)
        if not published and get(c_upd):
            pass
    out = []
    for uid, g in groups.items():
        en = entry(uid, g["type"], g["names"], g["dobs"], g["nat"], g["prog"], normalize_date(g["listed"]))
        if en:
            out.append(en)
    return out, normalize_date(published)


# ---------------------------------------------------------------- UAE

def find_uae_file_url(page: bytes, base: str):
    """EOCN publishes the consolidated Local Terrorist List as a PDF behind
    /API/Upload/DownloadFile?FileID=...; the anchor text is "Local Terrorist List"."""
    doc = html.fromstring(page)
    for a in doc.iter("a"):
        href = a.get("href") or ""
        if "DownloadFile" in href and clean(a.text_content()).lower() == "local terrorist list":
            return urljoin(base, href)
    links = []
    for a in doc.iter("a"):
        href = a.get("href") or ""
        label = clean(a.text_content()).lower()
        if re.search(r"\.(xlsx|xls)(\?|$)", href, re.I):
            score = 0
            if "local" in (href + label).lower() or "محلي" in label:
                score += 2
            if "terror" in (href + label).lower():
                score += 1
            links.append((score, urljoin(base, href)))
    links.sort(key=lambda x: -x[0])
    return links[0][1] if links else None


def parse_table_rows(rows):
    """Generic parser for the UAE list (xlsx/xls/html table). Finds the header row by keywords."""
    rows = [[clean(c) for c in r] for r in rows]
    hdr_i = None
    for i, r in enumerate(rows[:30]):
        j = " ".join(r).lower()
        if ("name" in j or "الاسم" in j) and len([c for c in r if c]) >= 3:
            hdr_i = i
            break
    if hdr_i is None:
        raise ValueError("UAE: header row not found")
    h = [x.lower() for x in rows[hdr_i]]
    def col(*keys, exclude=()):
        for i, x in enumerate(h):
            if any(k in x for k in keys) and not any(e in x for e in exclude):
                return i
        return None
    c_en = col("english name", "name (english)", "name in english", "full name", "name", exclude=("arabic", "عرب", "alias", "other", "type"))
    c_ar = col("arabic", "الاسم", "عرب")
    c_alias = col("alias", "other name", "a.k.a")
    c_dob = col("birth", "dob", "ميلاد")
    c_nat = col("nationality", "جنسية")
    c_type = col("type", "category", "classification", "النوع", "individual")
    c_ref = col("ref", "number", "no.", "s/n", "serial", "#", "رقم")
    c_date = col("listing date", "date of listing", "designation date", "date listed")
    out = []
    for k, r in enumerate(rows[hdr_i + 1:], 1):
        get = lambda c: r[c] if c is not None and c < len(r) else ""
        names = [get(c_en), get(c_ar)] + re.split(r"[;\n|]", get(c_alias))
        if not any(clean(n) for n in names):
            continue
        typ_raw = get(c_type).lower()
        typ = "E" if any(w in typ_raw for w in ("entit", "kiyan", "كيان", "company", "organi")) else "P"
        if not typ_raw and c_dob is not None and not get(c_dob):
            typ = "E" if re.search(r"\b(ltd|llc|company|est|group|trading|org|foundation|association)\b", get(c_en).lower()) else "P"
        en = entry(get(c_ref) or f"UAE-{k}", typ, names, [get(c_dob)], [get(c_nat)], ["UAE Local Terrorist List"], normalize_date(get(c_date)))
        if en:
            out.append(en)
    return out


def read_spreadsheet(data: bytes, name_hint: str):
    if data[:4] == b"PK\x03\x04":
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
        out = []
        for ws in wb.worksheets:
            rows = [list(r) for r in ws.iter_rows(values_only=True)]
            try:
                out += parse_table_rows(rows)
            except ValueError:
                continue
        return out
    if data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1":
        import xlrd
        book = xlrd.open_workbook(file_contents=data)
        out = []
        for sh in book.sheets():
            rows = [sh.row_values(i) for i in range(sh.nrows)]
            try:
                out += parse_table_rows(rows)
            except ValueError:
                continue
        return out
    # HTML table (some sites serve .xls that is really HTML)
    doc = html.fromstring(data)
    out = []
    for tbl in doc.iter("table"):
        rows = [[clean(c.text_content()) for c in tr.iter("td", "th")] for tr in tbl.iter("tr")]
        try:
            out += parse_table_rows(rows)
        except ValueError:
            continue
    return out


AR_RE = re.compile(r"[\u0600-\u06FF]")
MIRROR = str.maketrans("()[]", ")(][")


LAM_ALEF = {"\uFEFB": "لا", "\uFEFC": "لا", "\uFEF7": "لأ", "\uFEF8": "لأ",
            "\uFEF9": "لإ", "\uFEFA": "لإ", "\uFEF5": "لآ", "\uFEF6": "لآ"}


def vis_norm(s: str) -> str:
    """Normalise visual-order PDF Arabic: lam-alef ligatures to (reversed) letters, presentation forms to base."""
    import unicodedata
    s = "".join(LAM_ALEF.get(ch, ch) for ch in (s or ""))
    return unicodedata.normalize("NFKC", s)


def hkey(s: str) -> str:
    """Matching key for headers: no alef/lam/spaces, so ligature order never matters."""
    return re.sub(r"[\sاأإآلٱ()]", "", vis_norm(s))


def fix_rtl(s: str) -> str:
    """pdfplumber returns Arabic in visual (reversed) order. Reverse word order, and the
    letters of Arabic words; keep numbers and Latin words as they are."""
    s = clean(vis_norm(s))
    if not AR_RE.search(s):
        return s
    out = []
    for w in reversed(s.split(" ")):
        w = w.translate(MIRROR)
        out.append(w[::-1] if AR_RE.search(w) else w)
    return " ".join(out)


def _rev(s):  # header keyword as it appears in the PDF (reversed), as a matching key
    return hkey(s[::-1])


def parse_uae_pdf(data: bytes):
    import pdfplumber
    K_LAT = _rev("بالحروف اللاتينية")
    K_AR = _rev("العربية")
    K_FULL = _rev("الاسم الكامل")
    K_DOB = _rev("تاريخ الميلاد")
    K_NAT = _rev("الجنسية")
    K_DELIST = _rev("رفع الإدراج")
    K_REMOVED = _rev("المرفوعة")
    PERSON, ENTITY = _rev("شخص"), _rev("كيان")
    cols, delisted, out, seen = None, False, [], set()
    with pdfplumber.open(io.BytesIO(data)) as pdf:
        for page in pdf.pages:
            for tbl in page.extract_tables():
                for row in tbl:
                    cells = [clean(vis_norm(c or "").replace("\n", " ")) for c in row]
                    keys = [hkey(c) for c in cells]
                    joined = " ".join(keys)
                    if K_REMOVED in joined and len([c for c in cells if c]) <= 2:
                        delisted = True           # section title: removed names
                        continue
                    if K_FULL in joined and (K_LAT in joined or K_AR in joined):
                        c = {"n": len(cells)}
                        for i, h in enumerate(keys):
                            if K_FULL in h and K_LAT in h: c["lat"] = i
                            elif K_FULL in h and K_AR in h: c["ar"] = i
                            elif K_DOB in h: c["dob"] = i
                            elif K_NAT in h and "nat" not in c: c["nat"] = i
                        delisted = delisted or K_DELIST in joined
                        cols = c
                        continue
                    if len([c for c in cells if c]) <= 2 and not re.fullmatch(r"\d+", cells[-1] if cells else ""):
                        # new section title (e.g. listed entities) resets the delisted flag
                        if joined and K_REMOVED not in joined:
                            delisted = False
                        continue
                    if not cols or not cells or not re.fullmatch(r"\d{1,4}", cells[-1]) or delisted:
                        continue
                    if len(cells) != cols["n"]:
                        continue
                    get = lambda k: cells[cols[k]] if k in cols and cols[k] < len(cells) and cells[cols[k]] != "-" else ""
                    typ = "E" if any(ENTITY in x for x in keys[-3:]) else "P"
                    lat, ar = get("lat"), fix_rtl(get("ar"))
                    if not lat and not ar:
                        continue
                    key = (lat.lower(), ar)
                    if key in seen:
                        continue
                    seen.add(key)
                    program = next((fix_rtl(x) for x, k in zip(cells, keys) if re.search(r"20\d\d", x) and _rev("قرار") in k), "")
                    en = entry(f"UAE-{typ}-{cells[-1]}", typ, [lat, ar], [get("dob")], [fix_rtl(get("nat"))],
                               ["UAE Local Terrorist List"], extra=program)
                    if en:
                        out.append(en)
    return out


def parse_uae(data: bytes):
    if data[:4] == b"%PDF":
        return parse_uae_pdf(data), ""
    return read_spreadsheet(data, "uae"), ""


# ---------------------------------------------------------------- US Trade CSL (non-Treasury parts)

def parse_us_trade(data: bytes):
    d = json.loads(data)
    rows = d.get("results", d)
    out = []
    for i, x in enumerate(rows):
        src = clean(x.get("source"))
        if "Treasury" in src:          # OFAC lists are loaded directly
            continue
        short = re.search(r"\(([A-Z]+)\)", src)
        typ_raw = clean(x.get("type")).lower()
        typ = "P" if typ_raw == "individual" else "V" if typ_raw == "vessel" else "E" if typ_raw == "entity" else "U"
        names = [x.get("name")] + list(x.get("alt_names") or [])
        dobs = []
        for dd in (x.get("dates_of_birth") or "").split(";") if isinstance(x.get("dates_of_birth"), str) else (x.get("dates_of_birth") or []):
            dobs.append(dd)
        countries = list(x.get("nationalities") or []) + list(x.get("citizenships") or [])
        en = entry(x.get("id") or f"CSL-{i}", typ, names, dobs, countries, [src], x.get("start_date") or "",
                   extra=clean(x.get("license_requirement") or x.get("remarks") or ""))
        if en:
            out.append(en)
    return out, ""


# ---------------------------------------------------------------- Switzerland SECO

def parse_seco(data: bytes):
    root = parse_xml(data)
    published = root.get("date", "")
    progs = {}
    for sp in root.iter("sanctions-program"):
        key = next((clean(k.text) for k in sp.iter("program-key") if k.get("lang") == "eng"), "")
        for ss in sp.iter("sanctions-set"):
            progs[ss.get("ssid")] = key
    out = []
    for tgt in root.iter("target"):
        kind = next((c.tag for c in tgt if c.tag in ("individual", "entity", "object")), "entity")
        typ = {"individual": "P", "entity": "E"}.get(kind, "V")
        names, dobs, countries = [], [], []
        for ident in tgt.iter("identity"):
            for nm in ident.iter("name"):
                parts = sorted(nm.findall("name-part"), key=lambda p: int(p.get("order", "0")))
                vals = [t(p, "value") for p in parts]
                names.append(" ".join(v for v in vals if v))
                for k, p in enumerate(parts):
                    for sv in p.findall("spelling-variant"):
                        alt = vals[:k] + [clean(sv.text)] + vals[k + 1:]
                        names.append(" ".join(v for v in alt if v))
            for d in ident.iter("day-month-year"):
                y, m, dd = d.get("year"), d.get("month"), d.get("day")
                if y:
                    dobs.append("-".join(x.zfill(2) for x in (y, m, dd) if x))
            for n in ident.iter("nationality"):
                c = n.find("country")
                if c is not None and clean(c.text):
                    countries.append(clean(c.text))
        sset = t(tgt, "sanctions-set-id")
        en = entry(f"CH-{tgt.get('ssid')}", typ, names[:40], dobs, countries, [progs.get(sset, "SECO")])
        if en:
            out.append(en)
    return out, normalize_date(published)


# ---------------------------------------------------------------- Canada SEMA

def parse_ca(data: bytes):
    root = parse_xml(data)
    out = []
    for i, r in enumerate(root.iter("record")):
        g = lambda tag: t(r, tag)
        ent = g("EntityOrShip-EntiteOuNavire")
        last, given = g("LastName-NomDeFamille"), g("GivenName-Prenom")
        typ = "E" if ent else "P"
        if ent and g("ShipIMONumber-NumeroOMIDuNavire"):
            typ = "V"
        names = [ent] if ent else [f"{given} {last}"]
        names += [a for a in re.split(r"[;,]|\bor\b", g("Aliases-Alias")) if len(clean(a)) > 2]
        en = entry(f"CA-{g('Schedule-Annexe')}-{g('Item-NumeroDarticle')}-{i}", typ, names,
                   [g("DateOfBirthOrShipBuildDate-DateDeNaissanceOuDateDeConstructionDuNavire")], [],
                   [f"Canada SEMA: {g('Country-Pays')}"], g("DateOfListing-DateDinscription"))
        if en:
            out.append(en)
    return out, ""


# ---------------------------------------------------------------- Australia DFAT

def parse_dfat(data: bytes):
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    h = [clean(x).lower() for x in rows[0]]
    ix = {k: h.index(k) for k in h}
    groups: dict[str, dict] = {}
    for r in rows[1:]:
        get = lambda k: clean(r[ix[k]]) if k in ix and ix[k] < len(r) and r[ix[k]] is not None else ""
        ref = re.match(r"\d+", get("reference"))
        if not ref:
            continue
        g = groups.setdefault(ref.group(0), {"n": [], "d": [], "c": [], "p": [], "t": "E", "l": ""})
        g["n"].append(get("name of individual or entity"))
        if get("type").lower().startswith("indiv"):
            g["t"] = "P"
        elif get("type").lower().startswith("vess"):
            g["t"] = "V"
        g["d"] += [x for x in get("date of birth").split(",") if x.strip()]
        g["c"] += [get("citizenship")]
        g["p"] += [get("committees")]
    out = []
    for ref, g in groups.items():
        en = entry(f"AU-{ref}", g["t"], g["n"], g["d"], g["c"], g["p"])
        if en:
            out.append(en)
    return out, ""


PARSERS = {"us_trade": parse_us_trade, "ch_seco": parse_seco, "ca_sema": parse_ca, "au_dfat": parse_dfat, "ofac_sdn": parse_ofac, "ofac_cons": parse_ofac, "un": parse_un, "eu": parse_eu, "uk": parse_uk, "uae": parse_uae}


# ---------------------------------------------------------------- dates

def normalize_date(s: str) -> str:
    s = clean(s)
    if not s:
        return ""
    for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%m/%d/%Y", "%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%Y-%m-%dT%H:%M:%S"):
        for cand in (s[:19] if "T" in s else s[:10], s[:11]):
            try:
                return dt.datetime.strptime(cand, fmt).date().isoformat()
            except ValueError:
                pass
    m = re.match(r"(\d{4}-\d{2}-\d{2})", s)
    return m.group(1) if m else s[:20]


# ---------------------------------------------------------------- fetch

def fetch(url: str) -> bytes:
    import time
    import requests
    for attempt in range(4):
        try:
            r = requests.get(url, headers={"User-Agent": UA, "Accept": "*/*"}, timeout=180)
            r.raise_for_status()
            if "sorry." in r.url or (r.content[:200].lstrip().lower().startswith((b"<!doctype html", b"<html")) and not url.endswith("p=2")):
                raise RuntimeError(f"publisher returned an HTML page instead of data ({r.url}); site unavailable")
            return r.content
        except Exception:
            if attempt == 3:
                raise
            time.sleep(20 * (attempt + 1))


def fetch_source(key: str):
    cfg = SOURCES[key]
    if key == "uae":
        manual = sorted(MANUAL.glob("uae*.xls*"))
        try:
            page = fetch(cfg["url"])
            url = find_uae_file_url(page, cfg["url"])
            if url:
                return fetch(url), url
            # No spreadsheet link: try tables on the page itself.
            return page, cfg["url"]
        except Exception:
            if manual:
                print(f"  uae: site unreachable, using manual file {manual[-1].name}")
                return manual[-1].read_bytes(), f"manual:{manual[-1].name}"
            raise
    if key == "eu":
        try:
            return fetch(cfg["url"]), cfg["url"]
        except Exception as ex:
            print(f"  eu: FSF server failed ({ex}); using EU Sanctions Map API")
            return fetch_eu_map(), "https://www.sanctionsmap.eu/ (fallback: EC FSF server unavailable)"
    return fetch(cfg["url"]), cfg["url"]


EU_SNAPSHOT = MANUAL / "eu_fsf_last_full.json"


def _nkey(n: str) -> str:
    return " ".join(sorted(re.sub(r"[^a-z0-9 ]", " ", n.lower()).split()))


def eu_with_snapshot(entries, published, url, now):
    """EU list. FSF file fetched: store it as the last full snapshot. EC server down: use the last
    full FSF file and add new listings from the EU Sanctions Map (names not in the snapshot).
    Absence from the Sanctions Map is not treated as a delisting."""
    if "fallback" not in url:
        EU_SNAPSHOT.write_text(json.dumps({"published": published, "fetched_at": now, "entries": entries},
                                          ensure_ascii=False, separators=(",", ":")))
        return entries, published, ""
    if not EU_SNAPSHOT.exists():
        return entries, published, ""
    snap = json.loads(EU_SNAPSHOT.read_text())
    base = snap["entries"]
    known = {_nkey(n) for e in base for n in e.get("n", []) + e.get("o", [])}
    new = [e for e in entries if not any(_nkey(n) in known for n in e.get("n", []))]
    for e in new:
        e["x"] = "new listing via EU Sanctions Map"
    date = snap.get("published") or snap.get("fetched_at", "")[:10]
    note = (f"full EC file of {date} + {len(new)} new listings from the EU Sanctions Map; "
            f"delistings after {date} not yet reflected (EC server unavailable)")
    return base + new, date, note


def track_changes(prevm: dict, entries: list, old_ids: set, now: str) -> dict:
    """Additions/removals per build, kept for 7 days, plus the 20 latest added names."""
    ch = prevm.get("changes") or {"events": [], "recent": []}
    cutoff = (dt.datetime.fromisoformat(now) - dt.timedelta(days=7)).isoformat()
    events = [e for e in ch.get("events", []) if e[0] >= cutoff]
    recent = [r for r in ch.get("recent", []) if r[2] >= cutoff]
    if old_ids:
        new_ids = {e["i"] for e in entries}
        added = [e for e in entries if e["i"] not in old_ids]
        removed = len(old_ids - new_ids)
        # an ID-scheme switch (e.g. EU fallback <-> EC file) is not a real change
        rebase = len(added) > 0.5 * len(entries) and removed > 0.5 * len(old_ids)
        if rebase:
            added, removed = [], 0
        if added or removed:
            events.append([now, len(added), removed])
        recent = ([[e["n"][0], e["i"], now] for e in added[:20]] + recent)[:20]
    return {"events": events, "added": sum(e[1] for e in events), "removed": sum(e[2] for e in events),
            "since": cutoff[:10], "recent": recent}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", help="directory with already downloaded source files")
    ap.add_argument("--only", nargs="*", help="limit to these source keys")
    ap.add_argument("--out", help="output directory (default docs/data)")
    args = ap.parse_args()
    global OUT
    if args.out:
        OUT = Path(args.out)

    OUT.mkdir(parents=True, exist_ok=True)
    meta_path = OUT / "meta.json"
    old_meta = json.loads(meta_path.read_text()) if meta_path.exists() else {"sources": {}}
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    meta = {"built_at": now, "sources": {}}
    # Keep entries written by other builders (e.g. PEP) untouched.
    for k, v in old_meta.get("sources", {}).items():
        if k not in SOURCES:
            meta["sources"][k] = v
    failures = 0

    for key, cfg in SOURCES.items():
        if args.only and key not in args.only:
            meta["sources"][key] = old_meta["sources"].get(key, {})
            continue
        print(f"[{key}] {cfg['label']}")
        try:
            if args.offline:
                p = Path(args.offline) / cfg["file"]
                data, url = p.read_bytes(), f"file:{p.name}"
            else:
                data, url = fetch_source(key)
            entries, published = PARSERS[key](data)
            eu_note = ""
            if key == "eu" and not args.offline:
                entries, published, eu_note = eu_with_snapshot(entries, published, url, now)
            if len(entries) < 5:
                raise ValueError(f"only {len(entries)} records parsed; refusing to overwrite")
            prev = old_meta["sources"].get(key, {}).get("count", 0)
            if prev and len(entries) < prev * 0.5:
                raise ValueError(f"record count dropped from {prev} to {len(entries)}; refusing to overwrite")
            path = OUT / f"{key}.json"
            old_ids = set()
            if path.exists():
                try:
                    old_ids = {e["i"] for e in json.loads(path.read_text())}
                except Exception:
                    old_ids = set()
            body = json.dumps(entries, ensure_ascii=False, separators=(",", ":"))
            path.write_bytes(body.encode())
            prevm = old_meta["sources"].get(key, {})
            partial = "fallback" in url and not eu_note
            sha = hashlib.sha256(body.encode()).hexdigest()
            changed = prevm.get("content_changed_at") or prevm.get("fetched_at") or now
            if prevm.get("sha256") and prevm.get("sha256") != sha:
                changed = now
            meta["sources"][key] = {
                "label": cfg["label"], "url": url, "count": len(entries),
                "published": published, "fetched_at": now, "status": "partial" if partial else "ok",
                "sha256": sha, "content_changed_at": changed,
                "changes": track_changes(prevm, entries, old_ids, now),
                "history": (prevm.get("history", []) + [[now, "ok"]])[-28:],
            }
            if eu_note:
                meta["sources"][key]["note"] = eu_note
                meta["sources"][key]["mode"] = "snapshot"
            if partial:
                meta["sources"][key]["note"] = (f"alternative channel (EU Sanctions Map): {len(entries):,} records "
                                                f"vs ~{prevm.get('full_count', 8009):,} in the full EC file; no dates of birth")
            else:
                meta["sources"][key]["full_count"] = len(entries)
            if "full_count" in prevm and partial:
                meta["sources"][key]["full_count"] = prevm["full_count"]
            print(f"  ok: {len(entries)} records, published {published or 'n/a'}")
        except Exception as ex:
            failures += 1
            traceback.print_exc()
            prev = old_meta["sources"].get(key, {})
            meta["sources"][key] = {**prev, "label": cfg["label"], "status": "stale" if prev.get("count") else "missing",
                                    "error": f"{type(ex).__name__}: {ex}"[:300], "last_attempt": now,
                                    "history": (prev.get("history", []) + [[now, "fail"]])[-28:]}
            print(f"  FAILED: {ex}")

    order = list(SOURCES) + [k for k in meta["sources"] if k not in SOURCES]
    meta["sources"] = {k: meta["sources"][k] for k in order if k in meta["sources"]}
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=1))
    print(f"done, {failures} source(s) failed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
