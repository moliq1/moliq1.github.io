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

[MoliDSH 第 02 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-02) · [下载源码 ZIP](/examples/harness-02.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-02/README.md)

阅读顺序：[`v1.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-02/v1.ts) · [`v2.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-02/v2.ts) · [`v3.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-02/v3.ts) · [`v4.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-02/v4.ts) · [`v5/agent.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-02/v5/agent.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-02`，或在仓库中进入 `lessons/lesson-02`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

第一课我们从 `main.ts` 出发，追踪了一次 Agent 请求的完整生命周期。第二课我们反过来做：**暂时离开参考实现和 Cordis，从零构建一个 Agent，再逐步理解为什么需要 Harness。**

今天不使用 LangChain、LangGraph，也不依赖任何第三方 Agent 框架。先使用 Mock LLM 模拟模型行为，把注意力集中在 TypeScript 和 Agent 的运行机制上。

## 1. 本课学习路线

<figure class="hx"><figcaption>同一条调用链的五次演进</figcaption><div class="hx-map"><div><span>V1<small>Promise 与单次模型调用</small></span></div><div><span>V2<small>加入工具回路</small></span></div><div><span>V3<small>保存会话日志</small></span></div><div><span>V4<small>逐段消费输出</small></span></div><div><span>V5<small>拆分服务，注入依赖</small></span></div></div></figure>

这五个版本不是五个毫无关联的项目，而是同一个 Agent 的五次架构演进。

每次演进都要回答三个问题：

- 上一个版本有什么不足？
- 为什么要引入新的机制？
- 参考实现是怎样解决这个问题的？

当你完成 V5 时，再去看参考实现的 `agent-loop`、`llm`、`tools` 和 `session`，它们就不再是抽象的框架概念，而是你已经亲手实现过的模块。

## 2. 本课完整代码下载与运行

可以分别用 `npm run v1` 到 `npm run v5` 观察五个版本。

解压后目录如下：

```plaintext
harness-02/
├── package.json
├── README.md
├── v1.ts              # 普通模型调用
├── v2.ts              # Tool Calling + Agent Loop
├── v3.ts              # Session 与历史消息
├── v4.ts              # Streaming
└── v5/
    ├── types.ts       # 类型定义
    ├── llm.ts         # 模型抽象与适配器
    ├── tools.ts       # 工具运行时
    ├── session.ts     # 会话管理
    ├── agent.ts       # Agent Loop
    ├── main.ts        # 程序入口
    └── test.ts        # 自动化测试
```

使用 VS Code 打开解压后的文件夹。

如果你的 Node.js 版本在 22.18 或以上，可以直接运行 TypeScript：

```bash
node -v

npm run v1
npm run v2
npm run v3
npm run v4
npm run v5

npm test
```

不需要 `npm install`，不需要配置 DeepSeek API Key。

其中 V3 和 V4 是聚焦于会话与流式机制的独立实验，V5 再将前面的所有能力整合起来。

## 3. V1：最简单的模型调用

对应文件：`v1.ts`

在学习 Agent 之前，先理解一次普通的 LLM 调用是如何工作的。

<figure class="hx"><figcaption>一次异步调用</figcaption><div class="hx-map"><div><span>用户输入</span></div><div><span>mockLLM<small>等待推理</small></span></div><div><span>返回回答</span></div></div></figure>

完整代码：

```typescript

const sleep = (ms: number) =>
  new Promise<void>(resolve =>
    setTimeout(resolve, ms)
  )

async function mockLLM(
  input: string
): Promise<string> {
  await sleep(100)
  return `收到你的问题：${input}`
}

console.log('A: 调用前')

const pending = mockLLM('你好')

console.log('B: 已拿到 Promise')

const answer = await pending

console.log('C:', answer)

```

运行：

```bash
node v1.ts
```

输出：

```plaintext
A: 调用前
B: 已拿到 Promise
C: 收到你的问题：你好
```

### 3.1 TypeScript 知识：Promise 的本质

这部分我们稍微深入一点，因为 Promise 是后续学习 Agent、Streaming 和 Cordis 的基础。

```typescript
const pending = mockLLM('你好')
```

这里 `pending` 的类型不是 `string`，而是：

```typescript
Promise<string>
```

它代表一个将来可能成功获得字符串，也可能失败的异步操作。

可以将 Promise 理解成一个具有三种状态的对象。

例如：

```typescript
async function getAnswer(): Promise<string> {
  return 'Hello'
}
```

虽然函数内部返回的是一个字符串，但只要使用了 `async`，调用这个函数就会得到一个 Promise。

```typescript
const a = getAnswer()
// Promise<string>

const b = await getAnswer()
// string
```

### 3.2 await 到底在等待什么？

<figure class="hx"><figcaption>Promise 与 await 的执行顺序</figcaption><div class="hx-map"><div><span>调用 async<small>立即返回 Promise</small></span></div><div><span>pending<small>计时器或网络等待</small></span></div><div><span>fulfilled / rejected<small>await 恢复</small></span></div></div><section data-scenarios="[[&quot;成功&quot;, [&quot;A｜调用前&quot;, &quot;pending｜mockLLM 开始等待&quot;, &quot;B｜已拿到 Promise&quot;, &quot;fulfilled｜结果准备好&quot;, &quot;C｜await 获得字符串&quot;]], [&quot;失败&quot;, [&quot;A｜调用异步函数&quot;, &quot;pending｜等待&quot;, &quot;rejected｜抛出 Error&quot;, &quot;catch｜await 处捕获异常&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">成功</button><button type="button">失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

注意：`await` 暂停的是当前异步执行流程，而不是整个 JavaScript 线程。

这就是为什么 Agent 等待 LLM 返回结果时，Node.js 服务器仍然能够处理其他用户的请求。

### 3.3 V1 有什么不足？

如果用户问「现在几点？」，模型没有访问计算机时钟的能力。

它只能生成文字，无法主动获取真实的时间。

我们需要引入 Tool Calling。

## 4. V2：从 LLM 演化成 Agent Loop

对应文件：`v2.ts`

现在我们允许模型返回两种不同的结果：

一种是直接回答，另一种是请求执行某个工具。

**从一次模型调用到一个循环，这就是最小 Agent 诞生的过程。**

### 4.1 第一步：定义 ToolCall

```typescript
type ToolCall = {
  id: string
  name: string
  arguments: string
}
```

例如模型请求执行时间查询：

```json
{
  "id": "call_1",
  "name": "get_time",
  "arguments": "{}"
}
```

这里有两个需要特别注意的细节。

第一，`arguments` 是 JSON 字符串，不是 JavaScript 对象。所以实际执行之前需要调用 `JSON.parse()`。

第二，`id` 用于关联工具调用和工具执行结果。当模型同时请求多个工具时，仅仅根据工具名称是不够的。

### 4.2 第二步：定义模型的返回类型

```typescript
type Response =
  | {
      type: 'text'
      text: string
    }
  | {
      type: 'tool-call'
      call: ToolCall
    }
```

这是 Discriminated Union（可辨识联合类型）。

为什么不简单地写成这样？

```typescript
type Response = {
  type: string
  text?: string
  call?: ToolCall
}
```

因为这种写法允许不合理的状态存在。

例如：

```typescript
const response: Response = {
  type: 'tool-call'
}
```

模型声称要调用工具，却没有提供任何工具信息。

可辨识联合类型能够在编译阶段发现这种错误。

<figure class="hx"><figcaption>怎样避免无效状态</figcaption><div class="hx-map"><div><span>普通可选属性<small>type 是 tool-call 时仍可能缺少 call</small></span></div><div><span>可辨识联合<small>由 type 确定 text 或 call 必须存在</small></span></div></div></figure>

这就是为什么参考实现中大量使用 Union Type。

### 4.3 第三步：建立工具注册表

```typescript
type Tool = (args: unknown) =>
  string | Promise<string>

const tools = new Map<string, Tool>([
  [
    'get_time',
    () => new Date().toLocaleString('zh-CN')
  ],
])
```

这里使用了 Map。

你可以把它理解成 Python 的字典：

| Python             | TypeScript            |
| ------------------ | --------------------- |
| `tools = {}`       | `new Map()`           |
| `tools[name] = fn` | `tools.set(name, fn)` |
| `tools.get(name)`  | `tools.get(name)`     |
| `name in tools`    | `tools.has(name)`     |
| `del tools[name]`  | `tools.delete(name)`  |

这样，我们就可以根据模型返回的工具名称，动态找到对应的函数。

```typescript
const tool = tools.get('get_time')

if (tool) {
  const result = await tool({})
  console.log(result)
}
```

这已经具备了一个最简化的 Tool Runtime。

### 4.4 第四步：实现 Mock LLM

```typescript
async function mockLLM(
  messages: Message[],
  available: string[]
): Promise<Response> {

  const last = messages[messages.length - 1]

  if (last.role === 'tool') {
    return {
      type: 'text',
      text: `现在的时间是：${last.content}`
    }
  }

  if (
    /几点|时间/.test(last.content) &&
    available.includes('get_time')
  ) {
    return {
      type: 'tool-call',
      call: {
        id: 'call_1',
        name: 'get_time',
        arguments: '{}'
      }
    }
  }

  return {
    type: 'text',
    text: '你好！'
  }
}
```

Mock LLM 的逻辑很简单：

如果最后一条消息已经是工具执行结果，就根据工具结果生成答案；否则根据用户输入判断是否需要工具。

真实 LLM 使用模型推理做决策，我们这里只使用规则来模拟。

### 4.5 第五步：实现完整 Agent Loop

这是第二课最重要的代码之一。

```typescript

async function runAgent(
  input: string
): Promise<string> {

  const messages: Message[] = [
    { role: 'user', content: input }
  ]

  for (let step = 1; step <= 8; step++) {

    // 1. 调用模型
    const response = await mockLLM(
      messages,
      [...tools.keys()]
    )

    // 2. 模型返回最终答案
    if (response.type === 'text') {
      messages.push({
        role: 'assistant',
        content: response.text
      })
      return response.text
    }

    // 3. 记录模型的工具调用请求
    const call = response.call

    messages.push({
      role: 'assistant',
      content: '',
      toolCalls: [call]
    })

    // 4. 执行工具
    let result: string

    try {
      const args: unknown =
        JSON.parse(call.arguments)

      const tool = tools.get(call.name)

      if (!tool) {
        throw new Error(`未知工具: ${call.name}`)
      }

      result = await tool(args)

    } catch (error) {
      result = `工具错误: ${String(error)}`
    }

    // 5. 将执行结果反馈给模型
    messages.push({
      role: 'tool',
      toolCallId: call.id,
      content: result
    })
  }

  return '达到最大执行步数'
}

```

上面的函数与下载文件中的 V2 逻辑一致，省略了几行调试日志。

完整文件已经包含 `Message` 等类型定义，可以直接运行。

```bash
npm run v2
```

实际测试输出如下，时间取决于运行环境：

```plaintext
模型调用: 1
执行工具: get_time
模型调用: 2
现在的时间是：2026/12/15 02:24:03
```

### 4.6 交互式 Agent Loop 调试器

下面我们模拟 `messages` 数组在整个执行过程中是如何变化的。

<figure class="hx"><figcaption>Agent Loop 调试器</figcaption><div class="hx-map"><div><span>输入<small>user 消息</small></span></div><div><span>构造请求<small>历史 + tools</small></span></div><div><span>有调用<small>执行并回填，重新请求</small></span><span>无调用<small>返回文本，结束</small></span></div></div><section data-scenarios="[[&quot;现在几点？&quot;, [&quot;user｜现在几点？&quot;, &quot;step 1｜Mock 检查工具列表，发现 get_time。&quot;, &quot;tool-call｜call_1，参数 {}。&quot;, &quot;tool-result｜call_1 对应 12:00:00（演示值）。&quot;, &quot;step 2｜最后一条消息角色是 tool。&quot;, &quot;文本流｜逐字输出“工具返回：12:00:00”。&quot;, &quot;结束｜没有新调用，返回拼好的文本。&quot;]], [&quot;注销工具&quot;, [&quot;user｜现在几点？&quot;, &quot;step 1｜工具列表中没有 get_time。&quot;, &quot;Mock｜走默认文本分支，返回“你好！”。&quot;, &quot;结束｜没有工具结果，也没有第二次请求。&quot;]], [&quot;同一会话追问&quot;, [&quot;user｜第一句话为“现在几点？”。&quot;, &quot;会话｜保留上一次用户消息和回答。&quot;, &quot;user｜我第一句话是什么？&quot;, &quot;Mock｜从历史中找到首条 user，输出“你的第一句话是：现在几点？”&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">现在几点？</button><button type="button">注销工具</button><button type="button">同一会话追问</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 4.7 与参考架构对比

对照参考模块 `packages/agent-loop/src/index.ts`。

你会发现我们已经实现了它最核心的逻辑。

| 我们的 V2                 | 参考实现            |
| ---------------------- | ------------------ |
| `mockLLM()`            | `llm.stream()`     |
| `tools.get(name)`      | `tools.execute()`  |
| `messages.push()`      | `session.append()` |
| `for` 循环最多 8 次         | `maxSteps` 默认 8    |
| 判断 `response.type`     | 判断 `calls.length`  |
| `return response.text` | `return text`      |

只是参考实现还额外处理流式文本、多个工具调用、会话事件和插件服务。

所以不要被 Agent 框架复杂的名称吓住。

它最基本的业务逻辑就是：

\\[ \text{LLM}\rightarrow\text{Action}\rightarrow \text{Observation}\rightarrow\text{LLM} \\]

这是许多 Agent 架构共同使用的反馈循环，但并不意味着所有 Agent 都采用完全相同的实现。

## 5. V3：增加 Session 与会话管理

对应文件：`v3.ts`

在 V2 中，每次调用 `runAgent()` 都会重新创建一个 `messages` 数组。

```typescript
async function runAgent(input: string) {
  const messages: Message[] = [
    { role: 'user', content: input }
  ]

  // ...
}
```

这意味着：

```typescript
await runAgent('我叫小明')
await runAgent('我叫什么名字？')
```

第二次调用无法获得第一次调用的历史消息。

我们需要将会话生命周期从 Agent Loop 中分离出来。

### 5.1 两种 Session 设计方式

直接保存消息时，模型收到的数组依次包含用户自我介绍、助手问候和后续提问。

**保存事件，再推导 Messages**

<figure class="hx"><figcaption>V3：Session 事件日志与消息投影</figcaption><div class="hx-map"><div><span>append<small>增加事件</small></span></div><div><span>log<small>事实历史</small></span></div><div><span>deriveMessages<small>映射成 messages</small></span></div></div><section data-scenarios="[[&quot;同一会话&quot;, [&quot;event 1｜user：我叫小明&quot;, &quot;event 2｜assistant：收到&quot;, &quot;event 3｜user：我第一句话是什么？&quot;, &quot;derive｜三个历史事件变成模型消息&quot;, &quot;Mock｜你的第一句话是：我叫小明&quot;]], [&quot;另一会话&quot;, [&quot;Session A｜保存我叫小明&quot;, &quot;Session B｜新创建空日志&quot;, &quot;event｜B 中问第一句话&quot;, &quot;Mock｜B 的历史没有 A 的名字&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">同一会话</button><button type="button">另一会话</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

将内部事件转换成模型消息。

参考实现采用的是第二种设计。

它体现的是一种简化的 Event Sourcing（事件溯源）思想。

内部记录与发送给模型的数据不必完全相同。

### 5.2 实现 Session

```typescript

type Message = {
  role: 'user' | 'assistant'
  content: string
}

type SessionEvent = {
  type: 'user' | 'assistant'
  text: string
}

class Session {

  readonly log:
    (SessionEvent & { ts: number })[] = []

  append(event: SessionEvent) {
    this.log.push({
      ...event,
      ts: Date.now()
    })
  }

  deriveMessages(): Message[] {
    return this.log.map(e => ({
      role: e.type,
      content: e.text
    }))
  }
}

```

这里为了专注于 Session，V3 暂时只处理用户和助手消息，工具调用事件会在 V5 中重新加入。

其中涉及几个重要的 TypeScript 知识。

#### Intersection Type（交叉类型）

```typescript
SessionEvent & { ts: number }
```

`&` 表示同时具备两种类型的要求。

例如：

```typescript
type Event = {
  type: string
  text: string
}

type Timestamp = {
  ts: number
}

type LogEntry = Event & Timestamp
```

等价于：

```typescript
type LogEntry = {
  type: string
  text: string
  ts: number
}
```

#### readonly 属性

```typescript
readonly log: LogEntry[] = []
```

这里的 `readonly` 只是禁止重新赋值 `log` 属性。

```typescript
session.log = []       // TypeScript 报错

session.log.push(...)  // 允许
```

它并不会让数组内部的数据自动变成不可修改。

因此，严格意义上这里的 Session 还不是一个强制不可变的事件存储。

#### Array.map()

```typescript
return this.log.map(e => ({
  role: e.type,
  content: e.text
}))
```

可以类比 Python 中的列表推导式：

```python
messages = [
    {
        "role": e["type"],
        "content": e["text"]
    }
    for e in log
]
```

两者都在做一件事情：将一种数据结构转换为另一种数据结构。

### 5.3 将 Session 注入 Agent

```typescript
async function runAgent(
  session: Session,
  input: string
): Promise<string> {

  session.append({
    type: 'user',
    text: input
  })

  const answer = await mockLLM(
    session.deriveMessages()
  )

  session.append({
    type: 'assistant',
    text: answer
  })

  return answer
}
```

调用时：

```typescript
const session = new Session()

console.log(
  await runAgent(session, '我叫小明')
)

console.log(
  await runAgent(
    session,
    '我第一句话是什么？'
  )
)
```

运行：

```bash
npm run v3
```

实际输出：

```plaintext
收到：我叫小明
你的第一句话是：我叫小明
```

现在 Agent 已经具备了最基础的多轮对话能力。

但是请注意，记忆并不是来自 Mock LLM 自己，而是来自外部的 Session。

### 5.4 为什么要把 Session 和 Messages 分开？

假设未来一个 Coding Agent 运行了 500 轮，产生了大量事件。

我们不一定希望每次都将全部历史记录发送给模型。

<figure class="hx"><figcaption>日志与请求副本</figcaption><section data-scenarios="[[&quot;完整历史&quot;,[&quot;日志｜读取 A、读取 B、分析、修改、测试失败、修复、通过&quot;,&quot;请求｜保留全部记录&quot;]],[&quot;压缩历史&quot;,[&quot;日志｜原始记录不变&quot;,&quot;请求｜先前工作摘要 + 最近的测试与修复记录&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">完整历史</button><button type="button">压缩历史</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这种架构使我们可以在不丢失原始历史记录的情况下，对模型输入进行筛选、压缩和重新组装。

这也是 Context Engineering 的一个重要基础。

对应参考实现源码：`packages/session/src/index.ts`。

## 6. V4：将 Agent 改造成 Streaming Agent

对应文件：`v4.ts`

前面的 Agent 使用：

```typescript
const response = await mockLLM(messages)
```

它必须等到模型完成整个回答，才能拿到结果。

然而 ChatGPT、DeepSeek、Codex 都能够一边生成、一边显示。

这就需要将 Promise 改造成异步数据流。

### 6.1 Promise 与 AsyncIterable 的区别

**Promise：一次性交付**

**AsyncIterable：逐次交付**

AsyncIterable 允许消费者在完整内容生成之前就开始处理数据。

Promise 只会完成一次，AsyncIterable 则可以提供多个异步数据项。

但实际上 AsyncIterator 底层依然需要使用 Promise。

### 6.2 先学习普通 Generator

在学习异步生成器之前，先看普通生成器。

```typescript
function* generate() {
  yield 'A'
  yield 'B'
  yield 'C'
}

const iterator = generate()

console.log(iterator.next())
console.log(iterator.next())
console.log(iterator.next())
console.log(iterator.next())
```

输出：

```javascript
{ value: 'A', done: false }
{ value: 'B', done: false }
{ value: 'C', done: false }
{ value: undefined, done: true }
```

普通函数使用 `return` 返回结果，生成器函数使用 `yield` 暂停并产生结果。

<figure class="hx"><figcaption>async generator 逐步消费</figcaption><div class="hx-map"><div><span>async function*<small>生产者</small></span></div><div><span>next()<small>Promise&lt;IteratorResult&gt;</small></span></div><div><span>for await<small>消费者</small></span></div><div><span>onDelta<small>界面</small></span></div></div><section data-scenarios="[[&quot;文本流&quot;, [&quot;next 1｜value=已经, done=false&quot;, &quot;next 2｜value=获取, done=false&quot;, &quot;next 3｜value=时间。, done=false&quot;, &quot;next 4｜done=true&quot;, &quot;final｜已经获取时间。&quot;]], [&quot;工具流&quot;, [&quot;next｜tool-call get_time&quot;, &quot;done｜本步流结束&quot;, &quot;execute｜得到工具结果&quot;, &quot;下一次 stream｜开始文本流&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">文本流</button><button type="button">工具流</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这与 Python 的 Generator 非常相似：

```python
def generate():
    yield "A"
    yield "B"
    yield "C"
```

每调用一次 `next()`，函数就从上一次暂停的位置继续执行。

### 6.3 再加入 async

普通 Generator：

```typescript
function* generate() {
  yield 'A'
  yield 'B'
}
```

Async Generator：

```typescript
async function* generate() {
  await sleep(100)
  yield 'A'

  await sleep(100)
  yield 'B'
}
```

两者的区别在于 `next()` 的返回值。

| 类型            | `next()` 返回值                 |
| ------------- | ---------------------------- |
| Iterator      | `IteratorResult<T>`          |
| AsyncIterator | `Promise<IteratorResult<T>>` |

因此异步生成器需要这样使用：

```typescript
const iterator = generate()

const a = await iterator.next()
const b = await iterator.next()
```

或者更方便地使用：

```typescript
for await (const chunk of generate()) {
  console.log(chunk)
}
```

它大致相当于：

```typescript
const iterator =
  generate()[Symbol.asyncIterator]()

while (true) {
  const result = await iterator.next()

  if (result.done) break

  console.log(result.value)
}
```

实际的 `for await...of` 还包含迭代器清理等语言机制，这里只展示核心执行逻辑。

### 6.4 三个概念一定要区分

| 概念             | 含义                                         |
| -------------- | ------------------------------------------ |
| AsyncIterable  | 可以进行异步迭代的对象                                |
| AsyncIterator  | 负责逐次获取数据的迭代器                               |
| AsyncGenerator | 使用 `async function*` 创建的异步生成器对象，同时满足前面两种协议 |

<figure class="hx"><figcaption>异步迭代</figcaption><div class="hx-map"><div><span>AsyncIterable<small>调用 Symbol.asyncIterator</small></span></div><div><span>AsyncIterator<small>调用 next()</small></span></div><div><span>Promise<small>等待 value 和 done</small></span></div></div></figure>

在参考实现中，LLM Adapter 使用 `AsyncIterable<StreamChunk>` 作为返回接口。

这样 AgentLoop 只需要知道怎么消费异步数据流，而不需要知道底层的流是来自 HTTP SSE、Mock Generator，还是其他数据源。

### 6.5 将模型输出改成 Streaming

完整的 V4 中包含下面这个异步生成器：

```typescript

type ToolCall = {
  id: string
  name: string
  arguments: string
}

type Chunk =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; call: ToolCall }

const sleep = (ms: number) =>
  new Promise<void>(resolve =>
    setTimeout(resolve, ms)
  )

async function* mockStream(
  hasToolResult: boolean
): AsyncIterable<Chunk> {

  if (!hasToolResult) {
    yield {
      type: 'tool-call',
      call: {
        id: 'call_1',
        name: 'get_time',
        arguments: '{}'
      }
    }

    return
  }

  for (const text of ['已经', '获取', '时间。']) {
    await sleep(80)

    yield {
      type: 'text',
      text
    }
  }
}

```

现在模型能够产生两种 Chunk。

工具调用 Chunk：

```typescript
{
  type: 'tool-call',
  call: {
    id: 'call_1',
    name: 'get_time',
    arguments: '{}'
  }
}
```

文本 Chunk：

```typescript
{ type: 'text', text: '已经' }
```

V4 为了突出 Streaming，暂时用 `hasToolResult` 布尔值表示工具执行完毕，并不真正将工具内容作为模型上下文。完整的消息反馈会在 V5 中恢复。

### 6.6 如何消费模型流？

```typescript
let text = ''
const calls: ToolCall[] = []

for await (const chunk of mockStream(true)) {

  if (chunk.type === 'text') {
    text += chunk.text

    console.log('delta:', chunk.text)
  } else {
    calls.push(chunk.call)
  }
}
```

值得注意的是，我们同时维护了两个变量：

```typescript
let text = ''

const calls: ToolCall[] = []
```

因为同一轮模型输出中可能既包含文字，也包含工具调用。

<figure class="hx"><figcaption>V2 的 Tool Calling 循环</figcaption><div class="hx-map"><div><span>messages<small>user</small></span></div><div><span>Mock LLM<small>返回 Response</small></span></div><div><span>text<small>停止</small></span><span>tool-call<small>执行</small></span></div><div><span>messages<small>assistant + tool</small></span></div></div><section data-scenarios="[[&quot;请求时间&quot;, [&quot;step 1｜user: 现在几点？&quot;, &quot;Response｜tool-call get_time&quot;, &quot;messages｜append assistant call_1&quot;, &quot;Tool｜Map.get、JSON.parse、执行&quot;, &quot;messages｜append tool call_1&quot;, &quot;step 2｜Mock 看到结果&quot;, &quot;Response｜text，循环停止&quot;]], [&quot;未知工具&quot;, [&quot;Response｜tool-call missing&quot;, &quot;Map｜未找到名称&quot;, &quot;catch｜工具错误&quot;, &quot;messages｜带相同 call ID 的错误回填&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">请求时间</button><button type="button">未知工具</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这和参考实现的代码的结构已经非常接近了：

```typescript
for await (const chunk of llm.stream({
  messages,
  tools: tools.list(),
  provider,
  model,
  signal
})) {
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

源码：`参考实现 AgentLoop`。

### 6.7 如何将流式数据传递给 UI？

我们现在没有 Cordis 的 Event Bus，因此先采用最简单的 Callback 方式。

```typescript
async function runAgent(
  onDelta: (text: string) => void
): Promise<string> {

  // ...

  for await (const chunk of mockStream(true)) {
    if (chunk.type === 'text') {
      text += chunk.text

      onDelta(chunk.text)
    }
  }

  return text
}
```

调用方可以传递任意处理函数：

```typescript
const answer = await runAgent(
  delta => console.log('delta:', delta)
)
```

运行完整 V4：

```bash
npm run v4
```

输出：

```plaintext
工具结果: 2026/12/15 02:24:04
delta: 已经
delta: 获取
delta: 时间。
final: 已经获取时间。
```

这就是流式回答的最小实现。

未来将 Callback 替换为 Event Bus，就可以让多个不同模块同时监听模型输出。

例如 Webserver 负责推送 SSE，Logger 负责记录日志，Metrics 插件负责统计数据。

## 7. V5：从 Agent Loop 演化成 Mini Harness

对应目录：`v5/`

现在我们已经掌握了模型调用、Tool Calling、Session 和 Streaming。

如果将所有逻辑放在一个文件里，Agent 仍然可以运行。

但是随着能力越来越多，会出现一个问题：**每增加一种模型、工具或会话机制，都可能需要修改 Agent 的核心代码。**

因此，我们开始引入软件架构设计。

### 7.1 从单体 Agent 到模块化 Agent

<figure class="hx"><figcaption>V5 依赖注入</figcaption><div class="hx-map"><div><span>main.ts<small>创建所有实例</small></span></div><div><span>AgentLoop<small>构造函数接收依赖</small></span></div><div><span>LlmRuntime<small>Adapter</small></span><span>ToolRuntime<small>注册表</small></span><span>Session<small>事件</small></span></div></div><section data-scenarios="[[&quot;Mock&quot;, [&quot;main｜new MockAdapter&quot;, &quot;LlmRuntime｜接收 adapter&quot;, &quot;AgentLoop｜不关心实现&quot;, &quot;运行｜完全离线&quot;]], [&quot;更换模型&quot;, [&quot;main｜new OpenAICompatibleAdapter（后续）&quot;, &quot;LlmRuntime｜同一个接口&quot;, &quot;AgentLoop｜代码不变&quot;, &quot;运行｜连接真实 provider&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">Mock</button><button type="button">更换模型</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

V5 还没有实现真正的 Cordis 插件框架，但已经具备了 Harness 的基本模块划分。

### 7.2 第一个模块：types.ts

定义 Agent 系统内部统一的数据格式。

```typescript
export type ToolCall = {
  id: string
  name: string
  arguments: string
}

export type Message =
  | {
      role: 'system' | 'user'
      content: string
    }
  | {
      role: 'assistant'
      content: string
      toolCalls?: ToolCall[]
    }
  | {
      role: 'tool'
      toolCallId: string
      content: string
    }

export type Chunk =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; call: ToolCall }

