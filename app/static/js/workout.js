(() => {
  const HG = window.HG;
  let activeSession = null;
  let activeExIndex = 0;
  let workoutSubView = "overview"; // "overview" | "exercise"
  let hrEnabled = false;
  let elapsedTimer = null;
  let restRemaining = 0;
  let restEndMs = 0;
  let restPausedRemaining = 0;
  let restTimer = null;
  let activeHoldTimer = null;
  const setSaveQueues = new Map();
  const expandedSetIds = new Set();
  let workoutWantsWakeLock = false;

  // Keep the screen awake during an active, unpaused workout (device-local preference)
  function syncWorkoutWakeLock(want) {
    workoutWantsWakeLock = Boolean(want);
    if (HG.wakeLock) HG.wakeLock.set("workout", workoutWantsWakeLock && HG.wakeLock.isEnabled());
  }
  HG.refreshWorkoutWakeLock = () => syncWorkoutWakeLock(workoutWantsWakeLock);

  function workoutPref(key, fallback) {
    return HG.workoutPrefs ? HG.workoutPrefs.get(key) : fallback;
  }

  function playRestChime(prefKey = "restAlertsEnabled") {
    if (!workoutPref(prefKey, true)) return;
    try {
      if (navigator.vibrate) navigator.vibrate([160, 80, 160]);
    } catch (_) {}
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const now = ctx.currentTime;
      [880, 1174.66].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.16);
        gain.gain.setValueAtTime(0.001, now + i * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.16 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.16 + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.16);
        osc.stop(now + i * 0.16 + 0.24);
      });
      setTimeout(() => { try { ctx.close(); } catch (_) {} }, 600);
    } catch (_) {}
  }

  // A set can only be marked done with a positive rep (or hold-seconds) count.
  function hasValidReps(raw) {
    if (raw === "" || raw == null) return false;
    const n = parseInt(raw, 10);
    return Number.isFinite(n) && n > 0;
  }

  function flagMissingReps(inp) {
    if (!inp) return;
    inp.classList.remove("reps-missing");
    void inp.offsetWidth; // restart the shake animation
    inp.classList.add("reps-missing");
    inp.addEventListener("input", () => inp.classList.remove("reps-missing"), { once: true });
    inp.focus();
    try { if (navigator.vibrate) navigator.vibrate(60); } catch (_) {}
  }

  // Persistent workout notification: current set while lifting, rest end time while resting
  function syncWorkoutNotification(alert = false) {
    const wn = HG.workoutNotify;
    if (!wn || !wn.isEnabled()) return;
    const s = activeSession;
    if (!s || !s.exercises || !s.exercises.length) {
      wn.clear();
      return;
    }
    const ex = s.exercises[Math.min(Math.max(activeExIndex, 0), s.exercises.length - 1)];
    const working = (ex.sets || []).filter((st) => !st.is_warmup);
    const doneSets = working.filter((st) => isSetComplete(ex, st));
    const nextIdx = working.findIndex((st) => !isSetComplete(ex, st));
    const setLabel = nextIdx >= 0
      ? `Set ${nextIdx + 1} of ${working.length}`
      : `${working.length} of ${working.length} done`;
    const lastDone = doneSets[doneSets.length - 1];
    const lastLine = lastDone ? `Last: ${formatCompletedSetSummary(ex, lastDone)}` : "";
    const exLine = `${ex.exercise_name} · ${setLabel}`;

    if (s.is_paused) {
      wn.show({ title: "Workout paused", body: exLine });
    } else if (isSessionComplete(s)) {
      wn.show({ title: "All sets done", body: "Tap to finish your workout", alert });
    } else if (restEndMs > 0 || restPausedRemaining > 0) {
      const ends = new Date(restEndMs || Date.now() + restPausedRemaining * 1000)
        .toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      wn.show({
        title: `Rest · ends ${ends}`,
        body: `Next: ${exLine}`,
        actions: [
          { action: "add15", title: "+15s" },
          { action: "skip", title: "Skip" },
        ],
      });
    } else {
      wn.show({ title: exLine, body: lastLine, alert });
    }
  }
  HG.refreshWorkoutNotification = () => syncWorkoutNotification();

  if (HG.workoutNotify) {
    HG.workoutNotify.onAction((action) => {
      if (action === "skip") stopRestTimer();
      else if (action === "add15") HG.$("restAdd15").click();
    });
  }

  function isSetComplete(ex, st) {
    return ex.laterality === "unilateral" ? Boolean(st.left_done && st.right_done) : Boolean(st.done);
  }

  function isExerciseComplete(ex) {
    return ex.sets.length > 0 && ex.sets.every((st) => isSetComplete(ex, st));
  }

  function isSessionComplete(session) {
    return Boolean(session && session.exercises && session.exercises.length > 0 && session.exercises.every(isExerciseComplete));
  }

  function queueSetPatch(sessionId, st, buildBody) {
    const prev = setSaveQueues.get(st.id) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const res = await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, {
          method: "PATCH",
          body: buildBody(),
        });
        st.volume_lb = res.volume_lb;
        if (res.weight_lb !== undefined) st.weight_lb = res.weight_lb;
        if (res.left_weight_lb !== undefined) st.left_weight_lb = res.left_weight_lb;
        if (res.right_weight_lb !== undefined) st.right_weight_lb = res.right_weight_lb;
        return res;
      });
    setSaveQueues.set(st.id, next);
    return next;
  }

  function autopopulateNextSet(sessionId, ex, completedSet) {
    if (!workoutPref("autoFillNextSet", true)) return;
    const idx = ex.sets.findIndex((x) => x.id === completedSet.id);
    if (idx < 0 || idx + 1 >= ex.sets.length) return;
    const nextSet = ex.sets[idx + 1];
    if (!nextSet || isSetComplete(ex, nextSet)) return;

    let changed = false;
    if (ex.laterality === "unilateral") {
      if (nextSet.left_reps != null || nextSet.right_reps != null) return;
      const copyIf = (field) => {
        const val = completedSet[field];
        if (val == null) return;
        if (!completedSet.is_warmup || nextSet[field] == null) {
          if (nextSet[field] !== val) {
            nextSet[field] = val;
            changed = true;
          }
        }
      };
      copyIf("left_weight_lb");
      copyIf("left_reps");
      copyIf("right_weight_lb");
      copyIf("right_reps");
      if (completedSet._usePlates != null && (!completedSet.is_warmup || nextSet._usePlates == null)) {
        nextSet._usePlates = completedSet._usePlates;
      }
      if (completedSet._plateCounts && (!completedSet.is_warmup || !nextSet._plateCounts)) {
        nextSet._plateCounts = { ...completedSet._plateCounts };
      }
      if (changed) {
        queueSetPatch(sessionId, nextSet, () => ({
          is_warmup: Boolean(nextSet.is_warmup),
          left_weight_lb: nextSet.left_weight_lb,
          left_reps: nextSet.left_reps,
          left_done: Boolean(nextSet.left_done),
          right_weight_lb: nextSet.right_weight_lb,
          right_reps: nextSet.right_reps,
          right_done: Boolean(nextSet.right_done),
          plate_counts: nextSet._plateCounts || null,
        }));
      }
    } else {
      if (nextSet.reps != null) return;
      const copyIf = (field) => {
        const val = completedSet[field];
        if (val == null) return;
        if (!completedSet.is_warmup || nextSet[field] == null) {
          if (nextSet[field] !== val) {
            nextSet[field] = val;
            changed = true;
          }
        }
      };
      copyIf("weight_lb");
      copyIf("reps");
      if (completedSet._usePlates != null && (!completedSet.is_warmup || nextSet._usePlates == null)) {
        nextSet._usePlates = completedSet._usePlates;
      }
      if (completedSet._plateCounts && (!completedSet.is_warmup || !nextSet._plateCounts)) {
        nextSet._plateCounts = { ...completedSet._plateCounts };
      }
      if (changed) {
        queueSetPatch(sessionId, nextSet, () => ({
          is_warmup: Boolean(nextSet.is_warmup),
          weight_lb: nextSet.weight_lb,
          reps: nextSet.reps,
          done: Boolean(nextSet.done),
          plate_counts: nextSet._plateCounts || null,
        }));
      }
    }
  }

  function firstIncompleteIndex(session) {
    const idx = (session.exercises || []).findIndex((ex) => !isExerciseComplete(ex));
    return idx >= 0 ? idx : 0;
  }

  async function flushSetSaves() {
    if (!setSaveQueues.size) return;
    await Promise.allSettled([...setSaveQueues.values()]);
  }

  function stopHoldTimer() {
    if (activeHoldTimer) {
      clearInterval(activeHoldTimer.intervalId);
      if (activeHoldTimer.btn) {
        activeHoldTimer.btn.classList.remove("running");
        activeHoldTimer.btn.textContent = "⏱";
      }
      activeHoldTimer = null;
    }
  }

  function commitActiveHoldTimer(btn = null) {
    if (!activeHoldTimer) return null;
    if (btn && activeHoldTimer.btn !== btn) return null;
    const { targetInput, startMs } = activeHoldTimer;
    const secs = Math.max(1, Math.round((Date.now() - startMs) / 1000));
    stopHoldTimer();
    if (targetInput) targetInput.value = String(secs);
    return secs;
  }

  function stopElapsedClock() {
    if (elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  function startRestTimer(seconds) {
    const sec = Math.max(0, parseInt(seconds, 10) || 0);
    if (!sec) return;
    restPausedRemaining = 0;
    restRemaining = sec;
    restEndMs = Date.now() + sec * 1000;
    HG.$("restBar").hidden = false;
    HG.$("restClock").textContent = HG.fmtClock(restRemaining);
    if (restTimer) clearInterval(restTimer);
    restTimer = setInterval(() => {
      restRemaining = Math.max(0, Math.ceil((restEndMs - Date.now()) / 1000));
      if (restRemaining <= 0) {
        stopRestTimer(true);
        playRestChime();
      } else {
        HG.$("restClock").textContent = HG.fmtClock(restRemaining);
      }
    }, 500);
    syncWorkoutNotification();
  }

  function pauseRestTimer() {
    if (!restTimer) return;
    restPausedRemaining = Math.max(0, Math.ceil((restEndMs - Date.now()) / 1000));
    clearInterval(restTimer);
    restTimer = null;
    if (restPausedRemaining > 0) {
      HG.$("restClock").textContent = `${HG.fmtClock(restPausedRemaining)} (Paused)`;
    } else {
      stopRestTimer();
    }
  }

  function resumeRestTimer() {
    if (restPausedRemaining > 0) {
      const rem = restPausedRemaining;
      restPausedRemaining = 0;
      startRestTimer(rem);
    }
  }

  function stopRestTimer(finished = false) {
    const wasResting = restEndMs > 0 || restPausedRemaining > 0;
    if (restTimer) {
      clearInterval(restTimer);
      restTimer = null;
    }
    restRemaining = 0;
    restEndMs = 0;
    restPausedRemaining = 0;
    HG.$("restBar").hidden = true;
    if (wasResting) syncWorkoutNotification(finished === true);
  }

  HG.$("restAdd15").addEventListener("click", () => {
    if (restPausedRemaining > 0) {
      restPausedRemaining += 15;
      HG.$("restClock").textContent = `${HG.fmtClock(restPausedRemaining)} (Paused)`;
    } else if (restEndMs > 0) {
      restEndMs += 15000;
      restRemaining = Math.max(0, Math.ceil((restEndMs - Date.now()) / 1000));
      HG.$("restClock").textContent = HG.fmtClock(restRemaining);
    }
    syncWorkoutNotification();
  });
  HG.$("restSkip").addEventListener("click", () => stopRestTimer());

  async function renderWorkoutView() {
    const root = HG.$("view-workout");
    stopElapsedClock();

    const data = await HG.api("api/sessions/active");
    const prevId = activeSession?.id;
    activeSession = data.active;
    if (activeSession) activeSession._syncedAtMs = Date.now();
    if (activeSession) {
      const [, hrProf] = await Promise.all([
        HG.ensureEquipment(),
        HG.ensureHrProfile ? HG.ensureHrProfile() : Promise.resolve({ hr_enabled: false }),
      ]);
      hrEnabled = Boolean(hrProf && hrProf.hr_enabled);
      if (activeSession.id !== prevId) {
        activeExIndex = firstIncompleteIndex(activeSession);
        workoutSubView = "overview";
        expandedSetIds.clear();
      } else if (activeExIndex >= activeSession.exercises.length) {
        activeExIndex = Math.max(0, activeSession.exercises.length - 1);
      }
      if (!activeSession.exercises.length) {
        workoutSubView = "overview";
      }
      renderActiveSession(root);
    } else {
      activeExIndex = 0;
      workoutSubView = "overview";
      expandedSetIds.clear();
      syncWorkoutWakeLock(false);
      if (HG.workoutNotify) HG.workoutNotify.clear();
      if (HG.hrm) await HG.hrm.unbindSession(true);
      await HG.renderStartView(root);
    }
  }

  function countExWorkingSets(ex) {
    let done = 0;
    let total = 0;
    for (const st of ex?.sets || []) {
      if (st.is_warmup) continue;
      total += 1;
      if (isSetComplete(ex, st)) done += 1;
    }
    return { done, total };
  }

  function syncLiveHrBadges() {
    if (!HG.hrm) return;
    const st = HG.hrm.getState();
    const ovBtn = HG.$("ovHrmBtn");
    if (ovBtn) {
      if (st.status === "connected") {
        ovBtn.className = "hr-pill connected";
        ovBtn.style.setProperty("--hr-color", st.zoneColor);
        ovBtn.innerHTML = st.bpm != null
          ? `<span class="hr-heart" aria-hidden="true">♥</span> <strong>${st.bpm}</strong>${st.zone ? `<span class="hr-z-tag">Z${st.zone}</span>` : ""}`
          : `<span class="hr-heart" aria-hidden="true">♥</span> ${st.contactLost ? "No contact" : "--"}`;
        ovBtn.title = `${st.deviceName || "HRM"} — tap to disconnect`;
      } else if (st.status === "connecting" || st.status === "reconnecting") {
        ovBtn.className = "hr-pill reconnecting";
        ovBtn.style.removeProperty("--hr-color");
        ovBtn.innerHTML = `<span class="hr-heart" aria-hidden="true">♥</span> ${st.status === "connecting" ? "Connecting..." : "Reconnecting..."}`;
        ovBtn.title = "Tap to cancel";
      } else {
        ovBtn.className = "hr-pill";
        ovBtn.style.removeProperty("--hr-color");
        ovBtn.innerHTML = `<span class="hr-heart" aria-hidden="true">♥</span> Connect HRM`;
        ovBtn.title = "Connect Bluetooth heart rate monitor";
      }
    }
    const focusEl = HG.$("focusHrBadge");
    if (focusEl) {
      if (st.status === "connected" || st.status === "reconnecting") {
        focusEl.hidden = false;
        focusEl.style.setProperty("--hr-color", st.status === "connected" ? st.zoneColor : "#f59e0b");
        focusEl.innerHTML = st.status === "connected"
          ? `<span class="hr-heart" aria-hidden="true">♥</span> <strong>${st.bpm != null ? st.bpm : "--"}</strong>${st.bpm != null && st.zone ? `<span class="hr-z-tag">Z${st.zone}</span>` : ""}`
          : `<span class="hr-heart" aria-hidden="true">♥</span> …`;
      } else {
        focusEl.hidden = true;
      }
    }
  }

  if (HG.hrm) {
    HG.hrm.subscribe(syncLiveHrBadges);
  }

  function renderActiveSession(root) {
    stopElapsedClock();
    stopHoldTimer();
    const s = activeSession;
    if (!s._syncedAtMs) s._syncedAtMs = Date.now();
    const baseElapsed = Number(s.elapsed_sec || 0);
    const syncedAtMs = s._syncedAtMs;
    const isPaused = Boolean(s.is_paused);

    const getElapsed = () => {
      const extra = isPaused ? 0 : Math.max(0, Math.floor((Date.now() - syncedAtMs) / 1000));
      return baseElapsed + extra;
    };

    if (HG.hrm && hrEnabled) {
      HG.hrm.bindSession(s.id, getElapsed, () => Boolean(activeSession?.is_paused));
    }
    syncWorkoutWakeLock(!isPaused);

    if (!s.exercises.length) {
      workoutSubView = "overview";
    }
    if (activeExIndex < 0) activeExIndex = 0;
    if (activeExIndex >= s.exercises.length) activeExIndex = Math.max(0, s.exercises.length - 1);

    if (workoutSubView === "exercise") {
      renderExerciseFocusView(root, s, isPaused);
    } else {
      renderOverviewView(root, s, isPaused);
    }

    syncLiveHrBadges();
    syncWorkoutNotification();

    const tick = () => {
      const el = HG.$("liveElapsed");
      if (!el) return stopElapsedClock();
      el.textContent = HG.fmtDuration(getElapsed());
    };
    tick();
    if (!isPaused) {
      elapsedTimer = setInterval(tick, 1000);
    }
  }

  function renderOverviewView(root, s, isPaused) {
    const liveSetCounts = countWorkingSets(s);
    const hasLiveVol = Number(s.total_volume_lb || 0) > 0;
    const pct = liveSetCounts.total > 0 ? Math.min(100, Math.round((liveSetCounts.done / liveSetCounts.total) * 100)) : 0;

    const showHrm = hrEnabled && HG.hrm && HG.hrm.isSupported();
    root.innerHTML = `
      <div class="session-banner${isPaused ? " paused" : ""}">
        <div class="session-banner-top">
          <div class="session-banner-title">
            ${isPaused ? '<span class="pill amber">PAUSED</span>' : '<span class="pill">LIVE</span>'}
            <strong>${HG.escapeHtml(s.title)}</strong>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
            ${showHrm ? '<button type="button" class="hr-pill" id="ovHrmBtn"><span class="hr-heart" aria-hidden="true">♥</span> Connect HRM</button>' : ""}
            <strong class="session-clock" id="liveElapsed">00:00</strong>
          </div>
        </div>
        <div class="session-stats">
          <span>Sets: <strong id="liveSets">${liveSetCounts.done} / ${liveSetCounts.total}</strong></span>
          <span id="liveVolumeWrap"${hasLiveVol ? "" : " hidden"}>Volume: <strong id="liveVolume">${HG.fmtVolume(s.total_volume_lb)}</strong></span>
        </div>
        <div class="session-progress" aria-hidden="true">
          <div class="session-progress-fill" style="width:${pct}%"></div>
        </div>
        <div class="session-banner-actions">
          <button type="button" class="btn small-btn" id="addSessionExBtn">+ Add Exercise</button>
          <button type="button" class="btn ${isPaused ? "blue" : ""} small-btn" id="pauseSessionBtn">${isPaused ? "Resume" : "Pause"}</button>
          <button type="button" class="btn primary small-btn" id="endSessionBtn">End Session</button>
          <button type="button" class="btn danger small-btn" id="cancelSessionBtn">Discard</button>
        </div>
      </div>
      <div id="sessionOverviewList" class="ov-list"></div>
    `;

    const ovHrmBtn = HG.$("ovHrmBtn");
    if (ovHrmBtn && HG.hrm) {
      ovHrmBtn.addEventListener("click", async () => {
        const st = HG.hrm.getState();
        if (st.status === "connected" || st.status === "reconnecting") {
          if (await HG.confirmDialog(`Disconnect ${st.deviceName || "heart rate monitor"}?`, { title: "Disconnect HRM", confirmLabel: "Disconnect" })) {
            await HG.hrm.disconnect();
          }
        } else if (st.status === "disconnected") {
          await HG.hrm.connect();
        }
      });
    }

    HG.$("addSessionExBtn").addEventListener("click", openAddExerciseModal);
    HG.$("pauseSessionBtn").addEventListener("click", async () => {
      await flushSetSaves();
      if (HG.hrm) await HG.hrm.flush();
      const action = s.is_paused ? "resume" : "pause";
      activeSession = await HG.api(`api/sessions/${s.id}/${action}`, { method: "POST" });
      activeSession._syncedAtMs = Date.now();
      if (action === "pause") pauseRestTimer();
      else resumeRestTimer();
      if (HG.hrm) HG.hrm.syncWakeLock();
      renderActiveSession(root);
    });
    HG.$("endSessionBtn").addEventListener("click", () => handleEndSession());
    HG.$("cancelSessionBtn").addEventListener("click", async () => {
      if (!(await HG.confirmDialog("Discard this in-progress workout session? All logged sets in this session will be lost.", { title: "Discard Session", confirmLabel: "Discard", danger: true }))) return;
      if (HG.hrm) {
        await HG.hrm.unbindSession(true);
        await HG.hrm.disconnect();
      }
      await HG.api(`api/sessions/${s.id}`, { method: "DELETE" });
      stopElapsedClock();
      stopRestTimer();
      await renderWorkoutView();
    });

    const listEl = HG.$("sessionOverviewList");
    if (!s.exercises.length) {
      listEl.innerHTML = '<div class="card"><p class="muted">No exercises yet. Tap <strong>+ Add Exercise</strong> to start logging.</p></div>';
      return;
    }

    const openExercise = (idx) => {
      activeExIndex = idx;
      workoutSubView = "exercise";
      expandedSetIds.clear();
      renderActiveSession(root);
      window.scrollTo({ top: 0, behavior: "instant" });
    };

    const buildRowContent = (ex, idx) => {
      const done = isExerciseComplete(ex);
      const counts = countExWorkingSets(ex);
      const isCurrent = idx === activeExIndex && !done;
      const badgeHtml = done
        ? `<span class="pill">✓ ${counts.done}/${counts.total}</span>`
        : `<span class="ov-progress${isCurrent || counts.done > 0 ? " active" : ""}">${counts.done}/${counts.total}</span>`;
      return `
        <div class="ov-row-main">
          <div class="ov-row-title">${HG.escapeHtml(ex.exercise_name)}</div>
        </div>
        <div class="ov-row-right">
          ${badgeHtml}
          <span class="ov-chev" aria-hidden="true">›</span>
        </div>
      `;
    };

    const renderedIndices = new Set();
    s.exercises.forEach((item, i) => {
      if (renderedIndices.has(i)) return;
      const grp = getGroupInfo(s, i);
      if (grp) {
        const box = document.createElement("div");
        box.className = "ov-group";
        const hdr = document.createElement("div");
        hdr.className = "ov-group-head";
        hdr.innerHTML = `
          <span class="pill blue">${HG.escapeHtml(grp.label)}</span>
          <span class="muted small">${grp.totalRounds} round${grp.totalRounds === 1 ? "" : "s"}</span>
        `;
        box.appendChild(hdr);
        grp.indices.forEach((gIdx) => {
          renderedIndices.add(gIdx);
          const gEx = s.exercises[gIdx];
          const done = isExerciseComplete(gEx);
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ov-group-row" + (done ? " done" : (gIdx === activeExIndex ? " current" : ""));
          btn.innerHTML = buildRowContent(gEx, gIdx);
          btn.addEventListener("click", () => openExercise(gIdx));
          box.appendChild(btn);
        });
        listEl.appendChild(box);
      } else {
        renderedIndices.add(i);
        const done = isExerciseComplete(item);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ov-row" + (done ? " done" : (i === activeExIndex ? " current" : ""));
        btn.innerHTML = buildRowContent(item, i);
        btn.addEventListener("click", () => openExercise(i));
        listEl.appendChild(btn);
      }
    });
  }

  function renderExerciseFocusView(root, s, isPaused) {
    const totalEx = s.exercises.length;
    const ex = s.exercises[activeExIndex];

    root.innerHTML = `
      <div class="focus-topbar${isPaused ? " paused" : ""}">
        <button type="button" class="focus-back-btn" id="backToOverviewBtn">‹ Workout</button>
        <div class="focus-clock-wrap">
          <span class="focus-dot${isPaused ? " paused" : ""}" aria-hidden="true"></span>
          <strong class="focus-clock" id="liveElapsed">00:00</strong>
          ${hrEnabled ? '<span class="focus-hr-pill" id="focusHrBadge" hidden></span>' : ""}
          ${isPaused ? '<span class="pill amber" style="padding:1px 6px;font-size:0.68rem">PAUSED</span>' : ""}
        </div>
        <div class="focus-nav">
          <button type="button" class="btn small-btn focus-nav-btn" id="exPrevBtn" aria-label="Previous exercise" ${activeExIndex === 0 ? "disabled" : ""}>‹</button>
          <span class="focus-pos">${activeExIndex + 1}/${totalEx}</span>
          <button type="button" class="btn small-btn focus-nav-btn" id="exNextBtn" aria-label="Next exercise" ${activeExIndex >= totalEx - 1 ? "disabled" : ""}>›</button>
        </div>
      </div>
      <div id="sessionExercisesWrap"></div>
    `;

    HG.$("backToOverviewBtn").addEventListener("click", () => {
      workoutSubView = "overview";
      expandedSetIds.clear();
      renderActiveSession(root);
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    HG.$("exPrevBtn").addEventListener("click", () => {
      if (activeExIndex > 0) { activeExIndex -= 1; expandedSetIds.clear(); renderActiveSession(root); }
    });
    HG.$("exNextBtn").addEventListener("click", () => {
      if (activeExIndex < totalEx - 1) { activeExIndex += 1; expandedSetIds.clear(); renderActiveSession(root); }
    });

    const wrap = HG.$("sessionExercisesWrap");

    // Single focused exercise card with horizontal touch swipe support
    const stage = document.createElement("div");
    stage.className = "ex-slide-stage";
    let touchStartX = null;
    let touchStartY = null;
    stage.addEventListener("touchstart", (ev) => {
      if (ev.touches.length !== 1) return;
      touchStartX = ev.touches[0].clientX;
      touchStartY = ev.touches[0].clientY;
    }, { passive: true });
    stage.addEventListener("touchend", (ev) => {
      if (touchStartX === null || ev.changedTouches.length !== 1) return;
      const dx = ev.changedTouches[0].clientX - touchStartX;
      const dy = ev.changedTouches[0].clientY - touchStartY;
      touchStartX = null;
      touchStartY = null;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0 && activeExIndex < totalEx - 1) {
          activeExIndex += 1;
          expandedSetIds.clear();
          renderActiveSession(root);
        } else if (dx > 0 && activeExIndex > 0) {
          activeExIndex -= 1;
          expandedSetIds.clear();
          renderActiveSession(root);
        }
      }
    }, { passive: true });

    const card = document.createElement("div");
    card.className = "ex-card" + (ex.superset_group ? " superset" : "");

    const grp = getGroupInfo(s, activeExIndex);
    const grpBadge = grp
      ? `<span class="pill blue">${HG.escapeHtml(grp.label)}</span> <span class="pill muted-pill">Round ${grp.currentRound} of ${grp.totalRounds}</span> `
      : (ex.superset_group ? `<span class="pill blue">Superset ${HG.escapeHtml(ex.superset_group)}</span> ` : "");
    const lastText = formatLastHint(ex);
    card.innerHTML = `
      <div class="card-head" style="margin-bottom:4px;flex-wrap:nowrap;align-items:flex-start">
        <div style="min-width:0">
          ${grpBadge}<strong>${HG.escapeHtml(ex.exercise_name)}</strong>
          ${ex.exercise_url ? ` <a class="pill blue" href="${HG.escapeHtml(ex.exercise_url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">Link ↗</a>` : ""}
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          <button type="button" class="btn small-btn swap-ex-btn" title="Swap exercise">Swap</button>
          <button type="button" class="btn small-btn add-set-btn">${grp ? "+ Add Round" : "+ Add Set"}</button>
        </div>
      </div>
      ${ex.setup_equipment && ex.setup_equipment.length ? `<div class="workout-setup-pills">${ex.setup_equipment.map((n) => `<span class="pill muted-pill">${HG.escapeHtml(n)}</span>`).join("")}</div>` : ""}
      <div class="muted small" style="margin-bottom:${lastText ? "2px" : "8px"}">
        Target: ${ex.target_sets} sets × ${ex.target_rep_min === ex.target_rep_max ? ex.target_rep_min : `${ex.target_rep_min}-${ex.target_rep_max}`}${ex.load_type === "timed" ? "s hold" : " reps"} · Rest ${ex.target_rest_sec}s${grp ? " (end of round)" : ""}
      </div>
      ${lastText ? `<div class="muted small" style="margin-bottom:8px">Last time: ${HG.escapeHtml(lastText)}</div>` : ""}
      <div class="set-table"></div>
    `;

    card.querySelector(".swap-ex-btn").addEventListener("click", () => openSwapExerciseModal(ex));
    card.querySelector(".add-set-btn").addEventListener("click", async () => {
      await flushSetSaves();
      if (grp) {
        for (const idx of grp.indices) {
          const item = s.exercises[idx];
          activeSession = await HG.api(`api/sessions/${s.id}/exercises/${item.id}/sets`, { method: "POST" });
        }
      } else {
        activeSession = await HG.api(`api/sessions/${s.id}/exercises/${ex.id}/sets`, { method: "POST" });
      }
      activeSession._syncedAtMs = Date.now();
      renderActiveSession(root);
    });

    const table = card.querySelector(".set-table");
    const onSetStateChanged = (fromKeyboard = false, completedSet = null) => {
      const autoAdvance = workoutPref("autoAdvanceExercise", true);
      // Superset / Circuit round progression for working sets
      if (autoAdvance && completedSet && !completedSet.is_warmup) {
        const step = resolveGroupStep(s, activeExIndex);
        if (step && step.nextIndex >= 0 && step.nextIndex !== activeExIndex) {
          const targetIdx = step.nextIndex;
          const delay = step.shouldRest ? 450 : 320;
          setTimeout(() => {
            if (activeSession && activeSession.id === s.id) {
              activeExIndex = targetIdx;
              expandedSetIds.clear();
              renderActiveSession(root);
            }
          }, delay);
          return;
        }
      }
      if (isExerciseComplete(ex)) {
        if (autoAdvance) {
          const nextIdx = s.exercises.findIndex((item, i) => i > activeExIndex && !isExerciseComplete(item));
          const fallbackIdx = nextIdx >= 0 ? nextIdx : s.exercises.findIndex((item, i) => i !== activeExIndex && !isExerciseComplete(item));
          if (fallbackIdx >= 0) {
            setTimeout(() => {
              if (activeSession && activeSession.id === s.id && isExerciseComplete(ex)) {
                activeExIndex = fallbackIdx;
                expandedSetIds.clear();
                renderActiveSession(root);
              }
            }, 450);
            return;
          }
        }
        if (isSessionComplete(s)) {
          renderActiveSession(root);
          setTimeout(() => {
            if (activeSession && activeSession.id === s.id && isSessionComplete(activeSession)) {
              openFinishPromptModal();
            }
          }, 350);
          return;
        }
      }
      renderActiveSession(root);
      if (fromKeyboard) {
        setTimeout(() => {
          const newTop = HG.$("sessionExercisesWrap")?.querySelector(".set-row:not(.done-row)");
          if (!newTop) return;
          const w = newTop.querySelector(".w-inp, .lw");
          const r = newTop.querySelector(".r-inp, .lr");
          if (w && w.value === "") w.focus();
          else if (r) r.focus();
        }, 30);
      }
    };

    // Progressive set reveal: show all completed sets up to and including the active set,
    // without ever hiding already-completed sets if an earlier set is incomplete
    const firstIncSetIdx = ex.sets.findIndex((st) => !isSetComplete(ex, st));
    let lastDoneIdx = -1;
    ex.sets.forEach((st, i) => { if (isSetComplete(ex, st)) lastDoneIdx = i; });
    const visibleCount = firstIncSetIdx === -1
      ? ex.sets.length
      : Math.min(ex.sets.length, Math.max(firstIncSetIdx + 1, lastDoneIdx + 2));
    const visibleSets = ex.sets.slice(0, visibleCount);
    const workNumById = new Map();
    let wIdx = 0;
    for (const st of ex.sets) {
      if (!st.is_warmup) {
        wIdx += 1;
        workNumById.set(st.id, wIdx);
      }
    }
    for (const st of visibleSets.slice().reverse()) {
      table.appendChild(buildSetRow(s.id, ex, st, onSetStateChanged, workNumById.get(st.id) || null, wIdx));
    }
    stage.appendChild(card);
    wrap.appendChild(stage);
  }

  function getGroupInfo(session, exIndex) {
    if (!session || !session.exercises || exIndex < 0 || exIndex >= session.exercises.length) return null;
    const ex = session.exercises[exIndex];
    const tag = (ex.superset_group || "").trim().toUpperCase();
    if (!tag) return null;
    const indices = [];
    session.exercises.forEach((item, idx) => {
      if ((item.superset_group || "").trim().toUpperCase() === tag) indices.push(idx);
    });
    if (indices.length < 2) return null;
    const pos = indices.indexOf(exIndex);
    const workingCount = (item) => (item.sets || []).filter((st) => !st.is_warmup).length;
    const doneWorkingCount = (item) => (item.sets || []).filter((st) => !st.is_warmup && isSetComplete(item, st)).length;
    const totalRounds = Math.max(1, ...indices.map((i) => workingCount(session.exercises[i])));
    const curDone = doneWorkingCount(ex);
    const currentRound = Math.min(totalRounds, curDone + 1);
    const isCircuit = indices.length >= 3;
    return {
      tag,
      isCircuit,
      label: `${isCircuit ? "Circuit" : "Superset"} ${tag}`,
      indices,
      pos,
      totalStations: indices.length,
      totalRounds,
      currentRound,
    };
  }

  /**
   * Decide next exercise index & whether to trigger rest timer after completing a working set
   * in a Superset/Circuit group. Returns { nextIndex, shouldRest } or null if not in a group.
   */
  function resolveGroupStep(session, exIndex) {
    const g = getGroupInfo(session, exIndex);
    if (!g) return null;
    // 1. Mid-round: find next incomplete station after current position in the group
    for (let k = g.pos + 1; k < g.indices.length; k++) {
      const idx = g.indices[k];
      if (!isExerciseComplete(session.exercises[idx])) {
        return { nextIndex: idx, shouldRest: false };
      }
    }
    // 2. End of round: loop back to the first incomplete station in the group (with rest)
    for (let k = 0; k <= g.pos; k++) {
      const idx = g.indices[k];
      if (!isExerciseComplete(session.exercises[idx])) {
        return { nextIndex: idx, shouldRest: true };
      }
    }
    // 3. Entire group finished: rest and let normal next-exercise / session-complete logic run
    return { nextIndex: -1, shouldRest: true };
  }

  function formatLastHint(ex) {
    const lp = ex.last_performance;
    if (!lp || !lp.sets || !lp.sets.length) return "";
    const first = lp.sets[0];
    if (ex.load_type === "timed") {
      if (ex.laterality === "unilateral") {
        if (first.left_reps != null || first.right_reps != null) {
          return `${lp.date}: L ${HG.fmtDuration(first.left_reps ?? 0)} / R ${HG.fmtDuration(first.right_reps ?? 0)}`;
        }
      } else if (first.reps != null) {
        const w = first.weight_lb ? `+${first.weight_lb}lb · ` : "";
        return `${lp.date}: ${w}${HG.fmtDuration(first.reps)} (${lp.sets.length} sets)`;
      }
      return "";
    }
    if (ex.load_type !== "timed" && (ex.load_type === "bodyweight" || ex.equipment_category === "bodyweight")) {
      if (ex.laterality === "unilateral") {
        if (first.left_weight_lb != null || first.left_reps != null) {
          const lr = first.left_reps ?? 0;
          const rr = first.right_reps ?? 0;
          const lStr = first.left_weight_lb ? `+${first.left_weight_lb}lb×${lr}` : `${lr} ${lr === 1 ? "rep" : "reps"}`;
          const rStr = first.right_weight_lb ? `+${first.right_weight_lb}lb×${rr}` : `${rr} ${rr === 1 ? "rep" : "reps"}`;
          return `${lp.date}: L ${lStr} / R ${rStr}`;
        }
      } else if (first.weight_lb != null || first.reps != null) {
        const r = first.reps ?? 0;
        const setStr = first.weight_lb ? `+${first.weight_lb}lb × ${r}` : `${r} ${r === 1 ? "rep" : "reps"}`;
        return `${lp.date}: ${setStr} (${lp.sets.length} sets)`;
      }
      return "";
    }
    if (ex.laterality === "unilateral") {
      if (first.left_weight_lb != null || first.left_reps != null) {
        return `${lp.date}: L ${first.left_weight_lb ?? 0}lb×${first.left_reps ?? 0} / R ${first.right_weight_lb ?? 0}lb×${first.right_reps ?? 0}`;
      }
    } else if (first.weight_lb != null || first.reps != null) {
      return `${lp.date}: ${first.weight_lb ?? 0}lb × ${first.reps ?? 0} (${lp.sets.length} sets)`;
    }
    return "";
  }

  function countWorkingSets(session) {
    let done = 0;
    let total = 0;
    for (const ex of session?.exercises || []) {
      for (const st of ex.sets || []) {
        if (st.is_warmup) continue;
        total += 1;
        if (isSetComplete(ex, st)) done += 1;
      }
    }
    return { done, total };
  }

  function refreshVolumeDisplay() {
    let total = 0;
    for (const ex of activeSession.exercises) {
      for (const st of ex.sets) {
        total += Number(st.volume_lb || 0);
      }
    }
    activeSession.total_volume_lb = Math.round(total * 10) / 10;
    const setsEl = HG.$("liveSets");
    if (setsEl) {
      const c = countWorkingSets(activeSession);
      setsEl.textContent = `${c.done} / ${c.total}`;
    }
    const el = HG.$("liveVolume");
    if (el) el.textContent = HG.fmtVolume(activeSession.total_volume_lb);
    const wrap = HG.$("liveVolumeWrap");
    if (wrap) wrap.hidden = activeSession.total_volume_lb <= 0;
  }

  function bindHoldTimerBtn(btn, targetInput, targetMinSec, onFinish, onCommit = null) {
    if (!btn) return;
    btn.addEventListener("click", () => {
      if (activeHoldTimer && activeHoldTimer.btn === btn) {
        const secs = commitActiveHoldTimer(btn);
        if (secs != null) onFinish(secs);
        return;
      }
      stopHoldTimer();
      const startMs = Date.now();
      let chimed = false;
      btn.classList.add("running");
      btn.textContent = "⏹ 00:00";
      if (targetInput) targetInput.value = "0";
      const intervalId = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startMs) / 1000);
        btn.textContent = `⏹ ${HG.fmtClock(elapsed)}`;
        if (targetInput) targetInput.value = String(elapsed);
        if (!chimed && targetMinSec > 0 && elapsed >= targetMinSec) {
          chimed = true;
          playRestChime("timedAlertsEnabled");
        }
      }, 250);
      activeHoldTimer = { btn, targetInput, startMs, intervalId, onCommit: onCommit || onFinish };
    });
  }

  function formatCompletedSetSummary(ex, st, barW = 0) {
    const fmtReps = (n) => `${n} ${n === 1 ? "rep" : "reps"}`;
    const isTimed = ex.load_type === "timed";
    const isBodyweight = !isTimed && (ex.load_type === "bodyweight" || ex.equipment_category === "bodyweight");
    const effW = (w, done) => (w != null && w > 0 ? w : (done && barW > 0 ? barW : (w ?? 0)));

    if (isTimed) {
      if (ex.laterality === "unilateral") {
        const lw = st.left_weight_lb ? `+${st.left_weight_lb}lb · ` : "";
        const rw = st.right_weight_lb ? `+${st.right_weight_lb}lb · ` : "";
        return `L ${lw}${HG.fmtDuration(st.left_reps ?? 0)} · R ${rw}${HG.fmtDuration(st.right_reps ?? 0)}`;
      }
      const w = st.weight_lb ? `+${st.weight_lb}lb · ` : "";
      return `${w}${HG.fmtDuration(st.reps ?? 0)}`;
    }
    if (isBodyweight) {
      if (ex.laterality === "unilateral") {
        const lw = Number(st.left_weight_lb || 0);
        const rw = Number(st.right_weight_lb || 0);
        const lr = st.left_reps ?? 0;
        const rr = st.right_reps ?? 0;
        const lPart = lw > 0 ? `+${lw}lb×${lr}` : fmtReps(lr);
        const rPart = rw > 0 ? `+${rw}lb×${rr}` : fmtReps(rr);
        return `L ${lPart} · R ${rPart}`;
      }
      const w = Number(st.weight_lb || 0);
      const r = st.reps ?? 0;
      return w > 0 ? `+${w} lb × ${r}` : fmtReps(r);
    }
    if (ex.laterality === "unilateral") {
      const lw = effW(st.left_weight_lb, st.left_done);
      const rw = effW(st.right_weight_lb, st.right_done);
      const lr = st.left_reps ?? 0;
      const rr = st.right_reps ?? 0;
      if (lw === rw && lr === rr) {
        return `L/R ${lw} lb × ${lr}`;
      }
      return `L ${lw}lb×${lr} · R ${rw}lb×${rr}`;
    }
    const w = effW(st.weight_lb, st.done);
    return `${w} lb × ${st.reps ?? 0}`;
  }

  function buildSetRow(sessionId, ex, st, onCompleted, workNum = null, workTotal = null) {
    if (!st._plateCounts && st.plate_counts) st._plateCounts = { ...st.plate_counts };
    const row = document.createElement("div");
    const isTimed = ex.load_type === "timed";
    const hasAvailWeights = Array.isArray(ex.available_weights) && ex.available_weights.length > 0;
    const hasPlateOption = !isTimed && ex.plate_bar_weight_lb != null;
    const canToggleFwPlates = hasPlateOption && hasAvailWeights;
    const useFwPlates = hasPlateOption && (st._usePlates != null ? Boolean(st._usePlates) : Boolean(ex.default_plate_mode));
    const isBodyweight = !isTimed && !hasAvailWeights && !hasPlateOption && (ex.load_type === "bodyweight" || ex.equipment_category === "bodyweight");
    const hideWeight = isBodyweight || (isTimed && !hasAvailWeights && ex.equipment_category === "bodyweight");
    const isBarbell = !isTimed && ex.bar_weight_lb != null && Number(ex.bar_weight_lb) > 0;
    let barW = isBarbell ? Number(ex.bar_weight_lb) : (useFwPlates ? Math.max(0, Number(ex.plate_bar_weight_lb) || 0) : 0);
    const hasBasePlateMode = isBarbell || useFwPlates;
    const pickerKind = hasBasePlateMode ? "barbell" : "pin";
    const totalLabel = useFwPlates && ex.load_type === "per_hand" ? "Per hand" : "Total";
    const noWeightReq = isBodyweight || isTimed || hasBasePlateMode;
    const toPlatesVal = (totalW, isDone) => {
      if (totalW == null) return "";
      const p = Math.round(Math.max(0, Number(totalW) - barW) * 10) / 10;
      return p === 0 && !isDone ? "" : String(p);
    };
    const fromPlatesVal = (raw) => {
      const p = raw === "" ? 0 : Math.max(0, Number(raw) || 0);
      return Math.round((barW + p) * 10) / 10;
    };
    const modeToggleHtml = canToggleFwPlates
      ? `<div class="mode-toggle" role="group" aria-label="Weight input mode">
          <button type="button" class="mode-toggle-btn ${!useFwPlates ? "active" : ""}" data-mode="fixed">Fixed</button>
          <button type="button" class="mode-toggle-btn ${useFwPlates ? "active" : ""}" data-mode="plates">Plates</button>
        </div>`
      : "";
    const markInactivePicker = (el) => {
      if (!el) return;
      el.classList.add("picker-inactive");
      el.setAttribute("aria-hidden", "true");
      el.querySelectorAll("button, input").forEach((b) => { b.tabIndex = -1; });
    };
    const makeGhostInput = () => document.createElement("input");
    const displayNum = workNum ?? st.set_number;
    const setTitle = st.is_warmup
      ? "Warm-up"
      : (workNum != null && workTotal ? `Set ${workNum} of ${workTotal}` : `Set #${displayNum}${st.is_extra ? "+" : ""}`);
    const setComplete = isSetComplete(ex, st);
    const collapseEnabled = workoutPref("collapseCompletedSets", true);
    if (collapseEnabled && setComplete && !expandedSetIds.has(st.id)) {
      const collapsed = document.createElement("button");
      collapsed.type = "button";
      collapsed.className = "set-row set-row-collapsed done-row" + (st.is_warmup ? " warmup-row" : "");
      collapsed.setAttribute("aria-expanded", "false");
      collapsed.title = "Tap to edit set";
      const summary = formatCompletedSetSummary(ex, st, barW);
      collapsed.innerHTML = `
        <span class="set-collapsed-left">
          <span class="set-collapsed-check" aria-hidden="true">✓</span>
          <strong class="small">${setTitle}</strong>
        </span>
        <span class="set-collapsed-right">
          <span class="set-collapsed-summary">${HG.escapeHtml(summary)}</span>
          <span class="set-collapsed-chev" aria-hidden="true">▾</span>
        </span>
      `;
      collapsed.addEventListener("click", () => {
        expandedSetIds.add(st.id);
        collapsed.replaceWith(buildSetRow(sessionId, ex, st, onCompleted, workNum, workTotal));
      });
      return collapsed;
    }
    const lpSets = ex.last_performance?.sets || [];
    const prevSet = !st.is_warmup ? (lpSets[displayNum - 1] || lpSets[lpSets.length - 1] || null) : null;
    const prevHint = prevSet
      ? (isTimed
          ? (ex.laterality === "unilateral"
              ? (prevSet.left_reps != null ? `Last: ${prevSet.left_reps}s` : "")
              : (prevSet.reps != null ? `Last: ${prevSet.weight_lb ? `+${prevSet.weight_lb}lb · ` : ""}${prevSet.reps}s` : ""))
          : isBodyweight
            ? (ex.laterality === "unilateral"
                ? (prevSet.left_reps != null ? `Last: ${prevSet.left_weight_lb ? `+${prevSet.left_weight_lb}×` : ""}${prevSet.left_reps}${prevSet.left_weight_lb ? "" : (prevSet.left_reps === 1 ? " rep" : " reps")}` : "")
                : (prevSet.reps != null ? `Last: ${prevSet.weight_lb ? `+${prevSet.weight_lb}×` : ""}${prevSet.reps}${prevSet.weight_lb ? "" : (prevSet.reps === 1 ? " rep" : " reps")}` : ""))
            : (ex.laterality === "unilateral"
                ? (prevSet.left_reps != null ? `Last: ${prevSet.left_weight_lb ?? 0}×${prevSet.left_reps}` : "")
                : (prevSet.reps != null ? `Last: ${prevSet.weight_lb ?? 0}×${prevSet.reps}` : "")))
      : "";

    if (ex.laterality === "unilateral") {
      const bothDone = Boolean(st.left_done && st.right_done);
      const tab = bothDone ? ' tabindex="-1"' : "";
      row.className = "set-row uni-row" + (bothDone ? " done-row" : "") + (st.is_warmup ? " warmup-row" : "");
      const sideCls = isTimed
        ? (hideWeight ? "uni-side timed-bw-uni-side" : "uni-side timed-uni-side")
        : (hideWeight ? "uni-side bw-uni-side" : "uni-side");
      const uwPh = hasBasePlateMode ? "Plates" : "lbs";
      const urPh = isTimed ? "Sec" : "Reps";
      const hasUniPlatePicker = !hideWeight && hasBasePlateMode;
      const hasUniWeightPicker = !hideWeight && !hasUniPlatePicker && hasAvailWeights;
      const initLWVal = hasBasePlateMode ? toPlatesVal(st.left_weight_lb, st.left_done) : (st.left_weight_lb ?? "");
      const initRWVal = hasBasePlateMode ? toPlatesVal(st.right_weight_lb, st.right_done) : (st.right_weight_lb ?? "");
      const initUniLTot = hasBasePlateMode ? fromPlatesVal(initLWVal) : null;
      const initUniRTot = hasBasePlateMode ? fromPlatesVal(initRWVal) : null;
      const initUniTag = hasBasePlateMode
        ? (initUniLTot === initUniRTot ? `${totalLabel}: ${initUniLTot} lb` : `L: ${initUniLTot} · R: ${initUniRTot} lb`)
        : "";
      const lWeightField = hideWeight
        ? ""
        : hasBasePlateMode
          ? `<div class="bar-plate-wrap">
              <span class="bar-chip l-chip" title="${barW} lb ${isBarbell ? "barbell" : "handle"}">${barW}+</span>
              <input type="number" step="0.5" min="0" enterkeyhint="next" class="lw" placeholder="${uwPh}" value="${initLWVal}"${tab}>
            </div>`
          : `<input type="number" step="0.5" min="0" enterkeyhint="next" class="lw" placeholder="${uwPh}" value="${initLWVal}"${tab}>`;
      const rWeightField = hideWeight
        ? ""
        : hasBasePlateMode
          ? `<div class="bar-plate-wrap">
              <span class="bar-chip r-chip" title="${barW} lb ${isBarbell ? "barbell" : "handle"}">${barW}+</span>
              <input type="number" step="0.5" min="0" enterkeyhint="next" class="rw" placeholder="${uwPh}" value="${initRWVal}"${tab}>
            </div>`
          : `<input type="number" step="0.5" min="0" enterkeyhint="next" class="rw" placeholder="${uwPh}" value="${initRWVal}"${tab}>`;
      row.innerHTML = `
        <div class="set-row-head${bothDone && collapseEnabled ? " collapsible" : ""}"${bothDone && collapseEnabled ? ' title="Tap to collapse"' : ""} style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;gap:6px">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <strong class="small">${setTitle}</strong>
            <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}" title="Toggle warm-up set">${st.is_warmup ? "Warm-up" : "W"}</button>
            ${hasBasePlateMode ? `<span class="bar-total-tag muted small">${initUniTag}</span>` : (canToggleFwPlates ? `<span class="bar-total-tag muted small" aria-hidden="true" style="visibility:hidden">${totalLabel}: 0 lb</span>` : "")}
            ${prevHint && !st.is_warmup ? `<span class="muted small">${HG.escapeHtml(prevHint)}</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
            ${!bothDone ? modeToggleHtml : ""}
            ${hasUniPlatePicker && bothDone ? '<button type="button" class="btn small-btn edit-plates-btn" title="Edit plates" style="padding:3px 8px">Plates</button>' : ""}
            ${hasUniWeightPicker && bothDone ? '<button type="button" class="btn small-btn edit-weights-btn" title="Edit weight" style="padding:3px 8px">Weights</button>' : ""}
            <button type="button" class="btn danger small-btn del-set-btn" title="Remove set" style="padding:3px 8px">✕</button>
          </div>
        </div>
        <form class="uni-form" style="display:flex;flex-direction:column;gap:6px">
          <div class="${sideCls}">
            <span class="pill amber" style="text-align:center">L</span>
            ${lWeightField}
            <input type="number" min="0" enterkeyhint="next" class="lr" placeholder="${urPh}" value="${st.left_reps ?? ""}"${tab}>
            ${isTimed ? '<button type="button" class="hold-timer-btn l-timer" title="Start / stop left hold timer">⏱</button>' : ""}
            <button type="button" class="done-btn l-done ${st.left_done ? "checked" : ""}" aria-label="Left done">✓</button>
          </div>
          <div class="${sideCls}">
            <span class="pill blue" style="text-align:center">R</span>
            ${rWeightField}
            <input type="number" min="0" enterkeyhint="done" class="rr" placeholder="${urPh}" value="${st.right_reps ?? ""}"${tab}>
            ${isTimed ? '<button type="button" class="hold-timer-btn r-timer" title="Start / stop right hold timer">⏱</button>' : ""}
            <button type="button" class="done-btn r-done ${st.right_done ? "checked" : ""}" aria-label="Right done">✓</button>
          </div>
          <button type="submit" hidden></button>
        </form>
      `;

      const form = row.querySelector(".uni-form");
      const lw = row.querySelector(".lw");
      const lr = row.querySelector(".lr");
      const rw = row.querySelector(".rw");
      const rr = row.querySelector(".rr");
      const lBtn = row.querySelector(".l-done");
      const rBtn = row.querySelector(".r-done");
      const uniTotalEl = row.querySelector(".bar-total-tag");
      const lChipEl = row.querySelector(".l-chip");
      const rChipEl = row.querySelector(".r-chip");

      row.querySelectorAll(".mode-toggle-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const wantPlates = btn.dataset.mode === "plates";
          if (wantPlates === useFwPlates) return;
          if (lw) st.left_weight_lb = hasBasePlateMode ? (lw.value === "" && st.left_weight_lb == null ? null : fromPlatesVal(lw.value)) : (lw.value === "" ? null : Number(lw.value));
          if (rw) st.right_weight_lb = hasBasePlateMode ? (rw.value === "" && st.right_weight_lb == null ? null : fromPlatesVal(rw.value)) : (rw.value === "" ? null : Number(rw.value));
          st.left_reps = lr.value === "" ? null : parseInt(lr.value, 10);
          st.right_reps = rr.value === "" ? null : parseInt(rr.value, 10);
          st._usePlates = wantPlates;
          HG.api(`api/sessions/${sessionId}/exercises/${ex.id}`, {
            method: "PATCH",
            body: { plate_mode: wantPlates },
          }).catch(() => {});
          row.replaceWith(buildSetRow(sessionId, ex, st, onCompleted, workNum, workTotal));
        });
      });

      const save = async (triggerRest = false, fromKeyboard = false) => {
        if (lw && rw && lw.value !== "" && rw.value === "") rw.value = lw.value;
        st.left_weight_lb = !lw ? null : (hasBasePlateMode ? fromPlatesVal(lw.value) : (lw.value === "" ? null : Number(lw.value)));
        st.left_reps = lr.value === "" ? null : parseInt(lr.value, 10);
        st.right_weight_lb = !rw ? null : (hasBasePlateMode ? fromPlatesVal(rw.value) : (rw.value === "" ? null : Number(rw.value)));
        st.right_reps = rr.value === "" ? null : parseInt(rr.value, 10);
        if (triggerRest && st.left_done && st.right_done) {
          autopopulateNextSet(sessionId, ex, st);
        }
        await queueSetPatch(sessionId, st, () => ({
          is_warmup: Boolean(st.is_warmup),
          left_weight_lb: st.left_weight_lb,
          left_reps: st.left_reps,
          left_done: Boolean(st.left_done),
          right_weight_lb: st.right_weight_lb,
          right_reps: st.right_reps,
          right_done: Boolean(st.right_done),
          plate_counts: st._plateCounts || null,
        }));
        row.classList.toggle("done-row", st.left_done && st.right_done);
        refreshVolumeDisplay();
        if (triggerRest && st.left_done && st.right_done) {
          expandedSetIds.delete(st.id);
          const step = st.is_warmup ? null : resolveGroupStep(activeSession, activeExIndex);
          const shouldRest = step ? step.shouldRest : true;
          if (isSessionComplete(activeSession)) {
            stopRestTimer();
          } else if (shouldRest && ex.target_rest_sec > 0 && workoutPref("autoStartRest", true)) {
            startRestTimer(ex.target_rest_sec);
          }
          if (onCompleted) onCompleted(fromKeyboard, st);
        }
      };

      let uniWeightPickerEl = null;
      const uniPickerTarget = canToggleFwPlates ? document.createElement("div") : row;
      if (canToggleFwPlates) {
        uniPickerTarget.className = "picker-stack";
        row.appendChild(uniPickerTarget);
      }
      if (hasUniPlatePicker && HG.attachPlatePicker) {
        const pp = HG.attachPlatePicker({
          container: uniPickerTarget,
          inputs: [lw, rw],
          barChipEls: [lChipEl, rChipEl],
          totalTagEl: uniTotalEl,
          totalLabel,
          pickerKind,
          getBarWeight: () => barW,
          initialCounts: st._plateCounts,
          onCountsChange: (c) => { st._plateCounts = c; },
          onBarWeightChange: (newW) => {
            barW = newW;
            if (isBarbell) {
              ex.bar_weight_lb = newW;
              HG.api(`api/sessions/${sessionId}/exercises/${ex.id}`, {
                method: "PATCH",
                body: { bar_weight_lb: newW },
              }).catch(() => {});
            } else {
              ex.plate_bar_weight_lb = newW;
              HG.api(`api/sessions/${sessionId}/exercises/${ex.id}`, {
                method: "PATCH",
                body: { plate_bar_weight_lb: newW },
              }).catch(() => {});
            }
          },
          onChange: () => save(false),
        });
        if (canToggleFwPlates && HG.attachWeightPicker) {
          const ghostWp = HG.attachWeightPicker({
            container: uniPickerTarget,
            inputs: [makeGhostInput()],
            weights: ex.available_weights,
          });
          markInactivePicker(ghostWp?.el);
        }
        uniWeightPickerEl = canToggleFwPlates ? uniPickerTarget : (pp?.el || null);
        if (uniWeightPickerEl && bothDone) {
          uniWeightPickerEl.hidden = true;
          const epBtn = row.querySelector(".edit-plates-btn");
          if (epBtn) epBtn.addEventListener("click", () => { uniWeightPickerEl.hidden = !uniWeightPickerEl.hidden; });
          if (lw) lw.addEventListener("focus", () => { uniWeightPickerEl.hidden = false; });
          if (rw) rw.addEventListener("focus", () => { uniWeightPickerEl.hidden = false; });
        }
      } else if (hasUniWeightPicker && HG.attachWeightPicker) {
        const wp = HG.attachWeightPicker({
          container: uniPickerTarget,
          inputs: [lw, rw],
          weights: ex.available_weights,
          onChange: () => save(false),
        });
        if (canToggleFwPlates && HG.attachPlatePicker) {
          const ghostPp = HG.attachPlatePicker({
            container: uniPickerTarget,
            input: makeGhostInput(),
            pickerKind: "barbell",
            getBarWeight: () => Math.max(0, Number(ex.plate_bar_weight_lb) || 0),
          });
          markInactivePicker(ghostPp?.el);
        }
        uniWeightPickerEl = canToggleFwPlates ? uniPickerTarget : (wp?.el || null);
        if (uniWeightPickerEl && bothDone) {
          uniWeightPickerEl.hidden = true;
          const ewBtn = row.querySelector(".edit-weights-btn");
          if (ewBtn) ewBtn.addEventListener("click", () => { uniWeightPickerEl.hidden = !uniWeightPickerEl.hidden; });
          if (lw) lw.addEventListener("focus", () => { uniWeightPickerEl.hidden = false; });
          if (rw) rw.addEventListener("focus", () => { uniWeightPickerEl.hidden = false; });
        }
      }

      const lTimerBtn = row.querySelector(".l-timer");
      const rTimerBtn = row.querySelector(".r-timer");
      if (isTimed) {
        bindHoldTimerBtn(
          lTimerBtn,
          lr,
          ex.target_rep_min || 0,
          (secs) => {
            lr.value = String(secs);
            st.left_reps = secs;
            st.left_done = true;
            lBtn.classList.add("checked");
            save(true);
          },
          (secs) => {
            lr.value = String(secs);
            st.left_reps = secs;
            st.left_done = true;
            save(false);
          }
        );
        bindHoldTimerBtn(
          rTimerBtn,
          rr,
          ex.target_rep_min || 0,
          (secs) => {
            rr.value = String(secs);
            st.right_reps = secs;
            st.right_done = true;
            rBtn.classList.add("checked");
            save(true);
          },
          (secs) => {
            rr.value = String(secs);
            st.right_reps = secs;
            st.right_done = true;
            save(false);
          }
        );
      }

      let skipChange = false;
      [lw, lr, rw, rr].filter(Boolean).forEach((inp) => inp.addEventListener("change", () => { if (!skipChange) save(false); }));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const active = document.activeElement;
        if (lw && active === lw) { lr.focus(); return; }
        if (active === lr && !st.left_done && lr.value !== "" && !hasValidReps(lr.value)) {
          flagMissingReps(lr);
          return;
        }
        if (active === lr && lr.value !== "" && ((lw && lw.value !== "") || noWeightReq) && !st.left_done) {
          skipChange = true;
          st.left_done = true;
          lBtn.classList.add("checked");
          save(true, true).then(() => {
            skipChange = false;
            if (!st.right_done) rr.focus();
          });
          return;
        }
        if (rw && active === rw) { rr.focus(); return; }
        if (!st.right_done && rr.value !== "" && !hasValidReps(rr.value)) {
          flagMissingReps(rr);
          return;
        }
        if (rr.value !== "" && ((rw && rw.value !== "") || noWeightReq) && !st.right_done) {
          skipChange = true;
          st.right_done = true;
          rBtn.classList.add("checked");
          rr.blur();
          save(true, true).finally(() => { skipChange = false; });
        }
      });
      const uniHead = row.querySelector(".set-row-head");
      if (uniHead) {
        uniHead.addEventListener("click", (e) => {
          if (!collapseEnabled || !(st.left_done && st.right_done)) return;
          if (e.target.closest("button, a, input, select, textarea, label")) return;
          expandedSetIds.delete(st.id);
          row.replaceWith(buildSetRow(sessionId, ex, st, onCompleted, workNum, workTotal));
        });
      }
      lBtn.addEventListener("click", () => {
        const timedSecs = isTimed ? commitActiveHoldTimer(lTimerBtn) : null;
        if (timedSecs != null) {
          lr.value = String(timedSecs);
          st.left_reps = timedSecs;
          st.left_done = true;
        } else {
          st.left_done = !st.left_done;
        }
        if (st.left_done && !hasValidReps(lr.value)) {
          st.left_done = false;
          flagMissingReps(lr);
          return;
        }
        lBtn.classList.toggle("checked", st.left_done);
        const nowBothDone = Boolean(st.left_done && st.right_done);
        if (!nowBothDone) {
          expandedSetIds.delete(st.id);
          if (uniHead) {
            uniHead.classList.remove("collapsible");
            uniHead.removeAttribute("title");
          }
        }
        if (uniWeightPickerEl) uniWeightPickerEl.hidden = nowBothDone;
        save(st.left_done);
      });
      rBtn.addEventListener("click", () => {
        const timedSecs = isTimed ? commitActiveHoldTimer(rTimerBtn) : null;
        if (timedSecs != null) {
          rr.value = String(timedSecs);
          st.right_reps = timedSecs;
          st.right_done = true;
        } else {
          st.right_done = !st.right_done;
        }
        if (st.right_done && !hasValidReps(rr.value)) {
          st.right_done = false;
          flagMissingReps(rr);
          return;
        }
        rBtn.classList.toggle("checked", st.right_done);
        const nowBothDone = Boolean(st.left_done && st.right_done);
        if (!nowBothDone) {
          expandedSetIds.delete(st.id);
          if (uniHead) {
            uniHead.classList.remove("collapsible");
            uniHead.removeAttribute("title");
          }
        }
        if (uniWeightPickerEl) uniWeightPickerEl.hidden = nowBothDone;
        save(st.right_done);
      });
      const wBtn = row.querySelector(".warmup-btn");
      wBtn.addEventListener("click", async () => {
        st.is_warmup = !st.is_warmup;
        wBtn.classList.toggle("active", st.is_warmup);
        wBtn.textContent = st.is_warmup ? "Warm-up" : "W";
        row.classList.toggle("warmup-row", st.is_warmup);
        await save(false);
        await renderWorkoutView();
      });
      row.querySelector(".del-set-btn").addEventListener("click", async () => {
        if (!(await HG.confirmDialog(`Remove ${setTitle}?`, { title: "Remove Set", confirmLabel: "Remove", danger: true }))) return;
        expandedSetIds.delete(st.id);
        await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, { method: "DELETE" });
        await renderWorkoutView();
      });
      return row;
    }

    // Bilateral row
    const biTab = st.done ? ' tabindex="-1"' : "";
    row.className = "set-row uni-row" + (st.done ? " done-row" : "") + (st.is_warmup ? " warmup-row" : "");
    const wPlaceholder = hasBasePlateMode
      ? "Plates"
      : ex.load_type === "per_hand"
        ? "1 DB lbs"
        : (isBodyweight || isTimed)
          ? "+lbs"
          : "lbs";
    const rPlaceholder = isTimed ? "Sec" : "Reps";
    const initWVal = hasBasePlateMode ? toPlatesVal(st.weight_lb, st.done) : (st.weight_lb ?? "");
    const initTotal = hasBasePlateMode ? fromPlatesVal(initWVal) : null;
    const weightFieldHtml = hideWeight
      ? ""
      : hasBasePlateMode
        ? `<div class="bar-plate-wrap">
            <span class="bar-chip" title="${barW} lb ${isBarbell ? "barbell" : "handle"}">${barW}+</span>
            <input type="number" step="0.5" min="0" enterkeyhint="next" class="w-inp" placeholder="${wPlaceholder}" value="${initWVal}"${biTab}>
          </div>`
        : `<input type="number" step="0.5" min="0" enterkeyhint="next" class="w-inp" placeholder="${wPlaceholder}" value="${initWVal}"${biTab}>`;
    const isPulleyPlates = !isTimed && !hideWeight && !hasBasePlateMode && Boolean(ex.uses_plate_pin);
    const hasPlatePicker = hasBasePlateMode || isPulleyPlates;
    const hasWeightPicker = !hasPlatePicker && !hideWeight && hasAvailWeights;
    const biMainCls = isTimed
      ? (hideWeight ? "bi-main timed-bw-main" : "bi-main timed-main")
      : (hideWeight ? "bi-main bw-main" : "bi-main");
    row.innerHTML = `
      <div class="set-row-head${st.done && collapseEnabled ? " collapsible" : ""}"${st.done && collapseEnabled ? ' title="Tap to collapse"' : ""} style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;gap:6px">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <strong class="small">${setTitle}</strong>
          <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}" title="Toggle warm-up set">${st.is_warmup ? "Warm-up" : "W"}</button>
          ${hasBasePlateMode ? `<span class="bar-total-tag muted small">${totalLabel}: ${initTotal} lb</span>` : (canToggleFwPlates ? `<span class="bar-total-tag muted small" aria-hidden="true" style="visibility:hidden">${totalLabel}: 0 lb</span>` : "")}
          ${prevHint && !st.is_warmup ? `<span class="muted small">${HG.escapeHtml(prevHint)}</span>` : ""}
        </div>
        <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
          ${!st.done ? modeToggleHtml : ""}
          ${hasPlatePicker && st.done ? '<button type="button" class="btn small-btn edit-plates-btn" title="Edit plates" style="padding:3px 8px">Plates</button>' : ""}
          ${hasWeightPicker && st.done ? '<button type="button" class="btn small-btn edit-weights-btn" title="Edit weight" style="padding:3px 8px">Weights</button>' : ""}
          <button type="button" class="btn danger small-btn del-set-btn" title="Remove set" style="padding:3px 8px">✕</button>
        </div>
      </div>
      <form class="${biMainCls}">
        ${weightFieldHtml}
        <input type="number" min="0" enterkeyhint="done" class="r-inp" placeholder="${rPlaceholder}" value="${st.reps ?? ""}"${biTab}>
        ${isTimed ? '<button type="button" class="hold-timer-btn b-timer" title="Start / stop hold timer">⏱</button>' : ""}
        <button type="button" class="done-btn b-done ${st.done ? "checked" : ""}" aria-label="Set done">✓</button>
        <button type="submit" hidden></button>
      </form>
    `;

    const form = row.querySelector("form.bi-main");
    const wInp = row.querySelector(".w-inp");
    const rInp = row.querySelector(".r-inp");
    const dBtn = row.querySelector(".b-done");
    const barTotalEl = row.querySelector(".bar-total-tag");
    const barChipEl = row.querySelector(".bar-chip");
    const syncBarTotal = () => {
      if (hasBasePlateMode && barTotalEl) {
        barTotalEl.textContent = `${totalLabel}: ${fromPlatesVal(wInp.value)} lb`;
      }
    };

    row.querySelectorAll(".mode-toggle-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const wantPlates = btn.dataset.mode === "plates";
        if (wantPlates === useFwPlates) return;
        if (wInp) st.weight_lb = hasBasePlateMode ? (wInp.value === "" && st.weight_lb == null ? null : fromPlatesVal(wInp.value)) : (wInp.value === "" ? null : Number(wInp.value));
        st.reps = rInp.value === "" ? null : parseInt(rInp.value, 10);
        st._usePlates = wantPlates;
        HG.api(`api/sessions/${sessionId}/exercises/${ex.id}`, {
          method: "PATCH",
          body: { plate_mode: wantPlates },
        }).catch(() => {});
        row.replaceWith(buildSetRow(sessionId, ex, st, onCompleted, workNum, workTotal));
      });
    });

    // Interactive plate picker on all barbell, plate-loaded free weight, & pulley sets (collapsed on completed sets until tapped/edited)
    let pickerEl = null;
    const biPickerTarget = canToggleFwPlates ? document.createElement("div") : row;
    if (canToggleFwPlates) {
      biPickerTarget.className = "picker-stack";
      row.appendChild(biPickerTarget);
    }
    if (hasPlatePicker) {
      const pp = HG.attachPlatePicker({
        container: biPickerTarget,
        input: wInp,
        barChipEl,
        totalTagEl: barTotalEl,
        totalLabel,
        pickerKind,
        getBarWeight: () => barW,
        initialCounts: st._plateCounts,
        onCountsChange: (c) => { st._plateCounts = c; },
        onBarWeightChange: (newW) => {
          barW = newW;
          if (isBarbell) {
            ex.bar_weight_lb = newW;
            HG.api(`api/sessions/${sessionId}/exercises/${ex.id}`, {
              method: "PATCH",
              body: { bar_weight_lb: newW },
            }).catch(() => {});
          } else {
            ex.plate_bar_weight_lb = newW;
            HG.api(`api/sessions/${sessionId}/exercises/${ex.id}`, {
              method: "PATCH",
              body: { plate_bar_weight_lb: newW },
            }).catch(() => {});
          }
        },
        onChange: () => save(false),
      });
      if (canToggleFwPlates && HG.attachWeightPicker) {
        const ghostWp = HG.attachWeightPicker({
          container: biPickerTarget,
          inputs: [makeGhostInput()],
          weights: ex.available_weights,
        });
        markInactivePicker(ghostWp?.el);
      }
      pickerEl = canToggleFwPlates ? biPickerTarget : (pp?.el || row.querySelector(".plate-picker"));
      if (pickerEl && st.done) {
        pickerEl.hidden = true;
        const epBtn = row.querySelector(".edit-plates-btn");
        if (epBtn) {
          epBtn.addEventListener("click", () => {
            pickerEl.hidden = !pickerEl.hidden;
          });
        }
        wInp.addEventListener("focus", () => { pickerEl.hidden = false; });
      }
    } else if (hasWeightPicker && HG.attachWeightPicker) {
      const wp = HG.attachWeightPicker({
        container: biPickerTarget,
        inputs: [wInp],
        weights: ex.available_weights,
        onChange: () => save(false),
      });
      if (canToggleFwPlates && HG.attachPlatePicker) {
        const ghostPp = HG.attachPlatePicker({
          container: biPickerTarget,
          input: makeGhostInput(),
          pickerKind: "barbell",
          getBarWeight: () => Math.max(0, Number(ex.plate_bar_weight_lb) || 0),
        });
        markInactivePicker(ghostPp?.el);
      }
      pickerEl = canToggleFwPlates ? biPickerTarget : (wp?.el || null);
      if (pickerEl && st.done) {
        pickerEl.hidden = true;
        const ewBtn = row.querySelector(".edit-weights-btn");
        if (ewBtn) {
          ewBtn.addEventListener("click", () => {
            pickerEl.hidden = !pickerEl.hidden;
          });
        }
        if (wInp) wInp.addEventListener("focus", () => { pickerEl.hidden = false; });
      }
    } else if (hasBasePlateMode && barTotalEl) {
      wInp.addEventListener("input", syncBarTotal);
    }

    const save = async (triggerRest = false, fromKeyboard = false) => {
      st.weight_lb = !wInp ? null : (hasBasePlateMode ? fromPlatesVal(wInp.value) : (wInp.value === "" ? null : Number(wInp.value)));
      st.reps = rInp.value === "" ? null : parseInt(rInp.value, 10);
      if (triggerRest && st.done) {
        autopopulateNextSet(sessionId, ex, st);
      }
      await queueSetPatch(sessionId, st, () => ({
        is_warmup: Boolean(st.is_warmup),
        weight_lb: st.weight_lb,
        reps: st.reps,
        done: Boolean(st.done),
        plate_counts: st._plateCounts || null,
      }));
      row.classList.toggle("done-row", st.done);
      refreshVolumeDisplay();
      if (triggerRest && st.done) {
        expandedSetIds.delete(st.id);
        const step = st.is_warmup ? null : resolveGroupStep(activeSession, activeExIndex);
        const shouldRest = step ? step.shouldRest : true;
        if (isSessionComplete(activeSession)) {
          stopRestTimer();
        } else if (shouldRest && ex.target_rest_sec > 0 && workoutPref("autoStartRest", true)) {
          startRestTimer(ex.target_rest_sec);
        }
        if (onCompleted) onCompleted(fromKeyboard, st);
      }
    };

    const bTimerBtn = row.querySelector(".b-timer");
    if (isTimed) {
      bindHoldTimerBtn(
        bTimerBtn,
        rInp,
        ex.target_rep_min || 0,
        (secs) => {
          rInp.value = String(secs);
          st.reps = secs;
          st.done = true;
          dBtn.classList.add("checked");
          save(true);
        },
        (secs) => {
          rInp.value = String(secs);
          st.reps = secs;
          st.done = true;
          save(false);
        }
      );
    }

    let skipChange = false;
    [wInp, rInp].filter(Boolean).forEach((inp) => inp.addEventListener("change", () => { if (!skipChange) save(false); }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (wInp && document.activeElement === wInp) {
        rInp.focus();
        return;
      }
      if (!st.done && rInp.value !== "" && !hasValidReps(rInp.value)) {
        flagMissingReps(rInp);
        return;
      }
      if (rInp.value !== "" && ((wInp && wInp.value !== "") || noWeightReq) && !st.done) {
        skipChange = true;
        st.done = true;
        dBtn.classList.add("checked");
        rInp.blur();
        save(true, true).finally(() => { skipChange = false; });
      }
    });
    const biHead = row.querySelector(".set-row-head");
    if (biHead) {
      biHead.addEventListener("click", (e) => {
        if (!collapseEnabled || !st.done) return;
        if (e.target.closest("button, a, input, select, textarea, label")) return;
        expandedSetIds.delete(st.id);
        row.replaceWith(buildSetRow(sessionId, ex, st, onCompleted, workNum, workTotal));
      });
    }
    dBtn.addEventListener("click", () => {
      const timedSecs = isTimed ? commitActiveHoldTimer(bTimerBtn) : null;
      if (timedSecs != null) {
        rInp.value = String(timedSecs);
        st.reps = timedSecs;
        st.done = true;
      } else {
        st.done = !st.done;
      }
      if (st.done && !hasValidReps(rInp.value)) {
        st.done = false;
        flagMissingReps(rInp);
        return;
      }
      dBtn.classList.toggle("checked", st.done);
      if (pickerEl) pickerEl.hidden = st.done;
      if (!st.done) {
        expandedSetIds.delete(st.id);
        if (biHead) {
          biHead.classList.remove("collapsible");
          biHead.removeAttribute("title");
        }
        if (wInp) wInp.removeAttribute("tabindex");
        rInp.removeAttribute("tabindex");
      }
      save(st.done);
    });
    const biWBtn = row.querySelector(".warmup-btn");
    biWBtn.addEventListener("click", async () => {
      st.is_warmup = !st.is_warmup;
      biWBtn.classList.toggle("active", st.is_warmup);
      biWBtn.textContent = st.is_warmup ? "Warm-up" : "W";
      row.classList.toggle("warmup-row", st.is_warmup);
      await save(false);
      await renderWorkoutView();
    });
    row.querySelector(".del-set-btn").addEventListener("click", async () => {
      if (!(await HG.confirmDialog(`Remove ${setTitle}?`, { title: "Remove Set", confirmLabel: "Remove", danger: true }))) return;
      expandedSetIds.delete(st.id);
      await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, { method: "DELETE" });
      await renderWorkoutView();
    });
    return row;
  }

  async function openSwapExerciseModal(ex) {
    const exs = await HG.ensureExercises();
    HG.openModal(
      `Swap: ${ex.exercise_name}`,
      `<form id="swapSessExForm">
        <div class="filter-bar" id="swapExFilterBar"></div>
        <div class="ex-pick-list" id="swapExList" role="listbox" aria-label="Replacement exercise"></div>
        <div class="err" id="swapExErr"></div>
        <button class="btn primary full" id="swapSessExSubmit" type="submit" disabled>Select an exercise</button>
      </form>`
    );
    const submitBtn = HG.$("swapSessExSubmit");
    const picker = HG.wireExerciseListPicker("swapExFilterBar", "swapExList", exs, {
      defaultMuscle: ex.primary_muscles && ex.primary_muscles.length ? ex.primary_muscles[0] : "",
      excludeId: ex.exercise_id,
      onSelect: (picked) => {
        submitBtn.disabled = !picked;
        submitBtn.textContent = picked ? `Swap to ${picked.name}` : "Select an exercise";
      },
    });
    HG.$("swapSessExForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      HG.$("swapExErr").textContent = "";
      const newExId = picker.getSelectedId();
      if (!newExId) return;
      submitBtn.disabled = true;
      try {
        activeSession = await HG.api(`api/sessions/${activeSession.id}/exercises/${ex.id}/swap`, {
          method: "POST",
          body: { exercise_id: newExId },
        });
        activeSession._syncedAtMs = Date.now();
        await HG.ensureEquipment();
        HG.closeModal();
        renderActiveSession(HG.$("view-workout"));
      } catch (err) {
        submitBtn.disabled = false;
        HG.$("swapExErr").textContent = err.message;
      }
    });
  }

  async function openAddExerciseModal() {
    const exs = await HG.ensureExercises();
    const defaultRest = workoutPref("defaultRestSec", 90);
    HG.openModal(
      "Add Exercise to Session",
      `<form id="addSessExForm">
        <div class="filter-bar" id="sessExFilterBar"></div>
        <label class="field">
          <span>Exercise</span>
          <select id="pickSessEx" required></select>
        </label>
        <div class="grid-3">
          <label class="field"><span>Sets</span><input id="pickSessSets" type="number" min="1" max="20" value="3"></label>
          <label class="field"><span>Rest (sec)</span><input id="pickSessRest" type="number" min="0" max="600" value="${defaultRest}"></label>
          <label class="field"><span>Group (opt)</span><input id="pickSessSS" maxlength="4" placeholder="A, B..."></label>
        </div>
        <button class="btn primary full" type="submit">Add to Workout</button>
      </form>`
    );
    HG.wireExercisePicker("sessExFilterBar", "pickSessEx", exs);
    HG.$("addSessExForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const exId = parseInt(HG.$("pickSessEx").value, 10);
      if (!exId) return;
      const rawRest = parseInt(HG.$("pickSessRest").value, 10);
      const restSec = Number.isFinite(rawRest) ? Math.max(0, Math.min(600, rawRest)) : defaultRest;
      activeSession = await HG.api(`api/sessions/${activeSession.id}/exercises`, {
        method: "POST",
        body: {
          exercise_id: exId,
          sets: parseInt(HG.$("pickSessSets").value, 10) || 3,
          rest_sec: restSec,
          superset_group: HG.$("pickSessSS").value.trim(),
        },
      });
      activeSession._syncedAtMs = Date.now();
      activeExIndex = Math.max(0, activeSession.exercises.length - 1);
      await HG.ensureEquipment();
      HG.closeModal();
      renderActiveSession(HG.$("view-workout"));
    });
  }

  function openFinishPromptModal() {
    const s = activeSession;
    if (!s) return;
    HG.openModal(
      "All Sets Complete!",
      `<p class="muted" style="margin-top:0">You've finished every planned set in <strong>${HG.escapeHtml(s.title)}</strong>. Ready to wrap up and view your recap?</p>
      <label class="field">
        <span>Workout Notes (optional)</span>
        <textarea id="finishPromptNotes" rows="2" maxlength="500" placeholder="How did the session feel?">${HG.escapeHtml(s.notes || "")}</textarea>
      </label>
      <div style="display:flex;flex-direction:column;gap:8px;margin-top:10px">
        <button type="button" class="btn primary full" id="confirmFinishSessBtn">Finish Session</button>
        <button type="button" class="btn full" id="keepGoingSessBtn">Keep Going</button>
      </div>`
    );
    HG.$("confirmFinishSessBtn").addEventListener("click", () => {
      const notes = HG.$("finishPromptNotes").value;
      handleEndSession(notes);
    });
    HG.$("keepGoingSessBtn").addEventListener("click", () => HG.closeModal());
  }

  async function handleEndSession(prefilledNotes) {
    const s = activeSession;
    if (!s) return;
    if (activeHoldTimer) {
      const { onCommit } = activeHoldTimer;
      const secs = commitActiveHoldTimer();
      if (secs != null && onCommit) onCommit(secs);
    }
    const notes = prefilledNotes !== undefined
      ? prefilledNotes
      : await HG.promptDialog("Workout notes (optional)", { title: "End Session", defaultValue: s.notes || "", placeholder: "How did the session feel?", confirmLabel: "Finish Session", multiline: true, maxLength: 500 });
    if (notes === null) return;
    await flushSetSaves();
    if (HG.hrm) await HG.hrm.flush();
    const res = await HG.api(`api/sessions/${s.id}/end`, {
      method: "POST",
      body: { notes },
    });
    if (HG.hrm) {
      await HG.hrm.unbindSession(true);
      await HG.hrm.disconnect();
    }
    syncWorkoutWakeLock(false);
    stopElapsedClock();
    stopRestTimer();
    if (HG.workoutNotify) HG.workoutNotify.clear();
    const fin = res.session;
    const prs = res.new_prs || [];

    const prHtml = prs.length
      ? `<div class="panel" style="border-color:var(--accent)">
          <h3>🏆 New Personal Records!</h3>
          <div class="list">
            ${prs
              .map(
                (p) =>
                  `<div class="list-item"><strong>${HG.escapeHtml(p.exercise_name)}</strong>
                   <span class="pill">${
                     p.type === "longest_hold"
                       ? `Longest Hold: ${HG.fmtDuration(p.value_sec)}`
                       : p.type === "max_reps"
                         ? `Most Reps: ${p.value_reps}`
                         : `${p.type === "max_weight" ? "Max Weight" : "Est. 1RM"}: ${p.value_lb} lb`
                   }</span></div>`
              )
              .join("")}
          </div>
        </div>`
      : "";

    const exHtml = HG.renderSessionExercisesHtml(fin);
    const totalSets = (fin.exercises || []).reduce(
      (acc, ex) =>
        acc +
        (ex.sets || []).filter(
          (st) => !st.is_warmup && (ex.laterality === "unilateral" ? st.left_done || st.right_done : st.done)
        ).length,
      0
    );
    const hasVolume = Number(fin.total_volume_lb || 0) > 0;
    const secondKpi = hasVolume
      ? `<div class="kpi"><div class="kpi-label">Total Volume</div><div class="kpi-val">${HG.fmtVolume(fin.total_volume_lb)}</div></div>`
      : `<div class="kpi"><div class="kpi-label">Sets</div><div class="kpi-val">${totalSets}</div></div>`;

    const hrHtml = HG.renderHrSummaryHtml ? HG.renderHrSummaryHtml(fin) : "";
    const recapBodyHtml = hrHtml
      ? `<div class="metric-seg" id="recapTabs" style="grid-template-columns:repeat(2, minmax(0, 1fr));margin-bottom:10px" role="tablist" aria-label="Recap sections">
          <button type="button" class="metric-seg-btn active" data-tab="exercises" role="tab" aria-selected="true">Exercises</button>
          <button type="button" class="metric-seg-btn" data-tab="hr" role="tab" aria-selected="false">Heart Rate</button>
        </div>
        <div id="recapTabExercises">${exHtml}</div>
        <div id="recapTabHr" hidden>${hrHtml}</div>`
      : exHtml;

    HG.openModal(
      "Workout Complete!",
      `<div class="kpi-grid">
        <div class="kpi"><div class="kpi-label">Duration</div><div class="kpi-val">${HG.fmtDuration(fin.duration_sec)}</div></div>
        ${secondKpi}
      </div>
      ${fin.notes ? `<p class="small">${HG.escapeHtml(fin.notes)}</p>` : ""}
      ${prHtml}
      ${recapBodyHtml}
      <div class="ok" id="savePlanOk" style="margin-bottom:8px"></div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <button type="button" class="btn blue full" id="recapShareBtn">Share Summary Image</button>
        ${fin.exercises && fin.exercises.length ? '<button type="button" class="btn full" id="saveAsPlanBtn">Save as Plan</button>' : ""}
        <button type="button" class="btn primary full" id="doneSummaryBtn">Done</button>
      </div>`,
      { fixedHeight: Boolean(hrHtml) }
    );
    const recapTabBar = HG.$("recapTabs");
    if (recapTabBar) {
      recapTabBar.querySelectorAll(".metric-seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const tab = btn.dataset.tab;
          recapTabBar.querySelectorAll(".metric-seg-btn").forEach((b) => {
            const on = b.dataset.tab === tab;
            b.classList.toggle("active", on);
            b.setAttribute("aria-selected", String(on));
          });
          HG.$("recapTabExercises").hidden = tab !== "exercises";
          HG.$("recapTabHr").hidden = tab !== "hr";
        });
      });
    }
    HG.$("recapShareBtn").addEventListener("click", (e) => HG.shareSessionImage(fin, prs, e.currentTarget));
    const savePlanBtn = HG.$("saveAsPlanBtn");
    if (savePlanBtn) {
      savePlanBtn.addEventListener("click", async () => {
        const name = await HG.promptDialog("Plan name", { title: "Save as Plan", defaultValue: fin.title || "My Workout", confirmLabel: "Save Plan", maxLength: 100 });
        if (!name || !name.trim()) return;
        savePlanBtn.disabled = true;
        try {
          await HG.api(`api/sessions/${fin.id}/save-as-plan`, { method: "POST", body: { name: name.trim() } });
          HG.$("savePlanOk").textContent = `Saved "${name.trim()}" to My Plans.`;
          savePlanBtn.textContent = "Saved to My Plans ✓";
        } catch (err) {
          savePlanBtn.disabled = false;
          alert(err.message);
        }
      });
    }
    HG.$("doneSummaryBtn").addEventListener("click", () => {
      HG.closeModal();
      renderWorkoutView();
    });
  }

  HG.renderWorkoutView = renderWorkoutView;
})();
