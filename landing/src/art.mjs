import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
import { C, circ, poly, rr, star, cut, P, L, G, E, swing, id, eyes, smile, shine, svg, turn } from './cut.mjs';
const here = path.dirname(fileURLToPath(import.meta.url)); const brand = here + '/';
const boot = (x, y, dir = 1, c = C.Y, s = 1, rot = 0) => { let p = [[-7.5, -7], [7.5, -7], [8, 2], [18, 4], [24, 10], [23, 16], [-8, 16]].map(([a, b]) => [x + a * dir * s, y + b * s]); if (rot) p = turn(p, x, y, rot); return P(poly(p, 4.5 * s, 9), c, .25) };

/* ---------- cat: contour, eyes and pupils untouched from the brandbook ---------- */
const catSvg = fs.readFileSync(brand + 'cat-no-background.svg', 'utf8'); const cp = [...catSvg.matchAll(/ d="([^"]+)"/g)].map(m => m[1].replace(/, ?/g, ' '));
const [body, whiteR, pupR, whiteL, pupL] = cp; export const tailD = fs.readFileSync(path.join(here, 'tail.txt'), 'utf8').replace(/,/g, ' ');
export function cat({ tail = true, inBox = false, below = 0 } = {}) {
  const a = id('e'), b = id('e'), l = id('r'), r = id('r'), m = id('m');
  return `<g class="cat">${tail ? `${inBox ? '<g transform="translate(23 -36) rotate(-9 -4 205)">' : ''}<g class="cat-tail"><path d="${tailD}" fill="${C.K}"/></g>${inBox ? '</g>' : ''}` : ''}<g class="cat-body"><clipPath id="${m}"><path d="M20 66 52 66 104 66 190 66 246 66 280 66V${190 + below}H20Z"/></clipPath><clipPath id="${l}"><path d="M24 20H92L98 60L96 84H24Z"/></clipPath><clipPath id="${r}"><path d="M202 20H270V84H198L196 60Z"/></clipPath><g clip-path="url(#${m})"><path d="${body}" fill="${C.K}"/></g><g class="ear ear-l"><g clip-path="url(#${l})"><path d="${body}" fill="${C.K}"/></g></g><g class="ear ear-r"><g clip-path="url(#${r})"><path d="${body}" fill="${C.K}"/></g></g>${below ? `<path d="M32.8 167H264.9V${168 + below}H32.8Z" fill="${C.K}"/>` : ''}<g class="cat-eyes"><g class="cat-eye" style="transform-origin:206px 131px"><path d="${whiteR}" fill="#fff"/><clipPath id="${a}"><path d="${whiteR}"/></clipPath><g clip-path="url(#${a})"><path class="pupil" d="${pupR}" fill="${C.K}"/></g></g><g class="cat-eye" style="transform-origin:101px 129px"><path d="${whiteL}" fill="#fff"/><clipPath id="${b}"><path d="${whiteL}"/></clipPath><g clip-path="url(#${b})"><path class="pupil" d="${pupL}" fill="${C.K}"/></g></g></g></g></g>`
}

