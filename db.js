/* Daybook storage layer.
   Cloud mode: Firebase Auth (email + password) + Firestore with offline cache.
   Local mode: everything in this browser's localStorage (used when
   firebase-config.js is still empty).

   Writes only send the fields that changed (merge), so two devices editing
   the same day never wipe each other's work. To-dos are stored as a map keyed
   by item id for the same reason. */

const SDK = "https://www.gstatic.com/firebasejs/12.6.0/";
const LOCAL_KEY = "daybook:data:v1";

const state = {
  mode: "local",
  user: null,
  entries: {}, // "YYYY-MM-DD" -> entry
  todos: {},   // "YYYY-MM-DD" -> { list: { id: {text, done, moved, o} } }  (the day the list is FOR)
  fb: null,
  unsub: [],
  persistent: true,
  sync: { pending: false, fromCache: true, gotServer: { entries: false, todos: false } },
  onChange: () => {},
  onAuth: () => {},
  onError: () => {},
  onSync: () => {},
};

function configIsFilled() {
  try {
    return typeof FIREBASE_CONFIG === "object" &&
      FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId && FIREBASE_CONFIG.appId;
  } catch { return false; }
}

/* ---------- to-do helpers (also reads the older array format) ---------- */
function listOf(doc) {
  const list = {};
  if (doc && Array.isArray(doc.items)) doc.items.forEach((it, i) => { if (it && it.id) list[it.id] = { text: it.text || "", done: !!it.done, moved: !!it.moved, o: i }; });
  if (doc && doc.list && typeof doc.list === "object") Object.assign(list, doc.list);
  return list;
}
function sortedItems(doc) {
  return Object.entries(listOf(doc)).filter(([, v]) => v && typeof v === "object" && v.text)
    .map(([id, v]) => ({ id, ...v })).sort((a, b) => (a.o ?? 0) - (b.o ?? 0));
}
const clean = (item) => { const { id, ...rest } = item; return rest; };

/* ---------- local mode ---------- */
function readLocal() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}");
    return { entries: raw.entries || {}, todos: raw.todos || {} };
  } catch { return { entries: {}, todos: {} }; }
}
function writeLocal() {
  localStorage.setItem(LOCAL_KEY, JSON.stringify({ entries: state.entries, todos: state.todos }));
}

function writeError(err) { console.error(err); state.onError(err); }

