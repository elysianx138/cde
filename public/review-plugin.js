import { queryReport, parseQuery, reviewTool } from './review-query.js';

export function activate({register, own, signal, desktop, root, ui, enabled}) {
  register('tool', () => reviewTool);
  register('parse', parseQuery);
  register('query', async query => queryReport(await desktop.wechatReport(), query,
    localStorage.getItem('c7s-privacy') === 'on'));
  let mounting;
  register('show', () => mounting ??= show().catch(error => { mounting = null; throw error; }));
  async function show() {
    const [{mount}, initial] = await Promise.all([import('./vendor/review.js'), desktop.reviewMetadata()]);
    signal.throwIfAborted();
    let meta = initial;
    root.replaceChildren();
    own(() => root.replaceWith(root.cloneNode(false)));
    mount(root, {
      ...ui,
      bridge: {
        wechatReport(refresh) { signal.throwIfAborted(); return desktop.wechatReport(refresh); },
        reviewMetadata(change) { signal.throwIfAborted(); return desktop.reviewMetadata(change); },
      },
      editor:enabled('editor'), browser:enabled('browser'),
      drafts: () => enabled('editor') ? ui.drafts() : [],
      binding: (mock,id) => meta.bindings[mock + ':' + id],
      bind: async (mock,id,slug) => {
        signal.throwIfAborted();
        try { meta = await desktop.reviewMetadata({kind:'bindings', id:mock + ':' + id, value:slug}); }
        catch { if (!signal.aborted) ui.toast('原稿关联保存失败'); }
      },
    });
  }
}
