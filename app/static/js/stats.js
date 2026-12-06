(() => {
  const HG = window.HG;
  let currentDays = 30;
  const collapsed = { calendar: true, chart: true, balance: true, prs: true, history: true };
  const todayDt = new Date();
  const calState = { year: todayDt.getFullYear(), month: todayDt.getMonth() + 1 };
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const chartState = {
    scope: "all",       // "all" | "workout_day" | "muscle" | "exercise"
    workoutKey: null,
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

    const [overview, prsData, musclesData, histData, workoutDaysData] = await Promise.all([
      HG.api(`api/stats/overview?days=${currentDays}`),
      HG.api("api/stats/prs"),
      HG.api(`api/stats/muscles?days=${currentDays}`),
      HG.api("api/sessions/history?limit=25"),
      HG.api(`api/stats/workout-days?days=${currentDays}`),
    ]);

    const prs = prsData.prs || [];
    const muscles = musclesData.muscles || [];
    const sessions = histData.sessions || [];
    const workoutDays = workoutDaysData.workouts || [];
    const activePlanName = workoutDaysData.active_plan_name || null;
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
          <div class="kpi">
            <div class="kpi-label">Sessions</div>
            <div class="kpi-val">${overview.total_sessions}</div>
            <div class="kpi-sub">${overview.sessions_per_week ?? 0} / wk</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Avg Session</div>
            <div class="kpi-val">${HG.fmtDuration(overview.avg_duration_sec)}</div>
            <div class="kpi-sub">${currentDays === 90 || currentDays === 0 ? `${overview.avg_hours_per_month ?? 0} hrs/mo` : `${HG.fmtDuration(overview.total_duration_sec)} total`}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Sets / Week</div>
            <div class="kpi-val">${overview.sets_per_week ?? 0}</div>
            <div class="kpi-sub">${overview.total_working_sets ?? 0} working set${overview.total_working_sets === 1 ? "" : "s"}</div>
          </div>
          <div class="kpi">
            <div class="kpi-label">Weight Lifted</div>
            <div class="kpi-val">${HG.fmtVolume(overview.total_volume_lb)}</div>
            <div class="kpi-sub">${HG.fmtVolume(overview.avg_volume_per_session ?? 0)} / session</div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.calendar ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.calendar ? "collapsed" : ""}" id="toggleCalSection" aria-expanded="${!collapsed.calendar}">
            <span class="caret">▾</span>
            <span>Workout Calendar</span>
            <span class="pill" id="calStreakPill" hidden></span>
          </button>
        </div>
        <div id="statsCalWrap" ${collapsed.calendar ? "hidden" : ""}>
          <div class="cal-nav">
            <button type="button" class="btn small-btn" id="calPrevBtn">‹</button>
            <strong id="calMonthTitle"></strong>
            <button type="button" class="btn small-btn" id="calNextBtn">›</button>
          </div>
          <div id="statsCalGrid"></div>
          <div id="calDaySessions" style="margin-top:10px"></div>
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
              <option value="workout_day" ${chartState.scope === "workout_day" ? "selected" : ""}>By Workout Day</option>
              <option value="muscle" ${chartState.scope === "muscle" ? "selected" : ""}>By Muscle Group</option>
              <option value="exercise" ${chartState.scope === "exercise" ? "selected" : ""}>By Exercise</option>
            </select>
            <select id="chartWorkoutSel" ${chartState.scope === "workout_day" ? "" : "hidden"}></select>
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

    HG.$("toggleCalSection").addEventListener("click", () => {
      collapsed.calendar = !collapsed.calendar;
      HG.$("toggleCalSection").classList.toggle("collapsed", collapsed.calendar);
      HG.$("toggleCalSection").setAttribute("aria-expanded", String(!collapsed.calendar));
      HG.$("statsCalWrap").hidden = collapsed.calendar;
      HG.$("toggleCalSection").parentElement.style.marginBottom = collapsed.calendar ? "0" : "12px";
      if (!collapsed.calendar) loadCalendar();
    });

    const loadCalendar = async () => {
      const data = await HG.api(`api/stats/calendar?year=${calState.year}&month=${calState.month}`);
      const streakEl = HG.$("calStreakPill");
      if (streakEl) {
        if (data.weekly_streak > 0) {
          streakEl.textContent = `${data.weekly_streak} wk streak`;
          streakEl.hidden = false;
        } else {
          streakEl.hidden = true;
        }
      }
      HG.$("calMonthTitle").textContent = `${MONTH_NAMES[data.month - 1]} ${data.year}`;
      const grid = HG.$("statsCalGrid");
      const dayList = HG.$("calDaySessions");
      dayList.innerHTML = "";
      const dows = ["S", "M", "T", "W", "T", "F", "S"];
      const todayIso = new Date().toISOString().slice(0, 10);
      let html = '<div class="cal-grid">';
      for (const d of dows) html += `<div class="cal-dow">${d}</div>`;
      for (let i = 0; i < data.start_dow; i++) html += '<div class="cal-cell empty"></div>';
      for (let day = 1; day <= data.num_days; day++) {
        const iso = `${data.year}-${String(data.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const list = data.days[iso] || [];
        const cls = ["cal-cell", list.length ? "trained" : "", iso === todayIso ? "today" : ""].filter(Boolean).join(" ");
        html += `<button type="button" class="${cls}" data-day="${iso}" ${list.length ? "" : "disabled"}>${day}</button>`;
      }
      html += "</div>";
      html += `<div class="muted small" style="margin-top:8px">${data.sessions_in_month} workout${data.sessions_in_month === 1 ? "" : "s"} across ${data.trained_days_in_month} day${data.trained_days_in_month === 1 ? "" : "s"}</div>`;
      grid.innerHTML = html;

      grid.querySelectorAll(".cal-cell.trained").forEach((btn) => {
        btn.addEventListener("click", () => {
          const iso = btn.dataset.day;
          const list = data.days[iso] || [];
          if (list.length === 1) {
            openSessionDetailModal(list[0].id);
            return;
          }
          dayList.innerHTML = `<div class="list">${list
            .map(
              (s) => `<div class="list-item">
                <div class="info"><strong>${HG.escapeHtml(s.title)}</strong>
                <span class="muted small">${HG.escapeHtml(iso)} · ${HG.fmtDuration(s.duration_sec)} · ${HG.fmtVolume(s.total_volume_lb)}</span></div>
                <button type="button" class="btn small-btn open-cal-sess" data-sid="${s.id}">Details</button>
              </div>`
            )
            .join("")}</div>`;
          dayList.querySelectorAll(".open-cal-sess").forEach((b) => {
            b.addEventListener("click", () => openSessionDetailModal(parseInt(b.dataset.sid, 10)));
          });
        });
      });
    };

    HG.$("calPrevBtn").addEventListener("click", () => {
      calState.month -= 1;
      if (calState.month < 1) { calState.month = 12; calState.year -= 1; }
      loadCalendar();
    });
    HG.$("calNextBtn").addEventListener("click", () => {
      calState.month += 1;
      if (calState.month > 12) { calState.month = 1; calState.year += 1; }
      loadCalendar();
    });
    if (!collapsed.calendar) loadCalendar();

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
    HG.enhanceSelect(HG.$("statsRangeSel"));

    // Interactive chart wiring
    if (!chartState.exerciseId && prs.length) {
      chartState.exerciseId = prs[0].exercise_id;
    }
    const metricChoices = {
      all: [
        { key: "volume_lb", label: "Volume (lb)", unit: "lb" },
        { key: "duration_min", label: "Duration (min)", unit: "min" },
      ],
      workout_day: [
        { key: "volume_lb", label: "Volume (lb)", unit: "lb" },
        { key: "duration_min", label: "Duration (min)", unit: "min" },
        { key: "working_sets", label: "Working Sets", unit: "sets" },
      ],
      muscle: [
        { key: "volume_lb", label: "Volume (lb)", unit: "lb" },
        { key: "sets", label: "Sets", unit: "sets" },
      ],
      exercise: [
        { key: "best_weight_lb", label: "Best Weight (lb)", unit: "lb" },
        { key: "best_est_1rm_lb", label: "Est. 1RM (lb)", unit: "lb" },
        { key: "total_volume_lb", label: "Volume (lb)", unit: "lb" },
        { key: "best_duration_sec", label: "Longest Hold (sec)", unit: "sec" },
      ],
    };

    const syncWorkoutDayDropdown = () => {
      const sel = HG.$("chartWorkoutSel");
      if (!sel) return;
      if (!workoutDays.length) {
        sel.innerHTML = '<option value="">No logged workouts</option>';
        chartState.workoutKey = null;
        return;
      }
      if (!workoutDays.some((w) => w.key === chartState.workoutKey)) {
        const firstWithData = workoutDays.find((w) => (w.points || []).length >= 2) || workoutDays[0];
        chartState.workoutKey = firstWithData.key;
      }
      const activeList = workoutDays.filter((w) => w.group === "active");
      const otherList = workoutDays.filter((w) => w.group !== "active");
      const optHtml = (w) => {
        const cnt = (w.points || []).length;
        return `<option value="${HG.escapeHtml(w.key)}" ${chartState.workoutKey === w.key ? "selected" : ""}>${HG.escapeHtml(w.label)} (${cnt})</option>`;
      };
      let html = "";
      if (activeList.length) {
        html += `<optgroup label="${HG.escapeHtml(activePlanName ? `Active Plan: ${activePlanName}` : "Active Plan")}">${activeList.map(optHtml).join("")}</optgroup>`;
      }
      if (otherList.length) {
        html += activeList.length
          ? `<optgroup label="Other Workouts">${otherList.map(optHtml).join("")}</optgroup>`
          : otherList.map(optHtml).join("");
      }
      sel.innerHTML = html;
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

      if (chartState.scope === "workout_day") {
        const hit = workoutDays.find((w) => w.key === chartState.workoutKey);
        if (!hit) {
          box.innerHTML = '<p class="muted small">Complete a workout to view workout-day trends.</p>';
          return;
        }
        box.innerHTML = HG.renderLineChart(hit.points || [], curOpt.key, curOpt.unit);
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
      HG.$("chartWorkoutSel").hidden = chartState.scope !== "workout_day";
      HG.$("chartMuscleSel").hidden = chartState.scope !== "muscle";
      HG.$("chartExMuscleSel").hidden = chartState.scope !== "exercise";
      HG.$("chartExSel").hidden = chartState.scope !== "exercise";
      syncWorkoutDayDropdown();
      syncChartExDropdown();
      syncMetricDropdown();
      renderChartBody();
    });
    HG.$("chartWorkoutSel").addEventListener("change", (e) => {
      chartState.workoutKey = e.target.value;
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

    syncWorkoutDayDropdown();
    syncChartExDropdown();
    syncMetricDropdown();
    ["chartScopeSel", "chartWorkoutSel", "chartMuscleSel", "chartExMuscleSel", "chartExSel", "chartMetricSel"].forEach((id) => {
      HG.enhanceSelect(HG.$(id));
    });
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
          (p) => {
            const isTimed = p.load_type === "timed";
            const sub = isTimed
              ? `Longest Hold: ${HG.fmtDuration(p.best_duration_sec)} · ${p.total_sets} sets`
              : `Est. 1RM: ${p.best_est_1rm_lb} lb · Best Set Vol: ${HG.fmtVolume(p.best_set_volume_lb)} · ${p.total_sets} sets`;
            const badge = isTimed ? HG.fmtDuration(p.best_duration_sec) : `${p.max_weight_lb} lb`;
            return `
        <div class="list-item">
          <div class="info">
            <strong>${HG.escapeHtml(p.exercise_name)}</strong>
            <span class="muted small">${sub}</span>
          </div>
          <div class="actions">
            <span class="pill">${badge}</span>
            <button type="button" class="btn small-btn ex-chart-btn" data-eid="${p.exercise_id}">Progress</button>
          </div>
        </div>`;
          }
        )
        .join("");
      list.querySelectorAll(".ex-chart-btn").forEach((btn) => {
        btn.addEventListener("click", () => openExerciseProgressModal(parseInt(btn.dataset.eid, 10)));
      });
    };

    if (HG.$("prSearchInp")) {
      HG.$("prSearchInp").addEventListener("input", (e) => { prSearch = e.target.value; renderPrsList(); });
      HG.$("prMuscleSel").addEventListener("change", (e) => { prMuscle = e.target.value; renderPrsList(); });
      HG.enhanceSelect(HG.$("prMuscleSel"));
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
          <span class="muted small">${HG.escapeHtml(s.started_at.slice(0, 10))} · ${HG.fmtDuration(s.duration_sec)} · ${s.set_count ?? 0} set${s.set_count === 1 ? "" : "s"} · ${HG.fmtVolume(s.total_volume_lb)} · ${s.exercise_count} ex${coachTag}</span>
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
          if (!(await HG.confirmDialog(`Delete session "${s.title}"?`, { title: "Delete Session", confirmLabel: "Delete", danger: true }))) return;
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
    const isTimed = data.load_type === "timed";
    HG.openModal(
      `Progress: ${data.exercise_name}`,
      `<div class="panel">
        <h3>${isTimed ? "Longest Hold (sec) Over Time" : "Best Weight (lb) Over Time"}</h3>
        ${HG.renderLineChart(pts, isTimed ? "best_duration_sec" : "best_weight_lb", isTimed ? "sec" : "lb")}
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
                  <span class="muted small">${p.completed_sets} sets${isTimed ? "" : ` · Volume ${HG.fmtVolume(p.total_volume_lb)}`}</span></div>
                  <span class="pill">${isTimed ? HG.fmtDuration(p.best_duration_sec) : `${p.best_weight_lb} lb`}</span>
                </div>`
            )
            .join("")}
        </div>
      </div>`
    );
  }

  async function openSessionDetailModal(sessionId, editMode = false) {
    const s = await HG.api(`api/sessions/${sessionId}`);

    if (!editMode) {
      const exHtml = HG.renderSessionExercisesHtml(s);
      const totalSets = (s.exercises || []).reduce(
        (acc, ex) =>
          acc +
          (ex.sets || []).filter(
            (st) => !st.is_warmup && (ex.laterality === "unilateral" ? st.left_done || st.right_done : st.done)
          ).length,
        0
      );

      HG.openModal(
        s.title,
        `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <span class="muted small">${HG.escapeHtml(s.started_at.replace("T", " "))} · ${HG.fmtDuration(s.duration_sec)} · ${totalSets} set${totalSets === 1 ? "" : "s"} · ${HG.fmtVolume(s.total_volume_lb)}</span>
          <div style="display:flex;gap:6px">
            <button type="button" class="btn blue small-btn" id="histShareBtn">Share</button>
            <button type="button" class="btn small-btn" id="editSessBtn">Edit</button>
            ${s.exercises && s.exercises.length ? '<button type="button" class="btn small-btn" id="histSavePlanBtn">Save as Plan</button>' : ""}
          </div>
        </div>
        <div class="ok" id="histSavePlanOk" style="margin-bottom:8px"></div>
        ${s.notes ? `<p class="small">${HG.escapeHtml(s.notes)}</p>` : ""}
        ${exHtml}`
      );
      HG.$("histShareBtn").addEventListener("click", (e) => HG.shareSessionImage(s, [], e.currentTarget));
      HG.$("editSessBtn").addEventListener("click", () => openSessionDetailModal(sessionId, true));
      const spBtn = HG.$("histSavePlanBtn");
      if (spBtn) {
        spBtn.addEventListener("click", async () => {
          const name = await HG.promptDialog("Plan name", { title: "Save as Plan", defaultValue: s.title || "Saved Workout", confirmLabel: "Save Plan", maxLength: 100 });
          if (!name || !name.trim()) return;
          spBtn.disabled = true;
          try {
            await HG.api(`api/sessions/${s.id}/save-as-plan`, { method: "POST", body: { name: name.trim() } });
            HG.$("histSavePlanOk").textContent = `Saved "${name.trim()}" to My Plans.`;
            spBtn.textContent = "Saved ✓";
          } catch (err) {
            spBtn.disabled = false;
            alert(err.message);
          }
        });
      }
      return;
    }

    // Edit Mode for Past Session
    await HG.ensureEquipment(true);
    HG.openModal(
      `Edit: ${s.title}`,
      `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px">
        <span class="muted small">Total Volume: <strong id="editSessVol">${HG.fmtVolume(s.total_volume_lb)}</strong></span>
        <button type="button" class="btn primary small-btn" id="doneEditSessBtn">Done</button>
      </div>
      <div style="margin-bottom:10px">
        <label class="field"><span>Title</span><input id="editSessTitle" value="${HG.escapeHtml(s.title)}"></label>
        <label class="field"><span>Notes</span><textarea id="editSessNotes" rows="2" maxlength="500" placeholder="Optional workout notes...">${HG.escapeHtml(s.notes || "")}</textarea></label>
      </div>
      <div id="editSessExWrap"></div>`
    );

    const saveMeta = async () => {
      await HG.api(`api/sessions/${s.id}`, {
        method: "PATCH",
        body: { title: HG.$("editSessTitle").value.trim(), notes: HG.$("editSessNotes").value.trim() },
      });
    };
    HG.$("editSessTitle").addEventListener("change", saveMeta);
    HG.$("editSessNotes").addEventListener("change", saveMeta);
    HG.$("doneEditSessBtn").addEventListener("click", async () => {
      await saveMeta();
      HG.closeModal();
      await renderStatsView();
    });

    const wrap = HG.$("editSessExWrap");
    for (const ex of s.exercises || []) {
      const panel = document.createElement("div");
      panel.className = "panel";
      panel.innerHTML = `
        <div class="panel-head">
          <h3>${HG.escapeHtml(ex.exercise_name)}</h3>
          <div style="display:flex;gap:6px;flex-shrink:0">
            <button type="button" class="btn small-btn swap-past-ex-btn" title="Swap exercise">Swap</button>
            <button type="button" class="btn small-btn add-past-set-btn">+ Add Set</button>
          </div>
        </div>
        <div class="past-sets-list" style="display:flex;flex-direction:column;gap:6px"></div>
      `;
      panel.querySelector(".swap-past-ex-btn").addEventListener("click", () => openSwapPastExerciseModal(sessionId, ex));
      panel.querySelector(".add-past-set-btn").addEventListener("click", async () => {
        await HG.api(`api/sessions/${s.id}/exercises/${ex.id}/sets`, { method: "POST" });
        await openSessionDetailModal(sessionId, true);
      });

      const list = panel.querySelector(".past-sets-list");
      const isTimed = ex.load_type === "timed";
      let barW = !isTimed && ex.bar_weight_lb ? Number(ex.bar_weight_lb) : 0;
      const isPulleyPlates = !isTimed && barW === 0 && ex.equipment_category === "pulley";
      const wPh = isTimed ? "+lbs" : barW > 0 ? "Plates" : "lbs";
      const rPh = isTimed ? "Sec" : "Reps";
      const toPlatesVal = (totalW) => {
        if (totalW == null) return "";
        return String(Math.round(Math.max(0, Number(totalW) - barW) * 10) / 10);
      };
      const fromPlatesVal = (raw) => {
        const p = raw === "" ? 0 : Math.max(0, Number(raw) || 0);
        return Math.round((barW + p) * 10) / 10;
      };
      for (const st of ex.sets) {
        const row = document.createElement("div");
        row.className = "set-row uni-row" + (st.is_warmup ? " warmup-row" : "");
        if (ex.laterality === "unilateral") {
          row.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <div style="display:flex;align-items:center;gap:6px">
                <strong class="small">Set #${st.set_number}</strong>
                <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}">${st.is_warmup ? "Warm-up" : "W"}</button>
              </div>
              <button type="button" class="btn danger small-btn rm-past-set" style="padding:3px 8px">✕</button>
            </div>
            <div class="uni-side">
              <span class="pill amber" style="text-align:center">L</span>
              <input type="number" step="0.5" min="0" class="e-lw" placeholder="${wPh}" value="${st.left_weight_lb ?? ""}">
              <input type="number" min="0" class="e-lr" placeholder="${rPh}" value="${st.left_reps ?? ""}">
            </div>
            <div class="uni-side">
              <span class="pill blue" style="text-align:center">R</span>
              <input type="number" step="0.5" min="0" class="e-rw" placeholder="${wPh}" value="${st.right_weight_lb ?? ""}">
              <input type="number" min="0" class="e-rr" placeholder="${rPh}" value="${st.right_reps ?? ""}">
            </div>
          `;
          const saveSet = async () => {
            const res = await HG.api(`api/sessions/${s.id}/sets/${st.id}`, {
              method: "PATCH",
              body: {
                is_warmup: Boolean(st.is_warmup),
                left_weight_lb: row.querySelector(".e-lw").value === "" ? null : Number(row.querySelector(".e-lw").value),
                left_reps: row.querySelector(".e-lr").value === "" ? null : parseInt(row.querySelector(".e-lr").value, 10),
                left_done: true,
                right_weight_lb: row.querySelector(".e-rw").value === "" ? null : Number(row.querySelector(".e-rw").value),
                right_reps: row.querySelector(".e-rr").value === "" ? null : parseInt(row.querySelector(".e-rr").value, 10),
                right_done: true,
              },
            });
            if (res.session_total_volume_lb != null) HG.$("editSessVol").textContent = HG.fmtVolume(res.session_total_volume_lb);
          };
          row.querySelectorAll("input").forEach((inp) => inp.addEventListener("change", saveSet));
          const wb = row.querySelector(".warmup-btn");
          wb.addEventListener("click", () => {
            st.is_warmup = !st.is_warmup;
            wb.classList.toggle("active", st.is_warmup);
            wb.textContent = st.is_warmup ? "Warm-up" : "W";
            row.classList.toggle("warmup-row", st.is_warmup);
            saveSet();
          });
        } else {
          const initW = barW > 0 ? toPlatesVal(st.weight_lb) : (st.weight_lb ?? "");
          const initTot = barW > 0 ? fromPlatesVal(initW) : null;
          const wFieldHtml = barW > 0
            ? `<div class="bar-plate-wrap">
                <span class="bar-chip" title="${barW} lb barbell">${barW}+</span>
                <input type="number" step="0.5" min="0" class="e-w" placeholder="${wPh}" value="${initW}">
              </div>`
            : `<input type="number" step="0.5" min="0" class="e-w" placeholder="${wPh}" value="${initW}">`;
          row.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong class="small">Set #${st.set_number}</strong>
                <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}">${st.is_warmup ? "Warm-up" : "W"}</button>
                ${barW > 0 ? `<span class="bar-total-tag muted small">Total: ${initTot} lb</span>` : ""}
              </div>
              <button type="button" class="btn danger small-btn rm-past-set" style="padding:3px 8px">✕</button>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:center">
              ${wFieldHtml}
              <input type="number" min="0" class="e-r" placeholder="${rPh}" value="${st.reps ?? ""}">
            </div>
          `;
          const ewInp = row.querySelector(".e-w");
          const totTag = row.querySelector(".bar-total-tag");
          const barChipEl = row.querySelector(".bar-chip");
          let rowBarW = barW;
          const fromRowPlates = (raw) => {
            const p = raw === "" ? 0 : Math.max(0, Number(raw) || 0);
            return Math.round((rowBarW + p) * 10) / 10;
          };
          const saveSet = async () => {
            const wVal = barW > 0
              ? fromRowPlates(ewInp.value)
              : (ewInp.value === "" ? null : Number(ewInp.value));
            const res = await HG.api(`api/sessions/${s.id}/sets/${st.id}`, {
              method: "PATCH",
              body: {
                is_warmup: Boolean(st.is_warmup),
                weight_lb: wVal,
                reps: row.querySelector(".e-r").value === "" ? null : parseInt(row.querySelector(".e-r").value, 10),
                done: true,
              },
            });
            if (res.session_total_volume_lb != null) HG.$("editSessVol").textContent = HG.fmtVolume(res.session_total_volume_lb);
          };
          if (barW > 0 || isPulleyPlates) {
            HG.attachPlatePicker({
              container: row,
              input: ewInp,
              barChipEl,
              totalTagEl: totTag,
              isBarbell: barW > 0,
              getBarWeight: () => rowBarW,
              onBarWeightChange: (newW) => {
                rowBarW = newW;
                ex.bar_weight_lb = newW;
                HG.api(`api/sessions/${s.id}/exercises/${ex.id}`, {
                  method: "PATCH",
                  body: { bar_weight_lb: newW },
                }).catch(() => {});
              },
              onChange: saveSet,
            });
          } else if (barW > 0 && totTag) {
            ewInp.addEventListener("input", () => {
              totTag.textContent = `Total: ${fromRowPlates(ewInp.value)} lb`;
            });
          }
          row.querySelectorAll("input").forEach((inp) => inp.addEventListener("change", saveSet));
          const wb = row.querySelector(".warmup-btn");
          wb.addEventListener("click", () => {
            st.is_warmup = !st.is_warmup;
            wb.classList.toggle("active", st.is_warmup);
            wb.textContent = st.is_warmup ? "Warm-up" : "W";
            row.classList.toggle("warmup-row", st.is_warmup);
            saveSet();
          });
        }
        row.querySelector(".rm-past-set").addEventListener("click", async () => {
          await HG.api(`api/sessions/${s.id}/sets/${st.id}`, { method: "DELETE" });
          await openSessionDetailModal(sessionId, true);
        });
        list.appendChild(row);
      }
      wrap.appendChild(panel);
    }
  }

  async function openSwapPastExerciseModal(sessionId, ex) {
    const exs = await HG.ensureExercises();
    HG.openModal(
      `Swap: ${ex.exercise_name}`,
      `<p class="muted small" style="margin-top:0">Your logged sets will be preserved under the replacement exercise.</p>
      <form id="swapPastExForm">
        <div class="filter-bar" id="swapPastExFilterBar"></div>
        <label class="field">
          <span>Replacement Exercise</span>
          <select id="pickSwapPastEx" required></select>
        </label>
        <div class="err" id="swapPastExErr"></div>
        <div style="display:flex;gap:8px;margin-top:8px">
          <button class="btn" type="button" id="cancelSwapPastExBtn">Cancel</button>
          <button class="btn primary" type="submit" style="flex:1">Swap Exercise</button>
        </div>
      </form>`
    );
    HG.wireExercisePicker("swapPastExFilterBar", "pickSwapPastEx", exs);
    const mSel = HG.$("swapPastExFilterBar")?.querySelector("select");
    if (mSel && ex.primary_muscles && ex.primary_muscles.length) {
      mSel.value = ex.primary_muscles[0];
      mSel.dispatchEvent(new Event("change"));
    }
    HG.$("cancelSwapPastExBtn").addEventListener("click", () => openSessionDetailModal(sessionId, true));
    HG.$("swapPastExForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      HG.$("swapPastExErr").textContent = "";
      const newExId = parseInt(HG.$("pickSwapPastEx").value, 10);
      if (!newExId) return;
      try {
        await HG.api(`api/sessions/${sessionId}/exercises/${ex.id}/swap`, {
          method: "POST",
          body: { exercise_id: newExId },
        });
        await openSessionDetailModal(sessionId, true);
      } catch (err) {
        HG.$("swapPastExErr").textContent = err.message;
      }
    });
  }

  HG.renderStatsView = renderStatsView;
})();
