import { db } from "./db.js";

/* ======================= helpers ======================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const pad = (n) => String(n).padStart(2, "0");
const toKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return toKey(d); };
// "My day ends at" (Settings): writing at 00:30 still belongs to the evening before.
const dayEnd = () => { const v = localStorage.getItem("daybook:dayEnd"); return v === null ? 3 : Number(v); };
const todayKey = () => toKey(new Date(Date.now() - dayEnd() * 3600000));
const dayNumber = (k) => { const [y, m, d] = k.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86400000); };
const fmt = (k, opts) => parseKey(k).toLocaleDateString(undefined, opts);
const shortDate = (k) => fmt(k, { weekday: "short", day: "numeric", month: "short" });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);

const TEXT_FIELDS = ["promptAnswer", "worries", "control", "goal", "goalPlan", "goodThings", "kindWords"];
const TAGS = ["Slept well", "Poor sleep", "Exercise", "Outdoors", "Social", "Alone time", "Family",
  "Studied", "Productive", "Creative", "Sick", "Late caffeine", "Alcohol", "Meditated", "Therapy", "Medication", "Period", "Lots of screen time"];
const FEELINGS = ["Calm", "Content", "Grateful", "Hopeful", "Proud", "Excited",
  "Sad", "Lonely", "Anxious", "Stressed", "Overwhelmed", "Irritable", "Ashamed", "Numb"];
const MOOD_WORDS = ["", "Very low", "Low", "Okay", "Good", "Great"];
const ENERGY_WORDS = ["", "Drained", "Low", "Steady", "Good", "High"];

const hasContent = (e) => !!e && !!(e.mood || e.energy || e.sleep || e.tags?.length || e.feelings?.length || TEXT_FIELDS.some((f) => (e[f] || "").trim()));
// A day counts for the streak and calendar if you wrote something or finished a to-do.
const isActive = (k) => hasContent(db.entries[k]) || db.todoItems(k).some((t) => t.done);
const daysAgo = (k) => dayNumber(todayKey()) - dayNumber(k);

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
const HEAVY_TEXT = /suffering taught you|struggling as a child|grateful you went through/;
const isHeavy = (p) => p.category === "Expressive writing" || HEAVY_TEXT.test(p.text);
const GENTLE = ALL_DAILY.filter((p) => ["Self-compassion", "Savoring"].includes(p.category));
window.__daybook = { promptFor, ALL_DAILY, ALL_WEEKLY }; // used by the self-check script

/* ======================= state ======================= */
let current = todayKey();
let planDate = null; // a later day picked under "To-do list for tomorrow"
let editDay = null;  // the past day that's open for editing (past entries open read-only)
function setDay(k) {
  flushSave();
  current = k; planDate = null;
  editDay = hasContent(db.entries[k]) ? null : k;
}
const isReading = () => current < todayKey() && editDay !== current && hasContent(db.entries[current]);
const planKey = () => (planDate && planDate > current ? planDate : addDays(current, 1));
let view = "today";
let calMonth = (() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; })();
let rangeDays = 30;

/* ======================= startup ======================= */
let locked = !!localStorage.getItem("daybook:pin");
db.onAuth((user) => {
  $("#screen-loading").hidden = true;
  setDay(todayKey());
  showScreens(user);
  carriedFor = null;
  if (user) maybeCarryOver();
});
function showScreens(user = db.user) {
  $("#screen-auth").hidden = !!user;
  $("#screen-lock").hidden = !(user && locked);
  $("#main").hidden = !user || locked;
  if (user && locked) { $("#toast").hidden = true; $("#tooltip").hidden = true; $("#lock-pin").focus(); }
  if (user && !locked) renderAll();
}
db.onChange(() => renderAll({ fromSync: true }));
db.onSync(() => { if (statusActive) savedStatus(); if (view === "settings" && !$("#main").hidden) renderSettings(); });
db.onError((err) => {
  let bar = $("#sync-error");
  if (!err) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement("div"); bar.id = "sync-error"; bar.className = "card error"; bar.setAttribute("role", "alert"); $("main").prepend(bar); }
  bar.textContent = err.code === "permission-denied"
    ? "Sync is blocked by your Firestore security rules. See Troubleshooting in the guide (Settings → Help)."
    : "Sync problem: " + err.message;
});

if ("serviceWorker" in navigator && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("SW", e));
}

// Save when the app goes to the background; when the day changes, move "today" forward.
let lastSeenToday = todayKey(), hiddenAt = 0;
function checkNewDay() {
  if (todayKey() === lastSeenToday) return;
  flushSave(); // anything still unsaved belongs to the old day
  if (current === lastSeenToday) setDay(todayKey());
  lastSeenToday = todayKey();
  renderAll();
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") { flushSave(); hiddenAt = Date.now(); return; }
  if (hiddenAt && Date.now() - hiddenAt > 60000 && localStorage.getItem("daybook:pin")) lockNow();
  checkNewDay();
  maybeCarryOver();
});
setInterval(() => {
  maybeCarryOver();
  // don't switch days in the middle of a sentence
  if (!/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName || "")) checkNewDay();
}, 30000);

/* At midnight, unfinished to-dos from earlier days move to the new day by themselves
   (when the app is open, otherwise the next time it opens). This follows the real
   clock, not "My day ends at". The copy keeps the task's id, so a phone and a laptop
   doing this at the same time still end up with one task. */
