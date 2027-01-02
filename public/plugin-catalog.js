// Stable contribution ids; the order of visible buttons never assigns shortcuts.
// Only this bundled catalog can grant the official badge or provide an image.
export const catalog = [
  {
    id:'ai', name:'AI 创作助手', category:'写作编辑', view:'agents', key:'6', shortcut:'Ctrl J',
    manifests:['agent-gemini','cde-agent-native'], featured:true, preview:'ai',
    description:'和 AI 一起想标题、改段落、润色全文',
    features:['引用当前稿件或一段选文，让 AI 围绕原文回答。','逐处查看修改建议，接受后才写入原稿。','回到之前的对话，接着讨论同一篇文章。'],
    guide:'打开一篇稿件，按 Ctrl J 呼出助手。选中文字后按 Ctrl K，输入想怎么改。首次使用前需在电脑上配置可用的 AI 助手。',
    access:'你提交的内容和引用会交给所选 AI 助手处理。', keywords:'聊天 改稿 对话 智能体',
  },
  {
    id:'review', name:'公众号复盘', category:'数据复盘', view:'review', key:'4',
    manifests:['cde-analytics-native'], featured:true, preview:'review', logo:'review-logo',
    description:'对比阅读量和完读率，发现好选题',
    features:['查看阅读量、互动和完读率的变化。','勾选多篇文章，对比不同选题的表现。','关联原稿，或将选中的统计交给 AI 分析。'],
    guide:'点击「同步」并登录微信公众号。同步完成后，选择时间范围，点击图表中的文章查看详情。',
    access:'通过桌面端的公众号登录会话读取统计，按工作区保存复盘记录。', keywords:'微信 阅读 粉丝 收益 数据分析',
  },
  {
    id:'publish', name:'多平台发布', category:'内容分发',
    manifests:['cde-publish-native','doocs-cose','doocs-md'], featured:true, preview:'publish',
    description:'一次排版，发布到多个平台',
    features:['按平台预览文章、图片和代码块的排版。','一次选择多个平台，分别查看处理进度。','将稿件填入支持的平台，在平台后台核对后发布。'],
    guide:'打开稿件，点击右上角「发布」，选择目标平台并按提示登录。确认标题、封面和正文后再提交。',
    access:'读取当前稿件、配图和所选平台的登录状态。', keywords:'同步 分发 微信 知乎 排版',
  },
  {
    id:'editor', name:'写作编辑器', category:'写作编辑', view:'write', key:'1', preview:'editor',
    description:'边写边看排版，随时切换源码',
    features:['用标题、引用、列表和代码块组织文章。','拖入或粘贴图片，把配图保存在稿件旁。','切换实时排版和源码，内容保持一致。'],
    guide:'新建或打开稿件，直接输入正文。按 Ctrl E 切换编辑模式，按 Ctrl S 保存。',
    access:'读写当前工作区的稿件和配图。', keywords:'Markdown 预览 编辑',
  },
  {
    id:'files', name:'稿件管理', category:'写作编辑', shortcut:'Ctrl B', preview:'files',
    description:'按文件夹整理草稿和待发文章',
    features:['按文件夹浏览稿件，拖动文章调整归类。','通过标题检索稿件，按写作状态筛选。'],
    guide:'在写作页左侧新建文件夹，把文章拖入其中。按 Ctrl B 展开或收起列表。',
    access:'管理当前工作区内的稿件与文件夹。', keywords:'文件树 搜索 归档',
  },
  {
    id:'style', name:'写作风格', category:'写作编辑', manifests:['style-local'],
    description:'让 AI 改稿时沿用你的写作习惯',
    features:['给常用的语气、措辞和段落长度定下规则。','每次请求 AI 改稿时自动附上首份规范的开头。'],
    guide:'在工作区根目录创建「文章接手文档.md」，写下偏好。也可以在 profiles 文件夹放入 Markdown 规范。优先读取根目录的文档，每次使用前 600 个字符。',
    access:'读取写作规范，随请求交给所选 AI 助手。', keywords:'文风 语气 规范',
  },
  {
    id:'radar', name:'热点发现', category:'灵感选题', view:'radar', key:'2', manifests:['trendradar'], logo:'radar-logo',
    description:'浏览热点看板，捕捉适合自己的话题',
    features:['在工作区查看已连接的热点看板。','把感兴趣的话题和正在写的稿件放在同一个工作台。'],
    guide:'先在电脑上启动 TrendRadar 的网页服务，再点「重新检测」。连接成功后即可打开看板。',
    access:'加载已配置的 TrendRadar 页面。', keywords:'TrendRadar 热榜 趋势',
  },
  {
    id:'calendar', name:'创作日历', category:'实用工具', view:'calendar', key:'3', preview:'calendar',
    description:'按日期回看这个月写过的文章',
    features:['按稿件最后修改的日期排列本月文章。','点击日历上的标题，直接回到原稿。'],
    guide:'打开日历，找到想回看的日期，点击当天列出的文章。打开原稿需要启用写作编辑器。',
    access:'读取工作区的稿件标题和修改日期。', keywords:'月份 时间',
  },
  {
    id:'profile', name:'创作足迹', category:'数据复盘', view:'profile', key:'8', preview:'profile',
    description:'用热力图回顾一年的写作节奏',
    features:['从方格颜色看出哪些日子修改的文章更多。','点击日期，查看当天的稿件和字数。'],
    guide:'选择热力图中的方格查看明细。统计按每篇稿件最后一次修改的日期计算。',
    access:'读取稿件标题、字数和修改日期。', keywords:'热力图 我的 统计',
  },
  {
    id:'browser', name:'内置浏览器', category:'实用工具', view:'browser', key:'7', preview:'browser',
    description:'查找资料，直达各平台后台',
    features:['从常用平台入口进入发文后台。','在桌面端切换多个网页标签，与发布功能共用登录状态。'],
    guide:'输入网址或搜索词后回车。网页版 CDE 会在新标签页中打开链接。',
    access:'桌面端与多平台发布共用平台登录会话。', keywords:'网页 搜索 登录',
  },
].map(p => ({manifests:[], ...p}));
export const owners = new Map(catalog.flatMap(p => p.manifests.map(m => [m,p.id])));
export const viewOwners = new Map([...catalog.filter(p => p.view).map(p => [p.view,p.id]), ['chat','ai']]);
export const shortcuts = new Map([...catalog.filter(p => p.key).map(p => [p.key,p.view]), ['5','plugins']]);
