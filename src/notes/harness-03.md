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
      -> 内部 StreamChunk（文本、完整工具调用；流结束由迭代器表示）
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

## 从 Promise 一步一步走向异步迭代

这一课最重要的目标不是记住 SSE 的格式，而是理解为什么 AgentLoop 的模型接口设计成 AsyncIterable。

| 类型 | 何时获得结果 | 典型用途 |
|---|---|---|
| Promise&lt;T&gt; | 最终完成时 | 单次 HTTP 响应、工具结果 |
| Iterable&lt;T&gt; | 同步逐项 | 普通数组、生成器 |
| AsyncIterable&lt;T&gt; | 每次异步 next() 完成 | 网络流、模型增量 |
| ReadableStream | 底层分块读取 | fetch 响应体、字节流 |

JavaScript 的异步不是让同步函数自动变快。await 表示等待一个 Promise；如果调用 fetch 获得了 Response，此时通常响应头已到达，但 response.body 中的数据可能还没有全部到达。若使用 response.json()，会等待消费完整响应体；流式场景使用 reader.read()。

```ts
const response = await fetch(url)
const reader = response.body!.getReader()
try {
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    console.log(value) // Uint8Array
  }
} finally {
  reader.releaseLock()
}
```

这里的 ! 是非空断言，只影响类型检查，不会在运行时检查 body 真存在；完整适配器使用显式 if 检查。reader.read() 返回 Promise，其结果用解构赋值取出 value 和 done。实际解析器还会在提前结束时 cancel reader。

<figure class="hx"><figcaption>fetch 返回后如何读取网络数据</figcaption><div class="hx-map"><div><span>fetch<small>Promise&lt;Response&gt;</small></span></div><div><span>headers<small>await 得到 Response</small></span></div><div><span>body<small>ReadableStream&lt;Uint8Array&gt;</small></span></div><div><span>reader.read<small>循环</small></span></div></div><section data-scenarios="[[&quot;流式读取&quot;, [&quot;fetch｜发送请求&quot;, &quot;response｜响应头已到&quot;, &quot;read 1｜字节块&quot;, &quot;read 2｜更多字节&quot;, &quot;done｜EOF，释放锁&quot;]], [&quot;一次性读取&quot;, [&quot;fetch｜发送请求&quot;, &quot;response｜响应头已到&quot;, &quot;response.json｜等待消费完整 body&quot;, &quot;结果｜一次获得完整 JSON&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">流式读取</button><button type="button">一次性读取</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### AsyncIterator 与 AsyncGenerator

AsyncIterator 负责 next()；AsyncIterable 负责提供 Symbol.asyncIterator；async generator 实现了这些协议。for await...of 自动请求 next()，直到 done 为 true。

```ts
async function* words() {
  yield "我"
  yield "正在"
  yield "学习"
}
const it = words()
console.log(await it.next()) // { value: '我', done: false }
console.log(await it.next()) // { value: '正在', done: false }
console.log(await it.next()) // { value: '学习', done: false }
console.log(await it.next()) // { value: undefined, done: true }
```

<figure class="hx"><figcaption>Iterator 协议</figcaption><div class="hx-map"><div><span>AsyncGenerator<small>yield / return</small></span></div><div><span>next<small>Promise</small></span></div><div><span>IteratorResult<small>value, done</small></span></div></div><section data-scenarios="[[&quot;逐项消费&quot;, [&quot;next()｜{value: 我,done:false}&quot;, &quot;next()｜{value: 正在,done:false}&quot;, &quot;next()｜{value: 学习,done:false}&quot;, &quot;next()｜{done:true}&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">逐项消费</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

yield 产生一个值并暂停生成器；return 结束它；yield* 将另一个 iterable 的值逐项委托给外层消费者。第三课 sse.ts 使用 yield* feed() 产生完整 SSE 事件，adapter.ts 使用 yield* decodeChat() 将流式解析后的增量转发到 AgentLoop。这样每层只处理自己关心的数据结构。

