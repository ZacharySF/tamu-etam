import { DotField } from "./dither.js";
import { prettySelect } from "./pretty-select.js";
import { KITTY_BLOSSOM, countUp, sky, sleepingCat, spinner } from "./ascii.js";
import { courseSearch } from "./course-search.js";
import { STARTERS, renderJudgment as paintJudgment, renderRubric, renderSpecifics } from "./judge-view.js";
import { openReport, semesterGpa } from "./report.js";

const $ = (id) => document.getElementById(id);
const STEPS = ["Cycle", "Record", "Classes", "Majors", "Application", "Results"];
const RESULTS = STEPS.length - 1;
// The three ETAM requirement groups (Class of 2029/2030 rules) and the courses offered as one-tap adds.
const GROUPS = [
  { id: "math", name: "Math", courses: ["MATH 151", "MATH 152", "MATH 251", "MATH 308", "MATH 304", "CSCE 222"] },
  { id: "science", name: "Science", courses: ["CHEM 107", "CHEM 117", "CHEM 119", "CHEM 120", "PHYS 206", "PHYS 207"], note: "CHEM 107 counts with its lab, CHEM 117." },
  { id: "engineering", name: "Engineering", courses: ["ENGR 102", "ENGR 216"] },
  { id: "other", name: "Other classes", courses: [], note: "Optional; only checks your GPA." },
];
const GRADES = ["A", "B", "C", "D", "F", "IP"];
const FINAL_GRADES = ["A", "B", "C", "D", "F"];
// [code, grade, semester]; semester 0 means "the semester you apply in".
const STARTER = [["ENGR 102", "A", 1], ["CHEM 107", "B", 1], ["CHEM 117", "A", 1], ["MATH 151", "B", 1], ["ENGR 216", "IP", 0], ["PHYS 206", "IP", 0], ["MATH 152", "IP", 0]];
const DEFAULT_CHOICES = ["MEEN", "AERO", "INEN", "", ""];
const LEADS = ["#ff7ac0", "#a78bfa", "#ffc6a8", "#c6b5d5", "#e45fd0"];
const MAX_ATTACHMENTS = 4;
const SOURCES = {
  results: "https://engineering.tamu.edu/academics/undergraduate/entry-to-a-major/placement.html",
  fresh2026: "https://stories.tamu.edu/news/2026/10/29/texas-am-delivers-an-education-that-pays-dividends-for-a-lifetime/",
  fresh2025: "https://www.collegedata.fyi/schools/texas-am/2025-26",
  fresh2024: "https://www.collegedata.fyi/schools/texas-am/2024-25",
  method: "methodology.pdf",
};
const link = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const rulesUrl = () => meta.cycles[$("cycle").value].rules_url;

