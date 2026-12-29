/* The Move Well screens. One file, used by the web page, the TV app and the laptop app.
   win = the window to draw in. opt = {data:{S,C,L}, state, save(st), img(e), route, tv, onRender}. */
function MoveWell(win,opt){
const window=win,document=win.document,tv=!!opt.tv,location=opt.route||win.location;
/* The whole schedule lives in plan.json: moves (x), sections (s), days (d) and extras. */
const DOW=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const D3=DOW.map(d=>d.slice(0,3));
const MON=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const STAGE_WEEKS=[[1,7],[8,14],[15,22],[23,30],[31,47]];

/* ---- Dates (local time only) ---- */
const mk=(y,m,d)=>new Date(y,m-1,d);
const add=(dt,n)=>new Date(dt.getFullYear(),dt.getMonth(),dt.getDate()+n);
const diff=(a,b)=>Math.round((Date.UTC(a.getFullYear(),a.getMonth(),a.getDate())-Date.UTC(b.getFullYear(),b.getMonth(),b.getDate()))/864e5);
const iso=d=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
const parse=s=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(s||"");return m?mk(+m[1],+m[2],+m[3]):null};
const short=d=>MON[d.getMonth()]+" "+d.getDate();
let START_DATE,END_DATE,SUN0;

let L={x:{},s:[],d:{},extra:[]};
function planFor(date){
  const v=L.d[iso(date)];
  if(!v)return {state:diff(date,START_DATE)<0?"before":"after"};
  const secs=v[3].map(i=>L.s[i]);
  return {state:"ok",date,dow:date.getDay(),week:v[0],stage:v[1],type:v[2],secs,total:secs.reduce((a,s)=>a+s.m,0)};
}
const MAINK=["main","core","low","lift","ring"];

/* ---- The plan is a queue: the next workout only comes up once the last one is marked done.
   st.n = first unfinished workout, st.log = {workout: date finished}. The host keeps it. ---- */
let K=[],st=opt.state||{n:0,log:{}};
const planAt=i=>planFor(parse(K[i]));
const now0=()=>{const d=new Date();return mk(d.getFullYear(),d.getMonth()+1,d.getDate())};
const doneToday=()=>st.n>0&&st.log[st.n-1]===iso(new Date());
const curIdx=()=>doneToday()?st.n-1:st.n;
const dateOf=i=>i<st.n?parse(st.log[i]):add(now0(),i-st.n+(doneToday()?1:0));
const whenTxt=i=>{const d=dateOf(i);if(!d)return "Done";const t=diff(d,now0());return (i<st.n?"Done ":t===0?"Today, ":t===1?"Tomorrow, ":"")+DOW[d.getDay()]+", "+short(d)};
function finish(i){
  if(i===st.n){st.log[i]=iso(new Date());st.n=i+1}
  else if(i>st.n)st.n=i;
  else{st.n=i;Object.keys(st.log).forEach(k=>{if(+k>=i)delete st.log[k]})}
  opt.save(st);
}

/* ---- Helpers ---- */
let S={},C={};
const esc=v=>String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const url=u=>/^https:\/\//i.test(String(u||""))?esc(u):"#";
const ext=u=>`href="${url(u)}" target="_blank" rel="noopener"`;
const list=v=>Array.isArray(v)?v:v?[v]:[];
const stageInfo=id=>list(C.stages).find(s=>Number(s.id)===id)||{id,name:""};
const sName=id=>stageInfo(id).name;
// the sets and reps line; ring work changes by week, so those carry one entry per week
const rxOf=(e,w)=>e.wk&&w!=null?e.wk[Math.min(w,e.wk.length-1)]:e.rx?[e.rx,e.nt||""]:["",e.d||""];
const rxLine=(t,goal)=>`<p class="rx">${goal?"<small>Goal</small> ":""}${esc(t)}</p>`;

