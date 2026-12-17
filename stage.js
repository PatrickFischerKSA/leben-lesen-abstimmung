// Only the signed-in admin tab can run this view. No commands via URL or postMessage.
const stage=$('stage'), advance=$('stage-next'), launch=$('launch-stage');
let withNames=false,awardOpening=false;
let reportKey='',reportState='',reportFolder,stageBusy=false,lastClose=-1,unlockAt=0;
const awardSteps={announcement:0,third:1,second:2,first:3,podium:4,done:4};
const phaseList=['setup','presentation','voting','review','results',...Object.keys(awardSteps)];
function ranking(d){
  const f=d.flow, ids=d.rankedTeams, s=d.settings;
  if(f.phase!=='results'||f.conflict||!f.canNext||!d.tieBreak||d.tieBreak.unresolved||
    !Number.isInteger(f.juryExpected)||f.juryExpected<1||s.activeTeam||s.roundEndsAt||
    s.audienceOpen||s.juryOpen||s.resultsVisible||s.podiumStep||
    !Array.isArray(ids)||new Set(ids).size!==ids.length||d.results.length!==10)return null;
  const rows=ids.map(id=>d.results.find(r=>r.team===id));
  const empty=d.results.filter(r=>!r.audience&&!r.jury&&r.final===null);
  if(rows.length+empty.length!==10)return null;
  for(const r of rows){
    if(!r)return null;
    const groups=[r.audience,r.jury].filter(Boolean);
    if(!groups.length||!groups.every(g=>Number.isInteger(g.ballots)&&g.ballots>0&&Number.isFinite(g.total)&&g.total>=4&&g.total<=20))return null;
    const score=groups.reduce((sum,g)=>sum+g.total,0)/groups.length;
    if(!Number.isFinite(r.final)||Math.abs(score-r.final)>1e-8)return null;
  }
  return [...rows,...empty];
}
async function localGroups(dir,rows){
  try{
    const file=await (await dir.getFileHandle('LEBEN-LESEN_Gruppenlokal.txt')).getFile();
    if(file.size>64000)return null;
    const groups=JSON.parse(await file.text());
    return rows.every(r=>{
      const g=groups[r.team];
      return g?.title===r.title.replace(/^\d+ · /,'')&&Array.isArray(g.members)&&g.members.length>0&&
        g.members.length<=10&&g.members.every(n=>typeof n==='string'&&n.length<=70&&!/[\r\n]/.test(n));
    })?groups:null;
  }catch{return null}
}
async function juryPDF(rows,lib,stamp,groups){

  const doc=await lib.PDFDocument.create();let page=doc.addPage();
  const regular=await doc.embedFont(lib.StandardFonts.Helvetica),bold=await doc.embedFont(lib.StandardFonts.HelveticaBold);
  const ink=lib.rgb(.08,.14,.24), teal=lib.rgb(.01,.38,.34), white=lib.rgb(1,1,1);
  const text=(v,x,y,size=11,strong=false,color=ink,right=false)=>{
    const font=strong?bold:regular,t=String(v);
    page.drawText(t,{x:right?x-font.widthOfTextAtSize(t,size):x,y,size,font,color});
  };
  const stripe=(y,h,color)=>page.drawRectangle({x:35,y,width:525,height:h,color});
  text('FMS   /   LEBEN LESEN',36,789,12,true,teal);
  text('VERTRAULICH   /   JURY',559,789,11,true,teal,true);
  text('Rangliste',35,729,38,true);
  text('Abstimmung abgeschlossen   ·   '+stamp+' Uhr',36,695,12);
  stripe(631,37,ink);
  ['Rang','Werk','Publikum','Jury','Gesamt'].forEach((v,i)=>text(v,[46,95,335,436,546][i],645,11,true,white,i>1));
  const points=n=>n==null?"–":n.toFixed(3).replace('.',',');
  rows.forEach((r,i)=>{
    const y=631-(i+1)*46;
    stripe(y,46,i===0?lib.rgb(1,.91,.63):i%2?lib.rgb(.94,.96,.97):white);
    text(r.final===null?"–":i+1,52,y+17,14,true);text(r.title,95,y+17,12,true);
    [r.audience,r.jury].forEach((g,k)=>{
      const x=k?436:335;
      text(points(g?.total),x,y+24,11,false,ink,true);
      text((g?.ballots??0)+(g?.ballots===1?' Stimme':' Stimmen'),x,y+10,9,false,teal,true);
    });
    text(points(r.final),546,y+17,14,true,ink,true);
  });
  text('Je 50 % für Publikum und Jury. Stimmt nur eine Gruppe ab, zählt sie allein.',36,129,11,true);
  text('Die Reihenfolge berücksichtigt bestätigte Gleichstandsentscheide.',36,107);
  text('Ohne Stimmen kein Rang. Es zählen nur Stimmen innerhalb der 90 Sekunden.',36,88);
  if(groups){
    page=doc.addPage();
    text('FMS   /   LEBEN LESEN',36,789,12,true,teal);
    text('VERTRAULICH   /   JURY',559,789,11,true,teal,true);
    text('Ausgezeichnete Gruppen',35,733,31,true);
    text('Gruppenzuordnung aus dem FMS-Projekt   ·   '+stamp+' Uhr',36,699,11);
    rows.filter(r=>r.final!==null).slice(0,3).forEach((r,i)=>{
      const y=634-189*i;
      stripe(y,37,ink);
      text((i+1)+'. Platz     '+r.title,48,y+12,14,true,white);
      groups[r.team].members.forEach((n,k)=>{
        const safe=n.normalize('NFC').replace(/[’‘]/g,"'").replace(/[^ -~\u00a0-\u00ff]/g,'?');
        const size=Math.min(12,238/regular.widthOfTextAtSize(safe,1));
        text(safe,48+256*(k%2),y-30-24*Math.floor(k/2),size);
      });
    });
    text('Vornamen, Nachnamensinitialen und Klassen gemäss Gruppenliste, soweit hinterlegt.',36,86,11);
    text('Nur für die Preisvergabe. Dieses Dokument bleibt bei der Jury.',36,60,11,true,teal);
  }else text('Gruppenliste fehlt oder passt nicht. Zuordnung über Buchnummer und Titel.',36,50,11,true,teal);
  return doc.save();
}
async function verifiedReport(dir,name,bytes){
  if(!dir||await dir.queryPermission({mode:'readwrite'})!=='granted')throw Error('folder');
  const file=await dir.getFileHandle(name,{create:true}),out=await file.createWritable();
  try{await out.write(bytes);await out.close()}catch(e){await out.abort().catch(()=>{});throw e}
  const read=new Uint8Array(await(await file.getFile()).arrayBuffer());
  if(read.length!==bytes.length||!bytes.every((v,i)=>v===read[i]))throw Error('readback');
}
function juryGate(){
  if(adminData?.flow?.phase!=='results'||guidedUncertain)return true;
  const rows=ranking(adminData);
  return !!rows&&!tieFormDirty&&reportState==='ok'&&reportFolder===backupFolder&&
    reportKey===reportIdentity(adminData,rows)&&$('jury-read').checked&&!stage.open;
}
function reportIdentity(d,rows){return JSON.stringify([d.flow.revision,d.tieBreak.revision,rows])}
function updateReport(d){
  const rows=ranking(d),dir=backupFolder,key=rows?reportIdentity(d,rows):'';
  if(key!==reportKey||dir!==reportFolder||tieFormDirty){
    reportKey=key;reportFolder=dir;reportState='';$('jury-read').checked=false;
  }
  const ok=reportState==='ok',failed=reportState==='failed';
  $('report-confirm').hidden=!ok;$('report-retry').hidden=!failed;
  $('report-status').textContent=ok?(withNames?'Jury-PDF geprüft. Seite 1 zeigt die Rangliste, Seite 2 die ausgezeichneten Gruppen.':'Rangliste gesichert. Gruppenliste fehlt oder passt nicht. Namen anhand der Buchnummern prüfen.'):
    failed?'PDF nicht bestätigt. Ordnerfreigabe und Speicherplatz prüfen.':
    !rows||tieFormDirty?'Zuerst Stimmen und mögliche Gleichstände prüfen.':'Rangliste wird gesichert …';
  if(!rows||reportState||adminBusy||tieFormDirty||!localCopyReady()||backupsPending()||guidedUncertain)return;
  reportState='writing';
  const now=new Date(),stamp=now.toLocaleString('de-CH',{timeZone:'Europe/Zurich',hour12:false});
  const name='LEBEN-LESEN_JURY_Rangliste_'+now.toISOString().replace(/[:.]/g,'-')+'.pdf';
  let named=false;
  localGroups(dir,rows).then(groups=>{
    named=!!groups;
    return juryPDF(rows,window.PDFLib,stamp,groups);
  }).then(bytes=>{
    if(reportKey!==key||dir!==reportFolder)throw Error('changed');
    return verifiedReport(dir,name,bytes);
  })
    .then(()=>{if(reportKey===key&&dir===reportFolder){withNames=named;reportState='ok'}})
    .catch(()=>{if(reportKey===key&&dir===reportFolder)reportState='failed'});
}
function stageControls(f,button){
  $('jury-report').hidden=f?.phase!=='results';
  if(f?.phase==='results'){
    updateReport(adminData);
    if(!juryGate())button.disabled=true;
  }else if(reportKey){reportKey='';reportState='';$('jury-read').checked=false}
  $('stage-entry').hidden=!f||!phaseList.includes(f.phase)||f.phase==='results';
  launch.textContent=f?.phase==='setup'?'Beamer starten':'Im Beamermodus fortfahren';
  launch.disabled=adminBusy||!f||!!f.conflict||(f.phase==='setup'&&button.disabled);
  if(f&&Object.hasOwn(awardSteps,f.phase)){
    launch.textContent='Podest anzeigen';
    button.hidden=true;
    $("flow-next-action").textContent='Auf dem Podest kannst du die Plätze einzeln aufdecken.';
  }
  if(f?.phase==='results'&&!guidedUncertain)button.textContent='Siegerverkündung starten';
  if(stage.open)paintStage();
}
function paintStage(){
  const f=adminData?.flow,valid=!!adminToken&&activeView==='admin'&&f&&!f.conflict&&phaseList.includes(f.phase);
  if(awardOpening&&(!valid||f.phase==='results')){
    $('stage-book').hidden=true;
    $('awards').hidden=false;
    paintAwards({phase:'announcement'});
    advance.disabled=true;
    return;
  }
  const phase=valid?f.phase:'pause',time=roundRemaining(adminData?.settings), voting=phase==='voting';
  const blocked=$('flow-next').disabled;
  const end=phase==='results',book=Number(f?.book);
  const awards=Object.hasOwn(awardSteps,phase);
  $('awards').hidden=!awards;
  $('stage-book').hidden=awards;
  showQuestions($('stage-questions'),phase);
  if(awards){paintAwards(f);return}
  $('stage-index').textContent=valid&&!end?'BUCH  '+String(book).padStart(2,'0')+' / 10':'';
  $('stage-title').textContent=end?'Vielen Dank!':!valid?'Pause':phase==='setup'?'Willkommen':f.title.replace(/^\d+ · /,'');
  $('stage-label').textContent=end?'Abstimmung beendet':voting&&time?'Jetzt abstimmen':phase==='presentation'?'Buchvorstellung':'LEBEN LESEN';
  $('stage-time').textContent=voting?formatRoundTime(time):'';
  stage.querySelector('aside').hidden=end||!valid;
  $('stage-note').textContent=end?'Die Jury prüft das Ergebnis.':!valid?'Bitte kurz warten.':guidedUncertain?'Verbindung wird geprüft.':
    voting&&time?'Bewertung auf dem eigenen Gerät speichern.':phase==='presentation'?'Die Abstimmung beginnt nach der Vorstellung.':
    phase==='review'&&!blocked?'Die Runde ist abgeschlossen.':'Bitte kurz warten.';
  const label=guidedUncertain?'Stand prüfen':phase==='presentation'?'Abstimmung starten · 90 s':
    voting?(time?'Abstimmung läuft':'Runde abschliessen'):phase==='review'?(book===10?'Abstimmung beenden':'Weiter zu Buch '+String(book+1).padStart(2,'0')):'Buch 01 vorbereiten';
  advance.hidden=end&&reportState!=='failed';
  $('stage-exit').textContent=end?'Zur privaten Auswertung':'Regie';
  $('stage-exit').title='Private Regie';
  if(end)advance.hidden=true;
  advance.textContent=end?'':label;
  advance.disabled=stageBusy||adminBusy||!valid||Date.now()<unlockAt||
    (end?true:blocked);
  if(!valid||end)return;
  if(voting&&!time&&!blocked&&!guidedUncertain&&!stageBusy&&!document.hidden&&lastClose!==f.revision){
    lastClose=f.revision;
    const rev=f.revision;
    queueMicrotask(()=>{if(stage.open&&adminData?.flow?.revision===rev&&!guidedUncertain&&!$('flow-next').disabled)stepStage()});
  }
}
async function stepStage(){
  if(stageBusy||adminBusy||!stage.open||!$('stage-lock').hidden||!adminToken||activeView!=='admin')return;
  const f=adminData?.flow;
  if(!f||f.conflict||!phaseList.includes(f.phase))return;
  if(f.phase==='results')return;
  if($('flow-next').disabled)return;
  stageBusy=true;advance.disabled=true;
  try{await guidedAdvance('next')}
  finally{unlockAt=Date.now()+900;stageBusy=false;paintStage()}
}
launch.onclick=()=>{
  if(launch.disabled||!adminToken||activeView!=='admin')return;
  session.setItem('ll_stage','on');stage.showModal();paintStage();
  stage.requestFullscreen?.().catch(()=>{});
  if(adminData.flow.phase==='setup')stepStage();
};
advance.onclick=()=>{if(!advance.disabled)stepStage()};
stage.oncancel=e=>e.preventDefault();
function privateControls(open){
  $('stage-exit').hidden=open;
  $('stage-lock').hidden=!open;
  (open?$('stage-back'):$('stage-exit')).focus();
}
$('stage-exit').onclick=()=>privateControls(true);
$('stage-back').onclick=()=>privateControls(false);
$('stage-private').onclick=()=>{
  if(stageBusy||adminBusy||$('stage-lock').hidden)return;
  session.removeItem('ll_stage');privateControls(false);
  if(document.fullscreenElement===stage)document.exitFullscreen().catch(()=>{});
  stage.close();document.body.classList.remove('stage-covered');
  $('guided-flow').scrollIntoView({block:'start'});
};
$('report-retry').onclick=()=>{reportState='';renderGuidedFlow()};
$('jury-read').onchange=()=>renderGuidedFlow();
if(activeView==='admin'&&session.getItem('ll_stage')==='on'){stage.showModal();paintStage()}else document.body.classList.remove('stage-covered')
if(adminData)renderGuidedFlow();

