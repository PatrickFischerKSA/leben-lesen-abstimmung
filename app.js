const API = "https://leben-lesen-abstimmung-unabhaengig.patrickoliverfischer.chatgpt.site/api";
const criteria = [
  ["content", "Inhalt und Denkanstösse", "Regt der Beitrag zum Nachdenken an und vermittelt er eine interessante Botschaft?"],
  ["creativity", "Kreativität und Originalität", "Wie einfallsreich und unverwechselbar ist der Beitrag?"],
  ["execution", "Gestaltung und Umsetzung", "Wie überzeugend und stimmig wurde die Idee umgesetzt?"],
  ["impact", "Wirkung auf das Publikum", "Fesselt, berührt oder begeistert der Beitrag?"]
];
const memoryStorage = new Map();
const safeStorage = storage => ({getItem(key){try{return storage().getItem(key) ?? memoryStorage.get(key) ?? null}catch{return memoryStorage.get(key) ?? null}},setItem(key,value){memoryStorage.set(key,value);try{storage().setItem(key,value)}catch{}},removeItem(key){memoryStorage.delete(key);try{storage().removeItem(key)}catch{}}});
const local = safeStorage(()=>window.localStorage), session = safeStorage(()=>window.sessionStorage);
// One-time pre-event move to the independent service: preserve device identity,
// but old tokens were signed by the classroom service and cannot be reused.
const authBackendId="leben-lesen-independent-20261213-v1";
const previousAuthBackend=session.getItem("ll_auth_backend");
if(previousAuthBackend!==authBackendId && previousAuthBackend!=="https://leben-lesen-abstimmung-unabhaengig.patrickoliverfischer.chatgpt.site/api"){
  for(const key of ["ll_jury_token","ll_admin_token","ll_flow_pending"])session.removeItem(key);
}
// A recovered server may have a new API hostname. Keep the existing jury identity
// whenever the same independent event and its original signing key are restored.
session.setItem("ll_auth_backend",authBackendId);
const escapeHtml = value => String(value).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let adminReadSequence=0,podiumReadSequence=0;
let adminBusy=false, adminGeneration=0, tieFormSignature="", tieFormDirty=false, pendingTieDecision=null;
let voteBusy=false, settingsDirty=false, stateFresh=null, activeView="vote", teamSignature="";
let state, selectedTeam, mode = "audience", juryToken = session.getItem("ll_jury_token") || "", adminToken = session.getItem("ll_admin_token") || "", adminData, podiumData, podiumSlide = 0, lastPodiumStep = -1;
const $ = id => document.getElementById(id);
const deviceId = (() => { let id=local.getItem("ll_device"); if(!id){id=crypto.randomUUID();local.setItem("ll_device",id)} return id; })();
const completed = () => {try{const data=JSON.parse(local.getItem(`ll_done_${mode}`)||"[]");return Array.isArray(data)?data:[]}catch{return []}};
const markCompleted = team => { const all=new Set(completed());all.add(team);local.setItem(`ll_done_${mode}`,JSON.stringify([...all])); };

function applyRecoveryEpoch(next){if(typeof next.recoveryRevision!=="string")return;const previous=local.getItem("ll_recovery_revision");if(previous!==next.recoveryRevision&&(previous!==null||next.recoveryRevision)){local.removeItem("ll_done_audience");local.removeItem("ll_done_jury");teamSignature="";}local.setItem("ll_recovery_revision",next.recoveryRevision);}

class ApiError extends Error { constructor(message,status=0){super(message);this.status=status} }
async function api(path, options={}){
  const retryable = !options.method || options.method === "GET" || path === "/voting-vote";
  for(let attempt=0;attempt<(retryable?3:1);attempt++){
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),8000);
    let delay=0;
    try{
      const response=await fetch((typeof votingApiBase==="function"?votingApiBase():API)+path,{...options,signal:controller.signal,cache:"no-store",headers:{"content-type":"application/json",...(options.headers||{})}});
      let data;try{data=await response.json()}catch{throw new ApiError("Ungültige Serverantwort. Bitte erneut versuchen.",502)}
      if(response.ok){if(!data || typeof data!=="object" || data.error)throw new ApiError("Ungültige Serverantwort.",502);return data;}
      delay=Math.min(10000,Math.max(0,Number(response.headers.get("retry-after"))||0)*1000);
      throw new ApiError(data.error||"Anfrage fehlgeschlagen.",response.status);
    }catch(error){
      if(typeof discoverStandby==="function")await discoverStandby();
      const transient=!error.status||[429,500,502,503,504].includes(error.status);
      if(!retryable||!transient||attempt===2)throw error.name==="AbortError"?new ApiError("Zeitüberschreitung. Deine Auswahl bleibt erhalten; bitte erneut speichern."):error;
    }finally{clearTimeout(timer)}
    await new Promise(resolve=>setTimeout(resolve,Math.max(delay,500*2**attempt)+Math.random()*500));
  }
}