const realToday = () => toKey(new Date());
let carriedFor = null, carrying = false;
function carryOver() {
  const to = realToday();
  let n = 0;
  for (let back = 30; back >= 1; back--) {
    const k = addDays(to, -back);
    db.todoItems(k).filter((t) => !t.done && !t.moved).forEach((t) => {
      if (!db.todoItems(to).some((x) => x.id === t.id)) db.putTodo(to, { id: t.id, text: t.text, o: nextOrder(to), from: t.from || k });
      db.putTodo(k, { id: t.id, moved: true, movedTo: to });
      n++;
    });
  }
  return n;
}
async function maybeCarryOver() {
  const key = `${realToday()}|${todayKey()}`, user = db.user;
  if (!user || carrying || carriedFor === key) return;
  carrying = true;
  let ready = true;
  // get the other device's latest ticks first; without internet, go ahead with what's here
  try { await db.whenServerReady(navigator.onLine ? 10000 : 2500); } catch { ready = false; }
  carrying = false;
  if (db.user !== user) return;
  if (ready) carriedFor = key;
  if (carryOver()) { savedStatus(); renderAll({ fromSync: true }); }
}

/* ======================= navigation ======================= */
$$(".tabbar button").forEach((b) => b.addEventListener("click", () => {
  if (b.dataset.view === "history") { const d = parseKey(todayKey()); calMonth = { y: d.getFullYear(), m: d.getMonth() }; }
  showView(b.dataset.view);
}));
function showView(v) {
  flushSave();
  view = v;
  $$(".tabbar button").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === v);
    b.dataset.view === v ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current");
  });
  $$(".view").forEach((s) => (s.hidden = s.id !== `view-${v}`));
  window.scrollTo(0, 0);
  renderAll();
  $(`#view-${v} h1`).focus({ preventScroll: true });
}
function openDay(k) { setDay(k); showView("today"); }

function renderAll(opts = {}) {
  if ($("#main").hidden) return;
  renderStreak();
  if (view === "today") renderToday(opts);
  if (view === "history") renderHistory();
  if (view === "trends") renderTrends();
  if (view === "settings") renderSettings();
}

/* ======================= TODAY ======================= */
$("#prev-day").addEventListener("click", () => { setDay(addDays(current, -1)); renderToday(); });
$("#next-day").addEventListener("click", () => { if (current < todayKey()) { setDay(addDays(current, 1)); renderToday(); } });
$("#go-today").addEventListener("click", () => { setDay(todayKey()); renderToday(); });
// Calendar button: jump to any past day
const datePick = $("#date-pick");
datePick.addEventListener("click", () => { try { datePick.showPicker(); } catch {} });
datePick.addEventListener("change", () => {
  const v = datePick.value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v > todayKey()) { datePick.value = current; return; }
  setDay(v); renderToday(); window.scrollTo(0, 0);
});

// build scales + tags once
function buildScale(el, field, words) {
  for (let i = 1; i <= 5; i++) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.v = i;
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
function buildChips(box, field, words) {
  words.forEach((t) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "tag"; b.textContent = t; b.dataset.tag = t;
    b.addEventListener("click", () => {
      const set = new Set((db.entries[current] || {})[field] || []);
      set.has(t) ? set.delete(t) : set.add(t);
      saveNow({ [field]: [...set] });
      renderToday();
    });
    box.appendChild(b);
  });
}
buildChips($("#feelings"), "feelings", FEELINGS);
buildChips($("#tags"), "tags", TAGS);

// hours slept
$("#f-sleep").addEventListener("change", (ev) => {
  const v = parseFloat(ev.target.value);
  saveNow({ sleep: v > 0 && v <= 24 ? Math.round(v * 4) / 4 : null });
  ev.target.blur();
  renderToday();
});

// full or quick version of the page
$$("#mode-picker button").forEach((b) => b.addEventListener("click", () => {
  localStorage.setItem("daybook:quick", b.dataset.mode === "quick" ? "1" : "");
  renderToday();
}));

