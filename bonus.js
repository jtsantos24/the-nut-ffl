/* Weekly Bonus Games: rendered from the site's existing Sleeper data. */
function bonusPlayer(rosterMatch, pid){
  const p=(ALL_PLAYERS && ALL_PLAYERS[pid]) || {};
  const pts=(rosterMatch.players_points && typeof rosterMatch.players_points[pid]==="number") ? rosterMatch.players_points[pid] : 0;
  const name=p.full_name || [p.first_name,p.last_name].filter(Boolean).join(" ") || String(pid);
  return {pid:String(pid),name:name,pos:p.position || "",nfl:p.team || "",pts:pts};
}
function bonusWeekData(n){
  if(!Array.isArray(RIVALRY_HISTORY)) return null;
  const e=RIVALRY_HISTORY.find(function(x){return String(x.season)==="2026" && x.week===n;});
  return e && Array.isArray(e.data) ? e.data : null;
}
function bonusRankings(n,wd){
  const rows=[];
  if(n===14){
    TEAMS.forEach(function(t){rows.push({id:t.rosterId,value:t.ptsAgainst||0,players:[],context:"Points against, Weeks 1–14"});});
  }else if([1,3,5,8,12,13].includes(n)){
    const allowed={3:["RB"],5:["QB"],8:["WR"],12:["DL","LB","DB"],13:["TE"]}[n];
    (wd||[]).forEach(function(m){
      const pool=n===1 ? getBenchWithMeta(m) : getStartersWithMeta(m).filter(function(p){return allowed.includes(p.position);});
      let best=null;
      pool.forEach(function(p){if(!best || p.points>best.points)best=p;});
      if(best){const pl=bonusPlayer(m,best.pid);rows.push({id:m.roster_id,value:Number(best.points)||0,players:[pl],context:n===1?"On the bench":"Starting "+pl.pos});}
    });
  }else if(n===7 || n===11){
    (wd||[]).forEach(function(m){
      const s=getStartersWithMeta(m).filter(function(p){return p.slot===(n===7?"FLEX":"RB");});
      rows.push({id:m.roster_id,value:s.reduce(function(a,p){return a+p.points;},0),players:s.map(function(p){return bonusPlayer(m,p.pid);}),context:n===7?"Two FLEX slots":"RB1 and RB2 slots"});
    });
  }else{
    pairUpWeek(wd||[]).forEach(function(p){
      let team,opp,tp,op;
      if(n===2 || n===10){
        if(n===2 && p.aPts===p.bPts)return;
        if(p.aPts<p.bPts || p.aPts===p.bPts){team=p.a;opp=p.b;tp=p.aPts;op=p.bPts;}else{team=p.b;opp=p.a;tp=p.bPts;op=p.aPts;}
      }else{
        if(n===4 && p.aPts===p.bPts)return;
        if(p.aPts>p.bPts){team=p.a;opp=p.b;tp=p.aPts;op=p.bPts;}else{team=p.b;opp=p.a;tp=p.bPts;op=p.aPts;}
      }
      const value=(n===2||n===4)?tp:Math.abs(tp-op);
      rows.push({id:team,opp:opp,value:value,players:[],context:tp.toFixed(2)+" vs. "+op.toFixed(2)});
    });
  }
  const asc=[4,6,10].includes(n);
  rows.sort(function(a,b){return asc?a.value-b.value:b.value-a.value;});
  const same=function(a,b){return Math.abs(a-b)<0.000001;};
  rows.forEach(function(r,i){r.rank=i===0?1:(same(r.value,rows[i-1].value)?rows[i-1].rank:i+1);});
  return rows;
}