function onVotingBackendChanged(){
  saveDraft();adminGeneration++;adminReadSequence++;podiumReadSequence++;
  adminData=null;podiumData=null;state=null;stateFresh=false;selectedTeam=null;lastStateServerNow=0;pendingStart=null;
  guidedPending=null;guidedUncertain=true;session.removeItem('ll_flow_pending');invalidateTieDecision();concealPodium();
  if(typeof liveCopySaved!=='undefined'){liveCopySaved=null;liveCopyLastSeen=0;}
  renderGuidedFlow();setTimeout(()=>{loadState();if(adminToken)loadAdmin(true)},0);
  message('Notfallserver hat übernommen. Tatsächlichen Stand neu laden, lokalen Ordner prüfen und bestehende Jury-Tabs beibehalten.',true);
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
  if(adminData?.flow)renderGuidedFlow();if(activeView==="beamer")renderProjection();
}
function applyRoundReceipt(result, choices){
  syncRoundClock(result);lastStateServerNow=Number(result.serverNow||0);state={...(state||{}),teams:state?.teams||Object.fromEntries((adminData?.results||[]).map(row=>[row.team,row.title])),...choices,roundId:result.roundId||choices.roundId||"",roundEndsAt:Number(result.roundEndsAt||0)};
  if(adminData)adminData.settings={...adminData.settings,...choices,roundId:state.roundId,roundEndsAt:state.roundEndsAt};
  stateFresh=true;settingsDirty=false;$("active-team").value=choices.activeTeam||"";$("audience-open").checked=!!choices.audienceOpen;$("jury-open").checked=!!choices.juryOpen;renderTeams();updateStatus();updateRoundTimer();
}
async function startRound(){return adminMutation(async()=>{
  invalidateTieDecision();
  const choices={activeTeam:$("active-team").value,audienceOpen:$("audience-open").checked,juryOpen:$("jury-open").checked};
  const key=JSON.stringify(choices);if(!pendingStart||pendingStart.key!==key)pendingStart={key,operationId:crypto.randomUUID()};
  try{const result=await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({...choices,roundAction:"start",operationId:pendingStart.operationId})});
    if(result.ok!==true||!result.roundId||!Number.isFinite(result.roundEndsAt))throw new Error("Rundenstart wurde nicht bestätigt.");
    applyRoundReceipt(result,choices);pendingStart=null;
    message(result.roundEndsAt>serverTime()?`Team ${choices.activeTeam}: 90-Sekunden-Runde gestartet.`:"Dieser Rundenstart war bereits verarbeitet. Die Runde ist beendet.");
  }catch(e){message(`${e.message} Start nicht bestätigt: Regie aktualisieren; keine neue Runde ansagen.`,true)}finally{await Promise.all([loadState(),loadAdmin(true)])}
})}
async function closeRound(){return adminMutation(async()=>{
  invalidateTieDecision();
  const expectedRoundId=String(adminData?.settings?.roundId||"");
  try{const result=await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({roundAction:"close",expectedRoundId})});
    if(result.ok!==true)throw new Error("Schliessen wurde nicht bestätigt.");
    applyRoundReceipt(result,{activeTeam:"",audienceOpen:false,juryOpen:false,roundId:expectedRoundId});pendingStart=null;message("Runde geschlossen. Publikum und Jury sind gesperrt.");
  }catch(e){message(`${e.message} Schliessen nicht bestätigt: Regie aktualisieren.`,true)}finally{await Promise.all([loadState(),loadAdmin(true)])}
})}
let noticeTimer;
function message(text,error=false){clearTimeout(noticeTimer);const el=$("notice");el.textContent=text;el.hidden=!text;el.style.background=error?"#ff735d":"#38a996";if(text&&!error)noticeTimer=setTimeout(()=>el.hidden=true,6000)}
async function loadState(){const generation=adminGeneration;try{const next=await api("/voting-state");if(!next.teams||typeof next.audienceOpen!=="boolean"||typeof next.juryOpen!=="boolean")throw new Error("Ungültiger Status");if(generation!==adminGeneration||Number(next.serverNow||0)<lastStateServerNow)return;lastStateServerNow=Number(next.serverNow||0);syncRoundClock(next);applyRecoveryEpoch(next);state=next;if(state.resultsVisible===false)concealPodium();if(adminData?.tieBreak&&String(state.roundId||"")!==String(adminData.settings.roundId||""))invalidateTieDecision();local.setItem("ll_public_teams",JSON.stringify(next.teams));stateFresh=true;renderTeams();updateStatus();updateRoundTimer();if(activeView==="beamer"){renderProjection();if(["third","second","first","podium","done"].includes(state.projection?.phase))await loadPodium()}}catch(e){stateFresh=false;if(activeView==="beamer"||activeView==="podium")concealPodium();if(!state){try{const teams=JSON.parse(local.getItem("ll_public_teams")||"null");if(teams&&Object.values(teams).every(title=>typeof title==="string")){state={teams};renderTeams()}}catch{}}updateStatus();}}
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
  const recoveryAtStart=state.recoveryRevision||"";
  const team=selectedTeam, role=mode, button=event.submitter||event.currentTarget.querySelector('[type="submit"]');
  const form=new FormData(event.currentTarget), payload={team,deviceId,roundId:state.roundId,...Object.fromEntries(criteria.map(([key])=>[key,Number(form.get(key))]))};
  const pendingKey=`ll_pending_vote_${role}_${team}`,signature=JSON.stringify(payload);let pending;try{pending=JSON.parse(session.getItem(pendingKey)||"null")}catch{}if(pending?.signature!==signature)pending={signature,operationId:crypto.randomUUID()};payload.operationId=pending.operationId;session.setItem(pendingKey,JSON.stringify(pending));
  if(criteria.some(([key])=>!Number.isInteger(payload[key])||payload[key]<1||payload[key]>5))return message("Bitte alle vier Kriterien bewerten.",true);
  saveDraft();voteBusy=true;document.querySelectorAll("#criteria fieldset").forEach(el=>el.disabled=true);button.disabled=true;button.textContent="Wird sicher gespeichert …";
  try{
    const result=await api("/voting-vote",{method:"POST",headers:role==="jury"?{authorization:`Bearer ${juryToken}`}:{},body:JSON.stringify(payload)});
    if(result.ok!==true||result.team!==team||result.durablyBackedUp!==true||result.locallyBackedUp!==true)throw new Error("Speicherung wurde nicht bestätigt. Bitte erneut versuchen.");
    if((state?.recoveryRevision||"")!==recoveryAtStart)throw Error("Die Leitung hat inzwischen einen Stand wiederhergestellt. Bitte die Freigabe abwarten und die Wertung erneut bestätigen.");
    session.removeItem(pendingKey);markCompleted(team);session.removeItem(`ll_draft_${role}_${team}`);$("vote-form").hidden=true;$("vote-success").hidden=false;message(result.message);
  }catch(e){message(`${e.message} Deine Auswahl bleibt erhalten.`,true)}finally{voteBusy=false;document.querySelectorAll("#criteria fieldset").forEach(el=>el.disabled=false);button.disabled=false;button.textContent="Wertung speichern";renderTeams()}
}

