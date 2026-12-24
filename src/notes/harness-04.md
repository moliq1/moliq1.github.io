---
title: "Tool Calling 与 Tool Runtime"
date: "2026-12-15"
description: "设计工具注册表、参数校验、审批、中间件、超时与 MCP 适配，并将调用结果反馈给模型。"
series: agent
shortTitle: "工具调用与执行"
subtitle: "Tool Calling & Execution"
topic: deepseek-harness
lesson: 4
tags: [Tool Runtime, MCP, JSON Schema, Approval, Middleware]
draft: false
---

[MoliDSH 第 04 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-04) · [下载源码 ZIP](/examples/harness-04.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-04/README.md)

阅读顺序：[`schema.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-04/schema.ts) · [`middleware.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-04/middleware.ts) · [`runtime.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-04/runtime.ts) · [`mcp.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-04/mcp.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-04`，或在仓库中进入 `lessons/lesson-04`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

前三课我们已经完成了 Agent 的基本架构、Agent Loop、LLM Adapter 和 Streaming。

第三课的终点是：模型生成的工具调用参数已经拼接完成，Adapter 向 AgentLoop 输出了一个完整的 `ToolCall`。

第四课从这里开始。

**当大模型提出一个工具调用请求后，Harness 应该怎样判断它能不能执行、怎样执行、怎样处理执行结果？**

这不仅关系到 Agent 的能力，也关系到 Coding Agent 的安全性、可靠性和可扩展性。

## 1. 本课知识地图

<figure class="hx"><figcaption>工具运行时的四条执行路径</figcaption><div class="hx-map"><div><span>ToolCall<small>名称、参数、ID</small></span></div><div><span>JSON 解析<small>语法</small></span><span>Schema<small>类型与必填项</small></span></div><div><span>前置检查<small>审批与策略</small></span></div><div><span>本地函数<small>add、slow</small></span><span>MCP 客户端<small>demo__echo</small></span></div><div><span>后置处理<small>结果或结构化错误</small></span></div></div><section data-scenarios="[[&quot;正常参数&quot;, [&quot;add｜{\&quot;a\&quot;:12,\&quot;b\&quot;:30}&quot;, &quot;校验通过｜进入 pre。&quot;, &quot;execute｜调用 add，返回 42。&quot;, &quot;post｜isError 为 false。&quot;]], [&quot;参数类型错误&quot;, [&quot;add｜{\&quot;a\&quot;:\&quot;12\&quot;,\&quot;b\&quot;:30}&quot;, &quot;JSON.parse 成功｜a 是字符串。&quot;, &quot;Schema 拒绝｜$.a: expected number，INVALID_ARGUMENTS。&quot;]], [&quot;超时&quot;, [&quot;slow｜请求等待 100 ms，调用期限为 20 ms。&quot;, &quot;execute｜进入异步工具。&quot;, &quot;20 ms｜调用方收到 TIMEOUT。&quot;, &quot;稍后｜工具层可能仍然返回，不能据此推断没有副作用。&quot;]], [&quot;MCP&quot;, [&quot;安装｜将 echo 注册为 demo__echo。&quot;, &quot;审批｜模拟审批器允许执行。&quot;, &quot;调用｜remote echo: 你好&quot;, &quot;卸载｜移除 demo__echo，保留本地工具。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常参数</button><button type="button">参数类型错误</button><button type="button">超时</button><button type="button">MCP</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这一课还会为后面学习 Cordis 的 `events.ts`、`waterfall()`、`effect()` 和插件生命周期打下基础。

## 第一部分：阅读参考架构

### 2. Tool Calling 与 Tool Execution 是两回事

先区分三个概念。

| 概念             | 职责           | 所属模块                |
| -------------- | ------------ | ------------------- |
| Tool Calling   | 模型决定请求调用什么工具 | LLM                 |
| Tool Execution | 查找并执行对应工具    | Tool Runtime        |
| Tool Result    | 将执行结果反馈给模型   | Session + AgentLoop |

例如用户输入「计算 12 + 30」。

模型可能产生：

```typescript
const call = {
  id: 'call_001',
  name: 'add',
  arguments: '{"a":12,"b":30}'
}
```

但此时任何计算都还没有真正发生。

这个对象只是一份行动请求。

真正进行计算的是 Harness 中注册的 JavaScript 函数。模型没有直接执行该函数的权限。

这是 Agent 安全架构中的一个重要边界：

**LLM 产生的 ToolCall 应当被视为不可信输入，而不是必须执行的命令。**

### 3. 今天重点阅读的源码

| 源码                                                                                                                             | 重点                  |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| `llm/src/index.ts`               | ToolSchema、ToolCall |
| `tools/src/index.ts`           | 核心工具运行时             |
| `tool-time/src/index.ts`   | 工具插件注册              |
| `tool-fs/src/index.ts`       | 文件工具与访问限制           |
| `cordis/src/events.ts`       | waterfall 实现        |
| `agent-loop/src/index.ts` | 工具执行与反馈             |
| `tests/agent.ts`                            | 审批、注销、热插拔测试         |

其中最重要的是 `tools/src/index.ts` 和 `cordis/src/events.ts`。

### 3.1 参考实现的三个工具类型

以下是原项目中的真实类型定义。

```typescript
export interface ToolDefinition extends ToolSchema {
  execute(
    args: any,
    exec: ToolExecution
  ): Promise<string> | string
}

export interface ToolExecution {
  name: string
  args: any
  sessionId?: string
}

export interface ToolResult {
  content: string
  isError?: boolean
}
```

它们分别代表三个阶段。

**ToolDefinition · 工具定义**

系统启动时注册

工具名称、功能描述、参数 Schema、实际执行函数。

**ToolExecution · 一次工具执行**

模型提出工具调用时创建

本次调用的工具名称、实际参数、所属 Session。

**ToolResult · 工具执行结果**

执行结束后返回

结果内容、是否发生错误。

同一个 `ToolDefinition` 可以对应成千上万次 `ToolExecution`，每次执行又产生自己的 `ToolResult`。

这种设计类似于类与实例的关系，但它们本身并不一定需要用 class 实现。

### 3.2 ToolRuntime 的核心源码

参考实现使用一个 Map 来保存所有工具。

```typescript
export class ToolRuntime extends Service {

  private tools =
    new Map<string, ToolDefinition>()

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  // register()
  // list()
  // execute()
}
```

工具运行时最重要的三个 API：

| 方法           | 使用者       | 作用           |
| ------------ | --------- | ------------ |
| `register()` | 工具插件      | 将工具安装到运行时    |
| `list()`     | AgentLoop | 获取提供给模型的工具清单 |
| `execute()`  | AgentLoop | 执行模型请求的工具    |

我们今天将保留这个核心结构，并在它之上增加更严格的参数校验、审批、超时以及 MCP 工具适配能力。

### 4. 本课完整实战源码

本课的教学项目已经编写完成，并通过了实际运行、TypeScript 严格模式检查以及 25 项自动化测试。

目录结构：

```plaintext
harness-04/
├── types.ts        # ToolCall、ToolDefinition、ToolResult
├── schema.ts       # 手写 JSON Schema 校验器
├── middleware.ts   # 手写洋葱中间件
├── runtime.ts      # 完整 Tool Runtime
├── tools.ts        # 本地工具实现
├── mcp.ts          # MCP 工具适配层
├── agent.ts        # 与 AgentLoop 集成
├── demo.ts         # 综合运行演示
├── test.ts         # 25 项自动化测试
├── package.json
├── tsconfig.json
└── README.md
```

解压后在 VS Code 中打开：

```bash
# Node.js >= 22.18
npm run demo

# 自动化测试
npm test

# 可选：TypeScript 类型检查
npm install
npm run check
```

核心项目没有第三方运行时依赖，不需要 GPU，也不需要 API Key。

MCP 部分使用模拟客户端完成离线测试，同时在 README 中提供了官方 MCP SDK v2 的真实服务接入示例。真实 MCP Server 尚未联调。

## 第二部分：JSON Schema 与工具参数校验

### 5. 为什么工具需要 JSON Schema？

假设我们定义了一个普通的 TypeScript 函数：

```typescript
function add(a: number, b: number): number {
  return a + b
}
```

TypeScript 可以帮助开发者检查参数类型。

但是大模型无法直接读取 TypeScript 的类型系统。

而且 TypeScript 类型在转换为 JavaScript 后会被擦除。

因此，我们需要一种可以通过网络传输、可以被模型理解、也可以在运行时进行验证的参数描述格式。

这就是 JSON Schema。

### 5.1 一个完整的工具定义

```typescript
const addTool = {
  name: 'add',

  description: '计算两个数字的和',

  parameters: {
    type: 'object',

    properties: {
      a: { type: 'number' },
      b: { type: 'number' }
    },

    required: ['a', 'b'],

    additionalProperties: false
  },

  execute(args) {
    return String(args.a + args.b)
  }
}
```

它实际上包含两部分。

<figure class="hx"><figcaption>工具定义的边界</figcaption><div class="hx-map"><div><span>公开给模型<small>name、description、parameters</small></span><span>仅宿主可用<small>execute、权限与执行环境</small></span></div></div></figure>

只有运行时能够真正执行工具。

JSON Schema 中最常用的关键字：

| 关键字                       | 含义           |
| ------------------------- | ------------ |
| `type`                    | 数据类型         |
| `properties`              | 对象的属性定义      |
| `required`                | 必须存在的属性      |
| `additionalProperties`    | 是否允许其他属性     |
| `items`                   | 数组元素的 Schema |
| `enum`                    | 允许的值         |
| `minimum` / `maximum`     | 数字范围         |
| `minLength` / `maxLength` | 字符串长度限制      |
| `description`             | 参数说明         |

一个容易忽略的细节是：`properties` 中定义的属性默认并不是必填项，必须通过 `required` 单独声明。如果不限制 `additionalProperties`，默认也允许额外属性。

### 5.2 JSON Schema 交互式实验

<figure class="hx"><figcaption>Schema 校验与 JSON 解析</figcaption><div class="hx-map"><div><span>JSON.parse<small>语法</small></span></div><div><span>validate<small>结构</small></span></div><div><span>Tool<small>执行</small></span></div></div><section data-scenarios="[[&quot;合法&quot;, [&quot;args｜{\&quot;a\&quot;:12,\&quot;b\&quot;:30}&quot;, &quot;JSON｜解析成功&quot;, &quot;Schema｜a,b 均为 number&quot;, &quot;tool｜42&quot;]], [&quot;缺字段&quot;, [&quot;args｜{\&quot;a\&quot;:12}&quot;, &quot;JSON｜成功&quot;, &quot;Schema｜缺 b&quot;, &quot;result｜INVALID_ARGUMENTS&quot;]], [&quot;类型错误&quot;, [&quot;args｜{\&quot;a\&quot;:\&quot;12\&quot;,\&quot;b\&quot;:30}&quot;, &quot;JSON｜成功&quot;, &quot;Schema｜$.a 不是 number&quot;, &quot;result｜INVALID_ARGUMENTS&quot;]], [&quot;额外字段&quot;, [&quot;args｜{\&quot;a\&quot;:12,\&quot;b\&quot;:30,\&quot;x\&quot;:1}&quot;, &quot;Schema｜additionalProperties=false&quot;, &quot;result｜拒绝&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">合法</button><button type="button">缺字段</button><button type="button">类型错误</button><button type="button">额外字段</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

对照演示和下方的校验代码，考虑两种变化。

第一种，把数字 `12` 改成字符串 `"12"`。

第二种，删除 `required` 或开启 `additionalProperties`，观察校验规则发生了什么变化。

这能够帮助你理解 Schema 并不是简单的类型注释，而是运行时可以执行的一组约束。

### 5.3 JSON.parse 不等于参数校验

这是非常常见的错误。

```typescript
const args = JSON.parse(call.arguments)
```

成功执行 `JSON.parse()` 只能证明输入是可以解析的 JSON。

例如：

```typescript
JSON.parse('{"a":"12","b":30}')
```

它完全合法，但并不是 `add` 工具需要的参数类型。

如果 JavaScript 直接执行：

```typescript
console.log("12" + 30)
```

结果是：

```plaintext
1230
```

而不是 42。

因此工具参数应该经历两次检查：

1. 用 `JSON.parse()` 检查字符串语法并得到运行时值。
2. 用 Schema 校验类型、必填属性和取值范围。校验通过后再进入授权与执行流程。

### 5.4 手写一个最小参数校验器

本课的 `schema.ts` 实现了一个递归 JSON Schema 校验器。

先看一个能够独立运行的简化版本：

```typescript

function validateAdd(
  args: unknown
): args is { a: number; b: number } {

  if (
    typeof args !== 'object' ||
    args === null ||
    Array.isArray(args)
  ) {
    return false
  }

  if (!('a' in args) || !('b' in args)) {
    return false
  }

  return (
    typeof args.a === 'number' &&
    Number.isFinite(args.a) &&
    typeof args.b === 'number' &&
    Number.isFinite(args.b) &&
    Object.keys(args).length === 2
  )
}

const args: unknown = JSON.parse(
  '{"a":12,"b":30}'
)

if (validateAdd(args)) {
  console.log(args.a + args.b)
}

```

输出：

```plaintext
42
```

这里出现了一个重要的 TypeScript 知识。

#### Type Predicate（类型谓词）

```typescript
args is { a: number; b: number }
```

这表示：当 `validateAdd()` 返回 `true` 时，TypeScript 可以将 `args` 从 `unknown` 缩小为明确的对象类型。

<figure class="hx"><figcaption>类型守卫</figcaption><section data-scenarios="[[&quot;通过&quot;,[&quot;输入｜unknown&quot;,&quot;校验｜a 和 b 均为数字&quot;,&quot;结果｜可以计算 args.a + args.b&quot;]],[&quot;拒绝&quot;,[&quot;输入｜unknown&quot;,&quot;校验｜a 为字符串&quot;,&quot;结果｜保留 unknown，返回参数错误&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">通过</button><button type="button">拒绝</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

注意，TypeScript 会相信你编写的类型谓词。如果谓词逻辑本身写错，它并不能保证运行时安全。

这就是为什么 Harness 中处理来自 LLM、网络接口、用户输入的数据时，应优先使用 `unknown`，而不是 `any`。

| any      | unknown       |
| -------- | ------------- |
| 基本跳过类型检查 | 必须先确认类型       |
| 可以直接访问属性 | 需要 Type Guard |
| 容易隐藏错误   | 更适合外部数据       |

参考实现原版 `ToolExecution.args` 使用的是 `any`，我们第四课的教学版本改成了先解析为 `unknown`，通过校验后再进入运行时。

完整的 `schema.ts` 支持对象、数组、基本类型、必填属性、枚举和部分范围约束。遇到尚未实现的 Schema 关键字会拒绝注册，而不是悄悄忽略。

生产系统应使用 Ajv 等成熟的 JSON Schema 校验库，不应直接把我们的教学校验器当作完整标准实现。

## 第三部分：Tool Registry 与工具热插拔

### 6. 从零实现工具注册系统

第二课已经学习过 Map 和 Closure，现在我们将它们进一步应用到 Harness 的工具管理系统。

参考实现原版源码：

```typescript
register(tool: ToolDefinition) {
  if (this.tools.has(tool.name)) {
    throw new Error(
      `tool "${tool.name}" already registered`
    )
  }

  this.tools.set(tool.name, tool)

  this.ctx.emit('tools/change')

  return () => {
    this.tools.delete(tool.name)

    this.ctx.emit('tools/change')
  }
}
```

关键点是 `register()` 返回的不是 ToolDefinition，而是一个注销函数。

我们的第四课版本增加了工具名称校验、Schema 校验、注册快照以及旧注销函数的身份检查。

核心代码可以简化成这样：

```typescript
register(tool: ToolDefinition): () => void {
  if (this.registry.has(tool.name)) {
    throw new Error('duplicate tool')
  }

  const saved = {
    ...tool
  }

  this.registry.set(saved.name, saved)

  return () => {
    if (this.registry.get(saved.name) === saved) {
      this.registry.delete(saved.name)
    }
  }
}
```

### 6.1 为什么需要身份检查？

看下面的执行过程：

```typescript
const off1 = tools.register(tool1)

off1()

const off2 = tools.register(tool2)

// tool1 与 tool2 名称相同

off1()
```

如果注销函数只是根据名称删除：

```typescript
this.registry.delete(tool.name)
```

那么第二次调用旧的 `off1()`，可能会把新注册的 `tool2` 删除。

我们的版本会检查当前 Map 中的对象是不是最初注册的那个对象。

<figure class="hx"><figcaption>工具注册表的生命周期</figcaption><div class="hx-map"><div><span>register<small>Schema、execute</small></span></div><div><span>Map<small>name → definition</small></span></div><div><span>list<small>供模型读取</small></span></div><div><span>dispose<small>删除本次注册</small></span></div></div><section data-scenarios="[[&quot;安装再卸载&quot;, [&quot;register｜add&quot;, &quot;list｜[add]&quot;, &quot;off()｜删除 add&quot;, &quot;list｜[]&quot;]], [&quot;过期 disposer&quot;, [&quot;register｜add A&quot;, &quot;dispose A｜移除 A&quot;, &quot;register｜add B&quot;, &quot;旧 off A｜身份不同，不删除 B&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">安装再卸载</button><button type="button">过期 disposer</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这是一种很小的改进，但对于需要支持动态安装、卸载插件的 Harness 来说，非常有价值。

### 6.2 list() 为什么需要 map？

参考实现的参考代码：

```typescript
list(): ToolSchema[] {
  return [...this.tools.values()]
    .map(({
      name,
      description,
      parameters
    }) => ({
      name,
      description,
      parameters
    }))
}
```

它只返回 ToolSchema，不返回 `execute()`。

因此 AgentLoop 可以安全地把工具说明交给 LLM Adapter。

```typescript
llm.stream({
  messages,
  tools: tools.list()
})
```

一个动态注册的工具，在下一轮模型调用时就可以出现在工具清单中。

反过来，如果工具在执行之前已经被卸载，即使模型仍然记得它，也应该由 ToolRuntime 拒绝调用。

## 第四部分：Middleware 与洋葱模型

### 7. 为什么 Agent 需要 Middleware？

假设现在的工具执行代码非常简单：

```typescript
async execute(call: ToolCall) {
  const tool = this.registry.get(call.name)

  return await tool.execute(call.args)
}
```

随着 Agent 功能不断增加，你可能需要加入权限审批、执行日志、性能统计、超时控制、错误处理、结果截断等功能。

如果全部直接写进 `execute()`，这个函数会越来越复杂。

Middleware（中间件）就是用来解决这个问题的。

它允许我们在不修改核心业务代码的情况下，为业务流程增加额外能力。

### 7.1 理解洋葱模型

<figure class="hx"><figcaption>请求向内，结果向外</figcaption><div class="hx-map"><div><span>外层 before</span></div><div><span>内层 before</span></div><div><span>执行工具</span></div><div><span>内层 after</span></div><div><span>外层 after</span></div></div></figure>

请求从外层进入内层，执行完真正的业务逻辑后，再从内层逐层返回。

因此每个 Middleware 都可以：

- 在真正执行之前进行检查。
- 决定是否继续执行。
- 等待执行结果。
- 在执行之后处理结果。

这和 Koa 框架的中间件设计思想很相似。

### 7.2 从最简单的 Middleware 开始

先不看 Cordis，我们直接写两个中间件函数。

```typescript

async function middlewareA(
  next: () => Promise<void>
) {
  console.log('A: before')

  await next()

  console.log('A: after')
}

async function middlewareB(
  next: () => Promise<void>
) {
  console.log('B: before')

  await next()

  console.log('B: after')
}

async function executeTool() {
  console.log('执行工具')
}

await middlewareA(() =>
  middlewareB(() =>
    executeTool()
  )
)

```

输出：

```plaintext
A: before
B: before
执行工具
B: after
A: after
```

你可能会发现，它实际上就是异步函数的嵌套调用。

但是如果有十个中间件，我们不希望手动嵌套十次。

因此需要一个自动组合中间件的函数。

### 7.3 从零手写 compose()

这是本课最值得你独立实现的代码之一。

对应下载源码中的 `middleware.ts`。

```typescript

export type Middleware<C, R> = (
  ctx: C,
  next: () => Promise<R>
) => R | Promise<R>

export async function compose<C, R>(
  hooks: readonly Middleware<C, R>[],
  ctx: C,
  terminal: () => R | Promise<R>
): Promise<R> {

  let index = -1

  async function dispatch(
    i: number
  ): Promise<R> {

    if (i <= index) {
      throw new Error(
        'next() called twice'
      )
    }

    index = i

    const hook = hooks[i]

    if (!hook) {
      return terminal()
    }

    return hook(
      ctx,
      () => dispatch(i + 1)
    )
  }

  return dispatch(0)
}

```

使用方式：

```typescript
const hooks: Middleware<object, number>[] = [
  async (ctx, next) => {
    console.log('A: before')
    const result = await next()
    console.log('A: after')
    return result
  },

  async (ctx, next) => {
    console.log('B: before')
    const result = await next()
    console.log('B: after')
    return result
  }
]

const result = await compose(
  hooks,
  {},
  () => {
    console.log('执行工具')
    return 42
  }
)

console.log(result)
```

<figure class="hx"><figcaption>洋葱 Middleware 的执行顺序</figcaption><div class="hx-map"><div><span>A<small>logger before</small></span></div><div><span>B<small>timer before</small></span></div><div><span>terminal<small>真实工具</small></span></div><div><span>B<small>timer after</small></span></div><div><span>A<small>logger after</small></span></div></div><section data-scenarios="[[&quot;正常&quot;, [&quot;A｜进入&quot;, &quot;B｜进入&quot;, &quot;terminal｜执行&quot;, &quot;B｜离开&quot;, &quot;A｜离开&quot;]], [&quot;中途拦截&quot;, [&quot;A｜进入&quot;, &quot;B｜拒绝，不调用 next&quot;, &quot;A｜执行 finally&quot;, &quot;结果｜工具未执行&quot;]], [&quot;错误&quot;, [&quot;A｜进入&quot;, &quot;B｜进入&quot;, &quot;terminal｜抛错&quot;, &quot;B｜finally&quot;, &quot;A｜finally&quot;, &quot;error｜上层处理&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常</button><button type="button">中途拦截</button><button type="button">错误</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 7.4 TypeScript 知识：泛型 Generics

注意这一段：

```typescript
type Middleware<C, R> = (
  ctx: C,
  next: () => Promise<R>
) => R | Promise<R>
```

这里的 `C` 和 `R` 是泛型参数。

- `C` 代表 Context 的类型。
- `R` 代表 Result 的类型。

我们不需要为每一种中间件重新实现 `compose()`。

例如：

```typescript
type PreMiddleware =
  Middleware<Execution, Decision>

type ExecuteMiddleware =
  Middleware<Execution, ToolResult>

type PostMiddleware =
  Middleware<PostContext, ToolResult>
```

三种中间件具有不同的数据结构，但是可以共享同一个组合函数。

这就是泛型的价值：**复用算法，同时保留类型安全。**

### 7.5 为什么禁止重复调用 next()？

考虑下面的代码：

```typescript
async function middleware(ctx, next) {
  await next()
  await next()
}
```

如果没有保护机制，工具可能会被执行两次。

对于查询时间、计算数字来说，影响可能不大。

但是对于修改文件、发送邮件、提交订单等具有副作用的操作，重复执行就可能造成严重问题。

因此我们的 `compose()` 使用：

```typescript
if (i <= index) {
  throw new Error('next() called twice')
}
```

它会阻止重复进入已经执行过的中间件或终端函数。

注意，这不是完整的业务幂等机制。重新发起一次新的 ToolCall，仍然可能导致工具再次执行。涉及外部副作用时，还需要单独设计幂等键、审计记录和执行状态。

## 第五部分：深入 Cordis 的 waterfall

### 8. 参考实现是怎样实现中间件的？

对照参考代码：`packages/cordis/src/events.ts`。

它的 `waterfall()` 实现非常精简。

```typescript
waterfall(...args: any[]) {

  const cbs =
    this.dispatch('waterfall', args)

  const inner = args.pop()

  const next = (): any => {
    const cb = cbs.shift() ?? inner

    return cb(...args)
  }

  args.push(next)

  return next()
}
```

这段代码值得逐行理解。

### 8.1 第一步：找到所有监听器

```typescript
const cbs =
  this.dispatch('waterfall', args)
```

假设我们已经注册了两个监听器。

```typescript
ctx.on('tools/execute', middlewareA)

ctx.on('tools/execute', middlewareB)
```

调用：

```typescript
ctx.waterfall(
  'tools/execute',
  exec,
  defaultExecute
)
```

`dispatch()` 会取出对应事件的监听器，移除事件名称等分发参数。

此时可以近似理解成：

```typescript
cbs = [middlewareA, middlewareB]

args = [exec, defaultExecute]
```

### 8.2 第二步：取出默认实现

```typescript
const inner = args.pop()
```

执行之后：

```typescript
inner = defaultExecute

args = [exec]
```

`inner` 就是洋葱模型最里面真正的业务函数。

### 8.3 第三步：创建 next()

```typescript
const next = () => {
  const cb = cbs.shift() ?? inner

  return cb(...args)
}
```

这里的 `shift()` 会从数组的头部取出一个元素。

第一次调用：

```typescript
cbs.shift()
// middlewareA
```

第二次调用：

```typescript
cbs.shift()
// middlewareB
```

第三次调用：

```typescript
cbs.shift()
// undefined
```

当没有更多监听器时，使用 `?? inner` 进入默认实现。

### 8.4 第四步：把 next 传递给中间件

```typescript
args.push(next)

return next()
```

此时：

```typescript
args = [exec, next]
```

因此执行的实际效果就是：

```typescript
middlewareA(exec, next)
```

A 可以继续调用 next，进入 B。

B 再调用 next，就进入默认执行函数。

整个洋葱链就是这样构建出来的。

<figure class="hx"><figcaption>普通数据流水线与 Cordis waterfall</figcaption><div class="hx-map"><div><span>处理器 A<small>输入</small></span></div><div><span>处理器 B<small>next / 输出</small></span></div><div><span>默认实现<small>terminal</small></span></div></div><section data-scenarios="[[&quot;数据变换&quot;, [&quot;input｜\&quot; hello \&quot;&quot;, &quot;A｜trim 后为 hello&quot;, &quot;B｜转大写 HELLO&quot;, &quot;output｜HELLO&quot;]], [&quot;Cordis 洋葱&quot;, [&quot;A｜before&quot;, &quot;B｜before&quot;, &quot;default｜执行真实函数&quot;, &quot;B｜after&quot;, &quot;A｜after&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">数据变换</button><button type="button">Cordis 洋葱</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 8.5 我们的 compose 与 Cordis waterfall 有何区别？

| 特征         | Cordis waterfall | 本课 compose        |
| ---------- | ---------------- | ----------------- |
| 中间件来源      | Event Bus 监听器    | 函数数组              |
| 执行方式       | `shift()`        | `dispatch(index)` |
| 支持短路       | 是                | 是                 |
| 支持洋葱模型     | 是                | 是                 |
| 返回值类型      | 较多 `any`         | 泛型约束              |
| 重复 next 检查 | 当前迷你源码没有         | 有                 |
| 插件卸载自动取消监听 | 是                | 暂时手动              |

你现在已经学会了 Cordis 五种事件模式中最重要的一种。等第九课正式阅读 Event Bus 时，我们会将 `emit`、`parallel`、`serial`、`bail`、`waterfall` 全部实现出来。

## 第六部分：三阶段 Tool Execution Pipeline

### 9. 参考实现的工具执行管线

现在重新对照参考模块 `packages/tools/src/index.ts`。

你应该可以理解作者为什么大量使用 `waterfall()` 了。

下面是从原项目源码中整理出的核心执行逻辑。

```typescript
async execute(
  exec: ToolExecution
): Promise<ToolResult> {

  const decision = await this.ctx.waterfall(
    'tools/pre-execute',
    exec,
    async () => ({ allow: true })
  )

  let result: ToolResult

  if (!decision.allow) {
    result = {
      content: `已拦截：${decision.reason}`,
      isError: true
    }
  } else {
    result = await this.ctx.waterfall(
      'tools/execute',
      exec,
      async () => {
        const tool = this.tools.get(exec.name)

        if (!tool) {
          return {
            content: '没有这个工具',
            isError: true
          }
        }

        try {
          return {
            content: await tool.execute(
              exec.args,
              exec
            )
          }
        } catch (error: any) {
          return {
            content: `工具出错：${error.message}`,
            isError: true
          }
        }
      }
    )
  }

  result = await this.ctx.waterfall(
    'tools/post-execute',
    exec,
    result,
    async () => result
  )

  this.ctx.emit('tools/result', exec, result)

  return result
}
```

这里的三个 waterfall 是三个独立的扩展点，不是同一个嵌套的洋葱。

<figure class="hx"><figcaption>一次执行的三个阶段</figcaption><div class="hx-map"><div><span>pre-execute<small>校验权限</small></span></div><div><span>放行<small>执行工具</small></span><span>拦截<small>产生错误结果</small></span></div><div><span>post-execute<small>记录并返回结果</small></span></div></div></figure>

一个非常重要的细节是：即使工具在 Pre-Execute 阶段被拒绝，参考实现仍然会进入 Post-Execute 阶段。

这样就可以统一记录成功、失败和拦截的结果。

不过，如果中间件自身抛出未捕获异常，原版实现并不能保证一定进入 Post-Execute。我们的教学版本对此增加了额外处理。

### 9.1 各个阶段应该做什么？

| 扩展能力          | 适合的位置              |
| ------------- | ------------------ |
| 参数 Schema 校验  | 进入执行管线之前           |
| 工具权限检查        | Pre                |
| 用户确认          | Pre / Approval     |
| 记录执行耗时        | Execute Middleware |
| 实际调用本地工具      | Execute            |
| 调用 MCP Server | Execute            |
| 执行结果截断        | Post               |
| 结果格式转换        | Post               |
| 工具调用审计        | Pre + Post         |

不要把所有逻辑都放进一个万能的中间件中。阶段划分本身就是 Harness 的设计能力之一。

## 第七部分：权限审批机制

### 10. 如何实现 Coding Agent 的权限控制？

例如 Agent 可以使用以下工具：

| 工具            | 风险       | 教学审批策略    |
| ------------- | -------- | --------- |
| `get_time`    | 低        | 自动允许      |
| `add`         | 低        | 自动允许      |
| `read_file`   | 可能读取敏感数据 | 检查路径与访问范围 |
| `write_file`  | 修改用户数据   | 视工作区授权而定  |
| `delete_file` | 可能不可逆    | 明确确认      |
| 外部 MCP 工具     | 依赖具体能力   | 默认需要审批    |

这些只是示例策略，并不意味着所有真实 Agent 都必须采用相同规则。

权限判断不能只根据工具名称，还应该考虑参数、资源范围、用户授权、执行环境以及可能产生的副作用。

### 10.1 参考实现原版审批插件

项目的 `tests/agent.ts` 中已经包含一个审批演示。

```typescript
const guard = app.plugin({

  name: 'guard',

  apply(ctx: Context) {

    ctx.on(
      'tools/pre-execute',
      (exec: any, next: () => any) => {

        return exec.name === 'get_time'

          ? {
              allow: false,
              reason: '演示拦截'
            }

          : next()
      }
    )
  }
})
```

核心就在这里：

```typescript
return {
  allow: false,
  reason: '演示拦截'
}
```

中间件没有调用 `next()`，而是直接返回结果。

这叫 Short Circuit（短路）。

洋葱模型的内层不会继续执行。

如果调用：

```typescript
await guard.dispose()
```

Cordis 会自动取消这个插件注册的事件监听器。

审批机制也就被移除了。

当然，这只是原项目的拦截演示，并不是真正的人工审批 UI。

### 10.2 手写异步审批系统

实际审批可能需要等待用户点击允许或拒绝。

因此我们的 ToolRuntime 定义了：

```typescript
type Decision =
  | { allow: true }
  | { allow: false; reason: string }

type Approver = (
  exec: Execution
) => Decision | Promise<Decision>
```

创建 Runtime 时，将审批函数注入进去。

```typescript
const runtime = new ToolRuntime(
  async exec => {

    // 实际项目中，可以等待 UI 用户确认。
    // 此处仅为模拟审批。

    console.log(exec.call.name)
    console.log(exec.args)

    return {
      allow: false,
      reason: '用户拒绝执行'
    }
  }
)
```

需要审批的工具会声明：

```typescript
requiresApproval: true
```

教学版本规定：如果一个工具需要审批，但系统没有配置审批器，就默认拒绝，而不是默认允许。

### 10.3 审批交互模拟

<figure class="hx"><figcaption>权限审批路径</figcaption><div class="hx-map"><div><span>已校验参数<small>Execution</small></span></div><div><span>Pre<small>策略检查</small></span></div><div><span>Approval<small>需要审批？</small></span></div><div><span>Execute<small>实际调用</small></span></div><div><span>Post<small>结果</small></span></div></div><section data-scenarios="[[&quot;允许&quot;, [&quot;Pre｜pass&quot;, &quot;Approval｜用户允许此调用&quot;, &quot;Registry｜仍为同一工具&quot;, &quot;Execute｜运行&quot;, &quot;Post｜成功&quot;]], [&quot;拒绝&quot;, [&quot;Pre｜pass&quot;, &quot;Approval｜用户拒绝或没有审批器&quot;, &quot;Execute｜未运行&quot;, &quot;Post｜DENIED&quot;]], [&quot;审批期间卸载&quot;, [&quot;Approval｜等待用户&quot;, &quot;Registry｜工具被注销&quot;, &quot;Approval｜允许&quot;, &quot;Execute｜快照身份检查失败&quot;, &quot;Post｜UNKNOWN_TOOL&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">允许</button><button type="button">拒绝</button><button type="button">审批期间卸载</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

最重要的设计思想是：**审批应该绑定已经校验过的具体调用和参数，而不是给模型一张无限制的通行证。**

本课代码还会冻结解析后的参数，并在审批结束后检查工具是否仍然是之前注册的实现，以减少审批期间参数或工具被替换的问题。

不过，中间件仍然是可信代码，整个教学 Runtime 并不是安全沙箱。

## 第八部分：工具超时与取消

### 11. 为什么仅有 maxSteps 还不够？

在第二课中，我们用 `maxSteps = 8` 防止 Agent 无限调用模型。

但它无法解决工具本身一直不返回的问题。

```typescript
await tool.execute(args)
```

如果某个工具一直处于等待状态，Agent 就无法进入下一轮。

因此，需要增加 Timeout。

### 11.1 最简单的超时实现：Promise.race()

先做一个独立实验。

```typescript

const sleep = (ms: number) =>
  new Promise<void>(resolve =>
    setTimeout(resolve, ms)
  )

async function slowTool() {
  await sleep(2000)

  console.log('工具实际执行完毕')

  return 'success'
}

const timeout = new Promise<never>(
  (_, reject) => {

    setTimeout(() => {
      reject(new Error('Timeout'))
    }, 500)
  }
)

try {
  const result = await Promise.race([
    slowTool(),
    timeout
  ])

  console.log(result)

} catch (error) {
  console.log(String(error))
}

```

输出：

```plaintext
Error: Timeout
工具实际执行完毕
```

为什么超时之后，工具竟然还会继续执行？

因为 `Promise.race()` 只是让调用方获得最先完成的 Promise 的结果。

**它不会自动取消其他 Promise。**

只有底层工具支持取消时，才有机会在超时后及时停止并清理资源。

### 11.2 正确引入 AbortController

我们在第三课学习过 AbortController，现在将它用于工具执行。

```typescript
import {
  setTimeout as sleep
} from 'node:timers/promises'

async function slowTool(
  signal: AbortSignal
) {

  try {
    await sleep(2000, undefined, {
      signal
    })

    return 'success'

  } finally {
    console.log('清理工具资源')
  }
}

const controller = new AbortController()

const timer = setTimeout(() => {
  controller.abort()
}, 500)

try {
  console.log(
    await slowTool(controller.signal)
  )
} catch (error) {
  console.log('工具已取消')
} finally {
  clearTimeout(timer)
}
```

本课完整实现结合了两种机制：

`Promise.race()` 负责限制调用方等待的时间；`AbortSignal` 负责通知工具尽快停止。

同时会传递上层 Agent 请求的取消信号。

### 11.3 交互式超时实验

<figure class="hx"><figcaption>等待超时不等于工具停止</figcaption><div class="hx-map"><div><span>withDeadline<small>AbortController</small></span></div><div><span>race<small>工具 / stopped</small></span></div><div><span>finally<small>清理定时器</small></span></div></div><section data-scenarios="[[&quot;支持 signal&quot;, [&quot;0ms｜开始 slow&quot;, &quot;20ms｜deadline，abort&quot;, &quot;tool｜响应 signal，停止&quot;, &quot;结果｜TIMEOUT&quot;]], [&quot;忽略 signal&quot;, [&quot;0ms｜开始 slow&quot;, &quot;20ms｜deadline，返回 TIMEOUT&quot;, &quot;100ms｜底层工具可能仍完成&quot;, &quot;风险｜不可把超时理解为无副作用&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">支持 signal</button><button type="button">忽略 signal</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 11.4 生产环境还需要注意什么？

AbortController 无法强制停止所有代码。例如，一个无限循环的同步 JavaScript 函数可能直接阻塞整个 Node.js 线程。

对于这种情况，真正的隔离需要 Worker Thread、独立进程或其他沙箱机制。

而且取消一个请求不等于撤销之前产生的副作用。

如果一个工具已经写入文件或者向外部系统提交了操作，超时并不会自动恢复之前的状态。

因此，对具有副作用的工具，不能因为出现 Timeout 就盲目重试。

本课 `runtime.ts` 的默认 deadline 是 5000ms，覆盖 Pre、Approval 和 Execute 三个阶段，不覆盖 Post、队列等待或参数解析。生产系统还需要分别管理这些阶段的超时预算。

## 第九部分：串行与并行工具执行

### 12. 参考实现当前是怎样执行多个工具的？

对照参考模块 `packages/agent-loop/src/index.ts`。

真实代码：

```typescript
for (const call of calls) {

  let args = {}

  try {
    args = JSON.parse(
      call.arguments || '{}'
    )
  } catch {}

  this.ctx.emit(
    'agent/tool-call',
    session,
    call
  )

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

注意这个 `await` 位于 `for...of` 循环内部。

因此，参考实现当前是串行执行多个工具的。

假设模型一次请求读取三个文件。

**Serial Execution · 串行执行**

理论总耗时：3 秒

**Parallel Execution · 并发执行**

理想总耗时：1 秒，假设三个任务彼此独立且主要在等待 I/O。

### 12.1 Promise.all()

如果多个工具之间没有依赖关系，可以这样执行：

```typescript
const results = await Promise.all(
  calls.map(call =>
    runtime.execute(call)
  )
)
```

需要注意两个细节。

第一，`Promise.all()` 返回的结果顺序与输入 Promise 的顺序一致，而不是实际完成时间的顺序。

第二，如果其中一个 Promise 被拒绝，`Promise.all()` 会拒绝，但不会自动取消其他正在执行的工具。

如果希望等待所有任务的成功或失败，可以使用：

```typescript
Promise.allSettled()
```

我们的 ToolRuntime 将多数工具执行错误转换成 `ToolResult`，所以不必因为某个普通工具报错，就让整个批次直接抛出异常。

### 12.2 并发限制

假设模型一次提出了 100 个工具调用。

如果直接使用 Promise.all，可能同时启动 100 个任务，造成服务器资源压力、API 限流或文件系统竞争。

因此，需要限制并发数。

本课 `runBatch()` 使用一个简单的 Worker Pool（工作池）。

下面是提取出来的核心算法：

```typescript

async function runPool<T, R>(
  items: T[],
  limit: number,
  execute: (item: T) => Promise<R>
): Promise<R[]> {

  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error('Invalid concurrency')
  }

  const results: R[] = []

  let cursor = 0

  const workers = Array.from(
    {
      length: Math.min(limit, items.length)
    },
    async () => {

      while (cursor < items.length) {

        const i = cursor++

        results[i] =
          await execute(items[i])
      }
    }
  )

  await Promise.all(workers)

  return results
}

```

这里涉及 JavaScript 中的一个重要细节。

在 `const i = cursor++` 与紧接着的代码之间没有 `await`，因此同一个 JavaScript 线程中的其他 Worker 不会在这条同步操作中途抢占执行。

每个 Worker 得到自己的索引，然后等待工具执行，执行完成后继续领取下一个任务。

### 12.3 并发调度模拟

<figure class="hx"><figcaption>三个等待任务的串行与并行</figcaption><div class="hx-map"><div><span>A<small>500 ms</small></span><span>B<small>1000 ms</small></span><span>C<small>1500 ms</small></span></div><div><span>调度<small>worker</small></span></div><div><span>结果<small>按输入顺序</small></span></div></div><section data-scenarios="[[&quot;串行&quot;, [&quot;0ms｜A 开始&quot;, &quot;500ms｜A 完成，B 开始&quot;, &quot;1500ms｜B 完成，C 开始&quot;, &quot;3000ms｜C 完成&quot;]], [&quot;无限并行（理论）&quot;, [&quot;0ms｜A/B/C 同时开始&quot;, &quot;500ms｜A 完成&quot;, &quot;1000ms｜B 完成&quot;, &quot;1500ms｜C 完成&quot;]], [&quot;并发上限 2&quot;, [&quot;0ms｜A/B 开始&quot;, &quot;500ms｜A 完成，C 开始&quot;, &quot;1000ms｜B 完成&quot;, &quot;2000ms｜C 完成&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">串行</button><button type="button">无限并行（理论）</button><button type="button">并发上限 2</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 12.4 什么工具可以并行执行？

不能因为模型在同一轮输出了多个 ToolCall，就认为所有调用都可以安全并行。

例如：

```plaintext
read_file("a.ts")
read_file("b.ts")
```

在通常的只读场景中可以并发。

而：

```plaintext
write_file("a.ts", ...)
read_file("a.ts")
```

如果读操作依赖写操作的结果，就必须保证执行顺序。

还有：

```plaintext
write_file("a.ts", ...)
write_file("a.ts", ...)
```

可能发生写入竞争。

因此，本课教学 Runtime 要求工具显式声明：

```typescript
parallelSafe: true
```

并且整个并行批次不得包含需要审批的工具。

这是为了学习而选择的保守策略。生产系统还可以根据文件路径、资源锁、任务依赖图、读写集合等信息进行更细粒度的并发控制。

此外，教学工作池限制的是尚未返回的逻辑调用数；如果底层任务不响应取消，超时后仍在后台运行，实际资源占用可能超过这个限制。

## 第十部分：工具错误处理

### 13. 为什么工具失败也应该产生 ToolResult？

假设模型调用了不存在的工具。

```typescript
{
  name: 'unknown_tool',
  arguments: '{}'
}
```

如果整个 Agent 因此崩溃，就失去了让模型自行修正错误的机会。

一种更合理的处理方式是向模型返回结构化错误。

本课定义了：

```typescript
type ToolResult =
  | {
      content: string
      isError: false
    }
  | {
      content: string
      isError: true
      code: ErrorCode
    }
```

错误类型包括：

| ErrorCode           | 含义        | 可能的后续处理    |
| ------------------- | --------- | ---------- |
| `UNKNOWN_TOOL`      | 工具不存在或已卸载 | 使用其他工具     |
| `INVALID_ARGUMENTS` | 参数错误      | 修正参数       |
| `DENIED`            | 权限不足或拒绝执行 | 尊重拒绝，不绕过审批 |
| `TIMEOUT`           | 调用超时      | 检查执行状态     |
| `CANCELLED`         | 调用被取消     | 停止相关任务     |
| `TOOL_ERROR`        | 工具内部异常    | 分析失败原因     |
| `MIDDLEWARE_ERROR`  | 中间件异常     | 记录并诊断运行时   |
| `REMOTE_ERROR`      | 外部工具返回失败  | 处理远端错误     |

这里再次使用了可辨识联合类型。

```typescript
if (result.isError) {

  console.log(result.code)

} else {

  console.log(result.content)
}
```

在 `isError === false` 的情况下，TypeScript 不允许我们直接访问 `result.code`。

这比所有结果都使用大量可选属性更加清晰。

### 13.1 工具错误与 Agent 错误

| 错误 | 示例 | 处理 |
| --- | --- | --- |
| Tool Error | 参数不合法、工具不存在、执行失败 | 生成 ToolResult，反馈给模型 |
| Agent Error | 模型连接失败、会话异常、请求取消 | 向上传播，结束本次请求 |

实际工程中，哪些错误能够被恢复，应当由具体错误语义决定。

特别是权限拒绝，不能被视为让模型寻找其他路径绕开安全机制的信号。

## 第十一部分：MCP 工具适配

### 14. MCP 在 Harness 中到底处于什么位置？

你现在应该已经知道 ToolRuntime 的作用了。

理解这个模块以后，MCP 就容易理解很多。

MCP（Model Context Protocol）不是 Agent Loop，也不是一种模型，更不是 Tool Calling 的替代品。

**它是一种标准化协议，使 Agent 应用能够发现和使用外部服务提供的工具、资源及提示词等能力。**

<figure class="hx"><figcaption>统一的工具入口</figcaption><div class="hx-map"><div><span>AgentLoop</span></div><div><span>ToolRuntime<small>注册、校验、授权</small></span></div><div><span>本地函数</span><span>MCP Adapter<small>连接外部服务</small></span></div></div></figure>

这里又体现了我们第二课和第三课学习的 Adapter Pattern。

AgentLoop 不需要关心一个工具究竟来自本地函数，还是来自远程 MCP Server。

它仍然只需要调用：

```typescript
runtime.execute(call)
```

### 14.1 MCP 工具发现：tools/list

MCP Server 可以提供工具描述。

例如，下面是一个简化的 JSON-RPC 工具发现响应。

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "tools": [
      {
        "name": "echo",
        "description": "返回输入的文字",
        "inputSchema": {
          "type": "object",
          "properties": {
            "text": {
              "type": "string"
            }
          },
          "required": ["text"]
        }
      }
    ]
  }
}
```

你会发现它与我们定义的 ToolSchema 非常相似。

| MCP Tool      | 参考实现 Tool  |
| ------------- | ------------- |
| `name`        | `name`        |
| `description` | `description` |
| `inputSchema` | `parameters`  |
| `tools/call`  | `execute()`   |

MCP 官方 TypeScript SDK 也提供了 `listTools()` 和 `callTool()` 方法，分别用于发现工具与调用工具。

### 14.2 MCP 工具调用：tools/call

假设我们要执行远端的 echo 工具。

传统 JSON-RPC 形式的请求示例：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "echo",
    "arguments": {
      "text": "Hello MCP"
    }
  }
}
```

