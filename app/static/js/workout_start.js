(() => {
  const HG = window.HG;
  const startCollapsed = { my: true, lib: true };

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
        await HG.renderWorkoutView();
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
      await HG.renderWorkoutView();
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
          await HG.renderWorkoutView();
        });
        return card;
      }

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
          await HG.renderWorkoutView();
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

  HG.renderStartView = renderStartView;
})();