function showView(view){if(voteBusy)return;saveDraft();selectedTeam=null;activeView=view;document.querySelectorAll(".view").forEach(el=>el.hidden=true);document.querySelectorAll("[data-view]").forEach(el=>el.classList.toggle("active",el.dataset.view===view));if(view==="vote"){mode="audience";$("vote-role").textContent="Publikumsstimme";$("vote-help").textContent="Du kannst deine Wertung bis zum Schliessen der Abstimmung erneut öffnen und verändern. Die Leitung gibt ein Werk nach dem anderen frei. Pro Gerät und Werk zählt genau eine Stimme.";$("vote-view").hidden=false;backToTeams();updateStatus()}if(view==="podium"){$("podium-view").hidden=false;loadPodium()}if(view==="beamer"){$("projector-view").hidden=false;renderProjection();if(["third","second","first","podium","done"].includes(state?.projection?.phase))loadPodium()}if(view==="jury"){mode="jury";if(juryToken){$("vote-role").textContent="Jury angemeldet – Anonyme Jurystimme";$("vote-help").textContent="Sie sind als Jurymitglied angemeldet. Lassen Sie diese Seite geöffnet. Sobald die Leitung die Abstimmung startet, können Sie hier bewerten.";$("vote-view").hidden=false;backToTeams();updateStatus()}else $("jury-view").hidden=false}if(view==="admin"){$("admin-view").hidden=false;if(adminToken)loadAdmin();}const target=view==="beamer"?"projector-view":view==="admin"?"admin-view":view==="podium"?"podium-view":view==="jury"&&!juryToken?"jury-view":"vote-view";$(target).scrollIntoView({block:"start"});}
const revealJury=$("jury-show");
if(revealJury)revealJury.onchange=()=>{$("jury-secret").type=revealJury.checked?"text":"password"};
async function login(event,role){
  event.preventDefault();
  const jury=role==="jury",form=event.currentTarget;
  const feedback=jury?$("jury-feedback"):null;
  const button=feedback?form.querySelector("button"):null;
  if(button?.disabled)return;
  function tell(text){
    if(!feedback){message(text,true);return}
    feedback.hidden=false;
    feedback.textContent=text;
    feedback.scrollIntoView({block:"nearest"});
  }
  try{
    const fields=new FormData(form);
    const name=jury?String(fields.get("name")||"").trim():fields.get("name");
    const password=jury?String(fields.get("password")||"").trim():fields.get("password");
    if(jury){
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name))return tell("Bitte geben Sie eine vollständige E-Mail-Adresse ein.");
      if(!password)return tell("Bitte geben Sie das Jurypasswort ein.");
      if(button){button.disabled=true;button.textContent="Anmeldung läuft …"}
      tell("Die Juryanmeldung wird geprüft …");
    }
    const result=await api("/voting-login",{method:"POST",body:JSON.stringify({role,name,password})});
    if(typeof result.token!=="string"||!result.token)throw new Error("Anmeldung wurde nicht bestätigt.");
    if(jury){
      if(result.role && result.role!=="jury")throw new Error("Juryzugang nicht bestätigt.");
      if(revealJury){revealJury.checked=false;$("jury-secret").type="password";$("jury-secret").value=""}
      juryToken=result.token;session.setItem("ll_jury_token",juryToken);
      if(feedback)feedback.hidden=true;
      message("");showView("jury");
    }else{adminToken=result.token;session.setItem("ll_admin_token",adminToken);loadAdmin()}
  }catch(e){
    if(jury&&e.status===401)return tell("Das Jurypasswort wurde abgelehnt. Prüfen Sie mit «Passwort anzeigen», ob es mit der Jurykarte übereinstimmt. Ersetzen Sie ein automatisch ausgefülltes Passwort.");
    tell(jury&&(!e.status||e.status===502)?"Keine Bestätigung. Prüfen Sie die Internetverbindung und versuchen Sie es erneut. "+e.message:e.message)
  }finally{
    if(button){button.disabled=false;button.textContent="Anonymen Juryraum öffnen"}
  }
}
async function loadAdmin(force=false){if(adminBusy&&!force)return;const generation=adminGeneration,read=++adminReadSequence;try{const next=await api("/voting-admin",{headers:{authorization:`Bearer ${adminToken}`}});if(generation!==adminGeneration||read!==adminReadSequence||(next.flow&&adminData?.flow&&next.flow.revision<adminData.flow.revision))return false;if(!next.settings||!Array.isArray(next.results))throw new Error("Ungültige Regieantwort.");syncRoundClock(next.settings);adminData=next;if(typeof syncLocalBackups==="function")syncLocalBackups();if(typeof syncLiveCopy==="function")syncLiveCopy();$("admin-login-card").hidden=true;$("admin-dashboard").hidden=false;if(!settingsDirty){$("audience-open").checked=adminData.settings.audienceOpen;$("jury-open").checked=adminData.settings.juryOpen;$("active-team").innerHTML='<option value="">Pause – kein Werk freigegeben</option>'+adminData.results.slice().sort((a,b)=>a.team.localeCompare(b.team)).map(row=>`<option value="${escapeHtml(row.team)}">${escapeHtml(row.title)}</option>`).join("");$("active-team").value=adminData.settings.activeTeam||"";}document.querySelectorAll("[data-podium-step]").forEach(button=>button.classList.toggle("active",Number(button.dataset.podiumStep)===adminData.settings.podiumStep));renderResults();renderTieDecision();updateRoundTimer();renderGuidedFlow();return true;}catch(e){if(generation!==adminGeneration||read!==adminReadSequence)return false;if(![401,403].includes(e.status)){message("Regieverbindung unterbrochen. Anmeldung und letzte Ergebnisse bleiben erhalten.",true);return}adminToken="";session.removeItem("ll_admin_token");$("admin-login-card").hidden=false;$("admin-dashboard").hidden=true;message(e.message,true)}}
let guidedPending=null,guidedUncertain=false;
try{guidedPending=JSON.parse(session.getItem("ll_flow_pending")||"null");guidedUncertain=!!guidedPending}catch{}
function renderGuidedFlow(){
  const button=$("flow-next");if(!button)return;
  const flow=adminData?.flow,phase=flow?.phase,book=flow?.book,remaining=roundRemaining(adminData?.settings);
  $("flow-progress").textContent=!flow?"Stand wird geladen":phase==="setup"?"Vorbereitung":["presentation","voting","review"].includes(phase)?`Buch ${String(book).padStart(2,"0")} von 10`:phase==="done"?"Abgeschlossen":phase==="results"?"Schlussauswertung":"Siegerverkündung";
  const title=flow?.title?.replace(/^\d{2} · /,"")||"",bookName=`Buch ${String(book||1).padStart(2,"0")} · ${title}`;
  const copy={
    setup:["Einmal einrichten","Trage die tatsächliche Anzahl Jurymitglieder ein. Wähle danach Beamer starten. Jede Wertung dauert 90 Sekunden.","Der Start zeigt Buch 01. Du gibst die Wertung erst nach der Präsentation frei."],
    presentation:[bookName,"Jetzt dieses Buch präsentieren lassen. Alle Abstimmungen sind geschlossen.","Wenn die Präsentation fertig ist: Weiter startet für dieses Buch 90 Sekunden für Publikum und Jury."],
    voting:[bookName+" · "+formatRoundTime(remaining),remaining>0?"Publikum und Jury bewerten jetzt. Warte bis 00:00. Die gemeinsame Zeit läuft auch bei geschlossenem Regiefenster weiter.":"Die Zeit ist abgelaufen. Neue Stimmen sind gesperrt.",remaining>0?"Weiter wird nach Ablauf der 90 Sekunden freigegeben.":"Weiter schliesst diese Runde und zeigt die Stimmenkontrolle."],
    review:["Stimmen prüfen · "+bookName,`Gespeichert: ${flow?.audienceBallots||0} ${flow?.audienceBallots===1?"Publikumsstimme":"Publikumsstimmen"} · ${flow?.juryBallots||0} von ${flow?.juryExpected||0} erwarteten Jurystimmen.`,book<10?`Weiter bestätigt diese Kontrolle und bereitet Buch ${String(book+1).padStart(2,"0")} vor.`:"Weiter bestätigt die letzte Kontrolle und führt zur Schlussauswertung."],
    results:["Alle zehn Bücher abgeschlossen","Die Stimmen aller zehn Bücher werden geprüft. Einen vollständigen Gleichstand klärst du gegebenenfalls direkt unter diesem Menü.","Nach der Juryfreigabe öffnet sich das Podest. Die Plätze bleiben bis zum Aufdecken verdeckt."],
    announcement:["Bereit für die Siegerverkündung","Öffne das Podest auf diesem Mac. Erst danach die Projektion einschalten.","Weiter enthüllt ausschliesslich den 3. Platz."],
    third:["3. Platz freigegeben","Würdige jetzt den dritten Platz. Im Podest geht es direkt weiter.","Weiter enthüllt den 2. Platz."],
    second:["2. Platz freigegeben","Würdige jetzt den zweiten Platz. Im Podest geht es direkt weiter.","Weiter enthüllt den 1. Platz."],
    first:["1. Platz freigegeben","Würdige jetzt das Siegerwerk. Im Podest geht es direkt weiter.","Weiter zeigt das gemeinsame Schlusspodium."],
    podium:["Das ganze Podium ist sichtbar","Alle drei ausgezeichneten Werke sind gemeinsam auf dem Beamer zu sehen.","Weiter schliesst den Ablauf ab. Das Podium bleibt sichtbar."],
    done:["Fertig – der Ablauf ist abgeschlossen","Publikum und Jury bleiben geschlossen. Das Podium bleibt sichtbar. Sichere unten die Ergebnisse.","Keine weitere Runde starten."]
  }[phase]||["Ablauf wird geladen","Die Verbindung zur Regie wird geprüft.","Bitte warten."];
  $("flow-title").textContent=copy[0];$("flow-instruction").textContent=copy[1];$("flow-next-action").textContent=guidedUncertain?"Die letzte Aktion ist noch nicht eindeutig bestätigt. Der nächste Klick auf Weiter lädt nur den tatsächlichen Stand und löst keinen neuen Schritt aus.":copy[2];
  const setup=phase==="setup"||(flow?.conflict&&!flow?.juryExpected);$("flow-setup").hidden=!setup;
  const juryValid=Number.isInteger(Number($("flow-jury-count").value))&&Number($("flow-jury-count").value)>=1&&Number($("flow-jury-count").value)<=100;
  let blocked=flow?.blockedReason||"";if(phase==="voting"&&!remaining&&!flow?.conflict)blocked="";
  if(tieFormDirty&&["results","announcement"].includes(phase))blocked="Ungespeicherte Gleichstandsänderungen zuerst speichern oder ausdrücklich verwerfen.";
  $("flow-blocked").textContent=blocked;$("flow-blocked").hidden=!blocked;
  const canNext=phase==="voting"?!remaining&&!flow?.conflict:flow?.canNext;
  if(typeof renderBackupStatus==="function")renderBackupStatus();
  if(typeof renderRestore==="function")renderRestore();
  const localBlocked=!!adminData?.localCopy&&(!adminData.localCopy.ready||typeof localCopyReady!=="function"||!localCopyReady());
  const journalBlocked=localBlocked||!!adminData?.journal&&(adminData.journal.blocked||adminData.journal.recoveryRequired||adminData.journal.pending>0);
  const pendingRestore=typeof restorePending!=="undefined"&&!!restorePending;
  const pendingBackup=typeof backupsPending==="function"&&backupsPending();
  if(pendingBackup&&!guidedUncertain)blocked="CSV und PDF der letzten Runde werden zuerst gesichert. Hinweise zur Sicherung stehen unten.";$("flow-blocked").textContent=blocked;$("flow-blocked").hidden=!blocked;
  if(pendingRestore){blocked="Wiederherstellung noch nicht eindeutig bestätigt. Zuerst den Wiederherstellungsbeleg unten prüfen.";$("flow-blocked").textContent=blocked;$("flow-blocked").hidden=false;}
  if(journalBlocked){blocked=localBlocked?"Zuerst den lokalen Sicherungsordner wählen und die laufende Sicherung bestätigen lassen.":adminData.journal.recoveryRequired?"Die laufende Zweitsicherung muss zuerst wiederhergestellt werden.":"Stimmen werden noch unabhängig gesichert. Bitte die Bestätigung der Zweitsicherung abwarten.";$("flow-blocked").textContent=blocked;$("flow-blocked").hidden=false;}
  button.disabled=adminBusy||pendingRestore||journalBlocked||!flow||(!guidedUncertain&&pendingBackup)||(!guidedUncertain&&(!canNext||!!blocked||(setup&&!juryValid)));
  button.hidden=!!flow?.conflict&&!guidedUncertain||phase==="done";
  button.textContent=adminBusy?"Bitte warten …":"Weiter";
  if(!blocked&&flow?.reviewWarning){$("flow-blocked").textContent=flow.reviewWarning;$("flow-blocked").hidden=false;}
  $("flow-resume").hidden=!flow?.conflict||guidedUncertain;$("flow-resume").disabled=adminBusy||pendingRestore||(setup&&!juryValid);
  $("flow-downloads").hidden=phase!=="done";
  if(typeof stageControls==="function")stageControls(flow,button);
  const advanced=$("advanced-regie");$("tie-decision").hidden=!(advanced?.open||phase==="results"&&(adminData.tieBreak?.groups?.length||0)>0);
}
async function guidedAdvance(action="next"){
  if(typeof restorePending!=="undefined"&&restorePending){message("Zuerst die ausstehende Wiederherstellung prüfen.",true);return}
  if(adminBusy)return;
  if(typeof juryGate==="function"&&!juryGate())return;
  if(adminData?.localCopy&&(!adminData.localCopy.ready||typeof localCopyReady!=="function"||!localCopyReady())){message("Zuerst die laufende lokale Sicherung auf diesem Regiecomputer bestätigen.",true);return}
  if(adminData?.journal&&(adminData.journal.blocked||adminData.journal.recoveryRequired||adminData.journal.pending>0)){message("Zuerst die laufende Zweitsicherung bestätigen oder wiederherstellen.",true);return}
  if(!guidedUncertain&&typeof backupsPending==="function"&&backupsPending()){message("Zuerst die CSV- und PDF-Sicherung dieser Runde abschliessen.",true);return}
  return adminMutation(async()=>{
    if(guidedUncertain){const loaded=await loadAdmin(true);await loadState();if(loaded){guidedUncertain=false;guidedPending=null;session.removeItem("ll_flow_pending");message("Aktueller Schritt geladen. Lies die angezeigte nächste Aktion, bevor du nochmals Weiter klickst.")}renderGuidedFlow();return}
    const flow=adminData?.flow;if(!flow)return;
    if(tieFormDirty){message("Ungespeicherte Gleichstandsänderungen zuerst speichern oder ausdrücklich verwerfen.",true);return}
    const key=JSON.stringify([action,flow.revision]);if(guidedPending?.key!==key)guidedPending={key,operationId:crypto.randomUUID()};
    const payload={flowAction:action,expectedRevision:flow.revision,operationId:guidedPending.operationId,...(!flow.juryExpected?{juryExpected:Number($("flow-jury-count").value)}:{})};
    session.setItem("ll_flow_pending",JSON.stringify(guidedPending));guidedUncertain=true;
    try{const response=await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify(payload)});if(response.ok!==true||!Number.isInteger(response.revision))throw Error("Schritt wurde nicht bestätigt.");const loaded=await loadAdmin(true);await loadState();if(!loaded||adminData.flow?.revision!==response.revision)throw Error("Bestätigten Schritt noch nicht geladen.");guidedPending=null;guidedUncertain=false;session.removeItem("ll_flow_pending");message("Schritt bestätigt.");}
    catch(e){message(`${e.message} Weiter prüft zuerst nur den tatsächlichen Stand.`,true)}
    renderGuidedFlow();$("guided-flow").scrollIntoView({block:"start"});
  });
}
function renderProjection(){
  if(activeView!=="beamer")return;
  const projection=state?.projection||{},phase=projection.phase||"setup",podium=["third","second","first","podium","done"].includes(phase);
  $("projector-view").hidden=podium;$("podium-view").hidden=!podium;
  $("projector-label").textContent=["presentation","voting","review"].includes(phase)?`LEBEN LESEN · Buch ${projection.team}`:"LEBEN LESEN";
  $("projector-title").textContent=["presentation","voting","review"].includes(phase)?String(projection.title||"").replace(/^\d{2} · /,""):phase==="announcement"?"Die Entscheidung ist gefallen.":phase==="results"?"Die Auswertung läuft.":"Wir starten gleich.";
  $("projector-copy").textContent=phase==="presentation"?"Jetzt wird dieses Buch vorgestellt.":phase==="voting"?(roundRemaining(state)>0?"Jetzt bewerten und speichern.":"Zeit abgelaufen. Vielen Dank für eure Stimmen."):phase==="review"?"Vielen Dank. Gleich geht es weiter.":"Der QR-Code bleibt zum Wiedereinstieg sichtbar.";
  if(typeof showQuestions==="function")showQuestions($("projection-questions"),phase);
  $("projector-clock").hidden=phase!=="voting";$("projector-clock").textContent=formatRoundTime(roundRemaining(state));
}

