import { db } from "./db.js";

/* ======================= helpers ======================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const pad = (n) => String(n).padStart(2, "0");
const toKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return toKey(d); };
const todayKey = () => toKey(new Date());
const dayNumber = (k) => { const [y, m, d] = k.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86400000); };
const fmt = (k, opts) => parseKey(k).toLocaleDateString(undefined, opts);
const shortDate = (k) => fmt(k, { weekday: "short", day: "numeric", month: "short" });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);

const TEXT_FIELDS = ["promptAnswer", "worries", "control", "goal", "goalPlan"];
const TAGS = ["Slept well", "Poor sleep", "Exercise", "Outdoors", "Social", "Alone time", "Family",
  "Studied", "Productive", "Creative", "Stressed", "Anxious", "Sick", "Lots of screen time"];
const MOOD_WORDS = ["", "Very low", "Low", "Okay", "Good", "Great"];
const ENERGY_WORDS = ["", "Drained", "Low", "Steady", "Good", "Buzzing"];

const hasContent = (e) => !!e && (e.mood || e.energy || TEXT_FIELDS.some((f) => (e[f] || "").trim()));

/* ======================= prompts ======================= */
// Small seeded random generator so every device picks the same question for the same day.
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function seededShuffle(list, seed) {
  const a = list.slice(), r = mulberry32(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const ALL_DAILY = DAILY_PROMPTS.flatMap((c) => c.prompts.map((text) => ({ text, category: c.category, source: c.source })));
const ALL_WEEKLY = WEEKLY_PROMPTS.prompts.map((text) => ({ text, category: WEEKLY_PROMPTS.category, source: WEEKLY_PROMPTS.source }));
const DAILY_ORDER = seededShuffle(ALL_DAILY, 20261218);
const WEEKLY_ORDER = seededShuffle(ALL_WEEKLY, 7);

function promptFor(k) {
  const n = dayNumber(k);
  if (parseKey(k).getDay() === 0) return WEEKLY_ORDER[Math.floor(n / 7) % WEEKLY_ORDER.length];
  return DAILY_ORDER[n % DAILY_ORDER.length];
}
window.__daybook = { promptFor, ALL_DAILY, ALL_WEEKLY }; // used by the self-check script

/* ======================= state ======================= */
let current = todayKey();
let view = "today";
let calMonth = (() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; })();
let rangeDays = 30;

/* ======================= startup ======================= */
db.onAuth((user) => {
  $("#screen-loading").hidden = true;
  if (!user) { $("#screen-auth").hidden = false; $("#main").hidden = true; return; }
  $("#screen-auth").hidden = true;
  $("#main").hidden = false;
  current = todayKey();
  renderAll();
});
db.onChange(() => renderAll({ fromSync: true }));
db.onError((err) => {
  let bar = $("#sync-error");
  if (!bar) { bar = document.createElement("div"); bar.id = "sync-error"; bar.className = "card error"; $("main").prepend(bar); }
  bar.textContent = err.code === "permission-denied"
    ? "Sync is blocked by your Firestore security rules. See Troubleshooting in the guide (Settings → Help)."
    : "Sync problem: " + err.message;
});


if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW", e));
}

// If the app stays open past midnight, move "today" forward when it becomes visible again.
let lastSeenToday = todayKey();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && todayKey() !== lastSeenToday) {
    if (current === lastSeenToday) current = todayKey();
    lastSeenToday = todayKey();
    renderAll();
  }
});

/* ======================= navigation ======================= */
$$(".tabbar button").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
function showView(v) {
  view = v;
  $$(".tabbar button").forEach((b) => b.classList.toggle("active", b.dataset.view === v));
  $$(".view").forEach((s) => (s.hidden = s.id !== `view-${v}`));
  window.scrollTo(0, 0);
  renderAll();
}
function openDay(k) { flushSave(); current = k; showView("today"); }

function renderAll(opts = {}) {
  if ($("#main").hidden) return;
  renderStreak();
  if (view === "today") renderToday(opts);
  if (view === "history") renderHistory();
  if (view === "trends") renderTrends();
  if (view === "settings") renderSettings();
}

