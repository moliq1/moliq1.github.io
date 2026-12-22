---
title: "LLM Adapter 与 Streaming"
date: "2026-12-15"
description: "从字节流到 SSE 事件，再到标准化模型增量，处理文本、分片 tool call 和取消。"
series: agent
shortTitle: "模型适配与流式输出"
subtitle: "Model Adapters & Streaming"
topic: deepseek-harness
lesson: 3
tags: [SSE, Streaming, Adapter, AsyncIterator, Ollama]
draft: false
---

当把 Mock 模型换成 Ollama 或 DeepSeek API，我不希望主循环开始区分各家 API。LLM Adapter 的任务是把供应商协议限制在模块边界内。

[下载第 3 课完整 TypeScript 工程（ZIP）](/examples/harness-03.zip)

## 三层数据转换

```text
HTTP Response.body（字节块）
      -> UTF-8 解码 + SSE 事件解析
      -> Provider delta
      -> 内部 StreamChunk（文本、调用、结束）
      -> Agent Loop / Host
```

网络数据的分片没有语义边界。一个中文字符可能被拆成两段，一个 SSE 事件也可能跨多个 chunk。不能直接对任意 Uint8Array 做 JSON.parse。

## 逐段接收两条交错的工具调用

Promise 最终给出一次结果。AsyncIterator 允许消费方一次次等待 next()。网络读取、SSE 事件、模型增量是三个不同层次的“下一段”。在 fixture.ts 里把字节块大小设为 1，中文仍然应该完整显示。因为解码器会保留尚未凑齐的字节，SSE 解析器也会保留尚未结束的行。

再看 adapter.ts 中相反的两个方向。toWire 负责把历史消息转成请求格式，decodeChat 负责把响应变回内部事件。参数还在拼接时先当字符串保存。如果只拿一个字符串接收所有参数，第二个调用一插进来，第一个调用的 JSON 就坏了。

<figure class="hx"><figcaption>逐段接收两条交错的工具调用</figcaption><div class="hx-map"><div><span>HTTP 字节<small>ReadableStream</small></span></div><div><span>解码<small>TextDecoder</small></span><span>分帧<small>SSE 空行边界</small></span></div><div><span>Provider delta<small>按 index 分组</small></span></div><div><span>文本<small>即时输出</small></span><span>工具调用<small>拼完整再提交</small></span></div></div><section data-scenarios="[[&quot;接收下一段&quot;, [&quot;文本｜查询中。&quot;, &quot;index 0｜名称 add，参数片段 {\&quot;a\&quot;:&quot;, &quot;index 1｜名称 get_，参数片段 {&quot;, &quot;index 1｜补上 time 和 }，得到 get_time、{}。&quot;, &quot;index 0｜补上 12,\&quot;b\&quot;:30}，得到 {\&quot;a\&quot;:12,\&quot;b\&quot;:30}。&quot;, &quot;结束｜按索引输出 a → add、b → get_time。&quot;]], [&quot;中途取消&quot;, [&quot;读取｜收到文本“查询中。”。&quot;, &quot;缓存｜index 0 的参数尚未闭合。&quot;, &quot;AbortController｜请求停止读取并清理 reader。&quot;, &quot;结束｜不执行未拼完的工具。&quot;]]]" data-next="接收下一段"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">接收下一段</button><button type="button">中途取消</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>接收下一段</button><button type="button" data-restart>重置</button></div></section></figure>

## 正确理解 SSE

SSE 使用空行分隔事件，一条事件可包含多行 data。OpenAI 兼容的流式 Chat Completions 通常把 JSON delta 放在 data 字段，并使用 [DONE] 标记结束。

先使用流式 TextDecoder 处理字符边界，缓冲不完整的行；等到完整事件才解析 JSON。异常、连接提前关闭和 DONE 都需要明确处理。