let meta = null;
let judgment = null;
let step = 0;
let visited = 0;
let dirty = true;
let attachments = [];
let classes = []; // {code, title, grade, expected, hours, term}; grade null = completed but not entered yet
let catalog = null; // [[code, title, hours_min, hours_max], ...]
let catalogByCode = new Map();
let targetTerm = 0; // semester new courses go to; 0 = current
let lastResult = null;
let lastLevers = null;
let judgeExtra = { redactions: 0, backend: "" };
let skyView = null;
const bands = [];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (p) => (p >= 0.995 ? ">99%" : p > 0 && p < 0.01 ? "<1%" : `${Math.round(p * 100)}%`);
const num = (id) => ($(id).value === "" ? null : parseFloat($(id).value));
const listItems = (items, cls = "") => (items.length ? `<ul class="tight ${cls}">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "");
const groupOf = (code) => GROUPS.find((g) => g.courses.includes(code))?.id ?? "other";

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
const post = (path, body) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/* ── The deck ──────────────────────────────────────────────────────────── */

const slides = () => [...document.querySelectorAll(".slide")];
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function centreLeft(i) {
  const deck = $("deck");
  const t = slides()[Math.max(0, Math.min(RESULTS, i))];
  return Math.min(deck.scrollWidth - deck.clientWidth, Math.max(0, t.offsetLeft - (deck.clientWidth - t.offsetWidth) / 2));
}
function goTo(i, instant = false) {
  $("deck").scrollTo({ left: centreLeft(Math.max(0, Math.min(RESULTS, i))), behavior: instant || reduced() ? "instant" : "smooth" });
}

let raf = 0;
function onScroll() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    const deck = $("deck");
    const centre = deck.scrollLeft + deck.clientWidth / 2;
    let nearest = 0, best = Infinity;
    slides().forEach((s, i) => {
      const mid = s.offsetLeft + s.offsetWidth / 2;
      const d = Math.max(-1, Math.min(1, (mid - centre) / (s.offsetWidth + 40)));
      s.style.setProperty("--d", d.toFixed(3));
      s.style.setProperty("--ad", Math.abs(d).toFixed(3));
      if (Math.abs(mid - centre) < best) { best = Math.abs(mid - centre); nearest = i; }
    });
    skyView?.setProgress(deck.scrollLeft / Math.max(1, deck.scrollWidth - deck.clientWidth));
    if (nearest !== step) { step = nearest; visited = Math.max(visited, step); renderPager(); }
  });
}

// Work that changes a slide's content waits until scrolling stops, so nothing re-snaps mid-glide.
function settled() {
  slides().forEach((s, k) => {
    const on = k === step;
    if (on !== s.classList.contains("is-active")) s.classList.toggle("is-active", on);
    s.setAttribute("aria-current", on ? "true" : "false");
  });
  bands.forEach((b, k) => b.setEnergy(k === step ? (step === RESULTS ? 0.55 : 0.26) : 0.1));
  if (Math.abs($("deck").scrollLeft - centreLeft(step)) > 2) goTo(step);
  if (step === RESULTS && dirty) runPredict();
}

function renderPager() {
  $("dots").innerHTML = STEPS.map((name, i) => `
    <li><button type="button" class="dot" data-go="${i}" ${i === step ? 'aria-current="step"' : ""} data-done="${i < visited}" aria-label="Step ${i + 1}: ${name}">
      ${String(i + 1).padStart(2, "0")}<span class="lbl">${name}</span></button></li>`).join("");
  $("dots").querySelectorAll("[data-go]").forEach((b) => { b.onclick = () => goTo(Number(b.dataset.go)); });
  $("prev-btn").disabled = step === 0;
  const label = step === RESULTS - 1 ? "See my odds" : step === RESULTS ? "Start over" : "Next";
  $("next-label").textContent = label;
  $("next-btn").setAttribute("aria-label", label);
  setStatus("nav-status", "");
}

/* ── Classes: one grade sheet per semester, ETAM requirement counters on top ── */

const currentTerm = () => parseInt($("semester").value, 10);
const termName = (t) => (t === currentTerm() ? `Semester ${t} · now` : `Semester ${t}`);
const normCode = (code) => code.trim().toUpperCase().replace(/^([A-Z]{4})\s*-?\s*(\d{3})$/, "$1 $2");

function catalogHours(code) {
  const c = catalogByCode.get(code);
  if (meta.credit_hours[code]) return { hours: meta.credit_hours[code], variable: false };
  if (!c) return { hours: null, variable: true };
  return { hours: c[2] || c[3] || null, variable: c[2] !== c[3] };
}

function addClass(code, grade = null, term = targetTerm || currentTerm()) {
  code = normCode(code);
  if (!/^[A-Z]{4} \d{3}$/.test(code) || classes.some((c) => c.code === code)) return false;
  const now = term === currentTerm();
  classes.push({ code, title: catalogByCode.get(code)?.[1] ?? "", grade: grade ?? (now ? "IP" : null), expected: "", hours: catalogHours(code).hours, term });
  return true;
}

// Keep every class inside semesters 1..current; a class left "in progress" in a finished semester needs its grade.
function normalizeTerms() {
  const n = currentTerm();
  for (const c of classes) {
    if (c.term > n) c.term = n;
    if (c.term < n && c.grade === "IP") { c.grade = null; c.expected = ""; }
  }
  if (targetTerm > n) targetTerm = 0;
}

function gradeRow(c) {
  const now = c.term === currentTerm();
  const group = groupOf(c.code);
  const { variable } = catalogHours(c.code);
  const hours = variable
    ? `<input class="hrs" type="number" min="0.5" max="6" step="0.5" value="${c.hours ?? ""}" data-hours="${c.code}" aria-label="${c.code} credit hours" placeholder="h">`
    : `<span class="hrs-txt">${c.hours ?? "?"} h</span>`;
  return `
    <div class="class-row${c.grade ? "" : " needs-grade"}" data-code="${c.code}">
      <div class="class-top">
        <span class="class-code">${c.code}</span>
        ${group === "other" ? "" : `<span class="gtag" data-group="${group}">${GROUPS.find((g) => g.id === group).name}</span>`}
        <span class="spacer"></span>
        ${hours}
        <button type="button" class="remove" data-remove="${c.code}" aria-label="Remove ${c.code}">×</button>
      </div>
      ${c.title ? `<div class="class-title" title="${esc(c.title)}">${esc(c.title)}</div>` : ""}
      <div class="seg" role="group" aria-label="${c.code} grade">${(now ? GRADES : FINAL_GRADES).map((x) => `<button type="button" data-grade="${x}" aria-pressed="${c.grade === x}">${x === "IP" ? "In progress" : x}</button>`).join("")}</div>
      ${c.grade === "IP" ? `<div class="seg expect" role="group" aria-label="${c.code} expected grade">${FINAL_GRADES.slice(0, 3).map((x) => `<button type="button" data-expect="${x}" aria-pressed="${c.expected === x}">${x}</button>`).join("")}</div>` : ""}
    </div>`;
}

function renderClasses() {
  normalizeTerms();
  const n = currentTerm();
  $("req-bar").innerHTML = GROUPS.filter((g) => g.id !== "other").map((g) =>
    `<span class="req-pill"><b>${g.name}</b><span class="count" id="count-${g.id}">0/2</span></span>`).join("");
  $("quick-adds").innerHTML = GROUPS.flatMap((g) => g.courses).filter((code) => !classes.some((c) => c.code === code))
    .map((code) => `<button type="button" data-add="${code}">+ ${code}</button>`).join("");
  $("term-target").innerHTML = `<span class="lbl">to</span>` + Array.from({ length: n }, (_, i) => i + 1).map((t) =>
    `<button type="button" data-target="${t}" aria-pressed="${(targetTerm || n) === t}">${t === n ? `Sem ${t} · now` : `Sem ${t}`}</button>`).join("");
  $("terms").innerHTML = Array.from({ length: n }, (_, i) => i + 1).map((t) => {
    const rows = classes.filter((c) => c.term === t);
    const { gpa, hours } = semesterGpa(rows);
    const now = t === n;
    const ip = rows.filter((c) => c.grade === "IP").length;
    const missing = rows.filter((c) => !c.grade).length;
    const stat = now
      ? (ip ? `${ip} in progress` : "") + (gpa !== null ? `${ip ? " · " : ""}${hours} h graded · ${gpa.toFixed(2)}` : "")
      : missing ? `${missing} need a grade` : gpa !== null ? `${hours} h · GPA ${gpa.toFixed(2)}` : "";
    return `<section class="panel term${now ? " now" : ""}" data-term="${t}" style="--i:${t}">
      <header><h2>${termName(t)}</h2><span class="term-stat${missing ? " warn" : ""}">${stat}</span></header>
      ${rows.map(gradeRow).join("") || `<p class="note">No classes yet. Search above${now ? "" : `, with “Sem ${t}” picked`}.</p>`}
    </section>`;
  }).join("");
  refreshCounts();
}

let countTimer = 0;
function refreshCounts() {
  clearTimeout(countTimer);
  countTimer = setTimeout(async () => {
    const counts = await post("/api/eligibility", { courses: listedCourses().map(({ expected, ...c }) => c) }).catch(() => null);
    if (!counts) return;
    for (const g of ["math", "science", "engineering"]) {
      const el = $(`count-${g}`);
      if (!el) continue;
      const { done, pending, needed, met } = counts[g];
      const wasMet = el.classList.contains("met");
      el.textContent = met ? `${done}/${needed} ✓` : pending ? `${done}/${needed} +${pending}` : `${done}/${needed}`;
      el.title = pending ? `${pending} in progress` : "";
      el.classList.toggle("met", met);
      el.classList.toggle("pending", !met && done + pending >= needed);
      if (met && !wasMet) { el.classList.remove("met"); void el.offsetWidth; el.classList.add("met"); }
    }
  }, 120);
}

function onClassesClick(ev) {
  const t = ev.target.closest("button");
  if (!t) return;
  const row = t.closest(".class-row");
  const c = row && classes.find((x) => x.code === row.dataset.code);
  if (t.dataset.add) addClass(t.dataset.add);
  else if (t.dataset.target) targetTerm = Number(t.dataset.target) === currentTerm() ? 0 : Number(t.dataset.target);
  else if (t.dataset.remove) classes = classes.filter((x) => x.code !== t.dataset.remove);
  else if (t.dataset.grade && c) { c.grade = t.dataset.grade; if (c.grade !== "IP") c.expected = ""; }
  else if (t.dataset.expect && c) c.expected = c.expected === t.dataset.expect ? "" : t.dataset.expect;
  else return;
  dirty = true;
  renderClasses();
}

function listedCourses() {
  return classes.filter((c) => c.grade).map((c) => ({ code: c.code, grade: c.grade, at_tamu: true, hours: c.hours, expected: c.expected }));
}

// Completed semesters give the GPA so far; this semester's grades (final or expected) project the end of it.
async function gpaFromClasses() {
  const n = currentTerm();
  const done = semesterGpa(classes.filter((c) => c.term < n));
  const now = classes.filter((c) => c.term === n);
  const missing = classes.filter((c) => c.term < n && !c.grade);
  if (missing.length) { setStatus("classes-gpa-status", `Enter grades for ${missing.map((c) => c.code).join(", ")} first.`, true); return; }
  const unexpected = now.filter((c) => c.grade === "IP" && !c.expected);
  if (!now.length || unexpected.length) {
    if (done.gpa === null) { setStatus("classes-gpa-status", "Add graded classes or expected grades first.", true); return; }
    $("cum_gpa").value = done.gpa.toFixed(2);
    dirty = true;
    setStatus("classes-gpa-status", `${done.gpa.toFixed(2)} over ${done.hours} h so far.${unexpected.length ? ` Pick expected grades for ${unexpected.map((c) => c.code).join(", ")} to project this semester.` : ""}`);
    return;
  }
  try {
    const r = await post("/api/project-gpa", {
      current_gpa: done.gpa, current_hours: done.hours,
      planned: now.map((c) => ({ code: c.code, expected: c.grade === "IP" ? c.expected : c.grade, hours: c.hours })),
    });
    $("cum_gpa").value = r.cum_gpa.toFixed(2);
    $("term_gpa").value = r.term_gpa.toFixed(2);
    dirty = true;
    setStatus("classes-gpa-status", `Cumulative ${r.cum_gpa.toFixed(2)}, this semester ${r.term_gpa.toFixed(2)}. Saved to your record.`);
  } catch (err) {
    setStatus("classes-gpa-status", err.message, true);
  }
}

/* ── GPA prediction ────────────────────────────────────────────────────── */

async function projectGpa() {
  const ip = $("courses_unknown").checked ? [] : listedCourses().filter((c) => c.grade === "IP");
  const withExpected = ip.filter((c) => c.expected);
  if (withExpected.length && withExpected.length < ip.length) {
    setStatus("project-status", "Give every in-progress class an expected grade, or none.", true);
    return;
  }
  const body = { current_gpa: num("p_current_gpa"), current_hours: num("p_current_hours") ?? 0 };
  if (withExpected.length) body.planned = withExpected.map((c) => ({ code: c.code, expected: c.expected, hours: c.hours }));
  else Object.assign(body, { term_gpa: num("p_term_gpa"), term_hours: num("p_term_hours") });
  try {
    const r = await post("/api/project-gpa", body);
    $("cum_gpa").value = r.cum_gpa.toFixed(2);
    $("term_gpa").value = r.term_gpa.toFixed(2);
    dirty = true;
    setStatus("project-status", `${r.cum_gpa.toFixed(2)} cumulative (${r.term_gpa.toFixed(2)} this semester).`);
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
    `<li><select class="choice" aria-label="Choice ${i + 1}"><option value="">${i < 3 ? "Choose" : "Optional"}</option>${opts}</select></li>`).join("");
  document.querySelectorAll(".choice").forEach((s, i) => { s.value = DEFAULT_CHOICES[i]; prettySelect(s, { search: true }); });
}

const selectedChoices = () => [...document.querySelectorAll(".choice")].map((s) => s.value).filter(Boolean);

/* ── Prediction ────────────────────────────────────────────────────────── */

function problems() {
  for (const id of ["cum_gpa", "term_gpa"]) {
    const v = num(id);
    if (v === null || v < 0 || v > 4) return [1, "Enter your GPA (0–4)."];
  }
  const ungraded = $("courses_unknown").checked ? [] : classes.filter((x) => !x.grade);
  if (ungraded.length) return [2, `Pick a grade for ${ungraded.map((x) => x.code).join(", ")}.`];
  const c = selectedChoices();
  if (c.length < 3) return [3, "Pick at least 3 majors."];
  if (new Set(c).size !== c.length) return [3, "Each major only once."];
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
    full_time: !$("part_time").checked,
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
      <h1>${fixAt === undefined ? "One sec" : "Almost"}</h1>
      <p>${esc(message)}</p>
      ${fixAt !== undefined ? `<button type="button" class="btn" id="fix-btn">Fix it</button>` : ""}
    </div>`;
  $("fix-btn")?.addEventListener("click", () => goTo(fixAt));
}

