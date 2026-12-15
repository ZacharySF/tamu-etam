// kitty!'s ASCII motif (web/src/lib/themes.ts KITTY_BLOSSOM and lab/motif/EmptyState.svelte CAT, design-lab
// commit ba0fcba3), plus a parallax sky of ASCII stars and cats.

export const KITTY_BLOSSOM = " .- .-. -.\n(   .'.   )\n '-.( * ).-'\n    '-'    ";
export const CAT = "  /\\_/\\\n ( -.- )\n  > ^ <\n /     \\\n(_)-(_)~";
const CATS = ["=^.^=", "=^..^=", " /\\_/\\\n( o.o )\n > ^ <", "(=^ ^=)", " /\\_/\\\n( -.- )\n  )   (\n (_)_(_)", "^..^", " /\\_/\\\n( ^.^ )"];
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The sleeping cat with z's that float up (CSS), for the loading screen. */
export function sleepingCat(el) {
  el.innerHTML = `<pre class="ascii-cat" aria-hidden="true">${CAT}</pre><span class="zz" aria-hidden="true"><i>z</i><i>z</i><i>Z</i></span>`;
}

/** A | / - \ spinner in a span; returns a stop function. */
export function spinner(el) {
  const frames = ["|", "/", "-", "\\"];
  let i = 0;
  el.textContent = frames[0];
  if (reduced()) return () => {};
  const t = setInterval(() => { el.textContent = frames[(i = (i + 1) % frames.length)]; }, 110);
  return () => clearInterval(t);
}

/**
 * Three layers of ASCII sky, far to near: dim dots, twinkling stars, then cats and bright stars. Each layer
 * slides by its depth as the carousel moves (`setProgress`, 0..1) and leans toward the pointer.
 */
export function sky(host) {
  const layers = [
    { depth: 0.12, count: 90, glyphs: [".", ".", "·", "'"], cls: "far" },
    { depth: 0.3, count: 46, glyphs: ["*", "+", ".", "*", "'"], cls: "mid" },
    { depth: 0.62, count: 16, glyphs: ["*", "+", ...CATS], cls: "near" },
  ].map((l) => {
    const el = document.createElement("div");
    el.className = `sky-layer ${l.cls}`;
    for (let i = 0; i < l.count; i++) {
      const s = document.createElement("span");
      const g = l.glyphs[Math.floor(Math.random() * l.glyphs.length)];
      s.textContent = g;
      s.className = g.length > 2 ? "cat" : "star";
      s.style.left = `${Math.random() * 100}%`;
      s.style.top = `${Math.random() * 100}%`;
      s.style.setProperty("--tw", `${2 + Math.random() * 5}s`);
      s.style.setProperty("--tw-delay", `${-Math.random() * 6}s`);
      el.appendChild(s);
    }
    host.appendChild(el);
    return { el, depth: l.depth };
  });

  let target = { p: 0, x: 0, y: 0 };
  const now = { p: 0, x: 0, y: 0 };
  const apply = () => layers.forEach(({ el, depth }) => {
    el.style.transform = `translate3d(${(-now.p * 70 + now.x * 2.2) * depth}vw, ${now.y * 2.4 * depth}vh, 0)`;
  });
  if (!reduced()) {
    addEventListener("pointermove", (ev) => {
      target.x = ev.clientX / innerWidth - 0.5;
      target.y = ev.clientY / innerHeight - 0.5;
    }, { passive: true });
    const loop = () => {
      for (const k of ["p", "x", "y"]) now[k] += (target[k] - now[k]) * 0.08;
      apply();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  return { setProgress(p) { target.p = p; if (reduced()) { now.p = p; apply(); } } };
}

/** Counts a figure like "73%" up from 0; leaves non-numbers alone. */
export function countUp(el, durationMs = 900) {
  const m = el.textContent.match(/^([<>]?)(\d+)(%?)$/);
  if (!m || reduced()) return;
  const [, pre, n, post] = m;
  const target = Number(n);
  const t0 = performance.now();
  const tick = (now) => {
    const k = Math.min(1, (now - t0) / durationMs);
    el.textContent = `${pre}${Math.round(target * (1 - (1 - k) ** 4))}${post}`;
    if (k < 1) requestAnimationFrame(tick);
  };
  el.textContent = `${pre}0${post}`;
  requestAnimationFrame(tick);
}
