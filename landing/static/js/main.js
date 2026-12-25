(function () {
  'use strict';
  var cfg = window.ZQASH || {}, root = document.documentElement;
  var $ = function (s, e) { return (e || document).querySelector(s) }, $$ = function (s, e) { return [].slice.call((e || document).querySelectorAll(s)) };
  var calm = matchMedia('(prefers-reduced-motion: reduce)').matches, fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  var clamp = function (v, a, b) { return v < a ? a : v > b ? b : v };

  /* links from config */
  $$('[data-app]').forEach(function (a) { if (cfg.appUrl) a.href = cfg.appUrl });
  $$('[data-x]').forEach(function (a) { if (cfg.xUrl) { a.href = cfg.xUrl; a.target = '_blank'; a.rel = 'noopener noreferrer' } });

  /* top bar line: appears after 16 px, narrows to the column after the hero */
  var home = document.body.classList.contains('home'), hrs = 0;
  function bar() { root.classList.toggle('scrolled', scrollY > 16); root.classList.toggle('past', !home || scrollY > 560) }
  function hr() { var w = innerWidth, n = Math.min(1024, w - 48) / w; if (n !== hrs) { hrs = n; root.style.setProperty('--hrs', n.toFixed(4)) } }
  addEventListener('scroll', bar, { passive: true }); addEventListener('resize', hr); bar(); hr();

  /* mobile menu */
  var bg = $('.burger'), mn = $('#mnav');
  function menu(o) { if (!mn || (bg.getAttribute('aria-expanded') === 'true') === o) return; bg.setAttribute('aria-expanded', o); if (o) { mn.hidden = false; mn.classList.add('off'); mn.offsetWidth; mn.classList.remove('off') } else { mn.classList.add('off'); setTimeout(function () { if (mn.classList.contains('off')) mn.hidden = true }, 110) } }
  if (bg) { bg.addEventListener('click', function () { menu(bg.getAttribute('aria-expanded') !== 'true') }); document.addEventListener('pointerdown', function (e) { if (!mn.contains(e.target) && !bg.contains(e.target)) menu(false) }); addEventListener('scroll', function () { menu(false) }, { passive: true }); addEventListener('resize', function () { menu(false) }); addEventListener('keydown', function (e) { if (e.key === 'Escape') { menu(false); if (document.activeElement && document.activeElement.closest('.has')) document.activeElement.blur() } }); mn.addEventListener('click', function (e) { if (e.target.closest('a[href]')) menu(false) }) }

  /* navbar: the section under the bar is marked. A click marks its link at once and holds it until the page arrives */
  (function () {
    var secs = $$('[data-nav]'), links = $$('.menu>ul>li>a[href^="#"],.mnav a[href^="#"]'), seen = [], hold = null, t; if (!secs.length || !('IntersectionObserver' in window)) return;
    function mark(k) { links.forEach(function (a) { if (k && a.hash === '#' + k) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current') }) }
    function now() { if (hold) return; var s = secs.filter(function (e) { return seen.indexOf(e) > -1 }).pop(); if (s) mark(s.dataset.nav) }
    function free() { clearTimeout(t); if (!hold) return; hold = null; now() }
    function wait(ms) { clearTimeout(t); t = setTimeout(free, ms) }
    var io = new IntersectionObserver(function (es) { es.forEach(function (e) { var i = seen.indexOf(e.target); if (e.isIntersecting) { if (i < 0) seen.push(e.target) } else if (i > -1) seen.splice(i, 1) }); now() }, { rootMargin: '-38% 0px -61% 0px' }); secs.forEach(function (s) { io.observe(s) });
    links.forEach(function (a) { a.addEventListener('click', function (e) { if (e.metaKey || e.ctrlKey || e.shiftKey) return; hold = a.hash; mark(hold.slice(1)); wait(400) }) });
    addEventListener('scroll', function () { if (hold) wait(160) }, { passive: true }); ['wheel', 'touchmove'].forEach(function (n) { addEventListener(n, free, { passive: true }) })
  })();

  /* came with a #section from another page: fonts can move the text after the browser has jumped, so line it up once more */
  if (location.hash.length > 1 && document.fonts && document.fonts.ready) (function () {
    var el = document.getElementById(location.hash.slice(1)), own = false; if (!el) return; ['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(function (n) { addEventListener(n, function () { own = true }, { passive: true, once: true }) });
    function fix() { if (!own && Math.abs(el.getBoundingClientRect().top - (parseFloat(getComputedStyle(root).scrollPaddingTop) || 0)) > 1) el.scrollIntoView({ block: 'start', behavior: 'instant' }) }
    addEventListener('load', function () { document.fonts.ready.then(function () { requestAnimationFrame(fix) }) })
  })();

  /* extra props for the entrances. They are added by script and removed after, so without JS the page is simply whole */
  var ENTER = { prep: function () { if (calm) return; $$('.texts [data-in]:not(.in) p').forEach(function (p) { var o = $('.brs', p); if (o) o.remove(); var g = document.createRange(); g.selectNodeContents(p); var b = p.getBoundingClientRect(), y = [], h = ''; [].forEach.call(g.getClientRects(), function (r) { var l = y[y.length - 1]; if (l && Math.abs(l.t - r.top) < 6) l.r = Math.max(l.r, r.right); else y.push({ t: r.top, l: r.left, r: r.right, h: r.height }) }); y.forEach(function (l, i) { h += '<i style="--b:' + i + ';left:' + (l.l - b.left - 3).toFixed(1) + 'px;top:' + (l.t - b.top + 1).toFixed(1) + 'px;width:' + (l.r - l.l + 6).toFixed(1) + 'px;height:' + (l.h - 2).toFixed(1) + 'px"></i>' }); o = document.createElement('span'); o.className = 'brs'; o.setAttribute('aria-hidden', 'true'); o.innerHTML = h; p.appendChild(o) }) },
    now: function (t) { if (calm) return; var c = t.classList;
      if (c.contains('card') && $('#t-box')) { var b = document.createElement('div'); b.className = 'pbx'; b.setAttribute('aria-hidden', 'true'); b.appendChild($('#t-box').content.cloneNode(true)); var w = Math.min(170, t.offsetWidth * .48); b.style.cssText = '--bw:' + w + 'px;--n:' + t.style.getPropertyValue('--n') + ';left:' + (t.offsetLeft + t.offsetWidth / 2) + 'px;top:' + (t.offsetTop + t.offsetHeight - w * .17) + 'px'; t.parentNode.appendChild(b); b.addEventListener('animationend', function () { b.remove() }) }
      else if (c.contains('det')) { var g = document.createElement('div'), cx = t.offsetWidth < 420 ? 7 : 10, cy = 5, s = ''; g.className = 'cls'; g.setAttribute('aria-hidden', 'true'); for (var i = 0; i < cx * cy; i++) { var x = i % cx, y = i / cx | 0, k = (i * 37 + 11) % 100; s += '<i style="--d:' + (x * .8 + y + k % 3 * .7).toFixed(1) + '"' + (k < 17 ? ' class="y"' : k < 27 ? ' class="k"' : k < 40 ? ' class="t"' : '') + '></i>' } g.style.setProperty('--cx', cx); g.innerHTML = s; t.appendChild(g); g.offsetWidth; setTimeout(function () { t.classList.add('done'); requestAnimationFrame(function () { setTimeout(function () { g.remove() }, 420) }) }, 560) }
      else if (c.contains('rows')) setTimeout(function () { t.classList.add('done') }, 1700);
      else if (c.contains('seek')) setTimeout(function () { var o = $('.run', t); if (o) o.remove() }, 1500);
      else if (t.closest('.texts')) setTimeout(function () { var o = $('.brs', t); if (o) o.remove() }, 1900) } };
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(ENTER.prep); else ENTER.prep(); var rsz; addEventListener('resize', function () { clearTimeout(rsz); rsz = setTimeout(ENTER.prep, 120) });

  /* reveal once; run only what is on screen */
  var shows = [];
  if ('IntersectionObserver' in window) {
    var once = new IntersectionObserver(function (es) { es.filter(function (e) { return e.isIntersecting }).forEach(function (e, n) { var t = e.target; t.style.setProperty('--n', n); if (ENTER.now) ENTER.now(t); t.classList.add('in'); once.unobserve(t) }) }, { threshold: .16, rootMargin: '0px 0px -6% 0px' });
    /* at the very top the hero plays first, then the cards */
    var begun = false, begin = function () { if (begun) return; begun = true; $$('[data-in]').forEach(function (e) { once.observe(e) }) }; setTimeout(begin, home && scrollY < 80 && !calm ? 1050 : 0); addEventListener('scroll', begin, { passive: true, once: true });
    var live = new IntersectionObserver(function (es) { es.forEach(function (e) { e.target.classList.toggle('live', e.isIntersecting); shows.forEach(function (s) { if (s.el === e.target) s.on(e.isIntersecting) }) }) }, { threshold: .01 });
    setTimeout(function () { $$('[data-live],[data-trio]').forEach(function (e) { live.observe(e) }) }, 0)
  } else $$('[data-in],[data-live]').forEach(function (e) { e.classList.add('in', 'live') });
  var host = function (e) { return e.closest('[data-live],[data-trio]') };

  /* steppers: micro UI in the cards */
  $$('[data-cycle]').forEach(function (el, k) { var p = el.dataset.cycle.split(','), n = +p[0], ms = +p[1], i = 0, t; el.dataset.s = 0; if (calm) { el.dataset.s = n > 3 ? 0 : n - 1; return } shows.push({ el: host(el), on: function (v) { clearInterval(t); if (v) t = setInterval(function () { i = (i + 1) % n; el.dataset.s = i }, ms) } }) });

  /* phones: screens play step by step */
  function player(el, done) { var d = el.dataset.phone.split(',').map(Number), t, i = 0; el.dataset.step = 0; function step() { t = setTimeout(function () { if (i < d.length - 1) { i++; el.dataset.step = i; step() } else { i = 0; if (done) done(); else { el.dataset.step = 0; step() } } }, d[i]) } return { go: function () { clearTimeout(t); i = 0; el.dataset.step = 0; step() }, stop: function () { clearTimeout(t) }, reset: function () { clearTimeout(t); i = 0; el.dataset.step = 0 }, last: function () { el.dataset.step = d.length - 1 } } }
  $$('.panel[data-phone]').forEach(function (el) { var p = player(el); if (calm) return p.last(); shows.push({ el: el, on: function (v) { v ? p.go() : p.stop() } }) });
  $$('[data-trio]').forEach(function (sec) { var cols = $$('[data-phone]', sec), at = 0, on = false, small = matchMedia('(max-width: 768px)'); var ps = cols.map(function (c, i) { return player(c, function () { if (small.matches) { if (on) ps[i].go(); return } c.classList.remove('on'); at = (i + 1) % cols.length; setTimeout(function () { ps[i].reset() }, 350); if (on) play() }) });
    function play() { cols.forEach(function (c, i) { c.classList.toggle('on', i === at) }); ps[at].go() }
    if (calm) return ps.forEach(function (p) { p.last() });
    shows.push({ el: sec, on: function (v) { on = v; if (!v) return ps.forEach(function (p) { p.stop() }); if (small.matches) ps.forEach(function (p) { p.go() }); else play() } });
    cols.forEach(function (c, i) { c.addEventListener('click', function () { if (small.matches || i === at) return; ps[at].reset(); at = i; play() }) }) });

  /* the quantum phone: codes run while the atom tries, the lock gets new cells after every try */
  $$('.b2').forEach(function (ph) { var pan = ph.closest('[data-phone]'), cells = $$('.lk25 u', ph), code = $('.try span', ph), run, late; function hx() { return (Math.random() * 256 | 0).toString(16).padStart(2, '0') } if (calm) return; new MutationObserver(function () { var s = +pan.dataset.step; clearInterval(run); clearTimeout(late); if (s < 1 || s > 3) return; run = setInterval(function () { if (pan.classList.contains('live')) code.textContent = [hx(), hx(), hx(), hx()].join(' ') }, 95); late = setTimeout(function () { clearInterval(run); code.textContent = 'No match'; cells.forEach(function (c, i) { setTimeout(function () { c.textContent = hx() }, 180 + i * 7 % 25 * 13) }) }, 700) }).observe(pan, { attributes: true, attributeFilter: ['data-step'] }) });

  /* faq */
  $$('.q button').forEach(function (b) { b.addEventListener('click', function () { var o = b.getAttribute('aria-expanded') === 'true'; $$('.q button[aria-expanded=true]').forEach(function (x) { x.setAttribute('aria-expanded', false); x.closest('.q').classList.remove('open') }); if (!o) { b.setAttribute('aria-expanded', true); b.closest('.q').classList.add('open') } }) });

  /* ---------- the cat: looks at the cursor, ducks when you rush, comes up on the other side ---------- */
  var M = { x: innerWidth / 2, y: innerHeight * .4, v: 0, t: 0, seen: false }, tick = null, jobs = [];
  function run() { if (tick) return; var last = performance.now(); function f(n) { var dt = Math.min(.034, (n - last) / 1000 || .016); last = n; var busy = false; for (var i = 0; i < jobs.length; i++) if (jobs[i](dt, n)) busy = true; tick = busy ? requestAnimationFrame(f) : null } tick = requestAnimationFrame(f) }
  addEventListener('pointermove', function (e) { var n = performance.now(), dt = n - M.t; if (dt > 0) M.v = M.v * .6 + Math.hypot(e.clientX - M.x, e.clientY - M.y) / Math.max(8, dt) * .4; M.x = e.clientX; M.y = e.clientY; M.t = n; M.seen = true; run() }, { passive: true });

  function Cat(svg) { var pu = $$('.pupil', svg), el = $('.cat', svg), box = svg.closest('.it-box,.end'), pos = $('.cat-pos', svg), hop = $('.cat-hop', svg), x = 0, y = 0, tx = 0, ty = 0, r, side = 1, ducked = 0, idle = 0, area = svg.closest('[data-live],[data-trio]') || svg;
    function rect() { r = $('.cat-eyes', el).getBoundingClientRect() }
    var api = { look: function (cx, cy) { rect(); var dx = cx - (r.left + r.width / 2), dy = cy - (r.top + r.height / 2), d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 220); tx = dx / d * 10 * k; ty = dy / d * 9 * k; return d }, near: function () { return r } };
    jobs.push(function (dt) { if (!area.classList.contains('live')) return false; if (M.seen && !api.manual) { var d = api.look(M.x, M.y); if (box && fine && !ducked && d < 230 && M.v > 1.35) { ducked = 1; box.classList.add('duck'); setTimeout(function () { side = -side; if (hop) hop.style.transform = 'translateX(' + side * 26 + 'px)' }, 330); setTimeout(function () { box.classList.remove('duck'); ducked = 2; setTimeout(function () { ducked = 0 }, 700) }, 1050) } }
      M.v *= .94; var k = 1 - Math.exp(-dt * 13); x += (tx - x) * k; y += (ty - y) * k; if (Math.abs(tx - x) + Math.abs(ty - y) < .03) return ducked === 1; for (var i = 0; i < pu.length; i++) pu[i].style.transform = 'translate(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px)'; return true });
    api.set = function (a, b) { tx = a; ty = b; run() };
    if (!calm) setInterval(function () { if (!area.classList.contains('live') || document.hidden || api.manual) return; if (!fine || !M.seen || performance.now() - M.t > 3500) { var a = Math.random() * 6.28; M.seen = false; api.set(Math.cos(a) * 9, Math.sin(a) * 6) } }, 1700); return api }
  var cats = $$('.stage .it-box svg,.mi-box svg,.end-a>svg,.sa0 svg,.peek svg,.peek2 svg,.dark-eyes svg,.f-logo svg').map(Cat);
  /* small life: blink, ear, hat. One element at a time, only on screen */
  var alive = $$('.bl,.cat-eyes,.ear,.hat'); if (!calm) { alive.forEach(function (e) { e.addEventListener('animationend', function () { e.classList.remove('go') }) }); setInterval(function () { if (document.hidden) return; var l = alive.filter(function (e) { var h = host(e); return h && h.classList.contains('live') }); if (l.length) l[Math.random() * l.length | 0].classList.add('go') }, 380) }
  /* touch: a tap on the box makes the cat duck too */
  $$('.mi-box,.end').forEach(function (b) { b.addEventListener('pointerdown', function (e) { if (fine || !e.target.closest('svg')) return; var h = b.classList.contains('mi-box') ? b : b, p = $('.cat-pos', h); if (!p) return; p.style.transition = 'transform .32s'; p.style.transform = 'translateY(150px)'; setTimeout(function () { p.style.transform = '' }, 900) }) });

  /* one key: page scroll turns it, a hand can turn it too, and when nobody touches it, it plays by itself. The page is never held */
  $$('[data-key]').forEach(function (card) { var d = $('.dial', card), sk = $$('.sk', card), pip = $$('.pip', card), N = 4, words = ['Locked', 'Account is open', 'Account and wallet 1 are open', 'Account and two wallets are open', 'Everything is open'];
    var p = calm ? N : 0, a = p * 45, v = 0, n = -1, held = null, last = 0, sy = scrollY, seen = false, au = { i: 0, t: 0 }, clk;
    function show(k, quiet) { if (k === n) return; var up = k > n; n = k; sk.forEach(function (s, i) { var o = i < k, was = s.classList.contains('op'); s.classList.toggle('op', o); if (o && !was && up && !quiet) { s.classList.add('pp'); setTimeout(function () { s.classList.remove('pp') }, 110) } }); pip.forEach(function (x, i) { x.classList.toggle('on', i < k); x.classList.toggle('at', i === k - 1) }); d.setAttribute('aria-valuenow', k); d.setAttribute('aria-valuetext', words[k]); if (!quiet) { d.classList.remove('clk'); d.offsetWidth; d.classList.add('clk'); clearTimeout(clk); clk = setTimeout(function () { d.classList.remove('clk') }, 460) } }
    function goal() { if (held && held.on) return p * 45; var f = p - Math.floor(p), e = f < .5 ? 16 * f * f * f * f * f : 1 - Math.pow(-2 * f + 2, 5) / 2; return (Math.floor(p) + e) * 45 }
    function set(x) { p = clamp(x, 0, N); run() }
    d.style.setProperty('--ka', a + 'deg'); show(p, true);
    if (calm) { d.addEventListener('keydown', key); return }
    jobs.push(function (dt) { var g = goal(), h = dt / 2; for (var s = 0; s < 2; s++) { v += (320 * (g - a) - 21 * v) * h; a += v * h } var k = Math.round(a / 45); if (k !== n && Math.abs(a / 45 - n) > .62) show(clamp(k, 0, N)); if (Math.abs(g - a) + Math.abs(v) * .05 < .05) { a = g; v = 0; d.style.setProperty('--ka', a + 'deg'); return !!held } d.style.setProperty('--ka', a.toFixed(2) + 'deg'); return true });
    addEventListener('scroll', function () { var y = scrollY, dy = y - sy; sy = y; if (held || !dy || !card.classList.contains('live')) return; var r = card.getBoundingClientRect(), m = r.top + r.height / 2; if (Math.abs(dy) > innerHeight * .8) return; if (m < innerHeight * .06 || m > innerHeight * .92) { if (performance.now() - last > 400 && Math.abs(dy) > 0) { p = m > innerHeight / 2 ? 0 : N } return } last = performance.now(); set(p + dy / Math.max(74, innerHeight * .105)) }, { passive: true });
    function ang(e) { var r = d.getBoundingClientRect(); return Math.atan2(e.clientY - r.top - r.height * .6, e.clientX - r.left - r.width / 2) * 57.2958 }
    d.addEventListener('pointerdown', function (e) { if (e.button) return; held = { a: ang(e), x: e.clientX, on: false }; last = performance.now(); if (e.pointerType === 'mouse') { d.setPointerCapture(e.pointerId); e.preventDefault() } });
    d.addEventListener('pointermove', function (e) { if (!held) return; var x = ang(e), k = x - held.a; if (k > 180) k -= 360; if (k < -180) k += 360; if (e.pointerType === 'touch') { k = (e.clientX - held.x) * .85; held.x = e.clientX } held.a = x; held.on = true; last = performance.now(); set(p + k / 45) });
    function off() { if (!held) return; held = null; last = performance.now(); set(Math.round(p)) } ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (t) { d.addEventListener(t, off) });
    function key(e) { var k = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (e.key === 'Home') k = -N; if (e.key === 'End') k = N; if (!k) return; e.preventDefault(); last = performance.now() + 3000; p = clamp(Math.round(p) + k, 0, N); if (calm) { a = p * 45; d.style.setProperty('--ka', a + 'deg'); show(p, true) } else run() } d.addEventListener('keydown', key);
    /* calm loop after 2.4 s of silence: four clicks, a pause, back */
    var dir = 1; setInterval(function () { var t = performance.now(); if (held || document.hidden || !card.classList.contains('live') || !card.classList.contains('in') || t - last < 2400 || t < au.t) return; var k = Math.round(p); if (k >= N) dir = -1; if (k <= 0) dir = 1; k += dir; set(k); au.t = t + (k === N ? 3200 : k === 0 ? 1500 : dir > 0 ? 1150 : 620) }, 120) });

  /* ---------- hero scatter: moves away from the cursor, can be pulled, springs back (600 / 20) ---------- */
  var stage = $('.stage');
  if (stage && !calm) (function () {
    var hero = $('.hero'), its = $$('.it', stage).map(function (el) { return { el: el, x: 0, y: 0, vx: 0, vy: 0, dx: 0, dy: 0, w: 1 } }), sr, held = null, bx = []; function measure() { sr = stage.getBoundingClientRect(); its.forEach(function (o) { o.cx = o.el.offsetLeft + o.el.offsetWidth / 2; o.cy = o.el.offsetTop + o.el.offsetHeight / 2; o.w = clamp(1.25 - o.el.offsetWidth / 420, .35, 1.2) }) } measure(); addEventListener('resize', measure); addEventListener('load', measure);
    jobs.push(function (dt) { if (!hero.classList.contains('live')) return false; sr = stage.getBoundingClientRect(); var mx = M.x - sr.left, my = M.y - sr.top, on = fine && M.seen && my > -40 && my < sr.height + 40, busy = false; for (var i = 0; i < its.length; i++) { var o = its[i], gx = 0, gy = 0; if (o === held) { gx = o.dx; gy = o.dy } else if (on) { var ax = o.cx - mx, ay = o.cy - my, d = Math.hypot(ax, ay) || 1, R = 190; if (d < R) { var f = (1 - d / R); f = f * f * 74 * o.w; gx = ax / d * f; gy = ay / d * f } } var K = o === held ? 600 : 150, D = o === held ? 40 : o.free ? 20 : 17; if (o.free) K = 600; for (var s = 0; s < 2; s++) { var h = dt / 2; o.vx += (K * (gx - o.x) - D * o.vx) * h; o.vy += (K * (gy - o.y) - D * o.vy) * h; o.x += o.vx * h; o.y += o.vy * h } if (Math.abs(o.vx) + Math.abs(o.vy) + Math.abs(gx - o.x) + Math.abs(gy - o.y) > .12) { busy = true; o.el.style.transform = 'translate3d(' + o.x.toFixed(2) + 'px,' + o.y.toFixed(2) + 'px,0)' } else o.free = false } return busy || !!held });
    if (fine) its.forEach(function (o) { var sx, sy; o.el.addEventListener('pointerdown', function (e) { if (e.button) return; held = o; sx = e.clientX; sy = e.clientY; o.dx = o.x; o.dy = o.y; o.el.setPointerCapture(e.pointerId); e.preventDefault(); run() }); o.el.addEventListener('pointermove', function (e) { if (held !== o) return; var a = e.clientX - sx, b = e.clientY - sy, d = Math.hypot(a, b) || 1, q = 130 * (1 - Math.exp(-d / 170)); o.dx = a / d * q; o.dy = b / d * q }); var up = function () { if (held === o) { held = null; o.free = true; run() } }; o.el.addEventListener('pointerup', up); o.el.addEventListener('pointercancel', up); o.el.addEventListener('lostpointercapture', up) })
  })();

  /* ---------- Open Solscan. Try to find me. ---------- */
  var sc = $('[data-scene]');
  if (sc) (function () {
    var gl = $('.glass', sc), inw = $('.g-in .world', sc), hid = $('.hider', sc), say = $('.say', sc), cat = Cat($('.hider svg', sc)), Z = 1.55, W, H, R, mob; cat.manual = true;
    var L = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0 }, held = false, free = false, freeT = 0, spot = 0, gone = false, miss = 0, auto = { p: 0, dir: 1, wait: 0 }, sayT, spots, base, prevSpot = -1; function on() { return sc.classList.contains('live') }
    function size() { W = sc.clientWidth; H = sc.clientHeight; mob = W < 700; R = mob ? 66 : 92; inw.style.width = W + 'px'; inw.style.height = H + 'px'; base = H - (mob ? 146 : 196); var pl = W * (mob ? .58 : .62); spots = mob ? [[pl + 4, 30], [W - 150, 212], [pl - 14, 262], [W - 142, 118]] : [[W - 272, 20], [pl + 14, 214], [W - 262, 246], [pl + 60, 118]]; put(); draw() }
    function put() { hid.style.setProperty('--cx', spots[spot][0] + 'px'); hid.style.setProperty('--cy', spots[spot][1] + 'px') }
    function eyes() { var s = mob ? 150 : 248; return [spots[spot][0] + s * .625, spots[spot][1] + s * .32] }
    function draw() { gl.style.transform = 'translate3d(' + L.x.toFixed(2) + 'px,' + L.y.toFixed(2) + 'px,0)'; inw.style.transform = 'translate3d(' + (R - L.x * Z).toFixed(2) + 'px,' + (R - L.y * Z).toFixed(2) + 'px,0) scale(' + Z + ')'; gl.setAttribute('aria-valuenow', Math.round(clamp(L.x / W, 0, 1) * 100)) }
    var words = ['Not here.', 'Nope.', 'Pool. That’s all it says.', 'Whose wallet? No idea.', 'Try again.', 'Still nobody.'];
    function speak(t) { var x = clamp(L.x + R * .5, 12, W - (mob ? 190 : 230)), y = L.y - R - (mob ? 62 : 84); if (y < 8) { y = clamp(L.y + R * .4, 8, H - 50); x = clamp(L.x - R - (mob ? 120 : 190), 12, W) }; say.textContent = t; say.style.setProperty('--sx', x + 'px'); say.style.setProperty('--sy', y + 'px'); say.classList.add('on'); clearTimeout(sayT); sayT = setTimeout(function () { say.classList.remove('on') }, 1500) }
    function hide() { if (gone) return; gone = true; hid.classList.add('gone'); if (held || free) speak(words[miss++ % words.length]); setTimeout(function () { var far = 0, best = -1; spots.forEach(function (s, i) { if (i === spot) return; var d = Math.hypot(s[0] + 120 - L.x, s[1] + 90 - L.y) + Math.random() * 90; if (d > best) { best = d; far = i } }); spot = far; put() }, 420); setTimeout(function () { hid.classList.remove('gone'); gone = false }, 820) }
    var start = function () { return W * (mob ? .22 : .2) }, wall = function () { return W * (mob ? .58 : .62) - R - (mob ? 4 : 8) };
    jobs.push(function (dt, now) { if (!on()) return false; if (!held && free && now - freeT > 2600) { free = false; gl.classList.remove('free'); auto.p = clamp((L.x - start()) / (wall() - start()), 0, 1); auto.dir = 1; auto.wait = 0 }
      if (!held && !free && !calm) { gl.classList.toggle('stop', auto.wait > 0); if (auto.wait > 0) { auto.wait -= dt } else { auto.p += auto.dir * dt / (auto.dir > 0 ? 6.5 : 4.6); if (auto.p >= 1) { auto.p = 1; auto.dir = -1; auto.wait = 1.9; L.vx = -520; speak('Zqash pool. And before that?') } else if (auto.p <= 0) { auto.p = 0; auto.dir = 1; auto.wait = 1.1 } } L.tx = start() + (wall() - start()) * auto.p; L.ty = base + (auto.wait > 0 ? 0 : Math.abs(Math.sin(now / 175)) * -5) }
      var K = held ? 420 : 130, D = held ? 40 : 19; L.vx += (K * (L.tx - L.x) - D * L.vx) * dt; L.vy += (K * (L.ty - L.y) - D * L.vy) * dt; L.x += L.vx * dt; L.y += L.vy * dt; draw(); var e = eyes(), dx = L.x - e[0], dy = L.y - e[1], d = Math.hypot(dx, dy) || 1; if (!gone) { if (d < R + (mob ? 34 : 60)) hide(); else cat.set(dx / d * 10, dy / d * 9) } return true });
    function to(e) { var r = sc.getBoundingClientRect(); L.tx = clamp(e.clientX - r.left - L.ox, 0, W); L.ty = clamp(e.clientY - r.top - L.oy, 10, H - 14) }
    function grab(e, off) { held = true; free = true; gl.classList.add('held', 'free'); gl.classList.remove('stop'); L.ox = L.oy = 0; if (off) { var r = sc.getBoundingClientRect(); L.ox = e.clientX - r.left - L.x; L.oy = e.clientY - r.top - L.y } to(e); run() }
    function drop() { if (!held) return; held = false; freeT = performance.now(); gl.classList.remove('held'); L.tx = L.x + L.vx * .08; L.ty = L.y + L.vy * .08; L.tx = clamp(L.tx, 0, W); L.ty = clamp(L.ty, 10, H - 14) }
    if (fine) { sc.addEventListener('pointerenter', function (e) { grab(e) }); sc.addEventListener('pointermove', function (e) { if (!held) grab(e); to(e) }); sc.addEventListener('pointerleave', drop) }
    else { gl.addEventListener('pointerdown', function (e) { gl.setPointerCapture(e.pointerId); grab(e, true) }); gl.addEventListener('pointermove', function (e) { if (held) to(e) }); ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (n) { gl.addEventListener(n, drop) }) }
    gl.addEventListener('keydown', function (e) { var k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!k) return; e.preventDefault(); free = true; freeT = performance.now() + 4000; gl.classList.add('free'); L.tx = clamp(L.tx + k[0] * 46, 0, W); L.ty = clamp(L.ty + k[1] * 46, 10, H - 14); run() });
    size(); L.x = L.tx = calm ? wall() : start(); L.y = L.ty = base; draw(); addEventListener('resize', size); shows.push({ el: sc, on: function (v) { if (v) { size(); run() } } })
  })();
  shows.push({ el: $('.hero'), on: function (v) { if (v) run() } });
  if (window.ZQASH_READY) window.ZQASH_READY({ $: $, $$: $$, calm: calm, run: run })
})();
