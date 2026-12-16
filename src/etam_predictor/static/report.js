// "Export plan": a print-ready report (Save as PDF) plus a Markdown download, built from the
// current prediction, the what-if levers, the classes by semester and the resume feedback.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pct = (p) => (p >= 0.995 ? ">99%" : p > 0 && p < 0.01 ? "<1%" : `${Math.round(p * 100)}%`);
const pts = (d) => `${d >= 0 ? "+" : "−"}${Math.abs(Math.round(d * 100))} pts`;
const GRADE_POINTS = { A: 4, B: 3, C: 2, D: 1, F: 0 };

export function semesterGpa(rows) {
  let points = 0, hours = 0;
  for (const c of rows) {
    if (!(c.grade in GRADE_POINTS)) continue;
    const h = c.hours ?? 3;
    points += GRADE_POINTS[c.grade] * h;
    hours += h;
  }
  return hours ? { gpa: points / hours, hours } : { gpa: null, hours: 0 };
}

/** Ordered, concrete actions: must-fix eligibility first, then the biggest odds gains, then application fixes. */
export function actionPlan({ result, levers, judgment, rubric = [] }) {
  const plan = [];
  const top = result.choices[0];
  for (const issue of result.eligibility.issues) {
    if (!/^Assumes|need a C or better/.test(issue)) plan.push({ kind: "must", title: issue, detail: "Required for ETAM eligibility." });
  }
  if (levers) {
    const base = levers.baseline;
    const gains = levers.levers.map((lv) => ({ lv, gain: lv.kind === "add_choice" ? lv.listed - base.listed : lv.first - base.first }))
      .filter((g) => g.gain >= 0.01).sort((a, b) => b.gain - a.gain);
    for (const { lv, gain } of gains) {
      const detail = lv.kind === "add_choice"
        ? `Chance of an offer in a listed major: ${pct(base.listed)} → ${pct(lv.listed)} (${pts(gain)}).`
        : `${top.code} (1st choice): ${pct(base.first)} → ${pct(lv.first)} (${pts(gain)}).`;
      plan.push({ kind: lv.kind === "add_choice" ? "choices" : lv.kind === "application" ? "application" : "gpa", title: lv.label, detail });
    }
  }
  if (judgment) {
    const weight = (k) => rubric.find((d) => d.key === k)?.weight ?? 0.15;
    const label = (k) => rubric.find((d) => d.key === k)?.label ?? k.replace(/_/g, " ");
    Object.entries(judgment.dimensions)
      .filter(([, d]) => d.next_step && d.score < 9)
      .sort(([ka, a], [kb, b]) => weight(kb) * (10 - b.score) - weight(ka) * (10 - a.score))
      .slice(0, 3)
      .forEach(([k, d]) => plan.push({ kind: "application", title: `${label(k)}: ${d.next_step}`, detail: `Now ${d.score}/10 (${d.band || "scored"}), worth ${Math.round(weight(k) * 100)}% of the application score.` }));
  }
  for (const w of result.warnings) if (/needs|plan them|8 h of chemistry/.test(w)) plan.push({ kind: "must", title: w, detail: "Some majors require it." });
  return plan;
}

function bySemester(classes, current) {
  const terms = [];
  for (let t = 1; t <= current; t++) {
    const rows = classes.filter((c) => c.term === t);
    if (rows.length) terms.push({ t, rows, ...semesterGpa(rows) });
  }
  return terms;
}

