import { DotField, paintField } from "./dither.js";
import { prettySelect } from "./pretty-select.js";
import { KITTY_BLOSSOM, countUp, petalRain, sleepingCat, spinner } from "./ascii.js";

const $ = (id) => document.getElementById(id);
const GRADES = ["A", "B", "C", "D", "F", "IP", "S", "U", "I", "Q", "W"];
const QUICK = ["ENGR 102", "ENGR 216", "CHEM 107", "CHEM 117", "CHEM 119", "CHEM 120", "PHYS 206",
  "PHYS 207", "MATH 151", "MATH 152", "MATH 251", "MATH 304", "CSCE 120", "CSCE 222"];
const STARTER = [["ENGR 102", "A"], ["CHEM 107", "B"], ["CHEM 117", "A"], ["MATH 151", "B"],
  ["ENGR 216", "IP"], ["PHYS 206", "IP"], ["MATH 152", "IP"]];
const DEFAULT_CHOICES = ["MEEN", "AERO", "INEN", "", ""];
const STEPS = ["Cycle", "Record", "Classes", "Majors", "Application", "Results"];
const RESULTS = STEPS.length - 1;
// Tile and ring leads per rank: kitty pink, violet, peach, lilac, magenta.
const LEADS = ["#ff7ac0", "#a78bfa", "#ffc6a8", "#c6b5d5", "#e45fd0"];
const MAX_ATTACHMENTS = 4;