export type ToolSchema = {
  name: string
  description: string
  parameters: object
}

export type GenerateOptions = {
  messages: Message[]
  tools: ToolSchema[]
}

export interface LlmAdapter {
  stream(
    options: GenerateOptions
  ): AsyncIterable<Chunk>
}
```

其中最重要的是 `LlmAdapter`。

它定义了一个契约：任何模型适配器，只要实现 `stream()` 方法，并返回符合约定的数据流，就可以接入我们的 Agent。

至于是 DeepSeek、Qwen、OpenAI 还是其他模型，对于 Agent Loop 来说不重要。

### 7.3 第二个模块：llm.ts

实现模型运行时。

```typescript
import type {
  Chunk,
  GenerateOptions,
  LlmAdapter
} from './types.ts'

export class LlmRuntime {

  private adapter: LlmAdapter

  constructor(adapter: LlmAdapter) {
    this.adapter = adapter
  }

  stream(
    options: GenerateOptions
  ): AsyncIterable<Chunk> {
    return this.adapter.stream(options)
  }
}
```

模型运行时通过一个 Adapter 完成真正的模型调用。

<figure class="hx"><figcaption>模型依赖</figcaption><div class="hx-map"><div><span>AgentLoop</span></div><div><span>LlmRuntime<small>stream(options)</small></span></div><div><span>MockAdapter</span><span>其他模型适配器</span></div></div></figure>

这就是 Adapter Pattern（适配器模式）。

我们不再让 AgentLoop 直接依赖某一个模型，而是依赖统一接口。

TypeScript 中的：

```typescript
class MockAdapter implements LlmAdapter
```

表示 MockAdapter 承诺实现 LlmAdapter 所要求的属性和方法。

`implements` 是编译阶段的类型约束，不会在 JavaScript 运行时自动生成实现。

#### 对照参考实现

参考实现的设计进一步增加了一个适配器注册表：

```typescript
private adapters = new Map<string, LlmAdapter>()
```

这样不仅能够使用一个模型，还能同时注册多个模型适配器，并根据 `provider` 选择其中一个。

源码：`packages/llm/src/index.ts`。

### 7.4 第三个模块：tools.ts

现在我们将工具的注册、查找、参数解析、执行全部封装成独立的 ToolRuntime。

```typescript
export type ToolDefinition = ToolSchema & {
  execute(
    args: unknown
  ): string | Promise<string>
}

