---
title: "从 Agent Loop 到 Mini Harness"
date: "2026-12-15"
description: "从单轮模型调用逐步演进到具备流式消息、工具反馈和会话的最小 Agent。"
series: agent
shortTitle: "从 Agent Loop 到 Mini Harness"
subtitle: "Building a Minimal Agent Loop"
topic: deepseek-harness
lesson: 2
tags: [Agent Loop, Mock, Streaming, 工具调用]
draft: false
---

这一课先不做网络请求，也不引入 Cordis。目标是把一个能够执行工具的最小 Agent 拆出来，弄清楚控制权何时从模型回到程序。

[下载第 2 课完整 TypeScript 工程（ZIP）](/examples/harness-02.zip)

## 五步演进

| 版本 | 实验目标 | 先暂时忽略什么 |
| --- | --- | --- |
| V1 | 一次模型调用 | 历史与工具 |
| V2 | 多轮消息历史 | 流式处理与外部工具 |
| V3 | 消费流式 chunk、识别调用意图 | 真正执行工具 |
| V4 | 聚焦工具反馈触发下一轮的循环 | 完整消息历史 |
| V5 | 集成模型、工具、会话、流式循环 | SSE、自动生命周期和生产权限 |

先观察各个独立实验，再将它们组合。V3、V4 是聚焦示例，不要求每一级都已经具备前后所有功能。

## Agent Loop 调试器

沿着 V1 到 V5，可以把“等待一次回答”和“消费一串增量”分开看。V1 的 await 等待一个 Promise 完成。V2 增加一个循环，模型返回工具请求时，程序负责解析参数、找工具、执行，再把结果放回消息列表。

V3 单独演示会话，把第一句话和后续追问放进同一份历史。V4 暂时用布尔值表示工具结果是否就绪，专注看 async generator 每次 yield 交出的数据。到 V5，再把这两条线合并。读 agent.ts 时，留意 onDelta 在流中调用，assistant 却在流结束后才写入会话。两者发生在不同时间。

<figure class="hx"><figcaption>Agent Loop 调试器</figcaption><div class="hx-map"><div><span>输入<small>user 消息</small></span></div><div><span>构造请求<small>历史 + tools</small></span></div><div><span>有调用<small>执行并回填，重新请求</small></span><span>无调用<small>返回文本，结束</small></span></div></div><section data-scenarios="[[&quot;现在几点？&quot;, [&quot;user｜现在几点？&quot;, &quot;step 1｜Mock 检查工具列表，发现 get_time。&quot;, &quot;tool-call｜call_1，参数 {}。&quot;, &quot;tool-result｜call_1 对应 12:00:00（演示值）。&quot;, &quot;step 2｜最后一条消息角色是 tool。&quot;, &quot;文本流｜逐字输出“工具返回：12:00:00”。&quot;, &quot;结束｜没有新调用，返回拼好的文本。&quot;]], [&quot;注销工具&quot;, [&quot;user｜现在几点？&quot;, &quot;step 1｜工具列表中没有 get_time。&quot;, &quot;Mock｜走默认文本分支，返回“你好！”。&quot;, &quot;结束｜没有工具结果，也没有第二次请求。&quot;]], [&quot;同一会话追问&quot;, [&quot;user｜第一句话为“现在几点？”。&quot;, &quot;会话｜保留上一次用户消息和回答。&quot;, &quot;user｜我第一句话是什么？&quot;, &quot;Mock｜从历史中找到首条 user，输出“你的第一句话是：现在几点？”&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">现在几点？</button><button type="button">注销工具</button><button type="button">同一会话追问</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## Agent Loop 的基本状态

一轮开始于 user 消息，模型产生 assistant 消息。如果含有工具调用，执行后添加匹配的 tool 消息，再把更新后的历史交回模型。没有待执行调用时返回最终结果。

```text
USER -> MODEL -> ASSISTANT
                 |
              toolCalls?
           yes /     \ no
        EXECUTE       STOP
           |
       TOOL_RESULT
           |
      返回 MODEL
```

同一批工具结果必须保留对应调用的 ID。不能简单拼成一段用户提示词，否则后续模型协议可能无法识别结果归属。

