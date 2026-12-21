# Mo Notes

一个以中文写作为主的 Astro 静态网站，涵盖大模型原理、Agent 开发、论文研读和工程实践。Agent 开发专题收录两篇 Cordis 学习笔记。无广告、统计脚本或第三方字体请求。

## 本地使用

只想看设计时，直接在桌面浏览器中打开随附的 Mo-Notes.html 即可。它默认打开第一课，支持回到首页、站内搜索、两课切换及交互示例。修改源码后需重新生成快照。

编辑和预览时，用 VS Code 打开包含 package.json 的 mo-notes 目录。在终端执行以下命令。推荐使用 Node.js 22.11 或更新的 22、24 LTS 版本。安装依赖需要联网。

```sh
npm ci
npm run dev
```

打开终端显示的 Local 地址，通常为 http://localhost:4321/ 。按 Ctrl+C 停止。用 npm run verify 构建并检查链接和索引，再用 npm run preview 预览 dist 目录。运行 `npm run snapshot` 可生成 `.preview/Mo-Notes.html`。若添加本地图片等新资源，请同步扩展快照脚本以便离线查看。

## 继续写笔记

用 VS Code 或 Obsidian 打开 src/notes，在该目录直接新建 agent-loop.md。文件名使用小写英文字母、数字和连字符，以后尽量不要改名，网址由文件名生成。

```markdown
---
title: "理解 Agent Loop"
description: "一次对话中的模型调用与工具返回"
date: "2026-12-21"
topic: agent
tags: ["Agent", "工具调用"]
draft: true
---

## 问题

正文从这里开始。
```

同一专题的连载可参考 `src/notes/cordis-01.md` 和 `src/notes/cordis-02.md`，填写相同的 `series` 名称和从 1 开始的 `lesson` 序号。普通文章可同时省略这两个字段。

只有显式设置 `draft: false` 才会生成文章并进入首页、搜索和归档。日期用带引号的 YYYY-MM-DD。二级和三级标题生成右侧目录。建议使用标准 Markdown 链接。公开图片可放在 public/images 中，在文章里使用 `![图片描述](/images/example.webp)`。

| topic | 专题 |
| --- | --- |
| llm | 大模型原理 |
| agent | Agent 开发 |
| papers | 论文研读 |
| engineering | 工程实践 |

草稿仍会进入 Git 仓库，public 下的资源会全部公开。私密内容请另存到项目外。搜索在本地浏览器中进行，索引包含全部公开笔记的文本。

## 修改个人信息

- src/lib/site.ts 控制站名、作者、简介、GitHub 链接和专题。
- src/pages/index.astro 包含首页与关于我的文案。页面使用 #topics、#archive、#archive/agent 和 #about 等锚点，支持浏览器前进后退。
- src/pages/notes/[slug].astro 是独立文章模板。src/styles/reading.css 控制文章样式，src/lib/reader.js 负责阅读进度、字号、示例和代码复制。
- src/styles/site.css 控制颜色与布局。标题字体为 Noto Serif CJK SC 字形子集，授权附在 public/font-license.txt，其他文字使用系统字体。
- src/lib/terrain.js 控制首页曲面。可暂停，遵循系统减少动态效果偏好。
- 按 ⌘ K 或 Ctrl K 打开搜索，方向键选择，回车打开，Esc 关闭。

## 自动发布

维护公开仓库 `moliq1/moliq1.github.io` 的 `main` 分支。每次推送分别触发两个独立的发布流程。

- EdgeOne 读取 `edgeone.json`，保持根路径构建。中国大陆网络使用默认域名时需要控制台生成的三小时预览链接。
- GitHub Actions 验证网站，按仓库名称计算 Pages 部署路径，并通过官方 Pages artifact 自动发布。仓库 Pages 设置应选择 GitHub Actions。
- 正式站点为 [Mo Notes](https://moliq1.github.io/) 。

不需要跨仓库令牌或另外的发布仓库。公开仓库的源码、草稿及 Git 历史均可被他人查看。私密笔记、凭据与本地环境配置请存放在仓库外；`draft: true` 只影响网站构建。

[EdgeOne 预览规则](https://makers.edgeone.link/document/domain-overview)