/* ======================= TODAY ======================= */
$("#prev-day").addEventListener("click", () => { flushSave(); current = addDays(current, -1); renderToday(); });
$("#next-day").addEventListener("click", () => { flushSave(); if (current < todayKey()) { current = addDays(current, 1); renderToday(); } });
$("#go-today").addEventListener("click", () => { flushSave(); current = todayKey(); renderToday(); });
// Calendar button: jump to any past day
const datePick = $("#date-pick");
datePick.addEventListener("click", () => { try { datePick.showPicker(); } catch {} });
datePick.addEventListener("change", () => {
  const v = datePick.value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v > todayKey()) { datePick.value = current; return; }
  flushSave(); current = v; renderToday(); window.scrollTo(0, 0);
});

// build scales + tags once
function buildScale(el, field, words) {
  for (let i = 1; i <= 5; i++) {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "radio"); b.dataset.v = i;
    b.innerHTML = `${i}<small>${words[i]}</small>`;
    b.setAttribute("aria-label", `${i}: ${words[i]}`);
    b.addEventListener("click", () => {
      const e = db.entries[current] || {};
      const v = e[field] === i ? null : i; // tap again to clear
      saveNow({ [field]: v });
      renderToday();
    });
    el.appendChild(b);
  }
}
buildScale($("#mood-scale"), "mood", MOOD_WORDS);
buildScale($("#energy-scale"), "energy", ENERGY_WORDS);
TAGS.forEach((t) => {
  const b = document.createElement("button");
  b.type = "button"; b.className = "tag"; b.textContent = t; b.dataset.tag = t;
  b.addEventListener("click", () => {
    const tags = new Set((db.entries[current] || {}).tags || []);
    tags.has(t) ? tags.delete(t) : tags.add(t);
    saveNow({ tags: [...tags] });
    renderToday();
  });
  $("#tags").appendChild(b);
});

// text fields autosave
let pending = {}, saveTimer = null;
TEXT_FIELDS.forEach((f) => {
  const el = $(`#f-${f}`);
  el.addEventListener("input", () => {
    pending[f] = el.value;
    setStatus("Saving…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 700);
    if (el.tagName === "TEXTAREA") autoGrow(el);
  });
  el.addEventListener("blur", flushSave);
});
function withPrompt(data) {
  const e = db.entries[current] || {};
  if (!e.promptText) {
    const p = promptFor(current);
    return { promptText: p.text, promptCategory: p.category, promptSource: p.source, ...data };
  }
  return data;
}
function flushSave() {
  clearTimeout(saveTimer);
  if (!Object.keys(pending).length) return;
  const data = pending; pending = {};
  db.saveEntry(current, withPrompt(data));
  savedStatus();
}
function saveNow(data) { flushSave(); db.saveEntry(current, withPrompt(data)); savedStatus(); }
window.addEventListener("pagehide", flushSave);

function setStatus(t) { $("#save-status").textContent = t; }
function savedStatus() {
  setStatus(db.mode === "cloud" && !navigator.onLine ? "Saved offline · will sync" : "Saved ✓");
  clearTimeout(savedStatus.t);
  savedStatus.t = setTimeout(() => setStatus(""), 2500);
}
function autoGrow(el) { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight + 2, 600) + "px"; }

$("#swap-prompt").addEventListener("click", () => {
  const cur = (db.entries[current] || {}).promptText || promptFor(current).text;
  let p;
  do { p = ALL_DAILY[Math.floor(Math.random() * ALL_DAILY.length)]; } while (p.text === cur);
  saveNow({ promptText: p.text, promptCategory: p.category, promptSource: p.source });
  renderToday();
});