async function runPredict() {
  const problem = problems();
  if (problem) { waiting(problem[1], problem[0]); return false; }
  waiting("Calculating…");
  try {
    const body = collect();
    lastResult = await post("/api/predict", body);
    lastLevers = null;
    renderResults(lastResult);
    dirty = false;
    loadLevers(body);
    return true;
  } catch (err) {
    waiting(err.message);
    return false;
  }
}

async function loadLevers(body) {
  const el = $("levers");
  if (!el) return;
  try {
    const lv = await post("/api/levers", body);
    if (lastResult === null || $("levers") !== el) return;
    lastLevers = lv;
    renderLevers(el, lv, lastResult);
  } catch (err) {
    el.querySelector(".note").textContent = `Couldn't work out what-ifs: ${err.message}`;
  }
}

function renderLevers(el, lv, r) {
  if (!lv.levers.length) { el.hidden = true; return; }
  const top = r.choices[0].code;
  const rows = lv.levers.map((x, i) => {
    const listed = x.kind === "add_choice";
    const [from, to] = listed ? [lv.baseline.listed, x.listed] : [lv.baseline.first, x.first];
    const gain = Math.round((to - from) * 100);
    return `<li style="--i:${i}">
      <span class="lv-label">${esc(x.label)}</span>
      <span class="lv-bar" aria-hidden="true"><i style="width:${(from * 100).toFixed(1)}%"></i><b style="left:${(from * 100).toFixed(1)}%;width:${Math.max(0, (to - from) * 100).toFixed(1)}%"></b></span>
      <span class="lv-num">${pct(to)} <small>${gain > 0 ? `+${gain}` : gain} pts · ${listed ? "any listed major" : top}</small></span>
    </li>`;
  }).join("");
  el.innerHTML = `<h2>What would raise your odds</h2><ul class="lever-list">${rows}</ul>
    <p class="note">Each line re-runs the model with one change. Now: ${top} ${pct(lv.baseline.first)}, any listed major ${pct(lv.baseline.listed)}.</p>`;
}