let meta = null;
let judgment = null;
let step = 0;
let visited = 0;
let dirty = true; // inputs changed since the last prediction
let attachments = []; // {file, url}
const bands = [];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (p) => (p >= 0.995 ? ">99%" : p > 0 && p < 0.01 ? "<1%" : `${Math.round(p * 100)}%`);
const num = (id) => ($(id).value === "" ? null : parseFloat($(id).value));
const listItems = (items, cls = "") => (items.length ? `<ul class="tight ${cls}">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "");

function setStatus(id, text, isError = false) {
  const el = $(id);
  el.textContent = text;
  el.classList.remove("error");
  if (isError) { void el.offsetWidth; el.classList.add("error"); }
}

async function api(path, opts) {
  const res = await fetch(path, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const d = body.detail;
    throw new Error(Array.isArray(d) ? d.map((e) => `${e.loc.slice(1).join(".")}: ${e.msg}`).join("; ") : d || res.statusText);
  }
  return body;
}

/* ── The deck: a scroll-snap carousel with coverflow depth ─────────────── */

const slides = () => [...document.querySelectorAll(".slide")];

// Scroll the deck so slide i sits in the centre; clamped, because the last slide's exact centre can sit
// a pixel past the deck's scroll range and snapping then settles short.
let heading = null; // the slide a programmatic scroll is heading to
function centreLeft(i) {
  const deck = $("deck");
  const target = slides()[Math.max(0, Math.min(RESULTS, i))];
  return Math.min(deck.scrollWidth - deck.clientWidth, Math.max(0, target.offsetLeft - (deck.clientWidth - target.offsetWidth) / 2));
}
function goTo(i, instant = false) {
  i = Math.max(0, Math.min(RESULTS, i));
  heading = i;
  const smooth = !instant && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  $("deck").scrollTo({ left: centreLeft(i), behavior: smooth ? "smooth" : "instant" });
}
// Arriving re-renders a slide, which can make the browser re-snap mid-scroll; finish the trip.
function settle() {
  const deck = $("deck");
  if (heading !== null && Math.abs(deck.scrollLeft - centreLeft(heading)) > 2) {
    deck.scrollTo({ left: centreLeft(heading), behavior: "instant" });
  }
  heading = null;
}

let raf = 0;
function onScroll() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    const deck = $("deck");
    const centre = deck.scrollLeft + deck.clientWidth / 2;
    let nearest = 0;
    let best = Infinity;
    slides().forEach((s, i) => {
      const mid = s.offsetLeft + s.offsetWidth / 2;
      const d = Math.max(-1, Math.min(1, (mid - centre) / (s.offsetWidth + 40)));
      s.style.setProperty("--d", d.toFixed(3));
      s.style.setProperty("--ad", Math.abs(d).toFixed(3));
      if (Math.abs(mid - centre) < best) { best = Math.abs(mid - centre); nearest = i; }
    });
    if (nearest !== step) arrive(nearest);
  });
}

function arrive(i) {
  step = i;
  visited = Math.max(visited, i);
  slides().forEach((s, k) => {
    const on = k === i;
    if (on && !s.classList.contains("is-active")) { s.classList.remove("is-active"); void s.offsetWidth; }
    s.classList.toggle("is-active", on);
    s.setAttribute("aria-current", on ? "true" : "false");
  });
  bands.forEach((b, k) => b.setEnergy(k === i ? (i === RESULTS ? 0.55 : 0.26) : 0.1));
  renderPager();
  setStatus("nav-status", "");
  if (i === RESULTS && dirty) runPredict();
}

function renderPager() {
  $("dots").innerHTML = STEPS.map((name, i) => `
    <li><button type="button" class="dot" data-go="${i}" ${i === step ? 'aria-current="step"' : ""} data-done="${i < visited}" aria-label="Step ${i + 1}: ${name}">
      ${String(i + 1).padStart(2, "0")}<span class="lbl">${name}</span></button></li>`).join("");
  $("dots").querySelectorAll("[data-go]").forEach((b) => { b.onclick = () => goTo(Number(b.dataset.go)); });
  $("prev-btn").disabled = step === 0;
  const nextLabel = step === RESULTS - 1 ? "See my odds" : step === RESULTS ? "Start over" : "Next";
  $("next-label").textContent = nextLabel;
  $("next-btn").setAttribute("aria-label", nextLabel);
}

/* ── Classes ───────────────────────────────────────────────────────────── */

function addCourse(code = "", grade = "A", atTamu = true) {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="c-code" placeholder="MATH 151" value="${esc(code)}" maxlength="9" aria-label="Course"></td>
    <td><select class="c-grade" aria-label="Grade">${GRADES.map((g) => `<option${g === grade ? " selected" : ""}>${g}</option>`).join("")}</select></td>
    <td><select class="c-expected" aria-label="Expected grade (in-progress classes)"><option value="">–</option>${["A", "B", "C", "D", "F"].map((g) => `<option>${g}</option>`).join("")}</select></td>
    <td><input type="number" class="c-hours" min="0.5" max="6" step="0.5" placeholder="3" aria-label="Credit hours"></td>
    <td><input type="checkbox" class="c-tamu"${atTamu ? " checked" : ""} aria-label="Taken at TAMU"></td>
    <td><button type="button" class="remove" aria-label="Remove class">×</button></td>`;
  const codeEl = tr.querySelector(".c-code");
  const hoursEl = tr.querySelector(".c-hours");
  const gradeEl = tr.querySelector(".c-grade");
  const expectedEl = tr.querySelector(".c-expected");
  // Catalog hours fill in until the student types their own.
  const fill = () => {
    if (hoursEl.dataset.edited) return;
    const key = codeEl.value.toUpperCase().replace(/^\s*([A-Z]{4})\s*-?\s*(\d{3})\s*$/, "$1 $2");
    hoursEl.value = meta.credit_hours[key] ?? "";
  };
  // Expected grades only apply to in-progress classes.
  const syncExpected = () => {
    expectedEl.disabled = gradeEl.value !== "IP";
    if (expectedEl.disabled) expectedEl.value = "";
    expectedEl._ps?.refresh();
  };
  codeEl.addEventListener("input", fill);
  hoursEl.addEventListener("input", () => { hoursEl.dataset.edited = "1"; });
  gradeEl.addEventListener("change", syncExpected);
  tr.querySelector(".remove").onclick = () => { tr.remove(); dirty = true; };
  $("course-rows").appendChild(tr);
  prettySelect(gradeEl, { search: false });
  prettySelect(expectedEl, { search: false });
  fill();
  syncExpected();
  return codeEl;
}

function listedCourses() {
  return [...$("course-rows").children]
    .map((tr) => ({
      code: tr.querySelector(".c-code").value.trim(),
      grade: tr.querySelector(".c-grade").value,
      at_tamu: tr.querySelector(".c-tamu").checked,
      hours: tr.querySelector(".c-hours").value === "" ? null : parseFloat(tr.querySelector(".c-hours").value),
      expected: tr.querySelector(".c-expected").value,
    }))
    .filter((c) => c.code);
}

/* ── GPA prediction ────────────────────────────────────────────────────── */

