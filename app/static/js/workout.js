(() => {
  const HG = window.HG;
  let activeSession = null;
  let activeExIndex = 0;
  let elapsedTimer = null;
  let restRemaining = 0;
  let restTimer = null;
  const startCollapsed = { my: true, lib: true };

  function isSetComplete(ex, st) {
    return ex.laterality === "unilateral" ? Boolean(st.left_done && st.right_done) : Boolean(st.done);
  }

  function isExerciseComplete(ex) {
    return ex.sets.length > 0 && ex.sets.every((st) => isSetComplete(ex, st));
  }

  function firstIncompleteIndex(session) {
    const idx = (session.exercises || []).findIndex((ex) => !isExerciseComplete(ex));
    return idx >= 0 ? idx : 0;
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
    restRemaining = sec;
    HG.$("restBar").hidden = false;
    HG.$("restClock").textContent = HG.fmtClock(restRemaining);
    if (restTimer) clearInterval(restTimer);
    restTimer = setInterval(() => {
      restRemaining -= 1;
      if (restRemaining <= 0) {
        stopRestTimer();
      } else {
        HG.$("restClock").textContent = HG.fmtClock(restRemaining);
      }
    }, 1000);
  }

  function stopRestTimer() {
    if (restTimer) {
      clearInterval(restTimer);
      restTimer = null;
    }
    restRemaining = 0;
    HG.$("restBar").hidden = true;
  }

  HG.$("restAdd15").addEventListener("click", () => {
    restRemaining += 15;
    HG.$("restClock").textContent = HG.fmtClock(restRemaining);
  });
  HG.$("restSkip").addEventListener("click", stopRestTimer);

  async function renderWorkoutView() {
    const root = HG.$("view-workout");
    root.innerHTML = '<div class="muted small">Loading workout...</div>';
    stopElapsedClock();

    const data = await HG.api("api/sessions/active");
    const prevId = activeSession?.id;
    activeSession = data.active;
    if (activeSession) {
      if (activeSession.id !== prevId) {
        activeExIndex = firstIncompleteIndex(activeSession);
      } else if (activeExIndex >= activeSession.exercises.length) {
        activeExIndex = Math.max(0, activeSession.exercises.length - 1);
      }
      renderActiveSession(root);
    } else {
      activeExIndex = 0;
      await renderStartView(root);
    }
  }

  async function renderStartView(root) {
    const plansData = await HG.api("api/plans");
    const myPlans = plansData.my_plans || [];
    const library = plansData.library || [];

    root.innerHTML = `
      <div class="card">
        <div class="list-item start-row">
          <div class="info">
            <strong>Custom Session</strong>
            <span class="muted small">Build as you go by adding exercises during your session</span>
          </div>
          <button type="button" class="btn primary start-btn" id="startCustomBtn">Start</button>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${startCollapsed.my ? "0" : "12px"}">
          <button type="button" class="section-toggle ${startCollapsed.my ? "collapsed" : ""}" id="toggleStartMy" aria-expanded="${!startCollapsed.my}">
            <span class="caret">▾</span>
            <span>My Plans</span>
            <span class="pill muted-pill">${myPlans.length}</span>
          </button>
        </div>
        <div id="startMyBody" ${startCollapsed.my ? "hidden" : ""}>
          <div class="list" id="startMyPlansList" style="margin-top:0"></div>
        </div>
      </div>

      ${library.length ? `
      <div class="card">
        <div class="card-head" style="margin-bottom:${startCollapsed.lib ? "0" : "12px"}">
          <button type="button" class="section-toggle ${startCollapsed.lib ? "collapsed" : ""}" id="toggleStartLib" aria-expanded="${!startCollapsed.lib}">
            <span class="caret">▾</span>
            <span>Gym Plans</span>
            <span class="pill muted-pill">${library.length}</span>
          </button>
        </div>
        <div id="startLibBody" ${startCollapsed.lib ? "hidden" : ""}>
          <div class="list" id="startLibPlansList" style="margin-top:0"></div>
        </div>
      </div>` : ""}
    `;

    HG.$("toggleStartMy").addEventListener("click", () => {
      startCollapsed.my = !startCollapsed.my;
      HG.$("toggleStartMy").classList.toggle("collapsed", startCollapsed.my);
      HG.$("toggleStartMy").setAttribute("aria-expanded", String(!startCollapsed.my));
      HG.$("startMyBody").hidden = startCollapsed.my;
      HG.$("toggleStartMy").parentElement.style.marginBottom = startCollapsed.my ? "0" : "12px";
    });

    if (HG.$("toggleStartLib")) {
      HG.$("toggleStartLib").addEventListener("click", () => {
        startCollapsed.lib = !startCollapsed.lib;
        HG.$("toggleStartLib").classList.toggle("collapsed", startCollapsed.lib);
        HG.$("toggleStartLib").setAttribute("aria-expanded", String(!startCollapsed.lib));
        HG.$("startLibBody").hidden = startCollapsed.lib;
        HG.$("toggleStartLib").parentElement.style.marginBottom = startCollapsed.lib ? "0" : "12px";
      });
    }

    HG.$("startCustomBtn").addEventListener("click", async () => {
      await HG.api("api/sessions/start", { method: "POST", body: { title: "Custom Workout" } });
      await renderWorkoutView();
    });

    const myEl = HG.$("startMyPlansList");
    if (!myPlans.length) {
      myEl.innerHTML = '<div class="muted small">No personal plans yet. Download one from the Gym Library or create one in the Plans tab.</div>';
    } else {
      for (const p of myPlans) {
        const row = document.createElement("div");
        row.className = "list-item start-row";
        row.innerHTML = `<div class="info">
          <strong>${HG.escapeHtml(p.name)}</strong>
          <span class="muted small">${p.exercises.length} exercise(s) · Default ${p.default_sets}×${p.default_rep_min}-${p.default_rep_max} · Rest ${p.default_rest_sec}s</span>
        </div>`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn primary start-btn";
        btn.textContent = "Start";
        btn.addEventListener("click", async () => {
          await HG.api("api/sessions/start", { method: "POST", body: { plan_id: p.id } });
          await renderWorkoutView();
        });
        row.appendChild(btn);
        myEl.appendChild(row);
      }
    }

    const libEl = HG.$("startLibPlansList");
    if (libEl) {
      for (const p of library) {
        const row = document.createElement("div");
        row.className = "list-item start-row";
        row.innerHTML = `<div class="info">
          <strong>${HG.escapeHtml(p.name)}</strong>
          <span class="muted small">${p.exercises.length} exercise(s)${p.description ? " · " + HG.escapeHtml(p.description) : ""}</span>
        </div>`;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn primary start-btn";
        btn.textContent = "Start";
        btn.addEventListener("click", async () => {
          await HG.api("api/sessions/start", { method: "POST", body: { plan_id: p.id } });
          await renderWorkoutView();
        });
        row.appendChild(btn);
        libEl.appendChild(row);
      }
    }
  }

  function renderActiveSession(root) {
    const s = activeSession;
    const startedMs = Date.parse(s.started_at);

    root.innerHTML = `
      <div class="session-banner">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="pill">LIVE SESSION</span>
            <strong style="font-size:1.15rem">${HG.escapeHtml(s.title)}</strong>
          </div>
          <div class="session-stats">
            <span>Elapsed: <strong id="liveElapsed">00:00</strong></span>
            <span>Volume: <strong id="liveVolume">${HG.fmtVolume(s.total_volume_lb)}</strong></span>
          </div>
        </div>
        <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn small-btn" id="addSessionExBtn">+ Add Exercise</button>
          <button type="button" class="btn primary" id="endSessionBtn">End Session</button>
          <button type="button" class="btn danger small-btn" id="cancelSessionBtn">Discard</button>
        </div>
      </div>
      <div id="sessionExercisesWrap"></div>
    `;

    const tick = () => {
      const el = HG.$("liveElapsed");
      if (!el) return stopElapsedClock();
      const secs = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
      el.textContent = HG.fmtDuration(secs);
    };
    tick();
    elapsedTimer = setInterval(tick, 1000);

    HG.$("addSessionExBtn").addEventListener("click", openAddExerciseModal);
    HG.$("endSessionBtn").addEventListener("click", handleEndSession);
    HG.$("cancelSessionBtn").addEventListener("click", async () => {
      if (!confirm("Discard this in-progress workout session?")) return;
      await HG.api(`api/sessions/${s.id}`, { method: "DELETE" });
      stopRestTimer();
      await renderWorkoutView();
    });

    const wrap = HG.$("sessionExercisesWrap");
    if (!s.exercises.length) {
      wrap.innerHTML = '<div class="card"><p class="muted">No exercises yet. Tap <strong>+ Add Exercise</strong> to start logging.</p></div>';
      return;
    }

    if (activeExIndex < 0) activeExIndex = 0;
    if (activeExIndex >= s.exercises.length) activeExIndex = s.exercises.length - 1;

    const totalEx = s.exercises.length;
    const ex = s.exercises[activeExIndex];

    // Pager bar (Prev / Exercise X of Y / Next)
    const pager = document.createElement("div");
    pager.className = "ex-pager";
    pager.innerHTML = `
      <button type="button" class="btn small-btn" id="exPrevBtn" ${activeExIndex === 0 ? "disabled" : ""}>‹ Prev</button>
      <span class="ex-pager-title">Exercise ${activeExIndex + 1} of ${totalEx}</span>
      <button type="button" class="btn small-btn" id="exNextBtn" ${activeExIndex >= totalEx - 1 ? "disabled" : ""}>Next ›</button>
    `;
    wrap.appendChild(pager);

    // Clickable exercise pill strip
    const dots = document.createElement("div");
    dots.className = "ex-dots";
    s.exercises.forEach((item, i) => {
      const done = isExerciseComplete(item);
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "ex-dot" + (i === activeExIndex ? " active" : "") + (done ? " completed" : "");
      const ssTag = item.superset_group ? `[${item.superset_group}] ` : "";
      pill.textContent = `${done ? "✓ " : `${i + 1}. `}${ssTag}${item.exercise_name}`;
      pill.addEventListener("click", () => {
        activeExIndex = i;
        renderActiveSession(root);
      });
      dots.appendChild(pill);
    });
    wrap.appendChild(dots);

    // Keep active pill scrolled into view
    const activePill = dots.querySelector(".ex-dot.active");
    if (activePill) activePill.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });

    pager.querySelector("#exPrevBtn").addEventListener("click", () => {
      if (activeExIndex > 0) { activeExIndex -= 1; renderActiveSession(root); }
    });
    pager.querySelector("#exNextBtn").addEventListener("click", () => {
      if (activeExIndex < totalEx - 1) { activeExIndex += 1; renderActiveSession(root); }
    });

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
          renderActiveSession(root);
        } else if (dx > 0 && activeExIndex > 0) {
          activeExIndex -= 1;
          renderActiveSession(root);
        }
      }
    }, { passive: true });

    const card = document.createElement("div");
    card.className = "ex-card" + (ex.superset_group ? " superset" : "");

    const lastText = formatLastHint(ex);
    card.innerHTML = `
      <div class="card-head" style="margin-bottom:4px;flex-wrap:nowrap;align-items:flex-start">
        <div style="min-width:0">
          ${ex.superset_group ? `<span class="pill blue">Superset ${HG.escapeHtml(ex.superset_group)}</span> ` : ""}
          <strong>${HG.escapeHtml(ex.exercise_name)}</strong>
          ${ex.exercise_url ? ` <a class="pill blue" href="${HG.escapeHtml(ex.exercise_url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">Link ↗</a>` : ""}
        </div>
        <button type="button" class="btn small-btn add-set-btn" style="flex-shrink:0">+ Add Set</button>
      </div>
      <div class="muted small" style="margin-bottom:${lastText ? "2px" : "8px"}">
        Target: ${ex.target_sets} sets × ${ex.target_rep_min}-${ex.target_rep_max} reps · Rest ${ex.target_rest_sec}s
      </div>
      ${lastText ? `<div class="muted small" style="margin-bottom:8px">Last time: ${HG.escapeHtml(lastText)}</div>` : ""}
      <div class="set-table"></div>
    `;

    card.querySelector(".add-set-btn").addEventListener("click", async () => {
      activeSession = await HG.api(`api/sessions/${s.id}/exercises/${ex.id}/sets`, { method: "POST" });
      renderActiveSession(root);
    });

    const table = card.querySelector(".set-table");
    const onSetStateChanged = (fromKeyboard = false) => {
      if (isExerciseComplete(ex)) {
        const nextIdx = s.exercises.findIndex((item, i) => i > activeExIndex && !isExerciseComplete(item));
        const fallbackIdx = nextIdx >= 0 ? nextIdx : s.exercises.findIndex((item, i) => i !== activeExIndex && !isExerciseComplete(item));
        if (fallbackIdx >= 0) {
          setTimeout(() => {
            if (activeSession && activeSession.id === s.id && isExerciseComplete(ex)) {
              activeExIndex = fallbackIdx;
              renderActiveSession(root);
            }
          }, 450);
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

    // Progressive set reveal: show all completed sets up to and including the first incomplete set
    const firstIncSetIdx = ex.sets.findIndex((st) => !isSetComplete(ex, st));
    const visibleCount = firstIncSetIdx === -1 ? ex.sets.length : firstIncSetIdx + 1;
    const visibleSets = ex.sets.slice(0, visibleCount);
    const hiddenCount = ex.sets.length - visibleSets.length;

    if (hiddenCount > 0) {
      const rem = document.createElement("div");
      rem.className = "muted small";
      rem.style.textAlign = "center";
      rem.style.padding = "0 0 2px";
      rem.textContent = `${hiddenCount} more planned set${hiddenCount === 1 ? "" : "s"} remaining`;
      table.appendChild(rem);
    }
    for (const st of visibleSets.slice().reverse()) {
      table.appendChild(buildSetRow(s.id, ex, st, onSetStateChanged));
    }
    stage.appendChild(card);
    wrap.appendChild(stage);
  }

  function formatLastHint(ex) {
    const lp = ex.last_performance;
    if (!lp || !lp.sets || !lp.sets.length) return "";
    const first = lp.sets[0];
    if (ex.laterality === "unilateral") {
      if (first.left_weight_lb != null || first.left_reps != null) {
        return `${lp.date}: L ${first.left_weight_lb ?? 0}lb×${first.left_reps ?? 0} / R ${first.right_weight_lb ?? 0}lb×${first.right_reps ?? 0}`;
      }
    } else if (first.weight_lb != null || first.reps != null) {
      return `${lp.date}: ${first.weight_lb ?? 0}lb × ${first.reps ?? 0} (${lp.sets.length} sets)`;
    }
    return "";
  }

  function refreshVolumeDisplay() {
    let total = 0;
    for (const ex of activeSession.exercises) {
      for (const st of ex.sets) {
        total += Number(st.volume_lb || 0);
      }
    }
    activeSession.total_volume_lb = Math.round(total * 10) / 10;
    const el = HG.$("liveVolume");
    if (el) el.textContent = HG.fmtVolume(activeSession.total_volume_lb);
  }

  function buildSetRow(sessionId, ex, st, onCompleted) {
    const row = document.createElement("div");
    const label = st.is_extra ? `#${st.set_number}+` : `#${st.set_number}`;

    if (ex.laterality === "unilateral") {
      const bothDone = Boolean(st.left_done && st.right_done);
      const tab = bothDone ? ' tabindex="-1"' : "";
      row.className = "set-row uni-row" + (bothDone ? " done-row" : "");
      row.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px">
          <strong class="small">Set ${label}</strong>
          <button type="button" class="btn danger small-btn del-set-btn" title="Remove set" style="padding:3px 8px">✕</button>
        </div>
        <form class="uni-form" style="display:flex;flex-direction:column;gap:6px">
          <div class="uni-side">
            <span class="pill amber" style="text-align:center">L</span>
            <input type="number" step="0.5" min="0" enterkeyhint="next" class="lw" placeholder="lbs" value="${st.left_weight_lb ?? ""}"${tab}>
            <input type="number" min="0" enterkeyhint="next" class="lr" placeholder="Reps" value="${st.left_reps ?? ""}"${tab}>
            <button type="button" class="done-btn l-done ${st.left_done ? "checked" : ""}" aria-label="Left done">✓</button>
          </div>
          <div class="uni-side">
            <span class="pill blue" style="text-align:center">R</span>
            <input type="number" step="0.5" min="0" enterkeyhint="next" class="rw" placeholder="lbs" value="${st.right_weight_lb ?? ""}"${tab}>
            <input type="number" min="0" enterkeyhint="done" class="rr" placeholder="Reps" value="${st.right_reps ?? ""}"${tab}>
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

      const save = async (triggerRest = false, fromKeyboard = false) => {
        if (lw.value !== "" && rw.value === "") rw.value = lw.value;
        st.left_weight_lb = lw.value === "" ? null : Number(lw.value);
        st.left_reps = lr.value === "" ? null : parseInt(lr.value, 10);
        st.right_weight_lb = rw.value === "" ? null : Number(rw.value);
        st.right_reps = rr.value === "" ? null : parseInt(rr.value, 10);
        const res = await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, {
          method: "PATCH",
          body: {
            left_weight_lb: st.left_weight_lb,
            left_reps: st.left_reps,
            left_done: st.left_done,
            right_weight_lb: st.right_weight_lb,
            right_reps: st.right_reps,
            right_done: st.right_done,
          },
        });
        st.volume_lb = res.volume_lb;
        row.classList.toggle("done-row", st.left_done && st.right_done);
        refreshVolumeDisplay();
        if (triggerRest && st.left_done && st.right_done) {
          if (ex.target_rest_sec > 0) startRestTimer(ex.target_rest_sec);
          if (onCompleted) onCompleted(fromKeyboard);
        }
      };

      let skipChange = false;
      [lw, lr, rw, rr].forEach((inp) => inp.addEventListener("change", () => { if (!skipChange) save(false); }));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const active = document.activeElement;
        if (active === lw) { lr.focus(); return; }
        if (active === lr && lr.value !== "" && (lw.value !== "" || ex.load_type === "bodyweight") && !st.left_done) {
          skipChange = true;
          st.left_done = true;
          lBtn.classList.add("checked");
          save(true, true).then(() => {
            skipChange = false;
            if (!st.right_done) rr.focus();
          });
          return;
        }
        if (active === rw) { rr.focus(); return; }
        if (rr.value !== "" && (rw.value !== "" || ex.load_type === "bodyweight") && !st.right_done) {
          skipChange = true;
          st.right_done = true;
          rBtn.classList.add("checked");
          rr.blur();
          save(true, true).finally(() => { skipChange = false; });
        }
      });
      lBtn.addEventListener("click", () => {
        st.left_done = !st.left_done;
        lBtn.classList.toggle("checked", st.left_done);
        save(st.left_done);
      });
      rBtn.addEventListener("click", () => {
        st.right_done = !st.right_done;
        rBtn.classList.toggle("checked", st.right_done);
        save(st.right_done);
      });
      row.querySelector(".del-set-btn").addEventListener("click", async () => {
        await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, { method: "DELETE" });
        await renderWorkoutView();
      });
      return row;
    }

    // Bilateral row
    const biTab = st.done ? ' tabindex="-1"' : "";
    row.className = "set-row uni-row" + (st.done ? " done-row" : "");
    const wPlaceholder = ex.load_type === "per_hand" ? "1 DB lbs" : ex.load_type === "bodyweight" ? "+lbs" : "lbs";
    row.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px">
        <strong class="small">Set ${label}</strong>
        <button type="button" class="btn danger small-btn del-set-btn" title="Remove set" style="padding:3px 8px">✕</button>
      </div>
      <form class="bi-main">
        <input type="number" step="0.5" min="0" enterkeyhint="next" class="w-inp" placeholder="${wPlaceholder}" value="${st.weight_lb ?? ""}"${biTab}>
        <input type="number" min="0" enterkeyhint="done" class="r-inp" placeholder="Reps" value="${st.reps ?? ""}"${biTab}>
        <button type="button" class="done-btn b-done ${st.done ? "checked" : ""}" aria-label="Set done">✓</button>
        <button type="submit" hidden></button>
      </form>
    `;

    const form = row.querySelector("form.bi-main");
    const wInp = row.querySelector(".w-inp");
    const rInp = row.querySelector(".r-inp");
    const dBtn = row.querySelector(".b-done");

    const save = async (triggerRest = false, fromKeyboard = false) => {
      st.weight_lb = wInp.value === "" ? null : Number(wInp.value);
      st.reps = rInp.value === "" ? null : parseInt(rInp.value, 10);
      const res = await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, {
        method: "PATCH",
        body: {
          weight_lb: st.weight_lb,
          reps: st.reps,
          done: st.done,
        },
      });
      st.volume_lb = res.volume_lb;
      row.classList.toggle("done-row", st.done);
      refreshVolumeDisplay();
      if (triggerRest && st.done) {
        if (ex.target_rest_sec > 0) startRestTimer(ex.target_rest_sec);
        if (onCompleted) onCompleted(fromKeyboard);
      }
    };

    let skipChange = false;
    [wInp, rInp].forEach((inp) => inp.addEventListener("change", () => { if (!skipChange) save(false); }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (document.activeElement === wInp) {
        rInp.focus();
        return;
      }
      if (rInp.value !== "" && (wInp.value !== "" || ex.load_type === "bodyweight") && !st.done) {
        skipChange = true;
        st.done = true;
        dBtn.classList.add("checked");
        rInp.blur();
        save(true, true).finally(() => { skipChange = false; });
      }
    });
    dBtn.addEventListener("click", () => {
      st.done = !st.done;
      dBtn.classList.toggle("checked", st.done);
      save(st.done);
    });
    row.querySelector(".del-set-btn").addEventListener("click", async () => {
      await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, { method: "DELETE" });
      await renderWorkoutView();
    });
    return row;
  }

  async function openAddExerciseModal() {
    const exs = await HG.ensureExercises();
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
          <label class="field"><span>Rest (sec)</span><input id="pickSessRest" type="number" min="0" max="600" value="90"></label>
          <label class="field"><span>Superset (opt)</span><input id="pickSessSS" maxlength="4" placeholder="A, B..."></label>
        </div>
        <button class="btn primary full" type="submit">Add to Workout</button>
      </form>`
    );
    HG.wireExercisePicker("sessExFilterBar", "pickSessEx", exs);
    HG.$("addSessExForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const exId = parseInt(HG.$("pickSessEx").value, 10);
      if (!exId) return;
      activeSession = await HG.api(`api/sessions/${activeSession.id}/exercises`, {
        method: "POST",
        body: {
          exercise_id: exId,
          sets: parseInt(HG.$("pickSessSets").value, 10) || 3,
          rest_sec: parseInt(HG.$("pickSessRest").value, 10) || 90,
          superset_group: HG.$("pickSessSS").value.trim(),
        },
      });
      activeExIndex = Math.max(0, activeSession.exercises.length - 1);
      HG.closeModal();
      renderActiveSession(HG.$("view-workout"));
    });
  }

  async function handleEndSession() {
    const s = activeSession;
    const notes = prompt("Optional workout notes (or leave blank):", s.notes || "");
    if (notes === null) return;
    const res = await HG.api(`api/sessions/${s.id}/end`, {
      method: "POST",
      body: { notes },
    });
    stopElapsedClock();
    stopRestTimer();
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
                   <span class="pill">${p.type === "max_weight" ? "Max Weight" : "Est. 1RM"}: ${p.value_lb} lb</span></div>`
              )
              .join("")}
          </div>
        </div>`
      : "";

    HG.openModal(
      "Workout Complete!",
      `<div class="kpi-grid">
        <div class="kpi"><div class="kpi-label">Duration</div><div class="kpi-val">${HG.fmtDuration(fin.duration_sec)}</div></div>
        <div class="kpi"><div class="kpi-label">Total Volume</div><div class="kpi-val">${HG.fmtVolume(fin.total_volume_lb)}</div></div>
      </div>
      ${prHtml}
      <button type="button" class="btn primary full" id="doneSummaryBtn">Done</button>`
    );
    HG.$("doneSummaryBtn").addEventListener("click", () => {
      HG.closeModal();
      renderWorkoutView();
    });
  }

  HG.renderWorkoutView = renderWorkoutView;
})();
