const PLATFORM_ICONS = {
  baijiahao: 'baijiahao.ico',
  csdn: 'csdn.ico',
  juejin: 'juejin.png',
  sohu: 'sohu.png',
  toutiao: 'toutiao.png',
  wangyihao: 'wangyihao.png',
  wechat: 'wechat.png',
  xiaohongshu: 'xiaohongshu.ico',
  zhihu: 'zhihu.png',
  x: 'x.svg',
};

export function platformIconPath(id) {
  return Object.hasOwn(PLATFORM_ICONS, id) ? '/assets/platforms/' + PLATFORM_ICONS[id] : '';
}
