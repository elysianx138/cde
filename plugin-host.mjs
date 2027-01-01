import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { catalog } from './public/plugin-catalog.js';

const validText = (x, n) => typeof x === 'string' && x.trim() && x.length <= n;
const only = (obj, names) => obj && typeof obj === 'object' && !Array.isArray(obj)
  && Object.keys(obj).every(k => names.includes(k));

export function validatePackage(p) {
  if (!only(p,['id','format','name','description','command','page','settings']) ||
      p.format !== 1 || !validText(p.id,48) || !/^local\.[a-z][a-z0-9-]*$/.test(p.id) ||
      !validText(p.name,36) || !validText(p.description,120) || !validText(p.command,48) ||
      !validText(p.page,8000) || !Array.isArray(p.settings) || p.settings.length > 10 ||
      !p.settings.every(s => only(s,['key','label','value']) && validText(s.key,24) &&
        /^[a-z][a-z0-9-]*$/.test(s.key) && validText(s.label,36) &&
        typeof s.value === 'string' && s.value.length <= 256) ||
      new Set(p.settings.map(s => s.key)).size !== p.settings.length) throw Error('不支持的扩展格式或权限');
  return p;
}

export function createPluginHost(dir, safeJoin, onChange) {
  const file = () => safeJoin(dir,'extensions.json');
  let config = { disabled:[], packages:[], storage:{} };
  let damaged = false;
  try {
    if (fs.existsSync(file())) {
      const saved = JSON.parse(fs.readFileSync(file(),'utf8'));
      if (!Array.isArray(saved.disabled) || !saved.storage || typeof saved.storage !== 'object' || Array.isArray(saved.storage) || !Array.isArray(saved.packages)) throw Error();
      saved.packages.forEach(validatePackage);
      if (!saved.disabled.every(id => typeof id === 'string')) throw Error();
      config = saved;
    }
  } catch {
    damaged = true;
    config.disabled = catalog.map(p => p.id);
  }
  const enabled = id => !config.disabled.includes(id);
  function update(change) {
    if (damaged && change?.action !== 'recover') throw Error('插件设置损坏，已进入安全模式');
    const {id, action} = change;
    const next = structuredClone(config);
    const local = next.packages.find(p => p.id === id);
    const known = local || catalog.some(p => p.id === id);
    if (action === 'recover' && damaged) {
      fs.copyFileSync(file(),safeJoin(dir,randomUUID()+'.bak'),fs.constants.COPYFILE_EXCL);
      next.disabled = [];
    } else if (action === 'install') {
      const pkg = validatePackage(change.package);
      if (Buffer.byteLength(JSON.stringify(pkg)) > 65536) throw Error('扩展包过大');
      if (known || pkg.id !== id || next.packages.length >= 64) throw Error('扩展已存在或数量达到上限');
      next.packages.push(pkg);
    } else if (action === 'remove' && local) {
      next.packages = next.packages.filter(p => p.id !== id);
      delete next.storage[id];
      next.disabled = next.disabled.filter(key => key !== id);
    } else if (action === 'save' && local && enabled(id)) {
      const keys = local.settings.map(s => s.key);
      if (!only(change.values,keys) || !keys.every(key => typeof change.values[key] === 'string' &&
          change.values[key].length <= 256)) throw Error('无效设置');
      next.storage[id] = change.values;
    } else if (action === 'toggle' && known && typeof change.enabled === 'boolean') {
      next.disabled = next.disabled.filter(key => key !== id);
      if (!change.enabled) next.disabled.push(id);
    } else throw Error('无效操作');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const temp = safeJoin(dir, randomUUID()+'.tmp');
    fs.writeFileSync(temp, JSON.stringify(next), {flag:'wx',mode:0o600});
    fs.renameSync(temp,file());
    config = next;
    damaged = false;
    if (action === 'recover') return onChange(null,true,next.disabled);
    if (action === 'toggle' && !local) return onChange(id,enabled(id),next.disabled);
  }
  const snapshot = () => structuredClone({...config,damaged});
  return {enabled,update,snapshot};
}
