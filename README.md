# AI 与技术笔记

中文 Astro 静态学习网站。顶部展示已发布的系列，每个系列可收录多个专题与独立笔记。「Agent 开发」下设「DeepSeek Harness - Cordis 入门」（一篇导读和十二课）与「DeepSeek Harness - LobsterAI 实战」两个专题。

## 本地使用

建议使用 Node.js 22.11 或更新的 22、24 LTS 版本。打开仓库目录后，在终端执行以下命令。

```sh
npm ci
npm run dev
```

打开终端显示的本地地址，通常为 http://localhost:4321/ 。按 Ctrl+C 停止。运行 `npm run verify` 构建并检查链接与索引，再用 `npm run preview` 预览 dist 目录。运行 `npm run snapshot` 生成可直接打开的离线文件 `.preview/index.html`。若添加新的本地图片等资源，请同步扩展快照脚本。

## 继续写笔记

用 VS Code 或 Obsidian 打开 src/notes，在该目录直接新建 agent-loop.md。文件名使用小写英文字母、数字和连字符，以后尽量不要改名，网址由文件名生成。

```markdown
---
title: "理解 Agent Loop"
description: "一次对话中的模型调用与工具返回"
date: "2026-12-21"
series: agent
tags: ["Agent", "工具调用"]
draft: true
---

## 问题

正文从这里开始。
```

- `series` 填写所属系列的 ID。独立笔记只需要指定系列。
- 专题文章还需填写 `topic` 和 `lesson`。例如 `topic: deepseek-harness`、`lesson: 1`。可选的 `shortTitle` 用于系列目录，`subtitle` 为文章页英文副标题。示例见 `src/notes/harness-01.md`。
- 新系列和专题在 `src/lib/site.ts` 配置。专题的 `id` 决定独立网址，`series` 指定父系列，导读文章使用 `lesson: 0`，`stages` 按每阶段第一课的序号升序填写，从 1 开始。
- 只有显式设置 `draft: false` 的文章才会进入网站、搜索和归档。日期使用带引号的 YYYY-MM-DD，仅用于内部排序。二级和三级标题生成本页目录。公开图片可放在 public/images 中，在文章里使用 `![图片描述](/images/example.webp)`。

| series | 系列 |
| --- | --- |
| llm | 大模型原理 |
| agent | Agent 开发 |
| papers | 论文研读 |
| engineering | 工程实践 |

草稿仍会进入 Git 仓库，public 下的资源会全部公开。私密内容请另存到项目外。搜索在本地浏览器中进行，索引包含全部公开笔记的文本。

## 修改个人信息

- `src/lib/site.ts` 管理作者、简介、GitHub 链接、系列和专题。
- 首页按系列展示，已有公开文章的系列可点击进入，其他系列列在「计划中的系列」。系列总览 `/topics/`、系列页 `/topics/agent/`、专题目录 `/deepseek-harness/` 和 `/lobsterai-practice/`、笔记归档 `/archive/` 和关于我 `/about/` 均为独立静态页面。旧首页锚点会自动跳转到相应页面。
- `src/pages/notes/[slug].astro` 是文章模板。`src/styles/reading.css` 控制阅读排版，`src/lib/reader.js` 负责进度、目录、示例和代码复制。
- `src/styles/site.css` 控制全站配色与布局，`src/styles/home.css` 控制首页。站点使用系统字体。首页 Agent 开发系列的分层示意图由 `src/components/Layers.astro` 绘制。
- 按 ⌘ K 或 Ctrl K 打开搜索，方向键选择，回车打开，Esc 关闭。

## 自动发布

维护公开仓库 `moliq1/moliq1.github.io` 的 `main` 分支。每次推送分别触发两个独立的发布流程。

- EdgeOne 读取 `edgeone.json`，保持根路径构建。中国大陆网络使用默认域名时需要控制台生成的三小时预览链接。
- GitHub Actions 验证网站，按仓库名称计算 Pages 部署路径，并通过官方 Pages artifact 自动发布。仓库 Pages 设置应选择 GitHub Actions。
- 正式站点为 [moliq1.github.io](https://moliq1.github.io/) 。

不需要跨仓库令牌或另外的发布仓库。公开仓库的源码、草稿及 Git 历史均可被他人查看。私密笔记、凭据与本地环境配置请存放在仓库外；`draft: true` 只影响网站构建。

[EdgeOne 预览规则](https://makers.edgeone.link/document/domain-overview)
