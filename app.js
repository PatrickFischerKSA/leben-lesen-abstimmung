const API = "https://leben-lesen-fms.patrickoliverfischer.chatgpt.site/api";
const criteria = [
  ["content", "Inhalt und Denkanstösse", "Regt der Beitrag zum Nachdenken an und vermittelt er eine interessante Botschaft?"],
  ["creativity", "Kreativität und Originalität", "Wie einfallsreich und unverwechselbar ist der Beitrag?"],
  ["execution", "Gestaltung und Umsetzung", "Wie überzeugend und stimmig wurde die Idee umgesetzt?"],
  ["impact", "Wirkung auf das Publikum", "Fesselt, berührt oder begeistert der Beitrag?"]
];
const memoryStorage = new Map();
const safeStorage = storage => ({getItem(key){try{return storage().getItem(key) ?? memoryStorage.get(key) ?? null}catch{return memoryStorage.get(key) ?? null}},setItem(key,value){memoryStorage.set(key,value);try{storage().setItem(key,value)}catch{}},removeItem(key){memoryStorage.delete(key);try{storage().removeItem(key)}catch{}}});
const local = safeStorage(()=>window.localStorage), session = safeStorage(()=>window.sessionStorage);
const escapeHtml = value => String(value).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let adminBusy=false, adminGeneration=0;
let voteBusy=false, settingsDirty=false, stateFresh=null, activeView="vote", teamSignature="";
let state, selectedTeam, mode = "audience", juryToken = session.getItem("ll_jury_token") || "", adminToken = session.getItem("ll_admin_token") || "", adminData, podiumData, podiumSlide = 0, lastPodiumStep = -1;
const $ = id => document.getElementById(id);
const deviceId = (() => { let id=local.getItem("ll_device"); if(!id){id=crypto.randomUUID();local.setItem("ll_device",id)} return id; })();
const completed = () => {try{const data=JSON.parse(local.getItem(`ll_done_${mode}`)||"[]");return Array.isArray(data)?data:[]}catch{return []}};
const markCompleted = team => { const all=new Set(completed());all.add(team);local.setItem(`ll_done_${mode}`,JSON.stringify([...all])); };

class ApiError extends Error { constructor(message,status=0){super(message);this.status=status} }
async function api(path, options={}){
  const retryable = !options.method || options.method === "GET" || path === "/voting-vote";
  for(let attempt=0;attempt<(retryable?3:1);attempt++){
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),8000);
    let delay=0;
    try{
      const response=await fetch(API+path,{...options,signal:controller.signal,cache:"no-store",headers:{"content-type":"application/json",...(options.headers||{})}});
      let data;try{data=await response.json()}catch{throw new ApiError("Ungültige Serverantwort. Bitte erneut versuchen.",502)}
      if(response.ok){if(!data || typeof data!=="object" || data.error)throw new ApiError("Ungültige Serverantwort.",502);return data;}
      delay=Math.min(10000,Math.max(0,Number(response.headers.get("retry-after"))||0)*1000);
      throw new ApiError(data.error||"Anfrage fehlgeschlagen.",response.status);
    }catch(error){
      const transient=!error.status||[429,500,502,503,504].includes(error.status);
      if(!retryable||!transient||attempt===2)throw error.name==="AbortError"?new ApiError("Zeitüberschreitung. Deine Auswahl bleibt erhalten; bitte erneut speichern."):error;
    }finally{clearTimeout(timer)}
    await new Promise(resolve=>setTimeout(resolve,Math.max(delay,500*2**attempt)+Math.random()*500));
  }
}

