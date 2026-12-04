(() => {
  const HG = window.HG;
  const collapsed = { my: true, lib: true };

  async function renderPlansView() {
    const root = HG.$("view-plans");
    root.innerHTML = '<div class="muted small">Loading plans...</div>';
    const data = await HG.api("api/plans");
    const myPlans = data.my_plans || [];
    const library = data.library || [];

    root.innerHTML = `
      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.my ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.my ? "collapsed" : ""}" id="toggleMyPlans" aria-expanded="${!collapsed.my}">
            <span class="caret">▾</span>
            <span>My Plans</span>
            <span class="pill muted-pill">${myPlans.length}</span>
          </button>
          <button type="button" class="btn primary small-btn" id="newMyPlanBtn">+ Add Plan</button>
        </div>
        <div id="plansMyBody" ${collapsed.my ? "hidden" : ""}>
          <div class="list" id="plansMyList" style="margin-top:0"></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.lib ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.lib ? "collapsed" : ""}" id="toggleLibPlans" aria-expanded="${!collapsed.lib}">
            <span class="caret">▾</span>
            <span>Gym Plans</span>
            <span class="pill muted-pill">${library.length}</span>
          </button>
          ${HG.user.admin ? '<button type="button" class="btn primary small-btn" id="newLibPlanBtn">+ Add Plan</button>' : ""}
        </div>
        <div id="plansLibBody" ${collapsed.lib ? "hidden" : ""}>
          <p class="muted small" style="margin:0 0 10px">Pre-built plans you can copy into your personal plans to run or customize.</p>
          <div class="list" id="plansLibList" style="margin-top:0"></div>
        </div>
      </div>
    `;

    HG.$("toggleMyPlans").addEventListener("click", () => {
      collapsed.my = !collapsed.my;
      HG.$("toggleMyPlans").classList.toggle("collapsed", collapsed.my);
      HG.$("toggleMyPlans").setAttribute("aria-expanded", String(!collapsed.my));
      HG.$("plansMyBody").hidden = collapsed.my;
      HG.$("toggleMyPlans").parentElement.style.marginBottom = collapsed.my ? "0" : "12px";
    });

    HG.$("toggleLibPlans").addEventListener("click", () => {
      collapsed.lib = !collapsed.lib;
      HG.$("toggleLibPlans").classList.toggle("collapsed", collapsed.lib);
      HG.$("toggleLibPlans").setAttribute("aria-expanded", String(!collapsed.lib));
      HG.$("plansLibBody").hidden = collapsed.lib;
      HG.$("toggleLibPlans").parentElement.style.marginBottom = collapsed.lib ? "0" : "12px";
    });

    HG.$("newMyPlanBtn").addEventListener("click", () => openPlanBuilder(null, false));
    if (HG.user.admin) {
      HG.$("newLibPlanBtn").addEventListener("click", () => openPlanBuilder(null, true));
    }

    renderPlanList(HG.$("plansMyList"), myPlans, false);
    renderPlanList(HG.$("plansLibList"), library, true);
  }

  function renderPlanList(container, plans, isLibrary) {
    if (!plans.length) {
      container.innerHTML = `<div class="muted small">${
        isLibrary ? "No Gym Plans published yet." : "No personal plans yet. Create one or copy a plan from Gym Plans."
      }</div>`;
      return;
    }
    for (const p of plans) {
      const card = document.createElement("div");
      card.className = "plan-card";
      const planDays = (p.days && p.days.length) ? p.days : [{ id: null, name: "Day 1", exercises: p.exercises || [] }];
      const isMultiDay = planDays.length > 1;

      const renderExRows = (exs) =>
        (exs || [])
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

      const bodyHtml = isMultiDay
        ? planDays
            .map(
              (d, idx) => `<div class="plan-day-block">
                <div class="plan-day-label" style="flex-wrap:wrap;gap:6px">
                  <strong>Day ${idx + 1}: ${HG.escapeHtml(d.name)}</strong>
                  <span class="muted small">${HG.fmtPlanMeta((d.exercises || []).length, d.total_sets ?? 0, d.est_minutes ?? 0)}</span>
                </div>
                <div class="plan-ex-list">${renderExRows(d.exercises)}</div>
              </div>`
            )
            .join("")
        : `<div class="plan-ex-list">${renderExRows(planDays[0].exercises)}</div>`;

      const countPill = isMultiDay
        ? `${planDays.length} days`
        : (p.est_minutes ? `Est. ${p.est_minutes}m` : `${(p.exercises || []).length} ex`);
      const subtitleHtml = isMultiDay
        ? (p.est_minutes ? `<div class="muted small" style="margin-top:2px">${planDays.length} days · Avg Est. ${p.est_minutes}m / session</div>` : "")
        : `<div class="muted small" style="margin-top:2px">${HG.fmtPlanMeta((p.exercises || []).length, p.total_sets ?? 0, p.est_minutes ?? 0)}</div>`;

      card.innerHTML = `
        <button type="button" class="section-toggle collapsed plan-card-toggle" aria-expanded="false" style="width:100%;font-size:0.98rem">
          <span class="caret">▾</span>
          <span style="flex:1;min-width:0">${HG.escapeHtml(p.name)}</span>
          <span class="pill muted-pill" style="flex-shrink:0">${countPill}</span>
        </button>
        ${subtitleHtml}
        <div class="actions" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px"></div>
        <div class="plan-card-body" hidden>
          ${p.description ? `<p class="plan-card-desc" style="margin:10px 0 6px">${HG.escapeHtml(p.description)}</p>` : ""}
          ${bodyHtml}
        </div>
      `;

      const pTog = card.querySelector(".plan-card-toggle");
      const pBody = card.querySelector(".plan-card-body");
      pTog.addEventListener("click", () => {
        const open = pBody.hidden;
        pBody.hidden = !open;
        pTog.classList.toggle("collapsed", !open);
        pTog.setAttribute("aria-expanded", String(open));
      });

      const acts = card.querySelector(".actions");

      if (isLibrary) {
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn primary small-btn";
        copyBtn.textContent = "Copy to My Plans";
        copyBtn.addEventListener("click", async () => {
          copyBtn.disabled = true;
          await HG.api(`api/plans/${p.id}/download`, { method: "POST" });
          collapsed.my = false;
          await renderPlansView();
        });
        acts.appendChild(copyBtn);
      } else {
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "btn primary small-btn";
        startBtn.textContent = "Start";
        startBtn.addEventListener("click", async () => {
          await HG.api("api/sessions/start", { method: "POST", body: { plan_id: p.id } });
          HG.switchView("workout");
        });
        acts.appendChild(startBtn);
      }

      if (!isLibrary || HG.user.admin) {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn small-btn";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", () => openPlanBuilder(p, isLibrary));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn danger small-btn";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async () => {
          if (!(await HG.confirmDialog(`Delete plan "${p.name}"?`, { title: "Delete Plan", confirmLabel: "Delete", danger: true }))) return;
          await HG.api(`api/plans/${p.id}`, { method: "DELETE" });
          await renderPlansView();
        });
        acts.append(editBtn, delBtn);
      }

      container.appendChild(card);
    }
  }

  async function openPlanBuilder(existing, isTemplate) {
    const allEx = await HG.ensureExercises();
    const mapEx = (e) => ({
      exercise_id: e.exercise_id,
      superset_group: e.superset_group || "",
      sets: e.sets,
      rep_min: e.rep_min,
      rep_max: e.rep_max,
      rest_sec: e.rest_sec,
    });
    const days = existing
      ? (existing.days && existing.days.length
          ? existing.days.map((d, i) => ({ name: d.name || `Day ${i + 1}`, exercises: (d.exercises || []).map(mapEx) }))
          : [{ name: "Day 1", exercises: (existing.exercises || []).map(mapEx) }])
      : [{ name: "Day 1", exercises: [] }];
    let activeDayIdx = 0;

    HG.openModal(
      existing ? `Edit Plan: ${existing.name}` : isTemplate ? "New Gym Plan" : "New Personal Plan",
      `<form id="planBuilderForm">
        <label class="field"><span>Plan name</span><input id="pbName" required value="${HG.escapeHtml(existing?.name || "")}" placeholder="e.g. Push Day A"></label>
        <label class="field"><span>Description (optional)</span><textarea id="pbDesc" rows="3" maxlength="400" placeholder="Chest, shoulders & triceps — focus on controlled eccentrics...">${HG.escapeHtml(existing?.description || "")}</textarea></label>

        <div class="panel is-collapsed">
          <div class="panel-head">
            <button type="button" class="section-toggle pb-toggle collapsed" aria-expanded="false">
              <span class="caret">▾</span><span>Global Defaults &amp; Match-All Settings</span>
            </button>
          </div>
          <div class="panel-body" hidden>
            <div class="grid-3">
              <label class="field"><span>Default Sets</span><input id="pbDefSets" type="number" min="1" max="20" value="${existing?.default_sets ?? 3}"></label>
              <label class="field"><span>Rep Min</span><input id="pbDefRMin" type="number" min="1" max="300" value="${existing?.default_rep_min ?? 8}"></label>
              <label class="field"><span>Rep Max</span><input id="pbDefRMax" type="number" min="1" max="300" value="${existing?.default_rep_max ?? 12}"></label>
              <label class="field"><span>Rest (sec)</span><input id="pbDefRest" type="number" min="0" max="600" value="${existing?.default_rest_sec ?? 90}"></label>
            </div>
            <div style="display:flex;gap:14px;flex-wrap:wrap">
              <label class="check-row"><input id="pbMatchSets" type="checkbox" ${existing?.match_sets ? "checked" : ""}><span>Match sets for all</span></label>
              <label class="check-row"><input id="pbMatchReps" type="checkbox" ${existing?.match_reps ? "checked" : ""}><span>Match rep range for all</span></label>
              <label class="check-row"><input id="pbMatchRest" type="checkbox" ${existing?.match_rest ? "checked" : ""}><span>Match rest for all</span></label>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-head">
            <button type="button" class="section-toggle pb-toggle" aria-expanded="true">
              <span class="caret">▾</span><span>Days &amp; Exercises</span>
            </button>
          </div>
          <div class="panel-body">
            <div class="day-tabs" id="pbDayTabs"></div>
            <div class="inline-form" id="pbDayNameRow" style="margin-bottom:8px">
              <input id="pbDayNameInp" placeholder="Day name (e.g. Push, Pull, Legs)" maxlength="60">
              <button type="button" class="btn danger small-btn" id="pbRmDayBtn" hidden>Remove Day</button>
            </div>
            <div class="filter-bar" id="pbExFilterBar" style="margin-bottom:8px"></div>
            <div class="inline-form" style="margin-bottom:8px">
              <select id="pbAddExSelect"></select>
              <button type="button" class="btn small-btn" id="pbAddExBtn">+ Add</button>
            </div>
            <div id="pbItemsList" class="pb-items-list"></div>
          </div>
        </div>

        <div class="err" id="pbErr"></div>
        <button class="btn primary full" type="submit">${existing ? "Save Changes" : "Save Plan"}</button>
      </form>`
    );

    const renderDayTabs = () => {
      const bar = HG.$("pbDayTabs");
      if (!bar) return;
      bar.innerHTML = "";
      days.forEach((d, i) => {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "ex-dot" + (i === activeDayIdx ? " active" : "");
        pill.textContent = `${d.name || `Day ${i + 1}`} (${d.exercises.length})`;
        pill.addEventListener("click", () => {
          activeDayIdx = i;
          renderDayTabs();
          renderItems();
        });
        bar.appendChild(pill);
      });
      const addDayBtn = document.createElement("button");
      addDayBtn.type = "button";
      addDayBtn.className = "btn small-btn";
      addDayBtn.textContent = "+ Add Day";
      addDayBtn.addEventListener("click", () => {
        days.push({ name: `Day ${days.length + 1}`, exercises: [] });
        activeDayIdx = days.length - 1;
        renderDayTabs();
        renderItems();
      });
      bar.appendChild(addDayBtn);

      const curDay = days[activeDayIdx];
      HG.$("pbDayNameInp").value = curDay.name || "";
      HG.$("pbRmDayBtn").hidden = days.length <= 1;
    };

    HG.$("pbDayNameInp").addEventListener("input", (e) => {
      days[activeDayIdx].name = e.target.value;
      const pills = HG.$("pbDayTabs").querySelectorAll(".ex-dot");
      if (pills[activeDayIdx]) {
        pills[activeDayIdx].textContent = `${e.target.value.trim() || `Day ${activeDayIdx + 1}`} (${days[activeDayIdx].exercises.length})`;
      }
    });

    HG.$("pbRmDayBtn").addEventListener("click", () => {
      if (days.length <= 1) return;
      days.splice(activeDayIdx, 1);
      if (activeDayIdx >= days.length) activeDayIdx = days.length - 1;
      renderDayTabs();
      renderItems();
    });

    const renderItems = () => {
      const items = days[activeDayIdx].exercises;
      const mSets = HG.$("pbMatchSets").checked;
      const mReps = HG.$("pbMatchReps").checked;
      const mRest = HG.$("pbMatchRest").checked;
      const wrap = HG.$("pbItemsList");
      wrap.innerHTML = "";
      if (!items.length) {
        wrap.innerHTML = '<div class="muted small">Add exercises above. Use Superset (A, B, C) to group exercises into supersets.</div>';
        return;
      }
      items.forEach((it, idx) => {
        const ex = allEx.find((e) => e.id === it.exercise_id);
        const row = document.createElement("div");
        row.className = "pb-ex-row";
        const swapFilterId = `pbSwapFilter-${idx}`;
        const swapSelId = `pbSwapSel-${idx}`;
        row.innerHTML = `
          <div class="pb-ex-head">
            <strong>${idx + 1}. ${HG.escapeHtml(ex?.name || `Exercise #${it.exercise_id}`)}</strong>
            <div class="pb-ex-acts">
              <button type="button" class="btn small-btn swap-btn" title="Swap exercise">Swap</button>
              <button type="button" class="btn small-btn up-btn" title="Move up" ${idx === 0 ? "disabled" : ""}>↑</button>
              <button type="button" class="btn small-btn dn-btn" title="Move down" ${idx === items.length - 1 ? "disabled" : ""}>↓</button>
              <button type="button" class="btn danger small-btn rm-btn" title="Remove">✕</button>
            </div>
          </div>
          <div class="pb-ex-grid">
            <label class="field"><span>Superset</span><input class="it-ss" maxlength="4" placeholder="A" value="${HG.escapeHtml(it.superset_group)}"></label>
            <label class="field"><span>Sets</span><input class="it-sets" type="number" min="1" max="20" value="${mSets ? HG.$("pbDefSets").value : it.sets}" ${mSets ? "disabled" : ""}></label>
            <label class="field"><span>${ex?.load_type === "timed" ? "Sec Min" : "Rep Min"}</span><input class="it-rmin" type="number" min="1" max="3600" value="${mReps ? HG.$("pbDefRMin").value : it.rep_min}" ${mReps ? "disabled" : ""}></label>
            <label class="field"><span>${ex?.load_type === "timed" ? "Sec Max" : "Rep Max"}</span><input class="it-rmax" type="number" min="1" max="3600" value="${mReps ? HG.$("pbDefRMax").value : it.rep_max}" ${mReps ? "disabled" : ""}></label>
            <label class="field"><span>Rest (s)</span><input class="it-rest" type="number" min="0" max="600" value="${mRest ? HG.$("pbDefRest").value : it.rest_sec}" ${mRest ? "disabled" : ""}></label>
          </div>
          <div class="pb-swap-box" hidden>
            <div class="filter-bar" id="${swapFilterId}"></div>
            <div class="inline-form">
              <select id="${swapSelId}"></select>
              <button type="button" class="btn primary small-btn apply-swap-btn">Apply</button>
              <button type="button" class="btn small-btn cancel-swap-btn">Cancel</button>
            </div>
          </div>
        `;
        row.querySelector(".it-ss").addEventListener("input", (e) => { it.superset_group = e.target.value.toUpperCase(); });
        row.querySelector(".it-sets").addEventListener("input", (e) => { it.sets = parseInt(e.target.value, 10) || 3; });
        row.querySelector(".it-rmin").addEventListener("input", (e) => { it.rep_min = parseInt(e.target.value, 10) || 8; });
        row.querySelector(".it-rmax").addEventListener("input", (e) => { it.rep_max = parseInt(e.target.value, 10) || 12; });
        row.querySelector(".it-rest").addEventListener("input", (e) => { it.rest_sec = parseInt(e.target.value, 10) || 90; });
        row.querySelector(".up-btn").addEventListener("click", () => {
          if (idx > 0) { [items[idx - 1], items[idx]] = [items[idx], items[idx - 1]]; renderItems(); }
        });
        row.querySelector(".dn-btn").addEventListener("click", () => {
          if (idx < items.length - 1) { [items[idx + 1], items[idx]] = [items[idx], items[idx + 1]]; renderItems(); }
        });
        row.querySelector(".rm-btn").addEventListener("click", () => {
          items.splice(idx, 1);
          renderDayTabs();
          renderItems();
        });
        const swapBox = row.querySelector(".pb-swap-box");
        let swapWired = false;
        row.querySelector(".swap-btn").addEventListener("click", () => {
          const open = swapBox.hidden;
          swapBox.hidden = !open;
          if (open && !swapWired) {
            swapWired = true;
            HG.wireExercisePicker(swapFilterId, swapSelId, allEx);
            const mSel = swapBox.querySelector(".ep-m");
            if (mSel && ex?.primary_muscles?.length) {
              mSel.value = ex.primary_muscles[0];
              mSel.dispatchEvent(new Event("change"));
            }
          }
        });
        row.querySelector(".cancel-swap-btn").addEventListener("click", () => {
          swapBox.hidden = true;
        });
        row.querySelector(".apply-swap-btn").addEventListener("click", () => {
          const newId = parseInt(HG.$(swapSelId).value, 10);
          if (!newId) return;
          it.exercise_id = newId;
          renderItems();
        });
        wrap.appendChild(row);
      });
    };

    ["pbMatchSets", "pbMatchReps", "pbMatchRest", "pbDefSets", "pbDefRMin", "pbDefRMax", "pbDefRest"].forEach((id) => {
      HG.$(id).addEventListener("change", renderItems);
    });

    const descEl = HG.$("pbDesc");
    const autoGrowDesc = () => {
      if (!descEl) return;
      descEl.style.height = "auto";
      descEl.style.height = Math.max(84, descEl.scrollHeight) + "px";
    };
    if (descEl) {
      descEl.addEventListener("input", autoGrowDesc);
      requestAnimationFrame(autoGrowDesc);
    }

    HG.wireExercisePicker("pbExFilterBar", "pbAddExSelect", allEx);

    document.querySelectorAll("#planBuilderForm .pb-toggle").forEach((btn) => {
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

    HG.$("pbAddExBtn").addEventListener("click", () => {
      const exId = parseInt(HG.$("pbAddExSelect").value, 10);
      if (!exId) return;
      days[activeDayIdx].exercises.push({
        exercise_id: exId,
        superset_group: "",
        sets: parseInt(HG.$("pbDefSets").value, 10) || 3,
        rep_min: parseInt(HG.$("pbDefRMin").value, 10) || 8,
        rep_max: parseInt(HG.$("pbDefRMax").value, 10) || 12,
        rest_sec: parseInt(HG.$("pbDefRest").value, 10) || 90,
      });
      renderDayTabs();
      renderItems();
    });

    renderDayTabs();
    renderItems();

    HG.$("planBuilderForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      HG.$("pbErr").textContent = "";
      const payload = {
        name: HG.$("pbName").value.trim(),
        description: HG.$("pbDesc").value.trim(),
        is_template: isTemplate,
        default_sets: parseInt(HG.$("pbDefSets").value, 10) || 3,
        default_rep_min: parseInt(HG.$("pbDefRMin").value, 10) || 8,
        default_rep_max: parseInt(HG.$("pbDefRMax").value, 10) || 12,
        default_rest_sec: parseInt(HG.$("pbDefRest").value, 10) || 90,
        match_sets: HG.$("pbMatchSets").checked,
        match_reps: HG.$("pbMatchReps").checked,
        match_rest: HG.$("pbMatchRest").checked,
        days: days.map((d, i) => ({
          name: (d.name || "").trim() || `Day ${i + 1}`,
          exercises: d.exercises,
        })),
      };
      try {
        if (existing) {
          await HG.api(`api/plans/${existing.id}`, { method: "PUT", body: payload });
        } else {
          await HG.api("api/plans", { method: "POST", body: payload });
        }
        HG.closeModal();
        await renderPlansView();
      } catch (err) {
        HG.$("pbErr").textContent = err.message;
      }
    });
  }

  HG.renderPlansView = renderPlansView;
})();
