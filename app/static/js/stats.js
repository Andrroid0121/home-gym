(() => {
  const HG = window.HG;
  let currentDays = 30;
  const collapsed = { chart: true, balance: true, prs: true, history: true };
  const chartState = {
    scope: "all",       // "all" | "muscle" | "exercise"
    muscle: "Chest",
    exMuscle: "",
    exerciseId: null,
    metric: "volume_lb",
  };
  let prSearch = "";
  let prMuscle = "";

  async function renderStatsView() {
    const root = HG.$("view-stats");
    root.innerHTML = '<div class="muted small">Loading stats...</div>';

    const [overview, prsData, musclesData, histData] = await Promise.all([
      HG.api(`api/stats/overview?days=${currentDays}`),
      HG.api("api/stats/prs"),
      HG.api(`api/stats/muscles?days=${currentDays}`),
      HG.api("api/sessions/history?limit=25"),
    ]);

    const prs = prsData.prs || [];
    const muscles = musclesData.muscles || [];
    const sessions = histData.sessions || [];
    const maxSets = Math.max(1, ...muscles.map((m) => m.sets));

    root.innerHTML = `
      <div class="stats-sticky-top">
        <div class="card-head" style="margin-bottom:10px">
          <h2>Training Stats</h2>
          <select id="statsRangeSel" style="width:auto">
            <option value="7" ${currentDays === 7 ? "selected" : ""}>Last 7 days</option>
            <option value="30" ${currentDays === 30 ? "selected" : ""}>Last 30 days</option>
            <option value="90" ${currentDays === 90 ? "selected" : ""}>Last 90 days</option>
            <option value="0" ${currentDays === 0 ? "selected" : ""}>All time</option>
          </select>
        </div>

        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-label">Sessions</div><div class="kpi-val">${overview.total_sessions}</div></div>
          <div class="kpi"><div class="kpi-label">Total Time</div><div class="kpi-val">${HG.fmtDuration(overview.total_duration_sec)}</div></div>
          <div class="kpi"><div class="kpi-label">Weight Lifted</div><div class="kpi-val">${HG.fmtVolume(overview.total_volume_lb)}</div></div>
          <div class="kpi"><div class="kpi-label">Avg Hours / Week</div><div class="kpi-val">${overview.avg_hours_per_week} hrs/wk</div></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.chart ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.chart ? "collapsed" : ""}" id="toggleChartSection" aria-expanded="${!collapsed.chart}">
            <span class="caret">▾</span>
            <span>Progress Chart</span>
          </button>
        </div>
        <div id="statsChartWrap" ${collapsed.chart ? "hidden" : ""}>
          <div class="filter-bar">
            <select id="chartScopeSel">
              <option value="all" ${chartState.scope === "all" ? "selected" : ""}>All Sessions</option>
              <option value="muscle" ${chartState.scope === "muscle" ? "selected" : ""}>By Muscle Group</option>
              <option value="exercise" ${chartState.scope === "exercise" ? "selected" : ""}>By Exercise</option>
            </select>
            <select id="chartMuscleSel" ${chartState.scope === "muscle" ? "" : "hidden"}>
              ${muscles.map((m) => `<option value="${HG.escapeHtml(m.muscle)}" ${chartState.muscle === m.muscle ? "selected" : ""}>${HG.escapeHtml(m.muscle)}</option>`).join("")}
            </select>
            <select id="chartExMuscleSel" ${chartState.scope === "exercise" ? "" : "hidden"}>
              <option value="">All muscles</option>
              ${muscles.map((m) => `<option value="${HG.escapeHtml(m.muscle)}" ${chartState.exMuscle === m.muscle ? "selected" : ""}>${HG.escapeHtml(m.muscle)}</option>`).join("")}
            </select>
            <select id="chartExSel" ${chartState.scope === "exercise" ? "" : "hidden"}></select>
            <select id="chartMetricSel"></select>
          </div>
          <div id="statsChartBody"></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.balance ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.balance ? "collapsed" : ""}" id="toggleBalanceSection" aria-expanded="${!collapsed.balance}">
            <span class="caret">▾</span>
            <span>Muscle Balance</span>
          </button>
        </div>
        <div id="statsBalanceBody" ${collapsed.balance ? "hidden" : ""}>
          ${muscles
            .map(
              (m) => `
            <div class="bar-row">
              <span>${HG.escapeHtml(m.muscle)}</span>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.round((m.sets / maxSets) * 100)}%"></div></div>
              <span class="muted small" style="text-align:right">${m.sets} sets</span>
            </div>`
            )
            .join("")}
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.prs ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.prs ? "collapsed" : ""}" id="togglePrsSection" aria-expanded="${!collapsed.prs}">
            <span class="caret">▾</span>
            <span>Personal Records (PRs)</span>
            <span class="pill muted-pill">${prs.length}</span>
          </button>
        </div>
        <div id="statsPrsBody" ${collapsed.prs ? "hidden" : ""}>
          ${
            prs.length
              ? `<div class="filter-bar">
                  <input id="prSearchInp" type="search" placeholder="Search PRs..." value="${HG.escapeHtml(prSearch)}">
                  <select id="prMuscleSel">
                    <option value="">All muscles</option>
                    ${muscles.map((m) => `<option value="${HG.escapeHtml(m.muscle)}" ${prMuscle === m.muscle ? "selected" : ""}>${HG.escapeHtml(m.muscle)}</option>`).join("")}
                  </select>
                </div>
                <div class="list" id="statsPrsList" style="margin-top:0"></div>`
              : '<p class="muted small" style="margin:0">Complete a workout session to start tracking Personal Records.</p>'
          }
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.history ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.history ? "collapsed" : ""}" id="toggleHistSection" aria-expanded="${!collapsed.history}">
            <span class="caret">▾</span>
            <span>Session History</span>
            <span class="pill muted-pill">${sessions.length}</span>
          </button>
        </div>
        <div id="statsHistBody" ${collapsed.history ? "hidden" : ""}>
          <div class="list" id="statsHistList" style="margin-top:0"></div>
        </div>
      </div>
    `;

    HG.$("toggleChartSection").addEventListener("click", () => {
      collapsed.chart = !collapsed.chart;
      HG.$("toggleChartSection").classList.toggle("collapsed", collapsed.chart);
      HG.$("toggleChartSection").setAttribute("aria-expanded", String(!collapsed.chart));
      HG.$("statsChartWrap").hidden = collapsed.chart;
      HG.$("toggleChartSection").parentElement.style.marginBottom = collapsed.chart ? "0" : "12px";
    });

    HG.$("toggleBalanceSection").addEventListener("click", () => {
      collapsed.balance = !collapsed.balance;
      HG.$("toggleBalanceSection").classList.toggle("collapsed", collapsed.balance);
      HG.$("toggleBalanceSection").setAttribute("aria-expanded", String(!collapsed.balance));
      HG.$("statsBalanceBody").hidden = collapsed.balance;
      HG.$("toggleBalanceSection").parentElement.style.marginBottom = collapsed.balance ? "0" : "12px";
    });

    HG.$("togglePrsSection").addEventListener("click", () => {
      collapsed.prs = !collapsed.prs;
      HG.$("togglePrsSection").classList.toggle("collapsed", collapsed.prs);
      HG.$("togglePrsSection").setAttribute("aria-expanded", String(!collapsed.prs));
      HG.$("statsPrsBody").hidden = collapsed.prs;
      HG.$("togglePrsSection").parentElement.style.marginBottom = collapsed.prs ? "0" : "12px";
    });

    HG.$("toggleHistSection").addEventListener("click", () => {
      collapsed.history = !collapsed.history;
      HG.$("toggleHistSection").classList.toggle("collapsed", collapsed.history);
      HG.$("toggleHistSection").setAttribute("aria-expanded", String(!collapsed.history));
      HG.$("statsHistBody").hidden = collapsed.history;
      HG.$("toggleHistSection").parentElement.style.marginBottom = collapsed.history ? "0" : "12px";
    });

    HG.$("statsRangeSel").addEventListener("change", (e) => {
      currentDays = parseInt(e.target.value, 10);
      renderStatsView();
    });

    // Interactive chart wiring
    if (!chartState.exerciseId && prs.length) {
      chartState.exerciseId = prs[0].exercise_id;
    }
    const metricChoices = {
      all: [
        { key: "volume_lb", label: "Volume (lb)", unit: "lb" },
        { key: "duration_min", label: "Duration (min)", unit: "min" },
      ],
      muscle: [
        { key: "volume_lb", label: "Volume (lb)", unit: "lb" },
        { key: "sets", label: "Sets", unit: "sets" },
      ],
      exercise: [
        { key: "best_weight_lb", label: "Best Weight (lb)", unit: "lb" },
        { key: "best_est_1rm_lb", label: "Est. 1RM (lb)", unit: "lb" },
        { key: "total_volume_lb", label: "Volume (lb)", unit: "lb" },
      ],
    };

    const syncMetricDropdown = () => {
      const opts = metricChoices[chartState.scope] || metricChoices.all;
      if (!opts.some((o) => o.key === chartState.metric)) {
        chartState.metric = opts[0].key;
      }
      HG.$("chartMetricSel").innerHTML = opts
        .map((o) => `<option value="${o.key}" ${chartState.metric === o.key ? "selected" : ""}>${o.label}</option>`)
        .join("");
    };

    const renderChartBody = async () => {
      const box = HG.$("statsChartBody");
      const opts = metricChoices[chartState.scope];
      const curOpt = opts.find((o) => o.key === chartState.metric) || opts[0];

      if (chartState.scope === "all") {
        const pts = (overview.recent_series || []).map((p) => ({
          ...p,
          duration_min: Math.round((p.duration_sec || 0) / 60),
        }));
        box.innerHTML = HG.renderLineChart(pts, curOpt.key, curOpt.unit);
        return;
      }

      if (chartState.scope === "muscle") {
        box.innerHTML = '<div class="muted small">Loading muscle trend...</div>';
        const data = await HG.api(`api/stats/muscle/${encodeURIComponent(chartState.muscle)}?days=${currentDays}`);
        box.innerHTML = HG.renderLineChart(data.points || [], curOpt.key, curOpt.unit);
        return;
      }

      if (chartState.scope === "exercise") {
        if (!chartState.exerciseId) {
          box.innerHTML = '<p class="muted small">Log an exercise to view its progression chart.</p>';
          return;
        }
        box.innerHTML = '<div class="muted small">Loading exercise trend...</div>';
        const data = await HG.api(`api/stats/exercise/${chartState.exerciseId}?days=${currentDays}`);
        box.innerHTML = HG.renderLineChart(data.points || [], curOpt.key, curOpt.unit);
      }
    };

    const syncChartExDropdown = () => {
      const sel = HG.$("chartExSel");
      if (!sel) return;
      const m = chartState.exMuscle;
      const filtered = prs.filter(
        (p) => !m || (p.primary_muscles || []).includes(m) || (p.secondary_muscles || []).includes(m)
      );
      if (!filtered.length) {
        sel.innerHTML = '<option value="">No logged exercises</option>';
        chartState.exerciseId = null;
        return;
      }
      if (!filtered.some((p) => p.exercise_id === Number(chartState.exerciseId))) {
        chartState.exerciseId = filtered[0].exercise_id;
      }
      sel.innerHTML = filtered
        .map(
          (p) =>
            `<option value="${p.exercise_id}" ${Number(chartState.exerciseId) === p.exercise_id ? "selected" : ""}>${HG.escapeHtml(p.exercise_name)}</option>`
        )
        .join("");
    };

    HG.$("chartScopeSel").addEventListener("change", (e) => {
      chartState.scope = e.target.value;
      HG.$("chartMuscleSel").hidden = chartState.scope !== "muscle";
      HG.$("chartExMuscleSel").hidden = chartState.scope !== "exercise";
      HG.$("chartExSel").hidden = chartState.scope !== "exercise";
      syncChartExDropdown();
      syncMetricDropdown();
      renderChartBody();
    });
    HG.$("chartMuscleSel").addEventListener("change", (e) => {
      chartState.muscle = e.target.value;
      renderChartBody();
    });
    HG.$("chartExMuscleSel").addEventListener("change", (e) => {
      chartState.exMuscle = e.target.value;
      syncChartExDropdown();
      renderChartBody();
    });
    HG.$("chartExSel").addEventListener("change", (e) => {
      chartState.exerciseId = parseInt(e.target.value, 10) || null;
      renderChartBody();
    });
    HG.$("chartMetricSel").addEventListener("change", (e) => {
      chartState.metric = e.target.value;
      renderChartBody();
    });

    syncChartExDropdown();
    syncMetricDropdown();
    renderChartBody();

    // Filterable PR list
    const renderPrsList = () => {
      const list = HG.$("statsPrsList");
      if (!list) return;
      const q = prSearch.trim().toLowerCase();
      const filtered = prs.filter((p) => {
        if (prMuscle && !(p.primary_muscles || []).includes(prMuscle) && !(p.secondary_muscles || []).includes(prMuscle)) {
          return false;
        }
        if (q && !p.exercise_name.toLowerCase().includes(q)) return false;
        return true;
      });
      if (!filtered.length) {
        list.innerHTML = '<div class="muted small">No PRs match those filters.</div>';
        return;
      }
      list.innerHTML = filtered
        .map(
          (p) => `
        <div class="list-item">
          <div class="info">
            <strong>${HG.escapeHtml(p.exercise_name)}</strong>
            <span class="muted small">Est. 1RM: ${p.best_est_1rm_lb} lb · Best Set Vol: ${HG.fmtVolume(p.best_set_volume_lb)} · ${p.total_sets} sets</span>
          </div>
          <div class="actions">
            <span class="pill">${p.max_weight_lb} lb</span>
            <button type="button" class="btn small-btn ex-chart-btn" data-eid="${p.exercise_id}">Progress</button>
          </div>
        </div>`
        )
        .join("");
      list.querySelectorAll(".ex-chart-btn").forEach((btn) => {
        btn.addEventListener("click", () => openExerciseProgressModal(parseInt(btn.dataset.eid, 10)));
      });
    };

    if (HG.$("prSearchInp")) {
      HG.$("prSearchInp").addEventListener("input", (e) => { prSearch = e.target.value; renderPrsList(); });
      HG.$("prMuscleSel").addEventListener("change", (e) => { prMuscle = e.target.value; renderPrsList(); });
      renderPrsList();
    }

    const histList = HG.$("statsHistList");
    if (!sessions.length) {
      histList.innerHTML = '<div class="muted small">No completed sessions yet.</div>';
    } else {
      for (const s of sessions) {
        const row = document.createElement("div");
        row.className = "list-item";
        const coachTag =
          s.logged_by_user_id && s.logged_by_name && s.logged_by_user_id !== (HG.actAsUserId || HG.user.id)
            ? ` · Logged by ${HG.escapeHtml(s.logged_by_name)}`
            : "";
        row.innerHTML = `<div class="info">
          <strong>${HG.escapeHtml(s.title)}</strong>
          <span class="muted small">${HG.escapeHtml(s.started_at.slice(0, 10))} · ${HG.fmtDuration(s.duration_sec)} · ${HG.fmtVolume(s.total_volume_lb)} · ${s.exercise_count} ex${coachTag}</span>
        </div>`;
        const acts = document.createElement("div");
        acts.className = "actions";
        const viewBtn = document.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "btn small-btn";
        viewBtn.textContent = "Details";
        viewBtn.addEventListener("click", () => openSessionDetailModal(s.id));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn danger small-btn";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async () => {
          if (!confirm(`Delete session "${s.title}"?`)) return;
          await HG.api(`api/sessions/${s.id}`, { method: "DELETE" });
          await renderStatsView();
        });
        acts.append(viewBtn, delBtn);
        row.appendChild(acts);
        histList.appendChild(row);
      }
    }
  }

  async function openExerciseProgressModal(exerciseId) {
    const data = await HG.api(`api/stats/exercise/${exerciseId}`);
    const pts = data.points || [];
    HG.openModal(
      `Progress: ${data.exercise_name}`,
      `<div class="panel">
        <h3>Best Weight (lb) Over Time</h3>
        ${HG.renderLineChart(pts, "best_weight_lb", "lb")}
      </div>
      <div class="panel">
        <h3>Session Log</h3>
        <div class="list">
          ${pts
            .slice()
            .reverse()
            .map(
              (p) =>
                `<div class="list-item">
                  <div class="info"><strong>${HG.escapeHtml(p.date)} — ${HG.escapeHtml(p.title)}</strong>
                  <span class="muted small">${p.completed_sets} sets · Volume ${HG.fmtVolume(p.total_volume_lb)}</span></div>
                  <span class="pill">${p.best_weight_lb} lb</span>
                </div>`
            )
            .join("")}
        </div>
      </div>`
    );
  }

  async function openSessionDetailModal(sessionId) {
    const s = await HG.api(`api/sessions/${sessionId}`);
    const exHtml = (s.exercises || [])
      .map((ex) => {
        const setsHtml = ex.sets
          .map((st) => {
            const noteSuffix = st.notes ? ` — <em>${HG.escapeHtml(st.notes)}</em>` : "";
            if (ex.laterality === "unilateral") {
              return `<div class="muted small">Set ${st.set_number}: L ${st.left_weight_lb ?? 0}lb×${st.left_reps ?? 0} ${st.left_done ? "✓" : ""} | R ${st.right_weight_lb ?? 0}lb×${st.right_reps ?? 0} ${st.right_done ? "✓" : ""} (${HG.fmtVolume(st.volume_lb)})${noteSuffix}</div>`;
            }
            return `<div class="muted small">Set ${st.set_number}: ${st.weight_lb ?? 0}lb × ${st.reps ?? 0} ${st.done ? "✓" : ""} (${HG.fmtVolume(st.volume_lb)})${noteSuffix}</div>`;
          })
          .join("");
        const exNote = ex.notes ? `<div class="muted small" style="margin-bottom:6px">Note: ${HG.escapeHtml(ex.notes)}</div>` : "";
        return `<div class="panel"><h3>${HG.escapeHtml(ex.exercise_name)}</h3>${exNote}${setsHtml}</div>`;
      })
      .join("");

    HG.openModal(
      s.title,
      `<p class="muted small">${HG.escapeHtml(s.started_at.replace("T", " "))} · ${HG.fmtDuration(s.duration_sec)} · ${HG.fmtVolume(s.total_volume_lb)}</p>
      ${s.notes ? `<p>${HG.escapeHtml(s.notes)}</p>` : ""}
      ${exHtml}`
    );
  }

  HG.renderStatsView = renderStatsView;
})();