function invalidateTieDecision(){if(adminData){adminData={...adminData,tieBreak:undefined,rankedTeams:[]};tieFormSignature="";renderTieDecision()}}
function updateTieControls(){
  const tie=adminData?.tieBreak, ready=!!tie&&!tieFormDirty&&!tie.unresolved&&(adminData.rankedTeams?.length||0)>=3;
  document.querySelectorAll("[data-podium-step]").forEach(button=>button.disabled=adminBusy||(Number(button.dataset.podiumStep)>0&&(!ready||adminData.settings.audienceOpen||adminData.settings.juryOpen)));
  $("export-presentation").disabled=adminBusy||!ready;$("export-csv").disabled=adminBusy||tieFormDirty;
  if(typeof renderGuidedFlow==="function")renderGuidedFlow();
  const draftStatus=$("tie-draft-status");if(draftStatus)draftStatus.hidden=!tieFormDirty;
  const save=$("save-tie-decision");if(save)save.disabled=adminBusy||!tie?.canDecide;
  document.querySelectorAll("#tie-decision input, #tie-decision select, #tie-decision textarea").forEach(el=>el.disabled=adminBusy||!tie?.canDecide);
}
function renderTieDecision(){
  const tie=adminData?.tieBreak, signature=JSON.stringify([tie?.snapshot,tie?.revision,tie?.canDecide,tie?.unresolved]);
  if(signature!==tieFormSignature){tieFormSignature=signature;tieFormDirty=false;pendingTieDecision=null;
    if(!tie){$("tie-decision").innerHTML='<p role="status">Gleichstandsprüfung wird geladen. Bitte Regie aktualisieren.</p>';updateTieControls();return}
    const groups=tie.groups||[];
    const status=tie.unresolved?"Gleichstand offen – Siegerfreigabe und Präsentationsexport gesperrt.":tie.decision?"Gleichstand verbindlich entschieden. Die gespeicherte Reihenfolge gilt für Podium und Export.":"Kein vollständiger Gleichstand. Es ist kein zusätzlicher Entscheid nötig.";
    const previous=tie.previousDecision&&tie.unresolved?'<p class="tie-warning">Der frühere Entscheid gilt für einen anderen Abstimmungsstand. Bitte neu prüfen und bestätigen.</p>':"";
    const receipt=tie.decision?`<div class="tie-receipt"><h4>Gespeicherter Entscheid</h4><p>${escapeHtml(new Date(tie.decision.decidedAt).toLocaleString("de-CH"))}</p><ol>${tie.decision.order.map(team=>`<li>${escapeHtml(adminData.results.find(r=>r.team===team)?.title||team)}</li>`).join("")}</ol><p>${escapeHtml(tie.decision.reason)}</p><small>Beleg: ${escapeHtml(tie.decision.id)}</small></div>`:"";
    const fields=groups.map((group,g)=>`<fieldset><legend>Gleichstand um Platz ${group.startPlace}${group.teams.length>1?` bis ${group.startPlace+group.teams.length-1}`:""}</legend>${group.teams.map((_,index)=>{const place=group.startPlace+index, selected=tie.decision?.order[place-1]||"";return `<label for="tie-${g}-${index}">${place}. Platz<select id="tie-${g}-${index}" data-tie-group="${g}" data-tie-place="${place}" required><option value="">Bitte Team ausdrücklich wählen</option>${group.teams.map(team=>`<option value="${escapeHtml(team.team)}"${selected===team.team?' selected':''}>${escapeHtml(team.title)}</option>`).join("")}</select></label>`}).join("")}</fieldset>`).join("");
    $("tie-decision").innerHTML=`<h3>Gleichstand entscheiden</h3><p class="tie-status" role="status">${status}</p>${previous}${receipt}<p id="tie-draft-status" class="tie-warning" role="status" hidden>Ungespeicherte Änderungen – Siegerfreigabe und Exporte sind gesperrt. Den neuen Entscheid speichern oder die Änderungen ausdrücklich verwerfen.</p>${groups.length?`<p>Führe den Losentscheid ausserhalb der Software durch und wähle hier für jeden angezeigten Platz genau ein Team. Kein Team darf doppelt vorkommen. Eine gespeicherte Reihenfolge ändert keine Punktzahl.</p><p>${tie.canDecide?"Alle Plätze prüfen und den Entscheid ausdrücklich bestätigen.":"Zuerst «Runde schliessen» und «Präsentation verbergen» anklicken, dann «Aktualisieren»."}</p>${fields}<label for="tie-reason">Dokumentation des Entscheids (12–500 Zeichen)<textarea id="tie-reason" minlength="12" maxlength="500" rows="3" placeholder="Zum Beispiel: Losentscheid am 18.12.; Ziehungsreihenfolge mit zwei Zeugen geprüft.">${escapeHtml(tie.decision?.reason||"")}</textarea></label><label class="tie-confirm"><input id="tie-confirm" type="checkbox"> Ich habe jede Platzierung und die Dokumentation geprüft und bestätige diesen Entscheid verbindlich.</label><button id="save-tie-decision" type="button">Gleichstandsentscheid verbindlich speichern</button> <button id="discard-tie-draft" type="button">Ungespeicherte Änderungen verwerfen</button><p>Danach auf die Speicherbestätigung warten. Bei einer Verbindungsstörung zuerst «Aktualisieren» und den gespeicherten Beleg prüfen.</p>`:""}`;
    if(groups.length){$("save-tie-decision").onclick=saveTieDecision;$("discard-tie-draft").onclick=()=>{tieFormSignature="";renderTieDecision();message("Ungespeicherte Änderungen verworfen. Es gilt ausschliesslich der angezeigte gespeicherte Stand.")};for(const event of ["input","change"])$("tie-decision")["on"+event]=()=>{tieFormDirty=true;updateTieControls()};}
  }
  updateTieControls();
}
async function saveTieDecision(){
  if(adminBusy)return;
  const tie=adminData?.tieBreak;if(!tie?.canDecide)return message("Zuerst Runde schliessen und Präsentation verbergen.",true);
  const order=[...tie.baseOrder];for(let g=0;g<tie.groups.length;g++){const group=tie.groups[g],chosen=group.teams.map((_,i)=>$("tie-"+g+"-"+i).value);if(chosen.some(t=>!group.teams.some(x=>x.team===t))||new Set(chosen).size!==chosen.length)return message("Für jeden angezeigten Platz genau ein anderes Team wählen. Kein Feld darf leer sein.",true);chosen.forEach((team,i)=>order[group.startPlace-1+i]=team)}
  const reason=$("tie-reason").value.trim();if(reason.length<12||reason.length>500||!$("tie-confirm").checked)return message("Dokumentation mit 12–500 Zeichen eingeben und die verbindliche Bestätigung ankreuzen.",true);
  const payload={snapshot:tie.snapshot,expectedDecisionId:tie.revision,order,reason,confirmed:true};const key=JSON.stringify(payload);if(pendingTieDecision?.key!==key)pendingTieDecision={key,operationId:crypto.randomUUID()};
  return adminMutation(async()=>{try{const result=await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({tieDecision:{...payload,operationId:pendingTieDecision.operationId}})});if(result.ok!==true||!result.decisionId)throw Error("Entscheid nicht bestätigt.");await loadAdmin(true);if(adminData?.tieBreak?.decision?.id!==result.decisionId)throw Error("Gespeicherten Beleg noch nicht geladen. Bitte aktualisieren und prüfen.");message("Gleichstandsentscheid gespeichert. Reihenfolge und Beleg unten prüfen; danach die Plätze freigeben.")}catch(e){message(`${e.message} Keine neue Siegerfreigabe: zuerst aktualisieren und den gespeicherten Beleg prüfen.`,true)}});
}