## 亲手设计 SSE Parser

SSE（Server-Sent Events）是服务器向客户端持续发送事件的文本协议。HTTP chunk 是网络层任意分片，不是 SSE 消息。SSE 使用空行作为事件边界，data: 表示负载，冒号开头是注释行，一个事件可由多个 data 行组成（用换行连接）。[DONE] 是 OpenAI 兼容接口的应用层结束标记，并不是 SSE 本身规定的关键词。

```text
: keep-alive
data: {"choices":[{"delta":{"content":"你好"}}]}

data: {"choices":[{"delta":{"content":"世界"}}]}

data: [DONE]

```

错误的做法是每次 reader.read() 都直接 JSON.parse：第一，这段字节可能只有某个汉字的一半；第二，它可能同时包含多个事件；第三，一条 data 行或事件可能尚未结束。逐步解决三个问题：

1. 用同一个 TextDecoder，decode(value, {stream:true}) 保留不完整 UTF-8 字节，EOF 刷新 decoder。
2. 用 line 保存尚未结束的一行，按 LF、CRLF 或 CR 消费；CRLF 跨 chunk 时不能当作两个换行。
3. 用 data 数组保存同一事件的多条 data，空行出现才 join、yield 并清空。跳过注释和不需要的字段。

<figure class="hx"><figcaption>SSE Parser 的三个缓冲层</figcaption><div class="hx-map"><div><span>Uint8Array<small>任意分块</small></span></div><div><span>TextDecoder<small>未完成字节</small></span></div><div><span>line<small>未完成行</small></span></div><div><span>data[]<small>未完成 SSE 事件</small></span></div><div><span>yield<small>完整负载</small></span></div></div><section data-scenarios="[[&quot;跨分片事件&quot;, [&quot;chunk 1｜data: {&quot;, &quot;line｜还没有换行&quot;, &quot;chunk 2｜\&quot;x\&quot;:1} 加换行&quot;, &quot;data[]｜保存 {\&quot;x\&quot;:1}&quot;, &quot;chunk 3｜空行&quot;, &quot;yield｜完整 payload&quot;]], [&quot;多行与注释&quot;, [&quot;line｜: keep-alive，忽略&quot;, &quot;line｜data: 第一行&quot;, &quot;line｜data: 第二行&quot;, &quot;空行｜data.join(换行)&quot;, &quot;yield｜第一行与第二行&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">跨分片事件</button><button type="button">多行与注释</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

在 sse.ts 的 acceptLine 函数中，首先判断空行和注释，再识别冒号前后的字段名与值。feed 是同步 generator，用来处理已解码的字符；readSSE 是异步 generator，因为它需要等待网络 reader。外层 finally 保证提前停止时请求取消并释放锁。EOF 前没有空行的未完成事件不派发。

## Adapter：把供应商协议隔离在边界内

核心接口定义在 types.ts。统一 StreamChunk 与 ToolCall 后，不管底层是 Mock、Ollama、DeepSeek，AgentLoop 均使用同样的 for await。一个适配器做两个方向的转换：内部 messages/tool schemas -> provider 请求（toWire），provider SSE delta -> 内部 chunk（decodeChat）。第二课的 LlmAdapter 不需要关心具体 HTTP 字段。

```text
GenerateOptions
    └── toWire + JSON.stringify
        └── POST /chat/completions
            └── Response.body
                └── readSSE
                    └── JSON.parse
                        └── decodeChat -> StreamChunk
```

toWire 要将内部 toolCallId 转为 tool_call_id，将 toolCalls 映射成 tool_calls 数组，每个元素包含 id、type:function 和 function.name/function.arguments。没有 toolCalls 的普通 assistant 或 user 直接映射 role/content。注意模型只接收工具的 Schema 与描述，不接收 execute 函数。

### Tool Call 参数分段拼接

模型生成 arguments 时实际上生成字符串片段；比如 index=0 的 add 依次产生 {"a":、12、,"b":30}。模型可能同时生成第二个工具，必须用 Map&lt;number, ToolCall&gt; 按 index 保存各自的 id、name、arguments，不能把所有片段追加进同一个变量。