function tile(e){
  if(e.img!==null&&e.img!==undefined){const u=opt.img(e);return `<img ${u?`src="${esc(u)}"`:`data-t="${esc(String(e.img))}"`} alt="" width="400" height="224" loading="lazy" decoding="async">`}
  const m=/^Day (\d+)$/.exec(e.n);
  return m?`<div class="type num" aria-hidden="true"><small>Day</small><b>${m[1]}</b></div>`:`<div class="type" aria-hidden="true"><b>${esc(e.n)}</b></div>`;
}
const card=(e,name,sub,w)=>{const [t,n]=rxOf(e,w);const inner=`<div class="thumb">${tile(e)}</div><h4>${esc(name||e.n)}</h4>${rxLine(t,e.goal)}<p>${esc(sub===undefined?n:sub)}${e.easier?`<span class="easy"><b>Easier:</b> ${esc(e.easier)}</span>`:""}${e.sub?`<span class="easy"><b>No rings:</b> ${esc(e.sub)}.</span>`:""}${e.roll&&!tv?'<span class="easy"><b>Tap to see it done</b></span>':""}</p>`;return e.url?`<a class="card" ${ext(e.url)}>${inner}</a>`:`<div class="card"${tv?" data-still":""}>${inner}</div>`};
/* ---- One exercise: name and sets on top, video on the left, how it looks on the right, a line of cues below ---- */
const dot=t=>t?String(t).trim().replace(/[.\s]*$/,"."):"";
const isCore=e=>/\/c5c97a27\?/.test(e.url||"");
const startLine=(e,cls)=>e.st?`<p class="${cls}"><b class="st">Start</b> ${esc(dot(e.st))}</p>`:"";
const cueText=(e,note)=>{const d=e.do||e.how||"";return (d?esc(dot(d)):"")+(e.dont?` <b>${esc(dot(e.dont))}</b>`:"")||esc(dot(note))};
function exBlock(i,n){
  const e=L.x[i[0]], lab=i[3]||String(n), core=isCore(e), pic=e.sk&&opt.sketch?opt.sketch(e.sk):"", noVid=!e.url||!/md=/.test(e.url);
  const day=core&&/Day (\d+)$/.exec(e.n), mv=day&&S.CF?list((S.CF.ex[day[1]-1]||{}).mv).map(m=>m.n):[];
  const say=core?`<div class="say"><p><b>One follow-along video.</b> ${day?"Open it and move with him. The timer is in the video.":"Watch this once before day 1."}</p>${mv.length?`<p>${esc(mv.join(", "))}.</p>`:e.do?`<p>${esc(dot(e.do))}</p>`:""}</div>`
    :`<div class="say">${startLine(e,"")}<p>${esc(dot(e.do||e.how||i[2]||"Watch the video, then move slowly with it"))}</p>${e.dont?`<p><b>${esc(dot(e.dont))}</b></p>`:""}</div>`;
  const words=core?"":cueText(e,i[2]);
  // moves without a coach video put the sketch where the video would be
  const left=noVid&&pic?`<img src="${esc(pic)}" alt="" width="640" height="360" loading="lazy" decoding="async">`:tile(e);
  const showPic=pic&&!noVid&&!core;
  const vid=`<div class="thumb">${left}${noVid?"":'<i class="go" aria-hidden="true"></i>'}</div>`;
  const data=`data-t="${esc(e.n)}" data-rx="${esc(i[1])}" data-n="${esc(((e.st?"Start: "+dot(e.st)+" ":"")+(e.do?dot(e.do)+" "+dot(e.dont):e.how||i[2]||"")).trim())}"`;
  const small=[i[2]&&!core&&(e.do||e.how||showPic)?dot(i[2]):"",e.easier&&e.own?"Easier: "+dot(e.easier):"",e.sub?"No rings: "+dot(e.sub):""].filter(Boolean);
  return `<article class="mv"><h3>${esc(lab)}. ${esc(e.n)}: <span class="rx">${i[4]?"goal ":""}${esc(i[1])}</span></h3><div class="two">${e.url?`<a class="card" ${ext(e.url)} ${data} aria-label="${noVid?"Open":"Play"} ${esc(e.n)}">${vid}</a>`:`<div class="card" ${data}${tv?" data-still":""}>${vid}</div>`}${showPic?`<div class="fig"><img src="${esc(pic)}" alt="How ${esc(e.n)} looks, step by step" width="640" height="360" loading="lazy" decoding="async"></div>`:say}</div>${showPic?startLine(e,"cue"):""}${showPic&&words?`<p class="cue">${words}</p>`:""}${small.length?`<p class="tiny">${esc(small.join(" "))}</p>`:""}</article>`;
}
const grid=(cards,cls="ex")=>`<div class="grid ${cls}">${cards}</div>`;
const secHead=(t,r)=>`<div class="sh"><h2>${esc(t)}</h2>${r||""}</div>`;

const KIND={spine:"Everything else moves better after this",hips:"Your base",main:"",core:"",lift:"Strength in deep positions",ring:"Upper body",stretch:"Last"};
function secHTML(s,n){
  let body;
  if(s.k==="ring"){
    const g={};s.i.forEach(i=>{const k=(i[3]||"")[0]||"";(g[k]=g[k]||[]).push(i)});
    let n=0;body=Object.entries(g).map(([k,x])=>`${k?`<p class="sup">${k}: ${x.length>1?"one set of each, rest 90 seconds, repeat":"rest 90 seconds between sets"}</p>`:""}${x.map(i=>exBlock(i,++n)).join("")}`).join("");
  }else body=s.i.map((i,n)=>exBlock(i,n+1)).join("");
  return `<section class="sec">${secHead(n+". "+s.t,`<span>${s.m} min</span>`)}${s.note?`<p class="snote">${esc(s.note)}</p>`:""}${body}</section>`;
}
const slug=t=>t.toLowerCase().replace(/[^a-z]+/g,"-").replace(/^-|-$/g,"");
const extraChips=()=>L.extra.map(g=>`<h3 class="sub">${esc(g.h)}</h3><div class="picks">${g.x.map(x=>`<a class="btn" href="#extras/${slug(x.t)}">${esc(x.t)}</a>`).join("")}</div>`).join("");
const doneBtn=i=>`<button type="button" class="btn big${i<st.n?"":" solid"}" data-done="${i}">${i===st.n?"Mark workout done":i<st.n?"Workout done. Undo":"Start from here"}</button>`;

