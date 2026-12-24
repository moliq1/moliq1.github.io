---
title: "DeepSeek Harness 整体架构与请求生命周期"
date: "2026-12-14"
description: "区分 LLM、Agent Loop 与 Harness，沿一次请求追踪模型、工具、会话、流式输出和插件生命周期。"
series: agent
shortTitle: "整体架构与请求生命周期"
subtitle: "Architecture & Request Lifecycle"
topic: deepseek-harness
lesson: 1
tags: [DeepSeek Harness, Agent, 架构, 请求生命周期]
draft: false
---

[MoliDSH 第 01 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-01) · [下载源码 ZIP](/examples/harness-01.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-01/README.md)

阅读顺序：[`mini-agent.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-01/mini-agent.ts) · [`trace.mjs`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-01/trace.mjs)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-01`，或在仓库中进入 `lessons/lesson-01`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

这一课我们暂时不深入 Cordis 的底层实现，而是站在整个系统的视角，跟踪一次用户请求是如何从浏览器进入 Harness、调用模型、执行工具，再返回浏览器的。

我们以一个最简单的问题为例：

**「现在几点？」**

虽然问题很简单，但它几乎涉及整个 Harness 的核心组件。只要理解这条调用链，后面学习依赖注入、插件生命周期、事件总线和 Streaming 时，就能知道每一种机制为什么存在。

## 本课学习目标

- 理解 LLM、Agent、Harness 三者之间的关系。
- 理解参考实现的项目结构与模块职责。
- 从参考代码追踪一次完整的 Agent 请求。
- 掌握过程中涉及的 TypeScript 和 JavaScript 知识。
- 通过断点调试观察调用顺序。

建议你打开 VS Code，边看本课边阅读源码。不需要第一遍就理解每个函数的底层实现。

## 1. 建立 Harness 的整体认知

首先，我们要建立一个非常重要的认知：**LLM 不等于 Agent，Agent Loop 也不等于 Harness。**

<figure class="hx"><figcaption>LLM、Agent Loop、Harness 的层次</figcaption><div class="hx-map"><div><span>Host<small>CLI / Web</small></span></div><div><span>Harness<small>服务、会话、权限、插件</small></span></div><div><span>Agent Loop<small>控制流程</small></span></div><div><span>LLM<small>推理</small></span><span>Tools<small>外部操作</small></span></div></div><section data-scenarios="[[&quot;普通聊天&quot;, [&quot;Host｜输入问题&quot;, &quot;Agent Loop｜准备 messages&quot;, &quot;LLM｜直接返回文本&quot;, &quot;Host｜展示最终回答&quot;]], [&quot;工具型 Agent&quot;, [&quot;Harness｜提供时间工具&quot;, &quot;Agent Loop｜模型第一次请求&quot;, &quot;LLM｜提出 get_time&quot;, &quot;Tools｜返回真实时间&quot;, &quot;Agent Loop｜再次请求模型&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">普通聊天</button><button type="button">工具型 Agent</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

| 层次         | 负责什么                 | 类比   |
| ---------- | -------------------- | ---- |
| LLM        | 根据输入生成文本、推理、提出工具调用   | 大脑   |
| Agent Loop | 决定何时调用模型、执行工具、继续或结束  | 行动循环 |
| Harness    | 提供工具、会话、权限、运行环境及扩展机制 | 操作系统 |

注意这个类比不是严格定义，而是为了建立直觉。

例如，当你问「现在几点」时：

LLM 本身不会去读取计算机时钟，它只能生成一个调用 `get_time` 工具的请求。Harness 中的工具运行时负责执行这个函数，再把执行结果交给模型，由模型生成最终回答。

**模型负责提出行动，Harness 负责提供、执行和约束行动。**

## 2. 项目结构：先建立源码地图

先看参考架构的模块划分。第 1 课用 `trace.mjs` 模拟这条链，第 12 课再把它接入 Web 服务。

```plaintext
参考架构/
├── apps/
│   └── web/
│       ├── src/main.ts        # 程序入口
│       └── public/index.html # 聊天页面
│
├── packages/
│   ├── cordis/               # 插件运行框架
│   │   └── src/
│   │       ├── context.ts
│   │       ├── fiber.ts
│   │       ├── registry.ts
│   │       ├── reflect.ts
│   │       ├── service.ts
│   │       └── events.ts
│   │
│   ├── agent-spine/          # 核心插件组装
│   ├── agent-loop/           # Agent 执行循环
│   ├── llm/                  # 模型服务抽象
│   ├── llm-deepseek/         # DeepSeek 适配器
│   ├── llm-mock/             # 离线模拟模型
│   ├── session/              # 会话管理
│   ├── system-prompt/        # 系统提示词
│   ├── tools/                # 工具管理与执行
│   ├── tool-time/            # 时间工具
│   ├── tool-fs/              # 文件工具
│   └── webserver/           # HTTP 服务
│
├── tests/
│   ├── agent.ts              # Agent 功能测试
│   └── compat.ts             # Cordis 兼容性测试
└── docs/                     # 配套文档
```

整个项目可以分为三个层次。

<figure class="hx"><figcaption>从界面到框架</figcaption><div class="hx-map"><div><span>应用层<small>浏览器、Webserver</small></span></div><div><span>业务层<small>Agent Loop、Session、System Prompt</small></span></div><div><span>模型服务<small>Mock、DeepSeek</small></span><span>工具服务<small>时间、文件</small></span></div><div><span>Cordis<small>Context、Registry、Fiber、Reflect、Service、Events</small></span></div></div></figure>

今天主要学习 Application Layer 和 Agent Layer，Cordis 暂时当作一个已经实现好的框架来使用。

## 3. 程序如何启动？

在分析一次用户请求之前，需要先理解整个 Agent 系统是怎么被创建出来的。

### 3.1 程序入口 main.ts

源码：`apps/web/src/main.ts`

下面是项目参考架构的核心启动代码：

```typescript
const env = process.env
const app = new Context()

// 1. 核心套件
app.plugin(spine, {
  workspace: env.WORKSPACE ?? process.cwd()
})

// 2. 模型适配器
const apiKey = env.API_KEY ?? env.DEEPSEEK_API_KEY

if (apiKey) {
  app.plugin(deepseek, {
    apiKey,
    baseURL: env.BASE_URL,
    model: env.MODEL
  })
} else {
  app.plugin(mock)
}

// 3. 网页服务
app.plugin(webserver, {
  port: Number(env.PORT ?? 3000),
  staticDir: fileURLToPath(
    new URL('../public', import.meta.url)
  ),
})
```

仔细看，你会发现程序入口没有任何 Agent 业务逻辑。

它没有实现模型调用，没有实现工具执行，也没有实现 Agent Loop。

它只做了三件事情：

<figure class="hx"><figcaption>从应用入口到服务依赖</figcaption><div class="hx-map"><div><span>main.ts<small>根 Context</small></span></div><div><span>Spine<small>核心插件</small></span><span>Adapter<small>模型插件</small></span><span>Host<small>Web</small></span></div><div><span>Agent Loop<small>消费四个服务</small></span></div></div><section data-scenarios="[[&quot;Mock 模式&quot;, [&quot;入口｜读取环境变量&quot;, &quot;Spine｜安装 llm、sessions、tools、systemPrompt、AgentLoop&quot;, &quot;Adapter｜注册 Mock&quot;, &quot;Host｜依赖满足，启动 HTTP&quot;]], [&quot;DeepSeek 模式&quot;, [&quot;入口｜读取 API_KEY&quot;, &quot;Spine｜核心服务不变&quot;, &quot;Adapter｜注册 DeepSeek&quot;, &quot;Host｜不必改 AgentLoop&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">Mock 模式</button><button type="button">DeepSeek 模式</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这是 Harness 的第一个重要设计思想：

**程序入口负责组装，而不是实现业务。**

在软件架构中，这种负责创建、配置和连接各个模块的位置，通常称为 Composition Root（组合根）。

### 3.2 Context 是什么？

```typescript
const app = new Context()
```

你暂时可以将 Context 理解成一个具备插件管理功能的容器。

它提供了这些能力：

| API               | 功能        |
| ----------------- | --------- |
| `ctx.plugin()`    | 安装插件      |
| `ctx.provide()`   | 注册服务      |
| `ctx.get()`       | 获取服务      |
| `ctx.inject()`    | 声明依赖并执行回调 |
| `ctx.on()`        | 注册事件监听器   |
| `ctx.emit()`      | 发送事件      |
| `ctx.waterfall()` | 执行中间件管线   |
| `ctx.effect()`    | 注册和管理副作用  |

普通的 Context 可能只是一个对象：

```typescript
const ctx = {
  llm: new LlmRuntime(),
  tools: new ToolRuntime(),
  sessions: new SessionStore()
}
```

但 Cordis 的 Context 更进一步。

它能够动态安装服务、卸载服务、检查依赖、自动清理资源，还能够通过事件系统连接不同的插件。

后面的课程我们会自己实现一个简化版本。

### 3.3 Agent Spine：安装核心套件

源码：`packages/agent-spine/src/index.ts`

真实代码：

```typescript
export function apply(ctx: Context, config: Config) {
  ctx.plugin(LlmRuntime)
  ctx.plugin(SessionStore)
  ctx.plugin(ToolRuntime)
  ctx.plugin(SystemPrompt, {
    persona: config.persona
  })
  ctx.plugin(toolTime)
  ctx.plugin(toolFs, {
    root: config.workspace
  })
  ctx.plugin(AgentLoop, config.agent)
}
```

`spine` 可以翻译为脊柱、骨架。

它本身也是一个插件，但是它的职责不是提供具体业务能力，而是安装其他插件。

最终形成这样一棵插件树：

左侧是插件的父子挂载关系，右侧是插件提供的服务或注册的工具。

这里需要特别注意：**插件树与依赖关系图是两种不同的东西。**

插件树描述的是谁安装了谁、谁负责管理谁的生命周期。

依赖关系描述的是谁需要谁提供的服务。

例如，`agent-loop` 和 `llm` 在插件树中是兄弟节点，但 `agent-loop` 依赖 `llm`。

### 3.4 TypeScript 知识点：Module、Interface 与空值处理

这一部分出现了几个基础但非常常用的语法。

```typescript
import * as spine from './agent-spine'
```

`import * as spine` 会将模块的导出组织成一个模块命名空间对象。

这个模块导出了 `name` 和 `apply`：

```typescript
export const name = 'agent-spine'

export function apply(ctx: Context, config: Config) {
  // ...
}
```

因此 Cordis 可以接收 `spine`，找到它的 `apply()` 并执行。

项目还通过 Interface 定义插件配置：

```typescript
export interface Config {
  workspace: string
  persona?: string
  agent?: AgentLoopConfig
}
```

`?` 表示可选属性。

而这句代码：

```typescript
env.WORKSPACE ?? process.cwd()
```

使用了 Nullish Coalescing Operator（空值合并运算符）。

| 表达式                 | 结果   |
| ------------------- | ---- |
| `undefined ?? 3000` | 3000 |
| `null ?? 3000`      | 3000 |
| `0 ?? 3000`         | 0    |
| `0 \\|\\| 3000`     | 3000 |
| `'' ?? 'default'`   | 空字符串 |

`??` 只处理 `null` 和 `undefined`，不会将 `0`、`false` 或空字符串当成不存在。

## 4. 理解插件之间的依赖关系

这是学习 Harness 架构必须理解的重点。

### 4.1 Agent Loop 并不知道具体使用哪个模型

源码：`packages/agent-loop/src/index.ts`

```typescript
export class AgentLoop extends Service {
  static inject = [
    'llm',
    'tools',
    'sessions',
    'systemPrompt'
  ]

  config: Config

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'agentLoop')

    this.config = {
      maxSteps: 8,
      ...config
    }
  }
}
```

这里最重要的是两行：

```typescript
static inject = ['llm', 'tools', 'sessions', 'systemPrompt']

super(ctx, 'agentLoop')
```

第一行表示：我需要这四个服务才能启动。

第二行表示：我自身也提供一个名叫 `agentLoop` 的服务。

箭头指向所依赖的服务。Webserver 还直接依赖 sessions，为了简化图示，此处省略了该连线。

Cordis 会处理这些依赖。

如果 `llm` 服务还不存在，AgentLoop 就等待；当四个依赖服务全部准备好以后，它才能进入 ACTIVE 状态。

这也是为什么 `main.ts` 不需要手动控制每个插件的初始化顺序。

不过需要区分：`llm` 服务已经存在，并不意味着一定已经注册了可用的模型适配器。参考实现对这两者是分开管理的。

### 4.2 三种插件角色

项目中最核心的设计模式是将服务定义、具体实现和使用方分离。

<figure class="hx"><figcaption>插件如何找到模型</figcaption><div class="hx-map"><div><span>消费者<small>AgentLoop</small></span></div><div><span>服务接口<small>ctx.llm.stream</small></span></div><div><span>提供者<small>DeepSeek</small></span><span>提供者<small>Mock</small></span></div></div></figure>

| 角色       | 模型系统            | 工具系统        |
| -------- | --------------- | ----------- |
| Service  | LlmRuntime      | ToolRuntime |
| Provider | DeepSeekAdapter | tool-time   |
| Consumer | AgentLoop       | AgentLoop   |

因此，当你想增加一个 Ollama Adapter 时，你只需要提供一个新的模型适配器。

AgentLoop 不需要知道 Ollama 是谁。

这就是 **Dependency Inversion Principle（依赖倒置原则）** 在 Agent Harness 中的实际应用。

## 5. 一次请求的完整生命周期

现在程序已经启动。

假设没有配置 API Key，系统使用 MockAdapter，我们在浏览器中输入：

`现在几点？`

先通过下面的交互演示建立整体印象，再逐步阅读代码。

<figure class="hx"><figcaption>一次请求，两个模型步骤</figcaption><div class="hx-map"><div><span>Web 用户<small>现在几点？</small></span><span>Session<small>记录用户消息</small></span></div><div><span>Agent Loop<small>构建请求，检查步数</small></span></div><div><span>模型<small>生成调用或文本</small></span><span>工具运行时<small>执行 get_time</small></span></div><div><span>Session<small>结果进入下一步</small></span><span>SSE<small>文本增量回到网页</small></span></div></div><section data-scenarios="[[&quot;允许查询&quot;, [&quot;Web｜收到“现在几点？”；Session 追加 user。&quot;, &quot;请求 1｜模型看到 get_time 的说明。&quot;, &quot;工具调用｜assistant 记录 call_1，参数为 {}。&quot;, &quot;Guard 放行｜工具返回 12:00:00，结果关联 call_1。&quot;, &quot;请求 2｜历史中已包含工具结果，不再重复查询。&quot;, &quot;SSE｜依次显示“现在是”“12:00:00”，提交最终回答。&quot;]], [&quot;拒绝查询&quot;, [&quot;Web｜Session 追加用户问题。&quot;, &quot;请求 1｜模型请求 get_time，ID 为 call_1。&quot;, &quot;Guard 拒绝｜没有读取时钟，写入对应的拒绝结果。&quot;, &quot;请求 2｜模型得到拒绝信息，无法报告实时时间。&quot;, &quot;SSE｜返回“未获授权，无法查询时间”。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">允许查询</button><button type="button">拒绝查询</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这是根据源码制作的教学模拟，不是正在运行的 Agent，也不是真实网络请求。

接下来，我们按照真实调用链深入源码。

### 5.1 浏览器发送请求

源码：`apps/web/public/index.html`

```javascript
const res = await fetch('/api/chat', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    sessionId,
    message
  }),
})
```

请求的数据大致如下：

```json
{
  "sessionId": null,
  "message": "现在几点？"
}
```

第一次对话时，`sessionId` 为 `null`。

服务器创建 Session 后，会将 Session ID 返回给浏览器。之后继续对话时，浏览器携带同一个 Session ID，从而让服务器找到之前的对话记录。

这里没有任何 AI 技术，只是普通的 Web 开发。

### 5.2 Webserver 接收请求

源码：`packages/webserver/src/index.ts`

```typescript
const { sessionId, message } = await readBody(req)

const session =
  (sessionId && ctx.sessions.get(sessionId))
  || ctx.sessions.create()
```

找到或者创建 Session 后，服务器建立 SSE 响应：

```typescript
res.writeHead(200, {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache'
})
```

然后注册两个事件监听器：

```typescript
const disposers = [
  ctx.on('agent/text-delta', (s, text) => {
    if (s === session) {
      send('delta', { text })
    }
  }),

  ctx.on('agent/tool-call', (s, call) => {
    if (s === session) {
      send('tool', { name: call.name })
    }
  }),
]
```

最后真正启动 Agent：

```typescript
await ctx.agentLoop.run(
  session,
  String(message ?? ''),
  abort.signal
)
```

这里有一个很有意思的设计。

Webserver 不直接调用模型，也不直接读取模型输出。

它只负责调用 AgentLoop，然后通过事件系统监听执行过程。

这就是事件驱动架构的一个具体应用。

AgentLoop 不需要知道自己的输出是被浏览器、命令行还是 IDE 插件消费。

只要对应的应用能够监听它发出的事件就可以了。

## 6. 深入 Agent Loop 核心代码

这是本节课最重要的部分。

源码：`packages/agent-loop/src/index.ts`

### 6.1 初始化执行环境

```typescript
async run(
  session: Session,
  input: string,
  signal?: AbortSignal
): Promise<string> {
  const { llm, tools, systemPrompt } = this.ctx
  const { provider, model, maxSteps } = this.config

  session.append({
    type: 'user',
    text: input
  })

  this.ctx.emit('agent/status', session, 'busy')
```

它先从 Context 获取所需要的服务，然后把用户输入添加到会话日志中。

此时 Session 的内容：

```json
[
  {
    "type": "user",
    "text": "现在几点？"
  }
]
```

接下来广播一个 `busy` 状态事件。

其他插件可以监听这个事件，用来显示执行状态、记录任务状态等。

### 6.2 第一轮循环：构建模型输入

```typescript
for (let step = 1; step <= maxSteps!; step++) {
  this.ctx.emit('agent/request', session, step)

  const messages: Message[] = [
    {
      role: 'system',
      content: systemPrompt.build()
    },
    ...session.deriveMessages()
  ]

  let text = ''
  const calls: ToolCall[] = []
```

理解这段代码非常重要。

在每次调用模型之前，AgentLoop 都会重新构建 Messages。

这些 Messages 来自两部分：

**System Prompt**

你是一个乐于助人的 AI 助手，回答简洁准确。需要时调用工具获取信息。

今天是 2026/12/14。

**Session Messages**

User: 现在几点？

**Messages[]**

本轮模型调用的对话上下文

这里就是 Context Engineering 最基础的一部分。

模型通常不会自动记住上一次调用发生了什么，因此 Harness 必须负责收集历史消息、工具执行结果、系统指令，然后在需要时将它们提供给模型。

### 6.3 模型流式调用

真实代码：

```typescript
for await (
  const chunk of llm.stream({
    messages,
    tools: tools.list(),
    provider,
    model,
    signal
  })
) {
  if (chunk.type === 'text') {
    text += chunk.text

    this.ctx.emit(
      'agent/text-delta',
      session,
      chunk.text
    )
  } else {
    calls.push(chunk.call)
  }
}
```

模型的输出分为两种：

```typescript
export type StreamChunk =
  | {
      type: 'text'
      text: string
    }
  | {
      type: 'tool-call'
      call: ToolCall
    }
```

<figure class="hx"><figcaption>两种模型增量</figcaption><div class="hx-map"><div><span>StreamChunk</span></div><div><span>text<small>累加文本，通知界面</small></span><span>tool-call<small>追加到 calls，等待执行</small></span></div></div></figure>

值得注意的是，传递给模型的不仅是 `messages`，还有：

```typescript
tools: tools.list()
```

它告诉模型当前具备哪些工具、每个工具有什么功能、需要什么参数。

**发送给模型的是工具说明和参数 Schema，而不是实际执行工具的 JavaScript 函数。**

## 7. 模型是如何知道需要调用工具的？

为了避免真正模型的不确定性，本节课使用项目中的 MockAdapter。

源码：`packages/llm-mock/src/index.ts`

核心代码：

```typescript
async *stream({
  messages,
  tools = []
}: GenerateOptions): AsyncIterable<StreamChunk> {

  const last = messages[messages.length - 1]

  const has = (name: string) =>
    tools.some(t => t.name === name)

  // 省略其他分支

  if (/时间|几点|日期/.test(text) && has('get_time')) {
    yield call('get_time', {})
    return
  }
}
```

MockAdapter 实际上没有调用任何大模型。

它只通过正则表达式判断用户输入中是否有「时间」「几点」「日期」，然后检查工具表中是否存在 `get_time`。

如果满足条件，就产生一个 ToolCall。

```json
{
  "type": "tool-call",
  "call": {
    "id": "call_001",
    "name": "get_time",
    "arguments": "{}"
  }
}
```

其中 ID 是教学示例，参考代码使用 `Date.now()` 生成。

如果换成真实的 DeepSeek，那么正则表达式判断就变成了模型根据当前上下文生成工具调用。

但对于 AgentLoop 来说，两者没有区别。

### 7.1 TypeScript 知识点：AsyncIterable

你可以把普通函数、异步函数和异步生成器理解成三种不同的数据交付方式。

- 普通函数同步返回结果。
- Promise 表示一次异步完成。
- AsyncIterable 允许逐次等待多个结果。

横轴代表时间。AsyncIterable 允许消费者在完整结果生成之前就开始处理数据。

普通异步函数：

```typescript
async function generate(): Promise<string> {
  return 'Hello World'
}

const result = await generate()
```

异步生成器：

```typescript
async function* generate(): AsyncIterable<string> {
  yield 'Hello'
  yield ' '
  yield 'World'
}

for await (const chunk of generate()) {
  console.log(chunk)
}
```

输出：

```plaintext
Hello

World
```

两者的核心区别是：

- `return` 返回最终结果，并结束函数。
- `yield` 产生一个结果，暂停生成器，后续还可以继续执行。
- `for await...of` 可以依次获取异步生成的数据。

参考实现中的模型适配器使用 `AsyncIterable<StreamChunk>`，因此可以统一处理不同模型的流式输出。

这部分之后会单独安排一节课精读。

## 8. 真正执行工具

模型已经返回了 `get_time` 工具调用。

现在回到 AgentLoop。

```typescript
session.append({
  type: 'assistant',
  text,
  toolCalls: calls.length ? calls : undefined
})

if (!calls.length) return text
```

这里其实就是 Agent Loop 的终止条件：

如果模型没有请求执行工具，则返回文本，结束此次任务。

如果存在工具调用，则继续。

```typescript
for (const call of calls) {
  let args = {}

  try {
    args = JSON.parse(call.arguments || '{}')
  } catch {}

  this.ctx.emit('agent/tool-call', session, call)

  const result = await tools.execute({
    name: call.name,
    args,
    sessionId: session.id
  })

  session.append({
    type: 'tool-result',
    toolCallId: call.id,
    name: call.name,
    content: result.content
  })
}
```

这里需要关注三个动作：解析工具参数、执行工具、将结果写入会话。

注意，当前代码通过 `for...of` 配合 `await` 执行多个工具，因此同一轮中的工具调用是串行的，而不是并行的。

### 8.1 ToolRuntime 如何执行工具？

源码：`packages/tools/src/index.ts`

工具运行时维护着一个 Map：

```typescript
private tools = new Map<string, ToolDefinition>()
```

工具插件注册时，把自己的定义和执行函数放入 Map。

当执行工具时，ToolRuntime 根据工具名称查找对应的执行函数：

```typescript
const tool = this.tools.get(exec.name)

if (!tool) {
  return {
    content: `没有这个工具：${exec.name}`,
    isError: true
  }
}

return {
  content: await tool.execute(exec.args, exec)
}
```

但实际上，在调用这个函数之前和之后还有三道中间件管线。

<figure class="hx"><figcaption>请求调用链及两个反馈回路</figcaption><div class="hx-map"><div><span>POST /api/chat<small>输入与会话 ID</small></span></div><div><span>Session<small>记录</small></span><span>Agent Loop<small>循环</small></span></div><div><span>LLM Adapter<small>发送模型请求</small></span></div><div><span>Tool Runtime<small>执行</small></span><span>Host<small>SSE</small></span></div><div><span>Session<small>记录结果</small></span><span>模型<small>生成下一步</small></span></div></div><section data-scenarios="[[&quot;工具成功&quot;, [&quot;Host｜定位 session，注册事件监听&quot;, &quot;Session｜append user&quot;, &quot;Agent Loop｜status busy，构建模型请求&quot;, &quot;Adapter｜流式读取，收到 tool call&quot;, &quot;Session｜append assistant&quot;, &quot;Tools｜执行 get_time 并回传&quot;, &quot;Session｜append tool-result&quot;, &quot;Agent Loop｜第二次模型请求&quot;, &quot;Host｜收到 delta 并输出 SSE&quot;, &quot;结束｜status idle、done、移除监听&quot;]], [&quot;用户中断&quot;, [&quot;Host｜开启流式响应&quot;, &quot;Adapter｜已经显示部分文字&quot;, &quot;Close｜AbortController 传播取消&quot;, &quot;Finally｜移除监听并结束响应&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">工具成功</button><button type="button">用户中断</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这三个扩展点就是未来实现权限审批、日志、超时控制、工具结果过滤的基础。

### 8.2 get_time 工具的真正实现

源码：`packages/tool-time/src/index.ts`

整个时间工具插件的核心代码非常简单：

```typescript
export const name = 'tool-time'
export const inject = ['tools']

export function apply(ctx: Context) {
  ctx.effect(() => ctx.tools.register({
    name: 'get_time',
    description: '获取当前的日期和时间',

    parameters: {
      type: 'object',
      properties: {}
    },

    execute: () =>
      new Date().toLocaleString('zh-CN', {
        hour12: false
      }),
  }))
}
```

这里的 `execute` 才是真正执行获取时间操作的代码。

模型只负责决定是否调用这个工具，真正获取时间的是 Node.js 运行环境中的 JavaScript 函数。

最终得到的时间是运行服务器所在环境的本地时间，不一定是浏览器用户所在时区的时间。

## 9. 第二轮模型调用

这是理解 Agent 最关键的一步。

工具执行结束以后，AgentLoop 并没有直接返回工具结果，而是将工具结果写入 Session，再次进入循环。

<figure class="hx"><figcaption>模型所见历史的变化</figcaption><div class="hx-map"><div><span>第一次请求<small>system + user + tools</small></span></div><div><span>assistant<small>toolCalls</small></span></div><div><span>tool<small>call_1 对应结果</small></span></div><div><span>第二次请求<small>新增两条历史</small></span></div></div><section data-scenarios="[[&quot;工具查询&quot;, [&quot;messages｜[system,user]&quot;, &quot;assistant｜tool call: get_time，id=call_1&quot;, &quot;tool｜toolCallId=call_1，12:00:00&quot;, &quot;messages｜[system,user,assistant,tool]&quot;, &quot;assistant｜现在是 12:00:00&quot;]], [&quot;没有工具&quot;, [&quot;messages｜[system,user]&quot;, &quot;assistant｜直接返回文本&quot;, &quot;结束｜只调用一次模型&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">工具查询</button><button type="button">没有工具</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

请认真理解这个区别。

第一轮模型调用时，模型不知道现在的准确时间。

第二轮模型调用时，当前时间已经作为上下文的一部分传递给模型。

因此它现在可以根据工具结果生成答案。

这就是 Tool Calling 的完整闭环。

### 9.1 Session 的关键作用

源码：`packages/session/src/index.ts`

项目定义了三种 SessionEvent：

```typescript
export type SessionEvent =
  | {
      type: 'user'
      text: string
    }
  | {
      type: 'assistant'
      text: string
      toolCalls?: ToolCall[]
    }
  | {
      type: 'tool-result'
      toolCallId: string
      name: string
      content: string
    }
```

Session 保存的是 Agent 的历史事件，而模型需要的是 Messages。

因此还需要一个转换函数：

```typescript
deriveMessages(): Message[] {
  return this.log.map((e): Message => {
    if (e.type === 'user') {
      return {
        role: 'user',
        content: e.text
      }
    }

    if (e.type === 'assistant') {
      return {
        role: 'assistant',
        content: e.text,
        toolCalls: e.toolCalls
      }
    }

    return {
      role: 'tool',
      content: e.content,
      toolCallId: e.toolCallId
    }
  })
}
```

你可以理解成：

\\[ \text{Messages} = f(\text{Session Event Log}) \\]

Session Event Log 是内部历史记录。

Messages 是根据历史记录推导出来的模型输入。

以后如果要实现 Context Compaction、历史会话过滤、Memory、Checkpoint 等机制，这种将内部事件与模型输入分离的设计就非常有价值。

当然，当前项目只有简单的内存事件日志，并没有真正实现上述高级功能。

## 10. 回答如何流回浏览器？

这是一次请求的最后阶段。

第二轮模型开始返回文本：

```typescript
for await (const chunk of llm.stream(...)) {
  if (chunk.type === 'text') {
    text += chunk.text

    this.ctx.emit(
      'agent/text-delta',
      session,
      chunk.text
    )
  }
}
```

注意这行代码：

```typescript
this.ctx.emit('agent/text-delta', session, chunk.text)
```

还记得 Webserver 在请求开始的时候做了什么吗？

它提前注册了监听器：

```typescript
ctx.on('agent/text-delta', (s, text) => {
  if (s === session) {
    send('delta', { text })
  }
})
```

而 `send()` 最终会调用：

```typescript
const send = (event: string, data: object) =>
  res.write(
    `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  )
