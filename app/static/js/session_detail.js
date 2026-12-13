(() => {
  const HG = window.HG;

  async function openSessionDetailModal(sessionId, editMode = false, opts = {}) {
    const s = await HG.api(`api/sessions/${sessionId}`);

    if (!editMode) {
      const exHtml = HG.renderSessionExercisesHtml(s);
      const exCount = (s.exercises || []).length;
      const totalSets = (s.exercises || []).reduce(
        (acc, ex) =>
          acc +
          (ex.sets || []).filter(
            (st) => !st.is_warmup && (ex.laterality === "unilateral" ? st.left_done || st.right_done : st.done)
          ).length,
        0
      );

      const whenLine = [
        HG.escapeHtml(HG.fmtSessionDateTime(s.started_at)),
        HG.fmtDuration(s.duration_sec),
      ].join(" · ");
      const statParts = [
        `${exCount} exercise${exCount === 1 ? "" : "s"}`,
        `${totalSets} set${totalSets === 1 ? "" : "s"}`,
      ];
      if (Number(s.total_volume_lb || 0) > 0) statParts.push(HG.fmtVolume(s.total_volume_lb));

      const hasExercises = Boolean(s.exercises && s.exercises.length);
      const hrHtml = HG.renderHrSummaryHtml ? HG.renderHrSummaryHtml(s, { allowRecalc: Boolean(s.ended_at) }) : "";
      const activeTab = hrHtml && opts.initialTab === "hr" ? "hr" : "exercises";
      const bodyTabsHtml = hrHtml
        ? `<div class="metric-seg" id="sessDetailTabs" style="grid-template-columns:repeat(2, minmax(0, 1fr));margin-bottom:10px" role="tablist" aria-label="Session sections">
            <button type="button" class="metric-seg-btn ${activeTab === "exercises" ? "active" : ""}" data-tab="exercises" role="tab" aria-selected="${activeTab === "exercises"}">Exercises</button>
            <button type="button" class="metric-seg-btn ${activeTab === "hr" ? "active" : ""}" data-tab="hr" role="tab" aria-selected="${activeTab === "hr"}">Heart Rate</button>
          </div>
          <div id="sessTabExercises" ${activeTab === "exercises" ? "" : "hidden"}>${exHtml}</div>
          <div id="sessTabHr" ${activeTab === "hr" ? "" : "hidden"}>${hrHtml}</div>`
        : exHtml;

      HG.openModal(
        s.title,
        `<div style="display:flex;flex-direction:column;gap:10px;margin-bottom:12px">
          <div style="display:grid;grid-template-columns:repeat(${hasExercises ? 4 : 3}, minmax(0, 1fr));gap:6px">
            <button type="button" class="btn blue small-btn" id="histShareBtn" style="padding:7px 6px;white-space:nowrap">Share</button>
            <button type="button" class="btn small-btn" id="editSessBtn" style="padding:7px 6px;white-space:nowrap">Edit</button>
            ${hasExercises ? '<button type="button" class="btn small-btn" id="histSavePlanBtn" title="Save as Plan" style="padding:7px 6px;white-space:nowrap">Save Plan</button>' : ""}
            <button type="button" class="btn danger small-btn" id="delSessBtn" style="padding:7px 6px;white-space:nowrap">Delete</button>
          </div>
          <div class="muted small" style="display:flex;flex-direction:column;gap:2px">
            <div>${whenLine}</div>
            <div>${statParts.join(" · ")}</div>
          </div>
        </div>
        <div class="ok" id="histSavePlanOk" style="margin-bottom:8px"></div>
        ${s.notes ? `<p class="small">${HG.escapeHtml(s.notes)}</p>` : ""}
        ${bodyTabsHtml}`,
        { onClose: opts.onBack || null, fixedHeight: Boolean(hrHtml) }
      );
      const tabBar = HG.$("sessDetailTabs");
      if (tabBar) {
        tabBar.querySelectorAll(".metric-seg-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const tab = btn.dataset.tab;
            tabBar.querySelectorAll(".metric-seg-btn").forEach((b) => {
              const on = b.dataset.tab === tab;
              b.classList.toggle("active", on);
              b.setAttribute("aria-selected", String(on));
            });
            HG.$("sessTabExercises").hidden = tab !== "exercises";
            HG.$("sessTabHr").hidden = tab !== "hr";
          });
        });
      }
      HG.$("histShareBtn").addEventListener("click", (e) => HG.shareSessionImage(s, [], e.currentTarget));
      HG.$("editSessBtn").addEventListener("click", () => openSessionDetailModal(sessionId, true, opts));
      HG.$("delSessBtn").addEventListener("click", async () => {
        if (!(await HG.confirmDialog(`Delete session "${s.title}"?`, { title: "Delete Session", confirmLabel: "Delete", danger: true }))) return;
        await HG.api(`api/sessions/${s.id}`, { method: "DELETE" });
        HG.closeModal(false);
        if (HG.activeView === "history" && HG.renderHistoryView) await HG.renderHistoryView();
        else if (HG.activeView === "stats" && HG.renderStatsView) await HG.renderStatsView();
      });
      const recalcBtn = HG.$("sessHrRecalcBtn");
      if (recalcBtn) {
        recalcBtn.addEventListener("click", async () => {
          const restInp = HG.$("sessHrRestInp");
          const errEl = HG.$("sessHrRecalcErr");
          if (errEl) errEl.textContent = "";
          const raw = restInp ? restInp.value.trim() : "";
          recalcBtn.disabled = true;
          try {
            await HG.api(`api/sessions/${s.id}/recalculate-hr`, {
              method: "POST",
              body: { hr_resting: raw === "" ? null : Number(raw) },
            });
            await openSessionDetailModal(sessionId, false, { ...opts, initialTab: "hr" });
            if (HG.activeView === "history" && HG.renderHistoryView) HG.renderHistoryView();
            else if (HG.activeView === "stats" && HG.renderStatsView) HG.renderStatsView();
          } catch (err) {
            recalcBtn.disabled = false;
            if (errEl) errEl.textContent = err.message;
          }
        });
      }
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
      HG.closeModal(false);
      if (HG.activeView === "history" && HG.renderHistoryView) await HG.renderHistoryView();
      else if (HG.activeView === "stats" && HG.renderStatsView) await HG.renderStatsView();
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
      const hasAvailWeights = Array.isArray(ex.available_weights) && ex.available_weights.length > 0;
      const hasPlateOption = !isTimed && ex.plate_bar_weight_lb != null;
      const canToggleFwPlates = hasPlateOption && hasAvailWeights;
      const isBodyweight = !isTimed && !hasAvailWeights && !hasPlateOption && (ex.load_type === "bodyweight" || ex.equipment_category === "bodyweight");
      const hideWeight = isBodyweight || (isTimed && !hasAvailWeights && ex.equipment_category === "bodyweight");
      const isBarbell = !isTimed && ex.bar_weight_lb != null && Number(ex.bar_weight_lb) > 0;
      const rPh = isTimed ? "Sec" : "Reps";

      const buildPastSetRow = (st) => {
        const useFwPlates = hasPlateOption && (st._usePlates != null ? Boolean(st._usePlates) : Boolean(ex.default_plate_mode));
        let rowBarW = isBarbell ? Number(ex.bar_weight_lb) : (useFwPlates ? Math.max(0, Number(ex.plate_bar_weight_lb) || 0) : 0);
        const hasBasePlateMode = isBarbell || useFwPlates;
        const pickerKind = hasBasePlateMode ? "barbell" : "pin";
        const totalLabel = useFwPlates && ex.load_type === "per_hand" ? "Per hand" : "Total";
        const isPulleyPlates = !isTimed && !hideWeight && !hasBasePlateMode && Boolean(ex.uses_plate_pin);
        const wPh = hasBasePlateMode ? "Plates" : "lbs";
        const toPlatesVal = (totalW) => {
          if (totalW == null) return "";
          return String(Math.round(Math.max(0, Number(totalW) - rowBarW) * 10) / 10);
        };
        const fromRowPlates = (raw) => {
          const p = raw === "" ? 0 : Math.max(0, Number(raw) || 0);
          return Math.round((rowBarW + p) * 10) / 10;
        };
        const modeToggleHtml = canToggleFwPlates
          ? `<div class="mode-toggle" role="group" aria-label="Weight input mode">
              <button type="button" class="mode-toggle-btn ${!useFwPlates ? "active" : ""}" data-mode="fixed">Fixed</button>
              <button type="button" class="mode-toggle-btn ${useFwPlates ? "active" : ""}" data-mode="plates">Plates</button>
            </div>`
          : "";
        const markInactivePicker = (el) => {
          if (!el) return;
          el.classList.add("picker-inactive");
          el.setAttribute("aria-hidden", "true");
          el.querySelectorAll("button, input").forEach((b) => { b.tabIndex = -1; });
        };
        const makeGhostInput = () => document.createElement("input");

        const row = document.createElement("div");
        row.className = "set-row uni-row" + (st.is_warmup ? " warmup-row" : "");
        if (ex.laterality === "unilateral") {
          const initLW = hasBasePlateMode ? toPlatesVal(st.left_weight_lb) : (st.left_weight_lb ?? "");
          const initRW = hasBasePlateMode ? toPlatesVal(st.right_weight_lb) : (st.right_weight_lb ?? "");
          const initLTot = hasBasePlateMode ? fromRowPlates(initLW) : null;
          const initRTot = hasBasePlateMode ? fromRowPlates(initRW) : null;
          const initTag = hasBasePlateMode
            ? (initLTot === initRTot ? `${totalLabel}: ${initLTot} lb` : `L: ${initLTot} · R: ${initRTot} lb`)
            : "";
          const lField = hideWeight
            ? ""
            : hasBasePlateMode
              ? `<div class="bar-plate-wrap">
                  <span class="bar-chip l-chip" title="${rowBarW} lb ${isBarbell ? "barbell" : "handle"}">${rowBarW}+</span>
                  <input type="number" step="0.5" min="0" class="e-lw" placeholder="${wPh}" value="${initLW}">
                </div>`
              : `<input type="number" step="0.5" min="0" class="e-lw" placeholder="${wPh}" value="${initLW}">`;
          const rField = hideWeight
            ? ""
            : hasBasePlateMode
              ? `<div class="bar-plate-wrap">
                  <span class="bar-chip r-chip" title="${rowBarW} lb ${isBarbell ? "barbell" : "handle"}">${rowBarW}+</span>
                  <input type="number" step="0.5" min="0" class="e-rw" placeholder="${wPh}" value="${initRW}">
                </div>`
              : `<input type="number" step="0.5" min="0" class="e-rw" placeholder="${wPh}" value="${initRW}">`;
          row.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong class="small">Set #${st.set_number}</strong>
                <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}">${st.is_warmup ? "Warm-up" : "W"}</button>
                ${hasBasePlateMode ? `<span class="bar-total-tag muted small">${initTag}</span>` : (canToggleFwPlates ? `<span class="bar-total-tag muted small" aria-hidden="true" style="visibility:hidden">${totalLabel}: 0 lb</span>` : "")}
              </div>
              <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
                ${modeToggleHtml}
                <button type="button" class="btn danger small-btn rm-past-set" style="padding:3px 8px">✕</button>
              </div>
            </div>
            <div class="uni-side${hideWeight ? " bw-uni-side" : ""}">
              <span class="pill amber" style="text-align:center">L</span>
              ${lField}
              <input type="number" min="0" class="e-lr" placeholder="${rPh}" value="${st.left_reps ?? ""}">
            </div>
            <div class="uni-side${hideWeight ? " bw-uni-side" : ""}">
              <span class="pill blue" style="text-align:center">R</span>
              ${rField}
              <input type="number" min="0" class="e-rr" placeholder="${rPh}" value="${st.right_reps ?? ""}">
            </div>
          `;
          const lwEl = row.querySelector(".e-lw");
          const rwEl = row.querySelector(".e-rw");
          const saveSet = async () => {
            const lwVal = !lwEl ? null : (hasBasePlateMode ? fromRowPlates(lwEl.value) : (lwEl.value === "" ? null : Number(lwEl.value)));
            const rwVal = !rwEl ? null : (hasBasePlateMode ? fromRowPlates(rwEl.value) : (rwEl.value === "" ? null : Number(rwEl.value)));
            st.left_weight_lb = lwVal;
            st.right_weight_lb = rwVal;
            st.left_reps = row.querySelector(".e-lr").value === "" ? null : parseInt(row.querySelector(".e-lr").value, 10);
            st.right_reps = row.querySelector(".e-rr").value === "" ? null : parseInt(row.querySelector(".e-rr").value, 10);
            const res = await HG.api(`api/sessions/${s.id}/sets/${st.id}`, {
              method: "PATCH",
              body: {
                is_warmup: Boolean(st.is_warmup),
                left_weight_lb: st.left_weight_lb,
                left_reps: st.left_reps,
                left_done: true,
                right_weight_lb: st.right_weight_lb,
                right_reps: st.right_reps,
                right_done: true,
              },
            });
            if (res.session_total_volume_lb != null) HG.$("editSessVol").textContent = HG.fmtVolume(res.session_total_volume_lb);
          };
          row.querySelectorAll(".mode-toggle-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              const wantPlates = btn.dataset.mode === "plates";
              if (wantPlates === useFwPlates) return;
              if (lwEl) st.left_weight_lb = hasBasePlateMode ? fromRowPlates(lwEl.value) : (lwEl.value === "" ? null : Number(lwEl.value));
              if (rwEl) st.right_weight_lb = hasBasePlateMode ? fromRowPlates(rwEl.value) : (rwEl.value === "" ? null : Number(rwEl.value));
              st._usePlates = wantPlates;
              row.replaceWith(buildPastSetRow(st));
            });
          });
          const uniPickerTarget = canToggleFwPlates ? document.createElement("div") : row;
          if (canToggleFwPlates) {
            uniPickerTarget.className = "picker-stack";
            row.appendChild(uniPickerTarget);
          }
          if (!hideWeight && hasBasePlateMode && HG.attachPlatePicker) {
            HG.attachPlatePicker({
              container: uniPickerTarget,
              inputs: [lwEl, rwEl],
              barChipEls: [row.querySelector(".l-chip"), row.querySelector(".r-chip")],
              totalTagEl: row.querySelector(".bar-total-tag"),
              totalLabel,
              pickerKind,
              getBarWeight: () => rowBarW,
              onBarWeightChange: (newW) => {
                rowBarW = newW;
                if (isBarbell) {
                  ex.bar_weight_lb = newW;
                  HG.api(`api/sessions/${s.id}/exercises/${ex.id}`, {
                    method: "PATCH",
                    body: { bar_weight_lb: newW },
                  }).catch(() => {});
                } else {
                  ex.plate_bar_weight_lb = newW;
                }
              },
              onChange: saveSet,
            });
            if (canToggleFwPlates && HG.attachWeightPicker) {
              const ghostWp = HG.attachWeightPicker({
                container: uniPickerTarget,
                inputs: [makeGhostInput()],
                weights: ex.available_weights,
              });
              markInactivePicker(ghostWp?.el);
            }
          } else if (!hideWeight && hasAvailWeights && HG.attachWeightPicker) {
            HG.attachWeightPicker({
              container: uniPickerTarget,
              inputs: [lwEl, rwEl],
              weights: ex.available_weights,
              onChange: saveSet,
            });
            if (canToggleFwPlates && HG.attachPlatePicker) {
              const ghostPp = HG.attachPlatePicker({
                container: uniPickerTarget,
                input: makeGhostInput(),
                pickerKind: "barbell",
                getBarWeight: () => Math.max(0, Number(ex.plate_bar_weight_lb) || 0),
              });
              markInactivePicker(ghostPp?.el);
            }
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
        } else {
          const initW = hasBasePlateMode ? toPlatesVal(st.weight_lb) : (st.weight_lb ?? "");
          const initTot = hasBasePlateMode ? fromRowPlates(initW) : null;
          const wFieldHtml = hideWeight
            ? ""
            : hasBasePlateMode
              ? `<div class="bar-plate-wrap">
                  <span class="bar-chip" title="${rowBarW} lb ${isBarbell ? "barbell" : "handle"}">${rowBarW}+</span>
                  <input type="number" step="0.5" min="0" class="e-w" placeholder="${wPh}" value="${initW}">
                </div>`
              : `<input type="number" step="0.5" min="0" class="e-w" placeholder="${wPh}" value="${initW}">`;
          row.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                <strong class="small">Set #${st.set_number}</strong>
                <button type="button" class="warmup-btn ${st.is_warmup ? "active" : ""}">${st.is_warmup ? "Warm-up" : "W"}</button>
                ${hasBasePlateMode ? `<span class="bar-total-tag muted small">${totalLabel}: ${initTot} lb</span>` : (canToggleFwPlates ? `<span class="bar-total-tag muted small" aria-hidden="true" style="visibility:hidden">${totalLabel}: 0 lb</span>` : "")}
              </div>
              <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
                ${modeToggleHtml}
                <button type="button" class="btn danger small-btn rm-past-set" style="padding:3px 8px">✕</button>
              </div>
            </div>
            <div style="display:grid;grid-template-columns:${hideWeight ? "1fr" : "1fr 1fr"};gap:8px;align-items:center">
              ${wFieldHtml}
              <input type="number" min="0" class="e-r" placeholder="${rPh}" value="${st.reps ?? ""}">
            </div>
          `;
          const ewInp = row.querySelector(".e-w");
          const totTag = row.querySelector(".bar-total-tag");
          const barChipEl = row.querySelector(".bar-chip");
          const saveSet = async () => {
            const wVal = !ewInp
              ? null
              : hasBasePlateMode
                ? fromRowPlates(ewInp.value)
                : (ewInp.value === "" ? null : Number(ewInp.value));
            st.weight_lb = wVal;
            st.reps = row.querySelector(".e-r").value === "" ? null : parseInt(row.querySelector(".e-r").value, 10);
            const res = await HG.api(`api/sessions/${s.id}/sets/${st.id}`, {
              method: "PATCH",
              body: {
                is_warmup: Boolean(st.is_warmup),
                weight_lb: st.weight_lb,
                reps: st.reps,
                done: true,
              },
            });
            if (res.session_total_volume_lb != null) HG.$("editSessVol").textContent = HG.fmtVolume(res.session_total_volume_lb);
          };
          row.querySelectorAll(".mode-toggle-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              const wantPlates = btn.dataset.mode === "plates";
              if (wantPlates === useFwPlates) return;
              if (ewInp) st.weight_lb = hasBasePlateMode ? fromRowPlates(ewInp.value) : (ewInp.value === "" ? null : Number(ewInp.value));
              st._usePlates = wantPlates;
              row.replaceWith(buildPastSetRow(st));
            });
          });
          const biPickerTarget = canToggleFwPlates ? document.createElement("div") : row;
          if (canToggleFwPlates) {
            biPickerTarget.className = "picker-stack";
            row.appendChild(biPickerTarget);
          }
          if (hasBasePlateMode || isPulleyPlates) {
            HG.attachPlatePicker({
              container: biPickerTarget,
              input: ewInp,
              barChipEl,
              totalTagEl: totTag,
              totalLabel,
              pickerKind,
              getBarWeight: () => rowBarW,
              onBarWeightChange: (newW) => {
                rowBarW = newW;
                if (isBarbell) {
                  ex.bar_weight_lb = newW;
                  HG.api(`api/sessions/${s.id}/exercises/${ex.id}`, {
                    method: "PATCH",
                    body: { bar_weight_lb: newW },
                  }).catch(() => {});
                } else {
                  ex.plate_bar_weight_lb = newW;
                }
              },
              onChange: saveSet,
            });
            if (canToggleFwPlates && HG.attachWeightPicker) {
              const ghostWp = HG.attachWeightPicker({
                container: biPickerTarget,
                inputs: [makeGhostInput()],
                weights: ex.available_weights,
              });
              markInactivePicker(ghostWp?.el);
            }
          } else if (!hideWeight && hasAvailWeights && HG.attachWeightPicker) {
            HG.attachWeightPicker({
              container: biPickerTarget,
              inputs: [ewInp],
              weights: ex.available_weights,
              onChange: saveSet,
            });
            if (canToggleFwPlates && HG.attachPlatePicker) {
              const ghostPp = HG.attachPlatePicker({
                container: biPickerTarget,
                input: makeGhostInput(),
                pickerKind: "barbell",
                getBarWeight: () => Math.max(0, Number(ex.plate_bar_weight_lb) || 0),
              });
              markInactivePicker(ghostPp?.el);
            }
          } else if (hasBasePlateMode && totTag) {
            ewInp.addEventListener("input", () => {
              totTag.textContent = `${totalLabel}: ${fromRowPlates(ewInp.value)} lb`;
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
        return row;
      };

      for (const st of ex.sets) {
        list.appendChild(buildPastSetRow(st));
      }
      wrap.appendChild(panel);
    }
  }

  async function openSwapPastExerciseModal(sessionId, ex) {
    const exs = await HG.ensureExercises();
    HG.openModal(
      `Swap: ${ex.exercise_name}`,
      `<form id="swapPastExForm">
        <div class="filter-bar" id="swapPastExFilterBar"></div>
        <div class="ex-pick-list" id="swapPastExList" role="listbox" aria-label="Replacement exercise"></div>
        <div class="err" id="swapPastExErr"></div>
        <div style="display:flex;gap:8px;margin-top:10px">
          <button class="btn" type="button" id="cancelSwapPastExBtn">Cancel</button>
          <button class="btn primary" id="swapPastExSubmit" type="submit" style="flex:1" disabled>Select an exercise</button>
        </div>
      </form>`
    );
    const submitBtn = HG.$("swapPastExSubmit");
    const picker = HG.wireExerciseListPicker("swapPastExFilterBar", "swapPastExList", exs, {
      defaultMuscle: ex.primary_muscles && ex.primary_muscles.length ? ex.primary_muscles[0] : "",
      excludeId: ex.exercise_id,
      onSelect: (picked) => {
        submitBtn.disabled = !picked;
        submitBtn.textContent = picked ? `Swap to ${picked.name}` : "Select an exercise";
      },
    });
    HG.$("cancelSwapPastExBtn").addEventListener("click", () => openSessionDetailModal(sessionId, true));
    HG.$("swapPastExForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      HG.$("swapPastExErr").textContent = "";
      const newExId = picker.getSelectedId();
      if (!newExId) return;
      submitBtn.disabled = true;
      try {
        await HG.api(`api/sessions/${sessionId}/exercises/${ex.id}/swap`, {
          method: "POST",
          body: { exercise_id: newExId },
        });
        await openSessionDetailModal(sessionId, true);
      } catch (err) {
        submitBtn.disabled = false;
        HG.$("swapPastExErr").textContent = err.message;
      }
    });
  }

  HG.openSessionDetailModal = openSessionDetailModal;
})();