```js
const decoder = new TextDecoder()
let buffer = ''
for await (const bytes of body) {
  buffer += decoder.decode(bytes, { stream: true })
  // 在这里消费缓冲中完整的 SSE 行和事件
}
buffer += decoder.decode()
// 结束时检查剩余事件和协议终止状态
```

这是解析器的概念片段，不是完整实现。真正的 sse.ts 负责跨分片、多个 data 行、CRLF 与 reader 清理。

### 亲手拆开一个中文字符

试着把每次读取的大小调到 1 字节。前几次只能看到 SSE 的字段名。读到“查”时，它的三个字节要分三次才能到齐。对比每次重新解码和复用同一个解码器的结果，再等到空行出现，观察完整事件何时交给上层。

<figure class="hx hx-bytes"><figcaption>UTF-8 与 SSE 分片实验</figcaption><section><label>每次读取 <select><option>1</option><option selected>4</option><option>7</option><option>32</option></select> 字节</label><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-read>接收下一段</button><button type="button" data-all>读完</button><button type="button" data-restart>重置</button></div></section></figure>

## Streaming 与 AsyncIterator

把模型的 stream 设计成异步可迭代对象，调用方按统一方式读取：

```ts
for await (const chunk of adapter.stream(request)) {
  if (chunk.type === 'text') showDelta(chunk.text)
  // 工具调用增量、结束与错误交给相应处理器
}
```

核心是生产者可以异步产生数据，消费者不需要等整个结果。不同模型的字段转换在 adapter 内部完成。接口片段只示意其思想，字段以具体练习为准。

## Tool call 也会被分片

工具名称、调用 ID 和 arguments 可能分别出现在不同 delta。先按工具索引聚合片段，累积参数字符串，完整结束后再校验并执行。尤其不能在收到半截 JSON 时触发真实工具。

多轮消息还要转回供应商支持的 assistant tool_calls 与 role: tool 格式。供应商的兼容差异应在 Adapter 层统一。

## 阅读路线和实验

- types.ts 定义内部契约；sse.ts 负责协议边界。
- adapter.ts 完成请求转换、多个调用的聚合；fixture.ts 提供离线字节夹具。
- agent.ts 将完整调用接回第二课的循环；main.ts 是实际模型入口。

在原练习目录运行 npm run demo 与 npm test。之前的练习记录有 17 项测试通过，覆盖分片、工具聚合、注入 mock fetch 的两轮闭环等。真实 Ollama 与 DeepSeek 联调不在当时验证范围。

如果在本地测试 Ollama，可先使用 ollama list 确认支持工具的模型标签；实验用 OpenAI 兼容 /v1 接口，而不是原生 NDJSON。真实 API 密钥只在本地环境配置，不进 Git。

## 实践与延伸

练习：把同一 SSE 字节夹具切成 1 字节、随机大小、完整内容三种输入，断言输出事件一致。教学适配器只覆盖单 choice、文本与函数工具的协议子集，不直接当生产 SDK 使用。

## 配套工程与源码

[下载第 3 课完整 TypeScript 工程（ZIP）](/examples/harness-03.zip)

解压后进入 `harness-03` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>sse.ts · 59 行</summary>

```ts
// 数据层 SSE parser：只解析 data 字段，其他字段（event/id/retry）忽略。
// 处理 UTF-8 分片、LF/CRLF/CR、多行 data、注释以及提前停止的资源回收。
export async function* readSSE(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let line = ''
  let data: string[] = []
  let skipLF = false
  let ended = false

  function acceptLine(value: string): string | undefined {
    if (value === '') {
      if (!data.length) return undefined
      const event = data.join('\n')
      data = []
      return event
    }
    if (value.startsWith(':')) return undefined
    const colon = value.indexOf(':')
    const field = colon < 0 ? value : value.slice(0, colon)
    let content = colon < 0 ? '' : value.slice(colon + 1)
    if (content.startsWith(' ')) content = content.slice(1)
    if (field === 'data') data.push(content)
    return undefined
  }

  function* feed(text: string): Generator<string> {
    for (const char of text) {
      if (skipLF) {
        skipLF = false
        if (char === '\n') continue
      }
      if (char === '\r' || char === '\n') {
        skipLF = char === '\r'
        const event = acceptLine(line)
        line = ''
        if (event !== undefined) yield event
      } else {
        line += char
      }
    }
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        ended = true
        yield* feed(decoder.decode()) // flush UTF-8 decoder
        break
      }
      yield* feed(decoder.decode(value, { stream: true }))
    }
    // SSE 规范：EOF 前没有空行结束的事件不派发。
  } finally {
    try { if (!ended) await reader.cancel() } catch { /* 保留原始异常 */ }
    finally { reader.releaseLock() }
  }
}
```

