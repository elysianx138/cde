// Untrusted packages supply data only. All controls belong to the host.
export function activate({pkg, read, save, own, register, signal}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'local-plugin';
  const add = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    dialog.append(el);
    return el;
  };
  add('h2', pkg.name);
  const frame = add('iframe','');
  frame.setAttribute('sandbox','');
  frame.title = pkg.name;
  const fields = pkg.settings.map(({key,label,value}) => {
    const input = document.createElement('input');
    input.maxLength = 256;
    add('label',label).append(input);
    return {input,key,value};
  });
  function draw() {
    const values = new Map(fields.map(({key,input}) => [key,input.value]));
    const text = document.createElement('pre');
    text.textContent = pkg.page.replace(/\{\{([a-z][a-z0-9-]*)\}\}/g, (_, key) => values.get(key) ?? '');
    text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;font:15px/1.75 system-ui';
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';base-uri 'none';form-action 'none'">` + text.outerHTML;
  }
  dialog.oninput = draw;
  if (fields.length) add('button','保存设置').onclick = async () => {
    const ok = await save(Object.fromEntries(fields.map(({key,input})=>[key,input.value])));
    if (ok && !signal.aborted) dialog.close();
  };
  add('button','关闭').onclick = () => dialog.close();
  document.body.append(dialog);
  own(() => dialog.remove());
  register('show', () => {
    const stored = read();
    for (const {input,key,value} of fields) input.value = Object.hasOwn(stored,key) ? stored[key] : value;
    draw();
    dialog.showModal();
  });
}
