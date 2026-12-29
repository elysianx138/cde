<p align="center">
  <img src="assets/banner.svg" alt="CDE — Creator Development Environment" width="100%" />
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="#30-秒跑起来">快速开始</a> ·
  <a href="#插件规范">插件规范</a> ·
  <a href="#快捷键">快捷键</a> ·
  <a href="ARCHITECTURE.md">架构文档</a> ·
  <a href="LICENSE">MIT</a>
</p>

<br/>

程序员有 Zed、Cursor 和顺手的终端。
写作者手里却只有五个浏览器标签页、贴一次乱一次的排版，以及截图喂给 AI 的数据后台。

**CDE** 想把这张散落的桌子收在一起——**热点 → 风格 → 写作 → 分发 → 复盘**，全部躺在你自己的电脑里。不绑云端、不交密码，**也不用扔掉你本来就用顺手的工具**。

```text
  01 RADAR      TrendRadar / RSSHub / 任意 MCP
       │
  02 STYLE      profiles/ 里的纯 Markdown 风格卡
       │
  03 WRITE      实时高亮 MD、本地真实配图、手机预览
       │
  04 PUBLISH    doocs/md · doocs/cose · 自有脚本
       │
  05 REVIEW     c7s（公众号与 X 真实增量、长尾、MCP）
       └───────────────────────────────────── 回流给 01
```

---

## 30 秒跑起来

```bash
git clone https://github.com/elysianx138/cde.git
cd cde
npm start
```

浏览器打开 `http://127.0.0.1:8820`。**零 npm 依赖，只需要 Node.js ≥ 20。**

用 `CDE_WORKSPACE=/你的稿件目录` 可以随时换工作区。下面几个搭档按需启动，一个不开也能安心写稿：

| 搭档 | 默认端口 | 干什么 |
| :--- | :--- | :--- |
| [TrendRadar](https://github.com/sansan0/TrendRadar) | `:8080` | 35+ 平台热点雷达 + MCP |
| [doocs/md](https://github.com/doocs/md) | `:8800` | 手机排版与草稿交接 |
| [c7s](https://github.com/elysianx138/c7s) | `:8810` | 本地公众号 & 𝕏 数据复盘 + MCP |

---

## 快捷键

| 按键 | 作用 |
| :--- | :--- |
| `Ctrl / Cmd + K` | 命令面板（切视图、找稿件、执行动作） |
| `Ctrl / Cmd + J` | 呼出 / 收起 AI 对话抽屉（Gemini / Antigravity） |
| `Ctrl / Cmd + P` | 开关手机预览（直接渲染本地历史配图） |
| `Ctrl / Cmd + B` | 收起 / 展开稿件列表 |
| `Ctrl / Cmd + S` | 保存 |
| `1` – `6` | 非输入态秒切视图 |

---

## 插件规范

内核不写死任何平台。想接新工具，往 `plugins/` 丢一个清单就行：

```json
{
  "id": "c7s-analytics",
  "name": "c7s Creator Analytics",
  "slot": "analytics",
  "transport": "mcp",
  "mcp": { "command": "npx", "args": ["-y", "@elysianx/c7s"] },
  "ui": { "tabTitle": "复盘", "url": "http://127.0.0.1:8810" },
  "hooks": { "before_topic": ["get_account_overview", "get_recent_movers"] }
}
```

支持的插槽：`radar` · `style` · `agent` · `publish` · `analytics`。
跑 `npm test` 会自动校验所有插件契约、路径安全与素材完整性。

---

## 路线图

- **`v0.1`（当前）** — 零依赖内核、52px 图标导轨、Swiss 细线网格、实时语法高亮 Markdown、本地真实配图预览、`Ctrl+K` 命令面板、`TrendRadar` 插槽、CI 与分支保护。
- **`v0.2`** — 在抽屉里直连本机 CLI Agent（优先 **Gemini / Antigravity**）流式对话，自动挂载 MCP。
- **`v0.3`** — 统一工程单 `project.json`，同时管住 **图文 + 视频** 多平台分发（吸收 [mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian) 的优秀设计）。
- **`v1.0`** — 可选桌面壳（Tauri / Electron），内嵌 Webview，不装命令行也能双击即用。

---

## 致谢

灵感与生态来自 [TrendRadar](https://github.com/sansan0/TrendRadar)、[doocs/md](https://github.com/doocs/md)、[doocs/cose](https://github.com/doocs/cose)、[mdldm-maitian](https://github.com/CzzzzzzJ/mdldm-maitian)、[Zed](https://zed.dev) 与 [Ulysses](https://ulysses.app)。

MIT © [elysianx138](LICENSE)
