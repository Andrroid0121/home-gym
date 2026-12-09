(() => {
  const HG = window.HG;
  let currentDays = 30;
  const collapsed = { overview: false, chart: false, balance: false, exercises: false };

  function getExerciseMetricOptions(ex) {
    const loadType = typeof ex === "string" ? ex : ex?.load_type;
    if (loadType === "timed") {
      return [
        { key: "best_duration_sec", label: "Longest Hold", unit: "sec" },
        { key: "total_duration_sec", label: "Total Hold", unit: "sec" },
      ];
    }
    if (loadType === "bodyweight") {
      const hasLoggedWeight = Number(ex?.pr?.max_weight_lb || 0) > 0
        || (ex?.points || []).some((p) => Number(p.best_weight_lb || 0) > 0);
      const opts = [
        { key: "max_reps", label: "Most Reps", unit: "reps" },
        { key: "total_reps", label: "Total Reps", unit: "reps" },
      ];
      if (hasLoggedWeight) {
        opts.push({ key: "best_weight_lb", label: "Weight", unit: "lb" });
      }
      return opts;
    }
    return [
      { key: "best_weight_lb", label: "Weight", unit: "lb" },
      { key: "best_est_1rm_lb", label: "Est. 1RM", unit: "lb" },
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
    if (pr.max_weight_lb > 0) parts.push(`Weight: ${pr.max_weight_lb} lb`);
    if (pr.best_est_1rm_lb > 0) parts.push(`Est. 1RM: ${pr.best_est_1rm_lb} lb`);
    if (pr.best_session_volume_lb > 0) parts.push(`Vol: ${HG.fmtVolume(pr.best_session_volume_lb)}`);
    return parts.length ? parts.join(" · ") : `${pr.total_sets} set${pr.total_sets === 1 ? "" : "s"}`;
  }

  function renderTrackedChartHtml(points, opt) {
    if (!points || !points.length) {
      return '<p class="muted small" style="margin:0">No sessions logged in this range.</p>';
    }
    if (points.length === 1) {
      return '<p class="muted small" style="margin:0">Log another session to unlock this chart.</p>';
    }
    return HG.renderLineChart(points, opt.key, opt.unit);
  }

  const MUSCLE_COLORS = {
    Chest: "#22c55e",
    "Upper Back": "#60a5fa",
    Shoulders: "#f59e0b",
    Biceps: "#a78bfa",
    Triceps: "#f472b6",
    Quads: "#fb7185",
    Hamstrings: "#2dd4bf",
    Glutes: "#fb923c",
    "Hip Flexors": "#e879f9",
    Calves: "#a3e635",
    Abs: "#38bdf8",
    Obliques: "#06b6d4",
    "Lower Back": "#818cf8",
    Forearms: "#c084fc",
    Cardio: "#facc15",
  };
  const FALLBACK_COLORS = ["#22c55e", "#60a5fa", "#f59e0b", "#a78bfa", "#fb7185", "#2dd4bf", "#f472b6", "#fb923c", "#a3e635", "#38bdf8"];

  const MUSCLE_REGION = {
    Chest: "upper",
    "Upper Back": "upper",
    Shoulders: "upper",
    Biceps: "upper",
    Triceps: "upper",
    Forearms: "upper",
    Quads: "lower",
    Hamstrings: "lower",
    Glutes: "lower",
    "Hip Flexors": "lower",
    Calves: "lower",
    Abs: "core",
    Obliques: "core",
    "Lower Back": "core",
  };
  const REGION_ORDER = ["upper", "lower", "core"];
  const REGION_META = {
    upper: { label: "Upper", color: "#22c55e" },
    lower: { label: "Lower", color: "#fb7185" },
    core: { label: "Core", color: "#38bdf8" },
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
    }
    const regionPcts = {
      upper: Math.round((regionSums.upper / total) * 100),
      lower: Math.round((regionSums.lower / total) * 100),
      core: 0,
    };
    regionPcts.core = Math.max(0, 100 - regionPcts.upper - regionPcts.lower);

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
        const segs = REGION_ORDER.filter((rk) => regionPcts[rk] > 0)
          .map((rk) => {
            const dimmed = scope !== "all" && scope !== rk;
            return `<button type="button" class="ppl-seg" data-r="${rk}" style="width:${regionPcts[rk]}%;background:${REGION_META[rk].color};opacity:${dimmed ? 0.25 : 1}" aria-label="Focus ${REGION_META[rk].label}"></button>`;
          })
          .join("");
        regionBarHtml = `
          <div class="ppl-bar-wrap">
            <div class="ppl-labels">${allBtn}${btns}</div>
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

  let statsRenderSeq = 0;

  async function renderStatsView() {
    const root = HG.$("view-stats");
    const seq = ++statsRenderSeq;

    const [overview, trackedData, musclesData, trackedWorkoutsData, hrProf] = await Promise.all([
      HG.api(`api/stats/overview?days=${currentDays}`),
      HG.api(`api/stats/tracked-exercises?days=${currentDays}`),
      HG.api(`api/stats/muscles?days=${currentDays}`),
      HG.api(`api/stats/tracked-workouts?days=${currentDays}`),
      HG.ensureHrProfile ? HG.ensureHrProfile() : Promise.resolve({ hr_enabled: false }),
    ]);
    if (seq !== statsRenderSeq) return;

    let trackedExercises = trackedData.exercises || [];
    const loggedCounts = trackedData.logged_counts || {};
    const muscles = musclesData.muscles || [];
    let trackedWorkouts = trackedWorkoutsData.workouts || [];
    const availableWorkouts = trackedWorkoutsData.available || [];
    const showHr = Boolean(hrProf && hrProf.hr_enabled);

    const rangeOpts = [
      { days: 7, label: "7D" },
      { days: 30, label: "30D" },
      { days: 90, label: "90D" },
      { days: 0, label: "All" },
    ];

    root.innerHTML = `
      <div class="stats-range-sticky">
        <div class="stats-range-bar" id="statsRangeBar" role="tablist" aria-label="Date range">
          ${rangeOpts
            .map(
              (r) =>
                `<button type="button" class="stats-range-btn ${currentDays === r.days ? "active" : ""}" data-days="${r.days}" role="tab" aria-selected="${currentDays === r.days}">${r.label}</button>`
            )
            .join("")}
        </div>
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
        <div class="card-head" style="margin-bottom:${collapsed.balance ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.balance ? "collapsed" : ""}" id="toggleBalanceSection" aria-expanded="${!collapsed.balance}">
            <span class="caret">▾</span>
            <span>Muscle Balance</span>
          </button>
        </div>
        <div id="statsBalanceBody" ${collapsed.balance ? "hidden" : ""}></div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.chart ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.chart ? "collapsed" : ""}" id="toggleChartSection" aria-expanded="${!collapsed.chart}">
            <span class="caret">▾</span>
            <span>Workout Trends</span>
          </button>
        </div>
        <div id="statsChartWrap" ${collapsed.chart ? "hidden" : ""}>
          <div id="statsWorkoutsList"></div>
          <div style="display:flex;justify-content:center;margin-top:12px">
            <button type="button" class="btn primary small-btn" id="addTrackedWorkoutBtn">+ Add Workout</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${collapsed.exercises ? "0" : "12px"}">
          <button type="button" class="section-toggle ${collapsed.exercises ? "collapsed" : ""}" id="toggleExercisesSection" aria-expanded="${!collapsed.exercises}">
            <span class="caret">▾</span>
            <span>Exercise Trends</span>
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

    HG.$("statsRangeBar").querySelectorAll(".stats-range-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextDays = parseInt(btn.dataset.days, 10);
        if (nextDays === currentDays) return;
        currentDays = nextDays;
        HG.$("statsRangeBar").querySelectorAll(".stats-range-btn").forEach((b) => {
          const on = parseInt(b.dataset.days, 10) === currentDays;
          b.classList.toggle("active", on);
          b.setAttribute("aria-selected", String(on));
        });
        renderStatsView();
      });
    });

    // Pinned Workouts (Workout Trends) section
    const getWorkoutMetricOptions = (w) => {
      const allPts = w.points || [];
      const hasVol = allPts.some((p) => Number(p.volume_lb || 0) > 0);
      const opts = [];
      if (hasVol || !showHr) opts.push({ key: "volume_lb", label: "Volume", unit: "lb" });
      if (showHr) {
        opts.push({ key: "avg_hr", label: "Avg HR", unit: "bpm" });
        opts.push({ key: "est_calories", label: "Calories", unit: "kcal" });
      }
      return opts.length ? opts : [{ key: "volume_lb", label: "Volume", unit: "lb" }];
    };

    const renderWorkoutChartHtml = (w, opt, hasTabs, lockHeight = 0) => {
      const allPts = w.points || [];
      if (!allPts.length) {
        return '<p class="muted small" style="margin:0">No sessions logged in this range.</p>';
      }
      if (allPts.length === 1) {
        return '<p class="muted small" style="margin:0">Log another session to unlock this chart.</p>';
      }
      const pts = opt.key === "volume_lb"
        ? allPts
        : allPts.filter((p) => p[opt.key] != null && Number(p[opt.key]) > 0);
      const isHrMetric = opt.key === "avg_hr" || opt.key === "est_calories";
      const hStyle = lockHeight > 0 ? ` style="height:${lockHeight}px;aspect-ratio:auto"` : "";
      if (!pts.length) {
        const msg = isHrMetric
          ? "No heart rate data yet — record heart rate during at least 2 sessions of this workout to unlock this chart."
          : `No ${HG.escapeHtml(opt.label.toLowerCase())} data logged for this workout yet.`;
        return hasTabs ? `<div class="chart-empty-box"${hStyle}>${msg}</div>` : `<p class="muted small" style="margin:0">${msg}</p>`;
      }
      if (pts.length === 1) {
        const msg = isHrMetric
          ? "Record heart rate during 1 more session to unlock this chart."
          : "Log another session to unlock this chart.";
        return hasTabs ? `<div class="chart-empty-box"${hStyle}>${msg}</div>` : `<p class="muted small" style="margin:0">${msg}</p>`;
      }
      return HG.renderLineChart(pts, opt.key, opt.unit);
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

    const renderTrackedWorkouts = () => {
      const body = HG.$("statsWorkoutsList");
      if (!body) return;
      if (!trackedWorkouts.length) {
        body.innerHTML = '<p class="muted small" style="margin:0">Track your workout sessions over time. Tap <strong>+ Add Workout</strong> to pin a workout and view its trend chart.</p>';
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

      const persistOrder = () => {
        HG.api("api/stats/tracked-workouts/order", {
          method: "PUT",
          body: { workout_keys: trackedWorkouts.map((w) => w.key) },
        }).catch(() => {});
      };

      trackedWorkouts.forEach((w, idx) => {
        const opts = getWorkoutMetricOptions(w);
        if (!opts.some((o) => o.key === w.metric)) {
          w.metric = opts[0].key;
        }
        const curOpt = opts.find((o) => o.key === w.metric) || opts[0];
        const showSeg = (w.points || []).length >= 2 && opts.length > 1;
        const subText = Number(w.best_volume_lb || 0) > 0
          ? `Best Vol: ${HG.fmtVolume(w.best_volume_lb)}`
          : `${w.total_sessions || 0} session${w.total_sessions === 1 ? "" : "s"}`;

        const card = document.createElement("div");
        card.className = "tracked-ex-card";
        card.innerHTML = `
          <div class="tracked-ex-head">
            <div class="tracked-ex-title">
              <strong>${HG.escapeHtml(w.label)}</strong>
              <span class="muted small">${HG.escapeHtml(subText)}</span>
            </div>
            <div class="tracked-ex-menu-wrap">
              <button type="button" class="tracked-ex-more-btn" aria-haspopup="menu" aria-expanded="false" aria-label="Options for ${HG.escapeHtml(w.label)}" title="Card options">⋯</button>
              <div class="tracked-ex-menu" role="menu" hidden>
                <button type="button" class="tracked-ex-menu-item act-up" role="menuitem" ${idx === 0 ? "disabled" : ""}>Move Up</button>
                <button type="button" class="tracked-ex-menu-item act-down" role="menuitem" ${idx === trackedWorkouts.length - 1 ? "disabled" : ""}>Move Down</button>
                <div class="tracked-ex-menu-sep"></div>
                <button type="button" class="tracked-ex-menu-item danger act-rm" role="menuitem">Remove</button>
              </div>
            </div>
          </div>
          ${showSeg ? `<div class="metric-seg" style="grid-template-columns:repeat(${opts.length}, minmax(0, 1fr))" role="tablist" aria-label="Metric for ${HG.escapeHtml(w.label)}">
            ${opts.map((o) => `<button type="button" class="metric-seg-btn ${w.metric === o.key ? "active" : ""}" data-metric="${o.key}" role="tab" aria-selected="${w.metric === o.key}">${HG.escapeHtml(o.label)}</button>`).join("")}
          </div>` : ""}
          <div class="tracked-ex-chart">${renderWorkoutChartHtml(w, curOpt, showSeg)}</div>
        `;

        const chartEl = card.querySelector(".tracked-ex-chart");
        let lastChartHeight = 0;
        card.querySelectorAll(".metric-seg-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const nextKey = btn.dataset.metric;
            if (w.metric === nextKey) return;
            if (chartEl.querySelector(".hg-chart-box") && chartEl.offsetHeight > 0) {
              lastChartHeight = chartEl.offsetHeight;
            }
            w.metric = nextKey;
            card.querySelectorAll(".metric-seg-btn").forEach((b) => {
              const on = b.dataset.metric === nextKey;
              b.classList.toggle("active", on);
              b.setAttribute("aria-selected", String(on));
            });
            const nextOpt = opts.find((o) => o.key === w.metric) || opts[0];
            chartEl.innerHTML = renderWorkoutChartHtml(w, nextOpt, showSeg, lastChartHeight);
            HG.api("api/stats/tracked-workouts", {
              method: "PATCH",
              body: { workout_key: w.key, metric: w.metric },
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
          [trackedWorkouts[idx - 1], trackedWorkouts[idx]] = [trackedWorkouts[idx], trackedWorkouts[idx - 1]];
          persistOrder();
          renderTrackedWorkouts();
        });

        card.querySelector(".act-down").addEventListener("click", (ev) => {
          ev.stopPropagation();
          menuEl.hidden = true;
          if (idx >= trackedWorkouts.length - 1) return;
          [trackedWorkouts[idx], trackedWorkouts[idx + 1]] = [trackedWorkouts[idx + 1], trackedWorkouts[idx]];
          persistOrder();
          renderTrackedWorkouts();
        });

        card.querySelector(".act-rm").addEventListener("click", async (ev) => {
          ev.stopPropagation();
          menuEl.hidden = true;
          try {
            await HG.api("api/stats/tracked-workouts", {
              method: "DELETE",
              body: { workout_key: w.key },
            });
            trackedWorkouts = trackedWorkouts.filter((item) => item.key !== w.key);
            renderTrackedWorkouts();
          } catch (err) {
            alert(err.message);
          }
        });

        list.appendChild(card);
      });
    };

    const openAddTrackedWorkoutModal = () => {
      const pinnedSet = new Set(trackedWorkouts.map((w) => w.key));
      const candidates = availableWorkouts.filter((w) => !pinnedSet.has(w.key));
      if (!candidates.length) {
        const msg = availableWorkouts.length
          ? "All of your logged workouts are already being tracked."
          : "Complete a workout first to start tracking workouts here.";
        HG.openModal("Add Workout", `<p class="muted small" style="margin:0">${msg}</p>`);
        return;
      }

      HG.openModal(
        "Add Workout",
        `<div class="filter-bar">
          <input id="trackWorkoutSearch" type="search" placeholder="Search workouts...">
        </div>
        <div class="ex-picker-list" id="trackWorkoutPickerList"></div>`
      );

      const qInp = HG.$("trackWorkoutSearch");
      const pickerList = HG.$("trackWorkoutPickerList");

      const renderPicker = () => {
        const q = qInp.value.trim().toLowerCase();
        const filtered = candidates.filter((w) => !q || w.label.toLowerCase().includes(q));
        if (!filtered.length) {
          pickerList.innerHTML = '<p class="muted small" style="margin:0">No matching workouts available to add.</p>';
          return;
        }
        pickerList.innerHTML = filtered
          .map((w) => `
            <div class="list-item">
              <div class="info">
                <strong>${HG.escapeHtml(w.label)}</strong>
                <span class="muted small">${w.group === "active" ? "Active Plan" : "Logged Workout"}</span>
              </div>
              <div class="actions">
                <span class="pill">${w.session_count} session${w.session_count === 1 ? "" : "s"}</span>
                <button type="button" class="btn primary small-btn pick-track-wk-btn" data-wkey="${HG.escapeHtml(w.key)}">Add</button>
              </div>
            </div>`)
          .join("");

        pickerList.querySelectorAll(".pick-track-wk-btn").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const wkey = btn.dataset.wkey;
            btn.disabled = true;
            try {
              await HG.api("api/stats/tracked-workouts", {
                method: "POST",
                body: { workout_key: wkey },
              });
              collapsed.chart = false;
              HG.closeModal();
              const refreshed = await HG.api(`api/stats/tracked-workouts?days=${currentDays}`);
              trackedWorkouts = refreshed.workouts || [];
              HG.$("toggleChartSection").classList.remove("collapsed");
              HG.$("toggleChartSection").setAttribute("aria-expanded", "true");
              HG.$("statsChartWrap").hidden = false;
              HG.$("toggleChartSection").parentElement.style.marginBottom = "12px";
              renderTrackedWorkouts();
            } catch (err) {
              btn.disabled = false;
              alert(err.message);
            }
          });
        });
      };

      qInp.addEventListener("input", renderPicker);
      renderPicker();
      qInp.focus();
    };

    HG.$("addTrackedWorkoutBtn").addEventListener("click", openAddTrackedWorkoutModal);
    renderTrackedWorkouts();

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
        const opts = getExerciseMetricOptions(ex);
        if (!opts.some((o) => o.key === ex.metric)) {
          ex.metric = opts[0].key;
        }
        const curOpt = opts.find((o) => o.key === ex.metric) || opts[0];

        const showSeg = (ex.points || []).length >= 2 && opts.length > 1;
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
          ${showSeg ? `<div class="metric-seg" style="grid-template-columns:repeat(${opts.length}, minmax(0, 1fr))" role="tablist" aria-label="Metric for ${HG.escapeHtml(ex.exercise_name)}">
            ${opts.map((o) => `<button type="button" class="metric-seg-btn ${ex.metric === o.key ? "active" : ""}" data-metric="${o.key}" role="tab" aria-selected="${ex.metric === o.key}">${HG.escapeHtml(o.label)}</button>`).join("")}
          </div>` : ""}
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
