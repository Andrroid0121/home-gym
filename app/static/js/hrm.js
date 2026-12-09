(() => {
  const HG = window.HG;

  const ZONE_COLORS = {
    0: "#98a4b8",
    1: "#94a3b8",
    2: "#60a5fa",
    3: "#22c55e",
    4: "#f59e0b",
    5: "#ef4444",
  };

  const ZONE_NAMES = {
    1: "Warm-up",
    2: "Easy",
    3: "Aerobic",
    4: "Threshold",
    5: "Max",
  };

  let cachedProfile = null;
  let cachedProfileUserKey = null;

  function currentProfileUserKey() {
    return `${HG.user?.id || 0}:${HG.actAsUserId || ""}`;
  }

  async function ensureHrProfile(force = false) {
    const key = currentProfileUserKey();
    if (!force && cachedProfile && cachedProfileUserKey === key) {
      return cachedProfile;
    }
    try {
      cachedProfile = await HG.api("api/hr/profile");
      cachedProfileUserKey = key;
    } catch (_) {
      cachedProfile = { hr_enabled: false, effective_hr_max: 190, zones: [] };
      cachedProfileUserKey = key;
    }
    return cachedProfile;
  }

  function clearHrProfileCache() {
    cachedProfile = null;
    cachedProfileUserKey = null;
  }

  function classifyZone(bpm, zones) {
    if (bpm == null || !Array.isArray(zones) || !zones.length) return 0;
    const b = Number(bpm);
    if (b < zones[0].min_bpm) return 0;
    for (const z of zones) {
      if (b < z.max_bpm) return z.zone;
    }
    return 5;
  }

  // Web Bluetooth Heart Rate Monitor Manager (Garmin HRM-Pro Plus / standard BLE HRS 0x180D)
  const BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];
  let device = null;
  let characteristic = null;
  let status = "disconnected"; // disconnected | connecting | connected | reconnecting
  let deviceName = "";
  let currentBpm = null;
  let contactLost = false;
  let lastError = "";
  let manualDisconnect = false;
  let reconnectTimer = null;
  let reconnectAttempt = 0;

  // Session recording state
  let boundSessionId = null;
  let boundGetElapsed = null;
  let boundIsPaused = null;
  let flushInterval = null;
  let bucketSec = null;
  let bucketSum = 0;
  let bucketCount = 0;
  let sampleBuffer = [];
  let flushingPromise = null;
  let wakeLockSentinel = null;
  const LAST_DEV_KEY = "hg_last_hrm_id";

  async function acquireWakeLock() {
    if (wakeLockSentinel || !("wakeLock" in navigator) || document.hidden) return;
    if (status !== "connected" || !boundSessionId) return;
    if (boundIsPaused && boundIsPaused()) return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => {
        wakeLockSentinel = null;
      });
    } catch (_) {
      wakeLockSentinel = null;
    }
  }

  async function releaseWakeLock() {
    if (!wakeLockSentinel) return;
    const s = wakeLockSentinel;
    wakeLockSentinel = null;
    try {
      await s.release();
    } catch (_) {}
  }

  function syncWakeLock() {
    if (status === "connected" && boundSessionId && !(boundIsPaused && boundIsPaused()) && !document.hidden) {
      acquireWakeLock();
    } else {
      releaseWakeLock();
    }
  }

  const listeners = new Set();

  function getState() {
    const zones = cachedProfile?.zones || [];
    const zone = currentBpm != null ? classifyZone(currentBpm, zones) : 0;
    return {
      status,
      deviceName,
      bpm: currentBpm,
      zone,
      zoneColor: ZONE_COLORS[zone] || ZONE_COLORS[0],
      contactLost,
      error: lastError,
    };
  }

  function emit() {
    const st = getState();
    listeners.forEach((fn) => {
      try {
        fn(st);
      } catch (_) {}
    });
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function isSupported() {
    return Boolean(typeof navigator !== "undefined" && navigator.bluetooth && window.isSecureContext);
  }

  function parseHeartRateMeasurement(dataView) {
    if (!dataView || dataView.byteLength < 2) return { bpm: null, contactLost: false };
    const flags = dataView.getUint8(0);
    const is16Bit = (flags & 0x01) !== 0;
    const contactSupported = (flags & 0x04) !== 0;
    const contactDetected = (flags & 0x02) !== 0;
    const lost = contactSupported && !contactDetected;
    let bpm = null;
    if (is16Bit) {
      if (dataView.byteLength >= 3) bpm = dataView.getUint16(1, true);
    } else {
      bpm = dataView.getUint8(1);
    }
    if (bpm == null || bpm < 30 || bpm > 240) bpm = null;
    return { bpm, contactLost: lost };
  }

  function commitBucket() {
    if (bucketCount > 0 && bucketSec != null) {
      const avg = Math.round(bucketSum / bucketCount);
      if (avg >= 30 && avg <= 240) {
        sampleBuffer.push({ elapsed_sec: bucketSec, bpm: avg });
      }
    }
    bucketSec = null;
    bucketSum = 0;
    bucketCount = 0;
  }

  function recordReading(bpm) {
    if (!boundSessionId || !boundGetElapsed || bpm == null) return;
    if (boundIsPaused && boundIsPaused()) return;
    const elapsed = Math.max(0, Math.floor(boundGetElapsed()));
    const slot = Math.floor(elapsed / 5) * 5;
    if (bucketSec !== null && slot !== bucketSec) {
      commitBucket();
    }
    bucketSec = slot;
    bucketSum += bpm;
    bucketCount += 1;
  }

  async function flush() {
    if (!boundSessionId) return;
    commitBucket();
    if (!sampleBuffer.length) return;
    if (flushingPromise) {
      try {
        await flushingPromise;
      } catch (_) {}
    }
    if (!sampleBuffer.length) return;
    const batch = sampleBuffer.splice(0, sampleBuffer.length);
    const sid = boundSessionId;
    flushingPromise = HG.api(`api/sessions/${sid}/hr-samples`, {
      method: "POST",
      body: { samples: batch },
    })
      .catch(() => {
        // Put unsent samples back if still on same session (capped to avoid unbounded growth)
        if (boundSessionId === sid && sampleBuffer.length < 1000) {
          sampleBuffer.unshift(...batch);
        }
      })
      .finally(() => {
        flushingPromise = null;
      });
    await flushingPromise;
  }

  function handleMeasurement(ev) {
    const dv = ev.target?.value;
    const parsed = parseHeartRateMeasurement(dv);
    contactLost = parsed.contactLost;
    currentBpm = parsed.contactLost ? null : parsed.bpm;
    if (!parsed.contactLost && parsed.bpm != null) {
      recordReading(parsed.bpm);
    }
    emit();
  }

  async function subscribeGatt(dev) {
    const server = await dev.gatt.connect();
    const service = await server.getPrimaryService("heart_rate");
    const char = await service.getCharacteristic("heart_rate_measurement");
    characteristic = char;
    char.addEventListener("characteristicvaluechanged", handleMeasurement);
    await char.startNotifications();
    status = "connected";
    lastError = "";
    reconnectAttempt = 0;
    try {
      if (dev.id) localStorage.setItem(LAST_DEV_KEY, dev.id);
    } catch (_) {}
    syncWakeLock();
    emit();
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    clearReconnectTimer();
    if (manualDisconnect || !device || !boundSessionId) {
      status = "disconnected";
      currentBpm = null;
      emit();
      return;
    }
    status = "reconnecting";
    currentBpm = null;
    emit();
    const delay = BACKOFF_MS[Math.min(reconnectAttempt, BACKOFF_MS.length - 1)];
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      if (manualDisconnect || !device || !boundSessionId) return;
      try {
        await subscribeGatt(device);
      } catch (_) {
        scheduleReconnect();
      }
    }, delay);
  }

  function onGattDisconnected() {
    if (characteristic) {
      try {
        characteristic.removeEventListener("characteristicvaluechanged", handleMeasurement);
      } catch (_) {}
      characteristic = null;
    }
    if (manualDisconnect) {
      status = "disconnected";
      currentBpm = null;
      contactLost = false;
      emit();
      return;
    }
    scheduleReconnect();
  }

  async function tryConnectKnownDevice(timeoutMs = 4000) {
    if (!isSupported() || typeof navigator.bluetooth.getDevices !== "function") return false;
    let known = [];
    try {
      known = await navigator.bluetooth.getDevices();
    } catch (_) {
      return false;
    }
    if (!known || !known.length) return false;
    let lastId = "";
    try {
      lastId = localStorage.getItem(LAST_DEV_KEY) || "";
    } catch (_) {}
    const ordered = lastId
      ? [...known.filter((d) => d.id === lastId), ...known.filter((d) => d.id !== lastId)]
      : known;
    for (const dev of ordered) {
      try {
        await Promise.race([
          (async () => {
            if (device && device !== dev) {
              try {
                device.removeEventListener("gattserverdisconnected", onGattDisconnected);
                if (device.gatt?.connected) device.gatt.disconnect();
              } catch (_) {}
            }
            device = dev;
            deviceName = dev.name || "Heart Rate Monitor";
            dev.addEventListener("gattserverdisconnected", onGattDisconnected);
            await subscribeGatt(dev);
          })(),
          new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), timeoutMs)),
        ]);
        return true;
      } catch (_) {
        try {
          dev.removeEventListener("gattserverdisconnected", onGattDisconnected);
          if (dev.gatt?.connected) dev.gatt.disconnect();
        } catch (_) {}
      }
    }
    return false;
  }

  async function connect() {
    if (!isSupported()) {
      lastError = "Web Bluetooth is not supported in this browser or context.";
      emit();
      return false;
    }
    await ensureHrProfile();
    manualDisconnect = false;
    clearReconnectTimer();
    lastError = "";
    status = "connecting";
    emit();
    try {
      if (await tryConnectKnownDevice(3500)) {
        return true;
      }
      const dev = await navigator.bluetooth.requestDevice({
        filters: [{ services: ["heart_rate"] }],
      });
      if (device && device !== dev) {
        try {
          device.removeEventListener("gattserverdisconnected", onGattDisconnected);
          if (device.gatt?.connected) device.gatt.disconnect();
        } catch (_) {}
      }
      device = dev;
      deviceName = dev.name || "Heart Rate Monitor";
      dev.addEventListener("gattserverdisconnected", onGattDisconnected);
      await subscribeGatt(dev);
      return true;
    } catch (err) {
      if (err && err.name === "NotFoundError") {
        // User cancelled the chooser
        lastError = "";
      } else {
        lastError = err?.message || "Failed to connect to heart rate monitor.";
      }
      status = "disconnected";
      currentBpm = null;
      emit();
      return false;
    }
  }

  async function disconnect() {
    manualDisconnect = true;
    clearReconnectTimer();
    await releaseWakeLock();
    await flush();
    if (characteristic) {
      try {
        characteristic.removeEventListener("characteristicvaluechanged", handleMeasurement);
        await characteristic.stopNotifications();
      } catch (_) {}
      characteristic = null;
    }
    if (device) {
      try {
        device.removeEventListener("gattserverdisconnected", onGattDisconnected);
        if (device.gatt?.connected) device.gatt.disconnect();
      } catch (_) {}
      device = null;
    }
    deviceName = "";
    status = "disconnected";
    currentBpm = null;
    contactLost = false;
    lastError = "";
    emit();
  }

  function bindSession(sessionId, getElapsedSec, isPausedFn) {
    if (boundSessionId && boundSessionId !== sessionId) {
      sampleBuffer = [];
      bucketSec = null;
      bucketSum = 0;
      bucketCount = 0;
    }
    boundSessionId = sessionId;
    boundGetElapsed = getElapsedSec;
    boundIsPaused = isPausedFn;
    if (!flushInterval) {
      flushInterval = setInterval(() => {
        flush();
      }, 30000);
    }
    syncWakeLock();
  }

  async function unbindSession(discardBuffer = false) {
    if (!discardBuffer) {
      await flush();
    }
    boundSessionId = null;
    boundGetElapsed = null;
    boundIsPaused = null;
    bucketSec = null;
    bucketSum = 0;
    bucketCount = 0;
    sampleBuffer = [];
    if (flushInterval) {
      clearInterval(flushInterval);
      flushInterval = null;
    }
    clearReconnectTimer();
    await releaseWakeLock();
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden && boundSessionId) {
      flush();
    } else if (!document.hidden && boundSessionId) {
      syncWakeLock();
      if (status === "reconnecting" && device && !manualDisconnect) {
        reconnectAttempt = 0;
        scheduleReconnect();
      }
    }
  });

  let hrChartClickBound = false;
  function bindHrChartClicks() {
    if (hrChartClickBound) return;
    hrChartClickBound = true;
    const activate = (pt) => {
      const wrap = pt.closest(".hr-chart-wrap");
      if (!wrap) return;
      const readout = wrap.querySelector(".hr-chart-readout");
      const guide = wrap.querySelector(".hr-chart-guide");
      const wasActive = pt.classList.contains("active");
      wrap.querySelectorAll(".hr-chart-pt.active").forEach((el) => el.classList.remove("active"));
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
        const zLbl = pt.dataset.zname ? ` · ${HG.escapeHtml(pt.dataset.zname)}` : "";
        readout.innerHTML = `${HG.escapeHtml(pt.dataset.t)} · <strong style="color:${pt.dataset.col}">${HG.escapeHtml(pt.dataset.bpm)} bpm</strong>${zLbl}`;
      }
    };
    document.addEventListener("click", (ev) => {
      const pt = ev.target.closest(".hr-chart-pt");
      if (pt) activate(pt);
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const pt = ev.target.closest(".hr-chart-pt");
      if (!pt) return;
      ev.preventDefault();
      activate(pt);
    });
  }

  function renderHrTimelineSvg(samples, zonesDef) {
    if (!Array.isArray(samples) || samples.length < 2) return "";
    bindHrChartClicks();
    const W = 420;
    const H = 185;
    const padL = 42;
    const padR = 12;
    const padT = 16;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const bpms = samples.map((p) => Number(p.bpm));
    const minB = Math.max(40, Math.floor((Math.min(...bpms) - 8) / 10) * 10);
    const maxB = Math.min(230, Math.ceil((Math.max(...bpms) + 8) / 10) * 10);
    const spanB = Math.max(20, maxB - minB);

    const minT = Number(samples[0].t || 0);
    const maxT = Math.max(minT + 1, Number(samples[samples.length - 1].t || 1));
    const spanT = maxT - minT;

    const sx = (t) => padL + ((t - minT) / spanT) * plotW;
    const sy = (b) => padT + plotH - ((b - minB) / spanB) * plotH;

    // Build line segments colored by zone
    const segs = [];
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      const midB = (a.bpm + b.bpm) / 2;
      const z = classifyZone(midB, zonesDef);
      const col = ZONE_COLORS[z] || "#22c55e";
      segs.push(
        `<line x1="${sx(a.t).toFixed(1)}" y1="${sy(a.bpm).toFixed(1)}" x2="${sx(b.t).toFixed(1)}" y2="${sy(b.bpm).toFixed(1)}" stroke="${col}" stroke-width="2.6" stroke-linecap="round" />`
      );
    }

    // Select clickable point indices along the line (all if <= 20, else ~14 evenly spaced + peak)
    const ptIdxSet = new Set();
    if (samples.length <= 20) {
      for (let i = 0; i < samples.length; i++) ptIdxSet.add(i);
    } else {
      const target = 14;
      for (let k = 0; k < target; k++) {
        ptIdxSet.add(Math.round((k / (target - 1)) * (samples.length - 1)));
      }
      let peakIdx = 0;
      for (let i = 1; i < samples.length; i++) {
        if (Number(samples[i].bpm) > Number(samples[peakIdx].bpm)) peakIdx = i;
      }
      ptIdxSet.add(peakIdx);
    }
    const dots = [...ptIdxSet]
      .sort((a, b) => a - b)
      .map((i) => {
        const s = samples[i];
        const bpm = Math.round(Number(s.bpm));
        const x = sx(s.t).toFixed(1);
        const y = sy(s.bpm).toFixed(1);
        const z = classifyZone(bpm, zonesDef);
        const col = z > 0 ? ZONE_COLORS[z] : "#98a4b8";
        const zname = z > 0 ? `Z${z} ${ZONE_NAMES[z]}` : "";
        const tLbl = HG.fmtDuration(s.t);
        const title = `${tLbl} · ${bpm} bpm${zname ? " (" + zname + ")" : ""}`;
        return `<g class="hr-chart-pt" data-t="${HG.escapeHtml(tLbl)}" data-bpm="${bpm}" data-zname="${HG.escapeHtml(zname)}" data-col="${col}" data-x="${x}" tabindex="0" role="button" aria-label="${HG.escapeHtml(title)}">
          <title>${HG.escapeHtml(title)}</title>
          <circle class="hr-pt-hit" cx="${x}" cy="${y}" r="13" fill="transparent"/>
          <circle class="hr-pt-dot" cx="${x}" cy="${y}" r="4" fill="${col}" stroke="#111317" stroke-width="1.6"/>
        </g>`;
      })
      .join("");

    const midB = Math.round((minB + maxB) / 2);
    const yTicks = [minB, midB, maxB]
      .map(
        (v) =>
          `<line x1="${padL}" y1="${sy(v).toFixed(1)}" x2="${W - padR}" y2="${sy(v).toFixed(1)}" stroke="#242b36" stroke-width="1" />` +
          `<text x="${padL - 7}" y="${(sy(v) + 5).toFixed(1)}" text-anchor="end" fill="#98a4b8" font-size="13.5">${v}</text>`
      )
      .join("");

    const midT = Math.round((minT + maxT) / 2);
    const xTicks = [minT, midT, maxT]
      .map(
        (t, idx) =>
          `<text x="${sx(t).toFixed(1)}" y="${H - 7}" text-anchor="${idx === 0 ? "start" : idx === 2 ? "end" : "middle"}" fill="#98a4b8" font-size="13.5">${HG.fmtDuration(t)}</text>`
      )
      .join("");

    const defaultReadout = "Tap a point for exact HR";
    return `
      <div class="hr-chart-readout" data-default="${defaultReadout}">${defaultReadout}</div>
      <svg class="hr-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Heart rate timeline">
        ${yTicks}
        <line class="hr-chart-guide" x1="0" y1="${padT}" x2="0" y2="${H - padB}" stroke="#60a5fa" stroke-width="1.2" stroke-dasharray="3 3" visibility="hidden"/>
        ${segs.join("")}
        ${dots}
        ${xTicks}
      </svg>
    `;
  }

  function renderHrSummaryHtml(session, opts = {}) {
    if (!session || !session.avg_hr) return "";
    const zones = session.hr_zones || {};
    const totalZoneSec = [1, 2, 3, 4, 5].reduce((acc, z) => acc + Number(zones[`z${z}`] || 0), 0);

    const zoneRows = totalZoneSec > 0
      ? [5, 4, 3, 2, 1]
          .map((z) => {
            const sec = Number(zones[`z${z}`] || 0);
            if (sec <= 0) return "";
            const pct = Math.round((sec / totalZoneSec) * 100);
            const col = ZONE_COLORS[z];
            return `
              <div class="hr-zone-row">
                <span class="hr-zone-lbl" style="color:${col}">Z${z} ${ZONE_NAMES[z]}</span>
                <div class="hr-zone-track">
                  <div class="hr-zone-fill" style="width:${Math.max(2, pct)}%;background:${col}"></div>
                </div>
                <span class="hr-zone-val">${HG.fmtDuration(sec)} <span class="muted">(${pct}%)</span></span>
              </div>
            `;
          })
          .join("")
      : "";

    const zonesDef = session.hr_zones_def || cachedProfile?.zones || [];
    const avgZone = classifyZone(session.avg_hr, zonesDef);
    const maxBpm = session.max_hr || session.avg_hr;
    const maxZone = classifyZone(maxBpm, zonesDef);
    const avgCol = avgZone > 0 ? ZONE_COLORS[avgZone] : "var(--text)";
    const maxCol = maxZone > 0 ? ZONE_COLORS[maxZone] : "var(--text)";
    const chartSvg = renderHrTimelineSvg(session.hr_samples || [], zonesDef);
    const hasSamples = Array.isArray(session.hr_samples) && session.hr_samples.length > 0;
    const restPlaceholder = cachedProfile?.hr_resting ? `Profile (${cachedProfile.hr_resting})` : "e.g. 58";
    const recalcHtml =
      opts.allowRecalc && hasSamples
        ? `<div class="hr-recalc-row">
            <label class="hr-recalc-field">
              <span class="muted small">Resting HR</span>
              <input id="sessHrRestInp" type="number" min="30" max="120" value="${session.hr_resting != null ? session.hr_resting : ""}" placeholder="${restPlaceholder}">
            </label>
            <button type="button" class="btn small-btn" id="sessHrRecalcBtn" title="Recalculate HR zones &amp; calories">↻ Recalculate</button>
          </div>
          <div class="err" id="sessHrRecalcErr" style="min-height:0"></div>`
        : "";

    return `
      <div class="panel hr-summary-card">
        <h3>♥ Heart Rate</h3>
        <div class="hr-kpi-row">
          <div class="hr-kpi">
            <span class="hr-kpi-lbl">Avg HR</span>
            <strong class="hr-kpi-val"><span style="color:${avgCol}">${session.avg_hr}</span> <span class="muted small">bpm</span></strong>
          </div>
          <div class="hr-kpi">
            <span class="hr-kpi-lbl">Max HR</span>
            <strong class="hr-kpi-val"><span style="color:${maxCol}">${maxBpm}</span> <span class="muted small">bpm</span></strong>
          </div>
          ${session.est_calories != null
            ? `<div class="hr-kpi">
                <span class="hr-kpi-lbl">Active Cal</span>
                <strong class="hr-kpi-val">${session.est_calories} <span class="muted small">kcal</span></strong>
              </div>`
            : ""}
        </div>
        ${chartSvg ? `<div class="hr-chart-wrap">${chartSvg}</div>` : ""}
        ${zoneRows ? `<div class="hr-zone-bars">${zoneRows}</div>` : ""}
        ${recalcHtml}
      </div>
    `;
  }

  HG.ensureHrProfile = ensureHrProfile;
  HG.clearHrProfileCache = clearHrProfileCache;
  HG.renderHrSummaryHtml = renderHrSummaryHtml;
  HG.hrm = {
    isSupported,
    getState,
    subscribe,
    connect,
    disconnect,
    bindSession,
    unbindSession,
    flush,
    syncWakeLock,
    classifyZone,
    ZONE_COLORS,
    ZONE_NAMES,
  };
})();