</details>

<details><summary>adapter.ts · 89 行</summary>

```ts
import type { GenerateOptions, LlmAdapter, Message, StreamChunk, ToolCall } from './types.ts'
import { readSSE } from './sse.ts'

export function toWire(message: Message) {
  if (message.role === 'tool') return { role: 'tool', content: message.content, tool_call_id: message.toolCallId }
  if (message.role === 'assistant' && message.toolCalls?.length) {
    return { role: 'assistant', content: message.content || null,
      tool_calls: message.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) }
  }
  return { role: message.role, content: message.content }
}

type ToolDelta = { index: number; id?: string; function?: { name?: string; arguments?: string } }
type WireChunk = { error?: unknown; choices?: { index?: number; finish_reason?: string | null; delta?: { content?: string | null; tool_calls?: ToolDelta[] } }[] }

// SSE -> JSON -> 文本增量 / 完整工具请求。只消费 choice 0，要求 [DONE]。
export async function* decodeChat(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamChunk> {
  const calls = new Map<number, ToolCall>()
  let done = false
  let finish: string | undefined
  for await (const data of readSSE(body)) {
    if (data === '[DONE]') { done = true; break }
    const event: WireChunk = JSON.parse(data)
    if (!event || typeof event !== 'object') throw new Error('Invalid chat chunk')
    if (event.error) throw new Error(`API stream error: ${JSON.stringify(event.error)}`)
    const choice = event.choices?.find(c => (c.index ?? 0) === 0)
    if (!choice) continue
    if (choice.finish_reason) finish = choice.finish_reason
    const delta = choice.delta
    if (!delta) continue
    if (typeof delta.content === 'string' && delta.content) yield { type: 'text', text: delta.content }
    for (const part of delta.tool_calls ?? []) {
      if (!Number.isSafeInteger(part.index) || part.index < 0) throw new Error('Invalid tool index')
      let call = calls.get(part.index)
      if (!call) { call = { id: '', name: '', arguments: '' }; calls.set(part.index, call) }
      if (part.id) {
        if (call.id && call.id !== part.id) throw new Error('Conflicting tool id')
        call.id = part.id
      }
      if (part.function?.name) call.name += part.function.name
      if (part.function?.arguments) call.arguments += part.function.arguments
    }
  }
  if (!done) throw new Error('Incomplete stream: missing [DONE]')
  if (finish && !['stop', 'tool_calls'].includes(finish)) throw new Error(`Unsuccessful finish: ${finish}`)
  if (finish === 'tool_calls' && !calls.size) throw new Error('Missing tool calls')
  const ordered = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call)
  const ids = new Set<string>()
  for (const call of ordered) {
    if (!call.id || !call.name || ids.has(call.id)) throw new Error('Missing or duplicate tool id/name')
    ids.add(call.id)
  }
  // 此处不执行工具；JSON 参数由执行层验证，错误反馈给模型。
  for (const call of ordered) yield { type: 'tool-call', call }
}

export interface AdapterConfig {
  baseURL: string // API 前缀，例如 http://localhost:11434/v1
  model: string
  apiKey?: string
  // 针对提供商的非思考模式选项，可留空；不会覆盖核心请求字段。
  extra?: { reasoning_effort?: string; thinking?: { type: 'disabled' } }
}

export class OpenAICompatibleAdapter implements LlmAdapter {
  private config: AdapterConfig
  private request: typeof fetch
  constructor(config: AdapterConfig, request: typeof fetch = fetch) {
    this.config = config
    this.request = request
  }
  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'text/event-stream' }
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`
    const response = await this.request(`${this.config.baseURL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST', headers, signal: options.signal,
      body: JSON.stringify({ ...this.config.extra, model: options.model ?? this.config.model,
        messages: options.messages.map(toWire), stream: true,
        tools: options.tools?.length ? options.tools.map(t => ({ type: 'function', function: t })) : undefined })
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`)
    if (!response.body) throw new Error('Missing response body')
    if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
      await response.body.cancel()
      throw new Error('Expected text/event-stream')
    }
    yield* decodeChat(response.body)
  }
}
```

</details>

<details><summary>fixture.ts · 17 行</summary>

```ts
// 模拟网络：故意按字节切割，独立于 SSE 和模型工具参数的分片。
export function bytesStream(text: string, size = 1): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  return new ReadableStream({ pull(controller) {
    if (offset >= bytes.length) { controller.close(); return }
    controller.enqueue(bytes.slice(offset, offset += size))
  } })
}
export function event(delta: object, finish_reason: string | null = null) {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\r\n\r\n`
}
export const end = 'data: [DONE]\r\n\r\n'
export const toolStream = event({ content: '查询中。' }) +
  event({ tool_calls: [{ index: 0, id: 'a', function: { name: 'add', arguments: '{"a":' } }, { index: 1, id: 'b', function: { name: 'get_', arguments: '{' } }] }) +
  event({ tool_calls: [{ index: 1, function: { name: 'time', arguments: '}' } }, { index: 0, function: { arguments: '12,"b":30}' } }] }) +
  event({}, 'tool_calls') + end
```

</details>

<details><summary>agent.ts · 60 行</summary>

```ts
import type { LlmAdapter, Message, ToolCall, ToolSchema } from './types.ts'
export interface Tool extends ToolSchema { execute(args: unknown): string | Promise<string> }
export class Session {
  readonly messages: Message[] = []
}
export class AgentLoop {
  private adapter: LlmAdapter
  private tools: Map<string, Tool>
  private maxSteps: number
  constructor(adapter: LlmAdapter, tools: Tool[], maxSteps = 8) {
    this.adapter = adapter
    this.tools = new Map(tools.map(t => [t.name, t]))
    this.maxSteps = maxSteps
  }
  async run(session: Session, input: string, signal?: AbortSignal, onDelta: (s: string) => void = () => {}, onTool: (c: ToolCall) => void = () => {}): Promise<string> {
    signal?.throwIfAborted()
    session.messages.push({ role: 'user', content: input })
    for (let step = 0; step < this.maxSteps; step++) {
      signal?.throwIfAborted()
      let text = ''
      const calls: ToolCall[] = []
      const messages: Message[] = [{ role: 'system', content: '你是助手。用户要求查询真实时间或精确加法时，请调用工具，然后根据结果回答。' }, ...session.messages]
      const tools = [...this.tools.values()].map(({ name, description, parameters }) => ({ name, description, parameters }))
      for await (const chunk of this.adapter.stream({ messages, tools, signal })) {
        if (chunk.type === 'text') { text += chunk.text; onDelta(chunk.text) }
        else calls.push(chunk.call)
      }
      signal?.throwIfAborted()
      session.messages.push({ role: 'assistant', content: text, toolCalls: calls.length ? calls : undefined })
      if (!calls.length) return text
      for (const call of calls) {
        signal?.throwIfAborted()
        onTool(call)
        let content: string
        try {
          const tool = this.tools.get(call.name)
          if (!tool) throw new Error(`Unknown tool: ${call.name}`)
          const args: unknown = JSON.parse(call.arguments)
          content = await tool.execute(args)
        } catch (e) { content = `Tool error: ${String(e)}` }
        session.messages.push({ role: 'tool', toolCallId: call.id, content })
      }
    }
    throw new Error('Reached maxSteps')
  }
}
export function makeTools(clock = () => new Date().toISOString()): Tool[] {
  return [
    { name: 'get_time', description: '获取当前 UTC 时间（ISO 8601）', parameters: { type: 'object', properties: {}, additionalProperties: false }, execute: args => {
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) throw new Error('Expected empty object')
      return clock()
    } },
    { name: 'add', description: '精确计算两个数字的和', parameters: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'], additionalProperties: false }, execute: args => {
      if (!args || typeof args !== 'object' || Array.isArray(args) || !('a' in args) || !('b' in args) || typeof args.a !== 'number' || typeof args.b !== 'number' || !Number.isFinite(args.a) || !Number.isFinite(args.b) || Object.keys(args).length !== 2) throw new Error('Expected finite numbers a and b')
      const sum = args.a + args.b
      if (!Number.isFinite(sum)) throw new Error('Overflow')
      return String(sum)
    } }
  ]
}
```

</details>

### 运行说明与实现边界

Node.js 22.18+，运行时无第三方依赖。

```sh
npm run demo
npm test
# 可选 TypeScript 类型检查：
npm install
npm run check
```

**Ollama 实战**

```sh
ollama list
MODEL='qwen3:30b' npm run ollama -- '请调用 get_time 查询真实 UTC 时间，再告诉我。'
MODEL='qwen3:30b' npm run ollama -- '请使用 add 工具计算 12+30。'
```
将示例模型名替换为 `ollama list` 的实际标签。默认 BASE_URL=http://127.0.0.1:11434/v1，使用 OpenAI 兼容 SSE，而非原生 /api/chat NDJSON。若模型运行在远程 Ubuntu，可用 `ssh -N -L 11434:127.0.0.1:11434 user@server`，在本地运行上述命令。避免直接暴露无认证的 Ollama 端口。

可选 DeepSeek 非思考模式：`PROVIDER=deepseek MODEL=<实际模型名> API_KEY=... node main.ts`。不提交 API key。TIMEOUT_MS 默认 180000，可调整。Ollama 默认请求 reasoning_effort=none（取决于模型和版本的支持情况）。

**阅读顺序**
- types.ts：Mini Harness 风格的接口
- sse.ts：UTF-8 解码、行与事件边界、reader 清理
- adapter.ts：请求转换、SSE -> StreamChunk、多工具拼接
- fixture.ts / demo.ts：完全离线的字节分片演示
- agent.ts：最小 Agent Loop，工具参数校验、消息回传
- main.ts：实际调用入口
- test.ts：17 个 node:test 测试，含注入 mock fetch 的两轮完整闭环

验证：Node 22.16.0 使用 --experimental-strip-types 实际执行 demo 和 17 项测试全部通过；tsc 5.8.3 严格模式检查通过（使用环境中已有 Node 类型）。尚未连接真实 Ollama 或 DeepSeek。仅支持单 choice、OpenAI Chat Completions 的文本和函数工具调用，要求 [DONE]；没有保留 reasoning_content、重试、认证代理、并发隔离、完整 Schema 校验或生产级资源上限。AbortSignal 能传入 fetch，并在工具之间检查取消，但不能自动中止任意已开始的工具函数。Session 直接保存 messages，非持久化；出错时可能留下不完整历史，真实应用需要事务式会话管理。若模型不支持工具或拒绝调用，先检查模型 capabilities、版本和提示词。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
{ type: 'text', text: '查询中。' }
{
  type: 'tool-call',
  call: { id: 'a', name: 'add', arguments: '{"a":12,"b":30}' }
}
{
  type: 'tool-call',
  call: { id: 'b', name: 'get_time', arguments: '{}' }
}
```

</details>
