import { catalog } from './plugin-catalog.js';

const paths = {
  editor:'M5 19h4L20 8l-4-4L5 15z M13 7l4 4',
  files:'M3 6h7l2 2h9v12H3z',
  calendar:'M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4 M8 15h3',
  profile:'M3 20V10h4v10z M10 20V4h4v16z M17 20v-7h4v7z',
  radar:'M12 3a9 9 0 1 0 9 9 M12 7a5 5 0 1 0 5 5 M12 12l8-8',
  ai:'M12 3l2.6 6.4L21 12l-6.4 2.6L12 21l-2.6-6.4L3 12l6.4-2.6z',
  publish:'M3 11l18-8-8 18-3-7z M10 14L21 3',
  review:'M3 3v17h18 M6 15l5-6 4 3 5-7',
  style:'M5 5h14 M12 5v14 M8 19h8 M4 8V4 M20 8V4',
  browser:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M3 12h18 M12 3q-8 9 0 18 M12 3q8 9 0 18',
};
export async function policy(change) {
  const res = await fetch('/api/extensions', {method: change ? 'PUT' : 'GET',
    headers:{'X-CDE-Workspace':'1','Content-Type':'application/json'},body:JSON.stringify(change)});
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '无法读取插件设置');
  return data;
}


const categories = [
  ['全部分类','M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z'],
  ['灵感选题','M9 17c0-3-4-4-4-9a7 7 0 0 1 14 0c0 5-4 6-4 9z M10 21h4'],
  ['写作编辑',paths.editor],['内容分发',paths.publish],['数据复盘',paths.review],
  ['实用工具','M3 7h18v13H3z M9 7V4h6v3 M3 12h18 M10 12v2h4v-2'],
  ['本地安装','M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5'],
];
const svg = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const badge = `<span class="pc-badge" title="CDE 官方插件" role="img" aria-label="CDE 官方插件">
  ${svg('M9 4 12 2l3 2 3.5.5.9 3.5 2.1 4-2.1 3.5-.9 3.5-3.5.7-3 2.3-3-2.3-3.5-.7-.9-3.5L2.5 12l2.1-4 .9-3.5z M8 12l3 3 5-6')}</span>`;
const escape = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const icon = p => p.local
  ? '<span class="pc-icon pc-local-icon" aria-hidden="true">' + escape(p.name.slice(0,1)) + '</span>'
  : '<span class="pc-icon' + (p.logo ? ' pc-logo' : '') + '"><img src="/assets/plugins/' +
    (p.logo || p.preview || 'editor') + '.png" alt="" draggable="false"></span>';
const name = p => `<span class="pc-name"><strong>${escape(p.name)}</strong>${p.local?'':badge}</span>`;
const shot = p => `<img src="/assets/plugins/${p.preview}.png" alt="${escape(p.name)}界面示例" draggable="false">`;