```

所以一个模型文本片段，最终变成了这样的 SSE 数据：

```plaintext
event: delta
data: {"text":"现在"}

event: delta
data: {"text":"的时间是"}

event: delta
data: {"text":"15:30。"}

event: done
data: {}
```

浏览器不断接收数据：

```javascript
const reader = res.body
  .pipeThrough(new TextDecoderStream())
  .getReader()

while (true) {
  const { value, done } = await reader.read()

  if (done) break

  // 解析 SSE 数据
  // 更新浏览器显示的文本
}
```

因此最终的流式数据传输链路是：

<figure class="hx"><figcaption>流式文本与会话提交</figcaption><div class="hx-map"><div><span>Adapter<small>tokens</small></span></div><div><span>Agent Loop<small>累积</small></span><span>Host<small>即时显示</small></span></div><div><span>Session<small>本步完整消息</small></span></div></div><section data-scenarios="[[&quot;正常流&quot;, [&quot;delta｜现在是&quot;, &quot;delta｜12:00:00&quot;, &quot;commit｜完整 assistant 消息&quot;, &quot;done｜Host 结束本轮&quot;]], [&quot;中断流&quot;, [&quot;delta｜现在是&quot;, &quot;error｜连接中断&quot;, &quot;commit｜不能默认当作正常完成&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常流</button><button type="button">中断流</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

最后，Webserver 使用 `finally` 清理本次请求注册的监听器：

```typescript
finally {
  disposers.forEach(dispose => dispose())
  res.end()
}
```

否则，每次用户发送一条消息，就会多注册两个长期存在的监听器，造成监听器累积以及潜在的内存问题。

资源管理也是 Harness 工程中非常重要的一环。

## 11. 完整调用链总结

现在把所有的代码串起来。

这是本节课最值得保存的一张图。

Sequence Diagram：为了方便学习，图中省略了部分状态事件、工具中间件细节和 Session 的最终写入操作；文本转发实际上与模型流式输出交错进行。

你会发现，整个 Agent 系统其实由两个不同的过程组成。

| 过程                | 职责                  | 核心代码             |
| ----------------- | ------------------- | ---------------- |
| Startup Lifecycle | 创建插件、注册服务、解析依赖      | Context / Cordis |
| Request Lifecycle | 调模型、执行工具、管理上下文、返回结果 | AgentLoop        |

**Cordis 管理插件的生命周期，AgentLoop 管理任务的执行生命周期。**

这是第一课必须掌握的架构认知。

## 12. 本课 TypeScript 知识总结

虽然今天主要学习架构，但我们已经接触了不少重要的 TypeScript 知识。

| 知识点                 | 源码中的应用                            | 重要性 |
| ------------------- | --------------------------------- | --- |
| Interface           | Config、LlmAdapter                 | 高   |
| Class / extends     | AgentLoop extends Service         | 高   |
| static 属性           | static inject                     | 高   |
| 解构赋值                | `const { llm, tools } = this.ctx` | 高   |
| 展开运算符               | `...session.deriveMessages()`     | 高   |
| Promise             | 工具异步执行                            | 高   |
| AsyncIterable       | 模型流式输出                            | 极高  |
| AsyncGenerator      | MockAdapter.stream                | 极高  |
| Discriminated Union | StreamChunk、SessionEvent          | 极高  |
| Map                 | 工具表、模型适配器表                        | 高   |
| Callback            | 事件监听与注销函数                         | 高   |
| AbortSignal         | 请求取消信号传递                          | 高   |
| try / finally       | 执行状态和资源清理                         | 高   |

其中，今天额外强调一个 TypeScript 知识。

### Discriminated Union（可辨识联合类型）

普通联合类型：

```typescript
type Value = string | number
```

可辨识联合类型：

```typescript
type Chunk =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; call: ToolCall }
```

其中 `type` 就是 Discriminant，用来区分数据类型。

```typescript
function handleChunk(chunk: Chunk) {
  if (chunk.type === 'text') {
    console.log(chunk.text)
  } else {
    console.log(chunk.call)
  }
}
```

TypeScript 会自动根据条件判断缩小类型范围，这叫 Type Narrowing。

<figure class="hx"><figcaption>按 type 缩小联合类型</figcaption><section data-scenarios="[[&quot;文本&quot;,[&quot;type｜text&quot;,&quot;可读｜chunk.text&quot;,&quot;不可读｜chunk.call&quot;]],[&quot;工具&quot;,[&quot;type｜tool-call&quot;,&quot;可读｜chunk.call&quot;,&quot;不可读｜chunk.text&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">文本</button><button type="button">工具</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这种设计非常适合 Agent 系统，因为 Agent 内部会产生很多不同类型的数据：文本、工具调用、工具结果、状态事件、错误事件等。

与使用 `any` 相比，可辨识联合类型可以让编译器帮助我们发现错误。

## 跟踪一次放行和一次拒绝

在第 1 课目录运行 `npm run demo`，再运行 `npm run trace`。在 `trace.mjs` 的 `history.push(result)` 处设断点。第一轮的 `call_1` 在第二轮怎样和工具结果配对？比较 `turn_1` 和 `turn_2`，拒绝时也要写回结果，否则模型不知道请求为什么没有完成。

## 本课小结

同一个请求可以多次进入模型。沿着调用 ID 对照工具请求和结果，再比较界面上的文字增量与会话中提交的最终回答，就能定位问题发生在哪一层。
