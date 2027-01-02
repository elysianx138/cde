export function activate({ own, signal, root, documents, open, esc, fmtNum, on, register }) {
  own(() => root.replaceChildren());
  const $ = id => root.querySelector('#' + id);
  root.innerHTML = `
        <header class="page-head">
          <h1>我的</h1>
          <span class="muted" id="profileMeta">—</span>
        </header>

        <div class="profile-body">
          <section class="heat-band" aria-label="近一年创作热力图">
            <div class="band-head heat-head">
              <div class="heat-title-row">
                <h2>近一年创作热力图</h2>
                <span class="heat-stats" id="heatStats">—</span>
              </div>
              <div class="heat-legend" aria-hidden="true">
                <span>少</span>
                <i class="hm-lv0"></i>
                <i class="hm-lv1"></i>
                <i class="hm-lv2"></i>
                <i class="hm-lv3"></i>
                <i class="hm-lv4"></i>
                <span>多</span>
              </div>
            </div>
            <div class="heat-frame">
              <div class="heat-scroll" id="heatChart"></div>
            </div>
            <div class="heat-detail" id="heatDetail" hidden></div>
            <p class="heat-note">按本地稿件修改日期统计 · 点击方格查看当天记录</p>
          </section>
        </div>
  `;
  let selectedDay = null;
  const HEAT_COLORS = ['#eff2f5', '#9be9a8', '#40c463', '#30a14e', '#216e39'];
  function localDayKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function heatLevel(count) {
    if (count <= 0) return 0;
    if (count === 1) return 1;
    if (count <= 3) return 2;
    if (count <= 6) return 3;
    return 4;
  }

  function renderHeatDetail(byDay) {
    const box = $('heatDetail');
    const day = selectedDay;
    if (!day) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const items = byDay.get(day) || [];
    box.hidden = false;
    box.innerHTML = `
      <div class="heat-detail-head">
        <span><strong>${esc(day)}</strong> · 共 ${items.length} 篇记录</span>
        <button class="heat-clear" id="btnClearHeatDay" type="button">清除</button>
      </div>
      ${items.length
        ? items.map((a) => `
          <button class="heat-day-row" data-open="${esc(a.slug)}" type="button">
            <span class="heat-day-title">${esc(a.title)}</span>
            <span class="heat-day-meta">${fmtNum(a.wordCount || 0)} 字</span>
          </button>`).join('')
        : '<div class="empty-line" style="padding:10px 0 6px;">这一天没有本地修改记录。</div>'}`;
    $('btnClearHeatDay')?.addEventListener('click', () => {
      selectedDay = null;
      renderProfile();
    });
    box.querySelectorAll('[data-open]').forEach((b) => {
      b.addEventListener('click', () => { if (!signal.aborted) open(b.dataset.open); });
    });
  }

  function renderProfile() {
    if (signal.aborted) return;
    $('profileMeta').textContent = `${fmtNum(documents().length)} 篇本地稿件`;

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayKey = localDayKey(today);

    const byDay = new Map();
    for (const a of documents()) {
      const key = localDayKey(new Date(a.updatedAt));
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(a);
    }

    // Full 53-week GitHub grid aligned Sunday..Saturday, ending in today's week
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay() - 52 * 7);
    const totalCols = 53;
    const cell = 11;
    const gap = 3;
    const step = cell + gap;
    const padL = 26;
    const padT = 18;
    const padR = 4;
    const padB = 4;
    const W = padL + totalCols * step + padR;
    const H = padT + 7 * step - gap + padB;

    let activeDays = 0;
    let longest = 0;
    let run = 0;
    const rects = [];
    const monthTexts = [];
    let prevMonth = -1;
    let lastLabelCol = -4;

    for (let col = 0; col < totalCols; col++) {
      let colFirstMonth = -1;
      for (let row = 0; row < 7; row++) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + col * 7 + row);
        if (d > today) continue;
        if (colFirstMonth === -1) colFirstMonth = d.getMonth();

        const key = localDayKey(d);
        const count = (byDay.get(key) || []).length;
        if (count > 0) {
          activeDays += 1;
          run += 1;
          if (run > longest) longest = run;
        } else {
          run = 0;
        }

        const lv = heatLevel(count);
        const fill = HEAT_COLORS[lv];
        const stroke = selectedDay === key ? '' : 'rgba(27,31,35,0.06)';
        const x = padL + col * step;
        const y = padT + row * step;
        const cls = selectedDay === key ? 'hm-cell selected' : 'hm-cell';
        rects.push(`<rect class="${cls}" data-day="${key}" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1"` : ''}><title>${key} · ${count} 篇</title></rect>`);
      }

      if (colFirstMonth !== -1 && colFirstMonth !== prevMonth) {
        // Anti-collision: keep min gap between labels and skip final column edge
        if (col - lastLabelCol >= 3 && col < totalCols - 1) {
          const x = padL + col * step;
          monthTexts.push(`<text x="${x}" y="11" font-size="10" fill="#86868b">${colFirstMonth + 1}月</text>`);
          lastLabelCol = col;
        }
        prevMonth = colFirstMonth;
      }
    }

    // Current streak (continues from yesterday if nothing written yet today)
    let currentStreak = 0;
    const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    if ((byDay.get(todayKey) || []).length === 0) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (cursor >= start) {
      if ((byDay.get(localDayKey(cursor)) || []).length > 0) {
        currentStreak += 1;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }

    const dayLabels = [
      [1, '一'],
      [3, '三'],
      [5, '五'],
    ].map(([row, label]) => `<text x="0" y="${padT + row * step + cell - 2}" font-size="9.5" fill="#86868b">${label}</text>`).join('');

    $('heatStats').innerHTML = `活跃 <b>${activeDays}</b> 天 · 当前连续 <b>${currentStreak}</b> 天 · 最长 <b>${longest}</b> 天`;
    $('heatChart').innerHTML = `<svg class="heat-svg" width="${W}" height="${H}" style="width:${W}px;height:${H}px" viewBox="0 0 ${W} ${H}" role="img" aria-label="近一年创作热力图">${monthTexts.join('')}${dayLabels}${rects.join('')}</svg>`;
    $('heatChart').querySelectorAll('[data-day]').forEach((el) => {
      el.addEventListener('click', () => {
        const clicked = el.dataset.day;
        selectedDay = selectedDay === clicked ? null : clicked;
        renderProfile();
      });
    });

    renderHeatDetail(byDay);
  }

  register('show', renderProfile);
  on('documents.changed', () => {
    if (root.classList.contains('active')) renderProfile();
  });
}
