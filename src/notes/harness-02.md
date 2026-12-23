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
| V2 | 工具调用与模型反馈循环 | 持久会话与流式处理 |
| V3 | 多轮会话事件与消息投影 | 工具与流式处理 |
| V4 | 消费流式 chunk、工具反馈模拟 | 完整消息历史 |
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

## V1：从最小模型调用开始

Python 程序员学习 TypeScript Agent，首先要理解异步函数的返回值。执行一次网络请求时，不能立即拿到答案；Promise 代表未来才能获得的值。一个 async 函数无论内部 return 的是普通值还是异步数据，外部都得到 Promise。

Promise 有 pending、fulfilled、rejected 三种状态。调用 async 函数会立即得到 Promise，await 暂停当前异步函数，等待 Promise 完成，不会让整个 JavaScript 线程睡眠。Promise 的异常在 await 位置抛出，可以通过 try/catch 捕获。

<figure class="hx"><figcaption>Promise 与 await 的执行顺序</figcaption><div class="hx-map"><div><span>调用 async<small>立即返回 Promise</small></span></div><div><span>pending<small>计时器或网络等待</small></span></div><div><span>fulfilled / rejected<small>await 恢复</small></span></div></div><section data-scenarios="[[&quot;成功&quot;, [&quot;A｜调用前&quot;, &quot;pending｜mockLLM 开始等待&quot;, &quot;B｜已拿到 Promise&quot;, &quot;fulfilled｜结果准备好&quot;, &quot;C｜await 获得字符串&quot;]], [&quot;失败&quot;, [&quot;A｜调用异步函数&quot;, &quot;pending｜等待&quot;, &quot;rejected｜抛出 Error&quot;, &quot;catch｜await 处捕获异常&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">成功</button><button type="button">失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

运行 `node v1.ts`，预期按 A、B、C 顺序打印。B 是已经取得 Promise，而不是已经取得模型结果。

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

## V2：加入 Tool Calling，让结果重新进入模型

如果模型只是直接返回一句话，程序只需调用一次。但是回答需要查询时间时，模型会返回两种不同的内容：文本或工具调用。工具调用不是函数对象，而是名称、调用 ID 和参数字符串。

```ts
type ToolCall = { id: string; name: string; arguments: string }
type Response =
  | { type: 'text'; text: string }
  | { type: 'tool-call'; call: ToolCall }
```

这就是 TypeScript 判别联合类型。if 检查 response.type 时，编译器可以精确判断 response.text 或 response.call 哪个字段合法。使用 Map 保存工具函数，相当于 Python 的字典，找不到时返回 undefined。

执行工具之前先解析模型输出的参数字符串，处理 JSON.parse 失败与工具不存在等情况。参数来自模型，不能假设它已经是 TypeScript 类型中声明的对象。第二课暂时没有通用 Schema 验证；第四课补上。

<figure class="hx"><figcaption>V2 的 Tool Calling 循环</figcaption><div class="hx-map"><div><span>messages<small>user</small></span></div><div><span>Mock LLM<small>返回 Response</small></span></div><div><span>text<small>停止</small></span><span>tool-call<small>执行</small></span></div><div><span>messages<small>assistant + tool</small></span></div></div><section data-scenarios="[[&quot;请求时间&quot;, [&quot;step 1｜user: 现在几点？&quot;, &quot;Response｜tool-call get_time&quot;, &quot;messages｜append assistant call_1&quot;, &quot;Tool｜Map.get、JSON.parse、执行&quot;, &quot;messages｜append tool call_1&quot;, &quot;step 2｜Mock 看到结果&quot;, &quot;Response｜text，循环停止&quot;]], [&quot;未知工具&quot;, [&quot;Response｜tool-call missing&quot;, &quot;Map｜未找到名称&quot;, &quot;catch｜工具错误&quot;, &quot;messages｜带相同 call ID 的错误回填&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">请求时间</button><button type="button">未知工具</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

下面的程序已经接近最小 Agent。每次循环重新调用模型，先记录 assistant 调用，再执行工具，最后追加匹配 call.id 的 tool 消息。无需网络，Mock 模拟一轮到两轮的决策。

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

`node v2.ts` 会出现“模型调用: 1”、“执行工具: get_time”、“模型调用: 2”，然后打印回答。这是两次模型调用，而不是两次独立的用户输入。for 循环的最大步数限制模型无限请求工具。

## V3：让 Agent 拥有会话

如果每次用户输入都重新创建 messages 数组，模型就看不到之前的对话。最简单的做法是复用数组。但这次用事件日志思路：Session 存放每次发生的事件，deriveMessages() 将事件转换成模型理解的消息。

