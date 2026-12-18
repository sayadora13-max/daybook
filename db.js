/* Daybook storage layer.
   Cloud mode: Firebase Auth (email + password) + Firestore with offline cache.
   Local mode: everything in this browser's localStorage (used when
   firebase-config.js is still empty).

   Both modes keep an in-memory copy of all entries and to-do lists and call
   the change listener whenever anything changes (including edits that arrive
   from your other device). */

const SDK = "https://www.gstatic.com/firebasejs/12.6.0/";
const LOCAL_KEY = "daybook:data:v1";

const state = {
  mode: "local",
  user: null,
  entries: {}, // "YYYY-MM-DD" -> entry
  todos: {},   // "YYYY-MM-DD" -> { items: [{id, text, done}] } (the day the list is FOR)
  fb: null,
  unsub: [],
  onChange: () => {},
  onAuth: () => {},
  onError: () => {},
};

function configIsFilled() {
  try {
    return typeof FIREBASE_CONFIG === "object" &&
      FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.projectId && FIREBASE_CONFIG.appId;
  } catch { return false; }
}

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

/* ---------- public API ---------- */
export const db = {
  get mode() { return state.mode; },
  get user() { return state.user; },
  get entries() { return state.entries; },
  get todos() { return state.todos; },

  onChange(fn) { state.onChange = fn; },
  onAuth(fn) { state.onAuth = fn; },
  onError(fn) { state.onError = fn; },

  async init() {
    if (!configIsFilled()) {
      state.mode = "local";
      Object.assign(state, readLocal());
      state.user = { local: true };
      state.onAuth(state.user);
      // keep other tabs in sync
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
    } catch {
      fs = fsMod.getFirestore(app);
    }
    state.fb = { auth, authMod, fs, fsMod };

    authMod.onAuthStateChanged(auth, (user) => {
      state.unsub.forEach((u) => u());
      state.unsub = [];
      state.entries = {};
      state.todos = {};
      state.user = user;
      if (user) this._listen(user.uid);
      state.onAuth(user);
    });
  },

  _listen(uid) {
    const { fs, fsMod } = state.fb;
    const watch = (name, target) =>
      fsMod.onSnapshot(fsMod.collection(fs, "users", uid, name), (snap) => {
        snap.docChanges().forEach((ch) => {
          if (ch.type === "removed") delete state[target][ch.doc.id];
          else state[target][ch.doc.id] = ch.doc.data();
        });
        state.onChange();
      }, (err) => { console.error("Sync error", err); state.onError(err); });
    state.unsub.push(watch("entries", "entries"), watch("todos", "todos"));
  },

  /* auth (cloud mode only) */
  signIn(email, pw) { const { auth, authMod } = state.fb; return authMod.signInWithEmailAndPassword(auth, email, pw); },
  signUp(email, pw) { const { auth, authMod } = state.fb; return authMod.createUserWithEmailAndPassword(auth, email, pw); },
  resetPassword(email) { const { auth, authMod } = state.fb; return authMod.sendPasswordResetEmail(auth, email); },
  signOut() { const { auth, authMod } = state.fb; return authMod.signOut(auth); },

  /* data */
  async saveEntry(date, data) {
    const entry = { ...(state.entries[date] || {}), ...data, date, updatedAt: Date.now() };
    state.entries[date] = entry;
    if (state.mode === "local") { writeLocal(); return; }
    const { fs, fsMod } = state.fb;
    // Firestore resolves this when the server confirms; offline it queues the write.
    fsMod.setDoc(fsMod.doc(fs, "users", state.user.uid, "entries", date), entry).catch((e) => console.error(e));
  },

  async saveTodos(date, items) {
    const doc = { items, date, updatedAt: Date.now() };
    state.todos[date] = doc;
    if (state.mode === "local") { writeLocal(); return; }
    const { fs, fsMod } = state.fb;
    fsMod.setDoc(fsMod.doc(fs, "users", state.user.uid, "todos", date), doc).catch((e) => console.error(e));
  },

  exportAll() {
    return { app: "Daybook", version: 1, exportedAt: new Date().toISOString(), entries: state.entries, todos: state.todos };
  },

  /* Merge a backup in. For each day, the newer version wins. Returns counts. */
  async importAll(data) {
    let n = 0;
    for (const [date, e] of Object.entries(data.entries || {})) {
      const cur = state.entries[date];
      if (!cur || (e.updatedAt || 0) > (cur.updatedAt || 0)) { await this.saveEntry(date, { ...e, updatedAt: undefined }); n++; }
    }
    for (const [date, t] of Object.entries(data.todos || {})) {
      const cur = state.todos[date];
      if (!cur || (t.updatedAt || 0) > (cur.updatedAt || 0)) { await this.saveTodos(date, t.items || []); n++; }
    }
    state.onChange();
    return n;
  },

  /* Entries written on this device before sync was set up. */
  localLeftovers() {
    const d = readLocal();
    const count = Object.keys(d.entries).length + Object.keys(d.todos).length;
    return count ? { data: d, count } : null;
  },
  clearLocalLeftovers() { localStorage.removeItem(LOCAL_KEY); },
};
