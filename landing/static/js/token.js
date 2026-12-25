// Copies the token address. Loaded only when the page has one.
(function () {
  'use strict';
  [].forEach.call(document.querySelectorAll('[data-copy]'), function (b) {
    var say = b.querySelector('em'), t;
    function show(text) { b.setAttribute('data-ok', ''); say.textContent = text; clearTimeout(t); t = setTimeout(function () { b.removeAttribute('data-ok'); say.textContent = '' }, 1600) }
    // No access to the clipboard (an old browser, a wallet with its own rules): the old way through a selected field.
    function old() { var i = document.createElement('textarea'), ok; i.value = b.dataset.copy; i.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(i); i.select(); try { ok = document.execCommand('copy') } catch (e) { } i.remove(); show(ok ? 'Copied' : 'Copy it from How it works') }
    b.addEventListener('click', function () { if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(b.dataset.copy).then(function () { show('Copied') }, old); else old() });
  });
})();
