// Rebuild the independent c7s web client against CDE's desktop data source.
import { build, transform } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] || resolve(here, '../../analytics-hub'));
const read = file => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n','\n');
const css = await transform(read('web/styles.css').replace(':root {', ':host {')
  .replaceAll('[data-privacy="on"]', ':host([data-privacy="on"])') +
  readFileSync(resolve(here, 'src/review.css'), 'utf8'), { loader: 'css', minify: true });
const html = read('web/index.html').split('<body>')[1].split('<script')[0]
  .replace(/<div class="brand">[\s\S]*?<\/div>/, '<h1>复盘</h1><span id="reportKind"></span>')
  .replace(/<button [^>]+id="btnCopyAi".*|<button [^>]+id="btnLang".*|<button [^>]+id="btnTheme".*/g, '')
  .replace('👁', '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>')
  .replace('</header>', '</header><p id="emptyReport" hidden></p>')
  .replace('<main class=', '<main hidden class=')
  .replace('<div class="table-wrap">','<div id="comparison" hidden></div><div class="table-wrap">')
  .replace('id="btnSyncNow">立即同步</button>', 'id="btnSyncNow">同步</button><button class="btn" id="askCde">AI 复盘</button>');
const dashboard = read('web/app.js').slice(read('web/app.js').indexOf('const state ='))
  .replaceAll('document.querySelector', 'root.querySelector')
  .replaceAll('document.addEventListener', 'root.addEventListener')
  .replaceAll('document.documentElement', 'host')
  .replace(/  document.title = .*/, '')
  .replace(/setInterval\(\(\) => fetchDashboard.*/, '')
  .replace(/if \(localStorage.getItem\('doocs-analytics-theme'\)[\s\S]*?\n}/, '')
  .replace("$('#btnTheme').addEventListener", "$('#btnTheme')?.addEventListener")
  .replaceAll("'立即同步'", "'同步'")
  .replace("localStorage.getItem('c7s-lang') === 'en' ? 'en' : 'zh'", "'zh'")
  .replace('  // Bind inline note save', '  actions.rows(pageRows)\n  // Bind inline note save')
  .replace('  state.data = data\n', '  state.data = data\n  actions.reset()\n')
  .replace('function buildAiContextMarkdown() {', 'function buildAiContextMarkdown() { return source.label(markdown()) }\nfunction markdown() {')
  .replace("$('#kpiRevenueValue').textContent = `¥", "$('#kpiRevenueValue').textContent = !rev?.enabled ? '—' : `¥")
  .replace("$('#kpiFollowers').textContent = fmtNum(totalFans > 0 ? totalFans : scopedFollowers)", "$('#kpiFollowers').textContent = totalFans > 0 ? fmtNum(totalFans) : '—'");
if (!html.includes('id="askCde"') || !dashboard.includes('actions.rows(')) throw Error('c7s dashboard contract changed');
const contents = `import { createSource } from './c7s-source.js';
import { attachActions } from './review-actions.js';
export function mount(host, api) {
  const root = host.attachShadow({mode:'open'});
  root.innerHTML = ${JSON.stringify('<style>' + css.code + '</style>' + html)};
  const source = createSource(root, api);
  const actions = attachActions(root, api, () => state, () => buildAiContextMarkdown(), () => renderTable(state.scopedArticles), source.aiContext);
  ${dashboard}
  return { refresh: () => fetchDashboard({force:true}) };
}`;
const result = await build({
  stdin: { contents, resolveDir: resolve(here, 'src') },
  alias: { 'c7s-summary': resolve(root, 'extension/dashboard-summary.js') },
  bundle: true, format: 'esm', write: false, minify: true, target: 'es2022',
});
const license = '/* ' + read('LICENSE') + ' */\n';
writeFileSync(resolve(here, '../public/vendor/review.js'), license + result.outputFiles[0].text.replace(/^[ \t]+$/gm, ''));

// Only pure response parsers enter Electron. No extension APIs or credential handling.
const background = read('extension/background.js');
const names = ['pickNum','summarizeShape','parsePublishListJson','normalizeDistList','parseUserAttr','parseFollowerOverview','fenToYuan','parseRevenue'];
const parsers = names.map(name => {
  const start = background.indexOf('function ' + name + '(');
  if (start < 0) throw Error('Missing c7s parser ' + name);
  return background.slice(start, background.indexOf('\n}', start) + 2);
}).join('\n').replace("if (!msg?.title && !msg?.digest) continue","if (!msg?.appmsgid && !msg?.aid) continue");
// The upstream picker turns absent counters into zero. Desktop snapshots preserve both states.
const articleMetric = `function pickArticleMetric(...values) {
  for (const value of values) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) continue;
    const number = Number(value);
    if (Number.isFinite(number) && number >= 0) return number;
  }
  return null;
}`;
const nullableParsers = parsers.replace(/(views|likes|shares|comments): pickNum\(/g, '$1: pickArticleMetric(');
const parsed = await transform(articleMetric + '\n' + nullableParsers + '\nexport {parsePublishListJson,parseUserAttr,parseFollowerOverview,parseRevenue}', {format:'esm',minify:true});
writeFileSync(resolve(here, '../desktop/wechat-parsers.mjs'), license + parsed.code);