(function(){
"use strict";
const section=document.getElementById("section-bonus");
if(!section)return;
section.innerHTML='<div id="bonusRoot"><div id="nb-content"></div><button type="button" class="pinned" id="nb-pinned" data-nb="pinto" aria-label="Jump to selected team leaderboard row"></button><dialog class="nb-dialog" id="nb-dialog" aria-labelledby="nb-dialogTitle"></dialog></div>';
const root=document.getElementById("bonusRoot");
const content=document.getElementById("nb-content");
const dialog=document.getElementById("nb-dialog");
const mq=matchMedia("(max-width:760px)");
const mobile=()=>mq.matches;
const $=s=>root.querySelector(s);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money=n=>"$"+(Number.isInteger(Math.round(n*100)/100)?Math.round(n).toLocaleString("en-US"):n.toFixed(2));
const fmt=n=>{const s=Number(n).toFixed(1).split(".");return Number(s[0]).toLocaleString("en-US")+"."+s[1];};
const paths={
 check:'M5 12l4 4L19 6',
 live:'M3 12h4l3-7 4 14 3-7h4',
 calendar:'M5 5h14v15H5zM8 3v4M16 3v4M5 10h14',
 trophy:'M8 3h8v6a4 4 0 0 1-8 0zM8 5H4v2a4 4 0 0 0 4 4M16 5h4v2a4 4 0 0 1-4 4M12 13v5M8 21h8',
 arrow:'M5 12h14M13 6l6 6-6 6',
 left:'M15 18l-6-6 6-6',right:'M9 6l6 6-6 6',
 close:'M6 6l12 12M18 6L6 18',
 info:'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 11v6M12 7h.01',
 bench:'M3 10h18M5 10v9M19 10v9M5 15h14M3 6h18',
 ball:'M5 19C2 10 10 2 19 5c3 9-5 17-14 14zM8 16l8-8',
 shield:'M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z',
 split:'M6 3v5c0 5 12 3 12 8v5M18 3v5c0 5-12 3-12 8v5',
 clock:'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 7v5l3 2'
};
const ic=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(paths[k]||paths.ball)+'"/></svg>';
const gameIcons=[null,"bench","shield","ball","ball","ball","clock","ball","ball","ball","clock","ball","shield","ball","trophy"];
const fullRules={
1:'The team whose bench player scored the most points wins. Every non-starting player with a score in the Sleeper matchup is counted; each team is represented below by its highest-scoring bench player.',
2:'Among teams that lost their head-to-head matchup, the team with the highest score wins. Only losing teams are ranked.',
3:'The highest score by a running back in a starting lineup wins. Each team is represented below by its highest-scoring active RB.',
4:'Among teams that won their head-to-head matchup, the team with the lowest score wins. Only winning teams are ranked, from lowest score to highest.',
5:'The highest score by a quarterback in a starting lineup wins. Each team is represented below by its highest-scoring active QB.',
6:'The winning team in the closest head-to-head matchup wins. The smallest margin of victory ranks first.',
7:'The combined points of a team’s two FLEX slots are compared. The SUPER_FLEX slot is not included. The highest combined total wins.',
8:'The highest score by a wide receiver in a starting lineup wins. Each team is represented below by its highest-scoring active WR.',
9:'The winning team with the largest margin of victory wins.',
10:'The losing team with the smallest margin of defeat wins.',
11:'The combined points of the RB1 and RB2 starting slots are compared. Running backs placed in FLEX do not count here. The highest combined total wins.',
12:'The highest score by an active individual defensive player (DL, LB or DB) wins. Each team is represented below by its highest-scoring active IDP.',
13:'The highest score by a tight end in a starting lineup wins. Each team is represented below by its highest-scoring active TE.',
14:'The team with the highest points against for the regular season wins. This uses the same season points-against total from Sleeper as the current site and is decided after Week 14.'
};
const state={tab:"season",filter:false,selected:5,chosen:false};
let chosenTeam=null,T={},ME=null,W=[],league=null,leagueState="loading",finalLimit=null,refreshed=null,lastRender="",returnFocus=null,previousOverflow="";

function team(id){return T[id]||{id:id,name:"Team "+id,avatar:""};}
const name=id=>esc(team(id).name);
const you=id=>id===ME?'<span class="you">Selected</span>':"";
function initials(s){return String(s||"?").replace(/[^\p{L}\p{N} ]/gu,"").trim().split(/\s+/).slice(0,2).map(x=>Array.from(x)[0]||"").join("").toUpperCase()||"?";}
function av(id){
 const t=team(id);
 return t.avatar?'<img class="av" src="'+esc(t.avatar)+'" alt="" width="36" height="36" data-nb-avatar="'+esc(id)+'">':'<span class="av av-fallback" aria-hidden="true">'+esc(initials(t.name))+'</span>';
}
function stat(w,r){
 if([6,9].includes(w.week))return {v:fmt(r.value),u:"pt win"};
 if(w.week===10)return {v:fmt(r.value),u:"pt loss"};
 if(w.week===14)return {v:fmt(r.value),u:"PA"};
 return {v:fmt(r.value),u:"pts"};
}
function ctx(w,r){
 if(!r)return "";
 if(r.players.length)return r.players.map(p=>esc(p.name)+(r.players.length>1?" "+fmt(p.pts):" ("+esc(p.pos)+(p.nfl?" · "+esc(p.nfl):"")+")")).join(" + ");
 if(r.opp!=null)return esc(r.context.replace(" vs. "," – ")+" · vs. ")+name(r.opp);
 return esc(r.context);
}
const splitText=w=>"Split · "+money(25/w.winners.length)+" each";
const week=n=>W[n-1];

function played(wd){return Array.isArray(wd)&&wd.some(m=>typeof m.points==="number"&&m.points>0);}
function computeLimit(){
 if(league){
   if(league.status==="complete"||league.status==="post_season")return 14;
   const s=league.settings||{};
   if(typeof s.last_scored_leg==="number")return s.last_scored_leg;
   if(typeof s.leg==="number")return s.leg-1;
 }
 return null;
}
function build(){
 T={};
 TEAMS.forEach(t=>{T[t.rosterId]={id:t.rosterId,name:String(t.team||("Team "+t.rosterId)).trim(),avatar:t.avatar||"",ownerId:t.ownerId};});
 const mine=chosenTeam!=null?TEAMS.find(t=>String(t.rosterId)===String(chosenTeam)):null;
 ME=mine?mine.rosterId:null;
 W=BONUS_GAMES.map(g=>{
   const n=g.week,wd=bonusWeekData(n),official=BONUS_RESULTS?BONUS_RESULTS[n]:null;
   let status="future";
   if(!Array.isArray(wd))status="unavailable";
   else if(played(wd)){
     if(finalLimit!=null)status=n<=finalLimit?"done":"live";
     else{
       // If league metadata is unavailable, a later week with scores proves this week ended.
       const later=Array.isArray(RIVALRY_HISTORY)&&RIVALRY_HISTORY.some(e=>String(e.season)==="2026"&&e.week>n&&played(e.data));
       status=later?"done":"live";
     }
   }else if(finalLimit!=null&&n<=finalLimit)status="unavailable";
   let rows=[];
   if(status==="done"||status==="live")rows=bonusRankings(n,wd);
   let winners=[];
   if(official&&rows.length){
     winners=[official.rosterId];
     rows.filter(r=>r.rank===1).forEach(r=>{if(!winners.includes(r.id))winners.push(r.id);});
     rows.sort((a,b)=>{
       if(a.rank!==b.rank)return a.rank-b.rank;
       return (a.id===official.rosterId?-1:0)-(b.id===official.rosterId?-1:0);
     });
   }
   if((status==="done"||status==="live")&&!winners.length){
     // A scored week can finish without an eligible result; don't invent a winner.
     if(!(status==="live"))status="unavailable";
   }
   return {week:n,name:g.name,desc:g.desc,status:status,rows:rows,winners:winners};
 });
 if(!state.chosen){
   const spot=spotlightWeek();
   state.selected=spot&&spot.status!=="done"?spot.week:(W.find(w=>w.status==="done"&&w.winners.includes(ME))||W[13]||W[0]).week;
 }
}
function spotlightWeek(){
 if(!W.length)return null;
 return W.find(w=>w.status==="live")||W.find(w=>w.status==="future")||W.find(w=>w.status==="unavailable")||W[W.length-1];
}
function totals(){
 const out={};
 Object.values(T).forEach(t=>{out[t.id]={id:t.id,wins:0,pay:0,weeks:[]};});
 W.forEach(w=>{
   if(w.status!=="done")return;
   w.winners.forEach(id=>{
     if(!out[id])out[id]={id:id,wins:0,pay:0,weeks:[]};
     out[id].wins+=1/w.winners.length;out[id].pay+=25/w.winners.length;out[id].weeks.push(w.week);
   });
 });
 return Object.values(out).sort((a,b)=>b.pay-a.pay||(a.id===ME?-1:b.id===ME?1:a.id-b.id));
}
const winCount=n=>Number.isInteger(n)?String(n):String(+n.toFixed(2));
function stateLabel(n){
 const s=week(n).status;
 if(s==="done")return '<span class="lbl paid">'+ic("check")+"Paid</span>";
 if(s==="live")return '<span class="lbl live">'+ic("live")+"Live</span>";
 if(s==="unavailable")return '<span class="lbl upcominglbl">'+ic("info")+"Unavailable</span>";
 return '<span class="lbl upcominglbl">'+ic("calendar")+"Upcoming</span>";
}
const winnersText=(w,withYou)=>w.winners.map(id=>name(id)+(withYou?you(id):"")).join(" &amp; ");

function spotlight(){
 const w=spotlightWeek(),n=w.week,s=w.status,r=w.rows[0];
 const complete=W.every(x=>x.status==="done");
 const live=s==="live",split=w.winners.length>1;
 let heading,label;
 if(complete){heading="Season complete";label="paid";}
 else if(live){heading="This week · Week "+n;label="live";}
 else if(s==="unavailable"){heading="Week "+n+" unavailable";label="upcominglbl";}
 else{heading="Up next · Week "+n;label="upcominglbl";}
 let result;
 if(r&&w.winners.length){
   const st=stat(w,r);
   result='<div class="resultbox '+(w.winners.includes(ME)?"mine":"")+'">'+(split?'<span class="splitavs" style="margin:0">'+w.winners.map(av).join("")+"</span>":av(r.id))+'<div class="grow"><span class="lbl '+(live?"live":"winlabel")+'">'+ic(live?"live":"trophy")+(live?"Leading":split?"Winners":"Winner")+"</span><b>"+winnersText(w,true)+"</b><small>"+(split?splitText(w):ctx(w,r))+'</small></div><div class="bigstat">'+st.v+"<small>"+st.u+"</small></div></div>";
 }else{
   result='<div class="resultbox"><div class="grow">'+stateLabel(n)+"<b>"+(s==="unavailable"?"Results unavailable":"No scores yet")+"</b><small>"+(s==="unavailable"?"Sleeper data for this week could not be loaded.":"The leader appears once Sleeper reports scores.")+"</small></div></div>";
 }
 const foot=complete?"All 14 bonus games are final.":live?"Scores can still change before the week is final.":s==="unavailable"?"Reload the page to try again.":"Automatic entry for all "+TEAMS.length+" teams.";
 return '<section class="spot '+(live?"spotlive":"")+'" id="nb-spotlight" aria-label="'+esc(heading)+'"><div class="spothead"><div class="leftmeta"><span class="lbl '+label+'">'+ic(complete?"check":live?"live":s==="unavailable"?"info":"calendar")+heading+"</span>"+(complete?'<span style="color:var(--slate)">Final week · Week '+n+"</span>":"")+'</div><span class="price" aria-label="Prize $25">$25</span></div><div class="spotbody"><div><h2>'+esc(w.name)+'</h2><p class="rule">'+esc(w.desc)+"</p></div>"+result+'</div><div class="spotfoot"><span>'+foot+'</span><button type="button" class="textbtn" data-nb="'+(complete?"results":"open")+'" data-week="'+n+'">'+(complete?"See full results":live?"View live top 3":"View week details")+ic("arrow")+"</button></div></section>";
}
function summary(){
 const done=W.filter(w=>w.status==="done").length,left=W.length-done;
 return '<section class="summary" id="nb-summary" aria-labelledby="nb-summaryTitle"><div class="summaryhead"><h2 id="nb-summaryTitle">Season prize pool</h2><span class="count">Weeks 1–14</span></div><div class="kpis"><div class="kpi"><span>Total cash prizes</span><b>$350</b><small>14 × $25</small></div><div class="kpi"><span>'+ic("check")+' Paid so far</span><b>'+money(done*25)+"</b><small>"+done+" weeks final</small></div>"+'<div class="kpi"><span>Weeks left</span><b>'+left+"</b><small>"+money(left*25)+' remaining</small></div></div><div class="progress" aria-hidden="true">'+W.map(w=>'<i class="'+(w.status==="done"?"done":w.status==="live"?"now":"")+'"></i>').join("")+'</div><div class="summaryfoot">Cash from league entry fees · separate from FAAB play money</div></section>';
}
function tile(n){
 const w=week(n),s=w.status,r=w.rows[0],mine=s==="done"&&w.winners.includes(ME),split=w.winners.length>1;
 const top='<span class="tiletop"><span class="wknum">'+ic(gameIcons[n])+"W"+n+'</span><span class="price">$25</span></span>';
 let body="<h3>"+esc(w.name)+"</h3>";
 if((s==="done"||s==="live")&&r){
   const st=stat(w,r);
   if(split)body+='<span class="tileplayer"><span class="splitavs">'+w.winners.map(av).join("")+"</span>"+w.winners.map(id=>'<span class="tilename">'+name(id)+"</span>").join("")+'</span><span class="tilestat">'+splitText(w)+"</span>";
   else body+='<span class="tileplayer">'+av(r.id)+'<span class="tilename">'+name(r.id)+'</span></span><span class="tilestat">'+st.v+"<small>"+st.u+"</small></span>";
 }
 body+='<span class="tilebottom">'+stateLabel(n)+(mine?'<span class="yourtag">Team win</span>':s==="live"&&r?'<span class="lbl live">Leading</span>':"")+"</span>";
 const label="Week "+n+", "+w.name+", $25. "+(w.winners.length?(s==="live"?"Live. Leading: ":"Paid. Winner: ")+w.winners.map(id=>team(id).name).join(" and ")+", "+stat(w,r).v+" "+stat(w,r).u+(split?", "+splitText(w):""):s==="unavailable"?"Unavailable.":"Upcoming.")+(mine?", selected team win":"");
 return '<button type="button" class="tile '+(s==="future"?"future":s==="live"?"current":"")+(mine?" mine":"")+(split&&r?" split":"")+'" data-nb="open" data-week="'+n+'" aria-label="'+esc(label)+'"'+(!mobile()&&state.selected===n?' aria-current="true"':"")+">"+top+body+"</button>";
}
function rankrow(w,r){
 const st=stat(w,r);
 return '<div class="rankrow '+(r.id===ME?"mine":"")+'"><span class="rk">'+r.rank+"</span>"+av(r.id)+'<div><div class="rn">'+name(r.id)+you(r.id)+'</div><div class="rd">'+ctx(w,r)+'</div></div><div class="rankval">'+st.v+"<small>"+st.u+"</small></div></div>";
}
function detail(n,inDialog=false){
 const w=week(n),s=w.status,split=w.winners.length>1;
 const title=inDialog?"nb-dialogTitle":"nb-detailTitle";
 let h='<div class="detailmeta"><span>Week '+n+" · "+({done:"Final",live:"Live",future:"Upcoming",unavailable:"Unavailable"}[s])+"</span>"+(inDialog?'<button type="button" class="iconbtn" data-nb="close" aria-label="Close week details">'+ic("close")+"</button>":stateLabel(n))+"</div>";
 h+='<h2 id="'+title+'">'+esc(w.name)+'</h2><p class="detailrule">'+esc(fullRules[n])+"</p>";
 if(!w.winners.length){
   if(s==="future")h+='<div class="futureempty">'+ic("calendar")+"<b>This week hasn’t started</b>The $25 prize will be awarded when Week "+n+" is final. Every team is entered automatically.</div>";
   else h+='<div class="futureempty">'+ic("info")+"<b>"+(s==="live"?"No eligible scores yet":"Results unavailable")+"</b>"+(s==="live"?"Leaders appear once Sleeper reports eligible scores.":"Reload the page to try again.")+"</div>";
 }else{
   h+='<div class="winnerline '+(s==="live"?"livebox":"")+'"><div class="who"><span class="lbl '+(s==="live"?"live":"winlabel")+'">'+ic(s==="live"?"live":"trophy")+(s==="live"?"Leading":split?"Winners":"Winner")+"</span>"+(split?'<span class="splitavs" style="margin:0">'+w.winners.map(av).join("")+"</span>":"")+"<b>"+winnersText(w,false)+'</b></div><span class="awd">'+(s==="live"?"$25 up for grabs":split?splitText(w):"$25")+"</span></div>";
   h+='<div aria-label="Top three">'+w.rows.slice(0,3).map(r=>rankrow(w,r)).join("")+"</div>";
   const mine=w.rows.find(r=>r.id===ME);
   if(mine&&!w.rows.slice(0,3).some(r=>r.id===ME))h+='<div class="outside">Selected team result'+rankrow(w,mine)+"</div>";
   else if(!mine&&ME!=null)h+='<p class="note">'+name(ME)+" was not eligible for this game.</p>";
   h+='<details data-keep="all"><summary>All eligible teams ('+w.rows.length+')</summary><ol class="allresults">'+w.rows.map(x=>'<li class="'+(x.id===ME?"mine":"")+'"><span>'+x.rank+"</span><span>"+name(x.id)+(x.id===ME?" (Selected)":"")+"</span><span>"+stat(w,x).v+" "+stat(w,x).u+"</span></li>").join("")+"</ol></details>";
 }
 h+='<div class="detailnav" style="margin-top:14px"><button type="button" class="secondary" style="display:inline-flex;align-items:center;gap:5px" data-nb="step" data-step="-1" '+(n===1?"disabled":"")+">"+ic("left")+'Previous week</button><button type="button" class="secondary" style="margin-left:auto;display:inline-flex;align-items:center;gap:5px" data-nb="step" data-step="1" '+(n===14?"disabled":"")+">Next week"+ic("right")+"</button></div>";
 return h;
}
function personal(){
 const me=totals().find(t=>t.id===ME);
 if(!me)return "";
 const cards=me.weeks.map(n=>{const w=week(n),r=w.rows.find(x=>x.id===ME),st=stat(w,r);return '<button type="button" class="mywin" data-nb="open" data-week="'+n+'"><span>Week '+n+" · "+(w.winners.length>1?"Split win":"Win")+"</span><b>"+esc(w.name)+" · "+money(25/w.winners.length)+"</b><small>"+ctx(w,r)+" · "+st.v+" "+st.u+"</small></button>";}).join("");
 const finished=W.filter(w=>w.status==="done");
 const podiums=finished.filter(w=>w.rows.slice(0,3).some(r=>r.id===ME)).length;
 return '<section class="nb-panel personal" id="nb-personal"><div class="personalhead">'+av(ME)+'<div class="grow"><h2>Team bonus wins</h2><p>'+name(ME)+'</p></div><div class="personaltotal"><b>'+money(me.pay)+"</b><small>"+winCount(me.wins)+' wins</small></div><img class="personalart" src="championship-trophy.webp" alt=""></div>'+(cards?'<div class="mywins">'+cards+"</div>":'<p class="panelsub">'+(finished.length===W.length?"No bonus wins this season.":"No bonus wins yet.")+'</p>')+'<p class="panelsub">Top three in '+podiums+" of "+finished.length+" completed weeks.</p></section>";
}
function leaderboard(){
 const rows=totals(),max=Math.max(1,...rows.map(r=>r.pay));
 const done=W.filter(w=>w.status==="done").length;
 const wins=rows.reduce((s,r)=>s+r.wins,0);
 return '<section class="nb-panel" id="nb-leaderboard"><div class="panelhead leaderhead"><div><h2>Bonus leaderboard</h2><p class="panelsub">Cash won by each team in 2026</p></div><span class="count">'+rows.length+' teams</span></div><table class="ltable"><colgroup><col><col class="winscol"><col class="moneycol"></colgroup><thead><tr><th scope="col">Team</th><th class="num" scope="col">Wins</th><th class="num" scope="col">$</th></tr></thead><tbody>'+
 rows.map(r=>'<tr class="lrow '+(r.id===ME?"mine":"")+(r.pay===0?" zero":"")+'" '+(r.id===ME?'id="nb-myLeaderRow"':"")+'><td><div class="cellteam">'+av(r.id)+'<div class="lteam"><span class="lname">'+name(r.id)+you(r.id)+'</span><span class="bar" aria-hidden="true"><i style="width:'+(r.pay/max*100)+'%"></i></span></div></div></td><td class="num">'+winCount(r.wins)+'</td><td class="num">'+money(r.pay)+"</td></tr>").join("")+
 '</tbody><tfoot><tr><td>'+money(done*25)+' paid of $350</td><td class="num">'+winCount(wins)+'</td><td class="num">'+money(done*25)+'</td></tr></tfoot></table><div class="leaderfoot"><span>Same totals as Weekly Bonus Total in the Ledger.</span><a class="textbtn" href="#ledger" data-nb-nav="ledger">Open Ledger'+ic("arrow")+"</a></div></section>";
}
function rules(){
 return '<section class="nb-panel rulespanel"><details data-keep="rules"><summary>How winners are picked</summary><div class="rulecontent"><p>Weeks 1–14 each have a different bonus game worth $25 in cash. All '+TEAMS.length+' teams are entered automatically; there is nothing to stake. Winners are calculated from Sleeper matchup data. There are no weekly cash prizes during the playoffs.</p><div class="rulegrid">'+W.map(w=>"<div><b>Week "+w.week+" · "+esc(w.name)+"</b><br>"+esc(w.desc)+"</div>").join("")+'</div><p><b>Ties:</b> Teams that finish an exact tie share the $25 prize equally.</p><p><b>Payments:</b> “Paid” marks completed prizes awarded from the final scores. The site does not track actual cash transfers.</p><p><b>Funding:</b> Constitution Article III and the Ledger: $350 of the league’s entry fees funds these 14 prizes.</p></div></details></section>';
}
function crossnav(active){
 const sb=active==="betting";
 return '<nav class="nb-crossnav" aria-label="Sportsbook and Weekly Bonus Games"><div class="nb-crosslinks"><a href="#betting" data-nb-nav="betting" '+(sb?'aria-current="page"':"")+">"+(sb?"":"← ")+'FAAB Sportsbook</a><a href="#bonus" data-nb-nav="bonus" '+(!sb?'aria-current="page"':"")+'>Weekly Bonus Games</a></div><span class="nb-crossmeta">'+(sb?"FAAB play money":"Real cash prizes")+"</span></nav>";
}
function ready(){return !!BONUS_RESULTS&&ALL_PLAYERS&&Array.isArray(RIVALRY_HISTORY)&&leagueState!=="loading";}
function render(force=false){
 let body="";
 const isReady=ready();
 if(isReady){
   build();
   const visible=state.filter?W.filter(w=>w.status==="done"&&w.winners.includes(ME)):W;
   const time=refreshed?refreshed.toLocaleString("en-US",{timeZone:"America/Los_Angeles",month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"}):"";
   const live=W.some(w=>w.status==="live");
   let lb=leaderboard();
   if(live)lb=lb.replace("Same totals as Weekly Bonus Total in the Ledger.","Only final weeks are counted here.");
   body='<div id="nb-bonusview"><div class="topgrid">'+spotlight()+summary()+'</div><div id="nb-tabs-spacer" aria-hidden="true"></div><div class="mobiletabs"><div class="segment" role="tablist" aria-label="Bonus views"><button type="button" role="tab" id="nb-tab-season" aria-controls="nb-season" aria-selected="'+(state.tab==="season")+'" aria-pressed="'+(state.tab==="season")+'" tabindex="'+(state.tab==="season"?0:-1)+'" data-nb="tab" data-tab="season">Season</button><button type="button" role="tab" id="nb-tab-leaderboard" aria-controls="nb-leaderboard" aria-selected="'+(state.tab==="leaderboard")+'" aria-pressed="'+(state.tab==="leaderboard")+'" tabindex="'+(state.tab==="leaderboard"?0:-1)+'" data-nb="tab" data-tab="leaderboard">Leaderboard</button></div></div><section id="nb-season"><div class="sectionhead"><div><h2 id="nb-resultsTitle" tabindex="-1">2026 season results</h2><p>Select a week to see the top three and how it was decided.</p></div>'+(ME!=null?'<div class="filters"><span class="legend"><i></i>Selected team wins</span><div class="segment"><button type="button" data-nb="filter" data-filter="all" aria-pressed="'+(!state.filter)+'">All weeks</button><button type="button" data-nb="filter" data-filter="mine" aria-pressed="'+state.filter+'">Team wins</button></div></div>':'')+'</div><div class="grid">'+(visible.length?visible.map(w=>tile(w.week)).join(""):'<p class="note">No wins yet.</p>')+'</div><div class="dateline"><span>Data: Sleeper'+(time?" · Last refreshed "+esc(time)+" PT":"")+'</span>'+(ME!=null?'<span class="legend mobilelegend"><i></i>Gold bar marks selected team wins</span>':'')+'</div></section><div class="lowergrid"><div class="stack"><section class="nb-panel detail" id="nb-detail" aria-labelledby="nb-detailTitle">'+detail(state.selected)+"</section>"+personal()+"</div>"+lb+"</div>"+rules()+"</div>";
 }else{
   const failed=RIVALRY_HISTORY==="error"||window.nutBonusLoadFailed;
   body='<div class="state-message" role="status">'+(failed?"Bonus results are unavailable right now. Reload the page to try again.":"Loading bonus results from Sleeper…")+"</div>";
 }
 const identity=isReady?'<div class="identity nb-team-picker"><div class="grow"><label for="nbTeamSelect">Highlight a team</label><select id="nbTeamSelect"><option value="">All teams</option>'+Object.values(T).sort((a,b)=>Number(a.id)-Number(b.id)).map(t=>'<option value="'+esc(t.id)+'"'+(t.id===ME?" selected":"")+'>'+esc(t.name)+'</option>').join("")+'</select></div></div>':"";
 const html='<section class="hero"><div class="hero-main"><div class="eyebrow">The NUT FFL · 2026 season</div><h1>Weekly Bonus Games</h1><p>A different $25 cash prize every week, decided by Sleeper scores.</p></div>'+identity+"</section>"+crossnav("bonus")+body;
 const signature=html+"|"+mobile();
 if(signature===lastRender&&!force){updatePinned();return;}
 lastRender=signature;
 const active=document.activeElement;
 let focusKey=null;
 if(active&&content.contains(active))focusKey=keyOf(active);
 const opened=new Set([...content.querySelectorAll("details[open]")].map(d=>d.dataset.keep+(d.dataset.keep==="all"?"-"+state.selected:"")));
 content.innerHTML=html;
 content.querySelectorAll("details").forEach(d=>{if(opened.has(d.dataset.keep+(d.dataset.keep==="all"?"-"+state.selected:"")))d.open=true;});
 root.classList.toggle("show-leaderboard",state.tab==="leaderboard");
 if(isReady){
   const season=$("#nb-season"),lb=$("#nb-leaderboard");
   season.hidden=mobile()&&state.tab!=="season";
   lb.hidden=mobile()&&state.tab!=="leaderboard";
   if(mobile()){
     season.setAttribute("role","tabpanel");season.setAttribute("aria-labelledby","nb-tab-season");
     lb.setAttribute("role","tabpanel");lb.setAttribute("aria-labelledby","nb-tab-leaderboard");
   }
   if(dialog.open){
     const openAll=dialog.querySelector("details")?.open;
     const scroll=dialog.scrollTop;
     const dActive=document.activeElement;
     const dKey=dActive&&dialog.contains(dActive)?keyOf(dActive):null;
     dialog.innerHTML='<div class="handle"></div>'+detail(state.selected,true);
     if(openAll&&dialog.querySelector("details"))dialog.querySelector("details").open=true;
     dialog.scrollTop=scroll;
     if(dKey){const f=[...dialog.querySelectorAll("[data-nb]")].find(x=>keyOf(x)===dKey);f?.focus({preventScroll:true});}
   }
 }
 if(focusKey){const f=[...content.querySelectorAll("[data-nb],[data-nb-nav],details>summary")].find(x=>keyOf(x)===focusKey);f?.focus({preventScroll:true});}
 updateOffsets();
 requestAnimationFrame(updatePinned);
}
function keyOf(el){
 if(el.id)return "#"+el.id;
 if(el.dataset.nb)return [el.dataset.nb,el.dataset.week||"",el.dataset.tab||"",el.dataset.filter||"",el.dataset.step||"",el.closest(".mywin")?"mywin":""].join("|");
 if(el.dataset.nbNav)return "nav|"+el.dataset.nbNav;
 if(el.matches("summary"))return "summary|"+el.parentElement.dataset.keep;
 return null;
}
const behavior=()=>matchMedia("(prefers-reduced-motion:reduce)").matches?"auto":"smooth";
function openWeek(n,trigger){
 if(!W[n-1])return;
 state.selected=n;state.chosen=true;
 if(mobile()){
   dialog.innerHTML='<div class="handle"></div>'+detail(n,true);
   if(!dialog.open){
     returnFocus=trigger||document.activeElement;
     previousOverflow=document.body.style.overflow;
     dialog.showModal();
     document.body.classList.add("nb-locked");
   }
   dialog.scrollTop=0;
 }else{
   render();
   $("#nb-detail").scrollIntoView({behavior:behavior(),block:"start"});
 }
}
function closeDialog(){if(dialog.open)dialog.close();}
dialog.addEventListener("close",()=>{
 document.body.classList.remove("nb-locked");
 if(returnFocus&&returnFocus.isConnected)returnFocus.focus({preventScroll:true});
 else if(ready()){
   const t=root.querySelector('.tile[data-week="'+state.selected+'"]');
   if(t&&t.offsetParent)t.focus({preventScroll:true});
 }
});
dialog.addEventListener("click",e=>{if(e.target===dialog){const b=dialog.getBoundingClientRect();if(e.clientY<b.top||e.clientY>b.bottom||e.clientX<b.left||e.clientX>b.right)closeDialog();}});
let touchY=null;
dialog.addEventListener("touchstart",e=>{touchY=dialog.scrollTop===0?e.touches[0].clientY:null;},{passive:true});
dialog.addEventListener("touchend",e=>{if(touchY!==null&&e.changedTouches[0].clientY-touchY>100)closeDialog();touchY=null;},{passive:true});

function setTab(tab){
 const wasPinned=$(".mobiletabs")?.classList.contains("is-pinned");
 state.tab=tab;render();
 updatePinned();
 const spacer=$("#nb-tabs-spacer");
 if(wasPinned&&spacer){
   scrollTo({top:Math.max(0,scrollY+spacer.getBoundingClientRect().top),behavior:"instant"});
   updatePinned();
 }
}
root.addEventListener("click",e=>{
 const a=e.target.closest("[data-nb]");
 if(!a||!root.contains(a))return;
 const act=a.dataset.nb;
 if(act==="open")openWeek(Number(a.dataset.week),a);
 else if(act==="close")closeDialog();
 else if(act==="step"){
   const n=state.selected+Number(a.dataset.step);
   if(n>=1&&n<=14)openWeek(n);
 }
 else if(act==="filter"){state.filter=a.dataset.filter==="mine";render();}
 else if(act==="tab")setTab(a.dataset.tab);
 else if(act==="results"){state.filter=false;state.tab="season";render();$("#nb-resultsTitle").scrollIntoView({behavior:behavior(),block:"start"});$("#nb-resultsTitle").focus({preventScroll:true});}
 else if(act==="pinto"){$("#nb-myLeaderRow")?.scrollIntoView({behavior:behavior(),block:"center"});}
});
root.addEventListener("keydown",e=>{
 const tab=e.target.closest('[role="tab"]');
 if(!tab||!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
 e.preventDefault();
 const next=e.key==="Home"?"season":e.key==="End"?"leaderboard":state.tab==="season"?"leaderboard":"season";
 setTab(next);
 document.getElementById("nb-tab-"+next)?.focus({preventScroll:true});
});
root.addEventListener("error",e=>{
 const img=e.target;
 if(img instanceof HTMLImageElement&&img.hasAttribute("data-nb-avatar")){
   const fallback=document.createElement("span");
   fallback.className="av av-fallback";fallback.setAttribute("aria-hidden","true");
   fallback.textContent=initials(team(Number(img.dataset.nbAvatar)).name);
   // Keep wrapper styling identical for split avatars.
   img.replaceWith(fallback);
 }
},true);

function visibleBonus(){
 const page=document.getElementById("ds-page-faab");
 return !!page&&page.classList.contains("active")&&!!root.getClientRects().length;
}
function updateOffsets(){
 const head=document.querySelector(".ds-mobilehead");
 if(head&&getComputedStyle(head).display!=="none")root.style.setProperty("--nb-head",Math.round(head.getBoundingClientRect().height)+"px");
 const bar=document.querySelector(".ds-tabbar");
 if(bar&&getComputedStyle(bar).display!=="none")root.style.setProperty("--nb-bottom",Math.round(bar.getBoundingClientRect().height)+"px");
}
function updateSticky(){
 const tabs=$(".mobiletabs"),spacer=$("#nb-tabs-spacer");
 if(!tabs||!spacer)return;
 const head=document.querySelector(".ds-mobilehead");
 const hr=head&&head.getClientRects().length?head.getBoundingClientRect():null;
 const top=hr&&hr.top<=1&&hr.bottom>0?hr.bottom:0;
 const pinned=tabs.classList.contains("is-pinned");
 const rr=root.getBoundingClientRect();
 const natural=pinned?spacer.getBoundingClientRect().top:tabs.getBoundingClientRect().top;
 const h=tabs.getBoundingClientRect().height;
 const pin=mobile()&&visibleBonus()&&natural<=top&&rr.bottom>top+h;
 if(pin){
   spacer.style.height=h+"px";
   spacer.style.display="block";
   tabs.classList.add("is-pinned");
   tabs.style.left=(rr.left-12)+"px";
   tabs.style.width=(rr.width+24)+"px";
   tabs.style.top=top+"px";
 }else if(pinned){
   tabs.classList.remove("is-pinned");
   spacer.style.display="none";
   tabs.style.left="";tabs.style.width="";tabs.style.top="";
 }
}
function updatePinned(){
 updateSticky();
 const p=$("#nb-pinned"),row=$("#nb-myLeaderRow");
 if(!row||!mobile()||state.tab!=="leaderboard"||!visibleBonus()||dialog.open){p.classList.remove("show");return;}
 const b=row.getBoundingClientRect(),tabs=$(".mobiletabs").getBoundingClientRect();
 const bar=document.querySelector(".ds-tabbar");
 const bottom=bar&&getComputedStyle(bar).display!=="none"?bar.getBoundingClientRect().top:innerHeight;
 if(b.top<Math.max(0,tabs.bottom)||b.bottom>bottom){
   const me=totals().find(r=>r.id===ME);
   const html=av(ME)+'<span class="grow"><b>'+name(ME)+'</b><small>'+winCount(me.wins)+' wins · Jump to selected team</small></span><span class="pv"><b>'+money(me.pay)+"</b></span>";
   if(p.dataset.key!==html){p.innerHTML=html;p.dataset.key=html;}
   p.classList.add("show");
 }else p.classList.remove("show");
}
addEventListener("scroll",updatePinned,{passive:true});
addEventListener("resize",()=>{updateOffsets();updatePinned();},{passive:true});
mq.addEventListener("change",()=>{closeDialog();render(true);});

// Put the same Sportsbook / Bonus navigation below each page's header.
const sbMount=document.getElementById("dsSportsbookRoot");
const faabPage=document.getElementById("ds-page-faab");
function mountSportsbookLinks(){
 if(!sbMount||!faabPage)return;
 const sbRoot=sbMount.querySelector(".sb-root");
 const hero=sbRoot&&sbRoot.querySelector(":scope > .sb-hero");
 if(hero){
   if(!hero.nextElementSibling||!hero.nextElementSibling.classList.contains("nb-crossnav"))hero.insertAdjacentHTML("afterend",crossnav("betting"));
 }else if(sbMount.querySelector(":scope > .nb-crossnav")===null){
   sbMount.insertAdjacentHTML("afterbegin",crossnav("betting"));
 }
 faabPage.classList.add("nb-active-links");
}
if(sbMount)new MutationObserver(mountSportsbookLinks).observe(sbMount,{childList:true});
mountSportsbookLinks();

document.addEventListener("click",e=>{
 const a=e.target.closest("[data-nb-nav]");
 if(!a||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
 if(typeof window.dsNavigate!=="function")return;
 e.preventDefault();
 const target=a.dataset.nbNav;
 if(a.getAttribute("aria-current")==="page")return;
 closeDialog();
 window.dsNavigate(target);
 if(target==="betting"&&location.hash!== "#betting")history.replaceState({ds:true,page:"faab",sub:"faab-book",rb:null},"","#betting");
});
function pageChanged(){
 const panel=document.querySelector('#ds-page-faab > .ds-subpanel[data-sub="faab-bonus"]');
 const active=!!panel&&panel.style.display!=="none"&&!!faabPage?.classList.contains("active");
 if(active){
   const crumb=document.getElementById("dsCrumb");
   if(crumb)crumb.textContent="Teams / Sportsbook / Weekly Bonus Games";
   render();
 }else closeDialog();
 updateOffsets();updatePinned();
}
window.addEventListener("ds-page-changed",()=>queueMicrotask(pageChanged));
document.addEventListener("change",e=>{if(e.target&&e.target.id==="nbTeamSelect"){chosenTeam=e.target.value===""?null:Number(e.target.value);if(chosenTeam==null)state.filter=false;render(true);const sel=$("#nbTeamSelect");if(sel)sel.focus({preventScroll:true});}});
document.addEventListener("change",e=>{if(e.target&&e.target.id)setTimeout(()=>render(),180);});

async function loadLeague(){
 try{
   const data=await fetchJSON("https://api.sleeper.app/v1/league/"+LEAGUE_ID);
   if(data&&typeof data==="object")league=data;
 }catch(_){}
 if(!league||computeLimit()==null){
   try{
     const nfl=await fetchJSON("https://api.sleeper.app/v1/state/nfl");
     if(nfl){
       let limit=null;
       if(Number(nfl.season)>2026)limit=14;
       else if(Number(nfl.season)===2026){
         if(["post","complete","off"].includes(nfl.season_type))limit=14;
         else if(nfl.season_type==="pre")limit=0;
         else if(typeof nfl.week==="number")limit=nfl.week-1;
       }else if(Number(nfl.season)<2026)limit=0;
       if(limit!=null)finalLimit=limit;
     }
   }catch(_){}
 }
 const computed=computeLimit();
 if(computed!=null)finalLimit=computed;
 leagueState="loaded";
 render();
}
function syncTies(){
 if(!BONUS_RESULTS||!ALL_PLAYERS||!Array.isArray(RIVALRY_HISTORY))return false;
 let changed=false;
 BONUS_GAMES.forEach(g=>{
   const result=BONUS_RESULTS[g.week];
   if(!result)return;
   const rows=bonusRankings(g.week,bonusWeekData(g.week));
   const tied=rows.filter(r=>r.rank===1).map(r=>r.id);
   if(tied.length>1&&tied.includes(result.rosterId)){
     const ids=[result.rosterId,...tied.filter(id=>id!==result.rosterId)];
     if(JSON.stringify(result.rosterIds||[])!==JSON.stringify(ids)){result.rosterIds=ids;changed=true;}
   }else if(result.rosterIds){delete result.rosterIds;changed=true;}
 });
 return changed;
}
window.NutBonus={
 update:function(){
   try{
     if(BONUS_RESULTS&&!refreshed)refreshed=window.nutBonusLoadedAt||new Date();
     const changed=syncTies();
     render();
     return changed;
   }catch(err){
     console.error("Weekly Bonus Games could not render",err);
     return false;
   }
 }
};
render();
loadLeague();
})();