function renderResults(){const order=adminData.rankedTeams?.length?adminData.rankedTeams:adminData.tieBreak?.baseOrder||[],rank=new Map((adminData.rankedTeams||[]).map((team,i)=>[team,i+1]));const rows=[...adminData.results].sort((a,b)=>(order.indexOf(a.team)<0?100:order.indexOf(a.team))-(order.indexOf(b.team)<0?100:order.indexOf(b.team)));$("results").innerHTML=`<table><thead><tr><th>Rang</th><th>Team</th><th>Publikum</th><th>Stimmen</th><th>Jury</th><th>Wertungen</th><th>50/50</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${rank.get(r.team)||(r.final==null?"–":"offen")}</td><td><b>${escapeHtml(r.title)}</b></td><td>${r.audience?Number(r.audience.total).toFixed(2):"–"}</td><td>${r.audience?.voters??0}</td><td>${r.jury?Number(r.jury.total).toFixed(2):"–"}</td><td>${r.jury?.voters??0}</td><td>${r.final==null?"–":Number(r.final).toFixed(2)}</td></tr>`).join("")}</tbody></table>`}
async function adminMutation(action){
  if(typeof restorePending!=="undefined"&&restorePending){message("Zuerst die ausstehende Wiederherstellung prüfen.",true);return}
  if(adminBusy)return;
  adminBusy=true;adminGeneration++;
  const controls=[...document.querySelectorAll("#admin-dashboard button, #admin-dashboard input, #admin-dashboard select")];
  controls.forEach(el=>el.disabled=true);
  try{return await action()}finally{adminBusy=false;controls.forEach(el=>el.disabled=false);updateRoundTimer();if(adminData)updateTieControls();if(typeof renderRestore==="function")renderRestore()}
}
async function saveSettings(){return adminMutation(async()=>{try{await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({activeTeam:$("active-team").value,audienceOpen:$("audience-open").checked,juryOpen:$("jury-open").checked})});settingsDirty=false;message("Auswahl gespeichert. Die Bewertung beginnt erst mit «90 Sekunden starten».");await loadState();await loadAdmin(true)}catch(e){message(e.message,true)}})}
async function setPodium(step){return adminMutation(async()=>{if(step>0&&(tieFormDirty||adminData?.tieBreak?.unresolved)){message("Gleichstand zuerst verbindlich entscheiden und speichern.",true);return}if(step>0&&($("audience-open").checked||$("jury-open").checked)){message("Bitte Publikum und Jury zuerst schliessen und den Status speichern.",true);return}try{await api("/voting-admin",{method:"POST",headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({podiumStep:step,resultsVisible:step>0})});message(step===0?"Präsentation verborgen.":step===4?"Das ganze Podium ist freigegeben.":`${step===1?"3.":step===2?"2.":"1."} Platz freigegeben.`);await loadAdmin(true)}catch(e){message(e.message,true)}})}
const cleanTitle = title => escapeHtml(title.replace(/^\d{2} · /,""));
const presentationQrData = "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NDAiIGhlaWdodD0iNjQwIiB2aWV3Qm94PSIwIDAgNDEgNDEiIHNoYXBlLXJlbmRlcmluZz0iY3Jpc3BFZGdlcyI+PHBhdGggZmlsbD0iI2ZmZmZmZiIgZD0iTTAgMGg0MXY0MUgweiIvPjxwYXRoIHN0cm9rZT0iIzAwMDAwMCIgZD0iTTQgNC41aDdtMiAwaDJtNSAwaDJtMSAwaDNtMSAwaDFtMiAwaDdNNCA1LjVoMW01IDBoMW0yIDBoMW0yIDBoMW0yIDBoMW0yIDBoMW0xIDBoMW01IDBoMW01IDBoMU00IDYuNWgxbTEgMGgzbTEgMGgxbTEgMGgxbTIgMGgybTEgMGgzbTMgMGgzbTEgMGgxbTEgMGgxbTEgMGgzbTEgMGgxTTQgNy41aDFtMSAwaDNtMSAwaDFtMSAwaDVtMiAwaDFtMSAwaDFtNCAwaDJtMiAwaDFtMSAwaDNtMSAwaDFNNCA4LjVoMW0xIDBoM20xIDBoMW0xIDBoMW0xIDBoMW0yIDBoNG0xIDBoNG0xIDBoMW0yIDBoMW0xIDBoM20xIDBoMU00IDkuNWgxbTUgMGgxbTEgMGgxbTEgMGgzbTQgMGgybTcgMGgxbTUgMGgxTTQgMTAuNWg3bTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTEgMGg3TTEyIDExLjVoMW0yIDBoMm0zIDBoMW0xIDBoMW0xIDBoM000IDEyLjVoMW0xIDBoNW00IDBoNG0xIDBoMm00IDBoMW0xIDBoMW0xIDBoNU01IDEzLjVoMW0xIDBoMW00IDBoMm0xIDBoMW0xIDBoMm0xIDBoNm0xIDBoMW0yIDBoMm0xIDBoMm0xIDBoMU00IDE0LjVoMW0xIDBoMW0xIDBoMW0xIDBoMm0yIDBoMW0xIDBoNW00IDBoMm0xIDBoMW0zIDBoMW0xIDBoMk01IDE1LjVoMW02IDBoMW0yIDBoM20xIDBoMW01IDBoNG0xIDBoMW0xIDBoM20xIDBoMU00IDE2LjVoMm0xIDBoMTBtMSAwaDFtMiAwaDFtMSAwaDJtMSAwaDFtMSAwaDJtMSAwaDNtMSAwaDJNNiAxNy41aDJtMSAwaDFtMSAwaDFtMSAwaDVtMSAwaDFtMSAwaDRtMiAwaDFtMiAwaDFtNCAwaDJNNCAxOC41aDFtMSAwaDFtMyAwaDFtMSAwaDFtMSAwaDFtNCAwaDRtMSAwaDFtMyAwaDNtMiAwaDNNNSAxOS41aDFtNSAwaDFtMyAwaDFtMiAwaDFtMSAwaDFtMiAwaDFtMSAwaDJtMiAwaDJtMiAwaDJNNyAyMC41aDFtMiAwaDFtMSAwaDRtNSAwaDFtNCAwaDJtMSAwaDFtMSAwaDJtMyAwaDFNNCAyMS41aDJtMSAwaDNtMSAwaDJtMSAwaDJtMSAwaDFtMiAwaDJtMSAwaDJtMiAwaDFtMSAwaDNtMSAwaDJtMSAwaDFNNiAyMi41aDFtMiAwaDJtMiAwaDFtMSAwaDFtMyAwaDJtMyAwaDFtMSAwaDFtMSAwaDJtMSAwaDJtMSAwaDFNNiAyMy41aDFtMiAwaDFtMiAwaDFtNyAwaDFtMiAwaDFtMSAwaDFtMyAwaDFtMSAwaDRtMSAwaDFNNCAyNC41aDFtNSAwaDFtMiAwaDJtMiAwaDNtMSAwaDFtMiAwaDFtMyAwaDJtMSAwaDNNNCAyNS41aDJtMiAwaDFtMiAwaDFtMSAwaDNtMiAwaDFtNCAwaDNtMSAwaDFtMiAwaDFtMiAwaDFtMiAwaDFNNCAyNi41aDFtMiAwaDFtMSAwaDNtMSAwaDJtMyAwaDVtMyAwaDFtNCAwaDFtMSAwaDFtMSAwaDFNNCAyNy41aDFtMSAwaDNtNiAwaDFtMiAwaDFtMSAwaDFtMiAwaDFtMSAwaDFtNiAwaDFtMSAwaDNNNCAyOC41aDFtMSAwaDJtMSAwaDNtNyAwaDFtMSAwaDFtNCAwaDdtMyAwaDFNMTIgMjkuNWgybTEgMGgybTMgMGgxbTEgMGgzbTIgMGgybTMgMGgxbTEgMGgxbTEgMGgxTTQgMzAuNWg3bTIgMGgybTIgMGgzbTQgMGg1bTEgMGgxbTEgMGgxbTEgMGgyTTQgMzEuNWgxbTUgMGgxbTEgMGgxbTIgMGgxbTIgMGgxbTEgMGgxbTIgMGgxbTEgMGg0bTMgMGg0TTQgMzIuNWgxbTEgMGgzbTEgMGgxbTEgMGgybTQgMGgxbTIgMGgxbTQgMGgxbTEgMGg2bTEgMGgxTTQgMzMuNWgxbTEgMGgzbTEgMGgxbTEgMGgybTEgMGgxbTIgMGgxbTEgMGgxbTEgMGgzbTIgMGgzbTIgMGgybTEgMGgyTTQgMzQuNWgxbTEgMGgzbTEgMGgxbTEgMGg0bTIgMGgybTIgMGgxbTEgMGgybTIgMGgxbTEgMGgybTEgMGgxTTQgMzUuNWgxbTUgMGgxbTMgMGgxbTEgMGgxbTEgMGgxbTEgMGgxbTQgMGgybTIgMGgybTEgMGgzTTQgMzYuNWg3bTEgMGgxbTEgMGgzbTEgMGgxbTIgMGgybTEgMGgxbTEgMGgxbTEgMGgxbTEgMGgybTMgMGgxIi8+PC9zdmc+Cg==";
function winnerSlide(winner, place){return `<article class="deck-slide place-${place}"><p class="eyebrow">LEBEN LESEN · ${place}. Platz</p><div class="place-number">${place}</div><h2>${cleanTitle(winner.title)}</h2><p class="team-line">Team ${winner.team}</p><strong>${Number(winner.final).toFixed(2)} <small>/ 20 Punkte</small></strong></article>`}
function overviewSlide(winners){const places=[winners[2],winners[0],winners[1]];return `<article class="deck-slide overview"><p class="eyebrow">Publikum 50 % · Jury 50 %</p><h2>Das Schlusspodium</h2><div class="mini-podium">${places.map((winner,index)=>{const place=[3,1,2][index];return `<div class="mini-place p${place}"><span>${place}. Platz</span><strong>${cleanTitle(winner.title)}</strong><small>Team ${winner.team} · ${Number(winner.final).toFixed(2)} Punkte</small><i>${place}</i></div>`}).join("")}</div></article>`}
function podiumSlides(winners){const opening=`<article class="deck-slide opening"><p class="eyebrow">LEBEN LESEN · Das Finale</p><h2>Die Entscheidung<br>ist gefallen.</h2><p>Publikum 50 % · Jury 50 %</p></article>`;return [opening,winners[2]?winnerSlide(winners[2],3):opening,winners[1]?winnerSlide(winners[1],2):opening,winners[0]?winnerSlide(winners[0],1):opening,winners.length===3&&winners.every(Boolean)?overviewSlide(winners):opening]}

function renderPodiumSlide(){if(!podiumData?.visible||podiumData.winners.length<3)return;const slides=podiumSlides(podiumData.winners);podiumSlide=Math.max(0,Math.min(podiumSlide,Math.min(4,podiumData.step)));$("podium-deck").innerHTML=slides[podiumSlide];$("podium-counter").textContent=`Folie ${podiumSlide+1} / 5`;$(`podium-prev`).disabled=podiumSlide===0;$(`podium-next`).disabled=podiumSlide>=Math.min(4,podiumData.step)}
function concealPodium(){podiumReadSequence++;podiumData={visible:false,step:0,winners:[]};lastPodiumStep=-1;podiumSlide=0;$("podium-curtain").hidden=false;$("podium-stage").hidden=true;$("podium-download").disabled=true;$("podium-deck").innerHTML="";}
async function loadPodium(){const read=++podiumReadSequence;try{const next=await api("/voting-results");if(read!==podiumReadSequence)return;if(typeof next.visible!=="boolean"||!Array.isArray(next.winners))throw Error("Ungültige Podiumsantwort.");if(!stateFresh||state?.resultsVisible!==true){concealPodium();return}podiumData=next;$("podium-curtain").hidden=podiumData.visible;$("podium-stage").hidden=!podiumData.visible;$("podium-download").disabled=!(podiumData.winners?.length===3&&podiumData.winners.every(Boolean));if(!podiumData.visible)return;if(podiumData.step!==lastPodiumStep){podiumSlide=podiumData.step;lastPodiumStep=podiumData.step}renderPodiumSlide()}catch(e){if(read!==podiumReadSequence)return;concealPodium();message("Podiumverbindung unterbrochen. Ergebnisse bleiben bis zur erneuten Bestätigung verborgen.",true)}}
function movePodium(delta){podiumSlide+=delta;renderPodiumSlide()}
function presentationWinners(){
  if(adminData){const expected=Number(adminData.flow?.juryExpected),settings=adminData.settings;if(!settings||settings.activeTeam||settings.roundEndsAt||settings.audienceOpen||settings.juryOpen||!Number.isInteger(expected)||expected<1||expected>100||adminData.results?.length!==10||!adminData.results.every(r=>r.audience||r.jury?Number.isFinite(r.final):r.final===null))return [];if(tieFormDirty||adminData.tieBreak?.unresolved||!Array.isArray(adminData.rankedTeams))return [];return adminData.rankedTeams.map(team=>adminData.results.find(r=>r.team===team)).filter(Boolean).slice(0,3)}
  return podiumData?.visible&&podiumData.step>=3&&podiumData?.winners?.length===3&&podiumData.winners.every(Boolean)?podiumData.winners:[];
}
function exportPresentation(){if(tieFormDirty||adminData?.tieBreak?.unresolved){message("Gleichstand zuerst verbindlich entscheiden und speichern.",true);return}const winners=presentationWinners();if(winners.length<3){message("Die Ersatzpräsentation bleibt gesperrt, bis alle zehn Bücher vollständig bewertet und geschlossen sind.",true);return}const slides=podiumSlides(winners);const html=`<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>LEBEN LESEN · Schlusspodium</title><style>${presentationCss()}</style><body><aside class="export-qr" aria-label="Dauerhafter Zugang zur Abstimmung"><strong>Wieder einsteigen</strong><img src="${presentationQrData}" alt="QR-Code zur Abstimmung"><a href="https://patrickfischerksa.github.io/leben-lesen-abstimmung/">Zur Abstimmung</a></aside><main>${slides.map((s,i)=>`<section class="slide${i===0?" active":""}">${s}</section>`).join("")}</main><nav><button id="prev">Zurück</button><span id="count">1 / ${slides.length}</span><button id="next">Weiter</button><button onclick="print()">Als PDF</button></nav><script>let i=0,s=[...document.querySelectorAll('.slide')],c=document.querySelector('#count');function show(n){i=Math.max(0,Math.min(s.length-1,n));s.forEach((x,j)=>x.classList.toggle('active',j===i));c.textContent=(i+1)+' / '+s.length}prev.onclick=()=>show(i-1);next.onclick=()=>show(i+1);onkeydown=e=>{if(e.key==='ArrowRight'||e.key===' ')show(i+1);if(e.key==='ArrowLeft')show(i-1)};<\/script></body></html>`;const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([html],{type:"text/html"}));a.download="leben-lesen-schlusspodium.html";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
function presentationCss(){return `*{box-sizing:border-box}body{margin:0;background:#17233f;color:#f4f0e8;font-family:Arial,sans-serif}.slide{display:none;min-height:100vh}.slide.active{display:block}.deck-slide{align-items:center;display:flex;flex-direction:column;justify-content:center;min-height:100vh;padding:6vw;text-align:center}.eyebrow{color:#f7cb55;font-weight:800;letter-spacing:.14em;text-transform:uppercase}.deck-slide h2{font:500 clamp(3rem,8vw,8rem)/.92 Georgia,serif;margin:3vh 0}.place-number{background:#ff735d;border-radius:50%;display:grid;font:700 5rem Georgia,serif;height:130px;place-items:center;width:130px}.place-1 .place-number{background:#f7cb55}.place-2 .place-number{background:#38a996}.deck-slide>strong{font-size:clamp(2rem,5vw,5rem)}small{font-size:.35em}.mini-podium{align-items:end;display:grid;grid-template-columns:1fr 1.15fr 1fr;width:min(1400px,94vw)}.mini-place{display:flex;flex-direction:column;gap:12px;justify-content:end;padding:24px}.mini-place i{background:#ff735d;color:#17233f;font:700 7rem Georgia,serif;padding:4vh}.mini-place.p1 i{background:#f7cb55;padding-top:12vh}.mini-place.p2 i{background:#38a996;padding-top:8vh}.mini-place strong{font:500 2rem Georgia,serif}nav{align-items:center;background:#f4f0e8;bottom:18px;color:#17233f;display:flex;gap:10px;left:50%;padding:10px;position:fixed;transform:translateX(-50%)}button{background:#17233f;border:0;color:white;font-weight:700;padding:12px 18px}body{padding-right:220px}.export-qr{align-items:center;background:#f7cb55;color:#17233f;display:flex;flex-direction:column;gap:20px;justify-content:center;position:fixed;inset:0 0 0 auto;width:220px;z-index:20;padding:16px}.export-qr img{width:180px;height:180px;background:white;padding:6px}.export-qr a{color:inherit;font-weight:700}.mini-podium{width:100%}nav{left:calc((100% - 220px)/2)}@media(max-width:800px){body{padding-right:0;padding-bottom:150px}.export-qr{inset:auto 0 0;height:150px;width:100%;display:grid;grid-template-columns:110px 1fr;gap:8px;padding:12px}.export-qr img{grid-column:1;grid-row:1/3;width:110px;height:110px}.export-qr strong,.export-qr a{grid-column:2}.deck-slide{min-height:calc(100vh - 150px);padding:4vw}.mini-place{padding:4px}.mini-place strong{font-size:1.2rem}.mini-place i{font-size:4rem}.export-qr~nav,nav{bottom:160px;left:50%;width:calc(100% - 16px);justify-content:center}nav button{padding:8px}}@media print{nav{display:none}.slide{display:block!important;break-after:page}.deck-slide{height:100vh}}`}
function csvCell(value){let text=String(value);if(typeof value==="string"&&/^[\s\uFEFF]*[=+@-]/.test(text))text="\'"+text;return `"${text.replaceAll('"','""')}"`;}
function exportCsv(){if(!adminData)return;if(tieFormDirty){message("Ungespeicherte Gleichstandsänderungen zuerst speichern oder ausdrücklich verwerfen.",true);return}const head=["Team","Publikum Punkte","Publikum Stimmen","Jury Punkte","Jury Stimmen","Gesamt 50/50","Rang","Gleichstandsbeleg","Entscheidzeitpunkt","Entscheiddokumentation"];const lines=[head,...adminData.results.map(r=>[r.title,r.audience?Number(r.audience.total).toFixed(3):"",r.audience?.voters??0,r.jury?Number(r.jury.total).toFixed(3):"",r.jury?.voters??0,r.final==null?"":Number(r.final).toFixed(3),adminData.rankedTeams?.includes(r.team)?adminData.rankedTeams.indexOf(r.team)+1:"",adminData.tieBreak?.decision?.id||"",adminData.tieBreak?.decision?.decidedAt||"",adminData.tieBreak?.decision?.reason||""])];const csv=lines.map(row=>row.map(csvCell).join(";")).join("\n");const a=document.createElement("a");a.href=URL.createObjectURL(new Blob(["\ufeff"+csv],{type:"text/csv"}));a.download=`leben-lesen-ergebnis-${new Date().toISOString().slice(0,10)}.csv`;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000)}