/* ---- Views ---- */
function dayPager(i){
  return `<div class="pager"><a class="btn" href="#today/${i}" ${i>0?"":'aria-disabled="true" tabindex="-1"'} aria-label="Previous workout">&larr;</a><a class="btn" href="#today/${i+2}" ${i<K.length-1?"":'aria-disabled="true" tabindex="-1"'} aria-label="Next workout">&rarr;</a><a class="btn solid" href="#today">Today</a></div>`;
}
function viewToday(arg){
  const pick=/^\d+$/.test(arg||"")?+arg-1:-1;
  if(pick<0&&st.n>=K.length&&!doneToday())
    return `<h1>You finished the plan.</h1><p class="lead">All ${K.length} workouts are behind you.</p><p class="note"><a class="btn solid" href="#today/${K.length}">See the last one</a> <a class="btn" href="#extras">Pick something to work on</a></p>`;
  const i=pick>=0&&pick<K.length?pick:curIdx(), P=planAt(i), quick=P.secs.slice(0,3).reduce((a,s)=>a+s.m,0);
  let h=dayPager(i)+`<div class="head"><div><p class="kicker">${esc(whenTxt(i))}</p><h1>${esc(P.type)}</h1><p class="lead">Workout ${i+1} of ${K.length}. Stage ${P.stage}: ${esc(sName(P.stage))}, week ${P.week}.</p></div><div class="total"><b>${P.total}</b><span>minutes</span></div></div>${opt.top||""}`;
  if(i<st.n&&i===curIdx()&&st.n<K.length)h+=`<div class="panel note nextup"><p><b>Done for today.</b> Next is ${esc(planAt(st.n).type.toLowerCase())}, ${planAt(st.n).total} minutes. It comes up tomorrow.</p><a class="btn" href="#today/${st.n+1}">Open it now</a></div>`;
  else if(i>st.n)h+=`<div class="panel note"><p><b>Not up yet.</b> This one comes after you finish the ${i-st.n===1?"workout":i-st.n+" workouts"} before it.</p></div>`;
  h+=`<ol class="run note">${P.secs.map((s,i)=>`<li><a href="#s${i+1}" data-jump="s${i+1}"><b>${i+1}</b><span>${esc(s.t)}</span><small>${s.m} min</small></a></li>`).join("")}</ol>`;
  h+=`<div class="panel note"><p><b>Short morning?</b> ${P.type==="Strength day"?"Skip the added strength and the long stretch. His program is the part that counts.":"Do parts 1 to 3 and stop. That is "+quick+" minutes and it still counts."}</p><p style="margin-top:8px"><b>Pain check.</b> 0 to 2 out of 10 is fine. At 3 or 4, make it smaller or lighter. At 5, or anything sharp or pinching, stop that move.</p></div>`;
  h+=P.secs.map((s,i)=>secHTML(s,i+1).replace('class="sec"','class="sec" id="s'+(i+1)+'" data-short="'+(i+1)+". "+(s.k==="hips"&&/warm-up/.test(s.note)&&/shoulders/.test(s.t)?"Warm-up":s.k==="main"?s.t.split(",")[0].split(" and ")[0]:SHORT[s.k]||s.t)+'"')).join("");
  h+=`<div class="finish">${doneBtn(i)}</div>`;
  h+=`<section class="sec" data-short="Extras">${secHead("Up for more?","<span>Optional, pick one</span>")}<p>Only after your workout. These are light on purpose, so they help you loosen up and don’t take anything from tomorrow.</p>${extraChips()}</section>`;
  h+=`<section class="sec" style="padding-bottom:0"><div class="panel"><h3>${esc(C.sit.t)}</h3><p style="margin:8px 0 14px">${esc(C.sit.b)}</p><a class="btn" ${ext(C.sit.url)}>Watch how Vytis sits</a></div></section>`;
  return h;
}

function viewWeek(arg){
  const t0=now0(), firstDay=st.n&&st.log[Object.keys(st.log)[0]]?parse(Object.values(st.log).sort()[0]):t0, lastDay=dateOf(K.length-1)||t0;
  let base=parse(arg)||t0;if(diff(base,firstDay)<0)base=firstDay;if(diff(base,lastDay)>0)base=lastDay;
  const sun=add(base,-base.getDay()), sat=add(sun,6), on={};
  K.forEach((_,i)=>{const d=dateOf(i);if(d&&diff(d,sun)>=0&&diff(d,sat)<=0)(on[iso(d)]=on[iso(d)]||[]).push(i)});
  const all=Object.values(on).flat(), P0=planAt(all.length?all[all.length-1]:Math.min(st.n,K.length-1));
  const prev=diff(sun,firstDay)>0, next=diff(lastDay,sat)>0;
  let h=`<div class="pager"><a class="btn" href="#week/${iso(add(sun,-7))}" ${prev?"":'aria-disabled="true" tabindex="-1"'} aria-label="Previous week">&larr;</a><a class="btn" href="#week/${iso(add(sun,7))}" ${next?"":'aria-disabled="true" tabindex="-1"'} aria-label="Next week">&rarr;</a><a class="btn solid" href="#week">This week</a></div>`;
  h+=`<p class="kicker">Stage ${P0.stage}: ${esc(sName(P0.stage))}</p><h1>${short(sun)} to ${short(sat)}</h1><p class="lead">The next workout waits until you mark the last one done. If you miss a day, everything after it moves back a day.</p><div class="weekgrid sec" style="margin-top:28px">`;
  for(let j=0;j<7;j++){
    const d=add(sun,j), today=diff(d,t0)===0, is=on[iso(d)]||[], i=is[is.length-1];
    const dn=`<div class="dn"><b>${D3[j]}</b><span>${short(d)}${today?", today":""}</span></div>`;
    if(i===undefined){h+=`<div class="day off">${dn}<div class="thumb"></div><ul><li class="x">${diff(d,t0)<0?"No workout":"Plan finished"}</li></ul><div class="mn"></div></div>`;continue}
    const P=planAt(i), mains=P.secs.filter(s=>MAINK.includes(s.k)), lead=mains.find(s=>s.k==="ring"||s.k==="low")||mains[0];
    const pic=P.type==="Strength day"?L.x[(lead.i[1]||lead.i[0])[0]]:mains.flatMap(s=>s.i).map(x=>L.x[x[0]]).reverse().find(e=>e.img!=null);
    h+=`<a class="day${today?" now":""}" href="#today/${i+1}">${dn}<div class="thumb">${tile(pic)}</div><ul><li><b>${esc(P.type)}</b></li>${mains.map(s=>`<li>${esc(s.t)}</li>`).join("")}</ul><div class="mn">${P.total} min<small>${i<st.n?"Done"+(is.length>1?", "+is.length+" workouts":""):"Workout "+(i+1)}</small></div></a>`;
  }
  return h+"</div>";
}

