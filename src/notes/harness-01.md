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

这组学习笔记的目标不是背诵框架接口，而是通过逐步手写一个小型 Harness，理解一个真正的 Agent 应用如何工作。示例是独立的学习实现，不是官方源码复刻，也不承诺接口兼容。

## LLM、Agent Loop 与 Harness

LLM 是推理组件；它根据上下文生成消息，也可以提出工具调用。Agent Loop 是控制流程：管理一次任务中的模型请求、工具执行与结果反馈。Harness 是宿主和运行基础设施：提供模型适配、工具、安全检查、会话持久化、上下文、事件与插件管理。

| 模块 | 主要责任 |
| --- | --- |
| Host（CLI / Web） | 接收用户输入、输出流式事件、提供审批入口 |
| Agent Loop | 调度模型与工具、控制终止 |
| LLM Adapter | 把供应商接口转换成内部模型接口 |
| Tool Runtime | 校验、授权、执行工具并返回结果 |
| Session | 保存消息与状态，恢复与分支 |
| Context Builder | 在预算内组装系统提示词、历史和工具定义 |
| Plugin Runtime | 组装服务、跟踪依赖和资源生命周期 |

## 一次请求，两个模型步骤

第一个断点放在 main.ts 创建应用的位置。Spine 把模型、工具、会话和提示词服务接起来，此时还没有用户请求。第二个断点放在 Agent Loop 取出会话消息的位置。比较两次进入循环时的消息，第二次多了一条 assistant 工具调用和一条带相同 ID 的工具结果。

给这些事件加上同一个 turn ID，再用 call ID 区分工具。Tracer 可以用它们把一次请求串起来。让 Guard 拒绝一次调用，跟踪结果就会显示，拒绝也需要给模型一个明确的反馈。网页上的文字增量只负责显示，是否完成要看本轮最终状态。

<figure class="hx"><figcaption>一次请求，两个模型步骤</figcaption><div class="hx-map"><div><span>Web 用户<small>现在几点？</small></span><span>Session<small>记录用户消息</small></span></div><div><span>Agent Loop<small>构建请求，检查步数</small></span></div><div><span>模型<small>生成调用或文本</small></span><span>工具运行时<small>执行 get_time</small></span></div><div><span>Session<small>结果进入下一步</small></span><span>SSE<small>文本增量回到网页</small></span></div></div><section data-scenarios="[[&quot;允许查询&quot;, [&quot;Web｜收到“现在几点？”；Session 追加 user。&quot;, &quot;请求 1｜模型看到 get_time 的说明。&quot;, &quot;工具调用｜assistant 记录 call_1，参数为 {}。&quot;, &quot;Guard 放行｜工具返回 12:00:00，结果关联 call_1。&quot;, &quot;请求 2｜历史中已包含工具结果，不再重复查询。&quot;, &quot;SSE｜依次显示“现在是”“12:00:00”，提交最终回答。&quot;]], [&quot;拒绝查询&quot;, [&quot;Web｜Session 追加用户问题。&quot;, &quot;请求 1｜模型请求 get_time，ID 为 call_1。&quot;, &quot;Guard 拒绝｜没有读取时钟，写入对应的拒绝结果。&quot;, &quot;请求 2｜模型得到拒绝信息，无法报告实时时间。&quot;, &quot;SSE｜返回“未获授权，无法查询时间”。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">允许查询</button><button type="button">拒绝查询</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 跟踪一次工具调用

下面按这次调用链重建一个独立的 Mock 示例。把代码保存为 `trace.mjs`，执行 `node trace.mjs`。把断点放在 `trace` 内，比较同一个 turn 的两次模型请求，以及 Guard 拒绝前后的结果。

```js
async function ask(turnId, allow) {
  const trace = (event, data) => console.log(turnId, event, data)
  const history = [{ role: 'user', content: '现在几点？' }]
  const guard = call => allow && call.name === 'get_time'
  const get_time = () => '12:00:00'
  const mock = messages => messages.at(-1).role === 'tool'
    ? { role: 'assistant', content: messages.at(-1).content }
    : { role: 'assistant', call: { id: 'call_1', name: 'get_time' } }

  for (let step = 1; step <= 2; step++) {
    trace('model.request', { step, messages: history.length })
    const reply = mock(history)
    history.push(reply)
    if (!reply.call) {
      for (const char of reply.content) trace('delta', char)
      return history
    }
    trace('tool.call', reply.call)
    const content = guard(reply.call) ? get_time() : '未获授权'
    const result = { role: 'tool', toolCallId: reply.call.id, content }
    history.push(result)
    trace('tool.result', result)
  }
  throw new Error('step limit reached')
}
await ask('turn_1', true)
await ask('turn_2', false)
```

