(() => {
  const HG = window.HG;

  function groupSessionExercises(exercises) {
    const list = exercises || [];
    const byTag = new Map();
    for (const ex of list) {
      const tag = (ex.superset_group || "").trim().toUpperCase();
      if (!tag) continue;
      if (!byTag.has(tag)) byTag.set(tag, []);
      byTag.get(tag).push(ex);
    }
    const seenTags = new Set();
    const groups = [];
    for (const ex of list) {
      const tag = (ex.superset_group || "").trim().toUpperCase();
      if (tag && byTag.get(tag).length >= 2) {
        if (seenTags.has(tag)) continue;
        seenTags.add(tag);
        const items = byTag.get(tag);
        const isCircuit = items.length >= 3;
        const doneWorkCounts = items.map((item) =>
          (item.sets || []).filter(
            (st) => !st.is_warmup && (item.laterality === "unilateral" ? st.left_done || st.right_done : st.done)
          ).length
        );
        const totalWorkCounts = items.map((item) =>
          (item.sets || []).filter((st) => !st.is_warmup).length
        );
        const maxDone = Math.max(0, ...doneWorkCounts);
        const rounds = maxDone > 0 ? maxDone : Math.max(1, ...totalWorkCounts);
        groups.push({
          type: "group",
          tag,
          isCircuit,
          label: `${isCircuit ? "Circuit" : "Superset"} ${tag}`,
          rounds,
          items,
        });
      } else {
        groups.push({ type: "single", ex });
      }
    }
    return groups;
  }

  function buildGroupRounds(items) {
    const sections = [];
    const warmups = [];
    const workLists = items.map((ex) => {
      const work = [];
      for (const st of ex.sets || []) {
        if (st.is_warmup) warmups.push({ ex, st });
        else work.push(st);
      }
      return work;
    });
    if (warmups.length) {
      sections.push({ title: "Warm-up", isWarmup: true, rows: warmups });
    }
    const maxRounds = Math.max(0, ...workLists.map((l) => l.length));
    for (let r = 0; r < maxRounds; r++) {
      const rows = [];
      items.forEach((ex, i) => {
        if (workLists[i][r]) rows.push({ ex, st: workLists[i][r] });
      });
      if (rows.length) {
        sections.push({ title: `Round ${r + 1}`, isWarmup: false, rows });
      }
    }
    return sections;
  }

  function formatSetLine(ex, st, { html = false, label = null, hideWarmupBadge = false } = {}) {
    const fmtReps = (n) => `${n} ${n === 1 ? "rep" : "reps"}`;
    const isTimed = ex.load_type === "timed";
    const isBodyweight = !isTimed && (ex.load_type === "bodyweight" || ex.equipment_category === "bodyweight");
    const barW = ex.bar_weight_lb || 0;
    const effW = (w, done) => (w != null && w > 0 ? w : (done && barW > 0 ? barW : (w ?? 0)));
    const wPrefix = st.is_warmup && !hideWarmupBadge
      ? (html ? '<span class="pill amber" style="margin-right:4px">Warm-up</span>' : "[Warm-up] ")
      : "";
    const noteSuffix = st.notes
      ? (html ? ` — <em>${HG.escapeHtml(st.notes)}</em>` : ` — ${st.notes}`)
      : "";

    let body = "";
    const isSkipped = ex.laterality === "unilateral" ? !(st.left_done || st.right_done) : !st.done;
    const skipSuffix = isSkipped ? " (skipped)" : "";
    if (isTimed) {
      if (ex.laterality === "unilateral") {
        const lw = st.left_weight_lb ? `+${st.left_weight_lb}lb · ` : "";
        const rw = st.right_weight_lb ? `+${st.right_weight_lb}lb · ` : "";
        body = `L ${lw}${HG.fmtDuration(st.left_reps ?? 0)} | R ${rw}${HG.fmtDuration(st.right_reps ?? 0)}${skipSuffix}`;
      } else {
        const w = st.weight_lb ? `+${st.weight_lb}lb · ` : "";
        body = `${w}${HG.fmtDuration(st.reps ?? 0)}${skipSuffix}`;
      }
    } else if (isBodyweight) {
      if (ex.laterality === "unilateral") {
        const lw = Number(st.left_weight_lb || 0);
        const rw = Number(st.right_weight_lb || 0);
        const lr = st.left_reps ?? 0;
        const rr = st.right_reps ?? 0;
        const lPart = lw > 0 ? `+${lw}lb×${lr}` : fmtReps(lr);
        const rPart = rw > 0 ? `+${rw}lb×${rr}` : fmtReps(rr);
        const volPart = (!st.is_warmup && (lw > 0 || rw > 0)) ? ` (${HG.fmtVolume(st.volume_lb)})` : "";
        body = `L ${lPart} | R ${rPart}${volPart}${skipSuffix}`;
      } else {
        const w = Number(st.weight_lb || 0);
        const r = st.reps ?? 0;
        if (w > 0) {
          const volPart = st.is_warmup ? "" : ` (${HG.fmtVolume(st.volume_lb)})`;
          body = `+${w}lb × ${r}${volPart}${skipSuffix}`;
        } else {
          body = `${fmtReps(r)}${skipSuffix}`;
        }
      }
    } else if (ex.laterality === "unilateral") {
      const lw = effW(st.left_weight_lb, st.left_done);
      const rw = effW(st.right_weight_lb, st.right_done);
      const volPart = st.is_warmup ? "" : ` (${HG.fmtVolume(st.volume_lb)})`;
      body = `L ${lw}lb×${st.left_reps ?? 0} | R ${rw}lb×${st.right_reps ?? 0}${volPart}${skipSuffix}`;
    } else {
      const w = effW(st.weight_lb, st.done);
      const volPart = st.is_warmup ? "" : ` (${HG.fmtVolume(st.volume_lb)})`;
      body = `${w}lb × ${st.reps ?? 0}${volPart}${skipSuffix}`;
    }
    const prefix = label != null
      ? (html ? `<span style="color:var(--text);font-weight:600">${HG.escapeHtml(label)}</span>` : label)
      : `Set ${st.set_number}`;
    return `${wPrefix}${prefix}: ${body}${noteSuffix}`;
  }

  HG.renderSessionExercisesHtml = function renderSessionExercisesHtml(session) {
    const renderSetsHtml = (ex) =>
      (ex.sets || [])
        .map((st) => `<div class="muted small" style="margin-bottom:3px">${formatSetLine(ex, st, { html: true })}</div>`)
        .join("");

    return groupSessionExercises(session.exercises)
      .map((entry) => {
        if (entry.type === "group") {
          const exNotesHtml = entry.items
            .filter((ex) => ex.notes)
            .map((ex) => `<div class="muted small" style="margin-bottom:4px">${this.escapeHtml(ex.exercise_name)} note: ${this.escapeHtml(ex.notes)}</div>`)
            .join("");
          const roundsHtml = buildGroupRounds(entry.items)
            .map((sec) => {
              const rowsHtml = sec.rows
                .map(({ ex, st }) => `<div class="muted small" style="margin-bottom:3px">${formatSetLine(ex, st, { html: true, label: ex.exercise_name, hideWarmupBadge: sec.isWarmup })}</div>`)
                .join("");
              return `<div class="superset-recap-ex"><h4>${this.escapeHtml(sec.title)}</h4>${rowsHtml}</div>`;
            })
            .join("");
          return `<div class="panel superset-recap">
            <div class="superset-recap-head">
              <span class="pill blue">${this.escapeHtml(entry.label)}</span>
              <span class="muted small">${entry.rounds} round${entry.rounds === 1 ? "" : "s"}</span>
            </div>
            ${exNotesHtml}
            ${roundsHtml}
          </div>`;
        }
        const ex = entry.ex;
        const exNote = ex.notes ? `<div class="muted small" style="margin-bottom:6px">Note: ${this.escapeHtml(ex.notes)}</div>` : "";
        return `<div class="panel"><h3>${this.escapeHtml(ex.exercise_name)}</h3>${exNote}${renderSetsHtml(ex)}</div>`;
      })
      .join("");
  };

  HG.shareSessionImage = async function shareSessionImage(session, prs = [], btn = null) {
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
          (ex.sets || []).filter(
            (st) => !st.is_warmup && (ex.laterality === "unilateral" ? st.left_done || st.right_done : st.done)
          ).length,
        0
      );

      const titleLines = wrapText(mctx, session.title || "Workout", INNER, `700 28px ${FONT}`);
      const notesLines = session.notes ? wrapText(mctx, session.notes, INNER - 28, `400 15px ${FONT}`) : [];

      const prRows = (prs || []).map((p) => {
        const val =
          p.type === "longest_hold"
            ? `Longest Hold: ${this.fmtDuration(p.value_sec)}`
            : p.type === "max_reps"
              ? `Most Reps: ${p.value_reps}`
              : `${p.type === "max_weight" ? "Max Weight" : "Est. 1RM"}: ${p.value_lb} lb`;
        return { name: p.exercise_name, val };
      });

      const buildExBlock = (ex, maxW) => {
        const nameLines = wrapText(mctx, ex.exercise_name, maxW, `700 18px ${FONT}`);
        const exNoteLines = ex.notes ? wrapText(mctx, `Note: ${ex.notes}`, maxW, `400 14px ${FONT}`) : [];
        const setLines = (ex.sets || []).flatMap((st) =>
          wrapText(mctx, formatSetLine(ex, st, { html: false }), maxW, `400 15px ${FONT}`)
        );
        const blockH =
          nameLines.length * 24 +
          (exNoteLines.length ? 4 + exNoteLines.length * 20 : 0) +
          (setLines.length ? 8 + setLines.length * 22 : 0);
        return { nameLines, exNoteLines, setLines, blockH };
      };

      const exCards = groupSessionExercises(session.exercises).map((entry) => {
        if (entry.type === "group") {
          const maxW = INNER - 36;
          const blocks = buildGroupRounds(entry.items).map((sec) => {
            const nameLines = wrapText(mctx, sec.title, maxW, `700 16px ${FONT}`);
            const setLines = sec.rows.flatMap(({ ex, st }) =>
              wrapText(mctx, formatSetLine(ex, st, { html: false, label: ex.exercise_name, hideWarmupBadge: sec.isWarmup }), maxW, `400 15px ${FONT}`)
            );
            const blockH = nameLines.length * 22 + (setLines.length ? 6 + setLines.length * 22 : 0);
            return { nameLines, exNoteLines: [], setLines, blockH };
          });
          const headerH = 26;
          const dividersH = Math.max(0, blocks.length - 1) * 18;
          const cardH = 16 + headerH + blocks.reduce((acc, b) => acc + b.blockH, 0) + dividersH + 16;
          return {
            isGroup: true,
            header: `${entry.label} · ${entry.rounds} round${entry.rounds === 1 ? "" : "s"}`,
            blocks,
            cardH,
          };
        }
        const b = buildExBlock(entry.ex, INNER - 32);
        return { isGroup: false, blocks: [b], cardH: 16 + b.blockH + 16 };
      });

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

      ctx.fillStyle = "#111317";
      ctx.fillRect(0, 0, W, totalH);
      ctx.fillStyle = "#22c55e";
      ctx.fillRect(0, 0, W, 6);

      const appName = (document.title || "Home Gym").trim();
      let y = PAD + 6;
      ctx.font = `700 14px ${FONT}`;
      ctx.fillStyle = "#22c55e";
      ctx.fillText(appName.toUpperCase(), PAD, y + 14);
      const dateStr = String(session.started_at || "").replace("T", " ").slice(0, 16);
      ctx.font = `500 14px ${FONT}`;
      ctx.fillStyle = "#98a4b8";
      ctx.textAlign = "right";
      ctx.fillText(dateStr, W - PAD, y + 14);
      ctx.textAlign = "left";
      y += 30;

      ctx.font = `700 28px ${FONT}`;
      ctx.fillStyle = "#eef2f7";
      for (const line of titleLines) {
        ctx.fillText(line, PAD, y + 26);
        y += 34;
      }
      y += 14;

      const hasVolume = Number(session.total_volume_lb || 0) > 0;
      const kpis = hasVolume
        ? [
            { label: "DURATION", val: this.fmtDuration(session.duration_sec) },
            { label: "SETS", val: `${totalSets}` },
            { label: "VOLUME", val: this.fmtVolume(session.total_volume_lb) },
          ]
        : [
            { label: "DURATION", val: this.fmtDuration(session.duration_sec) },
            { label: "EXERCISES", val: `${(session.exercises || []).length}` },
            { label: "SETS", val: `${totalSets}` },
          ];
      if (session.avg_hr) {
        kpis.push({ label: "AVG HR", val: `${session.avg_hr} bpm` });
        if (session.est_calories) {
          kpis.push({ label: "CALORIES", val: `${session.est_calories} kcal` });
        }
      }
      const gap = 10;
      const kpiW = (INNER - gap * (kpis.length - 1)) / kpis.length;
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

      for (const c of exCards) {
        roundRect(ctx, PAD, y, INNER, c.cardH, 10);
        ctx.fillStyle = "#191d24";
        ctx.fill();
        ctx.strokeStyle = "#2e3644";
        ctx.lineWidth = 1;
        ctx.stroke();

        const xText = PAD + (c.isGroup ? 20 : 16);
        let cy = y + 28;
        if (c.isGroup) {
          ctx.save();
          roundRect(ctx, PAD, y, INNER, c.cardH, 10);
          ctx.clip();
          ctx.fillStyle = "#60a5fa";
          ctx.fillRect(PAD, y, 4, c.cardH);
          ctx.restore();

          ctx.font = `700 13px ${FONT}`;
          ctx.fillStyle = "#60a5fa";
          ctx.fillText(c.header.toUpperCase(), xText, y + 24);
          cy = y + 28 + 26;
        }

        c.blocks.forEach((b, bIdx) => {
          if (bIdx > 0) {
            ctx.strokeStyle = "#262e3b";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(xText, cy - 16);
            ctx.lineTo(W - PAD - 16, cy - 16);
            ctx.stroke();
            cy += 6;
          }
          ctx.font = `700 18px ${FONT}`;
          ctx.fillStyle = "#eef2f7";
          for (const line of b.nameLines) {
            ctx.fillText(line, xText, cy);
            cy += 24;
          }
          if (b.exNoteLines.length) {
            cy += 2;
            ctx.font = `400 14px ${FONT}`;
            ctx.fillStyle = "#98a4b8";
            for (const line of b.exNoteLines) {
              ctx.fillText(line, xText, cy);
              cy += 20;
            }
          }
          if (b.setLines.length) {
            cy += 6;
            ctx.font = `400 15px ${FONT}`;
            ctx.fillStyle = "#cbd5e1";
            for (const line of b.setLines) {
              ctx.fillText(line, xText, cy);
              cy += 22;
            }
          }
          if (bIdx < c.blocks.length - 1) cy += 12;
        });
        y += c.cardH + 12;
      }

      ctx.font = `500 13px ${FONT}`;
      ctx.fillStyle = "#64748b";
      ctx.textAlign = "center";
      ctx.fillText(`Logged at ${appName}`, W / 2, totalH - PAD + 6);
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
  };
})();
