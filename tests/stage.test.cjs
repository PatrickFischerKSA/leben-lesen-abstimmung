const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const lib=require('../vendor/pdf-lib-1.17.1.min.js');
const source=fs.readFileSync(path.join(__dirname,'../stage.js'),'utf8');
function fixture(){
 const ids={},$=id=>ids[id]??={hidden:true,disabled:false,open:false,checked:false,querySelector:()=>$('aside'),showModal(){this.open=true},close(){this.open=false},scrollIntoView(){},focus(){}};
 const results=Array.from({length:10},(_,i)=>({team:String(i+1).padStart(2,'0'),title:'Werk '+(i+1),jury:{ballots:3,total:19-i},audience:{ballots:240,total:20-i},final:19.5-i}));
 const d={results,settings:{},rankedTeams:results.map(r=>r.team),tieBreak:{unresolved:false},flow:{phase:'setup',book:1,revision:0,juryExpected:3,canNext:true,title:'01 · Altern'}};
 let bytes,steps=0;
 const c=vm.createContext({$,session:{getItem(){},setItem(){},removeItem(){}},document:{body:{classList:{remove(){}}}},window:{PDFLib:lib},activeView:'admin',adminData:d,adminToken:'test',adminBusy:false,guidedUncertain:false,tieFormDirty:false,renderGuidedFlow(){},localCopyReady:()=>true,backupsPending:()=>false,roundRemaining:()=>0,formatRoundTime:()=>'00:00',queueMicrotask,Uint8Array,
 backupFolder:{queryPermission:async()=>'granted',getFileHandle:async()=>({createWritable:async()=>({write:async b=>bytes=b,close:async()=>{}}),getFile:async()=>({arrayBuffer:async()=>bytes})})},
 guidedAdvance:async action=>{const f=d.flow;steps++;f.revision++;if(action==='repeat'){f.phase='voting';f.canRepeat=false;return}
 if(f.phase==='review'&&f.book<10){f.book++;f.phase='presentation'}else f.phase=({setup:'presentation',presentation:'voting',voting:'review',review:'results'})[f.phase];}});
 vm.runInContext(source,c);
 return {c,d,$,steps:()=>steps,bytes:()=>bytes};
}
const tick=()=>new Promise(r=>setTimeout(r,5));
test('ten books, one close per deadline, extra vote when missing, private PDF before announcement',async()=>{
 const {c,d,$,steps,bytes}=fixture();
 $('launch-stage').onclick();await tick();
 for(let b=1;b<=10;b++){
  assert.equal(d.flow.book,b);assert.equal(d.flow.phase,'presentation');
  await c.stepStage();await tick();assert.equal(d.flow.phase,'review');
  if(b===1){d.flow.canRepeat=true;await c.stepStage();await tick();assert.equal(d.flow.phase,'review')}
  await c.stepStage();await tick();
 }
 assert.equal(steps(),33);assert.equal(d.flow.phase,'results');
 c.updateReport(d);assert(!c.juryGate());
 for(let i=0;i<100&&!bytes();i++)await tick();
 const pdf=await lib.PDFDocument.load(bytes());assert.equal(pdf.getPageCount(),1);
 if(process.env.STAGE_SAMPLE)fs.writeFileSync(process.env.STAGE_SAMPLE,bytes());
 await tick();c.updateReport(d);assert.equal($('report-confirm').hidden,false);
 $('jury-read').checked=true;assert(!c.juryGate());$('stage').open=false;assert(c.juryGate());
 d.rankedTeams.reverse();assert(!c.juryGate());
});
test('incomplete jury, tie, repeated rank, open voting and pending decisions block results',()=>{
 for(const change of [d=>d.results[0].jury.ballots--,d=>d.tieBreak.unresolved=true,d=>d.rankedTeams[2]='01',d=>d.settings.audienceOpen=true,d=>d.flow.canNext=false]){
  const {c,d}=fixture();d.flow.phase='results';change(d);assert.equal(c.ranking(d),null);assert(!c.juryGate());
 }
});
test('no publication on write error or corrupt readback',async()=>{
 const {c,d,$}=fixture();d.flow.phase='results';c.backupFolder.getFileHandle=async()=>{throw Error('disk full')};
 c.updateReport(d);for(let i=0;i<100&&vm.runInContext('reportState',c)!=='failed';i++)await tick();
 c.updateReport(d);assert(!$('report-retry').hidden);assert(!c.juryGate());
 c.backupFolder.getFileHandle=async()=>({createWritable:async()=>({write:async()=>{},close:async()=>{}}),getFile:async()=>({arrayBuffer:async()=>[0]})});
 await assert.rejects(c.verifiedReport(c.backupFolder,'test',new Uint8Array([1])),/readback/);
});
test('private roster maps by team in server order, missing or mismatched names stay out',async()=>{
 const {c,d}=fixture(), g=Object.fromEntries(d.results.map(r=>[r.team,{title:r.title,members:['Zoë M. · FM1']}]));
 const dir={getFileHandle:async()=>({getFile:async()=>({text:async()=>JSON.stringify(g)})})};
 const groups=await c.localGroups(dir,d.results);assert(groups);
 const b=await c.juryPDF(d.results.reverse(),lib,'16.12.2026',groups);
 assert.equal((await lib.PDFDocument.load(b)).getPageCount(),2);
 if(process.env.STAGE_SAMPLE)fs.writeFileSync(process.env.STAGE_SAMPLE,b);
 g['01'].title='Falsches Werk';assert.equal(await c.localGroups(dir,d.results),null);
});
test('podest only contains released places in order 2,1,3 and stays blank on mismatch',()=>{
 const {c,d}=fixture(),wins=d.results.slice(0,3);
 for(const [step,phase,expected] of [[0,'announcement',''],[1,'third','--03'],[2,'second','02-03'],[3,'first','020103'],[4,'podium','020103'],[4,'done','020103']]){
  const get=(n,visible)=>c.releasedPlaces({phase},{podiumStep:n,resultsVisible:visible},wins).map(r=>r?.team||'-').join('');
  assert.equal(get(step,true),expected);assert.equal(get(step,false),'');assert.equal(get(step+1,true),'');
 }
});
test('all four questions on every book, hidden during private results',()=>{
 const {c}=fixture();c.criteria=Array.from({length:4},(_,i)=>[i,'Criterion '+i,'Question '+i]);
 const doc=c.document;doc.createElement=()=>({children:[],append(...nodes){this.children.push(...nodes);this.childElementCount=this.children.length}});
 const box=doc.createElement();
 for(const phase of ['presentation','voting','review','presentation']){c.showQuestions(box,phase);assert(!box.hidden);assert.equal(box.children.length,4);assert.equal(box.children[3].children[1].textContent,'Question 3')}
 c.showQuestions(box,'results');assert(box.hidden);
});
test('private check stays inline and a delayed announcement starts on a blank podium',async()=>{
 const {c,d,$,bytes}=fixture();
 d.flow.phase='results';c.updateReport(d);
 for(let i=0;i<100&&!bytes();i++)await tick();
 await tick();c.updateReport(d);
 $('stage').showModal();c.paintStage();
 assert.equal($('stage-note').textContent,'Die Jury prüft das Ergebnis.');
 assert($('stage-next').hidden);
 $('stage-exit').onclick();assert($('stage').open);assert(!$('stage-lock').hidden);
 $('stage-back').onclick();assert($('stage').open);
 $('stage-exit').onclick();$('stage-private').onclick();assert(!$('stage').open);
 $('awards').dataset={};let finish;
 c.guidedAdvance=()=>new Promise(resolve=>{finish=resolve});
 $('flow-next').onclick();assert(!$('stage').open);
 $('jury-read').checked=true;$('flow-next').onclick();
 assert($('stage').open);assert($('stage-book').hidden);assert(!$('awards').hidden);
 assert.match($('awards').innerHTML,/Die Entscheidung ist gefallen/);
 assert.doesNotMatch($('awards').innerHTML,/Werk|Regie|PDF|Projektion/);
 assert($('stage-next').disabled);
 d.flow.phase='announcement';finish();await tick();
 assert.equal($('stage-next').textContent,'3. Platz aufdecken');
 assert($('stage-book').hidden);assert($('stage-lock').hidden);
});
test('celebration starts once per confirmed reveal and never on a mismatched result',()=>{
 const {c,d,$}=fixture(),events=[];
 $('awards').dataset={};c.festiveReveal=(_,n)=>events.push(n);
 c.presentationWinners=()=>d.results.slice(0,3);c.escapeHtml=c.cleanTitle=x=>x;
 d.settings.resultsVisible=true;
 for(const [i,phase] of ['announcement','third','second','first','podium','done'].entries()){
   d.flow.phase=phase;d.settings.podiumStep=Math.min(4,i);
   c.paintStage();c.paintStage();
 }
 assert.deepEqual(events,[0,1,2,3,4]);
 d.settings.resultsVisible=false;c.paintStage();
 assert.equal(events.length,5);assert.doesNotMatch($('awards').innerHTML,/Werk/);
});