function showQuestions(container,phase){
  if(!container)return;
  container.hidden=!['presentation','voting','review'].includes(phase);
  if(container.hidden||container.childElementCount||typeof criteria==='undefined')return;
  for(const [,name,question] of criteria){
    const row=document.createElement('div'),label=document.createElement('b'),copy=document.createElement('span');
    label.textContent=name;copy.textContent=question;
    row.append(label,copy);container.append(row);
  }
}

function releasedPlaces(f,s,winners){
  const step=awardSteps[f.phase];
  if(f.conflict||!step||s.podiumStep!==step||s.resultsVisible!==true||
    s.activeTeam||s.roundEndsAt||s.audienceOpen||s.juryOpen||winners.length>3)return [];
  return [2,1,3].map(place=>place>=4-step?winners[place-1]:null);
}
function paintAwards(f){
  const step=awardSteps[f.phase],places=step?releasedPlaces(f,adminData.settings,presentationWinners()):[];
  const ready=step===0||places.length===3;
  $('stage-index').textContent='SIEGEREHRUNG';
  $('stage-exit').textContent='‹';
  $('stage-exit').title='Zur privaten Regie';
  const box=$('awards');
  const key=JSON.stringify([step,places]);
  if(box.dataset.key!==key){
    box.dataset.key=key;
    const cards=[2,1,3].map((n,i)=>{
      const r=places[i],fresh=step===4-n, vacant=ready&&n>=4-step&&!r;
      return '<div class="award rank'+n+(fresh?' current':'')+(r||vacant?' revealed':'')+'">'+
        '<div class="honour">'+(r?'<small>BUCH '+escapeHtml(r.team)+'</small><b>'+cleanTitle(r.title)+'</b><span>'+Number(r.final).toFixed(3).replace('.',',')+' / 20</span>':vacant?'<b>Nicht vergeben</b>':'')+'</div>'+
        '<div class="plinth"><strong>'+n+'</strong></div></div>';
    });
    const title=!ready?'Siegerehrung':step===0?'Die Entscheidung ist gefallen':step<4?'Der '+(4-step)+'. Platz':'Herzlichen Glückwunsch!';
    box.innerHTML='<h2>'+title+'</h2><div class="rostrum">'+cards.join('')+'</div>';
    if(ready)festiveReveal(box,step);
  }
  advance.hidden=f.phase==='done';
  advance.textContent=guidedUncertain&&!adminBusy?'Weiter':({announcement:'3. Platz aufdecken',third:'2. Platz aufdecken',second:'1. Platz aufdecken',first:'Gesamtes Podest',podium:'Abschliessen'})[f.phase]||'';
  advance.disabled=stageBusy||adminBusy||Date.now()<unlockAt||$('flow-next').disabled||!ready;
}
// The jury check must complete while the private dashboard is still active.
$('flow-next').onclick=()=>{
  if(adminData?.flow?.phase!=='results'||guidedUncertain)return guidedAdvance('next');
  if(!juryGate()||adminBusy||$('flow-next').disabled)return;
  awardOpening=true;
  const transition=guidedAdvance('next');
  session.setItem('ll_stage','on');stage.showModal();paintStage();
  stage.requestFullscreen?.().catch(()=>{});
  transition.finally(()=>{awardOpening=false;unlockAt=Date.now()+1200;paintStage()});
};

