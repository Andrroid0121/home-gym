(() => {
  const HG = window.HG;

  // Shared Screen Wake Lock manager. Multiple features (live workout, HRM recording)
  // register a "reason"; the screen stays awake while any reason is active and the page is visible.
  const PREF_KEY = "hg_keep_screen_awake";
  const supported = typeof navigator !== "undefined" && "wakeLock" in navigator;
  const reasons = new Set();
  let sentinel = null;
  let pending = null;

  function isEnabled() {
    try {
      const v = localStorage.getItem(PREF_KEY);
      return v === null ? true : v === "1";
    } catch (_) {
      return true;
    }
  }

  function setEnabled(on) {
    try {
      localStorage.setItem(PREF_KEY, on ? "1" : "0");
    } catch (_) {}
  }

  async function release() {
    const s = sentinel;
    sentinel = null;
    if (!s) return;
    try {
      await s.release();
    } catch (_) {}
  }

  async function acquire() {
    if (!supported || sentinel || pending || document.hidden) return;
    pending = navigator.wakeLock
      .request("screen")
      .then((s) => {
        sentinel = s;
        s.addEventListener("release", () => {
          if (sentinel === s) sentinel = null;
        });
        // A reason may have been cleared while the request was in flight
        if (!reasons.size) release();
      })
      .catch(() => {})
      .finally(() => {
        pending = null;
      });
    await pending;
  }

  function sync() {
    if (reasons.size && !document.hidden) acquire();
    else release();
  }

  function set(reason, on) {
    if (on) reasons.add(reason);
    else reasons.delete(reason);
    sync();
  }

  // Browsers auto-release the lock when the tab is hidden; re-acquire on return
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) sync();
  });

  HG.wakeLock = {
    supported,
    set,
    isEnabled,
    setEnabled,
    isActive: () => Boolean(sentinel),
  };

  // Device-local workout preferences (stored in localStorage)
  const WORKOUT_PREFS_KEY = "hg_workout_prefs";
  const VALID_ALERT_MODES = new Set(["sound_vibrate", "sound", "vibrate", "silent"]);
  const WORKOUT_PREF_DEFAULTS = {
    restAlertMode: "sound_vibrate",
    autoStartRest: true,
    defaultRestSec: 90,
    autoAdvanceExercise: true,
    collapseCompletedSets: true,
    autoFillNextSet: true,
  };

  function sanitizePref(key, val) {
    if (key === "restAlertMode") {
      return VALID_ALERT_MODES.has(val) ? val : WORKOUT_PREF_DEFAULTS.restAlertMode;
    }
    if (key === "defaultRestSec") {
      const n = parseInt(val, 10);
      return Number.isFinite(n) ? Math.max(0, Math.min(600, n)) : WORKOUT_PREF_DEFAULTS.defaultRestSec;
    }
    if (key in WORKOUT_PREF_DEFAULTS) {
      return Boolean(val);
    }
    return val;
  }

  function readWorkoutPrefs() {
    const out = { ...WORKOUT_PREF_DEFAULTS };
    try {
      const raw = localStorage.getItem(WORKOUT_PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          for (const key of Object.keys(WORKOUT_PREF_DEFAULTS)) {
            if (key in parsed) out[key] = sanitizePref(key, parsed[key]);
          }
        }
      }
    } catch (_) {}
    return out;
  }

  function writeWorkoutPrefs(prefs) {
    try {
      localStorage.setItem(WORKOUT_PREFS_KEY, JSON.stringify(prefs));
    } catch (_) {}
  }

  HG.workoutPrefs = {
    getAll: readWorkoutPrefs,
    get(key) {
      const all = readWorkoutPrefs();
      return key in all ? all[key] : undefined;
    },
    set(key, val) {
      if (!(key in WORKOUT_PREF_DEFAULTS)) return;
      const all = readWorkoutPrefs();
      all[key] = sanitizePref(key, val);
      writeWorkoutPrefs(all);
    },
  };
})();
