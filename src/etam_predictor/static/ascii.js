// kitty!'s ASCII motif (web/src/lib/themes.ts KITTY_BLOSSOM and lab/motif/EmptyState.svelte CAT, design-lab
// commit ba0fcba3): the blossom, the sleeping cat, a | / - \ spinner and drifting petals.

export const KITTY_BLOSSOM = " .- .-. -.\n(   .'.   )\n '-.( * ).-'\n    '-'    ";
export const CAT = "  /\\_/\\\n ( -.- )\n  > ^ <\n /     \\\n(_)-(_)~";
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

/** Petals in ASCII drifting down the page behind everything; a few, slow, and none with reduced motion. */
export function petalRain(host, count = 14) {
  if (reduced()) return;
  const glyphs = ["*", "'", ".", "o", "~", "( * )", ".-.", "'-'", "*"];
  for (let i = 0; i < count; i++) {
    const s = document.createElement("span");
    s.className = "petal";
    s.textContent = glyphs[i % glyphs.length];
    s.style.setProperty("--x", `${Math.random() * 100}vw`);
    s.style.setProperty("--drift", `${(Math.random() - 0.5) * 24}vw`);
    s.style.setProperty("--dur", `${18 + Math.random() * 22}s`);
    s.style.setProperty("--delay", `${-Math.random() * 40}s`);
    s.style.setProperty("--spin", `${(Math.random() - 0.5) * 720}deg`);
    s.style.setProperty("--size", `${11 + Math.random() * 9}px`);
    host.appendChild(s);
  }
}

/** Counts a figure like "73%" up from 0 (the big result number); leaves non-numbers alone. */
export function countUp(el, durationMs = 900) {
  const m = el.textContent.match(/^([<>]?)(\d+)(%?)$/);
  if (!m || reduced()) return;
  const [, pre, n, post] = m;
  const target = Number(n);
  const t0 = performance.now();
  const tick = (now) => {
    const k = Math.min(1, (now - t0) / durationMs);
    const eased = 1 - (1 - k) ** 4;
    el.textContent = `${pre}${Math.round(target * eased)}${post}`;
    if (k < 1) requestAnimationFrame(tick);
  };
  el.textContent = `${pre}0${post}`;
  requestAnimationFrame(tick);
}