响应示例：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "Hello MCP"
      }
    ],
    "isError": false
  }
}
```

这些是用于理解工具接口的简化协议示例，实际连接还涉及协议版本、能力协商、传输和会话管理。

### 14.3 从零定义 MCP Adapter 接口

我们先不直接依赖任何 MCP SDK，而是定义一个统一接口。

对应本课 `mcp.ts`。

```typescript
interface McpPort {

  listTools(
    cursor?: string
  ): Promise<{
    tools: RemoteTool[]
    nextCursor?: string
  }>

  callTool(
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<{
    content: unknown[]
    isError?: boolean
    structuredContent?: unknown
  }>
}
```

`McpPort` 是对一个已经连接的 MCP Client 的抽象。

这是一种依赖注入设计。

它可以连接真正的 MCP Client，也可以连接我们自己编写的 Mock Client。

### 14.4 将 MCP Tool 注册成普通 Tool

下面是本课完整实现中的核心思想，省略了分页、校验、白名单与失败回滚代码。

```typescript
for (const remote of response.tools) {

  runtime.register({

    name: `${prefix}__${remote.name}`,

    description:
      remote.description ?? remote.name,

    parameters: remote.inputSchema,

    requiresApproval: true,

    parallelSafe: false,

    async execute(args, exec) {

      const result = await port.callTool(
        remote.name,
        args,
        exec.signal
      )

      return convertMcpResult(result)
    }
  })
}
```

这里做了四件事情。

第一，将 `inputSchema` 转换成我们运行时所使用的 `parameters`。

第二，为工具名称增加命名空间，例如：

```plaintext
github__search_issues
filesystem__read_file
demo__echo
```

避免不同 MCP Server 中的同名工具发生冲突。

第三，将原来远程执行的动作包装成一个普通 `execute()` 函数。

第四，将 MCP 工具纳入 Harness 自己的权限审批体系。

完整教学代码还支持显式工具白名单、分页发现、注册失败回滚和注销。

### 14.5 MCP Adapter 的完整调用链

<figure class="hx"><figcaption>MCP 工具接入同一 Runtime</figcaption><div class="hx-map"><div><span>MCP Client<small>tools/list</small></span></div><div><span>installMcp<small>allowlist + prefix</small></span></div><div><span>ToolRuntime<small>demo__echo</small></span></div><div><span>MCP Port<small>tools/call</small></span></div><div><span>ToolResult<small>文本或错误</small></span></div></div><section data-scenarios="[[&quot;注册调用&quot;, [&quot;listTools｜返回 echo 与其他工具&quot;, &quot;allowlist｜仅 echo&quot;, &quot;register｜demo__echo，需审批&quot;, &quot;call｜审批允许后转发参数&quot;, &quot;result｜返回文本&quot;, &quot;dispose｜注销&quot;]], [&quot;失败回滚&quot;, [&quot;listTools｜第一页工具注册成功&quot;, &quot;下一页｜schema 无效&quot;, &quot;catch｜撤销本次已注册项&quot;, &quot;结果｜保持原本工具清单&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">注册调用</button><button type="button">失败回滚</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 14.6 接入真正的 MCP Server

本课 README 中已经提供真实 SDK 接入示例。

官方 TypeScript SDK v2 使用独立的 `@modelcontextprotocol/client` 包，与许多旧教程中使用的 SDK v1 导入路径不同。

安装：

```bash
npm install @modelcontextprotocol/client
```

下面演示如何接入一个你自己信任的本地 MCP Server。

```typescript
import {
  Client
} from '@modelcontextprotocol/client'

import {
  StdioClientTransport
} from '@modelcontextprotocol/client/stdio'

const client = new Client({
  name: 'molidsh',
  version: '1.0.0'
})

const transport = new StdioClientTransport({
  command: 'node',
  args: ['/path/to/trusted-server.js']
})

await client.connect(transport)
```

然后通过适配器接入本课 Runtime：

```typescript
const port: McpPort = {

  async listTools(cursor) {
    return await client.listTools(
      cursor ? { cursor } : undefined
    )
  },

  async callTool(name, args, signal) {
    return await client.callTool(
      { name, arguments: args },
      { signal }
    )
  }
}
```

SDK v2 支持请求级取消信号，并且默认可以自动处理工具列表分页。

最后：

```typescript
const off = await installMcp(
  runtime,
  port,
  'local',
  ['echo']
)
```

卸载时：

```typescript
off()

await client.close()
```

完整的终端交互审批与连接关闭逻辑，可以参考下载项目中的 README。

需要注意，这段 SDK 接入示例未进行实际联网联调。本课已验证的是 MCP 适配层自身的发现、注册、审批、调用、错误转换和注销机制。

同时，本课只支持 MCP 文本结果和有限的 JSON Schema 子集，尚未处理图片、资源内容、完整 `structuredContent`、动态工具变化通知和鉴权。

## 第十二部分：接入第三课的 Agent Harness

### 15. 将 ToolRuntime 与 LLM Adapter 组合起来

前三课已经写出了可以连接 Ollama 的 `OpenAICompatibleAdapter`。

现在可以将第三课的模型通信层和第四课的工具运行时组合起来。

<figure class="hx"><figcaption>连接两课的实现</figcaption><div class="hx-map"><div><span>用户输入</span></div><div><span>AgentLoop</span></div><div><span>第三课<small>模型适配器</small></span><span>第四课<small>工具运行时</small></span></div></div></figure>

本课的 `agent.ts` 已经提供完整的 AgentLoop 集成代码。

它的关键逻辑如下：

```typescript
const calls: ToolCall[] = []

let text = ''

for await (const chunk of adapter.stream({
  messages,
  tools: runtime.list(),
  signal
})) {

  if (chunk.type === 'text') {
    text += chunk.text
  } else {
    calls.push(chunk.call)
  }
}
```

模型流结束后，先保存 assistant 消息：

```typescript
messages.push({
  role: 'assistant',
  content: text,
  toolCalls:
    calls.length ? calls : undefined
})

if (!calls.length) {
  return text
}
```

再执行工具批次：

```typescript
const results = await runtime.runBatch(
  calls,
  {
    signal,
    mode: 'serial'
  }
)
```

最终将结果写入 Messages：

```typescript
for (const [i, result] of results.entries()) {

  messages.push({

    role: 'tool',

    toolCallId: calls[i].id,

    content: result.isError

      ? `工具失败 [${result.code}]:
         ${result.content}`

      : result.content
  })
}
```

你会发现，即使我们引入了 Schema 校验、权限审批、Middleware、超时和 MCP，Agent Loop 的业务逻辑仍然没有变得复杂。

**这正是 Harness 架构应该达到的效果：复杂能力被封装在适当的模块中，而不是全部堆积在 Agent Loop 里。**

## 第十三部分：自动化测试

### 16. 本课真实测试结果

25 项测试覆盖 Schema、注册表、中间件、拦截、超时和并发执行。

### 16.1 学习 Node.js 原生测试框架

Node.js 自带的 `node:test` 与它在测试理念上有不少相似之处。

```typescript
import test from 'node:test'

import assert from 'node:assert/strict'
```

例如测试加法工具：

```typescript
test('valid add', async () => {

  const runtime = new ToolRuntime()

  installLocal(runtime)

  const result = await runtime.execute({
    id: 'call_1',
    name: 'add',
    arguments: '{"a":12,"b":30}'
  })

  assert.deepEqual(result, {
    content: '42',
    isError: false
  })
})
```

对应关系：

| Python pytest     | Node.js                 |
| ----------------- | ----------------------- |
| `def test_add()`  | `test('add', callback)` |
| `assert a == b`   | `assert.equal(a, b)`    |
| 比较对象              | `assert.deepEqual()`    |
| `pytest.raises()` | `assert.throws()`       |
| 异步异常测试            | `assert.rejects()`      |

### 16.2 特别值得研究的五个测试

| 测试                           | 验证什么                  |
| ---------------------------- | --------------------- |
| Onion order                  | A → B → Tool → B → A  |
| Double next guarded          | 防止重复执行工具              |
| Approval timeout             | 审批超时后，即使后来批准也不能执行     |
| Unregistered during approval | 审批期间工具被注销，不执行旧工具或替代实现 |
| Bounded parallel             | 并发上限与结果顺序             |

这些测试体现了一个重要的 Harness Engineering 思想：不仅要测试正常路径，还要测试状态变化过程中出现的竞态与边界情况。

## 本课小结

工具定义决定模型看见什么，运行时决定哪些操作可以执行。解析、校验、授权、审批和执行分别处理不同的失败。超时后还要确认底层任务是否真的停止。
