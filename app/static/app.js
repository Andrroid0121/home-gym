(() => {
  const HG = window.HG;
  let inviteCodeFromUrl = new URLSearchParams(window.location.search).get("invite") || "";

  function showOnly(viewId) {
    for (const id of ["setupView", "loginView", "signupView", "appView"]) {
      HG.$(id).hidden = id !== viewId;
    }
  }

  // Modal close handlers
  HG.$("closeAppModalBtn").addEventListener("click", () => HG.closeModal());
  HG.$("appModal").addEventListener("click", (e) => {
    if (e.target === HG.$("appModal")) HG.closeModal();
  });

  // Password show/hide toggles
  document.querySelectorAll(".pwtoggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = HG.$(btn.dataset.for);
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
    });
  });

  function syncHeaderHeight() {
    const hdr = document.querySelector(".app-header");
    if (hdr) {
      document.documentElement.style.setProperty("--header-h", `${hdr.offsetHeight}px`);
    }
  }
  window.addEventListener("resize", syncHeaderHeight);

  function renderCoachSwitcher() {
    const sel = HG.$("coachSelect");
    const banner = HG.$("coachBanner");
    if (!HG.clients || !HG.clients.length) {
      sel.hidden = true;
      banner.hidden = true;
      HG.actAsUserId = null;
      HG.actAsName = null;
      return;
    }
    sel.hidden = false;
    sel.innerHTML =
      `<option value="">Myself (${HG.escapeHtml(HG.user.display_name)})</option>` +
      HG.clients
        .map(
          (c) =>
            `<option value="${c.id}" ${HG.actAsUserId === c.id ? "selected" : ""}>Coach: ${HG.escapeHtml(c.display_name)}</option>`
        )
        .join("");
    HG.enhanceSelect(sel);

    if (HG.actAsUserId) {
      banner.hidden = false;
      HG.$("coachBannerText").textContent = `Coaching Mode — Logging & Viewing for ${HG.actAsName}`;
    } else {
      banner.hidden = true;
    }
    requestAnimationFrame(syncHeaderHeight);
  }

  HG.$("coachSelect").addEventListener("change", (e) => {
    const val = e.target.value;
    if (!val) {
      HG.actAsUserId = null;
      HG.actAsName = null;
    } else {
      const cid = parseInt(val, 10);
      const hit = HG.clients.find((c) => c.id === cid);
      HG.actAsUserId = hit ? hit.id : null;
      HG.actAsName = hit ? hit.display_name : null;
    }
    renderCoachSwitcher();
    HG.switchView(HG.activeView);
  });

  HG.$("exitCoachBtn").addEventListener("click", () => {
    HG.actAsUserId = null;
    HG.actAsName = null;
    renderCoachSwitcher();
    HG.switchView(HG.activeView);
  });

  async function switchView(name, opts = {}) {
    HG.activeView = name;
    const navTarget = (name === "plans" || name === "gym") ? "settings" : name;
    document.querySelectorAll("#mainNav .nav-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === navTarget);
    });

    for (const v of ["workout", "history", "plans", "stats", "gym", "settings"]) {
      HG.$(`view-${v}`).hidden = v !== name;
    }
    const subBar = HG.$("subviewBar");
    if (subBar) {
      const isSub = name === "plans" || name === "gym";
      subBar.hidden = !isSub;
      const acts = HG.$("subviewActions");
      if (acts) acts.innerHTML = "";
      if (isSub) {
        const mode = opts.mode || (name === "plans" ? "my" : "equipment");
        const labels = { my: "My Plans", library: "Gym Plans", equipment: "Equipment", exercises: "Exercises" };
        HG.$("subviewTitle").textContent = labels[mode] || "";
      }
    }
    if (name === "workout") await HG.renderWorkoutView();
    if (name === "history") await HG.renderHistoryView();
    if (name === "plans") await HG.renderPlansView(opts.mode);
    if (name === "stats") await HG.renderStatsView();
    if (name === "gym") await HG.renderGymView(opts.mode);
    if (name === "settings" && HG.showSettingsMenu) HG.showSettingsMenu();
  }
  HG.switchView = switchView;

  HG.$("subviewBackBtn")?.addEventListener("click", () => {
    switchView("settings");
  });

  const TAB_ORDER = ["workout", "history", "stats", "settings"];

  document.querySelectorAll("#mainNav .nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Left/right swipe between main tabs (ignored inside active exercise slider, inputs, modals, and scrollable strips)
  const mainContainer = document.querySelector(".container");
  if (mainContainer) {
    let tabTouchX = null;
    let tabTouchY = null;
    mainContainer.addEventListener("touchstart", (ev) => {
      if (ev.touches.length !== 1) return;
      if (!HG.$("appModal").hidden) return;
      if (ev.target.closest(".ex-slide-stage, .ex-dots, .chart-wrap, input, select, textarea")) return;
      tabTouchX = ev.touches[0].clientX;
      tabTouchY = ev.touches[0].clientY;
    }, { passive: true });
    mainContainer.addEventListener("touchend", (ev) => {
      if (tabTouchX === null || ev.changedTouches.length !== 1) return;
      const dx = ev.changedTouches[0].clientX - tabTouchX;
      const dy = ev.changedTouches[0].clientY - tabTouchY;
      tabTouchX = null;
      tabTouchY = null;
      if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        const idx = TAB_ORDER.indexOf(HG.activeView);
        if (dx < 0 && idx >= 0 && idx < TAB_ORDER.length - 1) {
          switchView(TAB_ORDER[idx + 1]);
        } else if (dx > 0 && idx > 0) {
          switchView(TAB_ORDER[idx - 1]);
        }
      }
    }, { passive: true });
  }

  async function loadSession(keepView = false) {
    const info = await HG.api("api/session");
    HG.isOutside = !!info.outside;

    if (info.needs_setup) {
      showOnly("setupView");
      HG.$("setupOutsideWarn").hidden = !HG.isOutside;
      HG.$("setupForm").hidden = HG.isOutside;
      return;
    }

    if (!info.signed_in) {
      HG.user = null;
      HG.clients = [];
      HG.actAsUserId = null;
      HG.actAsName = null;
      showOnly(inviteCodeFromUrl ? "signupView" : "loginView");
      return;
    }

    HG.user = info.user;
    HG.clients = info.clients || [];
    if (HG.actAsUserId && !HG.clients.some((c) => c.id === HG.actAsUserId)) {
      HG.actAsUserId = null;
      HG.actAsName = null;
    }

    showOnly("appView");
    HG.$("userBadge").textContent = HG.user.display_name;

    document.querySelectorAll(".admin-only").forEach((el) => {
      el.hidden = !HG.user.admin;
    });
    const exSub = HG.$("settingsExSub");
    if (exSub) {
      exSub.textContent = HG.user.admin ? "Browse & manage the exercise library" : "Browse the exercise library";
    }

    renderCoachSwitcher();
    requestAnimationFrame(syncHeaderHeight);
    if (!keepView) {
      await switchView(HG.activeView || "workout");
    }
  }
  HG.loadSession = loadSession;

  // Auth Forms
  HG.$("setupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("setupErr").textContent = "";
    const username = HG.$("setupUser").value.trim();
    const password = HG.$("setupPw").value;
    if (password !== HG.$("setupPw2").value) {
      HG.$("setupErr").textContent = "Passwords do not match.";
      return;
    }
    try {
      await HG.api("api/setup", { method: "POST", body: { username, password } });
      HG.$("setupForm").reset();
      await loadSession();
    } catch (err) {
      HG.$("setupErr").textContent = err.message;
    }
  });

  HG.$("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("loginErr").textContent = "";
    try {
      await HG.api("api/login", {
        method: "POST",
        body: { username: HG.$("loginUser").value.trim(), password: HG.$("loginPw").value },
      });
      HG.$("loginForm").reset();
      await loadSession();
    } catch (err) {
      HG.$("loginErr").textContent = err.message;
    }
  });

  HG.$("signupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("signupErr").textContent = "";
    try {
      await HG.api("api/signup", {
        method: "POST",
        body: {
          code: inviteCodeFromUrl,
          username: HG.$("signupUser").value.trim(),
          password: HG.$("signupPw").value,
        },
      });
      inviteCodeFromUrl = "";
      window.history.replaceState({}, "", window.location.pathname);
      HG.$("signupForm").reset();
      await loadSession();
    } catch (err) {
      HG.$("signupErr").textContent = err.message;
    }
  });

  HG.$("backToLoginBtn").addEventListener("click", () => {
    inviteCodeFromUrl = "";
    window.history.replaceState({}, "", window.location.pathname);
    showOnly("loginView");
  });

  loadSession().catch(console.error);
})();