/* ---------- coin marks ---------- */
export const solMark = (x, y, w, grad = true, fill = '#fff') => { const k = id('s'), s = w / 397.7; return `<g transform="translate(${x - w / 2} ${y - 311.7 * s / 2}) scale(${s})">${grad ? `<linearGradient id="${k}" gradientUnits="userSpaceOnUse" x1="360.9" y1="351.5" x2="141.2" y2="-69.3" gradientTransform="matrix(1 0 0 -1 0 314)"><stop offset="0" stop-color="#00FFA3"/><stop offset="1" stop-color="#DC1FFF"/></linearGradient>` : ''}<path fill="${grad ? `url(#${k})` : fill}" d="M64.6 237.9c2.4-2.4 5.7-3.8 9.2-3.8h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1l62.7-62.7zM64.6 3.8C67.1 1.4 70.4 0 73.8 0h317.4c5.8 0 8.7 7 4.6 11.1l-62.7 62.7c-2.4 2.4-5.7 3.8-9.2 3.8H6.5c-5.8 0-8.7-7-4.6-11.1L64.6 3.8zM333.1 120.1c-2.4-2.4-5.7-3.8-9.2-3.8H6.5c-5.8 0-8.7 7-4.6 11.1l62.7 62.7c2.4 2.4 5.7 3.8 9.2 3.8h317.4c5.8 0 8.7-7 4.6-11.1l-62.7-62.7z"/></g>` };
export const zecMark = (x, y, w, fill = '#fff') => { const s = w / 10.6; return `<path fill="${fill}" transform="translate(${x - 16 * s} ${y - 16 * s}) scale(${s})" d="M15.096 19.846h6.297v3.35h-3.875c.064.958.097 1.847.161 2.804h-3.261v-2.77h-3.876c0-1.093-.129-2.187.065-3.213.097-.547.678-1.026 1.033-1.504a462.137 462.137 0 013.714-4.581c.485-.582.969-1.129 1.518-1.778h-6.04v-3.35h3.586V6h3.132v2.735h3.908c0 1.128.129 2.222-.065 3.248-.097.547-.678 1.026-1.065 1.504a462.138 462.138 0 01-3.714 4.581 37.083 37.083 0 01-1.518 1.778z"/>` };
export const solCoin = (s = 40) => svg(40, 40, `<circle cx="20" cy="20" r="20" fill="${C.K}"/>${solMark(20, 20, 19)}`, 'ic').replace(/width="40" height="40"/, `width="${s}" height="${s}"`);
export const zecCoin = (s = 40) => svg(40, 40, `<circle cx="20" cy="20" r="20" fill="${C.Z}"/>${zecMark(20, 20, 13)}`, 'ic').replace(/width="40" height="40"/, `width="${s}" height="${s}"`);

/* ---------- characters ---------- */
export const A = {};
// The private account: a box that walks. The cat lives inside.
A.box = () => { const W = 300, H = 392, bc = id('b');
  const front = poly([[42, 176], [262, 170], [256, 318], [50, 322]], 9);
  return svg(W, H,
    swing(L('M46 216Q14 232 20 268', 15), 46, 216, 9, 4) +                                      // far arm
    G(P(poly([[58, 150], [246, 146], [254, 190], [50, 194]], 5), C.A, .8) + P(poly([[72, 158], [232, 155], [238, 186], [64, 188]], 4), '#B97A0E', .5), 'bx-in') +
    `<clipPath id="${bc}"><path d="M-80 -80H400V206H-80Z"/></clipPath><g clip-path="url(#${bc})"><g class="cat-pos"><g class="cat-hop"><g transform="translate(47 66) scale(.7)">${cat({ below: 60, inBox: true })}</g></g></g></g>` +
    swing(L('M112 312Q104 338 118 360', 15) + boot(119, 362, 1, C.A, 1.2), 112, 312, -16, 1.1, 0, 16) +
    swing(L('M196 310Q204 336 192 360', 15) + boot(193, 362, 1, C.A, 1.2), 196, 310, 16, 1.1, 0, -16) +
    P(front, C.Y, 1.1) + shine(front, 118, 250, 34, 260, 32, .3) +
    P(poly([[44, 177], [10, 206], [26, 232], [58, 200]], 5), C.P, .7) + P(poly([[260, 171], [294, 196], [282, 224], [246, 194]], 5), C.P, .7) +
    G(P(rr(100, 238, 104, 38, 19), C.K, .4) + [122, 142, 162, 182].map((x, i) => `<circle class="dt" style="--l:${i * .15}s" cx="${x}" cy="257" r="6" fill="${C.Y}"/>`).join(''), 'bx-label') +
    swing(L('M254 214Q286 222 284 188', 15), 254, 214, -14, 4.5), 'a-box') };

A.sol = () => { const d = circ(78, 76, 56); return svg(170, 186,
  swing(L('M30 92Q10 104 12 124', 11.5), 30, 92, 24, 1.4) +
  swing(L('M62 126Q56 146 62 160', 11.5) + boot(62, 162, 1, C.Y, .95), 62, 126, -22, 1.4, 0, 22) + swing(L('M94 126Q100 146 94 160', 11.5) + boot(94, 162, 1, C.Y, .95), 94, 126, 22, 1.4, 0, -22) +
  P(circ(85, 79, 56), C.G, .7) + P(d, C.K, .8) + shine(d, 100, 60, 20, 200, 38, .1) + solMark(76, 56, 48) + eyes(77, 88, 30, 5.4, '#fff', 1.2) + smile(77, 97, 15, '#fff') +
  swing(L('M126 84Q150 86 154 64', 11.5), 126, 84, -20, 1.4)) };

A.zec = () => { const d = circ(84, 80, 56); return svg(170, 186,
  swing(L('M68 130Q62 148 66 160', 11.5) + boot(66, 162, -1, C.K, .95), 68, 130, 5, 4) + swing(L('M102 130Q108 148 104 160', 11.5) + boot(104, 162, 1, C.K, .95), 102, 130, -5, 4) +
  P(circ(77, 83, 56), '#C98B12', .7) + P(d, C.Z, .8) + shine(d, 64, 60, 24, 200, 38, .3) + zecMark(84, 55, 21) +
  L('M62 86Q68 92 75 86', 3.8) + E(103, 86, 4.8, 6, C.K) +
  swing(L('M32 96Q12 108 22 128Q26 134 36 132', 11.5), 32, 96, 6, 4) +
  swing(L('M137 96Q148 122 122 128Q98 130 88 106', 11) , 137, 96, 4, 4)) };

A.key = () => { const h = circ(66, 58, 43); return svg(150, 200,
  swing(L('M52 96Q22 98 16 74', 10.5), 52, 96, 18, 1.2) +
  swing(L('M60 146Q44 158 30 152', 10.5) + boot(28, 150, 1, C.K, .85, 62), 60, 146, -20, 1.2, 0, 14) + swing(L('M72 148Q84 164 78 180', 10.5) + boot(79, 181, 1, C.K, .85), 72, 148, 20, 1.2, 0, -14) +
  P(poly([[55, 92], [77, 92], [77, 112], [92, 112], [92, 124], [77, 124], [77, 130], [88, 130], [88, 142], [77, 142], [77, 152], [66, 160], [55, 152]], 3, 9), C.A, .4) + P(h, C.Y, .9) + shine(h, 84, 50, 18, 160, 38, .34) + P(circ(66, 34, 9.5), '#fff', .4) + eyes(68, 62, 28, 5, C.K, .6) + smile(68, 70, 14) +
  swing(L('M80 98Q108 108 120 88', 10.5), 80, 98, -22, 1.2)) };

A.lock = () => { const b = rr(24, 66, 96, 84, 20); return svg(146, 206,
  swing(L('M56 146Q52 168 54 180', 11) + boot(54, 181, -1, C.Y, .9), 56, 146, 4, 4) + swing(L('M90 146Q94 168 92 180', 11) + boot(92, 181, 1, C.Y, .9), 90, 146, -4, 4) +
  G(L('M46 72V48Q46 22 72 22Q98 22 98 48V72', 14, C.T), 'lk-sh') + P(b, C.K, .9) + shine(b, 92, 100, 18, 180, 38, .1) +
  L('M48 98Q56 106 64 98', 4, '#fff') + L('M82 98Q90 106 98 98', 4, '#fff') + smile(73, 111, 12, '#fff') +
  L('M25 104Q6 126 34 134Q58 138 86 126', 10.5, C.G) + L('M119 104Q138 128 108 135Q84 139 60 126', 10.5, '#5d5954')) };

A.wallet = () => { const b = rr(26, 48, 116, 86, 16); return svg(180, 192,
  swing(L('M62 130Q58 150 60 164', 11.5) + boot(60, 166, -1, C.K, .95), 62, 130, 5, 3.4) + swing(L('M106 130Q110 150 108 164', 11.5) + boot(108, 166, 1, C.K, .95), 106, 130, -5, 3.4) +
  swing(L('M30 98Q6 108 12 132', 11.5), 30, 98, 8, 3.4) +
  G(P(poly([[46, 24], [112, 16], [120, 72], [50, 76]], 7), C.T, .5) + E(80, 34, 6, 6, C.C), 'wl-bill') +
  P(poly([[30, 52], [126, 40], [136, 58], [30, 70]], 8), C.A, .6) + P(b, C.Y, 1) + shine(b, 66, 90, 24, 180, 38, .32) +
  P(rr(108, 78, 42, 28, 13), C.K, .4) + E(123, 92, 5, 5, C.Y) + eyes(68, 88, 28, 5.2, C.K, 2) + smile(68, 97, 15) +
  swing(L('M140 72Q164 66 160 40', 11.5), 140, 72, -18, .9)) };

A.envelope = () => { const b = rr(36, 44, 104, 72, 9, -6); return svg(180, 160,
  swing(P(poly([[44, 60], [14, 26], [6, 40], [12, 56], [6, 64], [22, 76], [46, 78]], 8), C.T, .5), 46, 70, 26, .5) + swing(P(poly([[132, 52], [156, 16], [168, 28], [164, 44], [172, 50], [160, 66], [136, 70]], 8), C.T, .5), 134, 62, -26, .5) +
  swing(L('M70 114Q66 128 74 138', 9.5) + boot(75, 138, 1, C.K, .7, 20), 70, 114, 10, 1.6) + swing(L('M106 110Q106 126 114 132', 9.5) + boot(115, 132, 1, C.K, .7, 20), 106, 110, 10, 1.6, .2) +
  P(b, C.P, .9) + L('M42 56L92 88L134 46', 5, C.A) + P(circ(91, 86, 11), C.K, .4) + eyes(72, 76, 0, 0) + G(E(66, 90, 4, 5.2, C.K) + E(116, 85, 4, 5.2, C.K), 'bl', 'transform-origin:91px 88px')) };

// the detective: searches, never finds
A.lens = () => { const g = circ(80, 88, 46); return svg(196, 216,
  swing(L('M66 138Q58 164 62 180', 11.5) + boot(62, 182, 1, C.K, .95), 66, 138, -20, 1.6, 0, 16) + swing(L('M98 136Q104 162 100 180', 11.5) + boot(100, 182, 1, C.K, .95), 98, 136, 20, 1.6, 0, -16) +
  P(poly([[110, 114], [122, 104], [136, 118], [124, 128]], 3), C.K, .3) + P(poly([[122, 128], [136, 116], [174, 154], [159, 168]], 8), C.A, .5) +
  P(circ(80, 88, 56), C.Y, .8) + P(g, C.C, .6) + shine(g, 62, 74, 16, 160, 38, .8) +
  G(E(68, 90, 4.8, 6.2, C.K) + E(98, 90, 4.8, 6.2, C.K), 'look') + L('M62 74Q68 70 74 73', 3.4) + L('M92 71Q98 67 105 72', 3.4) + L('M76 108Q83 103 91 109', 3.6) +
  G(P(poly([[38, 50], [54, 20], [92, 12], [122, 34], [126, 48]], 14), C.T, .7) + P(poly([[18, 58], [40, 44], [124, 40], [148, 52], [144, 58], [80, 52], [24, 66]], 5), C.K, .5) + E(84, 15, 6, 5, C.K), 'hat') +
  swing(L('M30 104Q8 112 14 134', 11.5), 30, 104, 10, 3)) };

// quantum hooligan
const orbit = (cx, cy, rx, ry, rot, c, d) => `<g transform="rotate(${rot} ${cx} ${cy})"><ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="none" stroke="${c}" stroke-width="3.6"/><g class="orb" style="--rx:${rx}px;--ry:${ry}px;--d:${d}s;transform-origin:${cx}px ${cy}px"><circle cx="${cx}" cy="${cy}" r="7" fill="${C.Y}"/></g></g>`;
A.atom = (dazed = false) => { const n = circ(90, 92, 34); return svg(180, 200,
  G(orbit(90, 92, 76, 24, 0, C.K, 2.2) + orbit(90, 92, 76, 24, 60, C.K, 2.8) + orbit(90, 92, 76, 24, 120, C.K, 3.3), 'orbits') +
  swing(L('M74 122Q66 146 72 162', 10.5) + boot(72, 164, -1, C.Y, .85), 74, 122, 8, .8) + swing(L('M106 122Q114 146 108 162', 10.5) + boot(108, 164, -1, C.Y, .85), 106, 122, -8, .8) +
  P(n, C.A, .7) + shine(n, 102, 80, 15, 120, 38, .3) +
  (dazed ? L('M70 84L80 94M80 84L70 94M98 84L108 94M108 84L98 94', 4) + L('M78 106Q84 101 90 106Q96 111 102 106', 3.6) : L('M66 78L82 85', 4.4) + L('M114 78L98 85', 4.4) + eyes(90, 92, 26, 4.8) + L('M80 107Q90 101 100 107', 3.8)) +
  swing(L('M60 104Q36 110 34 84', 10.5), 60, 104, -20, .5) + swing(L('M120 104Q144 112 148 88', 10.5), 120, 104, 20, .5)) };

// shield made of hashes
A.shield = () => { const s = poly([[70, 8], [128, 26, 12], [126, 84, 40], [70, 146, 10], [14, 84, 40], [12, 26, 12]], 14); const k = id('h'); const cols = [C.Y, C.K, C.P, C.Y, C.A, C.Y, C.K, C.Y, C.P, C.Y, C.A, C.Y, C.K, C.P, C.Y, C.Y, C.K, C.Y, C.P, C.A, C.Y, C.K, C.Y, C.P]; let t = ''; for (let r = 0; r < 6; r++)for (let c = 0; c < 4; c++) { const i = r * 4 + c; t += `<g class="tl" style="--l:${((3 - c) * .05 + r * .03).toFixed(2)}s;transform-origin:${27 + c * 29}px ${22 + r * 25}px">${P(rr(14 + c * 29, 11 + r * 25, 26, 22, 5), cols[i], .3)}</g>` } return svg(140, 156, `${P(s, C.T, .8)}<clipPath id="${k}"><path d="${cut(poly([[70, 15], [121, 31, 9], [119, 82, 36], [70, 137, 8], [21, 82, 36], [19, 31, 9]], 12), .5)}"/></clipPath><g clip-path="url(#${k})">${t}</g>`) };

A.candles = () => { const c = (x, y, h, f, w0, w1, del, leg) => G(L(`M${x} ${y - w0}V${y + h + w1}`, 5) + (leg ? '' : '') + swing(L(`M${x - 8} ${y + h - 4}V${190}`, 7) + boot(x - 8, 191, 1, C.K, .5), x - 8, y + h, 10, 1, del) + swing(L(`M${x + 8} ${y + h - 4}V${190}`, 7) + boot(x + 8, 191, 1, C.K, .5), x + 8, y + h, -10, 1, del) + P(rr(x - 19, y, 38, h, 8), f, .6) + eyes(x + 2, y + 24, 17, 3.7, f === C.K ? '#fff' : C.K, del), 'cd', `--l:${del}s`); return svg(190, 206, c(34, 104, 62, C.P, 18, 0, 0) + c(92, 70, 96, C.K, 22, 0, .25) + c(152, 34, 132, C.Y, 24, 0, .5)) };

/* ---------- small things ---------- */
A.disc = (r = 62, c = C.C) => svg(r * 2 + 6, r * 2 + 6, P(circ(r + 3, r + 3, r), c, 1.3));
A.dot = (r = 10, c = C.Y) => svg(r * 2 + 2, r * 2 + 2, P(circ(r + 1, r + 1, r), c, .4));
A.star4 = (r = 12, c = C.Y) => svg(r * 2, r * 2, P(star(r, r, r, 4, .4), c, .1));
A.star5 = (r = 20, c = C.Y) => svg(r * 2, r * 2, P(star(r, r + 1, r, 5, .56, .34), c, .2));
A.gold = () => { const d = circ(35, 32, 30, 28); return svg(74, 70, P(circ(39, 37, 30, 28), C.A, .4) + P(d, C.Y, .5) + shine(d, 38, 30, 14, 90, 38, .38)) };
A.check = () => svg(64, 64, P(circ(32, 32, 30), C.C, .7) + L('M20 33L28.500 41.500L45 25', 7.500, C.K, ' class="ck"'));
A.chart = () => { const b = rr(4, 4, 88, 84, 18, 5); return svg(98, 94, P(b, C.C, .8) + L('M22 64Q32 40 44 50T68 30', 7, C.Y, ' class="dr" pathLength="100"') + `<g class="pul" style="transform-origin:72px 27px">${E(72, 27, 7.500, 7.500, C.K)}</g>`) };
A.dots = () => svg(86, 42, P(rr(3, 3, 80, 36, 18), C.K, .5) + [23, 43, 63].map((x, i) => `<circle class="dt" style="--l:${i * .25}s" cx="${x}" cy="21" r="5.600" fill="#fff"/>`).join(''));
A.hash = () => svg(62, 62, P(rr(4, 4, 54, 54, 13, -7), C.T, .7) + L('M26 17L22 45M40 17L36 45M17 25H45M16 37H44', 4.600, C.K));
A.cursor = () => svg(48, 50, P(poly([[6, 5], [42, 21], [26, 27], [19, 43]], 5), C.K, .4));
A.eyeoff = () => svg(70, 60, P(rr(3, 3, 64, 54, 16, 4), C.Y, .7) + L('M17 30Q35 12 53 30Q35 48 17 30Z', 4.600) + E(35, 30, 6, 6, C.K) + L('M19 45L51 15', 4.600));
A.paper = () => { const b = poly([[8, 8], [92, 14], [88, 118], [4, 112]], 11); return svg(100, 126, P(b, C.C, .9) + L('M24 38L70 41M23 56L62 58.500M22 74L66 77', 6.500, C.T)) };
A.link = () => svg(84, 46, L('M34 32H22A11 11 0 0 1 22 12H34M50 12H62A11 11 0 0 1 62 32H50M30 22H54', 8, C.T));
A.spark = () => svg(30, 30, P(star(15, 15, 14, 4, .34), C.Y, .1));

A.paw = () => { const p = poly([[10, 200], [8, 46], [14, 18], [30, 8], [42, 12], [54, 4], [72, 6], [82, 14], [96, 14], [108, 32], [110, 52], [104, 200]], 16); return svg(118, 200, P(p, C.K, .8) + L('M42 14V34M80 16V35', 4.600, C.G)) };
A.seal = () => { const n = 12, p = []; for (let i = 0; i < n * 2; i++) { const a = i * 15 * Math.PI / 180, r = i % 2 ? 40 : 47; p.push([50 + Math.cos(a) * r, 50 + Math.sin(a) * r, 9]) } const q = poly(p, 9, 99); return svg(100, 100, P(q, C.Y, .4) + P(circ(50, 50, 29), C.K, .4) + L('M37 51L46.500 60.500L64 41', 7, C.Y, ' class="ck"')) };
export const place = (s, x, y, w) => { const [, vw, vh] = s.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/); return s.replace(/<svg viewBox="[^"]+" width="[^"]+" height="[^"]+"/, `<svg x="${x}" y="${y}" width="${w}" height="${(w * vh / vw).toFixed(1)}" viewBox="0 0 ${vw} ${vh}"`) };

/* ---------- closing scene: everybody is home ---------- */
A.home = () => { const stem = (x, b, t, c = '#8A6A1E') => L(`M${x} ${b}Q${x - 4} ${(b + t) / 2} ${x} ${t}`, 6, c);
  const plant = (x, b, wickT, top, h, w, col, a, d, del) => swing(L(`M${x} ${b}V${wickT}`, 5) + P(rr(x - w / 2, top, w, h, 8), col, .6) + (col === C.K ? '' : ''), x, b, a, d, del, -a);
  return svg(520, 230,
    G(L('M66 74C96 92 128 90 170 82S262 52 306 74S330 118 306 112S306 78 352 116', 5, C.T), 'trail') +
    P(poly([[18, 206], [20, 188], [60, 176], [130, 180], [190, 172], [214, 190], [216, 207]], 12), C.P, 1.2) + 
    G(plant(58, 192, 104, 122, 46, 28, C.A, 2.5, 2.4, 0), 'pop', '--i:2') + G(plant(98, 190, 58, 76, 78, 30, C.K, 2, 2.8, .3), 'pop', '--i:3') + G(plant(140, 192, 40, 58, 96, 32, C.Y, 2.4, 3, .6), 'pop', '--i:4') + G(plant(180, 192, 84, 100, 60, 26, C.T, 3, 2.5, .2), 'pop', '--i:5') +
    P(poly([[8, 208], [16, 196], [70, 192], [120, 198], [180, 190], [226, 200], [230, 209]], 8), C.Y, 1) +
    P(circ(396, 208, 112, 12), C.T, .9) +
    G(place(A.envelope(), 4, 26, 84), 'pop fly', '--i:6') +
    G(`<g transform="translate(300 34) scale(.52)">${boxHome()}</g>`, 'pop', '--i:7') +
    G(place(A.sol(), 238, 118, 88), 'pop', '--i:9') + G(place(A.zec(), 440, 120, 86), 'pop', '--i:10') +
    G(place(A.star5(11), 250, 40, 22), 'tw', 'transform-origin:261px 51px') + G(place(A.star4(9), 292, 22, 18), 'tw', 'transform-origin:301px 31px;--l:1s') + G(place(A.star4(8, C.T), 478, 58, 16), 'tw', 'transform-origin:486px 66px;--l:.5s') + G(place(A.star4(7, C.Y), 220, 84, 14), 'tw', 'transform-origin:227px 91px;--l:1.5s')) };
const boxHome = () => { const front = poly([[42, 176], [262, 170], [258, 338], [48, 340]], 9); return P(poly([[58, 150], [246, 146], [254, 190], [50, 194]], 5), C.A, .8) + `<clipPath id="boxclip2"><path d="M-80 -80H400V206H-80Z"/></clipPath><g clip-path="url(#boxclip2)"><g class="cat-pos"><g class="cat-hop"><g transform="translate(47 66) scale(.7)">${cat({ below: 60, inBox: true })}</g></g></g></g>` + P(front, C.Y, 1.1) + shine(front, 118, 250, 34, 260, 32, .3) + P(poly([[44, 177], [10, 206], [26, 232], [58, 200]], 5), C.P, .7) + P(poly([[260, 171], [294, 196], [282, 224], [246, 194]], 5), C.P, .7) + P(rr(100, 244, 104, 38, 19), C.K, .4) + [122, 142, 162, 182].map((x, i) => `<circle class="dt" style="--l:${i * .15}s" cx="${x}" cy="263" r="6" fill="${C.Y}"/>`).join('') };

/* ---------- v2: little box with two flaps for "Send it back". Two layers, the coin flies between them. Box 124 x 118 ---------- */
export const backBox = () => { const k = id('q'), W = 124, H = 118;
  const flap = (x, dir) => G(P(rr(dir > 0 ? x - 3 : x - 49, 43, 52, 10, 4), C.P, .35), 'fp ' + (dir > 0 ? 'fp-l' : 'fp-r'), `transform-origin:${x}px 48px`);
  const paw = L('M0 6V74', 19) + P(circ(0, 3, 13.500, 11.500), C.K, .3) + L('M-5 -5V2M0 -7V1M5 -5V2', 2.200, C.G);
  return [svg(W, H, P(poly([[17, 38], [107, 38], [112, 58], [12, 58]], 4), C.A, .5) + P(poly([[25, 43], [99, 43], [103, 58], [21, 58]], 3), '#B97A0E', .3) + `<clipPath id="${k}"><path d="M0 -30H${W}V66H0Z"/></clipPath><g clip-path="url(#${k})"><g class="bc"><g transform="translate(9.500 -13) scale(.355)">${cat({ tail: false, below: 90 })}</g></g></g>`),
    svg(W, H, P(poly([[12, 47], [112, 46], [110, 117], [14, 118]], 7), C.Y, .6) + shine(poly([[12, 47], [112, 46], [110, 117], [14, 118]], 7), 40, 82, 14, 120, 32, .3) + flap(13, 1) + flap(111, -1)
      + `<clipPath id="${k}p"><path d="M0 -40H${W}V46.500H0Z"/></clipPath><g clip-path="url(#${k}p)"><g class="fp fp-r pw" style="transform-origin:111px 48px"><g transform="translate(66 48)"><g class="pwi">${paw}</g></g></g></g>`)] };

/* ---------- v2: the key turns in a lock. Centre 0,0; the key points left at click 0 and right at click 4 ---------- */
export const dial = () => { const b = rr(-63, -50, 126, 118, 27), head = circ(-49, 0, 26);
  const pip = [1, 2, 3, 4].map(i => `<g class="pip" data-p="${i}" style="transform-origin:${i * 17 - 42.5}px 49px"><circle cx="${i * 17 - 42.5}" cy="49" r="5.200"/></g>`).join('');
  return `<svg viewBox="-96 -108 192 180" aria-hidden="true"><g class="dl-pl"><g class="dl-sh">${L('M-35 -40V-60Q-35 -92 0 -92Q35 -92 35 -60V-40', 16, C.T)}</g>${P(b, C.K, .9)}${shine(b, 26, -10, 18, 220, 38, .1)}${pip}</g><g class="dl-k">${P(circ(0, 0, 20), C.G, .4)}${P(poly([[-34, -7.500], [9, -7.500], [9, 7.500], [-34, 7.500]], 4), C.A, .3)}${P(poly([[-22, 4], [-11, 4], [-11, 15], [-22, 15]], 3), C.A, .2)}${P(poly([[-7, 4], [3, 4], [3, 12], [-7, 12]], 3), C.A, .2)}${P(head, C.Y, .6)}${shine(head, -42, -6, 11, 90, 38, .34)}<g class="dl-f" style="transform-origin:-49px 0px">${E(-58, -1, 3.700, 4.700, C.K)}${E(-40, -1, 3.700, 4.700, C.K)}<g class="m0">${smile(-49, 6, 11, C.K, 3)}</g><g class="m1">${E(-49, 10, 4, 4.600, C.K)}</g></g></g><rect class="dl-r" x="-63" y="-50" width="126" height="118" rx="27"/></svg>` };

/* ---------- v2: atom that tries keys on the phone screen. Three faces, three keys ---------- */
export const guesser = () => { const n = circ(90, 92, 34); const key = i => G(L('M150 88H196', 7, C.K) + `<circle cx="146" cy="88" r="11" fill="none" stroke="${C.K}" stroke-width="7"/>` + L(['M180 90V102M193 90V99', 'M174 90V99M187 90V104', 'M182 90V98M193 90V105'][i], 7, C.K), 'gk gk' + i);
  return svg(200, 200, G(orbit(90, 92, 74, 23, 0, C.K, 2.2) + orbit(90, 92, 74, 23, 60, C.K, 2.8) + orbit(90, 92, 74, 23, 120, C.K, 3.3), 'orbits') +
    G(swing(L('M74 122Q66 146 72 162', 10.5) + boot(72, 164, -1, C.Y, .85), 74, 122, 12, .7) + swing(L('M106 122Q114 146 108 162', 10.5) + boot(108, 164, 1, C.Y, .85), 106, 122, -12, .7), 'g-run') +
    G(L('M76 120Q78 132 96 134', 10.5) + boot(98, 131, 1, C.Y, .8, -70) + L('M104 120Q108 132 126 134', 10.5) + boot(128, 131, 1, C.Y, .8, -70), 'g-sit') +
    P(n, C.A, .7) + shine(n, 102, 80, 15, 120, 38, .3) +
    G(L('M66 78L82 85', 4.4) + L('M114 78L98 85', 4.4) + E(77, 92, 4.2, 5.4, C.K) + E(103, 92, 4.2, 5.4, C.K) + L('M80 107Q90 101 100 107', 3.8), 'f-mad') +
    G(L('M68 90Q75 97 83 90', 4) + L('M97 90Q104 97 112 90', 4) + E(90, 105, 4.4, 5, C.K), 'f-zz') +
    G(L('M60 104Q36 110 34 84', 10.5) + L('M120 100Q134 104 146 92', 10.5) + key(0) + key(1) + key(2), 'g-arm') +
    G(L('M60 104Q42 112 46 130', 10.5) + L('M120 104Q138 112 134 130', 10.5), 'g-lap')) };
export const sealCat = () => { const n = 12, p = []; for (let i = 0; i < n * 2; i++) { const a = i * 15 * Math.PI / 180, r = i % 2 ? 58 : 67; p.push([70 + Math.cos(a) * r, 70 + Math.sin(a) * r, 11]) } const k = id('z'), c = cat({ tail: false, below: 90 }); return svg(140, 140, P(poly(p, 11, 99), C.Y, .5) + P(circ(70, 70, 45), C.C, .4) + `<clipPath id="${k}"><circle cx="70" cy="70" r="45"/></clipPath><g clip-path="url(#${k})"><g class="sc-cat"><g transform="translate(14.400 21) scale(.374)">${c}</g></g></g>`) };
export const boxFront = () => svg(220, 96, P(poly([[8, 12], [212, 10], [206, 92], [14, 94]], 9), C.Y, .9) + P(poly([[10, 13], [-16, 34], [0, 58], [26, 32]], 5), C.P, .6) + P(poly([[210, 11], [236, 32], [222, 56], [194, 30]], 5), C.P, .6) + P(rr(76, 36, 68, 28, 14), C.K, .3) + [92, 104, 116, 128].map(x => `<circle cx="${x}" cy="50" r="4" fill="${C.Y}"/>`).join(''));
export const pawUp = () => svg(74, 130, L('M37 40V150', 52) + E(37, 38, 33, 32, C.K) + L('M25 14V30M37 10V28M49 14V30', 3.600, C.G));