export function createCenter(root, api) {
  const page = root.parentElement;
  root.innerHTML = `<div class="pc-index">
    <header class="page-head"><h1>插件 <span class="pc-count"></span></h1>
      <button class="pc-btn" data-action="install">${api.damaged?'备份并重置损坏的设置':svg('M12 5v14M5 12h14')+'添加插件'}</button>
    </header>
    <div class="pc-tools">
      <div class="pc-tabs" role="group" aria-label="启用状态"></div>
      <label class="pc-search">${svg('M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0 M16 16l6 6')}
        <input type="search" placeholder="搜索插件" aria-label="搜索插件">
      </label>
      <button class="pc-refresh" data-action="refresh" aria-label="重新检测" title="重新检测">${svg('M20 10a8 8 0 0 0-14-4L3 9m0-6v6h6 M4 14a8 8 0 0 0 14 4l3-3m0 6v-6h-6')}</button>
    </div>
    <div class="pc-cats" role="group" aria-label="分类"></div>
    <div class="pc-results"></div></div>
    <div class="pc-detail" hidden></div>
    <dialog class="pc-zoom" aria-label="界面预览"><button data-action="close" aria-label="关闭预览">×</button></dialog>`;
  const get = selector => root.querySelector(selector);
  const search = get('input'), detail = get('.pc-detail'), zoom = get('dialog');
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = '.json';
  let filter = 0, category = 0, selected = '', position = 0;
  const packages = () => [...catalog.filter(p=>p.id!=='review'||api.desktop), ...api.local()];
  const find = id => packages().find(p => p.id === id);
  const offline = p => p.id==='radar' && api.enabled(p.id) && api.radarOffline();
  function primary(p, inDetail=false) {
    const on = api.enabled(p.id);
    const label = !on ? '启用' : p.id==='style' ? (inDetail?'查看规范':'详情') :
      offline(p) ? (inDetail?'重新检测':'详情') : '打开';
    const action = !on?'enable':label==='详情'?'detail':offline(p)?'refresh':p.id==='style'?'profiles':'open';
    return `<button class="pc-btn pc-primary" data-action="${action}" aria-label="${label}${escape(p.name)}">${label}</button>`;
  }

  function card(p, featured) {
    return `<article data-plugin="${p.id}" class="pc-card ${featured?'pc-feature':''}">
      ${featured ? `<div class="pc-cover"><div>${shot(p)}</div></div>` : ''}
      <div class="pc-line">${icon(p)}
        <div class="pc-copy"><button data-action="detail" class="pc-hit">${name(p)}</button>
          <p>${offline(p)?'尚未连接，查看看板启动方法':escape(p.description)}</p>
        </div>${primary(p)}
      </div></article>`;
  }
  function section(title,items,featured=false) {
    if (!items.length) return '';
    return `<section class="pc-section"><h2>${title}</h2>
      <div class="pc-grid">${items.map(p=>card(p,featured)).join('')}</div></section>`;
  }
  function list(all) {
    const groups = [all,all.filter(p=>api.enabled(p.id)),all.filter(p=>!api.enabled(p.id))];
    get('.pc-count').textContent = all.length;
    get('.pc-tabs').innerHTML = ['全部','已启用','已停用'].map((title,i)=>
      `<button data-filter="${i}" aria-pressed="${i===filter}">${title} <span>${groups[i].length}</span></button>`).join('');
    const hasLocal = all.some(p=>p.local);
    if (!hasLocal && category===categories.length-1) category=0;
    get('.pc-cats').innerHTML = categories.map(([label,path],i)=>
      i===categories.length-1 && !hasLocal ? '' :
        `<button data-category="${i}" aria-pressed="${i===category}">${svg(path)}${label}</button>`).join('');
    const q = search.value.trim().toLowerCase();
    const matches = groups[filter].filter(p => (!category || p.category===categories[category][0]) &&
      [p.name,p.description,p.category,p.keywords,p.command,p.id].join(' ').toLowerCase().includes(q));
    const home = !q && !category && !filter;
    get('.pc-results').innerHTML = home ?
      section('官方精选',matches.filter(p=>p.featured),true) +
      section('更多工具',matches.filter(p=>!p.featured&&!p.local)) +
      section('本地安装',matches.filter(p=>p.local)) :
      section(q?'搜索结果':category?categories[category][0]:filter===1?'已启用':'已停用',matches) ||
      '<div class="pc-empty">没有符合条件的插件 <button data-action="clear">清除筛选</button></div>';
  }

  function showDetail(p) {
    const on = api.enabled(p.id);
    detail.dataset.plugin = p.id;
    const actions = on || p.local ? `<details class="pc-menu">
      <summary aria-label="更多操作" title="更多操作">•••</summary>
      <div>${on?'<button data-action="disable">停用插件</button>':''}
        ${p.local?'<button data-action="remove">移除插件</button>':''}</div></details>` : '';
    detail.innerHTML = `<button class="pc-back" data-action="back">${svg('M20 12H4m7-7-7 7 7 7')}返回插件</button>
      <header class="pc-summary">${icon(p)}<div><h1>${name(p)}</h1>
        <p>${escape(p.description)}</p></div><div class="pc-actions">${primary(p,true)}${actions}</div></header>
      <div class="pc-columns"><div class="pc-main">
        ${p.preview?`<button class="pc-shot" data-action="zoom" aria-label="放大界面示例">${shot(p)}</button>`:''}
        ${p.local ? `<h2>页面模板</h2><pre>${escape(p.page)}</pre>` :
          `<h2>可以做什么</h2><ul>${p.features.map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`}
        <h2>怎么用</h2><p>${p.local?`打开插件，或按 Ctrl K 搜索「${escape(p.command)}」。`:escape(p.guide)}</p>
        <div class="pc-profiles" hidden></div>
      </div><aside>
        <section><h2>插件信息</h2><dl>
          <dt>来源</dt><dd>${p.local?'本地安装':'CDE 官方'}</dd>
          <dt>分类</dt><dd>${p.category}</dd><dt>状态</dt><dd>${on?'已启用':'已停用'}</dd>
          ${p.shortcut || p.key ? `<dt>快捷键</dt><dd><kbd>${p.shortcut || p.key}</kbd></dd>`:''}
          ${p.id==='radar' && on ? `<dt>热点看板</dt><dd>${api.radarStatus()}</dd>`:''}
        </dl>
        ${p.id==='ai' && on?'<button class="pc-link" data-action="configure">配置 AI 助手 ↗</button>':''}
        </section>
        <section><h2>使用的数据</h2><p>${escape(p.access || '只使用你为这个插件填写的设置。')}</p></section>
      </aside></div>`;
  }
  function render() {
    const all=packages();
    const p=all.find(x=>x.id===selected);
    get('.pc-index').hidden = !!p;
    detail.hidden = !p;
    if (p) showDetail(p);
    else { selected=''; detail.replaceChildren(); list(all); }
  }
  function openDetails(p, keyboard=false) {
    position = page.scrollTop;
    selected = p.id;
    render();
    page.scrollTop = 0;
    if (keyboard) get('.pc-back').focus({preventScroll:true});
  }
  function back() {
    if (get('.pc-menu[open]')) { get('.pc-menu').open=false; return; }
    if (!selected) return;
    const prev=selected;
    selected='';
    render();
    page.scrollTop=position;
    if (document.activeElement===document.body) get(`.pc-card[data-plugin="${prev}"] .pc-hit`)?.focus({preventScroll:true});
  }
  render.back = back;
  function reset() {
    search.value='';
    filter=category=0;
    render();
  }
  file.onchange = async () => {
    try {
      const item=file.files[0];
      if (!item) return;
      if (item.size>65536) throw Error('扩展包不能超过 64 KB');
      const pkg=JSON.parse(await item.text());
      if (typeof pkg?.name!=='string' || pkg.name.length>36) throw Error('无效插件名称');
      if (confirm('安装本地插件「'+pkg.name+'」？\n仅提供文本页面、命令和独立设置。') && await api.install(pkg)) {
        reset();
        openDetails(find(pkg.id));
      }
    } catch (err) { api.toast(err.message); }
    finally { file.value=''; }
  };
  async function profiles() {
    const box=get('.pc-profiles');
    const response=await fetch('/api/styles');
    if (!response.ok) throw Error('无法读取写作规范');
    const {profiles}=await response.json();
    box.innerHTML='<h2>当前工作区的规范</h2>';
    for (const profile of profiles) {
      const title=document.createElement('strong'), preview=document.createElement('pre');
      title.textContent=profile.name;
      preview.textContent=profile.preview;
      box.append(title,preview);
    }
    if (!profiles.length) box.append('还没有写作规范，可按上方说明创建。');
    box.hidden=false;
    box.scrollIntoView({block:'nearest'});
  }
  search.oninput=render;
  root.onclick = async event => {
    const el=event.target.closest('button');
    const menu=get('.pc-menu[open]');
    if (menu && !event.target.closest('summary')) menu.open=false;
    if (event.target===zoom) zoom.close();
    if (!el) return;
    const data=el.dataset;
    if (data.filter!==undefined || data.category!==undefined) {
      if (data.filter!==undefined) filter=Number(data.filter);
      else category=Number(data.category);
      render();
      if (event.detail===0) get(data.filter!==undefined?'.pc-tabs [aria-pressed=true]':'.pc-cats [aria-pressed=true]').focus({preventScroll:true});
      return;
    }
    const p=find(el.closest('[data-plugin]')?.dataset.plugin);
    try {
      switch(data.action) {
        case 'detail': openDetails(p, event.detail===0); break;
        case 'back': back(); break;
        case 'clear': reset(); break;
        case 'open': await api.open(p); break;
        case 'configure': api.configureAi(); break;
        case 'profiles': await profiles(); break;
        case 'install': api.damaged ? await api.recover() : file.click(); break;
        case 'refresh':
          el.disabled=true;
          try { await api.refresh(); } finally { el.disabled=false; }
          break;
        case 'enable': case 'disable': await api.toggle(p.id,data.action==='enable'); break;
        case 'remove': await api.remove(p); break;
        case 'zoom':
          zoom.querySelector('img')?.remove();
          zoom.insertAdjacentHTML('beforeend',shot(p));
          zoom.showModal();
          break;
        case 'close': zoom.close(); break;
      }
    } catch(err) { api.toast(err.message); }
  };
  return render;
}
