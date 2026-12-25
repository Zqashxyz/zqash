/** The cat on the sign-in page. Its eyes follow the pointer or the field in focus and look around when nothing moves. It blinks, and keeps them shut while a password is typed. Returns the cleanup. */
export function watchPointer(svg: SVGSVGElement) {
  const pups = svg.querySelectorAll<SVGGElement>(".pup"), calm = matchMedia("(prefers-reduced-motion: reduce)"), off = new AbortController(), { signal } = off;
  let frame = 0, last = 0;
  const look = (x: number, y: number) => pups.forEach((p) => (p.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`));
  function lookAt(cx: number, cy: number) {
    const r = svg.getBoundingClientRect(), dx = cx - r.left - r.width / 2, dy = cy - r.top - r.height * 0.73, d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 160);
    look((dx / d) * 6 * k, (dy / d) * 4 * k);
  }
  addEventListener("pointermove", (e) => {
    if (frame || e.pointerType === "touch" || calm.matches) return;
    frame = requestAnimationFrame(() => { frame = 0; last = Date.now(); svg.classList.remove("idle"); lookAt(e.clientX, e.clientY); });
  }, { passive: true, signal });
  document.addEventListener("focusin", ({ target: t }) => {
    if (!(t instanceof Element)) return;
    const secret = t instanceof HTMLInputElement && t.type === "password";
    svg.classList.toggle("shut", secret);
    if (calm.matches || secret || !t.matches("input:not([type=file])")) return;
    const r = t.getBoundingClientRect();
    last = Date.now();
    svg.classList.add("idle");
    lookAt(r.left + r.width / 3, r.top + r.height / 2);
  }, { signal });
  document.addEventListener("focusout", () => svg.classList.remove("shut"), { signal });
  const blink = setInterval(() => {
    if (document.hidden || calm.matches || svg.classList.contains("shut")) return;
    svg.classList.add("blink");
    setTimeout(() => svg.classList.remove("blink"), 260);
  }, 5200), idle = setInterval(() => {
    if (document.hidden || calm.matches || Date.now() - last < 5000) return;
    const a = Math.random() * 2 * Math.PI;
    svg.classList.add("idle");
    look(Math.cos(a) * 6, Math.sin(a) * 3.4);
  }, 2100);
  return () => (off.abort(), clearInterval(blink), clearInterval(idle), cancelAnimationFrame(frame));
}