// past entries: read first, edit or delete when you choose to
$("#edit-day").addEventListener("click", () => { editDay = current; renderToday(); $("#f-promptAnswer").focus(); });
$("#delete-day").addEventListener("click", () => {
  flushSave();
  const k = current, old = db.entries[k];
  if (!old) return;
  db.deleteEntry(k);
  editDay = k;
  savedStatus(); renderToday(); renderStreak();
  toast("Entry deleted", () => { db.saveEntry(k, old); if (current === k) editDay = null; savedStatus(); renderToday(); renderStreak(); });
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
    renderExtras();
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

let statusActive = false;
function setStatus(t) { $("#save-status").textContent = t; }
function savedStatus() {
  statusActive = true;
  clearTimeout(savedStatus.t);
  if (db.mode === "cloud" && (db.sync.pending || !navigator.onLine)) { // stays until it really reached the cloud
    setStatus(navigator.onLine ? "Saved here · syncing…" : "Saved here · will sync");
    return;
  }
  setStatus(db.mode === "cloud" ? "Synced ✓" : "Saved ✓");
  savedStatus.t = setTimeout(() => { statusActive = false; setStatus(""); }, 2500);
}
window.addEventListener("online", () => { if (statusActive) savedStatus(); });
function autoGrow(el) { el.style.height = "auto"; el.style.height = Math.min(el.scrollHeight + 2, 600) + "px"; }

function usePrompt(list) {
  const cur = (db.entries[current] || {}).promptText || promptFor(current).text;
  let p;
  do { p = list[Math.floor(Math.random() * list.length)]; } while (p.text === cur);
  saveNow({ promptText: p.text, promptCategory: p.category, promptSource: p.source });
  renderToday();
}
const lateNow = () => { const h = new Date().getHours(); return h >= 21 || h < 5; }; // no heavy questions right before sleep
const lowMood = () => { const m = (db.entries[current] || {}).mood; return m === 1 || m === 2; };
$("#swap-prompt").addEventListener("click", () => usePrompt(lowMood() ? GENTLE : lateNow() ? ALL_DAILY.filter((p) => !isHeavy(p)) : ALL_DAILY));
$("#gentle-btn").addEventListener("click", () => usePrompt(GENTLE));

// Small things that depend on what's written so far
function renderExtras() {
  const e = db.entries[current] || {};
  const p = e.promptText ? { text: e.promptText, category: e.promptCategory } : promptFor(current);
  const heavy = isHeavy(p), reading = isReading();
  const answered = !!$("#f-promptAnswer").value.trim();
  const isToday = current === todayKey();
  $("#swap-prompt").hidden = answered || reading; // an answer always stays with its own question
  $("#heavy-note").hidden = !heavy || reading;
  $("#gentle-btn").hidden = answered || reading || !(lowMood() || heavy) || GENTLE.some((g) => g.text === p.text);
  $("#closing-line").hidden = !isToday || !$("#f-goodThings").value.trim();
  const low = isToday ? [0, 1, 2, 3, 4, 5, 6].filter((n) => { const m = db.entries[addDays(current, -n)]?.mood; return m === 1 || m === 2; }).length : 0;
  $("#support-card").hidden = !isToday || !(lowMood() || low >= 4);
  $("#support-text").textContent = low >= 4
    ? "Your mood has been low on several days this week. That's a lot to carry alone. It may help to talk to someone you trust, a doctor or a counsellor."
    : "Sounds like a rough day. Be gentle with yourself. You don't have to fill in everything tonight.";
}

function renderBanners() {
  const box = $("#banners");
  box.innerHTML = "";
  const n = Object.keys(db.entries).filter((k) => hasContent(db.entries[k])).length;
  const last = localStorage.getItem("daybook:lastBackup"), snooze = localStorage.getItem("daybook:backupSnooze");
  if (n < 7 || (last && daysAgo(last) < 30) || (snooze && daysAgo(snooze) < 7)) return;
  box.innerHTML = `<div class="card banner"><p>${last ? `Your last backup on this device was ${daysAgo(last)} days ago.` : "You haven't made a backup on this device yet."}</p>
    <div class="btn-row"><button class="btn small primary" id="banner-backup">Back up now</button><button class="btn small" id="banner-later">Later</button></div></div>`;
  $("#banner-backup").addEventListener("click", () => { downloadBackup(); renderBanners(); });
  $("#banner-later").addEventListener("click", () => { localStorage.setItem("daybook:backupSnooze", todayKey()); renderBanners(); });
}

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

  // after midnight, before "My day ends at"
  const late = isToday && realToday() !== today;
  $("#late-note").hidden = !late;
  if (late) $("#late-note").textContent = `It's past midnight, but this still counts as ${fmt(today, { weekday: "long" })} until ${dayEnd()} am. Unfinished to-dos have moved to tomorrow's list below.`;

  // past entries are read-only until you choose to edit; quick version hides the writing cards
  const reading = isReading(), quick = isToday && !!localStorage.getItem("daybook:quick");
  $("#mode-picker").hidden = !isToday;
  $$("#mode-picker button").forEach((b) => { const on = (b.dataset.mode === "quick") === quick; b.classList.toggle("active", on); b.setAttribute("aria-pressed", String(on)); });
  $("#view-today").classList.toggle("quick", quick);
  $("#view-today").classList.toggle("reading", reading);
  $("#feelings-label").hidden = reading && !(e.feelings || []).length;
  $("#tags-label").hidden = reading && !(e.tags || []).length;
  $("#past-bar").hidden = isToday || !hasContent(e);
  $("#past-text").textContent = reading ? "You're reading an older entry." : "You're editing an older entry. It saves as you type.";
  $("#edit-day").hidden = !reading;
  $$("#mood-scale button, #energy-scale button, #feelings .tag, #tags .tag, #f-sleep").forEach((b) => { b.disabled = reading; });
  if (document.activeElement !== $("#f-sleep")) $("#f-sleep").value = e.sleep ?? "";

  // scales & tags
  $$("#mood-scale button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.v) === e.mood)));
  $$("#energy-scale button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.v) === e.energy)));
  const tags = new Set(e.tags || []);
  $$("#tags .tag").forEach((b) => b.setAttribute("aria-pressed", String(tags.has(b.dataset.tag))));
  const feelings = new Set(e.feelings || []);
  $$("#feelings .tag").forEach((b) => b.setAttribute("aria-pressed", String(feelings.has(b.dataset.tag))));

  // prompt
  const p = e.promptText ? { text: e.promptText, category: e.promptCategory, source: e.promptSource } : promptFor(current);
  $("#prompt-text").textContent = p.text;
  $("#prompt-source").textContent = [p.category, p.source && `inspired by ${p.source}`].filter(Boolean).join(" · ");
  renderBanners();

  // text fields (never overwrite what you're typing right now)
  TEXT_FIELDS.forEach((f) => {
    const el = $(`#f-${f}`);
    el.readOnly = reading;
    if (document.activeElement === el && fromSync) return;
    if (f in pending) return;
    const v = e[f] || "";
    if (el.value !== v) el.value = v;
    if (el.tagName === "TEXTAREA") autoGrow(el);
  });
  renderExtras();

  // to-dos
  const plan = planKey(), isNext = plan === addDays(current, 1);
  $("#today-todos-title").textContent = isToday ? "Today's to-dos" : `To-dos for ${shortDate(current)}`;
  $("#tomorrow-todos-title").textContent = isToday && isNext ? "To-do list for tomorrow" : `To-do list for ${shortDate(plan)}`;
  $('.todo-add[data-target="today"] input').placeholder = isToday ? "Add a to-do for today…" : `Add a to-do for ${shortDate(current)}…`;
  $('.todo-add[data-target="tomorrow"] input').placeholder = isToday && isNext ? "Add a to-do for tomorrow…" : `Add a to-do for ${shortDate(plan)}…`;
  renderTodoList($("#today-todos"), current, isToday ? "Nothing planned for today. Add something, or plan tomorrow below." : "No to-dos for this day.");
  renderTodoList($("#tomorrow-todos"), plan, isNext ? "Plan tomorrow: what are the most important things to do?" : "Nothing planned for this day yet.");

  // planning further ahead
  $("#plan-row").hidden = !isToday;
  $("#plan-date").min = addDays(current, 1);
  if (document.activeElement !== $("#plan-date")) $("#plan-date").value = plan;
  const ahead = isToday ? db.todoDates().filter((k) => k > current && k !== plan && db.todoItems(k).some((t) => !t.done && !t.moved)).sort().slice(0, 8) : [];
  $("#upcoming").hidden = !ahead.length;
  $("#upcoming").innerHTML = ahead.length ? `<span class="muted small">Also planned:</span>` + ahead.map((k) => `<button type="button" class="tag" data-k="${k}">${esc(k === addDays(current, 1) ? "Tomorrow" : shortDate(k))} (${db.todoItems(k).filter((t) => !t.done && !t.moved).length})</button>`).join("") : "";
  $$("#upcoming button").forEach((b) => b.addEventListener("click", () => { planDate = b.dataset.k; renderToday(); }));
}

$("#plan-date").addEventListener("change", (ev) => {
  planDate = ev.target.value > current ? ev.target.value : null;
  ev.target.blur();
  renderToday();
});

function renderTodoList(ul, k, emptyText) {
  if ($(".todo-edit", ul)) return; // don't pull the text away while it's being edited
  const focusKey = ul.contains(document.activeElement) ? document.activeElement.dataset.fid : null;
  ul.dataset.empty = emptyText;
  ul.innerHTML = "";
  db.todoItems(k).forEach((t, i) => {
    const li = document.createElement("li");
    li.className = t.done ? "done" : "";
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = !!t.done; cb.setAttribute("aria-label", t.text); cb.dataset.fid = "c" + t.id;
    cb.disabled = !!t.moved;
    cb.addEventListener("change", () => changeTodo(() => db.putTodo(k, { id: t.id, done: cb.checked })));
    const text = document.createElement("button");
    text.type = "button"; text.className = "todo-text"; text.dataset.fid = "t" + t.id;
    text.textContent = t.text;
    const note = t.moved ? `moved to ${t.movedTo ? shortDate(t.movedTo) : "next day"}` : t.from && !t.done ? `from ${shortDate(t.from)}` : "";
    if (note) { const s = document.createElement("small"); s.textContent = `↪ ${note}`; text.append(s); }
    if (t.moved) { text.classList.add("moved"); text.disabled = true; } else { text.title = "Tap to edit"; text.setAttribute("aria-label", `Edit: ${t.text}${note ? `, ${note}` : ""}`); }
    text.addEventListener("click", () => editTodo(k, t, text));
    const del = document.createElement("button");
    del.className = "del"; del.type = "button"; del.textContent = "×"; del.setAttribute("aria-label", `Delete ${t.text}`);
    del.addEventListener("click", () => removeTodo(k, t));
    li.append(cb, text);
    if (i > 0) {
      const up = document.createElement("button");
      up.className = "del up"; up.type = "button"; up.textContent = "↑"; up.dataset.fid = "u" + t.id; up.setAttribute("aria-label", `Move ${t.text} up`);
      up.addEventListener("click", () => moveUp(k, i));
      li.append(up);
    }
    li.append(del);
    ul.appendChild(li);
  });
  if (focusKey) $(`[data-fid="${focusKey}"]`, ul)?.focus({ preventScroll: true });
}
function moveUp(k, i) {
  const items = db.todoItems(k);
  [items[i - 1], items[i]] = [items[i], items[i - 1]];
  changeTodo(() => items.forEach((t, n) => { if (t.o !== n) db.putTodo(k, { id: t.id, o: n }); }));
}
function changeTodo(fn) { fn(); savedStatus(); renderToday(); renderStreak(); }
function editTodo(k, t, el) {
  const input = document.createElement("input");
  input.type = "text"; input.className = "todo-edit"; input.value = t.text; input.maxLength = 200; input.setAttribute("aria-label", "Edit to-do");
  let finished = false;
  const finish = (save) => {
    if (finished) return;
    finished = true;
    const text = input.value.trim();
    input.remove();
    const now = db.todoItems(k).find((x) => x.id === t.id) || t; // keep a tick made meanwhile on another device
    changeTodo(() => { if (save && text && text !== now.text) db.putTodo(k, { id: t.id, text }); });
  };
  input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") finish(true); if (ev.key === "Escape") finish(false); });
  input.addEventListener("blur", () => finish(true));
  el.replaceWith(input);
  input.focus();
}
function removeTodo(k, t) {
  changeTodo(() => db.deleteTodo(k, t.id));
  toast("To-do deleted", () => changeTodo(() => db.putTodo(k, t)));
}
function toast(text, undo) {
  $("#toast-text").textContent = text;
  $("#toast").hidden = false;
  $("#toast-undo").onclick = () => { $("#toast").hidden = true; undo(); };
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { $("#toast").hidden = true; }, 7000);
}
const nextOrder = (k) => db.todoItems(k).reduce((m, t) => Math.max(m, (t.o ?? 0) + 1), 0);
$$(".todo-add").forEach((form) => form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const input = $("input", form);
  const text = input.value.trim();
  if (!text) return;
  const k = form.dataset.target === "today" ? current : planKey();
  changeTodo(() => db.putTodo(k, { id: uid(), text, done: false, o: nextOrder(k) }));
  input.value = "";
  input.focus();
}));
/* ======================= streak ======================= */
function streakInfo() {
  let k = todayKey(), n = 0;
  if (!isActive(k)) k = addDays(k, -1); // today not written yet doesn't break the streak
  while (isActive(k)) { n++; k = addDays(k, -1); }
  return n;
}
function renderStreak() {
  const n = streakInfo();
  const month = todayKey().slice(0, 7), m = Object.keys(db.entries).filter((k) => k.startsWith(month) && hasContent(db.entries[k])).length;
  $("#streak-chip").textContent = n >= 2 ? `🔥 ${n} days` : m ? `${m} this month` : ""; // a missed day never shows as a zero
  $("#streak-chip").title = n >= 2 ? "Days in a row" : "Entries this month";
}

