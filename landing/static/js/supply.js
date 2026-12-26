// How much of the token is hidden. The app answers only when Dark Supply is on, until then the line is not on the page.
(function () {
  'use strict';
  var line = document.querySelector('[data-supply]'), app = (window.ZQASH || {}).appUrl;
  if (!line || !app || !window.fetch) return;
  fetch(app + '/api/v1/supply', { credentials: 'omit', referrerPolicy: 'no-referrer' }).then(function (r) { return r.ok ? r.json() : null }).then(function (x) {
    if (!x || !(+x.supply > 0) || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x.vault)) return;
    var p = 100 * x.hidden / x.supply;
    // Nothing to show yet: the line comes by itself when people begin to hide.
    if (!(p >= .01)) return;
    line.querySelector('b').textContent = p.toFixed(p < 10 ? 2 : 1) + '%';
    line.querySelector('a').href = 'https://solscan.io/account/' + x.vault;
    line.hidden = false;
  }).catch(function () { });
})();