export class ToolRuntime {

  private registry =
    new Map<string, ToolDefinition>()

  register(tool: ToolDefinition) {
    if (this.registry.has(tool.name)) {
      throw new Error(`重复工具: ${tool.name}`)
    }

    this.registry.set(tool.name, tool)

    return () => {
      this.registry.delete(tool.name)
    }
  }

  list(): ToolSchema[] {
    return [...this.registry.values()]
      .map(({ name, description, parameters }) => ({
        name,
        description,
        parameters
      }))
  }

  async execute(call: ToolCall): Promise<string> {
    try {
      const tool = this.registry.get(call.name)

      if (!tool) {
        throw new Error(`未知工具: ${call.name}`)
      }

      const args: unknown =
        JSON.parse(call.arguments)

      return await tool.execute(args)

    } catch (error) {
      return `工具错误: ${String(error)}`
    }
  }
}
```

这里有三个很有价值的设计。

`register()` 负责注册工具；`list()` 负责返回给模型看的工具说明；`execute()` 负责实际执行工具。

其中 `list()` 不会将工具执行函数发送给模型。

#### TypeScript 知识：Closure（闭包）

特别注意：

```typescript
register(tool: ToolDefinition) {
  this.registry.set(tool.name, tool)

  return () => {
    this.registry.delete(tool.name)
  }
}
```

为什么注册工具时，要返回一个函数？

因为这个函数可以负责撤销本次注册。

```typescript
const unregister = tools.register({
  name: 'get_time',
  description: '获取时间',
  parameters: {
    type: 'object',
    properties: {}
  },
  execute: () => new Date().toLocaleString()
})
```

然后：

```typescript
unregister()
```

工具就会被注销。

<figure class="hx"><figcaption>注册和注销</figcaption><section data-scenarios="[[&quot;注册&quot;,[&quot;初始｜list_dir&quot;,&quot;register｜get_time&quot;,&quot;list｜list_dir、get_time&quot;]],[&quot;注销&quot;,[&quot;初始｜list_dir、get_time&quot;,&quot;调用闭包｜移除 get_time&quot;,&quot;list｜list_dir&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">注册</button><button type="button">注销</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

为什么 `unregister()` 能够记住之前注册的工具？

因为 JavaScript 函数可以引用其定义时所在的词法作用域中的变量，这就是闭包。

而 Cordis 的 `ctx.effect()` 正是利用这一类清理函数，实现插件卸载时的自动资源回收。

参考实现中的真实代码：

```typescript
ctx.effect(() => ctx.tools.register({
  name: 'get_time',
  // ...
}))
```

现在你已经可以初步理解这句代码为什么要这样写了。

### 7.5 第四个模块：session.ts

我们将 V3 的 Session 扩展为完整的事件日志。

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

`Session` 将这些事件转换为符合 LLM 接口要求的 `Message`。

```typescript
export class Session {
  readonly log:
    (SessionEvent & { ts: number })[] = []