/* ======================= HISTORY ======================= */
$("#cal-prev").addEventListener("click", () => { calMonth.m--; if (calMonth.m < 0) { calMonth.m = 11; calMonth.y--; } renderHistory(); });
$("#cal-next").addEventListener("click", () => { calMonth.m++; if (calMonth.m > 11) { calMonth.m = 0; calMonth.y++; } renderHistory(); });
$("#search").addEventListener("input", renderSearch);

function renderHistory() {
  const { y, m } = calMonth;
  const first = new Date(y, m, 1);
  $("#cal-title").textContent = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  $("#cal-next").disabled = `${y}-${pad(m + 1)}` >= todayKey().slice(0, 7);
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
    if (isActive(k)) b.classList.add("has");
    if (e?.mood) b.classList.add("m" + e.mood);
    b.setAttribute("aria-label", `${fmt(k, { dateStyle: "full" })}${e?.mood ? `, mood ${e.mood} ${MOOD_WORDS[e.mood]}` : ""}${hasContent(e) ? ", has entry" : isActive(k) ? ", has finished to-dos" : ""}`);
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
  const rest = [e.mood && `Mood ${e.mood}`, e.energy && `Energy ${e.energy}`, e.sleep && `Slept ${e.sleep} h`, ...(e.feelings || []), ...(e.tags || [])].filter(Boolean).join(" · ");
  return esc(t.length > 140 ? t.slice(0, 140) + "…" : t || rest);
}
function resultHTML(k, html) {
  const e = db.entries[k] || {};
  return `<button class="result" data-k="${k}"><b>${esc(fmt(k, { weekday: "short", day: "numeric", month: "short", year: "numeric" }))}${e.mood ? ` · mood ${e.mood}` : ""}</b><span>${html}</span></button>`;
}
function bindResults(el) {
  $$(".result", el).forEach((b) => b.addEventListener("click", () => {
    // a match in a future to-do list opens today, showing that day's list
    const k = b.dataset.k, future = k > todayKey();
    setDay(future ? todayKey() : k);
    if (future) planDate = k;
    showView("today");
  }));
}
function renderSearch() {
  const q = $("#search").value.trim().toLowerCase();
  const box = $("#search-results");
  $("#calendar-wrap").hidden = !!q;
  if (!q) { box.hidden = true; return; }
  box.hidden = false;
  const hits = [];
  for (const k of [...new Set([...Object.keys(db.entries), ...db.todoDates()])].sort().reverse()) {
    const e = db.entries[k] || {};
    const todos = db.todoItems(k).map((t) => t.text);
    const text = [...TEXT_FIELDS.map((f) => e[f]), ...(e.feelings || []), ...(e.tags || []), ...todos].filter(Boolean).join(" · ");
    const i = text.toLowerCase().indexOf(q);
    if (i < 0) continue;
    const start = Math.max(0, i - 50);
    const snip = (start ? "…" : "") + esc(text.slice(start, i)) + "<mark>" + esc(text.slice(i, i + q.length)) + "</mark>" + esc(text.slice(i + q.length, i + q.length + 80)) + (text.length > i + q.length + 80 ? "…" : "");
    hits.push(resultHTML(k, snip));
    if (hits.length >= 50) break;
  }
  box.innerHTML = hits.length ? `<p class="muted small">${hits.length}${hits.length === 50 ? "+" : ""} result${hits.length === 1 ? "" : "s"}</p>` + hits.join("") : `<p class="muted">No entries contain “${esc(q)}”.</p>`;
  bindResults(box);
}

