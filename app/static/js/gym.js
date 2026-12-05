(() => {
  const HG = window.HG;

  let muscleGroups = [];
  let eqCategories = [];
  let availCategories = [];
  let availEquipment = [];
  let allEqItems = [];

  let filterEq = "";
  let searchQ = "";

  let equipSearch = "";

  const sectionCollapsed = { equipment: true, exercises: true };
  const openEqGroups = new Set();
  const openAccItems = new Set();
  const openExGroups = new Set();

  function fmtCat(c) {
    return String(c || "").replaceAll("_", " ").replace(/\b\w/g, (m) => m.toUpperCase());
  }

  function fmtWeight(w) {
    const n = Number(w);
    if (Number.isNaN(n)) return String(w);
    return Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(2)));
  }

  function getEquipmentSizeRows(eq) {
    const cfg = eq.config || {};
    if (eq.category === "plates") {
      return Object.entries(cfg.pairs || {})
        .map(([w, cnt]) => ({ weight: Number(w), qty: parseInt(cnt, 10) || 0 }))
        .filter((r) => !Number.isNaN(r.weight) && r.weight > 0 && r.qty > 0)
        .sort((a, b) => b.weight - a.weight)
        .map((r) => ({
          weight: r.weight,
          label: `${fmtWeight(r.weight)} lb`,
          qty: r.qty,
          qtyLabel: r.qty === 1 ? "1 pair" : `${r.qty} pairs`,
        }));
    }
    if (eq.category === "dumbbells" || eq.category === "kettlebells" || eq.category === "accessory") {
      const weights = [...new Set((cfg.weights || []).map((w) => Number(w)).filter((w) => !Number.isNaN(w) && w > 0))]
        .sort((a, b) => a - b);
      if (!weights.length) return [];
      const qtys = cfg.quantities || {};
      const isPair = eq.category === "dumbbells" && cfg.pair !== false;
      return weights.map((w) => {
        const key = fmtWeight(w);
        const rawQ = qtys[key] ?? qtys[String(w)] ?? 1;
        const qty = Math.max(1, parseInt(rawQ, 10) || 1);
        return {
          weight: w,
          label: `${key} lb`,
          qty,
          qtyLabel: isPair ? (qty === 1 ? "1 pair" : `${qty} pairs`) : `×${qty}`,
        };
      });
    }
    return [];
  }

  async function renderGymView() {
    const root = HG.$("view-gym");
    root.innerHTML = '<div class="muted small">Loading gym...</div>';

    const [eqData, exData] = await Promise.all([
      HG.api("api/equipment"),
      HG.api("api/exercises"),
    ]);
    eqCategories = [...(eqData.categories || [])].sort((a, b) => fmtCat(a).localeCompare(fmtCat(b)));
    muscleGroups = [...(eqData.muscle_groups || [])].sort((a, b) => a.localeCompare(b));
    availCategories = exData.available_categories || [];
    availEquipment = exData.available_equipment || [];
    allEqItems = eqData.equipment || [];

    const filterTypeCats = eqCategories.filter((c) => c !== "plates" && c !== "accessory" && availCategories.includes(c));
    const filterAccessories = availEquipment
      .filter((eq) => eq.category === "accessory")
      .sort((a, b) => a.name.localeCompare(b.name));

    root.innerHTML = `
      <div class="card">
        <div class="card-head" style="margin-bottom:${sectionCollapsed.equipment ? "0" : "12px"}">
          <button type="button" class="section-toggle ${sectionCollapsed.equipment ? "collapsed" : ""}" id="toggleEquipSection" aria-expanded="${!sectionCollapsed.equipment}">
            <span class="caret">▾</span>
            <span>Equipment</span>
            <span class="pill muted-pill" id="eqTotalCount">${allEqItems.length}</span>
          </button>
          ${HG.user.admin ? '<button type="button" class="btn primary gym-add-btn" id="addEquipBtn">+ Add Equipment</button>' : ""}
        </div>
        <div id="gymEquipBody" ${sectionCollapsed.equipment ? "hidden" : ""}>
          <div class="filter-bar">
            <input id="equipSearchInp" type="search" placeholder="Search equipment..." value="${HG.escapeHtml(equipSearch)}">
          </div>
          <div class="list" id="gymEquipList" style="margin-top:0"></div>
        </div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:${sectionCollapsed.exercises ? "0" : "12px"}">
          <button type="button" class="section-toggle ${sectionCollapsed.exercises ? "collapsed" : ""}" id="toggleExSection" aria-expanded="${!sectionCollapsed.exercises}">
            <span class="caret">▾</span>
            <span>Exercises</span>
            <span class="pill muted-pill" id="exTotalCount">${(exData.exercises || []).length}</span>
          </button>
          ${HG.user.admin ? '<button type="button" class="btn primary gym-add-btn" id="addExBtn">+ Add Exercise</button>' : ""}
        </div>
        <div id="gymExBody" ${sectionCollapsed.exercises ? "hidden" : ""}>
          <div class="filter-bar">
            <input id="exSearchInp" type="search" placeholder="Search exercises..." value="${HG.escapeHtml(searchQ)}">
            <select id="exEqSel">
              <option value="">All equipment</option>
              ${filterTypeCats.map((c) => `<option value="${c}" ${filterEq === c ? "selected" : ""}>${fmtCat(c)}</option>`).join("")}
              ${filterAccessories.length ? `<optgroup label="Accessories">${filterAccessories.map((eq) => `<option value="${HG.escapeHtml(eq.name)}" ${filterEq === eq.name ? "selected" : ""}>${HG.escapeHtml(eq.name)}</option>`).join("")}</optgroup>` : ""}
            </select>
          </div>
          <div class="list" id="gymExList" style="margin-top:0"></div>
        </div>
      </div>
    `;

    const bindOuterToggle = (btnId, bodyId, key) => {
      const btn = HG.$(btnId);
      if (!btn) return;
      btn.addEventListener("click", () => {
        sectionCollapsed[key] = !sectionCollapsed[key];
        btn.classList.toggle("collapsed", sectionCollapsed[key]);
        btn.setAttribute("aria-expanded", String(!sectionCollapsed[key]));
        HG.$(bodyId).hidden = sectionCollapsed[key];
        btn.parentElement.style.marginBottom = sectionCollapsed[key] ? "0" : "12px";
      });
    };

    bindOuterToggle("toggleEquipSection", "gymEquipBody", "equipment");
    bindOuterToggle("toggleExSection", "gymExBody", "exercises");

    if (HG.user.admin) {
      HG.$("addEquipBtn").addEventListener("click", () => openEquipmentModal(null, eqCategories, "Add Equipment"));
      HG.$("addExBtn").addEventListener("click", () => openExerciseModal(null));
    }

    HG.$("equipSearchInp").addEventListener("input", (e) => {
      equipSearch = e.target.value;
      renderEquipmentList();
    });

    renderEquipmentList();

    HG.$("exSearchInp").addEventListener("input", (e) => { searchQ = e.target.value; loadExerciseList(); });
    HG.$("exEqSel").addEventListener("change", (e) => { filterEq = e.target.value; loadExerciseList(); });
    HG.enhanceSelect(HG.$("exEqSel"));

    await loadExerciseList();
  }

  function renderEquipmentList() {
    const list = HG.$("gymEquipList");
    list.innerHTML = "";
    const q = (equipSearch || "").trim().toLowerCase();
    const filtered = allEqItems
      .filter((eq) => {
        if (!q) return true;
        if (
          eq.name.toLowerCase().includes(q) ||
          (eq.summary || "").toLowerCase().includes(q) ||
          fmtCat(eq.category).toLowerCase().includes(q)
        ) {
          return true;
        }
        return getEquipmentSizeRows(eq).some(
          (sr) => sr.label.toLowerCase().includes(q) || sr.qtyLabel.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const cntEl = HG.$("eqTotalCount");
    if (cntEl) cntEl.textContent = String(filtered.length);

    if (!filtered.length) {
      list.innerHTML = '<div class="muted small">No equipment found.</div>';
      return;
    }

    const grouped = new Map();
    for (const c of eqCategories) grouped.set(c, []);
    for (const eq of filtered) {
      const cat = eq.category || "accessory";
      if (!grouped.has(cat)) grouped.set(cat, []);
      grouped.get(cat).push(eq);
    }

    const activeFilter = Boolean(q);
    const nonEmptyGroups = [...grouped.entries()].filter(([, arr]) => arr.length > 0);

    for (const [cat, items] of nonEmptyGroups) {
      const isOpen = activeFilter || openEqGroups.has(cat);
      const wrap = document.createElement("div");
      wrap.className = "ex-group";

      const groupCount = items.reduce((sum, eq) => {
        if (cat === "accessory") return sum + 1;
        const srs = getEquipmentSizeRows(eq);
        return sum + (srs.length || 1);
      }, 0);

      const head = document.createElement("button");
      head.type = "button";
      head.className = "ex-group-head" + (isOpen ? "" : " collapsed");
      head.setAttribute("aria-expanded", String(isOpen));
      head.innerHTML = `
        <span style="display:inline-flex;align-items:center;gap:8px">
          <span class="caret">▾</span>
          <span>${HG.escapeHtml(fmtCat(cat))}</span>
        </span>
        <span class="pill muted-pill">${groupCount}</span>
      `;

      const body = document.createElement("div");
      body.className = "ex-group-rows";
      body.hidden = !isOpen;

      head.addEventListener("click", () => {
        const nowOpen = body.hidden;
        body.hidden = !nowOpen;
        head.classList.toggle("collapsed", !nowOpen);
        head.setAttribute("aria-expanded", String(nowOpen));
        if (nowOpen) openEqGroups.add(cat);
        else openEqGroups.delete(cat);
      });

      for (const eq of items) {
        const sizeRows = getEquipmentSizeRows(eq);
        const isCollapsibleAcc = cat === "accessory" && sizeRows.length > 0;
        const nameOrCatMatch =
          !q || eq.name.toLowerCase().includes(q) || fmtCat(eq.category).toLowerCase().includes(q);
        const accOpen = isCollapsibleAcc && ((!nameOrCatMatch && activeFilter) || openAccItems.has(eq.id));

        const row = document.createElement("div");
        row.className = "ex-row";
        if (isCollapsibleAcc) {
          row.innerHTML = `
            <div class="ex-row-info">
              <button type="button" class="eq-acc-toggle${accOpen ? "" : " collapsed"}" aria-expanded="${accOpen}">
                <span class="caret">▾</span>
                <span>${HG.escapeHtml(eq.name)}</span>
                <span class="pill muted-pill">${sizeRows.length}</span>
              </button>
            </div>
          `;
        } else {
          row.innerHTML = `
            <div class="ex-row-info">
              <div class="ex-row-title">
                <span>${HG.escapeHtml(eq.name)}</span>
              </div>
              ${!sizeRows.length && eq.summary ? `<span class="muted small">${HG.escapeHtml(eq.summary)}</span>` : ""}
            </div>
          `;
        }
        if (HG.user.admin) {
          const acts = document.createElement("div");
          acts.className = "actions";
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "btn small-btn";
          editBtn.textContent = "Edit";
          editBtn.addEventListener("click", () => openEquipmentModal(eq, eqCategories));

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn danger small-btn";
          delBtn.textContent = "Remove";
          delBtn.addEventListener("click", async () => {
            if (!(await HG.confirmDialog(`Remove "${eq.name}" from your gym?`, { title: "Remove Equipment", confirmLabel: "Remove", danger: true }))) return;
            await HG.api(`api/admin/equipment/${eq.id}`, { method: "DELETE" });
            await Promise.all([HG.ensureEquipment(true), HG.ensureExercises(true)]);
            await renderGymView();
          });
          acts.append(editBtn, delBtn);
          row.appendChild(acts);
        }
        body.appendChild(row);

        if (sizeRows.length) {
          const visibleSizes = nameOrCatMatch
            ? sizeRows
            : sizeRows.filter((sr) => sr.label.toLowerCase().includes(q) || sr.qtyLabel.toLowerCase().includes(q));
          const sizesContainer = isCollapsibleAcc ? document.createElement("div") : body;
          if (isCollapsibleAcc) {
            sizesContainer.hidden = !accOpen;
            const toggleBtn = row.querySelector(".eq-acc-toggle");
            toggleBtn.addEventListener("click", () => {
              const nowOpen = sizesContainer.hidden;
              sizesContainer.hidden = !nowOpen;
              toggleBtn.classList.toggle("collapsed", !nowOpen);
              toggleBtn.setAttribute("aria-expanded", String(nowOpen));
              if (nowOpen) openAccItems.add(eq.id);
              else openAccItems.delete(eq.id);
            });
          }
          for (const sr of visibleSizes) {
            const srow = document.createElement("div");
            srow.className = "eq-size-row";
            srow.innerHTML = `
              <span>${HG.escapeHtml(sr.label)}</span>
              <span class="pill muted-pill">${HG.escapeHtml(sr.qtyLabel)}</span>
            `;
            sizesContainer.appendChild(srow);
          }
          if (isCollapsibleAcc) body.appendChild(sizesContainer);
        }
      }

      wrap.append(head, body);
      list.appendChild(wrap);
    }
  }

  async function loadExerciseList() {
    const params = new URLSearchParams();
    if (filterEq) params.set("equipment", filterEq);
    if (searchQ.trim()) params.set("q", searchQ.trim());

    const data = await HG.api(`api/exercises?${params.toString()}`);
    availCategories = data.available_categories || availCategories;
    availEquipment = data.available_equipment || availEquipment;
    const list = HG.$("gymExList");
    list.innerHTML = "";
    const exs = data.exercises || [];
    const cntEl = HG.$("exTotalCount");
    if (cntEl) cntEl.textContent = String(exs.length);
    if (!exs.length) {
      list.innerHTML = '<div class="muted small">No exercises match those filters.</div>';
      return;
    }

    const grouped = new Map();
    for (const m of muscleGroups) grouped.set(m, []);
    grouped.set("Other", []);
    for (const ex of exs) {
      const key = ex.primary_muscles[0] || "Other";
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(ex);
    }

    const activeFilter = Boolean(searchQ.trim() || filterEq);
    const nonEmptyGroups = [...grouped.entries()].filter(([, arr]) => arr.length > 0);

    for (const [groupName, items] of nonEmptyGroups) {
      const isOpen = activeFilter || openExGroups.has(groupName);
      const wrap = document.createElement("div");
      wrap.className = "ex-group";

      const head = document.createElement("button");
      head.type = "button";
      head.className = "ex-group-head" + (isOpen ? "" : " collapsed");
      head.setAttribute("aria-expanded", String(isOpen));
      head.innerHTML = `
        <span style="display:inline-flex;align-items:center;gap:8px">
          <span class="caret">▾</span>
          <span>${HG.escapeHtml(groupName)}</span>
        </span>
        <span class="pill muted-pill">${items.length}</span>
      `;

      const body = document.createElement("div");
      body.className = "ex-group-rows";
      body.hidden = !isOpen;

      head.addEventListener("click", () => {
        const nowOpen = body.hidden;
        body.hidden = !nowOpen;
        head.classList.toggle("collapsed", !nowOpen);
        head.setAttribute("aria-expanded", String(nowOpen));
        if (nowOpen) openExGroups.add(groupName);
        else openExGroups.delete(groupName);
      });

      for (const ex of items) {
        const row = document.createElement("div");
        row.className = "ex-row";
        const eqNames = ex.equipment_names && ex.equipment_names.length ? ex.equipment_names : [fmtCat(ex.equipment_category)];
        const allMuscles = [...(ex.primary_muscles || []), ...(ex.secondary_muscles || [])];

        row.innerHTML = `
          <div class="ex-row-info">
            <div class="ex-row-head">
              <div class="ex-row-title">
                <span>${HG.escapeHtml(ex.name)}</span>${ex.laterality === "unilateral" ? '<span class="pill amber">L / R</span>' : ""}${ex.url ? `<a class="pill blue" href="${HG.escapeHtml(ex.url)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none">Link ↗</a>` : ""}
              </div>
            </div>
            <div class="ex-row-meta">
              <span class="ex-meta-label">Gear</span>
              <span>${HG.escapeHtml(eqNames.join(", "))}</span>
              ${allMuscles.length ? `<span class="ex-meta-label">Muscles</span><span>${HG.escapeHtml(allMuscles.join(", "))}</span>` : ""}
            </div>
          </div>
        `;
        if (HG.user.admin) {
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "btn small-btn";
          editBtn.textContent = "Edit";
          editBtn.addEventListener("click", () => openExerciseModal(ex));
          row.querySelector(".ex-row-head").appendChild(editBtn);
        }
        body.appendChild(row);
      }

      wrap.append(head, body);
      list.appendChild(wrap);
    }
  }

  function openEquipmentModal(existing, allowedCats, modalTitle) {
    const cfg = existing?.config || {};
    const cats = [...(allowedCats && allowedCats.length ? allowedCats : eqCategories)].sort((a, b) =>
      fmtCat(a).localeCompare(fmtCat(b))
    );
    const cat = existing?.category || cats[0] || "dumbbells";

    // Mutable row states for interactive '+' builders
    const toWeightRows = (arr, qtys) =>
      arr.map((w) => {
        const n = Number(w);
        const k = fmtWeight(n);
        const q = Math.max(1, parseInt(qtys?.[k] ?? qtys?.[String(n)] ?? 1, 10) || 1);
        return { weight: n, qty: q };
      });
    let weightRows =
      cat !== "accessory" && (cfg.weights || []).length
        ? toWeightRows(cfg.weights, cfg.quantities)
        : [{ weight: 10, qty: 1 }];
    let accWeightRows =
      cat === "accessory" && (cfg.weights || []).length ? toWeightRows(cfg.weights, cfg.quantities) : [];
    let plateRows = Object.entries(cfg.pairs || {}).length
      ? Object.entries(cfg.pairs)
          .sort((a, b) => Number(b[0]) - Number(a[0]))
          .map(([w, cnt]) => ({ weight: Number(w), pairs: Number(cnt) }))
      : [{ weight: 45, pairs: 1 }];

    HG.openModal(
      existing ? `Edit: ${existing.name}` : (modalTitle || "Add Equipment"),
      `<form id="eqForm">
        <label class="field"><span>Name</span><input id="eqName" required value="${HG.escapeHtml(existing?.name || "")}" placeholder="e.g. Hex Dumbbells, Functional Trainer"></label>
        <label class="field"><span>Type</span>
          <select id="eqCat">
            ${cats.map((c) => `<option value="${c}" ${cat === c ? "selected" : ""}>${fmtCat(c)}</option>`).join("")}
          </select>
        </label>
        <div id="eqCfgFields"></div>
        <div class="err" id="eqErr"></div>
        <button class="btn primary full" type="submit">${existing ? "Save Changes" : "Save"}</button>
      </form>`
    );

    const renderWeightRows = (rowsArr, qtyPlaceholder = "Qty") => {
      const wrap = HG.$("weightRowsWrap");
      if (!wrap) return;
      wrap.innerHTML = "";
      rowsArr.forEach((item, idx) => {
        const row = document.createElement("div");
        row.style.display = "grid";
        row.style.gridTemplateColumns = "1fr 1fr auto";
        row.style.gap = "6px";
        row.style.marginBottom = "6px";
        row.style.alignItems = "center";
        row.innerHTML = `
          <input type="number" step="0.5" min="0.5" class="w-row-inp" placeholder="Weight (lb)" value="${item.weight ?? ""}">
          <input type="number" min="1" class="w-qty-inp" placeholder="${qtyPlaceholder}" value="${item.qty ?? 1}">
          <button type="button" class="btn danger small-btn rm-row-btn" title="Remove">✕</button>
        `;
        row.querySelector(".w-row-inp").addEventListener("input", (e) => {
          rowsArr[idx].weight = e.target.value === "" ? "" : parseFloat(e.target.value);
        });
        row.querySelector(".w-qty-inp").addEventListener("input", (e) => {
          rowsArr[idx].qty = e.target.value === "" ? "" : parseInt(e.target.value, 10);
        });
        row.querySelector(".rm-row-btn").addEventListener("click", () => {
          rowsArr.splice(idx, 1);
          renderWeightRows(rowsArr, qtyPlaceholder);
        });
        wrap.appendChild(row);
      });
    };

    const renderPlateRows = () => {
      const wrap = HG.$("plateRowsWrap");
      if (!wrap) return;
      wrap.innerHTML = "";
      plateRows.forEach((p, idx) => {
        const row = document.createElement("div");
        row.style.display = "grid";
        row.style.gridTemplateColumns = "1fr 1fr auto";
        row.style.gap = "6px";
        row.style.marginBottom = "6px";
        row.style.alignItems = "center";
        row.innerHTML = `
          <input type="number" step="0.5" min="0.5" class="p-w-inp" placeholder="Plate (lb)" value="${p.weight ?? ""}">
          <input type="number" min="1" class="p-c-inp" placeholder="Pairs" value="${p.pairs ?? ""}">
          <button type="button" class="btn danger small-btn rm-row-btn" title="Remove">✕</button>
        `;
        row.querySelector(".p-w-inp").addEventListener("input", (e) => {
          plateRows[idx].weight = e.target.value === "" ? "" : parseFloat(e.target.value);
        });
        row.querySelector(".p-c-inp").addEventListener("input", (e) => {
          plateRows[idx].pairs = e.target.value === "" ? "" : parseInt(e.target.value, 10);
        });
        row.querySelector(".rm-row-btn").addEventListener("click", () => {
          plateRows.splice(idx, 1);
          renderPlateRows();
        });
        wrap.appendChild(row);
      });
    };

    const renderCfg = () => {
      const c = HG.$("eqCat").value;
      const box = HG.$("eqCfgFields");
      if (c === "dumbbells" || c === "kettlebells" || c === "accessory") {
        const isAcc = c === "accessory";
        const qtyCol = c === "dumbbells" ? "Pairs" : "Qty";
        const rowsArr = isAcc ? accWeightRows : weightRows;
        box.innerHTML = `
          <div class="panel" style="padding:12px;margin-bottom:12px">
            <div class="panel-head">
              <h3>${isAcc ? "Weights (lb, optional)" : "Available Weights (lb)"}</h3>
              <button type="button" class="btn primary small-btn" id="addWeightRowBtn">+ Add Weight</button>
            </div>
            <div class="muted small" style="display:grid;grid-template-columns:1fr 1fr 34px;gap:6px;margin-bottom:4px">
              <span>Weight (lb)</span><span>${qtyCol}</span><span></span>
            </div>
            <div id="weightRowsWrap"></div>
          </div>`;
        HG.$("addWeightRowBtn").addEventListener("click", () => {
          const last = rowsArr.length ? Number(rowsArr[rowsArr.length - 1].weight) : 0;
          rowsArr.push({ weight: !Number.isNaN(last) && last > 0 ? last + 5 : 10, qty: 1 });
          renderWeightRows(rowsArr, qtyCol);
        });
        renderWeightRows(rowsArr, qtyCol);
      } else if (c === "barbell") {
        box.innerHTML = `<label class="field"><span>Bar weight (lbs)</span>
          <input id="cfgBarWeight" type="number" step="0.5" value="${cfg.bar_weight ?? 45}"></label>`;
      } else if (c === "plates") {
        box.innerHTML = `
          <div class="panel" style="padding:12px;margin-bottom:12px">
            <div class="panel-head">
              <h3>Plate Pairs</h3>
              <button type="button" class="btn primary small-btn" id="addPlateRowBtn">+ Add Plate</button>
            </div>
            <div class="muted small" style="display:grid;grid-template-columns:1fr 1fr 34px;gap:6px;margin-bottom:4px">
              <span>Weight (lb)</span><span>Pairs</span><span></span>
            </div>
            <div id="plateRowsWrap"></div>
          </div>`;
        HG.$("addPlateRowBtn").addEventListener("click", () => {
          plateRows.push({ weight: "", pairs: 1 });
          renderPlateRows();
        });
        renderPlateRows();
      } else if (c === "pulley") {
        const isPlateLoaded = cfg.plate_loaded !== undefined ? Boolean(cfg.plate_loaded) : (cfg.min === undefined);
        box.innerHTML = `
          <label class="field"><span>Weight Source</span>
            <select id="cfgWeightSrc">
              <option value="plates" ${isPlateLoaded ? "selected" : ""}>Plate-Loaded (uses free weights)</option>
              <option value="stack" ${!isPlateLoaded ? "selected" : ""}>Weight Stack</option>
            </select>
          </label>
          <div class="grid-3" id="cfgStackFields" ${isPlateLoaded ? "hidden" : ""}>
            <label class="field"><span>Min (lb)</span><input id="cfgMin" type="number" value="${cfg.min ?? 10}"></label>
            <label class="field"><span>Max (lb)</span><input id="cfgMax" type="number" value="${cfg.max ?? 200}"></label>
            <label class="field"><span>Increment</span><input id="cfgInc" type="number" value="${cfg.increment ?? 10}"></label>
          </div>
          <label class="field"><span>Pulley Ratio (optional)</span><input id="cfgRatio" value="${HG.escapeHtml(cfg.ratio || "")}" placeholder="e.g. 1:1 or 2:1"></label>`;
        HG.$("cfgWeightSrc").addEventListener("change", (e) => {
          HG.$("cfgStackFields").hidden = e.target.value === "plates";
        });
        HG.enhanceSelect(HG.$("cfgWeightSrc"));
      } else {
        box.innerHTML = "";
      }
    };

    HG.$("eqCat").addEventListener("change", renderCfg);
    HG.enhanceSelect(HG.$("eqCat"));
    renderCfg();

    HG.$("eqForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      HG.$("eqErr").textContent = "";
      const c = HG.$("eqCat").value;
      const newCfg = {};
      if (c === "dumbbells" || c === "kettlebells" || c === "accessory") {
        const srcRows = c === "accessory" ? accWeightRows : weightRows;
        const qtyMap = {};
        srcRows.forEach((item) => {
          const w = parseFloat(item.weight);
          const q = parseInt(item.qty, 10);
          if (!Number.isNaN(w) && w > 0) {
            const key = fmtWeight(w);
            qtyMap[key] = (qtyMap[key] || 0) + (!Number.isNaN(q) && q > 0 ? q : 1);
          }
        });
        const ws = Object.keys(qtyMap)
          .map((k) => parseFloat(k))
          .sort((a, b) => a - b);
        if (c !== "accessory" || ws.length) {
          newCfg.weights = ws;
          if (Object.values(qtyMap).some((q) => q > 1)) {
            newCfg.quantities = qtyMap;
          }
        }
        if (c === "dumbbells") newCfg.pair = true;
      } else if (c === "barbell") {
        newCfg.bar_weight = parseFloat(HG.$("cfgBarWeight")?.value || "45") || 45;
      } else if (c === "plates") {
        const pairs = {};
        plateRows.forEach((p) => {
          const w = parseFloat(p.weight);
          const cnt = parseInt(p.pairs, 10);
          if (!Number.isNaN(w) && w > 0 && !Number.isNaN(cnt) && cnt > 0) {
            const key = Number.isInteger(w) ? String(w) : String(w);
            pairs[key] = (pairs[key] || 0) + cnt;
          }
        });
        newCfg.pairs = pairs;
      } else if (c === "pulley") {
        const src = HG.$("cfgWeightSrc")?.value || "plates";
        if (src === "plates") {
          newCfg.plate_loaded = true;
        } else {
          newCfg.plate_loaded = false;
          newCfg.min = parseFloat(HG.$("cfgMin")?.value || "10") || 10;
          newCfg.max = parseFloat(HG.$("cfgMax")?.value || "200") || 200;
          newCfg.increment = parseFloat(HG.$("cfgInc")?.value || "10") || 10;
        }
        const ratio = (HG.$("cfgRatio")?.value || "").trim();
        if (ratio) newCfg.ratio = ratio;
      }

      const payload = {
        name: HG.$("eqName").value.trim(),
        category: c,
        config: newCfg,
        available: true,
      };
      try {
        if (existing) {
          await HG.api(`api/admin/equipment/${existing.id}`, { method: "PUT", body: payload });
        } else {
          await HG.api("api/admin/equipment", { method: "POST", body: payload });
        }
        await Promise.all([HG.ensureEquipment(true), HG.ensureExercises(true)]);
        HG.closeModal();
        await renderGymView();
      } catch (err) {
        HG.$("eqErr").textContent = err.message;
      }
    });
  }

  function openExerciseModal(existing) {
    const primSet = new Set(existing?.primary_muscles || []);
    const secSet = new Set(existing?.secondary_muscles || []);

    const selectableCats = eqCategories.filter((c) => c !== "plates" && c !== "accessory" && availCategories.includes(c));
    const availAccessories = availEquipment.filter((eq) => eq.category === "accessory");

    const selectedCats = new Set();
    const selectedAccIds = new Set();
    if (existing) {
      const reqCats = existing.required_equipment || [existing.equipment_category];
      for (const c of reqCats) {
        if (c && c !== "plates" && c !== "accessory") selectedCats.add(c);
      }
      for (const id of existing.required_equipment_ids || []) {
        const nid = Number(id);
        if (availAccessories.some((a) => a.id === nid)) selectedAccIds.add(nid);
      }
    }

    const eqTypeChipsHtml = selectableCats
      .map(
        (c) =>
          `<label class="chip-check"><input type="checkbox" class="req-eq-cat" value="${c}" ${selectedCats.has(c) ? "checked" : ""}><span>${fmtCat(c)}</span></label>`
      )
      .join("");

    const accChipsHtml = availAccessories
      .map(
        (eq) =>
          `<label class="chip-check"><input type="checkbox" class="req-acc-id" value="${eq.id}" ${selectedAccIds.has(eq.id) ? "checked" : ""}><span>${HG.escapeHtml(eq.name)}</span></label>`
      )
      .join("");

    HG.openModal(
      existing ? `Edit Exercise: ${existing.name}` : "Add Exercise",
      `<form id="exForm">
        <label class="field"><span>Exercise Name</span><input id="exName" required value="${HG.escapeHtml(existing?.name || "")}" placeholder="e.g. Cable Woodchop"></label>
        <div class="field"><span>Equipment Type</span>
          <div class="muscle-checks">${eqTypeChipsHtml}</div>
        </div>
        ${availAccessories.length ? `<div class="field"><span>Accessories (optional)</span>
          <div class="muscle-checks">${accChipsHtml}</div>
        </div>` : ""}
        <div class="grid-2">
          <label class="field"><span>Laterality</span>
            <select id="exLat">
              <option value="bilateral" ${(existing?.laterality || "bilateral") === "bilateral" ? "selected" : ""}>Bilateral (Simultaneous)</option>
              <option value="unilateral" ${existing?.laterality === "unilateral" ? "selected" : ""}>Unilateral (Left &amp; Right)</option>
            </select>
          </label>
          <label class="field"><span>Load Type</span>
            <select id="exLoad">
              <option value="total" ${(existing?.load_type || "total") === "total" ? "selected" : ""}>Total Weight</option>
              <option value="per_hand" ${existing?.load_type === "per_hand" ? "selected" : ""}>Per Hand (2 DBs = x2 vol)</option>
              <option value="per_side" ${existing?.load_type === "per_side" ? "selected" : ""}>Per Side (L+R vol)</option>
              <option value="bodyweight" ${existing?.load_type === "bodyweight" ? "selected" : ""}>Bodyweight (+lb)</option>
              <option value="timed" ${existing?.load_type === "timed" ? "selected" : ""}>Timed / Hold (sec)</option>
            </select>
          </label>
        </div>
        <div class="field"><span>Primary Muscles</span>
          <div class="muscle-checks">
            ${muscleGroups.map((m) => `<label class="chip-check"><input type="checkbox" class="prim-m" value="${m}" ${primSet.has(m) ? "checked" : ""}><span>${m}</span></label>`).join("")}
          </div>
        </div>
        <div class="field"><span>Secondary Muscles (optional)</span>
          <div class="muscle-checks">
            ${muscleGroups.map((m) => `<label class="chip-check"><input type="checkbox" class="sec-m" value="${m}" ${secSet.has(m) ? "checked" : ""}><span>${m}</span></label>`).join("")}
          </div>
        </div>
        <label class="field"><span>Reference URL (optional)</span><input id="exUrl" type="url" value="${HG.escapeHtml(existing?.url || "")}" placeholder="https://youtube.com/..."></label>
        <div class="err" id="exErr"></div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <button class="btn primary full" type="submit">${existing ? "Save Changes" : "Add Exercise"}</button>
          ${existing && HG.user.admin ? '<button type="button" class="btn danger full" id="delExBtn">Delete Exercise</button>' : ""}
        </div>
      </form>`
    );

    HG.enhanceSelect(HG.$("exLat"));
    HG.enhanceSelect(HG.$("exLoad"));

    const delExBtn = HG.$("delExBtn");
    if (delExBtn && existing) {
      delExBtn.addEventListener("click", async () => {
        if (!(await HG.confirmDialog(`Delete "${existing.name}" from the exercise library?`, { title: "Delete Exercise", confirmLabel: "Delete", danger: true }))) return;
        try {
          await HG.api(`api/admin/exercises/${existing.id}`, { method: "DELETE" });
          await HG.ensureExercises(true);
          HG.closeModal();
          await renderGymView();
        } catch (err) {
          HG.$("exErr").textContent = err.message;
        }
      });
    }

    HG.$("exForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      HG.$("exErr").textContent = "";
      const reqCats = [...document.querySelectorAll(".req-eq-cat:checked")].map((c) => c.value);
      const reqAccIds = [...document.querySelectorAll(".req-acc-id:checked")].map((c) => parseInt(c.value, 10));
      const prim = [...document.querySelectorAll(".prim-m:checked")].map((c) => c.value);
      const sec = [...document.querySelectorAll(".sec-m:checked")].map((c) => c.value);
      const payload = {
        name: HG.$("exName").value.trim(),
        required_equipment: reqCats,
        required_equipment_ids: reqAccIds,
        laterality: HG.$("exLat").value,
        load_type: HG.$("exLoad").value,
        primary_muscles: prim,
        secondary_muscles: sec,
        url: HG.$("exUrl").value.trim(),
      };
      try {
        if (existing) {
          await HG.api(`api/admin/exercises/${existing.id}`, { method: "PUT", body: payload });
        } else {
          await HG.api("api/admin/exercises", { method: "POST", body: payload });
        }
        await Promise.all([HG.ensureEquipment(true), HG.ensureExercises(true)]);
        HG.closeModal();
        await renderGymView();
      } catch (err) {
        HG.$("exErr").textContent = err.message;
      }
    });
  }

  HG.renderGymView = renderGymView;
})();