const pic=s=>s.img==null?"":tile(s);
function checks(c,label){
  c=list(c); if(!c.length)return "";
  return `<h3 class="sub">${esc(label)}</h3><div class="checks">${c.map(x=>`<div class="check"><h4>${esc(x.t)}</h4><p>${esc(x.how)}</p><p class="pass"><span class="lbl">${/^Base/.test(label)?"Write down: ":"Pass: "}</span>${esc(x.pass)}</p></div>`).join("")}</div>`;
}
function stageDates(id){const w=K.map((k,i)=>[L.d[k][1],i]).filter(x=>x[0]===id).map(x=>x[1]);return [dateOf(w[0])||now0(),dateOf(w[w.length-1])||now0()]}
const stripLink=e=>`<a ${ext(e.url)} title="${esc(e.n)}" aria-label="${esc(e.n)}">${tile(e)}</a>`;
function srow(k,info){
  const s=S[k];
  let ex=s.ex, sub=info;
  if(k==="CF")ex=[1,8,15,22,29].map(n=>s.ex[n-1]);
  return `<div class="srow"><div><h4>${esc(k==="CF"?"Core Functions, 30 days":s.title)}</h4>${sub?`<span>${esc(sub)}</span>`:""}</div><div class="strip">${ex.map(stripLink).join("")}</div></div>`;
}
function sampleWeek(id){
  const [a,b]=STAGE_WEEKS[id-1];const sun=add(SUN0,(Math.max(a,a===1?2:a)-1)*7);
  return DOW.map((n,i)=>{const P=planFor(add(sun,i));const m=P.secs.filter(s=>MAINK.includes(s.k));
    return `<div class="srow"><div><h4>${n}</h4><span>${esc(P.type)}, ${P.total} min</span></div><div class="strip">${m.flatMap(s=>s.i).slice(0,10).map(i=>L.x[i[0]].url?stripLink(L.x[i[0]]):`<a title="${esc(L.x[i[0]].n)}">${tile(L.x[i[0]])}</a>`).join("")}</div></div>`}).join("");
}
function viewPath(){
  const P=st.n<K.length?planAt(st.n):{state:"after"}, cur=P.state==="ok"?P.stage:-1, end=dateOf(K.length-1);
  let h=`<p class="kicker">${st.n} of ${K.length} workouts done</p><h1>The whole path</h1><p class="lead">All 11 of the coach’s courses, in order, with long stretches and a little strength added where his program leaves a gap. Move up when you pass a check. If you miss one, repeat the week. ${end&&st.n<K.length?`At one a day you finish around ${short(end)}, ${end.getFullYear()}.`:""}</p>`;
  h+=`<section class="sec" data-short="His program">${secHead("His whole program","<span>Weeks 1 to 47</span>")}<div class="gantt">${list(C.courses).map(([n,r])=>`<div class="gr"><b>${esc(n)}</b><div class="gt" role="img" aria-label="${esc(r.map(([a,b])=>a===b?"Week "+a:"Weeks "+a+" to "+b).join(" and "))}">${r.map(([a,b])=>`<i style="left:${(a-1)/47*100}%;width:${(b-a+1)/47*100}%"></i>`).join("")}</div><span>${r.map(([a,b])=>a===b?a:a+" to "+b).join(", ")}</span></div>`).join("")}</div><p class="note" style="max-width:70ch">You finished Modern Body Fix, so it now runs as your daily spine and feet warm-up.</p></section><section class="sec" data-short="Baseline">${secHead("Write these down this week")}${checks(C.base,"Baseline")}</section><div class="path sec">`;
  STAGE_WEEKS.forEach(([a,b],ix)=>{
    const id=ix+1, s=stageInfo(id), [from,to]=stageDates(id);
    h+=`<section class="stage${id===cur?" cur":""}" id="stage${id}" data-short="Stage ${id}"><div class="node" aria-hidden="true">${id}</div><h2>${esc(sName(id))}</h2><div class="meta"><span class="tag">${a===b?"Week "+a:"Weeks "+a+" to "+b}</span><span class="tag">${short(from)} to ${short(to)}, ${to.getFullYear()}</span>${s.minutes?`<span class="tag">${esc(typeof s.minutes==="number"?s.minutes+" min a day":s.minutes)}</span>`:""}${id===cur?`<span class="tag" style="background:var(--brown);color:#fff">You are here</span>`:""}</div>`;
    h+=`<div class="cols"><div><h4>Goal</h4><p>${esc(s.goal)}</p></div><div><h4>Why, and how you move</h4><p>${esc(s.why)}</p></div><div><h4>What should feel different</h4><p>${esc(s.feel)}</p></div></div>`;
    h+=checks(s.check,"Check to move on");
    h+=`<div class="cols two" style="margin-top:12px"><div><h4>Lifting</h4><p>${esc(s.lifting)}</p></div><div><h4>Not yet</h4><p>${esc(s.notYet)}</p></div></div>`;
    if(list(s.gear).length)h+=`<h3 class="sub">Gear</h3><ul class="chips">${list(s.gear).map(g=>`<li>${esc(g)}</li>`).join("")}</ul>`;
    h+=`<h3 class="sub">A typical week</h3>${sampleWeek(id)}</section>`;
  });
  h+="</div>";
  return h;
}