/* ======================= TRENDS ======================= */
$$("#range-picker button").forEach((b) => b.addEventListener("click", () => {
  rangeDays = Number(b.dataset.days);
  $$("#range-picker button").forEach((x) => { x.classList.toggle("active", x === b); x.setAttribute("aria-pressed", String(x === b)); });
  renderTrends();
}));

function renderTrends() {
  const end = todayKey(), start = addDays(end, -(rangeDays - 1));
  const keys = Object.keys(db.entries).filter((k) => k >= start && k <= end).sort();
  const written = keys.filter((k) => hasContent(db.entries[k]));
  const avg = (f) => { const v = keys.map((k) => db.entries[k][f]).filter(Boolean); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  let done = 0, total = 0;
  for (const k of db.todoDates()) {
    if (k < start || k > end) continue;
    db.todoItems(k).forEach((i) => { if (!i.moved) { total++; if (i.done) done++; } });
  }
  const am = avg("mood"), ae = avg("energy"), as = avg("sleep");
  $("#stats").innerHTML = [
    [written.length, `entries in ${rangeDays} days`],
    [am ? am.toFixed(1) : "–", "average mood"],
    [ae ? ae.toFixed(1) : "–", "average energy"],
    [total ? Math.round((done / total) * 100) + "%" : "–", total ? `to-dos done (${done}/${total})` : "to-dos done"],
    ...(as ? [[as.toFixed(1) + " h", "average sleep"]] : []),
  ].map(([v, k]) => `<div class="stat"><div class="v">${v}</div><div class="k">${k}</div></div>`).join("");

  drawChart($("#chart-mood"), "mood", "Mood", MOOD_WORDS, start, end, am);
  drawChart($("#chart-energy"), "energy", "Energy", ENERGY_WORDS, start, end, ae);

  // tag insights
  const byTag = {};
  keys.forEach((k) => { const e = db.entries[k]; if (!e.mood) return; new Set([...(e.tags || []), ...(e.feelings || [])]).forEach((t) => { (byTag[t] ||= []).push(e.mood); }); });
  const rows = Object.entries(byTag).filter(([, v]) => v.length >= 3)
    .map(([t, v]) => [t, v.reduce((a, b) => a + b, 0) / v.length, v.length]).sort((a, b) => b[1] - a[1]);
  $("#tag-insights").innerHTML = rows.length
    ? rows.map(([t, a, n]) => `<div class="tag-row"><span class="name">${esc(t)}</span><span class="bar"><i style="width:${(a / 5) * 100}%"></i></span><span class="val">${a.toFixed(1)} <span class="muted small">(${n}d)</span></span></div>`).join("")
    : `<p class="muted small">Once a tag or feeling has at least 3 days with a mood, it shows up here.</p>`;
}

function drawChart(el, field, label, words, start, end, average) {
  const W = Math.max(280, el.clientWidth || 600), H = 190, L = 28, R = 12, T = 10, B = 26;
  const n0 = dayNumber(start), n1 = dayNumber(end);
  const x = (k) => L + ((dayNumber(k) - n0) / Math.max(1, n1 - n0)) * (W - L - R);
  const y = (v) => T + ((5 - v) / 4) * (H - T - B);
  const pts = Object.keys(db.entries).filter((k) => k >= start && k <= end && db.entries[k][field]).sort()
    .map((k) => ({ k, v: db.entries[k][field] }));

  const lowest = pts.reduce((m, p) => (!m || p.v < m.v ? p : m), null), highest = pts.reduce((m, p) => (!m || p.v > m.v ? p : m), null);
  const summary = `${label} over the last ${rangeDays} days: ` + (pts.length
    ? `${pts.length} check-in${pts.length === 1 ? "" : "s"}, average ${average.toFixed(1)}, lowest ${lowest.v} on ${shortDate(lowest.k)}, highest ${highest.v} on ${shortDate(highest.k)}` : "no check-ins yet");
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(summary)}">`;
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
    const half = tip.offsetWidth / 2 + 8; // keep it on the screen
    tip.style.left = Math.min(Math.max(r.left + (x(best.k) / W) * r.width, half), document.documentElement.clientWidth - half) + "px";
    tip.style.top = r.top + (y(best.v) / H) * r.height + "px";
  };
  const leave = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); };
  svg.addEventListener("pointermove", move);
  svg.addEventListener("pointerdown", move);
  svg.addEventListener("pointerleave", leave);
}
let resizeTimer;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (view === "trends") renderAll(); }, 200); });
window.addEventListener("scroll", () => { $("#tooltip").hidden = true; }, { passive: true });