let roundClock={serverNow:0,at:0}, roundPhase="", pendingStart=null, lastStateServerNow=0;
function syncRoundClock(data){if(Number.isFinite(data?.serverNow))roundClock={serverNow:data.serverNow,at:performance.now()};}
function serverTime(){return roundClock.serverNow?roundClock.serverNow+(performance.now()-roundClock.at):Date.now();}
function roundRemaining(data){return Math.max(0,Number(data?.roundEndsAt||0)-serverTime());}
function formatRoundTime(ms){const seconds=Math.max(0,Math.ceil(ms/1000));return `${String(Math.floor(seconds/60)).padStart(2,"0")}:${String(seconds%60).padStart(2,"0")}`;}
function updateRoundTimer(){
  const remaining=roundRemaining(state), running=remaining>0, expired=!!state?.roundEndsAt&&!running;
  $("round-time").textContent=state?.roundEndsAt?formatRoundTime(remaining):"–";
  $("round-timer-label").textContent=running?`Team ${state.activeTeam} · Restzeit`:expired?"Zeit abgelaufen":state?.activeTeam?"Noch nicht gestartet":"Keine Abstimmungsrunde";
  $("round-clock").classList.toggle("ending",running&&remaining<=15000);
  $("round-clock").classList.toggle("expired",expired);
  const phase=`${state?.roundId}:${running}`;
  if(phase!==roundPhase){roundPhase=phase;renderTeams();updateStatus();}
  const settings=adminData?.settings, adminRunning=roundRemaining(settings)>0;
  $("admin-round-time").textContent=settings?.roundEndsAt?formatRoundTime(roundRemaining(settings)):"01:30";
  $("admin-timer-state").textContent=adminRunning?`Team ${settings.activeTeam} läuft. Die Runde endet automatisch.`:settings?.roundEndsAt?"Zeit abgelaufen. Stimmen sind gesperrt. Runde schliessen, dann das nächste Werk wählen.":"Werk und Zugänge wählen, dann 90 Sekunden starten.";
  $("start-round").disabled=adminBusy||adminRunning||!adminData||!$("active-team").value||(!$("audience-open").checked&&!$("jury-open").checked);
  $("close-round").disabled=adminBusy||!adminData;
  for(const id of ["active-team","audience-open","jury-open","save-settings"])$(id).disabled=adminBusy||adminRunning;
}
function applyRoundReceipt(result, choices){
  syncRoundClock(result);lastStateServerNow=Number(result.serverNow||0);state={...(state||{}),teams:state?.teams||Object.fromEntries((adminData?.results||[]).map(row=>[row.team,row.title])),...choices,roundId:result.roundId||choices.roundId||"",roundEndsAt:Number(result.roundEndsAt||0)};
  if(adminData)adminData.settings={...adminData.settings,...choices,roundId:state.roundId,roundEndsAt:state.roundEndsAt};
  stateFresh=true;settingsDirty=false;$("active-team").value=choices.activeTeam||"";$("audience-open").checked=!!choices.audienceOpen;$("jury-open").checked=!!choices.juryOpen;renderTeams();updateStatus();updateRoundTimer();
}
async function startRound(){return adminMutation(async()=>{
  const choices={activeTeam:$("active-team").value,audienceOpen:$("audience-open").checked,juryOpen:$("jury-open").checked};
  const key=JSON.stringify(choices);if(!pendingStart||pendingStart.key!==key)pendingStart={key,operationId:crypto.randomUUID()};
  try{const result=await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({...choices,roundAction:"start",operationId:pendingStart.operationId})});
    if(result.ok!==true||!result.roundId||!Number.isFinite(result.roundEndsAt))throw new Error("Rundenstart wurde nicht bestätigt.");
    applyRoundReceipt(result,choices);pendingStart=null;
    message(result.roundEndsAt>serverTime()?`Team ${choices.activeTeam}: 90-Sekunden-Runde gestartet.`:"Dieser Rundenstart war bereits verarbeitet. Die Runde ist beendet.");
  }catch(e){message(`${e.message} Start nicht bestätigt: Regie aktualisieren; keine neue Runde ansagen.`,true)}
})}
async function closeRound(){return adminMutation(async()=>{
  const expectedRoundId=String(adminData?.settings?.roundId||"");
  try{const result=await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({roundAction:"close",expectedRoundId})});
    if(result.ok!==true)throw new Error("Schliessen wurde nicht bestätigt.");
    applyRoundReceipt(result,{activeTeam:"",audienceOpen:false,juryOpen:false,roundId:expectedRoundId});pendingStart=null;message("Runde geschlossen. Publikum und Jury sind gesperrt.");
  }catch(e){message(`${e.message} Schliessen nicht bestätigt: Regie aktualisieren.`,true)}
})}
let noticeTimer;
function message(text,error=false){clearTimeout(noticeTimer);const el=$("notice");el.textContent=text;el.hidden=!text;el.style.background=error?"#ff735d":"#38a996";if(text&&!error)noticeTimer=setTimeout(()=>el.hidden=true,6000)}
async function loadState(){const generation=adminGeneration;try{const next=await api("/voting-state");if(!next.teams||typeof next.audienceOpen!=="boolean"||typeof next.juryOpen!=="boolean")throw new Error("Ungültiger Status");if(generation!==adminGeneration||Number(next.serverNow||0)<lastStateServerNow)return;lastStateServerNow=Number(next.serverNow||0);syncRoundClock(next);state=next;local.setItem("ll_public_teams",JSON.stringify(next.teams));stateFresh=true;renderTeams();updateStatus();updateRoundTimer();}catch(e){stateFresh=false;if(!state){try{const teams=JSON.parse(local.getItem("ll_public_teams")||"null");if(teams&&Object.values(teams).every(title=>typeof title==="string")){state={teams};renderTeams()}}catch{}}updateStatus();}}
function updateStatus(){const open=mode==="jury"?state?.juryOpen:state?.audienceOpen;const el=$("event-status");el.textContent=stateFresh===null?"Status wird geladen":!stateFresh?"Verbindung unterbrochen – Auswahl bleibt erhalten":!state?.activeTeam?"Pause – kein Werk freigegeben":state.roundEndsAt&&roundRemaining(state)===0?"Zeit abgelaufen – Bewertung geschlossen":!state.roundEndsAt?"Werk vorbereitet – Timer noch nicht gestartet":open?`Bewertung Team ${state.activeTeam} geöffnet`:"Abstimmung geschlossen";el.classList.toggle("open",stateFresh&&!!open&&!!state?.activeTeam&&roundRemaining(state)>0)}
function canVoteTeam(team){return roundRemaining(state)>0 && !!state && state.activeTeam===team && (mode==="jury"?state.juryOpen:state.audienceOpen);}
function renderTeams(){
  if(!state)return;
  if(selectedTeam&&!canVoteTeam(selectedTeam)&&!voteBusy){saveDraft();selectedTeam=null;$("vote-form").hidden=true;$("vote-success").hidden=true;$("team-picker").hidden=false;}
  const done=new Set(completed()), signature=JSON.stringify([mode,state.teams,state.activeTeam,state.audienceOpen,state.juryOpen,roundRemaining(state)>0,[...done]]);
  if(teamSignature===signature)return;teamSignature=signature;
  const number=state.activeTeam, title=state.teams[number];
  if(!title||!canVoteTeam(number)){$("team-picker").innerHTML='<p class="round-wait" role="status">Zurzeit ist kein Werk zur Bewertung freigegeben. Warte auf die Freigabe durch die Leitung. Diese Ansicht aktualisiert sich automatisch.</p>';return;}
  $("team-picker").innerHTML=`<button class="team-card ${done.has(number)?"done":""}" data-team="${escapeHtml(number)}"><span>${escapeHtml(number)}</span><strong>${escapeHtml(title.replace(/^\d{2} · /,""))}</strong><small>${done.has(number)?"Wertung gespeichert":"Jetzt bewerten"}</small></button>`;
  document.querySelectorAll(".team-card").forEach(button=>button.onclick=()=>selectTeam(button.dataset.team));
}