这个例子用日志代替网页输出。真正的 Web 入口会把文本增量编码成 SSE 事件，浏览器依次读取。工具的返回值留在会话里，下一步请求从中得到答案。

## 一次请求的完整链路

例如用户问“现在几点？”，模型自身可能不知道真实时间。Harness 要让模型获得一个真实工具结果。

```text
用户输入
  -> Host -> Session -> Context Builder
  -> Agent Loop -> LLM Adapter -> 模型
  <- 文本增量 / tool call
  -> Tool Runtime -> get_time
  <- tool result (关联原 call ID)
  -> Session -> Context Builder -> 模型
  <- 最终文本增量 -> Host
```

注意两个反馈回路：工具结果必须回到模型，流式文本则可以立即显示给用户。不能因为浏览器已经看到一部分字，就认定这个 turn 成功提交。

## 生命周期有两条线

应用启动时创建根 Context、安装核心服务和入口。模型、会话、提示词、工具服务满足主循环的依赖后，它才开始处理请求。

用户提问是业务生命周期；Plugin/Fiber 的加载、重载、卸载则是基础设施生命周期。一个已启动的 AgentLoop 可以处理多次对话。替换模型服务可能触发依赖者重启，这不是简单地开启下一个 turn。

## 从一小段代码开始

以下是学习阶段的伪代码，刻意忽略网络、权限和持久化：

```js
async function run(messages, model, tools) {
  for (let step = 0; step < 8; step++) {
    const response = await model.complete(messages)
    messages.push(response)
    if (!response.toolCalls?.length) return response
    for (const call of response.toolCalls) {
      const result = await tools.execute(call)
      messages.push({ role: 'tool', toolCallId: call.id, result })
    }
  }
  throw new Error('step limit reached')
}
```

它揭示 Agent Loop 的基本骨架，但真实实现还必须处理取消、并发、参数校验、错误与提交边界。后续各课会逐项完善，而不是一开始就造一个完整系统。

## 实践：给请求加观测点

在本地练习中使用 Mock 模型，分别记录 host 输入、model 请求、tool call、tool result、最终结束等事件。为一次请求指定 turn ID，为每个工具指定 call ID，用它们串起日志。

尝试给工具执行前增加 Guard：先拒绝一次，再允许一次。观察模型接收到的工具结果有什么不同。最后通过断点追踪一轮调用：先确认业务循环，再寻找 Context 提供者，避免一开始陷入框架内部细节。

## 先建立整体心智模型

从 Python 开发者的角度，可以把 LLM、Agent 和 Harness 理解为三个层次。LLM 根据输入产生输出，也可以产生结构化工具请求，但不会替你调用操作系统 API。Agent 本质上是一段循环：准备上下文，调用模型，判断输出，执行工具，把观察结果加入上下文。Harness 是运行 Agent 所需的工程环境：加载模型、工具、会话、事件，管理配置、权限、取消及插件。

一个计算器 Agent 可以只用 while 循环和两个函数。但同时支持 CLI、网页、不同模型、多会话、外部工具、审批和重新加载时，不应把所有逻辑都挤在 runAgent 函数中。

<figure class="hx"><figcaption>LLM、Agent Loop、Harness 的层次</figcaption><div class="hx-map"><div><span>Host<small>CLI / Web</small></span></div><div><span>Harness<small>服务、会话、权限、插件</small></span></div><div><span>Agent Loop<small>控制流程</small></span></div><div><span>LLM<small>推理</small></span><span>Tools<small>外部操作</small></span></div></div><section data-scenarios="[[&quot;普通聊天&quot;, [&quot;Host｜输入问题&quot;, &quot;Agent Loop｜准备 messages&quot;, &quot;LLM｜直接返回文本&quot;, &quot;Host｜展示最终回答&quot;]], [&quot;工具型 Agent&quot;, [&quot;Harness｜提供时间工具&quot;, &quot;Agent Loop｜模型第一次请求&quot;, &quot;LLM｜提出 get_time&quot;, &quot;Tools｜返回真实时间&quot;, &quot;Agent Loop｜再次请求模型&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">普通聊天</button><button type="button">工具型 Agent</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 按职责读架构，而不是按目录从头读

下面是参考 Harness 的阅读地图（逻辑模块名称，不表示本课小工程实现了对应完整的生产模块）。