/* ======================= SETTINGS ======================= */
function renderSettings() {
  const st = $("#sync-status");
  if (db.mode === "local") {
    st.innerHTML = `<b>Saved on this device only.</b> Sync isn't set up in this copy of the app.`;
    $("#sign-out").hidden = $("#sign-out-note").hidden = true;
    $("#sync-detail").textContent = "";
    $("#leftover-box").hidden = true;
  } else {
    st.innerHTML = `<b>Sync is on.</b> Signed in as ${esc(db.user?.email)}. ${navigator.onLine ? "" : "<br><span class='muted small'>You're offline. Changes will sync when you reconnect.</span>"}`;
    $("#sign-out").hidden = $("#sign-out-note").hidden = false;
    $("#sync-detail").textContent = (db.sync.pending ? "Some changes are saved here and still waiting to reach the cloud." : db.sync.fromCache ? "" : "Everything is in the cloud.")
      + (db.persistent ? "" : " Offline saving isn't available in this browser window, so stay online while you write (private windows cause this).");
    const left = db.localLeftovers();
    const uploaded = localStorage.getItem("daybook:leftoversUploaded");
    $("#leftover-box").hidden = !left || !!uploaded;
    if (left) $("#leftover-text").textContent = `This device still has ${left.count} item(s) you wrote before sync was set up.`;
  }
  const theme = localStorage.getItem("daybook:theme") || "auto";
  $$("#theme-picker button").forEach((b) => { b.classList.toggle("active", b.dataset.theme === theme); b.setAttribute("aria-pressed", String(b.dataset.theme === theme)); });
  $("#day-end").value = String(dayEnd());
  const last = localStorage.getItem("daybook:lastBackup");
  $("#last-backup").textContent = "Last backup on this device: " + (!last ? "never" : daysAgo(last) <= 0 ? "today" : `${daysAgo(last)} day${daysAgo(last) === 1 ? "" : "s"} ago`);
  const hasPin = !!localStorage.getItem("daybook:pin");
  $("#pin-status").textContent = hasPin ? "A PIN is set on this device." : "Off. Set a PIN if other people sometimes use this device.";
  $("#pin-setup").hidden = hasPin;
  $("#pin-remove").hidden = $("#pin-lock-now").hidden = !hasPin;
  renderReminder();
}
async function signOutHere(showError) {
  flushSave();
  try {
    const cleared = await db.signOutAndClear();
    ["pin", "pinTries"].forEach((x) => localStorage.removeItem("daybook:" + x));
    if (!cleared) sessionStorage.setItem("daybook:note", "Signed out. The offline copy couldn't be removed because Daybook is open in another tab. Close the other tabs, then clear this site's data in your browser settings.");
    location.reload();
  } catch (e) { showError(e.message); }
}
$("#sign-out").addEventListener("click", async () => {
  $("#sign-out").disabled = true;
  $("#sync-detail").textContent = "Checking that everything is synced…";
  await signOutHere((m) => { $("#sync-detail").textContent = m; });
  $("#sign-out").disabled = false;
});
$("#day-end").addEventListener("change", (ev) => {
  flushSave();
  const wasToday = current === todayKey();
  localStorage.setItem("daybook:dayEnd", ev.target.value);
  lastSeenToday = todayKey();
  if (wasToday || current > lastSeenToday) setDay(lastSeenToday);
  maybeCarryOver();
  renderAll();
});

