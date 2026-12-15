// A styled listbox over a native <select>. The select stays in the DOM as the source of truth
// (value, change events, disabled), hidden from view; this draws the button and the popup.
// Keyboard: Arrow keys / Home / End move, Enter or Space picks, Esc closes, typing jumps or filters.

let openOne = null;

export function prettySelect(select, { search = select.options.length > 10 } = {}) {
  if (select._ps) return select._ps;
  const wrap = document.createElement("div");
  wrap.className = "ps";
  select.parentNode.insertBefore(wrap, select);
  wrap.appendChild(select);
  select.classList.add("ps-native");
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");

  const listId = `ps-${Math.random().toString(36).slice(2, 9)}`;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ps-button";
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", listId);
  const label = select.getAttribute("aria-label") || select.closest("label")?.childNodes[0]?.textContent?.trim();
  if (label) button.setAttribute("aria-label", label);
  button.innerHTML = `<span class="ps-value"></span><svg class="ps-chev" viewBox="0 0 12 8" aria-hidden="true"><path d="M1 1.5l5 5 5-5"/></svg>`;
  wrap.appendChild(button);

  const pop = document.createElement("div");
  pop.className = "ps-pop";
  pop.hidden = true;
  pop.innerHTML = `${search ? `<input class="ps-search" type="text" placeholder="Type to filter…" aria-label="Filter options">` : ""}<ul class="ps-list" role="listbox" id="${listId}"></ul>`;
  document.body.appendChild(pop);
  const list = pop.querySelector(".ps-list");
  const filter = pop.querySelector(".ps-search");
  let active = -1;
  let typed = "";
  let typedAt = 0;

  const options = () => [...select.options];
  const parts = (text) => {
    // "CODE · Name (Campus)" -> a pixel code, the name, and a campus chip.
    const m = text.match(/^([A-Z]{2,5}(?:-[A-Z]{2})?) · (.+?)(?: \(([^)]+)\))?$/);
    return m ? { code: m[1], name: m[2], campus: m[3] } : null;
  };

  function render() {
    const q = (filter?.value || "").trim().toLowerCase();
    list.innerHTML = "";
    options().forEach((o, i) => {
      if (q && !o.text.toLowerCase().includes(q)) return;
      const li = document.createElement("li");
      li.role = "option";
      li.id = `${listId}-${i}`;
      li.dataset.i = i;
      li.className = "ps-opt" + (o.value === "" ? " ps-placeholder" : "");
      li.setAttribute("aria-selected", String(o.selected && o.value !== ""));
      li.style.setProperty("--k", Math.min(list.children.length, 14));
      const p = parts(o.text);
      li.innerHTML = p
        ? `<span class="ps-code">${p.code}</span><span class="ps-name">${p.name}</span>${p.campus ? `<span class="ps-campus">${p.campus}</span>` : ""}<span class="ps-tick" aria-hidden="true"></span>`
        : `<span class="ps-name">${o.text.replace(/</g, "&lt;")}</span><span class="ps-tick" aria-hidden="true"></span>`;
      li.addEventListener("pointerdown", (ev) => ev.preventDefault());
      li.addEventListener("click", () => pick(i));
      li.addEventListener("pointermove", () => highlight(i, false));
      list.appendChild(li);
    });
    if (!list.children.length) list.innerHTML = `<li class="ps-empty">Nothing matches.</li>`;
  }

  function refresh() {
    const o = select.options[select.selectedIndex];
    const p = o && parts(o.text);
    button.querySelector(".ps-value").innerHTML = !o || o.value === ""
      ? `<span class="ps-ph">${o ? o.text : "Choose"}</span>`
      : p ? `<span class="ps-code">${p.code}</span> ${p.name}${p.campus ? ` <span class="ps-campus">${p.campus}</span>` : ""}` : o.text.replace(/</g, "&lt;");
    button.disabled = select.disabled;
    wrap.classList.toggle("ps-filled", !!o && o.value !== "");
  }

  function place() {
    const r = button.getBoundingClientRect();
    const width = Math.max(r.width, Math.min(420, innerWidth - 24));
    const below = innerHeight - r.bottom - 12;
    const height = Math.min(360, pop.scrollHeight || 360);
    const up = below < Math.min(height, 220) && r.top > below;
    pop.style.width = `${r.width < 200 ? Math.min(width, 260) : r.width}px`;
    pop.style.left = `${Math.min(r.left, innerWidth - pop.offsetWidth - 12)}px`;
    pop.style.top = up ? "" : `${r.bottom + 6}px`;
    pop.style.bottom = up ? `${innerHeight - r.top + 6}px` : "";
    pop.style.maxHeight = `${Math.max(160, (up ? r.top : below) - 12)}px`;
    pop.dataset.up = String(up);
  }

  function open() {
    if (select.disabled) return;
    if (openOne && openOne !== api) openOne.close();
    openOne = api;
    if (filter) filter.value = "";
    render();
    pop.hidden = false;
    place();
    pop.classList.remove("ps-in");
    void pop.offsetWidth;
    pop.classList.add("ps-in");
    button.setAttribute("aria-expanded", "true");
    wrap.classList.add("ps-open");
    highlight(select.selectedIndex >= 0 ? select.selectedIndex : 0);
    (filter || button).focus({ preventScroll: true });
  }

  function close(refocus = false) {
    if (pop.hidden) return;
    pop.hidden = true;
    button.setAttribute("aria-expanded", "false");
    button.removeAttribute("aria-activedescendant");
    wrap.classList.remove("ps-open");
    if (openOne === api) openOne = null;
    if (refocus) button.focus({ preventScroll: true });
  }

  function highlight(i, scroll = true) {
    list.querySelectorAll(".ps-opt").forEach((li) => li.classList.toggle("ps-active", Number(li.dataset.i) === i));
    const li = list.querySelector(`[data-i="${i}"]`);
    if (!li) return;
    active = i;
    button.setAttribute("aria-activedescendant", li.id);
    if (scroll) li.scrollIntoView({ block: "nearest" });
  }

  function step(delta) {
    const shown = [...list.querySelectorAll(".ps-opt")].map((li) => Number(li.dataset.i));
    if (!shown.length) return;
    const at = shown.indexOf(active);
    highlight(shown[Math.max(0, Math.min(shown.length - 1, (at < 0 ? 0 : at + delta)))]);
  }

  function pick(i) {
    if (select.selectedIndex !== i) {
      select.selectedIndex = i;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    refresh();
    close(true);
    wrap.classList.remove("ps-picked");
    void wrap.offsetWidth;
    wrap.classList.add("ps-picked");
  }

  function keys(ev) {
    const isOpen = !pop.hidden;
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (!isOpen) return open();
      step(ev.key === "ArrowDown" ? 1 : -1);
    } else if (ev.key === "Home" && isOpen) { ev.preventDefault(); step(-999); }
    else if (ev.key === "End" && isOpen) { ev.preventDefault(); step(999); }
    else if (ev.key === "Enter" || (ev.key === " " && ev.target === button)) {
      ev.preventDefault();
      if (!isOpen) return open();
      if (active >= 0) pick(active);
    } else if (ev.key === "Escape" && isOpen) { ev.preventDefault(); close(true); }
    else if (ev.key === "Tab" && isOpen) close();
    else if (!filter && ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey) {
      // Type-ahead: jump to the first option starting with what was typed.
      const now = Date.now();
      typed = now - typedAt > 700 ? ev.key.toLowerCase() : typed + ev.key.toLowerCase();
      typedAt = now;
      const i = options().findIndex((o) => o.text.toLowerCase().startsWith(typed));
      if (i >= 0) { if (!isOpen) open(); highlight(i); }
    }
  }

  button.addEventListener("click", () => (pop.hidden ? open() : close(true)));
  button.addEventListener("keydown", keys);
  filter?.addEventListener("keydown", keys);
  filter?.addEventListener("input", () => { render(); step(0); });
  document.addEventListener("pointerdown", (ev) => { if (!pop.hidden && !pop.contains(ev.target) && !wrap.contains(ev.target)) close(); });
  addEventListener("resize", () => close());
  addEventListener("scroll", (ev) => { if (!pop.hidden && !pop.contains(ev.target)) place(); }, true);
  select.addEventListener("change", refresh);
  // Programmatic `disabled` changes show up as attribute changes.
  new MutationObserver(refresh).observe(select, { attributes: true, attributeFilter: ["disabled"], childList: true });

  const api = { refresh, open, close, button };
  select._ps = api;
  refresh();
  return api;
}