function buildCriteria(){ $("criteria").innerHTML=criteria.map(([key,title,question])=>`<fieldset class="criterion"><legend>${title}</legend><p>${question}</p><div class="score-options">${[1,2,3,4,5].map(n=>`<label><input required type="radio" name="${key}" value="${n}"><span>${n}</span></label>`).join("")}</div></fieldset>`).join(""); }
function selectTeam(team){if(voteBusy||!canVoteTeam(team))return;selectedTeam=team;$("team-picker").hidden=true;$("vote-form").hidden=false;$("vote-success").hidden=true;$("selected-number").textContent=team;$("selected-title").textContent=state.teams[team].replace(/^\d{2} · /,"");buildCriteria();try{const draft=JSON.parse(session.getItem(`ll_draft_${mode}_${team}`)||"{}");for(const [key] of criteria){const input=document.querySelector(`input[name="${key}"][value="${Number(draft[key])}"]`);if(input)input.checked=true}}catch{}window.scrollTo({top:$("vote-form").offsetTop-80,behavior:"smooth"});}
function backToTeams(){if(voteBusy)return;selectedTeam=null;$("team-picker").hidden=false;$("vote-form").hidden=true;$("vote-success").hidden=true;renderTeams();}
function saveDraft(){if(!selectedTeam)return;const form=new FormData($("vote-form"));session.setItem(`ll_draft_${mode}_${selectedTeam}`,JSON.stringify(Object.fromEntries(form)));}
async function submitVote(event){
  event.preventDefault();if(voteBusy||!selectedTeam)return;
  if(!canVoteTeam(selectedTeam))return message("Dieses Werk ist aktuell nicht freigegeben. Bitte auf die Leitung warten.",true);
  const team=selectedTeam, role=mode, button=event.submitter||event.currentTarget.querySelector('[type="submit"]');
  const form=new FormData(event.currentTarget), payload={team,deviceId,roundId:state.roundId,...Object.fromEntries(criteria.map(([key])=>[key,Number(form.get(key))]))};
  if(criteria.some(([key])=>!Number.isInteger(payload[key])||payload[key]<1||payload[key]>5))return message("Bitte alle vier Kriterien bewerten.",true);
  saveDraft();voteBusy=true;document.querySelectorAll("#criteria fieldset").forEach(el=>el.disabled=true);button.disabled=true;button.textContent="Wird sicher gespeichert …";
  try{
    const result=await api("/voting-vote",{method:"POST",headers:role==="jury"?{authorization:`Bearer ${juryToken}`}:{},body:JSON.stringify(payload)});
    if(result.ok!==true||result.team!==team)throw new Error("Speicherung wurde nicht bestätigt. Bitte erneut versuchen.");
    markCompleted(team);session.removeItem(`ll_draft_${role}_${team}`);$("vote-form").hidden=true;$("vote-success").hidden=false;message(result.message);
  }catch(e){message(`${e.message} Deine Auswahl bleibt erhalten.`,true)}finally{voteBusy=false;document.querySelectorAll("#criteria fieldset").forEach(el=>el.disabled=false);button.disabled=false;button.textContent="Wertung speichern";renderTeams()}
}

