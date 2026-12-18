// Run: python3 scripts/build_index.py --offline tests/fixtures --out tests/.built && node tests/matcher.test.js
const fs = require("fs"), path = require("path");
const M = require("../docs/matcher.js");
const dir = path.join(__dirname, ".built");
const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json")));
const recs = [];
for (const k of Object.keys(meta.sources)) {
  const f = path.join(dir, k + ".json");
  if (fs.existsSync(f)) for (const r of JSON.parse(fs.readFileSync(f))) recs.push({ ...r, src: k });
}
const idx = M.buildIndex(recs);
// [query, expected top id or null, min verdict, opts]
const cases = [
  ["Petrov Viktor", "1001", "red"],
  ["Петров Виктор", "1001", "red"],
  ["Виктор Петров", "1001", "red"],
  ["Viktor Alexandrovich Petrov", "1001", "yellow"],
  ["Виктор Александрович Петров", "1001", "yellow"],
  ["Victor Petroff", "1001", "red"],
  ["محمد الراشدي", "1002", "yellow"],
  ["Мохамед Аль-Рашиди", "1002", "red"],
  ["Muhammad Al Rashidi", "1002", "red"],
  ["Mohammed Alrashidi", "1002", "yellow"],
  ["Ali Mukhtar", "1004", "red"],
  ["Crimson Bay Holdings Ltd", "1003", "red"],
  ["CRIMSON BAY HOLDINGS FZE", "1003", "red"],
  ["Abdul Rahman Al Hashimi", "1005", "red"],
  ["Khalid Saeed Al Zahrani", "QDi.999", "red"],
  ["خالد سعيد الزهراني", "QDi.999", "red"],
  ["Zahrani Khaled", "QDi.999", "yellow"],
  ["Светлана Кузнецова", "EU.1.1", "red"],
  ["Kuznetsova Svetlana", "EU.1.1", "red"],
  ["Dmitriy Orlov", "RUS0001", "red"],
  ["Орлов Дмитрий Сергеевич", "RUS0001", "red"],
  ["يوسف المصري", "CTI0003", "red"],
  ["Yousef Al Masry", "CTI0003", "yellow"],
  ["Hamad Saif Alketbi", "1", "red"],
  ["حمد سيف الكتبي", "1", "red"],
  ["Nordic Star Shipping", "1006", "red"],
  ["Viktor Petrov", "1001", "yellow", { dob: "1990" }],
  ["Viktor Petrov", "1001", "red", { dob: "1971-03-14" }],
  // added lists: Qatar NCTC national, development-bank debarments, FinCEN 311
  ["Adil Abduh Uthman al-Dhubhani", "QA-QLDi.001", "red"],
  ["عادل عبده عثمان الذبحاني", "QA-QLDi.001", "yellow"],
  ["Consultora Tecnodinamica SRL", "MDB-90920", "red"],
  ["Syrian Lebanese Commercial Bank", "FINCEN-Commercial-Bank-of-Syria-Includes-Syrian", "red"],
  ["Halawi Exchange", "FINCEN-Halawi-Exchange-Co-", "red"],
  // negatives: must stay green
  ["John Smith", null, "green"],
  ["Viktor Ivanov", null, "green"],
  ["Elena Petrova", null, "green"],
  ["Crimson Tide Logistics", null, "green"],
  ["Mohamed Ali", null, "green"],
  ["Ahmed Hassan Trading LLC", null, "green"],
  ["Svetlana Ivanova", null, "green"],
  ["Golden Sands Real Estate", null, "green"],
  ["Ivan Petrov", null, "green"],
];
const rank = { green: 0, yellow: 1, red: 2 };
let fail = 0;
for (const [q, id, v, opts] of cases) {
  const t0 = Date.now();
  const res = M.search(idx, q, opts || {});
  const top = res.results[0];
  let ok;
  if (id === null) ok = res.verdict === "green";
  else ok = top && top.record.i === id && rank[res.verdict] >= rank[v] && (v !== "yellow" || !opts || res.verdict === "yellow");
  if (!ok) fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${q.padEnd(32)} -> ${res.verdict.padEnd(6)} ${top ? top.record.i + " " + top.matchedName + " " + top.score.toFixed(2) : "-"}  (want ${id || "none"} ${v})`);
}
console.log(`\n${cases.length - fail}/${cases.length} passed`);
process.exit(fail ? 1 : 0);