  append(event: SessionEvent) {
    this.log.push({
      ...event,
      ts: Date.now()
    })
  }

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
}
```

这部分与参考实现的 Session 实现已经非常接近，主要区别是我们没有引入 Cordis Context、SessionStore 和事件广播。

## 8. 最核心的模块：agent.ts

前面的四个模块全部准备好了。

现在重新编写 AgentLoop。

下面是 V5 中完整的 AgentLoop 核心源码。

```typescript

import type {
  Message,
  ToolCall
} from './types.ts'

import type { Session } from './session.ts'
import type { LlmRuntime } from './llm.ts'
import type { ToolRuntime } from './tools.ts'

type Dependencies = {
  llm: LlmRuntime
  tools: ToolRuntime
  systemPrompt: () => string
}

export class AgentLoop {

  private deps: Dependencies
  private maxSteps: number

  constructor(
    deps: Dependencies,
    maxSteps = 8
  ) {
    this.deps = deps
    this.maxSteps = maxSteps
  }

  async run(
    session: Session,
    input: string,
    onDelta: (text: string) => void = () => {}
  ): Promise<string> {

    const { llm, tools, systemPrompt } =
      this.deps

    session.append({
      type: 'user',
      text: input
    })

    for (
      let step = 1;
      step <= this.maxSteps;
      step++
    ) {

      // 1. 构建模型上下文
      const messages: Message[] = [
        {
          role: 'system',
          content: systemPrompt()
        },
        ...session.deriveMessages()
      ]

      const calls: ToolCall[] = []
      let text = ''

      // 2. 调用模型，消费流式输出
      for await (
        const chunk of llm.stream({
          messages,
          tools: tools.list()
        })
      ) {
        if (chunk.type === 'text') {
          text += chunk.text
          onDelta(chunk.text)
        } else {
          calls.push(chunk.call)
        }
      }

      // 3. 记录模型输出
      session.append({
        type: 'assistant',
        text,
        toolCalls:
          calls.length ? calls : undefined
      })

      // 4. 判断是否完成任务
      if (!calls.length) {
        return text
      }

      // 5. 执行工具
      for (const call of calls) {
        const content = await tools.execute(call)

        // 6. 记录工具执行结果
        session.append({
          type: 'tool-result',
          toolCallId: call.id,
          name: call.name,
          content
        })
      }

      // 7. 自动进入下一轮
    }

    return '达到最大执行步数'
  }
}

