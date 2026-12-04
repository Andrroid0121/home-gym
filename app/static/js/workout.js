(() => {
  const HG = window.HG;
  let activeSession = null;
  let activeExIndex = 0;
  let elapsedTimer = null;
  let restRemaining = 0;
  let restEndMs = 0;
  let restPausedRemaining = 0;
  let restTimer = null;
  let activeHoldTimer = null;
  let gymEquipCache = null;
  const setSaveQueues = new Map();
  const startCollapsed = { my: true, lib: true };

  function playRestChime() {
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

  async function ensureGymEquipment() {
    if (gymEquipCache) return gymEquipCache;
    try {
      const d = await HG.api("api/equipment");
      gymEquipCache = d.equipment || [];
    } catch (_) {
      gymEquipCache = [];
    }
    return gymEquipCache;
  }

  function computePlateBreakdown(targetWeight, barWeight, platePairs, twoSides) {
    const target = Number(targetWeight) || 0;
    const bar = twoSides ? (Number(barWeight) || 0) : 0;
    const loadNeeded = target - bar;
    if (loadNeeded <= 0) {
      return { perSide: [], remainder: 0, bar, loaded: bar };
    }
    let rem = twoSides ? loadNeeded / 2 : loadNeeded;
    // Available plates sorted heaviest first
    const available = Object.entries(platePairs || {})
      .map(([w, pairs]) => ({ w: parseFloat(w), count: twoSides ? parseInt(pairs, 10) : parseInt(pairs, 10) * 2 }))
      .filter((p) => !Number.isNaN(p.w) && p.w > 0 && !Number.isNaN(p.count) && p.count > 0)
      .sort((a, b) => b.w - a.w);
    const used = [];
    for (const p of available) {
      let left = p.count;
      while (left > 0 && rem + 1e-6 >= p.w) {
        used.push(p.w);
        rem = Math.round((rem - p.w) * 100) / 100;
        left -= 1;
      }
    }
    const perSideSum = used.reduce((a, b) => a + b, 0);
    const loaded = bar + (twoSides ? perSideSum * 2 : perSideSum);
    return { perSide: used, remainder: Math.max(0, Math.round(rem * (twoSides ? 2 : 1) * 100) / 100), bar, loaded };
  }

  async function openPlateCalcModal(ex) {
    const equip = await ensureGymEquipment();
    const barbells = equip.filter((e) => e.category === "barbell");
    const plateEntries = equip.filter((e) => e.category === "plates");
    // Merge all plate pairs across plate items
    const mergedPairs = {};
    for (const pe of plateEntries) {
      for (const [w, cnt] of Object.entries(pe.config?.pairs || {})) {
        mergedPairs[w] = (mergedPairs[w] || 0) + (parseInt(cnt, 10) || 0);
      }
    }
    const hasInventory = Object.keys(mergedPairs).length > 0;
    const defaultPairs = hasInventory ? mergedPairs : { "45": 4, "25": 2, "10": 4, "5": 2, "2.5": 2 };
    const defaultBar = barbells.length ? (Number(barbells[0].config?.bar_weight) || 45) : 45;
    const isPulley = ex.equipment_category === "pulley";
    const activeSet = ex.sets.find((st) => !isSetComplete(ex, st)) || ex.sets[ex.sets.length - 1];
    const startW = activeSet ? (activeSet.weight_lb ?? activeSet.left_weight_lb ?? (isPulley ? 50 : 135)) : (isPulley ? 50 : 135);

    HG.openModal(
      "Plate Calculator",
      `<div class="grid-2">
        <label class="field">
          <span>Target Weight (lb)</span>
          <input id="pcTarget" type="number" step="2.5" min="0" value="${startW}">
        </label>
        <label class="field">
          <span>Setup</span>
          <select id="pcMode">
            <option value="barbell" ${!isPulley ? "selected" : ""}>Barbell (${defaultBar} lb bar, per side)</option>
            <option value="pin" ${isPulley ? "selected" : ""}>Pulley Pin (total plates)</option>
          </select>
        </label>
      </div>
      <div id="pcResult" style="margin-top:10px"></div>
      ${!hasInventory ? '<div class="muted small" style="margin-top:10px">Tip: Add your Plates in the Gym tab to calculate with your exact inventory.</div>' : ""}`
    );

    const update = () => {
      const target = parseFloat(HG.$("pcTarget").value) || 0;
      const twoSides = HG.$("pcMode").value === "barbell";
      const res = computePlateBreakdown(target, defaultBar, defaultPairs, twoSides);
      const box = HG.$("pcResult");
      if (twoSides && target < res.bar) {
        box.innerHTML = `<div class="muted small">Target is less than the ${res.bar} lb bar.</div>`;
        return;
      }
      if (!res.perSide.length) {
        box.innerHTML = `<div class="panel" style="margin:0"><strong>${twoSides ? `Empty ${res.bar} lb bar` : "No plates"}</strong></div>`;
        return;
      }
      const pills = res.perSide.map((w) => `<span class="plate-chip">${w}</span>`).join("");
      box.innerHTML = `
        <div class="panel" style="margin:0">
          <div class="muted small" style="margin-bottom:8px">${twoSides ? `Load per side (${res.bar} lb bar → ${res.loaded} lb total)` : `Load on pin (${res.loaded} lb total)`}</div>
          <div class="plate-chips">${pills}</div>
          ${res.remainder > 0 ? `<div class="err" style="margin-top:8px">Short by ${res.remainder} lb with your current plate inventory.</div>` : ""}
        </div>`;
    };
    HG.$("pcTarget").addEventListener("input", update);
    HG.$("pcMode").addEventListener("change", update);
    update();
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
      if (changed) {
        queueSetPatch(sessionId, nextSet, () => ({
          is_warmup: Boolean(nextSet.is_warmup),
          left_weight_lb: nextSet.left_weight_lb,
          left_reps: nextSet.left_reps,
          left_done: Boolean(nextSet.left_done),
          right_weight_lb: nextSet.right_weight_lb,
          right_reps: nextSet.right_reps,
          right_done: Boolean(nextSet.right_done),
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
      if (changed) {
        queueSetPatch(sessionId, nextSet, () => ({
          is_warmup: Boolean(nextSet.is_warmup),
          weight_lb: nextSet.weight_lb,
          reps: nextSet.reps,
          done: Boolean(nextSet.done),
        }));
      }
    }
  }

  function firstIncompleteIndex(session) {
    const idx = (session.exercises || []).findIndex((ex) => !isExerciseComplete(ex));
    return idx >= 0 ? idx : 0;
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
        stopRestTimer();
        playRestChime();
      } else {
        HG.$("restClock").textContent = HG.fmtClock(restRemaining);
      }
    }, 500);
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

  function stopRestTimer() {
    if (restTimer) {
      clearInterval(restTimer);
      restTimer = null;
    }
    restRemaining = 0;
    restEndMs = 0;
    restPausedRemaining = 0;
    HG.$("restBar").hidden = true;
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
    const suggested = plansData.suggested || null;
    const activePlanId = plansData.active_plan_id ?? null;

    const toggleActivePlan = async (planId) => {
      const nextId = activePlanId === planId ? null : planId;
      await HG.api("api/plans/active", { method: "PUT", body: { plan_id: nextId } });
      await renderStartView(root);
    };

    const renderExRowsHtml = (exList) =>
      (exList || [])
        .map((e) => {
          const reps = e.rep_min === e.rep_max ? `${e.rep_min}` : `${e.rep_min}-${e.rep_max}`;
          const unit = e.load_type === "timed" ? "s" : "";
          const ss = e.superset_group ? `<span class="pill blue">${HG.escapeHtml(e.superset_group)}</span>` : "";
          return `<div class="plan-ex-row">
            <span class="plan-ex-name">${ss}<span>${HG.escapeHtml(e.exercise_name)}</span></span>
            <span class="plan-ex-meta">${e.sets} × ${reps}${unit} · ${e.rest_sec}s</span>
          </div>`;
        })
        .join("");

    const isSuggestedActive = Boolean(suggested && activePlanId != null && suggested.plan_id === activePlanId);
    const suggestedHtml = suggested
      ? `<div class="card" style="border-color:rgba(34,197,94,0.45)">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="muted small" style="font-weight:600;text-transform:uppercase;letter-spacing:0.04em">${isSuggestedActive ? "Active Plan · Up Next" : "Suggested Next Session"}</span>
            ${suggested.day_name ? `<span class="pill muted-pill">${HG.escapeHtml(suggested.plan_name)}</span>` : ""}
          </div>
          <div class="plan-card" style="margin:0;border-color:rgba(34,197,94,0.35)">
            <div class="plan-card-head" style="flex-wrap:nowrap;align-items:center">
              <div style="min-width:0;flex:1">
                <button type="button" class="section-toggle collapsed" id="suggestedExToggle" aria-expanded="false" style="font-size:1.12rem;padding:2px 0">
                  <span class="caret">▾</span>
                  <span style="min-width:0">${HG.escapeHtml(suggested.day_name || suggested.plan_name)}</span>
                </button>
                <div class="muted small" style="margin-top:3px">${HG.fmtPlanMeta((suggested.exercises || []).length, suggested.total_sets ?? 0, suggested.est_minutes ?? 0)}</div>
              </div>
              <button type="button" class="btn primary start-btn" id="startSuggestedBtn">Start</button>
            </div>
            <div class="plan-ex-list" id="suggestedExList" hidden>${renderExRowsHtml(suggested.exercises)}</div>
          </div>
        </div>`
      : "";

    root.innerHTML = `
      ${suggestedHtml}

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

      <div class="card">
        <div class="list-item start-row">
          <div class="info">
            <strong>Custom Session</strong>
            <span class="muted small">Build as you go by adding exercises during your session</span>
          </div>
          <button type="button" class="btn primary start-btn" id="startCustomBtn">Start</button>
        </div>
      </div>
    `;

    if (suggested) {
      const sTog = HG.$("suggestedExToggle");
      const sList = HG.$("suggestedExList");
      sTog.addEventListener("click", () => {
        const open = sList.hidden;
        sList.hidden = !open;
        sTog.classList.toggle("collapsed", !open);
        sTog.setAttribute("aria-expanded", String(open));
      });
      HG.$("startSuggestedBtn").addEventListener("click", async () => {
        await HG.api("api/sessions/start", {
          method: "POST",
          body: { plan_id: suggested.plan_id, day_id: suggested.day_id },
        });
        await renderWorkoutView();
      });
    }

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

    const buildStartPlanCard = (p) => {
      const card = document.createElement("div");
      const isActive = activePlanId != null && p.id === activePlanId;
      card.className = "plan-card";
      if (isActive) card.style.borderColor = "rgba(34, 197, 94, 0.55)";
      const planDays = (p.days && p.days.length) ? p.days : [{ id: null, name: "Day 1", exercises: p.exercises || [] }];
      const activeBtnHtml = `<button type="button" class="btn ${isActive ? "blue" : ""} small-btn active-plan-btn" title="${isActive ? "Clear active plan" : "Set as active plan"}">${isActive ? "Active ✓" : "Set Active"}</button>`;

      if (planDays.length === 1) {
        const d0 = planDays[0];
        const exList = d0.exercises || [];
        const exRowsHtml = renderExRowsHtml(exList);
        const metaText = HG.fmtPlanMeta(exList.length, d0.total_sets ?? p.total_sets ?? 0, d0.est_minutes ?? p.est_minutes ?? 0);
        card.innerHTML = `
          <div class="plan-card-head" style="flex-wrap:nowrap;align-items:center">
            <div style="min-width:0;flex:1">
              <button type="button" class="section-toggle collapsed plan-ex-toggle" aria-expanded="false" style="font-size:0.96rem;padding:2px 0;width:100%">
                <span class="caret">▾</span>
                <span style="min-width:0">${HG.escapeHtml(p.name)}</span>
              </button>
              <div class="muted small" style="margin-top:2px">${metaText}</div>
            </div>
            <div class="plan-card-acts">
              ${activeBtnHtml}
            </div>
          </div>
          <div class="plan-card-body" hidden>
            ${p.description ? `<p class="plan-card-desc" style="margin:8px 0 0">${HG.escapeHtml(p.description)}</p>` : ""}
            <div class="plan-days-start-list">
              <div class="plan-day-start-row">
                <div class="plan-card-head" style="flex-wrap:nowrap;align-items:center">
                  <div style="min-width:0;flex:1">
                    <strong style="font-size:0.94rem">Workout</strong>
                    <div class="muted small" style="margin-top:2px">${metaText}</div>
                  </div>
                  <button type="button" class="btn primary start-btn">Start</button>
                </div>
                ${exList.length ? `<div class="plan-ex-list">${exRowsHtml}</div>` : ""}
              </div>
            </div>
          </div>
        `;
        const tog = card.querySelector(".plan-ex-toggle");
        const bodyEl = card.querySelector(".plan-card-body");
        tog.addEventListener("click", () => {
          const open = bodyEl.hidden;
          bodyEl.hidden = !open;
          tog.classList.toggle("collapsed", !open);
          tog.setAttribute("aria-expanded", String(open));
        });
        card.querySelector(".active-plan-btn").addEventListener("click", () => toggleActivePlan(p.id));
        card.querySelector(".start-btn").addEventListener("click", async () => {
          await HG.api("api/sessions/start", { method: "POST", body: { plan_id: p.id, day_id: planDays[0].id } });
          await renderWorkoutView();
        });
        return card;
      }

      // Multi-day plan card: collapsed by default (tap title row to expand days & description)
      const multiMeta = p.est_minutes
        ? `${planDays.length} days · Avg Est. ${p.est_minutes}m`
        : `${planDays.length} days`;
      card.innerHTML = `
        <div class="plan-card-head" style="flex-wrap:nowrap;align-items:center">
          <div style="min-width:0;flex:1">
            <button type="button" class="section-toggle collapsed plan-card-toggle" aria-expanded="false" style="font-size:0.96rem;padding:2px 0;width:100%">
              <span class="caret">▾</span>
              <span style="min-width:0">${HG.escapeHtml(p.name)}</span>
            </button>
            <div class="muted small" style="margin-top:2px">${multiMeta}</div>
          </div>
          <div class="plan-card-acts">
            ${activeBtnHtml}
          </div>
        </div>
        <div class="plan-card-body" hidden>
          ${p.description ? `<p class="plan-card-desc" style="margin:8px 0 0">${HG.escapeHtml(p.description)}</p>` : ""}
          <div class="plan-days-start-list"></div>
        </div>
      `;
      card.querySelector(".active-plan-btn").addEventListener("click", () => toggleActivePlan(p.id));
      const planTog = card.querySelector(".plan-card-toggle");
      const planBody = card.querySelector(".plan-card-body");
      planTog.addEventListener("click", () => {
        const open = planBody.hidden;
        planBody.hidden = !open;
        planTog.classList.toggle("collapsed", !open);
        planTog.setAttribute("aria-expanded", String(open));
      });
      const daysWrap = card.querySelector(".plan-days-start-list");
      planDays.forEach((d, idx) => {
        const exList = d.exercises || [];
        const isUpNext = p.next_day_id != null && p.next_day_id === d.id;
        const dRow = document.createElement("div");
        dRow.className = "plan-day-start-row" + (isUpNext ? " up-next" : "");
        const dayMeta = HG.fmtPlanMeta(exList.length, d.total_sets ?? 0, d.est_minutes ?? 0);
        dRow.innerHTML = `
          <div class="plan-card-head" style="flex-wrap:nowrap;align-items:center">
            <div style="min-width:0;flex:1">
              ${exList.length
                ? `<button type="button" class="section-toggle collapsed plan-ex-toggle" aria-expanded="false" style="font-size:0.94rem;padding:2px 0;width:100%">
                    <span class="caret">▾</span>
                    <span style="min-width:0">Day ${idx + 1}: ${HG.escapeHtml(d.name)}</span>
                    ${isUpNext ? '<span class="pill" style="flex-shrink:0">Up Next</span>' : ""}
                  </button>`
                : `<div class="plan-card-title">
                    <strong style="font-size:0.94rem">Day ${idx + 1}: ${HG.escapeHtml(d.name)}</strong>
                    ${isUpNext ? '<span class="pill">Up Next</span>' : ""}
                  </div>`}
              <div class="muted small" style="margin-top:2px">${dayMeta}</div>
            </div>
            <button type="button" class="btn primary start-btn">Start</button>
          </div>
          ${exList.length ? `<div class="plan-ex-list" hidden>${renderExRowsHtml(exList)}</div>` : ""}
        `;
        const tog = dRow.querySelector(".plan-ex-toggle");
        const listEl = dRow.querySelector(".plan-ex-list");
        if (tog && listEl) {
          tog.addEventListener("click", () => {
            const open = listEl.hidden;
            listEl.hidden = !open;
            tog.classList.toggle("collapsed", !open);
            tog.setAttribute("aria-expanded", String(open));
          });
        }
        dRow.querySelector(".start-btn").addEventListener("click", async () => {
          await HG.api("api/sessions/start", { method: "POST", body: { plan_id: p.id, day_id: d.id } });
          await renderWorkoutView();
        });
        daysWrap.appendChild(dRow);
      });
      return card;
    };

    if (!myPlans.length) {
      myEl.innerHTML = '<div class="muted small">No personal plans yet. Copy one from Gym Plans or create one in the Plans tab.</div>';
    } else {
      for (const p of myPlans) {
        myEl.appendChild(buildStartPlanCard(p));
      }
    }

    const libEl = HG.$("startLibPlansList");
    if (libEl) {
      for (const p of library) {
        libEl.appendChild(buildStartPlanCard(p));
      }
    }
  }

  function renderActiveSession(root) {
    stopElapsedClock();
    stopHoldTimer();
    const s = activeSession;
    const startedMs = Date.parse(s.started_at);
    const pausedSec = Number(s.paused_sec || 0);
    const isPaused = Boolean(s.is_paused);

    root.innerHTML = `
      <div class="session-banner${isPaused ? " paused" : ""}">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            ${isPaused ? '<span class="pill amber">PAUSED</span>' : '<span class="pill">LIVE SESSION</span>'}
            <strong style="font-size:1.15rem">${HG.escapeHtml(s.title)}</strong>
          </div>
          <div class="session-stats">
            <span>Elapsed: <strong id="liveElapsed">00:00</strong></span>
            <span>Volume: <strong id="liveVolume">${HG.fmtVolume(s.total_volume_lb)}</strong></span>
          </div>
        </div>
        <div class="actions" style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn small-btn" id="addSessionExBtn">+ Add Exercise</button>
          <button type="button" class="btn ${isPaused ? "blue" : ""} small-btn" id="pauseSessionBtn">${isPaused ? "Resume" : "Pause"}</button>
          <button type="button" class="btn primary" id="endSessionBtn">End Session</button>
          <button type="button" class="btn danger small-btn" id="cancelSessionBtn">Discard</button>
        </div>
      </div>
      <div id="sessionExercisesWrap"></div>
    `;

    const tick = () => {
      const el = HG.$("liveElapsed");
      if (!el) return stopElapsedClock();
      const refMs = isPaused && s.paused_at ? Date.parse(s.paused_at) : Date.now();
      const secs = Math.max(0, Math.floor((refMs - startedMs) / 1000) - pausedSec);
      el.textContent = HG.fmtDuration(secs);
    };
    tick();
    if (!isPaused) {
      elapsedTimer = setInterval(tick, 1000);
    }

    HG.$("addSessionExBtn").addEventListener("click", openAddExerciseModal);
    HG.$("pauseSessionBtn").addEventListener("click", async () => {
      const action = s.is_paused ? "resume" : "pause";
      activeSession = await HG.api(`api/sessions/${s.id}/${action}`, { method: "POST" });
      if (action === "pause") pauseRestTimer();
      else resumeRestTimer();
      renderActiveSession(root);
    });
    HG.$("endSessionBtn").addEventListener("click", () => handleEndSession());
    HG.$("cancelSessionBtn").addEventListener("click", async () => {
      if (!confirm("Discard this in-progress workout session?")) return;
      await HG.api(`api/sessions/${s.id}`, { method: "DELETE" });
      stopElapsedClock();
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
    const showPlates = ex.equipment_category === "barbell" || ex.equipment_category === "pulley";
    card.innerHTML = `
      <div class="card-head" style="margin-bottom:4px;flex-wrap:nowrap;align-items:flex-start">
        <div style="min-width:0">
          ${ex.superset_group ? `<span class="pill blue">Superset ${HG.escapeHtml(ex.superset_group)}</span> ` : ""}
          <strong>${HG.escapeHtml(ex.exercise_name)}</strong>
          ${ex.exercise_url ? ` <a class="pill blue" href="${HG.escapeHtml(ex.exercise_url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">Link ↗</a>` : ""}
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          ${showPlates ? '<button type="button" class="btn small-btn plate-calc-btn" title="Plate calculator">Plates</button>' : ""}
          <button type="button" class="btn small-btn swap-ex-btn" title="Swap exercise">Swap</button>
          <button type="button" class="btn small-btn add-set-btn">+ Add Set</button>
        </div>
      </div>
      <div class="muted small" style="margin-bottom:${lastText ? "2px" : "8px"}">
        Target: ${ex.target_sets} sets × ${ex.target_rep_min === ex.target_rep_max ? ex.target_rep_min : `${ex.target_rep_min}-${ex.target_rep_max}`}${ex.load_type === "timed" ? "s hold" : " reps"} · Rest ${ex.target_rest_sec}s
      </div>
      ${lastText ? `<div class="muted small" style="margin-bottom:8px">Last time: ${HG.escapeHtml(lastText)}</div>` : ""}
      <div class="set-table"></div>
    `;

    const pcBtn = card.querySelector(".plate-calc-btn");
    if (pcBtn) pcBtn.addEventListener("click", () => openPlateCalcModal(ex));
    card.querySelector(".swap-ex-btn").addEventListener("click", () => openSwapExerciseModal(ex));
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

  function bindHoldTimerBtn(btn, targetInput, targetMinSec, onFinish) {
    if (!btn) return;
    btn.addEventListener("click", () => {
      if (activeHoldTimer && activeHoldTimer.btn === btn) {
        const secs = Math.max(1, Math.round((Date.now() - activeHoldTimer.startMs) / 1000));
        stopHoldTimer();
        targetInput.value = String(secs);
        onFinish(secs);
        return;
      }
      stopHoldTimer();
      const startMs = Date.now();
      let chimed = false;
      btn.classList.add("running");
      btn.textContent = "⏹ 00:00";
      const intervalId = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startMs) / 1000);
        btn.textContent = `⏹ ${HG.fmtClock(elapsed)}`;
        if (!chimed && targetMinSec > 0 && elapsed >= targetMinSec) {
          chimed = true;
          playRestChime();
        }
      }, 250);
      activeHoldTimer = { btn, startMs, intervalId };
    });
  }

  function buildSetRow(sessionId, ex, st, onCompleted) {
    const row = document.createElement("div");
    const isTimed = ex.load_type === "timed";
    const noWeightReq = ex.load_type === "bodyweight" || isTimed || Boolean(ex.bar_weight_lb);
    const label = st.is_extra ? `#${st.set_number}+` : `#${st.set_number}`;
    const lpSets = ex.last_performance?.sets || [];
    const prevSet = lpSets[st.set_number - 1] || lpSets[lpSets.length - 1] || null;
    const prevHint = prevSet
      ? (isTimed
          ? (ex.laterality === "unilateral"
              ? (prevSet.left_reps != null ? `Last: ${prevSet.left_reps}s` : "")
              : (prevSet.reps != null ? `Last: ${prevSet.weight_lb ? `+${prevSet.weight_lb}lb · ` : ""}${prevSet.reps}s` : ""))
          : (ex.laterality === "unilateral"
              ? (prevSet.left_reps != null ? `Last: ${prevSet.left_weight_lb ?? 0}×${prevSet.left_reps}` : "")
              : (prevSet.reps != null ? `Last: ${prevSet.weight_lb ?? 0}×${prevSet.reps}` : "")))
      : "";

    if (ex.laterality === "unilateral") {
      const bothDone = Boolean(st.left_done && st.right_done);
      const tab = bothDone ? ' tabindex="-1"' : "";
      row.className = "set-row uni-row" + (bothDone ? " done-row" : "") + (st.is_warmup ? " warmup-row" : "");
      const sideCls = isTimed ? "uni-side timed-uni-side" : "uni-side";
      const uwPh = isTimed ? "+lbs" : "lbs";
      const urPh = isTimed ? "Sec" : "Reps";
      row.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;gap:6px">
          <div style="display:flex;align-items:center;gap:6px">
            <strong class="small">Set ${label}</strong>
            <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}" title="Toggle warm-up set">${st.is_warmup ? "Warm-up" : "W"}</button>
            ${prevHint && !st.is_warmup ? `<span class="muted small">${HG.escapeHtml(prevHint)}</span>` : ""}
          </div>
          <button type="button" class="btn danger small-btn del-set-btn" title="Remove set" style="padding:3px 8px">✕</button>
        </div>
        <form class="uni-form" style="display:flex;flex-direction:column;gap:6px">
          <div class="${sideCls}">
            <span class="pill amber" style="text-align:center">L</span>
            <input type="number" step="0.5" min="0" enterkeyhint="next" class="lw" placeholder="${uwPh}" value="${st.left_weight_lb ?? ""}"${tab}>
            <input type="number" min="0" enterkeyhint="next" class="lr" placeholder="${urPh}" value="${st.left_reps ?? ""}"${tab}>
            ${isTimed ? '<button type="button" class="hold-timer-btn l-timer" title="Start / stop left hold timer">⏱</button>' : ""}
            <button type="button" class="done-btn l-done ${st.left_done ? "checked" : ""}" aria-label="Left done">✓</button>
          </div>
          <div class="${sideCls}">
            <span class="pill blue" style="text-align:center">R</span>
            <input type="number" step="0.5" min="0" enterkeyhint="next" class="rw" placeholder="${uwPh}" value="${st.right_weight_lb ?? ""}"${tab}>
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

      const save = async (triggerRest = false, fromKeyboard = false) => {
        if (lw.value !== "" && rw.value === "") rw.value = lw.value;
        st.left_weight_lb = lw.value === "" ? null : Number(lw.value);
        st.left_reps = lr.value === "" ? null : parseInt(lr.value, 10);
        st.right_weight_lb = rw.value === "" ? null : Number(rw.value);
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
        }));
        row.classList.toggle("done-row", st.left_done && st.right_done);
        refreshVolumeDisplay();
        if (triggerRest && st.left_done && st.right_done) {
          if (isSessionComplete(activeSession)) {
            stopRestTimer();
          } else if (ex.target_rest_sec > 0) {
            startRestTimer(ex.target_rest_sec);
          }
          if (onCompleted) onCompleted(fromKeyboard);
        }
      };

      if (isTimed) {
        bindHoldTimerBtn(row.querySelector(".l-timer"), lr, ex.target_rep_min || 0, () => {
          st.left_done = true;
          lBtn.classList.add("checked");
          save(true);
        });
        bindHoldTimerBtn(row.querySelector(".r-timer"), rr, ex.target_rep_min || 0, () => {
          st.right_done = true;
          rBtn.classList.add("checked");
          save(true);
        });
      }

      let skipChange = false;
      [lw, lr, rw, rr].forEach((inp) => inp.addEventListener("change", () => { if (!skipChange) save(false); }));
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const active = document.activeElement;
        if (active === lw) { lr.focus(); return; }
        if (active === lr && lr.value !== "" && (lw.value !== "" || noWeightReq) && !st.left_done) {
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
        if (rr.value !== "" && (rw.value !== "" || noWeightReq) && !st.right_done) {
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
      const wBtn = row.querySelector(".warmup-btn");
      wBtn.addEventListener("click", () => {
        st.is_warmup = !st.is_warmup;
        wBtn.classList.toggle("active", st.is_warmup);
        wBtn.textContent = st.is_warmup ? "Warm-up" : "W";
        row.classList.toggle("warmup-row", st.is_warmup);
        save(false);
      });
      row.querySelector(".del-set-btn").addEventListener("click", async () => {
        await HG.api(`api/sessions/${sessionId}/sets/${st.id}`, { method: "DELETE" });
        await renderWorkoutView();
      });
      return row;
    }

    // Bilateral row
    const biTab = st.done ? ' tabindex="-1"' : "";
    row.className = "set-row uni-row" + (st.done ? " done-row" : "") + (st.is_warmup ? " warmup-row" : "");
    const wPlaceholder = ex.load_type === "per_hand"
      ? "1 DB lbs"
      : (ex.load_type === "bodyweight" || isTimed)
        ? "+lbs"
        : ex.bar_weight_lb
          ? `${ex.bar_weight_lb} bar`
          : "lbs";
    const rPlaceholder = isTimed ? "Sec" : "Reps";
    row.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;gap:6px">
        <div style="display:flex;align-items:center;gap:6px">
          <strong class="small">Set ${label}</strong>
          <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}" title="Toggle warm-up set">${st.is_warmup ? "Warm-up" : "W"}</button>
          ${prevHint && !st.is_warmup ? `<span class="muted small">${HG.escapeHtml(prevHint)}</span>` : ""}
        </div>
        <button type="button" class="btn danger small-btn del-set-btn" title="Remove set" style="padding:3px 8px">✕</button>
      </div>
      <form class="bi-main${isTimed ? " timed-main" : ""}">
        <input type="number" step="0.5" min="0" enterkeyhint="next" class="w-inp" placeholder="${wPlaceholder}" value="${st.weight_lb ?? ""}"${biTab}>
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

    const save = async (triggerRest = false, fromKeyboard = false) => {
      st.weight_lb = wInp.value === "" ? null : Number(wInp.value);
      st.reps = rInp.value === "" ? null : parseInt(rInp.value, 10);
      if (triggerRest && st.done) {
        autopopulateNextSet(sessionId, ex, st);
      }
      await queueSetPatch(sessionId, st, () => ({
        is_warmup: Boolean(st.is_warmup),
        weight_lb: st.weight_lb,
        reps: st.reps,
        done: Boolean(st.done),
      }));
      row.classList.toggle("done-row", st.done);
      refreshVolumeDisplay();
      if (triggerRest && st.done) {
        if (isSessionComplete(activeSession)) {
          stopRestTimer();
        } else if (ex.target_rest_sec > 0) {
          startRestTimer(ex.target_rest_sec);
        }
        if (onCompleted) onCompleted(fromKeyboard);
      }
    };

    if (isTimed) {
      bindHoldTimerBtn(row.querySelector(".b-timer"), rInp, ex.target_rep_min || 0, () => {
        st.done = true;
        dBtn.classList.add("checked");
        save(true);
      });
    }

    let skipChange = false;
    [wInp, rInp].forEach((inp) => inp.addEventListener("change", () => { if (!skipChange) save(false); }));
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (document.activeElement === wInp) {
        rInp.focus();
        return;
      }
      if (rInp.value !== "" && (wInp.value !== "" || noWeightReq) && !st.done) {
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
    const biWBtn = row.querySelector(".warmup-btn");
    biWBtn.addEventListener("click", () => {
      st.is_warmup = !st.is_warmup;
      biWBtn.classList.toggle("active", st.is_warmup);
      biWBtn.textContent = st.is_warmup ? "Warm-up" : "W";
      row.classList.toggle("warmup-row", st.is_warmup);
      save(false);
    });
    row.querySelector(".del-set-btn").addEventListener("click", async () => {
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
        <label class="field">
          <span>Replacement Exercise</span>
          <select id="pickSwapEx" required></select>
        </label>
        <div class="err" id="swapExErr"></div>
        <button class="btn primary full" type="submit">Swap Exercise</button>
      </form>`
    );
    HG.wireExercisePicker("swapExFilterBar", "pickSwapEx", exs);
    // Pre-filter by the current exercise's primary muscle so similar swaps show up immediately
    const mSel = HG.$("swapExFilterBar")?.querySelector("select");
    if (mSel && ex.primary_muscles && ex.primary_muscles.length) {
      mSel.value = ex.primary_muscles[0];
      mSel.dispatchEvent(new Event("change"));
    }
    HG.$("swapSessExForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      HG.$("swapExErr").textContent = "";
      const newExId = parseInt(HG.$("pickSwapEx").value, 10);
      if (!newExId) return;
      try {
        activeSession = await HG.api(`api/sessions/${activeSession.id}/exercises/${ex.id}/swap`, {
          method: "POST",
          body: { exercise_id: newExId },
        });
        HG.closeModal();
        renderActiveSession(HG.$("view-workout"));
      } catch (err) {
        HG.$("swapExErr").textContent = err.message;
      }
    });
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
    const notes = prefilledNotes !== undefined
      ? prefilledNotes
      : prompt("Optional workout notes (or leave blank):", s.notes || "");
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
                   <span class="pill">${
                     p.type === "longest_hold"
                       ? `Longest Hold: ${HG.fmtDuration(p.value_sec)}`
                       : `${p.type === "max_weight" ? "Max Weight" : "Est. 1RM"}: ${p.value_lb} lb`
                   }</span></div>`
              )
              .join("")}
          </div>
        </div>`
      : "";

    const exHtml = HG.renderSessionExercisesHtml(fin);

    HG.openModal(
      "Workout Complete!",
      `<div class="kpi-grid">
        <div class="kpi"><div class="kpi-label">Duration</div><div class="kpi-val">${HG.fmtDuration(fin.duration_sec)}</div></div>
        <div class="kpi"><div class="kpi-label">Total Volume</div><div class="kpi-val">${HG.fmtVolume(fin.total_volume_lb)}</div></div>
      </div>
      ${fin.notes ? `<p class="small">${HG.escapeHtml(fin.notes)}</p>` : ""}
      ${prHtml}
      ${exHtml}
      <div class="ok" id="savePlanOk" style="margin-bottom:8px"></div>
      <div style="display:flex;flex-direction:column;gap:8px">
        <button type="button" class="btn blue full" id="recapShareBtn">Share Summary Image</button>
        ${fin.exercises && fin.exercises.length ? '<button type="button" class="btn full" id="saveAsPlanBtn">Save as Plan</button>' : ""}
        <button type="button" class="btn primary full" id="doneSummaryBtn">Done</button>
      </div>`
    );
    HG.$("recapShareBtn").addEventListener("click", (e) => HG.shareSessionImage(fin, prs, e.currentTarget));
    const savePlanBtn = HG.$("saveAsPlanBtn");
    if (savePlanBtn) {
      savePlanBtn.addEventListener("click", async () => {
        const name = prompt("Plan name:", fin.title || "My Workout");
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
