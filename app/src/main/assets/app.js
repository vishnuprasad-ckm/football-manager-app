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
      ptsWin:3, ptsDraw:1, shuffle:true, knockout:'league', closed:false},
    teams:[], members:[], fixtures:[], byes:[]
  };
}
var S=null;
var NATIVE = !!(window.AndroidBridge && typeof AndroidBridge.getSecurity === 'function');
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
    ptsWin: cleanInt(L.ptsWin,0,10,3), ptsDraw: cleanInt(L.ptsDraw,0,10,1), shuffle: L.shuffle!==false,
    knockout: FORMATS.hasOwnProperty(L.knockout)?L.knockout:'league', closed: L.closed===true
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
    var hg=played?cleanInt(f.homeGoals,0,99,0):null, ag=played?cleanInt(f.awayGoals,0,99,0):null;
    var x={id:f.id, round:cleanInt(f.round,1,999,1), date:cleanDate(f.date), time:cleanStr(f.time,10), venue:cleanStr(f.venue,40),
      homeId:f.homeId, awayId:f.awayId, status:status,
      homeGoals: hg, awayGoals: ag,
      goals:goals, note:cleanStr(f.note,120)};
    if(isKO(x) && played && hg===ag && (f.penWinner===f.homeId || f.penWinner===f.awayId)) x.penWinner=f.penWinner;   // shoot-out
    return x;
  });
  out.byes=(Array.isArray(d.byes)?d.byes:[]).slice(0,20000).filter(function(b){ return b && teamIds[b.teamId]; })
    .map(function(b){ return {round:cleanInt(b.round,1,999,1), teamId:b.teamId}; });
  return out;
}

/* =====================================================================
   Cloud: Firebase login + live league data; the account Worker does admin-only actions.
   ===================================================================== */
var CFG=null, Cloud=null;
var session={state:'loading', user:null, profile:null, leagues:null, leagueId:null, doc:null, contacts:{}, error:''};
var synced=null;          // last league state seen from / written to the cloud (saves send only the difference)
var unsubMessages=null, chatMsgs=[], chatDraft='', chatMentions=[], chatScrollNext=false;
var pickTeamsFor=null;    // a tournament that was just created: offer the teams and players of earlier ones
var unsubLeague=null, unsubContacts=null, unsubProfile=null, pendingRender=false, pendingImport=null;
var USERNAME_RE=/^[a-z0-9][a-z0-9._]{2,19}$/;
var LAST_LEAGUE_KEY='kickoff-last-league';

function appVersion(){ try{ if(NATIVE && AndroidBridge.getAppVersion){ var v=String(AndroidBridge.getAppVersion()||''); if(/^[0-9][0-9A-Za-z.\- ]{0,30}$/.test(v)) return v; } }catch(e){} return '2.2'; }
function isSuper(){ return !!(session.profile && session.profile.role==='superadmin' && !session.profile.disabled); }
function myLeagueRole(){ var m=session.doc&&session.doc.members&&session.user&&session.doc.members[session.user.uid]; return m?m.role:null; }
function canEdit(){ return isSuper() || myLeagueRole()==='admin'; }
function needEdit(){ if(canEdit()) return true; toast('Only league admins can change this'); return false; }
function roleLabel(){ return isSuper()?'Super admin':myLeagueRole()==='admin'?'League admin':'Member'; }
function accountForPlayer(pid){
  var mem=(session.doc&&session.doc.members)||{};
  for(var k in mem){ if(mem[k] && mem[k].playerId===pid) return {uid:k, username:mem[k].username, role:mem[k].role}; }
  return null;
}

/* ---------- league document <-> app state ---------- */
function mapVals(m){
  if(!m || typeof m!=='object') return [];
  return Object.keys(m).map(function(k){ var v=m[k]; return (v && typeof v==='object' && v.id===k) ? v : null; }).filter(Boolean);
}
function docToState(doc, contacts){
  var raw={
    league: Object.assign({}, (doc.settings && typeof doc.settings==='object') ? doc.settings : {}, {name:doc.name, season:doc.season}),
    teams: mapVals(doc.teams),
    members: mapVals(doc.players).map(function(p){ var c=Object.assign({},p); c.phone=(contacts && typeof contacts[p.id]==='string') ? contacts[p.id] : ''; return c; }),
    fixtures: mapVals(doc.fixtures),
    byes: Array.isArray(doc.byes) ? doc.byes : []
  };
  return sanitizeState(raw);
}
function byId(arr){ var o={}; arr.forEach(function(x){ o[x.id]=x; }); return o; }
function leagueFields(s){
  var L=s.league;
  return { name:L.name, season:L.season,
    settings:{format:L.format, startDate:L.startDate, daysBetween:L.daysBetween, times:L.times, venues:L.venues, ptsWin:L.ptsWin, ptsDraw:L.ptsDraw, shuffle:L.shuffle, knockout:L.knockout, closed:L.closed},
    teams:byId(s.teams), players:byId(s.members.map(function(m){ var c=Object.assign({},m); delete c.phone; return c; })),
    fixtures:byId(s.fixtures), byes:s.byes };
}
function contactsOf(s){ var o={}; s.members.forEach(function(m){ if(m.phone) o[m.id]=m.phone; }); return o; }
function diffLeague(a,b){
  var up={}, n=0;
  ['name','season','settings','byes'].forEach(function(k){ if(JSON.stringify(a[k])!==JSON.stringify(b[k])){ up[k]=b[k]; n++; } });
  ['teams','players','fixtures'].forEach(function(k){
    var ak=a[k]||{}, bk=b[k]||{};
    Object.keys(bk).forEach(function(id){ if(JSON.stringify(ak[id])!==JSON.stringify(bk[id])){ up[k+'.'+id]=bk[id]; n++; } });
    Object.keys(ak).forEach(function(id){ if(!(id in bk)){ up[k+'.'+id]=Cloud.DELETE; n++; } });
  });
  return n?up:null;
}
function save(opts){
  if(!session.leagueId || !synced || !S) return;
  if(!canEdit()){ toast('Only league admins can change this'); return; }
  var before=outcomeOf(synced), made=advanceKnockout(), after=outcome();
  // Announce only when this change decided the tournament (not for restored backups or demo data).
  if(!(opts && opts.quiet)){
    if(after && (!before || before.champ!==after.champ || before.runner!==after.runner)) setTimeout(announceWinner, 400);
    else if(made.length) setTimeout(function(){ toast('Added to the schedule: '+made.join(' and ')); }, 1200);
  }
  var up=diffLeague(leagueFields(synced), leagueFields(S));
  var cb=contactsOf(synced), ca=contactsOf(S), cup={}, cn=0;
  Object.keys(ca).forEach(function(id){ if(cb[id]!==ca[id]){ cup[id]=ca[id]; cn++; } });
  Object.keys(cb).forEach(function(id){ if(!(id in ca)){ cup[id]=Cloud.DELETE; cn++; } });
  synced=JSON.parse(JSON.stringify(S));
  if(up) Cloud.updateLeague(session.leagueId, up).catch(saveFailed);
  if(cn) Cloud.updateContacts(session.leagueId, cup).catch(saveFailed);
}
function saveFailed(e){
  toast(e && e.code==='permission-denied' ? 'You don’t have permission to change this league any more' : 'Could not save to the cloud. Check your connection.');
}

/* ---------- opening a league (live updates) ---------- */
function closeLeague(){
  if(unsubLeague){ try{ unsubLeague(); }catch(e){} unsubLeague=null; }
  if(unsubContacts){ try{ unsubContacts(); }catch(e){} unsubContacts=null; }
  if(unsubMessages){ try{ unsubMessages(); }catch(e){} unsubMessages=null; }
  chatMsgs=[]; chatDraft=''; chatMentions=[];
  session.leagueId=null; session.doc=null; session.contacts={}; S=null; synced=null;
}
function openLeague(id){
  closeLeague();
  session.leagueId=id; session.state='loadingLeague'; view='home'; navStack=[]; fixRound='all'; fixTeam='all'; memberQuery='';
  try{ localStorage.setItem(LAST_LEAGUE_KEY, id); }catch(e){}
  render();
  unsubLeague=Cloud.watchLeague(id, function(doc){
    if(session.leagueId!==id) return;
    if(!doc){ leagueGone(); return; }
    session.doc=doc;
    var admin=canEdit();
    if(admin && !unsubContacts) unsubContacts=Cloud.watchContacts(id, function(c){ if(session.leagueId!==id) return; session.contacts=c||{}; applyRemote(); }, function(){});
    if(!admin && unsubContacts){ unsubContacts(); unsubContacts=null; session.contacts={}; }
    applyRemote();
  }, function(){ if(session.leagueId===id) leagueGone(); });
  if(Cloud.watchMessages) unsubMessages=Cloud.watchMessages(id, function(list){
    if(session.leagueId!==id) return;
    chatMsgs=(list||[]).map(cleanMsg).filter(Boolean).sort(function(a,b){ return a.t-b.t; });
    onChatUpdate();
  }, function(){});
}
function leagueGone(){
  toast('This league isn’t available to you');
  try{ localStorage.removeItem(LAST_LEAGUE_KEY); }catch(e){}
  closeLeague(); session.leagues=null; session.state='pick'; closeAllSheets(); render();
}
function applyRemote(){
  S=docToState(session.doc, session.contacts);
  synced=JSON.parse(JSON.stringify(S));
  if(pendingImport && pendingImport.leagueId===session.leagueId && canEdit()){
    var imp=pendingImport.data; pendingImport=null;
    imp.league.name=S.league.name; imp.league.season=S.league.season;
    S=imp; save({quiet:true}); toast('Backup imported: '+S.teams.length+' teams, '+S.members.length+' players');
  }
  if(session.state!=='ready'){
    session.state='ready';
    if(Date.now()-updateCheckedAt>6*3600*1000) setTimeout(function(){ checkForUpdate(false); },1500);
    setTimeout(syncPush, 800);
    ensureLeagueAdmin();
    if(pickTeamsFor===session.leagueId) setTimeout(function(){ if(session.state==='ready' && !sheets.length) reuseSheet(); }, 50);
    pickTeamsFor=null;
    if(openChatFor===session.leagueId){ view='chat'; navStack=[]; }
    openChatFor=null;
  }
  if(view==='team' && !team(param)) { view='teams'; navStack=[]; }
  if(view==='member' && !member(param)) { view='more'; navStack=[]; }
  if(sheets.length) pendingRender=true; else render();
}

/* ---------- start-up and sign-in state ---------- */
function boot(){
  fetch('config.json',{cache:'no-store'}).then(function(r){ return r.ok ? r.json() : null; }).catch(function(){ return null; }).then(function(cfg){
    CFG=cfg;
    if(typeof window.__KICKOFF_TEST_CLOUD__==='function') Cloud=window.__KICKOFF_TEST_CLOUD__(cfg);
    else if(!configReady(cfg) || !window.FirebaseSDK){ session.state='config'; render(); return; }
    else { try{ Cloud=firebaseCloud(cfg); }catch(e){ session.state='config'; render(); return; } }
    Cloud.onAuth(onAuthChanged);
  });
}
function configReady(c){
  return !!(c && c.firebase && /^[A-Za-z0-9_-]{20,}$/.test(c.firebase.apiKey||'') && /^[a-z0-9-]{4,40}$/.test(c.firebase.projectId||'')
    && /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/?$/.test(c.apiUrl||''));
}
function onAuthChanged(user){
  if(unsubProfile){ try{ unsubProfile(); }catch(e){} unsubProfile=null; }
  closeLeague(); closeAllSheets();
  session.user=user; session.profile=null; session.leagues=null;
  if(!user){ session.state='login'; render(); return; }
  session.state='loading'; render();
  unsubProfile=Cloud.watchProfile(user.uid, function(p){
    var was=session.state, first=!session.profile;
    session.profile=p;
    if(!p){ session.state='noprofile'; render(); return; }
    if(p.disabled){ toast('This account has been disabled'); signOutNow(); return; }
    if(p.mustChangePassword){ closeLeague(); session.state='changePassword'; render(); return; }
    if(first || was==='changePassword' || was==='loading' || was==='noprofile'){ enterLeagues(); return; }
    session.leagues=null;                       // league list changed (added to / removed from a league)
    if(session.state==='pick') render();
    else if(session.state==='ready') render();
  }, function(){ session.state='noprofile'; render(); });
}
function enterLeagues(){
  if(openUpdateNext || takeOpenUpdate()){ openUpdateNext=false; setTimeout(showUpdateFromNotification, 1200); }
  var ids=session.profile.leagues||[], last=null, want=takeOpenLeague()||openChatFor;
  if(want && (ids.indexOf(want)>=0 || isSuper())){ openChatFor=want; openLeague(want); return; }
  openChatFor=null;
  try{ last=localStorage.getItem(LAST_LEAGUE_KEY); }catch(e){}
  if(last && (ids.indexOf(last)>=0 || isSuper())){ openLeague(last); return; }
  if(ids.length===1 && !isSuper()){ openLeague(ids[0]); return; }
  session.state='pick'; render();
}
function loadLeagueList(){
  var p = isSuper() ? Cloud.listAllLeagues()
    : Promise.all((session.profile.leagues||[]).map(function(id){ return Cloud.getLeague(id).catch(function(){ return null; }); }));
  return p.then(function(list){
    session.leagues=(list||[]).filter(Boolean).map(function(d){
      var m=d.members && session.user && d.members[session.user.uid];
      return {id:d.id, name:cleanStr(d.name,50)||'League', season:cleanStr(d.season,20), role:isSuper()?'Super admin':(m&&m.role==='admin'?'Admin':'Member'),
        teams:d.teams?Object.keys(d.teams).length:0, people:d.members?Object.keys(d.members).length:0};
    }).sort(function(a,b){ return a.name.localeCompare(b.name); });
    return session.leagues;
  });
}
function signOutNow(){
  var forget=forgetThisPhone();          // this phone stops getting this account's notifications
  closeLeague(); closeAllSheets();
  try{ localStorage.removeItem(LAST_LEAGUE_KEY); localStorage.removeItem(CHAT_SEEN_KEY); localStorage.removeItem(KNOWN_KEY); localStorage.removeItem(CELEBRATED_KEY); }catch(e){}
  forget.then(function(){ return Cloud && Cloud.signOut(); }).catch(function(){});
}

/* ---------- in-app updates ---------- */
var updateInfo=null, updateCheckedAt=0;
function installedVersionCode(){ try{ return (NATIVE && AndroidBridge.getAppVersionCode) ? (Number(AndroidBridge.getAppVersionCode())||0) : 0; }catch(e){ return 0; } }
function canSelfUpdate(){ return NATIVE && typeof AndroidBridge.openUpdateLink==='function'; }
function mb(n){ return (Math.max(0,Number(n)||0)/1048576).toFixed(1)+' MB'; }
function checkForUpdate(manual){
  if(!canSelfUpdate() || !Cloud){ if(manual) toast('Install updates from the APK file your admin shares'); return Promise.resolve(null); }
  updateCheckedAt=Date.now();
  return Cloud.api('app.latest',{}).then(function(r){
    var ok = r && !r.none && Number.isInteger(r.versionCode) && /^[0-9a-f]{64}$/.test(r.sha256||'') && r.versionCode > installedVersionCode();
    updateInfo = ok ? {versionCode:r.versionCode, versionName:cleanStr(r.versionName,40), size:r.size, sha256:r.sha256} : null;
    if(manual) toast(updateInfo ? 'Version '+updateInfo.versionName+' is available' : 'You have the latest version ('+appVersion()+')');
    if(session.state==='ready'){ if(sheets.length) pendingRender=true; else render(); }
    return updateInfo;
  },function(e){ if(manual) toast(apiError(e)); return null; });
}
// The "Update available" notification was tapped: show the update screen (after sign-in if needed).
var openUpdateNext=false;
function takeOpenUpdate(){ try{ return !!(NATIVE && AndroidBridge.consumeOpenUpdate && AndroidBridge.consumeOpenUpdate()); }catch(e){ return false; } }
function showUpdateFromNotification(){
  if(!session.profile || session.profile.mustChangePassword){ openUpdateNext=true; return; }
  openUpdateNext=false; closeAllSheets();
  checkForUpdate(false).then(function(u){ if(u) installUpdateSheet(); else toast('You have the latest version ('+appVersion()+')'); });
}
window.onOpenUpdate=function(){ if(takeOpenUpdate()) showUpdateFromNotification(); };
function updateBanner(){
  if(!updateInfo) return '';
  return '<div class="card row" style="border:1px solid var(--accent)"><span style="font-size:22px">⬆️</span><div class="grow"><b>Update available</b><div class="muted small">Version '+esc(updateInfo.versionName)+' · '+mb(updateInfo.size)+'</div></div><button class="btn primary sm" data-act="installUpdate">Update</button></div>';
}
function installUpdateSheet(){
  var info=updateInfo; if(!info) return;
  openSheet('<h3>Update to '+esc(info.versionName)+'</h3><p class="muted">Your browser downloads the update ('+mb(info.size)+'). Then:</p>'+
    '<div class="card"><div class="kv"><b style="width:22px">1</b><span class="grow">If the browser asks whether to keep the file, tap <b>Download anyway</b>.</span></div>'+
    '<div class="kv"><b style="width:22px">2</b><span class="grow">When it finishes, tap <b>Open</b> (or the download notification).</span></div>'+
    '<div class="kv" style="border:0"><b style="width:22px">3</b><span class="grow">Tap <b>Update</b>. KickOff restarts on the new version and you stay signed in.</span></div></div>'+
    '<p class="muted small">If Android says the app isn’t installed or the package conflicts, this phone has an older copy signed with a different key: uninstall KickOff once, install this file, and sign in.</p>'+
    '<div class="btns"><button class="btn primary grow" id="upGo">Download update</button><button class="btn" id="upNo">Later</button></div>',function(el){
    el.querySelector('#upNo').onclick=closeSheet;
    el.querySelector('#upGo').onclick=function(){
      var btn=this; busy(btn,'Getting link…');
      Cloud.api('app.downloadLink',{}).then(function(r){
        var ok=false; try{ ok=AndroidBridge.openUpdateLink(String(r && r.url || '')); }catch(e){}
        unbusy(btn);
        if(ok){ btn.textContent='Download again'; toast('Downloading in your browser…'); }
        else toast('Could not open the download. Try again.');
      },function(e){ unbusy(btn); toast(apiError(e)); });
    };
  });
}

