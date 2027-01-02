export function activate({ own, signal, root, documents, open, esc, fmtNum, on, register }) {
  own(() => root.replaceChildren());
  const $ = id => root.querySelector('#' + id);
  root.innerHTML = `
        <header class="page-head">
          <h1>日历</h1>
          <span class="muted" id="calendarMonth">—</span>
        </header>
        <div class="cal-head">
          <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span>
        </div>
        <div class="cal-grid" id="calendarGrid"></div>
  `;
  function renderCalendar() {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    $('calendarMonth').textContent = `${y} 年 ${m + 1} 月`;
    const start = (new Date(y, m, 1).getDay() + 6) % 7;
    const days = new Date(y, m + 1, 0).getDate();
    const map = new Map();
    for (const a of documents()) {
      const d = new Date(a.updatedAt);
      if (d.getFullYear() === y && d.getMonth() === m) {
        const k = d.getDate();
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(a);
      }
    }
    const cells = [];
    for (let i = 0; i < start; i++) cells.push('<div class="cal-cell"></div>');
    for (let d = 1; d <= days; d++) {
      const list = map.get(d) || [];
      cells.push(`
        <div class="cal-cell ${d === now.getDate() ? 'today' : ''}">
          <span class="cal-day">${d}</span>
          ${list.slice(0, 2).map((a) => `<button class="cal-link" data-open="${esc(a.slug)}" type="button">${esc(a.title)}</button>`).join('')}
        </div>`);
    }
    $('calendarGrid').innerHTML = cells.join('');
    $('calendarGrid').querySelectorAll('[data-open]').forEach((b) => {
      b.addEventListener('click', () => { if (!signal.aborted) open(b.dataset.open); });
    });
  }

  register('show', renderCalendar);
  on('documents.changed', () => {
    if (root.classList.contains('active')) renderCalendar();
  });
}
