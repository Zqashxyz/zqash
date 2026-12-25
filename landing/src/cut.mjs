// Paper-cut geometry: ideal shapes sampled along the contour, nudged by low noise, smoothed.
// The same slightly uneven edge as the brand cat, so everything lives in one world.
export const C = { Y: '#FFC931', A: '#EFA41C', P: '#FFE196', C: '#F6F2E8', T: '#E9DDC8', K: '#1B1A1A', G: '#4A4743', W: '#FFFFFF', Z: '#F4B728' };
let seedN = 7;
const rnd = s => { let a = s * 7919 + 13; return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } };
const f1 = v => { const s = (Math.round(v * 10) / 10).toString(); return s === '-0' ? '0' : s };

export function circ(cx, cy, rx, ry = rx, rot = 0) { const n = Math.max(12, Math.round((rx + ry) * 3.14 / 11)); const c = Math.cos(rot), s = Math.sin(rot); return Array.from({ length: n }, (_, i) => { const a = i / n * 6.28318, x = Math.cos(a) * rx, y = Math.sin(a) * ry; return [cx + x * c - y * s, cy + x * s + y * c] }) }
// polygon with rounded corners: pts [[x,y,r?]...]
export function poly(pts, R = 0, step = 11) {
  const out = [], n = pts.length;
  for (let i = 0; i < n; i++) {
    const [x, y, r0] = pts[i], p = pts[(i + n - 1) % n], q = pts[(i + 1) % n], r = r0 ?? R;
    const lp = Math.hypot(p[0] - x, p[1] - y), lq = Math.hypot(q[0] - x, q[1] - y); const d = Math.min(r, lp / 2, lq / 2);
    const a = [x + (p[0] - x) / lp * d, y + (p[1] - y) / lp * d], b = [x + (q[0] - x) / lq * d, y + (q[1] - y) / lq * d];
    if (d > .5) { const k = d > 14 ? 5 : 3; for (let j = 0; j <= k; j++) { const t = j / k, u = 1 - t; out.push([u * u * a[0] + 2 * u * t * x + t * t * b[0], u * u * a[1] + 2 * u * t * y + t * t * b[1]]) } } else out.push([x, y, 1]);
    const [x2, y2, r2] = q, m = pts[(i + 2) % n], lm = Math.hypot(m[0] - x2, m[1] - y2), d2 = Math.min(r2 ?? R, lq / 2, lm / 2); const e = [x2 + (x - x2) / lq * d2, y2 + (y - y2) / lq * d2]; const L = Math.hypot(e[0] - b[0], e[1] - b[1]), c = Math.floor(L / step); for (let j = 1; j < c; j++) out.push([b[0] + (e[0] - b[0]) * j / c, b[1] + (e[1] - b[1]) * j / c]);
  } return out
}
export const rr = (x, y, w, h, r = 8, rot = 0) => { const p = poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], r); return rot ? turn(p, x + w / 2, y + h / 2, rot) : p };
export const turn = (p, cx, cy, deg) => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return p.map(([x, y, k]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c, k]) };
export function star(cx, cy, r, n = 4, inner = .42, round = .28, rot = -90) { const p = []; for (let i = 0; i < n * 2; i++) { const a = (rot + i * 180 / n) * Math.PI / 180, q = i % 2 ? r * inner : r; p.push([cx + Math.cos(a) * q, cy + Math.sin(a) * q, i % 2 ? r * .2 : r * round]) } return poly(p, 0, 99) }
// closed contour -> path
export function cut(pts, amp = .9, seed = ++seedN) {
  const n = pts.length; let per = 0; const at = pts.map((p, i) => { const q = pts[(i + 1) % n]; const v = per; per += Math.hypot(q[0] - p[0], q[1] - p[1]); return v }); const R = rnd(seed); const waves = [3, 4, 5, 7, 9].map(k => [k, R() * 6.28, (.5 + R()) / 2.6]); const kmul = Math.max(1, per / 380);
  const o = pts.map((p, i) => { const a = pts[(i + n - 1) % n], b = pts[(i + 1) % n]; const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; const t = at[i] / per * 6.28318; const v = waves.reduce((s, [k, ph, w]) => s + Math.sin(t * Math.round(k * kmul) + ph) * w, 0) * amp * .5; return [p[0] + dy / l * v, p[1] - dx / l * v] });
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; let m = mid(o[n - 1], o[0]); let d = `M${f1(m[0])} ${f1(m[1])}`; for (let i = 0; i < n; i++) { const e = mid(o[i], o[(i + 1) % n]); d += `Q${f1(o[i][0])} ${f1(o[i][1])} ${f1(e[0])} ${f1(e[1])}` } return d.replace(/ -/g, '-') + 'Z'
}
export const P = (pts, fill, amp, extra = '') => `<path d="${cut(pts, amp)}" fill="${fill}"${extra}/>`;
export const L = (d, w = 11, c = C.K, extra = '') => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
export const G = (inner, cls = '', style = '') => `<g${cls ? ` class="${cls}"` : ''}${style ? ` style="${style}"` : ''}>${inner}</g>`;
// swinging part: pivot x,y; angle; duration; delay
export const swing = (inner, x, y, a, d = 4, del = 0, a0 = 0) => G(inner, 'sw', `transform-origin:${x}px ${y}px;--a:${a}deg;--a0:${a0}deg;--d:${d}s${del ? `;--l:${del}s` : ''}`);
let uid = 0; export const id = p => `${p}${(++uid).toString(36)}`;
export const E = (x, y, rx, ry, f, e = '') => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${f}"${e}/>`;
// dot eyes that blink. Big white eyes belong to the cat only.
export const eyes = (x, y, gap, s = 5, c = C.K, del = 0) => G(E(x - gap / 2, y, s * .86, s * 1.12, c) + E(x + gap / 2, y, s * .86, s * 1.12, c), 'bl', `transform-origin:${x}px ${y}px${del ? `;--l:${del}s` : ''}`);
export const smile = (x, y, w = 14, c = C.K, sw = 3.4) => L(`M${x - w / 2} ${y}Q${x} ${y + w * .62} ${x + w / 2} ${y}`, sw, c);
export const boot = (x, y, dir = 1, c = C.Y, s = 1) => P([[-7, -6], [7, -6], [7.5, 3], [17, 4.5], [23, 11], [22, 16], [-7.5, 16]].map(([a, b]) => [x + a * dir * s, y + b * s, 4.5 * s]).reduce((a, p) => (a.push(p), a), []).sort(() => 0), c, .25).replace(/^/, '');
export const shine = (clipPts, cx, cy, w = 26, h = 200, rot = 38, o = .28) => { const k = id('c'); return `<clipPath id="${k}"><path d="${cut(clipPts, 0)}"/></clipPath><g clip-path="url(#${k})"><rect x="${cx - w / 2}" y="${cy - h / 2}" width="${w}" height="${h}" fill="#fff" opacity="${o}" transform="rotate(${rot} ${cx} ${cy})"/></g>` };
export const svg = (w, h, inner, cls = '') => `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"${cls ? ` class="${cls}"` : ''} aria-hidden="true">${inner}</svg>`;