| 阅读位置或概念 | 应关注的问题 | 后续 MoliDSH 实战对应 |
|---|---|---|
| 应用入口 main / Host | Context 如何创建，配置如何读取？ | 第一课 mini-agent.ts |
| Spine / 核心服务组装 | Agent 的模型、工具、会话依赖从哪里来？ | 第二课 v5/main.ts |
| Agent Loop | 谁决定继续、调用工具还是结束？ | 第二课 v5/agent.ts |
| LLM adapter | 请求与流式响应如何标准化？ | 第三课 adapter.ts |
| Tool Runtime / Guard | 工具如何注册、执行、审批和回传？ | 第四课 runtime.ts |
| Session / Event log | 怎样从会话事件构建 messages？ | 第二课 v5/session.ts |
| Context / Plugin / Fiber | 服务的安装、替换、卸载影响谁？ | 后续 Cordis 专题 |

这里要区分两个上下文：发给模型的上下文是 messages、system prompt、tools 等数据；Cordis 的 Context 是服务注册、依赖注入及资源生命周期的运行环境。前者进入模型，后者属于宿主程序。

## 从入口看应用怎样启动

应用入口一般不会直接执行一个模型请求，而是先读配置、创建根 Context、安装插件、建立依赖，再启动 Web 或 CLI。下面是教学伪代码，不是实际 Cordis API。

```ts
const config = loadConfig()
const ctx = createContext()
installSession(ctx, config)
installLlm(ctx, config)
installTools(ctx, config)
installAgentLoop(ctx)
startHost(ctx)
```

import 引入模块，export 暴露接口；import type 只引入类型，不需要运行时加载对应的值。配置里的 config.model ?? defaultModel 表示只有 null 或 undefined 时才使用默认值，与 || 把 0、空字符串和 false 也当作缺省值不同。

### 服务、插件与依赖

Dependency Injection（DI）就是不在 AgentLoop 内部写死创建某个模型，而让外部提供它。第二课会使用构造函数注入。

```ts
interface Model {
  complete(messages: string[]): Promise<string>
}
class Agent {
  constructor(private model: Model) {}
  async run(input: string) {
    return await this.model.complete([input])
  }
}
```

同一个 Agent 能接受 MockModel 或 DeepSeekModel，测试时不必联网。Python 也可以把实现特定方法的对象传给构造函数。Cordis 进一步处理插件依赖、服务 availability 和生命周期；插件树描述所有权，依赖关系描述谁消费哪一个服务，这两张图并不完全相同。

<figure class="hx"><figcaption>从应用入口到服务依赖</figcaption><div class="hx-map"><div><span>main.ts<small>根 Context</small></span></div><div><span>Spine<small>核心插件</small></span><span>Adapter<small>模型插件</small></span><span>Host<small>Web</small></span></div><div><span>Agent Loop<small>消费四个服务</small></span></div></div><section data-scenarios="[[&quot;Mock 模式&quot;, [&quot;入口｜读取环境变量&quot;, &quot;Spine｜安装 llm、sessions、tools、systemPrompt、AgentLoop&quot;, &quot;Adapter｜注册 Mock&quot;, &quot;Host｜依赖满足，启动 HTTP&quot;]], [&quot;DeepSeek 模式&quot;, [&quot;入口｜读取 API_KEY&quot;, &quot;Spine｜核心服务不变&quot;, &quot;Adapter｜注册 DeepSeek&quot;, &quot;Host｜不必改 AgentLoop&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">Mock 模式</button><button type="button">DeepSeek 模式</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 深入一次 Agent 请求的完整生命周期

以用户提问“现在几点？”作为贯穿后续课程的例子，沿调用链追踪。

1. Host 接收到文本，定位或创建会话，生成一次运行的标识。
2. 会话记录用户消息，本轮初始历史形成。
3. AgentLoop 读取历史，组装 system prompt、消息和注册表中的工具描述。
4. LLM Runtime 选择 adapter，将内部消息转换成 provider 格式，发出 HTTP 请求。
5. Adapter 从响应流逐步解析 data，将文本增量、工具调用转换成统一事件。
6. AgentLoop 消费流，文本增量立即通知 Host；工具参数必须等完整后再用。
7. 将本步产生的 assistant 消息（包括工具调用）写入会话。
8. 根据 tool call 名称查找工具，解析 JSON 参数、校验和执行前检查。
9. 执行工具（或者明确拒绝），构造带原始 call ID 的结果。
10. 会话记录 tool result，循环返回模型请求阶段。
11. 模型看到工具结果，产生最终回答。若又要求工具，则继续循环。
12. 无待执行工具时结束，Host 完成流式输出；到达上限、出错、用户取消也应走明确的结束路径。