| delta | index 0 缓存 | index 1 缓存 |
|---|---|---|
| 0: {"a": | {"a": | — |
| 1: { | {"a": | { |
| 0: 12, | {"a":12, | { |
| 1: } | {"a":12, | {} |
| 0: "b":30} | {"a":12,"b":30} | {} |

id 可以只在第一个 delta 出现，function.name 和 arguments 则可能继续分片。可选链 part.function?.arguments 避免 function 缺失时访问出错。Map 中如果没有对应索引，就初始化一个空调用对象。直到 [DONE] 并检查 finish_reason、id 与名称后，再按索引输出完整 tool-call。不在这层执行任何工具；参数运行时校验由执行层负责。

<figure class="hx"><figcaption>工具增量分别进入各自索引</figcaption><div class="hx-map"><div><span>delta.tool_calls<small>index + function</small></span></div><div><span>Map index=0<small>add</small></span><span>Map index=1<small>get_time</small></span></div><div><span>[DONE]<small>校验结束与 ID</small></span></div><div><span>yield<small>完整工具调用</small></span></div></div><section data-scenarios="[[&quot;交错到达&quot;, [&quot;index 0｜{\&quot;a\&quot;:&quot;, &quot;index 1｜{&quot;, &quot;index 0｜补 12,&quot;, &quot;index 1｜补 }&quot;, &quot;index 0｜补 \&quot;b\&quot;:30}&quot;, &quot;结束｜两个参数 JSON 分别完整&quot;]], [&quot;连接提前结束&quot;, [&quot;index 0｜{\&quot;a\&quot;:&quot;, &quot;EOF｜没有 [DONE]&quot;, &quot;error｜未完成 stream&quot;, &quot;execute｜不运行工具&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">交错到达</button><button type="button">连接提前结束</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 取消、异常与资源回收

fetch 支持 signal。AbortController.abort() 将 signal 标记为 cancelled，网络读取可被中断；for await 中 break 也会调用迭代器 return()，因此解析器 finally 能清理 reader。这不是强制杀死任意 JavaScript 任务的机制：工具若忽略 signal，仍可能继续运行。

对未收到 [DONE] 的响应、非法 JSON、API error、超时、缺少 ID 和失败 finish_reason，不能假装得到完整调用。文本可能已在界面中显示，但尚不应运行不完整工具。

<figure class="hx"><figcaption>取消与资源回收</figcaption><div class="hx-map"><div><span>Host / 调用者<small>AbortController</small></span></div><div><span>fetch<small>signal</small></span></div><div><span>readSSE<small>finally</small></span></div><div><span>AgentLoop<small>无完整工具不执行</small></span></div></div><section data-scenarios="[[&quot;正常结束&quot;, [&quot;readSSE｜消费事件&quot;, &quot;[DONE]｜停止 decodeChat&quot;, &quot;finally｜reader.cancel / releaseLock&quot;, &quot;完成｜可提交模型步&quot;]], [&quot;取消&quot;, [&quot;read｜已经获得部分文本&quot;, &quot;abort｜传播 signal&quot;, &quot;finally｜清理 reader&quot;, &quot;结束｜不把半截调用当成成功&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常结束</button><button type="button">取消</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 接入本地 Ollama Qwen

[完整第三课工程](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-03)

先运行 npm run demo 观察 fixture.ts 将 SSE 切成字节块、再运行 npm test 验证不管 chunk 大小如何结果都一致，然后再接真实模型。Ollama 原生 /api/chat 通常使用 NDJSON，课程选用 /v1/chat/completions 的 OpenAI 兼容接口，以便与 DeepSeek 共用解析器。确认本地模型列表和模型的工具能力。

```sh
cd MoliDSH/lessons/lesson-03
ollama list
curl http://127.0.0.1:11434/v1/chat/completions \
  -H 'Content-Type: application/json' \
  -d '{"model":"qwen3:30b","messages":[{"role":"user","content":"你好"}],"stream":true}'
MODEL='qwen3:30b' npm run ollama -- '请使用 add 工具计算 12+30。'
```

模型标签根据 ollama list 修改。先检查普通流式文字，再让模型选择工具；如果第一步正常而第二步没有 tool_calls，检查模型是否支持 Tool Calling、提示词与 API 兼容性。不要把模型不调用工具与 SSE 解析错误混淆。远程 Ubuntu 可用 SSH 转发（下方运行说明），不要把 API key 写入代码。

## 自动化测试与动手练习

test.ts 使用 Node 自带 node:test 和 assert，并通过构造函数注入 fake fetch，测试真实适配逻辑而不发真实网络请求。fixture.ts 负责构造响应体，覆盖 UTF-8、换行、多行事件、错误、交错工具及双轮 Agent 闭环。调试时分别在 readSSE 的 feed、decodeChat 的 calls Map 及 runAgent 处停下。

1. 将输入切成 1 字节、7 字节、完整输入，比较 readSSE 输出。
2. 增加一条包含中文或 Emoji 的事件，逐字节分割验证不乱码。
3. 将事件边界改为 CRLF，把 CR 与 LF 分开传输，并加入空行、多行 data 和注释。
4. 构造两个交错 ToolCall，按 index 验证参数不串线。
5. 删除 [DONE] 或发送错误 finish_reason，验证工具不执行。
6. 接入本地 Qwen，保存实际 SSE 样例作为新的离线 fixture，再扩展一项测试。

## 对照参考 llm-deepseek 源码

packages/llm-deepseek/src/index.ts 主要含 toWire、readSSE、DeepSeekAdapter.stream 与 apply。原教学实现的 readSSE 将未完成行留在 buffer，按换行切分并解析 data 行；它适合常见的一行一个 JSON 响应，但并不是通用 SSE parser。本课的 readSSE 则按空行派发事件，支持 CR/LF/CRLF、多行 data、UTF-8 刷新、reader 清理。参考适配器用数组下标与空值赋值运算符 calls[part.index] ??= ... 初始化工具调用；本课改用 Map，检查索引、重复/缺失 ID 和终止状态。参考框架 apply 使用 ctx.effect 注册 adapter，与插件生命周期绑定；MoliDSH 用构造函数创建 adapter 并允许注入 fetch，便于独立测试。[参考资料](https://github.com/moliq1/MoliDSH/blob/main/docs/references.md)。

## 配套工程与源码

[下载第 3 课完整 TypeScript 工程（ZIP）](/examples/harness-03.zip)

解压后进入 `harness-03` 目录。下列文件可以直接展开阅读，以下包含完整 TypeScript 源文件及自动化测试；package.json 与配置见仓库。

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



<details><summary>demo.ts · 3 行</summary>

```ts
import { bytesStream, toolStream } from './fixture.ts'
import { decodeChat } from './adapter.ts'
for await (const chunk of decodeChat(bytesStream(toolStream, 2))) console.log(chunk)
```

</details>

<details><summary>main.ts · 23 行</summary>

```ts
import { OpenAICompatibleAdapter } from './adapter.ts'
import { AgentLoop, Session, makeTools } from './agent.ts'
const model = process.env.MODEL
if (!model) throw new Error('Set MODEL to the exact model tag from ollama list')
const provider = process.env.PROVIDER ?? 'ollama'
if (provider !== 'ollama' && provider !== 'deepseek') throw new Error('PROVIDER must be ollama or deepseek')
const deepseek = provider === 'deepseek'
const apiKey = process.env.API_KEY
if (deepseek && !apiKey) throw new Error('Set API_KEY for DeepSeek')
const adapter = new OpenAICompatibleAdapter({
  baseURL: process.env.BASE_URL ?? (deepseek ? 'https://api.deepseek.com' : 'http://127.0.0.1:11434/v1'),
  model, apiKey,
  extra: deepseek ? { thinking: { type: 'disabled' } } : { reasoning_effort: 'none' },
})
const signal = AbortSignal.timeout(Number(process.env.TIMEOUT_MS ?? 180000))
const session = new Session()
const input = process.argv.slice(2).join(' ') || '请调用 get_time 查询当前真实 UTC 时间，然后告诉我结果。'
try {
  const answer = await new AgentLoop(adapter, makeTools()).run(session, input, signal,
    text => { process.stdout.write(text) }, call => { console.error(`\n[tool] ${call.name} ${call.arguments}`) })
  console.log('\n[done]', answer ? '' : '(empty text)')
  console.error('[roles]', session.messages.map(m => m.role).join(' -> '))
} catch (error) { console.error('\n[error]', error); process.exitCode = 1 }
```

</details>

<details><summary>test.ts · 62 行</summary>

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readSSE } from './sse.ts'
import { decodeChat, OpenAICompatibleAdapter, toWire } from './adapter.ts'
import { AgentLoop, Session, makeTools } from './agent.ts'
import { bytesStream, end, event, toolStream } from './fixture.ts'
async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> { const items: T[] = []; for await (const x of stream) items.push(x); return items }
test('SSE: 中文逐字节切割、CRLF、注释、多行 data', async () => {
  assert.deepEqual(await collect(readSSE(bytesStream(': ping\r\ndata: 中文🙂\r\ndata: second\r\n\r\ndata: next\n\n', 1))), ['中文🙂\nsecond', 'next'])
})
test('SSE: CR 和空 data', async () => { assert.deepEqual(await collect(readSSE(bytesStream('data:\r\rdata:x\r\r'))), ['', 'x']) })
test('SSE: EOF 丢弃不完整事件', async () => { assert.deepEqual(await collect(readSSE(bytesStream('data: ok\n\ndata: lost\n'))), ['ok']) })
test('SSE: 提前退出释放 reader 并取消流', async () => {
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('data: hello\n\n')) }, cancel() { cancelled = true } })
  for await (const _ of readSSE(body)) break
  assert.equal(cancelled, true); assert.equal(body.locked, false)
})
test('SSE: 非法 UTF-8 报错', async () => {
  const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array([0xff])); c.close() } })
  await assert.rejects(collect(readSSE(body)))
})
test('Adapter: 中文文本、两个交错工具、参数和名称拼接', async () => {
  assert.deepEqual(await collect(decodeChat(bytesStream(toolStream, 1))), [
    { type: 'text', text: '查询中。' },
    { type: 'tool-call', call: { id: 'a', name: 'add', arguments: '{"a":12,"b":30}' } },
    { type: 'tool-call', call: { id: 'b', name: 'get_time', arguments: '{}' } },
  ])
})
test('Adapter: usage 等无 choice 的事件忽略', async () => { assert.deepEqual(await collect(decodeChat(bytesStream('data: {"choices":[],"usage":{}}\n\n' + event({content:'ok'},'stop') + end))), [{type:'text',text:'ok'}]) })
test('Adapter: 缺 DONE 时拒绝交付工具', async () => {
  const outputs: unknown[] = []
  await assert.rejects(async () => { for await (const x of decodeChat(bytesStream(toolStream.replace(end, '')))) outputs.push(x) }, /missing \[DONE\]/)
  assert.deepEqual(outputs, [{type:'text',text:'查询中。'}])
})
test('Adapter: 截断 finish_reason', async () => { await assert.rejects(collect(decodeChat(bytesStream(event({},'length') + end))), /Unsuccessful finish/) })
test('Adapter: 错误 JSON', async () => { await assert.rejects(collect(decodeChat(bytesStream('data: {bad}\n\n' + end)))) })
test('Adapter: 无效工具 index', async () => { await assert.rejects(collect(decodeChat(bytesStream(event({tool_calls:[{index:-1}]}) + end))), /Invalid tool index/) })
test('Adapter: 缺失工具 ID', async () => { await assert.rejects(collect(decodeChat(bytesStream(event({tool_calls:[{index:0,function:{name:'add',arguments:'{}'}}]}) + end))), /Missing or duplicate/) })
test('toWire: 工具调用及结果 ID', () => { assert.deepEqual(toWire({role:'tool',content:'42',toolCallId:'a'}),{role:'tool',content:'42',tool_call_id:'a'}); assert.deepEqual(toWire({role:'assistant',content:'',toolCalls:[{id:'a',name:'add',arguments:'{}'}]}),{role:'assistant',content:null,tool_calls:[{id:'a',type:'function',function:{name:'add',arguments:'{}'}}]}) })
test('HTTP adapter + Agent: 两轮调用、两个工具、完整回传及 streaming', async () => {
  let requests = 0
  const request: typeof fetch = async (url, init) => {
    assert.equal(url, 'http://local/v1/chat/completions')
    const body = JSON.parse(String(init?.body))
    assert.equal(body.stream,true); assert.equal(body.model,'qwen-test'); assert.equal(body.tools.length,2)
    requests++
    if (requests === 2) {
      assert.deepEqual(body.messages.slice(-2),[{role:'tool',content:'42',tool_call_id:'a'},{role:'tool',content:'fixed-time',tool_call_id:'b'}])
      assert.equal(body.messages.at(-3).tool_calls.length,2)
    }
    return new Response(bytesStream(requests === 1 ? toolStream : event({content:'结果：42，'}) + event({content:'fixed-time'},'stop') + end, 3), {headers:{'content-type':'text/event-stream'}})
  }
  const a = new OpenAICompatibleAdapter({baseURL:'http://local/v1/',model:'qwen-test'},request)
  let visible = ''; const seen: string[] = []; const session = new Session()
  const result = await new AgentLoop(a,makeTools(()=> 'fixed-time')).run(session,'查时间并加法',undefined,t=>visible+=t,c=>seen.push(c.name))
  assert.equal(requests,2); assert.deepEqual(seen,['add','get_time']); assert.equal(result,'结果：42，fixed-time'); assert.equal(visible,'查询中。'+result)
  assert.deepEqual(session.messages.map(m=>m.role),['user','assistant','tool','tool','assistant'])
})
test('HTTP: 错误状态', async () => { const a=new OpenAICompatibleAdapter({baseURL:'http://local',model:'x'},async()=>new Response('bad',{status:400})); await assert.rejects(collect(a.stream({messages:[]})),/HTTP 400/) })
test('HTTP: AbortSignal 传递', async () => { const controller=new AbortController(); const a=new OpenAICompatibleAdapter({baseURL:'http://local',model:'x'},async(_u,i)=>{assert.equal(i?.signal,controller.signal); controller.abort(); controller.signal.throwIfAborted(); throw new Error('unreachable')}); await assert.rejects(collect(a.stream({messages:[],signal:controller.signal})),{name:'AbortError'}) })
test('Tool: 校验参数', async () => { const add=makeTools()[1]; assert.throws(()=>add.execute({a:'12',b:30})); assert.equal(await add.execute({a:12,b:30}),'42') })
```

</details>

<details><summary>types.ts · 9 行</summary>

```ts
export interface ToolCall { id: string; name: string; arguments: string }
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: ToolCall[] }
  | { role: 'tool'; content: string; toolCallId: string }
export interface ToolSchema { name: string; description: string; parameters: object }
export type StreamChunk = { type: 'text'; text: string } | { type: 'tool-call'; call: ToolCall }
export interface GenerateOptions { messages: Message[]; tools?: ToolSchema[]; model?: string; signal?: AbortSignal }
export interface LlmAdapter { stream(options: GenerateOptions): AsyncIterable<StreamChunk> }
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
- types.ts：MoliDSH 风格的接口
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


本次整理后在 Node.js 24.24.0 重新运行示例及 17 项离线检查，全部通过。没有重新运行 TypeScript 编译器或实际联网模型/MCP 服务。