async function listReports(){
  const dir=backupFolder,box=$('records-files'),info=$('records-location');
  box.replaceChildren();
  if(!dir){info.textContent='Kein Ordner verbunden. Prüfe den Downloadordner und die Ordnerfreigabe.';return}
  try{
    const files=[];
    for await(const [name,handle] of dir.entries()){
      if(handle.kind==='file'&&/^LEBEN-LESEN_(JURY_Rangliste_|Buch-).+\.(pdf|csv)$/i.test(name))files.push([name,handle]);
    }
    if(dir!==backupFolder)return;
    info.textContent='Ordner «'+dir.name+'» · '+files.length+' Dateien. Ein Klick speichert eine Kopie im Downloadordner.';
    files.sort(([a],[b])=>b.startsWith('LEBEN-LESEN_JURY')-a.startsWith('LEBEN-LESEN_JURY')||b.localeCompare(a));
    for(const [name,handle] of files){
      const btn=document.createElement('button');
      btn.type='button';btn.textContent=name;
      btn.onclick=async()=>{try{requestLocalDownload(await handle.getFile(),name)}catch{info.textContent='Datei nicht lesbar. Bitte die Ordnerfreigabe prüfen.'}};
      box.append(btn);
    }
  }catch{info.textContent='Ordner nicht lesbar. Bitte die Freigabe prüfen.'}
}
$('records').ontoggle=()=>{if($('records').open)listReports()};