function exportPlan() {
  if (!lastResult) return;
  const n = currentTerm();
  openReport({
    result: lastResult, levers: lastLevers, judgment, rubric: meta.rubric || [],
    inputs: collect(), classes: $("courses_unknown").checked ? [] : classes, current: n,
    cycleLabel: meta.cycles[$("cycle").value].label, date: new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
    methodUrl: new URL(SOURCES.method, location.href).href,
  });
}

const volatility = (v) => (v >= 0.75 ? "jumpy cutoff" : v <= 0.6 ? "steady cutoff" : "moving cutoff");

function rings(choices) {
  const size = 200, c = size / 2;
  const arcs = choices.map((ch, i) => {
    const r = 88 - i * 15;
    const lead = LEADS[i % LEADS.length];
    const len = Math.max(0.6, ch.probability * 75);
    return `<circle class="track" cx="${c}" cy="${c}" r="${r}" stroke="${lead}" stroke-width="10" pathLength="100" stroke-dasharray="75 100" stroke-linecap="round" transform="rotate(135 ${c} ${c})"/>
      <circle class="arc" cx="${c}" cy="${c}" r="${r}" stroke="${lead}" stroke-width="10" pathLength="100" stroke-dasharray="0 100" data-len="${len.toFixed(2)}" transform="rotate(135 ${c} ${c})"/>`;
  }).join("");
  return `<svg class="rings" viewBox="0 0 ${size} ${size}" role="img" aria-label="Odds per choice">${arcs}</svg>`;
}

