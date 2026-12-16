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
