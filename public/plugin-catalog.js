// Stable contribution ids; the order of visible buttons never assigns shortcuts.
export const catalog = [
  ['editor','Markdown 编辑器','创作','实时预览、源码编辑和逐处审阅','write','1'],
  ['files','文件树','创作','按文件夹管理工作区里的稿件'],
  ['profile','创作热力图','数据','查看过去一年的稿件修改记录','profile','8'],
  ['calendar','创作日历','创作','按日期浏览本月修改的稿件','calendar','3'],
  ['radar','TrendRadar','选题','浏览已连接的热点看板','radar','2',['trendradar']],
  ['style','写作风格','创作','让 AI 参考工作区的写作规范',null,null,['style-local']],
  ['review','公众号复盘','数据','比较文章表现、读者画像和收益','review','4',['cde-analytics-native']],
  ['browser','浏览器','工具','在工作区打开网页和平台后台','browser','7'],
  ['publish','多平台分发','分发','预览平台排版并填入发文窗口',null,null,['cde-publish-native','doocs-cose','doocs-md']],
  ['ai','AI 创作助手','创作','对话、引用稿件和审阅修改','agents','6',['agent-gemini','cde-agent-native']],
].map(([id,name,category,description,view,key,manifests=[]]) => ({id,name,category,description,view,key,manifests}));
export const owners = new Map(catalog.flatMap(p => p.manifests.map(m => [m,p.id])));
export const viewOwners = new Map([...catalog.filter(p => p.view).map(p => [p.view,p.id]), ['chat','ai']]);
export const shortcuts = new Map([...catalog.filter(p => p.key).map(p => [p.key,p.view]), ['5','plugins']]);
