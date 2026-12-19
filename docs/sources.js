/* Who publishes each data source, under what terms, and how to open the original record.
 * Shown on result cards, record details, the report and the Sources page. */
(function (root) {
  "use strict";
  const LISTS_FREQ = "Checked 4× a day";
  const S = {
    uae: { coverage: 'Parsed from the official PDF; some Arabic letters may be out of order, matching uses phonetic keys.', mandatory: "Mandatory in UAE (Cabinet Resolution 74/2020)", owner: "UAE Executive Office for Control & Non-Proliferation (EOCN)", country: "UAE",
      home: "https://www.uaeiec.gov.ae/en-us/un-page?p=2", terms: "Official public publication", freq: LISTS_FREQ,
      search: "https://www.uaeiec.gov.ae/en-us/un-page?p=2" },
    un: { coverage: 'Full UN Security Council Consolidated List.', mandatory: "Mandatory in UAE (Cabinet Resolution 74/2020)", owner: "United Nations Security Council", country: "UN",
      home: "https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list", terms: "Official public publication", freq: LISTS_FREQ,
      search: "https://scsanctions.un.org/search/" },
    ofac_sdn: { coverage: 'Full SDN list.', owner: "US Treasury, Office of Foreign Assets Control (OFAC)", country: "USA",
      home: "https://ofac.treasury.gov/specially-designated-nationals-and-blocked-persons-list-sdn-human-readable-lists", terms: "US Government work, public domain", freq: LISTS_FREQ,
      record: (i) => "https://sanctionssearch.ofac.treas.gov/Details.aspx?id=" + encodeURIComponent(i) },
    ofac_cons: { coverage: 'Non-SDN lists (SSI, NS-MBS, CAPTA, etc.).', owner: "US Treasury, Office of Foreign Assets Control (OFAC)", country: "USA",
      home: "https://ofac.treasury.gov/consolidated-sanctions-list-non-sdn-lists", terms: "US Government work, public domain", freq: LISTS_FREQ,
      record: (i) => "https://sanctionssearch.ofac.treas.gov/Details.aspx?id=" + encodeURIComponent(i) },
    eu: { coverage: 'Full EC FSF file. When the EC server is down, the last full EC file is used, plus new listings published on the official EU Sanctions Map.', owner: "European Commission / Council of the EU", country: "EU",
      home: "https://data.europa.eu/data/datasets/consolidated-list-of-persons-groups-and-entities-subject-to-eu-financial-sanctions", terms: "© European Union, reuse authorised (Decision 2011/833/EU)", freq: LISTS_FREQ,
      search: "https://www.sanctionsmap.eu/#/main" },
    uk: { coverage: 'Full UK Sanctions List (single list since 28 Jan 2026).', owner: "UK Foreign, Commonwealth & Development Office (FCDO)", country: "UK",
      home: "https://www.gov.uk/government/publications/the-uk-sanctions-list", terms: "Open Government Licence v3.0", freq: LISTS_FREQ,
      search: "https://search-uk-sanctions-list.service.gov.uk/" },
    us_trade: { coverage: 'BIS Entity, Denied Persons, Unverified, Military End User lists and State Department lists; Treasury parts come from OFAC above.', owner: "US Department of Commerce (BIS) and State Department, via trade.gov", country: "USA",
      home: "https://www.trade.gov/consolidated-screening-list", terms: "US Government work, public domain", freq: LISTS_FREQ,
      search: "https://www.trade.gov/data-visualization/csl-search" },
    ch_seco: { coverage: 'Full SECO list.', owner: "Swiss State Secretariat for Economic Affairs (SECO)", country: "Switzerland",
      home: "https://www.seco.admin.ch/seco/en/home/Aussenwirtschaftspolitik_Wirtschaftliche_Zusammenarbeit/Wirtschaftsbeziehungen/exportkontrollen-und-sanktionen/sanktionen-embargos.html", terms: "Official public publication", freq: LISTS_FREQ,
      search: "https://www.sesam.search.admin.ch/sesam-search-web/pages/search.xhtml" },
    ca_sema: { coverage: 'Canada SEMA consolidated list.', owner: "Global Affairs Canada", country: "Canada",
      home: "https://www.international.gc.ca/world-monde/international_relations-relations_internationales/sanctions/consolidated-consolide.aspx", terms: "Open Government Licence – Canada", freq: LISTS_FREQ,
      search: "https://www.international.gc.ca/world-monde/international_relations-relations_internationales/sanctions/consolidated-consolide.aspx" },
    au_dfat: { coverage: 'Full DFAT consolidated list.', owner: "Australian Department of Foreign Affairs and Trade (DFAT)", country: "Australia",
      home: "https://www.dfat.gov.au/international-relations/security/sanctions/consolidated-list", terms: "CC BY 4.0", freq: LISTS_FREQ,
      search: "https://www.dfat.gov.au/international-relations/security/sanctions/consolidated-list" },
    pep: { coverage: 'Heads of state and government, ministers, MPs, ambassadors, judges, central bank governors, GCC royals (in office since 2010); Russia, Uzbekistan, Turkey: all federal offices and state-company executives; spouses, children and parents. EU-27, UK, Switzerland: all national offices with dated terms. China, Hong Kong, Macau, Taiwan and Southeast Asia: all national offices. Sitting members from official registers: European Parliament, UK Parliament, Uzbekistan Legislative Chamber and Senate. Not covered: business associates, sub-national officials outside these countries.', owner: "Wikidata (Wikimedia Foundation), community-maintained", country: "Worldwide",
      home: "https://www.wikidata.org/", terms: "CC0 public domain", freq: "Rebuilt weekly",
      record: (i) => "https://www.wikidata.org/wiki/" + encodeURIComponent(i) },
  };
  const FRESH_H = 24, STALE_H = 72;
  /* Freshness by download time: current < 24 h, delayed 24–72 h, stale > 72 h, failed = never loaded.
     "partial" = loaded through an alternative channel with fewer records. PEP is rebuilt weekly. */
  function freshness(key, s) {
    if (!s || !s.fetched_at) return "failed";
    const h = (Date.now() - new Date(s.fetched_at).getTime()) / 36e5;
    const lim = key === "pep" ? 8 * 24 : FRESH_H, lim2 = key === "pep" ? 14 * 24 : STALE_H;
    const f = h < lim ? "current" : h < lim2 ? "delayed" : "stale";
    return f === "current" && s.status === "partial" ? "partial" : f;
  }
  function info(key) { return S[key] || { owner: "—", home: "", terms: "", freq: "" }; }
  /* Link to the original record, or to the publisher's search page with the reference to look up. */
  function recordLink(key, id, url) {
    if (url) return { url, exact: true };
    const s = info(key);
    if (s.record) return { url: s.record(id), exact: true };
    if (s.search) return { url: s.search, exact: false };
    return null;
  }
  const api = { info, recordLink, freshness, all: S };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CCSources = api;
})(typeof self !== "undefined" ? self : this);