async function projectGpa() {
  const ip = $("courses_unknown").checked ? [] : listedCourses().filter((c) => c.grade === "IP");
  const withExpected = ip.filter((c) => c.expected);
  if (withExpected.length && withExpected.length < ip.length) {
    setStatus("project-status", "Pick an expected grade for every in-progress class, or clear them all to use the semester guess.", true);
    return;
  }
  const body = { current_gpa: num("p_current_gpa"), current_hours: num("p_current_hours") ?? 0 };
  if (withExpected.length) body.planned = withExpected.map((c) => ({ code: c.code, expected: c.expected, hours: c.hours }));
  else Object.assign(body, { term_gpa: num("p_term_gpa"), term_hours: num("p_term_hours") });
  try {
    const r = await api("/api/project-gpa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    $("cum_gpa").value = r.cum_gpa.toFixed(2);
    $("term_gpa").value = r.term_gpa.toFixed(2);
    dirty = true;
    setStatus("project-status", `${r.term_gpa.toFixed(2)} this semester (${r.term_hours} h) → ${r.cum_gpa.toFixed(2)} cumulative. Filled in above${withExpected.length ? " from your expected grades" : ""}.`);
  } catch (err) {
    setStatus("project-status", err.message, true);
  }
}

/* ── Majors ────────────────────────────────────────────────────────────── */

function majorLabel(code) {
  const m = meta.majors[code];
  return `${code} · ${m.name}${m.campus === "College Station" ? "" : ` (${m.campus})`}`;
}

function buildChoices() {
  const opts = Object.keys(meta.majors).map((c) => `<option value="${c}">${esc(majorLabel(c))}</option>`).join("");
  $("choices").innerHTML = DEFAULT_CHOICES.map((def, i) =>
    `<li><select class="choice" aria-label="Choice ${i + 1}"><option value="">${i < 3 ? "Choose a major" : "Optional"}</option>${opts}</select></li>`).join("");
  document.querySelectorAll(".choice").forEach((s, i) => { s.value = DEFAULT_CHOICES[i]; prettySelect(s, { search: true }); });
}

function selectedChoices() {
  return [...document.querySelectorAll(".choice")].map((s) => s.value).filter(Boolean);
}

/* ── Prediction ────────────────────────────────────────────────────────── */

function problems() {
  for (const id of ["cum_gpa", "term_gpa"]) {
    const v = num(id);
    if (v === null || v < 0 || v > 4) return [1, "Enter GPAs between 0 and 4 on the Record slide, or use Predict there."];
  }
  const c = selectedChoices();
  if (c.length < 3) return [3, "Rank at least 3 majors on the Majors slide."];
  if (new Set(c).size !== c.length) return [3, "A major can only be listed once."];
  return null;
}

function collect() {
  const unknown = $("courses_unknown").checked;
  return {
    cycle: $("cycle").value,
    cum_gpa: num("cum_gpa"),
    term_gpa: num("term_gpa"),
    semester: parseInt($("semester").value, 10),
    start_math: $("start_math").value,
    campus: $("campus").value,
    full_time: $("full_time").checked,
    national_merit: $("national_merit").checked,
    honor_violation: $("honor_violation").checked,
    incomplete: $("incomplete").checked,
    courses: unknown ? [] : listedCourses().map(({ expected, ...c }) => c),
    courses_unknown: unknown,
    choices: selectedChoices(),
    judgment: judgment ? { overall: judgment.overall, major_fit: judgment.major_fit } : null,
    cohort_growth: num("cohort_growth") === null ? null : num("cohort_growth") / 100,
  };
}

function waiting(message, fixAt) {
  $("results").innerHTML = `
    <div class="results-wait">
      <pre aria-hidden="true">${esc(KITTY_BLOSSOM)}</pre>
      <h1 id="h-results">Almost there</h1>
      <p>${esc(message)}</p>
      ${fixAt !== undefined ? `<button type="button" class="btn" id="fix-btn">Take me there</button>` : ""}
    </div>`;
  $("fix-btn")?.addEventListener("click", () => goTo(fixAt));
}

async function runPredict() {
  const problem = problems();
  if (problem) { waiting(problem[1], problem[0]); return false; }
  waiting("Calculating…");
  try {
    renderResults(await api("/api/predict", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(collect()) }));
    dirty = false;
    return true;
  } catch (err) {
    waiting(err.message);
    return false;
  }
}

