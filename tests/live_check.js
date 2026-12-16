// Live-data check: node tests/live_check.js  (uses docs/data). Prints verdict for each case.
const M=require("../docs/matcher.js"),fs=require("fs"),path=require("path");
const D=path.join(__dirname,"..","docs","data");const meta=JSON.parse(fs.readFileSync(path.join(D,"meta.json")));const recs=[];
for(const k in meta.sources){if(meta.sources[k].kind==="pep")continue;const f=path.join(D,k+".json");if(fs.existsSync(f))for(const r of JSON.parse(fs.readFileSync(f))){r.src=k;recs.push(r)}}
const idx=M.buildIndex(recs);
const cases=[
 // [group, query, type, dob, expected]
 ["UAE person, exact EN","Hajjaj bin Fahd Hajjaj Muhammad Al-Ajmi","P","","hit"],
 ["UAE person, short + typo","Hajaj Fahd Al Ajmy","P","","hit"],
 ["UAE person, RU","Хаджадж бин Фахд аль-Аджми","P","","hit"],
 ["UAE person, AR","حجاج بن فهد العجمي","P","","hit"],
 ["UAE person, DOB matches","Hajjaj Al Ajmi","P","1987","hit"],
 ["UAE person, EN reordered","Diab Khalid Nazem","P","","hit"],
 ["UAE person, RU","Халид Назем Диаб","P","","hit"],
 ["UAE person, EN typo","Ahmed Ali Ahmed Baroud","P","","hit"],
 ["UAE person, AR","سالم حسن خليفة راشد الكواري","P","","hit"],
 ["UAE entity, exact","Nafel Capital","E","","hit"],
 ["UAE entity, legal form","Nafel Capital LLC","E","","hit"],
 ["UAE entity, typo","Al Tasheelat Co","E","","hit"],
 ["UAE entity, AR","شركة التسهيلات","E","","hit"],
 ["OFAC entity, Dubai","Safwan Shipping and Trade","E","","hit"],
 ["OFAC entity, typo","Bloto Internatonal Company","E","","hit"],
 ["UN person, AR","عابد حامد محمود التكريتي","P","","hit"],
 ["Clean person EN","Daniel Okafor","P","","clean"],
 ["Clean person RU","Анна Сергеевна Белова","P","","clean"],
 ["Clean person AR","مريم يوسف الحمادي","P","","clean"],
 ["Clean person EN","Rashid Saeed Al Nuaimi","P","1990","clean"],
 ["Clean entity","Blue Lagoon Yacht Charter FZE","E","","clean"],
 ["Clean entity","Desert Falcon Consulting DMCC","E","","clean"],
 ["Clean entity","Северный Ветер Логистик ООО","E","","clean"],
 ["Clean entity AR","مؤسسة النخيل للمقاولات","E","","clean"],
 ["Clean entity","Gulf Horizon Real Estate LLC","E","","clean"],
];
let ok=0;
for(const [g,q,t,dob,exp] of cases){const r=M.search(idx,q,{type:t,dob});const x=r.results[0];const pass=(exp==="hit")===(r.verdict!=="green");ok+=pass;
 console.log(`${pass?"OK ":"BAD"} ${({green:"🟢",yellow:"🟡",red:"🔴"})[r.verdict]} ${g.padEnd(26)} ${q.padEnd(40)} ${x?Math.round(x.score*100)+" "+x.record.src+" "+x.record.n[0]:""}`)}
console.log(`${ok}/${cases.length}`);
