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

[MoliDSH 第 03 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-03) · [下载源码 ZIP](/examples/harness-03.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-03/README.md)

阅读顺序：[`sse.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-03/sse.ts) · [`adapter.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-03/adapter.ts) · [`agent.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-03/agent.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-03`，或在仓库中进入 `lessons/lesson-03`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

这一课是整个 Harness 学习过程中非常重要的一课。我们将深入模型通信层，解决下面这个问题：

**大模型通过网络返回的一系列二进制数据，究竟是如何变成 AgentLoop 中的 `StreamChunk` 的？**

## 1. 本课学习路线

<figure class="hx"><figcaption>从字节到消息</figcaption><div class="hx-map"><div><span>模型服务<small>DeepSeek 或 Ollama</small></span></div><div><span>HTTP Body<small>Uint8Array</small></span></div><div><span>TextDecoder<small>增量解码</small></span></div><div><span>SSE<small>按空行组装事件</small></span></div><div><span>Adapter<small>解析文本与工具分片</small></span></div><div><span>AgentLoop<small>消费 StreamChunk</small></span></div></div></figure>

本课最终会实现一个与参考实现 `LlmAdapter` 接口兼容的模型适配器，并通过本地的 Ollama + Qwen 环境进行真实模型调用。

我们将使用 Ollama 的 OpenAI 兼容接口，而不是一开始就实现两套不同的流式协议。这样能够最大程度复用参考实现的 DeepSeek Adapter 设计。

### 2. 本课完整实战源码

先用离线 fixture 观察数据边界，再切换到真实模型。

项目结构：

```plaintext
harness-03/
├── types.ts       # 统一的模型接口与数据类型
├── sse.ts         # 手写 SSE Parser
├── adapter.ts     # OpenAI 兼容模型适配器
├── agent.ts       # Agent Loop 与工具执行
├── fixture.ts     # 模拟网络分片
├── demo.ts        # 离线流式演示
├── main.ts        # 真实模型调用入口
├── test.ts        # 17 项自动化测试
├── package.json
├── tsconfig.json
└── README.md
```

解压后，使用 Node.js 22.18 或以上版本运行：

```bash
# 不需要模型，不需要 API Key
npm run demo

# 运行自动化测试
npm test

# 可选：安装开发依赖，执行类型检查
npm install
npm run check
```

运行时没有第三方依赖。TypeScript 和 Node 类型定义仅作为开发依赖。

本课采用模拟 HTTP 响应验证了从 SSE 解析到两轮 Agent 调用的完整闭环，但没有实际连接外部 Ollama 服务器，真实模型联调需要你在本地完成。

## 第一部分：深入理解 JavaScript 异步机制

### 3. Promise、Iterator 与 Generator 的关系

上节课我们学习了 `async/await` 和 `for await...of`。今天需要进一步理解它们底层的关系。

#### 3.1 四种不同的函数

| 函数类型    | 定义方式              | 调用后得到          |
| ------- | ----------------- | -------------- |
| 普通函数    | `function`        | 返回值            |
| 异步函数    | `async function`  | Promise        |
| 生成器函数   | `function*`       | Generator      |
| 异步生成器函数 | `async function*` | AsyncGenerator |

最容易混淆的是后两种异步函数。

```typescript
async function getData() {
  return 'Hello'
}

async function* streamData() {
  yield 'Hello'
  yield 'World'
}
```

```typescript
const a = getData()
// Promise<string>

const b = streamData()
// AsyncGenerator<string, void, unknown>
```

**AsyncGenerator 并不是一个 Promise。**

它是一个可以多次调用 `next()` 的对象，而每次调用 `next()` 才会返回一个 Promise。

<figure class="hx"><figcaption>等待一次与按需消费</figcaption><div class="hx-map"><div><span>Promise<small>一次完成</small></span><span>AsyncGenerator<small>按需多次产出</small></span></div><div><span>await<small>取得结果</small></span><span>for await<small>逐个处理</small></span></div></div></figure>

### 3.2 AsyncGenerator 什么时候真正执行？

看下面这个实验。

```typescript

const sleep = (ms: number) =>
  new Promise<void>(resolve => {
    setTimeout(resolve, ms)
  })

async function* generate() {
  console.log('1. 开始执行')

  await sleep(100)
  yield 'A'

  console.log('2. 恢复执行')

  await sleep(100)
  yield 'B'

  console.log('3. 执行结束')
}

console.log('创建 Generator')

const iterator = generate()

console.log('开始消费')

console.log(await iterator.next())
console.log(await iterator.next())
console.log(await iterator.next())

```

输出顺序：

```plaintext
创建 Generator
开始消费
1. 开始执行
{ value: 'A', done: false }
2. 恢复执行
{ value: 'B', done: false }
3. 执行结束
{ value: undefined, done: true }
```

<figure class="hx"><figcaption>Iterator 协议</figcaption><div class="hx-map"><div><span>AsyncGenerator<small>yield / return</small></span></div><div><span>next<small>Promise</small></span></div><div><span>IteratorResult<small>value, done</small></span></div></div><section data-scenarios="[[&quot;逐项消费&quot;, [&quot;next()｜{value: 我,done:false}&quot;, &quot;next()｜{value: 正在,done:false}&quot;, &quot;next()｜{value: 学习,done:false}&quot;, &quot;next()｜{done:true}&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">逐项消费</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这一点对于 LLM Adapter 很重要。

当我们执行：

```typescript
const stream = adapter.stream(options)
```

如果 `stream()` 是一个异步生成器方法，此时通常连 HTTP 请求都还没有发出。

当 AgentLoop 开始执行：

```typescript
for await (const chunk of stream) {
  // ...
}
```

异步生成器才真正开始执行内部的 `fetch()`。

### 3.3 AsyncIterable 和 AsyncIterator 的底层协议

以下是简化后的 TypeScript 接口定义：

```typescript
interface AsyncIterable<T> {
  [Symbol.asyncIterator](): AsyncIterator<T>
}

interface AsyncIterator<T> {
  next(): Promise<IteratorResult<T>>
}
```

这两个接口的关系非常重要。

AsyncIterable 是一种能够提供异步迭代器的对象，AsyncIterator 才负责逐次获取数据。

我们甚至可以不使用 `async function*`，自己手写一个 AsyncIterable。

```typescript

const numbers: AsyncIterable<number> = {
  [Symbol.asyncIterator]() {
    let current = 0

    return {
      async next() {
        current++

        if (current > 3) {
          return {
            value: undefined,
            done: true
          } as const
        }

        return {
          value: current,
          done: false
        } as const
      }
    }
  }
}

for await (const n of numbers) {
  console.log(n)
}

```

输出：

```plaintext
1
2
3
```

`async function*` 只是一种更方便的方式，它自动帮我们实现了这些协议。

### 3.4 为什么参考实现使用 AsyncIterable 而不是 Promise？

参考代码：`packages/llm/src/index.ts`

```typescript
export interface LlmAdapter {
  stream(
    options: GenerateOptions
  ): AsyncIterable<StreamChunk>
}
```

假设模型需要 10 秒才能生成完整答案。

假设性时间示意：Streaming 改善的是首个可见结果的延迟，不一定减少模型的完整生成时间。

如果使用 Promise，通常只能等待完整结果。

使用 AsyncIterable，AgentLoop 可以在模型生成过程中不断接收文本片段，也可以收集工具调用数据。

但是这里有一个细节：AsyncIterable 本身只是消费接口。真正的数据源还可能拥有自己的网络缓冲区，不能简单理解成模型只有在调用 `next()` 时才生成下一个 Token。

## 第二部分：网络数据是如何变成 Streaming 的？

### 4. 理解 HTTP Response 与 ReadableStream

在普通的 HTTP 请求中，我们经常这样写：

```typescript
const response = await fetch(url)

const data = await response.json()
```

但是在 LLM Streaming 中，通常不会使用 `response.json()`。

因为模型服务并不是返回一个完整的 JSON，而是在不断地返回数据。

```typescript
const response = await fetch(url)

const body = response.body
```

此时 `body` 的类型是：

```typescript
ReadableStream<Uint8Array> | null
```

这就是网络数据流。

#### 4.1 fetch 中的两个等待阶段

第一阶段：

```typescript
const response = await fetch(url)
```

等待 HTTP 响应可用，通常此时响应头已经收到，但响应体可能还没有全部下载完成。

第二阶段：

```typescript
const reader = response.body!.getReader()

const { value, done } = await reader.read()
```

等待响应体中的下一段数据。

因此，一个已经 resolve 的 `fetch()` Promise，不代表整个 LLM 回答已经生成完毕。

#### 4.2 从零创建一个 ReadableStream

先不使用网络，我们自己模拟一个数据源。

```typescript

const stream = new ReadableStream<string>({
  start(controller) {
    controller.enqueue('Hello')
    controller.enqueue(' ')
    controller.enqueue('World')

    controller.close()
  }
})

const reader = stream.getReader()

try {
  while (true) {
    const { value, done } =
      await reader.read()

    if (done) break

    console.log(value)
  }
} finally {
  reader.releaseLock()
}

```

这里出现了几个新的角色。

| API                    | 作用           |
| ---------------------- | ------------ |
| `ReadableStream`       | 可读取的数据流      |
| `controller.enqueue()` | 生产者向流中添加数据   |
| `controller.close()`   | 生产者结束数据流     |
| `getReader()`          | 获取读取器并锁定数据流  |
| `reader.read()`        | 消费者读取下一段数据   |
| `reader.cancel()`      | 通知数据源停止提供数据  |
| `reader.releaseLock()` | 释放读取器对数据流的锁定 |

<figure class="hx"><figcaption>fetch 返回后如何读取网络数据</figcaption><div class="hx-map"><div><span>fetch<small>Promise&lt;Response&gt;</small></span></div><div><span>headers<small>await 得到 Response</small></span></div><div><span>body<small>ReadableStream&lt;Uint8Array&gt;</small></span></div><div><span>reader.read<small>循环</small></span></div></div><section data-scenarios="[[&quot;流式读取&quot;, [&quot;fetch｜发送请求&quot;, &quot;response｜响应头已到&quot;, &quot;read 1｜字节块&quot;, &quot;read 2｜更多字节&quot;, &quot;done｜EOF，释放锁&quot;]], [&quot;一次性读取&quot;, [&quot;fetch｜发送请求&quot;, &quot;response｜响应头已到&quot;, &quot;response.json｜等待消费完整 body&quot;, &quot;结果｜一次获得完整 JSON&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">流式读取</button><button type="button">一次性读取</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这就是生产者与消费者模式（Producer-Consumer Pattern）。

模型服务器不断生产数据，客户端不断消费数据。

## 5. 为什么需要 TextDecoder？

实际上，HTTP Response Body 返回的并不是：

```typescript
"你好"
```

而是一段二进制数据：

```typescript
Uint8Array
```

### 5.1 Uint8Array 是什么？

```typescript
const encoder = new TextEncoder()

const bytes = encoder.encode('你好')

console.log(bytes)
```

输出：

```plaintext
Uint8Array(6) [
  228, 189, 160,
  229, 165, 189
]
```

`Uint8Array` 是一种 TypedArray，其中每个元素占用一个字节，取值范围是 0～255。

UTF-8 编码中，常见中文字符通常占三个字节。

| 字符 | UTF-8 十六进制 | 十进制 |
| --- | --- | --- |
| 你 | E4 BD A0 | 228 189 160 |
| 好 | E5 A5 BD | 229 165 189 |

### 5.2 网络分片可能发生在字符中间

假设网络数据是这样到达的。

把 `E4 BD A0 E5 A5 BD` 分成三段，依次收到 `E4 BD`、`A0 E5`、`A5 BD`。第一段没有完整字符，第二段可以读出“你”，第三段才能读出“好”。

你会发现：

第一个 Chunk 甚至没有包含一个完整的中文字符。

如果每次都独立解码：

```typescript
decoder.decode(chunk1)
decoder.decode(chunk2)
decoder.decode(chunk3)
```

就可能产生乱码。

### 5.3 正确方式：流式解码

```typescript
const decoder = new TextDecoder()

decoder.decode(bytes, {
  stream: true
})
```

`stream: true` 告诉 TextDecoder，后面还有更多的数据，暂时保留不完整的 UTF-8 字节。

<figure class="hx hx-bytes"><figcaption>UTF-8 与 SSE 分片实验</figcaption><section><label>每次读取 <select><option>1</option><option selected>4</option><option>7</option><option>32</option></select> 字节</label><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-read>接收下一段</button><button type="button" data-all>读完</button><button type="button" data-restart>重置</button></div></section></figure>

#### 完整可运行实验

```typescript

const bytes = new TextEncoder().encode('你好')

const chunks = [
  bytes.slice(0, 2),
  bytes.slice(2, 4),
  bytes.slice(4, 6)
]

const decoder = new TextDecoder()

let text = ''

for (const chunk of chunks) {
  const decoded = decoder.decode(chunk, {
    stream: true
  })

  text += decoded

  console.log({
    chunk,
    decoded,
    text
  })
}

// 数据流结束，刷新 Decoder
text += decoder.decode()

console.log('最终结果:', text)

```

最终结果：

```plaintext
你好
```

#### 5.4 对照参考实现

对照参考模块 `packages/llm-deepseek/src/index.ts`。

你可以找到：

```typescript
const decoder = new TextDecoder()

let buffer = ''

for await (const bytes of body as any) {
  buffer += decoder.decode(bytes, {
    stream: true
  })

  // ...
}
```

现在你应该知道，为什么作者需要使用 `TextDecoder`，以及为什么必须指定 `stream: true`。

这是为了解决真实网络通信中的字节分片问题，而不是 AI 模型本身的问题。

## 第三部分：SSE 协议与手写 Parser

### 6. SSE 到底是什么？

SSE 的全称是 Server-Sent Events。

它是一种服务器通过 HTTP 持续向客户端发送事件的协议。

常见 LLM 的 OpenAI 兼容 Chat Completions 流式接口，使用这种格式传递模型增量输出。

DeepSeek 的流式 Chat Completions API 返回的媒体类型就是 `text/event-stream`。

例如：

```plaintext
data: {"choices":[{"delta":{"content":"你"}}]}

data: {"choices":[{"delta":{"content":"好"}}]}

data: {"choices":[{"delta":{"content":"！"}}]}

data: [DONE]
```

注意，每个事件之间有一个空行。

空行就是事件边界。

`[DONE]` 是 OpenAI 风格接口使用的结束标记，并不是 SSE 协议本身规定的关键字。

### 6.1 三种 Chunk 必须区分

这是本课特别容易混淆的知识点。

<figure class="hx"><figcaption>三种边界</figcaption><div class="hx-map"><div><span>Network chunk<small>任意字节</small></span></div><div><span>SSE event<small>读到空行才分发</small></span></div><div><span>StreamChunk<small>文本增量或完整工具请求</small></span></div></div></figure>

这些 Chunk 不一定是一一对应的关系。

一个 Network Chunk 可以包含多个 SSE Event，一个 SSE Event 也可能横跨多个 Network Chunk。一个文本事件甚至可能包含多个 Token。

**SSE Parser 负责第二层，LLM Adapter 负责第三层。**

### 6.2 为什么不能直接 JSON.parse？

下面是一段有问题的代码：

```typescript
for await (const bytes of body) {
  const text = decoder.decode(bytes)

  const event = JSON.parse(text)
}
```

它至少存在三个问题：

- 文本可能在 UTF-8 字符中间被分割。
- SSE 中包含 `data:` 等协议字段，而不是直接返回 JSON。
- JSON 对象可能只接收到一部分，也可能一次接收到多个事件。

因此必须使用缓冲区。

### 6.3 手写一个最简 SSE Parser

首先实现一个适用于常见单行 `data:` 格式的教学版本。

```typescript

async function* readSimpleSSE(
  body: ReadableStream<Uint8Array>
): AsyncIterable<string> {

  const reader = body.getReader()
  const decoder = new TextDecoder()

  let buffer = ''

  try {
    while (true) {

      const { value, done } =
        await reader.read()

      if (done) break

      buffer += decoder.decode(value, {
        stream: true
      })

      const lines = buffer.split('\n')

      // 最后一段可能不完整，继续保留
      buffer = lines.pop() ?? ''

      for (const line of lines) {

        if (!line.startsWith('data:')) {
          continue
        }

        const data = line.slice(5).trim()

        if (data === '[DONE]') {
          return
        }

        yield data
      }
    }
  } finally {
    try {
      await reader.cancel()
    } finally {
      reader.releaseLock()
    }
  }
}

```

这一版本的核心思想和参考实现的 `readSSE()` 基本相同。

最值得关注的是这两行：

```typescript
const lines = buffer.split('\n')

buffer = lines.pop() ?? ''
```

为什么需要调用 `pop()`？

因为最后一段可能是不完整的行。

<figure class="hx"><figcaption>SSE Parser 的三个缓冲层</figcaption><div class="hx-map"><div><span>Uint8Array<small>任意分块</small></span></div><div><span>TextDecoder<small>未完成字节</small></span></div><div><span>line<small>未完成行</small></span></div><div><span>data[]<small>未完成 SSE 事件</small></span></div><div><span>yield<small>完整负载</small></span></div></div><section data-scenarios="[[&quot;跨分片事件&quot;, [&quot;chunk 1｜data: {&quot;, &quot;line｜还没有换行&quot;, &quot;chunk 2｜\&quot;x\&quot;:1} 加换行&quot;, &quot;data[]｜保存 {\&quot;x\&quot;:1}&quot;, &quot;chunk 3｜空行&quot;, &quot;yield｜完整 payload&quot;]], [&quot;多行与注释&quot;, [&quot;line｜: keep-alive，忽略&quot;, &quot;line｜data: 第一行&quot;, &quot;line｜data: 第二行&quot;, &quot;空行｜data.join(换行)&quot;, &quot;yield｜第一行与第二行&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">跨分片事件</button><button type="button">多行与注释</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

此模拟使用完整 SSE 事件边界，比上面的单行教学 Parser 更严格。

### 6.4 更完整的 SSE Parser

参考实现当前的 Parser 是一个很精简的实现。

但 SSE 协议还需要考虑：

| 情况             | 如何处理             |
| -------------- | ---------------- |
| `\n`           | LF 换行            |
| `\r\n`         | CRLF 换行          |
| `\r`           | CR 换行            |
| `: keep-alive` | 注释，忽略            |
| 多行 `data:`     | 使用换行符拼接          |
| 空行             | 派发完整事件           |
| UTF-8 分片       | 使用流式 TextDecoder |
| EOF 前没有空行      | 丢弃未完成事件          |

这些规则可以在 WHATWG 的 SSE 标准中找到。

因此，本课下载源码中的 `sse.ts` 使用了两个不同层次的缓冲区。

- Uint8Array · 原始字节
- TextDecoder · 保留不完整的 UTF-8 字节
- line: string · 保留不完整的文本行
- data: string[] · 收集一个 SSE Event 的所有 data 字段
- yield event · 遇到空行，输出完整事件

下面是实战源码中的核心事件解析函数：

```typescript
function acceptLine(
  value: string
): string | undefined {

  if (value === '') {
    if (!data.length) {
      return undefined
    }

    const event = data.join('\n')

    data = []

    return event
  }

  if (value.startsWith(':')) {
    return undefined
  }

  const colon = value.indexOf(':')

  const field =
    colon < 0
      ? value
      : value.slice(0, colon)

  let content =
    colon < 0
      ? ''
      : value.slice(colon + 1)

  if (content.startsWith(' ')) {
    content = content.slice(1)
  }

  if (field === 'data') {
    data.push(content)
  }

  return undefined
}
```

完整实现可以直接打开：sse.ts。

相比参考实现的简化版本，它增加了标准事件边界处理、UTF-8 刷新、多行事件和资源清理，但仍然只是为 LLM 服务设计的数据解析器，不是完整的浏览器 EventSource 实现。

## 第四部分：深入 LLM Adapter 源码

### 7. Adapter 究竟在适配什么？

我们之前学习的 Adapter Pattern，这次将真正用于网络通信。

模型 API 有自己定义的消息格式，而 Agent Harness 有自己统一的数据格式。

- Harness 内部格式 · Message / ToolSchema / ToolCall
- LLM Adapter · toWire()：请求格式转换
- DeepSeek / Ollama API · SSE Response
- LLM Adapter · decodeChat()：响应格式转换
- AsyncIterable of StreamChunk · 提供给 AgentLoop

Adapter 实际负责两个方向的转换。

发送请求前，将内部格式转换成模型 API 格式；收到响应后，将模型 API 格式转换为内部格式。

### 7.1 参考实现的统一数据格式

源码：`packages/llm/src/index.ts`

```typescript
export interface GenerateOptions {
  messages: Message[]
  tools?: ToolSchema[]
  model?: string
  signal?: AbortSignal
}

export interface LlmAdapter {
  stream(
    options: GenerateOptions
  ): AsyncIterable<StreamChunk>
}
```

对于 AgentLoop 来说，模型服务器的地址、HTTP Header、API Key、SSE 解析等细节都不重要。

只需要执行：

```typescript
for await (const chunk of llm.stream(options)) {
  // 处理统一的 StreamChunk
}
```

这就是抽象接口所提供的价值。

### 7.2 请求格式转换：toWire()

在 Harness 内部，工具调用消息使用驼峰命名。

```typescript
{
  role: 'assistant',
  content: '',
  toolCalls: [
    {
      id: 'call_1',
      name: 'add',
      arguments: '{"a":12,"b":30}'
    }
  ]
}
```

而 OpenAI 兼容 API 使用不同的结构。

例如，内部的 `toolCalls` 需要映射为协议字段 `tool_calls`。每项保留调用 ID，把函数名和参数字符串放入 `function` 对象。

参考实现中的 `toWire()` 实现：

```typescript
function toWire(message: Message) {

  if (message.role === 'tool') {
    return {
      role: 'tool',
      content: message.content,
      tool_call_id: message.toolCallId
    }
  }

  if (
    message.role === 'assistant' &&
    message.toolCalls?.length
  ) {
    return {
      role: 'assistant',
      content: message.content || null,

      tool_calls: message.toolCalls.map(c => ({
        id: c.id,
        type: 'function',
        function: {
          name: c.name,
          arguments: c.arguments
        }
      }))
    }
  }

  return {
    role: message.role,
    content: message.content
  }
}
```

这里使用了之前学习过的 Type Narrowing、Optional Chaining 和 Array.map。

需要特别理解：**不要让整个 Harness 都依赖某一家模型 API 的消息格式。**

否则，将来替换不同协议的模型时，你可能需要修改 Session、AgentLoop、工具系统等大量代码。

## 8. 本课最重要的部分：Tool Call 参数分片拼接

普通文本 Streaming 相对简单，只需要把模型生成的文字不断拼接起来。

但是 Tool Calling 更复杂。

假设用户输入：

```plaintext
请计算 12 + 30。
```

模型可能分多次生成以下数据。

```json
{
  "index": 0,
  "id": "call_1",
  "function": {
    "name": "add",
    "arguments": "{\"a\":"
  }
}
```

下一个事件：

```json
{
  "index": 0,
  "function": {
    "arguments": "12,"
  }
}
```

继续：

```json
{
  "index": 0,
  "function": {
    "arguments": "\"b\":30}"
  }
}
```

完整拼接后，才得到：

```json
{"a":12,"b":30}
```

DeepSeek API 也明确区分了工具调用的首个数据片段和后续参数片段。

### 8.1 为什么不能每次收到 arguments 就执行 JSON.parse？

因为：

```typescript
JSON.parse('{"a":')
```

会抛出异常。

这并不是模型调用失败，只是数据尚未完整生成。

正确的做法是先拼接参数，等本轮模型输出完成后，再交给工具运行时解析和验证。

### 8.2 如果模型同时调用两个工具呢？

模型可能同时生成：

- `add(12, 30)`
- `get_time()`

两个工具的参数片段可能交错到达。

<figure class="hx"><figcaption>工具增量分别进入各自索引</figcaption><div class="hx-map"><div><span>delta.tool_calls<small>index + function</small></span></div><div><span>Map index=0<small>add</small></span><span>Map index=1<small>get_time</small></span></div><div><span>[DONE]<small>校验结束与 ID</small></span></div><div><span>yield<small>完整工具调用</small></span></div></div><section data-scenarios="[[&quot;交错到达&quot;, [&quot;index 0｜{\&quot;a\&quot;:&quot;, &quot;index 1｜{&quot;, &quot;index 0｜补 12,&quot;, &quot;index 1｜补 }&quot;, &quot;index 0｜补 \&quot;b\&quot;:30}&quot;, &quot;结束｜两个参数 JSON 分别完整&quot;]], [&quot;连接提前结束&quot;, [&quot;index 0｜{\&quot;a\&quot;:&quot;, &quot;EOF｜没有 [DONE]&quot;, &quot;error｜未完成 stream&quot;, &quot;execute｜不运行工具&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">交错到达</button><button type="button">连接提前结束</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

因此，我们不能只维护一个 arguments 字符串，而必须通过 `index` 区分不同的工具调用。

### 8.3 参考架构解析

这段代码值得你精读。

源码：`packages/llm-deepseek/src/index.ts`

```typescript
const calls: ToolCall[] = []

for await (const event of readSSE(response.body)) {

  const delta = event.choices?.[0]?.delta

  if (!delta) continue

  if (delta.content) {
    yield {
      type: 'text',
      text: delta.content
    }
  }

  for (const part of delta.tool_calls ?? []) {

    const call = calls[part.index] ??= {
      id: '',
      name: '',
      arguments: ''
    }

    if (part.id) {
      call.id = part.id
    }

    if (part.function?.name) {
      call.name += part.function.name
    }

    if (part.function?.arguments) {
      call.arguments += part.function.arguments
    }
  }
}

for (const call of calls) {
  yield {
    type: 'tool-call',
    call
  }
}
```

这段代码同时做了两件事情：

**文本立即 yield，工具调用等待拼接完成后再 yield。**

这是整个 LLM Adapter 中非常关键的设计。

### 8.4 TypeScript 知识：**`??=`

注意这行：

```typescript
const call = calls[part.index] ??= {
  id: '',
  name: '',
  arguments: ''
}
```

`??=` 叫做 Nullish Assignment Operator（空值赋值运算符）。

可以理解为：

```typescript
if (
  calls[part.index] === null ||
  calls[part.index] === undefined
) {
  calls[part.index] = {
    id: '',
    name: '',
    arguments: ''
  }
}

const call = calls[part.index]
```

如果之前已经创建了这个工具调用，就复用之前的对象。

否则，创建一个新对象。

这非常适合用于流式参数拼接。

### 8.5 交互式 ToolCall 拼接实验

<figure class="hx"><figcaption>逐段接收两条交错的工具调用</figcaption><div class="hx-map"><div><span>HTTP 字节<small>ReadableStream</small></span></div><div><span>解码<small>TextDecoder</small></span><span>分帧<small>SSE 空行边界</small></span></div><div><span>Provider delta<small>按 index 分组</small></span></div><div><span>文本<small>即时输出</small></span><span>工具调用<small>拼完整再提交</small></span></div></div><section data-scenarios="[[&quot;接收下一段&quot;, [&quot;文本｜查询中。&quot;, &quot;index 0｜名称 add，参数片段 {\&quot;a\&quot;:&quot;, &quot;index 1｜名称 get_，参数片段 {&quot;, &quot;index 1｜补上 time 和 }，得到 get_time、{}。&quot;, &quot;index 0｜补上 12,\&quot;b\&quot;:30}，得到 {\&quot;a\&quot;:12,\&quot;b\&quot;:30}。&quot;, &quot;结束｜按索引输出 a → add、b → get_time。&quot;]], [&quot;中途取消&quot;, [&quot;读取｜收到文本“查询中。”。&quot;, &quot;缓存｜index 0 的参数尚未闭合。&quot;, &quot;AbortController｜请求停止读取并清理 reader。&quot;, &quot;结束｜不执行未拼完的工具。&quot;]]]" data-next="接收下一段"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">接收下一段</button><button type="button">中途取消</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>接收下一段</button><button type="button" data-restart>重置</button></div></section></figure>

### 8.6 我们自己的实现

本课的 `adapter.ts` 使用 Map，而不是参考实现中的数组。

```typescript
const calls = new Map<number, ToolCall>()

for (const part of delta.tool_calls ?? []) {

  let call = calls.get(part.index)

  if (!call) {
    call = {
      id: '',
      name: '',
      arguments: ''
    }

    calls.set(part.index, call)
  }

  if (part.id) {
    call.id = part.id
  }

  if (part.function?.name) {
    call.name += part.function.name
  }

  if (part.function?.arguments) {
    call.arguments += part.function.arguments
  }
}
```

这段是为了讲解而省略了部分校验的版本。

使用 Map 的优点是可以显式管理不同 index 对应的工具调用，即使 index 不是连续的，也不会形成稀疏数组。

最终将 ToolCall 按 index 排序后输出：

```typescript
const ordered = [...calls.entries()]
  .sort(([a], [b]) => a - b)
  .map(([, call]) => call)

for (const call of ordered) {
  yield {
    type: 'tool-call',
    call
  }
}
```

本课完整实现还会检查是否收到 `[DONE]`、工具 ID 是否有效、模型生成是否因长度限制而截断，避免直接执行不完整的工具调用。

## 第五部分：完整实现 LLM Adapter

### 9. 从零实现 OpenAICompatibleAdapter

现在，我们已经拥有所有基础组件。

完整教学实现位于 adapter.ts。

下面是最核心的模型通信部分，省略了错误响应、Content-Type 等额外校验。

```typescript

import type {
  GenerateOptions,
  LlmAdapter,
  StreamChunk
} from './types.ts'

export class OpenAICompatibleAdapter
  implements LlmAdapter {

  private config: AdapterConfig

  constructor(config: AdapterConfig) {
    this.config = config
  }

  async *stream(
    options: GenerateOptions
  ): AsyncIterable<StreamChunk> {

    const response = await fetch(
      `${this.config.baseURL}/chat/completions`,
      {
        method: 'POST',

        signal: options.signal,

        headers: {
          'Content-Type': 'application/json',
          Authorization:
            `Bearer ${this.config.apiKey}`
        },

        body: JSON.stringify({
          model:
            options.model ?? this.config.model,

          stream: true,

          messages:
            options.messages.map(toWire),

          tools:
            options.tools?.map(t => ({
              type: 'function',
              function: t
            }))
        })
      }
    )

    if (!response.ok || !response.body) {
      throw new Error(
        `HTTP Error: ${response.status}`
      )
    }

    yield* decodeChat(response.body)
  }
}

```

这里的 `AdapterConfig`、`toWire()` 和 `decodeChat()` 均在下载文件中提供，以上片段用于帮助你理解 `stream()` 的核心职责。

### 9.1 TypeScript 知识：yield\

之前我们使用的是：

```typescript
yield chunk
```

这里为什么变成了：

```typescript
yield* decodeChat(response.body)
```

`yield*` 可以将生成器的输出委托给另一个可迭代对象。

下面两种写法在正常的数据消费过程中效果相近。

```typescript
for await (
  const chunk of decodeChat(response.body)
) {
  yield chunk
}
```

```typescript
yield* decodeChat(response.body)
```

完整的语言语义还涉及返回值与异常传递等区别。

- readSSE() · 生成器 1：yield SSE Event
- decodeChat() · 生成器 2：yield StreamChunk
- adapter.stream() · 生成器 3：yield* decodeChat()
- AgentLoop · for await...of

这种生成器组合方式十分适合 Streaming Pipeline。

每一层只负责处理自己的数据转换，不需要关心最终数据会如何被 UI 使用。

## 10. AbortController：如何停止模型生成？

你在使用 ChatGPT、Codex 时，可以点击停止按钮。

从 Harness 的角度看，这涉及请求取消机制。

参考实现使用：

```typescript
const abort = new AbortController()
```

然后把 signal 传入 AgentLoop：

```typescript
await ctx.agentLoop.run(
  session,
  message,
  abort.signal
)
```

AgentLoop 继续传给 LLM Adapter：

```typescript
llm.stream({
  messages,
  tools,
  signal
})
```

最后传入真正的 HTTP 请求：

```typescript
fetch(url, {
  signal: options.signal
})
```

<figure class="hx"><figcaption>取消与资源回收</figcaption><div class="hx-map"><div><span>Host / 调用者<small>AbortController</small></span></div><div><span>fetch<small>signal</small></span></div><div><span>readSSE<small>finally</small></span></div><div><span>AgentLoop<small>无完整工具不执行</small></span></div></div><section data-scenarios="[[&quot;正常结束&quot;, [&quot;readSSE｜消费事件&quot;, &quot;[DONE]｜停止 decodeChat&quot;, &quot;finally｜reader.cancel / releaseLock&quot;, &quot;完成｜可提交模型步&quot;]], [&quot;取消&quot;, [&quot;read｜已经获得部分文本&quot;, &quot;abort｜传播 signal&quot;, &quot;finally｜清理 reader&quot;, &quot;结束｜不把半截调用当成成功&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常结束</button><button type="button">取消</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 10.1 手写取消实验

```typescript

const controller = new AbortController()

async function* generate(
  signal: AbortSignal
) {
  let i = 0

  try {
    while (true) {
      signal.throwIfAborted()

      await new Promise<void>(
        resolve => setTimeout(resolve, 300)
      )

      signal.throwIfAborted()

      yield ++i
    }
  } finally {
    console.log('释放资源')
  }
}

setTimeout(() => {
  controller.abort()
}, 1000)

try {
  for await (
    const n of generate(controller.signal)
  ) {
    console.log(n)
  }
} catch (error) {
  console.log('任务已停止:', String(error))
}

```

正常情况下，会输出几个数字，然后触发取消，最后执行 `finally`。

需要注意的是，AbortSignal 只是一种取消通知机制。

它不能强制停止任意 JavaScript 函数。函数或者底层 API 必须支持这个 signal，或者主动检查取消状态。

参考实现的当前代码会将取消信号传递给 DeepSeek 的 HTTP 请求，但并没有完整实现所有工具的取消机制。

## 第六部分：连接本地 Ollama + Qwen

### 11. 为什么不需要重新实现整个 Agent？

本地运行的 Ollama 可以用来验证适配器是否真正隔离了模型服务与 Agent Loop。

我们可以复用整个 AgentLoop、ToolRuntime 和 Session。

唯一需要变化的就是 LLM Adapter 或者它的配置。

<figure class="hx"><figcaption>切换模型端点</figcaption><div class="hx-map"><div><span>AgentLoop</span></div><div><span>OpenAICompatibleAdapter</span></div><div><span>DeepSeek<small>云端</small></span><span>Ollama<small>本地 Qwen</small></span></div></div></figure>

### 11.1 两种 Ollama API 的区别

Ollama 原生 API 与 OpenAI 兼容 API 并不是同一种协议。

| 属性       | Ollama 原生 API     | OpenAI 兼容 API              |
| -------- | ----------------- | -------------------------- |
| Endpoint | `/api/chat`       | `/v1/chat/completions`     |
| 流式传输     | NDJSON            | SSE                        |
| 文本字段     | `message.content` | `choices[0].delta.content` |
| 结束方式     | `done: true`      | `[DONE]`                   |
| 工具格式     | Ollama 原生格式       | OpenAI ToolCall 格式         |
| 本课是否使用   | 否                 | 是                          |

Ollama 官方文档确认其兼容接口支持 Streaming、Tools 和 Chat Completions。

因此，本课优先使用 OpenAI 兼容接口，以便直接复用 DeepSeek Adapter 的设计思想。

### 11.2 先确认本地模型名称

在 Ubuntu 服务器执行：

```bash
ollama list
```

找到实际安装的 Qwen 模型名称。

下面以 `qwen3:30b` 为例，具体名称以你服务器输出为准。

查看模型信息：

```bash
ollama show qwen3:30b
```

注意模型是否支持 Tools。

如果模型或 Ollama 版本不支持相应工具调用能力，即使我们的 Harness 代码完全正确，也不一定能够成功执行 Tool Calling。

### 11.3 使用 curl 直接观察 Streaming

先不要运行 TypeScript 代码。

我们直接调用底层 API。

```bash
curl -N http://127.0.0.1:11434/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "qwen3:30b",
    "messages": [
      {
        "role": "user",
        "content": "请用一句话介绍 AI Agent"
      }
    ],
    "stream": true
  }'
```

这里的 `-N` 表示禁用 curl 自身的输出缓冲。

你应该能够观察到类似下面的数据流：

```plaintext
data: {"choices":[{"delta":{"content":"AI"}}]}

data: {"choices":[{"delta":{"content":" Agent"}}]}

data: {"choices":[{"delta":{"content":" 是"}}]}

...

data: [DONE]
```

这些是说明协议结构的示例，不是从你服务器捕获的实际输出。

这一步很重要，因为你可以亲眼看到本节课学习的 SSE 并不是抽象概念，而是真正的模型网络输出。

### 11.4 运行我们自己的 Harness

使用本课下载的代码。

```bash
MODEL='qwen3:30b' npm run ollama -- \
  '请调用 get_time 查询当前真实 UTC 时间，再告诉我。'
```

预期执行过程如下：

```plaintext
[tool] get_time {}

当前 UTC 时间是……

[done]

[roles] user -> assistant -> tool -> assistant
```

再尝试计算工具：

```bash
MODEL='qwen3:30b' npm run ollama -- \
  '请使用 add 工具计算 12+30。'
```

预期模型调用 `add` 并输出 42。

但真实模型是否选择调用工具，也受到模型能力、聊天模板、系统提示词及采样行为的影响，因此不能保证每次都和 Mock 测试完全一致。

### 11.5 如果在 Mac 上运行 Harness，模型在 Ubuntu 上呢？

可以通过 SSH 端口转发访问远程 Ollama。

在 Mac 的终端执行：

```bash
ssh -N -L 11434:127.0.0.1:11434 user@server
```

把 `user@server` 替换成实际服务器用户名和地址。

<figure class="hx"><figcaption>通过隧道访问远程模型</figcaption><div class="hx-map"><div><span>本机<small>127.0.0.1:11434</small></span></div><div><span>SSH 本地端口转发</span></div><div><span>远程主机<small>Ollama</small></span></div></div></figure>

然后在另一个 Mac 终端运行：

```bash
BASE_URL='http://127.0.0.1:11434/v1' \
MODEL='qwen3:30b' \
npm run ollama
```

这样不需要直接把 Ollama 的无认证端口暴露到外部网络。

### 11.6 多轮工具调用与推理字段

不过，参考实现没有完整处理思考模式相关字段。如果模型需要将 reasoning 信息回传到下一轮请求，就需要进一步扩展 Adapter 和 Message 类型。

本课的独立示例默认向 Ollama 请求 `reasoning_effort: 'none'`，尽量专注于非思考模式的工具调用。该设置是否生效取决于模型和版本。

同样，DeepSeek 思考模式的多轮工具调用也有专门的 reasoning 内容回传要求，不能简单丢弃这些字段。

## 第七部分：测试与源码对照

### 12. 怎样测试一个 SSE Parser？

这是我认为学习 Harness Engineering 时非常值得训练的能力。

不能只测试正常情况下模型是否能回答问题，还要主动构造各种异常和边界情况。

例如，把完整的 SSE 数据故意切成每个 Chunk 只有一个字节。

本课中的 `fixture.ts`：

```typescript
export function bytesStream(
  text: string,
  size = 1
): ReadableStream<Uint8Array> {

  const bytes = new TextEncoder().encode(text)

  let offset = 0

  return new ReadableStream({
    pull(controller) {

      if (offset >= bytes.length) {
        controller.close()
        return
      }

      controller.enqueue(
        bytes.slice(offset, offset += size)
      )
    }
  })
}
```

它并没有连接真正的网络，但是可以模拟极端的网络数据分片。

然后测试：

```typescript
test('中文 UTF-8 分片', async () => {

  const body = bytesStream(
    'data: 你好🙂\n\n',
    1
  )

  const events: string[] = []

  for await (const event of readSSE(body)) {
    events.push(event)
  }

  assert.deepEqual(events, ['你好🙂'])
})
```

假如你的 Parser 没有使用流式 TextDecoder，这个测试很可能失败。

### 12.1 本课实际测试结果

17 项离线测试覆盖 UTF-8 边界、SSE 换行、参数拼接与异常处理。

使用：

```bash
npm test
```

即可在本地重复运行这些测试。

### 12.2 为什么要模拟 fetch？

本课 Adapter 的构造函数中存在一个额外设计。

```typescript
constructor(
  config: AdapterConfig,
  request: typeof fetch = fetch
) {
  this.config = config
  this.request = request
}
```

你应该能认出来，这就是第二课学习的依赖注入。

真实程序传入默认 fetch，测试时可以传入自己实现的 Mock Fetch。

<figure class="hx"><figcaption>用相同接口测试</figcaption><div class="hx-map"><div><span>OpenAICompatibleAdapter</span></div><div><span>真实 fetch<small>模型服务</small></span><span>Mock fetch<small>预设 SSE 字节流</small></span></div></div></figure>

这样即使没有 GPU、没有模型、没有 API Key，也能验证我们写的 Adapter 和 AgentLoop 是否符合预期。

## 13. 与参考架构逐模块对照

| 本课实现                      | 参考实现对应位置                 | 学习重点                           |
| ------------------------- | ---------------------------- | ------------------------------ |
| `types.ts`                | `packages/llm/src/index.ts`  | Message、ToolCall、AsyncIterable |
| `sse.ts`                  | `llm-deepseek` 的 `readSSE()` | TextDecoder、Buffer             |
| `adapter.ts` 的 `toWire()` | `llm-deepseek` 的 `toWire()`  | 请求协议转换                         |
| `decodeChat()`            | `DeepSeekAdapter.stream()`   | 文本与工具分片解析                      |
| `OpenAICompatibleAdapter` | `DeepSeekAdapter`            | fetch、HTTP、Streaming           |
| `agent.ts`                | `packages/agent-loop`        | 消费流、执行工具                       |
| `main.ts`                 | `apps/web/src/main.ts`       | 模型配置与系统组装                      |
| `test.ts`                 | `tests/agent.ts`             | 行为验证                           |

本课与参考实现最重要的区别是，本课将 SSE Parser、模型数据解析和 HTTP Adapter 拆成了相对独立的函数，便于你分别学习和测试。

参考实现原版将这些代码集中在一个比较精简的 `llm-deepseek/src/index.ts` 中。

推荐阅读顺序：

从 `types.ts` 的接口出发，依次查看 `adapter.ts` 的协议转换、`sse.ts` 的事件解析，最后回到 `agent.ts` 看循环如何消费输出。

## 本课小结

网络分片、UTF-8 字符、SSE 事件和工具参数各有自己的边界。每层只交付已经完整的结果。遇到交错调用时，先按索引分别累积，再解析参数。
