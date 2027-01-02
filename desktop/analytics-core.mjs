// WeChat batch report contract adapted from c7s get_article_total.
import { setTimeout as delay } from 'node:timers/promises';

function metric(value) {
  if (value == null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export async function collectReport(request, now = Date.now(), pause = delay) {
  const end = Math.floor(now / 1000);
  const articles = new Map();
  let partial = false;
  for (const type of [0, 1]) {
    let offset = 0;
    for (let page = 0; page < 15; page++) {
      if (page || type) await pause(180);
      const data = await request(new URLSearchParams({
        action: 'get_article_total', begin_timestamp: end - 180 * 86400, end_timestamp: end,
        offset, size: 10, publish_list_type: type, lang: 'zh_CN', f: 'json', ajax: 1,
      }));
      const code = Number(data?.base_resp?.ret ?? 0);
      if (code === 200003) throw new Error('公众号登录已失效，请重新登录');
      if (code === 200013) throw new Error('微信限制了请求频率，请稍后再试');
      const tables = data?.body?.tables ?? data?.tables;
      if (code || !Array.isArray(tables)) throw new Error('无法识别公众号统计响应');
      let next = 0;
      let count = 0;
      let total = 0;
      for (const table of tables) {
        if (!Array.isArray(table?.lines)) throw new Error('公众号统计表不完整');
        next = Math.max(next, metric(table.next_offset) ?? 0);
        total = Math.max(total, metric(table.count) ?? 0);
        for (const line of table.lines) {
          count++;
          const m = Object.fromEntries((line.fields ?? []).map(f => [f.key, f.value]));
          const id = String(m.msgid ?? '').trim().replace(/^(\d+)_1$/, '$1');
          if (!id || !m.title) { partial = true; continue; }
          if (articles.has(id)) continue;
          const rate = metric(m.finish_read_rate);
          articles.set(id, {
            id, title: String(m.title).slice(0, 200), date: String(m.ref_date ?? '').slice(0, 10),
            readers: metric(m.read_user), shares: metric(m.share_user), follows: metric(m.read_subscribe_user),
            completion: rate === null || rate > 10000 ? null : rate > 100 ? rate / 10000 : rate > 1 ? rate / 100 : rate,
          });
        }
      }
      if (!count || next <= offset || (total && offset + count >= total)) {
        if (total > offset + count) partial = true;
        break;
      }
      if (page === 14) partial = true;
      offset = next;
    }
  }
  if (partial && !articles.size) throw new Error('没有读到有效的文章统计');
  const rows = [...articles.values()].sort((a, b) => b.date.localeCompare(a.date));
  const sum = key => rows.length && rows.every(row => row[key] !== null)
    ? rows.reduce((n, row) => n + row[key], 0) : null;
  return { updatedAt: new Date(now).toISOString(), partial, rows,
    readers: sum('readers'), shares: sum('shares'), follows: sum('follows') };
}
