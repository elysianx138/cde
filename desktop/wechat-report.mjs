import { setTimeout as delay } from 'node:timers/promises';
import { collectReport } from './analytics-core.mjs';
import { parsePublishListJson, parseRevenue, parseUserAttr, parseFollowerOverview } from './wechat-parsers.mjs';

function publicUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin !== 'https://mp.weixin.qq.com' || !/^\/s(?:\/|$)/.test(url.pathname) || url.username || url.password) return '';
    url.searchParams.delete('token');
    return url.href;
  } catch { return ''; }
}

export async function collectWechat(get, previous, now = Date.now(), pause = delay) {
  const report = await collectReport(params => get('/misc/appmsganalysis', params), now, pause);
  const date = days => new Date(now + 8*3600000 - days*86400000).toISOString().slice(0,10);
  const warnings = report.partial ? ['文章统计分页不完整'] : [];
  const optional = async (path, params, name) => {
    try {
      const data = await get(path, new URLSearchParams(params));
      const ret = Number(data?.base_resp?.ret || 0);
      if (ret === 200003 || ret === 200013) throw Object.assign(Error(ret === 200013 ? '微信限制请求频率' : '登录已失效'), { stop:true });
      if (!data || ret) throw Error();
      return data;
    } catch (err) {
      if (err.stop) throw err;
      if (name) warnings.push(name);
      return null;
    }
  };
  const items = new Map(report.rows.map(r => [r.id, r]));
  const notes = new Set();
  for (let begin = 0, page = 0; page < 15; page++) {
    const raw = await optional('/cgi-bin/appmsgpublish', { sub:'list', begin, count:20, query:'', type:'101_1_102_103',
      show_type:'', free_publish_type:'1_102_103', sub_action:'list_ex' }, '发布列表');
    if (!raw?.publish_page) { if (raw) warnings.push('发布列表'); break; }
    const parsed = parsePublishListJson(raw);
    for (const a of parsed.items) {
      const id = a.platformArticleId.replace(/^(\d+)_1$/, '$1');
      if (!/^\d+(?:_\d+)?$/.test(id)) continue;
      if (a.itemShowType === 8) { notes.add(id); items.delete(id); continue; }
      if (notes.has(id) || a.publishedAt < date(180)) continue;
      const row = items.get(id) || { id, title:a.title, date:a.publishedAt, follows:null, completion:null };
      row.url = publicUrl(a.url);
      row.likes = a.likes;
      row.comments = a.comments;
      // Prefer the batch report. Use the publish list only for metrics absent from it.
      row.readers ??= a.views;
      row.shares ??= a.shares;
      items.set(id, row);
    }
    begin += parsed.rawListCount;
    if (!parsed.rawListCount || (parsed.totalCount && begin >= parsed.totalCount)) break;
    if (page === 14) warnings.push('发布列表达到分页上限');
    else await pause(150);
  }
  const attr = await optional('/misc/useranalysis', {action:'attr',begin_date:date(1),end_date:date(1)}, '读者画像');
  const growth = await optional('/misc/useranalysis', {begin_date:date(30),end_date:date(1),source:99999999}, '粉丝增长');
  const prior = previous?.mock ? null : previous?.db;
  const oldAudience = prior?.audienceByPlatform.wechat;
  const audience = { ...oldAudience, capturedAt:report.updatedAt };
  const portrait = parseUserAttr(attr);
  if (portrait.genders.length || portrait.ages.length || portrait.provinces.length) Object.assign(audience, portrait);
  else if (attr) warnings.push('画像暂无数据');
  if ((growth?.category_list?.[0]?.list || growth?.list || growth?.data?.list)?.length) Object.assign(audience, parseFollowerOverview(growth));
  else if (growth) warnings.push('粉丝暂无数据');
  let revenue;
  for (const action of ['biz_ads_stat','publisher_adpos_general','stat_detail']) {
    const params = {action, start_date:date(30),end_date:date(1)};
    if (action !== 'stat_detail') Object.assign(params,{page:1,page_size:30});
    if (action === 'biz_ads_stat') params.slot = 1;
    const parsed = parseRevenue(await optional('/promotion/publisher/publisher_stat',params));
    if (parsed.enabled) { revenue = parsed; break; }
  }
  if (!revenue) warnings.push('流量主暂无数据');
  const old = new Map((previous?.mock ? [] : previous?.rows || []).map(r => [r.id,r]));
  if (report.partial || warnings.includes('发布列表')) {
    for (const [id,row] of old) if (!items.has(id) && !notes.has(id) && row.date >= date(180)) items.set(id,row);
  }
  const snapshots = (prior?.snapshots || []).filter(s => items.has(s.platformArticleId) &&
    s.capturedAt.slice(0,10) !== report.updatedAt.slice(0,10) && s.capturedAt.slice(0,10) >= date(90));
  const rows = [...items.values()].sort((a,b) => b.date.localeCompare(a.date));
  for (const r of rows) {
    for (const key of ['completion','follows','url']) r[key] ??= old.get(r.id)?.[key] ?? null;
    for (const key of ['readers','shares','likes','comments']) r[key] ??= null;
    snapshots.push({source:'desktop',platform:'wechat',articleSlug:'ext:wechat:'+r.id,platformArticleId:r.id,
      title:r.title,publishedAt:r.date,url:r.url,capturedAt:report.updatedAt,metrics:{views:r.readers,likes:r.likes,
        comments:r.comments,shares:r.shares,followers:r.follows,completionRate:r.completion}});
  }
  if (rows.some(row => ['readers','shares','likes','comments'].some(key => row[key] === null))) {
    warnings.push('部分文章统计缺失');
  }
  const log = {platform:'wechat',capturedAt:report.updatedAt,source:warnings.length ? warnings.join('、') : '桌面同步',accepted:rows.length};
  return {updatedAt:report.updatedAt, partial:!!warnings.length, rows, db:{updatedAt:report.updatedAt,snapshots,
    audienceByPlatform:{wechat:audience},revenueByPlatform:{wechat:revenue ?? prior?.revenueByPlatform.wechat},
    syncLogs:[log,...(prior?.syncLogs || [])].slice(0,12)}};
}