```

如果你能完全理解这段代码，那么参考实现的 Agent 业务层基本就已经入门了。

这一段代码值得你多读几遍，甚至关掉参考代码，自己重新写一遍。

### 8.1 为什么构造函数接收 Dependencies？

```typescript
constructor(
  deps: Dependencies,
  maxSteps = 8
)
```

我们没有在 AgentLoop 内部创建任何 LlmRuntime、ToolRuntime 或 SystemPrompt。

相反，我们由外部传入这些对象。

这就是最基础的 Dependency Injection（依赖注入）。

**没有依赖注入**

```typescript
class AgentLoop {
  llm = new DeepSeekAdapter()
  tools = new ToolRuntime()
}
```

AgentLoop 自己决定具体实现，替换模型需要调整核心代码。

**使用依赖注入**

```typescript
const agent = new AgentLoop({
  llm,
  tools,
  systemPrompt
})
```

AgentLoop 不负责选择模型实现，具体组合由 main.ts 决定。

这里还没有自动的依赖注入容器。

我们只是手动进行构造函数注入。

但它已经具备了依赖注入最核心的思想：**使用者不负责创建自己所依赖的具体实现。**

### 8.2 对照参考实现的依赖注入

我们的版本：

```typescript
class AgentLoop {
  constructor(deps: Dependencies) {
    this.deps = deps
  }

