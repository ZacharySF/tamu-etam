// Searchable combobox over the whole TAMU course catalog: type a code ("PHYS 2") or title words
// ("organic chem"); arrow keys + Enter or click to pick. ARIA combobox/listbox pattern.

const MAX_RESULTS = 40;
const squash = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function rankCourses(courses, query) {
  const q = query.trim();
  if (!q) return [];
  const code = squash(q);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const scored = [];
  for (const course of courses) {
    const [c, title] = course;
    const cs = squash(c);
    const t = title.toLowerCase();
    let score = 0;
    if (cs === code) score = 100;
    else if (code.length >= 2 && cs.startsWith(code)) score = 80 - (cs.length - code.length);
    else if (words.every((w) => t.includes(w))) score = words.every((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(t)) ? 40 : 20;
    if (score) scored.push([score, course]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1][0].localeCompare(b[1][0]));
  return scored.slice(0, MAX_RESULTS).map(([, course]) => course);
}

const hoursText = ([, , lo, hi]) => (lo === hi ? `${lo} h` : `${lo}–${hi} h`);

export function courseSearch(root, { getCourses, isTaken, onPick }) {
  const input = root.querySelector("input");
  const list = root.querySelector("[role=listbox]");
  const status = root.querySelector(".cs-status");
  let results = [];
  let active = -1;

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const mark = (text, query) => {
    const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 1);
    let out = esc(text);
    for (const w of words) out = out.replace(new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig"), "<mark>$1</mark>");
    return out;
  };

  function close() {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  }

  function setActive(i) {
    active = i;
    list.querySelectorAll("[role=option]").forEach((o, j) => o.classList.toggle("cs-active", j === i));
    const el = list.children[i];
    if (el) { input.setAttribute("aria-activedescendant", el.id); el.scrollIntoView({ block: "nearest" }); }
  }

  function render() {
    const courses = getCourses();
    if (!courses) { status.textContent = "Loading the catalog…"; return; }
    results = rankCourses(courses, input.value);
    if (!input.value.trim()) { close(); status.textContent = ""; return; }
    list.innerHTML = results.length
      ? results.map((c, i) => `<li role="option" id="cs-opt-${i}" class="cs-opt${isTaken(c[0]) ? " cs-taken" : ""}" aria-selected="false" aria-disabled="${isTaken(c[0])}">
          <span class="cs-code">${esc(c[0])}</span><span class="cs-title">${mark(c[1], input.value)}</span><span class="cs-hours">${isTaken(c[0]) ? "added" : hoursText(c)}</span></li>`).join("")
      : `<li class="cs-empty" role="presentation">No course matches “${esc(input.value.trim())}”.</li>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    status.textContent = results.length ? `${results.length}${results.length === MAX_RESULTS ? "+" : ""} matches` : "";
    setActive(results.findIndex((c) => !isTaken(c[0])));
  }

  function pick(i) {
    const course = results[i];
    if (!course || isTaken(course[0])) return;
    onPick(course);
    input.value = "";
    close();
    status.textContent = `Added ${course[0]}.`;
    input.focus();
  }

  input.addEventListener("input", render);
  input.addEventListener("focus", () => { if (input.value.trim()) render(); });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (list.hidden) { render(); return; }
      const step = ev.key === "ArrowDown" ? 1 : -1;
      let i = active;
      for (let n = 0; n < results.length; n++) {
        i = (i + step + results.length) % results.length;
        if (!isTaken(results[i][0])) break;
      }
      setActive(i);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (active >= 0) pick(active);
    } else if (ev.key === "Escape") {
      if (!list.hidden) { ev.preventDefault(); ev.stopPropagation(); close(); }
    }
  });
  list.addEventListener("mousedown", (ev) => ev.preventDefault()); // keep focus in the input
  list.addEventListener("click", (ev) => {
    const opt = ev.target.closest("[role=option]");
    if (opt) pick([...list.children].indexOf(opt));
  });
  input.addEventListener("blur", () => setTimeout(close, 120));
  return { refresh: () => { if (!list.hidden) render(); } };
}