<figure class="hx"><figcaption>V3：Session 事件日志与消息投影</figcaption><div class="hx-map"><div><span>append<small>增加事件</small></span></div><div><span>log<small>事实历史</small></span></div><div><span>deriveMessages<small>映射成 messages</small></span></div></div><section data-scenarios="[[&quot;同一会话&quot;, [&quot;event 1｜user：我叫小明&quot;, &quot;event 2｜assistant：收到&quot;, &quot;event 3｜user：我第一句话是什么？&quot;, &quot;derive｜三个历史事件变成模型消息&quot;, &quot;Mock｜你的第一句话是：我叫小明&quot;]], [&quot;另一会话&quot;, [&quot;Session A｜保存我叫小明&quot;, &quot;Session B｜新创建空日志&quot;, &quot;event｜B 中问第一句话&quot;, &quot;Mock｜B 的历史没有 A 的名字&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">同一会话</button><button type="button">另一会话</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

```ts
type SessionEvent = { type: 'user' | 'assistant'; text: string }
readonly log: (SessionEvent & { ts: number })[] = []
```

交叉类型 A & B 表示同时具备 A 与 B 的字段。readonly 禁止把 log 重新指向另一个数组，但不使数组内容不可修改，仍能 push。spread `{ ...event, ts: Date.now() }` 将事件字段复制到新对象，再添加时间戳。map 建立每条事件与模型消息之间的映射；find 返回第一条满足条件的元素或 undefined。

`node v3.ts`：输入“我叫小明”之后，再问“我第一句话是什么？”。把两次 runAgent 使用的 session 改为不同对象比较结果。会话存储事实历史，给模型的 messages 是投影；后续上下文压缩可以产生较短的请求副本，不意味着必须删除真实事件。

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

## V4：从一次返回变成 Streaming

真实模型通常不需要等整段文字生成才返回。为避免 UI 等数秒才显示完整答案，程序应能按增量消费输出。普通 generator 使用 function* 和 yield；async generator 使用 async function* 和 yield，可在两次产出之间 await。

```ts
async function* demo() {
  yield '你'
  await new Promise<void>(resolve => setTimeout(resolve, 100))
  yield '好'
}
for await (const token of demo()) console.log(token)
```

每次调用 next() 都会得到一个 Promise，结果包含 value 与 done。for await...of 自动做这个循环。函数返回 AsyncIterable，而非 Promise&lt;string[]&gt;；后者只能在整个数组准备就绪后返回。

<figure class="hx"><figcaption>async generator 逐步消费</figcaption><div class="hx-map"><div><span>async function*<small>生产者</small></span></div><div><span>next()<small>Promise&lt;IteratorResult&gt;</small></span></div><div><span>for await<small>消费者</small></span></div><div><span>onDelta<small>界面</small></span></div></div><section data-scenarios="[[&quot;文本流&quot;, [&quot;next 1｜value=已经, done=false&quot;, &quot;next 2｜value=获取, done=false&quot;, &quot;next 3｜value=时间。, done=false&quot;, &quot;next 4｜done=true&quot;, &quot;final｜已经获取时间。&quot;]], [&quot;工具流&quot;, [&quot;next｜tool-call get_time&quot;, &quot;done｜本步流结束&quot;, &quot;execute｜得到工具结果&quot;, &quot;下一次 stream｜开始文本流&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">文本流</button><button type="button">工具流</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

V4 不试图同时实现全部历史，仅用 hasToolResult 模拟工具执行是否完成。AgentLoop 一边聚合 text，一边将每个 delta 通过 onDelta 回调通知宿主；把工具调用保存到 calls，等流消费完成再执行。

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

## V5：拆开模块，演化为一个 Mini Harness

把前四个实验组合起来之后，结构如下：

```text
v5/main.ts           组合根，创建依赖与会话
    ├── agent.ts     AgentLoop（调度）
    │   ├── llm.ts   LlmRuntime -> LlmAdapter / MockAdapter
    │   ├── tools.ts ToolRuntime，注册表
    │   └── session.ts Session，事件和消息投影
    ├── types.ts     共享数据契约
    └── test.ts      离线测试
```

<figure class="hx"><figcaption>V5 依赖注入</figcaption><div class="hx-map"><div><span>main.ts<small>创建所有实例</small></span></div><div><span>AgentLoop<small>构造函数接收依赖</small></span></div><div><span>LlmRuntime<small>Adapter</small></span><span>ToolRuntime<small>注册表</small></span><span>Session<small>事件</small></span></div></div><section data-scenarios="[[&quot;Mock&quot;, [&quot;main｜new MockAdapter&quot;, &quot;LlmRuntime｜接收 adapter&quot;, &quot;AgentLoop｜不关心实现&quot;, &quot;运行｜完全离线&quot;]], [&quot;更换模型&quot;, [&quot;main｜new OpenAICompatibleAdapter（后续）&quot;, &quot;LlmRuntime｜同一个接口&quot;, &quot;AgentLoop｜代码不变&quot;, &quot;运行｜连接真实 provider&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">Mock</button><button type="button">更换模型</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

