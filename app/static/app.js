(() => {
  const $ = (id) => document.getElementById(id);

  let currentUser = null;
  let isOutside = false;
  let inviteCodeFromUrl = new URLSearchParams(window.location.search).get("invite") || "";

  async function api(path, opts = {}) {
    const init = {
      method: opts.method || "GET",
      headers: {},
      credentials: "same-origin",
    };
    if (opts.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, init);
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function showOnly(viewId) {
    for (const id of ["setupView", "loginView", "signupView", "appView"]) {
      $(id).hidden = id !== viewId;
    }
  }

  function fmtSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function inviteBaseUrl(publicUrl) {
    if (publicUrl) return publicUrl;
    const base = window.location.origin + window.location.pathname;
    return base.endsWith("/") ? base : base + "/";
  }

  function copyText(text, btn) {
    navigator.clipboard?.writeText(text).then(() => {
      if (!btn) return;
      const prev = btn.textContent;
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = prev; }, 1400);
    });
  }

  // Password show/hide toggles
  document.querySelectorAll(".pwtoggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = $(btn.dataset.for);
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      btn.textContent = show ? "Hide" : "Show";
    });
  });

  async function loadSession() {
    const info = await api("api/session");
    isOutside = !!info.outside;

    if (info.needs_setup) {
      showOnly("setupView");
      $("setupOutsideWarn").hidden = !isOutside;
      $("setupForm").hidden = isOutside;
      return;
    }

    if (!info.signed_in) {
      currentUser = null;
      if (inviteCodeFromUrl) {
        showOnly("signupView");
      } else {
        showOnly("loginView");
      }
      return;
    }

    currentUser = info.user;
    renderApp();
  }

  function renderApp() {
    showOnly("appView");
    $("userBadge").textContent = currentUser.admin
      ? `${currentUser.display_name} · Admin`
      : currentUser.display_name;
    $("dashUser").textContent = currentUser.display_name;
    $("dashRole").textContent = currentUser.admin ? "Admin" : "User";

    const pill = $("connectionPill");
    pill.textContent = isOutside ? "External HTTPS" : "Home Network";
    pill.classList.toggle("outside", isOutside);

    document.querySelectorAll(".admin-only").forEach((el) => {
      el.hidden = !currentUser.admin;
    });
  }

  // First-run setup
  $("setupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("setupErr").textContent = "";
    const username = $("setupUser").value.trim();
    const password = $("setupPw").value;
    const pw2 = $("setupPw2").value;
    if (password !== pw2) {
      $("setupErr").textContent = "Passwords do not match.";
      return;
    }
    try {
      await api("api/setup", { method: "POST", body: { username, password } });
      $("setupForm").reset();
      await loadSession();
    } catch (err) {
      $("setupErr").textContent = err.message;
    }
  });

  // Login
  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("loginErr").textContent = "";
    try {
      await api("api/login", {
        method: "POST",
        body: { username: $("loginUser").value.trim(), password: $("loginPw").value },
      });
      $("loginForm").reset();
      await loadSession();
    } catch (err) {
      $("loginErr").textContent = err.message;
    }
  });

  // Invite signup
  $("signupForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("signupErr").textContent = "";
    try {
      await api("api/signup", {
        method: "POST",
        body: {
          code: inviteCodeFromUrl,
          username: $("signupUser").value.trim(),
          password: $("signupPw").value,
        },
      });
      inviteCodeFromUrl = "";
      window.history.replaceState({}, "", window.location.pathname);
      $("signupForm").reset();
      await loadSession();
    } catch (err) {
      $("signupErr").textContent = err.message;
    }
  });

  $("backToLoginBtn").addEventListener("click", () => {
    inviteCodeFromUrl = "";
    window.history.replaceState({}, "", window.location.pathname);
    showOnly("loginView");
  });

  // Settings modal
  function openSettings() {
    $("settingsModal").hidden = false;
    selectTab("account");
  }

  function closeSettings() {
    $("settingsModal").hidden = true;
    $("tempSecretBox").hidden = true;
    $("pwErr").textContent = "";
    $("pwOk").textContent = "";
  }

  function selectTab(name) {
    document.querySelectorAll("#settingsTabs .tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.tab === name);
    });
    for (const pane of ["account", "users", "backups"]) {
      $(`pane-${pane}`).hidden = pane !== name;
    }
    if (name === "users" && currentUser?.admin) {
      loadUsersAndInvites();
    }
    if (name === "backups" && currentUser?.admin) {
      loadBackups();
    }
  }

  $("settingsBtn").addEventListener("click", openSettings);
  $("closeSettingsBtn").addEventListener("click", closeSettings);
  $("settingsModal").addEventListener("click", (e) => {
    if (e.target === $("settingsModal")) closeSettings();
  });
  document.querySelectorAll("#settingsTabs .tab").forEach((btn) => {
    btn.addEventListener("click", () => selectTab(btn.dataset.tab));
  });

  // Account tab
  $("pwForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("pwErr").textContent = "";
    $("pwOk").textContent = "";
    try {
      await api("api/account/password", {
        method: "POST",
        body: { current: $("curPw").value, password: $("newPw").value },
      });
      $("pwForm").reset();
      $("pwOk").textContent = "Password updated.";
    } catch (err) {
      $("pwErr").textContent = err.message;
    }
  });

  $("logoutBtn").addEventListener("click", async () => {
    await api("api/logout", { method: "POST" });
    closeSettings();
    await loadSession();
  });

  // Admin: Users & Invites
  function showTempSecret(label, value) {
    $("tempSecretLabel").textContent = label;
    $("tempSecretVal").textContent = value;
    $("tempSecretBox").hidden = false;
  }

  $("copyTempSecretBtn").addEventListener("click", () => {
    copyText($("tempSecretVal").textContent, $("copyTempSecretBtn"));
  });

  async function loadUsersAndInvites() {
    const [users, invData] = await Promise.all([
      api("api/admin/users"),
      api("api/admin/invites"),
    ]);

    const uList = $("usersList");
    uList.innerHTML = "";
    for (const u of users) {
      const row = document.createElement("div");
      row.className = "list-item";
      const info = document.createElement("div");
      info.className = "info";
      info.innerHTML = `<strong>${escapeHtml(u.display_name)}${u.admin ? '<span class="pill">Admin</span>' : ""}</strong>
        <span class="muted small">Created ${escapeHtml((u.created_at || "").slice(0, 10))}</span>`;
      row.appendChild(info);

      if (!u.admin) {
        const acts = document.createElement("div");
        acts.className = "actions";

        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.className = "btn small-btn";
        resetBtn.textContent = "Reset Password";
        resetBtn.addEventListener("click", async () => {
          if (!confirm(`Reset password for ${u.display_name}?`)) return;
          const res = await api(`api/admin/users/${u.id}/reset-password`, { method: "POST" });
          showTempSecret(`New temporary password for ${u.display_name}`, res.password);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn danger small-btn";
        delBtn.textContent = "Remove";
        delBtn.addEventListener("click", async () => {
          if (!confirm(`Remove account "${u.display_name}"?`)) return;
          await api(`api/admin/users/${u.id}`, { method: "DELETE" });
          await loadUsersAndInvites();
        });

        acts.append(resetBtn, delBtn);
        row.appendChild(acts);
      }
      uList.appendChild(row);
    }

    const iList = $("invitesList");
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
          <code>${escapeHtml(url)}</code>
          <span class="muted small">Expires ${escapeHtml((inv.expires_at || "").slice(0, 10))}</span>
        </div>`;
        const acts = document.createElement("div");
        acts.className = "actions";

        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn small-btn";
        copyBtn.textContent = "Copy Link";
        copyBtn.addEventListener("click", () => copyText(url, copyBtn));

        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "btn danger small-btn";
        cancelBtn.textContent = "Cancel";
        cancelBtn.addEventListener("click", async () => {
          await api(`api/admin/invites/${encodeURIComponent(inv.code)}`, { method: "DELETE" });
          await loadUsersAndInvites();
        });

        acts.append(copyBtn, cancelBtn);
        row.appendChild(acts);
        iList.appendChild(row);
      }
    }
  }

  $("createUserForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("createUserErr").textContent = "";
    try {
      const res = await api("api/admin/users", {
        method: "POST",
        body: {
          username: $("newUserName").value.trim(),
          password: $("newUserPw").value,
        },
      });
      $("createUserForm").reset();
      if (res.password) {
        showTempSecret(`Temporary password for ${res.user.display_name}`, res.password);
      }
      await loadUsersAndInvites();
    } catch (err) {
      $("createUserErr").textContent = err.message;
    }
  });

  $("createInviteBtn").addEventListener("click", async () => {
    const res = await api("api/admin/invites", { method: "POST" });
    const url = `${inviteBaseUrl(res.public_url)}?invite=${encodeURIComponent(res.code)}`;
    showTempSecret("New invite link (valid 7 days)", url);
    await loadUsersAndInvites();
  });

  // Admin: Backups
  async function loadBackups() {
    $("backupErr").textContent = "";
    const data = await api("api/admin/backups");
    const list = $("backupsList");
    list.innerHTML = "";
    if (!data.backups.length) {
      list.innerHTML = '<div class="muted small">No backups yet.</div>';
      return;
    }
    for (const b of data.backups) {
      const row = document.createElement("div");
      row.className = "list-item";
      row.innerHTML = `<div class="info">
        <strong>${escapeHtml(b.name)}</strong>
        <span class="muted small">${escapeHtml(b.kind)} · ${fmtSize(b.size)} · ${escapeHtml(b.modified.replace("T", " "))}</span>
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
          if (!confirm(`Restore gym data from ${b.name}? (A safety backup will be taken first; accounts are preserved.)`)) return;
          $("backupErr").textContent = "";
          $("backupOk").textContent = "";
          try {
            const res = await api(`api/admin/backups/${encodeURIComponent(b.name)}/restore`, { method: "POST" });
            $("backupOk").textContent = `Restored ${res.restored_files} file(s). Safety backup: ${res.safety_backup}`;
            await loadBackups();
          } catch (err) {
            $("backupErr").textContent = err.message;
          }
        });
        acts.append(dl, restoreBtn);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn danger small-btn";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        if (!confirm(`Delete backup ${b.name}?`)) return;
        await api(`api/admin/backups/${encodeURIComponent(b.name)}`, { method: "DELETE" });
        await loadBackups();
      });

      acts.append(delBtn);
      row.appendChild(acts);
      list.appendChild(row);
    }
  }

  $("createBackupBtn").addEventListener("click", async () => {
    $("backupErr").textContent = "";
    $("backupOk").textContent = "";
    try {
      const res = await api("api/admin/backups", { method: "POST" });
      $("backupOk").textContent = `Created ${res.name}`;
      await loadBackups();
    } catch (err) {
      $("backupErr").textContent = err.message;
    }
  });

  function escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  loadSession().catch((err) => {
    console.error(err);
  });
})();