<figure class="hx"><figcaption>请求调用链及两个反馈回路</figcaption><div class="hx-map"><div><span>POST /api/chat<small>输入与会话 ID</small></span></div><div><span>Session<small>记录</small></span><span>Agent Loop<small>循环</small></span></div><div><span>LLM Adapter<small>发送模型请求</small></span></div><div><span>Tool Runtime<small>执行</small></span><span>Host<small>SSE</small></span></div><div><span>Session<small>记录结果</small></span><span>模型<small>生成下一步</small></span></div></div><section data-scenarios="[[&quot;工具成功&quot;, [&quot;Host｜定位 session，注册事件监听&quot;, &quot;Session｜append user&quot;, &quot;Agent Loop｜status busy，构建模型请求&quot;, &quot;Adapter｜流式读取，收到 tool call&quot;, &quot;Session｜append assistant&quot;, &quot;Tools｜执行 get_time 并回传&quot;, &quot;Session｜append tool-result&quot;, &quot;Agent Loop｜第二次模型请求&quot;, &quot;Host｜收到 delta 并输出 SSE&quot;, &quot;结束｜status idle、done、移除监听&quot;]], [&quot;用户中断&quot;, [&quot;Host｜开启流式响应&quot;, &quot;Adapter｜已经显示部分文字&quot;, &quot;Close｜AbortController 传播取消&quot;, &quot;Finally｜移除监听并结束响应&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">工具成功</button><button type="button">用户中断</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 为什么第一次请求与第二次请求不同？

第一次发送给模型的是工具的描述，而不是时钟函数。模型只能选择一个名称和参数，给出“请帮我执行”的消息。第二次请求包含第一次模型生成的调用和宿主真实执行的结果。

```json
[
  {"role":"user","content":"现在几点？"},
  {"role":"assistant","content":null,"tool_calls":[{"id":"call_1","type":"function","function":{"name":"get_time","arguments":"{}"}}]},
  {"role":"tool","tool_call_id":"call_1","content":"12:00:00"}
]
```

模型此时已经拥有它此前不具备的信息。这就是 Agent 获得外部世界信息的机制。查询时间只是最简单的情形，读取文件、查询数据库、搜索资料也可以使用这个循环。

<figure class="hx"><figcaption>模型所见历史的变化</figcaption><div class="hx-map"><div><span>第一次请求<small>system + user + tools</small></span></div><div><span>assistant<small>toolCalls</small></span></div><div><span>tool<small>call_1 对应结果</small></span></div><div><span>第二次请求<small>新增两条历史</small></span></div></div><section data-scenarios="[[&quot;工具查询&quot;, [&quot;messages｜[system,user]&quot;, &quot;assistant｜tool call: get_time，id=call_1&quot;, &quot;tool｜toolCallId=call_1，12:00:00&quot;, &quot;messages｜[system,user,assistant,tool]&quot;, &quot;assistant｜现在是 12:00:00&quot;]], [&quot;没有工具&quot;, [&quot;messages｜[system,user]&quot;, &quot;assistant｜直接返回文本&quot;, &quot;结束｜只调用一次模型&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">工具查询</button><button type="button">没有工具</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 流式输出是另一条通道

普通异步函数返回 Promise，调用者等待最终结果。流式模型则可以提供 AsyncIterable，使用 async generator 在数据到达时 yield。

```ts
async function* stream() {
  yield '现在是'
  yield '12:00:00'
}
for await (const delta of stream()) {
  console.log(delta)
}
```

界面逐字显示并不等于每个字都是一条持久会话消息。完整的 assistant 消息在本步完成后提交；失败或中断需要明确保留部分内容还是回滚。

<figure class="hx"><figcaption>流式文本与会话提交</figcaption><div class="hx-map"><div><span>Adapter<small>tokens</small></span></div><div><span>Agent Loop<small>累积</small></span><span>Host<small>即时显示</small></span></div><div><span>Session<small>本步完整消息</small></span></div></div><section data-scenarios="[[&quot;正常流&quot;, [&quot;delta｜现在是&quot;, &quot;delta｜12:00:00&quot;, &quot;commit｜完整 assistant 消息&quot;, &quot;done｜Host 结束本轮&quot;]], [&quot;中断流&quot;, [&quot;delta｜现在是&quot;, &quot;error｜连接中断&quot;, &quot;commit｜不能默认当作正常完成&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常流</button><button type="button">中断流</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 阅读 TypeScript 时容易遇到的语法