## 从 if 到可控的循环

以下是简化示意：

```js
for (let step = 0; step < maxSteps; step++) {
  const answer = await consume(model.stream(session.messages))
  session.append(answer)
  if (answer.toolCalls.length === 0) return answer.text

  for (const call of answer.toolCalls) {
    const result = await tools.execute(call)
    session.append({ role: 'tool', toolCallId: call.id, content: result })
  }
}
throw new Error('达到工具循环上限')
```

模型适配器负责产生标准化增量；consume 将其聚合为一个完整的 assistant 消息；会话保存提交后的消息；工具注册表根据名称分发。本课 V5 使用构造函数注入这些对象。

## Mock 有什么价值？

为了测试循环，可以让 Mock 模型在看到用户问题时输出 get_time 调用，在看到 tool 结果时返回最终文本。它不是真正的 LLM，但这个确定场景很适合验证消息顺序、工具调用次数和退出条件。

```text
user: "现在几点？"
assistant: tool call #call-1 get_time
tool: call-1 -> "12:34 UTC"
assistant: "现在是 12:34 UTC"
```

最直接的断言是：模型调用两次，工具执行一次，会话保留四条消息。测试不要只检查最终一句答案，否则可能漏掉调用链中的错误。

## 原练习的阅读路线

按顺序运行练习目录里的 v1.ts、v2.ts、v3.ts、v4.ts，最后运行 v5/main.ts 与 v5/test.ts。推荐 Node.js 22.18+，这些练习无需 API Key 或第三方运行时依赖。

V5 的 agent.ts 是调度核心，llm.ts、tools.ts、session.ts 分别提供独立模块，types.ts 定义模块间契约。手动更换 Mock，观察主循环是否仍能工作。

## 实践与延伸

实践：增加一个故意失败的工具，令循环产生结构化错误而非伪造成功。再让 Mock 永远要求工具，检查上限是否生效。下一课把离线模型替换为真正的流式适配层。

## 配套工程与源码

[下载第 2 课完整 TypeScript 工程（ZIP）](/examples/harness-02.zip)

解压后进入 `harness-02` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>v1.ts · 12 行</summary>

```ts
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function mockLLM(input: string): Promise<string> {
  await sleep(100)
  return `收到你的问题：${input}`
}

console.log('A: 调用前')
const pending = mockLLM('你好')
console.log('B: 已拿到 Promise')
const answer = await pending
console.log('C:', answer)
```

</details>

<details><summary>v2.ts · 52 行</summary>

```ts
type ToolCall = { id: string; name: string; arguments: string }
type Message =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string }
type Response =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; call: ToolCall }

type Tool = (args: unknown) => string | Promise<string>
const tools = new Map<string, Tool>([
  ['get_time', () => new Date().toLocaleString('zh-CN')],
])

async function mockLLM(messages: Message[], available: string[]): Promise<Response> {
  const last = messages[messages.length - 1]
  if (last.role === 'tool') {
    return { type: 'text', text: `现在的时间是：${last.content}` }
  }
  if (/几点|时间/.test(last.content) && available.includes('get_time')) {
    return { type: 'tool-call', call: { id: 'call_1', name: 'get_time', arguments: '{}' } }
  }
  return { type: 'text', text: '你好！' }
}

async function runAgent(input: string): Promise<string> {
  const messages: Message[] = [{ role: 'user', content: input }]
  for (let step = 1; step <= 8; step++) {
    console.log('模型调用:', step)
    const response = await mockLLM(messages, [...tools.keys()])
    if (response.type === 'text') {
      messages.push({ role: 'assistant', content: response.text })
      return response.text
    }
    const call = response.call
    messages.push({ role: 'assistant', content: '', toolCalls: [call] })
    let result: string
    try {
      const args: unknown = JSON.parse(call.arguments)
      const tool = tools.get(call.name)
      if (!tool) throw new Error(`未知工具: ${call.name}`)
      console.log('执行工具:', call.name)
      result = await tool(args)
    } catch (error) {
      result = `工具错误: ${String(error)}`
    }
    messages.push({ role: 'tool', toolCallId: call.id, content: result })
  }
  return '达到最大执行步数'
}

console.log(await runAgent('现在几点？'))
```

