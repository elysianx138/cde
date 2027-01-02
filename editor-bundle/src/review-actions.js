export function attachActions(root, api, state, markdown, redraw, aiContext) {
  const panel = root.querySelector('#comparison');
  const selected = new Map();
  let comparing = false;
  let range;
  function button(label, action) {
    const el = document.createElement('button');
    el.className = 'btn';
    el.textContent = label;
    el.onclick = action;
    return el;
  }
  function ask(items, topic = false) {
    const mock = state().data.hasDemoData;
    const label = (mock ? '模拟公众号' : '公众号') + ' · ';
    if (!items) {
      if (!state().scopedArticles.length) return api.toast('当前范围暂无文章');
      return api.ask(aiContext(state().scopedArticles, state().range) ?? markdown(), label + ({'7d':'近 7 天','30d':'近 30 天'}[state().range] || '全部'));
    }
    const rows = items.map(a => ({标题:a.title, 阅读:a.totals.views, 完读率:a.totals.completionRate,
      分享:a.totals.shares, 点赞:a.totals.likes, 读后关注:a.totals.followers, 备注:a.note}));
    api.ask(aiContext(items, 'all') ?? label + JSON.stringify(rows), label + items.length + ' 篇', topic
      ? '根据这篇文章的表现，延伸出三个新选题，并为最有潜力的一个拟定标题和提纲。'
      : items.length > 1 ? '比较所选文章的阅读、完读和关注转化，提出下一次可验证的选题实验。' : '分析这篇文章的表现，给出改进建议。');
  }
  root.querySelector('#askCde').onclick = () => ask();
  function compare() {
    const items = [...selected.values()];
    panel.hidden = !items.length;
    panel.replaceChildren('已选 ' + items.length + ' 篇');
    if (items.length > 1) panel.append(button(comparing ? '收起对比' : '对比数据', () => { comparing = !comparing; compare(); }));
    if (api.ask) panel.append(button('AI 分析', () => ask(items)));
    panel.append(button('清空', () => { selected.clear(); redraw(); }));
    if (!comparing || items.length < 2) return;
    const table = document.createElement('table');
    const header = table.insertRow();
    for (const label of ['标题','阅读','完读率','转发','读后关注','千次阅读关注']) {
      const cell = document.createElement('th');
      cell.textContent = label;
      header.append(cell);
    }
    for (const {title, platforms, totals} of items) {
      const m = platforms.wechat?.metrics ?? totals;
      const row = table.insertRow();
      const completion = Number.isFinite(m.completionRate) ? (m.completionRate * 100).toFixed(1) + '%' : '—';
      const perThousand = m.views > 0 && Number.isFinite(m.followers) ? (1000 * m.followers / m.views).toFixed(1) : '—';
      for (const value of [title, m.views, completion, m.shares, m.followers, perThousand]) {
        row.insertCell().textContent = value ?? '—';
      }
    }
    panel.append(table);
  }
  function reset() { selected.clear(); comparing = false; panel.hidden = true; }
  return { reset, rows(page) {
    if (range !== state().range) { reset(); range = state().range; }
    compare();
    const drafts = api.drafts();
    const mock = state().data.hasDemoData;
    root.querySelectorAll('tr.article-row').forEach(tr => {
      const a = page[Number(tr.dataset.rowIdx)];
      const metrics = a.platforms.wechat?.metrics;
      if (metrics) {
        for (const [index, key] of [[3,'views'], [4,'likes'], [5,'shares']]) {
          if (metrics[key] == null) tr.cells[index].textContent = '—';
        }
      }
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = selected.has(a.slug);
      check.ariaLabel = '选择 ' + a.title;
      check.onclick = e => e.stopPropagation();
      check.onchange = () => {
        if (check.checked) selected.set(a.slug, a);
        else selected.delete(a.slug);
        compare();
      };
      tr.querySelector('.article-title').prepend(check);
      const linked = api.binding(mock,a.slug);
      const meta = tr.querySelector('.article-meta');
      meta.textContent = linked || '';
      if (!tr.classList.contains('expanded')) return;
      const bar = document.createElement('div');
      bar.className = 'draft-actions';
      const select = document.createElement('select');
      select.className = 'input';
      select.ariaLabel = '关联 Vault 原稿';
      select.add(new Option(drafts.length ? '关联原稿…' : '当前工作区暂无稿件', ''));
      for (const draft of drafts) select.add(new Option(draft.slug, draft.slug));
      select.value = linked || '';
      if (linked && !select.value) select.add(new Option('原稿已移动 · 重新关联',linked,true,true));
      select.onchange = async () => {
        await api.bind(mock, a.slug, select.value);
        redraw();
      };
      if (api.editor) bar.append(select);
      if (linked && drafts.some(d => d.slug === linked)) bar.append(button('打开原稿', () => api.open(linked)));
      const link = tr.nextElementSibling.querySelector('a[href]');
      if (link && !api.browser) link.hidden = true;
      if (link) link.onclick = e => { e.preventDefault(); api.browse(link.href); };
      if (api.ask) bar.append(button('AI 分析', () => ask([a])),button('延伸选题', () => ask([a], true)));
      tr.nextElementSibling.querySelector('td').prepend(bar);
    });
  }};
}