/* ---------- full-screen states (login, password change, league list) ---------- */
function renderTopActions(){
  var t=$('#topActions');
  var signedIn = session.user && session.profile && session.state!=='changePassword';
  t.innerHTML = signedIn ? '<button class="acct" data-act="account" aria-label="Account">'+esc(initials(session.profile.displayName||session.profile.username))+'</button>' : '';
}
function screenBox(inner){ return '<div class="authbox">'+inner+'</div>'; }
function renderScreen(){
  var st=session.state, h='';
  $('#fab').classList.add('hidden');
  $('#backBtn').classList.remove('show');
  $('#title').classList.remove('switch');
  $('#title').textContent = st==='pick' ? 'Your leagues' : 'KickOff Manager';
  if(st==='loading' || st==='loadingLeague'){
    h=screenBox('<div class="spinner"></div><p class="muted">'+(st==='loading'?'Signing in…':'Opening league…')+'</p>');
  } else if(st==='config'){
    h=screenBox('<div class="logo">⚙️</div><h2 class="authh">Almost there</h2><p class="muted">This copy of the app isn’t connected to your Firebase project yet. Fill in <b>app/src/main/assets/config.json</b> and rebuild. The steps are in <b>firebase/SETUP.md</b>.</p>');
  } else if(st==='login'){
    h=screenBox('<img class="logo" src="logo.webp" alt=""><h2 class="authh">KickOff Manager</h2><p class="muted">Sign in with the username and password your league admin gave you.</p>'+
      '<form id="loginForm" novalidate><label class="f"><span>Username</span><input class="in" id="lgUser" autocapitalize="none" autocomplete="username" spellcheck="false" maxlength="20"></label>'+
      '<label class="f"><span>Password</span><input class="in" id="lgPass" type="password" autocomplete="current-password" maxlength="128"></label>'+
      '<button class="btn primary block" id="lgGo" type="submit">Sign in</button></form>'+
      '<p class="muted small" style="margin-top:16px">Forgot your password? Ask your league admin to reset it.</p>'+
      '<button class="btn ghost sm hidden" id="setupBtn" data-act="setupSuper" style="margin-top:6px">First-time setup (super admin)</button>');
    // Only shown while setup is actually possible (before the super admin exists and while SETUP_KEY is set).
    if(Cloud && Cloud.setupStatus) Cloud.setupStatus().then(function(open){ var sb=$('#setupBtn'); if(open && sb && session.state==='login') sb.classList.remove('hidden'); });
  } else if(st==='changePassword'){
    h=screenBox('<div class="logo">🔑</div><h2 class="authh">Choose your own password</h2><p class="muted">Welcome'+(session.profile?', '+esc(session.profile.displayName):'')+'! Replace the temporary password before you continue.</p>'+
      '<form id="pwForm" novalidate><label class="f"><span>New password (at least 8 characters, letters and numbers)</span><input class="in" id="pwNew" type="password" autocomplete="new-password" maxlength="128"></label>'+
      '<label class="f"><span>Repeat new password</span><input class="in" id="pwNew2" type="password" autocomplete="new-password" maxlength="128"></label>'+
      '<button class="btn primary block" type="submit" id="pwGo">Save password</button></form>'+
      '<button class="btn ghost sm" data-act="signOut" style="margin-top:14px">Sign out</button>');
  } else if(st==='noprofile'){
    h=screenBox('<div class="logo">🙈</div><h2 class="authh">Account not set up</h2><p class="muted">You’re signed in, but this account has no profile, or the database rules aren’t published yet. Ask the super admin.</p>'+
      '<div class="btns" style="justify-content:center"><button class="btn" data-act="retry">Try again</button><button class="btn ghost" data-act="signOut">Sign out</button></div>');
  } else if(st==='pick'){
    h='<div class="muted small" style="margin:0 2px 10px">Signed in as <b>'+esc(session.profile.displayName)+'</b> (@'+esc(session.profile.username)+')</div><div id="leagueList">'+(session.leagues?leagueListHTML():'<div class="empty"><div class="spinner"></div></div>')+'</div>';
    if(isSuper()) h+='<h2>Super admin</h2><div class="list">'+superItems()+'</div>';
    if(!session.leagues) loadLeagueList().then(function(){ if(session.state==='pick'){ var el=$('#leagueList'); if(el) el.innerHTML=leagueListHTML(); } }, function(){ var el=$('#leagueList'); if(el) el.innerHTML='<div class="card muted small">Could not load your leagues. Check your connection. <a class="tel" href="#" data-act="retry">Try again</a></div>'; });
  }
  $('#main').innerHTML=h;
  bindScreen();
}
function superItems(){
  return '<div class="item" data-act="newLeague"><span>➕</span><div class="grow">New tournament<div class="muted small">Choose the format, teams and players</div></div><span class="muted">›</span></div>'+
    '<div class="item" data-act="importAsLeague"><span>📥</span><div class="grow">Import a backup as a new league<div class="muted small">Bring in data from the offline app</div></div><span class="muted">›</span></div>'+
    '<div class="item" data-act="manageUsers"><span>👥</span><div class="grow">Manage users<div class="muted small">Logins, password resets, disable accounts</div></div><span class="muted">›</span></div>';
}
function leagueListHTML(){
  var L=session.leagues||[];
  if(!L.length) return '<div class="card muted small">'+(isSuper()?'No leagues yet. Create one below.':'You haven’t been added to a league yet. Ask your league admin.')+'</div>';
  return '<div class="list">'+L.map(function(l){
    return '<div class="item" data-act="pickLeague" data-id="'+esc(l.id)+'"><div class="avatar" style="background:#1e5a3c">'+esc(initials(l.name))+'</div><div class="grow"><b>'+esc(l.name)+'</b>'+(l.id===session.leagueId?' <span class="badge ok">Open</span>':'')+
      '<div class="muted small">'+(l.season?esc(l.season)+' · ':'')+l.teams+' teams · '+esc(l.role)+'</div></div><span class="muted">›</span></div>';
  }).join('')+'</div>';
}
function strongEnough(pw){ return pw.length>=8 && /[A-Za-z]/.test(pw) && /[0-9]/.test(pw); }
function authErrorText(e){
  var c=e && e.code || '';
  if(/invalid-credential|wrong-password|user-not-found|invalid-email|invalid-login/.test(c)) return 'Wrong username or password';
  if(/too-many-requests/.test(c)) return 'Too many attempts. Wait a few minutes and try again.';
  if(/user-disabled/.test(c)) return 'This account has been disabled. Contact the super admin.';
  if(/network/.test(c)) return 'No internet connection';
  if(/requires-recent-login/.test(c)) return 'Please sign out and sign in again, then change your password';
  if(/weak-password/.test(c)) return 'That password is too weak';
  return 'Something went wrong. Try again.';
}
function bindScreen(){
  var lf=$('#loginForm');
  if(lf) lf.onsubmit=function(e){
    e.preventDefault();
    var u=$('#lgUser').value.trim().toLowerCase(), p=$('#lgPass').value, b=$('#lgGo');
    if(!u || !p){ toast('Enter your username and password'); return; }
    if(!USERNAME_RE.test(u)){ toast('Wrong username or password'); return; }
    b.disabled=true; b.textContent='Signing in…';
    Cloud.signIn(u,p).catch(function(err){ b.disabled=false; b.textContent='Sign in'; toast(authErrorText(err)); });
  };
  var pf=$('#pwForm');
  if(pf) pf.onsubmit=function(e){
    e.preventDefault();
    var a=$('#pwNew').value, c=$('#pwNew2').value, b=$('#pwGo');
    if(!strongEnough(a)){ toast('Use at least 8 characters with letters and numbers'); return; }
    if(a!==c){ toast('The passwords do not match'); return; }
    if(session.profile && a.toLowerCase().indexOf(session.profile.username)>=0){ toast('Don’t include your username in the password'); return; }
    b.disabled=true; b.textContent='Saving…';
    Cloud.changePassword(null,a).then(function(){ return Cloud.markPasswordChanged(session.user.uid); }).then(function(){
      toast('Password saved'); offerAppLock();
    }).catch(function(err){ b.disabled=false; b.textContent='Save password'; toast(authErrorText(err)); });
  };
}
function offerAppLock(){
  if(!NATIVE) return;
  var sec=securityInfo(); if(!sec || sec.appLock || !sec.deviceSecure) return;
  setTimeout(function(){
    openSheet('<h3>Open the app with your fingerprint?</h3><p class="muted">Turn on App lock to open KickOff Manager with your phone’s fingerprint, face or PIN, without typing your password again.</p>'+
      '<div class="btns"><button class="btn primary grow" id="alOn">Turn on App lock</button><button class="btn" id="alNo">Not now</button></div>',function(el){
      el.querySelector('#alOn').onclick=function(){ var r=''; try{ r=AndroidBridge.setAppLock(true); }catch(x){} closeSheet(); toast(r==='ok'?'App lock on':'Set a screen lock on your phone first'); };
      el.querySelector('#alNo').onclick=closeSheet;
    });
  },400);
}

/* ---------- account, leagues, super admin ---------- */
function accountSheet(){
  var p=session.profile; if(!p) return;
  var role = isSuper()?'Super admin':(p.adminOf||[]).length?'Admin of '+p.adminOf.length+' league'+(p.adminOf.length>1?'s':''):'Member';
  openSheet('<div class="row" style="margin-bottom:12px"><div class="avatar" style="background:#1e5a3c;width:48px;height:48px">'+esc(initials(p.displayName||p.username))+'</div><div class="grow"><h3 style="margin:0">'+esc(p.displayName)+'</h3><div class="muted small">@'+esc(p.username)+' · '+esc(role)+'</div><div class="muted small">App version '+esc(appVersion())+'</div></div></div>'+
    '<div class="list">'+
      (session.state==='ready'?'<div class="item" data-act="switchLeague"><span>🏟️</span><div class="grow">Switch league<div class="muted small">'+esc(S?S.league.name:'')+'</div></div><span class="muted">›</span></div>':'')+
      '<div class="item" data-act="changePassword"><span>🔑</span><div class="grow">Change password</div><span class="muted">›</span></div>'+
      (pushOK()?'<div class="item" data-act="enableNotif"><span>🔔</span><div class="grow">Notifications<div class="muted small">'+(notifStatus()==='granted'?'On for this phone':'Off · tap to turn on')+'</div></div><span class="muted">›</span></div>':'')+
      (canSelfUpdate()?'<div class="item" data-act="checkUpdate"><span>⬆️</span><div class="grow">Check for updates<div class="muted small">'+(updateInfo?'Version '+esc(updateInfo.versionName)+' is available':'Installed: '+esc(appVersion()))+'</div></div><span class="muted">›</span></div>':'')+
      (isSuper()?superItems():'')+
    '</div>'+securitySection()+
    '<button class="btn block ghost" style="margin-top:14px" data-act="signOut">Sign out</button>');
}
function leagueSwitcher(){
  var sh=openSheet('<h3>Leagues</h3><div id="lsList"><div class="empty"><div class="spinner"></div></div></div>'+(isSuper()?'<div class="list" style="margin-top:10px">'+superItems()+'</div>':''));
  loadLeagueList().then(function(){ var el=sh.querySelector('#lsList'); if(el) el.innerHTML=leagueListHTML(); }, function(){ var el=sh.querySelector('#lsList'); if(el) el.innerHTML='<div class="card muted small">Could not load leagues.</div>'; });
}
function apiError(e){ return (e && e.message && !/^Error \d+$/.test(e.message)) ? e.message : (e && e.status ? 'Request failed ('+e.status+')' : 'Could not reach the server. Check your connection.'); }
function busy(btn,label){ btn.disabled=true; btn.dataset.label=btn.textContent; btn.textContent=label||'Please wait…'; }
function unbusy(btn){ btn.disabled=false; if(btn.dataset.label) btn.textContent=btn.dataset.label; }
function newLeagueSheet(){
  openSheet('<h3>New tournament</h3><label class="f"><span>Tournament name</span><input class="in" id="nlName" maxlength="50" placeholder="e.g. Sunday Super League"></label>'+
    '<label class="f"><span>Season</span><input class="in" id="nlSeason" maxlength="20" value="'+esc(String(new Date().getFullYear()))+'"></label>'+
    '<label class="f"><span>League matches</span><select class="in" id="nlLegs"><option value="double">Home & away (each pair plays twice)</option><option value="single">Play each team once</option></select></label>'+
    '<label class="f" style="margin-bottom:6px"><span>Tournament format (you can change it later)</span></label>'+formatOptions('league')+
    '<div class="btns" style="margin-top:14px"><button class="btn primary grow" id="nlGo">Create tournament</button><button class="btn" id="nlNo">Cancel</button></div>',function(el){
    el.querySelector('#nlNo').onclick=closeSheet;
    el.querySelector('#nlGo').onclick=function(){
      var name=val(el,'#nlName'), btn=this; if(!name){ toast('Enter a tournament name'); return; }
      var setup={format:val(el,'#nlLegs')==='single'?'single':'double', knockout:pickedFormat(el)};
      busy(btn,'Creating…');
      Cloud.api('leagues.create',{name:name, season:val(el,'#nlSeason')}).then(function(r){
        return Cloud.updateLeague(r.leagueId,{settings:setup}).then(function(){ return true; },function(){ return false; }).then(function(ok){
          closeAllSheets(); session.leagues=null; pickTeamsFor=r.leagueId; openLeague(r.leagueId);
          toast(ok ? 'Tournament created. Now choose the teams.' : 'Created, but the format wasn’t saved. Set it in League settings.');
        });
      },function(e){ unbusy(btn); toast(apiError(e)); });
    };
  });
}
function createLeagueFromBackup(clean){
  toast('Creating league…');
  Cloud.api('leagues.create',{name:clean.league.name, season:clean.league.season}).then(function(r){
    pendingImport={leagueId:r.leagueId, data:clean}; session.leagues=null; openLeague(r.leagueId);
  },function(e){ toast(apiError(e)); });
}
function deleteLeagueSheet(){
  var name=S.league.name;
  openSheet('<h3>Delete “'+esc(name)+'”?</h3><p class="muted">The league, its teams, players, matches and everyone’s access to it are removed for good. Logins themselves are kept.</p>'+
    '<label class="f"><span>Type the league name to confirm</span><input class="in" id="dlName" autocomplete="off"></label>'+
    '<div class="btns"><button class="btn danger grow" id="dlGo">Delete league</button><button class="btn" id="dlNo">Cancel</button></div>',function(el){
    el.querySelector('#dlNo').onclick=closeSheet;
    el.querySelector('#dlGo').onclick=function(){
      if(val(el,'#dlName')!==name){ toast('The name doesn’t match'); return; }
      var btn=this, id=session.leagueId; busy(btn,'Deleting…');
      Cloud.api('leagues.delete',{leagueId:id}).then(function(){
        try{ localStorage.removeItem(LAST_LEAGUE_KEY); }catch(e){}
        closeAllSheets(); closeLeague(); session.leagues=null; session.state='pick'; render(); toast('League deleted');
      },function(e){ unbusy(btn); toast(apiError(e)); });
    };
  });
}
function setupSheet(){
  openSheet('<h3>First-time setup</h3><p class="muted small">Creates the super admin account. This works only once, with the SETUP_KEY you put in the Cloudflare Worker.</p>'+
    '<label class="f"><span>Setup key</span><input class="in" id="suKey" type="password" autocomplete="off" spellcheck="false"></label>'+
    '<label class="f"><span>Your name</span><input class="in" id="suName" maxlength="50"></label>'+
    '<label class="f"><span>Username (3–20: letters, numbers, . or _)</span><input class="in" id="suUser" autocapitalize="none" spellcheck="false" maxlength="20"></label>'+
    '<label class="f"><span>Password (at least 10 characters)</span><input class="in" id="suPw" type="password" autocomplete="new-password" maxlength="128"></label>'+
    '<label class="f"><span>Repeat password</span><input class="in" id="suPw2" type="password" autocomplete="new-password" maxlength="128"></label>'+
    '<div class="btns"><button class="btn primary grow" id="suGo">Create super admin</button><button class="btn" id="suNo">Cancel</button></div>',function(el){
    el.querySelector('#suNo').onclick=closeSheet;
    el.querySelector('#suGo').onclick=function(){
      var u=val(el,'#suUser').toLowerCase(), pw=el.querySelector('#suPw').value, btn=this;
      if(!USERNAME_RE.test(u)){ toast('Usernames are 3–20 characters: letters, numbers, . or _'); return; }
      if(pw.length<10 || !/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)){ toast('Use at least 10 characters with letters and numbers'); return; }
      if(pw!==el.querySelector('#suPw2').value){ toast('The passwords do not match'); return; }
      busy(btn,'Creating…');
      Cloud.api('setup',{setupKey:el.querySelector('#suKey').value, username:u, password:pw, displayName:val(el,'#suName')},true).then(function(){
        closeSheet(); var lu=$('#lgUser'); if(lu) lu.value=u; toast('Super admin created. Sign in now, then remove SETUP_KEY from Cloudflare.');
      },function(e){ unbusy(btn); toast(apiError(e)); });
    };
  });
}
function changePasswordSheet(){
  openSheet('<h3>Change password</h3><label class="f"><span>Current password</span><input class="in" id="cpOld" type="password" autocomplete="current-password" maxlength="128"></label>'+
    '<label class="f"><span>New password (at least 8 characters, letters and numbers)</span><input class="in" id="cpNew" type="password" autocomplete="new-password" maxlength="128"></label>'+
    '<label class="f"><span>Repeat new password</span><input class="in" id="cpNew2" type="password" autocomplete="new-password" maxlength="128"></label>'+
    '<div class="btns"><button class="btn primary grow" id="cpGo">Save</button><button class="btn" id="cpNo">Cancel</button></div>',function(el){
    el.querySelector('#cpNo').onclick=closeSheet;
    el.querySelector('#cpGo').onclick=function(){
      var o=el.querySelector('#cpOld').value, a=el.querySelector('#cpNew').value, btn=this;
      if(!o){ toast('Enter your current password'); return; }
      if(!strongEnough(a)){ toast('Use at least 8 characters with letters and numbers'); return; }
      if(a!==el.querySelector('#cpNew2').value){ toast('The passwords do not match'); return; }
      busy(btn,'Saving…');
      Cloud.changePassword(o,a).then(function(){ closeAllSheets(); toast('Password changed'); },function(e){ unbusy(btn); toast(authErrorText(e)); });
    };
  });
}