document.querySelectorAll("[data-view]").forEach(button=>button.onclick=()=>showView(button.dataset.view));document.querySelectorAll("[data-podium-step]").forEach(button=>button.onclick=()=>setPodium(Number(button.dataset.podiumStep)));$("vote-form").onsubmit=submitVote;$("back-to-teams").onclick=backToTeams;$("next-team").onclick=backToTeams;$("jury-login").onsubmit=e=>login(e,"jury");$("admin-login").onsubmit=e=>login(e,"admin");$("save-settings").onclick=saveSettings;$("refresh-results").onclick=loadAdmin;$("export-csv").onclick=exportCsv;$("export-presentation").onclick=exportPresentation;$("podium-download").onclick=exportPresentation;$("podium-prev").onclick=()=>movePodium(-1);$("podium-next").onclick=()=>movePodium(1);$("podium-fullscreen").onclick=async()=>{try{await document.documentElement.requestFullscreen?.();$("podium-view").scrollIntoView({block:"start"})}catch{message("Vollbild konnte nicht geöffnet werden.",true)}};
if(!document.fullscreenEnabled)$("podium-fullscreen").hidden=true;
$("qr-enlarge").onclick=()=>$("qr-dialog").showModal();
$("return-to-vote").onclick=()=>{if(voteBusy)return;showView(juryToken?"jury":"vote");$("vote-view").scrollIntoView({block:"start",behavior:"smooth"})};
document.addEventListener("keydown",event=>{if($("podium-view").hidden)return;if(event.key==="ArrowLeft")movePodium(-1);if(event.key==="ArrowRight"||event.key===" ")movePodium(1)});
const initialState=loadState();const query=new URLSearchParams(location.search);if(query.has("beamer"))document.body.classList.add("projection-mode");showView(query.has("beamer")?"beamer":query.has("admin")?"admin":query.has("jury")?"jury":query.has("podium")?"podium":juryToken?"jury":"vote");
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

$("flow-next").onclick=()=>guidedAdvance("next");$("flow-resume").onclick=()=>guidedAdvance("resume");$("flow-jury-count").oninput=renderGuidedFlow;$("advanced-regie").addEventListener("toggle",renderGuidedFlow);$("flow-export-csv").onclick=exportCsv;$("flow-export-presentation").onclick=exportPresentation;