| TypeScript | Python 类比 | 在 Agent 中用途 |
|---|---|---|
| interface / type | Protocol、类型注解 | 规定模型和工具接口 |
| Promise&lt;T&gt; / await | await coroutine | 等待模型或工具结果 |
| AsyncIterable&lt;T&gt; | async generator / async for | 多次产生流式增量 |
| Map&lt;string, Tool&gt; | dict[str, Tool] | 工具注册表 |
| 联合类型 | Union[A, B] | 区分不同消息、事件 |
| ?. 与 ?? | None 检查 | 可选字段与缺省配置 |

联合类型可以让编译器自动缩小类型。例如：

```ts
type Chunk = {type: 'text'; text: string}
  | {type: 'tool-call'; name: string}
function handle(chunk: Chunk) {
  if (chunk.type === 'text') console.log(chunk.text)
  else console.log(chunk.name)
}
```

当 type 是 text 时，编译器知道 text 字段存在；反之知道 name 存在。这种带固定判别字段的类型叫 discriminated union，后续 types.ts 中会大量使用。TypeScript 检查编译期类型，不能替代真实 JSON、工具参数的运行时校验。

## 第一课动手实验

[MoliDSH · 第一课源码](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-01) · [下载 ZIP](/examples/harness-01.zip)

```bash
git clone https://github.com/moliq1/MoliDSH.git
cd MoliDSH/lessons/lesson-01
npm run demo
npm run trace
```

Node.js 22.18+，无需 API key。mini-agent.ts 是独立可运行的练习，尚未实现真正模型、网络或插件系统。

<details><summary>mini-agent.ts · 41 行</summary>

```ts
type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string }
  | { role: 'assistant'; toolCall: string }
  | { role: 'tool'; content: string }

type ModelResponse =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; name: string }

const tools = new Map<string, () => string>([
  ['get_time', () => new Date().toLocaleString()],
])

async function mockLLM(messages: Message[]): Promise<ModelResponse> {
  const last = messages[messages.length - 1]
  if (last.role === 'tool') {
    return { type: 'text', text: '现在的时间是 ' + last.content }
  }
  return { type: 'tool-call', name: 'get_time' }
}

async function runAgent(input: string) {
  const messages: Message[] = [{ role: 'user', content: input }]
  for (let step = 0; step < 8; step++) {
    const response = await mockLLM(messages)
    if (response.type === 'text') {
      messages.push({ role: 'assistant', content: response.text })
      return response.text
    }
    messages.push({ role: 'assistant', toolCall: response.name })
    const tool = tools.get(response.name)
    messages.push({
      role: 'tool',
      content: tool ? tool() : '未知工具',
    })
  }
  return '达到最大执行步数'
}

console.log(await runAgent('现在几点？'))
```

</details>

打开 VS Code，将断点放在 mock 返回逻辑、模型循环、工具执行前后。观察 messages 的长度和内容，而不是只看打印的最终答案。

1. 将 get_time 替换成固定时间字符串，使每次运行结果一致。
2. 增加 add 工具，让 Mock 模型根据用户输入产生调用。
3. 记录每次 model.request、tool.call、tool.result 与 stream.delta，观察一轮用户请求可以包含多轮模型请求。
4. 改变最大循环次数并触发上限，确保不会不受控制地重复执行。

## 参考源码调用链对照

对照阅读参考工程时，从 apps/web/src/main.ts 进入：创建 Context，安装 agent-spine，由 API_KEY 决定安装 DeepSeek adapter 或 Mock，再安装 webserver。packages/agent-spine/src/index.ts 的 apply 逐项安装 LlmRuntime、SessionStore、ToolRuntime、SystemPrompt、时间和文件工具以及 AgentLoop。AgentLoop 服务声明四个依赖：llm、tools、sessions、systemPrompt。packages/agent-loop/src/index.ts 的 run 依次 append user、emit busy、循环 stream、append assistant、执行工具并 append tool-result，在 finally 发出 idle。packages/webserver/src/index.ts 在 POST /api/chat 中定位会话、通过 SSE 发送 session/delta/tool/done 等事件、监听连接 close 取消请求，在 finally 注销监听。此处参考实现是简化教学架构，并非正式生产 DSH 源码；MoliDSH 第一课则手动模拟同一流程。详细来源放在[参考资料](https://github.com/moliq1/MoliDSH/blob/main/docs/references.md)。