/* ---- daily reminder, through the phone's own calendar ---- */
function reminderTimes() {
  const [h, m] = ($("#remind-time").value || "21:30").split(":").map(Number);
  const start = new Date(); start.setHours(h, m, 0, 0);
  if (start <= new Date()) start.setDate(start.getDate() + 1);
  const f = (d) => `${toKey(d).replace(/-/g, "")}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  return { from: f(start), to: f(new Date(start.getTime() + 10 * 60000)) };
}
const appUrl = () => location.origin + location.pathname;
function renderReminder() {
  $("#remind-time").value = localStorage.getItem("daybook:remindAt") || "21:30";
  const { from, to } = reminderTimes();
  $("#remind-google").href = "https://calendar.google.com/calendar/render?" + new URLSearchParams({
    action: "TEMPLATE", text: "Write in Daybook", details: appUrl(), dates: `${from}/${to}`, recur: "RRULE:FREQ=DAILY",
    ctz: Intl.DateTimeFormat().resolvedOptions().timeZone });
}
$("#remind-time").addEventListener("change", (ev) => { if (ev.target.value) localStorage.setItem("daybook:remindAt", ev.target.value); renderReminder(); });
$("#remind-ics").addEventListener("click", () => {
  const { from, to } = reminderTimes();
  download("daybook-reminder.ics", ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Daybook//Reminder//EN", "BEGIN:VEVENT",
    `UID:daybook-${uid()}@daybook`, `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`, `DTSTART:${from}`, `DTEND:${to}`,
    "RRULE:FREQ=DAILY", "SUMMARY:Write in Daybook", `DESCRIPTION:${appUrl()}`, "BEGIN:VALARM", "ACTION:DISPLAY",
    "DESCRIPTION:Write in Daybook", "TRIGGER:PT0M", "END:VALARM", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n"), "text/calendar");
});

/* ---- app lock (a PIN on this device; keeps casual eyes out, not encryption) ---- */
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function pinHash(pin, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  return b64(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: Uint8Array.from(atob(salt), (c) => c.charCodeAt(0)), iterations: 200000 }, key, 256));
}
function lockNow() { document.activeElement?.blur(); flushSave(); locked = true; showScreens(); }
$("#pin-save").addEventListener("click", async () => {
  const p = $("#pin-new").value, msg = $("#pin-msg");
  if (!/^\d{4,12}$/.test(p)) { msg.textContent = "Use 4 to 12 digits."; return; }
  if (p !== $("#pin-new2").value) { msg.textContent = "The two PINs don't match."; return; }
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  localStorage.setItem("daybook:pin", JSON.stringify({ salt, hash: await pinHash(p, salt) }));
  $("#pin-new").value = $("#pin-new2").value = "";
  msg.textContent = "PIN set.";
  renderSettings();
});
$("#pin-remove").addEventListener("click", () => { localStorage.removeItem("daybook:pin"); $("#pin-msg").textContent = "PIN removed."; renderSettings(); });
$("#pin-lock-now").addEventListener("click", lockNow);
$("#lock-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const box = $("#lock-error"), fail = (t) => { box.hidden = false; box.textContent = t; };
  const tries = JSON.parse(localStorage.getItem("daybook:pinTries") || '{"n":0,"until":0}');
  if (Date.now() < tries.until) { fail(`Too many tries. Wait ${Math.ceil((tries.until - Date.now()) / 1000)} seconds.`); return; }
  const pin = $("#lock-pin").value;
  $("#lock-pin").value = "";
  const saved = JSON.parse(localStorage.getItem("daybook:pin") || "null");
  if (saved && (await pinHash(pin, saved.salt)) !== saved.hash) {
    const n = tries.n + 1;
    localStorage.setItem("daybook:pinTries", JSON.stringify({ n, until: n % 5 === 0 ? Date.now() + 30000 : 0 }));
    fail("That PIN is wrong."); return;
  }
  localStorage.removeItem("daybook:pinTries");
  box.hidden = true; locked = false;
  $("#lock-forgot-text").hidden = true;
  showScreens();
});
let forgotArmed = false;
$("#lock-forgot").addEventListener("click", async () => {
  const t = $("#lock-forgot-text");
  t.hidden = false;
  if (db.mode === "local") { t.textContent = "This copy of Daybook has no login, so a forgotten PIN can't be reset here."; return; }
  if (!forgotArmed) { forgotArmed = true; t.textContent = "You can sign out and sign in again with your email and password. That removes the PIN; your journal is kept. Tap “Forgot PIN?” again to sign out."; return; }
  t.textContent = "Checking that everything is synced…";
  await signOutHere((m) => { t.textContent = m; });
});
$("#leftover-upload").addEventListener("click", async () => {
  const left = db.localLeftovers();
  if (!left) return;
  let res;
  try { res = await db.importAll(left.data); } catch (e) { $("#leftover-text").textContent = e.message; return; }
  localStorage.setItem("daybook:leftoversUploaded", "1");
  $("#leftover-text").textContent = `Done: copied ${res.added} item(s) into your synced journal.`;
  $("#leftover-upload").hidden = true;
});
$$("#theme-picker button").forEach((b) => b.addEventListener("click", () => {
  localStorage.setItem("daybook:theme", b.dataset.theme);
  document.documentElement.dataset.theme = b.dataset.theme;
  renderSettings();
}));
function download(name, content, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function downloadBackup() {
  flushSave();
  download(`daybook-backup-${todayKey()}.json`, JSON.stringify(db.exportAll(), null, 2), "application/json");
  localStorage.setItem("daybook:lastBackup", todayKey());
  $("#backup-msg").textContent = `Backup downloaded (${Object.keys(db.entries).length} days). Keep the file somewhere safe.`;
}
function journalAsText() {
  const days = [...new Set([...Object.keys(db.entries).filter((k) => hasContent(db.entries[k])), ...db.todoDates().filter((k) => db.todoItems(k).length)])].sort();
  const out = [`# Daybook`, `${days.length} days, saved on ${fmt(todayKey(), { dateStyle: "long" })}`];
  for (const k of days) {
    const e = db.entries[k] || {};
    out.push(`## ${k} (${fmt(k, { weekday: "long" })})`);
    const facts = [e.mood && `Mood: ${e.mood}/5 (${MOOD_WORDS[e.mood]})`, e.energy && `Energy: ${e.energy}/5 (${ENERGY_WORDS[e.energy]})`, e.sleep && `Slept: ${e.sleep} hours`,
      e.feelings?.length && `Feelings: ${e.feelings.join(", ")}`, e.tags?.length && `Tags: ${e.tags.join(", ")}`].filter(Boolean);
    if (facts.length) out.push(facts.join("  \n"));
    const add = (title, v) => { if ((v || "").trim()) out.push(`**${title}**\n\n${v.trim()}`); };
    add(e.promptText || "Today's question", e.promptAnswer);
    add("On my mind", e.worries);
    add("In my control, one small step", e.control);
    add("Goal for tomorrow", e.goal);
    add("When and where", e.goalPlan);
    add("Three good things", e.goodThings);
    add("One kind thing I told myself", e.kindWords);
    const todos = db.todoItems(k);
    if (todos.length) out.push("**To-dos for this day**\n\n" + todos.map((t) => `- [${t.done ? "x" : " "}] ${t.text}${t.moved ? ` (moved to ${t.movedTo || "next day"})` : ""}`).join("\n"));
  }
  return out.join("\n\n") + "\n";
}
$("#export-btn").addEventListener("click", () => { downloadBackup(); renderSettings(); });
$("#export-md").addEventListener("click", () => {
  flushSave();
  download(`daybook-journal-${todayKey()}.md`, journalAsText(), "text/markdown");
  $("#backup-msg").textContent = "Readable copy downloaded. To restore into Daybook later you still need the backup file.";
});
$("#import-btn").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "Daybook") throw new Error("This doesn't look like a Daybook backup file.");
    const { added, skipped } = await db.importAll(data);
    $("#backup-msg").textContent = `Restored. ${added} item(s) added or updated, ${skipped} skipped because this journal already has the same or newer.`;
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

const note = sessionStorage.getItem("daybook:note");
if (note) { sessionStorage.removeItem("daybook:note"); authError({ message: note }); }

/* ======================= go ======================= */
db.init().catch((err) => {
  console.error(err);
  $("#screen-loading").innerHTML = `<p class="error">Daybook couldn't start: ${esc(err.message)}</p>
    <p class="muted small">If you're offline the first time you open the app, connect once and reload.</p>`;
});