function showView(view){if(voteBusy)return;saveDraft();selectedTeam=null;activeView=view;document.querySelectorAll(".view").forEach(el=>el.hidden=true);document.querySelectorAll("[data-view]").forEach(el=>el.classList.toggle("active",el.dataset.view===view));if(view==="vote"){mode="audience";$("vote-role").textContent="Publikumsstimme";$("vote-help").textContent="Du kannst deine Wertung bis zum Schliessen der Abstimmung erneut öffnen und verändern. Die Leitung gibt ein Werk nach dem anderen frei. Pro Gerät und Werk zählt genau eine Stimme.";$("vote-view").hidden=false;backToTeams();updateStatus()}if(view==="podium"){$("podium-view").hidden=false;loadPodium()}if(view==="jury"){mode="jury";if(juryToken){$("vote-role").textContent="Anonyme Jurystimme";$("vote-help").textContent="Deine Wertung wird sofort in die Gesamtsumme eingerechnet und nicht als Einzelstimme gespeichert. Nach dem Absenden ist sie endgültig.";$("vote-view").hidden=false;backToTeams();updateStatus()}else $("jury-view").hidden=false}if(view==="admin"){$("admin-view").hidden=false;if(adminToken)loadAdmin();}const target=view==="admin"?"admin-view":view==="podium"?"podium-view":view==="jury"&&!juryToken?"jury-view":"vote-view";$(target).scrollIntoView({block:"start"});}
async function login(event,role){event.preventDefault();const form=new FormData(event.currentTarget);try{const result=await api("/voting-login",{method:"POST",body:JSON.stringify({role,name:form.get("name"),password:form.get("password")})});if(typeof result.token!=="string"||!result.token)throw new Error("Anmeldung wurde nicht bestätigt.");if(role==="jury"){juryToken=result.token;session.setItem("ll_jury_token",juryToken);showView("jury")}else{adminToken=result.token;session.setItem("ll_admin_token",adminToken);loadAdmin()}}catch(e){message(e.message,true)}}
async function loadAdmin(force=false){if(adminBusy&&!force)return;const generation=adminGeneration;try{const next=await api("/voting-admin",{headers:{authorization:`Bearer ${adminToken}`}});if(generation!==adminGeneration)return;if(!next.settings||!Array.isArray(next.results))throw new Error("Ungültige Regieantwort.");syncRoundClock(next.settings);adminData=next;$("admin-login-card").hidden=true;$("admin-dashboard").hidden=false;if(!settingsDirty){$("audience-open").checked=adminData.settings.audienceOpen;$("jury-open").checked=adminData.settings.juryOpen;$("active-team").innerHTML='<option value="">Pause – kein Werk freigegeben</option>'+adminData.results.slice().sort((a,b)=>a.team.localeCompare(b.team)).map(row=>`<option value="${escapeHtml(row.team)}">${escapeHtml(row.title)}</option>`).join("");$("active-team").value=adminData.settings.activeTeam||"";}document.querySelectorAll("[data-podium-step]").forEach(button=>button.classList.toggle("active",Number(button.dataset.podiumStep)===adminData.settings.podiumStep));renderResults();updateRoundTimer();}catch(e){if(generation!==adminGeneration)return;if(![401,403].includes(e.status)){message("Regieverbindung unterbrochen. Anmeldung und letzte Ergebnisse bleiben erhalten.",true);return}adminToken="";session.removeItem("ll_admin_token");$("admin-login-card").hidden=false;$("admin-dashboard").hidden=true;message(e.message,true)}}
function renderResults(){const rows=[...adminData.results].sort((a,b)=>(b.final??-1)-(a.final??-1));$("results").innerHTML=`<table><thead><tr><th>Team</th><th>Publikum</th><th>Stimmen</th><th>Jury</th><th>Wertungen</th><th>50/50</th></tr></thead><tbody>${rows.map(r=>`<tr><td><b>${escapeHtml(r.title)}</b></td><td>${r.audience?Number(r.audience.total).toFixed(2):"–"}</td><td>${r.audience?.voters??0}</td><td>${r.jury?Number(r.jury.total).toFixed(2):"–"}</td><td>${r.jury?.voters??0}</td><td>${r.final==null?"–":Number(r.final).toFixed(2)}</td></tr>`).join("")}</tbody></table>`}
async function adminMutation(action){
  if(adminBusy)return;
  adminBusy=true;adminGeneration++;
  const controls=[...document.querySelectorAll("#admin-dashboard button, #admin-dashboard input, #admin-dashboard select")];
  controls.forEach(el=>el.disabled=true);
  try{return await action()}finally{adminBusy=false;controls.forEach(el=>el.disabled=false);updateRoundTimer()}
}
async function saveSettings(){return adminMutation(async()=>{try{await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({activeTeam:$("active-team").value,audienceOpen:$("audience-open").checked,juryOpen:$("jury-open").checked})});settingsDirty=false;message("Auswahl gespeichert. Die Bewertung beginnt erst mit «90 Sekunden starten».");await loadState();await loadAdmin(true)}catch(e){message(e.message,true)}})}
async function setPodium(step){return adminMutation(async()=>{if(step>0&&($("audience-open").checked||$("jury-open").checked)){message("Bitte Publikum und Jury zuerst schliessen und den Status speichern.",true);return}try{await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({podiumStep:step,resultsVisible:step>0})});message(step===0?"Präsentation verborgen.":step===4?"Das ganze Podium ist freigegeben.":`${step===1?"3.":step===2?"2.":"1."} Platz freigegeben.`);await loadAdmin(true)}catch(e){message(e.message,true)}})}
const cleanTitle = title => escapeHtml(title.replace(/^\d{2} · /,""));
const presentationQrData = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NDAiIGhlaWdodD0iNjQwIiB2aWV3Qm94PSIwIDAgNDEgNDEiIHNoYXBlLXJlbmRlcmluZz0iY3Jpc3BFZGdlcyI+PHBhdGggZmlsbD0iI2ZmZmZmZiIgZD0iTTAgMGg0MXY0MUgweiIvPjxwYXRoIHN0cm9rZT0iIzAwMDAwMCIgZD0iTTQgNC41aDdtMiAwaDJtNSAwaDJtMSAwaDNtMSAwaDFtMiAwaDdNNCA1LjVoMW01IDBoMW0yIDBoMW0yIDBoMW0yIDBoMW0yIDBoMW0xIDBoMW01IDBoMW01IDBoMU00IDYuNWgxbTEgMGgzbTEgMGgxbTEgMGgxbTIgMGgybTEgMGgzbTMgMGgzbTEgMGgxbTEgMGgxbTEgMGgzbTEgMGgxTTQgNy41aDFtMSAwaDNtMSAwaDFtMSAwaDVtMiAwaDFtMSAwaDFtNCAwaDJtMiAwaDFtMSAwaDNtMSAwaDFNNCA4LjVoMW0xIDBoM20xIDBoMW0xIDBoMW0xIDBoMW0yIDBoNG0xIDBoNG0xIDBoMW0yIDBoMW0xIDBoM20xIDBoMU00IDkuNWgxbTUgMGgxbTEgMGgxbTEgMGgzbTQgMGgybTcgMGgxbTUgMGgxTTQgMTAuNWg3bTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGg3TTEyIDExLjVoMW0yIDBoMm0zIDBoMW0xIDBoMW0xIDBoM000IDEyLjVoMW0xIDBoNW00IDBoNG0xIDBoMm00IDBoMW0xIDBoMW0xIDBoNU01IDEzLjVoMW0xIDBoMW00IDBoMm0xIDBoMW0xIDBoMm0xIDBoNm0xIDBoMW0yIDBoMm0xIDBoMm0xIDBoMU00IDE0LjVoMW0xIDBoMW0xIDBoMW0xIDBoMm0yIDBoMW0xIDBoNW00IDBoMm0xIDBoMW0zIDBoMW0xIDBoMk01IDE1LjVoMW02IDBoMW0yIDBoM20xIDBoMW01IDBoNG0xIDBoMW0xIDBoM20xIDBoMU00IDE2LjVoMm0xIDBoMTBtMSAwaDFtMiAwaDFtMSAwaDJtMSAwaDFtMSAwaDJtMSAwaDNtMSAwaDJNNiAxNy41aDJtMSAwaDFtMSAwaDFtMSAwaDVtMSAwaDFtMSAwaDRtMiAwaDFtMiAwaDFtNCAwaDJNNCAxOC41aDFtMSAwaDFtMyAwaDFtMSAwaDFtMSAwaDFtNCAwaDRtMSAwaDFtMyAwaDNtMiAwaDNNNSAxOS41aDFtNSAwaDFtMyAwaDFtMiAwaDFtMSAwaDFtMiAwaDFtMSAwaDJtMiAwaDJtMiAwaDJNNyAyMC41aDFtMiAwaDFtMSAwaDRtNSAwaDFtNCAwaDJtMSAwaDFtMSAwaDJtMyAwaDFNNCAyMS41aDJtMSAwaDNtMSAwaDJtMSAwaDJtMSAwaDFtMiAwaDJtMSAwaDJtMiAwaDFtMSAwaDNtMSAwaDJtMSAwaDFNNiAyMi41aDFtMiAwaDJtMiAwaDFtMSAwaDFtMyAwaDJtMyAwaDFtMSAwaDFtMSAwaDJtMSAwaDJtMSAwaDFNNiAyMy41aDFtMiAwaDFtMiAwaDFtNyAwaDFtMiAwaDFtMSAwaDFtMyAwaDFtMSAwaDRtMSAwaDFNNCAyNC41aDFtNSAwaDFtMiAwaDJtMiAwaDNtMSAwaDFtMiAwaDFtMyAwaDJtMSAwaDNNNCAyNS41aDJtMiAwaDFtMiAwaDFtMSAwaDNtMiAwaDFtNCAwaDNtMSAwaDFtMiAwaDFtMiAwaDFtMiAwaDFNNCAyNi41aDFtMiAwaDFtMSAwaDNtMSAwaDJtMyAwaDVtMyAwaDFtNCAwaDFtMSAwaDFtMSAwaDFNNCAyNy41aDFtMSAwaDNtNiAwaDFtMiAwaDFtMSAwaDFtMiAwaDFtMSAwaDFtNiAwaDFtMSAwaDNNNCAyOC41aDFtMSAwaDJtMSAwaDNtNyAwaDFtMSAwaDFtNCAwaDdtMyAwaDFNMTIgMjkuNWgybTEgMGgybTMgMGgxbTEgMGgzbTIgMGgybTMgMGgxbTEgMGgxbTEgMGgxTTQgMzAuNWg3bTIgMGgybTIgMGgzbTQgMGg1bTEgMGgxbTEgMGgxbTEgMGgyTTQgMzEuNWgxbTUgMGgxbTEgMGgxbTIgMGgxbTIgMGgxbTEgMGgxbTIgMGgxbTEgMGg0bTMgMGg0TTQgMzIuNWgxbTEgMGgzbTEgMGgxbTEgMGgybTQgMGgxbTIgMGgxbTQgMGgxbTEgMGg2bTEgMGgxTTQgMzMuNWgxbTEgMGgzbTEgMGgxbTEgMGgybTEgMGgxbTIgMGgxbTEgMGgxbTEgMGgzbTIgMGgzbTIgMGgybTEgMGgyTTQgMzQuNWgxbTEgMGgzbTEgMGgxbTEgMGg0bTIgMGgybTIgMGgxbTEgMGgybTIgMGgxbTEgMGgybTEgMGgxTTQgMzUuNWgxbTUgMGgxbTMgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTQgMGgybTIgMGgybTEgMGgzTTQgMzYuNWg3bTEgMGgxbTEgMGgzbTEgMGgxbTIgMGgybTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgybTMgMGgxIi8+PC9zdmc+Cg==";
function winnerSlide(winner, place){return `<article class="deck-slide place-${place}"><p class="eyebrow">LEBEN LESEN · ${place}. Platz</p><div class="place-number">${place}</div><h2>${cleanTitle(winner.title)}</h2><p class="team-line">Team ${winner.team}</p><strong>${Number(winner.final).toFixed(2)} <small>/ 20 Punkte</small></strong></article>`}
function overviewSlide(winners){const places=[winners[2],winners[0],winners[1]];return `<article class="deck-slide overview"><p class="eyebrow">Publikum 50 % · Jury 50 %</p><h2>Das Schlusspodium</h2><div class="mini-podium">${places.map((winner,index)=>{const place=[3,1,2][index];return `<div class="mini-place p${place}"><span>${place}. Platz</span><strong>${cleanTitle(winner.title)}</strong><small>Team ${winner.team} · ${Number(winner.final).toFixed(2)} Punkte</small><i>${place}</i></div>`}).join("")}</div></article>`}
function podiumSlides(winners){const opening=`<article class="deck-slide opening"><p class="eyebrow">LEBEN LESEN · Das Finale</p><h2>Die Entscheidung<br>ist gefallen.</h2><p>Publikum 50 % · Jury 50 %</p></article>`;return [opening,winners[2]?winnerSlide(winners[2],3):opening,winners[1]?winnerSlide(winners[1],2):opening,winners[0]?winnerSlide(winners[0],1):opening,winners.length===3&&winners.every(Boolean)?overviewSlide(winners):opening]}