function renderToday({ fromSync = false } = {}) {
  const today = todayKey();
  const e = db.entries[current] || {};
  const isToday = current === today;
  const diff = dayNumber(today) - dayNumber(current);

  $("#date-label").textContent = isToday ? "Today" : diff === 1 ? "Yesterday" : fmt(current, { weekday: "long" });
  $("#date-label").title = fmt(current, { dateStyle: "full" });
  const sub = fmt(current, { weekday: isToday || diff === 1 ? "long" : undefined, day: "numeric", month: "long", year: diff > 300 ? "numeric" : undefined });
  $("#go-today").hidden = isToday;
  $("#go-today").textContent = isToday ? "" : "Back to today";
  $("#date-sub").textContent = sub;
  $("#date-pick").max = today;
  $("#date-pick").value = current;
  $("#next-day").disabled = isToday;

  // scales & tags
  $$("#mood-scale button").forEach((b) => b.setAttribute("aria-checked", String(Number(b.dataset.v) === e.mood)));
  $$("#energy-scale button").forEach((b) => b.setAttribute("aria-checked", String(Number(b.dataset.v) === e.energy)));
  const tags = new Set(e.tags || []);
  $$("#tags .tag").forEach((b) => b.setAttribute("aria-pressed", String(tags.has(b.dataset.tag))));

  // prompt
  const p = e.promptText ? { text: e.promptText, category: e.promptCategory, source: e.promptSource } : promptFor(current);
  $("#prompt-text").textContent = p.text;
  $("#prompt-source").textContent = [p.category, p.source].filter(Boolean).join(" · ");

  // text fields (never overwrite what you're typing right now)
  TEXT_FIELDS.forEach((f) => {
    const el = $(`#f-${f}`);
    if (document.activeElement === el && fromSync) return;
    if (f in pending) return;
    const v = e[f] || "";
    if (el.value !== v) el.value = v;
    if (el.tagName === "TEXTAREA") autoGrow(el);
  });

  // to-dos
  const tomorrow = addDays(current, 1);
  $("#today-todos-title").textContent = isToday ? "Today's to-dos" : `To-dos for ${shortDate(current)}`;
  $("#tomorrow-todos-title").textContent = isToday ? "To-do list for tomorrow" : `To-do list for ${shortDate(tomorrow)}`;
  $('.todo-add[data-target="today"] input').placeholder = isToday ? "Add a to-do for today…" : `Add a to-do for ${shortDate(current)}…`;
  $('.todo-add[data-target="tomorrow"] input').placeholder = isToday ? "Add a to-do for tomorrow…" : `Add a to-do for ${shortDate(tomorrow)}…`;
  renderTodoList($("#today-todos"), current, isToday ? "Nothing planned for today. Add something, or plan tomorrow below." : "No to-dos for this day.");
  renderTodoList($("#tomorrow-todos"), tomorrow, "Plan tomorrow: what are the most important things to do?");

  const prev = addDays(current, -1);
  const leftover = ((db.todos[prev] || {}).items || []).filter((t) => !t.done && !t.moved);
  const rb = $("#rollover-btn");
  rb.hidden = !leftover.length || current > today;
  rb.textContent = `↪ Bring over ${leftover.length} unfinished to-do${leftover.length === 1 ? "" : "s"} from ${diff === 0 ? "yesterday" : shortDate(prev)}`;
}

function renderTodoList(ul, k, emptyText) {
  const items = (db.todos[k] || {}).items || [];
  ul.dataset.empty = emptyText;
  ul.innerHTML = "";
  items.forEach((t) => {
    const li = document.createElement("li");
    li.className = t.done ? "done" : "";
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = !!t.done; cb.setAttribute("aria-label", t.text);
    cb.disabled = !!t.moved;
    cb.addEventListener("change", () => updateTodos(k, (list) => list.map((x) => (x.id === t.id ? { ...x, done: cb.checked } : x))));
    const span = document.createElement("span");
    span.className = "todo-text"; span.textContent = t.text + (t.moved ? "  (moved to next day)" : "");
    if (t.moved) span.style.color = "var(--ink-3)";
    const del = document.createElement("button");
    del.className = "del"; del.type = "button"; del.textContent = "×"; del.setAttribute("aria-label", `Delete ${t.text}`);
    del.addEventListener("click", () => updateTodos(k, (list) => list.filter((x) => x.id !== t.id)));
    li.append(cb, span, del);
    ul.appendChild(li);
  });
}
function updateTodos(k, fn) {
  const list = fn(((db.todos[k] || {}).items || []).slice());
  db.saveTodos(k, list);
  savedStatus();
  renderToday();
}
$$(".todo-add").forEach((form) => form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const input = $("input", form);
  const text = input.value.trim();
  if (!text) return;
  const k = form.dataset.target === "today" ? current : addDays(current, 1);
  updateTodos(k, (list) => [...list, { id: uid(), text, done: false }]);
  input.value = "";
  input.focus();
}));
$("#rollover-btn").addEventListener("click", () => {
  const prev = addDays(current, -1);
  const prevItems = (db.todos[prev] || {}).items || [];
  const moving = prevItems.filter((t) => !t.done && !t.moved);
  if (!moving.length) return;
  db.saveTodos(prev, prevItems.map((t) => (moving.includes(t) ? { ...t, moved: true } : t)));
  updateTodos(current, (list) => [...list, ...moving.map((t) => ({ id: uid(), text: t.text, done: false }))]);
});

