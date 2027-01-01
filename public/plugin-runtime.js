// A scope owns every contribution. Never hand a plugin the host's registry.
export function createRuntime({ timeout = 15000 } = {}) {
  const instances = new Map(), operations = new Map(), listeners = new Map();
  function stop(id) {
    const scope = instances.get(id);
    if (!scope) return;
    instances.delete(id);
    scope.controller.abort();
    for (const dispose of scope.cleanup.reverse()) {
      try { dispose(); } catch (error) { console.error(error); }
    }
  }
  function activate(id, load, host = {}) {
    if (instances.has(id)) return instances.get(id).ready;
    const scope = { controller: new AbortController(), cleanup: [] };
    instances.set(id, scope);
    const signal = scope.controller.signal;
    const own = dispose => {
      if (signal.aborted) { dispose(); return; }
      scope.cleanup.push(dispose);
    };
    const register = (key, fn) => {
      signal.throwIfAborted();
      const name = id + ':' + key;
      if (operations.has(name)) throw Error('重复注册 ' + name);
      operations.set(name, { scope, fn });
      own(() => operations.delete(name));
    };
    const on = (name, fn) => {
      signal.throwIfAborted();
      const group = listeners.get(name) || new Set();
      listeners.set(name, group);
      const invoke = () => { if (scope.active && !signal.aborted) return fn(); };
      group.add(invoke);
      own(() => { group.delete(invoke); if (!group.size) listeners.delete(name); });
    };
    let timer;
    const cancelled = new Promise((_,reject) => {
      timer = setTimeout(() => reject(Error('插件激活超时')),timeout);
      signal.addEventListener('abort', () => reject(signal.reason), {once:true});
    });
    const activation = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return load();
    }).then(async mod => {
      signal.throwIfAborted();
      const dispose = await mod.activate({ ...host, signal, own, register, on });
      if (typeof dispose === 'function') own(dispose);
      signal.throwIfAborted();
      scope.active = true;
    });
    scope.ready = Promise.race([activation, cancelled]).finally(() => clearTimeout(timer)).catch(error => {
      if (instances.get(id) === scope) stop(id);
      throw error;
    });
    return scope.ready;
  }
  return { activate, stop,
    stopAll() { for (const id of instances.keys()) stop(id); },
    async call(id, key, ...args) {
      const operation = operations.get(id + ':' + key);
      if (!operation?.scope.active) throw Error('功能未启用');
      const result = await operation.fn(...args);
      operation.scope.controller.signal.throwIfAborted();
      return result;
    },
    emit(name) {
      for (const fn of listeners.get(name) || []) {
        try { Promise.resolve(fn()).catch(console.error); } catch (err) { console.error(err); }
      }
    },
  };
}
