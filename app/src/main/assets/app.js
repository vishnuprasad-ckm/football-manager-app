(function(){
"use strict";
/* ---------- storage ---------- */
var KEY = 'kickoff-manager-v1';
var COLORS = ['#e63946','#1d4ed8','#f59e0b','#10b981','#8b5cf6','#ec4899','#0ea5e9','#f97316','#14b8a6','#64748b','#a3e635','#7c2d12','#facc15','#4338ca','#be123c','#059669'];
var POSITIONS = ['Goalkeeper','Defender','Midfielder','Forward','Coach / Staff'];
var ROLES = ['Player','Captain','Vice-captain','Coach','Manager'];

function blankState(){
  return {
    version:1,
    league:{name:'My Football League', season:String(new Date().getFullYear()), format:'single',
      startDate:todayISO(), daysBetween:7, times:['10:00','12:00'], venues:['Main Ground'],
      ptsWin:3, ptsDraw:1, shuffle:true},
    teams:[], members:[], fixtures:[], byes:[]
  };
}
var S;
// On Android, data goes to an encrypted file (AES-256-GCM, key in the Android Keystore).
// In a browser preview it falls back to this browser's own storage.
var NATIVE = !!(window.AndroidBridge && typeof AndroidBridge.loadData === 'function');
var MAX_BACKUP_CHARS = 10*1024*1024;

/* ---------- strict validation of everything stored or imported ---------- */
var ID_RE=/^[A-Za-z0-9]{1,40}$/, DATE_RE=/^\d{4}-\d{2}-\d{2}$/, COLOR_RE=/^#[0-9a-fA-F]{6}$/;
function cleanStr(v,max){
  if(typeof v==='number' && isFinite(v)) v=String(v);
  if(typeof v!=='string') return '';
  return v.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g,' ').trim().slice(0,max);
}
function cleanInt(v,min,max,def){ var n=parseInt(v,10); return isFinite(n) ? Math.min(max,Math.max(min,n)) : def; }
function cleanPhone(v){ return cleanStr(v,24).replace(/[^0-9+()\- ]/g,'').slice(0,20); }
function cleanNum(v){ return cleanStr(v,3).replace(/[^0-9]/g,''); }
function cleanDate(v){ return (typeof v==='string' && DATE_RE.test(v) && !isNaN(new Date(v+'T00:00:00Z'))) ? v : ''; }
function sanitizeState(d){
  if(!d || typeof d!=='object' || !Array.isArray(d.teams)) throw new Error('not a KickOff data set');
  var out=blankState(), L=(d.league && typeof d.league==='object') ? d.league : {}, B=out.league;
  out.league={
    name: cleanStr(L.name,50)||B.name, season: cleanStr(L.season,20), format: L.format==='double'?'double':'single',
    startDate: cleanDate(L.startDate)||B.startDate, daysBetween: cleanInt(L.daysBetween,1,60,7),
    times: (Array.isArray(L.times)?L.times:[]).map(function(x){return cleanStr(x,10);}).filter(Boolean).slice(0,12),
    venues: (Array.isArray(L.venues)?L.venues:[]).map(function(x){return cleanStr(x,40);}).filter(Boolean).slice(0,12),
    ptsWin: cleanInt(L.ptsWin,0,10,3), ptsDraw: cleanInt(L.ptsDraw,0,10,1), shuffle: L.shuffle!==false
  };
  var seen={}, teamIds={}, memberIds={};
  function fresh(id){ if(typeof id!=='string' || !ID_RE.test(id) || seen[id]) return false; seen[id]=1; return true; }
  out.teams=d.teams.slice(0,300).filter(function(t){ return t && typeof t==='object' && fresh(t.id); }).map(function(t){
    teamIds[t.id]=1;
    return {id:t.id, name:cleanStr(t.name,40)||'Team', short:cleanStr(t.short,4).toUpperCase(), color:COLOR_RE.test(t.color)?t.color:'#64748b'};
  });
  out.members=(Array.isArray(d.members)?d.members:[]).slice(0,10000).filter(function(m){ return m && typeof m==='object' && teamIds[m.teamId] && fresh(m.id); }).map(function(m){
    memberIds[m.id]=m.teamId;
    return {id:m.id, teamId:m.teamId, name:cleanStr(m.name,50)||'Member', number:cleanNum(m.number),
      position: POSITIONS.indexOf(m.position)>=0?m.position:'Midfielder', role: ROLES.indexOf(m.role)>=0?m.role:'Player', phone:cleanPhone(m.phone)};
  });
  out.fixtures=(Array.isArray(d.fixtures)?d.fixtures:[]).slice(0,20000).filter(function(f){
    return f && typeof f==='object' && teamIds[f.homeId] && teamIds[f.awayId] && f.homeId!==f.awayId && fresh(f.id);
  }).map(function(f){
    var status=['scheduled','played','postponed'].indexOf(f.status)>=0?f.status:'scheduled', goals={};
    if(status==='played' && f.goals && typeof f.goals==='object'){
      Object.keys(f.goals).slice(0,200).forEach(function(mid){
        var g=cleanInt(f.goals[mid],0,99,0);
        if(g>0 && memberIds[mid] && (memberIds[mid]===f.homeId || memberIds[mid]===f.awayId)) goals[mid]=g;
      });
    }
    var played = status==='played';
    return {id:f.id, round:cleanInt(f.round,1,999,1), date:cleanDate(f.date), time:cleanStr(f.time,10), venue:cleanStr(f.venue,40),
      homeId:f.homeId, awayId:f.awayId, status:status,
      homeGoals: played?cleanInt(f.homeGoals,0,99,0):null, awayGoals: played?cleanInt(f.awayGoals,0,99,0):null,
      goals:goals, note:cleanStr(f.note,120)};
  });
  out.byes=(Array.isArray(d.byes)?d.byes:[]).slice(0,20000).filter(function(b){ return b && teamIds[b.teamId]; })
    .map(function(b){ return {round:cleanInt(b.round,1,999,1), teamId:b.teamId}; });
  return out;
}

function load(){
  var raw='';
  try{ raw = NATIVE ? AndroidBridge.loadData() : localStorage.getItem(KEY); }catch(e){ raw=''; }
  try{ S = raw ? sanitizeState(JSON.parse(raw)) : blankState(); }catch(e){ S = blankState(); }
}
function save(){
  var json=JSON.stringify(S), ok=true;
  try{ ok = NATIVE ? AndroidBridge.saveData(json) : (localStorage.setItem(KEY,json), true); }catch(e){ ok=false; }
  if(!ok) toast('Could not save on this device');
}

/* ---------- helpers ---------- */
function $(s){ return document.querySelector(s); }
function uid(){ return Date.now().toString(36)+Math.random().toString(36).slice(2,7); }
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
function todayISO(){ var d=new Date(); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10); }
function addDays(iso,n){ var d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
function fmtDate(iso,long){ if(!iso) return 'Date TBD'; var d=new Date(iso+'T00:00:00Z'); if(isNaN(d)) return iso;
  return d.toLocaleDateString(undefined, long?{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}:{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'}); }
function team(id){ for(var i=0;i<S.teams.length;i++) if(S.teams[i].id===id) return S.teams[i]; return null; }
function member(id){ for(var i=0;i<S.members.length;i++) if(S.members[i].id===id) return S.members[i]; return null; }
function fixture(id){ for(var i=0;i<S.fixtures.length;i++) if(S.fixtures[i].id===id) return S.fixtures[i]; return null; }
function tname(id){ var t=team(id); return t?t.name:'(deleted team)'; }
function initials(name){ var p=String(name||'?').trim().split(/\s+/); return ((p[0]||'?')[0]+(p[1]?p[1][0]:(p[0][1]||''))).toUpperCase(); }
function short(t){ return t ? (t.short || initials(t.name)) : '?'; }
function avatar(t,size){ var c=t?t.color:'#555'; return '<div class="avatar" style="background:'+esc(c)+(size?';width:'+size+'px;height:'+size+'px;font-size:'+Math.round(size/3.2)+'px':'')+'">'+esc(short(t))+'</div>'; }
function dot(t){ return '<i class="dot" style="background:'+esc(t?t.color:'#555')+'"></i>'; }
function teamMembers(id){ return S.members.filter(function(m){return m.teamId===id;}).sort(function(a,b){ return (Number(a.number)||999)-(Number(b.number)||999) || a.name.localeCompare(b.name); }); }
function isPlayed(f){ return f.status==='played' && f.homeGoals!=null && f.awayGoals!=null; }
function sortFix(a,b){ return (a.date||'9999').localeCompare(b.date||'9999') || (a.time||'').localeCompare(b.time||'') || a.round-b.round; }
function splitList(s){ return String(s||'').split(',').map(function(x){return x.trim();}).filter(Boolean); }

var toastTimer;
function toast(msg){ var old=$('.toast'); if(old) old.remove(); var d=document.createElement('div'); d.className='toast'; d.textContent=msg; document.body.appendChild(d); clearTimeout(toastTimer); toastTimer=setTimeout(function(){d.remove();},2200); }

/* ---------- schedule generator (circle method) ---------- */
function shuffleArr(a){ a=a.slice(); for(var i=a.length-1;i>0;i--){ var j=Math.floor(Math.random()*(i+1)); var t=a[i]; a[i]=a[j]; a[j]=t; } return a; }
function roundRobin(ids){
  var arr = ids.slice(); if(arr.length%2===1) arr.push(null);
  var n = arr.length, rounds = [];
  for(var r=0;r<n-1;r++){
    var games=[], bye=[];
    for(var i=0;i<n/2;i++){
      var a=arr[i], b=arr[n-1-i];
      if(a===null||b===null){ bye.push(a===null?b:a); continue; }
      var swap = (i===0) ? (r%2===1) : (i%2===1);
      games.push(swap?[b,a]:[a,b]);
    }
    rounds.push({games:games, bye:bye});
    arr.splice(1,0,arr.pop()); // rotate, first stays fixed
  }
  return rounds;
}
function generateSchedule(){
  var L=S.league;
  var ids = S.teams.map(function(t){return t.id;});
  if(ids.length<2){ toast('Add at least 2 teams first'); return false; }
  if(L.shuffle) ids = shuffleArr(ids);
  var rounds = roundRobin(ids);
  if(L.format==='double'){
    var second = rounds.map(function(r){ return {games:r.games.map(function(g){return [g[1],g[0]];}), bye:r.bye.slice()}; });
    rounds = rounds.concat(second);
  }
  var times = L.times.length?L.times:['TBD'], venues = L.venues.length?L.venues:['TBD'];
  var slotsPerDay = times.length*venues.length;
  var gap = Math.max(1, Number(L.daysBetween)||7);
  var fixtures=[], byes=[];
  rounds.forEach(function(r,ri){
    var roundDate = L.startDate ? addDays(L.startDate, ri*gap) : '';
    r.games.forEach(function(g,k){
      var dayOff = Math.floor(k/slotsPerDay), slot=k%slotsPerDay;
      fixtures.push({id:uid(), round:ri+1, date: roundDate?addDays(roundDate,dayOff):'',
        time: times[Math.floor(slot/venues.length)], venue: venues[slot%venues.length],
        homeId:g[0], awayId:g[1], homeGoals:null, awayGoals:null, status:'scheduled', goals:{}, note:''});
    });
    r.bye.forEach(function(t){ byes.push({round:ri+1, teamId:t}); });
  });
  S.fixtures=fixtures; S.byes=byes; save();
  return true;
}

/* ---------- standings ---------- */
function standings(){
  var rows={}, L=S.league;
  S.teams.forEach(function(t){ rows[t.id]={team:t,P:0,W:0,D:0,L:0,GF:0,GA:0,Pts:0,form:[]}; });
  S.fixtures.filter(isPlayed).sort(sortFix).forEach(function(f){
    var h=rows[f.homeId], a=rows[f.awayId]; if(!h||!a) return;
    var hg=+f.homeGoals, ag=+f.awayGoals;
    h.P++; a.P++; h.GF+=hg; h.GA+=ag; a.GF+=ag; a.GA+=hg;
    if(hg>ag){ h.W++; a.L++; h.Pts+=+L.ptsWin; h.form.push('W'); a.form.push('L'); }
    else if(hg<ag){ a.W++; h.L++; a.Pts+=+L.ptsWin; a.form.push('W'); h.form.push('L'); }
    else { h.D++; a.D++; h.Pts+=+L.ptsDraw; a.Pts+=+L.ptsDraw; h.form.push('D'); a.form.push('D'); }
  });
  return Object.keys(rows).map(function(k){ var r=rows[k]; r.GD=r.GF-r.GA; r.form=r.form.slice(-5); return r; })
    .sort(function(x,y){ return y.Pts-x.Pts || y.GD-x.GD || y.GF-x.GF || x.team.name.localeCompare(y.team.name); });
}
function topScorers(){
  var tally={};
  S.fixtures.forEach(function(f){ if(!isPlayed(f)) return; var g=f.goals||{}; Object.keys(g).forEach(function(mid){ tally[mid]=(tally[mid]||0)+(+g[mid]||0); }); });
  return Object.keys(tally).filter(function(id){return tally[id]>0 && member(id);})
    .map(function(id){ return {m:member(id), goals:tally[id]}; }).sort(function(a,b){ return b.goals-a.goals || a.m.name.localeCompare(b.m.name); });
}
function teamRecord(id){ var r=standings().filter(function(x){return x.team.id===id;})[0]; return r||{P:0,W:0,D:0,L:0,GF:0,GA:0,Pts:0,GD:0,form:[]}; }
function position(id){ var s=standings(); for(var i=0;i<s.length;i++) if(s[i].team.id===id) return i+1; return '-'; }

/* ---------- navigation ---------- */
var view='home', param=null, navStack=[], fixRound='all', fixTeam='all', memberQuery='';
function go(v,p,push){ if(push) navStack.push({v:view,p:param}); else navStack=[]; view=v; param=p; closeAllSheets(); render(); window.scrollTo(0,0); }
function goBack(){ if(navStack.length){ var s=navStack.pop(); view=s.v; param=s.p; render(); window.scrollTo(0,0); return true; } if(view!=='home'){ go('home'); return true; } return false; }
window.appBack = function(){ if(sheets.length){ closeSheet(); return true; } return goBack(); };

/* ---------- match card ---------- */
function matchCard(f,showRound){
  var h=team(f.homeId), a=team(f.awayId), played=isPlayed(f);
  var badge = f.status==='postponed' ? '<span class="badge live">Postponed</span>' : (played?'<span class="badge ok">FT</span>':'');
  return '<div class="match '+(played?'played':'')+' '+(f.status==='postponed'?'postponed':'')+'" data-act="openFixture" data-id="'+f.id+'">'+
    '<div class="meta">'+(showRound?'<span>R'+f.round+'</span>·':'')+'<span>'+esc(fmtDate(f.date))+'</span>'+(f.time?'·<span>'+esc(f.time)+'</span>':'')+
    (f.venue?'·<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(f.venue)+'</span>':'')+'<span class="grow"></span>'+badge+'</div>'+
    '<div class="teams"><div class="t">'+dot(h)+'<span>'+esc(h?h.name:'?')+'</span></div>'+
    '<div class="score '+(played?'':'vs')+'">'+(played? f.homeGoals+' – '+f.awayGoals : 'vs')+'</div>'+
    '<div class="t away"><span>'+esc(a?a.name:'?')+'</span>'+dot(a)+'</div></div></div>';
}
function emptyBox(icon,text,btn){ return '<div class="empty"><div class="big">'+icon+'</div><div>'+text+'</div>'+(btn?'<div style="margin-top:14px">'+btn+'</div>':'')+'</div>'; }

/* ---------- views ---------- */
var views = {};
views.home = function(){
  var L=S.league, total=S.fixtures.length, played=S.fixtures.filter(isPlayed).length;
  var h='<div class="card hero"><div class="row between"><div class="grow"><div class="name">'+esc(L.name)+'</div><div class="muted small">Season '+esc(L.season)+' · '+(L.format==='double'?'Home & away':'Single round-robin')+'</div></div>'+
    '<button class="btn sm ghost" data-act="editLeague">Edit</button></div>'+
    '<div class="stats"><div class="stat"><b>'+S.teams.length+'</b><span class="muted small">Teams</span></div><div class="stat"><b>'+S.members.length+'</b><span class="muted small">Members</span></div><div class="stat"><b>'+played+'/'+total+'</b><span class="muted small">Played</span></div></div>'+
    '<div class="progress"><i style="width:'+(total?Math.round(played/total*100):0)+'%"></i></div></div>';
  var steps=[
    {done:S.league.name!=='My Football League', label:'Name your league & set match days', act:'editLeague'},
    {done:S.teams.length>=2, label:'Add at least 2 teams', act:'addTeam'},
    {done:S.members.length>0, label:'Add members to the teams', act:'addMember'},
    {done:S.fixtures.length>0, label:'Generate the match schedule', act:'generate'}
  ];
  if(steps.some(function(s){return !s.done;})){
    h+='<h2>Get started</h2><div class="list steps">'+steps.map(function(s,i){ return '<div class="item" data-act="'+s.act+'"><div class="check '+(s.done?'done':'')+'">'+(s.done?'✓':i+1)+'</div><div class="grow">'+s.label+'</div><span class="muted">›</span></div>'; }).join('')+'</div>';
    if(!S.teams.length) h+='<button class="btn block ghost" data-act="demo">Load a demo league to explore</button>';
  }
  var upcoming = S.fixtures.filter(function(f){return !isPlayed(f);}).sort(sortFix);
  if(upcoming.length){
    var nextDate = upcoming[0].date;
    var nextDay = upcoming.filter(function(f){return f.date===nextDate;});
    h+='<h2>Next matchday · '+esc(fmtDate(nextDate,true))+'</h2>'+nextDay.slice(0,6).map(function(f){return matchCard(f,true);}).join('');
    if(nextDay.length>6) h+='<button class="btn block ghost" data-act="tab" data-tab="fixtures">See all '+nextDay.length+' matches</button>';
  }
  var recent = S.fixtures.filter(isPlayed).sort(sortFix).reverse().slice(0,4);
  if(recent.length) h+='<h2>Latest results</h2>'+recent.map(function(f){return matchCard(f,true);}).join('');
  var st=standings();
  if(st.length && st[0].P>0){
    h+='<h2>Top of the table</h2><div class="card" data-act="tab" data-tab="table" style="cursor:pointer">'+st.slice(0,3).map(function(r,i){
      return '<div class="row" style="padding:6px 0"><b style="width:18px">'+(i+1)+'</b>'+dot(r.team)+'<span class="grow">'+esc(r.team.name)+'</span><span class="muted small">'+r.P+' pl</span><b style="color:var(--accent);width:34px;text-align:right">'+r.Pts+'</b></div>'; }).join('')+'</div>';
  }
  return h;
};
views.teams = function(){
  if(!S.teams.length) return emptyBox('🛡️','No teams yet. Add the teams taking part in your league.','<button class="btn primary" data-act="addTeam">Add team</button>');
  var h='<div class="muted small" style="margin:0 2px 10px">'+S.teams.length+' teams · tap a team to manage its members and see its schedule</div><div class="list">';
  S.teams.slice().sort(function(a,b){return a.name.localeCompare(b.name);}).forEach(function(t){
    var mc=teamMembers(t.id).length, r=teamRecord(t.id);
    h+='<div class="item" data-act="openTeam" data-id="'+t.id+'">'+avatar(t)+'<div class="grow"><b>'+esc(t.name)+'</b><div class="muted small">'+mc+' member'+(mc===1?'':'s')+(r.P?' · '+r.W+'W '+r.D+'D '+r.L+'L':'')+'</div></div><span class="muted">›</span></div>';
  });
  return h+'</div>';
};
views.team = function(){
  var t=team(param); if(!t){ return emptyBox('❓','Team not found'); }
  var r=teamRecord(t.id), mem=teamMembers(t.id);
  var fx=S.fixtures.filter(function(f){return f.homeId===t.id||f.awayId===t.id;}).sort(sortFix);
  var up=fx.filter(function(f){return !isPlayed(f);}), done=fx.filter(isPlayed);
  var h='<div class="card hero"><div class="row">'+avatar(t,52)+'<div class="grow"><div class="name">'+esc(t.name)+'</div><div class="muted small">'+(S.fixtures.length?'Position '+position(t.id)+' · '+r.Pts+' pts':'No schedule yet')+'</div></div><button class="btn sm ghost" data-act="editTeam" data-id="'+t.id+'">Edit</button></div>'+
    '<div class="rec" style="margin-top:12px"><span><b>'+r.P+'</b><i class="muted small">Played</i></span><span><b>'+r.W+'</b><i class="muted small">Won</i></span><span><b>'+r.D+'</b><i class="muted small">Drawn</i></span><span><b>'+r.L+'</b><i class="muted small">Lost</i></span><span><b>'+(r.GD>0?'+':'')+r.GD+'</b><i class="muted small">GD</i></span></div></div>';
  h+='<div class="row between"><h2>Members ('+mem.length+')</h2><button class="btn sm" data-act="addMember" data-team="'+t.id+'">+ Add</button></div>';
  h+= mem.length ? '<div class="list">'+mem.map(memberRow).join('')+'</div>' : '<div class="card muted small">No members yet. Add players, captain and coach.</div>';
  h+='<div class="row between"><h2>Schedule ('+up.length+' upcoming)</h2>'+(fx.length?'<button class="btn sm" data-act="shareTeam" data-id="'+t.id+'">Share</button>':'')+'</div>';
  h+= up.length ? up.map(function(f){return matchCard(f,true);}).join('') : '<div class="card muted small">'+(fx.length?'All matches played.':'No matches scheduled yet. Generate the schedule from the Schedule tab.')+'</div>';
  var bye=S.byes.filter(function(b){return b.teamId===t.id;});
  if(bye.length) h+='<div class="muted small" style="margin:4px 2px">Rest (bye) in round'+(bye.length>1?'s ':' ')+bye.map(function(b){return b.round;}).join(', ')+'</div>';
  if(done.length) h+='<h2>Results</h2>'+done.slice().reverse().map(function(f){return matchCard(f,true);}).join('');
  return h;
};
function memberRow(m){
  var t=team(m.teamId);
  return '<div class="item" data-act="openMember" data-id="'+m.id+'"><div class="num">'+esc(m.number||'–')+'</div><div class="grow"><b>'+esc(m.name)+'</b>'+(m.role&&m.role!=='Player'?' <span class="badge">'+esc(m.role)+'</span>':'')+
    '<div class="muted small">'+esc(m.position||'')+(view!=='team'&&t?' · '+esc(t.name):'')+'</div></div><span class="muted">›</span></div>';
}
views.member = function(){
  var m=member(param); if(!m) return emptyBox('❓','Member not found');
  var t=team(m.teamId), goals=0, apps=0;
  S.fixtures.forEach(function(f){ if(isPlayed(f)){ if(f.goals&&f.goals[m.id]) goals+=+f.goals[m.id]; if(f.homeId===m.teamId||f.awayId===m.teamId) apps++; } });
  var up=S.fixtures.filter(function(f){return !isPlayed(f)&&(f.homeId===m.teamId||f.awayId===m.teamId);}).sort(sortFix);
  var h='<div class="card hero"><div class="row"><div class="num" style="width:52px;height:52px;font-size:20px;border-radius:14px;background:'+esc(t?t.color:'#333')+'">'+esc(m.number||'–')+'</div><div class="grow"><div class="name">'+esc(m.name)+'</div><div class="muted small">'+esc(m.role||'Player')+' · '+esc(m.position||'')+'</div></div><button class="btn sm ghost" data-act="editMember" data-id="'+m.id+'">Edit</button></div></div>';
  h+='<div class="card"><div class="kv"><span class="muted">Team</span><b data-act="openTeam" data-id="'+(t?t.id:'')+'" style="cursor:pointer">'+esc(t?t.name:'No team')+' ›</b></div>'+
    (m.phone?'<div class="kv"><span class="muted">Phone</span><a class="tel" href="tel:'+esc(m.phone.replace(/[^0-9+]/g,''))+'">'+esc(m.phone)+'</a></div>':'')+
    '<div class="kv"><span class="muted">Team matches played</span><b>'+apps+'</b></div><div class="kv" style="border:0"><span class="muted">Goals</span><b>'+goals+'</b></div></div>';
  h+='<div class="row between"><h2>'+esc(m.name.split(' ')[0])+'’s schedule</h2>'+(up.length?'<button class="btn sm" data-act="shareMember" data-id="'+m.id+'">Share</button>':'')+'</div>';
  h+= up.length? up.map(function(f){return matchCard(f,true);}).join('') : '<div class="card muted small">No upcoming matches for this member’s team.</div>';
  return h;
};
views.fixtures = function(){
  if(!S.fixtures.length){
    if(S.teams.length<2) return emptyBox('📅','Add at least 2 teams, then generate the season schedule.','<button class="btn primary" data-act="addTeam">Add team</button>');
    return emptyBox('📅','Ready to build the schedule for '+S.teams.length+' teams.','<button class="btn primary" data-act="generate">Generate schedule</button>');
  }
  var rounds=[]; S.fixtures.forEach(function(f){ if(rounds.indexOf(f.round)<0) rounds.push(f.round); }); rounds.sort(function(a,b){return a-b;});
  if(fixRound!=='all' && fixRound!=='next' && rounds.indexOf(+fixRound)<0) fixRound='all';
  var h='<div class="row" style="margin-bottom:8px"><select class="in grow" id="fixTeam"><option value="all">All teams</option>'+
    S.teams.slice().sort(function(a,b){return a.name.localeCompare(b.name);}).map(function(t){return '<option value="'+t.id+'" '+(fixTeam===t.id?'selected':'')+'>'+esc(t.name)+'</option>';}).join('')+'</select>'+
    '<button class="btn" data-act="shareFixtures">Share</button></div>';
  h+='<div class="chips"><button class="chip '+(fixRound==='all'?'on':'')+'" data-act="round" data-r="all">All rounds</button>'+
    '<button class="chip '+(fixRound==='next'?'on':'')+'" data-act="round" data-r="next">Upcoming</button>'+
    rounds.map(function(r){return '<button class="chip '+(String(fixRound)===String(r)?'on':'')+'" data-act="round" data-r="'+r+'">R'+r+'</button>';}).join('')+'</div>';
  var list=S.fixtures.filter(function(f){
    if(fixTeam!=='all' && f.homeId!==fixTeam && f.awayId!==fixTeam) return false;
    if(fixRound==='next') return !isPlayed(f);
    if(fixRound!=='all' && f.round!==+fixRound) return false;
    return true;
  }).sort(function(a,b){return a.round-b.round || sortFix(a,b);});
  if(!list.length) h+=emptyBox('✅','No matches match this filter.');
  var cur=null;
  list.forEach(function(f){
    if(f.round!==cur){
      cur=f.round;
      var rf=S.fixtures.filter(function(x){return x.round===cur;}), pl=rf.filter(isPlayed).length;
      var dates=rf.map(function(x){return x.date;}).filter(Boolean).sort();
      var byes=S.byes.filter(function(b){return b.round===cur;}).map(function(b){return tname(b.teamId);});
      h+='<div class="roundhead"><b>Round '+cur+'</b><span>'+esc(dates.length?fmtDate(dates[0]):'')+' · '+pl+'/'+rf.length+' played</span></div>';
      if(byes.length && fixTeam==='all') h+='<div class="muted small" style="margin:-4px 2px 8px">Rest: '+esc(byes.join(', '))+'</div>';
    }
    h+=matchCard(f,false);
  });
  h+='<div style="margin:18px 0 6px" class="btns"><button class="btn ghost" data-act="generate">Regenerate schedule</button><button class="btn ghost" data-act="addFixture">+ Add a match</button></div>';
  return h;
};
views.table = function(){
  if(S.teams.length<2) return emptyBox('🏆','The league table appears once you have teams.');
  var st=standings();
  var h='<div class="card" style="padding:6px 8px;overflow-x:auto"><table class="tbl"><thead><tr><th>#</th><th class="tn">Team</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr></thead><tbody>';
  st.forEach(function(r,i){
    h+='<tr class="'+(i===0&&r.P?'lead':'')+'" data-act="openTeam" data-id="'+r.team.id+'" style="cursor:pointer"><td>'+(i+1)+'</td><td class="tn"><div class="row" style="gap:7px">'+dot(r.team)+'<span style="max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(r.team.name)+'</span></div></td>'+
      '<td>'+r.P+'</td><td>'+r.W+'</td><td>'+r.D+'</td><td>'+r.L+'</td><td>'+(r.GD>0?'+':'')+r.GD+'</td><td class="pts">'+r.Pts+'</td></tr>';
  });
  h+='</tbody></table></div><h2>Form (last 5)</h2><div class="card">';
  st.forEach(function(r){ h+='<div class="row" style="padding:5px 0">'+dot(r.team)+'<span class="grow small">'+esc(r.team.name)+'</span><div class="form">'+(r.form.length?r.form.map(function(x){return '<i class="'+x+'">'+x+'</i>';}).join(''):'<span class="muted small">–</span>')+'</div></div>'; });
  h+='</div><div class="muted small" style="margin:8px 2px">Win '+S.league.ptsWin+' pts · Draw '+S.league.ptsDraw+' pt · Ranked by points, goal difference, goals scored. <a class="tel" href="#" data-act="shareTable">Share table</a></div>';
  return h;
};
views.more = function(){
  var ts=topScorers();
  var h='<h2 style="margin-top:4px">Top scorers</h2>';
  h+= ts.length ? '<div class="card">'+ts.slice(0,10).map(function(x,i){ var t=team(x.m.teamId); return '<div class="row" style="padding:6px 0" data-act="openMember" data-id="'+x.m.id+'"><b style="width:18px">'+(i+1)+'</b>'+dot(t)+'<span class="grow">'+esc(x.m.name)+' <span class="muted small">'+esc(t?t.name:'')+'</span></span><b style="color:var(--accent)">'+x.goals+'</b></div>'; }).join('')+'</div>'
    : '<div class="card muted small">Goal scorers appear here once you record them in match results.</div>';
  var played=S.fixtures.filter(isPlayed), goals=played.reduce(function(s,f){return s+(+f.homeGoals)+(+f.awayGoals);},0);
  h+='<div class="stats"><div class="stat"><b>'+played.length+'</b><span class="muted small">Matches played</span></div><div class="stat"><b>'+goals+'</b><span class="muted small">Goals</span></div><div class="stat"><b>'+(played.length?(goals/played.length).toFixed(1):'0')+'</b><span class="muted small">Goals / match</span></div></div>';
  h+='<h2>League & data</h2><div class="list">'+
    '<div class="item" data-act="editLeague"><span>⚙️</span><div class="grow">League settings<div class="muted small">Name, match days, times, venues, points</div></div><span class="muted">›</span></div>'+
    '<div class="item" data-act="exportData"><span>💾</span><div class="grow">Back up data<div class="muted small">Password-encrypted backup file</div></div><span class="muted">›</span></div>'+
    '<div class="item" data-act="importData"><span>📥</span><div class="grow">Restore backup<div class="muted small">Load a backup file</div></div><span class="muted">›</span></div>'+
    '<div class="item" data-act="reset"><span>🗑️</span><div class="grow">Start a new league<div class="muted small">Erase everything on this device</div></div><span class="muted">›</span></div></div>'+
    securitySection();
  h+='<div class="row between"><h2>All members ('+S.members.length+')</h2><button class="btn sm" data-act="addMember">+ Add</button></div>';
  h+='<input class="in search" id="memberSearch" placeholder="Search a member to see their schedule" value="'+esc(memberQuery)+'">';
  h+='<div class="list" id="memberList">'+memberListHTML()+'</div>';
  h+='<div class="muted small" style="text-align:center;margin:18px 0">KickOff Manager 1.1 · your data stays on this device</div>';
  return h;
};

function memberListHTML(){
  var q=memberQuery.toLowerCase();
  var ms=S.members.filter(function(m){ return !q || m.name.toLowerCase().indexOf(q)>=0 || tname(m.teamId).toLowerCase().indexOf(q)>=0; }).sort(function(a,b){return a.name.localeCompare(b.name);});
  return ms.length ? ms.slice(0,80).map(memberRow).join('') + (ms.length>80?'<div class="muted small">Showing 80 of '+ms.length+'. Refine the search.</div>':'') : '<div class="card muted small">No members found.</div>';
}
var TITLES={home:'KickOff Manager',teams:'Teams',fixtures:'Schedule',table:'League table',more:'Stats & members',team:'Team',member:'Member'};
function render(){
  $('#main').innerHTML = views[view]();
  var tabView = {team:'teams',member:navStack.length?navStack[navStack.length-1].v:'more'}[view] || view;
  if(tabView==='team') tabView='teams';
  document.querySelectorAll('nav.tabs button').forEach(function(b){ b.classList.toggle('on', b.dataset.tab===tabView); });
  $('#title').textContent = view==='team'&&team(param) ? team(param).name : view==='member'&&member(param) ? member(param).name : TITLES[view];
  $('#backBtn').classList.toggle('show', navStack.length>0);
  var fab=$('#fab'); fab.classList.toggle('hidden', !(view==='teams'||view==='team'||(view==='fixtures'&&S.fixtures.length)));
  fab.dataset.act = view==='teams' ? 'addTeam' : view==='team' ? 'addMember' : 'addFixture';
  fab.dataset.team = view==='team' ? param : '';
  var ft=$('#fixTeam'); if(ft) ft.onchange=function(){ fixTeam=this.value; render(); };
  var ms=$('#memberSearch'); if(ms) ms.oninput=function(){ memberQuery=this.value; $('#memberList').innerHTML=memberListHTML(); };
}

/* ---------- sheets ---------- */
var sheets=[];
function openSheet(html,mount){
  var bd=document.createElement('div'); bd.className='backdrop';
  bd.innerHTML='<div class="sheet"><div class="grab"></div>'+html+'</div>';
  bd.addEventListener('click',function(e){ if(e.target===bd) closeSheet(); });
  document.body.appendChild(bd); sheets.push(bd);
  if(mount) mount(bd.querySelector('.sheet'));
  return bd.querySelector('.sheet');
}
function closeSheet(){ var s=sheets.pop(); if(s) s.remove(); }
function closeAllSheets(){ while(sheets.length) closeSheet(); }
function confirmSheet(title,text,okLabel,onOk,danger){
  openSheet('<h3>'+esc(title)+'</h3><p class="muted">'+text+'</p><div class="btns"><button class="btn '+(danger?'danger':'primary')+' grow" id="cOk">'+esc(okLabel)+'</button><button class="btn grow" id="cNo">Cancel</button></div>',function(el){
    el.querySelector('#cOk').onclick=function(){ closeSheet(); onOk(); };
    el.querySelector('#cNo').onclick=closeSheet;
  });
}
function val(el,sel){ var x=el.querySelector(sel); return x? x.value.trim() : ''; }

function teamForm(t){
  var isNew=!t; t=t||{name:'',short:'',color:COLORS[S.teams.length%COLORS.length]};
  var color=t.color;
  openSheet('<h3>'+(isNew?'Add team':'Edit team')+'</h3>'+
    '<label class="f"><span>Team name</span><input class="in" id="tName" value="'+esc(t.name)+'" placeholder="e.g. Riverside FC" maxlength="40"></label>'+
    '<label class="f"><span>Short name (up to 4 letters)</span><input class="in" id="tShort" value="'+esc(t.short||'')+'" placeholder="RFC" maxlength="4"></label>'+
    '<label class="f"><span>Team colour</span></label><div class="swatches" id="sw">'+COLORS.map(function(c){return '<button class="sw '+(c===color?'on':'')+'" data-c="'+c+'" style="background:'+c+'"></button>';}).join('')+'</div>'+
    '<div class="btns" style="margin-top:18px"><button class="btn primary grow" id="tSave">'+(isNew?'Add team':'Save')+'</button>'+(isNew?'<button class="btn" id="tMore">Save & add another</button>':'<button class="btn danger" id="tDel">Delete</button>')+'</div>',
  function(el){
    var nameIn=el.querySelector('#tName'); if(isNew) setTimeout(function(){nameIn.focus();},150);
    el.querySelector('#sw').onclick=function(e){ var b=e.target.closest('.sw'); if(!b) return; color=b.dataset.c; el.querySelectorAll('.sw').forEach(function(s){s.classList.toggle('on',s===b);}); };
    function doSave(again){
      var name=val(el,'#tName'); if(!name){ toast('Enter a team name'); return; }
      if(S.teams.some(function(x){return x.name.toLowerCase()===name.toLowerCase() && x.id!==t.id;})){ toast('A team with that name already exists'); return; }
      var sh=val(el,'#tShort').toUpperCase();
      if(isNew){ S.teams.push({id:uid(),name:name,short:sh,color:color}); if(S.fixtures.length) toast('Team added. Regenerate the schedule to include it.'); else toast('Team added'); }
      else { var x=team(t.id); x.name=name; x.short=sh; x.color=color; toast('Saved'); }
      save(); closeSheet(); render(); if(again) teamForm();
    }
    el.querySelector('#tSave').onclick=function(){doSave(false);};
    var more=el.querySelector('#tMore'); if(more) more.onclick=function(){doSave(true);};
    var del=el.querySelector('#tDel'); if(del) del.onclick=function(){
      var hasFx=S.fixtures.some(function(f){return f.homeId===t.id||f.awayId===t.id;});
      confirmSheet('Delete '+t.name+'?', 'Its '+teamMembers(t.id).length+' members will be removed'+(hasFx?' and its matches will be deleted from the schedule':'')+'.', 'Delete team', function(){
        S.teams=S.teams.filter(function(x){return x.id!==t.id;});
        S.members=S.members.filter(function(m){return m.teamId!==t.id;});
        S.fixtures=S.fixtures.filter(function(f){return f.homeId!==t.id&&f.awayId!==t.id;});
        S.byes=S.byes.filter(function(b){return b.teamId!==t.id;});
        save(); closeAllSheets(); go('teams'); toast('Team deleted');
      }, true);
    };
  });
}

function memberForm(m, teamId){
  if(!S.teams.length){ toast('Add a team first'); teamForm(); return; }
  var isNew=!m; m=m||{name:'',teamId:teamId||(view==='team'?param:S.teams[0].id),number:'',position:'Midfielder',role:'Player',phone:''};
  openSheet('<h3>'+(isNew?'Add member':'Edit member')+'</h3>'+
    '<label class="f"><span>Full name</span><input class="in" id="mName" value="'+esc(m.name)+'" placeholder="e.g. Arjun Mehta" maxlength="50"></label>'+
    '<label class="f"><span>Team</span><select class="in" id="mTeam">'+S.teams.slice().sort(function(a,b){return a.name.localeCompare(b.name);}).map(function(t){return '<option value="'+t.id+'" '+(t.id===m.teamId?'selected':'')+'>'+esc(t.name)+'</option>';}).join('')+'</select></label>'+
    '<div class="grid2"><label class="f"><span>Shirt number</span><input class="in" id="mNum" inputmode="numeric" value="'+esc(m.number)+'" maxlength="3"></label>'+
    '<label class="f"><span>Role</span><select class="in" id="mRole">'+ROLES.map(function(r){return '<option '+(r===m.role?'selected':'')+'>'+r+'</option>';}).join('')+'</select></label></div>'+
    '<label class="f"><span>Position</span><select class="in" id="mPos">'+POSITIONS.map(function(p){return '<option '+(p===m.position?'selected':'')+'>'+p+'</option>';}).join('')+'</select></label>'+
    '<label class="f"><span>Phone (optional)</span><input class="in" id="mPhone" type="tel" value="'+esc(m.phone||'')+'" placeholder="+91 98765 43210"></label>'+
    '<div class="btns"><button class="btn primary grow" id="mSave">'+(isNew?'Add member':'Save')+'</button>'+(isNew?'<button class="btn" id="mMore">Save & add another</button>':'<button class="btn danger" id="mDel">Delete</button>')+'</div>',
  function(el){
    if(isNew) setTimeout(function(){el.querySelector('#mName').focus();},150);
    function doSave(again){
      var name=val(el,'#mName'); if(!name){ toast('Enter a name'); return; }
      var tid=val(el,'#mTeam'), num=cleanNum(val(el,'#mNum')), rawPhone=val(el,'#mPhone'), phone=cleanPhone(rawPhone);
      if(!team(tid)){ toast('Choose a team'); return; }
      if(rawPhone && phone.replace(/[^0-9]/g,'').length<6){ toast('Enter a valid phone number or leave it empty'); return; }
      if(num && S.members.some(function(x){return x.teamId===tid && String(x.number)===num && x.id!==m.id;})) { toast('Shirt #'+num+' is already taken in this team'); return; }
      var pos=val(el,'#mPos'), role=val(el,'#mRole');
      var data={name:cleanStr(name,50),teamId:tid,number:num,position:POSITIONS.indexOf(pos)>=0?pos:'Midfielder',role:ROLES.indexOf(role)>=0?role:'Player',phone:phone};
      if(isNew){ data.id=uid(); S.members.push(data); toast(name+' added'); }
      else Object.assign(member(m.id),data), toast('Saved');
      save(); closeSheet(); render(); if(again) memberForm(null,tid);
    }
    el.querySelector('#mSave').onclick=function(){doSave(false);};
    var more=el.querySelector('#mMore'); if(more) more.onclick=function(){doSave(true);};
    var del=el.querySelector('#mDel'); if(del) del.onclick=function(){
      confirmSheet('Remove '+m.name+'?','This removes the member and their goal records.','Remove',function(){
        S.members=S.members.filter(function(x){return x.id!==m.id;});
        S.fixtures.forEach(function(f){ if(f.goals) delete f.goals[m.id]; });
        save(); closeAllSheets(); goBack(); toast('Member removed');
      },true);
    };
  });
}

function leagueForm(thenGenerate){
  var L=S.league;
  openSheet('<h3>'+(thenGenerate?'Generate schedule':'League settings')+'</h3>'+
    '<label class="f"><span>League name</span><input class="in" id="lName" value="'+esc(L.name)+'" maxlength="50"></label>'+
    '<div class="grid2"><label class="f"><span>Season</span><input class="in" id="lSeason" value="'+esc(L.season)+'" maxlength="20"></label>'+
    '<label class="f"><span>Format</span><select class="in" id="lFormat"><option value="single" '+(L.format==='single'?'selected':'')+'>Play each team once</option><option value="double" '+(L.format==='double'?'selected':'')+'>Home & away (twice)</option></select></label></div>'+
    '<div class="grid2"><label class="f"><span>First matchday</span><input class="in" type="date" id="lStart" value="'+esc(L.startDate)+'"></label>'+
    '<label class="f"><span>Days between rounds</span><input class="in" type="number" min="1" max="60" id="lGap" value="'+esc(L.daysBetween)+'"></label></div>'+
    '<label class="f"><span>Kick-off times (comma separated)</span><input class="in" id="lTimes" value="'+esc(L.times.join(', '))+'" placeholder="10:00, 12:00, 16:00"></label>'+
    '<label class="f"><span>Grounds / venues (comma separated)</span><input class="in" id="lVenues" value="'+esc(L.venues.join(', '))+'" placeholder="Main Ground, Turf 2"></label>'+
    '<div class="grid2"><label class="f"><span>Points for a win</span><input class="in" type="number" min="0" max="10" id="lWin" value="'+esc(L.ptsWin)+'"></label>'+
    '<label class="f"><span>Points for a draw</span><input class="in" type="number" min="0" max="10" id="lDraw" value="'+esc(L.ptsDraw)+'"></label></div>'+
    '<label class="row" style="margin:2px 0 14px;gap:10px"><input type="checkbox" id="lShuffle" '+(L.shuffle?'checked':'')+' style="width:20px;height:20px;accent-color:#c6f432"><span>Randomise the draw order</span></label>'+
    '<div class="muted small" id="lPreview" style="margin-bottom:12px"></div>'+
    '<div class="btns">'+(thenGenerate?'<button class="btn primary grow" id="lGen">Generate schedule</button>':'<button class="btn primary grow" id="lSave">Save</button><button class="btn" id="lGen">Save & generate</button>')+'</div>',
  function(el){
    function read(){
      return {name:val(el,'#lName')||'My Football League', season:val(el,'#lSeason'), format:val(el,'#lFormat'), startDate:val(el,'#lStart')||todayISO(),
        daysBetween:Math.max(1,parseInt(val(el,'#lGap'),10)||7), times:splitList(val(el,'#lTimes')), venues:splitList(val(el,'#lVenues')),
        ptsWin:Math.max(0,parseInt(val(el,'#lWin'),10)||0), ptsDraw:Math.max(0,parseInt(val(el,'#lDraw'),10)||0), shuffle:el.querySelector('#lShuffle').checked};
    }
    function preview(){
      var n=S.teams.length, d=read(); if(n<2){ el.querySelector('#lPreview').textContent='Add at least 2 teams to generate a schedule.'; return; }
      var nn=n%2?n+1:n, rounds=(nn-1)*(d.format==='double'?2:1), games=n*(n-1)/2*(d.format==='double'?2:1);
      var perRound=Math.floor(n/2), slots=Math.max(1,d.times.length)*Math.max(1,d.venues.length);
      var last=addDays(d.startDate,(rounds-1)*d.daysBetween);
      el.querySelector('#lPreview').innerHTML='📋 '+n+' teams → <b>'+rounds+' rounds</b>, <b>'+games+' matches</b> ('+perRound+' per round'+(n%2?', one team rests each round':'')+'). Last round on '+esc(fmtDate(last,true))+'.'+
        (perRound>slots?' <span style="color:var(--draw)">Only '+slots+' slot'+(slots>1?'s':'')+' per day, so each round spreads over '+Math.ceil(perRound/slots)+' days.</span>':'');
    }
    el.querySelectorAll('input,select').forEach(function(i){ i.addEventListener('input',preview); i.addEventListener('change',preview); });
    preview();
    var sv=el.querySelector('#lSave'); if(sv) sv.onclick=function(){ S.league=read(); save(); closeSheet(); render(); toast('Settings saved'); };
    el.querySelector('#lGen').onclick=function(){
      if(S.teams.length<2){ toast('Add at least 2 teams first'); return; }
      var d=read();
      function run(){ S.league=d; if(generateSchedule()){ closeAllSheets(); fixRound='all'; fixTeam='all'; go('fixtures'); toast('Schedule created: '+S.fixtures.length+' matches'); } }
      var hasResults=S.fixtures.some(isPlayed);
      if(S.fixtures.length) confirmSheet('Replace current schedule?', 'The existing '+S.fixtures.length+' matches'+(hasResults?' <b>including all recorded results</b>':'')+' will be replaced.', 'Replace', run, hasResults);
      else run();
    };
  });
}

function fixtureForm(f){
  var isNew=!f;
  if(isNew){
    if(S.teams.length<2){ toast('Add at least 2 teams'); return; }
    var maxR=S.fixtures.reduce(function(m,x){return Math.max(m,x.round);},0);
    f={id:null,round:Math.max(1,maxR),date:todayISO(),time:S.league.times[0]||'',venue:S.league.venues[0]||'',homeId:S.teams[0].id,awayId:S.teams[1].id,homeGoals:null,awayGoals:null,status:'scheduled',goals:{},note:''};
  }
  var hg=f.homeGoals==null?0:+f.homeGoals, ag=f.awayGoals==null?0:+f.awayGoals, goals=Object.assign({},f.goals||{});
  var status=f.status==='played'?'played':f.status;
  var teamOpts=function(sel){ return S.teams.slice().sort(function(a,b){return a.name.localeCompare(b.name);}).map(function(t){return '<option value="'+t.id+'" '+(t.id===sel?'selected':'')+'>'+esc(t.name)+'</option>';}).join(''); };
  openSheet('<h3>'+(isNew?'Add a match':'Round '+f.round+' · Match')+'</h3>'+
    (isNew?'<div class="grid2"><label class="f"><span>Home</span><select class="in" id="fHome">'+teamOpts(f.homeId)+'</select></label><label class="f"><span>Away</span><select class="in" id="fAway">'+teamOpts(f.awayId)+'</select></label></div>'+
      '<label class="f"><span>Round</span><input class="in" type="number" min="1" id="fRound" value="'+f.round+'"></label>':'')+
    '<label class="f"><span>Status</span><select class="in" id="fStatus"><option value="scheduled">Scheduled</option><option value="played">Played (enter score)</option><option value="postponed">Postponed</option></select></label>'+
    '<div id="scoreBox"><div class="scoreedit">'+
      '<div class="side"><div class="nm" id="hName"></div><div class="stepper"><button data-s="h-">−</button><b id="hg">'+hg+'</b><button data-s="h+">+</button></div></div>'+
      '<div class="side"><div class="nm" id="aName"></div><div class="stepper"><button data-s="a-">−</button><b id="ag">'+ag+'</b><button data-s="a+">+</button></div></div></div>'+
      '<div id="scorers"></div></div>'+
    '<div class="grid2"><label class="f"><span>Date</span><input class="in" type="date" id="fDate" value="'+esc(f.date)+'"></label><label class="f"><span>Kick-off</span><input class="in" type="time" id="fTime" value="'+esc(/^\d\d:\d\d$/.test(f.time)?f.time:'')+'"></label></div>'+
    '<label class="f"><span>Venue</span><input class="in" id="fVenue" value="'+esc(f.venue)+'" list="venueList"><datalist id="venueList">'+S.league.venues.map(function(v){return '<option value="'+esc(v)+'">';}).join('')+'</datalist></label>'+
    '<label class="f"><span>Notes (referee, kit, etc.)</span><input class="in" id="fNote" value="'+esc(f.note||'')+'" maxlength="120"></label>'+
    '<div class="btns"><button class="btn primary grow" id="fSave">Save</button>'+(isNew?'':'<button class="btn" id="fShare">Share</button><button class="btn danger" id="fDel">Delete</button>')+'</div>',
  function(el){
    var stSel=el.querySelector('#fStatus'); stSel.value=status;
    function homeId(){ return isNew? val(el,'#fHome') : f.homeId; }
    function awayId(){ return isNew? val(el,'#fAway') : f.awayId; }
    function drawScorers(){
      el.querySelector('#hName').textContent=tname(homeId()); el.querySelector('#aName').textContent=tname(awayId());
      el.querySelector('#hg').textContent=hg; el.querySelector('#ag').textContent=ag;
      el.querySelector('#scoreBox').style.display = stSel.value==='played'?'':'none';
      var html='';
      [[homeId(),hg],[awayId(),ag]].forEach(function(p){
        var mem=teamMembers(p[0]).filter(function(m){return m.position!=='Coach / Staff';}); if(!mem.length || !p[1]) return;
        var tot=mem.reduce(function(s,m){return s+(goals[m.id]||0);},0);
        html+='<div class="muted small" style="margin:6px 0 2px">'+esc(tname(p[0]))+' scorers ('+tot+'/'+p[1]+')</div>'+mem.map(function(m){
          return '<div class="scorer"><span class="num" style="width:26px;height:26px;font-size:11px">'+esc(m.number||'–')+'</span><span class="grow">'+esc(m.name)+'</span><button class="mini" data-g="'+m.id+'" data-d="-1">−</button><b>'+(goals[m.id]||0)+'</b><button class="mini" data-g="'+m.id+'" data-d="1">+</button></div>'; }).join('');
      });
      el.querySelector('#scorers').innerHTML=html;
    }
    el.addEventListener('click',function(e){
      var s=e.target.closest('[data-s]');
      if(s){ var k=s.dataset.s; if(k==='h+')hg=Math.min(99,hg+1); if(k==='h-')hg=Math.max(0,hg-1); if(k==='a+')ag=Math.min(99,ag+1); if(k==='a-')ag=Math.max(0,ag-1); drawScorers(); return; }
      var g=e.target.closest('[data-g]');
      if(g){ var id=g.dataset.g; goals[id]=Math.min(99,Math.max(0,(goals[id]||0)+(+g.dataset.d))); if(!goals[id]) delete goals[id]; drawScorers(); }
    });
    stSel.onchange=drawScorers;
    if(isNew){ el.querySelector('#fHome').onchange=drawScorers; el.querySelector('#fAway').onchange=drawScorers; }
    drawScorers();
    el.querySelector('#fSave').onclick=function(){
      var h=homeId(), a=awayId(); if(h===a){ toast('Home and away must be different teams'); return; }
      var st=stSel.value;
      // keep only scorers from the two teams
      var cleanGoals={}; Object.keys(goals).forEach(function(id){ var m=member(id); if(m&&(m.teamId===h||m.teamId===a)&&goals[id]>0) cleanGoals[id]=goals[id]; });
      if(['scheduled','played','postponed'].indexOf(st)<0) st='scheduled';
      var data={date:cleanDate(val(el,'#fDate')),time:cleanStr(val(el,'#fTime'),10),venue:cleanStr(val(el,'#fVenue'),40),note:cleanStr(val(el,'#fNote'),120),status:st,
        homeGoals: st==='played'?hg:null, awayGoals: st==='played'?ag:null, goals: st==='played'?cleanGoals:{}};
      if(isNew){ data.id=uid(); data.round=Math.max(1,parseInt(val(el,'#fRound'),10)||1); data.homeId=h; data.awayId=a; S.fixtures.push(data); toast('Match added'); }
      else { Object.assign(fixture(f.id),data); toast(st==='played'?'Result saved':'Match updated'); }
      save(); closeSheet(); render();
    };
    var sh=el.querySelector('#fShare'); if(sh) sh.onclick=function(){ shareText('Match', fixtureLine(fixture(f.id),true)); };
    var del=el.querySelector('#fDel'); if(del) del.onclick=function(){
      confirmSheet('Delete this match?', esc(tname(f.homeId))+' vs '+esc(tname(f.awayId))+' will be removed from the schedule.','Delete',function(){
        S.fixtures=S.fixtures.filter(function(x){return x.id!==f.id;}); save(); closeAllSheets(); render(); toast('Match deleted'); },true);
    };
  });
}

/* ---------- sharing & backup ---------- */
function fixtureLine(f,full){
  var s = (isPlayed(f) ? tname(f.homeId)+' '+f.homeGoals+'–'+f.awayGoals+' '+tname(f.awayId) : tname(f.homeId)+' vs '+tname(f.awayId));
  var meta=[f.time,f.venue].filter(Boolean).join(' @ ');
  if(full) return '⚽ '+s+'\n📅 '+fmtDate(f.date,true)+(meta?'\n🕒 '+meta:'')+(f.status==='postponed'?'\n⚠️ Postponed':'')+(f.note?'\n📝 '+f.note:'');
  return (f.time?f.time+'  ':'')+s+(f.venue?'  ('+f.venue+')':'')+(f.status==='postponed'?' [POSTPONED]':'');
}
function scheduleText(list,title){
  var out='🏟️ '+S.league.name+' '+S.league.season+'\n'+title+'\n', cur=null;
  list.slice().sort(function(a,b){return a.round-b.round||sortFix(a,b);}).forEach(function(f){
    var key='Round '+f.round+' · '+fmtDate(f.date);
    if(key!==cur){ cur=key; out+='\n*'+key+'*\n'; }
    out+=fixtureLine(f,false)+'\n';
  });
  return out.trim();
}
function shareText(title,text){
  try{ if(window.AndroidBridge && AndroidBridge.share){ AndroidBridge.share(title,text); return; } }catch(e){}
  if(navigator.share){ navigator.share({title:title,text:text}).catch(function(){}); return; }
  copyText(text);
}
function copyText(text){
  if(navigator.clipboard && navigator.clipboard.writeText){ navigator.clipboard.writeText(text).then(function(){toast('Copied to clipboard');},function(){fallbackCopy(text);}); }
  else fallbackCopy(text);
}
function fallbackCopy(text){ openSheet('<h3>Copy this text</h3><textarea class="in" rows="12" readonly>'+esc(text)+'</textarea>',function(el){ var t=el.querySelector('textarea'); t.focus(); t.select(); }); }

/* ---------- encrypted backups (AES-256-GCM, key from password via PBKDF2-SHA256) ---------- */
var PBKDF2_ITER=310000;
function b64(bytes){ var s='', CH=0x8000; for(var i=0;i<bytes.length;i+=CH) s+=String.fromCharCode.apply(null, bytes.subarray(i,i+CH)); return btoa(s); }
function unb64(str){ var s=atob(String(str||'')), a=new Uint8Array(s.length); for(var i=0;i<s.length;i++) a[i]=s.charCodeAt(i); return a; }
function cryptoOK(){ return !!(window.crypto && crypto.subtle && crypto.getRandomValues && window.isSecureContext!==false); }
function deriveKey(pw,salt,iter){
  return crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']).then(function(base){
    return crypto.subtle.deriveKey({name:'PBKDF2',salt:salt,iterations:iter,hash:'SHA-256'}, base, {name:'AES-GCM',length:256}, false, ['encrypt','decrypt']);
  });
}
function encryptBackup(json,pw){
  var salt=crypto.getRandomValues(new Uint8Array(16)), iv=crypto.getRandomValues(new Uint8Array(12));
  return deriveKey(pw,salt,PBKDF2_ITER).then(function(k){ return crypto.subtle.encrypt({name:'AES-GCM',iv:iv},k,new TextEncoder().encode(json)); })
    .then(function(ct){ return JSON.stringify({app:'kickoff-manager',format:'encrypted-v1',kdf:'PBKDF2-SHA256',iter:PBKDF2_ITER,salt:b64(salt),iv:b64(iv),data:b64(new Uint8Array(ct))}); });
}
function decryptBackup(obj,pw){
  try{
    var iter=cleanInt(obj.iter,100000,2000000,PBKDF2_ITER), salt=unb64(obj.salt), iv=unb64(obj.iv), data=unb64(obj.data);
    if(salt.length<16 || iv.length!==12 || data.length<17) throw new Error('format');
  }catch(e){ return Promise.reject(e); }
  return deriveKey(pw,salt,iter).then(function(k){ return crypto.subtle.decrypt({name:'AES-GCM',iv:iv},k,data); })
    .then(function(pt){ return new TextDecoder().decode(pt); });
}
function exportData(){
  if(!cryptoOK()){ toast('Encryption is not available here'); return; }
  openSheet('<h3>Back up data</h3><p class="muted small">The backup is <b>encrypted with a password</b>, so it is safe to keep in Drive, email or WhatsApp. Without the password nobody, including you, can open it.</p>'+
    '<label class="f"><span>Backup password (at least 8 characters)</span><input class="in" type="password" id="bPw" autocomplete="new-password" maxlength="128"></label>'+
    '<label class="f"><span>Repeat password</span><input class="in" type="password" id="bPw2" autocomplete="new-password" maxlength="128"></label>'+
    '<div class="btns"><button class="btn primary grow" id="bGo">Create encrypted backup</button><button class="btn" id="bNo">Cancel</button></div>',
  function(el){
    el.querySelector('#bNo').onclick=closeSheet;
    el.querySelector('#bGo').onclick=function(){
      var pw=el.querySelector('#bPw').value, pw2=el.querySelector('#bPw2').value, btn=this;
      if(pw.length<8){ toast('Use at least 8 characters'); return; }
      if(pw!==pw2){ toast('The passwords do not match'); return; }
      btn.disabled=true; btn.textContent='Encrypting…';
      encryptBackup(JSON.stringify(S),pw).then(function(text){
        var name='kickoff-backup-'+todayISO()+'.json';
        closeSheet();
        if(NATIVE && AndroidBridge.saveFile){ AndroidBridge.saveFile(name,text); return; }
        openSheet('<h3>Encrypted backup ready</h3><p class="muted small">Download the file. If your browser blocks downloads, copy the encrypted text instead.</p>'+
          '<div class="btns"><button class="btn primary grow" id="dl">Download file</button><button class="btn" id="cp">Copy text</button></div>',function(e2){
          e2.querySelector('#dl').onclick=function(){ try{ var a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([text],{type:'application/json'})); a.download=name; document.body.appendChild(a); a.click(); a.remove(); }catch(x){ toast('Download not available'); } };
          e2.querySelector('#cp').onclick=function(){ copyText(text); };
        });
      },function(){ btn.disabled=false; btn.textContent='Create encrypted backup'; toast('Could not create the backup'); });
    };
  });
}
window.onBackupPicked=function(text){
  var ta=document.getElementById('iText');
  if(!ta) return;
  if(typeof text!=='string' || text.length>MAX_BACKUP_CHARS){ toast('That file is too large'); return; }
  ta.value=text; toast('File loaded. Enter its password and tap Restore.');
};
function importData(){
  openSheet('<h3>Restore backup</h3><p class="muted small">This replaces all data on this device with the backup.</p>'+
    (NATIVE ? '<button class="btn block" id="iPick" style="margin-bottom:10px">Choose backup file</button>'
            : '<input type="file" id="iFile" accept=".json,application/json,text/plain" class="in" style="margin-bottom:10px">')+
    '<textarea class="in" id="iText" rows="4" placeholder="…or paste the backup text here" spellcheck="false" autocomplete="off"></textarea>'+
    '<label class="f" style="margin-top:10px"><span>Backup password</span><input class="in" type="password" id="iPw" autocomplete="current-password" maxlength="128"></label>'+
    '<div class="btns"><button class="btn primary grow" id="iGo">Restore</button><button class="btn" id="iNo">Cancel</button></div>',
  function(el){
    var pick=el.querySelector('#iPick'); if(pick) pick.onclick=function(){ AndroidBridge.pickBackup(); };
    var file=el.querySelector('#iFile');
    if(file) file.onchange=function(){ var f=this.files&&this.files[0]; if(!f) return; if(f.size>MAX_BACKUP_CHARS){ toast('That file is too large'); return; } var r=new FileReader(); r.onload=function(){ window.onBackupPicked(String(r.result)); }; r.readAsText(f); };
    el.querySelector('#iNo').onclick=closeSheet;
    el.querySelector('#iGo').onclick=function(){
      var txt=el.querySelector('#iText').value.trim(), pw=el.querySelector('#iPw').value, btn=this;
      if(!txt){ toast('Choose a file or paste the backup'); return; }
      if(txt.length>MAX_BACKUP_CHARS){ toast('That backup is too large'); return; }
      var obj; try{ obj=JSON.parse(txt); }catch(e){ toast('That does not look like a KickOff backup'); return; }
      function finish(data){
        var clean; try{ clean=sanitizeState(data); }catch(e){ toast('That does not look like a KickOff backup'); return; }
        function apply(){ S=clean; save(); closeAllSheets(); go('home'); toast('Backup restored: '+S.teams.length+' teams, '+S.members.length+' members'); }
        if(S.teams.length) confirmSheet('Replace current data?','Your current '+S.teams.length+' teams and '+S.fixtures.length+' matches will be replaced by the backup ('+clean.teams.length+' teams, '+clean.fixtures.length+' matches).','Replace',apply,true);
        else apply();
      }
      if(obj && obj.format==='encrypted-v1'){
        if(!cryptoOK()){ toast('Encryption is not available here'); return; }
        if(!pw){ toast('Enter the backup password'); return; }
        btn.disabled=true; btn.textContent='Decrypting…';
        decryptBackup(obj,pw).then(function(plain){
          btn.disabled=false; btn.textContent='Restore';
          var data; try{ data=JSON.parse(plain); }catch(e){ toast('That backup is damaged'); return; }
          finish(data);
        },function(){ btn.disabled=false; btn.textContent='Restore'; toast('Wrong password, or the file is damaged'); });
      } else {
        finish(obj); // older, unencrypted backup: still fully validated
      }
    };
  });
}

/* ---------- privacy & security settings ---------- */
function securityInfo(){
  return NATIVE ? (function(){ try{ return JSON.parse(AndroidBridge.getSecurity()); }catch(e){ return null; } })() : null;
}
function securitySection(){
  var sec=securityInfo(), h='<h2>Privacy & security</h2><div class="list">';
  if(sec){
    h+='<label class="item"><span>🔒</span><div class="grow">App lock<div class="muted small">'+(sec.deviceSecure?'Ask for your phone’s fingerprint, face or PIN when opening the app':'Set a screen lock on your phone first to use this')+'</div></div>'+
       '<input type="checkbox" id="secLock" '+(sec.appLock?'checked':'')+' '+(sec.deviceSecure?'':'disabled')+' style="width:22px;height:22px;accent-color:#c6f432"></label>'+
       '<label class="item"><span>🙈</span><div class="grow">Screen privacy<div class="muted small">Block screenshots and hide the app’s content in recent apps</div></div>'+
       '<input type="checkbox" id="secScreen" '+(sec.screenProtect?'checked':'')+' style="width:22px;height:22px;accent-color:#c6f432"></label>';
  }
  h+='<div class="item" data-act="privacyInfo"><span>🛡️</span><div class="grow">How your data is protected<div class="muted small">Stored only on this phone, encrypted, never sent anywhere</div></div><span class="muted">›</span></div></div>';
  return h;
}
function privacyInfo(){
  var items = NATIVE ? [
    ['Stays on your phone','The app has no internet permission, so it cannot send your data anywhere. There are no accounts, ads, analytics or trackers.'],
    ['Encrypted storage','League data is encrypted with AES-256 using a key locked inside your phone’s secure keystore. Other apps cannot read it.'],
    ['No automatic cloud copies','Android backup and phone-to-phone transfer are switched off for this app, so data is never copied out without you.'],
    ['Encrypted backups','Backup files you create are encrypted with your password.'],
    ['Private keyboard','The keyboard is asked not to learn the names and numbers you type.'],
    ['Only what you share leaves','Schedules leave the app only when you tap Share. Phone numbers are never included in shared text.']
  ] : [
    ['Preview mode','This web preview keeps data only in this browser. Install the Android app for encrypted storage, app lock and screen privacy.'],
    ['Encrypted backups','Backup files are encrypted with your password.'],
    ['Only what you share leaves','Phone numbers are never included in shared schedules.']
  ];
  openSheet('<h3>How your data is protected</h3>'+items.map(function(x){ return '<div class="kv" style="display:block"><b>'+esc(x[0])+'</b><div class="muted small">'+esc(x[1])+'</div></div>'; }).join('')+
    '<button class="btn block" style="margin-top:14px" id="pOk">Close</button>',function(el){ el.querySelector('#pOk').onclick=closeSheet; });
}
document.addEventListener('change',function(e){
  if(!NATIVE) return;
  if(e.target.id==='secLock'){
    var r=''; try{ r=AndroidBridge.setAppLock(e.target.checked); }catch(x){}
    if(r==='no_device_lock'){ e.target.checked=false; toast('Set a screen lock (PIN, pattern or fingerprint) on your phone first'); }
    else toast(e.target.checked?'App lock on. You’ll unlock with your phone’s screen lock.':'App lock off');
  }
  if(e.target.id==='secScreen'){
    try{ AndroidBridge.setScreenProtection(e.target.checked); }catch(x){}
    toast(e.target.checked?'Screenshots blocked':'Screenshots allowed');
  }
});

function loadDemo(){
  S=blankState();
  S.league.name='Sunday Super League'; S.league.startDate=addDays(todayISO(),-14); S.league.venues=['City Turf','Park Ground']; S.league.times=['08:00','10:00'];
  var teams=[['Riverside FC','#1d4ed8'],['Northside United','#e63946'],['Lakeview Rovers','#10b981'],['Hilltop Athletic','#f59e0b'],['Old Town Wanderers','#8b5cf6'],['Harbour City','#0ea5e9']];
  var first=['Arjun','Rahul','Vikram','Kiran','Sameer','Aditya','Rohan','Nikhil','Farhan','Joel','Manoj','Dev'], last=['Sharma','Nair','Khan','Das','Reddy','Iyer','Singh','Menon','Patel','Fernandes','Rao','Bose'];
  var pos=['Goalkeeper','Defender','Defender','Defender','Midfielder','Midfielder','Midfielder','Forward','Forward'];
  teams.forEach(function(t,ti){
    var id=uid(); S.teams.push({id:id,name:t[0],short:'',color:t[1]});
    pos.forEach(function(p,i){ S.members.push({id:uid(),teamId:id,name:first[(ti*3+i)%12]+' '+last[(ti*5+i*7)%12],number:String(i===0?1:i+2),position:p,role:i===4?'Captain':'Player',phone:''}); });
    S.members.push({id:uid(),teamId:id,name:'Coach '+last[(ti*2+3)%12],number:'',position:'Coach / Staff',role:'Coach',phone:''});
  });
  generateSchedule();
  var today=todayISO();
  S.fixtures.forEach(function(f){
    if(f.date<today){
      f.status='played'; f.homeGoals=Math.floor(Math.random()*4); f.awayGoals=Math.floor(Math.random()*3); f.goals={};
      [[f.homeId,f.homeGoals],[f.awayId,f.awayGoals]].forEach(function(p){
        var att=teamMembers(p[0]).filter(function(m){return m.position==='Forward'||m.position==='Midfielder';});
        for(var g=0;g<p[1];g++){ var m=att[Math.floor(Math.random()*att.length)]; f.goals[m.id]=(f.goals[m.id]||0)+1; }
      });
    }
  });
  save(); go('home'); toast('Demo league loaded');
}

/* ---------- actions ---------- */
var actions={
  tab:function(d){ go(d.tab); },
  editLeague:function(){ leagueForm(false); },
  generate:function(){ if(S.teams.length<2){ toast('Add at least 2 teams first'); teamForm(); return; } leagueForm(true); },
  addTeam:function(){ teamForm(); },
  editTeam:function(d){ teamForm(team(d.id)); },
  openTeam:function(d){ if(team(d.id)) go('team',d.id,true); },
  addMember:function(d){ memberForm(null,d.team||null); },
  editMember:function(d){ memberForm(member(d.id)); },
  openMember:function(d){ if(member(d.id)) go('member',d.id,true); },
  openFixture:function(d){ var f=fixture(d.id); if(f) fixtureForm(f); },
  addFixture:function(){ fixtureForm(null); },
  round:function(d){ fixRound=d.r; render(); },
  shareFixtures:function(){
    var list=S.fixtures.filter(function(f){ return (fixTeam==='all'||f.homeId===fixTeam||f.awayId===fixTeam) && (fixRound==='all'||(fixRound==='next'?!isPlayed(f):f.round===+fixRound)); });
    shareText('Schedule', scheduleText(list, fixTeam==='all'?'Match schedule':'Schedule for '+tname(fixTeam)));
  },
  shareTeam:function(d){ var list=S.fixtures.filter(function(f){return f.homeId===d.id||f.awayId===d.id;}); shareText('Schedule', scheduleText(list,'Schedule for '+tname(d.id))); },
  shareMember:function(d){ var m=member(d.id); var list=S.fixtures.filter(function(f){return !isPlayed(f)&&(f.homeId===m.teamId||f.awayId===m.teamId);}); shareText('Schedule', scheduleText(list,'Upcoming matches for '+m.name+' ('+tname(m.teamId)+')')); },
  shareTable:function(){ var st=standings(); shareText('Table','🏆 '+S.league.name+' – Table\n\n'+st.map(function(r,i){return (i+1)+'. '+r.team.name+' – '+r.Pts+' pts (P'+r.P+' W'+r.W+' D'+r.D+' L'+r.L+', GD '+(r.GD>0?'+':'')+r.GD+')';}).join('\n')); },
  exportData:exportData, importData:importData, privacyInfo:privacyInfo,
  demo:function(){ loadDemo(); },
  reset:function(){ confirmSheet('Start a new league?','All teams, members, matches and results on this device will be erased. Make a backup first if you want to keep them.','Erase everything',function(){ S=blankState(); save(); go('home'); toast('New league started'); },true); }
};
document.addEventListener('click',function(e){
  var tab=e.target.closest('nav.tabs button'); if(tab){ go(tab.dataset.tab); return; }
  var el=e.target.closest('[data-act]'); if(!el) return;
  var fn=actions[el.dataset.act]; if(fn){ e.preventDefault(); fn(el.dataset,el); }
});
$('#backBtn').onclick=function(){ window.appBack(); };
window.addEventListener('keydown',function(e){ if(e.key==='Escape') window.appBack(); });

load(); render();
})();