function viewExtras(arg){
  const all=L.extra.flatMap(g=>g.x), one=all.find(x=>slug(x.t)===arg);
  let h=`<p class="kicker">After your workout, if you’re up for it</p><h1>${one?esc(one.t):"Extras"}</h1><p class="lead">Your workout comes first. Then pick one of these if something still feels tight. They stay light, so they won’t get in the way of the plan.</p>`;
  if(one)h+=`<section class="sec">${secHead("Do these in order",`<span>${esc(one.sub)}</span>`)}${one.i.map((i,n)=>exBlock(i,n+1)).join("")}</section>`;
  return h+`<section class="sec">${one?secHead("Pick another"):""}${extraChips()}</section>`;
}

function srcLinks(src){
  return list(src).map((s,i)=>{
    const m=String(s).match(/https:\/\/[^\s,;)]+/g);
    return m?m.map(u=>`<a ${ext(u)}>Source</a>`).join(" "):`<span style="color:var(--mute)">${esc(s)}</span>`;
  }).join(" ");
}
function viewBody(){
  const q=C.squat||{};
  let h=`<p class="kicker">Feet to shoulders</p><h1>How your body moves</h1><p class="lead">Every joint borrows from its neighbours. When one is stiff, another picks up the work, so look at the whole chain and not only where it hurts.</p>`;
  h+=`<section class="sec">${secHead("The chain")}<div class="chain">${list(C.chain).map(c=>`<div class="link"><h3>${esc(c.part)}</h3><div><span class="lbl">What it does</span>${esc(c.does)}</div><div><span class="lbl">What tight feels like</span>${esc(c.tight)}</div><div><span class="lbl">In your squat</span>${esc(c.shows)}</div></div>`).join("")}</div></section>`;
  h+=`<section class="sec">${secHead("Squat ladder")}<p>${esc(q.intro)}</p><ol class="ladder">${list(q.steps).map((s,i)=>`<li><span class="n" aria-hidden="true">${pic(s)}${i+1}</span><h4>${esc(String(s.stage).replace(/^\d+[.)]\s*/,""))}</h4><div>${rxLine(s.rx)}<p>${esc(s.how)}</p></div></li>`).join("")}</ol></section>`;
  h+=`<section class="sec">${secHead("Rules")}<div class="grid">${list(C.rules).map(r=>`<article class="rule"><h3>${esc(r.t)}</h3><p>${esc(r.b)}</p><div>${srcLinks(r.src)}</div></article>`).join("")}</div></section>`;
  h+=`<section class="sec">${secHead("Safety")}<div class="panel"><ul class="safety">${list(C.safety).map(s=>`<li>${esc(s)}</li>`).join("")}</ul></div></section>`;
  h+=`<section class="sec">${secHead("Words he uses")}<div class="grid">${list(C.words).map(w=>`<article class="rule"><h3>${esc(w[0])}</h3><p>${esc(w[1])}</p></article>`).join("")}</div></section>`;
  h+=`<section class="sec">${secHead("Evidence on flexibility")}<ul class="links">
  <li><a ${ext("https://pubmed.ncbi.nlm.nih.gov/40513717/")}>2025 consensus of 20 stretching researchers</a><p>About 3 x 120 seconds of still holds or contract and relax work for lasting gains. Stretching does not correct posture.</p></li>
  <li><a ${ext("https://www.eurekalert.org/news-releases/1110660")}>Plain summary of that consensus</a></li>
  <li><a ${ext("https://pubmed.ncbi.nlm.nih.gov/33917036/")}>2021 review of 11 trials</a><p>Strength training and stretching improved range about equally, though the studies varied a lot.</p></li></ul></section>`;
  return h;
}