</details>

<details><summary>v3.ts · 33 行</summary>

```ts
type Message = { role: 'user' | 'assistant'; content: string }
type SessionEvent = { type: 'user' | 'assistant'; text: string }

class Session {
  readonly log: (SessionEvent & { ts: number })[] = []
  append(event: SessionEvent) {
    this.log.push({ ...event, ts: Date.now() })
  }
  deriveMessages(): Message[] {
    return this.log.map(e => ({ role: e.type, content: e.text }))
  }
}

async function mockLLM(messages: Message[]): Promise<string> {
  const first = messages.find(m => m.role === 'user')
  const last = messages[messages.length - 1]
  if (last.content === '我第一句话是什么？') {
    return `你的第一句话是：${first?.content ?? '不知道'}`
  }
  return `收到：${last.content}`
}

async function runAgent(session: Session, input: string): Promise<string> {
  session.append({ type: 'user', text: input })
  const answer = await mockLLM(session.deriveMessages())
  session.append({ type: 'assistant', text: answer })
  return answer
}

const session = new Session()
console.log(await runAgent(session, '我叫小明'))
console.log(await runAgent(session, '我第一句话是什么？'))
console.log(session.log)
```

</details>

<details><summary>v4.ts · 40 行</summary>

```ts
type ToolCall = { id: string; name: string; arguments: string }
type Chunk = { type: 'text'; text: string } | { type: 'tool-call'; call: ToolCall }
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function* mockStream(hasToolResult: boolean): AsyncIterable<Chunk> {
  if (!hasToolResult) {
    yield { type: 'tool-call', call: { id: 'call_1', name: 'get_time', arguments: '{}' } }
    return
  }
  for (const text of ['已经', '获取', '时间。']) {
    await sleep(80)
    yield { type: 'text', text }
  }
}

async function runAgent(onDelta: (text: string) => void): Promise<string> {
  let hasToolResult = false
  for (let step = 1; step <= 8; step++) {
    let text = ''
    const calls: ToolCall[] = []
    for await (const chunk of mockStream(hasToolResult)) {
      if (chunk.type === 'text') {
        text += chunk.text
        onDelta(chunk.text)
      } else {
        calls.push(chunk.call)
      }
    }
    if (!calls.length) return text
    for (const call of calls) {
      if (call.name !== 'get_time') throw new Error('未知工具')
      console.log('工具结果:', new Date().toLocaleString('zh-CN'))
      hasToolResult = true
    }
  }
  return '达到最大执行步数'
}

const answer = await runAgent(delta => console.log('delta:', delta))
console.log('final:', answer)
```

</details>

<details><summary>v5/agent.ts · 38 行</summary>

```ts
import type { Message, ToolCall } from './types.ts'
import type { Session } from './session.ts'
import type { LlmRuntime } from './llm.ts'
import type { ToolRuntime } from './tools.ts'

type Dependencies = { llm: LlmRuntime; tools: ToolRuntime; systemPrompt: () => string }
export class AgentLoop {
  private deps: Dependencies
  private maxSteps: number
  constructor(deps: Dependencies, maxSteps = 8) {
    this.deps = deps
    this.maxSteps = maxSteps
  }
  async run(session: Session, input: string, onDelta: (text: string) => void = () => {}): Promise<string> {
    const { llm, tools, systemPrompt } = this.deps
    session.append({ type: 'user', text: input })
    for (let step = 1; step <= this.maxSteps; step++) {
      const messages: Message[] = [{ role: 'system', content: systemPrompt() }, ...session.deriveMessages()]
      const calls: ToolCall[] = []
      let text = ''
      for await (const chunk of llm.stream({ messages, tools: tools.list() })) {
        if (chunk.type === 'text') {
          text += chunk.text
          onDelta(chunk.text)
        } else {
          calls.push(chunk.call)
        }
      }
      session.append({ type: 'assistant', text, toolCalls: calls.length ? calls : undefined })
      if (!calls.length) return text
      for (const call of calls) {
        const content = await tools.execute(call)
        session.append({ type: 'tool-result', toolCallId: call.id, name: call.name, content })
      }
    }
    return '达到最大执行步数'
  }
}
```

