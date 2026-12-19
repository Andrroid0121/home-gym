(() => {
  const HG = window.HG;

  function inviteBaseUrl(publicUrl) {
    if (publicUrl) return publicUrl;
    const base = window.location.origin + window.location.pathname;
    return base.endsWith("/") ? base : base + "/";
  }

  function showSettingsMenu() {
    HG.$("settingsMenu").hidden = false;
    HG.$("settingsHeaderBar").hidden = true;
    HG.$("tempSecretBox").hidden = true;
    HG.$("mcpSecretBox").hidden = true;
    HG.$("pwErr").textContent = "";
    HG.$("pwOk").textContent = "";
    for (const pane of ["workoutprefs", "hr", "account", "mcp", "users", "musclewiki", "backups"]) {
      HG.$(`pane-${pane}`).hidden = true;
    }
  }
  HG.showSettingsMenu = showSettingsMenu;

  function openSettings() {
    HG.switchView("settings");
  }
  HG.openSettings = openSettings;

  function selectSettingsTab(name, title = null) {
    HG.$("settingsMenu").hidden = true;
    HG.$("settingsHeaderBar").hidden = false;
    const titles = { workoutprefs: "Workout Preferences", hr: "Heart Rate", account: "Account", mcp: "AI / MCP", users: "Users", musclewiki: "MuscleWiki", backups: "Backups" };
    HG.$("settingsTitle").textContent = title || titles[name] || "";
    for (const pane of ["workoutprefs", "hr", "account", "mcp", "users", "musclewiki", "backups"]) {
      HG.$(`pane-${pane}`).hidden = pane !== name;
    }
    if (name === "workoutprefs") loadWorkoutPrefs();
    if (name === "hr") loadHrSettings();
    if (name === "mcp") loadMcpInfo();
    if (name === "users" && HG.user?.admin) loadUsersAndInvites();
    if (name === "backups" && HG.user?.admin) loadBackups();
    if (name === "musclewiki" && HG.user?.admin) loadMuscleWiki();
  }

  HG.$("settingsBackBtn").addEventListener("click", showSettingsMenu);
  document.querySelectorAll("#settingsMenu .settings-menu-row").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.settingsAction;
      const target = btn.dataset.target;
      if (action === "view") {
        HG.switchView(target, { mode: btn.dataset.mode });
      } else if (action === "pane") {
        selectSettingsTab(target, btn.dataset.title);
      }
    });
  });

  // Collapsible sections inside Settings
  document.querySelectorAll("#view-settings .settings-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const panel = btn.closest(".panel");
      const body = panel?.querySelector(".panel-body");
      if (!panel || !body) return;
      const nowCollapsed = !body.hidden;
      body.hidden = nowCollapsed;
      btn.classList.toggle("collapsed", nowCollapsed);
      btn.setAttribute("aria-expanded", String(!nowCollapsed));
      panel.classList.toggle("is-collapsed", nowCollapsed);
    });
  });

  // Workout Preferences tab (device-local)
  function loadWorkoutPrefs() {
    const wl = HG.wakeLock;
    const toggle = HG.$("keepAwakeToggle");
    toggle.checked = wl ? wl.isEnabled() : false;
    toggle.disabled = !wl || !wl.supported;
    HG.$("keepAwakeUnsupported").hidden = Boolean(wl && wl.supported);

    const prefs = HG.workoutPrefs ? HG.workoutPrefs.getAll() : {};
    HG.$("autoStartRestToggle").checked = prefs.autoStartRest !== false;
    HG.$("restAlertsToggle").checked = prefs.restAlertsEnabled !== false;
    HG.$("timedAlertsToggle").checked = prefs.timedAlertsEnabled !== false;
    HG.$("defaultRestSecInput").value = String(prefs.defaultRestSec ?? 90);
    HG.$("collapseCompletedToggle").checked = prefs.collapseCompletedSets !== false;
    HG.$("autoFillNextToggle").checked = prefs.autoFillNextSet !== false;
    HG.$("autoAdvanceToggle").checked = prefs.autoAdvanceExercise !== false;
    syncWorkoutNotifToggle();
  }

  function syncWorkoutNotifToggle() {
    const wn = HG.workoutNotify;
    const toggle = HG.$("workoutNotifToggle");
    const note = HG.$("workoutNotifNote");
    const perm = wn ? wn.permission() : "unsupported";
    toggle.checked = Boolean(wn && wn.isEnabled());
    toggle.disabled = perm === "unsupported" || perm === "denied";
    if (perm === "unsupported") {
      note.textContent = "This browser can't show notifications here (requires HTTPS and a recent browser).";
    } else if (perm === "denied") {
      note.textContent = "Notifications are blocked for this site. Allow them in your browser's site settings to use this.";
    } else {
      note.textContent = "";
    }
    note.hidden = !note.textContent;
  }

  HG.$("keepAwakeToggle").addEventListener("change", (e) => {
    if (!HG.wakeLock) return;
    HG.wakeLock.setEnabled(e.target.checked);
    if (HG.refreshWorkoutWakeLock) HG.refreshWorkoutWakeLock();
  });
  HG.$("workoutNotifToggle").addEventListener("change", async (e) => {
    if (!HG.workoutNotify) return;
    await HG.workoutNotify.setEnabled(e.target.checked);
    syncWorkoutNotifToggle();
    if (HG.refreshWorkoutNotification) HG.refreshWorkoutNotification();
  });
  HG.$("autoStartRestToggle").addEventListener("change", (e) => {
    if (HG.workoutPrefs) HG.workoutPrefs.set("autoStartRest", e.target.checked);
  });
  HG.$("restAlertsToggle").addEventListener("change", (e) => {
    if (HG.workoutPrefs) HG.workoutPrefs.set("restAlertsEnabled", e.target.checked);
  });
  HG.$("timedAlertsToggle").addEventListener("change", (e) => {
    if (HG.workoutPrefs) HG.workoutPrefs.set("timedAlertsEnabled", e.target.checked);
  });
  HG.$("defaultRestSecInput").addEventListener("change", (e) => {
    if (!HG.workoutPrefs) return;
    HG.workoutPrefs.set("defaultRestSec", e.target.value);
    e.target.value = String(HG.workoutPrefs.get("defaultRestSec"));
  });
  HG.$("collapseCompletedToggle").addEventListener("change", (e) => {
    if (HG.workoutPrefs) HG.workoutPrefs.set("collapseCompletedSets", e.target.checked);
  });
  HG.$("autoFillNextToggle").addEventListener("change", (e) => {
    if (HG.workoutPrefs) HG.workoutPrefs.set("autoFillNextSet", e.target.checked);
  });
  HG.$("autoAdvanceToggle").addEventListener("change", (e) => {
    if (HG.workoutPrefs) HG.workoutPrefs.set("autoAdvanceExercise", e.target.checked);
  });

  // Account tab
  HG.$("pwForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("pwErr").textContent = "";
    HG.$("pwOk").textContent = "";
    try {
      await HG.api("api/account/password", {
        method: "POST",
        body: { current: HG.$("curPw").value, password: HG.$("newPw").value },
      });
      HG.$("pwForm").reset();
      HG.$("pwOk").textContent = "Password updated.";
    } catch (err) {
      HG.$("pwErr").textContent = err.message;
    }
  });

  HG.$("exportCsvBtn").addEventListener("click", async () => {
    const btn = HG.$("exportCsvBtn");
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Exporting...";
    try {
      const headers = {};
      if (HG.actAsUserId) headers["X-Act-As-User"] = String(HG.actAsUserId);
      const res = await fetch("api/export/workouts.csv", { credentials: "same-origin", headers });
      if (!res.ok) throw new Error("Export failed.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "home-gym-workouts.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  HG.$("logoutBtn").addEventListener("click", async () => {
    if (HG.wakeLock) HG.wakeLock.set("workout", false);
    await HG.api("api/logout", { method: "POST" });
    HG.activeView = "workout";
    await HG.loadSession();
  });

  // AI / MCP tab
  let mcpBaseUrl = "";

  async function loadMcpInfo() {
    const data = await HG.api("api/account/mcp");
    mcpBaseUrl = (data.mcp_url || "").replace(/\/+$/, "");
    const list = HG.$("mcpTokensList");
    list.innerHTML = "";
    if (!data.tokens.length) {
      list.innerHTML = '<div class="muted small">No MCP tokens created yet.</div>';
      return;
    }
    for (const t of data.tokens) {
      const row = document.createElement("div");
      row.className = "list-item";
      row.innerHTML = `<div class="info">
        <strong>${HG.escapeHtml(t.label)}</strong>
        <span class="muted small"><code>${HG.escapeHtml(t.prefix)}</code> · Last used: ${HG.escapeHtml(t.last_used_at ? t.last_used_at.replace("T", " ") : "Never")}</span>
      </div>`;
      const revBtn = document.createElement("button");
      revBtn.type = "button";
      revBtn.className = "btn danger small-btn";
      revBtn.textContent = "Revoke";
      revBtn.addEventListener("click", async () => {
        if (!(await HG.confirmDialog(`Revoke MCP token "${t.label}"?`, { title: "Revoke Token", confirmLabel: "Revoke", danger: true }))) return;
        await HG.api(`api/account/mcp/tokens/${t.id}`, { method: "DELETE" });
        await loadMcpInfo();
      });
      row.appendChild(revBtn);
      list.appendChild(row);
    }
  }

  HG.$("copyMcpConnectorUrlBtn").addEventListener("click", () => HG.copyText(HG.$("mcpConnectorUrlVal").textContent, HG.$("copyMcpConnectorUrlBtn")));

  HG.$("createMcpTokenForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("mcpErr").textContent = "";
    try {
      const res = await HG.api("api/account/mcp/tokens", {
        method: "POST",
        body: { label: HG.$("mcpTokenLabel").value.trim() },
      });
      HG.$("createMcpTokenForm").reset();
      HG.$("mcpConnectorUrlVal").textContent = mcpBaseUrl ? `${mcpBaseUrl}/${res.secret}` : res.secret;
      HG.$("mcpSecretBox").hidden = false;
      await loadMcpInfo();
    } catch (err) {
      HG.$("mcpErr").textContent = err.message;
    }
  });

  // Admin: Users, Trainers & Invites
  function showTempSecret(label, value) {
    HG.$("tempSecretLabel").textContent = label;
    HG.$("tempSecretVal").textContent = value;
    HG.$("tempSecretBox").hidden = false;
  }

  HG.$("copyTempSecretBtn").addEventListener("click", () => HG.copyText(HG.$("tempSecretVal").textContent, HG.$("copyTempSecretBtn")));

  async function loadUsersAndInvites() {
    const [users, invData] = await Promise.all([
      HG.api("api/admin/users"),
      HG.api("api/admin/invites"),
    ]);

    const uList = HG.$("usersList");
    uList.innerHTML = "";
    for (const u of users) {
      const row = document.createElement("div");
      row.className = "list-item";
      row.style.flexDirection = "column";
      row.style.alignItems = "stretch";

      const top = document.createElement("div");
      top.style.display = "flex";
      top.style.flexDirection = "column";
      top.style.gap = "8px";

      const info = document.createElement("div");
      info.className = "info";
      info.innerHTML = `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><strong>${HG.escapeHtml(u.display_name)}</strong>
        ${u.admin ? '<span class="pill">Admin</span>' : ""}
        ${u.is_trainer ? '<span class="pill amber">Trainer</span>' : ""}</div>
        <span class="muted small">Created ${HG.escapeHtml((u.created_at || "").slice(0, 10))}</span>`;

      const acts = document.createElement("div");
      acts.className = "actions";
      acts.style.flexShrink = "1";

      const trBtn = document.createElement("button");
      trBtn.type = "button";
      trBtn.className = "btn small-btn";
      trBtn.textContent = u.is_trainer ? "Disable Trainer" : "Make Trainer";
      trBtn.addEventListener("click", async () => {
        await HG.api(`api/admin/users/${u.id}/trainer`, {
          method: "POST",
          body: { is_trainer: !u.is_trainer },
        });
        await HG.loadSession(true);
        await loadUsersAndInvites();
      });
      acts.appendChild(trBtn);

      if (!u.admin) {
        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "btn small-btn";
        resetBtn.textContent = "Reset Password";
        resetBtn.addEventListener("click", async () => {
          if (!(await HG.confirmDialog(`Reset password for ${u.display_name}?`, { title: "Reset Password", confirmLabel: "Reset" }))) return;
          const res = await HG.api(`api/admin/users/${u.id}/reset-password`, { method: "POST" });
          showTempSecret(`New temporary password for ${u.display_name}`, res.password);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn danger small-btn";
        delBtn.textContent = "Remove";
        delBtn.addEventListener("click", async () => {
          if (!(await HG.confirmDialog(`Remove account "${u.display_name}"?`, { title: "Remove Account", confirmLabel: "Remove", danger: true }))) return;
          await HG.api(`api/admin/users/${u.id}`, { method: "DELETE" });
          await loadUsersAndInvites();
        });
        acts.append(resetBtn, delBtn);
      }
      top.append(info, acts);
      row.appendChild(top);

      // Client assignment chips for trainers
      if (u.is_trainer) {
        const otherUsers = users.filter((o) => o.id !== u.id);
        const assigned = new Set(u.client_ids || []);
        const assignWrap = document.createElement("div");
        assignWrap.style.marginTop = "8px";
        assignWrap.style.paddingTop = "8px";
        assignWrap.style.borderTop = "1px solid var(--border)";
        if (!otherUsers.length) {
          assignWrap.innerHTML = '<span class="muted small">Add another user to assign as a client.</span>';
        } else {
          assignWrap.innerHTML = `<div class="muted small" style="margin-bottom:6px">Assigned clients (can log workouts for):</div>
            <div class="muscle-checks">
              ${otherUsers
                .map(
                  (o) =>
                    `<label class="chip-check"><input type="checkbox" class="tc-cb" value="${o.id}" ${assigned.has(o.id) ? "checked" : ""}><span>${HG.escapeHtml(o.display_name)}</span></label>`
                )
                .join("")}
            </div>`;
          assignWrap.querySelectorAll(".tc-cb").forEach((cb) => {
            cb.addEventListener("change", async () => {
              const ids = [...assignWrap.querySelectorAll(".tc-cb:checked")].map((c) => parseInt(c.value, 10));
              await HG.api(`api/admin/trainers/${u.id}/clients`, {
                method: "PUT",
                body: { client_ids: ids },
              });
              await HG.loadSession(true);
            });
          });
        }
        row.appendChild(assignWrap);
      }

      uList.appendChild(row);
    }

    const iList = HG.$("invitesList");
    iList.innerHTML = "";
    const base = inviteBaseUrl(invData.public_url);
    if (!invData.invites.length) {
      iList.innerHTML = '<div class="muted small">No active invite links.</div>';
    } else {
      for (const inv of invData.invites) {
        const url = `${base}?invite=${encodeURIComponent(inv.code)}`;
        const row = document.createElement("div");
        row.className = "list-item";
        row.innerHTML = `<div class="info">
          <code>${HG.escapeHtml(url)}</code>
          <span class="muted small">Expires ${HG.escapeHtml((inv.expires_at || "").slice(0, 10))}</span>
        </div>`;
        const acts = document.createElement("div");
        acts.className = "actions";
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn small-btn";
        copyBtn.textContent = "Copy Link";
        copyBtn.addEventListener("click", () => HG.copyText(url, copyBtn));

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn danger small-btn";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", async () => {
          await HG.api(`api/admin/invites/${encodeURIComponent(inv.code)}`, { method: "DELETE" });
          await loadUsersAndInvites();
        });
        acts.append(copyBtn, cancelBtn);
        row.appendChild(acts);
        iList.appendChild(row);
      }
    }
  }

  HG.$("createUserForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("createUserErr").textContent = "";
    try {
      const res = await HG.api("api/admin/users", {
        method: "POST",
        body: {
          username: HG.$("newUserName").value.trim(),
          password: HG.$("newUserPw").value,
          is_trainer: HG.$("newUserTrainer").checked,
        },
      });
      HG.$("createUserForm").reset();
      if (res.password) {
        showTempSecret(`Temporary password for ${res.user.display_name}`, res.password);
      }
      await loadUsersAndInvites();
    } catch (err) {
      HG.$("createUserErr").textContent = err.message;
    }
  });

  HG.$("createInviteBtn").addEventListener("click", async () => {
    const res = await HG.api("api/admin/invites", { method: "POST" });
    const url = `${inviteBaseUrl(res.public_url)}?invite=${encodeURIComponent(res.code)}`;
    showTempSecret("New invite link (valid 7 days)", url);
    await loadUsersAndInvites();
  });

  // Backups tab
  async function loadBackups() {
    HG.$("backupErr").textContent = "";
    const data = await HG.api("api/admin/backups");
    const list = HG.$("backupsList");
    list.innerHTML = "";
    if (!data.backups.length) {
      list.innerHTML = '<div class="muted small">No backups yet.</div>';
      return;
    }
    for (const b of data.backups) {
      const row = document.createElement("div");
      row.className = "list-item";
      row.innerHTML = `<div class="info">
        <strong>${HG.escapeHtml(b.name)}</strong>
        <span class="muted small">${HG.escapeHtml(b.kind)} · ${HG.fmtSize(b.size)} · ${HG.escapeHtml(b.modified.replace("T", " "))}</span>
      </div>`;
      const acts = document.createElement("div");
      acts.className = "actions";
      if (!data.outside) {
        const dl = document.createElement("a");
        dl.className = "btn small-btn";
        dl.href = `api/admin/backups/${encodeURIComponent(b.name)}`;
        dl.textContent = "Download";

        const restoreBtn = document.createElement("button");
        restoreBtn.type = "button";
        restoreBtn.className = "btn small-btn";
        restoreBtn.textContent = "Restore";
        restoreBtn.addEventListener("click", async () => {
          if (!(await HG.confirmDialog(`Restore gym data from ${b.name}? A safety backup will be taken first; accounts are preserved.`, { title: "Restore Backup", confirmLabel: "Restore", danger: true }))) return;
          HG.$("backupErr").textContent = "";
          HG.$("backupOk").textContent = "";
          try {
            const res = await HG.api(`api/admin/backups/${encodeURIComponent(b.name)}/restore`, { method: "POST" });
            HG.$("backupOk").textContent = `Restored ${res.restored_files} file(s). Safety backup: ${res.safety_backup}`;
            await loadBackups();
          } catch (err) {
            HG.$("backupErr").textContent = err.message;
          }
        });
        acts.append(dl, restoreBtn);
      }
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn danger small-btn";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        if (!(await HG.confirmDialog(`Delete backup ${b.name}?`, { title: "Delete Backup", confirmLabel: "Delete", danger: true }))) return;
        await HG.api(`api/admin/backups/${encodeURIComponent(b.name)}`, { method: "DELETE" });
        await loadBackups();
      });
      acts.appendChild(delBtn);
      row.appendChild(acts);
      list.appendChild(row);
    }
  }

  HG.$("createBackupBtn").addEventListener("click", async () => {
    HG.$("backupErr").textContent = "";
    HG.$("backupOk").textContent = "";
    try {
      const res = await HG.api("api/admin/backups", { method: "POST" });
      HG.$("backupOk").textContent = `Created ${res.name}`;
      await loadBackups();
    } catch (err) {
      HG.$("backupErr").textContent = err.message;
    }
  });

  // Heart Rate Monitor settings pane
  function renderHrZonesPreview(profile) {
    const el = HG.$("hrZonePreview");
    const tag = HG.$("hrZoneMethodTag");
    if (!el) return;
    if (tag) {
      tag.textContent = profile.zone_method === "hrr"
        ? `Karvonen HRR (Max ${profile.effective_hr_max})`
        : `% Max HR (${profile.effective_hr_max} bpm)`;
    }
    const zones = profile.zones || [];
    el.innerHTML = zones
      .map(
        (z) => `<div class="hr-zone-preview-row">
          <span style="color:${z.color};font-weight:700">Z${z.zone} ${HG.escapeHtml(z.name)}</span>
          <span class="muted small" style="font-variant-numeric:tabular-nums">${z.min_bpm}–${z.max_bpm} bpm</span>
        </div>`
      )
      .join("");
  }

  function setHrConfigDisabled(disabled) {
    const wrap = HG.$("hrConfigWrap");
    if (!wrap) return;
    wrap.classList.toggle("is-disabled", disabled);
    wrap.querySelectorAll("input, select, button").forEach((el) => {
      el.disabled = disabled;
    });
  }

  function syncHrTestUi() {
    const btn = HG.$("hrTestConnBtn");
    const statusEl = HG.$("hrTestStatus");
    const unsupported = HG.$("hrBleUnsupported");
    const controls = HG.$("hrBleControls");
    const enabled = Boolean(HG.$("hrEnabledToggle")?.checked);
    if (!btn || !statusEl) return;
    if (!HG.hrm || !HG.hrm.isSupported()) {
      if (unsupported) unsupported.hidden = false;
      if (controls) controls.hidden = true;
      return;
    }
    if (unsupported) unsupported.hidden = true;
    if (controls) controls.hidden = false;
    const st = HG.hrm.getState();
    if (st.status === "connected") {
      btn.textContent = "Disconnect";
      btn.disabled = !enabled;
      statusEl.innerHTML = st.bpm != null
        ? `<strong style="color:${st.zoneColor}">♥ ${st.bpm} bpm</strong>${st.zone ? ` · Z${st.zone}` : ""} <span class="muted">(${HG.escapeHtml(st.deviceName)})</span>`
        : `<span class="muted">Connected to ${HG.escapeHtml(st.deviceName)} · waiting for pulse...</span>`;
    } else if (st.status === "connecting" || st.status === "reconnecting") {
      btn.textContent = st.status === "connecting" ? "Connecting..." : "Cancel";
      btn.disabled = !enabled || st.status === "connecting";
      statusEl.innerHTML = `<span class="muted">${st.status === "connecting" ? "Select your Garmin HRM..." : "Reconnecting..."}</span>`;
    } else {
      btn.textContent = "♥ Connect HRM";
      btn.disabled = !enabled;
      statusEl.innerHTML = st.error ? `<span class="err">${HG.escapeHtml(st.error)}</span>` : '<span class="muted">Not connected</span>';
    }
  }

  if (HG.hrm) {
    HG.hrm.subscribe(syncHrTestUi);
  }

  function syncPeakHint(profile) {
    const hint = HG.$("hrPeakHint");
    if (!hint) return;
    if (profile && profile.recorded_peak_hr) {
      hint.textContent = `Highest recorded: ${profile.recorded_peak_hr} bpm (tap to use)`;
      hint.dataset.peak = String(profile.recorded_peak_hr);
      hint.hidden = false;
    } else {
      hint.hidden = true;
      hint.textContent = "";
      delete hint.dataset.peak;
    }
  }

  HG.$("hrPeakHint")?.addEventListener("click", () => {
    const hint = HG.$("hrPeakHint");
    const inp = HG.$("hrMaxInp");
    if (hint?.dataset.peak && inp) {
      inp.value = hint.dataset.peak;
      inp.focus();
    }
  });

  async function loadHrSettings() {
    HG.$("hrErr").textContent = "";
    HG.$("hrOk").textContent = "";
    const profile = await HG.ensureHrProfile(true);
    const enabled = Boolean(profile.hr_enabled);
    HG.$("hrEnabledToggle").checked = enabled;
    HG.$("hrAgeInp").value = profile.age ?? "";
    HG.$("hrRestInp").value = profile.hr_resting ?? "";
    HG.$("hrMaxInp").value = profile.hr_max ?? "";
    HG.$("hrWeightInp").value = profile.body_weight_lb ?? "";
    HG.$("hrSexInp").value = profile.sex || "";
    syncPeakHint(profile);
    setHrConfigDisabled(!enabled);
    renderHrZonesPreview(profile);
    syncHrTestUi();
  }

  HG.$("hrEnabledToggle").addEventListener("change", async (e) => {
    const enabled = Boolean(e.target.checked);
    setHrConfigDisabled(!enabled);
    HG.$("hrErr").textContent = "";
    HG.$("hrOk").textContent = "";
    try {
      const updated = await HG.api("api/hr/profile", {
        method: "PUT",
        body: { hr_enabled: enabled },
      });
      HG.clearHrProfileCache();
      await HG.ensureHrProfile(true);
      renderHrZonesPreview(updated);
      if (!enabled && HG.hrm && HG.hrm.getState().status !== "disconnected") {
        await HG.hrm.disconnect();
      }
      syncHrTestUi();
    } catch (err) {
      HG.$("hrErr").textContent = err.message;
    }
  });

  HG.$("hrProfileForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("hrErr").textContent = "";
    HG.$("hrOk").textContent = "";
    try {
      const updated = await HG.api("api/hr/profile", {
        method: "PUT",
        body: {
          hr_enabled: HG.$("hrEnabledToggle").checked,
          hr_max: HG.$("hrMaxInp").value === "" ? null : Number(HG.$("hrMaxInp").value),
          hr_resting: HG.$("hrRestInp").value === "" ? null : Number(HG.$("hrRestInp").value),
          age: HG.$("hrAgeInp").value === "" ? null : Number(HG.$("hrAgeInp").value),
          body_weight_lb: HG.$("hrWeightInp").value === "" ? null : Number(HG.$("hrWeightInp").value),
          sex: HG.$("hrSexInp").value,
        },
      });
      HG.clearHrProfileCache();
      await HG.ensureHrProfile(true);
      syncPeakHint(updated);
      renderHrZonesPreview(updated);
      HG.$("hrOk").textContent = "Heart rate profile saved.";
    } catch (err) {
      HG.$("hrErr").textContent = err.message;
    }
  });

  HG.$("hrTestConnBtn").addEventListener("click", async () => {
    if (!HG.hrm) return;
    const st = HG.hrm.getState();
    if (st.status === "connected" || st.status === "reconnecting") {
      await HG.hrm.disconnect();
    } else {
      await HG.hrm.connect();
    }
  });
  // MuscleWiki tab (admin): API key + automatic exercise page links
  function renderMwStatus(st) {
    HG.$("mwKeyStatus").textContent = st.configured
      ? `Key saved (${st.key_hint}). API calls by this app this month: ${st.api_calls_this_month}.`
      : "No API key saved. Get one from api.musclewiki.com (Personal plan or higher).";
    HG.$("mwRemoveKeyBtn").hidden = !st.configured;
    HG.$("mwTestBtn").hidden = !st.configured;
    HG.$("mwAutoLinkBtn").disabled = !st.configured;
    let line = `${st.exercises_linked} of ${st.exercises_total} exercises linked to MuscleWiki`;
    if (st.exercises_other_url) line += `, ${st.exercises_other_url} with other links`;
    line += ".";
    if (st.catalog_count) line += ` MuscleWiki list cached (${st.catalog_count} exercises) until ${st.catalog_expires_at.slice(0, 10)}.`;
    HG.$("mwLinkStatus").textContent = line;
  }

  async function loadMuscleWiki() {
    for (const id of ["mwKeyErr", "mwKeyOk", "mwLinkErr", "mwLinkOk"]) HG.$(id).textContent = "";
    try {
      renderMwStatus(await HG.api("api/admin/musclewiki"));
    } catch (err) {
      HG.$("mwKeyErr").textContent = err.message;
    }
  }

  async function testMwKey() {
    HG.$("mwKeyErr").textContent = "";
    HG.$("mwKeyOk").textContent = "";
    try {
      const res = await HG.api("api/admin/musclewiki/test", { method: "POST" });
      HG.$("mwKeyOk").textContent = res.musclewiki_exercises
        ? `Key works. MuscleWiki has ${res.musclewiki_exercises} exercises.`
        : "Key works.";
    } catch (err) {
      HG.$("mwKeyErr").textContent = err.message;
    }
    loadMwStatusQuiet();
  }

  async function loadMwStatusQuiet() {
    try { renderMwStatus(await HG.api("api/admin/musclewiki")); } catch (_) { /* ignore */ }
  }

  HG.$("mwKeyForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    HG.$("mwKeyErr").textContent = "";
    HG.$("mwKeyOk").textContent = "";
    const key = HG.$("mwKeyInp").value.trim();
    if (!key) return;
    try {
      renderMwStatus(await HG.api("api/admin/musclewiki/key", { method: "PUT", body: { api_key: key } }));
      HG.$("mwKeyInp").value = "";
      await testMwKey();
    } catch (err) {
      HG.$("mwKeyErr").textContent = err.message;
    }
  });

  HG.$("mwTestBtn").addEventListener("click", testMwKey);

  HG.$("mwRemoveKeyBtn").addEventListener("click", async () => {
    if (!(await HG.confirmDialog("Remove the MuscleWiki API key? Saved exercise links stay.", { title: "Remove Key", confirmLabel: "Remove", danger: true }))) return;
    try {
      renderMwStatus(await HG.api("api/admin/musclewiki/key", { method: "PUT", body: { api_key: "" } }));
      HG.$("mwKeyOk").textContent = "Key removed.";
    } catch (err) {
      HG.$("mwKeyErr").textContent = err.message;
    }
  });

  function fillMwSelect(sel, candidates) {
    sel.innerHTML = "";
    const skip = document.createElement("option");
    skip.value = "";
    skip.textContent = "Skip (leave unlinked)";
    sel.appendChild(skip);
    for (const c of candidates) {
      const opt = document.createElement("option");
      opt.value = String(c.musclewiki_id);
      opt.textContent = c.name;
      sel.appendChild(opt);
    }
  }

  function renderMwUnsure(unsure) {
    const list = HG.$("mwUnsureList");
    list.innerHTML = "";
    HG.$("mwSavePicksBtn").hidden = !unsure.length;
    if (!unsure.length) return;
    const head = document.createElement("div");
    head.className = "muted small";
    head.textContent = `Not sure about ${unsure.length} exercise(s). Pick a match for any you want linked, or leave them on Skip.`;
    list.appendChild(head);
    for (const ex of unsure) {
      const row = document.createElement("div");
      row.className = "list-item mw-unsure";
      row.dataset.exerciseId = String(ex.exercise_id);
      row.style.flexDirection = "column";
      row.style.alignItems = "stretch";
      row.style.gap = "6px";
      row.innerHTML = `<strong>${HG.escapeHtml(ex.name)}</strong>`;
      const sel = document.createElement("select");
      fillMwSelect(sel, ex.candidates);
      const searchRow = document.createElement("div");
      searchRow.className = "inline-form";
      const inp = document.createElement("input");
      inp.placeholder = "Search MuscleWiki…";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn small-btn";
      btn.textContent = "Search";
      const result = document.createElement("div");
      result.className = "small";
      const doSearch = async () => {
        result.textContent = "";
        result.className = "small";
        try {
          const res = await HG.api(`api/admin/musclewiki/search?q=${encodeURIComponent(inp.value.trim())}`);
          fillMwSelect(sel, res.results);
          if (res.results.length) sel.value = String(res.results[0].musclewiki_id);
        } catch (err) {
          result.className = "err";
          result.textContent = err.message;
        }
      };
      btn.addEventListener("click", doSearch);
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSearch(); } });
      searchRow.append(inp, btn);
      row.append(sel, searchRow, result);
      row._mw = { sel, result };
      list.appendChild(row);
      HG.enhanceSelect(sel);
    }
  }

  HG.$("mwAutoLinkBtn").addEventListener("click", async () => {
    const btn = HG.$("mwAutoLinkBtn");
    HG.$("mwLinkErr").textContent = "";
    HG.$("mwLinkOk").textContent = "Matching exercises and checking pages… this can take a minute.";
    btn.disabled = true;
    try {
      const res = await HG.api("api/admin/musclewiki/auto-link", {
        method: "POST",
        body: { include_linked: HG.$("mwIncludeLinked").checked },
      });
      let msg = `Linked ${res.linked.length} exercise(s) automatically.`;
      if (res.unsure.length) msg += ` ${res.unsure.length} unsure.`;
      msg += ` Used ${res.api_calls_used} API call(s).`;
      HG.$("mwLinkOk").textContent = msg;
      if (res.failed.length) {
        HG.$("mwLinkErr").textContent = "Couldn't check: " + res.failed.map((f) => `${f.name} (${f.error})`).join(", ");
      }
      renderMwUnsure(res.unsure);
      HG.exercisesCache = [];
    } catch (err) {
      HG.$("mwLinkOk").textContent = "";
      HG.$("mwLinkErr").textContent = err.message;
    } finally {
      btn.disabled = false;
      loadMwStatusQuiet();
    }
  });

  HG.$("mwSavePicksBtn").addEventListener("click", async () => {
    const rows = [...document.querySelectorAll("#mwUnsureList .mw-unsure")];
    const picked = rows.filter((r) => r._mw.sel.value);
    if (!picked.length) return;
    const btn = HG.$("mwSavePicksBtn");
    btn.disabled = true;
    HG.$("mwLinkErr").textContent = "";
    try {
      const res = await HG.api("api/admin/musclewiki/apply", {
        method: "POST",
        body: { links: picked.map((r) => ({ exercise_id: Number(r.dataset.exerciseId), musclewiki_id: Number(r._mw.sel.value) })) },
      });
      let saved = 0;
      for (const item of res.results) {
        const row = rows.find((r) => Number(r.dataset.exerciseId) === item.exercise_id);
        if (!row) continue;
        if (item.ok) {
          saved += 1;
          row.remove();
        } else {
          row._mw.result.className = "err";
          row._mw.result.textContent = item.error;
        }
      }
      HG.$("mwLinkOk").textContent = `Saved ${saved} link(s).`;
      HG.$("mwSavePicksBtn").hidden = !document.querySelector("#mwUnsureList .mw-unsure");
      HG.exercisesCache = [];
    } catch (err) {
      HG.$("mwLinkErr").textContent = err.message;
    } finally {
      btn.disabled = false;
      loadMwStatusQuiet();
    }
  });
})();