  async run(...) {
    const { llm, tools, systemPrompt } =
      this.deps
  }
}
```

参考实现的版本：

```typescript
export class AgentLoop extends Service {

  static inject = [
    'llm',
    'tools',
    'sessions',
    'systemPrompt'
  ]

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'agentLoop')

    this.config = {
      maxSteps: 8,
      ...config
    }
  }

  async run(...) {
    const { llm, tools, systemPrompt } =
      this.ctx
  }
}
```

可以看到，真正的差别不是 Agent 的业务逻辑，而是依赖的管理方式。

| V5 Mini Harness   | 参考实现                 |
| ----------------- | ----------------------- |
| `this.deps`       | `this.ctx`              |
| 构造函数手动传递依赖        | Cordis 自动管理服务依赖         |
| `new AgentLoop()` | `ctx.plugin(AgentLoop)` |
| Callback          | Event Bus               |
| 手动注销工具            | `ctx.effect()` 自动管理资源   |
| 手动组装模块            | Agent Spine 插件套件        |

以后学习 Cordis 时，你应该带着这个问题去读源码：**Cordis 到底是怎样将手动依赖管理变成自动依赖管理的？**

## 9. 最后一步：组装自己的 Harness

对应文件：`v5/main.ts`

```typescript

import {
  LlmRuntime,
  MockAdapter
} from './llm.ts'

