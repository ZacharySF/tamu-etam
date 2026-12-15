const $ = (id) => document.getElementById(id);
const GRADES = ["A", "B", "C", "D", "F", "IP", "S", "U", "I", "Q", "W"];
const QUICK = ["ENGR 102", "ENGR 216", "CHEM 107", "CHEM 117", "CHEM 119", "CHEM 120", "PHYS 206",
  "PHYS 207", "MATH 151", "MATH 152", "MATH 251", "MATH 304", "CSCE 120", "CSCE 222"];
const STARTER = [["ENGR 102", "A"], ["CHEM 107", "B"], ["CHEM 117", "A"], ["MATH 151", "B"],
  ["ENGR 216", "IP"], ["PHYS 206", "IP"], ["MATH 152", "IP"]];
const DEFAULT_CHOICES = ["MEEN", "AERO", "INEN", "", ""];

let meta = null;
let judgment = null;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (p) => (p >= 0.995 ? ">99%" : p > 0 && p < 0.01 ? "<1%" : `${Math.round(p * 100)}%`);

function addCourse(code = "", grade = "A", atTamu = true) {
  const tr = document.createElement("tr");
  tr.innerHTML = `
    <td><input type="text" class="c-code" placeholder="MATH 151" value="${esc(code)}" maxlength="9"></td>
    <td><select class="c-grade">${GRADES.map((g) => `<option${g === grade ? " selected" : ""}>${g}</option>`).join("")}</select></td>
    <td><select class="c-expected" title="Expected grade for in-progress classes"><option value="">–</option>${["A", "B", "C", "D", "F"].map((g) => `<option>${g}</option>`).join("")}</select></td>
    <td><input type="number" class="c-hours" min="0.5" max="6" step="0.5" placeholder="3"></td>
    <td><input type="checkbox" class="c-tamu"${atTamu ? " checked" : ""}></td>
    <td><button type="button" class="remove" aria-label="Remove">×</button></td>`;
  const codeEl = tr.querySelector(".c-code");
  const hoursEl = tr.querySelector(".c-hours");
  // Fill catalog hours until the user types their own.
  const fill = () => {
    if (hoursEl.dataset.edited) return;
    const key = codeEl.value.toUpperCase().replace(/^\s*([A-Z]{4})\s*-?\s*(\d{3})\s*$/, "$1 $2");
    hoursEl.value = meta.credit_hours[key] ?? "";
  };
  codeEl.addEventListener("input", fill);
  hoursEl.addEventListener("input", () => { hoursEl.dataset.edited = "1"; });
  fill();
  // Expected grades only apply to in-progress classes.
  const gradeEl = tr.querySelector(".c-grade");
  const expectedEl = tr.querySelector(".c-expected");
  const syncExpected = () => { expectedEl.disabled = gradeEl.value !== "IP"; if (expectedEl.disabled) expectedEl.value = ""; };
  gradeEl.addEventListener("change", syncExpected);
  syncExpected();
  tr.querySelector(".remove").onclick = () => tr.remove();
  $("course-rows").appendChild(tr);
}

