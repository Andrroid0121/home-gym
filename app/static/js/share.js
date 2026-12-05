(() => {
  const HG = window.HG;

  HG.renderSessionExercisesHtml = function renderSessionExercisesHtml(session) {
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

      let y = PAD + 6;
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

      ctx.font = `700 28px ${FONT}`;
      ctx.fillStyle = "#eef2f7";
      for (const line of titleLines) {
        ctx.fillText(line, PAD, y + 26);
        y += 34;
      }
      y += 14;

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