function library(){
  const seen=new Set(), out=[];
  Object.entries(S).forEach(([k,s])=>s.ex.forEach(e=>{
    const id=s.course+"|"+e.n; if(seen.has(id))return; seen.add(id);
    out.push({e,course:s.course,sub:k==="CF"?e.d:s.course});
  }));
  return out;
}
let libQ="",libC="";
function libResults(){
  const q=libQ.trim().toLowerCase();
  const r=library().filter(x=>(!libC||x.course===libC)&&(!q||(x.e.n+" "+x.course+" "+x.sub).toLowerCase().includes(q)));
  document.getElementById("libcount").textContent=r.length+(r.length===1?" video":" videos");
  document.getElementById("libgrid").innerHTML=r.map(x=>card(x.e,x.e.n,x.sub)).join("")||"<p>Nothing matches. Try a shorter word.</p>";
}
function viewLibrary(){
  const courses=[...new Set(Object.values(S).map(s=>s.course))];
  return `<p class="kicker">Every lesson in the plan</p><h1>Library</h1><p class="lead">Every Movement Skool lesson the plan draws from. Tap any picture to open the video.</p>${opt.remote?`<div class="picks note">${["",...courses].map(c=>`<button type="button" class="btn${c===libC?" solid":""}" data-course="${esc(c)}">${esc(c||"All courses")}</button>`).join("")}</div>`:`<div class="tools"><label>Search<input id="q" type="search" autocomplete="off" value="${esc(libQ)}" placeholder="hip, calf, hang"></label><label>Course<select id="course"><option value="">All courses</option>${courses.map(c=>`<option${c===libC?" selected":""}>${esc(c)}</option>`).join("")}</select></label></div>`}<p id="libcount" role="status" style="margin-bottom:16px;color:var(--mute)"></p><div class="grid lib" id="libgrid"></div>`;
}

/* ---- Router ---- */
const VIEWS={today:viewToday,week:viewWeek,path:viewPath,extras:viewExtras,body:viewBody,library:viewLibrary};
const main=document.getElementById("main");
function render(keep){
  const [name,arg]=location.hash.slice(1).split("/");
  const v=VIEWS[name]?name:"today";
  main.innerHTML=VIEWS[v](arg);
  document.querySelectorAll("nav a").forEach(a=>a.getAttribute("href")==="#"+v?a.setAttribute("aria-current","page"):a.removeAttribute("aria-current"));
  if(v==="library")libResults();
  buildJump(v);
  if(!keep)window.scrollTo(0,0);
  if(opt.onRender)opt.onRender(!!keep);
}
main.addEventListener("click",e=>{
  const lc=e.target.closest("[data-course]");
  if(lc){libC=lc.dataset.course;libQ="";render(true);return}
  const c=e.target.closest("[data-done]");
  if(c){const i=+c.dataset.done,was=st.n;finish(i);if(i===was){location.hash==="#today"?render():location.hash="#today"}else render(true);return}
  const b=e.target.closest("[data-jump]");
  if(b){e.preventDefault();document.getElementById(b.dataset.jump).scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"})}
});
main.addEventListener("input",e=>{
  if(e.target.id==="q"){libQ=e.target.value;libResults()}
  if(e.target.id==="course"){libC=e.target.value;libResults()}
});
/* ---- Jump bar: always on screen, one tap to any part of the page ---- */
const bar=document.getElementById("jumpbar");let spots=[];
const SHORT={spine:"Spine",hips:"Feet and hips",main:"Mobility",core:"Core",low:"Legs",ring:"Rings",lift:"Strength",stretch:"Stretch"};
function buildJump(v){
  spots=[...main.querySelectorAll(".sec:not(.path),.stage,.finish")].map((el,i)=>{
    const h=el.querySelector("h2");let label=h?h.textContent.replace(/^\d+\. /,""):el.classList.contains("finish")?"Done":"";
    if(el.dataset.short)label=el.dataset.short;
    if(!el.id)el.id="p"+i;
    return label?{el,label}:null}).filter(Boolean);
  bar.hidden=v==="week"||v==="extras"||spots.length<2;
  bar.innerHTML=bar.hidden?"":`<div class="jin"><button type="button" data-top>Top</button>${spots.map((s,i)=>`<button type="button" data-spot="${i}">${esc(s.label)}</button>`).join("")}</div>`;
  document.documentElement.style.setProperty("--head",document.querySelector(".top").offsetHeight+12+"px");spy();
}
let cur=-2;
function spy(){
  if(bar.hidden)return;const y=document.querySelector(".top").offsetHeight+40;let n=-1;
  spots.forEach((s,i)=>{if(s.el.getBoundingClientRect().top<=y)n=i});
  if(window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-4&&window.scrollY>0)n=spots.length-1;
  const on=bar.querySelector(n<0?"[data-top]":`[data-spot="${n}"]`);
  if(!on||on.hasAttribute("aria-current"))return;
  bar.querySelectorAll("[aria-current]").forEach(b=>b.removeAttribute("aria-current"));on.setAttribute("aria-current","true");
  const j=bar.firstElementChild;j.scrollTo({left:on.offsetLeft-j.clientWidth/2+on.offsetWidth/2,behavior:"auto"});
}
window.addEventListener("scroll",()=>window.requestAnimationFrame(spy),{passive:true});
bar.addEventListener("click",e=>{
  const b=e.target.closest("button");if(!b)return;const how=window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth";
  if("top" in b.dataset)window.scrollTo({top:0,behavior:how});else spots[+b.dataset.spot].el.scrollIntoView({behavior:how});
});
let shownDay=iso(new Date());
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&iso(new Date())!==shownDay&&START_DATE){shownDay=iso(new Date());render()}});

