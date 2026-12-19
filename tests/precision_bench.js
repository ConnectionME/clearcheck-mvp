// Precision/recall bench on live data: node tests/precision_bench.js [--n 200] [--pep] [--dump]
// Clean set = random combinations of common GCC / South Asian / CIS / Western names and generic
// company names; recall set = real listed names with typos, reordering, dropped middle names.
const fs=require("fs"),path=require("path");const M=require("../docs/matcher.js");const PEP=process.argv.includes("--pep");
const N=+(process.argv[process.argv.indexOf("--n")+1])||200;const DUMP=process.argv.includes("--dump");
const D=path.join(__dirname,"..","docs","data")+"/";const meta=JSON.parse(fs.readFileSync(D+"meta.json"));
const recs=[],peps=[];for(const k in meta.sources){const f=D+k+".json";if(!fs.existsSync(f))continue;if(meta.sources[k].kind==="pep"&&!PEP)continue;for(const r of JSON.parse(fs.readFileSync(f))){r.src=k;(meta.sources[k].kind==="pep"?peps:recs).push(r)}}
let t0=Date.now();const idx=M.buildIndex(recs);const tI=Date.now()-t0;t0=Date.now();const pidx=PEP?M.buildIndex(peps):null;const tP=Date.now()-t0;
console.log(`idx ${tI}ms pepidx ${tP}ms`);
let s=7;const rnd=()=>(s=(s*1103515245+12345)%2147483648)/2147483648;const pick=a=>a[Math.floor(rnd()*a.length)];
const G={
GCC:[["Mohammed","Ahmed","Ali","Omar","Khalid","Hassan","Hussein","Abdullah","Youssef","Saeed","Rashid","Fatima","Aisha","Mariam","Noor","Layla","Hamad","Sultan","Faisal","Tariq","Ibrahim","Mahmoud","Mustafa","Karim","Nasser","Salem","Majid","Hind","Reem","Obaid"],["Al Mansoori","Al Hashimi","Al Shamsi","Al Ketbi","Al Zaabi","Haddad","Khoury","Nasser","Saleh","Hamdan","Ibrahim","Abdelrahman","Al Rashid","Al Marzouqi","El Sayed","Mansour","Qureshi","Siddiqui","Farouk","Al Amri","Al Suwaidi","Al Falasi","Al Nuaimi","Al Mazrouei","Al Dhaheri"]],
SouthAsia:[["Rajesh","Amit","Priya","Sanjay","Vikram","Anil","Suresh","Deepak","Arjun","Imran","Faisal","Asif","Bilal","Kamran","Sunil","Rahul","Neha","Pooja","Zubair","Tariq"],["Sharma","Patel","Kumar","Singh","Gupta","Khan","Ahmed","Malik","Iyer","Nair","Reddy","Chaudhry","Hussain","Mehta","Joshi","Shah","Verma","Rao","Butt","Qureshi"]],
CIS:[["Alexander","Dmitry","Sergey","Andrey","Ivan","Olga","Elena","Natalia","Maxim","Pavel","Igor","Anna","Yulia","Mikhail","Vladimir","Nikolai","Tatiana","Svetlana","Oleg","Roman"],["Ivanov","Smirnov","Kuznetsov","Popov","Volkov","Sokolov","Lebedev","Kozlov","Novikov","Morozov","Petrova","Pavlova","Orlov","Fedorov","Egorov","Vasiliev","Zaitsev","Belov","Medvedeva","Frolov"]],
Western:[["James","John","David","Michael","Sarah","Emma","Thomas","Daniel","Laura","Mark","Peter","Chris","Anna","Paul","Kate","Lucas","Sophie","Oliver","Hannah","Martin"],["Smith","Jones","Brown","Taylor","Wilson","Evans","Thomas","Johnson","Roberts","Walker","Wright","Robinson","Green","Hall","Wood","Muller","Schmidt","Dubois","Rossi","Jansen"]],
};
const coW1=["Golden","Desert","Blue","Global","Royal","Smart","Prime","Star","Ocean","Falcon","Green","Silver","Eastern","United","Al Noor","Emirates","Gulf","Pearl","Summit","Nova","Alpha","Atlas","Horizon","Crystal","Orient","Phoenix","Sky","Delta","Apex","Zenith"];
const coW2=["Trading","General Trading","Logistics","Technologies","Consulting","Real Estate","Investments","Shipping","Holdings","Marine","Energy","Contracting","Tourism","Foodstuff","Electronics","Management Consultancy","Building Materials","Auto Spare Parts","Capital","Ventures"];
const coF=["LLC","FZE","FZCO","DMCC","Ltd","L.L.C","FZ-LLC"];
const ranks={green:0,yellow:1,red:2};
function verdictOf(res){return res.verdict}
const summary={};const dump={};
function isNamesake(q,name){const a=M.prep(q).toks.map(x=>x.t),b=M.prep(name).toks.map(x=>x.t);const [sh,lo]=a.length<=b.length?[a,b]:[b,a];return sh.length>=2&&sh.every(t=>lo.some(u=>u===t||M.jaroWinkler(t,u)>=0.93))}
function evalClean(label,list,type,withDob){let c={green:0,yellow:0,red:0},ns=0,nsk=0,pep=0,pepNoDob=0,times=[],ex=[];
 for(const q of list){const dob=withDob?String(1960+Math.floor(rnd()*45)):"";const t=Date.now();const r=M.search(idx,q,{type,dob});let pv="";if(pidx){const p=M.search(pidx,q,{type,dob,limit:5});const top=p.results[0];if(top&&top.score>=(+process.env.PEPMIN||0.9)){pep++;pv="PEP "+Math.round(top.score*100)+" "+top.matchedName}}
  times.push(Date.now()-t);const top=r.results[0];const exact=top&&top.nameScore>=0.995;if(exact)ns++;c[r.verdict]++;if(r.verdict!=="green"&&isNamesake(q,top.matchedName.replace(/ \(via.*$/,"")))nsk++;
  if((r.verdict!=="green"&&!exact)||pv)ex.push(`${r.verdict} ${top?Math.round(top.score*100):""} ${q}${dob?" ("+dob+")":""} -> ${top&&r.verdict!=="green"?top.matchedName+" ["+top.record.src+"]":""} ${pv}`)}
 times.sort((a,b)=>a-b);const n=list.length;
 summary[label]={n,yellow:+(100*c.yellow/n).toFixed(1),red:+(100*c.red/n).toFixed(1),exactNamesake:ns,namesakeFlags:+(100*nsk/n).toFixed(1),noise:+(100*(c.yellow+c.red-nsk)/n).toFixed(1),pep:pidx?+(100*pep/n).toFixed(1):null,p50:times[n>>1],p95:times[Math.floor(n*.95)]};dump[label]=ex;}
const sets={};
const FEM=new Set(["Olga","Elena","Natalia","Anna","Yulia","Tatiana","Svetlana"]);
const PATR=["Alexandrovich","Sergeevich","Ivanovich","Vladimirovich","Nikolaevich","Petrovich"];
for(const g in G){const [F,L]=G[g];const set=new Set();while(set.size<N){
 if(g==="CIS"){const f=pick(F),l=pick(L).replace(/a$/,""),fem=FEM.has(f);const pat=rnd()<0.4?" "+pick(PATR).replace(/ich$/,fem?"na":"ich").replace(/evna$/,"evna").replace(/ovna$/,"ovna"):"";set.add(f+pat+" "+l+(fem?"a":""))}
 else set.add(pick(F)+(rnd()<0.4?" "+pick(F):"")+" "+pick(L))}sets[g]=[...set]}
const cos=new Set();while(cos.size<N)cos.add(pick(coW1)+" "+pick(coW2)+" "+pick(coF));
for(const g in sets){evalClean("P-"+g,sets[g],"P",false);evalClean("P-"+g+"+DOB",sets[g],"P",true)}
evalClean("Companies",[...cos],"E",false);
// recall
const persons=recs.filter(r=>r.t==="P"&&r.n&&r.n[0]&&r.n[0].split(/\s+/).length>=2);
const ents=recs.filter(r=>r.t==="E"&&r.n&&r.n[0]&&r.n[0].split(/\s+/).length>=2);
function typo(w){if(w.length<4)return w;const i=1+Math.floor(rnd()*(w.length-2));const k=Math.floor(rnd()*3);return k==0?w.slice(0,i)+w.slice(i+1):k==1?w.slice(0,i)+w[i+1]+w[i]+w.slice(i+2):w.slice(0,i)+w[i]+w.slice(i)}
const perts={exact:t=>t.join(" "),oneTypo:t=>{const j=Math.floor(rnd()*t.length);t=[...t];t[j]=typo(t[j]);return t.join(" ")},reorder:t=>[t[t.length-1],...t.slice(0,-1)].join(" "),dropMiddle:t=>t.length>=3?[t[0],t[t.length-1]].join(" "):t.join(" "),firstLastTypo:t=>[typo(t[0]),t[t.length-1]].join(" ")};
const RN=Math.max(100,N/2);
for(const [lab,pool,type] of [["persons",persons,"P"],["entities",ents,"E"]]){s=99;const sample=[];for(let i=0;i<RN;i++)sample.push(pick(pool));
 for(const p in perts){if(type==="E"&&p!=="exact"&&p!=="oneTypo")continue;let hit=0,red=0;const miss=[];
  for(const r of sample){const q=perts[p](r.n[0].split(/\s+/));const res=M.search(idx,q,{type,limit:30});const found=res.results.find(x=>x.record===r||(x.record.n||[]).some(n=>n.toLowerCase()===r.n[0].toLowerCase()));const v=found?M.verdictFor(found.score):"green";if(v!=="green")hit++;if(v==="red")red++;if(v==="green")miss.push(q+" <= "+r.n[0])}
  summary["R-"+lab+"-"+p]={flagged:+(100*hit/RN).toFixed(1),red:+(100*red/RN).toFixed(1)};dump["R-"+lab+"-"+p]=miss}}
console.table(summary);
if(DUMP){fs.mkdirSync(path.join(__dirname,".built"),{recursive:true});fs.writeFileSync(path.join(__dirname,".built","bench_dump.json"),JSON.stringify(dump,null,1))}