import {
  ToolRuntime,
  installTime
} from './tools.ts'

import { AgentLoop } from './agent.ts'
import { Session } from './session.ts'

// 1. 创建模型服务
const llm = new LlmRuntime(
  new MockAdapter()
)

// 2. 创建工具服务
const tools = new ToolRuntime()

installTime(tools)

// 3. 创建 AgentLoop
const agent = new AgentLoop({
  llm,
  tools,
  systemPrompt: () =>
    '你是一个助手，需要时使用工具。'
})

// 4. 创建 Session
const session = new Session()

// 5. 执行 Agent
let visible = ''

const answer = await agent.run(
  session,
  '现在几点？',
  delta => { visible += delta }
)

console.log('流式累计:', visible)
console.log('最终回答:', answer)
console.log('会话日志:', session.log)

// 6. 复用 Session，进行第二次用户请求
console.log(
  await agent.run(
    session,
    '我第一句话是什么？'
  )
)

```

运行：

```bash
npm run v5
```

输出示例：

```plaintext
流式累计: 工具返回：2026/12/15 02:24:04
最终回答: 工具返回：2026/12/15 02:24:04

会话日志: [...]

你的第一句话是：现在几点？
```

这已经是一个具有独立模型服务、工具服务、会话管理和 Streaming 能力的最小 Harness 雏形。

### 9.1 对照参考实现的 main.ts

我们手写的入口：

```typescript
const llm = new LlmRuntime(new MockAdapter())

