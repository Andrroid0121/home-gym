(() => {
  const HG = window.HG;

  // Single delegated listener to close any open barbell selector menu on outside click
  document.addEventListener("click", (ev) => {
    document.querySelectorAll(".bar-menu:not([hidden])").forEach((menu) => {
      const wrap = menu.closest(".bar-btn-wrap");
      if (!wrap || !wrap.contains(ev.target)) menu.hidden = true;
    });
  });

  HG.getAvailableBarbells = function getAvailableBarbells() {
    return (this.equipmentCache || [])
      .filter((e) => e.category === "barbell" && e.available !== false)
      .map((e) => ({
        id: e.id,
        name: e.name,
        weight: Math.max(0, Number(e.config?.bar_weight) || 45),
      }));
  };

  HG.getPlateInventoryList = function getPlateInventoryList() {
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
  };

  HG.computePlateBreakdown = function computePlateBreakdown(targetWeight, barWeight, platePairs, twoSides) {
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
  };

  /**
   * Attach interactive bottom-aligned plate picker (+ multi-bar/handle selector when 2+ exist)
   * to a set row container. 1 tap = 1 physical plate.
   * Supports bilateral (`input`) and unilateral (`inputs: [lw, rw]`) rows, and
   * `pickerKind`: "barbell" | "handle" | "pin".
   */
  HG.attachPlatePicker = function attachPlatePicker({
    container,
    input,
    inputs,
    barChipEl,
    barChipEls,
    totalTagEl,
    totalLabel = "Total",
    isBarbell,
    pickerKind,
    handles,
    getBarWeight,
    initialCounts,
    onCountsChange,
    onBarWeightChange,
    onChange,
  }) {
    const kind = pickerKind || (isBarbell ? "barbell" : "pin");
    const hasBaseWeight = kind === "barbell";
    const inpList = (inputs && inputs.length ? inputs : [input]).filter(Boolean);
    const chipList = (barChipEls && barChipEls.length ? barChipEls : [barChipEl]).filter(Boolean);
    const primaryInp = inpList[0];
    if (!primaryInp) return null;

    const baseInv = this.getPlateInventoryList();
    const inv = baseInv.map((p) => ({ w: p.w, max: p.max * 2 }));
    const pairMap = Object.fromEntries(baseInv.map((p) => [String(p.w), p.max]));
    const counts = Object.fromEntries(inv.map((p) => [p.w, 0]));
    const barList = Array.isArray(handles)
      ? handles
      : hasBaseWeight
        ? this.getAvailableBarbells()
        : [];
    const hasMultiBar = hasBaseWeight && barList.length > 1;

    const getCurBar = () => (hasBaseWeight ? Math.max(0, Number(getBarWeight ? getBarWeight() : 0) || 0) : 0);
    const fromPlates = (raw) => {
      const p = raw === "" ? 0 : Math.max(0, Number(raw) || 0);
      return Math.round((getCurBar() + p) * 10) / 10;
    };

    const syncTotalLabel = () => {
      const bw = getCurBar();
      const chipTitle = kind === "handle" ? `${bw} lb handle` : `${bw} lb barbell`;
      if (hasBaseWeight) {
        chipList.forEach((el) => {
          el.textContent = `${bw}+`;
          el.title = chipTitle;
        });
      }
      if (totalTagEl && hasBaseWeight) {
        if (inpList.length > 1) {
          const lTot = fromPlates(inpList[0].value);
          const rTot = fromPlates(inpList[1].value);
          totalTagEl.textContent = lTot === rTot
            ? `${totalLabel}: ${lTot} lb`
            : `L: ${lTot} · R: ${rTot} lb`;
        } else {
          totalTagEl.textContent = `${totalLabel}: ${fromPlates(primaryInp.value)} lb`;
        }
      }
      const barSpan = picker.querySelector(".bar-icon-val");
      if (barSpan && hasBaseWeight) barSpan.textContent = hasMultiBar ? `${bw} ▾` : `${bw}`;
    };

    const syncCountsFromTotal = (totalW) => {
      const bw = getCurBar();
      for (const p of inv) counts[p.w] = 0;
      const platesOnly = Math.max(0, Math.round((totalW - bw) * 10) / 10);
      if (platesOnly <= 0) return;
      if (hasBaseWeight) {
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
    const handleSvg = `<svg width="26" height="14" viewBox="0 0 26 14" aria-hidden="true" style="display:block"><rect x="7" y="5.5" width="12" height="3" rx="1" fill="currentColor" opacity="0.85"/><rect x="3.5" y="2.5" width="3" height="9" rx="1" fill="currentColor"/><rect x="19.5" y="2.5" width="3" height="9" rx="1" fill="currentColor"/><rect x="1" y="4.5" width="2" height="5" rx="0.8" fill="currentColor" opacity="0.65"/><rect x="23" y="4.5" width="2" height="5" rx="0.8" fill="currentColor" opacity="0.65"/></svg>`;
    const pinSvg = `<svg width="14" height="16" viewBox="0 0 14 16" aria-hidden="true" style="display:block"><circle cx="7" cy="3" r="2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="6" y="5" width="2" height="8" rx="1" fill="currentColor"/><rect x="2" y="13" width="10" height="2" rx="1" fill="currentColor"/></svg>`;
    const plateSizePx = (w) => (w >= 45 ? 36 : w >= 35 ? 34 : w >= 25 ? 32 : w >= 10 ? 30 : 28);
    const initBar = getCurBar();
    const iconSvg = kind === "barbell" ? barSvg : kind === "handle" ? handleSvg : pinSvg;
    const iconTitle = kind === "barbell"
      ? (hasMultiBar ? "Select barbell" : `Barbell (${initBar} lb)`)
      : kind === "handle"
        ? (hasMultiBar ? "Select handle" : `Handle (${initBar} lb)`)
        : "Loading pin";

    picker.innerHTML = `
      <div class="bar-btn-wrap" style="position:relative">
        <button type="button" class="bar-icon-btn" ${!hasMultiBar ? 'tabindex="-1" style="cursor:default"' : ""} title="${iconTitle}">
          ${hasBaseWeight ? `${iconSvg}<span class="bar-icon-val">${hasMultiBar ? `${initBar} ▾` : `${initBar}`}</span>` : `${pinSvg}<span>Pin</span>`}
        </button>
        ${hasMultiBar ? `<div class="bar-menu" hidden>
          ${barList.map((b) => `<button type="button" class="bar-menu-item" data-bw="${b.weight}">${this.escapeHtml(b.name)} <span class="muted">(${b.weight} lb)</span></button>`).join("")}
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
            <button type="button" class="plate-sub-btn" data-w="${p.w}" title="Remove one ${p.w} lb plate" tabindex="-1" style="visibility:hidden">−</button>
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
          sub.style.visibility = "";
          sub.tabIndex = 0;
        } else {
          badge.hidden = true;
          sub.style.visibility = "hidden";
          sub.tabIndex = -1;
        }
      });
    };

    const applyCountsToInput = () => {
      let totalPlates = 0;
      for (const p of inv) totalPlates += p.w * (counts[p.w] || 0);
      totalPlates = Math.round(totalPlates * 10) / 10;
      const valStr = totalPlates > 0 ? String(totalPlates) : "";
      inpList.forEach((inp) => { inp.value = valStr; });
      if (onCountsChange) onCountsChange({ ...counts });
      syncTotalLabel();
      renderPickerState();
      if (onChange) onChange();
    };

    const barBtn = picker.querySelector(".bar-icon-btn");
    const barMenu = picker.querySelector(".bar-menu");
    if (hasMultiBar && barMenu) {
      barBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = barMenu.hidden;
        document.querySelectorAll(".bar-menu:not([hidden])").forEach((m) => { m.hidden = true; });
        barMenu.hidden = !willOpen;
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

    inpList.forEach((inp) => {
      inp.addEventListener("input", () => {
        syncTotalLabel();
        if (inp === primaryInp) {
          syncCountsFromTotal(hasBaseWeight ? fromPlates(inp.value) : (Number(inp.value) || 0));
          if (onCountsChange) onCountsChange({ ...counts });
          renderPickerState();
        }
      });
    });

    const initTotal = hasBaseWeight ? fromPlates(primaryInp.value) : (Number(primaryInp.value) || 0);
    const initPlatesOnly = Math.max(0, Math.round((initTotal - getCurBar()) * 10) / 10);
    let usedSavedCounts = false;
    if (initialCounts && typeof initialCounts === "object") {
      let savedSum = 0;
      for (const p of inv) {
        const c = Math.max(0, Math.min(p.max, parseInt(initialCounts[p.w], 10) || 0));
        savedSum += p.w * c;
      }
      if (Math.abs(Math.round(savedSum * 10) / 10 - initPlatesOnly) < 1e-6) {
        for (const p of inv) {
          counts[p.w] = Math.max(0, Math.min(p.max, parseInt(initialCounts[p.w], 10) || 0));
        }
        usedSavedCounts = true;
      }
    }
    if (!usedSavedCounts) {
      syncCountsFromTotal(initTotal);
    }
    if (onCountsChange) onCountsChange({ ...counts });
    syncTotalLabel();
    renderPickerState();
    container.appendChild(picker);
    return { el: picker, syncTotalLabel };
  };

  /**
   * Attach a single-select weight chip picker for Free Weights / weighted Accessories / Weight Stacks.
   * For unilateral sets, passing [lw, rw] updates both sides in one tap.
   */
  HG.attachWeightPicker = function attachWeightPicker({ container, inputs, weights, onChange }) {
    const cleanWeights = [...new Set((weights || []).map((w) => Number(w)).filter((w) => !Number.isNaN(w) && w > 0))]
      .sort((a, b) => a - b);
    const inpList = (inputs || []).filter(Boolean);
    if (!cleanWeights.length || !inpList.length) return null;

    const picker = document.createElement("div");
    picker.className = "weight-picker";

    const fmtW = (w) => (Number.isInteger(w) ? String(w) : String(parseFloat(w.toFixed(2))));

    const syncActive = () => {
      const vals = inpList.map((inp) => (inp.value === "" ? null : Number(inp.value)));
      const allSame = vals.every((v) => v !== null && !Number.isNaN(v) && v === vals[0]);
      const activeVal = allSame ? vals[0] : null;
      picker.querySelectorAll(".weight-chip").forEach((btn) => {
        btn.classList.toggle("active", activeVal !== null && Number(btn.dataset.w) === activeVal);
      });
    };

    cleanWeights.forEach((w) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "weight-chip";
      btn.dataset.w = String(w);
      btn.textContent = fmtW(w);
      btn.addEventListener("click", () => {
        const s = fmtW(w);
        inpList.forEach((inp) => { inp.value = s; });
        syncActive();
        if (onChange) onChange(w);
      });
      picker.appendChild(btn);
    });

    inpList.forEach((inp) => inp.addEventListener("input", syncActive));
    container.appendChild(picker);
    syncActive();
    return { el: picker, syncActive };
  };
})();
