// Application step: writing aids for the notes box, the published rubric with its sources,
// and the evidence-cited judgment (verified quotes, next level, rewrites).

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ext = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;

export const STARTERS = [
  ["Project", "Project: what you built · your part · tools · a number (e.g. cut weight 18%, 3rd of 40 teams)"],
  ["Leadership", "Leadership: role · group size · what changed because of you (with a number)"],
  ["Job", "Job/internship: title · employer · hours/week · responsibility or result"],
  ["Award", "Award: name · level (school/regional/state/national) · year"],
  ["Skill", "Skill: tool or language · what you made with it"],
  ["Major", "Why [major]: a class, project, club or conversation that shows interest in it"],
];

// Writing aid, not a grade: counts the kinds of specifics reviewers can verify.
const VERBS = /\b(built|designed|led|founded|organized|managed|coded|programmed|wrote|developed|created|launched|mentored|trained|taught|tested|improved|reduced|increased|won|placed|captained|coordinated|machined|wired|modeled|analyzed|researched|published|presented)\b/gi;
const TOOLS = /\b(solidworks|fusion ?360|autocad|onshape|cad|python|java|c\+\+|c#|matlab|arduino|raspberry pi|labview|excel|3d print\w*|cnc|lathe|mill|soldering|pcb|ros|javascript|sql|git)\b/gi;
const NUMBERS = /(\d+[%+x]?|\$\d[\d,]*)/g;
const LEVELS = /\b(state|national|regional|international|district|area|finalist|semifinalist|qualifier|1st|2nd|3rd|first place|gold|silver|bronze)\b/gi;

export function specifics(text) {
  const uniq = (re) => new Set((text.match(re) || []).map((s) => s.toLowerCase())).size;
  const lines = text.split(/\n/).filter((l) => l.trim()).length;
  return [
    { key: "lines", label: "entries", n: lines, goal: 5 },
    { key: "verbs", label: "action verbs", n: uniq(VERBS), goal: 5 },
    { key: "numbers", label: "numbers", n: (text.match(NUMBERS) || []).length, goal: 4 },
    { key: "tools", label: "named tools", n: uniq(TOOLS), goal: 2 },
    { key: "levels", label: "award levels", n: uniq(LEVELS), goal: 1 },
  ];
}

export function renderSpecifics(el, text) {
  const s = specifics(text);
  el.innerHTML = s.map((x) => `<li class="${x.n >= x.goal ? "hit" : ""}" style="--fill:${Math.min(1, x.n / x.goal)}"><b>${x.n}</b> ${x.label}</li>`).join("");
}

export function renderRubric(el, meta) {
  const sources = meta.rubric_sources || {};
  const cite = (ids) => (ids || []).filter((id) => sources[id]).map((id) => ext(sources[id].url, esc(sources[id].label))).join(" · ");
  const levels = ["3", "5", "7", "9"];
  const levelName = { 3: "Bottom quarter", 5: "Typical", 7: "Top 25%", 9: "Top 3%" };
  el.innerHTML = `
    <summary><span>How it's graded, and kept fair</span><small>${(meta.rubric || []).length} weighted criteria · published level descriptions · sources</small></summary>
    <div class="rubric-body">
      <p class="note">Each criterion is scored 0–10 as a percentile among Texas A&amp;M first-year engineering applicants (5 = typical), against the descriptions below. The overall score is the fixed-weight average, not the AI's opinion.</p>
      <div class="rubric-grid">${(meta.rubric || []).map((d) => `
        <article class="crit">
          <header><strong>${esc(d.label)}</strong><span class="weight">${Math.round(d.weight * 100)}%</span></header>
          <p>${esc(d.what)}</p>
          <ol class="anchors">${levels.map((l) => `<li><span class="lvl">${l}</span><span><em>${levelName[l]}</em> ${esc(d.anchors?.[l] ?? "")}</span></li>`).join("")}</ol>
          ${d.sources?.length ? `<p class="cites">Why: ${cite(d.sources)}</p>` : ""}
        </article>`).join("")}
      </div>
      ${(meta.fairness || []).length ? `<h3>Safeguards</h3><ul class="tight fair">${meta.fairness.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}
      ${Object.keys(sources).length ? `<h3>Sources</h3><ol class="srcs">${Object.values(sources).map((s) => `<li>${ext(s.url, esc(s.label))}<span>${esc(s.supports)}</span></li>`).join("")}</ol>` : ""}
    </div>`;
}

const QUOTE_STATE = {
  true: ["ok", "✓", "found in your text"],
  false: ["bad", "✗", "not found in your text"],
  null: ["lilac", "◌", "read from an image"],
};

export function renderJudgment(el, j, { rubric = [], redactions = 0, backend = "" } = {}) {
  const order = rubric.length ? rubric.map((d) => d.key) : Object.keys(j.dimensions);
  const labelOf = (k) => rubric.find((d) => d.key === k)?.label ?? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
  const weightOf = (k) => rubric.find((d) => d.key === k)?.weight;
  const dims = order.filter((k) => j.dimensions[k]).map((k, i) => {
    const d = j.dimensions[k];
    const quotes = (d.evidence || []).map((q) => {
      const [tone, icon, why] = QUOTE_STATE[String(q.verified)] || QUOTE_STATE.null;
      return `<li data-tone="${tone}" title="${why}"><span class="qi" aria-label="${why}">${icon}</span><q>${esc(q.quote)}</q></li>`;
    }).join("");
    return `
      <article class="dim" style="--i:${i}">
        <header><strong>${esc(labelOf(k))}</strong>${weightOf(k) ? `<span class="weight">${Math.round(weightOf(k) * 100)}%</span>` : ""}</header>
        <div class="dim-score"><span class="n">${d.score}</span><span class="of">/10</span><span class="band">${esc(d.band || "")}</span></div>
        <div class="meter"><span style="width:${d.score * 10}%"></span></div>
        ${quotes ? `<ul class="quotes">${quotes}</ul>` : `<p class="note">No evidence found for this.</p>`}
        ${d.capped ? `<p class="capped">Held at 4: no quote for this was found in your text.</p>` : ""}
        ${d.next_step ? `<p class="next"><span>Next level</span>${esc(d.next_step)}</p>` : ""}
      </article>`;
  }).join("");
  const rewrites = (j.rewrites || []).map((r) => `
    <li><div class="before">${esc(r.before)}</div><div class="after">${esc(r.after)}</div>${r.why ? `<small>${esc(r.why)}</small>` : ""}</li>`).join("");
  const list = (title, items, cls = "") => (items?.length ? `<div><h3>${title}</h3><ul class="tight ${cls}">${items.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>` : "");
  el.hidden = false;
  el.innerHTML = `
    <div class="judge-top">
      <span class="score"><span data-count>${j.overall}</span><small> /100 · 50 is typical</small></span>
      <div class="chips">
        ${redactions ? `<span class="chip" data-tone="ok"><span class="chip-dot"></span>Blind review: ${redactions} personal detail${redactions === 1 ? "" : "s"} hidden</span>` : ""}
        <span class="chip" data-tone="${j.confidence === "high" ? "ok" : j.confidence === "low" ? "warn" : "lilac"}"><span class="chip-dot"></span>${esc(j.confidence)} confidence</span>
      </div>
    </div>
    <p>${esc(j.summary)}</p>
    <div class="dims">${dims}</div>
    ${rewrites ? `<h3>Stronger lines</h3><ol class="rewrites">${rewrites}</ol>` : ""}
    <div class="cols fb">${list("Strengths", j.strengths)}${list("Gaps", j.gaps)}${list("Do before the deadline", j.suggestions)}</div>`;
  el.dataset.backend = backend;
}