const volatility = (v) => (v >= 0.8 ? "cutoff jumps a lot year to year" : v <= 0.6 ? "cutoff has been steady" : "cutoff moves moderately");

// Concentric 270° goal rings (kitty HomeGoals), drawn in from zero.
function rings(choices) {
  const size = 200, c = size / 2;
  const arcs = choices.map((ch, i) => {
    const r = 88 - i * 15;
    const lead = LEADS[i % LEADS.length];
    const len = Math.max(0.6, ch.probability * 75);
    return `<circle class="track" cx="${c}" cy="${c}" r="${r}" stroke="${lead}" stroke-width="10" pathLength="100" stroke-dasharray="75 100" stroke-linecap="round" transform="rotate(135 ${c} ${c})"/>
      <circle class="arc" cx="${c}" cy="${c}" r="${r}" stroke="${lead}" stroke-width="10" pathLength="100" stroke-dasharray="0 100" data-len="${len.toFixed(2)}" transform="rotate(135 ${c} ${c})"/>`;
  }).join("");
  return `<svg class="rings" viewBox="0 0 ${size} ${size}" role="img" aria-label="Odds for each ranked choice">${arcs}</svg>`;
}

function renderResults(r) {
  const e = r.eligibility;
  const unknown = $("courses_unknown").checked;
  const top = r.choices[0];
  const eligChip = { eligible: ["ok", "ETAM eligible"], pending: ["warn", unknown ? "Eligible once ETAM courses are done" : "Eligible if in-progress classes pass"], ineligible: ["bad", "Not eligible yet"] }[e.status];
  const autoChip = { qualifies: ["ok", "Automatic entry"], pending: ["warn", "Automatic entry if classes pass"], no: ["lilac", "Holistic review"] }[r.auto_entry.status];
  const chip = ([tone, text]) => `<span class="chip" data-tone="${tone}"><span class="chip-dot"></span>${esc(text)}</span>`;

  let big, sub;
  if (e.status === "ineligible") {
    big = "–";
    sub = "You can't be placed this cycle until the eligibility issues below are fixed.";
  } else if (r.auto_entry.status !== "no") {
    big = "AUTO";
    sub = `Published policy places you in ${top.code}, your 1st choice, through automatic entry.`;
  } else {
    big = pct(top.probability);
    sub = r.first_choice_range
      ? `About ${pct(r.first_choice_range[0])}–${pct(r.first_choice_range[1])} depending on how strong your application is. Add it on slide 5 to narrow this.`
      : "Includes your AI-judged application.";
  }

  const ordinal = (n) => ["1st", "2nd", "3rd"][n - 1] || `${n}th`;
  const tiles = r.choices.map((c, i) => `
    <article class="tile" style="--lead:${LEADS[i % LEADS.length]};--i:${i}">
      <header><span>${ordinal(c.rank)} choice${c.campus === "College Station" ? "" : ` · ${esc(c.campus)}`}</span><span class="rank">${c.rank}</span></header>
      <div class="code">${esc(c.code)}</div>
      <div class="name">${esc(c.name)}</div>
      <div class="pct" data-count>${pct(c.probability)}</div>
      <div class="meter"><span style="width:${Math.max(1, c.probability * 100).toFixed(1)}%"></span></div>
      <div class="meta">${c.rank === 1 ? `Holistic 1st-choice placement ${pct(c.holistic_rate)}` : c.lower_choice_rate < 0.15 ? `Rarely takes students who rank it lower (${pct(c.lower_choice_rate)})` : `Takes lower-ranked applicants (${pct(c.lower_choice_rate)})`}<br>${volatility(c.cutoff_volatility)}${c.low_data ? " · little data" : ""} · GPA used ${c.effective_gpa.toFixed(2)}</div>
    </article>`).join("");
  const unresolved = r.unresolved > 0.005 ? `
    <article class="tile unplaced" style="--i:${r.choices.length}">
      <header><span>Not placed by these estimates</span></header>
      <div class="pct" data-count>${pct(r.unresolved)}</div>
      <div class="meter"><span style="width:${(r.unresolved * 100).toFixed(1)}%"></span></div>
      <div class="meta">Historically every eligible applicant got some offer, usually in a listed major with room. Add a less competitive backup.</div>
    </article>` : "";
  const legend = r.choices.map((c, i) => `<li style="--lead:${LEADS[i % LEADS.length]};--i:${i}"><i></i>${esc(c.code)} ${pct(c.probability)}</li>`).join("");

  const groups = Object.entries(e.groups).map(([name, g]) => {
    const state = g.met ? "var(--mint)" : g.done.length + g.pending.length >= g.needed || unknown ? "var(--amber)" : "var(--coral)";
    const detail = [...g.done, ...g.pending.map((p) => `${p} (IP)`)].join(", ");
    return `<li><span class="mini-dot" style="background:${state}"></span><span><strong>${esc(name[0].toUpperCase() + name.slice(1))}</strong> ${g.done.length}/${g.needed} done${g.pending.length ? `, ${g.pending.length} in progress` : ""}${detail ? ` <span class="meta">${esc(detail)}</span>` : ""}</span></li>`;
  }).join("");
  const listed = r.listed_gpa === null
    ? (unknown ? "Classes not chosen yet: using your GPA guess." : "No letter-graded TAMU classes listed.")
    : `GPA from listed classes: ${r.listed_gpa.toFixed(2)} over ${r.listed_hours} h. You entered ${collect().cum_gpa.toFixed(2)}.`;

  $("results").innerHTML = `
    <div class="hero">
      <div>
        <p class="kicker">Chance of your 1st choice · ${esc(top.code)} ${esc(top.name)}</p>
        <h1 id="h-results" class="big" data-count>${big}</h1>
        <p class="sub">${esc(sub)}</p>
        <div class="chips">${chip(eligChip)}${chip(autoChip)}${chip(["pink", `Pool ${r.cohort_growth >= 0 ? "+" : ""}${Math.round(r.cohort_growth * 100)}%`])}${chip(["pink", r.cycle_label.split(" (")[0]])}</div>
      </div>
      <div>${rings(r.choices)}<ul class="legend">${legend}</ul></div>
    </div>
    <div class="tiles">${tiles}${unresolved}</div>
    ${r.warnings.length ? `<div class="panel"><h2>Watch out</h2>${listItems(r.warnings, "warn")}</div>` : ""}
    <div class="cols">
      <div class="panel"><h2>Eligibility</h2><ul class="checklist">${groups}</ul>${listItems(e.issues)}<p class="hint">${esc(listed)}</p></div>
      <div class="panel"><h2>Automatic entry</h2>${listItems(r.auto_entry.reasons)}</div>
    </div>
    <div class="panel"><h2>How this estimate works</h2>${listItems(r.assumptions)}</div>`;

  // Count the figures up and draw the rings in, a frame after they exist.
  $("results").querySelectorAll("[data-count]").forEach((el) => countUp(el));
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("results").querySelectorAll(".rings .arc").forEach((a) => a.setAttribute("stroke-dasharray", `${a.dataset.len} 100`));
  }));
}