async function projectGpa() {
  const status = $("project-status");
  status.classList.remove("error");
  const num = (id) => ($(id).value === "" ? null : parseFloat($(id).value));
  const ip = $("courses_unknown").checked ? [] : [...$("course-rows").children].filter((tr) => tr.querySelector(".c-grade").value === "IP" && tr.querySelector(".c-code").value.trim());
  const withExpected = ip.filter((tr) => tr.querySelector(".c-expected").value);
  const body = { current_gpa: num("p_current_gpa"), current_hours: num("p_current_hours") ?? 0 };
  if (withExpected.length && withExpected.length < ip.length) {
    status.textContent = "Pick an expected grade for every IP class, or clear them all to use the semester guess.";
    status.classList.add("error");
    return;
  }
  if (withExpected.length) {
    body.planned = withExpected.map((tr) => ({
      code: tr.querySelector(".c-code").value.trim(),
      expected: tr.querySelector(".c-expected").value,
      hours: tr.querySelector(".c-hours").value === "" ? null : parseFloat(tr.querySelector(".c-hours").value),
    }));
  } else {
    body.term_gpa = num("p_term_gpa");
    body.term_hours = num("p_term_hours");
  }
  try {
    const r = await api("/api/project-gpa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    $("cum_gpa").value = r.cum_gpa.toFixed(2);
    $("term_gpa").value = r.term_gpa.toFixed(2);
    status.textContent = `Predicted: ${r.term_gpa.toFixed(2)} this semester (${r.term_hours} hours) → ${r.cum_gpa.toFixed(2)} cumulative. Filled in above${withExpected.length ? ", from your expected grades" : ""}.`;
  } catch (err) {
    status.textContent = err.message;
    status.classList.add("error");
  }
}

const volatilityLabel = (v) => (v >= 0.8 ? " · cutoff jumps a lot year to year" : v <= 0.6 ? " · cutoff has been steady" : " · cutoff moves moderately");

function majorLabel(code) {
  const m = meta.majors[code];
  return `${code} · ${m.name}${m.campus === "College Station" ? "" : ` (${m.campus})`}`;
}

function buildChoices() {
  const ol = $("choices");
  DEFAULT_CHOICES.forEach((def, i) => {
    const li = document.createElement("li");
    const opts = Object.keys(meta.majors).map((c) => `<option value="${c}"${c === def ? " selected" : ""}>${esc(majorLabel(c))}</option>`).join("");
    li.innerHTML = `<select class="choice"><option value="">${i < 3 ? "Choose a major (required)" : "Optional"}</option>${opts}</select>`;
    ol.appendChild(li);
  });
}

function selectedChoices() {
  return [...document.querySelectorAll(".choice")].map((s) => s.value).filter(Boolean);
}

function collect() {
  const courses = [...$("course-rows").children]
    .map((tr) => ({
      code: tr.querySelector(".c-code").value.trim(),
      grade: tr.querySelector(".c-grade").value,
      at_tamu: tr.querySelector(".c-tamu").checked,
      hours: tr.querySelector(".c-hours").value === "" ? null : parseFloat(tr.querySelector(".c-hours").value),
    }))
    .filter((c) => c.code);
  return {
    cycle: $("cycle").value,
    cum_gpa: parseFloat($("cum_gpa").value),
    term_gpa: parseFloat($("term_gpa").value),
    semester: parseInt($("semester").value, 10),
    start_math: $("start_math").value,
    campus: $("campus").value,
    full_time: $("full_time").checked,
    national_merit: $("national_merit").checked,
    honor_violation: $("honor_violation").checked,
    incomplete: $("incomplete").checked,
    courses: $("courses_unknown").checked ? [] : courses,
    courses_unknown: $("courses_unknown").checked,
    choices: selectedChoices(),
    judgment: judgment ? { overall: judgment.overall, major_fit: judgment.major_fit } : null,
    cohort_growth: $("cohort_growth").value === "" ? null : parseFloat($("cohort_growth").value) / 100,
  };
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

function renderJudgment(j, backend) {
  const dims = Object.entries(j.dimensions).map(([k, v]) => `
    <div><strong>${esc(k.replace(/_/g, " "))}</strong> ${v.score}/10
      <div class="bar"><span style="width:${v.score * 10}%"></span></div>
      <small>${esc(v.evidence)}</small></div>`).join("");
  const fits = Object.entries(j.major_fit).map(([c, s]) => `<li>${esc(c)}: <strong>${s}</strong>/100</li>`).join("");
  const list = (items) => items.length ? `<ul class="tight">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "<p class='hint'>None noted.</p>";
  const el = $("judgment");
  el.hidden = false;
  el.innerHTML = `
    <div class="judge-top"><span class="score">${j.overall}</span><span>/100 application strength · confidence ${esc(j.confidence)} · via ${esc(backend)}</span></div>
    <p>${esc(j.summary)}</p>
    <div class="dims">${dims}</div>
    <div class="cols">
      <div><h3>Fit per major</h3><ul class="tight">${fits}</ul></div>
      <div><h3>Strengths</h3>${list(j.strengths)}</div>
      <div><h3>Gaps</h3>${list(j.gaps)}</div>
      <div><h3>Before the deadline</h3>${list(j.suggestions)}</div>
    </div>`;
}

function renderResults(r) {
  const el = $("results");
  el.hidden = false;
  const e = r.eligibility;
  const pendingLabel = $("courses_unknown").checked ? "Eligible once you finish the ETAM courses" : "Eligible if in-progress classes pass";
  const eligBadge = { eligible: ["ok", "ETAM eligible"], pending: ["warn", pendingLabel], ineligible: ["bad", "Not eligible yet"] }[e.status];
  const autoBadge = { qualifies: ["ok", "Automatic entry"], pending: ["warn", "Automatic entry if classes pass"], no: ["bad", "Holistic review"] }[r.auto_entry.status];

  let headline;
  const top = r.choices[0];
  if (e.status === "ineligible") headline = "You can't be placed this cycle until the eligibility issues below are fixed.";
  else if (r.auto_entry.status !== "no") headline = `Published policy places you in <strong>${esc(top.code)}</strong>, your 1st choice, through automatic entry.`;
  else {
    const range = r.first_choice_range ? ` (about ${pct(r.first_choice_range[0])}–${pct(r.first_choice_range[1])} depending on how strong your application is; upload a resume to narrow it)` : "";
    headline = `Estimated <strong>${pct(top.probability)}</strong> chance of your 1st choice, ${esc(top.code)}${range}.`;
  }

  const rows = r.choices.map((c) => `
    <div class="row">
      <div class="rank">${c.rank}</div>
      <div>
        <div class="name">${esc(c.code)} · ${esc(c.name)}${c.campus === "College Station" ? "" : ` (${esc(c.campus)})`}</div>
        <div class="meta">${c.rank === 1 ? `Recent holistic 1st-choice placement rate ${pct(c.holistic_rate)}` : c.lower_choice_rate < 0.15 ? `Rarely takes students who rank it below 1st (${pct(c.lower_choice_rate)} of estimated demand)` : `Takes lower-ranked applicants: ${pct(c.lower_choice_rate)} of estimated demand`}${c.low_data ? " · little data" : ""}${volatilityLabel(c.cutoff_volatility)} · major-weighted GPA ${c.effective_gpa.toFixed(2)}</div>
        <div class="bar"><span style="width:${(c.probability * 100).toFixed(1)}%"></span></div>
      </div>
      <div class="pct">${pct(c.probability)}</div>
    </div>`).join("");
  const unresolved = r.unresolved > 0.005 ? `
    <div class="row"><div class="rank">–</div><div><div class="name">Not placed by these estimates</div>
    <div class="meta">Historically every eligible applicant got an offer, usually in a listed major with room left. Add a less competitive major as a backup.</div>
    <div class="bar"><span style="width:${(r.unresolved * 100).toFixed(1)}%;background:#c9b8b8"></span></div></div><div class="pct">${pct(r.unresolved)}</div></div>` : "";

  const groups = Object.entries(e.groups).map(([name, g]) => `
    <li>${g.met ? "✅" : g.done.length + g.pending.length >= g.needed ? "⏳" : "❌"} <strong>${esc(name)}</strong>: ${g.done.length}/${g.needed} done${g.pending.length ? `, ${g.pending.length} in progress` : ""}
    ${g.done.length || g.pending.length ? `<span class="meta">(${esc([...g.done, ...g.pending.map((p) => p + " IP")].join(", "))})</span>` : ""}</li>`).join("");
  const list = (items, cls = "") => items.length ? `<ul class="tight ${cls}">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : "";

  el.innerHTML = `
    <h2>Your prediction · ${esc(r.cycle_label)}</h2>
    <p class="meta">Applicant pool assumed ${r.cohort_growth >= 0 ? "+" : ""}${Math.round(r.cohort_growth * 100)}% vs. the reference cycles, with seats per major fixed.</p>
    <p><span class="badge ${eligBadge[0]}">${eligBadge[1]}</span> <span class="badge ${autoBadge[0]}">${autoBadge[1]}</span></p>
    <p class="headline">${headline}</p>
    ${rows}${unresolved}
    ${r.warnings.length ? `<h3>Watch out</h3>${list(r.warnings, "warnings")}` : ""}
    <div class="cols">
      <div><h3>Eligibility checklist</h3><ul class="checklist">${groups}</ul>${list(e.issues)}
        <p class="meta">${r.listed_gpa === null ? ($("courses_unknown").checked ? "Classes not chosen yet: using your GPA guess." : "No letter-graded TAMU classes listed yet.") : `GPA from your listed classes: <strong>${r.listed_gpa.toFixed(2)}</strong> over ${r.listed_hours} credit hours (blank hours count as 3). You entered ${collect().cum_gpa.toFixed(2)}.`}</p></div>
      <div><h3>Automatic entry</h3>${list(r.auto_entry.reasons)}</div>
    </div>
    <h3>How this estimate works</h3>${list(r.assumptions)}`;
  el.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function runPredict() {
  $("predict-status").textContent = "";
  $("predict-status").classList.remove("error");
  try {
    renderResults(await api("/api/predict", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(collect()) }));
  } catch (err) {
    $("predict-status").textContent = err.message;
    $("predict-status").classList.add("error");
  }
}

async function runJudge() {
  const status = $("judge-status");
  const files = $("files").files;
  const choices = selectedChoices();
  status.classList.remove("error");
  if (!files.length) { status.textContent = "Choose a PDF, DOCX, TXT or MD file first."; return; }
  if (choices.length < 3) { status.textContent = "Rank at least 3 majors first; the AI scores fit for each."; return; }
  const form = new FormData();
  [...files].forEach((f) => form.append("files", f));
  form.append("majors", choices.join(","));
  status.textContent = "Reviewing… this can take up to a minute.";
  $("judge-btn").disabled = true;
  try {
    const res = await api("/api/judge", { method: "POST", body: form });
    judgment = res.judgment;
    renderJudgment(judgment, res.backend);
    const chars = Object.values(res.characters_read).reduce((a, b) => a + b, 0);
    status.textContent = chars < 400 ? "Very little text was readable; scanned PDFs lose content." : "Done. The score is now part of your prediction.";
    runPredict();
  } catch (err) {
    status.textContent = err.message;
    status.classList.add("error");
  } finally {
    $("judge-btn").disabled = !meta.judge_available;
  }
}

async function init() {
  meta = await api("/api/meta");
  const cycle = $("cycle");
  for (const [key, c] of Object.entries(meta.cycles)) {
    cycle.insertAdjacentHTML("beforeend", `<option value="${key}"${key === meta.default_cycle ? " selected" : ""}>${esc(c.label)}</option>`);
  }
  const note = () => {
    const c = meta.cycles[cycle.value];
    $("cycle-note").textContent = `Typical applicants: ${c.classes}`;
    $("cohort_growth").value = Math.round(c.cohort_growth * 100);
    $("cohort-note").textContent = `Default from enrollment data: ${c.cohort_growth_basis} Raise it if you expect a bigger engineering class.`;
  };
  cycle.onchange = () => { note(); judgment = null; $("judgment").hidden = true; };
  note();

  QUICK.forEach((code) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `+ ${code}`;
    b.onclick = () => addCourse(code, "A");
    $("quick-add").appendChild(b);
  });
  STARTER.forEach(([c, g]) => addCourse(c, g));
  $("add-course").onclick = () => addCourse();
  $("project-btn").onclick = projectGpa;
  $("courses_unknown").onchange = () => {
    const unknown = $("courses_unknown").checked;
    $("course-entry").hidden = unknown;
    $("unknown-hint").hidden = !unknown;
  };
  buildChoices();
  // Changing majors invalidates per-major fit scores.
  $("choices").addEventListener("change", () => { if (judgment) { judgment = null; $("judgment").hidden = true; $("judge-status").textContent = "Majors changed: run the AI judge again for per-major fit."; } });

  $("judge-btn").disabled = !meta.judge_available;
  if (!meta.judge_available) $("judge-status").textContent = "AI judge unavailable: the server needs ANTHROPIC_API_KEY or a logged-in claude CLI.";
  $("judge-btn").onclick = runJudge;
  $("predict-btn").onclick = runPredict;

  $("sources").innerHTML = `Unofficial tool; not affiliated with Texas A&amp;M. Data retrieved ${esc(meta.retrieved)} from: ` +
    meta.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a>`).join(" · ") +
    ". Confirm everything with your General Engineering advisor.";
}

init().catch((err) => { $("predict-status").textContent = `Failed to load: ${err.message}`; });