function renderResults(r) {
  const e = r.eligibility;
  const unknown = $("courses_unknown").checked;
  const top = r.choices[0];
  const eligChip = { eligible: ["ok", "Eligible"], pending: ["warn", "Eligible if classes pass"], ineligible: ["bad", "Not eligible"] }[e.status];
  const autoChip = { qualifies: ["ok", "Automatic entry"], pending: ["warn", "Auto entry if classes pass"], no: ["lilac", "Holistic review"] }[r.auto_entry.status];
  const chip = ([tone, text]) => `<span class="chip" data-tone="${tone}"><span class="chip-dot"></span>${esc(text)}</span>`;

  let big, sub;
  if (e.status === "ineligible") { big = "–"; sub = "Fix the eligibility issues below."; }
  else if (r.auto_entry.status !== "no") { big = "AUTO"; sub = `Automatic entry to ${top.code}.`; }
  else {
    big = pct(top.probability);
    sub = r.first_choice_range ? `${pct(r.first_choice_range[0])}–${pct(r.first_choice_range[1])} depending on your application.` : "Includes your scored application.";
  }

  const ordinal = (n) => ["1st", "2nd", "3rd"][n - 1] || `${n}th`;
  const tiles = r.choices.map((c, i) => {
    const gpaNote = Math.abs(c.effective_gpa - collect().cum_gpa) > 0.02 ? ` · GPA ${c.effective_gpa.toFixed(2)}` : "";
    const rate = c.rank === 1 ? `takes ${pct(c.holistic_rate)}` : c.lower_choice_rate < 0.15 ? "rarely takes lower picks" : "takes lower picks";
    return `
    <article class="tile" style="--lead:${LEADS[i % LEADS.length]};--i:${i}">
      <header><span>${ordinal(c.rank)}${c.campus === "College Station" ? "" : ` · ${esc(c.campus)}`}</span><span class="rank">${c.rank}</span></header>
      <div class="code">${esc(c.code)}</div>
      <div class="name">${esc(c.name)}</div>
      <div class="pct" data-count>${pct(c.probability)}</div>
      <div class="meter"><span style="width:${Math.max(1, c.probability * 100).toFixed(1)}%"></span></div>
      <div class="meta">${rate} · ${volatility(c.cutoff_volatility)}${c.low_data ? " · little data" : ""}${gpaNote}</div>
    </article>`;
  }).join("");
  const unresolved = r.unresolved > 0.005 ? `
    <article class="tile unplaced" style="--i:${r.choices.length}">
      <header><span>Unplaced</span></header>
      <div class="pct" data-count>${pct(r.unresolved)}</div>
      <div class="meter"><span style="width:${(r.unresolved * 100).toFixed(1)}%"></span></div>
      <div class="meta">Add a less competitive backup major.</div>
    </article>` : "";
  const legend = r.choices.map((c, i) => `<li style="--lead:${LEADS[i % LEADS.length]};--i:${i}"><i></i>${esc(c.code)} ${pct(c.probability)}</li>`).join("");
  const groups = Object.entries(e.groups).map(([name, g]) => {
    const state = g.met ? "var(--mint)" : g.done.length + g.pending.length >= g.needed || unknown ? "var(--amber)" : "var(--coral)";
    return `<li><span class="mini-dot" style="background:${state}"></span><span><strong>${esc(name[0].toUpperCase() + name.slice(1))}</strong> ${g.done.length}/${g.needed}${g.pending.length ? ` · ${g.pending.length} in progress` : ""}</span></li>`;
  }).join("");

  $("results").innerHTML = `
    <div class="hero">
      <div>
        <p class="kicker">1st choice · ${esc(top.code)} ${esc(top.name)}</p>
        <h1 class="big" data-count>${big}</h1>
        <p class="sub">${esc(sub)}</p>
        <div class="chips">${chip(eligChip)}${chip(autoChip)}</div>
      </div>
      <div>${rings(r.choices)}<ul class="legend">${legend}</ul></div>
    </div>
    <div class="tiles">${tiles}${unresolved}</div>
    <div class="panel levers" id="levers"><h2>What would raise your odds</h2><p class="note">Working it out…</p></div>
    <div class="panel export"><div><h2>Export your plan</h2><p class="note">Your odds, what to change in order, your classes by semester and your resume feedback. Save it as a PDF or Markdown.</p></div><button type="button" class="btn" id="export-btn">Export plan</button></div>
    ${r.warnings.length ? `<div class="panel">${listItems(r.warnings, "warn")}</div>` : ""}
    <div class="cols">
      <div class="panel"><h2>Eligibility</h2><ul class="checklist">${groups}</ul>${listItems(e.issues)}</div>
      <div class="panel"><h2>Automatic entry</h2>${listItems(r.auto_entry.reasons)}</div>
    </div>
    <p class="basis">From ${link(SOURCES.results, "official ETAM results")} and ${link(rulesUrl(), "rules")}, pool ${r.cohort_growth >= 0 ? "+" : ""}${Math.round(r.cohort_growth * 100)}%. ${link(SOURCES.method, "How the math works (PDF)")}. Unofficial; cutoffs change every year.</p>`;

  $("results").querySelectorAll("[data-count]").forEach((el) => countUp(el));
  $("export-btn").onclick = exportPlan;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $("results").querySelectorAll(".rings .arc").forEach((a) => a.setAttribute("stroke-dasharray", `${a.dataset.len} 100`));
  }));
}

