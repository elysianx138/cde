export function activate({register, own, root}) {
  own(() => root.replaceChildren());
  register('show', plugin => {
    if (!plugin?.online || !plugin.ui?.url) {
      root.textContent = '未连接 TrendRadar。启动服务后，点击重新检测。';
      return;
    }
    const url = new URL(plugin.ui.url);
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('无效的热点服务地址');
    const frame = document.createElement('iframe');
    frame.title = 'TrendRadar';
    frame.src = url.href;
    root.replaceChildren(frame);
  });
}