export function reportMarkdown(s) {
  const { result, levers, judgment, inputs, classes, current, cycleLabel, date, methodUrl } = s;
  const plan = actionPlan(s);
  const L = [];
  L.push(`# ETAM plan · ${date}`, "", `${cycleLabel}. Unofficial estimate from official ETAM outcomes; cutoffs change every year.`, "");
  L.push(`**GPA** ${inputs.cum_gpa.toFixed(2)} cumulative, ${inputs.term_gpa.toFixed(2)} this semester · applying in semester ${inputs.semester} · ${inputs.campus}`, "");
  L.push("## Your odds", "", "| Choice | Major | Chance |", "|---|---|---|");
  result.choices.forEach((c) => L.push(`| ${c.rank} | ${c.code} ${c.name} | ${pct(c.probability)} |`));
  if (result.unresolved > 0.005) L.push(`| – | Not placed in a listed major | ${pct(result.unresolved)} |`);
  L.push("", "## What to do, in order", "");
  if (plan.length) plan.forEach((p, i) => L.push(`${i + 1}. **${p.title}** ${p.detail}`));
  else L.push("Nothing to change: your 1st choice is already as certain as it gets.");
  if (levers?.levers.length) {
    L.push("", "## What-ifs", "", "| Change | 1st choice | Any listed |", "|---|---|---|", `| Now | ${pct(levers.baseline.first)} | ${pct(levers.baseline.listed)} |`);
    levers.levers.forEach((lv) => L.push(`| ${lv.label} | ${pct(lv.first)} | ${pct(lv.listed)} |`));
  }
  const terms = bySemester(classes, current);
  if (terms.length) {
    L.push("", "## Classes", "");
    for (const t of terms) {
      L.push(`**${t.t === current ? `Semester ${t.t} (now)` : `Semester ${t.t}`}**${t.gpa !== null ? ` · ${t.hours} h graded · GPA ${t.gpa.toFixed(2)}` : ""}`);
      t.rows.forEach((c) => L.push(`- ${c.code}${c.title ? ` ${c.title}` : ""}: ${c.grade === "IP" ? `in progress${c.expected ? `, expecting ${c.expected}` : ""}` : c.grade ?? "no grade yet"}`));
      L.push("");
    }
  }
  if (judgment) {
    L.push("## Application feedback", "", `Score ${judgment.overall}/100 (50 is typical). ${judgment.summary}`, "");
    for (const [k, d] of Object.entries(judgment.dimensions)) {
      const label = s.rubric?.find((r) => r.key === k)?.label ?? k;
      L.push(`- **${label}** ${d.score}/10 ${d.band ? `(${d.band})` : ""}${d.next_step ? ` · Next level: ${d.next_step}` : ""}`);
    }
    if (judgment.rewrites?.length) {
      L.push("", "### Stronger lines", "");
      judgment.rewrites.forEach((r) => L.push(`- ~~${r.before}~~`, `  → ${r.after}${r.why ? ` _(${r.why})_` : ""}`));
    }
  }
  L.push("", "## How this was computed", "", `Method: ${methodUrl}`, `Official placement results: https://engineering.tamu.edu/academics/undergraduate/entry-to-a-major/placement.html`);
  return L.join("\n");
}