/* ── AI judge ──────────────────────────────────────────────────────────── */

function renderJudgment(j, backend) {
  const dims = Object.entries(j.dimensions).map(([k, v], i) => `
    <div><strong>${esc(k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))}</strong> <span class="meta">${v.score}/10</span>
      <div class="meter" style="--i:${i}"><span style="width:${v.score * 10}%"></span></div>
      <small>${esc(v.evidence)}</small></div>`).join("");
  const fits = Object.entries(j.major_fit).map(([c, s]) => `<li>${esc(c)}: ${s}/100</li>`).join("");
  const el = $("judgment");
  el.hidden = false;
  el.innerHTML = `
    <div class="judge-top"><span class="score"><span data-count>${j.overall}</span><small> /100</small></span>
      <span class="chip" data-tone="pink"><span class="chip-dot"></span>confidence ${esc(j.confidence)} · ${esc(backend)}</span></div>
    <p class="status">50 is a typical TAMU first-year engineering applicant.</p>
    <p>${esc(j.summary)}</p>
    <div class="dims">${dims}</div>
    <div class="cols" style="margin-top:18px">
      <div><h3>Fit per major</h3><ul class="tight">${fits}</ul></div>
      <div><h3>Strengths</h3>${listItems(j.strengths) || "<p class='hint'>None noted.</p>"}</div>
      <div><h3>Gaps</h3>${listItems(j.gaps) || "<p class='hint'>None noted.</p>"}</div>
      <div><h3>Before the deadline</h3>${listItems(j.suggestions) || "<p class='hint'>None noted.</p>"}</div>
    </div>`;
  el.querySelectorAll("[data-count]").forEach((n) => countUp(n));
}