/* ======================= streak ======================= */
function streakInfo() {
  let k = todayKey(), n = 0;
  if (!hasContent(db.entries[k])) k = addDays(k, -1); // today not written yet doesn't break the streak
  while (hasContent(db.entries[k])) { n++; k = addDays(k, -1); }
  return n;
}
function renderStreak() {
  const n = streakInfo();
  $("#streak-chip").textContent = n >= 2 ? `🔥 ${n} days` : "";
}

/* ======================= HISTORY ======================= */
$("#cal-prev").addEventListener("click", () => { calMonth.m--; if (calMonth.m < 0) { calMonth.m = 11; calMonth.y--; } renderHistory(); });
$("#cal-next").addEventListener("click", () => { calMonth.m++; if (calMonth.m > 11) { calMonth.m = 0; calMonth.y++; } renderHistory(); });
$("#search").addEventListener("input", renderSearch);

function renderHistory() {
  const { y, m } = calMonth;
  const first = new Date(y, m, 1);
  $("#cal-title").textContent = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const now = new Date();
  $("#cal-next").disabled = y > now.getFullYear() || (y === now.getFullYear() && m >= now.getMonth());
  const cal = $("#calendar");
  cal.innerHTML = "";
  // Monday-first week
  const dows = [1, 2, 3, 4, 5, 6, 0].map((d) => new Date(2024, 0, d === 0 ? 7 : d).toLocaleDateString(undefined, { weekday: "narrow" }));
  dows.forEach((d) => { const s = document.createElement("div"); s.className = "dow"; s.textContent = d; cal.appendChild(s); });
  const offset = (first.getDay() + 6) % 7;
  for (let i = 0; i < offset; i++) { const s = document.createElement("div"); s.className = "day empty"; cal.appendChild(s); }
  const days = new Date(y, m + 1, 0).getDate();
  const today = todayKey();
  for (let d = 1; d <= days; d++) {
    const k = `${y}-${pad(m + 1)}-${pad(d)}`;
    const e = db.entries[k];
    const b = document.createElement("button");
    b.className = "day";
    b.textContent = d;
    if (k === today) b.classList.add("today");
    if (k > today) { b.classList.add("future"); b.disabled = true; }
    if (hasContent(e)) b.classList.add("has");
    if (e?.mood) b.classList.add("m" + e.mood);
    b.setAttribute("aria-label", `${fmt(k, { dateStyle: "full" })}${e?.mood ? `, mood ${e.mood} ${MOOD_WORDS[e.mood]}` : ""}${hasContent(e) ? ", has entry" : ""}`);
    if (k <= today) b.addEventListener("click", () => openDay(k));
    cal.appendChild(b);
  }

  // recent entries
  const recent = Object.keys(db.entries).filter((k) => hasContent(db.entries[k])).sort().reverse().slice(0, 10);
  $("#recent-list").innerHTML = recent.length
    ? `<h2>Recent entries</h2>` + recent.map((k) => resultHTML(k, snippetOf(db.entries[k]))).join("")
    : `<p class="muted">No entries yet. Your first one will show up here.</p>`;
  bindResults($("#recent-list"));
  renderSearch();
}
function snippetOf(e) {
  const t = TEXT_FIELDS.map((f) => e[f]).filter(Boolean).join(" · ");
  return esc(t.length > 140 ? t.slice(0, 140) + "…" : t || (e.mood ? `Mood ${e.mood} · Energy ${e.energy || "–"}` : ""));
}
function resultHTML(k, html) {
  const e = db.entries[k] || {};
  return `<button class="result" data-k="${k}"><b>${esc(fmt(k, { weekday: "short", day: "numeric", month: "short", year: "numeric" }))}${e.mood ? ` · mood ${e.mood}` : ""}</b><span>${html}</span></button>`;
}
function bindResults(el) { $$(".result", el).forEach((b) => b.addEventListener("click", () => openDay(b.dataset.k))); }
function renderSearch() {
  const q = $("#search").value.trim().toLowerCase();
  const box = $("#search-results");
  $("#calendar-wrap").hidden = !!q;
  if (!q) { box.hidden = true; return; }
  box.hidden = false;
  const hits = [];
  for (const k of Object.keys(db.entries).sort().reverse()) {
    const e = db.entries[k];
    const todos = ((db.todos[k] || {}).items || []).map((t) => t.text);
    const text = [e.promptText, ...TEXT_FIELDS.map((f) => e[f]), ...(e.tags || []), ...todos].filter(Boolean).join(" · ");
    const i = text.toLowerCase().indexOf(q);
    if (i < 0) continue;
    const start = Math.max(0, i - 50);
    const snip = (start ? "…" : "") + esc(text.slice(start, i)) + "<mark>" + esc(text.slice(i, i + q.length)) + "</mark>" + esc(text.slice(i + q.length, i + q.length + 80)) + "…";
    hits.push(resultHTML(k, snip));
    if (hits.length >= 50) break;
  }
  box.innerHTML = hits.length ? `<p class="muted small">${hits.length}${hits.length === 50 ? "+" : ""} result${hits.length === 1 ? "" : "s"}</p>` + hits.join("") : `<p class="muted">No entries contain “${esc(q)}”.</p>`;
  bindResults(box);
}