S=opt.data.S;C=opt.data.C;L=opt.data.L;START_DATE=parse(L.start);SUN0=add(START_DATE,-START_DATE.getDay());END_DATE=parse(Object.keys(L.d).pop());K=Object.keys(L.d).sort();
if(st.n>K.length)st={n:0,log:{}};
if(!tv)window.addEventListener("hashchange",()=>render());
render();
return {
  render,planFor,planAt,
  count:()=>K.length,
  // A change made on another screen: show it where you are, without jumping.
  setState:s=>{const same=s.n===st.n;st=s;if(!same||location.hash.slice(1,5)==="week")render(true)},
  today:()=>{const i=Math.min(curIdx(),K.length-1),P=planAt(i);return {i,type:P.type,total:P.total,stage:sName(P.stage),week:P.week,done:i<st.n,over:st.n>=K.length&&!doneToday(),n:st.n,of:K.length}},
  pictures:()=>document.querySelectorAll("img[data-t]").forEach(i=>{const u=opt.img({img:i.dataset.t});if(u){i.src=u;i.removeAttribute("data-t")}})
};
}
/* The hosted Move Well app: same screens, same place as the TV. */
(function () {
  'use strict';
  var DB = 'https://move-well-121a6-default-rtdb.firebaseio.com/';
  var $ = function (id) { return document.getElementById(id); };
  function load(k) { try { return JSON.parse(localStorage.getItem('mw.' + k)); } catch (e) { return null; } }
  function save(k, v) { try { localStorage.setItem('mw.' + k, JSON.stringify(v)); } catch (e) { /* full or blocked */ } }
  function clean(o) {
    if (!o || typeof o !== 'object' || typeof o.n !== 'number' || !(o.n >= 0) || o.n % 1 || o.n > 2000) return null;
    var log = {}, l = o.log && typeof o.log === 'object' ? o.log : {};
    Object.keys(l).forEach(function (k) { if (/^\d+$/.test(k) && +k < o.n && /^\d{4}-\d{2}-\d{2}$/.test(l[k])) log[k] = l[k]; });
    return { n: o.n, log: log, at: typeof o.at === 'number' && o.at > 0 ? o.at : 0 };
  }
  var home = load('home'); if (!/^[0-9a-f]{48}$/.test(home || '')) home = null;
  var st = clean(load('state')) || { n: 0, log: {}, at: 0 }, data = null, app = null, pics = {};

  function call(path, method, v) {
    var o = { method: method || 'GET', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' };
    if (v !== undefined) o.body = JSON.stringify(v);
    return fetch(DB + path + '.json', o).then(function (r) { if (!r.ok) { var e = new Error('HTTP ' + r.status); e.status = r.status; throw e; } return r.json(); });
  }

  /* ---- same place on every screen: whichever changed last wins ---- */
  function say(t) { var e = $('syn'); if (e) e.textContent = t; }
  function adopt(s) { st = s; save('state', s); if (app) app.setState({ n: s.n, log: s.log }); }
  var busy = false, again = false;
  function sync(first) {
    if (!home) return Promise.resolve();
    if (busy) { again = true; return Promise.resolve(); }
    busy = true;
    return call('home/' + home + '/state').then(function (v) {
      var r = null; try { r = v === null ? null : clean(JSON.parse(v)); } catch (e) { /* unreadable: replaced below */ }
      if (first && r) { if (r.n >= st.n) adopt(r); else { st.at = Math.max(Date.now(), r.at + 1); save('state', st); } }
      else if (r && r.at > st.at) adopt(r);
      if (r && r.at >= st.at) return;
      if (!r && !st.n && !st.at) return;
      return call('home/' + home + '/state', 'PUT', JSON.stringify(st));
    }).then(function () { say('In sync'); }, function () { say('Offline, will catch up'); }).then(function () {
      busy = false; if (again) { again = false; return sync(); }
    });
  }

  /* ---- the plan, private to linked screens, kept here for offline ---- */
  function use(raw) {
    var d = JSON.parse(raw); if (!d.S || !d.C || !d.L || !d.L.d) throw new Error('plan');
    data = d;
  }
  function fetchPlan() {
    return Promise.all([call('home/' + home + '/planv'), call('home/' + home + '/plan')]).then(function (r) { if (typeof r[1] !== 'string') throw new Error('plan'); use(r[1]); save('plan', { v: r[0], raw: r[1] }); });
  }
  function getPlan() {
    var k = load('plan');
    if (k && k.raw) { try { use(k.raw); return Promise.resolve(); } catch (e) { /* fetch again */ } }
    return fetchPlan();
  }
  var checked = 0;
  function newer() {
    if (!home || Date.now() - checked < 600000) return; checked = Date.now();
    call('home/' + home + '/planv').then(function (v) {
      var k = load('plan'); if (!v || (k && k.v === v) || !$('play').hidden) return;
      return fetchPlan().then(function () { location.reload(); });
    }).catch(function () { checked = 0; });
  }

  /* ---- pictures and videos ---- */
  function mid(u) { var m = /[?&]md=([0-9a-f]{12})/.exec(u || ''); return m ? m[1] : ''; }
  function vid(u) { var v = data.V && data.V[mid(u)]; if (!v) return null; v = v.split(','); return { k: v[0], id: v[1], h: v[2], s: v[0] === 'y' ? +v[3] || 0 : 0 }; }
  function img(e) {
    var k = String(e.img);
    if (k.indexOf('dr_') === 0) return 'art/' + k.slice(3) + '.webp';
    if (data.T && data.T[k]) return 'data:image/jpeg;base64,' + data.T[k];
    var v = vid(pics[k] || e.url); return v && v.k === 'y' ? 'https://i.ytimg.com/vi/' + v.id + '/hqdefault.jpg' : '';
  }
  var list = [], at = 0;
  function cards() { return Array.prototype.filter.call(document.querySelectorAll('#main a[href*="md="]'), function (a) { return vid(a.getAttribute('href')); }); }
  function show(i) {
    at = i; var a = list[i], v = vid(a.u), f = document.createElement('iframe');
    f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'; f.allowFullscreen = true; f.title = a.t; f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.src = v.k === 'y' ? 'https://www.youtube-nocookie.com/embed/' + v.id + '?autoplay=1&rel=0&playsinline=1&start=' + v.s
      : 'https://player.vimeo.com/video/' + v.id + '?h=' + encodeURIComponent(v.h) + '&autoplay=1&dnt=1#t=' + v.s + 's';
    $('pv').replaceChildren(f); $('pt').textContent = a.t; $('px').textContent = a.rx; $('pn').textContent = a.n; $('ps').href = a.u;
    $('pb').disabled = i < 1; $('pf').disabled = i >= list.length - 1; $('play').hidden = false; document.documentElement.classList.add('playing');
  }
  function shut() { $('pv').replaceChildren(); $('play').hidden = true; document.documentElement.classList.remove('playing'); }
  $('pb').onclick = function () { show(at - 1); }; $('pf').onclick = function () { show(at + 1); }; $('pc').onclick = shut;
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('play').hidden) shut(); });
  window.addEventListener('hashchange', shut);
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('#main a[href*="md="]'); if (!a || e.metaKey || e.ctrlKey) return;
    if (!vid(a.getAttribute('href'))) {
      // Skool only plays its own videos on skool.com: open the lesson in its own window over the app.
      if (window.innerWidth < 760) return;
      e.preventDefault(); var W = Math.min(1180, window.outerWidth), H = Math.min(820, window.outerHeight);
      window.open(a.href, '_blank', 'popup=yes,noopener,width=' + W + ',height=' + H + ',left=' + Math.round(window.screenX + (window.outerWidth - W) / 2) + ',top=' + Math.round(window.screenY + (window.outerHeight - H) / 2));
      return;
    }
    e.preventDefault(); var all = cards();
    list = all.map(function (x) { var h = x.querySelector('h4'), r = x.querySelector('.rx'), n = r && r.nextElementSibling; var z = x.dataset; return { u: x.getAttribute('href'), t: z.t || (h ? h.textContent : x.title), rx: z.rx || (r ? r.textContent : ''), n: z.n || (n ? n.textContent : '') }; });
    show(all.indexOf(a));
  });

  /* ---- start ---- */
  function start() {
    $('link').hidden = true; $('top').hidden = false;
    Object.keys(data.S).forEach(function (k) { data.S[k].ex.forEach(function (e) { if (e.url && e.img != null) pics[e.img] = pics[e.img] || e.url; }); });
    Object.keys(data.L.x).forEach(function (k) { var e = data.L.x[k]; if (mid(e.url) && e.img != null) pics[e.img] = pics[e.img] || e.url; });
    app = MoveWell(window, { data: data, state: { n: st.n, log: st.log }, img: img, sketch: function (k) { return 'art/' + k + '.webp'; }, save: function (s) { st = { n: s.n, log: s.log, at: Math.max(Date.now(), (st.at || 0) + 1) }; save('state', st); sync(); } });
    window.MW = { state: function () { return st; } };
  }
  var day = new Date().toDateString();
  function tick() {
    if (document.hidden || !app) return; sync(); newer();
    if (new Date().toDateString() !== day) { day = new Date().toDateString(); app.render(true); }
  }
  setInterval(tick, 20000); document.addEventListener('visibilitychange', tick); window.addEventListener('focus', tick); window.addEventListener('online', tick);
  function ask(msg) { $('top').hidden = true; $('main').innerHTML = ''; $('link').hidden = false; $('lm').textContent = msg || ''; }
  function link(code) {
    $('link').hidden = false; $('lm').textContent = 'Opening your plan\u2026';
    return call('pair/' + code).then(function (v) {
      if (typeof v !== 'string' || !/^[0-9a-f]{112}$/.test(v)) throw { bad: 1 };
      home = v.slice(0, 48); return fetchPlan();
    }).then(function () { save('home', home); return sync(true); }).then(start, function (e) { home = null; ask(e && e.bad ? 'That link is no longer good. Open the newest one.' : 'Couldn\u2019t connect. Check the internet and try again.'); });
  }
  // Offer the real app: Chrome hands this over when it can be installed.
  var inst = null;
  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); inst = e; $('ins').hidden = false; });
  window.addEventListener('appinstalled', function () { inst = null; $('ins').hidden = true; });
  $('ins').onclick = function () { if (inst) { inst.prompt(); inst = null; $('ins').hidden = true; } };
  // A setup link carries the code once. On an iPhone it stays in the address, so the Home Screen icon links itself.
  var m = /^#link=([A-Z0-9]{10})$/.exec(location.hash), solo = window.navigator.standalone === true, ios = 'standalone' in window.navigator;
  if (m) { if (ios && !solo) { var mf = document.querySelector('link[rel=manifest]'); if (mf) mf.remove(); } else history.replaceState(null, '', '#today'); }
  if (home) getPlan().then(function () { start(); sync(); newer(); }, function () { $('main').innerHTML = '<h1>Couldn\u2019t open the plan.</h1><p class="lead">Check the internet, then reload.</p>'; });
  else if (m) link(m[1]);
  else ask('');
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () { /* works without it */ });
})();