/* ---------- league access: logins, admins, members ---------- */
function leaguePeople(){
  var mem=(session.doc && session.doc.members) || {};
  return Object.keys(mem).map(function(uid){ var m=mem[uid]||{}; return {uid:uid, username:cleanStr(m.username,20), name:cleanStr(m.displayName,50)||cleanStr(m.username,20), role:m.role==='admin'?'admin':'member', playerId:m.playerId||null}; })
    .sort(function(a,b){ return (a.role===b.role?0:a.role==='admin'?-1:1) || a.name.localeCompare(b.name); });
}
function accessSection(){
  var people=leaguePeople();
  var h='<div class="row between"><h2>People with access ('+people.length+')</h2></div>';
  h+= people.length ? '<div class="list">'+people.map(function(p){
      var pl=p.playerId?member(p.playerId):null;
      return '<div class="item" data-act="openPerson" data-uid="'+esc(p.uid)+'"><div class="avatar" style="background:'+(p.role==='admin'?'#7c5a12':'#1e5a3c')+'">'+esc(initials(p.name))+'</div><div class="grow"><b>'+esc(p.name)+'</b> <span class="badge'+(p.role==='admin'?' live':'')+'">'+(p.role==='admin'?'Admin':'Member')+'</span>'+
        '<div class="muted small">@'+esc(p.username)+(pl?' · plays as '+esc(pl.name):'')+'</div></div><span class="muted">›</span></div>';
    }).join('')+'</div>' : '<div class="card muted small">Nobody has access yet. Create logins for players, or add people who already have one.</div>';
  h+='<div class="btns" style="margin-top:4px"><button class="btn sm primary" data-act="reuse">Add from earlier tournaments</button><button class="btn sm" data-act="createLogin">+ Create a login</button><button class="btn sm ghost" data-act="addExisting">Add an existing user</button></div>';
  return h;
}
function suggestUsername(name){
  var p=String(name||'').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g,'').trim().split(/\s+/).filter(Boolean);
  var u=(p[0]||'player')+(p.length>1?'.'+p[p.length-1]:'');
  return u.slice(0,20).replace(/^[^a-z0-9]+/,'') || 'player';
}
function playerOptions(selected){
  var linked={}; leaguePeople().forEach(function(p){ if(p.playerId) linked[p.playerId]=1; });
  return '<option value="">Not a player in this league</option>'+S.members.slice().sort(function(a,b){return a.name.localeCompare(b.name);}).map(function(m){
    if(linked[m.id] && m.id!==selected) return '';
    return '<option value="'+esc(m.id)+'" '+(m.id===selected?'selected':'')+'>'+esc(m.name)+' ('+esc(tname(m.teamId))+')</option>';
  }).join('');
}
function createLoginSheet(opts){
  opts=opts||{};
  var pl=opts.playerId?member(opts.playerId):null;
  openSheet('<h3>Create a login</h3><p class="muted small">You’ll get a temporary password to give to the person. They must change it when they first sign in.</p>'+
    '<label class="f"><span>Full name</span><input class="in" id="clName" maxlength="50" value="'+esc(pl?pl.name:'')+'"></label>'+
    '<label class="f"><span>Username (3–20: letters, numbers, . or _)</span><input class="in" id="clUser" autocapitalize="none" spellcheck="false" maxlength="20" value="'+esc(pl?suggestUsername(pl.name):'')+'"></label>'+
    '<label class="f"><span>Player in this league</span><select class="in" id="clPlayer">'+playerOptions(pl?pl.id:'')+'</select></label>'+
    (isSuper()?'<label class="f"><span>Access</span><select class="in" id="clRole"><option value="member">Member: can view the league</option><option value="admin">Admin: can manage the league</option></select></label>':'')+
    '<div class="btns"><button class="btn primary grow" id="clGo">Create login</button><button class="btn" id="clNo">Cancel</button></div>',function(el){
    var nameIn=el.querySelector('#clName'), userIn=el.querySelector('#clUser'), touched=!!pl;
    userIn.oninput=function(){ touched=true; };
    nameIn.oninput=function(){ if(!touched) userIn.value=suggestUsername(nameIn.value); };
    el.querySelector('#clPlayer').onchange=function(){ var m=member(this.value); if(m && !nameIn.value){ nameIn.value=m.name; if(!touched) userIn.value=suggestUsername(m.name); } };
    el.querySelector('#clNo').onclick=closeSheet;
    el.querySelector('#clGo').onclick=function(){
      var name=val(el,'#clName'), u=val(el,'#clUser').toLowerCase(), btn=this;
      if(!name){ toast('Enter the person’s name'); return; }
      if(!USERNAME_RE.test(u)){ toast('Usernames are 3–20 characters: letters, numbers, . or _ (start with a letter or number)'); return; }
      var role=isSuper()?val(el,'#clRole'):'member';
      busy(btn,'Creating…');
      Cloud.api('users.create',{username:u, displayName:name, leagueId:session.leagueId, leagueRole:role, playerId:val(el,'#clPlayer')||null}).then(function(r){
        closeAllSheets(); credentialsSheet(name, r.username, r.tempPassword, true);
      },function(e){ unbusy(btn); toast(apiError(e)); });
    };
  });
}
function credentialsSheet(name, username, temp, isNew){
  var msg='Hi '+name.split(' ')[0]+', here is your KickOff Manager login'+(S?' for '+S.league.name:'')+':\nUsername: '+username+'\nTemporary password: '+temp+'\nYou’ll be asked to choose your own password when you sign in.';
  openSheet('<h3>'+(isNew?'Login created':'Password reset')+'</h3><p class="muted small">Give these to '+esc(name)+' privately. The temporary password only works until they choose their own.</p>'+
    '<div class="card"><div class="kv"><span class="muted">Username</span><b>'+esc(username)+'</b></div><div class="kv" style="border:0"><span class="muted">Temporary password</span><b style="font-family:monospace;font-size:16px">'+esc(temp)+'</b></div></div>'+
    '<div class="btns"><button class="btn primary grow" id="crShare">Send privately…</button><button class="btn" id="crCopy">Copy</button></div>'+
    '<button class="btn block ghost" style="margin-top:10px" id="crDone">Done</button>',function(el){
    el.querySelector('#crShare').onclick=function(){ shareText('Your login', msg); };
    el.querySelector('#crCopy').onclick=function(){ try{ if(NATIVE) AndroidBridge.copySecret(msg); else copyText(msg); }catch(e){ copyText(msg); } };
    el.querySelector('#crDone').onclick=closeSheet;
  });
}
function addExistingSheet(){
  var sh=openSheet('<h3>Add an existing user</h3><input class="in search" id="aeQ" placeholder="Search by name or username"><div id="aeList"><div class="empty"><div class="spinner"></div></div></div>');
  var mem=(session.doc&&session.doc.members)||{}, all=[];
  function draw(){
    var q=(sh.querySelector('#aeQ').value||'').toLowerCase();
    var rows=all.filter(function(u){ return !mem[u.uid] && !u.disabled && u.role!=='superadmin' && (!q || (u.username||'').indexOf(q)>=0 || String(u.displayName||'').toLowerCase().indexOf(q)>=0); });
    sh.querySelector('#aeList').innerHTML = rows.length ? '<div class="list">'+rows.slice(0,60).map(function(u){
      return '<div class="item" data-ae="'+esc(u.uid)+'"><div class="avatar" style="background:#1e5a3c">'+esc(initials(u.displayName||u.username))+'</div><div class="grow"><b>'+esc(u.displayName)+'</b><div class="muted small">@'+esc(u.username)+'</div></div><span class="muted">Add</span></div>';
    }).join('')+'</div>' : '<div class="card muted small">No one to add. Everyone is already in this league, or create a new login instead.</div>';
  }
  Cloud.api('users.list',{}).then(function(r){ all=r.users||[]; draw(); },function(e){ sh.querySelector('#aeList').innerHTML='<div class="card muted small">'+esc(apiError(e))+'</div>'; });
  sh.querySelector('#aeQ').oninput=draw;
  sh.addEventListener('click',function(e){
    var it=e.target.closest('[data-ae]'); if(!it) return;
    var u=all.filter(function(x){ return x.uid===it.dataset.ae; })[0]; if(!u) return;
    openSheet('<h3>Add '+esc(u.displayName)+'?</h3>'+
      '<label class="f"><span>Player in this league</span><select class="in" id="aePl">'+playerOptions('')+'</select></label>'+
      (isSuper()?'<label class="f"><span>Access</span><select class="in" id="aeRole"><option value="member">Member: can view the league</option><option value="admin">Admin: can manage the league</option></select></label>':'<p class="muted small">They’ll be added as a member (view only).</p>')+
      '<div class="btns"><button class="btn primary grow" id="aeGo">Add to league</button><button class="btn" id="aeNo">Cancel</button></div>',function(el){
      el.querySelector('#aeNo').onclick=closeSheet;
      el.querySelector('#aeGo').onclick=function(){
        var btn=this; busy(btn,'Adding…');
        Cloud.api('leagues.addMember',{leagueId:session.leagueId, uid:u.uid, role:isSuper()?val(el,'#aeRole'):'member', playerId:val(el,'#aePl')||null}).then(function(){
          closeAllSheets(); toast(u.displayName+' added');
        },function(e2){ unbusy(btn); toast(apiError(e2)); });
      };
    });
  });
}
function personSheet(uid){
  var p=leaguePeople().filter(function(x){ return x.uid===uid; })[0];
  if(!p){ toast('This person no longer has access'); return; }
  var me=session.user && session.user.uid===uid;
  var canManage = !me && (isSuper() || p.role==='member');
  openSheet('<div class="row" style="margin-bottom:10px"><div class="avatar" style="background:'+(p.role==='admin'?'#7c5a12':'#1e5a3c')+';width:46px;height:46px">'+esc(initials(p.name))+'</div><div class="grow"><h3 style="margin:0">'+esc(p.name)+'</h3><div class="muted small">@'+esc(p.username)+' · '+(p.role==='admin'?'League admin':'Member')+(me?' · you':'')+'</div></div></div>'+
    '<label class="f"><span>Plays as</span><select class="in" id="psPl">'+playerOptions(p.playerId||'')+'</select></label>'+
    '<div class="list">'+
      (canManage?'<div class="item" id="psReset"><span>🔑</span><div class="grow">Reset password<div class="muted small">Gives a new temporary password and signs them out</div></div></div>':'')+
      (isSuper()&&!me?'<div class="item" id="psRole"><span>⭐</span><div class="grow">'+(p.role==='admin'?'Make member (view only)':'Make league admin')+'</div></div>':'')+
      (canManage?'<div class="item" id="psRemove"><span>🚪</span><div class="grow">Remove from this league<div class="muted small">Their login is kept</div></div></div>':'')+
    '</div>'+(!canManage&&!me?'<p class="muted small">Only the super admin can change another admin.</p>':''),function(el){
    el.querySelector('#psPl').onchange=function(){
      Cloud.api('leagues.linkPlayer',{leagueId:session.leagueId, uid:uid, playerId:this.value||null}).then(function(){ toast('Saved'); },function(e){ toast(apiError(e)); });
    };
    var rs=el.querySelector('#psReset'); if(rs) rs.onclick=function(){
      confirmSheet('Reset '+p.name+'’s password?','They’ll be signed out and need the new temporary password to sign in.','Reset password',function(){
        Cloud.api('users.resetPassword',{uid:uid, leagueId:session.leagueId}).then(function(r){ closeAllSheets(); credentialsSheet(p.name, r.username, r.tempPassword, false); },function(e){ toast(apiError(e)); });
      });
    };
    var ro=el.querySelector('#psRole'); if(ro) ro.onclick=function(){
      var to=p.role==='admin'?'member':'admin';
      confirmSheet(to==='admin'?'Make '+p.name+' a league admin?':'Make '+p.name+' a member?', to==='admin'?'Admins can change teams, players, fixtures and results, and create member logins for this league. They can’t make other admins.':'They’ll be able to view the league but not change it.', 'Confirm',function(){
        Cloud.api('leagues.addMember',{leagueId:session.leagueId, uid:uid, role:to, playerId:p.playerId}).then(function(){ closeAllSheets(); toast('Updated'); },function(e){ toast(apiError(e)); });
      });
    };
    var rm=el.querySelector('#psRemove'); if(rm) rm.onclick=function(){
      confirmSheet('Remove '+p.name+' from '+S.league.name+'?','They won’t see this league any more. Their login and other leagues are not affected.','Remove',function(){
        Cloud.api('leagues.removeMember',{leagueId:session.leagueId, uid:uid}).then(function(){ closeAllSheets(); toast('Removed'); },function(e){ toast(apiError(e)); });
      },true);
    };
  });
}
function manageUsersSheet(){
  var sh=openSheet('<h3>All users</h3><input class="in search" id="muQ" placeholder="Search by name or username"><div id="muList"><div class="empty"><div class="spinner"></div></div></div>'+
    '<button class="btn block ghost" style="margin-top:10px" id="muNew">+ Create a login without a league</button>');
  var all=[];
  function draw(){
    var q=(sh.querySelector('#muQ').value||'').toLowerCase();
    var rows=all.filter(function(u){ return !q || (u.username||'').indexOf(q)>=0 || String(u.displayName||'').toLowerCase().indexOf(q)>=0; });
    sh.querySelector('#muList').innerHTML='<div class="muted small" style="margin:0 2px 8px">'+all.length+' accounts</div><div class="list">'+rows.slice(0,100).map(function(u){
      var tags=(u.role==='superadmin'?'<span class="badge live">Super admin</span> ':u.isAdmin?'<span class="badge live">Admin</span> ':'')+(u.disabled?'<span class="badge">Disabled</span> ':'')+(u.mustChangePassword?'<span class="badge">Temp password</span>':'');
      return '<div class="item" data-mu="'+esc(u.uid)+'"><div class="avatar" style="background:'+(u.disabled?'#444':'#1e5a3c')+'">'+esc(initials(u.displayName||u.username))+'</div><div class="grow"><b>'+esc(u.displayName)+'</b> '+tags+'<div class="muted small">@'+esc(u.username)+' · '+((u.leagues||[]).length)+' league'+((u.leagues||[]).length===1?'':'s')+'</div></div><span class="muted">›</span></div>';
    }).join('')+'</div>';
  }
  function reload(){ Cloud.api('users.list',{}).then(function(r){ all=r.users||[]; draw(); },function(e){ sh.querySelector('#muList').innerHTML='<div class="card muted small">'+esc(apiError(e))+'</div>'; }); }
  reload();
  sh.querySelector('#muQ').oninput=draw;
  sh.querySelector('#muNew').onclick=function(){
    openSheet('<h3>Create a login</h3><label class="f"><span>Full name</span><input class="in" id="mnName" maxlength="50"></label><label class="f"><span>Username</span><input class="in" id="mnUser" autocapitalize="none" spellcheck="false" maxlength="20"></label>'+
      '<div class="btns"><button class="btn primary grow" id="mnGo">Create</button><button class="btn" id="mnNo">Cancel</button></div>',function(el){
      el.querySelector('#mnName').oninput=function(){ el.querySelector('#mnUser').value=suggestUsername(this.value); };
      el.querySelector('#mnNo').onclick=closeSheet;
      el.querySelector('#mnGo').onclick=function(){
        var name=val(el,'#mnName'), u=val(el,'#mnUser').toLowerCase(), btn=this;
        if(!name || !USERNAME_RE.test(u)){ toast('Enter a name and a valid username'); return; }
        busy(btn,'Creating…');
        Cloud.api('users.create',{username:u, displayName:name}).then(function(r){ closeAllSheets(); credentialsSheet(name, r.username, r.tempPassword, true); },function(e){ unbusy(btn); toast(apiError(e)); });
      };
    });
  };
  sh.addEventListener('click',function(e){
    var it=e.target.closest('[data-mu]'); if(!it) return;
    var u=all.filter(function(x){ return x.uid===it.dataset.mu; })[0]; if(!u) return;
    var me=session.user.uid===u.uid;
    var names=(u.leagues||[]).map(function(id){ var l=(session.leagues||[]).filter(function(x){return x.id===id;})[0]; return l?l.name:'(league)'; });
    openSheet('<h3>'+esc(u.displayName)+'</h3><div class="muted small" style="margin-bottom:10px">@'+esc(u.username)+(names.length?' · '+esc(names.join(', ')):' · no leagues')+'</div>'+
      (me?'<p class="muted small">This is you.</p>':'<div class="list"><div class="item" id="uReset"><span>🔑</span><div class="grow">Reset password</div></div>'+
      '<div class="item" id="uDis"><span>'+(u.disabled?'✅':'⛔')+'</span><div class="grow">'+(u.disabled?'Enable this login':'Disable this login')+'<div class="muted small">'+(u.disabled?'They can sign in again':'Signs them out and blocks sign-in')+'</div></div></div></div>'),function(el){
      var r=el.querySelector('#uReset'); if(r) r.onclick=function(){
        Cloud.api('users.resetPassword',{uid:u.uid}).then(function(x){ closeAllSheets(); credentialsSheet(u.displayName, x.username, x.tempPassword, false); },function(err){ toast(apiError(err)); });
      };
      var d=el.querySelector('#uDis'); if(d) d.onclick=function(){
        Cloud.api('users.setDisabled',{uid:u.uid, disabled:!u.disabled}).then(function(){ closeSheet(); toast(u.disabled?'Login enabled':'Login disabled'); reload(); },function(err){ toast(apiError(err)); });
      };
    });
  });
}

/* ---------- read-only match details (members) ---------- */
function fixtureView(f){
  var h=team(f.homeId), a=team(f.awayId), p=isPlayed(f);
  function scorers(tid){ return Object.keys(f.goals||{}).map(function(id){ var m=member(id); return m&&m.teamId===tid ? esc(m.name)+(f.goals[id]>1?' ×'+f.goals[id]:'') : ''; }).filter(Boolean).join('<br>'); }
  openSheet('<h3>'+esc(roundLabel(f))+'</h3><div class="scoreedit"><div class="side"><div class="nm">'+esc(h?h.name:'?')+'</div><b style="font-size:34px">'+(p?f.homeGoals:'–')+'</b><div class="muted small" style="margin-top:6px">'+(p?scorers(f.homeId):'')+'</div></div>'+
    '<div class="side"><div class="nm">'+esc(a?a.name:'?')+'</div><b style="font-size:34px">'+(p?f.awayGoals:'–')+'</b><div class="muted small" style="margin-top:6px">'+(p?scorers(f.awayId):'')+'</div></div></div>'+
    '<div class="card"><div class="kv"><span class="muted">Date</span><b>'+esc(fmtDate(f.date,true))+'</b></div>'+(f.time?'<div class="kv"><span class="muted">Kick-off</span><b>'+esc(f.time)+'</b></div>':'')+
    (f.venue?'<div class="kv"><span class="muted">Venue</span><b>'+esc(f.venue)+'</b></div>':'')+'<div class="kv"'+(f.note?'':' style="border:0"')+'><span class="muted">Status</span><b>'+(p?'Full time':f.status==='postponed'?'Postponed':'Scheduled')+'</b></div>'+
    (penText(f)?'<div class="kv"><span class="muted">Penalties</span><b>'+esc(penText(f))+'</b></div>':'')+
    (f.note?'<div class="kv" style="border:0"><span class="muted">Notes</span><b>'+esc(f.note)+'</b></div>':'')+'</div>'+
    '<div class="btns"><button class="btn grow" id="fvShare">Share</button><button class="btn grow" id="fvClose">Close</button></div>',function(el){
    el.querySelector('#fvShare').onclick=function(){ shareText('Match', fixtureLine(f,true)); };
    el.querySelector('#fvClose').onclick=closeSheet;
  });
}

