(() => {
  const HG = window.HG;
  let currentDays = 30;
  const collapsed = { overview: true, calendar: true, chart: true, balance: true, exercises: true };
  const todayDt = new Date();
  const calState = { year: todayDt.getFullYear(), month: todayDt.getMonth() + 1 };
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const chartState = {
    scope: "all",       // "all" | "workout_day" | "muscle"
    workoutKey: null,
    muscle: "Chest",
    metric: "volume_lb",
  };

  function getExerciseMetricOptions(loadType) {
    if (loadType === "timed") {
      return [
        { key: "best_duration_sec", label: "Longest Hold", unit: "sec" },
        { key: "total_duration_sec", label: "Total Hold", unit: "sec" },
      ];
    }
    if (loadType === "bodyweight") {
      return [
        { key: "max_reps", label: "Most Reps", unit: "reps" },
        { key: "total_reps", label: "Total Reps", unit: "reps" },
        { key: "best_weight_lb", label: "Weight", unit: "lb" },
      ];
    }
    return [
      { key: "best_est_1rm_lb", label: "Est. 1RM", unit: "lb" },
      { key: "best_weight_lb", label: "Weight", unit: "lb" },
      { key: "total_volume_lb", label: "Volume", unit: "lb" },
    ];
  }

  function formatTrackedPrSummary(ex) {
    const pr = ex.pr || {};
    if (!pr.total_sets) return "No working sets logged yet";
    if (ex.load_type === "timed") {
      return `Best Hold: ${HG.fmtDuration(pr.best_duration_sec)} · ${pr.total_sets} set${pr.total_sets === 1 ? "" : "s"}`;
    }
    if (ex.load_type === "bodyweight") {
      const parts = [];
      if (pr.max_reps > 0) parts.push(`Most Reps: ${pr.max_reps}`);
      if (pr.max_weight_lb > 0) parts.push(`Best Weight: ${pr.max_weight_lb} lb`);
      parts.push(`${pr.total_sets} set${pr.total_sets === 1 ? "" : "s"}`);
      return parts.join(" · ");
    }
    const parts = [];
    if (pr.max_weight_lb > 0) parts.push(`Best: ${pr.max_weight_lb} lb`);
    if (pr.best_est_1rm_lb > 0) parts.push(`Est. 1RM: ${pr.best_est_1rm_lb} lb`);
    return parts.length ? parts.join(" · ") : `${pr.total_sets} set${pr.total_sets === 1 ? "" : "s"}`;
  }

  function renderTrackedChartHtml(points, opt) {
    if (!points || !points.length) {
      return '<p class="muted small" style="margin:0">No sessions logged in this range.</p>';
    }
    if (points.length === 1) {
      const p = points[0];
      const raw = Number(p[opt.key] || 0);
      const valStr = opt.unit === "sec"
        ? HG.fmtDuration(raw)
        : `${Number.isInteger(raw) ? raw.toLocaleString() : raw.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${HG.escapeHtml(opt.unit)}`;
      return `<p class="muted small" style="margin:0">1 session (${HG.escapeHtml(p.date)}): <strong style="color:var(--text)">${valStr}</strong> — log 1 more for a trend chart.</p>`;
    }
    return HG.renderLineChart(points, opt.key, opt.unit);
  }

  const MUSCLE_COLORS = {
    Chest: "#22c55e",
    Back: "#60a5fa",
    Shoulders: "#f59e0b",
    Biceps: "#a78bfa",
    Triceps: "#f472b6",
    Quads: "#fb7185",
    Hamstrings: "#2dd4bf",
    Glutes: "#fb923c",
    Calves: "#a3e635",
    Core: "#38bdf8",
    Forearms: "#c084fc",
    Cardio: "#facc15",
  };
  const FALLBACK_COLORS = ["#22c55e", "#60a5fa", "#f59e0b", "#a78bfa", "#fb7185", "#2dd4bf", "#f472b6", "#fb923c", "#a3e635", "#38bdf8"];

  const MUSCLE_REGION = {
    Chest: "upper",
    Back: "upper",
    Shoulders: "upper",
    Biceps: "upper",
    Triceps: "upper",
    Forearms: "upper",
    Quads: "lower",
    Hamstrings: "lower",
    Glutes: "lower",
    Calves: "lower",
  };
  const REGION_ORDER = ["upper", "lower"];
  const REGION_META = {
    upper: { label: "Upper", color: "#22c55e" },
    lower: { label: "Lower", color: "#fb7185" },
  };

  function mountMuscleBalance(container, muscles) {
    if (!container) return;
    const active = (muscles || []).filter((m) => Number(m.sets || 0) > 0);
    const total = active.reduce((acc, m) => acc + Number(m.sets || 0), 0);
    if (!active.length || total <= 0) {
      container.innerHTML = '<p class="muted small" style="margin:0">Complete a workout in this range to view muscle balance.</p>';
      return;
    }

    const fmtSets = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
    const regionRank = (m) => {
      const idx = REGION_ORDER.indexOf(MUSCLE_REGION[m]);
      return idx === -1 ? REGION_ORDER.length : idx;
    };

    const allSlices = active
      .map((m, i) => {
        const val = Number(m.sets || 0);
        return {
          muscle: m.muscle,
          region: MUSCLE_REGION[m.muscle] || "other",
          sets: val,
          color: MUSCLE_COLORS[m.muscle] || FALLBACK_COLORS[i % FALLBACK_COLORS.length],
        };
      })
      .sort((a, b) => regionRank(a.muscle) - regionRank(b.muscle) || b.sets - a.sets || a.muscle.localeCompare(b.muscle));

    const regionSums = { upper: 0, lower: 0, core: 0 };
    for (const s of allSlices) {
      if (s.region in regionSums) regionSums[s.region] += s.sets;
      else if (s.muscle === "Core") regionSums.core += s.sets;
    }
    const regionPcts = {
      upper: Math.round((regionSums.upper / total) * 100),
      lower: Math.round((regionSums.lower / total) * 100),
      core: Math.round((regionSums.core / total) * 100),
    };
    const corePct = regionPcts.core;

    const allUnworked = (muscles || [])
      .filter((m) => Number(m.sets || 0) === 0 && m.muscle !== "Cardio")
      .map((m) => m.muscle);

    let scope = "all"; // "all" | "upper" | "lower"
    let selMuscle = null;

    const render = () => {
      const visible = scope === "all" ? allSlices : allSlices.filter((s) => s.region === scope);
      const visTotal = visible.reduce((acc, s) => acc + s.sets, 0);
      const cx = 110;
      const cy = 110;
      const r = 84;
      const sw = 28;
      const circ = 2 * Math.PI * r;
      let offset = 0;

      const rings = visible
        .map((s) => {
          const frac = visTotal > 0 ? s.sets / visTotal : 0;
          const pct = Math.round(frac * 100);
          const len = visible.length === 1 ? circ : Math.max(0, frac * circ - 2.2);
          const on = !selMuscle || selMuscle === s.muscle;
          const boosted = Boolean(selMuscle && selMuscle === s.muscle);
          const el = `<circle
            class="donut-slice"
            data-m="${HG.escapeHtml(s.muscle)}"
            cx="${cx}" cy="${cy}" r="${r}"
            fill="none"
            stroke="${s.color}"
            stroke-width="${boosted ? sw + 4 : sw}"
            stroke-dasharray="${len.toFixed(2)} ${circ.toFixed(2)}"
            stroke-dashoffset="${(-offset).toFixed(2)}"
            transform="rotate(-90 ${cx} ${cy})"
            opacity="${on ? 1 : 0.22}"
          ><title>${HG.escapeHtml(s.muscle)}: ${fmtSets(s.sets)} sets (${pct}%)</title></circle>`;
          offset += frac * circ;
          return el;
        })
        .join("");

      const scopeLabel = scope === "all" ? "Total" : REGION_META[scope].label;
      let centerTop = scopeLabel;
      let centerBig = fmtSets(Math.round(visTotal * 10) / 10);
      let centerSub = scope === "all"
        ? "weighted sets"
        : `${Math.round((visTotal / total) * 100)}% of total`;

      if (selMuscle) {
        const hit = visible.find((s) => s.muscle === selMuscle);
        if (hit) {
          const pct = visTotal > 0 ? Math.round((hit.sets / visTotal) * 100) : 0;
          centerTop = hit.muscle;
          centerBig = fmtSets(hit.sets);
          centerSub = scope === "all" ? `${pct}% of sets` : `${pct}% of ${scopeLabel}`;
        }
      }

      let regionBarHtml = "";
      if (regionSums.upper + regionSums.lower + regionSums.core > 0) {
        const allBtn = `<button type="button" class="ppl-label ${scope === "all" && !selMuscle ? "active" : ""}" data-r="all">All</button>`;
        const btns = REGION_ORDER.map((rk) => {
          const isSel = scope === rk;
          const dimmed = scope !== "all" && !isSel;
          const hasData = regionSums[rk] > 0;
          return `<button type="button" class="ppl-label ${isSel ? "active" : ""}" data-r="${rk}" ${hasData ? "" : "disabled"} style="opacity:${!hasData ? 0.35 : dimmed ? 0.45 : 1}">
            <span class="muscle-swatch" style="background:${REGION_META[rk].color};width:8px;height:8px"></span>
            <span>${REGION_META[rk].label}</span>
            <strong>${regionPcts[rk]}%</strong>
          </button>`;
        }).join("");
        const coreBtn = regionSums.core > 0
          ? `<button type="button" class="ppl-label ${scope === "all" && selMuscle === "Core" ? "active" : ""}" data-r="core" style="opacity:${scope !== "all" ? 0.45 : 1}">
              <span class="muscle-swatch" style="background:${MUSCLE_COLORS.Core};width:8px;height:8px"></span>
              <span>Core</span>
              <strong>${corePct}%</strong>
            </button>`
          : "";
        const segs = [
          ...REGION_ORDER.filter((rk) => regionPcts[rk] > 0).map((rk) => {
            const dimmed = scope !== "all" && scope !== rk;
            return `<button type="button" class="ppl-seg" data-r="${rk}" style="width:${regionPcts[rk]}%;background:${REGION_META[rk].color};opacity:${dimmed ? 0.25 : 1}" aria-label="Focus ${REGION_META[rk].label}"></button>`;
          }),
          ...(corePct > 0
            ? [`<button type="button" class="ppl-seg" data-r="core" style="width:${corePct}%;background:${MUSCLE_COLORS.Core};opacity:${scope !== "all" ? 0.25 : 1}" aria-label="Highlight Core"></button>`]
            : []),
        ].join("");
        regionBarHtml = `
          <div class="ppl-bar-wrap">
            <div class="ppl-labels">${allBtn}${btns}${coreBtn}</div>
            <div class="ppl-track">${segs}</div>
          </div>`;
      }

      const legendHtml = visible
        .map((s) => {
          const pct = visTotal > 0 ? Math.round((s.sets / visTotal) * 100) : 0;
          const on = !selMuscle || selMuscle === s.muscle;
          const highlighted = selMuscle === s.muscle;
          return `
          <button type="button" class="muscle-legend-item ${highlighted ? "active" : ""}" data-m="${HG.escapeHtml(s.muscle)}" style="opacity:${on ? 1 : 0.4}">
            <span class="muscle-legend-left">
              <span class="muscle-swatch" style="background:${s.color}"></span>
              <span>${HG.escapeHtml(s.muscle)}</span>
            </span>
            <span class="muted small" style="font-variant-numeric:tabular-nums">${pct}%</span>
          </button>`;
        })
        .join("");

      const scopedUnworked = scope === "all"
        ? allUnworked
        : allUnworked.filter((m) => MUSCLE_REGION[m] === scope);
      const unworkedHtml = scopedUnworked.length
        ? `<div class="muscle-unworked">Unworked${scope === "all" ? " in range" : ` (${scopeLabel})`}: <span style="color:var(--text)">${HG.escapeHtml(scopedUnworked.join(", "))}</span></div>`
        : "";

      const centerHit = selMuscle || scope !== "all"
        ? `<circle class="donut-center-hit" cx="${cx}" cy="${cy}" r="58" fill="transparent" style="cursor:pointer"><title>${selMuscle ? "Clear muscle selection" : "Back to All"}</title></circle>`
        : "";

      container.innerHTML = `
        <div class="muscle-pie-wrap">
          <svg class="muscle-pie-svg" viewBox="0 0 220 220" role="img" aria-label="Muscle balance donut chart">
            ${rings}
            <text x="${cx}" y="${cy - 16}" text-anchor="middle" fill="#98a4b8" font-size="12">${HG.escapeHtml(centerTop)}</text>
            <text x="${cx}" y="${cy + 9}" text-anchor="middle" fill="#eef2f7" font-size="24" font-weight="700">${HG.escapeHtml(centerBig)}</text>
            <text x="${cx}" y="${cy + 27}" text-anchor="middle" fill="#98a4b8" font-size="12">${HG.escapeHtml(centerSub)}</text>
            ${centerHit}
          </svg>
          ${regionBarHtml}
          <div class="muscle-legend">${legendHtml}</div>
          ${unworkedHtml}
        </div>`;

      container.querySelectorAll(".donut-slice, .muscle-legend-item").forEach((el) => {
        el.addEventListener("click", () => {
          const m = el.dataset.m;
          selMuscle = selMuscle === m ? null : m;
          render();
        });
      });
      container.querySelectorAll(".ppl-label, .ppl-seg").forEach((el) => {
        el.addEventListener("click", () => {
          const rk = el.dataset.r;
          if (rk === "all") {
            if (scope !== "all" || selMuscle) { scope = "all"; selMuscle = null; render(); }
            return;
          }
          if (rk === "core") {
            scope = "all";
            selMuscle = selMuscle === "Core" ? null : "Core";
            render();
            return;
          }
          selMuscle = null;
          if (!regionSums[rk]) return;
          scope = scope === rk ? "all" : rk;
          render();
        });
      });
      const centerBtn = container.querySelector(".donut-center-hit");
      if (centerBtn) {
        centerBtn.addEventListener("click", () => {
          if (selMuscle) selMuscle = null;
          else scope = "all";
          render();
        });
      }
    };

    render();
  }

  async function renderStatsView() {
    const root = HG.$("view-stats");
    root.innerHTML = '<div class="muted small">Loading stats...</div>';

    const [overview, trackedData, musclesData, workoutDaysData] = await Promise.all([
      HG.api(`api/stats/overview?days=${currentDays}`),
      HG.api(`api/stats/tracked-exercises?days=${currentDays}`),
      HG.api(`api/stats/muscles?days=${currentDays}`),
      HG.api(`api/stats/workout-days?days=${currentDays}`),
    ]);

    let trackedExercises = trackedData.exercises || [];
    const loggedCounts = trackedData.logged_counts || {};
    const muscles = musclesData.muscles || [];
    const workoutDays = workoutDaysData.workouts || [];
    const activePlanName = workoutDaysData.active_plan_name || null;

    root.innerHTML = `
      <div class="card-head" style="margin-bottom:12px">
        <h2>Training Stats</h2>
        <select id="statsRangeSel" style="width:auto">
          <option value="7" ${currentDays === 7 ? "selected" : ""}>Last 7 days</option>
          <option value="30" ${currentDays === 30 ? "selected" : ""}>Last 30 days</option>
          <option value="90" ${currentDays === 90 ? "selected" : ""}>Last 90 days</option>
          <option value="0" ${currentDays === 0 ? "selected" : ""}>All time</option>
        </select>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.overview ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.overview ? "collapsed" : ""}" id="toggleOverviewSection" aria-expanded="${!collapsed.overview}">
            <span class="caret">▾</span>
            <span>Overview</span>
          </button>
        </div>
        <div id="statsOverviewBody" ${collapsed.overview ? "hidden" : ""}>
          <div class="kpi-grid" style="margin-bottom:0">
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
              <div class="kpi-label">Sets / Session</div>
              <div class="kpi-val">${overview.sets_per_session ?? 0}</div>
              <div class="kpi-sub">${overview.exercises_per_session ?? 0} exercises / session</div>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.calendar ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.calendar ? "collapsed" : ""}" id="toggleCalSection" aria-expanded="${!collapsed.calendar}">
            <span class="caret">▾</span>
            <span>Workout Calendar</span>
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
            </select>
            <select id="chartWorkoutSel" ${chartState.scope === "workout_day" ? "" : "hidden"}></select>
            <select id="chartMuscleSel" ${chartState.scope === "muscle" ? "" : "hidden"}>
              ${muscles.map((m) => `<option value="${HG.escapeHtml(m.muscle)}" ${chartState.muscle === m.muscle ? "selected" : ""}>${HG.escapeHtml(m.muscle)}</option>`).join("")}
            </select>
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
        <div id="statsBalanceBody" ${collapsed.balance ? "hidden" : ""}></div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.exercises ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.exercises ? "collapsed" : ""}" id="toggleExercisesSection" aria-expanded="${!collapsed.exercises}">
            <span class="caret">▾</span>
            <span>Exercises</span>
          </button>
        </div>
        <div id="statsExercisesBody" ${collapsed.exercises ? "hidden" : ""}>
          <div id="statsExercisesList"></div>
          <div style="display:flex;justify-content:center;margin-top:12px">
            <button type="button" class="btn primary small-btn" id="addTrackedExBtn">+ Add Exercise</button>
          </div>
        </div>
      </div>
    `;

    HG.$("toggleOverviewSection").addEventListener("click", () => {
      collapsed.overview = !collapsed.overview;
      HG.$("toggleOverviewSection").classList.toggle("collapsed", collapsed.overview);
      HG.$("toggleOverviewSection").setAttribute("aria-expanded", String(!collapsed.overview));
      HG.$("statsOverviewBody").hidden = collapsed.overview;
      HG.$("toggleOverviewSection").parentElement.style.marginBottom = collapsed.overview ? "0" : "12px";
    });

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
            HG.openSessionDetailModal(list[0].id);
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
            b.addEventListener("click", () => HG.openSessionDetailModal(parseInt(b.dataset.sid, 10)));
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
    mountMuscleBalance(HG.$("statsBalanceBody"), muscles);

    HG.$("toggleExercisesSection").addEventListener("click", () => {
      collapsed.exercises = !collapsed.exercises;
      HG.$("toggleExercisesSection").classList.toggle("collapsed", collapsed.exercises);
      HG.$("toggleExercisesSection").setAttribute("aria-expanded", String(!collapsed.exercises));
      HG.$("statsExercisesBody").hidden = collapsed.exercises;
      HG.$("toggleExercisesSection").parentElement.style.marginBottom = collapsed.exercises ? "0" : "12px";
    });

    HG.$("statsRangeSel").addEventListener("change", (e) => {
      currentDays = parseInt(e.target.value, 10);
      renderStatsView();
    });
    HG.enhanceSelect(HG.$("statsRangeSel"));

    // Interactive chart wiring
    if (!["all", "workout_day", "muscle"].includes(chartState.scope)) {
      chartState.scope = "all";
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
      }
    };

    HG.$("chartScopeSel").addEventListener("change", (e) => {
      chartState.scope = e.target.value;
      HG.$("chartWorkoutSel").hidden = chartState.scope !== "workout_day";
      HG.$("chartMuscleSel").hidden = chartState.scope !== "muscle";
      syncWorkoutDayDropdown();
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
    HG.$("chartMetricSel").addEventListener("change", (e) => {
      chartState.metric = e.target.value;
      renderChartBody();
    });

    syncWorkoutDayDropdown();
    syncMetricDropdown();
    ["chartScopeSel", "chartWorkoutSel", "chartMuscleSel", "chartMetricSel"].forEach((id) => {
      HG.enhanceSelect(HG.$(id));
    });
    renderChartBody();

    // Tracked Exercises section
    const renderTrackedExercises = () => {
      const body = HG.$("statsExercisesList");
      if (!body) return;
      if (!trackedExercises.length) {
        body.innerHTML = '<p class="muted small" style="margin:0">Track your key lifts over time. Tap <strong>+ Add Exercise</strong> to pin an exercise and view its progression chart.</p>';
        return;
      }
      body.innerHTML = '<div class="tracked-ex-list"></div>';
      const list = body.querySelector(".tracked-ex-list");

      const closeAllMenus = (except) => {
        list.querySelectorAll(".tracked-ex-menu").forEach((m) => {
          if (m === except) return;
          m.hidden = true;
          const b = m.parentElement?.querySelector(".tracked-ex-more-btn");
          if (b) b.setAttribute("aria-expanded", "false");
        });
      };

      if (!window._hgTrackedMenuBound) {
        window._hgTrackedMenuBound = true;
        document.addEventListener("click", (ev) => {
          if (ev.target.closest(".tracked-ex-menu-wrap")) return;
          document.querySelectorAll(".tracked-ex-menu").forEach((m) => {
            m.hidden = true;
            const b = m.parentElement?.querySelector(".tracked-ex-more-btn");
            if (b) b.setAttribute("aria-expanded", "false");
          });
        });
        document.addEventListener("keydown", (ev) => {
          if (ev.key !== "Escape") return;
          document.querySelectorAll(".tracked-ex-menu").forEach((m) => {
            m.hidden = true;
            const b = m.parentElement?.querySelector(".tracked-ex-more-btn");
            if (b) b.setAttribute("aria-expanded", "false");
          });
        });
      }

      const persistOrder = () => {
        HG.api("api/stats/tracked-exercises/order", {
          method: "PUT",
          body: { exercise_ids: trackedExercises.map((e) => e.exercise_id) },
        }).catch(() => {});
      };

      trackedExercises.forEach((ex, idx) => {
        const opts = getExerciseMetricOptions(ex.load_type);
        if (!opts.some((o) => o.key === ex.metric)) {
          ex.metric = opts[0].key;
        }
        const curOpt = opts.find((o) => o.key === ex.metric) || opts[0];

        const card = document.createElement("div");
        card.className = "tracked-ex-card";
        card.innerHTML = `
          <div class="tracked-ex-head">
            <div class="tracked-ex-title">
              <strong>${HG.escapeHtml(ex.exercise_name)}</strong>
              <span class="muted small">${HG.escapeHtml(formatTrackedPrSummary(ex))}</span>
            </div>
            <div class="tracked-ex-menu-wrap">
              <button type="button" class="tracked-ex-more-btn" aria-haspopup="menu" aria-expanded="false" aria-label="Options for ${HG.escapeHtml(ex.exercise_name)}" title="Card options">⋯</button>
              <div class="tracked-ex-menu" role="menu" hidden>
                <button type="button" class="tracked-ex-menu-item act-up" role="menuitem" ${idx === 0 ? "disabled" : ""}>Move Up</button>
                <button type="button" class="tracked-ex-menu-item act-down" role="menuitem" ${idx === trackedExercises.length - 1 ? "disabled" : ""}>Move Down</button>
                <div class="tracked-ex-menu-sep"></div>
                <button type="button" class="tracked-ex-menu-item danger act-rm" role="menuitem">Remove</button>
              </div>
            </div>
          </div>
          <div class="metric-seg" style="grid-template-columns:repeat(${opts.length}, minmax(0, 1fr))" role="tablist" aria-label="Metric for ${HG.escapeHtml(ex.exercise_name)}">
            ${opts.map((o) => `<button type="button" class="metric-seg-btn ${ex.metric === o.key ? "active" : ""}" data-metric="${o.key}" role="tab" aria-selected="${ex.metric === o.key}">${HG.escapeHtml(o.label)}</button>`).join("")}
          </div>
          <div class="tracked-ex-chart">${renderTrackedChartHtml(ex.points || [], curOpt)}</div>
        `;

        const chartEl = card.querySelector(".tracked-ex-chart");
        card.querySelectorAll(".metric-seg-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const nextKey = btn.dataset.metric;
            if (ex.metric === nextKey) return;
            ex.metric = nextKey;
            card.querySelectorAll(".metric-seg-btn").forEach((b) => {
              const on = b.dataset.metric === nextKey;
              b.classList.toggle("active", on);
              b.setAttribute("aria-selected", String(on));
            });
            const nextOpt = opts.find((o) => o.key === ex.metric) || opts[0];
            chartEl.innerHTML = renderTrackedChartHtml(ex.points || [], nextOpt);
            HG.api(`api/stats/tracked-exercises/${ex.exercise_id}`, {
              method: "PATCH",
              body: { metric: ex.metric },
            }).catch(() => {});
          });
        });

        const moreBtn = card.querySelector(".tracked-ex-more-btn");
        const menuEl = card.querySelector(".tracked-ex-menu");
        moreBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const willOpen = menuEl.hidden;
          closeAllMenus(willOpen ? menuEl : null);
          menuEl.hidden = !willOpen;
          moreBtn.setAttribute("aria-expanded", String(willOpen));
        });

        card.querySelector(".act-up").addEventListener("click", (ev) => {
          ev.stopPropagation();
          menuEl.hidden = true;
          if (idx <= 0) return;
          [trackedExercises[idx - 1], trackedExercises[idx]] = [trackedExercises[idx], trackedExercises[idx - 1]];
          persistOrder();
          renderTrackedExercises();
        });

        card.querySelector(".act-down").addEventListener("click", (ev) => {
          ev.stopPropagation();
          menuEl.hidden = true;
          if (idx >= trackedExercises.length - 1) return;
          [trackedExercises[idx], trackedExercises[idx + 1]] = [trackedExercises[idx + 1], trackedExercises[idx]];
          persistOrder();
          renderTrackedExercises();
        });

        card.querySelector(".act-rm").addEventListener("click", async (ev) => {
          ev.stopPropagation();
          menuEl.hidden = true;
          try {
            await HG.api(`api/stats/tracked-exercises/${ex.exercise_id}`, { method: "DELETE" });
            trackedExercises = trackedExercises.filter((item) => item.exercise_id !== ex.exercise_id);
            renderTrackedExercises();
          } catch (err) {
            alert(err.message);
          }
        });

        list.appendChild(card);
      });
    };

    const openAddTrackedExerciseModal = async () => {
      const exRes = await HG.api("api/exercises?include_unavailable=1");
      const allEx = exRes.exercises || [];
      const trackedSet = new Set(trackedExercises.map((e) => e.exercise_id));
      const available = allEx.filter((e) => (loggedCounts[String(e.id)] || 0) > 0 && !trackedSet.has(e.id));
      const allMuscles = [...new Set(available.flatMap((e) => e.primary_muscles || []))].sort();

      if (!available.length) {
        const msg = Object.keys(loggedCounts).length
          ? "All of your logged exercises are already being tracked."
          : "Complete a workout first to start tracking exercises here.";
        HG.openModal("Add Exercise", `<p class="muted small" style="margin:0">${msg}</p>`);
        return;
      }

      HG.openModal(
        "Add Exercise",
        `<div class="filter-bar">
          <input id="trackExSearch" type="search" placeholder="Search exercises...">
          <select id="trackExMuscle">
            <option value="">All muscles</option>
            ${allMuscles.map((m) => `<option value="${HG.escapeHtml(m)}">${HG.escapeHtml(m)}</option>`).join("")}
          </select>
        </div>
        <div class="ex-picker-list" id="trackExPickerList"></div>`
      );

      const qInp = HG.$("trackExSearch");
      const mSel = HG.$("trackExMuscle");
      const pickerList = HG.$("trackExPickerList");
      HG.enhanceSelect(mSel);

      const renderPicker = () => {
        const q = qInp.value.trim().toLowerCase();
        const m = mSel.value;
        const filtered = available
          .filter((e) => {
            if (m && !(e.primary_muscles || []).includes(m) && !(e.secondary_muscles || []).includes(m)) return false;
            if (q && !e.name.toLowerCase().includes(q)) return false;
            return true;
          })
          .sort((a, b) => {
            const ca = loggedCounts[String(a.id)] || 0;
            const cb = loggedCounts[String(b.id)] || 0;
            if (cb !== ca) return cb - ca;
            return a.name.localeCompare(b.name);
          });

        if (!filtered.length) {
          pickerList.innerHTML = '<p class="muted small" style="margin:0">No matching exercises available to add.</p>';
          return;
        }

        pickerList.innerHTML = filtered
          .map((e) => {
            const cnt = loggedCounts[String(e.id)] || 0;
            const musclesTxt = (e.primary_muscles || []).join(", ");
            const cntBadge = cnt > 0 ? `<span class="pill">${cnt} session${cnt === 1 ? "" : "s"}</span>` : "";
            return `
              <div class="list-item">
                <div class="info">
                  <strong>${HG.escapeHtml(e.name)}</strong>
                  <span class="muted small">${HG.escapeHtml(musclesTxt || HG.fmtEquipCat(e.equipment_category))}</span>
                </div>
                <div class="actions">
                  ${cntBadge}
                  <button type="button" class="btn primary small-btn pick-track-ex-btn" data-eid="${e.id}">Add</button>
                </div>
              </div>`;
          })
          .join("");

        pickerList.querySelectorAll(".pick-track-ex-btn").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const eid = parseInt(btn.dataset.eid, 10);
            btn.disabled = true;
            try {
              await HG.api("api/stats/tracked-exercises", {
                method: "POST",
                body: { exercise_id: eid },
              });
              collapsed.exercises = false;
              HG.closeModal();
              const refreshed = await HG.api(`api/stats/tracked-exercises?days=${currentDays}`);
              trackedExercises = refreshed.exercises || [];
              HG.$("toggleExercisesSection").classList.remove("collapsed");
              HG.$("toggleExercisesSection").setAttribute("aria-expanded", "true");
              HG.$("statsExercisesBody").hidden = false;
              HG.$("toggleExercisesSection").parentElement.style.marginBottom = "12px";
              renderTrackedExercises();
            } catch (err) {
              btn.disabled = false;
              alert(err.message);
            }
          });
        });
      };

      qInp.addEventListener("input", renderPicker);
      mSel.addEventListener("change", renderPicker);
      renderPicker();
      qInp.focus();
    };

    HG.$("addTrackedExBtn").addEventListener("click", openAddTrackedExerciseModal);
    renderTrackedExercises();
  }

  HG.renderStatsView = renderStatsView;
})();