function renderPodiumSlide(){if(!podiumData?.visible||podiumData.winners.length<3)return;const slides=podiumSlides(podiumData.winners);podiumSlide=Math.max(0,Math.min(podiumSlide,Math.min(4,podiumData.step)));$("podium-deck").innerHTML=slides[podiumSlide];$("podium-counter").textContent=`Folie ${podiumSlide+1} / 5`;$(`podium-prev`).disabled=podiumSlide===0;$(`podium-next`).disabled=podiumSlide>=Math.min(4,podiumData.step)}
async function loadPodium(){try{podiumData=await api("/voting-results");$("podium-curtain").hidden=podiumData.visible;$("podium-stage").hidden=!podiumData.visible;$("podium-download").disabled=!(podiumData.winners?.length===3&&podiumData.winners.every(Boolean));if(!podiumData.visible)return;if(podiumData.step!==lastPodiumStep){podiumSlide=podiumData.step;lastPodiumStep=podiumData.step}renderPodiumSlide()}catch(e){message("Podiumverbindung unterbrochen. Letzte bestätigte Ansicht bleibt sichtbar.",true)}}
function movePodium(delta){podiumSlide+=delta;renderPodiumSlide()}
function presentationWinners(){if(podiumData?.winners?.length===3&&podiumData.winners.every(Boolean))return podiumData.winners;const rows=(adminData?.results||[]).filter(r=>r.final!=null);const criterion=(r,key)=>(Number(r.audience?.[key]||0)+Number(r.jury?.[key]||0))/2;rows.sort((a,b)=>(Math.round(Number(b.final)*100)-Math.round(Number(a.final)*100))||(criterion(b,"creativity")-criterion(a,"creativity"))||(criterion(b,"impact")-criterion(a,"impact"))||(Number(b.jury?.total||0)-Number(a.jury?.total||0))||a.team.localeCompare(b.team));return rows.slice(0,3)}
function exportPresentation(){const winners=presentationWinners();if(winners.length<3){message("Für den Export werden drei vollständige Resultate benötigt.",true);return}const slides=podiumSlides(winners);const html=`<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>LEBEN LESEN · Schlusspodium</title><style>${presentationCss()}</style><body><aside class="export-qr" aria-label="Dauerhafter Zugang zur Abstimmung"><strong>Wieder einsteigen</strong><img src="${presentationQrData}" alt="QR-Code zur Abstimmung"><a href="https://patrickfischerksa.github.io/leben-lesen-abstimmung/">Zur Abstimmung</a></aside><main>${slides.map((s,i)=>`<section class="slide${i===0?" active":""}">${s}</section>`).join("")}</main><nav><button id="prev">Zurück</button><span id="count">1 / ${slides.length}</span><button id="next">Weiter</button><button onclick="print()">Als PDF</button></nav><script>let i=0,s=[...document.querySelectorAll('.slide')],c=document.querySelector('#count');function show(n){i=Math.max(0,Math.min(s.length-1,n));s.forEach((x,j)=>x.classList.toggle('active',j===i));c.textContent=(i+1)+' / '+s.length}prev.onclick=()=>show(i-1);next.onclick=()=>show(i+1);onkeydown=e=>{if(e.key==='ArrowRight'||e.key===' ')show(i+1);if(e.key==='ArrowLeft')show(i-1)};<\/script></body></html>`;const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([html],{type:"text/html"}));a.download="leben-lesen-schlusspodium.html";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
function presentationCss(){return `*{box-sizing:border-box}body{margin:0;background:#17233f;color:#f4f0e8;font-family:Arial,sans-serif}.slide{display:none;min-height:100vh}.slide.active{display:block}.deck-slide{align-items:center;display:flex;flex-direction:column;justify-content:center;min-height:100vh;padding:6vw;text-align:center}.eyebrow{color:#f7cb55;font-weight:800;letter-spacing:.14em;text-transform:uppercase}.deck-slide h2{font:500 clamp(3rem,8vw,8rem)/.92 Georgia,serif;margin:3vh 0}.place-number{background:#ff735d;border-radius:50%;display:grid;font:700 5rem Georgia,serif;height:130px;place-items:center;width:130px}.place-1 .place-number{background:#f7cb55}.place-2 .place-number{background:#38a996}.deck-slide>strong{font-size:clamp(2rem,5vw,5rem)}small{font-size:.35em}.mini-podium{align-items:end;display:grid;grid-template-columns:1fr 1.15fr 1fr;width:min(1400px,94vw)}.mini-place{display:flex;flex-direction:column;gap:12px;justify-content:end;padding:24px}.mini-place i{background:#ff735d;color:#17233f;font:700 7rem Georgia,serif;padding:4vh}.mini-place.p1 i{background:#f7cb55;padding-top:12vh}.mini-place.p2 i{background:#38a996;padding-top:8vh}.mini-place strong{font:500 2rem Georgia,serif}nav{align-items:center;background:#f4f0e8;bottom:18px;color:#17233f;display:flex;gap:10px;left:50%;padding:10px;position:fixed;transform:translateX(-50%)}button{background:#17233f;border:0;color:white;font-weight:700;padding:12px 18px}body{padding-right:220px}.export-qr{align-items:center;background:#f7cb55;color:#17233f;display:flex;flex-direction:column;gap:20px;justify-content:center;position:fixed;inset:0 0 0 auto;width:220px;z-index:20;padding:16px}.export-qr img{width:180px;height:180px;background:white;padding:6px}.export-qr a{color:inherit;font-weight:700}.mini-podium{width:100%}nav{left:calc((100% - 220px)/2)}@media(max-width:800px){body{padding-right:0;padding-bottom:150px}.export-qr{inset:auto 0 0;height:150px;width:100%;display:grid;grid-template-columns:110px 1fr;gap:8px;padding:12px}.export-qr img{grid-column:1;grid-row:1/3;width:110px;height:110px}.export-qr strong,.export-qr a{grid-column:2}.deck-slide{min-height:calc(100vh - 150px);padding:4vw}.mini-place{padding:4px}.mini-place strong{font-size:1.2rem}.mini-place i{font-size:4rem}.export-qr~nav,nav{bottom:160px;left:50%;width:calc(100% - 16px);justify-content:center}nav button{padding:8px}}@media print{nav{display:none}.slide{display:block!important;break-after:page}.deck-slide{height:100vh}}`}
function exportCsv(){if(!adminData)return;const head=["Team","Publikum Punkte","Publikum Stimmen","Jury Punkte","Jury Stimmen","Gesamt 50/50"];const lines=[head,...adminData.results.map(r=>[r.title,r.audience?Number(r.audience.total).toFixed(3):"",r.audience?.voters??0,r.jury?Number(r.jury.total).toFixed(3):"",r.jury?.voters??0,r.final==null?"":Number(r.final).toFixed(3)])];const csv=lines.map(row=>row.map(value=>`"${String(value).replaceAll('"','""')}"`).join(";")).join("\n");const a=document.createElement("a");a.href=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv"}));a.download=`leben-lesen-ergebnis-${new Date().toISOString().slice(0,10)}.csv`;a.click();URL.revokeObjectURL(a.href)}

document.querySelectorAll("[data-view]").forEach(button=>button.onclick=()=>showView(button.dataset.view));document.querySelectorAll("[data-podium-step]").forEach(button=>button.onclick=()=>setPodium(Number(button.dataset.podiumStep)));$("vote-form").onsubmit=submitVote;$("back-to-teams").onclick=backToTeams;$("next-team").onclick=backToTeams;$("jury-login").onsubmit=e=>login(e,"jury");$("admin-login").onsubmit=e=>login(e,"admin");$("save-settings").onclick=saveSettings;$("refresh-results").onclick=loadAdmin;$("export-csv").onclick=exportCsv;$("export-presentation").onclick=exportPresentation;$("podium-download").onclick=exportPresentation;$("podium-prev").onclick=()=>movePodium(-1);$("podium-next").onclick=()=>movePodium(1);$("podium-fullscreen").onclick=async()=>{try{await document.documentElement.requestFullscreen?.();$("podium-view").scrollIntoView({block:"start"})}catch{message("Vollbild konnte nicht geöffnet werden.",true)}};
if(!document.fullscreenEnabled)$("podium-fullscreen").hidden=true;
$("qr-enlarge").onclick=()=>$("qr-dialog").showModal();
$("return-to-vote").onclick=()=>{if(voteBusy)return;showView(juryToken?"jury":"vote");$("vote-view").scrollIntoView({block:"start",behavior:"smooth"})};
document.addEventListener("keydown",event=>{if($("podium-view").hidden)return;if(event.key==="ArrowLeft")movePodium(-1);if(event.key==="ArrowRight"||event.key===" ")movePodium(1)});
const initialState=loadState();const query=new URLSearchParams(location.search);showView(query.has("admin")?"admin":query.has("jury")?"jury":query.has("podium")?"podium":juryToken?"jury":"vote");
$("start-round").onclick=startRound;$("close-round").onclick=closeRound;
setInterval(updateRoundTimer,250);
$("vote-form").addEventListener("change",saveDraft);
for(const id of ["audience-open","jury-open","active-team"])$(id).addEventListener("change",()=>settingsDirty=true);
let polling=false;
async function poll(){if(polling||document.hidden||adminBusy)return;polling=true;try{await loadState();if(activeView==="podium")await loadPodium();if(activeView==="admin"&&adminToken)await loadAdmin()}finally{polling=false}}
async function tick(){await poll();setTimeout(tick,5000+Math.random()*5000)}
initialState.finally(()=>setTimeout(tick,5000+Math.random()*5000));
window.addEventListener("online",poll);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)poll()});

if("serviceWorker" in navigator)navigator.serviceWorker.register("./sw.js").catch(()=>{});
