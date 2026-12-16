// Only the public app shell is cached. API calls, tokens and results are never cached.
const CACHE = 'leben-lesen-shell-20261216-stage4';
const FILES = ['./', './index.html', './style.css?v=20261216-stage4', './provider-failover.js?v=20261216-stage4', './app.js?v=20261216-stage4', './stage-cover.js?v=20261216-stage4', './stage.js?v=20261216-stage4', './qr.svg', './backup-files.js?v=20261216-stage4', './auto-backups.js?v=20261216-stage4', './vendor/pdf-lib-1.17.1.min.js', './restore.js?v=20261216-stage4', './local-live.js?v=20261216-stage4'];
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES))));
self.addEventListener('activate', event => event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith('leben-lesen-shell-')&&key!==CACHE)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const request=event.request, url=new URL(request.url), scope=new URL(self.registration.scope);
  if(request.method!=='GET'||url.origin!==scope.origin||!url.pathname.startsWith(scope.pathname))return;
  if(request.mode==='navigate'){
    event.respondWith((async()=>{
      const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),3000);
      try{const response=await fetch(request,{signal:controller.signal});if(response.ok)return response;throw Error('unavailable')}
      catch{return await caches.match(new URL('./index.html',scope).href)||new Response('Bitte mit Internetverbindung neu öffnen.',{status:503})}
      finally{clearTimeout(timer)}
    })());return;
  }
  if(FILES.some(file=>new URL(file,scope).href===url.href))event.respondWith(caches.match(request).then(cached=>cached||fetch(request)));
});