main.ts 先创建 LlmRuntime、ToolRuntime，注册 get_time，再把依赖作为对象传给 AgentLoop，这就是手动 DI。模型更换时只需要让适配器实现同一 LlmAdapter 接口；新工具通过 register 增加。AgentLoop 不必知道工具如何实现时间查询。接口返回 AsyncIterable，适配器可以来自 Mock，也可以在下一课换成基于 fetch 的真实模型。

LlmRuntime.stream() 不自己生成文字，它调用 adapter.stream()。ToolRuntime 的 register 返回一个函数，此函数闭包捕获本次工具名称，调用时注销工具。list() 使用对象解构只返回模型需要的 name、description、parameters，不把 execute 函数发送给模型。

Session.deriveMessages() 将 user、assistant、tool-result 三类事件投影成三类消息。AgentLoop.run 参数含 session 和 onDelta，不将会话绑死到全局变量。每次模型请求前重新建立 system prompt 和消息历史，并重新从工具注册表获取可用工具。工具执行结果始终匹配原 ID。

## 自动化测试：测试调度而不是大模型

[MoliDSH · 第二课完整工程](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-02)

```sh
git clone https://github.com/moliq1/MoliDSH.git
cd MoliDSH/lessons/lesson-02
node v1.ts
node v2.ts
node v3.ts
node v4.ts
node v5/main.ts
node v5/test.ts
```

测试稳定是因为可以注入确定性的 MockAdapter、固定的 now()。这类似 Python pytest 的 fixture：把不可控的外部时间和网络转换成可预期的输入。检查调用次数、履历角色顺序、工具 ID、一份会话中的追问、工具能否注销、未知调用和循环上限，不只是最终文本。

### 动手实践

- 增加 add 工具，模拟参数 a=12、b=30；补测试比较结果 42。
- 模拟模型连续请求两个工具，不要让第一条工具执行以后直接结束；断言结果仍关联各自 ID。
- 编写一个异步生成器，每 100 ms 返回一个字符，使用 for await 消费它。
- 在两个独立 Session 分别保存不同的名字，验证它们互不影响。
- 增加一个返回错误的工具，再观察模型拿到的消息。如果 Mock 一直要求工具，验证 maxSteps 能结束循环。
- 实现一个 EchoAdapter，不修改 AgentLoop，替换 main.ts 中的 adapter，验证接口隔离。

## 对照框架的真实模块划分