// Full-screen wait while the AI judge runs: kitty's sleeping cat over a dot band, real elapsed time only.
let loadingBand = null;
function showLoading() {
  const el = $("loading");
  const started = Date.now();
  const returnFocus = document.activeElement;
  el.hidden = false;
  loadingBand ??= new DotField($("loading-band"), { energy: 0.9, pitch: 3 });
  loadingBand.setEnergy(0.9);
  const stopSpin = spinner($("spin"));
  el.querySelector(".loading-card").setAttribute("tabindex", "-1");
  el.querySelector(".loading-card").focus();
  const tick = () => { $("loading-time").textContent = `${Math.floor((Date.now() - started) / 1000)} s`; };
  tick();
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
    stopSpin();
    el.hidden = true;
    returnFocus?.focus?.({ preventScroll: true });
  };
}

/* ── Attachments: paste, drop or choose ───────────────────────────────── */

function addAttachments(files) {
  for (const file of files) {
    if (attachments.length >= MAX_ATTACHMENTS) { setStatus("judge-status", `Up to ${MAX_ATTACHMENTS} files.`, true); break; }
    // Pasted screenshots arrive as "image.png"; give each a distinct name.
    const named = file.type.startsWith("image/") && /^image\.\w+$/.test(file.name)
      ? new File([file], `pasted-screenshot-${attachments.length + 1}.${file.type.split("/")[1]}`, { type: file.type })
      : file;
    attachments.push({ file: named, url: named.type.startsWith("image/") ? URL.createObjectURL(named) : null });
  }
  renderThumbs();
}

function renderThumbs() {
  const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  $("thumbs").innerHTML = attachments.map((a, i) => `
    <li>${a.url ? `<img src="${a.url}" alt="">` : `<span class="doc">${esc((a.file.name.split(".").pop() || "doc").slice(0, 4).toUpperCase())}</span>`}
      <span class="fname">${esc(a.file.name)}<span class="fsize">${kb(a.file.size)}</span></span>
      <button type="button" class="remove" data-i="${i}" aria-label="Remove ${esc(a.file.name)}">×</button></li>`).join("");
  $("thumbs").querySelectorAll(".remove").forEach((b) => {
    b.onclick = () => {
      const [gone] = attachments.splice(Number(b.dataset.i), 1);
      if (gone.url) URL.revokeObjectURL(gone.url);
      renderThumbs();
    };
  });
}

async function runJudge() {
  const typed = $("typed").value.trim();
  const choices = selectedChoices();
  if (!attachments.length && !typed) { setStatus("judge-status", "Type your achievements, paste a screenshot, or add a file first.", true); return; }
  if (choices.length < 3) { setStatus("judge-status", "Rank at least 3 majors first (slide 4); the AI scores fit for each.", true); return; }
  const form = new FormData();
  attachments.forEach((a) => form.append("files", a.file, a.file.name));
  if (typed) form.append("text", typed);
  form.append("majors", choices.join(","));
  setStatus("judge-status", "");
  $("judge-btn").disabled = true;
  const hide = showLoading();
  try {
    const res = await api("/api/judge", { method: "POST", body: form });
    judgment = res.judgment;
    dirty = true;
    renderJudgment(judgment, res.backend);
    const chars = Object.values(res.characters_read).reduce((a, b) => a + b, 0);
    const sparse = chars < 300 && !res.images_read.length;
    setStatus("judge-status", sparse ? "Very little to judge; add more detail for a fairer score." : "Done. This score is now part of your odds.");
    hide();
    $("judgment").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    hide();
    setStatus("judge-status", err.message, true);
  } finally {
    $("judge-btn").disabled = !meta.judge_available;
  }
}

/* ── Start ─────────────────────────────────────────────────────────────── */