/* ---------- league chat ---------- */
var CHAT_SEEN_KEY='kickoff-chat-seen', NOTIF_PROMPT_KEY='kickoff-notif-prompt';
var MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function chatText(v){ return typeof v==='string' ? v.replace(/\r\n?/g,'\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u2028\u2029]/g,' ').replace(/\n{3,}/g,'\n\n').trim().slice(0,1000) : ''; }
function cleanMsg(x){
  if(!x || typeof x.id!=='string' || !/^[A-Za-z0-9]{1,40}$/.test(x.id) || typeof x.uid!=='string') return null;
  var r=null;
  if(x.result && typeof x.result==='object') r={fixtureId:cleanStr(x.result.fixtureId,40), homeGoals:cleanInt(x.result.homeGoals,0,99,0), awayGoals:cleanInt(x.result.awayGoals,0,99,0)};
  var replyTo = (typeof x.replyTo==='string' && /^[A-Za-z0-9]{1,40}$/.test(x.replyTo)) ? x.replyTo : null;
  var type = (x.type==='result' && r) ? 'result' : (x.type==='dispute' && replyTo) ? 'dispute' : 'text';
  return { id:x.id, uid:x.uid.slice(0,128), name:cleanStr(x.name,50)||'Member', text:chatText(x.text), type:type, result:type==='text'?null:r, replyTo:type==='dispute'?replyTo:null,
    status:['none','pending','applied','dismissed'].indexOf(x.status)>=0?x.status:'none', deleted:x.deleted===true,
    mentions:Array.isArray(x.mentions)?x.mentions.filter(function(u){ return typeof u==='string'; }).slice(0,20):[],
    t:Number(x.t)||0, pending:!!x.pending };
}
// Special mentions: "all" is written @everyone, "admins" is written @admins.
function mentionLabel(u){ return u==='all' ? 'everyone' : u==='admins' ? 'admins' : memberName(u); }
function leagueAdmins(){ var mem=(session.doc&&session.doc.members)||{}; return Object.keys(mem).filter(function(u){ return mem[u].role==='admin'; }); }
function mentionsMe(m, me){ return m.mentions.indexOf(me)>=0 || m.mentions.indexOf('all')>=0 || (m.mentions.indexOf('admins')>=0 && leagueAdmins().indexOf(me)>=0); }
function memberName(u){ var m=session.doc && session.doc.members && session.doc.members[u]; return m ? (cleanStr(m.displayName||m.username,50)) : ''; }
function myChatName(){ var p=session.profile||{}; return cleanStr(p.displayName||p.username,50)||'Member'; }
function findMsg(id){ for(var i=0;i<chatMsgs.length;i++) if(chatMsgs[i].id===id) return chatMsgs[i]; return null; }
function chatSeenMap(){ try{ var o=JSON.parse(localStorage.getItem(CHAT_SEEN_KEY)||'{}'); return (o && typeof o==='object') ? o : {}; }catch(e){ return {}; } }
function markChatSeen(){
  if(!session.leagueId) return;
  var last=0; chatMsgs.forEach(function(m){ if(!m.pending && m.t>last) last=m.t; });
  var o=chatSeenMap(); if((o[session.leagueId]||0)>=last) return;
  o[session.leagueId]=last;
  var keys=Object.keys(o); if(keys.length>100) keys.sort(function(a,b){ return o[a]-o[b]; }).slice(0,keys.length-100).forEach(function(k){ delete o[k]; });
  try{ localStorage.setItem(CHAT_SEEN_KEY, JSON.stringify(o)); }catch(e){}
}
function unreadCount(){
  if(!session.leagueId || !session.user) return 0;
  var seen=chatSeenMap()[session.leagueId]||0, me=session.user.uid;
  return chatMsgs.filter(function(m){ return m.uid!==me && !m.deleted && m.t>seen; }).length;
}
function updateChatBadge(){
  var b=$('#chatBadge'); if(!b) return;
  var n = (view==='chat' && session.state==='ready') ? 0 : unreadCount();
  b.textContent = n>99 ? '99+' : String(n); b.classList.toggle('hidden', !n);
}
function two(n){ return ('0'+n).slice(-2); }
function chatTime(t){ var d=new Date(t); return two(d.getHours())+':'+two(d.getMinutes()); }
function dayLabel(t){
  var d=new Date(t), now=new Date(), y=new Date(now.getTime()-86400000);
  if(d.toDateString()===now.toDateString()) return 'Today';
  if(d.toDateString()===y.toDateString()) return 'Yesterday';
  return d.getDate()+' '+MONTHS[d.getMonth()]+(d.getFullYear()!==now.getFullYear()?' '+d.getFullYear():'');
}
function resultLine(r){ var f=r && fixture(r.fixtureId); return f ? tname(f.homeId)+' '+r.homeGoals+'–'+r.awayGoals+' '+tname(f.awayId) : 'A match that was removed'; }
function msgTextHTML(m){
  var h=esc(m.text);
  m.mentions.map(mentionLabel).filter(Boolean).sort(function(a,b){ return b.length-a.length; }).forEach(function(n){
    var tok=esc('@'+n); h=h.split(tok).join('\u0001'+tok+'\u0002');
  });
  return h.replace(/\u0001/g,'<b class="mention">').replace(/\u0002/g,'</b>');
}
function teamOfUid(u){
  var m=session.doc && session.doc.members && session.doc.members[u]; if(!m) return null;
  var p=m.playerId ? member(m.playerId) : null; if(p) return p.teamId;
  // logins are often named after the team
  var t=S.teams.filter(function(x){ return sameName(x.name,m.displayName) || sameName(x.name,m.username); })[0]; return t ? t.id : null;
}
function disputesFor(id){ return chatMsgs.filter(function(d){ return d.type==='dispute' && d.replyTo===id && !d.deleted; }); }
function scoreOnly(r){ return r ? r.homeGoals+'–'+r.awayGoals : ''; }
// A report concerns me when my team played that match and the reporter is from the other side (or no side).
function isMyMatchReport(m, me){
  var f=m.result && fixture(m.result.fixtureId), mine=teamOfUid(me);
  return !!(f && mine && m.uid!==me && (f.homeId===mine || f.awayId===mine) && teamOfUid(m.uid)!==mine);
}
function msgHTML(m, me){
  var mine=m.uid===me, mymatch=m.type==='result' && !m.deleted && isMyMatchReport(m, me);
  var cls='msg'+(mine?' mine':'')+((!mine && mentionsMe(m, me)) || mymatch ? ' tagged' : '');
  if(m.deleted) return '<div class="'+cls+'"><div class="bub gone">Message removed</div></div>';
  var ann=announcementKind(m); if(ann) return announcementHTML(m, ann);
  var body, admin=canEdit() && !m.pending, id=esc(m.id);
  if(m.type==='result'){
    var st={pending:'Waiting for an admin to check', applied:'Added to the results ✓', dismissed:'Not applied'}[m.status]||'';
    var rt=teamOfUid(m.uid), ds=disputesFor(m.id), iDisputed=ds.some(function(d){ return d.uid===me && d.status==='pending'; });
    body='<div class="rep"><div class="small muted">⚽ Result report'+(mymatch?' · <span class="yours">Your match</span>':'')+'</div><b>'+esc(resultLine(m.result))+'</b>'+
      '<div class="small muted">Reported by '+esc(m.name)+(rt&&team(rt)?' ('+esc(tname(rt))+')':'')+'</div>'+
      (m.text?'<div class="txt">'+msgTextHTML(m)+'</div>':'')+
      ds.map(function(d){ return '<div class="small disp">⚠️ Disputed by '+esc(d.name)+(d.result?': says '+esc(scoreOnly(d.result)):'')+(d.status==='applied'?' · resolved':d.status==='dismissed'?' · dismissed':'')+'</div>'; }).join('')+
      '<div class="small st '+m.status+'">'+st+'</div>'+
      ((admin && m.status==='pending') || (!mine && !m.pending && m.status!=='dismissed' && !iDisputed) ? '<div class="btns">'+
        (admin && m.status==='pending' ? '<button class="btn sm primary" data-act="applyReport" data-id="'+id+'">Apply</button><button class="btn sm ghost" data-act="dismissReport" data-id="'+id+'">Dismiss</button>' : '')+
        (!mine && !m.pending && m.status!=='dismissed' && !iDisputed ? '<button class="btn sm ghost warnbtn" data-act="disputeReport" data-id="'+id+'">Wrong score?</button>' : '')+'</div>' : '')+'</div>';
  } else if(m.type==='dispute'){
    var rp=findMsg(m.replyTo), dst={pending:'Waiting for an admin to check', applied:'Resolved ✓', dismissed:'Dismissed'}[m.status]||'';
    body='<div class="rep disp"><div class="small muted">⚠️ Disputed result</div>'+
      (rp && rp.result ? '<div>Says <b>'+esc(resultLine(rp.result))+'</b> (reported by '+esc(rp.name)+') is wrong.</div>' : '<div>Says a reported result is wrong.</div>')+
      (m.result?'<div>Correct score: <b>'+esc(resultLine(m.result))+'</b></div>':'')+
      (m.text?'<div class="txt">'+msgTextHTML(m)+'</div>':'')+
      '<div class="small st '+m.status+'">'+dst+'</div>'+
      (admin && m.status==='pending' ? '<div class="btns">'+(m.result?'<button class="btn sm primary" data-act="applyDispute" data-id="'+id+'">Apply '+esc(scoreOnly(m.result))+'</button>':'')+
        '<button class="btn sm" data-act="editDisputed" data-id="'+id+'">Edit result</button><button class="btn sm" data-act="resolveDispute" data-id="'+id+'">Mark resolved</button>'+
        '<button class="btn sm ghost" data-act="dismissReport" data-id="'+id+'">Dismiss</button></div>' : '')+'</div>';
  } else body='<div class="txt">'+msgTextHTML(m)+'</div>';
  return '<div class="'+cls+'" data-act="msgMenu" data-id="'+esc(m.id)+'"><div class="bub">'+(mine?'':'<div class="who">'+esc(m.name)+'</div>')+body+
    '<div class="meta">'+(m.pending?'Sending…':esc(chatTime(m.t)))+'</div></div></div>';
}
function chatListHTML(){
  if(!chatMsgs.length) return emptyBox('💬','No messages yet. Say hello to your league!');
  var me=session.user.uid, h='', last='';
  chatMsgs.forEach(function(m){ var d=dayLabel(m.t); if(d!==last){ h+='<div class="daysep"><span>'+esc(d)+'</span></div>'; last=d; } h+=msgHTML(m,me); });
  return h;
}
function chatTopHTML(){
  var muted=!!(session.profile && session.profile.muted && session.profile.muted[session.leagueId]);
  var n=session.doc && session.doc.members ? Object.keys(session.doc.members).length : 0;
  return notifPromptHTML()+'<div class="row between chatbar"><span class="muted small">'+n+' member'+(n===1?'':'s')+' in this league</span>'+
    (pushOK()?'<button class="chip" data-act="toggleMute">'+(muted?'🔕 Mentions only':'🔔 All messages')+'</button>':'')+'</div>';
}
function chatView(){
  return '<div id="chatRoot" data-league="'+esc(session.leagueId)+'"><div id="chatTop">'+chatTopHTML()+'</div><div id="chatList" class="chatlist">'+chatListHTML()+'</div></div>'+
    '<div class="composer"><button class="cbtn" data-act="reportResult" aria-label="Report a result">⚽</button><button class="cbtn" data-act="mentionPick" aria-label="Mention someone">@</button>'+
    '<textarea id="chatText" class="in" rows="1" maxlength="1000" placeholder="Message · @ to mention" aria-label="Message"></textarea><button class="cbtn send" data-act="sendChat" aria-label="Send">➤</button></div>';
};
function nearBottom(){ return window.innerHeight+window.scrollY >= document.documentElement.scrollHeight-160; }
function scrollChatBottom(){ window.scrollTo(0, document.documentElement.scrollHeight); }
function autoGrow(ta){ ta.style.height='auto'; ta.style.height=Math.min(120, ta.scrollHeight+2)+'px'; }
function mountChat(){
  var ta=$('#chatText'); if(!ta) return;
  ta.value=chatDraft; autoGrow(ta);
  ta.oninput=function(e){
    chatDraft=ta.value; autoGrow(ta);
    if(e && e.data==='@'){ var pos=ta.selectionStart-1, before=ta.value.slice(0,pos); if(!before || /\s$/.test(before)) mentionPicker(pos); }
  };
  ta.onfocus=function(){ setTimeout(function(){ keyboardCheck(); scrollChatBottom(); },300); };
  ta.onblur=function(){ setTimeout(keyboardCheck,200); };
  document.querySelectorAll('.composer .cbtn').forEach(function(b){ b.addEventListener('mousedown',function(e){ e.preventDefault(); }); });
  scrollChatBottom(); markChatSeen(); updateChatBadge();
}
// Hide the tab bar only while the on-screen keyboard is really open (the page gets much shorter).
var fullHeight=window.innerHeight;
function keyboardCheck(){
  if(window.innerHeight>fullHeight) fullHeight=window.innerHeight;
  var ta=$('#chatText'), open=!!ta && document.activeElement===ta && window.innerHeight < fullHeight*0.78;
  document.body.classList.toggle('typing', open);
}
window.addEventListener('resize', keyboardCheck);
window.addEventListener('orientationchange', function(){ fullHeight=0; setTimeout(keyboardCheck,400); });
function refreshChat(){
  var near=nearBottom() || chatScrollNext; chatScrollNext=false;
  var top=$('#chatTop'); if(top) top.innerHTML=chatTopHTML();
  var el=$('#chatList'); if(el) el.innerHTML=chatListHTML();
  if(near) scrollChatBottom();
  markChatSeen(); updateChatBadge();
}
function onChatUpdate(){
  if(session.state==='ready' && view==='chat' && $('#chatRoot')) refreshChat(); else updateChatBadge();
  maybeCelebrate();
}
function postMessage(m){
  var lid=session.leagueId; m.uid=session.user.uid; m.name=myChatName(); chatScrollNext=true;
  return Cloud.sendMessage(lid, m).then(function(id){
    Cloud.api('chat.notify',{leagueId:lid, messageId:id}).catch(function(){});
    return id;
  }, function(e){ toast(e && e.code==='permission-denied' ? 'You can’t post in this league' : 'Message not sent. Check your connection.'); throw e; });
}
function sendChat(){
  var ta=$('#chatText'); if(!ta) return;
  var text=chatText(ta.value); if(!text) return;
  var mentions=chatMentions.filter(function(u,i,a){ var n=mentionLabel(u); return a.indexOf(u)===i && n && text.indexOf('@'+n)>=0; }).slice(0,20);
  ta.value=''; chatDraft=''; chatMentions=[]; autoGrow(ta);
  postMessage({type:'text', text:text, mentions:mentions, status:'none'}).catch(function(){});
}
function insertMention(u, atPos){
  var ta=$('#chatText'), name=mentionLabel(u); if(!ta || !name) return;
  var v=ta.value, typed=(typeof atPos==='number' && v.charAt(atPos)==='@');
  var pos=typed ? atPos : (ta.selectionStart!=null ? ta.selectionStart : v.length);
  var before=v.slice(0,pos), after=v.slice(typed?pos+1:pos), ins='@'+name+' ';
  if(before && !/\s$/.test(before)) ins=' '+ins;
  ta.value=(before+ins+after).slice(0,1000); chatDraft=ta.value; chatMentions.push(u); autoGrow(ta);
  ta.focus(); var c=Math.min(ta.value.length,(before+ins).length); try{ ta.setSelectionRange(c,c); }catch(e){}
}
function mentionPicker(atPos){
  var me=session.user.uid, mem=(session.doc&&session.doc.members)||{};
  var list=Object.keys(mem).filter(function(u){ return u!==me && memberName(u); }).map(function(u){ return {uid:u, name:memberName(u), user:'@'+cleanStr(mem[u].username,20)+(mem[u].role==='admin'?' · admin':'')}; })
    .sort(function(a,b){ return a.name.localeCompare(b.name); });
  var admins=leagueAdmins();
  var special=[{uid:'all', name:'everyone', user:list.length ? 'All '+list.length+' other member'+(list.length===1?'':'s')+' of this league' : 'Everyone in this league', icon:'📣', keys:'everyone all'}];
  // always offered, so tagging works the same in every league
  special.push({uid:'admins', name:'admins', user:'The league admin'+(admins.length===1?'':'s')+(admins.length?' ('+admins.length+')':''), icon:'🛡️', keys:'admins admin'});
  list=special.concat(list);
  openSheet('<h3>Mention someone</h3><input class="in search" id="mpq" placeholder="Search names" autocomplete="off"><div class="list" id="mpl"></div>',function(el){
    function draw(q){
      q=String(q||'').toLowerCase().trim();
      var rows=list.filter(function(x){ return !q || x.name.toLowerCase().indexOf(q)>=0 || x.user.toLowerCase().indexOf(q)>=0 || (x.keys && x.keys.indexOf(q)>=0); }).slice(0,62);
      el.querySelector('#mpl').innerHTML = rows.length ? rows.map(function(x){
        return '<div class="item" data-u="'+esc(x.uid)+'"><div class="avatar" style="background:'+(x.icon?'#2a4f7a':'#1e5a3c')+'">'+(x.icon?x.icon:esc(initials(x.name)))+'</div><div class="grow">'+(x.icon?'<b>@'+esc(x.name)+'</b>':esc(x.name))+'<div class="muted small">'+esc(x.user)+'</div></div></div>'; }).join('') : '<div class="muted small">No one matches.</div>';
    }
    draw('');
    el.querySelector('#mpq').oninput=function(){ draw(this.value); };
    el.querySelector('#mpl').onclick=function(e){ var it=e.target.closest('[data-u]'); if(!it) return; var u=it.dataset.u; closeSheet(); insertMention(u, atPos); };
  });
}
function myTeamId(){ return session.user ? teamOfUid(session.user.uid) : null; }
function reportResultSheet(){
  var mine=myTeamId();
  function isMine(f){ return mine && (f.homeId===mine || f.awayId===mine) ? 1 : 0; }
  var list=S.fixtures.filter(function(f){ return !isPlayed(f) && f.status!=='postponed' && team(f.homeId) && team(f.awayId); })
    .sort(function(a,b){ return isMine(b)-isMine(a) || sortFix(a,b); }).slice(0,80);
  if(!list.length){ toast('No matches are waiting for a result'); return; }
  var hg=0, ag=0;
  openSheet('<h3>Report a result</h3><p class="muted small" style="margin-top:-8px">An admin checks it before it goes into the table.</p>'+
    '<label class="f"><span>Match</span><select class="in" id="rrF">'+list.map(function(f){ return '<option value="'+esc(f.id)+'">'+esc((isKO(f)?roundLabel(f)+': ':'')+tname(f.homeId)+' v '+tname(f.awayId)+' · '+fmtDate(f.date))+'</option>'; }).join('')+'</select></label>'+
    '<div class="scoreedit"><div class="side"><div class="nm" id="rrH"></div><div class="stepper"><button data-s="h-">−</button><b id="rrHG">0</b><button data-s="h+">+</button></div></div>'+
    '<div class="side"><div class="nm" id="rrA"></div><div class="stepper"><button data-s="a-">−</button><b id="rrAG">0</b><button data-s="a+">+</button></div></div></div>'+
    '<label class="f"><span>Note (optional)</span><input class="in" id="rrN" maxlength="200" placeholder="e.g. who scored, or who won on penalties"></label>'+
    '<div class="btns"><button class="btn primary grow" id="rrSend">Send to admins</button><button class="btn grow" id="rrNo">Cancel</button></div>',function(el){
    function names(){ var f=fixture(el.querySelector('#rrF').value); el.querySelector('#rrH').textContent=f?tname(f.homeId):''; el.querySelector('#rrA').textContent=f?tname(f.awayId):''; }
    names(); el.querySelector('#rrF').onchange=names;
    el.querySelectorAll('[data-s]').forEach(function(b){ b.onclick=function(){
      var s=b.dataset.s; if(s==='h+') hg=Math.min(99,hg+1); if(s==='h-') hg=Math.max(0,hg-1); if(s==='a+') ag=Math.min(99,ag+1); if(s==='a-') ag=Math.max(0,ag-1);
      el.querySelector('#rrHG').textContent=hg; el.querySelector('#rrAG').textContent=ag; }; });
    el.querySelector('#rrNo').onclick=closeSheet;
    el.querySelector('#rrSend').onclick=function(){
      var f=fixture(el.querySelector('#rrF').value); if(!f) return;
      closeSheet();
      postMessage({type:'result', text:chatText(el.querySelector('#rrN').value).slice(0,200), mentions:[], status:'pending', result:{fixtureId:f.id, homeGoals:hg, awayGoals:ag}})
        .then(function(){ toast('Sent. An admin will check it.'); }, function(){});
    };
  });
}
function applyReport(id){
  if(!needEdit()) return;
  var m=findMsg(id); if(!m || m.type!=='result' || m.status!=='pending' || m.deleted) return;
  var f=fixture(m.result.fixtureId); if(!f){ toast('That match no longer exists'); return; }
  var line=resultLine(m.result), had=isPlayed(f) ? f.homeGoals+'–'+f.awayGoals : null, lid=session.leagueId;
  var ds=disputesFor(id).filter(function(d){ return d.status==='pending'; });
  confirmSheet('Apply this result?', esc(line)+'<br>Reported by '+esc(m.name)+'.'+(had?'<br>This replaces the current score '+esc(had)+'.':'')+
    (ds.length?'<br><b>⚠️ Disputed by '+ds.map(function(d){ return esc(d.name)+(d.result?' (says '+esc(scoreOnly(d.result))+')':''); }).join(', ')+'.</b>':''), 'Apply', function(){
    applyScore(m.result.fixtureId, m.result, lid, function(){
      Cloud.updateMessage(lid, id, {status:'applied', handledBy:session.user.uid}).catch(saveFailed);
      toast('Result saved: '+line);
    });
  });
}
function disputeSheet(id){
  var me=session.user.uid, m=findMsg(id);
  if(!m || m.type!=='result' || m.deleted || m.uid===me) return;
  var f=fixture(m.result.fixtureId); if(!f){ toast('That match no longer exists'); return; }
  var hg=m.result.homeGoals, ag=m.result.awayGoals;
  openSheet('<h3>Wrong score?</h3><p class="muted small" style="margin-top:-8px">'+esc(m.name)+' reported <b>'+esc(resultLine(m.result))+'</b>. Tell the admins what really happened; they check it and correct the result.</p>'+
    '<label class="row" style="gap:8px;margin-bottom:10px"><input type="checkbox" id="dsWith" checked> <span>I know the correct score</span></label>'+
    '<div class="scoreedit" id="dsScore"><div class="side"><div class="nm">'+esc(tname(f.homeId))+'</div><div class="stepper"><button data-s="h-">−</button><b id="dsHG">'+hg+'</b><button data-s="h+">+</button></div></div>'+
    '<div class="side"><div class="nm">'+esc(tname(f.awayId))+'</div><div class="stepper"><button data-s="a-">−</button><b id="dsAG">'+ag+'</b><button data-s="a+">+</button></div></div></div>'+
    '<label class="f"><span>What’s wrong? (optional)</span><input class="in" id="dsN" maxlength="200" placeholder="e.g. the score was the other way round"></label>'+
    '<div class="btns"><button class="btn danger grow" id="dsSend">Report as wrong</button><button class="btn grow" id="dsNo">Cancel</button></div>',function(el){
    var withBox=el.querySelector('#dsWith');
    withBox.onchange=function(){ el.querySelector('#dsScore').classList.toggle('hidden', !withBox.checked); };
    el.querySelectorAll('[data-s]').forEach(function(b){ b.onclick=function(){
      var s2=b.dataset.s; if(s2==='h+') hg=Math.min(99,hg+1); if(s2==='h-') hg=Math.max(0,hg-1); if(s2==='a+') ag=Math.min(99,ag+1); if(s2==='a-') ag=Math.max(0,ag-1);
      el.querySelector('#dsHG').textContent=hg; el.querySelector('#dsAG').textContent=ag; }; });
    el.querySelector('#dsNo').onclick=closeSheet;
    el.querySelector('#dsSend').onclick=function(){
      var note=chatText(el.querySelector('#dsN').value).slice(0,200), withScore=withBox.checked;
      if(withScore && hg===m.result.homeGoals && ag===m.result.awayGoals){ toast('That’s the same score as reported. Change it, or untick the box.'); return; }
      if(!withScore && !note){ toast('Say what’s wrong, or give the correct score'); return; }
      var msg={type:'dispute', replyTo:id, text:note, mentions:[], status:'pending'};
      if(withScore) msg.result={fixtureId:f.id, homeGoals:hg, awayGoals:ag};
      closeSheet();
      postMessage(msg).then(function(){ toast('Sent to the admins'); }, function(){});
    };
  });
}
function applyDispute(id){
  if(!needEdit()) return;
  var d=findMsg(id); if(!d || d.type!=='dispute' || d.status!=='pending' || !d.result) return;
  var f=fixture(d.result.fixtureId); if(!f){ toast('That match no longer exists'); return; }
  var rp=findMsg(d.replyTo), line=resultLine(d.result), had=isPlayed(f) ? f.homeGoals+'–'+f.awayGoals : null, lid=session.leagueId;
  confirmSheet('Apply the corrected score?', esc(line)+'<br>From '+esc(d.name)+'’s dispute.'+(had?'<br>This replaces the current score '+esc(had)+'.':''), 'Apply', function(){
    applyScore(d.result.fixtureId, d.result, lid, function(){
      Cloud.updateMessage(lid, id, {status:'applied', handledBy:session.user.uid}).catch(saveFailed);
      if(rp && rp.status==='pending') Cloud.updateMessage(lid, rp.id, {status:'dismissed', handledBy:session.user.uid}).catch(saveFailed);
      toast('Result saved: '+line);
    });
  });
}
function editDisputed(id){
  if(!needEdit()) return; var d=findMsg(id), f=d && d.result ? fixture(d.result.fixtureId) : null;
  if(!f){ var rp=d && findMsg(d.replyTo); f=rp && rp.result ? fixture(rp.result.fixtureId) : null; }
  if(!f){ toast('That match no longer exists'); return; }
  fixtureForm(f);
}
function resolveDispute(id){
  if(!needEdit()) return; var d=findMsg(id); if(!d || d.status!=='pending') return;
  Cloud.updateMessage(session.leagueId, id, {status:'applied', handledBy:session.user.uid}).then(function(){ toast('Marked as resolved'); }, saveFailed);
}
function dismissReport(id){
  if(!needEdit()) return; var m=findMsg(id); if(!m || m.status!=='pending') return;
  Cloud.updateMessage(session.leagueId, id, {status:'dismissed', handledBy:session.user.uid}).catch(saveFailed);
}
function msgMenu(id){
  var m=findMsg(id); if(!m || m.deleted || m.pending) return;
  var mine=m.uid===session.user.uid, lid=session.leagueId;
  var h=(m.text?'<div class="item" id="mmCopy"><span>📋</span><div class="grow">Copy text</div></div>':'')+
    (!mine && memberName(m.uid)?'<div class="item" id="mmAt"><span>↩️</span><div class="grow">Reply to '+esc(m.name)+'</div></div>':'')+
    ((mine||canEdit())?'<div class="item" id="mmDel"><span>🗑️</span><div class="grow">Delete message</div></div>':'');
  if(!h) return;
  openSheet('<h3>'+esc(mine?'Your message':m.name)+'</h3><div class="list">'+h+'</div>',function(el){
    var c=el.querySelector('#mmCopy'); if(c) c.onclick=function(){ closeSheet(); copyText(m.text); };
    var a=el.querySelector('#mmAt'); if(a) a.onclick=function(){ closeSheet(); insertMention(m.uid); };
    var d=el.querySelector('#mmDel'); if(d) d.onclick=function(){ closeSheet();
      confirmSheet('Delete this message?','Everyone in the league will see “Message removed”.','Delete',function(){
        Cloud.updateMessage(lid, id, {deleted:true, text:''}).catch(saveFailed);
      }, true); };
  });
}
function toggleMute(){
  if(!session.profile) return;
  var lid=session.leagueId, on=!(session.profile.muted && session.profile.muted[lid]);
  Cloud.setMuted(session.user.uid, lid, on).then(function(){ toast(on ? 'You’ll only be notified when someone @mentions you' : 'You’ll be notified about every message'); }, function(){ toast('Could not change this. Check your connection.'); });
}

/* ---------- notifications on this phone ---------- */
var pushSent='', openChatFor=null;
function pushOK(){ try{ return NATIVE && typeof AndroidBridge.pushAvailable==='function' && !!AndroidBridge.pushAvailable(); }catch(e){ return false; } }
function notifStatus(){ try{ return pushOK() ? String(AndroidBridge.notificationStatus()) : 'unavailable'; }catch(e){ return 'unavailable'; } }
function notifPromptHTML(){
  if(notifStatus()!=='off') return '';
  var d=0; try{ d=Number(localStorage.getItem(NOTIF_PROMPT_KEY))||0; }catch(e){}
  if(d && Date.now()-d < 14*86400000) return '';
  return '<div class="card notif"><b>🔔 Turn on notifications</b><div class="muted small">Find out about new versions of the app and when someone @mentions you'+(canEdit()?' or reports a result':'')+', even when the app is closed.</div>'+
    '<div class="btns"><button class="btn sm primary" data-act="enableNotif">Turn on</button><button class="btn sm ghost" data-act="laterNotif">Not now</button></div></div>';
}
function devTime(d){ var u=d && d.updatedAt; return u && u.toMillis ? u.toMillis() : (Number(u)||0); }
function registerDevice(token){
  if(!pushOK() || !session.user || !session.profile || session.profile.disabled) return;
  token=String(token||'');
  if(token.length<20 || token.length>4096 || !/^[A-Za-z0-9:_-]+$/.test(token)) return;
  var id=''; try{ id=String(AndroidBridge.getDeviceId()||''); }catch(e){}
  if(!/^[a-z0-9]{20}$/.test(id)) return;
  var devs=session.profile.devices||{};
  if((devs[id] && devs[id].token===token) || pushSent===id+':'+token) return;
  pushSent=id+':'+token;
  var others=Object.keys(devs).filter(function(k){ return k!==id && /^[A-Za-z0-9_-]{1,64}$/.test(k); }), drop=null;
  if(!devs[id] && Object.keys(devs).length>=5) drop=others.sort(function(a,b){ return devTime(devs[a])-devTime(devs[b]); })[0]||null;
  Cloud.setDevice(session.user.uid, id, token, drop).catch(function(){ pushSent=''; });
}
function syncPush(){
  if(!pushOK() || !session.user || !session.profile || notifStatus()!=='granted') return;
  var t=''; try{ t=String(AndroidBridge.getPushToken()||''); }catch(e){}
  if(t) registerDevice(t);   // a fresh token also arrives through window.onPushToken
}
function forgetThisPhone(){
  if(!pushOK() || !session.user) return Promise.resolve();
  var id=''; try{ id=String(AndroidBridge.getDeviceId()||''); }catch(e){}
  try{ AndroidBridge.deletePushToken(); }catch(e){}
  pushSent='';
  if(!id || !(session.profile && session.profile.devices && session.profile.devices[id])) return Promise.resolve();
  return Promise.race([Cloud.removeDevice(session.user.uid, id).catch(function(){}), new Promise(function(r){ setTimeout(r,3000); })]);
}
function tellActiveChat(){ try{ if(NATIVE && AndroidBridge.setActiveChat) AndroidBridge.setActiveChat(session.state==='ready' && view==='chat' && session.leagueId ? session.leagueId : ''); }catch(e){} }
function takeOpenLeague(){ try{ var v=(NATIVE && AndroidBridge.consumeOpenLeague) ? String(AndroidBridge.consumeOpenLeague()||'') : ''; return /^[A-Za-z0-9]{1,40}$/.test(v) ? v : ''; }catch(e){ return ''; } }
function routeToChat(id){
  if(!session.profile || session.profile.mustChangePassword) { openChatFor=id; return; }
  if(session.leagueId===id && session.state==='ready'){ closeAllSheets(); go('chat'); return; }
  if((session.profile.leagues||[]).indexOf(id)>=0 || isSuper()){ closeAllSheets(); openChatFor=id; openLeague(id); }
}
window.onPushToken=function(t){ registerDevice(t); };
window.onOpenLeagueChat=function(){ var id=takeOpenLeague(); if(id) routeToChat(id); };
window.onNotificationPermission=function(granted){
  if(granted){ syncPush(); toast('Notifications are on'); }
  else toast('Notifications are off. You can turn them on in Android settings.');
  if(session.state==='ready' && view==='chat' && $('#chatRoot')) refreshChat();
  else if(session.state==='ready' && !sheets.length) render();
};

/* ---------- Firebase adapter ---------- */
function firebaseCloud(cfg){
  var F=window.FirebaseSDK;
  var app=F.initializeApp({apiKey:cfg.firebase.apiKey, authDomain:cfg.firebase.authDomain, projectId:cfg.firebase.projectId, appId:cfg.firebase.appId});
  var auth=F.initializeAuth(app,{persistence:F.indexedDBLocalPersistence});
  var db;
  try{ db=F.initializeFirestore(app,{localCache:F.persistentLocalCache({tabManager:F.persistentSingleTabManager()})}); }
  catch(e){ db=F.initializeFirestore(app,{}); }
  var DELETE={__delete:true};
  function emailOf(u){ return u+'@'+cfg.firebase.projectId+'.firebaseapp.com'; }
  function conv(up){ var o={}; Object.keys(up).forEach(function(k){ o[k]=(up[k]===DELETE)?F.deleteField():up[k]; }); return o; }
  function withId(s){ return s.exists() ? Object.assign({id:s.id}, s.data()) : null; }
  var apiBase=String(cfg.apiUrl).replace(/\/+$/,'');
  return {
    DELETE:DELETE,
    onAuth:function(cb){ return F.onAuthStateChanged(auth,function(u){ cb(u?{uid:u.uid}:null); }); },
    signIn:function(username,pw){ return F.signInWithEmailAndPassword(auth, emailOf(username), pw); },
    signOut:function(){
      return F.signOut(auth).then(function(){ return F.terminate(db); }).then(function(){ return F.clearIndexedDbPersistence(db); })
        .catch(function(){}).then(function(){ location.reload(); });
    },
    changePassword:function(current,next){
      var u=auth.currentUser; if(!u) return Promise.reject({code:'auth/no-user'});
      var first=current ? F.reauthenticateWithCredential(u, F.EmailAuthProvider.credential(u.email,current)) : Promise.resolve();
      return first.then(function(){ return F.updatePassword(u,next); });
    },
    markPasswordChanged:function(uid){ return F.updateDoc(F.doc(db,'users',uid),{mustChangePassword:false, passwordChangedAt:F.serverTimestamp()}); },
    watchProfile:function(uid,cb,err){ return F.onSnapshot(F.doc(db,'users',uid),function(s){ cb(s.exists()?s.data():null); },err); },
    getLeague:function(id){ return F.getDoc(F.doc(db,'leagues',id)).then(withId); },
    listAllLeagues:function(){ return F.getDocs(F.collection(db,'leagues')).then(function(q){ return q.docs.map(withId); }); },
    watchLeague:function(id,cb,err){ return F.onSnapshot(F.doc(db,'leagues',id),function(s){ cb(withId(s)); },err); },
    watchContacts:function(id,cb,err){ return F.onSnapshot(F.doc(db,'leagues',id,'private','contacts'),function(s){ cb(s.exists()?s.data():{}); },err); },
    updateLeague:function(id,up){ var u=conv(up); u.updatedAt=F.serverTimestamp(); return F.updateDoc(F.doc(db,'leagues',id),u); },
    updateContacts:function(id,up){ return F.setDoc(F.doc(db,'leagues',id,'private','contacts'), conv(up), {merge:true}); },
    watchMessages:function(lid,cb,err){
      var q=F.query(F.collection(db,'leagues',lid,'messages'), F.orderBy('createdAt','desc'), F.limit(60));
      return F.onSnapshot(q,{includeMetadataChanges:true},function(s){
        cb(s.docs.map(function(d){ var x=d.data({serverTimestamps:'estimate'})||{}, c=x.createdAt;
          x.t=(c && c.toMillis) ? c.toMillis() : Date.now(); x.id=d.id; x.pending=d.metadata.hasPendingWrites; return x; }));
      },err);
    },
    sendMessage:function(lid,m){
      var ref=F.doc(F.collection(db,'leagues',lid,'messages'));
      return F.setDoc(ref, Object.assign({}, m, {createdAt:F.serverTimestamp(), deleted:false})).then(function(){ return ref.id; });
    },
    updateMessage:function(lid,mid,up){ return F.updateDoc(F.doc(db,'leagues',lid,'messages',mid), up); },
    setMuted:function(uid,lid,on){ var u={}; u['muted.'+lid]=on?true:F.deleteField(); return F.updateDoc(F.doc(db,'users',uid),u); },
    setDevice:function(uid,devId,token,drop){
      var u={}; u['devices.'+devId]={token:token, platform:'android', updatedAt:F.serverTimestamp()};
      if(drop) u['devices.'+drop]=F.deleteField();
      return F.updateDoc(F.doc(db,'users',uid),u);
    },
    removeDevice:function(uid,devId){ var u={}; u['devices.'+devId]=F.deleteField(); return F.updateDoc(F.doc(db,'users',uid),u); },
    idToken:function(){ var u=auth.currentUser; return u ? u.getIdToken() : Promise.reject(new Error('signed out')); },
    setupStatus:function(){
      return fetch(apiBase+'/v1/setup-status',{credentials:'omit', cache:'no-store'})
        .then(function(r){ return r.ok ? r.json() : {open:false}; }).then(function(d){ return d && d.open===true; }).catch(function(){ return false; });
    },
    api:function(action,body,noAuth){
      var u=auth.currentUser;
      var tok=(noAuth||!u) ? Promise.resolve(null) : u.getIdToken();
      return tok.then(function(t){
        var h={'Content-Type':'application/json'}; if(t) h.Authorization='Bearer '+t;
        return fetch(apiBase+'/v1/'+action,{method:'POST', headers:h, body:JSON.stringify(body||{}), credentials:'omit', cache:'no-store'});
      }).then(function(r){
        return r.json().catch(function(){ return {}; }).then(function(d){
          if(!r.ok){ var e=new Error(d.message||d.error||('Error '+r.status)); e.code=d.error; e.status=r.status; throw e; }
          return d;
        });
      });
    }
  };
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
  S.fixtures=fixtures; S.byes=byes; L.closed=false; save();
  return true;
}

/* ---------- standings ---------- */
function standings(){
  var rows={}, L=S.league;
  S.teams.forEach(function(t){ rows[t.id]={team:t,P:0,W:0,D:0,L:0,GF:0,GA:0,Pts:0,form:[]}; });
  leagueFixtures().filter(isPlayed).sort(sortFix).forEach(function(f){   // knockout matches don't count for the table
    var h=rows[f.homeId], a=rows[f.awayId]; if(!h||!a) return;
    var hg=+f.homeGoals, ag=+f.awayGoals;
    h.P++; a.P++; h.GF+=hg; h.GA+=ag; a.GF+=ag; a.GA+=hg;
    if(hg>ag){ h.W++; a.L++; h.Pts+=+L.ptsWin; h.form.push('W'); a.form.push('L'); }
    else if(hg<ag){ a.W++; h.L++; a.Pts+=+L.ptsWin; a.form.push('W'); h.form.push('L'); }
    else { h.D++; a.D++; h.Pts+=+L.ptsDraw; a.Pts+=+L.ptsDraw; h.form.push('D'); a.form.push('D'); }
  });
  var st=Object.keys(rows).map(function(k){ var r=rows[k]; r.GD=r.GF-r.GA; r.form=r.form.slice(-5); return r; })
    .sort(function(x,y){ return y.Pts-x.Pts || y.GD-x.GD || y.GF-x.GF || x.team.name.localeCompare(y.team.name); });
  // two teams level on everything: the matches between them decide
  for(var i=0;i<st.length-1;i++){
    if(!st[i].P || !sameRecord(st[i],st[i+1]) || (i>0 && sameRecord(st[i-1],st[i])) || (i+2<st.length && sameRecord(st[i+1],st[i+2]))) continue;
    if(headToHead(st[i].team.id, st[i+1].team.id)>0){ var t=st[i]; st[i]=st[i+1]; st[i+1]=t; }
  }
  return st;
}
function topScorers(){
  var tally={};
  S.fixtures.forEach(function(f){ if(!isPlayed(f)) return; var g=f.goals||{}; Object.keys(g).forEach(function(mid){ tally[mid]=(tally[mid]||0)+(+g[mid]||0); }); });
  return Object.keys(tally).filter(function(id){return tally[id]>0 && member(id);})
    .map(function(id){ return {m:member(id), goals:tally[id]}; }).sort(function(a,b){ return b.goals-a.goals || a.m.name.localeCompare(b.m.name); });
}
function teamRecord(id){ var r=standings().filter(function(x){return x.team.id===id;})[0]; return r||{P:0,W:0,D:0,L:0,GF:0,GA:0,Pts:0,GD:0,form:[]}; }
function position(id){ var s=standings(); for(var i=0;i<s.length;i++) if(s[i].team.id===id) return i+1; return '-'; }

/* ---------- tournament formats: league only, league + final, league + top-4 play-offs ----------
   Knockout matches have fixed ids, so two admins saving at the same moment can never create a match
   twice, and an older app version that doesn't know them can't lose which match is which. */
var FORMATS={
  league:{name:'League only', icon:'🏅', text:'Everyone plays the league matches. The team at the top of the table wins.'},
  final:{name:'League + final', icon:'🏆', text:'After the league matches, the top 2 play a final for the championship.'},
  playoffs:{name:'League + semi-finals + final', icon:'⚔️', text:'After the league matches, the top 4 go through. 1st plays 2nd and the winner is in the final. The loser gets a second chance against the winner of 3rd v 4th.'}
};
var KO={
  KOSF1:{name:'Semi-final 1', plan:'1st v 2nd · winner goes to the final'},
  KOEL:{name:'Eliminator', plan:'3rd v 4th · loser is out'},
  KOSF2:{name:'Semi-final 2', plan:'Loser of Semi-final 1 v winner of the Eliminator'},
  KOFINAL:{name:'Final', plan:'Winner of Semi-final 1 v winner of Semi-final 2'}
};
function isKO(f){ return KO.hasOwnProperty(f.id); }
function leagueFixtures(){ return S.fixtures.filter(function(f){ return !isKO(f); }); }
function koFixtures(){ return S.fixtures.filter(isKO); }
function koPlayed(){ return koFixtures().some(isPlayed); }
// The play-offs need 4 teams. With fewer, the top 2 play a final instead.
function knockoutFormat(){
  var k=S.league.knockout;
  if(k==='playoffs' && S.teams.length<4 && !fixture('KOSF1')) k='final';
  return FORMATS.hasOwnProperty(k) ? k : 'league';
}
function koStages(){ var k=knockoutFormat(); return k==='playoffs' ? ['KOSF1','KOEL','KOSF2','KOFINAL'] : k==='final' ? ['KOFINAL'] : []; }
function koPlan(id){ return id==='KOFINAL' && knockoutFormat()==='final' ? '1st v 2nd in the table' : KO[id].plan; }
function roundLabel(f){ return isKO(f) ? KO[f.id].name : 'Round '+f.round; }
function roundTitle(r){
  var names=[], plain=false;
  S.fixtures.forEach(function(f){ if(f.round===r){ if(isKO(f)) names.push(f.id); else plain=true; } });
  names=Object.keys(KO).filter(function(id){ return names.indexOf(id)>=0; }).map(function(id){ return KO[id].name; });
  if(plain || !names.length) names.unshift('Round '+r);
  return names.join(' & ');
}
function winnerOf(f){
  if(!f || !isPlayed(f)) return null;
  if(+f.homeGoals!==+f.awayGoals) return +f.homeGoals>+f.awayGoals ? f.homeId : f.awayId;
  return f.penWinner===f.homeId || f.penWinner===f.awayId ? f.penWinner : null;
}
function loserOf(f){ var w=winnerOf(f); return w ? (w===f.homeId?f.awayId:f.homeId) : null; }
function penText(f){ return isKO(f) && isPlayed(f) && +f.homeGoals===+f.awayGoals && winnerOf(f) ? tname(winnerOf(f))+' won the shoot-out' : ''; }

function leagueAllPlayed(){ var l=leagueFixtures(); return S.teams.length>=2 && l.length>0 && l.every(isPlayed); }
// Finished: every match is played and everyone met everyone. If matches were cancelled or added by hand,
// an admin confirms that the league stage is over (league.closed).
function leagueDone(){
  if(!leagueAllPlayed()) return false;
  if(S.league.closed) return true;
  var need=(S.teams.length-1)*(S.league.format==='double'?2:1), n={};
  leagueFixtures().forEach(function(f){ n[f.homeId]=(n[f.homeId]||0)+1; n[f.awayId]=(n[f.awayId]||0)+1; });
  return S.teams.every(function(t){ return (n[t.id]||0)>=need; });
}
function sameRecord(x,y){ return x.Pts===y.Pts && x.GD===y.GD && x.GF===y.GF; }
// Matches between two level teams: >0 when b did better, 0 when still level.
function headToHead(a,b){
  var pa=0, pb=0, ga=0, gb=0;
  leagueFixtures().filter(isPlayed).forEach(function(f){
    var home=f.homeId===a && f.awayId===b; if(!home && !(f.homeId===b && f.awayId===a)) return;
    var x=home?+f.homeGoals:+f.awayGoals, y=home?+f.awayGoals:+f.homeGoals;
    ga+=x; gb+=y; if(x>y) pa+=3; else if(y>x) pb+=3; else { pa++; pb++; }
  });
  return (pb-pa) || (gb-ga);
}
// First place can't be separated: level on points, goals and the matches between them.
function firstPlaceTied(){
  var st=standings();
  if(st.length<2 || !sameRecord(st[0],st[1])) return false;
  return (st.length>2 && sameRecord(st[1],st[2])) || headToHead(st[0].team.id, st[1].team.id)===0;
}
/** The result of the tournament once it is decided: {champ, runner, order, final}, otherwise null. */
function outcome(){
  if(!S || S.teams.length<2) return null;
  var table=standings().map(function(r){ return r.team.id; }), top=[], fin=null;
  if(knockoutFormat()==='league'){
    if(!leagueDone() || (firstPlaceTied() && !S.league.closed)) return null;
  } else {
    fin=fixture('KOFINAL'); if(!winnerOf(fin)) return null;
    top=[winnerOf(fin), loserOf(fin), loserOf(fixture('KOSF2')), loserOf(fixture('KOEL'))].filter(function(id,i,a){ return id && team(id) && a.indexOf(id)===i; });
  }
  var order=top.concat(table.filter(function(id){ return top.indexOf(id)<0; }));
  return {champ:order[0], runner:order[1], order:order, final:fin};
}
function outcomeOf(state){ var keep=S; S=state; try{ return outcome(); } finally{ S=keep; } }

/** Adds the next knockout matches once they are known. League matches and anything already played are never touched. */
function advanceKnockout(){
  var stages=koStages(), made=[], frozen=koPlayed();
  if(!stages.length) return made;
  var lg=leagueFixtures(), lastRound=lg.reduce(function(m,f){ return Math.max(m,f.round); },0);
  var gap=Math.max(1, Number(S.league.daysBetween)||7), times=S.league.times, venue=S.league.venues[0]||'';
  function after(list){ var d=list.map(function(f){ return f&&f.date; }).filter(Boolean).sort().pop(), t=todayISO(); d=d?addDays(d,gap):t; return d<t?t:d; }
  function put(id, home, away, round, date, time){
    var f=fixture(id);
    if(f){ if(!isPlayed(f) && (f.homeId!==home || f.awayId!==away)){ f.homeId=home; f.awayId=away; } return; }
    S.fixtures.push({id:id, round:Math.min(999,round), date:date, time:time||'', venue:venue, homeId:home, awayId:away, homeGoals:null, awayGoals:null, status:'scheduled', goals:{}, note:''});
    made.push(KO[id].name);
  }
  // A later match whose teams are open again (an earlier result was cleared) goes back to "to be decided".
  function undo(id){ var f=fixture(id); if(f && !isPlayed(f)) S.fixtures=S.fixtures.filter(function(x){ return x.id!==id; }); }
  if(leagueDone() && !frozen){
    var s=standings().map(function(r){ return r.team.id; }), day=after(lg);
    if(stages.length===1) put('KOFINAL', s[0], s[1], lastRound+1, day, times[0]);
    else { put('KOSF1', s[0], s[1], lastRound+1, day, times[0]); put('KOEL', s[2], s[3], lastRound+1, day, times[1]||times[0]); }
  }
  if(stages.length>1){
    var sf1=fixture('KOSF1'), el=fixture('KOEL'), l1=loserOf(sf1), we=winnerOf(el);
    if(l1 && we) put('KOSF2', l1, we, sf1.round+1, after([sf1,el]), times[0]); else undo('KOSF2');
    var sf2=fixture('KOSF2'), w1=winnerOf(sf1), w2=winnerOf(sf2);
    if(w1 && w2) put('KOFINAL', w1, w2, sf1.round+2, after([sf2]), times[0]); else undo('KOFINAL');
  }
  return made;
}
/** Checks a format change, asks when it decides the winner, then removes knockout matches of the old format that weren't played. */
function changeFormat(k, then){
  if(!FORMATS.hasOwnProperty(k)) return;
  if(k===S.league.knockout){ then(); return; }
  if(koPlayed()){ toast('Knockout matches have already been played, so the format can’t change now'); return; }
  function run(){ S.fixtures=S.fixtures.filter(function(f){ return !isKO(f); }); then(); }
  if(k==='league' && leagueDone() && !firstPlaceTied()) confirmSheet('Finish as a league?', '<b>'+esc(standings()[0].team.name)+'</b> is top of the table and will be announced as the winner. Knockout matches that haven’t been played are removed.', 'Finish as a league', run);
  else run();
}
function formatOptions(sel){
  return Object.keys(FORMATS).map(function(k){ var x=FORMATS[k];
    return '<label class="fmt"><input type="radio" name="fmt" value="'+k+'" '+(k===sel?'checked':'')+'><span class="ic">'+x.icon+'</span><span class="grow"><b>'+x.name+'</b><span class="muted small">'+x.text+'</span></span></label>'; }).join('');
}
function pickedFormat(el){ var r=el.querySelector('input[name=fmt]:checked'); return r ? r.value : 'league'; }
function formatSheet(){
  openSheet('<h3>Tournament format</h3><p class="muted small" style="margin-top:-8px">You can change this at any time. Your league matches, schedule and results stay as they are; knockout matches are only added after the league matches.</p>'+
    formatOptions(S.league.knockout)+(S.teams.length<4?'<p class="muted small">Semi-finals need at least 4 teams. With fewer, the top 2 play a final.</p>':'')+
    '<div class="btns"><button class="btn primary grow" id="fmGo">Save</button><button class="btn" id="fmNo">Cancel</button></div>',function(el){
    el.querySelector('#fmNo').onclick=closeSheet;
    el.querySelector('#fmGo').onclick=function(){
      var k=pickedFormat(el);
      changeFormat(k, function(){ S.league.knockout=k; save(); closeAllSheets(); render(); toast('Format: '+FORMATS[k].name); });
    };
  });
}
/** A level knockout match needs a shoot-out winner before the result can be saved. */
function withShootout(f, hg, ag, done){
  if(!isKO(f) || hg!==ag){ delete f.penWinner; done(); return; }
  openSheet('<h3>Who won the shoot-out?</h3><p class="muted">'+esc(roundLabel(f))+' ended '+hg+'–'+ag+'. A knockout match needs a winner.</p>'+
    '<div class="btns"><button class="btn primary grow" data-w="'+esc(f.homeId)+'">'+esc(tname(f.homeId))+'</button><button class="btn primary grow" data-w="'+esc(f.awayId)+'">'+esc(tname(f.awayId))+'</button></div>',function(el){
    el.querySelectorAll('[data-w]').forEach(function(b){ b.onclick=function(){ closeSheet(); f.penWinner=b.dataset.w; done(); }; });
  });
}
function applyScore(id, r, lid, done){
  var f=fixture(id); if(!f || session.leagueId!==lid) return;
  withShootout(f, r.homeGoals, r.awayGoals, function(){
    var pen=f.penWinner, cur=fixture(id); if(!cur || session.leagueId!==lid) return;   // live data may have replaced it meanwhile
    cur.homeGoals=r.homeGoals; cur.awayGoals=r.awayGoals; cur.status='played'; if(!cur.goals) cur.goals={};
    if(pen) cur.penWinner=pen; else delete cur.penWinner;
    save(); done(); if(!sheets.length) render();
  });
}
/** Knockout matches still to be decided, shown in the schedule from the start. */
function knockoutPlanHTML(){
  var todo=koStages().filter(function(id){ return !fixture(id); });
  if(!todo.length) return '';
  return '<div class="roundhead"><b>After the league matches</b><span>'+esc(FORMATS[knockoutFormat()].name)+'</span></div>'+
    todo.map(function(id){ return '<div class="match tbd"><div class="meta"><span class="grow">'+(knockoutFormat()==='playoffs'&&id!=='KOSF1'&&id!=='KOEL'?'Teams known after the matches before it':'Teams known when the league ends')+'</span><span class="badge live">'+KO[id].name+'</span></div><div class="small">'+esc(koPlan(id))+'</div></div>'; }).join('');
}
/** Home: the winner, or what an admin has to do next to finish the tournament. */
function tournamentCard(){
  var o=outcome(), k=knockoutFormat(), h='';
  if(o){
    var said=chatMsgs.some(function(m){ return announcementKind(m)==='result'; });
    return '<div class="card champ" data-act="celebrate"><div class="row">'+cupSVG('gold',52)+'<div class="grow"><div class="muted small">Champions</div><div class="name">'+esc(tname(o.champ))+'</div><div class="muted small">Runners-up: '+esc(tname(o.runner))+'</div></div></div>'+
      (canEdit() ? '<div class="btns" style="margin-top:10px">'+(said?'':'<button class="btn sm primary" data-act="announce">Announce in chat</button>')+(k==='league'?'<button class="btn sm ghost" data-act="changeFormat">Add a final or semi-finals</button>':'')+'</div>' : '')+'</div>';
  }
  if(!canEdit() || !leagueAllPlayed()) return '';
  function box(title,text,btns){ return '<div class="card" style="border:1px solid var(--accent)"><b>'+title+'</b><div class="muted small">'+text+'</div><div class="btns" style="margin-top:10px">'+btns+'</div></div>'; }
  var other='<button class="btn sm ghost" data-act="changeFormat">Change format</button>';
  if(!leagueDone()) return box('All scheduled matches are played','Some teams played fewer matches than a full league. Is the league stage over?','<button class="btn sm primary" data-act="closeLeagueStage">Yes, finish the league stage</button>'+other);
  if(k==='league'){ var st=standings(); return box('First place is level', esc(st[0].team.name)+' and '+esc(st[1].team.name)+' are level on points, goals and the matches between them. Play a final, or accept the table as it is.','<button class="btn sm primary" data-act="changeFormat">Play a final</button><button class="btn sm ghost" data-act="closeLeagueStage">'+esc(st[0].team.name)+' wins</button>'); }
  if(!koFixtures().length) return box('The league matches are complete','Add the '+(k==='final'?'final':'semi-finals')+' to the schedule.','<button class="btn sm primary" data-act="startKnockout">Add knockout matches</button>'+other);
  return h;
}

/* ---------- winner announcement ---------- */
var RESULT_HEAD='🏆 TOURNAMENT RESULT', TROPHY_HEAD='🎉 CONGRATULATIONS', CELEBRATED_KEY='kickoff-celebrated';
function peopleOf(tid){ var mem=(session.doc&&session.doc.members)||{}; return Object.keys(mem).filter(function(u){ return memberName(u) && teamOfUid(u)===tid; }); }
function winnerLines(o){ return ['🥇 Champions: '+tname(o.champ), '🥈 Runners-up: '+tname(o.runner)]; }
function finalLine(f){ return f ? 'Final: '+tname(f.homeId)+' '+f.homeGoals+'–'+f.awayGoals+' '+tname(f.awayId)+(penText(f)?' ('+penText(f)+')':'') : ''; }
function resultAnnouncement(o){
  var mentions=['all'], end='\n\n@everyone Thanks for playing!';
  var text=[RESULT_HEAD+' · '+S.league.name].concat(winnerLines(o), finalLine(o.final)||[], '', 'Final positions').join('\n');
  o.order.some(function(id,i){
    var who=peopleOf(id).slice(0, 20-mentions.length), tags=who.map(function(u){ return '@'+memberName(u); }).join(', ');
    var line='\n'+(i+1)+'. '+tname(id), full=line+(tags?' – '+tags:'');
    if((text+full+end).length<=960){ text+=full; mentions=mentions.concat(who); return false; }
    if((text+line+end).length<=960){ text+=line; return false; }
    text+='\n…and '+(o.order.length-i)+' more in the table'; return true;
  });
  return {type:'text', text:text+end, mentions:mentions, status:'none'};
}
function trophyAnnouncement(o){
  var w=winnerLines(o), a=peopleOf(o.champ).slice(0,10), b=peopleOf(o.runner).slice(0,10);
  function tags(l){ return l.map(function(u){ return '@'+memberName(u); }).join(' '); }
  return {type:'text', text:[TROPHY_HEAD+'!', w[0], tags(a), w[1], tags(b)].filter(Boolean).join('\n').slice(0,1000), mentions:a.concat(b), status:'none'};
}
// An announcement is only shown as one when it matches the real result, so nobody can post a fake winner.
function announcementKind(m){
  if(!m || m.type!=='text' || m.deleted) return '';
  var kind=m.text.indexOf(RESULT_HEAD)===0 ? 'result' : m.text.indexOf(TROPHY_HEAD)===0 ? 'trophy' : '';
  var o=kind && outcome(); if(!o) return '';
  var lines=m.text.split('\n');
  return winnerLines(o).every(function(l){ return lines.indexOf(l)>=0; }) ? kind : '';
}
var announcing=false;
function announceWinner(){
  var o=outcome(); if(!o || !canEdit() || announcing) return;
  var lid=session.leagueId, second=trophyAnnouncement(o); announcing=true;
  postMessage(resultAnnouncement(o)).then(function(){ if(session.leagueId===lid) return postMessage(second); })
    .then(function(){ announcing=false; }, function(){ announcing=false; });
}
function cupSVG(kind,size){
  var c=kind==='gold' ? ['#ffd54a','#e0a100','#fff3b0','1'] : ['#dfe7ee','#93a4b3','#ffffff','2'];
  return '<svg class="cup" width="'+size+'" height="'+size+'" viewBox="0 0 64 64" aria-hidden="true"><path d="M14 10H6v6c0 8 5 13 12 14M50 10h8v6c0 8-5 13-12 14" fill="none" stroke="'+c[1]+'" stroke-width="4"/>'+
    '<path d="M14 6h36v16c0 11-7 19-18 19S14 33 14 22z" fill="'+c[0]+'"/><path d="M19 10h5v14c0 5 2 8 4 10-6-2-9-7-9-13z" fill="'+c[2]+'" opacity=".75"/>'+
    '<path d="M29 40h6v9h-6z" fill="'+c[1]+'"/><path d="M20 49h24v8H20z" fill="'+c[1]+'"/><text x="34" y="29" text-anchor="middle" font-size="17" font-weight="800" fill="#0b2e22">'+c[3]+'</text></svg>';
}
function confettiHTML(n){
  var h='', cols=['#c6f432','#ffd54a','#ff6b6b','#5cc8ff','#ffffff','#c58bff'];
  for(var i=0;i<n;i++) h+='<i style="left:'+((i*37)%100)+'%;background:'+cols[i%6]+';animation-delay:'+((i*13)%24)/10+'s;animation-duration:'+(2.4+((i*7)%16)/10)+'s"></i>';
  return '<div class="confetti" aria-hidden="true">'+h+'</div>';
}
function namesOf(tid){ return peopleOf(tid).map(memberName).filter(function(n){ return n.toLowerCase()!==tname(tid).toLowerCase(); }).join(', '); }
function positionsHTML(o){
  var mine=myTeamId();
  return '<div class="positions">'+o.order.map(function(id,i){ var n=namesOf(id);
    return '<div class="pos'+(id===mine?' me':'')+'"><b>'+(['🥇','🥈','🥉'][i]||(i+1))+'</b>'+dot(team(id))+'<span class="grow">'+esc(tname(id))+(n?'<span class="muted small"> · '+esc(n)+'</span>':'')+'</span></div>'; }).join('')+'</div>';
}
function announcementHTML(m, kind){
  var o=outcome(), id=esc(m.id);
  if(kind==='trophy') return '<div class="announce trophy" data-act="celebrate" data-id="'+id+'">'+confettiHTML(18)+'<div class="cups"><div>'+cupSVG('gold',84)+'<b>'+esc(tname(o.champ))+'</b><span class="small">Champions</span><span class="muted small">'+esc(namesOf(o.champ))+'</span></div>'+
    '<div class="second">'+cupSVG('silver',62)+'<b>'+esc(tname(o.runner))+'</b><span class="small">Runners-up</span><span class="muted small">'+esc(namesOf(o.runner))+'</span></div></div><div class="muted small">Tap to celebrate 🎉 · '+esc(chatTime(m.t))+'</div></div>';
  return '<div class="announce" data-act="msgMenu" data-id="'+id+'"><div class="ttl">🏆 Tournament result</div><div class="big">'+esc(tname(o.champ))+' are the champions!</div>'+(o.final?'<div class="small">'+esc(finalLine(o.final))+'</div>':'')+
    positionsHTML(o)+'<div class="small"><b class="mention">@everyone</b> Thanks for playing!</div><div class="muted small">'+esc(m.name)+' · '+(m.pending?'Sending…':esc(chatTime(m.t)))+'</div></div>';
}
function celebrate(){
  var o=outcome(); if(!o) return;
  var bd=document.createElement('div'); bd.className='celebrate';
  bd.innerHTML=confettiHTML(60)+'<div class="inner" role="dialog" aria-label="Tournament result"><div class="muted">'+esc(S.league.name)+' '+esc(S.league.season)+'</div>'+
    '<div class="gold"><div class="shine">'+cupSVG('gold',150)+'</div><div class="lead">Champions</div><div class="who">'+esc(tname(o.champ))+'</div><div class="muted">'+esc(namesOf(o.champ))+'</div></div>'+
    '<div class="silver">'+cupSVG('silver',64)+'<div><div class="small">Runners-up</div><b>'+esc(tname(o.runner))+'</b></div></div>'+
    (o.final?'<div class="muted small fin">'+esc(finalLine(o.final))+'</div>':'')+'<button class="btn primary">Close</button></div>';
  bd.addEventListener('click',function(){ if(sheets[sheets.length-1]===bd) closeSheet(); });
  document.body.appendChild(bd); sheets.push(bd);
}
// Once per person and result: play the celebration when the announcement is in the chat.
function maybeCelebrate(){
  if(session.state!=='ready' || !S || sheets.length || !session.user) return;
  if(!chatMsgs.some(function(m){ return announcementKind(m)==='result'; })) return;
  var ta=$('#chatText'); if(ta && document.activeElement===ta) return;
  var o=outcome(), key=session.user.uid+':'+session.leagueId, seen={};
  try{ seen=JSON.parse(localStorage.getItem(CELEBRATED_KEY)||'{}')||{}; }catch(e){}
  if(seen[key]===o.champ+o.runner) return;
  seen[key]=o.champ+o.runner;
  try{ localStorage.setItem(CELEBRATED_KEY, JSON.stringify(seen)); }catch(e){}
  celebrate();
}

/* ---------- reuse teams, players and logins from earlier tournaments ---------- */
function sameName(a,b){ return String(a||'').trim().toLowerCase()===String(b||'').trim().toLowerCase(); }
function loadEarlier(){
  var here=session.leagueId, mem=(session.doc&&session.doc.members)||{};
  var leagues=isSuper() ? Cloud.listAllLeagues() : Promise.all((session.profile.leagues||[]).map(function(id){ return Cloud.getLeague(id).catch(function(){ return null; }); }));
  function stamp(d){ var t=d.updatedAt||d.createdAt; return t && t.toMillis ? t.toMillis() : (Number(t)||0); }
  return Promise.all([leagues, Cloud.api('users.list',{}).catch(function(){ return null; })]).then(function(res){
    var accounts=res[1] && Array.isArray(res[1].users) ? res[1].users : null, ok={}, used={}, teams=[];
    (accounts||[]).forEach(function(u){ if(!u.disabled) ok[u.uid]=1; });
    (res[0]||[]).filter(function(d){ return d && d.id!==here; }).sort(function(a,b){ return stamp(b)-stamp(a); }).forEach(function(d){
      var st; try{ st=docToState(d,{}); }catch(e){ return; }
      var people=Object.keys(d.members||{}).map(function(u){ var m=d.members[u]||{}; return {uid:u, name:cleanStr(m.displayName||m.username,50), username:cleanStr(m.username,20), admin:m.role==='admin', playerId:m.playerId||null}; });
      st.teams.forEach(function(t){
        var players=st.members.filter(function(p){ return p.teamId===t.id; });
        var mine=people.filter(function(p){
          if(used[p.uid] || (accounts && !ok[p.uid])) return false;
          return p.playerId ? players.some(function(x){ return x.id===p.playerId; }) : (sameName(p.name,t.name) || sameName(p.username,t.name));
        });
        mine.forEach(function(p){ used[p.uid]=1; });
        var had=teams.filter(function(x){ return sameName(x.team.name,t.name); })[0];
        if(had){ mine.forEach(function(p){ p.playerId=null; had.people.push(p); }); return; }   // the newest version of a team wins
        teams.push({team:t, players:players, people:mine, leagueId:d.id, from:cleanStr(d.name,50)||'League'});
      });
    });
    teams=teams.filter(function(x){
      x.people=x.people.filter(function(p){ return !mem[p.uid]; });
      x.here=S.teams.filter(function(t){ return sameName(t.name,x.team.name); })[0]||null;
      return !x.here || x.people.length;
    });
    var others=(accounts||[]).filter(function(u){ return !u.disabled && u.role!=='superadmin' && !mem[u.uid] && !used[u.uid]; })
      .map(function(u){ return {uid:u.uid, name:cleanStr(u.displayName||u.username,50), username:cleanStr(u.username,20), admin:false, playerId:null}; });
    return {teams:teams, others:others};
  });
}
function reuseSheet(){
  var lid=session.leagueId, data=null;
  var sh=openSheet('<h3>Choose teams and players</h3><p class="muted small" style="margin-top:-8px">From your earlier tournaments. They keep the same username and password, and this tournament appears in their app. No new logins to share.</p>'+
    '<input class="in search" id="ruQ" placeholder="Search teams and people"><div id="ruList"><div class="empty"><div class="spinner"></div></div></div>'+
    '<div class="btns"><button class="btn primary grow" id="ruGo" disabled>Add</button><button class="btn" id="ruNo">Skip</button></div>');
  function count(){ var n=sh.querySelectorAll('[data-ru]:checked').length, b=sh.querySelector('#ruGo'); b.disabled=!n; b.textContent=n?'Add '+n+' selected':'Add'; }
  function rowHTML(key,av,title,sub,find){ return '<label class="item" data-find="'+esc(find.toLowerCase())+'"><input type="checkbox" data-ru="'+key+'">'+av+'<div class="grow"><b>'+title+'</b><div class="muted small">'+sub+'</div></div></label>'; }
  sh.querySelector('#ruNo').onclick=closeSheet;
  loadEarlier().then(function(d){
    data=d;
    var h='';
    if(d.teams.length) h+='<div class="row between"><h2>Teams ('+d.teams.length+')</h2><button class="btn sm ghost" id="ruAll">Select all</button></div><div class="list">'+d.teams.map(function(x,i){
      var logins=x.people.map(function(p){ return '@'+p.username; });
      return rowHTML('t'+i, avatar(x.team), esc(x.team.name), (x.here?'Already in this tournament':x.players.length+' player'+(x.players.length===1?'':'s'))+' · '+(logins.length?'login '+esc(logins.join(', ')):'no login yet')+' · '+esc(x.from), x.team.name+' '+logins.join(' ')+' '+x.people.map(function(p){return p.name;}).join(' '));
    }).join('')+'</div>';
    if(d.others.length) h+='<h2>Other people with a login ('+d.others.length+')</h2><label class="row small" style="gap:8px;margin:0 2px 10px"><input type="checkbox" id="ruMk" checked> <span>Also add a team with their name</span></label><div class="list">'+d.others.map(function(u,i){
      return rowHTML('p'+i, '<div class="avatar" style="background:#1e5a3c">'+esc(initials(u.name))+'</div>', esc(u.name), '@'+esc(u.username), u.name+' '+u.username); }).join('')+'</div>';
    sh.querySelector('#ruList').innerHTML=h||'<div class="card muted small">No teams or people from earlier tournaments yet. Add teams first; next time you can pick them here.</div>';
    var all=sh.querySelector('#ruAll'); if(all) all.onclick=function(){ var b=sh.querySelectorAll('[data-ru^=t]'), on=[].some.call(b,function(x){ return !x.checked; }); b.forEach(function(x){ x.checked=on; }); count(); };
  },function(){ sh.querySelector('#ruList').innerHTML='<div class="card muted small">Could not load your earlier tournaments. Check your connection and try again.</div>'; });
  sh.addEventListener('change',function(e){ if(e.target.dataset && e.target.dataset.ru) count(); });
  sh.querySelector('#ruQ').oninput=function(){ var q=this.value.trim().toLowerCase(); sh.querySelectorAll('[data-find]').forEach(function(r){ r.classList.toggle('hidden', !!q && r.dataset.find.indexOf(q)<0); }); };
  sh.querySelector('#ruGo').onclick=function(){
    var btn=this, mk=sh.querySelector('#ruMk'), teams=[], people=[];
    sh.querySelectorAll('[data-ru]:checked').forEach(function(c){ var i=+c.dataset.ru.slice(1); if(c.dataset.ru.charAt(0)==='t') teams.push(data.teams[i]); else people.push(data.others[i]); });
    busy(btn,'Adding…');
    addFromEarlier(lid, teams, people, !!(mk && mk.checked), function(i,n){ btn.textContent='Adding '+i+' of '+n+'…'; }).then(function(r){
      if(session.leagueId!==lid) return;
      closeAllSheets(); go('teams');
      if(r.failed.length) openSheet('<h3>Some people weren’t added</h3><p class="muted">'+r.failed.map(function(f){ return '<b>'+esc(f.name)+'</b>: '+esc(f.why); }).join('<br>')+'</p><p class="muted small">Their teams are in. To try again, open <b>Stats</b> and tap <b>Add from earlier tournaments</b>.</p>');
      else toast((r.teams?r.teams+' team'+(r.teams===1?'':'s')+' added':'Done')+(r.people?' · '+r.people+' '+(r.people===1?'person has':'people have')+' access':''));
    });
  };
}
function contactsOnce(id){
  return new Promise(function(res){
    var stop=null, done=false;
    function end(c){ if(done) return; done=true; setTimeout(function(){ if(stop) stop(); },0); res(c||{}); }
    setTimeout(function(){ end({}); },6000);
    stop=Cloud.watchContacts(id, end, function(){ end({}); });
  });
}
function addFromEarlier(lid, teams, people, makeTeams, progress){
  var src=teams.map(function(x){ return x.leagueId; }).filter(function(id,i,a){ return a.indexOf(id)===i; });
  return Promise.all(src.map(contactsOnce)).then(function(cs){
    var phones={}, jobs=[], added=0, failed=[], n=0;
    cs.forEach(function(c){ Object.keys(c).forEach(function(k){ if(typeof c[k]==='string') phones[k]=c[k]; }); });
    if(session.leagueId!==lid || !canEdit()) return {teams:0, people:0, failed:failed};
    var taken={}; S.teams.concat(S.members,S.fixtures).forEach(function(x){ taken[x.id]=1; });
    function newId(old){ var id=old && !taken[old] ? old : uid(); taken[id]=1; return id; }
    function addTeam(t){ var x={id:newId(t.id), name:t.name, short:t.short||'', color:t.color||COLORS[S.teams.length%COLORS.length]}; S.teams.push(x); added++; return x; }
    function addPlayer(tid,p){ var m={id:newId(p.id), teamId:tid, name:p.name, number:p.number||'', position:p.position||'Midfielder', role:p.role||'Player', phone:cleanPhone(phones[p.id]||'')}; S.members.push(m); return m.id; }
    // Every login is linked to a player of its team: that's how the app knows whose match and whose win it is.
    function linkFor(tid,p,map){
      if(p.playerId && map[p.playerId]) return map[p.playerId];
      var free=teamMembers(tid).filter(function(m){ return sameName(m.name,p.name) && !accountForPlayer(m.id) && !jobs.some(function(j){ return j.playerId===m.id; }); })[0];
      return free ? free.id : addPlayer(tid,{name:p.name});
    }
    teams.forEach(function(x){
      var t=S.teams.filter(function(y){ return sameName(y.name,x.team.name); })[0], map={};
      if(!t){ t=addTeam(x.team); x.players.forEach(function(p){ map[p.id]=addPlayer(t.id,p); }); }
      x.people.forEach(function(p){ jobs.push({uid:p.uid, name:p.name, admin:p.admin, playerId:linkFor(t.id,p,map)}); });
    });
    people.forEach(function(p){
      var link=null;
      if(makeTeams){ var nm=cleanStr(p.name,40), t=S.teams.filter(function(y){ return sameName(y.name,nm); })[0]||addTeam({name:nm}); link=linkFor(t.id,p,{}); }
      jobs.push({uid:p.uid, name:p.name, admin:false, playerId:link});
    });
    save();
    return jobs.reduce(function(chain,j){
      return chain.then(function(){
        progress(++n, jobs.length);
        return Cloud.api('leagues.addMember',{leagueId:lid, uid:j.uid, role:j.admin && isSuper() ? 'admin' : 'member', playerId:j.playerId}).catch(function(e){ failed.push({name:j.name, why:apiError(e)}); });
      });
    }, Promise.resolve()).then(function(){ return {teams:added, people:jobs.length-failed.length, failed:failed}; });
  });
}
// The super admin runs the tournaments they create, so they are an admin of each one: @admins then always reaches someone.
var adminAdded={};
function ensureLeagueAdmin(){
  var lid=session.leagueId;
  if(!isSuper() || !lid || adminAdded[lid] || leagueAdmins().length) return;
  adminAdded[lid]=1;
  var m=(session.doc.members||{})[session.user.uid];
  Cloud.api('leagues.addMember',{leagueId:lid, uid:session.user.uid, role:'admin', playerId:(m&&m.playerId)||null}).catch(function(){ delete adminAdded[lid]; });
}
/* "You've been added to a new tournament" on Home */
var KNOWN_KEY='kickoff-known-leagues';
function knownLeagues(){ try{ var o=JSON.parse(localStorage.getItem(KNOWN_KEY)||'null'); return o && o.uid===session.user.uid && Array.isArray(o.ids) ? o.ids : null; }catch(e){ return null; } }
function keepKnown(ids){ try{ localStorage.setItem(KNOWN_KEY, JSON.stringify({uid:session.user.uid, ids:ids})); }catch(e){} }
function newTournamentBanner(){
  if(!session.profile || isSuper()) return '';
  var ids=session.profile.leagues||[], known=knownLeagues();
  if(!known){ keepKnown(ids); return ''; }
  if(known.indexOf(session.leagueId)<0){ known.push(session.leagueId); keepKnown(known); }
  var fresh=ids.filter(function(id){ return known.indexOf(id)<0; });
  if(!fresh.length) return '';
  return '<div class="card row" style="border:1px solid var(--accent)"><span style="font-size:22px">🏟️</span><div class="grow"><b>You’re in a new tournament</b><div class="muted small">Same login, nothing to set up.</div></div><button class="btn primary sm" data-act="'+(fresh.length===1?'pickLeague':'switchLeague')+'" data-id="'+esc(fresh[0])+'">Open</button></div>';
}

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
    '<div class="meta">'+(showRound&&!isKO(f)?'<span>R'+f.round+'</span>·':'')+'<span>'+esc(fmtDate(f.date))+'</span>'+(f.time?'·<span>'+esc(f.time)+'</span>':'')+
    (f.venue?'·<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(f.venue)+'</span>':'')+'<span class="grow"></span>'+(isKO(f)?'<span class="badge live">'+KO[f.id].name+'</span>':'')+badge+'</div>'+
    '<div class="teams"><div class="t">'+dot(h)+'<span>'+esc(h?h.name:'?')+'</span></div>'+
    '<div class="score '+(played?'':'vs')+'">'+(played? f.homeGoals+' – '+f.awayGoals : 'vs')+'</div>'+
    '<div class="t away"><span>'+esc(a?a.name:'?')+'</span>'+dot(a)+'</div></div>'+(penText(f)?'<div class="muted small" style="text-align:center;margin-top:5px">'+esc(penText(f))+'</div>':'')+'</div>';
}
function emptyBox(icon,text,btn){ return '<div class="empty"><div class="big">'+icon+'</div><div>'+text+'</div>'+(btn?'<div style="margin-top:14px">'+btn+'</div>':'')+'</div>'; }

/* ---------- views ---------- */
var views = {};
views.chat = chatView;
views.home = function(){
  var L=S.league, total=S.fixtures.length, played=S.fixtures.filter(isPlayed).length;
  var h=notifPromptHTML()+updateBanner()+newTournamentBanner()+tournamentCard()+'<div class="card hero"><div class="row between"><div class="grow"><div class="name">'+esc(L.name)+'</div><div class="muted small">Season '+esc(L.season)+' · '+(L.format==='double'?'Home & away':'Single round-robin')+' · '+FORMATS[knockoutFormat()].name+' · '+esc(roleLabel())+'</div></div>'+
    (canEdit()?'<button class="btn sm ghost" data-act="editLeague">Edit</button>':'')+'</div>'+
    '<div class="stats"><div class="stat"><b>'+S.teams.length+'</b><span class="muted small">Teams</span></div><div class="stat"><b>'+S.members.length+'</b><span class="muted small">Players</span></div><div class="stat"><b>'+played+'/'+total+'</b><span class="muted small">Played</span></div></div>'+
    '<div class="progress"><i style="width:'+(total?Math.round(played/total*100):0)+'%"></i></div></div>';
  var steps=[
    {done:S.league.name!=='My Football League', label:'Name your league & set match days', act:'editLeague'},
    {done:S.teams.length>=2, label:'Add at least 2 teams', act:'addTeam'},
    {done:S.members.length>0, label:'Add members to the teams', act:'addMember'},
    {done:S.fixtures.length>0, label:'Generate the match schedule', act:'generate'}
  ];
  if(canEdit() && steps.some(function(s){return !s.done;})){
    h+='<h2>Get started</h2><div class="list steps">'+steps.map(function(s,i){ return '<div class="item" data-act="'+s.act+'"><div class="check '+(s.done?'done':'')+'">'+(s.done?'✓':i+1)+'</div><div class="grow">'+s.label+'</div><span class="muted">›</span></div>'; }).join('')+'</div>';
    if(!S.teams.length) h+='<button class="btn block primary" style="margin-bottom:8px" data-act="reuse">Add teams from earlier tournaments</button><button class="btn block ghost" data-act="demo">Load a demo league to explore</button>';
  }
  var upcoming = S.fixtures.filter(function(f){return !isPlayed(f);}).sort(sortFix);
  if(upcoming.length){
    var nextDate = upcoming[0].date;
    var nextDay = upcoming.filter(function(f){return f.date===nextDate;});
    h+='<h2>Next matchday · '+esc(fmtDate(nextDate,true))+'</h2>'+nextDay.slice(0,6).map(function(f){return matchCard(f,true);}).join('');
    if(nextDay.length>6) h+='<button class="btn block ghost" data-act="tab" data-tab="fixtures">See all '+nextDay.length+' matches</button>';
  }
  var recent = S.fixtures.filter(isPlayed).sort(sortFix).reverse().slice(0,4);
  if(!canEdit() && !S.fixtures.length) h+='<div class="card muted small">The league admins haven’t published the schedule yet. It will appear here automatically.</div>';
  if(recent.length) h+='<h2>Latest results</h2>'+recent.map(function(f){return matchCard(f,true);}).join('');
  var st=standings();
  if(st.length && st[0].P>0){
    h+='<h2>Top of the table</h2><div class="card" data-act="tab" data-tab="table" style="cursor:pointer">'+st.slice(0,3).map(function(r,i){
      return '<div class="row" style="padding:6px 0"><b style="width:18px">'+(i+1)+'</b>'+dot(r.team)+'<span class="grow">'+esc(r.team.name)+'</span><span class="muted small">'+r.P+' pl</span><b style="color:var(--accent);width:34px;text-align:right">'+r.Pts+'</b></div>'; }).join('')+'</div>';
  }
  return h;
};
views.teams = function(){
  if(!S.teams.length) return emptyBox('🛡️', canEdit()?'No teams yet. Add the teams taking part in your league.':'No teams have been added yet.', canEdit()?'<button class="btn primary" data-act="addTeam">Add team</button> <button class="btn" data-act="reuse">Add from earlier tournaments</button>':'');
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
  var h='<div class="card hero"><div class="row">'+avatar(t,52)+'<div class="grow"><div class="name">'+esc(t.name)+'</div><div class="muted small">'+(S.fixtures.length?'Position '+position(t.id)+' · '+r.Pts+' pts':'No schedule yet')+'</div></div>'+(canEdit()?'<button class="btn sm ghost" data-act="editTeam" data-id="'+t.id+'">Edit</button>':'')+'</div>'+
    '<div class="rec" style="margin-top:12px"><span><b>'+r.P+'</b><i class="muted small">Played</i></span><span><b>'+r.W+'</b><i class="muted small">Won</i></span><span><b>'+r.D+'</b><i class="muted small">Drawn</i></span><span><b>'+r.L+'</b><i class="muted small">Lost</i></span><span><b>'+(r.GD>0?'+':'')+r.GD+'</b><i class="muted small">GD</i></span></div></div>';
  h+='<div class="row between"><h2>Players ('+mem.length+')</h2>'+(canEdit()?'<button class="btn sm" data-act="addMember" data-team="'+t.id+'">+ Add</button>':'')+'</div>';
  h+= mem.length ? '<div class="list">'+mem.map(memberRow).join('')+'</div>' : '<div class="card muted small">'+(canEdit()?'No players yet. Add players, captain and coach.':'No players listed yet.')+'</div>';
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
  var h='<div class="card hero"><div class="row"><div class="num" style="width:52px;height:52px;font-size:20px;border-radius:14px;background:'+esc(t?t.color:'#333')+'">'+esc(m.number||'–')+'</div><div class="grow"><div class="name">'+esc(m.name)+'</div><div class="muted small">'+esc(m.role||'Player')+' · '+esc(m.position||'')+'</div></div>'+(canEdit()?'<button class="btn sm ghost" data-act="editMember" data-id="'+m.id+'">Edit</button>':'')+'</div></div>';
  h+='<div class="card"><div class="kv"><span class="muted">Team</span><b data-act="openTeam" data-id="'+(t?t.id:'')+'" style="cursor:pointer">'+esc(t?t.name:'No team')+' ›</b></div>'+
    (m.phone?'<div class="kv"><span class="muted">Phone</span><a class="tel" href="tel:'+esc(m.phone.replace(/[^0-9+]/g,''))+'">'+esc(m.phone)+'</a></div>':'')+
    '<div class="kv"><span class="muted">Team matches played</span><b>'+apps+'</b></div><div class="kv" style="border:0"><span class="muted">Goals</span><b>'+goals+'</b></div></div>';
  if(canEdit()){
    var acct=accountForPlayer(m.id);
    h+= acct ? '<div class="card row" data-act="openPerson" data-uid="'+esc(acct.uid)+'" style="cursor:pointer"><span>🔑</span><div class="grow"><b>Has a login</b><div class="muted small">@'+esc(acct.username)+' · '+(acct.role==='admin'?'League admin':'Member')+'</div></div><span class="muted">›</span></div>'
             : '<button class="btn block ghost" data-act="createLogin" data-player="'+esc(m.id)+'">Create a login for '+esc(m.name.split(' ')[0])+'</button>';
  }
  h+='<div class="row between"><h2>'+esc(m.name.split(' ')[0])+'’s schedule</h2>'+(up.length?'<button class="btn sm" data-act="shareMember" data-id="'+m.id+'">Share</button>':'')+'</div>';
  h+= up.length? up.map(function(f){return matchCard(f,true);}).join('') : '<div class="card muted small">No upcoming matches for this member’s team.</div>';
  return h;
};
views.fixtures = function(){
  if(!S.fixtures.length){
    if(!canEdit()) return emptyBox('📅','No matches scheduled yet. They will appear here once an admin publishes the schedule.');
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
    rounds.map(function(r){return '<button class="chip '+(String(fixRound)===String(r)?'on':'')+'" data-act="round" data-r="'+r+'">'+(S.fixtures.some(function(f){ return f.round===r && isKO(f); })?esc(roundTitle(r)):'R'+r)+'</button>';}).join('')+'</div>';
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
      h+='<div class="roundhead"><b>'+esc(roundTitle(cur))+'</b><span>'+esc(dates.length?fmtDate(dates[0]):'')+' · '+pl+'/'+rf.length+' played</span></div>';
      if(byes.length && fixTeam==='all') h+='<div class="muted small" style="margin:-4px 2px 8px">Rest: '+esc(byes.join(', '))+'</div>';
    }
    h+=matchCard(f,false);
  });
  if(fixTeam==='all' && (fixRound==='all' || fixRound==='next')) h+=knockoutPlanHTML();
  if(canEdit()) h+='<div style="margin:18px 0 6px" class="btns"><button class="btn" data-act="changeFormat">Tournament format</button><button class="btn ghost" data-act="generate">Regenerate schedule</button><button class="btn ghost" data-act="addFixture">+ Add a match</button></div>';
  return h;
};
views.table = function(){
  if(S.teams.length<2) return emptyBox('🏆','The league table appears once you have teams.');
  var st=standings();
  var h='<div class="card" style="padding:6px 8px;overflow-x:auto"><table class="tbl"><thead><tr><th>#</th><th class="tn">Team</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr></thead><tbody>';
  st.forEach(function(r,i){
    h+='<tr class="'+(i===0&&r.P?'lead':'')+(r.P&&i<(koStages().length>1?4:koStages().length?2:0)?' q':'')+'" data-act="openTeam" data-id="'+r.team.id+'" style="cursor:pointer"><td>'+(i+1)+'</td><td class="tn"><div class="row" style="gap:7px">'+dot(r.team)+'<span style="max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(r.team.name)+'</span></div></td>'+
      '<td>'+r.P+'</td><td>'+r.W+'</td><td>'+r.D+'</td><td>'+r.L+'</td><td>'+(r.GD>0?'+':'')+r.GD+'</td><td class="pts">'+r.Pts+'</td></tr>';
  });
  var kos=Object.keys(KO).map(fixture).filter(Boolean);
  h+='</tbody></table></div>'+(kos.length?'<h2>Knockout matches</h2>'+kos.map(function(f){ return matchCard(f,false); }).join(''):'')+'<h2>Form (last 5)</h2><div class="card">';
  st.forEach(function(r){ h+='<div class="row" style="padding:5px 0">'+dot(r.team)+'<span class="grow small">'+esc(r.team.name)+'</span><div class="form">'+(r.form.length?r.form.map(function(x){return '<i class="'+x+'">'+x+'</i>';}).join(''):'<span class="muted small">–</span>')+'</div></div>'; });
  h+='</div><div class="muted small" style="margin:8px 2px">Win '+S.league.ptsWin+' pts · Draw '+S.league.ptsDraw+' pt · Ranked by points, goal difference, goals scored, then the matches between level teams.'+(koStages().length?' The top '+(koStages().length>1?4:2)+' go through to the '+(koStages().length>1?'semi-finals':'final')+'.':'')+' <a class="tel" href="#" data-act="shareTable">Share table</a></div>';
  return h;
};
views.more = function(){
  var ts=topScorers();
  var h='<h2 style="margin-top:4px">Top scorers</h2>';
  h+= ts.length ? '<div class="card">'+ts.slice(0,10).map(function(x,i){ var t=team(x.m.teamId); return '<div class="row" style="padding:6px 0" data-act="openMember" data-id="'+x.m.id+'"><b style="width:18px">'+(i+1)+'</b>'+dot(t)+'<span class="grow">'+esc(x.m.name)+' <span class="muted small">'+esc(t?t.name:'')+'</span></span><b style="color:var(--accent)">'+x.goals+'</b></div>'; }).join('')+'</div>'
    : '<div class="card muted small">Goal scorers appear here once you record them in match results.</div>';
  var played=S.fixtures.filter(isPlayed), goals=played.reduce(function(s,f){return s+(+f.homeGoals)+(+f.awayGoals);},0);
  h+='<div class="stats"><div class="stat"><b>'+played.length+'</b><span class="muted small">Matches played</span></div><div class="stat"><b>'+goals+'</b><span class="muted small">Goals</span></div><div class="stat"><b>'+(played.length?(goals/played.length).toFixed(1):'0')+'</b><span class="muted small">Goals / match</span></div></div>';
  if(canEdit()) h+=accessSection();
  if(canEdit()){
    h+='<h2>League & data</h2><div class="list">'+
      '<div class="item" data-act="editLeague"><span>⚙️</span><div class="grow">League settings<div class="muted small">Name, match days, times, venues, points</div></div><span class="muted">›</span></div>'+
      '<div class="item" data-act="changeFormat"><span>🏆</span><div class="grow">Tournament format<div class="muted small">'+FORMATS[S.league.knockout].name+' · change it at any time</div></div><span class="muted">›</span></div>'+
      '<div class="item" data-act="exportData"><span>💾</span><div class="grow">Back up this league<div class="muted small">Password-encrypted backup file</div></div><span class="muted">›</span></div>'+
      (isSuper()?'<div class="item" data-act="importData"><span>📥</span><div class="grow">Restore a backup into this league<div class="muted small">Replaces this league’s teams, players and matches</div></div><span class="muted">›</span></div>'+
        '<div class="item" data-act="deleteLeague"><span>🗑️</span><div class="grow">Delete this league<div class="muted small">Removes it for everyone</div></div><span class="muted">›</span></div>':'')+
      '</div>';
  }
  h+='<div class="row between"><h2>All players ('+S.members.length+')</h2>'+(canEdit()?'<button class="btn sm" data-act="addMember">+ Add</button>':'')+'</div>';
  h+='<input class="in search" id="memberSearch" placeholder="Search a player to see their schedule" value="'+esc(memberQuery)+'">';
  h+='<div class="list" id="memberList">'+memberListHTML()+'</div>';
  h+='<div class="muted small" style="text-align:center;margin:18px 0">KickOff Manager '+esc(appVersion())+' · signed in as @'+esc(session.profile?session.profile.username:'')+'</div>';
  return h;
};

