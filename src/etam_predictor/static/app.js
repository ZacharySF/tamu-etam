const $ = (id) => document.getElementById(id);
const GRADES = ["A", "B", "C", "D", "F", "IP", "S", "U", "I", "Q", "W"];
const QUICK = ["ENGR 102", "ENGR 216", "CHEM 107", "CHEM 117", "CHEM 119", "CHEM 120", "PHYS 206",
  "PHYS 207", "MATH 151", "MATH 152", "MATH 251", "MATH 304", "CSCE 120", "CSCE 222"];
const STARTER = [["ENGR 102", "A"], ["CHEM 107", "B"], ["CHEM 117", "A"], ["MATH 151", "B"],
  ["ENGR 216", "IP"], ["PHYS 206", "IP"], ["MATH 152", "IP"]];
const DEFAULT_CHOICES = ["MEEN", "AERO", "INEN", "", ""];
const STEPS = ["Cycle", "Record", "Classes", "Majors", "Application", "Results"];
const RESULTS = STEPS.length - 1;

let meta = null;
let judgment = null;
let step = 0;
let reached = 0;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (p) => (p >= 0.995 ? ">99%" : p > 0 && p < 0.01 ? "<1%" : `${Math.round(p * 100)}%`);
const num = (id) => ($(id).value === "" ? null : parseFloat($(id).value));
const listItems = (items, cls = "") => (items.length ? `<ul class="tight ${cls}">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "");

function setStatus(id, text, isError = false) {
  $(id).textContent = text;
  $(id).classList.toggle("error", isError);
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

/* ── Steps ─────────────────────────────────────────────────────────────── */

function renderRail() {
  $("rail").innerHTML = STEPS.map((name, i) => `
    <li><button type="button" data-go="${i}" ${i === step ? 'aria-current="step"' : ""} data-done="${i < reached && i !== step}"
      ${i > reached ? "disabled" : ""}><span class="n">${i + 1}</span>${name}</button></li>`).join("");
  $("rail").querySelectorAll("button[data-go]").forEach((b) => { b.onclick = () => goTo(Number(b.dataset.go)); });
  $("rail").querySelector("[aria-current]")?.scrollIntoView({ inline: "center", block: "nearest" });
}

function validate(from) {
  if (from === 1) {
    for (const id of ["cum_gpa", "term_gpa"]) {
      const v = num(id);
      if (v === null || v < 0 || v > 4) return "Enter GPAs between 0 and 4, or use Predict.";
    }
  }
  if (from === 3) {
    const c = selectedChoices();
    if (c.length < 3) return "Rank at least 3 majors.";
    if (new Set(c).size !== c.length) return "A major can only be listed once.";
  }
  return "";
}

function goTo(target) {
  if (target === step) return;
  if (target > step) {
    for (let s = step; s < target; s++) {
      const problem = validate(s);
      if (problem) { setStatus("nav-status", problem, true); if (s !== step) showStep(s, "next"); return; }
    }
  }
  setStatus("nav-status", "");
  showStep(target, target > step ? "next" : "prev");
}

function showStep(target, dir) {
  step = target;
  reached = Math.max(reached, target);
  document.querySelectorAll(".step").forEach((s) => {
    const on = Number(s.dataset.step) === target;
    s.hidden = !on;
    if (on) { s.removeAttribute("data-enter"); void s.offsetWidth; s.dataset.enter = dir; }
  });
  $("back-btn").disabled = target === 0;
  $("next-btn").textContent = target === RESULTS - 1 ? "See my odds" : target === RESULTS ? "Edit my answers" : "Next";
  renderRail();
  window.scrollTo({ top: 0, behavior: "smooth" });
  document.querySelector(`.step[data-step="${target}"] h1, .step[data-step="${target}"] .hero`)?.focus?.({ preventScroll: true });
}

async function next() {
  if (step === RESULTS) { showStep(0, "prev"); return; }
  if (step === RESULTS - 1) {
    const problem = [1, 3].map(validate).find(Boolean);
    if (problem) { setStatus("nav-status", problem, true); return; }
    if (await runPredict()) showStep(RESULTS, "next");
    return;
  }
  goTo(step + 1);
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
  const syncExpected = () => { expectedEl.disabled = gradeEl.value !== "IP"; if (expectedEl.disabled) expectedEl.value = ""; };
  codeEl.addEventListener("input", fill);
  hoursEl.addEventListener("input", () => { hoursEl.dataset.edited = "1"; });
  gradeEl.addEventListener("change", syncExpected);
  fill();
  syncExpected();
  tr.querySelector(".remove").onclick = () => tr.remove();
  $("course-rows").appendChild(tr);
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
  document.querySelectorAll(".choice").forEach((s, i) => { s.value = DEFAULT_CHOICES[i]; });
}

function selectedChoices() {
  return [...document.querySelectorAll(".choice")].map((s) => s.value).filter(Boolean);
}

/* ── Prediction ────────────────────────────────────────────────────────── */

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

async function runPredict() {
  setStatus("nav-status", "Calculating…");
  try {
    renderResults(await api("/api/predict", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(collect()) }));
    setStatus("nav-status", "");
    return true;
  } catch (err) {
    setStatus("nav-status", err.message, true);
    return false;
  }
}

const volatility = (v) => (v >= 0.8 ? "cutoff jumps a lot year to year" : v <= 0.6 ? "cutoff has been steady" : "cutoff moves moderately");

function renderResults(r) {
  const e = r.eligibility;
  const unknown = $("courses_unknown").checked;
  const top = r.choices[0];
  const eligChip = { eligible: ["ok", "ETAM eligible"], pending: ["warn", unknown ? "Eligible once ETAM courses are done" : "Eligible if in-progress classes pass"], ineligible: ["bad", "Not eligible yet"] }[e.status];
  const autoChip = { qualifies: ["ok", "Automatic entry"], pending: ["warn", "Automatic entry if classes pass"], no: ["maroon", "Holistic review"] }[r.auto_entry.status];
  const chip = ([tone, text]) => `<span class="chip" data-tone="${tone}"><span class="chip-dot"></span>${esc(text)}</span>`;

  let big, sub;
  if (e.status === "ineligible") {
    big = "–";
    sub = "You can't be placed this cycle until the eligibility issues below are fixed.";
  } else if (r.auto_entry.status !== "no") {
    big = "Auto";
    sub = `Published policy places you in ${top.code}, your 1st choice, through automatic entry.`;
  } else {
    big = pct(top.probability);
    sub = r.first_choice_range
      ? `About ${pct(r.first_choice_range[0])}–${pct(r.first_choice_range[1])} depending on how strong your application is. Add it in step 5 to narrow this.`
      : "Includes your AI-judged application.";
  }

  const rows = r.choices.map((c) => `
    <div class="choice-row">
      <div class="rank">${c.rank}</div>
      <div>
        <div class="name">${esc(c.code)} · ${esc(c.name)}${c.campus === "College Station" ? "" : ` (${esc(c.campus)})`}</div>
        <div class="meta">${c.rank === 1 ? `Holistic 1st-choice placement ${pct(c.holistic_rate)}` : c.lower_choice_rate < 0.15 ? `Rarely takes students who rank it lower (${pct(c.lower_choice_rate)})` : `Takes lower-ranked applicants (${pct(c.lower_choice_rate)})`} · ${volatility(c.cutoff_volatility)}${c.low_data ? " · little data" : ""} · GPA used ${c.effective_gpa.toFixed(2)}</div>
        <div class="bar-track"><span style="width:${(c.probability * 100).toFixed(1)}%"></span></div>
      </div>
      <div class="pct">${pct(c.probability)}</div>
    </div>`).join("");
  const unresolved = r.unresolved > 0.005 ? `
    <div class="choice-row">
      <div class="rank">–</div>
      <div><div class="name">Not placed by these estimates</div>
        <div class="meta">Historically every eligible applicant got some offer, usually in a listed major with room. Add a less competitive backup.</div>
        <div class="bar-track"><span style="width:${(r.unresolved * 100).toFixed(1)}%;background:var(--faint)"></span></div></div>
      <div class="pct">${pct(r.unresolved)}</div>
    </div>` : "";

  const groups = Object.entries(e.groups).map(([name, g]) => {
    const state = g.met ? "var(--mint)" : g.done.length + g.pending.length >= g.needed || unknown ? "var(--amber)" : "var(--coral)";
    const detail = [...g.done, ...g.pending.map((p) => `${p} (IP)`)].join(", ");
    return `<li><span class="mini-dot" style="background:${state}"></span><span><strong>${esc(name[0].toUpperCase() + name.slice(1))}</strong> ${g.done.length}/${g.needed} done${g.pending.length ? `, ${g.pending.length} in progress` : ""}${detail ? ` <span class="meta">${esc(detail)}</span>` : ""}</span></li>`;
  }).join("");
  const listed = r.listed_gpa === null
    ? (unknown ? "Classes not chosen yet: using your GPA guess." : "No letter-graded TAMU classes listed.")
    : `GPA from listed classes: ${r.listed_gpa.toFixed(2)} over ${r.listed_hours} h. You entered ${collect().cum_gpa.toFixed(2)}.`;

  $("results").innerHTML = `
    <div class="hero" tabindex="-1">
      <p class="kicker">Chance of your 1st choice · ${esc(top.code)} ${esc(top.name)}</p>
      <h1 id="h-results" class="big">${big}</h1>
      <p class="sub">${esc(sub)}</p>
      <div class="chips">${chip(eligChip)}${chip(autoChip)}${chip(["maroon", `Pool ${r.cohort_growth >= 0 ? "+" : ""}${Math.round(r.cohort_growth * 100)}%`])}${chip(["maroon", r.cycle_label.split(" (")[0]])}</div>
    </div>
    <div class="panel"><h2>Every choice</h2>${rows}${unresolved}</div>
    ${r.warnings.length ? `<div class="panel"><h2>Watch out</h2>${listItems(r.warnings, "warn")}</div>` : ""}
    <div class="cols">
      <div class="panel"><h2>Eligibility</h2><ul class="checklist">${groups}</ul>${listItems(e.issues)}<p class="hint">${esc(listed)}</p></div>
      <div class="panel"><h2>Automatic entry</h2>${listItems(r.auto_entry.reasons)}</div>
    </div>
    <div class="panel"><h2>How this estimate works</h2>${listItems(r.assumptions)}</div>`;
}

/* ── AI judge ──────────────────────────────────────────────────────────── */

function renderJudgment(j, backend) {
  const dims = Object.entries(j.dimensions).map(([k, v]) => `
    <div><strong>${esc(k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()))}</strong> <span class="meta">${v.score}/10</span>
      <div class="bar-track"><span style="width:${v.score * 10}%"></span></div>
      <small>${esc(v.evidence)}</small></div>`).join("");
  const fits = Object.entries(j.major_fit).map(([c, s]) => `<li>${esc(c)}: ${s}/100</li>`).join("");
  const el = $("judgment");
  el.hidden = false;
  el.innerHTML = `
    <div class="judge-top"><span class="score">${j.overall}<small> /100</small></span>
      <span class="chip" data-tone="maroon"><span class="chip-dot"></span>confidence ${esc(j.confidence)} · ${esc(backend)}</span></div>
    <p class="status">50 is a typical TAMU first-year engineering applicant.</p>
    <p>${esc(j.summary)}</p>
    <div class="dims">${dims}</div>
    <div class="cols" style="margin-top:18px">
      <div><h3>Fit per major</h3><ul class="tight">${fits}</ul></div>
      <div><h3>Strengths</h3>${listItems(j.strengths) || "<p class='hint'>None noted.</p>"}</div>
      <div><h3>Gaps</h3>${listItems(j.gaps) || "<p class='hint'>None noted.</p>"}</div>
      <div><h3>Before the deadline</h3>${listItems(j.suggestions) || "<p class='hint'>None noted.</p>"}</div>
    </div>`;
}

// Full-screen wait while the AI judge runs; shows real elapsed time, not invented progress.
function showLoading() {
  const el = $("loading");
  const started = Date.now();
  const returnFocus = document.activeElement;
  el.hidden = false;
  el.querySelector(".loading-card").setAttribute("tabindex", "-1");
  el.querySelector(".loading-card").focus();
  const tick = () => { $("loading-time").textContent = `${Math.floor((Date.now() - started) / 1000)} s`; };
  tick();
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
    el.hidden = true;
    returnFocus?.focus?.();
  };
}

async function runJudge() {
  const files = $("files").files;
  const typed = $("typed").value.trim();
  const choices = selectedChoices();
  if (!files.length && !typed) { setStatus("judge-status", "Type your achievements or choose a file first.", true); return; }
  if (choices.length < 3) { setStatus("judge-status", "Rank at least 3 majors first (step 4); the AI scores fit for each.", true); return; }
  const form = new FormData();
  [...files].forEach((f) => form.append("files", f));
  if (typed) form.append("text", typed);
  form.append("majors", choices.join(","));
  setStatus("judge-status", "");
  $("judge-btn").disabled = true;
  const hide = showLoading();
  try {
    const res = await api("/api/judge", { method: "POST", body: form });
    judgment = res.judgment;
    renderJudgment(judgment, res.backend);
    const chars = Object.values(res.characters_read).reduce((a, b) => a + b, 0);
    setStatus("judge-status", chars < 300 ? "Very little text to judge; add more detail for a fairer score." : "Done. This score is now part of your odds.");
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

  $("quick-add").innerHTML = QUICK.map((c) => `<button type="button" data-code="${c}">${c}</button>`).join("");
  $("quick-add").querySelectorAll("button").forEach((b) => { b.onclick = () => addCourse(b.dataset.code, "A"); });
  STARTER.forEach(([c, g]) => addCourse(c, g));
  $("add-course").onclick = () => addCourse().focus();
  $("courses_unknown").onchange = () => { $("course-entry").hidden = $("courses_unknown").checked; };
  $("project-btn").onclick = projectGpa;

  buildChoices();
  // Changing majors invalidates per-major fit scores.
  $("choices").addEventListener("change", () => {
    if (judgment) { judgment = null; $("judgment").hidden = true; setStatus("judge-status", "Majors changed: run the AI judge again for per-major fit."); }
  });

  $("files").onchange = () => {
    const names = [...$("files").files].map((f) => f.name);
    $("file-list").textContent = names.length ? names.join(", ") : "PDF, DOCX, TXT or MD · up to 4 files";
  };
  $("judge-btn").disabled = !meta.judge_available;
  if (!meta.judge_available) setStatus("judge-status", "AI judge unavailable: the server needs ANTHROPIC_API_KEY, omp, or a logged-in claude CLI.");
  $("judge-btn").onclick = runJudge;

  $("back-btn").onclick = () => goTo(step - 1);
  $("next-btn").onclick = next;
  $("sources").innerHTML = `Unofficial; not affiliated with Texas A&amp;M. Data retrieved ${esc(meta.retrieved)} from ` +
    meta.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a>`).join(" · ") +
    ". Confirm everything with your General Engineering advisor.";
  showStep(0, "next");
}

init().catch((err) => setStatus("nav-status", `Failed to load: ${err.message}`, true));