参考工程的 packages/agent-loop/src/index.ts 中，AgentLoop 继承 Service 并使用 static inject 声明四个依赖，运行时通过 ctx 获取服务。第二课的 v5/agent.ts 采用构造函数手动传入 llm、tools、systemPrompt，并由 run 接收 session。参考实现通过 ctx.emit('agent/text-delta', ...) 广播文本增量，而我们的 onDelta 是直接注入的回调。packages/llm/src/index.ts 的 LlmRuntime 按 provider 注册和选择 adapter，外层还有 llm/stream waterfall；第二课只注入单个 adapter。工具与 Session 路径和职责对应，但本课不声称实现 Cordis 的插件生命周期。一个小而完整的 AgentLoop 才是后续课程扩展的起点。[参考资料](https://github.com/moliq1/MoliDSH/blob/main/docs/references.md)。

## 配套工程与源码

[下载第 2 课完整 TypeScript 工程（ZIP）](/examples/harness-02.zip)

解压后进入 `harness-02` 目录。下列文件可以直接展开阅读，以下包含完整 TypeScript 源文件及自动化测试；package.json 与配置见仓库。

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



<details><summary>v5/main.ts · 16 行</summary>

```ts
import { LlmRuntime, MockAdapter } from './llm.ts'
import { ToolRuntime, installTime } from './tools.ts'
import { AgentLoop } from './agent.ts'
import { Session } from './session.ts'

const llm = new LlmRuntime(new MockAdapter())
const tools = new ToolRuntime()
installTime(tools)
const agent = new AgentLoop({ llm, tools, systemPrompt: () => '你是一个助手，需要时使用工具。' })
const session = new Session()
let visible = ''
const answer = await agent.run(session, '现在几点？', delta => { visible += delta })
console.log('流式累计:', visible)
console.log('最终回答:', answer)
console.log('会话日志:', session.log)
console.log(await agent.run(session, '我第一句话是什么？'))
```

</details>

<details><summary>v5/test.ts · 54 行</summary>

```ts
import { AgentLoop } from './agent.ts'
import { LlmRuntime, MockAdapter } from './llm.ts'
import { Session } from './session.ts'
import { ToolRuntime, installTime } from './tools.ts'
import type { Chunk, GenerateOptions, LlmAdapter } from './types.ts'

function equal(actual: unknown, expected: unknown, label: string) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
  console.log('PASS', label)
}
let modelCalls = 0, toolCalls = 0
const mock = new MockAdapter()
const counted: LlmAdapter = {
  stream(options) { modelCalls++; return mock.stream(options) },
}
const tools = new ToolRuntime()
const uninstall = installTime(tools, () => { toolCalls++; return '12:00:00' })
const llm = new LlmRuntime(counted)
const deps = { llm, tools, systemPrompt: () => 'test' }
const agent = new AgentLoop(deps)
const session = new Session()
let delta = ''
const result = await agent.run(session, '现在几点？', s => { delta += s })
equal(result, '工具返回：12:00:00', '工具结果进入最终回答')
equal(modelCalls, 2, '两轮模型调用')
equal(toolCalls, 1, '工具只执行一次')
equal(delta, result, '流式累计等于最终回答')
equal(session.log.map(e => e.type), ['user','assistant','tool-result','assistant'], '事件顺序')
const call = session.deriveMessages()[1]
const toolResult = session.deriveMessages()[2]
if (call.role !== 'assistant' || toolResult.role !== 'tool') throw new Error('消息类型不符')
equal(call.toolCalls?.[0].id, toolResult.toolCallId, '工具调用与结果 ID 对应')
equal(await agent.run(session, '我第一句话是什么？'), '你的第一句话是：现在几点？', '同一 Session 保留历史')
equal(await agent.run(new Session(), '你好'), '你好！', '无工具直接回答')
uninstall()
equal(tools.list().length, 0, '工具注销')
equal(await agent.run(new Session(), '现在几点？'), '你好！', '模型不调用已注销工具')
const bad = await tools.execute({ id: 'bad', name: 'missing', arguments: '{}' })
equal(bad.includes('未知工具'), true, '未知工具返回错误')
installTime(tools, () => '12:00:00')
const malformed = await tools.execute({ id: 'bad-json', name: 'get_time', arguments: '{' })
equal(malformed.startsWith('工具错误:'), true, '非法 JSON 返回错误')
let repeats = 0
const forever: LlmAdapter = {
  async *stream(_options: GenerateOptions): AsyncIterable<Chunk> {
    yield { type: 'tool-call', call: { id: `loop_${++repeats}`, name: 'get_time', arguments: '{}' } }
  },
}
const limited = new AgentLoop({ ...deps, llm: new LlmRuntime(forever) }, 2)
equal(await limited.run(new Session(), 'loop'), '达到最大执行步数', '最大步数保护')
equal(repeats, 2, '达到上限后不再调用模型')
console.log('全部通过')
```

</details>

<details><summary>v5/types.ts · 15 行</summary>

```ts
export type ToolCall = { id: string; name: string; arguments: string }
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; content: string }
export type SessionEvent =
  | { type: 'user'; text: string }
  | { type: 'assistant'; text: string; toolCalls?: ToolCall[] }
  | { type: 'tool-result'; toolCallId: string; name: string; content: string }
export type Chunk = { type: 'text'; text: string } | { type: 'tool-call'; call: ToolCall }
export type ToolSchema = { name: string; description: string; parameters: object }
export type GenerateOptions = { messages: Message[]; tools: ToolSchema[] }
export interface LlmAdapter {
  stream(options: GenerateOptions): AsyncIterable<Chunk>
}
```

</details>

### 运行说明与实现边界

Node.js >=22.18，零第三方依赖。无需 API Key。

运行 `node v1.ts`、`node v2.ts`、`node v3.ts`、`node v4.ts`、`node v5/main.ts`；测试 `node v5/test.ts`。
Node 22.16 可用 `node --experimental-strip-types <文件>`。

V3、V4 为独立的聚焦实验（V3 专注会话历史，V4 用布尔变量表示结果已就绪）；V5 合并完整的会话、工具与流式循环。Mock 不是实际 LLM。V5 用手动构造函数注入，不实现 Cordis 的自动生命周期、事件总线、SSE、权限校验等。


本次整理后在 Node.js 24.24.0 重新运行示例及 14 项离线检查，全部通过。没有重新运行 TypeScript 编译器或实际联网模型/MCP 服务。
