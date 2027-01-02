import { summarizeDashboard } from 'c7s-summary';
import { queryReport } from '../../public/review-query.js';

export function createSource(root, api) {
const document = root;
let db;
let report;
const bridge = api.bridge;
function fromReport(data) {
  if (data?.db) return data.db;
  return {
    updatedAt: data?.updatedAt ?? null, syncLogs: [], notesBySlug: {}, audienceByPlatform: {}, revenueByPlatform: {},
    snapshots: (data?.rows || []).map(row => ({
      platform: 'wechat', articleSlug: 'ext:wechat:' + row.id, platformArticleId: row.id,
      title: row.title, publishedAt: row.date, capturedAt: data.updatedAt, source: 'desktop',
      metrics: { views: row.readers, shares: row.shares, followers: row.follows, completionRate: row.completion },
    })),
  };
}

return {
  initialPlatform: () => 'wechat',
  async getDashboard() {
    const empty = document.querySelector('#emptyReport');
    try {
      report = await bridge.wechatReport();
      db = report?.mock && report.demoDb ? report.demoDb : fromReport(report);
      const prefix = Boolean(report?.mock) + ':';
      const { notes } = await bridge.reviewMetadata();
      db.notesBySlug = Object.fromEntries(Object.entries(notes).filter(([id]) => id.startsWith(prefix))
        .map(([id, note]) => [id.slice(prefix.length), note]));
      const summary = summarizeDashboard(db, 'wechat');
      const hasData = summary.articles.length > 0;
      document.querySelector('#mainDashboard').hidden = !hasData;
      root.getElementById('askCde').hidden = !hasData || !api.ask;
      root.getElementById('btnExport').hidden = !hasData;
      document.querySelector('#reportKind').textContent = report?.mock ? '模拟数据' : report?.partial ? '部分数据' : '';
      empty.hidden = hasData;
      empty.textContent = report ? '近 180 天暂无文章统计' : '点击「同步」读取公众号统计。';
      return summary;
    } catch (error) {
      empty.hidden = false;
      empty.textContent = error.message;
      return summarizeDashboard(fromReport(null), 'wechat');
    }
  },
  async sync() {
    await bridge.wechatReport(true);
    return { refresh: true };
  },
  aiContext(items, range) {
    if (!report?.rows?.length || report.mock) return null;
    const ids = new Set(items.map(article => article.platforms.wechat?.platformArticleId));
    const rows = report.rows.filter(row => ids.has(row.id));
    return queryReport({ ...report, rows }, { range }, localStorage.getItem('c7s-privacy') === 'on');
  },
  label(text) {
    return report?.mock ? '模拟数据，仅用于演示。\n' + text.replaceAll('真实数据', '模拟数据').replaceAll('Verified', 'Demo') :
      (report.partial ? '部分数据，缺失项不作推断。' : '') + '同步时间 ' + report.updatedAt + '\n' + text;
  },
  async saveNote({articleSlug, note}) {
    await bridge.reviewMetadata({ kind:'notes', id:Boolean(report.mock) + ':' + articleSlug, value:note });
    db.notesBySlug[articleSlug] = note;
  },
  exportData: () => db,
};
}
