// Cover the private dashboard before it can paint after reloading a projected tab.
try {
  if(new URLSearchParams(location.search).has('admin')&&sessionStorage.getItem('ll_stage')==='on')
    document.body.classList.add('stage-covered');
} catch {}