/* ---------- public API ---------- */
export const db = {
  get mode() { return state.mode; },
  get user() { return state.user; },
  get entries() { return state.entries; },
  get persistent() { return state.persistent; },
  get sync() { return state.sync; },

  onChange(fn) { state.onChange = fn; },
  onAuth(fn) { state.onAuth = fn; },
  onError(fn) { state.onError = fn; },
  onSync(fn) { state.onSync = fn; },

  todoItems(date) { return sortedItems(state.todos[date]); },
  todoDates() { return Object.keys(state.todos); },

  async init() {
    if (!configIsFilled()) {
      state.mode = "local";
      Object.assign(state, readLocal());
      state.user = { local: true };
      state.onAuth(state.user);
      window.addEventListener("storage", (e) => {
        if (e.key === LOCAL_KEY) { Object.assign(state, readLocal()); state.onChange(); }
      });
      return;
    }
    state.mode = "cloud";
    const [appMod, authMod, fsMod] = await Promise.all([
      import(SDK + "firebase-app.js"),
      import(SDK + "firebase-auth.js"),
      import(SDK + "firebase-firestore.js"),
    ]);
    const app = appMod.initializeApp(FIREBASE_CONFIG);
    const auth = authMod.getAuth(app);
    await authMod.setPersistence(auth, authMod.browserLocalPersistence);
    let fs;
    try {
      fs = fsMod.initializeFirestore(app, {
        ignoreUndefinedProperties: true,
        localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() }),
      });
    } catch (e) {
      console.warn("Offline storage unavailable", e);
      state.persistent = false;
      fs = fsMod.getFirestore(app);
    }
    state.fb = { auth, authMod, fs, fsMod };

    authMod.onAuthStateChanged(auth, (user) => {
      state.unsub.forEach((u) => u());
      state.unsub = [];
      state.entries = {};
      state.todos = {};
      state.sync = { pending: false, fromCache: true, gotServer: { entries: false, todos: false } };
      state.user = user;
      if (user) this._listen(user.uid);
      state.onAuth(user);
    });
  },

  _listen(uid) {
    const { fs, fsMod } = state.fb;
    const pend = { entries: false, todos: false }, cache = { entries: true, todos: true };
    const watch = (name) => {
      const unsub = fsMod.onSnapshot(fsMod.collection(fs, "users", uid, name), { includeMetadataChanges: true }, (snap) => {
        snap.docChanges().forEach((ch) => {
          if (ch.type === "removed") delete state[name][ch.doc.id];
          else state[name][ch.doc.id] = ch.doc.data();
        });
        pend[name] = snap.metadata.hasPendingWrites;
        cache[name] = snap.metadata.fromCache;
        if (!snap.metadata.fromCache) state.sync.gotServer[name] = true;
        state.sync.pending = pend.entries || pend.todos;
        state.sync.fromCache = cache.entries || cache.todos;
        if (state.listenFailed && !snap.metadata.fromCache) { state.listenFailed = false; state.onError(null); } // sync recovered
        state.onSync(state.sync);
        if (snap.docChanges().length) state.onChange();
      }, (err) => {
        state.listenFailed = true;
        writeError(err);
        // try again in a little while (e.g. after a network hiccup)
        setTimeout(() => { if (state.user && state.user.uid === uid) { unsub(); this._resubscribe(uid, name, watch); } }, 8000);
      });
      return unsub;
    };
    state.unsub.push(watch("entries"), watch("todos"));
  },
  _resubscribe(uid, name, watch) { state.unsub.push(watch(name)); },

  /* Wait until the server has answered at least once, so a restore never
     compares against an empty, not-yet-loaded journal. */
  whenServerReady(timeoutMs = 15000) {
    if (state.mode === "local") return Promise.resolve();
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        const g = state.sync.gotServer;
        if (g.entries && g.todos) return resolve();
        if (Date.now() - t0 > timeoutMs) return reject(new Error("Couldn't reach the server. Connect to the internet and try again."));
        setTimeout(tick, 250);
      };
      tick();
    });
  },

  /* auth (cloud mode only) */
  signIn(email, pw) { const { auth, authMod } = state.fb; return authMod.signInWithEmailAndPassword(auth, email, pw); },
  signUp(email, pw) { const { auth, authMod } = state.fb; return authMod.createUserWithEmailAndPassword(auth, email, pw); },
  resetPassword(email) { const { auth, authMod } = state.fb; return authMod.sendPasswordResetEmail(auth, email); },

  /* Sign out AND remove this device's offline copy of the journal.
     Refuses while something hasn't reached the cloud yet, so nothing is lost. */
  async signOutAndClear() {
    const { auth, authMod, fs, fsMod } = state.fb;
    const synced = await Promise.race([
      fsMod.waitForPendingWrites(fs).then(() => true, () => false),
      new Promise((r) => setTimeout(() => r(false), 8000)),
    ]);
    if (!synced) throw new Error("Some writing on this device hasn't synced yet. Connect to the internet, wait a moment, and try again.");
    await authMod.signOut(auth);
    let cleared = true;
    try { await fsMod.terminate(fs); await fsMod.clearIndexedDbPersistence(fs); } catch (e) { console.warn(e); cleared = false; }
    if (localStorage.getItem("daybook:leftoversUploaded")) localStorage.removeItem(LOCAL_KEY);
    return cleared;
  },

  /* data: entries — only the changed fields are sent */
  saveEntry(date, changes) {
    const upd = { updatedAt: Date.now(), ...changes, date };
    state.entries[date] = { ...(state.entries[date] || {}), ...upd };
    if (state.mode === "local") { writeLocal(); return; }
    const { fs, fsMod } = state.fb;
    fsMod.setDoc(fsMod.doc(fs, "users", state.user.uid, "entries", date), upd, { merge: true }).catch(writeError);
  },

  deleteEntry(date) {
    delete state.entries[date];
    if (state.mode === "local") { writeLocal(); return; }
    const { fs, fsMod } = state.fb;
    fsMod.deleteDoc(fsMod.doc(fs, "users", state.user.uid, "entries", date)).catch(writeError);
  },

  /* data: to-dos — one item at a time, merged by id. Pass only the fields that
     changed (plus id), so a tick made on another device is never undone. */
  putTodo(date, item) {
    const doc = state.todos[date];
    const legacy = doc && Array.isArray(doc.items);
    const list = listOf(doc);
    list[item.id] = { ...(list[item.id] || {}), ...clean(item) };
    state.todos[date] = { date, list, updatedAt: Date.now() };
    if (state.mode === "local") { writeLocal(); return; }
    const { fs, fsMod } = state.fb;
    const payload = { date, updatedAt: Date.now(), list: legacy ? list : { [item.id]: clean(item) } };
    if (legacy) payload.items = fsMod.deleteField();
    fsMod.setDoc(fsMod.doc(fs, "users", state.user.uid, "todos", date), payload, { merge: true }).catch(writeError);
  },
  deleteTodo(date, id) {
    const doc = state.todos[date];
    const legacy = doc && Array.isArray(doc.items);
    const list = listOf(doc); delete list[id];
    state.todos[date] = { date, list, updatedAt: Date.now() };
    if (state.mode === "local") { writeLocal(); return; }
    const { fs, fsMod } = state.fb;
    const payload = { date, updatedAt: Date.now(), list: { ...(legacy ? list : {}), [id]: fsMod.deleteField() } };
    if (legacy) payload.items = fsMod.deleteField();
    fsMod.setDoc(fsMod.doc(fs, "users", state.user.uid, "todos", date), payload, { merge: true }).catch(writeError);
  },

  exportAll() {
    const todos = {};
    for (const d of Object.keys(state.todos)) { const items = sortedItems(state.todos[d]); if (items.length) todos[d] = { items }; }
    return { app: "Daybook", version: 2, exportedAt: new Date().toISOString(), entries: state.entries, todos };
  },

  /* Merge a backup in. Days already newer here are kept; to-dos are added if missing. */
  async importAll(data) {
    await this.whenServerReady();
    let added = 0, skipped = 0;
    for (const [date, e] of Object.entries(data.entries || {})) {
      const cur = state.entries[date];
      if (!cur || (e.updatedAt || 0) > (cur.updatedAt || 0)) {
        this.saveEntry(date, e); added++; // keeps the backup's own "last changed" time
      } else skipped++;
    }
    for (const [date, t] of Object.entries(data.todos || {})) {
      const have = listOf(state.todos[date]);
      for (const it of sortedItems(t)) {
        if (have[it.id]) { skipped++; continue; }
        this.putTodo(date, it); added++;
      }
    }
    state.onChange();
    return { added, skipped };
  },

  /* Entries written on this device before sync was set up. */
  localLeftovers() {
    const d = readLocal();
    const count = Object.keys(d.entries).length + Object.keys(d.todos).length;
    return count ? { data: d, count } : null;
  },
};
