// Persistent workout notification (device-local preference, needs HTTPS + a service worker)
(() => {
  const HG = window.HG;
  const TAG = "hg-workout";
  let regPromise = null;
  let lastKey = "";
  const listeners = new Set();
  let chain = Promise.resolve();
  const enqueue = (fn) => (chain = chain.then(fn, fn).catch(() => {}));

  const supported = "serviceWorker" in navigator && "Notification" in window && window.isSecureContext;

  function register() {
    if (!supported) return Promise.resolve(null);
    if (!regPromise) {
      regPromise = navigator.serviceWorker
        .register("sw.js")
        .then(() => navigator.serviceWorker.ready)
        .catch(() => null);
    }
    return regPromise;
  }

  if (supported) {
    navigator.serviceWorker.addEventListener("message", (ev) => {
      const d = ev.data;
      if (!d || d.type !== "hg-workout-notif") return;
      for (const fn of listeners) {
        try { fn(d.action); } catch (_) {}
      }
    });
  }

  function isEnabled() {
    return Boolean(supported && HG.workoutPrefs && HG.workoutPrefs.get("workoutNotification")
      && Notification.permission === "granted");
  }

  async function setEnabled(on) {
    if (!HG.workoutPrefs) return false;
    if (!on) {
      HG.workoutPrefs.set("workoutNotification", false);
      await clear();
      return false;
    }
    if (!supported) return false;
    let perm = Notification.permission;
    if (perm === "default") perm = await Notification.requestPermission();
    const ok = perm === "granted";
    HG.workoutPrefs.set("workoutNotification", ok);
    if (ok) await register();
    return ok;
  }

  // state: { title, body, actions: [{action, title}], alert: bool }
  function show(state) {
    return enqueue(() => showNow(state));
  }

  async function showNow(state) {
    if (!isEnabled()) return;
    const key = JSON.stringify(state);
    if (key === lastKey && !state.alert) return;
    lastKey = key;
    const reg = await register();
    if (!reg) return;
    try {
      await reg.showNotification(state.title, {
        body: state.body || "",
        tag: TAG,
        renotify: Boolean(state.alert),
        silent: !state.alert,
        requireInteraction: true,
        vibrate: state.alert ? [160, 80, 160] : undefined,
        actions: state.actions || [],
        data: { app: "home-gym" },
      });
    } catch (_) {}
  }

  function clear() {
    return enqueue(clearNow);
  }

  async function clearNow() {
    lastKey = "";
    if (!supported) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) return;
      const list = await reg.getNotifications({ tag: TAG });
      list.forEach((n) => n.close());
    } catch (_) {}
  }

  if (supported && HG.workoutPrefs && HG.workoutPrefs.get("workoutNotification")) register();

  HG.workoutNotify = {
    supported,
    permission: () => (supported ? Notification.permission : "unsupported"),
    isEnabled,
    setEnabled,
    show,
    clear,
    onAction: (fn) => listeners.add(fn),
  };
})();