export function reportHtml(s) {
  const { result, levers, judgment, inputs, classes, current, cycleLabel, date, methodUrl } = s;
  const plan = actionPlan(s);
  const terms = bySemester(classes, current);
  const kindLabel = { must: "Must do", gpa: "Grades", application: "Application", choices: "Choices" };
  const md = reportMarkdown(s);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>ETAM plan · ${esc(date)}</title>
<style>
  @page { size: Letter; margin: 0.6in 0.7in; }
  body { font: 10.5pt/1.5 "Hanken Grotesk", system-ui, sans-serif; color: #2a1f33; margin: 0 auto; max-width: 7.2in; padding: 24px; }
  h1 { font-size: 20pt; color: #8a3f9e; margin: 0 0 2px; } h2 { font-size: 13pt; color: #8a3f9e; margin: 20px 0 6px; break-after: avoid; }
  h3 { font-size: 10.5pt; margin: 12px 0 4px; } .muted { color: #6d5f78; } a { color: #c2477f; }
  table { width: 100%; border-collapse: collapse; margin: 4px 0 8px; break-inside: avoid; } th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid #e6d9ec; }
  th { color: #6d5f78; font-weight: 600; } td.n { text-align: right; font-variant-numeric: tabular-nums; }
  ol.plan { padding-left: 18px; } ol.plan li { margin: 0 0 8px; break-inside: avoid; } .tag { display: inline-block; font: 600 8pt system-ui; letter-spacing: .04em; text-transform: uppercase; padding: 1px 6px; border-radius: 4px; background: #f4e8f8; color: #8a3f9e; margin-right: 6px; }
  .tag.must { background: #fde3e7; color: #b3243f; } .bar { display: inline-block; height: 8px; background: #e9a8cf; border-radius: 3px; vertical-align: middle; }
  .before { text-decoration: line-through; color: #8b7d95; } .after { font-weight: 600; } .toolbar { display: flex; gap: 8px; margin-bottom: 18px; }
  .toolbar button { font: 600 13px system-ui; padding: 8px 14px; border-radius: 8px; border: 1px solid #d9c3e3; background: #fff; color: #8a3f9e; cursor: pointer; } .toolbar button.primary { background: #c2477f; color: #fff; border-color: #c2477f; }
  @media print { .toolbar { display: none; } body { padding: 0; } }
</style></head><body>
<div class="toolbar"><button class="primary" id="print">Save as PDF</button><button id="md">Download Markdown</button></div>
<h1>Your ETAM plan</h1>
<p class="muted">${esc(cycleLabel)} · ${esc(date)} · Unofficial estimate from official ETAM outcomes; cutoffs change every year.</p>
<p><b>GPA</b> ${inputs.cum_gpa.toFixed(2)} cumulative, ${inputs.term_gpa.toFixed(2)} this semester · applying in semester ${inputs.semester} · ${esc(inputs.campus)}</p>
<h2>Your odds</h2>
<table><tr><th>Choice</th><th>Major</th><th class="n">Chance</th><th></th></tr>
${result.choices.map((c) => `<tr><td>${c.rank}</td><td><b>${esc(c.code)}</b> ${esc(c.name)}</td><td class="n">${pct(c.probability)}</td><td><span class="bar" style="width:${Math.max(2, c.probability * 160)}px"></span></td></tr>`).join("")}
${result.unresolved > 0.005 ? `<tr><td>–</td><td>Not placed in a listed major</td><td class="n">${pct(result.unresolved)}</td><td></td></tr>` : ""}</table>
<h2>What to do, in order</h2>
${plan.length ? `<ol class="plan">${plan.map((p) => `<li><span class="tag ${p.kind}">${kindLabel[p.kind]}</span><b>${esc(p.title)}</b><br><span class="muted">${esc(p.detail)}</span></li>`).join("")}</ol>` : `<p>Nothing to change: your 1st choice is already as certain as it gets.</p>`}
${levers?.levers.length ? `<h2>What-ifs</h2><table><tr><th>Change</th><th class="n">1st choice</th><th class="n">Any listed</th></tr>
<tr><td>Now</td><td class="n">${pct(levers.baseline.first)}</td><td class="n">${pct(levers.baseline.listed)}</td></tr>
${levers.levers.map((lv) => `<tr><td>${esc(lv.label)}</td><td class="n">${pct(lv.first)}</td><td class="n">${pct(lv.listed)}</td></tr>`).join("")}</table>` : ""}
${terms.length ? `<h2>Classes</h2>${terms.map((t) => `<h3>${t.t === current ? `Semester ${t.t} (now)` : `Semester ${t.t}`}${t.gpa !== null ? ` <span class="muted">· ${t.hours} h graded · GPA ${t.gpa.toFixed(2)}</span>` : ""}</h3>
<table>${t.rows.map((c) => `<tr><td><b>${esc(c.code)}</b> ${esc(c.title || "")}</td><td class="n">${c.hours ?? ""} h</td><td class="n">${c.grade === "IP" ? `in progress${c.expected ? ` → ${c.expected}` : ""}` : esc(c.grade ?? "–")}</td></tr>`).join("")}</table>`).join("")}` : ""}
${judgment ? `<h2>Application feedback</h2><p><b>${judgment.overall}/100</b> (50 is typical). ${esc(judgment.summary)}</p>
<table><tr><th>Criterion</th><th class="n">Score</th><th>Next level</th></tr>
${Object.entries(judgment.dimensions).map(([k, d]) => `<tr><td>${esc(s.rubric?.find((r) => r.key === k)?.label ?? k)}</td><td class="n">${d.score}/10</td><td>${esc(d.next_step || "")}</td></tr>`).join("")}</table>
${judgment.rewrites?.length ? `<h3>Stronger lines</h3><ol>${judgment.rewrites.map((r) => `<li><div class="before">${esc(r.before)}</div><div class="after">${esc(r.after)}</div>${r.why ? `<div class="muted">${esc(r.why)}</div>` : ""}</li>`).join("")}</ol>` : ""}` : ""}
<h2>How this was computed</h2>
<p><a href="${esc(methodUrl)}">How the math works (PDF)</a> · <a href="https://engineering.tamu.edu/academics/undergraduate/entry-to-a-major/placement.html">Official ETAM placement results</a></p>
<script>
  const md = ${JSON.stringify(md).replace(/</g, "\\u003c")};
  document.getElementById("print").onclick = () => print();
  document.getElementById("md").onclick = () => {
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([md], { type: "text/markdown" })), download: "etam-plan.md" });
    a.click();
  };
</script></body></html>`;
}

export function openReport(s) {
  const url = URL.createObjectURL(new Blob([reportHtml(s)], { type: "text/html" }));
  const win = window.open(url, "_blank");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return win;
}