</details>

<details><summary>v5/llm.ts · 27 行</summary>

```ts
import type { Chunk, GenerateOptions, LlmAdapter } from './types.ts'

export class LlmRuntime {
  constructor(privateAdapter: LlmAdapter) { this.adapter = privateAdapter }
  private adapter: LlmAdapter
  stream(options: GenerateOptions): AsyncIterable<Chunk> {
    return this.adapter.stream(options)
  }
}

export class MockAdapter implements LlmAdapter {
  private seq = 0
  async *stream({ messages, tools }: GenerateOptions): AsyncIterable<Chunk> {
    const last = messages[messages.length - 1]
    if (last.role === 'user' && /几点|时间/.test(last.content) && tools.some(t => t.name === 'get_time')) {
      yield { type: 'tool-call', call: { id: `call_${++this.seq}`, name: 'get_time', arguments: '{}' } }
      return
    }
    const first = messages.find(m => m.role === 'user')
    const reply = last.role === 'tool'
      ? `工具返回：${last.content}`
      : last.content === '我第一句话是什么？'
        ? `你的第一句话是：${first?.content ?? '不知道'}`
        : '你好！'
    for (const char of reply) yield { type: 'text', text: char }
  }
}
```

</details>

<details><summary>v5/session.ts · 15 行</summary>

```ts
import type { Message, SessionEvent } from './types.ts'

export class Session {
  readonly log: (SessionEvent & { ts: number })[] = []
  append(event: SessionEvent) {
    this.log.push({ ...event, ts: Date.now() })
  }
  deriveMessages(): Message[] {
    return this.log.map((e): Message => {
      if (e.type === 'user') return { role: 'user', content: e.text }
      if (e.type === 'assistant') return { role: 'assistant', content: e.text, toolCalls: e.toolCalls }
      return { role: 'tool', content: e.content, toolCallId: e.toolCallId }
    })
  }
}
```

</details>

<details><summary>v5/tools.ts · 29 行</summary>

```ts
import type { ToolCall, ToolSchema } from './types.ts'
export type ToolDefinition = ToolSchema & { execute(args: unknown): string | Promise<string> }
export class ToolRuntime {
  private registry = new Map<string, ToolDefinition>()
  register(tool: ToolDefinition) {
    if (this.registry.has(tool.name)) throw new Error(`重复工具: ${tool.name}`)
    this.registry.set(tool.name, tool)
    return () => { this.registry.delete(tool.name) }
  }
  list(): ToolSchema[] {
    return [...this.registry.values()].map(({ name, description, parameters }) => ({ name, description, parameters }))
  }
  async execute(call: ToolCall): Promise<string> {
    try {
      const tool = this.registry.get(call.name)
      if (!tool) throw new Error(`未知工具: ${call.name}`)
      const args: unknown = JSON.parse(call.arguments)
      return await tool.execute(args)
    } catch (error) {
      return `工具错误: ${String(error)}`
    }
  }
}
export function installTime(tools: ToolRuntime, now = () => new Date().toLocaleString('zh-CN')) {
  return tools.register({
    name: 'get_time', description: '获取时间', parameters: { type: 'object', properties: {} },
    execute: () => now(),
  })
}
```

</details>

### 运行说明与实现边界

Node.js >=22.18，零第三方依赖。无需 API Key。

运行 `node v1.ts`、`node v2.ts`、`node v3.ts`、`node v4.ts`、`node v5/main.ts`；测试 `node v5/test.ts`。
Node 22.16 可用 `node --experimental-strip-types <文件>`。

V3、V4 为独立的聚焦实验（V3 暂不执行工具，V4 用布尔变量表示结果已就绪）；V5 合并完整的会话、工具与流式循环。Mock 不是实际 LLM。V5 用手动构造函数注入，不实现 Cordis 的自动生命周期、事件总线、SSE、权限校验等。