const tools = new ToolRuntime()
installTime(tools)

const agent = new AgentLoop({
  llm,
  tools,
  systemPrompt
})
```

参考实现的入口：

```typescript
const app = new Context()

app.plugin(spine, {
  workspace: env.WORKSPACE ?? process.cwd()
})

app.plugin(mock)

app.plugin(webserver, {
  port: 3000,
  staticDir
})
```

第二段是参考实现原入口的简化摘录，省略了 API Key 判断和部分配置。

虽然两者的代码风格不同，但它们都在做同一件事情：组装系统。

这就是第一课讲过的 Composition Root。

## 10. 五次架构演进总结

| 版本 | 新增能力 | 状态放在哪里 |
| --- | --- | --- |
| V1 | 一次模型调用 | 函数局部变量 |
| V2 | 工具反馈循环 | messages 数组 |
| V3 | 多轮会话 | Session 日志 |
| V4 | 流式消费 | 当前轮的文本和调用缓冲区 |
| V5 | 可替换的服务 | 由入口创建并注入的对象 |

这五个版本教给我们的不是五种不同的 Agent，而是如何逐渐分离系统中的不同职责。

| 版本      | 核心问题        | 引入的机制               |
| ------- | ----------- | ------------------- |
| V1      | 如何调用模型？     | Promise             |
| V2      | 如何让模型采取行动？  | Tool Calling + Loop |
| V3      | 如何保留历史信息？   | Session Event Log   |
| V4      | 如何持续输出？     | AsyncIterable       |
| V5      | 如何让系统易于扩展？  | 模块化 + DI            |
| 参考实现 | 如何动态管理所有模块？ | Cordis              |

## 11. 自动化测试：如何验证 Agent 正常运行？

学习 Harness 不能只看 Agent 有没有输出一句正确的话，还需要验证整个执行过程是否符合预期。

例如，问一次「现在几点」，我们希望模型调用两次、时间工具执行一次。

如果模型一直重复调用工具，就必须由 AgentLoop 终止循环。

下载源码中的 `v5/test.ts` 已经包含自动化测试。

```bash
npm test
```

14 项测试覆盖工具注册与注销、事件顺序、调用 ID、流式累计、错误反馈和步数上限。

### 11.1 如何测试模型调用次数？

我们在真正的 Adapter 外面再包一层：

```typescript
let modelCalls = 0

const mock = new MockAdapter()

const counted: LlmAdapter = {

  stream(options) {
    modelCalls++

    return mock.stream(options)
  }
}
```

然后将这个 Adapter 注入 LlmRuntime。

```typescript
const llm = new LlmRuntime(counted)
```

执行 Agent 之后验证：

```typescript
equal(modelCalls, 2, '两轮模型调用')
```

不需要修改 AgentLoop，也不需要修改原始 MockAdapter。

这就是依赖注入对自动化测试的价值。

### 11.2 为什么时间工具也需要依赖注入？

如果直接获取当前时间，每次测试获得的结果都是不同的。

因此 V5 的时间工具支持注入时间函数。

```typescript
installTime(
  tools,
  () => '12:00:00'
)
```

测试就可以验证确定的结果：

```typescript
equal(
  result,
  '工具返回：12:00:00',
  '工具结果进入最终回答'
)
```

真实程序使用系统时间，测试程序使用固定时间。

这种方式让我们能够编写可重复、可验证的测试，而不是依赖模型和外部环境的随机性。

## 本课小结

V1 到 V5 逐步分开了模型调用、工具执行、会话状态与流式输出。最后由入口注入服务，循环只需要知道接口。下一步可以单独更换模型适配器。
