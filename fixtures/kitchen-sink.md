# CDE 跨平台排版基准测试稿（Acid Test）

###### 覆盖所有常用 Markdown 语法、边界字符与本地插图，用于多平台兼容性实测与规则回归校验

写一篇文章只需一遍，但分发到不同平台时，最容易在细节处崩坏：这里包含 **加粗文本**、**含星号公式 2 * 3 = 6**、*斜体强调*、~~删除线~~、`行内代码`、[普通外链](https://github.com/doocs/cose)，以及带括号的 [维基百科链接](https://en.wikipedia.org/wiki/Graceful_degradation)。

## 一、连续多级标题与引用测试

### 1.1 子标题紧接上级标题

#### 1.1.1 四级标题验证

> 一份好的跨平台排版协议，核心不是为每个平台手写一套重复代码，
> 而是把「平台能力边界」声明清楚，再由统一引擎自动完成优雅降级。

## 二、列表与表格

- 无序列表项一：验证项目符号与行内 **加粗** 保留
- 无序列表项二：验证 [链接降级](https://www.caniemail.com/) 行为

1. 有序步骤一：加载本测试稿
2. 有序步骤二：同步或粘贴至目标平台核对
3. 有序步骤三：将实测崩坏项记入 `protocols/<id>.json` 并跑 `npm test`

| 元素类型 | 公众号预期 | 弱清洗平台降级预期 |
| :--- | :--- | :--- |
| `<section>` 外壳 | 保留内联样式 | 扁平化去掉外壳 |
| 外部链接 | 转为文末脚注 | 保留纯文本或脚注 |
| 复杂表格 | 保留网格线 | 保留或降级为文本行 |

## 三、代码块与特殊围栏

```js title="compile.mjs"
export function greet(name) {
  const msg = `Hello, ${name}`;

  return msg;
}
```

~~~text
Tilde fence block with an internal blank line.

Second line stays inside the same block.
~~~

## 四、本地插图与图注

【此处插入图片：基准测试配图】

---

## 五、中英混排长段分页与切分压力测试

Single-source publishing separates semantic structure from target presentation. Every platform sanitizer enforces its own allowlist. When rules change, running the Acid Test catches regressions immediately across every configured channel.

当一段中文超过两百字时，小红书卡片必须自动分页而不是被裁切掉底部文字，𝕏 Thread 必须严格控制在两百八十加权字符以内并保留英文句间空格，公众号与图文平台则应维持清爽的段落节奏、清晰的小节标题层级、以及不泄露本机回环地址的安全图片占位提示。
