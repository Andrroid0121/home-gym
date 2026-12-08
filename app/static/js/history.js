(() => {
  const HG = window.HG;
  const todayDt = new Date();
  const calState = { year: todayDt.getFullYear(), month: todayDt.getMonth() + 1 };
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

  async function renderHistoryView() {
    const root = HG.$("view-history");

    const [calData, histData] = await Promise.all([
      HG.api(`api/stats/calendar?year=${calState.year}&month=${calState.month}`),
      HG.api("api/sessions/history?limit=25"),
    ]);
    const sessions = histData.sessions || [];

    root.innerHTML = `
      <div class="card">
        <div class="cal-nav">
          <button type="button" class="btn small-btn" id="calPrevBtn">‹</button>
          <strong id="calMonthTitle"></strong>
          <button type="button" class="btn small-btn" id="calNextBtn">›</button>
        </div>
        <div id="statsCalGrid"></div>
      </div>

      <div class="card">
        <div class="card-head" style="margin-bottom:12px">
          <h2>Recent Sessions</h2>
        </div>
        <div class="list" id="histSessList" style="margin-top:0"></div>
      </div>
    `;

    const paintCalendar = (data) => {
      HG.$("calMonthTitle").textContent = `${MONTH_NAMES[data.month - 1]} ${data.year}`;
      const grid = HG.$("statsCalGrid");
      const dows = ["S", "M", "T", "W", "T", "F", "S"];
      const todayIso = new Date().toISOString().slice(0, 10);
      let html = '<div class="cal-grid">';
      for (const d of dows) html += `<div class="cal-dow">${d}</div>`;
      for (let i = 0; i < data.start_dow; i++) html += '<div class="cal-cell empty"></div>';
      for (let day = 1; day <= data.num_days; day++) {
        const iso = `${data.year}-${String(data.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const list = data.days[iso] || [];
        const isMulti = list.length >= 2;
        const cls = ["cal-cell", list.length ? "trained" : "", isMulti ? "multi" : "", iso === todayIso ? "today" : ""].filter(Boolean).join(" ");
        const dotsHtml = isMulti
          ? `<span class="cal-dots" aria-hidden="true">${'<span class="cal-dot"></span>'.repeat(Math.min(3, list.length))}</span>`
          : "";
        const titleAttr = list.length ? ` title="${list.length} workout${list.length === 1 ? "" : "s"}"` : "";
        html += `<button type="button" class="${cls}" data-day="${iso}"${titleAttr} ${list.length ? "" : "disabled"}><span>${day}</span>${dotsHtml}</button>`;
      }
      html += "</div>";
      grid.innerHTML = html;

      grid.querySelectorAll(".cal-cell.trained").forEach((btn) => {
        btn.addEventListener("click", () => {
          const iso = btn.dataset.day;
          const list = data.days[iso] || [];
          if (list.length === 1) {
            HG.openSessionDetailModal(list[0].id);
            return;
          }
          const dayNum = parseInt(iso.slice(8, 10), 10);
          const dateLabel = `${MONTH_NAMES[data.month - 1].slice(0, 3)} ${dayNum}, ${data.year}`;
          const rowsHtml = list
            .map((s) => {
              const meta = [
                HG.fmtDuration(s.duration_sec),
                ...(Number(s.total_volume_lb || 0) > 0 ? [HG.fmtVolume(s.total_volume_lb)] : []),
                ...(s.avg_hr ? [`♥ ${s.avg_hr} bpm`] : []),
              ].join(" · ");
              return `<button type="button" class="settings-menu-row open-cal-sess" data-sid="${s.id}">
                <div class="info">
                  <strong>${HG.escapeHtml(s.title)}</strong>
                  <span class="muted small">${meta}</span>
                </div>
                <span class="settings-chevron">›</span>
              </button>`;
            })
            .join("");
          const openDayPicker = () => {
            HG.openModal(
              dateLabel,
              `<p class="muted small" style="margin:0 0 10px">${list.length} workouts logged — select one to view details.</p>
              <div class="settings-group-list">${rowsHtml}</div>`
            );
            HG.$("appModalBody")
              .querySelectorAll(".open-cal-sess")
              .forEach((b) => {
                b.addEventListener("click", () =>
                  HG.openSessionDetailModal(parseInt(b.dataset.sid, 10), false, { onBack: openDayPicker })
                );
              });
          };
          openDayPicker();
        });
      });
    };

    const loadCalendar = async () => {
      const data = await HG.api(`api/stats/calendar?year=${calState.year}&month=${calState.month}`);
      paintCalendar(data);
    };

    HG.$("calPrevBtn").addEventListener("click", () => {
      calState.month -= 1;
      if (calState.month < 1) { calState.month = 12; calState.year -= 1; }
      loadCalendar();
    });
    HG.$("calNextBtn").addEventListener("click", () => {
      calState.month += 1;
      if (calState.month > 12) { calState.month = 1; calState.year += 1; }
      loadCalendar();
    });
    paintCalendar(calData);

    const histList = HG.$("histSessList");
    if (!sessions.length) {
      histList.innerHTML = '<div class="muted small">No completed sessions yet.</div>';
    } else {
      for (const s of sessions) {
        const row = document.createElement("div");
        row.className = "list-item";
        const coachTag =
          s.logged_by_user_id && s.logged_by_name && s.logged_by_user_id !== (HG.actAsUserId || HG.user.id)
            ? ` · Logged by ${HG.escapeHtml(s.logged_by_name)}`
            : "";
        const volTag = Number(s.total_volume_lb || 0) > 0 ? ` · ${HG.fmtVolume(s.total_volume_lb)}` : "";
        const hrTag = s.avg_hr ? ` · ♥ ${s.avg_hr} bpm` : "";
        row.innerHTML = `<div class="info">
          <strong>${HG.escapeHtml(s.title)}</strong>
          <span class="muted small">${HG.escapeHtml(s.started_at.slice(0, 10))} · ${HG.fmtDuration(s.duration_sec)} · ${s.set_count ?? 0} set${s.set_count === 1 ? "" : "s"}${volTag}${hrTag} · ${s.exercise_count} ex${coachTag}</span>
        </div>`;
        const acts = document.createElement("div");
        acts.className = "actions";
        const viewBtn = document.createElement("button");
        viewBtn.type = "button";
        viewBtn.className = "btn small-btn";
        viewBtn.textContent = "Details";
        viewBtn.addEventListener("click", () => HG.openSessionDetailModal(s.id));
        acts.appendChild(viewBtn);
        row.appendChild(acts);
        histList.appendChild(row);
      }
    }
  }

  HG.renderHistoryView = renderHistoryView;
})();
