// Ordered-dither dots, after cram's lab (web/src/lib/dx/dither.ts, DotField.svelte, Field.svelte):
// one 8x8 Bayer matrix behind every dot, drawn at device pixels, tinted with the Aggie sweep.

const BAYER8 = (() => {
  let m = [[0]];
  for (let n = 1; n < 8; n *= 2) {
    const next = Array.from({ length: n * 2 }, () => new Array(n * 2).fill(0));
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const v = m[y][x] * 4;
        next[y][x] = v;
        next[y][x + n] = v + 2;
        next[y + n][x] = v + 3;
        next[y + n][x + n] = v + 1;
      }
    m = next;
  }
  return m.flat();
})();
const threshold = (x, y) => (BAYER8[(y & 7) * 8 + (x & 7)] + 0.5) / 64;
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const SWEEP = ["#8b5cf6", "#e45fd0", "#ffb3d9"]; // violet -> magenta -> kitty pink

function tint(g, W, H, vertical = false) {
  g.globalCompositeOperation = "source-in";
  const grad = vertical ? g.createLinearGradient(0, 0, 0, H) : g.createLinearGradient(0, 0, W, 0);
  SWEEP.forEach((c, i) => grad.addColorStop(i / (SWEEP.length - 1), c));
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = "source-over";
}

/** A living band of dots, densest along its centre line; `energy` (0-1) gathers and quickens it. */
export class DotField {
  constructor(canvas, { energy = 0.2, pitch = 3 } = {}) {
    this.c = canvas;
    this.g = canvas.getContext("2d");
    this.energy = energy;
    this.level = energy;
    this.pitch = pitch;
    this.W = 0;
    this.H = 0;
    this.ro = new ResizeObserver(([e]) => {
      this.ratio = devicePixelRatio || 1;
      this.W = canvas.width = Math.round(e.contentRect.width * this.ratio);
      this.H = canvas.height = Math.round(e.contentRect.height * this.ratio);
      this.draw(performance.now() / 1000);
    });
    this.ro.observe(canvas);
    if (reducedMotion()) return;
    let last = 0;
    const loop = (now) => {
      this.raf = requestAnimationFrame(loop);
      this.level += (this.energy - this.level) * 0.08;
      if (now - last < 33 || !this.visible) return; // 30 fps, and only on screen
      last = now;
      this.draw(now / 1000);
    };
    this.io = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; });
    this.io.observe(canvas);
    this.raf = requestAnimationFrame(loop);
  }

  setEnergy(e) {
    this.energy = e;
    if (reducedMotion()) { this.level = e; this.draw(4); }
  }

  draw(t) {
    const { g, W, H } = this;
    if (!W || !H) return;
    const p = Math.max(2, Math.round(this.pitch * this.ratio));
    const dot = Math.max(1, Math.round(p * 0.5));
    const cols = Math.ceil(W / p);
    const rows = Math.ceil(H / p);
    const e = this.level;
    const speed = 0.35 + e * 0.9;
    g.clearRect(0, 0, W, H);
    g.fillStyle = "#fff";
    for (let y = 0; y < rows; y++) {
      const v = (y + 0.5) / rows - 0.5;
      const band = Math.exp(-((v / 0.2) ** 2));
      for (let x = 0; x < cols; x++) {
        const u = (x + 0.5) / cols - 0.5;
        const X = x * this.pitch;
        const Y = y * this.pitch;
        const edge = Math.exp(-((u / 0.36) ** 2));
        const flow = 0.5 + 0.3 * Math.sin(X * 0.022 + t * speed * 1.3) * Math.cos(Y * 0.05 - t * speed) + 0.2 * Math.sin((X + Y * 1.7) * 0.011 - t * speed * 0.8);
        const d = Math.max(0, band * edge * (0.45 + 0.55 * flow) * (0.9 + e * 0.4) - 0.06);
        if (d > threshold(x, y)) g.fillRect(x * p, y * p, dot, dot);
      }
    }
    tint(g, W, H);
  }
}

/** A still, sparse dither over the whole page, densest at the top-left corner. Drawn once per resize. */
export function paintField(canvas) {
  const g = canvas.getContext("2d");
  const draw = () => {
    const ratio = devicePixelRatio || 1;
    const W = (canvas.width = Math.round(innerWidth * ratio));
    const H = (canvas.height = Math.round(innerHeight * ratio));
    const p = Math.max(3, Math.round(4 * ratio));
    const dot = Math.max(1, Math.round(ratio));
    g.clearRect(0, 0, W, H);
    g.fillStyle = "#fff";
    for (let y = 0; y < Math.ceil(H / p); y++)
      for (let x = 0; x < Math.ceil(W / p); x++) {
        const u = x / (W / p);
        const v = y / (H / p);
        const d = 0.34 * Math.exp(-((u * 1.15) ** 2 + (v * 1.6) ** 2)) + 0.12 * Math.exp(-(((1 - u) * 1.6) ** 2 + ((1 - v) * 1.3) ** 2));
        if (d > threshold(x, y)) g.fillRect(x * p, y * p, dot, dot);
      }
    tint(g, W, H, true);
  };
  draw();
  addEventListener("resize", () => { clearTimeout(paintField.t); paintField.t = setTimeout(draw, 150); });
}
