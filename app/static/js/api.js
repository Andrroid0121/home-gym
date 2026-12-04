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
        const barW = ex.bar_weight_lb || 0;
        const effW = (w, done) => (w != null && w > 0 ? w : (done && barW > 0 ? barW : (w ?? 0)));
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
              const lw = effW(st.left_weight_lb, st.left_done);
              const rw = effW(st.right_weight_lb, st.right_done);
              return `<div class="muted small" style="margin-bottom:3px">${wTag}Set ${st.set_number}: L ${lw}lb×${st.left_reps ?? 0} ${st.left_done ? "✓" : ""} | R ${rw}lb×${st.right_reps ?? 0} ${st.right_done ? "✓" : ""}${st.is_warmup ? "" : ` (${this.fmtVolume(st.volume_lb)})`}${noteSuffix}</div>`;
            }
            const w = effW(st.weight_lb, st.done);
            return `<div class="muted small" style="margin-bottom:3px">${wTag}Set ${st.set_number}: ${w}lb × ${st.reps ?? 0} ${st.done ? "✓" : ""}${st.is_warmup ? "" : ` (${this.fmtVolume(st.volume_lb)})`}${noteSuffix}</div>`;
          })
          .join("");
        const exNote = ex.notes ? `<div class="muted small" style="margin-bottom:6px">Note: ${this.escapeHtml(ex.notes)}</div>` : "";
        return `<div class="panel"><h3>${this.escapeHtml(ex.exercise_name)}</h3>${exNote}${setsHtml}</div>`;
      })
      .join("");
  },

  async shareSessionImage(session, prs = [], btn = null) {
    const prevLabel = btn ? btn.textContent : "";
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Generating...";
    }
    try {
      const W = 760;
      const PAD = 32;
      const INNER = W - PAD * 2;
      const SCALE = 2;
      const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

      const measureCanvas = document.createElement("canvas");
      const mctx = measureCanvas.getContext("2d");

      const wrapText = (ctx, text, maxW, font) => {
        ctx.font = font;
        const words = String(text || "").split(/\s+/).filter(Boolean);
        if (!words.length) return [];
        const lines = [];
        let cur = words[0];
        for (let i = 1; i < words.length; i++) {
          const test = cur + " " + words[i];
          if (ctx.measureText(test).width <= maxW) {
            cur = test;
          } else {
            lines.push(cur);
            cur = words[i];
          }
        }
        lines.push(cur);
        return lines;
      };

      const roundRect = (ctx, x, y, w, h, r) => {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
      };

      const totalSets = (session.exercises || []).reduce(
        (acc, ex) =>
          acc +
          (ex.sets || []).filter((st) => (ex.laterality === "unilateral" ? st.left_done || st.right_done : st.done))
            .length,
        0
      );

      const titleLines = wrapText(mctx, session.title || "Workout", INNER, `700 28px ${FONT}`);
      const notesLines = session.notes ? wrapText(mctx, session.notes, INNER - 28, `400 15px ${FONT}`) : [];

      const prRows = (prs || []).map((p) => {
        const val =
          p.type === "longest_hold"
            ? `Longest Hold: ${this.fmtDuration(p.value_sec)}`
            : `${p.type === "max_weight" ? "Max Weight" : "Est. 1RM"}: ${p.value_lb} lb`;
        return { name: p.exercise_name, val };
      });

      const exCards = (session.exercises || []).map((ex) => {
        const isTimed = ex.load_type === "timed";
        const barW = ex.bar_weight_lb || 0;
        const effW = (w, done) => (w != null && w > 0 ? w : (done && barW > 0 ? barW : (w ?? 0)));
        const nameLines = wrapText(mctx, ex.exercise_name, INNER - 32, `700 18px ${FONT}`);
        const exNoteLines = ex.notes ? wrapText(mctx, `Note: ${ex.notes}`, INNER - 32, `400 14px ${FONT}`) : [];
        const setLines = (ex.sets || []).flatMap((st) => {
          const wPrefix = st.is_warmup ? "[Warm-up] " : "";
          const noteSuffix = st.notes ? ` — ${st.notes}` : "";
          let txt = "";
          if (isTimed) {
            if (ex.laterality === "unilateral") {
              const lw = st.left_weight_lb ? `+${st.left_weight_lb}lb · ` : "";
              const rw = st.right_weight_lb ? `+${st.right_weight_lb}lb · ` : "";
              txt = `${wPrefix}Set ${st.set_number}: L ${lw}${this.fmtDuration(st.left_reps ?? 0)} ${st.left_done ? "✓" : ""} | R ${rw}${this.fmtDuration(st.right_reps ?? 0)} ${st.right_done ? "✓" : ""}${noteSuffix}`;
            } else {
              const w = st.weight_lb ? `+${st.weight_lb}lb · ` : "";
              txt = `${wPrefix}Set ${st.set_number}: ${w}${this.fmtDuration(st.reps ?? 0)} ${st.done ? "✓" : ""}${noteSuffix}`;
            }
          } else if (ex.laterality === "unilateral") {
            const volStr = st.is_warmup ? "" : ` (${this.fmtVolume(st.volume_lb)})`;
            const lw = effW(st.left_weight_lb, st.left_done);
            const rw = effW(st.right_weight_lb, st.right_done);
            txt = `${wPrefix}Set ${st.set_number}: L ${lw}lb×${st.left_reps ?? 0} ${st.left_done ? "✓" : ""} | R ${rw}lb×${st.right_reps ?? 0} ${st.right_done ? "✓" : ""}${volStr}${noteSuffix}`;
          } else {
            const volStr = st.is_warmup ? "" : ` (${this.fmtVolume(st.volume_lb)})`;
            const w = effW(st.weight_lb, st.done);
            txt = `${wPrefix}Set ${st.set_number}: ${w}lb × ${st.reps ?? 0} ${st.done ? "✓" : ""}${volStr}${noteSuffix}`;
          }
          return wrapText(mctx, txt, INNER - 32, `400 15px ${FONT}`);
        });
        const cardH =
          16 +
          nameLines.length * 24 +
          (exNoteLines.length ? 4 + exNoteLines.length * 20 : 0) +
          (setLines.length ? 8 + setLines.length * 22 : 0) +
          16;
        return { nameLines, exNoteLines, setLines, cardH };
      });

      // Compute total height
      let totalH = PAD + 26 + 10 + titleLines.length * 34 + 18 + 76 + 18;
      if (notesLines.length) totalH += 24 + notesLines.length * 21 + 14;
      if (prRows.length) totalH += 44 + prRows.length * 28 + 14;
      for (const c of exCards) totalH += c.cardH + 12;
      totalH += 34 + PAD;

      const canvas = document.createElement("canvas");
      canvas.width = W * SCALE;
      canvas.height = Math.ceil(totalH * SCALE);
      const ctx = canvas.getContext("2d");
      ctx.scale(SCALE, SCALE);

      // Background
      ctx.fillStyle = "#111317";
      ctx.fillRect(0, 0, W, totalH);

      // Top green accent bar
      ctx.fillStyle = "#22c55e";
      ctx.fillRect(0, 0, W, 6);

      let y = PAD + 6;

      // Brand & date header
      ctx.font = `700 14px ${FONT}`;
      ctx.fillStyle = "#22c55e";
      ctx.fillText("HOME GYM", PAD, y + 14);
      const dateStr = String(session.started_at || "").replace("T", " ").slice(0, 16);
      ctx.font = `500 14px ${FONT}`;
      ctx.fillStyle = "#98a4b8";
      ctx.textAlign = "right";
      ctx.fillText(dateStr, W - PAD, y + 14);
      ctx.textAlign = "left";
      y += 30;

      // Title
      ctx.font = `700 28px ${FONT}`;
      ctx.fillStyle = "#eef2f7";
      for (const line of titleLines) {
        ctx.fillText(line, PAD, y + 26);
        y += 34;
      }
      y += 14;

      // KPI cards (Duration, Sets, Total Volume)
      const kpis = [
        { label: "DURATION", val: this.fmtDuration(session.duration_sec) },
        { label: "SETS", val: `${totalSets}` },
        { label: "VOLUME", val: this.fmtVolume(session.total_volume_lb) },
      ];
      const gap = 12;
      const kpiW = (INNER - gap * 2) / 3;
      kpis.forEach((k, idx) => {
        const kx = PAD + idx * (kpiW + gap);
        roundRect(ctx, kx, y, kpiW, 74, 10);
        ctx.fillStyle = "#191d24";
        ctx.fill();
        ctx.strokeStyle = "#2e3644";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.font = `700 11px ${FONT}`;
        ctx.fillStyle = "#98a4b8";
        ctx.fillText(k.label, kx + 14, y + 24);
        ctx.font = `700 22px ${FONT}`;
        ctx.fillStyle = "#eef2f7";
        ctx.fillText(k.val, kx + 14, y + 54);
      });
      y += 90;

      // Session notes
      if (notesLines.length) {
        const nh = 24 + notesLines.length * 21;
        roundRect(ctx, PAD, y, INNER, nh, 10);
        ctx.fillStyle = "#191d24";
        ctx.fill();
        ctx.strokeStyle = "#2e3644";
        ctx.stroke();
        ctx.font = `400 15px ${FONT}`;
        ctx.fillStyle = "#cbd5e1";
        let ny = y + 24;
        for (const line of notesLines) {
          ctx.fillText(line, PAD + 14, ny);
          ny += 21;
        }
        y += nh + 14;
      }

      // PRs box
      if (prRows.length) {
        const prH = 42 + prRows.length * 28;
        roundRect(ctx, PAD, y, INNER, prH, 10);
        ctx.fillStyle = "rgba(34, 197, 94, 0.1)";
        ctx.fill();
        ctx.strokeStyle = "#22c55e";
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.font = `700 16px ${FONT}`;
        ctx.fillStyle = "#4ade80";
        ctx.fillText("New Personal Records", PAD + 16, y + 26);

        let py = y + 52;
        for (const pr of prRows) {
          ctx.font = `600 15px ${FONT}`;
          ctx.fillStyle = "#eef2f7";
          ctx.fillText(pr.name, PAD + 16, py);
          ctx.font = `700 14px ${FONT}`;
          ctx.fillStyle = "#4ade80";
          ctx.textAlign = "right";
          ctx.fillText(pr.val, W - PAD - 16, py);
          ctx.textAlign = "left";
          py += 28;
        }
        y += prH + 14;
      }

      // Exercise cards
      for (const c of exCards) {
        roundRect(ctx, PAD, y, INNER, c.cardH, 10);
        ctx.fillStyle = "#191d24";
        ctx.fill();
        ctx.strokeStyle = "#2e3644";
        ctx.lineWidth = 1;
        ctx.stroke();

        let cy = y + 28;
        ctx.font = `700 18px ${FONT}`;
        ctx.fillStyle = "#eef2f7";
        for (const line of c.nameLines) {
          ctx.fillText(line, PAD + 16, cy);
          cy += 24;
        }
        if (c.exNoteLines.length) {
          cy += 2;
          ctx.font = `400 14px ${FONT}`;
          ctx.fillStyle = "#98a4b8";
          for (const line of c.exNoteLines) {
            ctx.fillText(line, PAD + 16, cy);
            cy += 20;
          }
        }
        if (c.setLines.length) {
          cy += 6;
          ctx.font = `400 15px ${FONT}`;
          ctx.fillStyle = "#cbd5e1";
          for (const line of c.setLines) {
            ctx.fillText(line, PAD + 16, cy);
            cy += 22;
          }
        }
        y += c.cardH + 12;
      }

      // Footer
      ctx.font = `500 13px ${FONT}`;
      ctx.fillStyle = "#64748b";
      ctx.textAlign = "center";
      ctx.fillText("Logged with Home Gym", W / 2, totalH - PAD + 6);
      ctx.textAlign = "left";

      // Build PNG File synchronously so navigator.share() preserves mobile user-gesture activation
      const dataUrl = canvas.toDataURL("image/png");
      const b64 = dataUrl.split(",")[1];
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: "image/png" });

      const safeTitle = String(session.title || "workout")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40) || "workout";
      const fileDate = String(session.started_at || "").slice(0, 10) || "summary";
      const fileName = `${safeTitle}-${fileDate}.png`;
      const file = new File([blob], fileName, { type: "image/png" });

      if (typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
        try {
          await navigator.share({ files: [file], title: session.title || "Workout Summary" });
          return;
        } catch (err) {
          if (err && err.name === "AbortError") return;
        }
      }

      // Fallback: download PNG directly
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      if (btn) {
        btn.textContent = "Saved PNG ✓";
        setTimeout(() => { btn.textContent = prevLabel; }, 1800);
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        if (btn.textContent === "Generating...") btn.textContent = prevLabel;
      }
    }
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

  getAvailableBarbells() {
    return (this.equipmentCache || [])
      .filter((e) => e.category === "barbell" && e.available !== false)
      .map((e) => ({
        id: e.id,
        name: e.name,
        weight: Math.max(0, Number(e.config?.bar_weight) || 45),
      }));
  },

  getPlateInventoryList() {
    const mergedPairs = {};
    for (const pe of (this.equipmentCache || []).filter((e) => e.category === "plates")) {
      for (const [w, cnt] of Object.entries(pe.config?.pairs || {})) {
        const n = parseInt(cnt, 10) || 0;
        if (n > 0) mergedPairs[w] = (mergedPairs[w] || 0) + n;
      }
    }
    const pairs = Object.keys(mergedPairs).length
      ? mergedPairs
      : { "45": 4, "25": 2, "10": 4, "5": 2, "2.5": 2 };
    return Object.entries(pairs)
      .map(([w, max]) => ({ w: parseFloat(w), max: Math.max(1, parseInt(max, 10) || 1) }))
      .filter((p) => !Number.isNaN(p.w) && p.w > 0)
      .sort((a, b) => b.w - a.w);
  },

  computePlateBreakdown(targetWeight, barWeight, platePairs, twoSides) {
    const target = Number(targetWeight) || 0;
    const bar = twoSides ? (Number(barWeight) || 0) : 0;
    const loadNeeded = target - bar;
    if (loadNeeded <= 0) {
      return { perSide: [], remainder: 0, bar, loaded: bar };
    }
    let rem = twoSides ? loadNeeded / 2 : loadNeeded;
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
  },

  /**
   * Attach interactive bottom-aligned plate picker (+ multi-barbell selector when 2+ barbells exist)
   * to a set row container. 1 tap = 1 physical plate.
   */
  attachPlatePicker({
    container,
    input,
    barChipEl,
    totalTagEl,
    isBarbell,
    getBarWeight,
    onBarWeightChange,
    onChange,
  }) {
    const baseInv = this.getPlateInventoryList();
    const inv = baseInv.map((p) => ({ w: p.w, max: p.max * 2 }));
    const pairMap = Object.fromEntries(baseInv.map((p) => [String(p.w), p.max]));
    const counts = Object.fromEntries(inv.map((p) => [p.w, 0]));
    const barbells = isBarbell ? this.getAvailableBarbells() : [];
    const hasMultiBar = isBarbell && barbells.length > 1;

    const getCurBar = () => (isBarbell ? Number(getBarWeight() || 0) : 0);
    const fromPlates = (raw) => {
      const p = raw === "" ? 0 : Math.max(0, Number(raw) || 0);
      return Math.round((getCurBar() + p) * 10) / 10;
    };

    const syncTotalLabel = () => {
      const bw = getCurBar();
      if (barChipEl && isBarbell) {
        barChipEl.textContent = `${bw}+`;
        barChipEl.title = `${bw} lb barbell`;
      }
      if (totalTagEl && isBarbell) {
        totalTagEl.textContent = `Total: ${fromPlates(input.value)} lb`;
      }
      const barSpan = picker.querySelector(".bar-icon-val");
      if (barSpan && isBarbell) barSpan.textContent = hasMultiBar ? `${bw} ▾` : `${bw}`;
    };

    const syncCountsFromTotal = (totalW) => {
      const bw = getCurBar();
      for (const p of inv) counts[p.w] = 0;
      const platesOnly = Math.max(0, Math.round((totalW - bw) * 10) / 10);
      if (platesOnly <= 0) return;
      if (isBarbell) {
        const sym = this.computePlateBreakdown(totalW, bw, pairMap, true);
        if (sym.remainder === 0) {
          for (const w of sym.perSide) {
            if (counts[w] !== undefined) counts[w] += 2;
          }
          return;
        }
      }
      const single = this.computePlateBreakdown(platesOnly, 0, pairMap, false);
      for (const w of single.perSide) {
        if (counts[w] !== undefined) counts[w] += 1;
      }
    };

    const picker = document.createElement("div");
    picker.className = "plate-picker";
    const barSvg = `<svg width="26" height="14" viewBox="0 0 26 14" aria-hidden="true" style="display:block"><rect x="1" y="5.5" width="24" height="3" rx="1" fill="currentColor" opacity="0.85"/><rect x="4" y="2" width="2.5" height="10" rx="1" fill="currentColor"/><rect x="19.5" y="2" width="2.5" height="10" rx="1" fill="currentColor"/></svg>`;
    const pinSvg = `<svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true" style="display:block"><circle cx="7" cy="3" r="2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="6" y="5" width="2" height="8" rx="1" fill="currentColor"/><rect x="2" y="13" width="10" height="2" rx="1" fill="currentColor"/></svg>`;
    const plateSizePx = (w) => (w >= 45 ? 36 : w >= 35 ? 34 : w >= 25 ? 32 : w >= 10 ? 30 : 28);
    const initBar = getCurBar();

    picker.innerHTML = `
      <div class="bar-btn-wrap" style="position:relative">
        <button type="button" class="bar-icon-btn" ${!hasMultiBar ? 'tabindex="-1" style="cursor:default"' : ""} title="${isBarbell ? (hasMultiBar ? "Select barbell" : `Barbell (${initBar} lb)`) : "Pulley pin"}">
          ${isBarbell ? `${barSvg}<span class="bar-icon-val">${hasMultiBar ? `${initBar} ▾` : `${initBar}`}</span>` : `${pinSvg}<span>Pin</span>`}
        </button>
        ${hasMultiBar ? `<div class="bar-menu" hidden>
          ${barbells.map((b) => `<button type="button" class="bar-menu-item" data-bw="${b.weight}">${this.escapeHtml(b.name)} <span class="muted">(${b.weight} lb)</span></button>`).join("")}
        </div>` : ""}
      </div>
      <div class="plate-strip">
      ${inv
        .map(
          (p) => `<div class="plate-pick-item" data-w="${p.w}" style="--p-size:${plateSizePx(p.w)}px">
            <button type="button" class="plate-pick-btn" data-w="${p.w}" title="Add one ${p.w} lb plate">
              <span>${p.w}</span>
              <span class="plate-cnt" hidden></span>
            </button>
            <button type="button" class="plate-sub-btn" data-w="${p.w}" title="Remove one ${p.w} lb plate" hidden>−</button>
          </div>`
        )
        .join("")}
      </div>
    `;

    const renderPickerState = () => {
      picker.querySelectorAll(".plate-pick-item").forEach((item) => {
        const w = parseFloat(item.dataset.w);
        const c = counts[w] || 0;
        const btn = item.querySelector(".plate-pick-btn");
        const badge = item.querySelector(".plate-cnt");
        const sub = item.querySelector(".plate-sub-btn");
        btn.classList.toggle("active", c > 0);
        if (c > 0) {
          badge.textContent = `×${c}`;
          badge.hidden = false;
          sub.hidden = false;
        } else {
          badge.hidden = true;
          sub.hidden = true;
        }
      });
    };

    const applyCountsToInput = () => {
      let totalPlates = 0;
      for (const p of inv) totalPlates += p.w * (counts[p.w] || 0);
      totalPlates = Math.round(totalPlates * 10) / 10;
      input.value = totalPlates > 0 ? String(totalPlates) : "";
      syncTotalLabel();
      renderPickerState();
      if (onChange) onChange();
    };

    const barBtn = picker.querySelector(".bar-icon-btn");
    const barMenu = picker.querySelector(".bar-menu");
    if (hasMultiBar && barMenu) {
      barBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        barMenu.hidden = !barMenu.hidden;
      });
      barMenu.querySelectorAll(".bar-menu-item[data-bw]").forEach((opt) => {
        opt.addEventListener("click", () => {
          const newW = parseFloat(opt.dataset.bw);
          barMenu.hidden = true;
          if (!Number.isNaN(newW) && onBarWeightChange) {
            onBarWeightChange(newW);
          }
          syncTotalLabel();
          if (onChange) onChange();
        });
      });
      document.addEventListener("click", (ev) => {
        if (!picker.contains(ev.target)) barMenu.hidden = true;
      });
    }

    picker.querySelectorAll(".plate-pick-btn").forEach((btn) => {
      const w = parseFloat(btn.dataset.w);
      const max = inv.find((p) => p.w === w)?.max || 8;
      btn.addEventListener("click", () => {
        if ((counts[w] || 0) < max) {
          counts[w] = (counts[w] || 0) + 1;
          applyCountsToInput();
        }
      });
    });

    picker.querySelectorAll(".plate-sub-btn").forEach((sub) => {
      const w = parseFloat(sub.dataset.w);
      sub.addEventListener("click", () => {
        if ((counts[w] || 0) > 0) {
          counts[w] -= 1;
          applyCountsToInput();
        }
      });
    });

    input.addEventListener("input", () => {
      syncTotalLabel();
      syncCountsFromTotal(isBarbell ? fromPlates(input.value) : (Number(input.value) || 0));
      renderPickerState();
    });

    syncCountsFromTotal(isBarbell ? fromPlates(input.value) : (Number(input.value) || 0));
    syncTotalLabel();
    renderPickerState();
    container.appendChild(picker);
    return { syncTotalLabel };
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