/* ======================= TRENDS ======================= */
$$("#range-picker button").forEach((b) => b.addEventListener("click", () => {
  rangeDays = Number(b.dataset.days);
  $$("#range-picker button").forEach((x) => x.classList.toggle("active", x === b));
  renderTrends();
}));

function renderTrends() {
  const end = todayKey(), start = addDays(end, -(rangeDays - 1));
  const keys = Object.keys(db.entries).filter((k) => k >= start && k <= end).sort();
  const written = keys.filter((k) => hasContent(db.entries[k]));
  const avg = (f) => { const v = keys.map((k) => db.entries[k][f]).filter(Boolean); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  let done = 0, total = 0;
  for (const [k, t] of Object.entries(db.todos)) {
    if (k < start || k > end) continue;
    (t.items || []).forEach((i) => { if (!i.moved) { total++; if (i.done) done++; } });
  }
  const am = avg("mood"), ae = avg("energy");
  $("#stats").innerHTML = [
    [written.length, `entries in ${rangeDays} days`],
    [am ? am.toFixed(1) : "–", "average mood"],
    [ae ? ae.toFixed(1) : "–", "average energy"],
    [total ? Math.round((done / total) * 100) + "%" : "–", total ? `to-dos done (${done}/${total})` : "to-dos done"],
  ].map(([v, k]) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div></div>`).join("");

  drawChart($("#chart-mood"), "mood", "Mood", MOOD_WORDS, start, end, am);
  drawChart($("#chart-energy"), "energy", "Energy", ENERGY_WORDS, start, end, ae);

  // tag insights
  const byTag = {};
  keys.forEach((k) => { const e = db.entries[k]; if (!e.mood) return; (e.tags || []).forEach((t) => { (byTag[t] ||= []).push(e.mood); }); });
  const rows = Object.entries(byTag).filter(([, v]) => v.length >= 2)
    .map(([t, v]) => [t, v.reduce((a, b) => a + b, 0) / v.length, v.length]).sort((a, b) => b[1] - a[1]);
  $("#tag-insights").innerHTML = rows.length
    ? rows.map(([t, a, n]) => `<div class="tag-row"><span class="name">${esc(t)}</span><span class="bar"><i style="width:${(a / 5) * 100}%"></i></span><span class="val">${a.toFixed(1)} <span class="muted small">(${n}d)</span></span></div>`).join("")
    : `<p class="muted small">Tag a few days (with a mood) in the check-in to see patterns here.</p>`;
}

function drawChart(el, field, label, words, start, end, average) {
  const W = 600, H = 190, L = 28, R = 12, T = 10, B = 26;
  const n0 = dayNumber(start), n1 = dayNumber(end);
  const x = (k) => L + ((dayNumber(k) - n0) / Math.max(1, n1 - n0)) * (W - L - R);
  const y = (v) => T + ((5 - v) / 4) * (H - T - B);
  const pts = Object.keys(db.entries).filter((k) => k >= start && k <= end && db.entries[k][field]).sort()
    .map((k) => ({ k, v: db.entries[k][field] }));

  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label} over the last ${rangeDays} days">`;
  s += `<g class="grid axis">`;
  for (let v = 1; v <= 5; v++) s += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  const ticks = [start, addDays(start, Math.round((n1 - n0) / 2)), end];
  ticks.forEach((k, i) => { s += `<text x="${x(k)}" y="${H - 6}" text-anchor="${["start", "middle", "end"][i]}">${esc(fmt(k, { day: "numeric", month: "short" }))}</text>`; });
  s += `</g>`;
  if (!pts.length) {
    s += `<text class="empty-msg" x="${(W + L) / 2}" y="${H / 2}" text-anchor="middle">No ${label.toLowerCase()} check-ins in this range yet</text></svg>`;
    el.innerHTML = s; return;
  }
  if (average) s += `<line class="avg" x1="${L}" x2="${W - R}" y1="${y(average)}" y2="${y(average)}"/><text class="avg-label" x="${W - R}" y="${y(average) - 5}" text-anchor="end">avg ${average.toFixed(1)}</text>`;
  // line segments only between consecutive days (gaps stay visible)
  let path = "";
  pts.forEach((p, i) => {
    const joined = i > 0 && dayNumber(p.k) - dayNumber(pts[i - 1].k) === 1;
    path += `${joined ? "L" : "M"}${x(p.k).toFixed(1)},${y(p.v).toFixed(1)}`;
  });
  s += `<path class="series" d="${path}"/>`;
  const showAllDots = rangeDays <= 90;
  pts.forEach((p, i) => {
    const isolated = !(i > 0 && dayNumber(p.k) - dayNumber(pts[i - 1].k) === 1) && !(i < pts.length - 1 && dayNumber(pts[i + 1].k) - dayNumber(p.k) === 1);
    if (showAllDots || isolated) s += `<circle class="dot" cx="${x(p.k)}" cy="${y(p.v)}" r="${rangeDays <= 30 ? 4.5 : 3}"/>`;
  });
  s += `<line class="cross" x1="0" x2="0" y1="${T}" y2="${H - B}" visibility="hidden"/>`;
  s += `<rect x="${L}" y="0" width="${W - L - R}" height="${H}" fill="transparent" class="hit"/></svg>`;
  el.innerHTML = s;

  // hover / touch: crosshair + tooltip on the nearest day
  const svg = $("svg", el), cross = $(".cross", el), tip = $("#tooltip");
  const move = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    let best = pts[0];
    for (const p of pts) if (Math.abs(x(p.k) - px) < Math.abs(x(best.k) - px)) best = p;
    cross.setAttribute("x1", x(best.k)); cross.setAttribute("x2", x(best.k)); cross.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.textContent = `${shortDate(best.k)} · ${label} ${best.v} (${words[best.v]})`;
    tip.style.left = r.left + (x(best.k) / W) * r.width + "px";
    tip.style.top = r.top + (y(best.v) / H) * r.height + "px";
  };
  const leave = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); };
  svg.addEventListener("pointermove", move);
  svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointerleave", leave);
}
window.addEventListener("scroll", () => { $("#tooltip").hidden = true; }, { passive: true });