/* ── AI judge ──────────────────────────────────────────────────────────── */

function renderJudgment(j) {
  paintJudgment($("judgment"), j, { rubric: meta.rubric || [], ...judgeExtra });
  $("judgment").querySelectorAll("[data-count]").forEach((n) => countUp(n));
}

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
  return () => { clearInterval(timer); stopSpin(); el.hidden = true; returnFocus?.focus?.({ preventScroll: true }); };
}

function addAttachments(files) {
  for (const file of files) {
    if (attachments.length >= MAX_ATTACHMENTS) { setStatus("judge-status", `Max ${MAX_ATTACHMENTS} files.`, true); break; }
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
  if (!attachments.length && !typed) { setStatus("judge-status", "Type something or add a file.", true); return; }
  if (choices.length < 3) { setStatus("judge-status", "Pick 3 majors first.", true); return; }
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
    judgeExtra = { redactions: res.redactions ?? 0, backend: res.backend };
    dirty = true;
    renderJudgment(judgment);
    const chars = Object.values(res.characters_read).reduce((a, b) => a + b, 0);
    setStatus("judge-status", chars < 300 && !res.images_read.length ? "Add more detail for a fairer score." : "Added to your odds.");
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
  skyView = sky($("sky"));
  sleepingCat($("sleeper"));
  document.querySelectorAll(".slide-band canvas").forEach((c) => bands.push(new DotField(c, { energy: 0.1, pitch: 3 })));
  meta = await api("/api/meta");

  const cycle = $("cycle");
  cycle.innerHTML = Object.entries(meta.cycles).map(([key, c]) => `<option value="${key}"${key === meta.default_cycle ? " selected" : ""}>${esc(c.label.replace(/ cycle \(/, " (").replace(/\)$/, ")"))}</option>`).join("");
  const cycleNote = () => {
    const c = meta.cycles[cycle.value];
    $("cohort_growth").value = Math.round(c.cohort_growth * 100);
    $("cohort-note").innerHTML = `Default from freshman class sizes (${link(SOURCES.fresh2024, "2024")}, ${link(SOURCES.fresh2025, "2025")}, ${link(SOURCES.fresh2026, "2026")}). Raise it for a bigger class.`;
    $("rules-link").href = c.rules_url;
  };
  cycle.onchange = () => { cycleNote(); judgment = null; $("judgment").hidden = true; };
  cycleNote();
  ["cycle", "semester", "start_math", "campus"].forEach((id) => prettySelect($(id), { search: false }));

  STARTER.forEach(([c, g, t]) => addClass(c, g, t || currentTerm()));
  renderClasses();
  $("course-entry").addEventListener("click", onClassesClick);
  $("course-entry").addEventListener("change", (ev) => {
    const code = ev.target.dataset?.hours;
    if (!code) return;
    const c = classes.find((x) => x.code === code);
    const h = parseFloat(ev.target.value);
    if (c) { c.hours = h >= 0.5 && h <= 6 ? h : null; renderClasses(); }
  });
  $("semester").addEventListener("change", renderClasses);
  $("gpa-from-classes").onclick = gpaFromClasses;
  const search = courseSearch($("course-search"), {
    getCourses: () => catalog,
    isTaken: (code) => classes.some((c) => c.code === code),
    onPick: ([code]) => { addClass(code); dirty = true; renderClasses(); },
  });
  api("/api/courses").then((res) => {
    catalog = res.courses;
    catalogByCode = new Map(catalog.map((c) => [c[0], c]));
    for (const c of classes) c.title ||= catalogByCode.get(c.code)?.[1] ?? "";
    $("cs-count").textContent = `${catalog.length.toLocaleString()} undergraduate courses, ${res.source.includes("catalog.tamu.edu") ? "TAMU catalog" : "catalog"}`;
    renderClasses();
    search.refresh();
  }).catch(() => { $("cs-count").textContent = "Catalog unavailable; quick adds still work."; });
  $("courses_unknown").onchange = () => { $("course-entry").hidden = $("courses_unknown").checked; };
  $("project-btn").onclick = projectGpa;

  $("starters").innerHTML = STARTERS.map(([label]) => `<button type="button" data-starter="${label}">+ ${label}</button>`).join("");
  $("starters").onclick = (ev) => {
    const b = ev.target.closest("[data-starter]");
    if (!b) return;
    const ta = $("typed");
    const line = STARTERS.find(([l]) => l === b.dataset.starter)[1];
    ta.value = ta.value.replace(/\s*$/, "") + (ta.value.trim() ? "\n" : "") + line;
    ta.focus();
    const start = ta.value.lastIndexOf(":") + 2;
    ta.setSelectionRange(start, ta.value.length);
    renderSpecifics($("specifics"), ta.value);
  };
  $("typed").addEventListener("input", () => renderSpecifics($("specifics"), $("typed").value));
  renderSpecifics($("specifics"), "");
  renderRubric($("rubric"), meta);
  $("rubric").hidden = !(meta.rubric || []).length;

  buildChoices();
  $("choices").addEventListener("change", () => {
    if (judgment) { judgment = null; $("judgment").hidden = true; setStatus("judge-status", "Majors changed; score again."); }
  });

  $("files").onchange = () => { addAttachments([...$("files").files]); $("files").value = ""; };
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
  drop.addEventListener("drop", (ev) => { ev.preventDefault(); drop.classList.remove("dragging"); addAttachments([...(ev.dataTransfer?.files || [])]); });
  $("judge-btn").disabled = !meta.judge_available;
  if (!meta.judge_available) setStatus("judge-status", "AI scoring unavailable on this server.");
  $("judge-btn").onclick = runJudge;

  const deck = $("deck");
  deck.addEventListener("scroll", onScroll, { passive: true });
  deck.addEventListener("scrollend", settled);
  addEventListener("resize", () => { goTo(step, true); onScroll(); });
  deck.addEventListener("input", () => { dirty = true; });
  deck.addEventListener("change", () => { dirty = true; });
  slides().forEach((s, i) => {
    s.addEventListener("click", (ev) => { if (i !== step) { ev.preventDefault(); ev.stopPropagation(); goTo(i); } }, true);
    s.addEventListener("focusin", () => { if (i !== step) goTo(i); });
  });
  // One wheel flick over the gutters moves exactly one slide, smoothly.
  let wheelLock = 0;
  deck.addEventListener("wheel", (ev) => {
    if (ev.target !== deck) return;
    const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
    ev.preventDefault();
    if (Math.abs(delta) < 8 || performance.now() < wheelLock) return;
    wheelLock = performance.now() + 650;
    goTo(step + Math.sign(delta));
  }, { passive: false });
  document.addEventListener("keydown", (ev) => {
    if (ev.target.closest?.("input, textarea, .ps, .ps-pop") || !$("loading").hidden) return;
    if (ev.key === "ArrowRight") { ev.preventDefault(); goTo(step + 1); }
    if (ev.key === "ArrowLeft") { ev.preventDefault(); goTo(step - 1); }
  });
  $("prev-btn").onclick = () => goTo(step - 1);
  $("next-btn").onclick = () => goTo(step === RESULTS ? 0 : step + 1);

  step = 0;
  onScroll();
  renderPager();
  settled();
}

init().catch((err) => setStatus("nav-status", `Failed to load: ${err.message}`, true));