// One decorative layer per reveal. It never receives votes or keyboard input.
function festiveReveal(box,step){
  if(!box.querySelector || !document.createElement || !box.isConnected)return;
  const canvas=document.createElement('canvas');
  canvas.className='festive';
  canvas.setAttribute('aria-hidden','true');
  const ctx=canvas.getContext('2d');
  if(!ctx)return;
  box.prepend(canvas);
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const gold='#ffd04c',white='#fff9e8',red='#ff3656',mint='#33efb3';
  const lights=[gold,red,mint,'#ff82ce','#7ecaff'];
  function dot(x,y,r,c){
    ctx.fillStyle=c;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
  }
  function shape(c,...points){
    ctx.fillStyle=c;ctx.beginPath();
    for(let i=0;i<points.length;i+=2)ctx.lineTo(points[i],points[i+1]);
    ctx.closePath();ctx.fill();
  }
  function star(x,y,r,c){
    const p=[];
    for(let i=0;i<10;i++){
      const a=i*Math.PI/5,s=i%2?r*.43:r;
      p.push(x+s*Math.sin(a),y-s*Math.cos(a));
    }
    shape(c,...p);
  }
  function tree(){
    ctx.fillStyle='#db8554';ctx.fillRect(-4,13,8,9);
    for(let i=2;i>=0;i--){
      const y=i*10-18,b=12+4*i;
      shape(['#49ec99','#10bc80','#03875d'][i],0,y,b,y+16,-b,y+16);
      shape(white,0,y,7,y+9,1,y+6,-4,y+9,-7,y+9);
    }
    star(0,-18,7,gold);
    dot(-6,2,2.5,red);dot(6,7,2.4,gold);dot(-9,13,2.6,gold);dot(10,14,2.5,red);
  }
  function santa(){
    shape(red,-16,-6,-9,-21,6,-23,21,-10,10,-12,16,-6);
    dot(20,-9,5,white);dot(0,7,16,white);
    for(let i=-1;i<=1;i++)dot(i*10,13-Math.abs(i)*5,9,white);
    dot(0,-1,13,'#ffc295');
    ctx.lineCap='round';ctx.strokeStyle=white;ctx.lineWidth=7;
    ctx.beginPath();ctx.moveTo(-14,-8);ctx.lineTo(14,-8);ctx.stroke();
    for(const side of [-1,1]){
      dot(side*6,-1,1.8,'#241637');dot(side*9,4,2.6,'#ff806c');
      dot(side*4,9,5.5,white);
    }
    dot(0,5,3,'#f37b61');dot(0,13,2.3,'#9c3345');
  }
  function candle(){
    dot(0,-13,13,'#ffcf482e');
    shape(gold,1,-25,6,-13,-6,-13);dot(0,-13,6,gold);dot(0,-12,3,white);
    ctx.fillStyle=white;ctx.fillRect(-8,-5,16,24);
    for(const y of [1,11])shape(red,-8,y,8,y-6,8,y-1,-8,y+5);
    shape(mint,0,19,-16,12,-12,20,0,22,12,20,16,12);
    dot(0,18,3,red);
  }
  const count=[36,100,130,220,175][step];
  const pieces=Array.from({length:count},(_,i)=>({
    x:Math.random(),delay:Math.random()*1.65,spin:4+Math.random()*7,
    speed:.18+Math.random()*.23,size:.45+Math.random()*.7,gold:i%2===0
  }));
  const start=performance.now();
  let w,h,u,clearZones;
  function frame(now){
    if(!canvas.isConnected||!canvas.clientWidth||!canvas.clientHeight)return;
    if(w!==canvas.clientWidth||h!==canvas.clientHeight){
      w=canvas.clientWidth;h=canvas.clientHeight;u=Math.min(w,h)/760;
      const scale=Math.min(2,window.devicePixelRatio||1,2200/w);
      canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
      ctx.setTransform(scale,0,0,scale,0,0);
      const origin=canvas.getBoundingClientRect();
      clearZones=[...box.querySelectorAll('.honour > *, h2'),...stage.querySelectorAll('header > *')].map(el=>{
        const range=document.createRange();range.selectNodeContents(el);
        const rect=range.getBoundingClientRect();
        return [rect.left-origin.left-6,rect.top-origin.top-3,rect.width+12,rect.height+6];
      });
    }
    const t=reduced?8:(now-start)/1000;
    ctx.clearRect(0,0,w,h);
    // Two swooping strings of bulbs, falling stars and evergreen ornaments.
    for(const side of [0,1]){
      ctx.save();ctx.translate(side*w,0);ctx.scale(side?-1:1,1);
      const cord=x=>h*(.117+.061*Math.sin(x*3.48)-x*.113);
      ctx.beginPath();
      for(let i=0;i<=50;i++)ctx.lineTo(w*.32*i/50,cord(i/50));
      ctx.lineWidth=2*u;ctx.strokeStyle='#dab068';ctx.stroke();
      for(let i=0;i<13;i++){
        const x=(i+.4)/13,y=cord(x);
        const c=lights[(i+side*2)%5];
        ctx.shadowBlur=12*u;ctx.shadowColor=c;
        dot(x*w*.32,y+4*u,4.6*u,c);ctx.shadowBlur=0;
        dot(x*w*.32-u,y+3*u,1.6*u,white);
      }
      for(let i=0;i<18;i++){
        const x=w*(.018+.205*((i*19)%23)/23),y=h*(.21+.245*((i*13)%19)/19);
        star(x,y,(i%4===0?6:2.8)*u,i%3?'#fff8':gold);
      }
      for(let i=0;i<3;i++){
        const x=w*(.05+i*.076), y=h*[.29,.224,.19][i];
        ctx.beginPath();ctx.moveTo(x,cord(x/(w*.32)));ctx.lineTo(x,y);ctx.stroke();
        ctx.save();ctx.translate(x,y);ctx.rotate(.1*Math.sin(t*2+i));ctx.scale(u*1.08,u*1.08);
        [tree,santa,candle][(side+i)%3]();ctx.restore();
      }
      ctx.restore();
    }
    if(t>=8){for(const zone of clearZones)ctx.clearRect(...zone);return}
    for(const p of pieces){
      const a=t-p.delay,y=a*p.speed;
      if(a<0||y>1.05)continue;
      ctx.save();ctx.translate(w*p.x+u*38*Math.sin(a*3+p.spin),h*y);
      ctx.rotate(a*p.spin*.55);ctx.scale(u*p.size,u*p.size);
      ctx.fillStyle=p.gold?(Math.sin(a*p.spin)>0?'#ffca24':'#fff1a5'):(Math.sin(a*p.spin)>0?'#adcbef':'#fff');
      ctx.fillRect(-3,-7,6,14*Math.cos(a*p.spin));ctx.restore();
    }
    for(let i=0;i<(step>=3?16:10);i++){
      const a=(t-i*.24)/3.6;
      if(a<0||a>1)continue;
      const x=-.05+a*(.36+.065*(i%4)),y=.74-.43*Math.sin(Math.PI*a)+.04*(i%3);
      const px=(i%2?1-x:x)*w,py=y*h;
      // Fade the whole ornament before it reaches a title or score.
      let opacity=1;
      for(const [left,top,width,height] of clearZones){
        const distance=Math.hypot(Math.max(left-px,0,px-left-width),Math.max(top-py,0,py-top-height));
        opacity=Math.min(opacity,(distance/u-33)/20);
      }
      if(opacity<=0)continue;
      ctx.save();ctx.globalAlpha=opacity;ctx.translate(px,py);
      ctx.rotate(.4*Math.sin(10*a+i));ctx.scale(1.4*u,1.4*u);
      [tree,santa,candle][i%3]();ctx.restore();
    }
    for(const zone of clearZones)ctx.clearRect(...zone);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
