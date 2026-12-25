(function () {
  'use strict';
  var q = function (s) { return [].slice.call(document.querySelectorAll(s)) }, at = -1, t, calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var app = document.querySelector('.pv-g'), chain = document.querySelector('.pv-chain');
  function go(i, focus) {
    clearTimeout(t); at = i; chain.classList.remove('hunt');
    q('.pv-s,.pv-c').forEach(function (e) { e.hidden = +e.dataset.i !== i });
    q('.pv-steps button').forEach(function (b, k) { if (k === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); b.parentNode.classList.toggle('past', k < i) });
    app.classList.remove('alt');
    if (i === 3) { if (calm) app.classList.add('alt'); else t = setTimeout(function () { app.classList.add('alt') }, 2300) }
    if (focus) { var h = document.querySelector('.pv-s:not([hidden]) h2'); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }) } }
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-to]'); if (b) return go(+b.dataset.to, true);
    if (e.target.closest('[data-alt]')) return app.classList.add('alt');
    if (e.target.closest('[data-look]')) { chain.classList.remove('hunt'); chain.offsetWidth; chain.classList.add('hunt'); chain.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' }) }
  });
  go(0);
})();