async function init() {
  paintField($("field"));
  petalRain($("petals"));
  $("watermark").textContent = KITTY_BLOSSOM;
  $("mini-blossom").textContent = KITTY_BLOSSOM;
  sleepingCat($("sleeper"));
  document.querySelectorAll(".slide-band canvas").forEach((c) => bands.push(new DotField(c, { energy: 0.1, pitch: 3 })));
  meta = await api("/api/meta");

  const cycle = $("cycle");
  cycle.innerHTML = Object.entries(meta.cycles).map(([key, c]) => `<option value="${key}"${key === meta.default_cycle ? " selected" : ""}>${esc(c.label)}</option>`).join("");
  const cycleNote = () => {
    const c = meta.cycles[cycle.value];
    $("cycle-note").textContent = `Typical applicants: ${c.classes}.`;
    $("cohort_growth").value = Math.round(c.cohort_growth * 100);
    $("cohort-note").textContent = `Default from enrollment data: ${c.cohort_growth_basis} Raise it if you expect a bigger engineering class.`;
  };
  cycle.onchange = () => { cycleNote(); judgment = null; $("judgment").hidden = true; };
  cycleNote();
  ["cycle", "semester", "start_math", "campus"].forEach((id) => prettySelect($(id), { search: false }));

  $("quick-add").innerHTML = QUICK.map((c) => `<button type="button" data-code="${c}">${c}</button>`).join("");
  $("quick-add").querySelectorAll("button").forEach((b) => { b.onclick = () => { addCourse(b.dataset.code, "A"); dirty = true; }; });
  STARTER.forEach(([c, g]) => addCourse(c, g));
  $("add-course").onclick = () => addCourse().focus();
  $("courses_unknown").onchange = () => { $("course-entry").hidden = $("courses_unknown").checked; };
  $("project-btn").onclick = projectGpa;

  buildChoices();
  // Changing majors invalidates per-major fit scores.
  $("choices").addEventListener("change", () => {
    if (judgment) { judgment = null; $("judgment").hidden = true; setStatus("judge-status", "Majors changed: run the AI judge again for per-major fit."); }
  });

  $("files").onchange = () => { addAttachments([...$("files").files]); $("files").value = ""; };
  // Paste anywhere on the Application slide: images (and copied files) become attachments; plain text pastes normally.
  document.addEventListener("paste", (ev) => {
    if (step !== RESULTS - 1) return;
    const files = [...(ev.clipboardData?.files || [])];
    if (!files.length) return;
    ev.preventDefault();
    addAttachments(files);
  });
  const drop = $("drop");
  drop.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("dragging"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragging"));
  drop.addEventListener("drop", (ev) => {
    ev.preventDefault();
    drop.classList.remove("dragging");
    addAttachments([...(ev.dataTransfer?.files || [])]);
  });
  $("judge-btn").disabled = !meta.judge_available;
  if (!meta.judge_available) setStatus("judge-status", "AI judge unavailable: the server needs ANTHROPIC_API_KEY, omp, or a logged-in claude CLI.");
  $("judge-btn").onclick = runJudge;

  // The deck: scroll, swipe, click a peeking slide, dots, arrows, or ← → keys.
  const deck = $("deck");
  deck.addEventListener("scroll", onScroll, { passive: true });
  deck.addEventListener("scrollend", settle);
  // A resize changes slide widths; snap the current slide back to the centre without animating.
  addEventListener("resize", () => {
    goTo(Math.max(0, step), true);
    onScroll();
  });
  deck.addEventListener("input", () => { dirty = true; });
  deck.addEventListener("change", () => { dirty = true; });
  slides().forEach((s, i) => {
    s.addEventListener("click", (ev) => { if (i !== step) { ev.preventDefault(); goTo(i); } }, true);
    s.addEventListener("focusin", () => { if (i !== step) goTo(i); });
  });
  // A vertical wheel over the gutters (not inside a slide) turns the carousel.
  deck.addEventListener("wheel", (ev) => {
    if (ev.target !== deck || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return;
    ev.preventDefault();
    deck.scrollBy({ left: ev.deltaY * 1.4 });
  }, { passive: false });
  document.addEventListener("keydown", (ev) => {
    if (ev.target.closest?.("input, textarea, .ps, .ps-pop") || !$("loading").hidden) return;
    if (ev.key === "ArrowRight") { ev.preventDefault(); goTo(step + 1); }
    if (ev.key === "ArrowLeft") { ev.preventDefault(); goTo(step - 1); }
  });
  $("prev-btn").onclick = () => goTo(step - 1);
  $("next-btn").onclick = () => goTo(step === RESULTS ? 0 : step + 1);

  step = -1;
  onScroll();
}

init().catch((err) => setStatus("nav-status", `Failed to load: ${err.message}`, true));
