window.HG = {
  user: null,
  clients: [],
  actAsUserId: null,
  actAsName: null,
  isOutside: false,
  activeView: "workout",
  exercisesCache: [],

  $(id) {
    return document.getElementById(id);
  },

  escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  },

  async api(path, opts = {}) {
    const init = {
      method: opts.method || "GET",
      headers: {},
      credentials: "same-origin",
    };
    if (this.actAsUserId) {
      init.headers["X-Act-As-User"] = String(this.actAsUserId);
    }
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
  },

  copyText(text, btn) {
    navigator.clipboard?.writeText(text).then(() => {
      if (!btn) return;
      const prev = btn.textContent;
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = prev; }, 1400);
    });
  },

  fmtDuration(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${rem}s`;
    return `${rem}s`;
  },

  fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  },

  fmtVolume(lb) {
    const n = Number(lb || 0);
    return `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })} lb`;
  },

  fmtSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  },

  syncBodyScrollLock() {
    const anyOpen = !this.$("appModal").hidden || !this.$("settingsModal").hidden;
    document.body.classList.toggle("modal-open", anyOpen);
  },

  openModal(title, html) {
    this.$("appModalTitle").textContent = title;
    const body = this.$("appModalBody");
    body.innerHTML = html;
    body.scrollTop = 0;
    this.$("appModal").hidden = false;
    this.syncBodyScrollLock();
  },

  renderSessionExercisesHtml(session) {
    return (session.exercises || [])
      .map((ex) => {
        const isTimed = ex.load_type === "timed";
        const setsHtml = (ex.sets || [])
          .map((st) => {
            const wTag = st.is_warmup ? '<span class="pill amber" style="margin-right:4px">Warm-up</span>' : "";
            const noteSuffix = st.notes ? ` — <em>${this.escapeHtml(st.notes)}</em>` : "";
            if (isTimed) {
              if (ex.laterality === "unilateral") {
                const lw = st.left_weight_lb ? `+${st.left_weight_lb}lb · ` : "";
                const rw = st.right_weight_lb ? `+${st.right_weight_lb}lb · ` : "";
                return `<div class="muted small" style="margin-bottom:3px">${wTag}Set ${st.set_number}: L ${lw}${this.fmtDuration(st.left_reps ?? 0)} ${st.left_done ? "✓" : ""} | R ${rw}${this.fmtDuration(st.right_reps ?? 0)} ${st.right_done ? "✓" : ""}${noteSuffix}</div>`;
              }
              const w = st.weight_lb ? `+${st.weight_lb}lb · ` : "";
              return `<div class="muted small" style="margin-bottom:3px">${wTag}Set ${st.set_number}: ${w}${this.fmtDuration(st.reps ?? 0)} ${st.done ? "✓" : ""}${noteSuffix}</div>`;
            }
            if (ex.laterality === "unilateral") {
              return `<div class="muted small" style="margin-bottom:3px">${wTag}Set ${st.set_number}: L ${st.left_weight_lb ?? 0}lb×${st.left_reps ?? 0} ${st.left_done ? "✓" : ""} | R ${st.right_weight_lb ?? 0}lb×${st.right_reps ?? 0} ${st.right_done ? "✓" : ""}${st.is_warmup ? "" : ` (${this.fmtVolume(st.volume_lb)})`}${noteSuffix}</div>`;
            }
            return `<div class="muted small" style="margin-bottom:3px">${wTag}Set ${st.set_number}: ${st.weight_lb ?? 0}lb × ${st.reps ?? 0} ${st.done ? "✓" : ""}${st.is_warmup ? "" : ` (${this.fmtVolume(st.volume_lb)})`}${noteSuffix}</div>`;
          })
          .join("");
        const exNote = ex.notes ? `<div class="muted small" style="margin-bottom:6px">Note: ${this.escapeHtml(ex.notes)}</div>` : "";
        return `<div class="panel"><h3>${this.escapeHtml(ex.exercise_name)}</h3>${exNote}${setsHtml}</div>`;
      })
      .join("");
  },

  closeModal() {
    this.$("appModal").hidden = true;
    this.$("appModalBody").innerHTML = "";
    this.syncBodyScrollLock();
  },

  async ensureExercises(force = false) {
    if (force || !this.exercisesCache.length) {
      const data = await this.api("api/exercises");
      this.exercisesCache = data.exercises || [];
    }
    return this.exercisesCache;
  },

  fmtEquipCat(c) {
    return String(c || "").replaceAll("_", " ").replace(/\b\w/g, (m) => m.toUpperCase());
  },

  /**
   * Render Search + Muscle + Equipment filter controls bound to a target <select>.
   */
  wireExercisePicker(filterWrapId, selectId, exercises) {
    const wrap = this.$(filterWrapId);
    const sel = this.$(selectId);
    if (!wrap || !sel) return;

    const muscles = [...new Set(exercises.flatMap((e) => e.primary_muscles || []))].sort();
    const eqNames = [...new Set(exercises.flatMap((e) => e.equipment_names || [this.fmtEquipCat(e.equipment_category)]).filter(Boolean))].sort();

    wrap.innerHTML = `
      <input type="search" class="ep-q" placeholder="Search exercises...">
      <select class="ep-m">
        <option value="">All muscles</option>
        ${muscles.map((m) => `<option value="${this.escapeHtml(m)}">${this.escapeHtml(m)}</option>`).join("")}
      </select>
      <select class="ep-e">
        <option value="">All equipment</option>
        ${eqNames.map((n) => `<option value="${this.escapeHtml(n)}">${this.escapeHtml(n)}</option>`).join("")}
      </select>
    `;

    const qInp = wrap.querySelector(".ep-q");
    const mSel = wrap.querySelector(".ep-m");
    const eSel = wrap.querySelector(".ep-e");

    const refresh = () => {
      const q = qInp.value.trim().toLowerCase();
      const m = mSel.value;
      const eq = eSel.value;
      const filtered = exercises.filter((e) => {
        const names = e.equipment_names && e.equipment_names.length ? e.equipment_names : [this.fmtEquipCat(e.equipment_category)];
        if (m && !(e.primary_muscles || []).includes(m) && !(e.secondary_muscles || []).includes(m)) return false;
        if (eq && !names.includes(eq)) return false;
        if (q && !e.name.toLowerCase().includes(q) && !names.some((n) => n.toLowerCase().includes(q))) return false;
        return true;
      });
      if (!filtered.length) {
        sel.innerHTML = '<option value="">No matching exercises</option>';
        return;
      }
      sel.innerHTML = filtered
        .map((e) => {
          const names = e.equipment_names && e.equipment_names.length ? e.equipment_names : [this.fmtEquipCat(e.equipment_category)];
          return `<option value="${e.id}">${this.escapeHtml(e.name)} (${this.escapeHtml(names.join(" + "))}${e.laterality === "unilateral" ? " · L/R" : ""})</option>`;
        })
        .join("");
    };

    qInp.addEventListener("input", refresh);
    mSel.addEventListener("change", refresh);
    eSel.addEventListener("change", refresh);
    refresh();
  },

  renderLineChart(points, valueKey, unitLabel = "lb") {
    if (!points || points.length < 2) {
      return '<p class="muted small">Complete at least 2 sessions in this range to view a trend chart.</p>';
    }
    const W = 540;
    const H = 185;
    const padL = 50;
    const padR = 16;
    const padT = 18;
    const padB = 30;
    const vals = points.map((p) => Number(p[valueKey] || 0));
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;
    const midV = minV + span / 2;

    const coords = points.map((p, i) => {
      const x = padL + (i / (points.length - 1)) * (W - padL - padR);
      const y = H - padB - ((Number(p[valueKey] || 0) - minV) / span) * (H - padT - padB);
      return { x, y, val: Number(p[valueKey] || 0), date: p.date || "", title: p.title || "" };
    });

    const firstVal = vals[0];
    const lastVal = vals[vals.length - 1];
    const delta = Math.round((lastVal - firstVal) * 10) / 10;
    const deltaSign = delta > 0 ? "+" : "";
    const deltaCls = delta > 0 ? "pill" : delta < 0 ? "pill amber" : "pill muted-pill";
    const fmtNum = (n) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));

    const poly = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
    const area = `${coords[0].x.toFixed(1)},${H - padB} ${poly} ${coords[coords.length - 1].x.toFixed(1)},${H - padB}`;
    const midY = (padT + (H - padB)) / 2;
    const dots = coords
      .map(
        (c) =>
          `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="4.2" fill="#22c55e" stroke="#111317" stroke-width="1.5"><title>${this.escapeHtml(c.date)}${c.title ? " — " + this.escapeHtml(c.title) : ""}: ${fmtNum(c.val)} ${unitLabel}</title></circle>`
      )
      .join("");

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
        <span class="muted small">Latest: <strong style="color:var(--text)">${fmtNum(lastVal)} ${this.escapeHtml(unitLabel)}</strong> (${points.length} sessions)</span>
        <span class="${deltaCls}">${deltaSign}${fmtNum(delta)} ${this.escapeHtml(unitLabel)}</span>
      </div>
      <div class="chart-wrap">
        <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Progression chart">
          <defs>
            <linearGradient id="hgChartFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#22c55e" stop-opacity="0.28"/>
              <stop offset="100%" stop-color="#22c55e" stop-opacity="0.01"/>
            </linearGradient>
          </defs>
          <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="#242b36" stroke-dasharray="3 3"/>
          <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="#242b36" stroke-dasharray="3 3"/>
          <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#2e3644"/>
          <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#2e3644"/>
          <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" fill="#98a4b8" font-size="11">${fmtNum(Math.round(maxV))}</text>
          <text x="${padL - 6}" y="${midY + 4}" text-anchor="end" fill="#98a4b8" font-size="11">${fmtNum(Math.round(midV))}</text>
          <text x="${padL - 6}" y="${H - padB}" text-anchor="end" fill="#98a4b8" font-size="11">${fmtNum(Math.round(minV))}</text>
          <text x="${padL}" y="${H - 8}" text-anchor="start" fill="#98a4b8" font-size="11">${this.escapeHtml(coords[0].date)}</text>
          <text x="${W - padR}" y="${H - 8}" text-anchor="end" fill="#98a4b8" font-size="11">${this.escapeHtml(coords[coords.length - 1].date)}</text>
          <polygon fill="url(#hgChartFill)" points="${area}"/>
          <polyline fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linejoin="round" points="${poly}"/>
          ${dots}
        </svg>
      </div>`;
  },
};
