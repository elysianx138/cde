// Provider-neutral read-only query protocol. No filesystem, browser session or sync access.
export const reviewTool = '需要公众号复盘数据时，单独回复 <cde-report>7d</cde-report>，可选 7d、30d、all，或在范围后加 |标题关键词。仅在用户需要运营分析时查询，最多两次。';
export function parseQuery(raw) {
  const match = raw.trim().match(/^<cde-report>(7d|30d|all)(?:\|([^<>\n]{1,80}))?<\/cde-report>$/);
  return match && { range: match[1], keyword: match[2]?.trim() || '' };
}
export function queryReport(report, {range, keyword = ''}, privacy, now = Date.now()) {
  if (!report?.rows?.length) return '未同步公众号文章，提示用户先在复盘页同步。';
  const days = { '7d':7, '30d':30 }[range];
  const since = days ? new Date(now - (days - 1) * 86400000).toLocaleDateString('sv-SE') : '';
  const rows = report.rows.filter(row => (!since || row.date >= since) && row.title.toLowerCase().includes(keyword.toLowerCase()));
  const sum = key => rows.every(r => Number.isFinite(r[key])) ? rows.reduce((n,r) => n+r[key],0) : null;
  const db = report.mock ? report.demoDb : report.db;
  const audience = db?.audienceByPlatform?.wechat;
  const revenue = db?.revenueByPlatform?.wechat;
  const data = { source:report.mock ? '模拟数据，回答注明模拟复盘' : '公众号', updatedAt:report.updatedAt,
    partial:!!report.partial, range, keyword, count:rows.length, readers:sum('readers'), shares:sum('shares'),
    follows:sum('follows'), averageCompletion: null };
  const rates = rows.map(r=>r.completion).filter(Number.isFinite);
  if (rates.length) data.averageCompletion = rates.reduce((a,b)=>a+b,0)/rates.length;
  if (!privacy) {
    data.followers = audience?.totalFollowers;
    data.netGain30d = audience?.netGain30d;
    data.revenue30d = revenue?.total30d;
  }
  data.columns = '标题、日期、阅读、完读率(0-1)、分享、读后关注、点赞、评论。null 未知';
  data.rows = [];
  let remaining = 8000;
  for (const r of rows) {
    const values = [r.title,r.date,r.readers,r.completion,r.shares,r.follows,r.likes??null,r.comments??null];
    remaining -= JSON.stringify(values).length;
    if (remaining < 0) { data.detailTruncated = true; break; }
    data.rows.push(values);
  }
  return JSON.stringify(data);
}