/* ======================= SETTINGS ======================= */
function renderSettings() {
  const st = $("#sync-status");
  if (db.mode === "local") {
    st.innerHTML = `<b>Saved on this device only.</b> Sync isn't set up in this copy of the app.`;
    $("#sign-out").hidden = true;
    $("#leftover-box").hidden = true;
  } else {
    st.innerHTML = `<b>Sync is on.</b> Signed in as ${esc(db.user?.email)}. ${navigator.onLine ? "" : "<br><span class='muted small'>You're offline. Changes will sync when you reconnect.</span>"}`;
    $("#sign-out").hidden = false;
    const left = db.localLeftovers();
    const uploaded = localStorage.getItem("daybook:leftoversUploaded");
    $("#leftover-box").hidden = !left || !!uploaded;
    if (left) $("#leftover-text").textContent = `This device still has ${left.count} item(s) you wrote before sync was set up.`;
  }
  const theme = localStorage.getItem("daybook:theme") || "auto";
  $$("#theme-picker button").forEach((b) => b.classList.toggle("active", b.dataset.theme === theme));
}
$("#sign-out").addEventListener("click", () => { flushSave(); db.signOut(); });
$("#leftover-upload").addEventListener("click", async () => {
  const left = db.localLeftovers();
  if (!left) return;
  const n = await db.importAll(left.data);
  localStorage.setItem("daybook:leftoversUploaded", "1");
  $("#leftover-text").textContent = `Done: copied ${n} item(s) into your synced journal.`;
  $("#leftover-upload").hidden = true;
});
$$("#theme-picker button").forEach((b) => b.addEventListener("click", () => {
  localStorage.setItem("daybook:theme", b.dataset.theme);
  document.documentElement.dataset.theme = b.dataset.theme;
  renderSettings();
}));
$("#export-btn").addEventListener("click", () => {
  flushSave();
  const blob = new Blob([JSON.stringify(db.exportAll(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `daybook-backup-${todayKey()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  localStorage.setItem("daybook:lastBackup", todayKey());
  $("#backup-msg").textContent = `Backup downloaded (${Object.keys(db.entries).length} days). Keep the file somewhere safe.`;
});
$("#import-file").addEventListener("change", async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "Daybook") throw new Error("This doesn't look like a Daybook backup file.");
    const n = await db.importAll(data);
    $("#backup-msg").textContent = `Restored. ${n} day(s) were added or updated. Nothing newer was overwritten.`;
  } catch (err) {
    $("#backup-msg").textContent = "Couldn't restore: " + err.message;
  }
});

/* ======================= SIGN IN ======================= */
const AUTH_ERRORS = {
  "auth/invalid-credential": "That email or password is wrong.",
  "auth/wrong-password": "That password is wrong.",
  "auth/user-not-found": "No login with that email yet. Tap “Create my journal login”.",
  "auth/invalid-email": "That email address doesn't look right.",
  "auth/email-already-in-use": "A login with that email already exists. Tap “Sign in” instead.",
  "auth/weak-password": "Use a password with at least 6 characters.",
  "auth/network-request-failed": "No internet connection. Connect and try again.",
  "auth/too-many-requests": "Too many tries. Wait a few minutes and try again.",
  "auth/unauthorized-domain": "This web address isn't allowed in Firebase yet (Firebase → Authentication → Settings → Authorized domains).",
  "auth/operation-not-allowed": "Email/Password sign-in isn't turned on in Firebase (Authentication → Sign-in method).",
  "auth/configuration-not-found": "Email/Password sign-in isn't turned on in Firebase (Authentication → Sign-in method).",
};
function authError(err) {
  const box = $("#auth-error");
  box.hidden = false;
  box.style.color = "";
  box.textContent = AUTH_ERRORS[err.code] || err.message;
}
$("#auth-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("#auth-error").hidden = true;
  try { await db.signIn($("#auth-email").value.trim(), $("#auth-password").value); } catch (e) { authError(e); }
});
$("#auth-signup").addEventListener("click", async () => {
  $("#auth-error").hidden = true;
  const email = $("#auth-email").value.trim(), pw = $("#auth-password").value;
  if (!email || pw.length < 6) { authError({ message: "Type your email and a password (at least 6 characters) above first." }); return; }
  try { await db.signUp(email, pw); } catch (e) { authError(e); }
});
$("#auth-reset").addEventListener("click", async () => {
  const email = $("#auth-email").value.trim();
  if (!email) { authError({ message: "Type your email above first, then tap “Forgot password?” again." }); return; }
  try {
    await db.resetPassword(email);
    const box = $("#auth-error"); box.hidden = false; box.style.color = "var(--accent)";
    box.textContent = "Password reset email sent. Check your inbox (and spam folder).";
  } catch (e) { authError(e); }
});

/* ======================= go ======================= */
db.init().catch((err) => {
  console.error(err);
  $("#screen-loading").innerHTML = `<p class="error">Daybook couldn't start: ${esc(err.message)}</p>
    <p class="muted small">If you're offline the first time you open the app, connect once and reload.</p>`;
});
