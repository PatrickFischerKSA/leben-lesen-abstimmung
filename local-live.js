let liveCopyBusy=false,liveCopySaved=null,liveCopyError='',liveCopyLastSeen=0;
const liveCopyWriter=crypto.randomUUID();
function localCopyReady(){return !!backupFolder&&liveCopyLastSeen>Date.now()-10000&&!liveCopyError;}
function renderLiveCopy(){const el=$('local-live-status');if(!el)return;el.textContent=liveCopyError?'Lokale laufende Sicherung angehalten: '+liveCopyError:!backupFolder?'Vor der ersten Abstimmung in Chrome oder Edge einen lokalen Sicherungsordner wählen. Ohne bestätigte lokale Kopie gibt es keine Speicherbestätigung.':liveCopyBusy?'Laufender Stand wird lokal geschrieben und geprüft …':localCopyReady()?`Lokal gesichert und zurückgelesen: Stand ${liveCopySaved?.acknowledgement.sequence??0} · ${new Date(liveCopyLastSeen).toLocaleTimeString('de-CH')}. Regie geöffnet lassen.`:'Lokale laufende Sicherung noch nicht bestätigt. Regie geöffnet lassen.';}
async function liveCopyHash(text){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(v=>v.toString(16).padStart(2,'0')).join('');}
async function syncLiveCopy(){
 if(liveCopyBusy||!adminToken||!backupFolder){renderLiveCopy();return}
 liveCopyBusy=true;renderLiveCopy();try{
  if(await backupFolder.queryPermission({mode:'readwrite'})!=='granted')throw Error('Ordnerfreigabe fehlt. Sicherungsordner erneut wählen.');
  if(liveCopySaved?.folderId!==backupFolderId)liveCopySaved=null;
  const previous=liveCopySaved?.acknowledgement,query=previous?`&epoch=${encodeURIComponent(previous.epoch)}&after=${previous.sequence}`:'';
  const reply=await api('/voting-local?writer='+encodeURIComponent(liveCopyWriter)+query,{headers:{authorization:`Bearer ${adminToken}`}});
  if(reply.ok!==true)throw Error('Lokaler Stand nicht bestätigt.');
  if(!reply.unchanged){const a=reply.acknowledgement;if(!reply.recoveryFile||a?.writer!==liveCopyWriter||!Number.isSafeInteger(a.sequence)||typeof a.sha256!=='string')throw Error('Unvollständiger lokaler Sicherungsbeleg.');
   const text=JSON.stringify(reply.recoveryFile);if(await liveCopyHash(text)!==a.sha256)throw Error('Prüfsumme der Sicherungsdatei stimmt nicht.');
   const name=`LEBEN-LESEN_LAUFEND_${String(a.sequence).padStart(8,'0')}_${a.id}.json`,handle=await backupFolder.getFileHandle(name,{create:true}),stream=await handle.createWritable();try{await stream.write(text);await stream.close()}catch(error){try{await stream.abort()}catch{}throw error}
   liveCopySaved={folderId:backupFolderId,name,acknowledgement:a};
  }else if(!previous||reply.epoch!==previous.epoch||reply.sequence!==previous.sequence)throw Error('Lokaler Sicherungsstand ist unklar.');
  const saved=liveCopySaved,handle=await backupFolder.getFileHandle(saved.name),readBack=await(await handle.getFile()).text();if(await liveCopyHash(readBack)!==saved.acknowledgement.sha256)throw Error('Lokale Datei konnte nicht korrekt zurückgelesen werden.');
  if(reply.providerStandby){
    const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
    try{const mirrored=await fetch(reply.providerStandby+'/provider/checkpoint',{method:'POST',headers:{authorization:`Bearer ${adminToken}`,'content-type':'application/json'},body:JSON.stringify({recoveryFile:JSON.parse(readBack)}),signal:controller.signal,cache:'no-store'}),proof=await mirrored.json();
    if(!mirrored.ok||proof.ok!==true||proof.epoch!==saved.acknowledgement.epoch||proof.sequence!==saved.acknowledgement.sequence)throw Error('Notfallserver hat die laufende Kopie noch nicht bestätigt.');}
    finally{clearTimeout(timeout)}
  }
  const confirmed=await api('/voting-local',{method:'POST',headers:{authorization:`Bearer ${adminToken}`},body:JSON.stringify({acknowledgement:saved.acknowledgement})});
  if(confirmed.ok!==true||confirmed.locallyWritten!==true||confirmed.receipt!==saved.acknowledgement.id||confirmed.sequence!==saved.acknowledgement.sequence)throw Error('Lokaler Sicherungsbeleg nicht bestätigt.');
  liveCopyLastSeen=Date.now();liveCopyError='';if(typeof adminData!=='undefined'&&adminData)adminData.localCopy={...(adminData.localCopy||{}),required:true,ready:true,sequence:saved.acknowledgement.sequence};
 }catch(error){liveCopyError=error.message;liveCopyLastSeen=0;if(/zurückgelesen|unklar/.test(error.message))liveCopySaved=null}finally{liveCopyBusy=false;renderLiveCopy();if(typeof renderGuidedFlow==='function')renderGuidedFlow()}
}
async function liveCopyLoop(){await syncLiveCopy();setTimeout(liveCopyLoop,1000)}
$('retry-local-live').onclick=()=>syncLiveCopy();
setTimeout(liveCopyLoop,0);
