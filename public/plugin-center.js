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

export function createCenter(root, api) {
  root.innerHTML = `<div class="pc-tools"><div class="pc-tabs"></div>
    <input type="search" placeholder="搜索插件" aria-label="搜索插件">
    <select aria-label="分类"><option>全部分类</option></select></div><div class="pc-grid"></div>`;
  const search = root.querySelector('input');
  const category = root.querySelector('select');
  for (const label of new Set([...catalog.map(p=>p.category),'本地'])) category.add(new Option(label));
  let filter = 0;
  const button = (text, run) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = text;
    el.onclick = run;
    return el;
  };
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = '.json';
  file.onchange = async () => {
    try {
      const item = file.files[0];
      if (!item) return;
      if (item.size > 65536) throw Error('扩展包不能超过 64 KB');
      const pkg = JSON.parse(await item.text());
      if (typeof pkg?.name !== 'string' || pkg.name.length > 36) throw Error('无效插件名称');
      if (confirm('安装本地插件「'+pkg.name+'」？\n仅提供文本页面、命令和独立设置。')) {
        await api.install(pkg);
      }
    } catch (e) { api.toast(e.message); }
    finally { file.value = ''; }
  };
  const toolbar = root.querySelector('.pc-tools');
  if (api.damaged) toolbar.append(button('备份并重置损坏的设置',api.recover));
  else toolbar.append(button('从文件安装',()=>file.click()));
  const render = () => {
    const packages = [...catalog.filter(p=>p.id!=='review'||api.desktop), ...api.local()];
    const tabs = root.querySelector('.pc-tabs');
    const list = root.querySelector('.pc-grid');
    const groups = [packages,packages.filter(p=>api.enabled(p.id)),packages.filter(p=>!api.enabled(p.id))];
    tabs.replaceChildren(...['全部','已启用','已停用'].map((name,i)=>{
      const tab = button(name+' '+groups[i].length,()=>{filter=i;render();});
      tab.setAttribute('aria-pressed',i===filter);
      return tab;
    }));
    list.replaceChildren();
    for (const p of groups[filter]) {
      if (category.selectedIndex && p.category!==category.value) continue;
      if (![p.name,p.description,p.category,p.id].join(' ').toLowerCase().includes(search.value.toLowerCase().trim())) continue;
      const card = document.createElement('article');
      const on = api.enabled(p.id);
      card.innerHTML = `<svg viewBox="0 0 24 24"><path d="${paths[p.id] || paths.files}"/></svg><div><strong></strong><p></p></div><footer></footer>`;
      card.querySelector('strong').textContent = p.name;
      card.querySelector('p').textContent = p.description;
      const actions = card.querySelector('footer');
      if (on && (p.view || p.local)) actions.append(button('打开',()=>api.open(p)));
      if (p.id === 'radar' && on && api.radarOffline()) card.querySelector('p').textContent = '未连接，启动 TrendRadar 后重新检测';
      if (p.local) actions.append(button('移除',()=>api.remove(p)));
      const toggle = button(on?'停用':'启用',()=>api.toggle(p.id,!on));
      toggle.ariaLabel = toggle.textContent + p.name;
      actions.append(toggle);
      list.append(card);
    }
    if (!list.childElementCount) list.textContent = '没有符合条件的插件';
  };
  search.oninput = category.onchange = render;
  return render;
}
