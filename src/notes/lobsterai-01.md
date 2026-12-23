---
title: "初识 LobsterAI"
date: "2026-12-22"
description: "认识网易有道的开源桌面 Agent，从产品能力、架构、Cordis Bundle 和渐进式工具披露理解如何基于 DeepSeek Harness 开发实际应用。"
series: agent
topic: lobsterai-practice
lesson: 0
subtitle: "From DeepSeek Harness to a Desktop Agent"
tags: [LobsterAI, DeepSeek Harness, Cordis, Agent, 工程实践]
draft: false
---

[LobsterAI](https://github.com/netease-youdao/LobsterAI) 是网易有道推出的开源、本地优先（Local-first）通用桌面 AI Agent。

它不只是一个大模型聊天客户端，而是一个能够使用工具、读取和修改本地文件、编辑 Office 文档、控制浏览器与桌面，并通过手机远程派发任务的个人 AI 助手。产品定位更接近 Claude Cowork、OpenClaw 与本地 Office 工作台的结合，而不是一个专门面向写代码的 Coding Agent。

**这个项目尤其值得学习的地方，是它采用 DeepSeek Harness（DSH）作为底层 Agent Runtime，通过 Cordis 插件扩展成自己的完整产品。** 学过 Harness 内部原理之后，可以借它理解实际产品怎样复用、裁剪、替换和扩展底层能力，而不必从零实现一套 Agent 框架。

| 项目 | 信息 |
| --- | --- |
| 开源仓库 | [netease-youdao/LobsterAI](https://github.com/netease-youdao/LobsterAI) |
| 开源协议 | [MIT](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/LICENSE) |
| 主要语言 | TypeScript / JavaScript |
| Agent Runtime | [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) |
| 源码声明的 DSH 版本 | `0.3.0-rc.3`，见 `package.json` |
| 桌面平台 | macOS / Windows |
| 移动平台 | iOS / Android / HarmonyOS |
| 最新版本、Stars、Forks | 以 [GitHub 仓库](https://github.com/netease-youdao/LobsterAI) 实时数据为准 |

本文以仓库提交 [`dca7079`](https://github.com/netease-youdao/LobsterAI/commit/dca7079b85ad749b90d24ddbd526d1ed111640dc) 的 README、配置和相关源码为观察基准，图示是便于理解的简化，不是源码逐行复刻或性能测试。

## LobsterAI 能做什么？

### Office 原生协作

在应用内创建、打开和编辑 Word、Excel、PPT；Agent 与用户能够协作修改产物，而不仅是在聊天结束后下载一个文件。网页、HTML、SVG、PDF、图表、图片、视频和代码等产物也能集中预览。

### Browser Use / Computer Use

Agent 可以操控内置浏览器、联网搜索、执行终端命令、操作本地文件以及在受支持的系统上操作桌面 GUI 应用。对需要权限的操作，可以结合会话权限预设与交互审批。

### 定时任务

使用 SQLite 调度器执行周期性任务，例如每日收集新闻、项目巡检、数据监控和生成周报。可以保留运行记录，并把结果推送到 IM 渠道。

### 手机远程控制

电脑承担实际本地执行，移动端可以派发任务、查看流式进度、处理审批以及查看和下载产物。原生客户端涵盖 iOS、Android 与 HarmonyOS；远程连接仍需要相应的后端及授权机制。

### Skills、MCP 与插件生态

可以安装岗位套件、内置或自定义 Skill，配置 MCP Server，以及安装、启停 DSH 插件。还可以创建不同角色的 Agent，让它们使用不同模型、工作区、Skills 和人设。

| 功能 | 具体能力 |
| --- | --- |
| Multi-Agent | 多 Agent、子 Agent、跨 Agent 委派 |
| Memory | 本地 Markdown 持久化记忆、每日笔记 |
| Context | 上下文压缩、会话分叉 |
| IM 接入 | 微信、企业微信、飞书、钉钉、QQ、Telegram、Discord |
| 内容创作 | 图片、PPT、Remotion 视频 |
| 模型接入 | DeepSeek、OpenAI、Claude、Gemini、Qwen、Ollama 等 |
| 权限管理 | 只读、工作区写入、完全访问及交互审批 |
| 产物管理 | HTML、SVG、PDF、Office、代码、图表 |

产品界面可参考上游官方截图：[桌面工作台](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/docs/res/screenshots/hero-zh.png)、[Office 编辑](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/docs/res/screenshots/office-zh.png)、[技能与套件](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/docs/res/screenshots/kits-zh.png)、[定时任务](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/docs/res/screenshots/scheduled-tasks-zh.png)、[移动端](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/docs/res/screenshots/mobile-showcase-zh.png)。更多功能和使用示例见 [中文 README](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/README_zh.md)。

## 整体架构

LobsterAI 没有重新实现完整的 Agent Harness，而是把已有 DeepSeek Harness 嵌入桌面应用，通过 Cordis Bundle 注入自己的产品能力。

<figure class="hx"><figcaption>LobsterAI 整体架构（简化）</figcaption><div class="hx-map"><div><span>桌面端<small>Electron / React</small></span><span>移动端<small>iOS / Android / HarmonyOS</small></span><span>IM 渠道<small>微信 / 飞书 / 钉钉等</small></span></div><div><span>LobsterAI 产品层 · Cowork<small>会话 UI、Office 编辑、定时任务、权限审批、SQLite、远程同步</small></span></div><div><span>DeepSeek Harness Runtime<small>会话控制、配置与事件</small></span></div><div><span>Cordis Host Bundle<small>Model Bridge、Host Tools、Approval Guard、Persona Scope、Tool Disclosure、Agent Delegation</small></span><span>Cordis Channels Bundle<small>IM 渠道接口、驱动与斜杠命令</small></span></div><div><span>DSH 核心能力<small>Agent Loop / Context / Session / Tool Runtime / Streaming / Compaction</small></span></div><div><span>Cordis Framework<small>Context / Plugin / Service / Event / Lifecycle</small></span></div><div><span>LLM<small>DeepSeek / Qwen / GPT / Ollama</small></span><span>执行环境<small>Shell / File / Browser / Office / MCP / GUI</small></span></div></div></figure>

需要区分三层责任：

- **产品层 Cowork**：Electron 主进程负责会话、消息、用户配置、权限入口、文件与 Office 预览、SQLite 调度、浏览器及远程同步。渲染进程通过 preload IPC 与主进程交互。
- **Harness 运行时**：复用 DSH 的模型接口、Agent Loop、工具运行机制、会话、上下文、流式事件等能力；自己的 Host Bundle 和 Channel Bundle 与 DSH 配合。
- **Cordis 框架**：组织插件、服务依赖、作用域、事件与生命周期，让 Runtime 可以按产品需求组合。它不是 LLM，也不是整个 Agent Loop。

图中分层表示依赖与职责，并不意味着所有通信都严格逐层转发。例如移动端通过 HTTPS / WebSocket 与宿主产品层同步，IM 渠道由相应 Bundle 驱动。

| 模块 | 技术 |
| --- | --- |
| 桌面端 | Electron |
| 前端 | React + Redux + Tailwind CSS |
| 后端 | Node.js + TypeScript |
| Agent Runtime | DeepSeek Harness |
| 插件框架 | Cordis |
| 数据库 | SQLite |
| 浏览器控制相关依赖 | Playwright Core |
| Excel 编辑器 | Univer |
| Word 编辑器 | docx-editor |
| iOS | SwiftUI |
| Android | Kotlin + Jetpack Compose |
| HarmonyOS | ArkTS + ArkUI |
| 跨端通信 | HTTPS + WebSocket |

## 如何利用 Cordis 构建 Agent 产品？

### 不需要重新实现 Agent Loop

真正的 Agent 不只是一个调用模型的循环。同样需要工具运行、上下文预算、会话持久化、错误处理、取消、流式事件、安全控制等基础能力。基于成熟 Harness 开发时，这些往往可以复用。

<figure class="hx"><figcaption>传统自研与基于 Harness 开发</figcaption><div class="hx-map"><div><span>传统自研方式<small>自己的应用</small></span><span>LobsterAI 的方式<small>自己的应用</small></span></div><div><span>重复构建基础设施<small>自行实现 Agent Loop、Tool Runtime、Context、Session、Memory</small></span><span>自研 Cordis Bundle<small>模型、权限、工具、人设、IM、Office 等产品能力</small></span></div><div><span>全部由应用维护<small>修复、升级、兼容测试</small></span><span>复用 DSH Runtime<small>Agent Loop / Tools / Context / Session / Streaming / Compaction</small></span></div></div></figure>

LobsterAI 的 `package.json` 中通过专门的 `dsh` 字段锁定运行时版本：

```json
{
  "dsh": {
    "version": "0.3.0-rc.3",
    "npm": "@deepseek-ai/dsh",
    "pnpm": "11.28.5"
  }
}
```

这是 [package.json](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/package.json) 的节选，省略了其他配置。不是通过普通的前端依赖直接 import 整个 Harness。

[build-dsh-runtime.cjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/scripts/build-dsh-runtime.cjs) 负责按操作系统与架构获取指定版本的 npm 发布包、安装生产依赖、打包 pnpm、应用版本化补丁、裁剪运行时并校验布局。生成的运行时可以随桌面安装包分发。

<figure class="hx"><figcaption>构建阶段与运行阶段</figcaption><div class="hx-map"><div><span>构建阶段<small>package.json 中锁定的 DSH / pnpm 版本</small></span></div><div><span>运行时构建<small>npm pack → 安装生产依赖 → 应用补丁 → 裁剪 → 校验</small></span></div><div><span>独立 DSH Runtime<small>vendor/dsh-runtime/&lt;target&gt;</small></span></div><div><span>桌面应用启动<small>定位、校验并启动运行时；装载 LobsterAI 的 Bundle</small></span></div><div><span>Agent 请求<small>复用 DSH 的运行机制，使用宿主配置与工具</small></span></div></div></figure>

`dshRuntime.ts` 则负责定位、校验和准备启动内置运行时的纯逻辑，避免直接依赖 Electron；进程管理由相应宿主管理器承担。升级 DSH 时还需要运行兼容性检查，因为插件使用的上游服务和补丁也可能变化。

### 用 Cordis 裁剪、替换已有能力

观察 [cordis.patch.yml](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/cordis.patch.yml)，可以看到 DSH 自带的一些插件被禁用（以下为实际配置节选，省略其他条目）：

```yaml
- id: office-kit
  disabled: true

- id: skill-office
  disabled: true

- id: schedule
  disabled: true

- id: ui-cua
  disabled: true

- id: web-search-deepseek
  disabled: true

- id: web-deepseek-api
  disabled: true
```

为什么关闭这些功能？因为 LobsterAI 已经有自己的实现，或者不希望暴露对应的上游能力。

| DSH 原生能力 | LobsterAI 的处理 |
| --- | --- |
| Office Kit / Skill | 使用自己的 Office 编辑器与 Skills，减少重复依赖 |
| Schedule | 使用自己的 SQLite 调度器 LobsterScheduler |
| Web Search | 由自研 Web Search Bridge 统一路由搜索 |
| Computer Use | 使用自己的电脑操控套件 |
| Telemetry | 显式关闭多项上游遥测插件 |
| Subagent | 在自研 Agent Preset 中使用统一的多 Agent 委派工具 |
| Compaction | 调整 headroomTokens，并在自己的 Preset 中使用自定义压缩引擎 |

不仅能禁用，还可以修改已有配置，例如：

```yaml
- id: compaction-basic
  config:
    headroomTokens: 8192
```

这里调整的是上下文压缩策略，不代表模型窗口只有 8192 tokens。这样做的目的之一是避免预留空间不适合较小上下文窗口。

随后通过 `insert` 加载自己的 Cordis 插件（配置节选）：

```yaml
- insert:
    - id: lobster-model-bridge
      name: './plugins/model-bridge.mjs'

    - id: lobster-persona-scope
      name: './plugins/persona-scope.mjs'

    - id: lobster-host-tools
      name: './plugins/host-tools.mjs'

    - id: lobster-tool-disclosure
      name: './plugins/tool-disclosure.mjs'

    - id: lobster-agent-delegation
      name: './plugins/agent-delegation.mjs'

    - id: lobster-approval-guard
      name: './plugins/approval-guard.mjs'
```

这些配置是上游项目的实现节选，不是能直接独立运行的 Bundle；完整配置还包含默认 Agent Preset、日志桥接、运维 RPC、工作台等其他插件。

**这就是 Cordis 的核心价值之一：通过插件组合，对已有 Harness 进行裁剪、配置修改、替换和注入扩展，而不必直接重写整套运行时。** 当然，LobsterAI 也维护必要的运行时版本化补丁，不能把插件机制理解为完全消除上游兼容成本。

### 两个自研 Cordis Bundle

LobsterAI 的 DSH 扩展集中在 `dsh-bundles/`。

<figure class="hx"><figcaption>Host Bundle 与 Channels Bundle</figcaption><div class="hx-map"><div><span>@lobsterai/dsh-bundle<small>lobsterai-host</small></span><span>@lobsterai/dsh-channels<small>lobsterai-channels</small></span></div><div><span>宿主能力扩展<small>模型桥接、权限守卫、工具披露、人设隔离、Agent 委派、MCP 桥接、上下文压缩</small></span><span>交互渠道扩展<small>微信、企微、飞书、钉钉、QQ、Telegram、Discord 等驱动与斜杠命令</small></span></div><div><span>DeepSeek Harness<small>两个 Bundle 分别扩展 Agent 能力与对外交互方式</small></span></div></div></figure>

两者的 `package.json` 都将 `cordis.patch.yml` 注册为 DSH Bundle 补丁，并声明依赖的 Cordis/DSH 接口。

- [@lobsterai/dsh-bundle](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/package.json)：产品层能力与上下文、工具等服务之间的桥。
- [@lobsterai/dsh-channels](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-channels/package.json)：消息渠道与 Runtime 的会话控制、事件交互之间的桥。

一个负责扩展 Agent 的能力，一个负责扩展 Agent 与外界交互的渠道。这种拆分很好地展示了 Cordis 在实际产品中的应用。

## 与 OpenClaw、Pi Agent 的关系

LobsterAI 以前使用 OpenClaw，目前本文观察的代码采用 DeepSeek Harness。上游 README 还说明旧版升级时提供会话、工作区、记忆、定时任务、权限配置以及 MCP 凭据的迁移机制。

| 对比维度 | LobsterAI | OpenClaw | Pi Agent | DeepSeek Harness |
| --- | --- | --- | --- | --- |
| 定位 | 桌面生产力产品 | 个人 AI 助手平台 | 轻量 Agent 基础设施 | Agent Runtime |
| 抽象层级 | 产品层 | 应用平台层 | Agent 核心层 | 运行时基础设施层 |
| Agent 内核 | DSH | 自身编排体系，使用 Pi 相关能力 | Pi Agent Core | DSH 核心能力 |
| 插件机制 | Cordis / DSH Plugin | 自身插件体系 | Extension | Cordis |
| UI | 完整桌面工作台 | 控制界面及多渠道 | 终端与集成接口为主 | 可嵌入不同宿主 |
| Office 协作 | 原生集成 | 依赖工具扩展 | 依赖工具扩展 | 视插件和宿主而定 |
| 学习重点 | Agent 产品工程化 | Gateway 与渠道 | Agent Loop | 插件化 Harness |

这张表按项目主要定位对比，并不是完整的功能评测。

<figure class="hx"><figcaption>从抽象层级理解 LobsterAI</figcaption><div class="hx-map"><div><span>LobsterAI<small>完整用户产品 · 桌面 UI · Office · Mobile</small></span></div><div><span>DeepSeek Harness<small>Agent 基础设施 · 工具 · 上下文 · 会话</small></span></div><div><span>Cordis<small>插件容器 · 依赖注入 · 事件 · 生命周期</small></span></div><div><span>Node.js / TypeScript<small>运行环境与实现语言</small></span></div></div></figure>

如果说 Pi Agent 适合学习如何造一个发动机，Harness 原理学习适合理解模块化发动机及其配套系统，那么 LobsterAI 就适合学习如何利用这套系统造出一辆完整的汽车。

## 源码结构与重点学习文件

```text
LobsterAI/
├── src/
│   ├── main/              # Electron 主进程
│   ├── renderer/          # 桌面 UI
│   └── ...
├── dsh-bundles/
│   ├── lobsterai-host/    # DSH 宿主插件
│   └── lobsterai-channels/# IM 渠道插件
├── SKILLs/                # 内置 Skills
├── apps/
│   ├── ios/
│   ├── android/
│   └── harmony/
├── scripts/               # 运行时构建与补丁
├── specs/                 # 功能设计文档
└── tests/                 # 集成测试与门禁
```

在学习 Agent 架构阶段，没有必要先研究全部 Electron、React 和移动端代码，应优先沿 DSH 嵌入、Cordis 插件与工具调用链追踪。

| 源码 | 学习内容 | 优先级 |
| --- | --- | --- |
| [cordis.patch.yml](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/cordis.patch.yml) | 插件组合、裁剪、替换、作用域 | 极高 |
| [dshRuntime.ts](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/src/main/libs/dshRuntime.ts) | 如何定位、校验并嵌入 DSH | 极高 |
| [build-dsh-runtime.cjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/scripts/build-dsh-runtime.cjs) | Runtime 构建、打包及升级 | 高 |
| [model-bridge.mjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs) | 自定义模型接入 | 高 |
| [host-tools.mjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs) | 宿主应用与工具桥接 | 高 |
| [approval-guard.mjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs) | 工具调用权限控制 | 高 |
| [tool-disclosure.mjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/plugins/tool-disclosure.mjs) | 渐进式工具披露 | 极高 |
| [persona-scope.mjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/plugins/persona-scope.mjs) | 人设、工作区与技能隔离 | 高 |
| [agent-delegation.mjs](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/dsh-bundles/lobsterai-host/plugins/agent-delegation.mjs) | Multi-Agent 实现 | 高 |
| [lobsterScheduler.ts](https://github.com/netease-youdao/LobsterAI/blob/dca7079b85ad749b90d24ddbd526d1ed111640dc/src/main/scheduledTask/lobsterScheduler.ts) | 定时任务调度 | 中高 |

### 特别值得研究的设计：Tool Disclosure

假设一个通用 Agent 拥有 200 个工具，如果每次模型请求都把 200 个工具的完整 Schema 放入上下文，不仅会占用大量 Token，还可能增加工具选择的难度。

渐进式披露（Progressive Tool Disclosure）的目标，是根据任务逐步向模型开放相关工具，而不是默认暴露所有重型工具。

LobsterAI 的 `tool-disclosure.mjs` 头部注释明确列出被延迟披露的五组内置 MCP 工具：`computer-use`、`browser`、`word`、`excel` 和 `ppt`。实现利用 DSH 的 `agent.ctx.tools.restrict({ deny })` 限制每个 Agent 当前可见的工具，支持以下解锁路径：

- 模型主动调用 `lobster_enable_tools({ capabilities: [...] })`。
- 加载对应 Skill，例如 `xlsx` → Excel、`docx` → Word。
- 宿主绑定会话上下文时预先解锁，例如用户选中了某项 Skill。
- 恢复会话或继承父 Agent 已解锁的能力。

解锁后的能力在会话内保留，有利于工具列表和模型缓存的稳定性。需要注意，这并不是简单地把所有 MCP 工具都隐藏；按源码的说明，用户自行安装的自定义、市场 MCP Server 不属于上述五组延迟披露机制。

<figure class="hx"><figcaption>渐进式工具披露：传统方式与按需解锁</figcaption><div class="hx-map"><div><span>工具注册表<small>基础工具和多种重型能力组</small></span></div><div><span>限制 / 解锁<small>根据任务、Skill 与会话状态改变模型可见工具</small></span></div><div><span>模型请求<small>当前可见的工具 Schema</small></span></div><div><span>审批守卫<small>可见并不意味着获准执行</small></span><span>Tool Runtime<small>执行已获授权的工具</small></span></div></div><section data-scenarios="[[&quot;全部工具预先开放&quot;,[&quot;注册｜假设 Agent 拥有 200 个工具，包含浏览器、Office 和电脑操控等能力。&quot;,&quot;模型请求 1｜全部 200 个工具的 Schema 随请求进入上下文，无论任务是否需要。&quot;,&quot;工具执行｜用户要求编辑表格，模型在大量工具中选择 Excel 工具。&quot;,&quot;模型请求 2｜工具结果进入下一轮；无关工具的 Schema 仍占用上下文。&quot;]],[&quot;渐进式披露&quot;,[&quot;注册｜工具依然已注册，但按能力组限制其中暂不需要的工具。&quot;,&quot;模型请求 1｜只看到基础工具及 lobster_enable_tools 等入口；不预先披露所有重型工具。&quot;,&quot;需要 Excel｜模型调用 lobster_enable_tools，或加载 xlsx Skill，解除 Excel 能力组的披露限制。&quot;,&quot;模型请求 2｜模型可看到 Excel 组的工具；Word、PPT、电脑操控等其他重型组仍可保持隐藏。&quot;,&quot;工具调用｜用户所需的 Excel 工具可以被选择，但写入、执行等仍须经过权限策略与审批。&quot;,&quot;后续请求｜已解锁的能力在当前会话内保留，避免模型请求中的工具清单反复变化。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟工具披露与请求过程</b><div class="hx-buttons"><button type="button">全部工具预先开放</button><button type="button">渐进式披露</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这里的 200 个工具是为了便于比较而设定的假想规模，不是 LobsterAI 实际工具数量；演示也不代表真实 Token 消耗或性能测量。更重要的是，**工具披露与权限审批是两回事**：可见表示模型可以选择某个工具，是否允许实际执行，仍须由工具运行时、权限规则与审批守卫决定。

## 如何运行 LobsterAI？

可以直接使用[官网下载页](https://lobsterai.youdao.com/#/download-list)或 [GitHub Releases](https://github.com/netease-youdao/LobsterAI/releases) 获取桌面安装包，不需要自行编译。

### 从源码运行

```bash
git clone https://github.com/netease-youdao/LobsterAI.git
cd LobsterAI
npm install
npm run electron:dev
```

本文观察的版本要求 Node.js `>=24.22.3 <25`、npm `>=11.17.0 <12`，并需要 Git、tar；桌面支持 macOS 13+ 或 Windows 10/11 x64。版本及依赖可能随上游更新，运行前请检查官方 README 与 package.json。

`npm run electron:dev` 会检查内置 DSH Runtime，必要时先构建再启动 Electron。修改运行时后，上游还提供如下校验命令：

```bash
npm run dsh:runtime:verify
npm run dsh:upgrade-check
npm run dsh:e2e
```

### 接入本地模型

例如在 Mac 或 Windows 安装 LobsterAI，利用局域网内 Ubuntu GPU 服务器的 Ollama 负责模型推理，桌面端负责工具执行。

<figure class="hx"><figcaption>桌面 Agent 与远程本地模型分工</figcaption><div class="hx-map"><div><span>Mac / Windows · LobsterAI<small>DSH Runtime / Agent / Tools / UI</small></span></div><div><span>HTTP API<small>局域网或 Tailscale 私有网络</small></span></div><div><span>Ubuntu GPU 服务器<small>Ollama / 支持 Tool Calling 的 Qwen 等本地 LLM</small></span></div></div></figure>

在自定义模型配置中，选择对应的 Ollama 接入方式。如果使用 OpenAI 兼容协议，服务地址通常为：

```text
http://<Ubuntu服务器IP>:11434/v1
```

确保桌面端可以访问模型服务，并选择支持所需 Tool Calling 能力的模型。建议在可信私有网络中通信，不要将未受保护的 Ollama 接口直接暴露在公网。

Local-first 不代表所有数据都不会离开设备。使用云端模型、联网搜索、远程 MCP 或手机远控服务时，仍可能涉及外部数据传输。移动端的公开源码可以编译，但设备发现和在线远程控制需要相应的鉴权后端。LobsterAI 也通过独立的 DSH Profile、权限预设、审批及默认禁用部分遥测等机制减少数据混用和不必要的访问；这不等于安全审计结论。

## 后续学习路线

在 [DeepSeek Harness - Cordis 入门](/deepseek-harness/) 中已经学习了 Agent Loop、Tool Runtime、Session、Context Engineering 与 Cordis 的基础机制。LobsterAI 则提供了实际产品工程化的案例。

| 研究方向 | 核心问题 |
| --- | --- |
| DSH 嵌入与 Cordis Bundle | 如何将已有 Harness 变成自己的应用？ |
| Model Bridge 与 Host Tools | 如何接入自定义模型并桥接宿主工具？ |
| Tool Disclosure 与 Approval Guard | 如何管理大量工具及实际执行的权限？ |
| Multi-Agent 与 Persona Scope | 如何让多个 Agent 独立工作并协作？ |
| Memory、Session、Compaction | 如何管理长期运行的 Agent？ |
| Scheduler、IM 与 Remote Control | 如何构建可调度、跨端交互的 Agent 应用？ |

从学习价值来看，LobsterAI 最适合研究 Agent 产品工程化、Cordis 实际应用，以及 DeepSeek Harness 集成；理解 Multi-Agent、工具扩展与 Context Engineering 也很有帮助。它不一定是从零理解 Agent Loop 或 Cordis 内核的最短路径。

下一步将围绕 `cordis.patch.yml`、`dshRuntime.ts` 和 `build-dsh-runtime.cjs` 追踪真实启动过程，细看 LobsterAI 怎样复用、裁剪、替换和扩展 DSH。

本文基于上游公开源码和作者文档整理，只做了入口、配置与部分关键实现的阅读，未逐一审计全部插件，也没有实际运行软件。
