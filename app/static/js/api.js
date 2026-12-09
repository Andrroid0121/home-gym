window.HG = {
  user: null,
  clients: [],
  actAsUserId: null,
  actAsName: null,
  isOutside: false,
  activeView: "workout",
  exercisesCache: [],
  equipmentCache: null,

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

  fmtSessionDate(isoStr, { includeYear = false } = {}) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoStr || ""));
    if (!m) return String(isoStr || "");
    const y = parseInt(m[1], 10);
    const dt = new Date(y, parseInt(m[2], 10) - 1, parseInt(m[3], 10));
    const showYear = includeYear || y !== new Date().getFullYear();
    return dt.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      ...(showYear ? { year: "numeric" } : {}),
    });
  },

  fmtSessionDateTime(isoStr) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(isoStr || ""));
    if (!m) return String(isoStr || "");
    const dt = new Date(
      parseInt(m[1], 10),
      parseInt(m[2], 10) - 1,
      parseInt(m[3], 10),
      m[4] != null ? parseInt(m[4], 10) : 0,
      m[5] != null ? parseInt(m[5], 10) : 0
    );
    const datePart = dt.toLocaleDateString(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    if (m[4] == null) return datePart;
    const timePart = dt.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
    return `${datePart} · ${timePart}`;
  },

  fmtPlanMeta(exCount, totalSets, estMinutes) {
    const parts = [
      `${exCount} exercise${exCount === 1 ? "" : "s"}`,
      `${totalSets} set${totalSets === 1 ? "" : "s"}`,
    ];
    if (estMinutes > 0) parts.push(`Est. ${estMinutes}m`);
    return parts.join(" · ");
  },

  fmtSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  },

  syncBodyScrollLock() {
    const anyOpen =
      !this.$("appModal").hidden ||
      Boolean(document.querySelector(".dialog-backdrop"));
    document.body.classList.toggle("modal-open", anyOpen);
  },

  openModal(title, html, { onClose = null } = {}) {
    this._modalOnClose = onClose;
    this.$("appModalTitle").textContent = title;
    const body = this.$("appModalBody");
    body.innerHTML = html;
    body.scrollTop = 0;
    this.$("appModal").hidden = false;
    this.syncBodyScrollLock();
  },

  closeModal(runOnClose = true) {
    const cb = this._modalOnClose;
    this._modalOnClose = null;
    if (runOnClose && typeof cb === "function") {
      cb();
      return;
    }
    this.$("appModal").hidden = true;
    this.$("appModalBody").innerHTML = "";
    this.syncBodyScrollLock();
  },

  /** Styled dark-theme confirmation dialog (stacks cleanly over any open modal). */
  confirmDialog(message, { title = "Confirm", confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false } = {}) {
    return new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "modal-backdrop dialog-backdrop";
      backdrop.style.zIndex = "70";
      backdrop.innerHTML = `
        <div class="modal" role="alertdialog" aria-modal="true" style="max-width:420px">
          <div class="modal-head">
            <h2>${this.escapeHtml(title)}</h2>
            <button type="button" class="icon-btn dlg-close" aria-label="Close">✕</button>
          </div>
          <div class="modal-body">
            <p style="margin:0 0 16px">${this.escapeHtml(message)}</p>
            <div style="display:flex;gap:8px;justify-content:flex-end">
              <button type="button" class="btn dlg-cancel">${this.escapeHtml(cancelLabel)}</button>
              <button type="button" class="btn ${danger ? "danger" : "primary"} dlg-ok">${this.escapeHtml(confirmLabel)}</button>
            </div>
          </div>
        </div>
      `;
      const finish = (val) => {
        backdrop.remove();
        this.syncBodyScrollLock();
        resolve(val);
      };
      backdrop.querySelector(".dlg-close").addEventListener("click", () => finish(false));
      backdrop.querySelector(".dlg-cancel").addEventListener("click", () => finish(false));
      backdrop.querySelector(".dlg-ok").addEventListener("click", () => finish(true));
      backdrop.addEventListener("click", (e) => { if (e.target === backdrop) finish(false); });
      document.body.appendChild(backdrop);
      this.syncBodyScrollLock();
      backdrop.querySelector(".dlg-ok").focus();
    });
  },

  /** Styled dark-theme input dialog (stacks cleanly over any open modal). */
  promptDialog(message, { title = "Enter Value", defaultValue = "", placeholder = "", confirmLabel = "Save", cancelLabel = "Cancel", multiline = false, maxLength = 200 } = {}) {
    return new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "modal-backdrop dialog-backdrop";
      backdrop.style.zIndex = "70";
      const fieldHtml = multiline
        ? `<textarea class="dlg-inp" rows="3" maxlength="${maxLength}" placeholder="${this.escapeHtml(placeholder)}">${this.escapeHtml(defaultValue)}</textarea>`
        : `<input class="dlg-inp" maxlength="${maxLength}" placeholder="${this.escapeHtml(placeholder)}" value="${this.escapeHtml(defaultValue)}">`;
      backdrop.innerHTML = `
        <div class="modal" role="dialog" aria-modal="true" style="max-width:440px">
          <div class="modal-head">
            <h2>${this.escapeHtml(title)}</h2>
            <button type="button" class="icon-btn dlg-close" aria-label="Close">✕</button>
          </div>
          <div class="modal-body">
            <form class="dlg-form">
              <label class="field">
                <span>${this.escapeHtml(message)}</span>
                ${fieldHtml}
              </label>
              <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px">
                <button type="button" class="btn dlg-cancel">${this.escapeHtml(cancelLabel)}</button>
                <button type="submit" class="btn primary dlg-ok">${this.escapeHtml(confirmLabel)}</button>
              </div>
            </form>
          </div>
        </div>
      `;
      const inp = backdrop.querySelector(".dlg-inp");
      const finish = (val) => {
        backdrop.remove();
        this.syncBodyScrollLock();
        resolve(val);
      };
      backdrop.querySelector(".dlg-close").addEventListener("click", () => finish(null));
      backdrop.querySelector(".dlg-cancel").addEventListener("click", () => finish(null));
      backdrop.addEventListener("click", (e) => { if (e.target === backdrop) finish(null); });
      backdrop.querySelector(".dlg-form").addEventListener("submit", (e) => {
        e.preventDefault();
        finish(inp.value);
      });
      document.body.appendChild(backdrop);
      this.syncBodyScrollLock();
      inp.focus();
      if (!multiline && inp.select) inp.select();
    });
  },

  async ensureExercises(force = false) {
    if (force || !this.exercisesCache.length) {
      const data = await this.api("api/exercises");
      this.exercisesCache = data.exercises || [];
    }
    return this.exercisesCache;
  },

  async ensureEquipment(force = false) {
    if (!force && this.equipmentCache) return this.equipmentCache;
    try {
      const d = await this.api("api/equipment");
      this.equipmentCache = d.equipment || [];
    } catch (_) {
      this.equipmentCache = [];
    }
    return this.equipmentCache;
  },

  fmtEquipCat(c) {
    const labels = {
      free_weights: "Free Weights",
      barbell: "Barbells",
      plates: "Plates",
      other: "Other",
      stations: "Stations",
      bench: "Benches",
      attachments: "Attachments",
      accessory: "Accessories",
      bodyweight: "Bodyweight",
    };
    const key = String(c || "").trim().toLowerCase();
    return labels[key] || String(c || "").replaceAll("_", " ").replace(/\b\w/g, (m) => m.toUpperCase());
  },

  /**
   * Render Search + Muscle + Equipment filter controls bound to a target <select>.
   */
  wireExercisePicker(filterWrapId, selectId, exercises) {
    const wrap = this.$(filterWrapId);
    const sel = this.$(selectId);
    if (!wrap || !sel) return;

    const muscles = [...new Set(exercises.flatMap((e) => e.primary_muscles || []))].sort();

    wrap.innerHTML = `
      <input type="search" class="ep-q" placeholder="Search exercises...">
      <select class="ep-m">
        <option value="">All muscles</option>
        ${muscles.map((m) => `<option value="${this.escapeHtml(m)}">${this.escapeHtml(m)}</option>`).join("")}
      </select>
    `;

    const qInp = wrap.querySelector(".ep-q");
    const mSel = wrap.querySelector(".ep-m");

    const refresh = () => {
      const q = qInp.value.trim().toLowerCase();
      const m = mSel.value;
      const filtered = exercises.filter((e) => {
        const names = e.equipment_names && e.equipment_names.length ? e.equipment_names : [this.fmtEquipCat(e.equipment_category)];
        if (m && !(e.primary_muscles || []).includes(m) && !(e.secondary_muscles || []).includes(m)) return false;
        if (q && !e.name.toLowerCase().includes(q) && !names.some((n) => n.toLowerCase().includes(q))) return false;
        return true;
      });
      if (!filtered.length) {
        sel.innerHTML = '<option value="">No matching exercises</option>';
        return;
      }
      sel.innerHTML = filtered
        .map((e) => `<option value="${e.id}">${this.escapeHtml(e.name)}</option>`)
        .join("");
    };

    qInp.addEventListener("input", refresh);
    mSel.addEventListener("change", refresh);
    this.enhanceSelect(mSel);
    this.enhanceSelect(sel);
    refresh();
  },

  wireExerciseListPicker(filterWrapId, listId, exercises, { defaultMuscle = "", excludeId = null, onSelect = null } = {}) {
    const wrap = this.$(filterWrapId);
    const listEl = this.$(listId);
    if (!wrap || !listEl) return { getSelectedId: () => null };

    const pool = excludeId != null
      ? exercises.filter((e) => Number(e.id) !== Number(excludeId))
      : exercises;
    const muscles = [...new Set(pool.flatMap((e) => e.primary_muscles || []))].sort();

    wrap.innerHTML = `
      <input type="search" class="ep-q" placeholder="Search exercises...">
      <select class="ep-m">
        <option value="">All muscles</option>
        ${muscles.map((m) => `<option value="${this.escapeHtml(m)}">${this.escapeHtml(m)}</option>`).join("")}
      </select>
    `;

    const qInp = wrap.querySelector(".ep-q");
    const mSel = wrap.querySelector(".ep-m");
    if (defaultMuscle && muscles.includes(defaultMuscle)) {
      mSel.value = defaultMuscle;
    }

    let selectedId = null;

    const refresh = () => {
      const q = qInp.value.trim().toLowerCase();
      const m = mSel.value;
      const filtered = pool.filter((e) => {
        const names = e.equipment_names && e.equipment_names.length ? e.equipment_names : [this.fmtEquipCat(e.equipment_category)];
        if (m && !(e.primary_muscles || []).includes(m) && !(e.secondary_muscles || []).includes(m)) return false;
        if (q && !e.name.toLowerCase().includes(q) && !names.some((n) => n.toLowerCase().includes(q))) return false;
        return true;
      });
      if (!filtered.length) {
        listEl.innerHTML = '<div class="muted small" style="text-align:center;padding:20px 8px">No matching exercises</div>';
        return;
      }
      listEl.innerHTML = filtered
        .map((e) => {
          const isSel = Number(e.id) === selectedId;
          return `<button type="button" class="ex-pick-item${isSel ? " selected" : ""}" data-id="${e.id}">
            <span class="ex-pick-name">${this.escapeHtml(e.name)}</span>
            ${isSel ? '<span class="ex-pick-check" aria-hidden="true">✓</span>' : ""}
          </button>`;
        })
        .join("");
      listEl.querySelectorAll(".ex-pick-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedId = Number(btn.dataset.id);
          const picked = pool.find((x) => Number(x.id) === selectedId) || null;
          refresh();
          if (onSelect) onSelect(picked);
        });
      });
    };

    qInp.addEventListener("input", refresh);
    mSel.addEventListener("change", refresh);
    this.enhanceSelect(mSel);
    refresh();
    return { getSelectedId: () => selectedId };
  },

  enhanceSelect(sel, { maxHeight = 220 } = {}) {
    if (!sel || sel.dataset.hgEnhanced) return sel;
    sel.dataset.hgEnhanced = "1";

    if (!this._hgSelectDocBound) {
      this._hgSelectDocBound = true;
      const closeAll = (except) => {
        document.querySelectorAll(".hg-select.open").forEach((w) => {
          if (w === except) return;
          w.classList.remove("open");
          const m = w.querySelector(".hg-select-menu");
          if (m) m.hidden = true;
        });
      };
      this._closeAllSelects = closeAll;
      document.addEventListener("click", (ev) => {
        const hit = ev.target.closest(".hg-select");
        closeAll(hit || null);
      });
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") closeAll(null);
      });
    }

    const wrap = document.createElement("div");
    wrap.className = "hg-select";
    if (sel.classList.contains("coach-select")) wrap.classList.add("hg-select-coach");
    if (sel.style.width === "auto") wrap.classList.add("hg-select-auto");
    wrap.hidden = sel.hidden;
    sel.parentNode.insertBefore(wrap, sel);
    sel.classList.add("hg-select-native");
    wrap.appendChild(sel);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "hg-select-btn";
    btn.disabled = sel.disabled;
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = `<span class="hg-select-label"></span><span class="hg-select-caret" aria-hidden="true">▾</span>`;

    const menu = document.createElement("div");
    menu.className = "hg-select-menu";
    menu.setAttribute("role", "listbox");
    menu.style.maxHeight = `${maxHeight}px`;
    menu.hidden = true;

    wrap.append(btn, menu);

    const labelEl = btn.querySelector(".hg-select-label");

    const syncLabel = () => {
      const opt = sel.options[sel.selectedIndex];
      labelEl.textContent = opt ? opt.textContent : "";
      menu.querySelectorAll(".hg-select-opt").forEach((el) => {
        el.classList.toggle("active", el.dataset.val === sel.value);
      });
    };

    const obs = new MutationObserver(() => {
      wrap.hidden = sel.hidden;
      btn.disabled = sel.disabled;
      syncLabel();
    });
    obs.observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "disabled"] });

    const rebuildMenu = () => {
      menu.innerHTML = "";
      const addOpt = (o) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "hg-select-opt" + (o.value === sel.value ? " active" : "");
        item.dataset.val = o.value;
        item.textContent = o.textContent;
        item.addEventListener("click", (e) => {
          e.stopPropagation();
          const changed = sel.value !== o.value;
          sel.value = o.value;
          wrap.classList.remove("open");
          menu.hidden = true;
          btn.setAttribute("aria-expanded", "false");
          syncLabel();
          if (changed) sel.dispatchEvent(new Event("change", { bubbles: true }));
        });
        menu.appendChild(item);
      };
      for (const child of sel.children) {
        if (child.tagName === "OPTGROUP") {
          const grp = document.createElement("div");
          grp.className = "hg-select-group";
          grp.textContent = child.label;
          menu.appendChild(grp);
          for (const o of child.children) addOpt(o);
        } else if (child.tagName === "OPTION") {
          addOpt(child);
        }
      }
      syncLabel();
    };

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      this._closeAllSelects(null);
      if (willOpen) {
        rebuildMenu();
        const rect = btn.getBoundingClientRect();
        const spaceBelow = window.innerHeight - rect.bottom;
        const spaceAbove = rect.top;
        menu.classList.toggle("drop-up", spaceBelow < maxHeight + 16 && spaceAbove > spaceBelow);
        menu.hidden = false;
        wrap.classList.add("open");
        btn.setAttribute("aria-expanded", "true");
        const activeEl = menu.querySelector(".hg-select-opt.active");
        if (activeEl) activeEl.scrollIntoView({ block: "nearest" });
      }
    });

    sel.addEventListener("change", syncLabel);
    rebuildMenu();
    return sel;
  },

  renderLineChart(points, valueKey, unitLabel = "lb") {
    if (!points || points.length < 2) {
      return '<p class="muted small">Complete at least 2 sessions in this range to view a trend chart.</p>';
    }
    const vals = points.map((p) => Number(p[valueKey] || 0));
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;
    const midV = minV + span / 2;
    const fmtNum = (n) => (Number.isInteger(n) ? n.toLocaleString() : n.toLocaleString(undefined, { maximumFractionDigits: 1 }));
    const fmtVal = (n) => (unitLabel === "sec" ? this.fmtDuration(n) : `${fmtNum(n)} ${unitLabel}`);
    const fmtShortDate = (iso) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
      if (!m) return String(iso || "");
      const dt = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
      return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    };

    const W = 420;
    const H = 200;
    const maxLblLen = Math.max(
      fmtNum(Math.round(maxV)).length,
      fmtNum(Math.round(minV)).length
    );
    const padL = Math.max(46, maxLblLen * 8.5 + 12);
    const padR = 14;
    const padT = 16;
    const padB = 30;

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

    const poly = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
    const area = `${coords[0].x.toFixed(1)},${H - padB} ${poly} ${coords[coords.length - 1].x.toFixed(1)},${H - padB}`;
    const midY = (padT + (H - padB)) / 2;
    const dots = coords
      .map((c, idx) => {
        const niceDate = this.fmtSessionDate(c.date);
        const valText = fmtVal(c.val);
        const label = `${niceDate}${c.title ? " — " + c.title : ""}: ${valText}`;
        return `<g class="hg-chart-pt" data-idx="${idx}" data-date="${this.escapeHtml(niceDate)}" data-val="${this.escapeHtml(valText)}" data-x="${c.x.toFixed(1)}" tabindex="0" role="button" aria-label="${this.escapeHtml(label)}">
          <title>${this.escapeHtml(label)}</title>
          <circle class="hg-pt-hit" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="14" fill="transparent"/>
          <circle class="hg-pt-dot" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="5" fill="#22c55e" stroke="#111317" stroke-width="1.8"/>
        </g>`;
      })
      .join("");

    const defaultSummary = `Latest: <strong style="color:var(--text)">${this.escapeHtml(fmtVal(lastVal))}</strong> (${points.length} sessions)`;
    const gradId = `hgChartFill_${(this._chartUid = (this._chartUid || 0) + 1)}`;
    this._bindChartClicks();
    return `
      <div class="hg-chart-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
          <span class="muted small hg-chart-readout" data-default="${this.escapeHtml(defaultSummary)}">${defaultSummary}</span>
          <span class="${deltaCls}">${deltaSign}${fmtNum(delta)} ${this.escapeHtml(unitLabel)}</span>
        </div>
        <div class="chart-wrap">
          <svg class="hg-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Progression chart">
            <defs>
              <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#22c55e" stop-opacity="0.28"/>
                <stop offset="100%" stop-color="#22c55e" stop-opacity="0.01"/>
              </linearGradient>
            </defs>
            <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="#242b36" stroke-dasharray="3 3"/>
            <line x1="${padL}" y1="${midY}" x2="${W - padR}" y2="${midY}" stroke="#242b36" stroke-dasharray="3 3"/>
            <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${H - padB}" stroke="#2e3644"/>
            <line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="#2e3644"/>
            <line class="hg-chart-guide" x1="0" y1="${padT}" x2="0" y2="${H - padB}" stroke="#60a5fa" stroke-width="1.2" stroke-dasharray="3 3" visibility="hidden"/>
            <text x="${padL - 7}" y="${padT + 5}" text-anchor="end" fill="#98a4b8" font-size="13.5">${fmtNum(Math.round(maxV))}</text>
            <text x="${padL - 7}" y="${midY + 5}" text-anchor="end" fill="#98a4b8" font-size="13.5">${fmtNum(Math.round(midV))}</text>
            <text x="${padL - 7}" y="${H - padB + 4}" text-anchor="end" fill="#98a4b8" font-size="13.5">${fmtNum(Math.round(minV))}</text>
            <text x="${padL}" y="${H - 7}" text-anchor="start" fill="#98a4b8" font-size="13.5">${this.escapeHtml(fmtShortDate(coords[0].date))}</text>
            <text x="${W - padR}" y="${H - 7}" text-anchor="end" fill="#98a4b8" font-size="13.5">${this.escapeHtml(fmtShortDate(coords[coords.length - 1].date))}</text>
            <polygon fill="url(#${gradId})" points="${area}"/>
            <polyline fill="none" stroke="#22c55e" stroke-width="2.6" stroke-linejoin="round" points="${poly}"/>
            ${dots}
          </svg>
        </div>
      </div>`;
  },

  _bindChartClicks() {
    if (this._chartClickBound) return;
    this._chartClickBound = true;
    const activate = (pt) => {
      const box = pt.closest(".hg-chart-box");
      if (!box) return;
      const readout = box.querySelector(".hg-chart-readout");
      const guide = box.querySelector(".hg-chart-guide");
      const wasActive = pt.classList.contains("active");
      box.querySelectorAll(".hg-chart-pt.active").forEach((el) => el.classList.remove("active"));
      if (wasActive) {
        if (guide) guide.setAttribute("visibility", "hidden");
        if (readout) readout.innerHTML = readout.dataset.default || "";
        return;
      }
      pt.classList.add("active");
      if (guide) {
        guide.setAttribute("x1", pt.dataset.x);
        guide.setAttribute("x2", pt.dataset.x);
        guide.setAttribute("visibility", "visible");
      }
      if (readout) {
        readout.innerHTML = `${this.escapeHtml(pt.dataset.date)}: <strong style="color:var(--text)">${this.escapeHtml(pt.dataset.val)}</strong>`;
      }
    };
    document.addEventListener("click", (ev) => {
      const pt = ev.target.closest(".hg-chart-pt");
      if (pt) activate(pt);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const pt = ev.target.closest(".hg-chart-pt");
      if (!pt) return;
      ev.preventDefault();
      activate(pt);
    });
  },
};