function memberListHTML(){
  var q=memberQuery.toLowerCase();
  var ms=S.members.filter(function(m){ return !q || m.name.toLowerCase().indexOf(q)>=0 || tname(m.teamId).toLowerCase().indexOf(q)>=0; }).sort(function(a,b){return a.name.localeCompare(b.name);});
  return ms.length ? ms.slice(0,80).map(memberRow).join('') + (ms.length>80?'<div class="muted small">Showing 80 of '+ms.length+'. Refine the search.</div>':'') : '<div class="card muted small">No members found.</div>';
}
var TITLES={chat:'League chat',home:'KickOff Manager',teams:'Teams',fixtures:'Schedule',table:'League table',more:'Stats & access',team:'Team',member:'Player'};
function render(){
  var inApp = session.state==='ready' && !!S;
  document.body.classList.toggle('auth', !inApp);
  renderTopActions();
  document.body.classList.toggle('inchat', inApp && view==='chat');
  if(!(inApp && view==='chat')) document.body.classList.remove('typing');
  tellActiveChat();
  if(!inApp){ renderScreen(); return; }
  var cr=$('#chatRoot');
  if(view==='chat' && cr && cr.dataset.league===session.leagueId) refreshChat();
  else { $('#main').innerHTML = views[view](); if(view==='chat') mountChat(); }
  updateChatBadge();
  setTimeout(maybeCelebrate, 0);
  var tabView = {team:'teams',member:navStack.length?navStack[navStack.length-1].v:'more'}[view] || view;
  if(tabView==='team') tabView='teams';
  document.querySelectorAll('nav.tabs button').forEach(function(b){ b.classList.toggle('on', b.dataset.tab===tabView); });
  $('#title').textContent = view==='team'&&team(param) ? team(param).name : view==='member'&&member(param) ? member(param).name : view==='home' ? S.league.name : TITLES[view];
  $('#title').classList.toggle('switch', view==='home');
  $('#backBtn').classList.toggle('show', navStack.length>0);
  var fab=$('#fab'); fab.classList.toggle('hidden', !canEdit() || !(view==='teams'||view==='team'||(view==='fixtures'&&S.fixtures.length)));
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
function closeSheet(){ var s=sheets.pop(); if(s) s.remove(); if(!sheets.length && pendingRender){ pendingRender=false; render(); } else if(!sheets.length) setTimeout(maybeCelebrate, 0); }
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
    '<label class="f"><span>League matches</span><select class="in" id="lFormat"><option value="single" '+(L.format==='single'?'selected':'')+'>Play each team once</option><option value="double" '+(L.format==='double'?'selected':'')+'>Home & away (twice)</option></select></label></div>'+
    '<label class="f"><span>Tournament format</span><select class="in" id="lKo">'+Object.keys(FORMATS).map(function(k){ return '<option value="'+k+'" '+(k===L.knockout?'selected':'')+'>'+FORMATS[k].name+'</option>'; }).join('')+'</select></label>'+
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
        ptsWin:Math.max(0,parseInt(val(el,'#lWin'),10)||0), ptsDraw:Math.max(0,parseInt(val(el,'#lDraw'),10)||0), shuffle:el.querySelector('#lShuffle').checked, knockout:val(el,'#lKo'), closed:L.closed};
    }
    function preview(){
      var n=S.teams.length, d=read(); if(n<2){ el.querySelector('#lPreview').textContent='Add at least 2 teams to generate a schedule.'; return; }
      var nn=n%2?n+1:n, rounds=(nn-1)*(d.format==='double'?2:1), games=n*(n-1)/2*(d.format==='double'?2:1);
      var perRound=Math.floor(n/2), slots=Math.max(1,d.times.length)*Math.max(1,d.venues.length);
      var last=addDays(d.startDate,(rounds-1)*d.daysBetween);
      el.querySelector('#lPreview').innerHTML='📋 '+n+' teams → <b>'+rounds+' rounds</b>, <b>'+games+' matches</b> ('+perRound+' per round'+(n%2?', one team rests each round':'')+'). Last round on '+esc(fmtDate(last,true))+'.'+(d.knockout==='league'?'':' Then the '+(d.knockout==='final'||n<4?'final (top 2)':'semi-finals and final (top 4)')+'.')+
        (perRound>slots?' <span style="color:var(--draw)">Only '+slots+' slot'+(slots>1?'s':'')+' per day, so each round spreads over '+Math.ceil(perRound/slots)+' days.</span>':'');
    }
    el.querySelectorAll('input,select').forEach(function(i){ i.addEventListener('input',preview); i.addEventListener('change',preview); });
    preview();
    var sv=el.querySelector('#lSave'); if(sv) sv.onclick=function(){ var d=read(); changeFormat(d.knockout, function(){ S.league=d; save(); closeAllSheets(); render(); toast('Settings saved'); }); };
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
    var maxR=leagueFixtures().reduce(function(m,x){return Math.max(m,x.round);},0);
    f={id:null,round:Math.max(1,maxR),date:todayISO(),time:S.league.times[0]||'',venue:S.league.venues[0]||'',homeId:S.teams[0].id,awayId:S.teams[1].id,homeGoals:null,awayGoals:null,status:'scheduled',goals:{},note:''};
  }
  var hg=f.homeGoals==null?0:+f.homeGoals, ag=f.awayGoals==null?0:+f.awayGoals, goals=Object.assign({},f.goals||{});
  var status=f.status==='played'?'played':f.status;
  var teamOpts=function(sel){ return S.teams.slice().sort(function(a,b){return a.name.localeCompare(b.name);}).map(function(t){return '<option value="'+t.id+'" '+(t.id===sel?'selected':'')+'>'+esc(t.name)+'</option>';}).join(''); };
  openSheet('<h3>'+(isNew?'Add a match':esc(roundLabel(f))+(isKO(f)?'':' · Match'))+'</h3>'+
    (isNew?'<div class="grid2"><label class="f"><span>Home</span><select class="in" id="fHome">'+teamOpts(f.homeId)+'</select></label><label class="f"><span>Away</span><select class="in" id="fAway">'+teamOpts(f.awayId)+'</select></label></div>'+
      '<label class="f"><span>Round</span><input class="in" type="number" min="1" id="fRound" value="'+f.round+'"></label>':'')+
    '<label class="f"><span>Status</span><select class="in" id="fStatus"><option value="scheduled">Scheduled</option><option value="played">Played (enter score)</option><option value="postponed">Postponed</option></select></label>'+
    '<div id="scoreBox"><div class="scoreedit">'+
      '<div class="side"><div class="nm" id="hName"></div><div class="stepper"><button data-s="h-">−</button><b id="hg">'+hg+'</b><button data-s="h+">+</button></div></div>'+
      '<div class="side"><div class="nm" id="aName"></div><div class="stepper"><button data-s="a-">−</button><b id="ag">'+ag+'</b><button data-s="a+">+</button></div></div></div>'+
      (isKO(f)?'<label class="f hidden" id="fPenBox"><span>Level after full time. Who won the shoot-out?</span><select class="in" id="fPen"><option value="">Choose the winner</option>'+[f.homeId,f.awayId].map(function(t){ return '<option value="'+esc(t)+'" '+(f.penWinner===t?'selected':'')+'>'+esc(tname(t))+'</option>'; }).join('')+'</select></label>':'')+
      '<div id="scorers"></div></div>'+
    '<div class="grid2"><label class="f"><span>Date</span><input class="in" type="date" id="fDate" value="'+esc(f.date)+'"></label><label class="f"><span>Kick-off</span><input class="in" type="time" id="fTime" value="'+esc(/^\d\d:\d\d$/.test(f.time)?f.time:'')+'"></label></div>'+
    '<label class="f"><span>Venue</span><input class="in" id="fVenue" value="'+esc(f.venue)+'" list="venueList"><datalist id="venueList">'+S.league.venues.map(function(v){return '<option value="'+esc(v)+'">';}).join('')+'</datalist></label>'+
    '<label class="f"><span>Notes (referee, kit, etc.)</span><input class="in" id="fNote" value="'+esc(f.note||'')+'" maxlength="120"></label>'+
    '<div class="btns"><button class="btn primary grow" id="fSave">Save</button>'+(isNew?'':'<button class="btn" id="fShare">Share</button>'+(isKO(f)?'':'<button class="btn danger" id="fDel">Delete</button>'))+'</div>',
  function(el){
    var stSel=el.querySelector('#fStatus'); stSel.value=status;
    function homeId(){ return isNew? val(el,'#fHome') : f.homeId; }
    function awayId(){ return isNew? val(el,'#fAway') : f.awayId; }
    function drawScorers(){
      el.querySelector('#hName').textContent=tname(homeId()); el.querySelector('#aName').textContent=tname(awayId());
      el.querySelector('#hg').textContent=hg; el.querySelector('#ag').textContent=ag;
      el.querySelector('#scoreBox').style.display = stSel.value==='played'?'':'none';
      var pb=el.querySelector('#fPenBox'); if(pb) pb.classList.toggle('hidden', hg!==ag);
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
      var pen=isKO(f) && st==='played' && hg===ag ? val(el,'#fPen') : '';
      if(isKO(f) && st==='played' && hg===ag && !pen){ toast('Choose who won the shoot-out'); return; }
      var data={date:cleanDate(val(el,'#fDate')),time:cleanStr(val(el,'#fTime'),10),venue:cleanStr(val(el,'#fVenue'),40),note:cleanStr(val(el,'#fNote'),120),status:st,
        homeGoals: st==='played'?hg:null, awayGoals: st==='played'?ag:null, goals: st==='played'?cleanGoals:{}};
      if(isNew){ data.id=uid(); data.round=Math.max(1,parseInt(val(el,'#fRound'),10)||1); data.homeId=h; data.awayId=a; S.fixtures.push(data); toast('Match added'); }
      else { var cur=fixture(f.id); if(!cur){ closeSheet(); toast('That match no longer exists'); return; } Object.assign(cur,data); if(pen) cur.penWinner=pen; else delete cur.penWinner; toast(st==='played'?'Result saved':'Match updated'); }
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
  var s = (isPlayed(f) ? tname(f.homeId)+' '+f.homeGoals+'–'+f.awayGoals+' '+tname(f.awayId)+(penText(f)?' ('+penText(f)+')':'') : tname(f.homeId)+' vs '+tname(f.awayId));
  var meta=[f.time,f.venue].filter(Boolean).join(' @ ');
  if(full) return '⚽ '+(isKO(f)?KO[f.id].name+': ':'')+s+'\n📅 '+fmtDate(f.date,true)+(meta?'\n🕒 '+meta:'')+(f.status==='postponed'?'\n⚠️ Postponed':'')+(f.note?'\n📝 '+f.note:'');
  return (f.time?f.time+'  ':'')+s+(f.venue?'  ('+f.venue+')':'')+(f.status==='postponed'?' [POSTPONED]':'');
}
function scheduleText(list,title){
  var out='🏟️ '+S.league.name+' '+S.league.season+'\n'+title+'\n', cur=null;
  list.slice().sort(function(a,b){return a.round-b.round||sortFix(a,b);}).forEach(function(f){
    var key=roundLabel(f)+' · '+fmtDate(f.date);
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
function importData(mode){
  var asNew = mode==='newLeague';
  openSheet('<h3>'+(asNew?'Import a backup as a new league':'Restore backup')+'</h3><p class="muted small">'+(asNew?'Creates a new league in the cloud from a KickOff backup file, for example one from the offline version of the app.':'This replaces this league’s teams, players and matches with the backup.')+'</p>'+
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
        if(asNew){ closeAllSheets(); createLeagueFromBackup(clean); return; }
        function apply(){ clean.league.name=S.league.name; clean.league.season=S.league.season; S=clean; save({quiet:true}); closeAllSheets(); go('home'); toast('Backup restored: '+S.teams.length+' teams, '+S.members.length+' players'); }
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
  h+='<div class="item" data-act="privacyInfo"><span>🛡️</span><div class="grow">How your data is protected<div class="muted small">Who can see your league, and how it’s protected</div></div><span class="muted">›</span></div></div>';
  return h;
}
function privacyInfo(){
  var items = NATIVE ? [
    ['Where your data lives','League data is stored in your league’s Firebase project and synced over encrypted connections. The app can only contact Firebase and your league’s own server, and has no ads, analytics or trackers.'],
    ['Who can see what','Only people added to a league can see it. Only league admins can change it, and only they can see phone numbers. These rules are enforced on the server, not just in the app.'],
    ['Logins','Accounts are created by admins with a temporary password that must be replaced at first sign-in. Too many wrong passwords trigger a temporary block.'],
    ['On this phone','Signing out removes the league data cached on this phone. Other apps cannot read the app’s storage.'],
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
  var keepName=S?S.league.name:'Sunday Super League', keepSeason=S?S.league.season:'';
  S=blankState();
  S.league.name=keepName; S.league.season=keepSeason||S.league.season; S.league.startDate=addDays(todayISO(),-14); S.league.venues=['City Turf','Park Ground']; S.league.times=['08:00','10:00'];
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
  save({quiet:true}); go('home'); toast('Demo league loaded');
}

/* ---------- actions ---------- */
var actions={
  tab:function(d){ go(d.tab); },
  editLeague:function(){ if(needEdit()) leagueForm(false); },
  changeFormat:function(){ if(needEdit()) formatSheet(); },
  closeLeagueStage:function(){ if(!needEdit()) return; S.league.closed=true; save(); render(); },
  startKnockout:function(){ if(!needEdit()) return; save(); render(); },
  announce:function(){ if(needEdit()){ announceWinner(); toast('Posting the result in the chat'); } },
  celebrate:function(){ celebrate(); },
  reuse:function(){ if(needEdit()) reuseSheet(); },
  generate:function(){ if(!needEdit()) return; if(S.teams.length<2){ toast('Add at least 2 teams first'); teamForm(); return; } leagueForm(true); },
  addTeam:function(){ if(needEdit()) teamForm(); },
  editTeam:function(d){ if(needEdit()) teamForm(team(d.id)); },
  openTeam:function(d){ if(team(d.id)) go('team',d.id,true); },
  addMember:function(d){ if(needEdit()) memberForm(null,d.team||null); },
  editMember:function(d){ if(needEdit()) memberForm(member(d.id)); },
  openMember:function(d){ if(member(d.id)) go('member',d.id,true); },
  openFixture:function(d){ var f=fixture(d.id); if(!f) return; if(canEdit()) fixtureForm(f); else fixtureView(f); },
  addFixture:function(){ if(needEdit()) fixtureForm(null); },
  round:function(d){ fixRound=d.r; render(); },
  shareFixtures:function(){
    var list=S.fixtures.filter(function(f){ return (fixTeam==='all'||f.homeId===fixTeam||f.awayId===fixTeam) && (fixRound==='all'||(fixRound==='next'?!isPlayed(f):f.round===+fixRound)); });
    shareText('Schedule', scheduleText(list, fixTeam==='all'?'Match schedule':'Schedule for '+tname(fixTeam)));
  },
  shareTeam:function(d){ var list=S.fixtures.filter(function(f){return f.homeId===d.id||f.awayId===d.id;}); shareText('Schedule', scheduleText(list,'Schedule for '+tname(d.id))); },
  shareMember:function(d){ var m=member(d.id); var list=S.fixtures.filter(function(f){return !isPlayed(f)&&(f.homeId===m.teamId||f.awayId===m.teamId);}); shareText('Schedule', scheduleText(list,'Upcoming matches for '+m.name+' ('+tname(m.teamId)+')')); },
  shareTable:function(){ var st=standings(); shareText('Table','🏆 '+S.league.name+' – Table\n\n'+st.map(function(r,i){return (i+1)+'. '+r.team.name+' – '+r.Pts+' pts (P'+r.P+' W'+r.W+' D'+r.D+' L'+r.L+', GD '+(r.GD>0?'+':'')+r.GD+')';}).join('\n')); },
  exportData:function(){ if(needEdit()) exportData(); },
  importData:function(){ if(isSuper()) importData('replace'); },
  importAsLeague:function(){ if(isSuper()) importData('newLeague'); },
  privacyInfo:privacyInfo,
  demo:function(){ if(needEdit()) loadDemo(); },
  account:function(){ accountSheet(); },
  switchLeague:function(){ if(session.state==='ready') leagueSwitcher(); },
  pickLeague:function(d){ closeAllSheets(); openLeague(d.id); },
  newLeague:function(){ if(isSuper()) newLeagueSheet(); },
  deleteLeague:function(){ if(isSuper()) deleteLeagueSheet(); },
  manageUsers:function(){ if(isSuper()) manageUsersSheet(); },
  createLogin:function(d){ if(needEdit()) createLoginSheet({playerId:d.player||null}); },
  addExisting:function(){ if(needEdit()) addExistingSheet(); },
  openPerson:function(d){ if(canEdit()) personSheet(d.uid); },
  changePassword:function(){ changePasswordSheet(); },
  signOut:function(){ confirmSheet('Sign out?','You’ll need your username and password to sign in again.','Sign out',function(){ signOutNow(); }); },
  setupSuper:function(){ setupSheet(); },
  checkUpdate:function(){ closeAllSheets(); checkForUpdate(true).then(function(u){ if(u) installUpdateSheet(); }); },
  installUpdate:function(){ installUpdateSheet(); },
  sendChat:function(){ sendChat(); },
  mentionPick:function(){ var ta=$('#chatText'); if(ta) ta.blur(); mentionPicker(); },
  reportResult:function(){ var ta=$('#chatText'); if(ta) ta.blur(); reportResultSheet(); },
  msgMenu:function(d){ msgMenu(d.id); },
  applyReport:function(d){ applyReport(d.id); },
  dismissReport:function(d){ dismissReport(d.id); },
  disputeReport:function(d){ disputeSheet(d.id); },
  applyDispute:function(d){ applyDispute(d.id); },
  editDisputed:function(d){ editDisputed(d.id); },
  resolveDispute:function(d){ resolveDispute(d.id); },
  toggleMute:function(){ toggleMute(); },
  enableNotif:function(){ closeAllSheets(); if(notifStatus()==='granted'){ syncPush(); toast('Notifications are already on for this phone'); return; } try{ AndroidBridge.requestNotifications(); }catch(e){} },
  laterNotif:function(){ try{ localStorage.setItem(NOTIF_PROMPT_KEY, String(Date.now())); }catch(e){} if($('#chatTop')) $('#chatTop').innerHTML=chatTopHTML(); else render(); },
  retry:function(){ location.reload(); }
};
document.addEventListener('click',function(e){
  var tab=e.target.closest('nav.tabs button'); if(tab){ go(tab.dataset.tab); return; }
  var el=e.target.closest('[data-act]'); if(!el) return;
  var fn=actions[el.dataset.act]; if(fn){ e.preventDefault(); fn(el.dataset,el); }
});
$('#backBtn').onclick=function(){ window.appBack(); };
window.addEventListener('keydown',function(e){ if(e.key==='Escape') window.appBack(); });

boot();
})();
