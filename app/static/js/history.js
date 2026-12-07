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
        <div id="calDaySessions" style="margin-top:10px"></div>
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
      const dayList = HG.$("calDaySessions");
      dayList.innerHTML = "";
      const dows = ["S", "M", "T", "W", "T", "F", "S"];
      const todayIso = new Date().toISOString().slice(0, 10);
      let html = '<div class="cal-grid">';
      for (const d of dows) html += `<div class="cal-dow">${d}</div>`;
      for (let i = 0; i < data.start_dow; i++) html += '<div class="cal-cell empty"></div>';
      for (let day = 1; day <= data.num_days; day++) {
        const iso = `${data.year}-${String(data.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const list = data.days[iso] || [];
        const cls = ["cal-cell", list.length ? "trained" : "", iso === todayIso ? "today" : ""].filter(Boolean).join(" ");
        html += `<button type="button" class="${cls}" data-day="${iso}" ${list.length ? "" : "disabled"}>${day}</button>`;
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
          dayList.innerHTML = `<div class="list">${list
            .map(
              (s) => `<div class="list-item">
                <div class="info"><strong>${HG.escapeHtml(s.title)}</strong>
                <span class="muted small">${HG.escapeHtml(iso)} · ${HG.fmtDuration(s.duration_sec)}${Number(s.total_volume_lb || 0) > 0 ? ` · ${HG.fmtVolume(s.total_volume_lb)}` : ""}</span></div>
                <button type="button" class="btn small-btn open-cal-sess" data-sid="${s.id}">Details</button>
              </div>`
            )
            .join("")}</div>`;
          dayList.querySelectorAll(".open-cal-sess").forEach((b) => {
            b.addEventListener("click", () => HG.openSessionDetailModal(parseInt(b.dataset.sid, 10)));
          });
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
        row.innerHTML = `<div class="info">
          <strong>${HG.escapeHtml(s.title)}</strong>
          <span class="muted small">${HG.escapeHtml(s.started_at.slice(0, 10))} · ${HG.fmtDuration(s.duration_sec)} · ${s.set_count ?? 0} set${s.set_count === 1 ? "" : "s"}${volTag} · ${s.exercise_count} ex${coachTag}</span>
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
