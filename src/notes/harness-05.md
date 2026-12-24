---
title: "Session 与 Event Sourcing"
date: "2026-12-15"
description: "理解 JSONL 事件日志、重放投影、Checkpoint、分支和工具结果不确定时的安全恢复。"
series: agent
shortTitle: "会话与事件溯源"
subtitle: "Sessions & Event Sourcing"
topic: deepseek-harness
lesson: 5
tags: [Session, Event Sourcing, JSONL, Checkpoint, Branch]
draft: false
---

[MoliDSH 第 05 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-05) · [下载源码 ZIP](/examples/harness-05.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-05/README.md)

阅读顺序：[`projection.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-05/projection.ts) · [`storage.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-05/storage.ts) · [`store.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-05/store.ts) · [`cli.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-05/cli.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-05`，或在仓库中进入 `lessons/lesson-05`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

前四课我们已经实现了 Agent Loop、LLM Adapter、Streaming 和 Tool Runtime。

但是到目前为止，我们的 Agent 仍然有一个很大的局限：**程序一旦重启，之前的对话、工具调用和任务执行历史就可能全部丢失。**

假设一个 Coding Agent 正在执行复杂任务，已经读取了十个文件、修改了五个文件，并运行了三次测试，此时程序意外退出。

重新启动之后，它应该如何知道之前做了什么？哪些任务已经完成？哪些工具执行结果还不确定？能否从历史节点创建一个新的会话分支？

这就是今天要解决的问题。

## 1. 本课知识地图

<figure class="hx"><figcaption>从执行到恢复</figcaption><div class="hx-map"><div><span>AgentLoop<small>写入消息和工具结果</small></span></div><div><span>Session<small>追加事件日志</small></span></div><div><span>投影<small>模型消息</small></span><span>回放<small>当前状态</small></span><span>分支<small>历史前缀</small></span></div></div></figure>

本课将学习以下八个核心概念：

| 概念                  | 解决的问题               |
| ------------------- | ------------------- |
| Session             | 如何管理一次持续的对话与任务？     |
| Message             | 模型需要怎样的上下文？         |
| Event Log           | 如何完整记录 Agent 的状态变化？ |
| Event Sourcing      | 如何通过事件恢复状态？         |
| Projection          | 如何从事件推导出不同的数据视图？    |
| JSONL               | 如何将事件持久化到磁盘？        |
| Checkpoint / Branch | 如何标记历史节点、创建会话分支？    |
| Concurrency         | 如何防止多个请求互相干扰？       |

## 第一部分：精读参考架构

### 2. Session 不等于 Messages

这是本课最重要的架构认知。

初学者编写聊天应用时，通常会直接保存一个数组：

```typescript
const messages = [
  { role: 'user', content: '你好' },
  { role: 'assistant', content: '你好，有什么可以帮你？' }
]
```

这样当然可以实现多轮聊天。

但是一个 Agent 不只是聊天程序，它还包含模型调用、工具执行、状态变化、错误、取消以及恢复。

因此，我们可以把数据分成两个层次。

| Message | Session Event |
| --- | --- |
| 面向模型 API | 面向运行时状态管理 |
| role、content、toolCalls、toolCallId | type、timestamp、sequence、payload |

表中的 `sequence` 是我们今天会新增的事件序号，参考实现原版只有时间戳，没有独立序号字段。

两者的核心区别在于：**Session Event 是内部历史记录，Message 是为了模型调用而构建的一种数据视图。**

### 3. 参考实现的 Session 实现

| 参考代码                                                                                                                           | 本课关注点                |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------- |
| `session/src/index.ts`       | Session、SessionStore |
| `agent-loop/src/index.ts` | 何时写入事件               |
| `llm/src/index.ts`               | Message 数据格式         |
| `webserver/src/index.ts`   | Session ID 与请求关联     |

参考实现的 `session/src/index.ts` 很短，却包含了一种非常重要的架构思想。

#### 3.1 SessionEvent 定义

参考代码：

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

你应该已经非常熟悉这种 TypeScript 写法了。

它使用了第二课学习的 Discriminated Union（可辨识联合类型）。

三种事件分别描述：

- 用户说了什么。
- 模型回答了什么，以及提出了哪些工具调用。
- 工具执行后返回了什么。

注意，参考实现并没有把每个流式文本片段单独保存为事件，而是在一轮模型流结束后，保存完整的 assistant 消息。

#### 3.2 append()：追加事件

参考代码：

```typescript
export class Session {
  id: string

  log: (
    SessionEvent & { ts: number }
  )[] = []

  private ctx: Context

  constructor(ctx: Context, id: string) {
    this.ctx = ctx
    this.id = id
  }

  append(event: SessionEvent) {
    const entry = {
      ...event,
      ts: Date.now()
    }

    this.log.push(entry)

    this.ctx.emit(
      'session/event',
      this,
      entry
    )
  }
}
```

这里有三个关键动作：

1. 创建事件记录 · 原始事件 + 时间戳
2. log.push(entry) · 追加到会话事件日志
3. ctx.emit('session/event') · 通知监听该事件的其他插件

第三步尤其重要。

未来如果增加日志插件、会话历史插件或持久化插件，它们可以监听 `session/event`，而不必把所有处理逻辑写入 `Session.append()`。

不过，参考实现的 `append()` 是同步的内存操作，并没有等待磁盘写入。单纯在事件监听器里异步写文件，并不能保证 Agent 继续执行之前历史已经成功保存。

这就是我们今天需要进一步解决的问题。

#### 3.3 deriveMessages()：从事件推导消息

参考代码：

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

这是一个非常典型的 Projection（投影）函数。

它不负责调用模型，不负责执行工具，也不负责改变原始日志。

它只负责将内部状态转换成模型需要的数据格式。

\\[ \text{Messages}=\operatorname{Projection}(\text{Event Log}) \\]

这里的 Projection 与线性代数中的投影有一些相似的直觉：我们保留目标视图所需的信息，而不必将原始数据的全部细节都暴露出来。但这里是软件的数据转换概念，不是严格的线性代数运算。

#### 3.4 SessionStore：管理多个会话

参考实现原版实现：

```typescript
export class SessionStore extends Service {

  private sessions =
    new Map<string, Session>()

  constructor(ctx: Context) {
    super(ctx, 'sessions')

    ctx.effect(() =>
      () => this.sessions.clear()
    )
  }

  create(id = crypto.randomUUID()) {

    const session =
      new Session(this.ctx, id)

    this.sessions.set(id, session)

    this.ctx.emit(
      'session/created',
      session
    )

    return session
  }

  get(id: string) {
    return this.sessions.get(id)
  }
}
```

这里使用 Map 管理不同用户或不同对话对应的 Session。

<figure class="hx"><figcaption>按会话隔离</figcaption><div class="hx-map"><div><span>ctx.sessions<small>按 ID 查找</small></span></div><div><span>会话 A<small>架构讨论</small></span><span>会话 B<small>独立的事件历史</small></span></div></div></figure>

Webserver 收到用户请求时，会通过 Session ID 获取对应的 Session：

```typescript
const session =
  (sessionId && ctx.sessions.get(sessionId))
  || ctx.sessions.create()
```

如果找不到已有会话，就创建一个新会话。

这个结构非常简单，但是有几个局限：

| 能力                  | 参考实现当前实现 |
| ------------------- | ------------ |
| 多轮会话                | 支持           |
| 多个 Session          | 支持           |
| 工具调用历史              | 支持           |
| Session Event 广播    | 支持           |
| 磁盘持久化               | 未实现          |
| 进程重启恢复              | 未实现          |
| Checkpoint 与 Branch | 未实现          |
| 同一会话并发请求锁           | 未实现          |
| 用户身份与会话访问授权         | 未实现          |

后面这些未实现的功能，正是我们第五课的教学扩展。

## 第二部分：Event Sourcing 与 Projection

### 4. 什么是 Event Sourcing？

传统的状态保存方式是直接保存当前结果。

例如，一个计数器从 0 增加到 8。

只保存状态时，可以读到最终值 `8`。保存事件时，可以沿 `0 → +5 → −2 → +5` 重建每个中间值。

Event Sourcing 的核心思想是：将已经发生的事件作为状态的事实来源，通过重放事件重建当前状态。

我们先写一个不涉及 AI 的最小实验：

```typescript

type CounterEvent =
  | { type: 'add'; value: number }
  | { type: 'subtract'; value: number }

const log: CounterEvent[] = [
  { type: 'add', value: 5 },
  { type: 'subtract', value: 2 },
  { type: 'add', value: 5 }
]

function replay(events: CounterEvent[]) {
  let state = 0

  for (const event of events) {
    if (event.type === 'add') {
      state += event.value
    } else {
      state -= event.value
    }
  }

  return state
}

console.log(replay(log))
console.log(replay(log.slice(0, 2)))

```

输出：

```plaintext
8
3
```

第二个结果很有意思：如果只重放前两个事件，就可以得到历史时刻的状态。

这也是历史回放、Checkpoint 和 Branch 的理论基础。

### 4.1 交互式事件回放

<figure class="hx"><figcaption>回放计数器</figcaption><section data-scenarios="[[&quot;原始日志&quot;,[&quot;add(5)｜0 → 5&quot;,&quot;subtract(2)｜5 → 3&quot;,&quot;add(5)｜3 → 8&quot;]],[&quot;追加事件&quot;,[&quot;重放前缀｜5 − 2 + 5 = 8&quot;,&quot;add(1)｜8 → 9&quot;,&quot;回到前缀｜仍可重建 8&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">原始日志</button><button type="button">追加事件</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 5. Append-only：为什么只追加，不覆盖？

假设 Agent 修改了一次回答。

传统方式可能会直接覆盖历史消息：

```typescript
messages[1].content = '新的回答'
```

这种做法会丢失原始状态。

采用 Append-only Event Log 时，我们更倾向于追加一个新的事件来记录变化。如果需要从历史位置重新生成回答，则创建一个分支。

Append-only 并不意味着物理文件绝对不允许删除或迁移，而是说在正常业务操作中，已经提交的历史事件不被原地修改。

这样的设计有几个价值：历史可审计、状态可重建、分支可追溯，并且较容易定位 Agent 在哪一步出现错误。

但它也有代价：日志会不断增长，需要考虑数据保留、敏感信息删除、版本迁移和回放性能。

### 6. 一个 Event Log 可以产生多个 Projection

假设用户问「现在几点」。

内部事件日志：

```json
[
  {
    "seq": 1,
    "type": "user",
    "text": "现在几点？"
  },
  {
    "seq": 2,
    "type": "assistant",
    "text": "",
    "toolCalls": [
      {
        "id": "call_1",
        "name": "get_time",
        "arguments": "{}"
      }
    ]
  },
  {
    "seq": 3,
    "type": "tool-result",
    "toolCallId": "call_1",
    "name": "get_time",
    "content": "12:00:00"
  },
  {
    "seq": 4,
    "type": "assistant",
    "text": "现在是12点。"
  }
]
```

同样的事件可以投影成不同视图。

<figure class="hx"><figcaption>一份日志，三种视图</figcaption><section data-scenarios="[[&quot;模型&quot;,[&quot;user｜现在几点？&quot;,&quot;assistant｜调用 get_time&quot;,&quot;tool｜12:00&quot;,&quot;assistant｜现在是十二点&quot;]],[&quot;状态&quot;,[&quot;user｜等待模型&quot;,&quot;assistant｜待执行 1 个工具&quot;,&quot;tool｜待执行 0 个工具&quot;,&quot;assistant｜idle&quot;]],[&quot;界面&quot;,[&quot;提问｜现在几点？&quot;,&quot;进度｜正在查询&quot;,&quot;回答｜现在是十二点&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">模型</button><button type="button">状态</button><button type="button">界面</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这是 Event Sourcing 的重要价值之一。未来想增加一个工具统计面板，并不需要修改 AgentLoop，只需要为已有事件增加新的 Projection。

但前提是日志包含足够的信息。例如参考实现当前没有保存模型用量数据，因此不能仅通过原有 Session 日志精确恢复 Token 消耗。

## 第三部分：手写可持久化的 SessionStore

### 7. 本课完整实战源码

从 `types.ts` 的事件联合类型开始，再对照 `projection.ts` 和 `store.ts`。

项目结构：

```plaintext
harness-05/
├── types.ts        # SessionEvent、Message、Entry
├── projection.ts   # 事件校验、状态机、事件回放
├── storage.ts      # JSONL 磁盘持久化
├── store.ts        # SessionStore、分支、并发锁
├── demo.ts         # 完整运行演示
├── cli.ts          # 跨进程持久化实验
├── test.ts         # 20 项自动化测试
├── package.json
├── tsconfig.json
└── README.md
```

解压后使用 Node.js 22.18 或以上版本运行：

```bash
# 运行完整演示
npm run demo

# 自动化测试
npm test

# 可选：安装开发依赖，执行类型检查
npm install
npm run check
```

运行时没有第三方依赖，不需要 GPU、Ollama 或 DeepSeek API Key。

建议这一课重点研究 `projection.ts`、`storage.ts` 和 `store.ts`，它们分别对应状态推导、持久化和会话管理三个不同的职责。

### 8. 第一步：重新设计事件类型

在参考实现原版 SessionEvent 的基础上，我们增加 Checkpoint 和工具结果不确定状态。

对应文件：`types.ts`。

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
      outcome?: 'unknown'
    }
  | {
      type: 'checkpoint'
      label: string
    }
```

然后为每个事件增加公共元数据。

```typescript
export type Entry = SessionEvent & {
  seq: number
  ts: number
}
```

#### 8.1 为什么除了时间戳，还需要 seq？

假设两个事件在同一毫秒内发生：

```json
{"seq":1,"ts":1000,"type":"user","text":"你好"}
{"seq":2,"ts":1000,"type":"assistant","text":"你好！"}
```

它们的时间戳完全相同，但发生顺序不同。

| 字段          | 职责            |
| ----------- | ------------- |
| `ts`        | 记录事件发生的时间     |
| `seq`       | 记录事件在当前会话中的顺序 |
| `sessionId` | 标识事件所属的会话     |

系统时间还可能因为时钟校准而发生变化。

因此，不能仅依赖 `Date.now()` 确定事件的因果顺序。

我们的 SessionStore 使用连续递增的 `seq`，同时在回放时检查是否存在重复、缺失或顺序异常。

### 9. 第二步：实现 Session 状态机

如果 Event Log 允许随意追加任何事件，可能会产生很多不合理的历史记录。

例如：

```plaintext
User: 现在几点？
ToolResult: 12:00:00
Assistant: 现在12点。
```

这里没有对应的 ToolCall，工具结果从哪里来的？

还有一种情况：

```plaintext
User: 现在几点？
Assistant: ToolCall(get_time)
User: 帮我计算12+30
```

上一个工具尚未完成，新的用户请求就被插入了历史记录。

为了防止这些问题，我们需要一个状态机。

#### 9.1 定义三个状态

```typescript
export type Phase =
  | 'idle'
  | 'model'
  | 'tools'
```

这是第五课新增的持久化状态机，不是参考实现原版已经实现的功能。

这里的状态机不是为了展示 UI，而是为了约束合法事件。

| 当前状态  | 允许追加的事件             | 下一个状态 |
| ----- | ------------------- | ----- |
| idle  | user                | model |
| idle  | checkpoint          | idle  |
| model | assistant，无工具调用     | idle  |
| model | assistant，有工具调用     | tools |
| tools | tool-result，还有待处理工具 | tools |
| tools | 最后一个 tool-result    | model |

其他组合都属于不合法的状态转换。

### 9.2 交互式 Session 状态机

<figure class="hx"><figcaption>追加事件时的状态检查</figcaption><section data-scenarios="[[&quot;正常&quot;,[&quot;idle｜追加 user&quot;,&quot;model｜追加工具请求&quot;,&quot;tools｜写回对应结果&quot;,&quot;model｜提交回答，回到 idle&quot;]],[&quot;错误顺序&quot;,[&quot;idle｜尚无工具请求&quot;,&quot;追加结果｜找不到对应调用，拒绝写入&quot;]],[&quot;错误 ID&quot;,[&quot;tools｜等待 call_1&quot;,&quot;收到 call_2｜保留待处理项，拒绝写入&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">正常</button><button type="button">错误顺序</button><button type="button">错误 ID</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

选择“错误顺序”或“错误 ID”，观察运行时为什么拒绝追加事件。

状态机应该拒绝这些事件，而不是让错误进入持久化日志。

## 第四部分：Replay 与 Projection 的实现

### 10. 从零实现 replay()

现在我们已经定义了 Event 和状态机。

接下来需要实现一个函数：读取所有历史事件，重新构建当前 Session 状态。

对应文件：`projection.ts`。

```typescript
export type Projection = {
  messages: Message[]
  phase: Phase
  pending: ToolCall[]
  checkpoints: {
    seq: number
    label: string
  }[]
}
```

这个类型包含了四种信息：

- 模型调用所需要的 Messages。
- 当前会话处于什么阶段。
- 哪些工具请求还没有对应结果。
- 历史上有哪些 Checkpoint。

#### 10.1 核心回放算法

下面是实战代码的简化摘录，省略了磁盘数据格式校验等辅助函数。

```typescript

function replay(
  entries: readonly Entry[]
): Projection {

  const state: Projection = {
    phase: 'idle',
    messages: [],
    pending: [],
    checkpoints: []
  }

  for (const [i, e] of entries.entries()) {

    if (e.seq !== i + 1) {
      throw new Error('事件序号不连续')
    }

    switch (e.type) {

      case 'user': {

        if (state.phase !== 'idle') {
          throw new Error('上一轮任务未完成')
        }

        state.messages.push({
          role: 'user',
          content: e.text
        })

        state.phase = 'model'
        break
      }

      case 'assistant': {

        if (state.phase !== 'model') {
          throw new Error('不合法的 assistant 事件')
        }

        const calls = e.toolCalls ?? []

        state.messages.push({
          role: 'assistant',
          content: e.text,
          toolCalls: structuredClone(calls)
        })

        state.pending = structuredClone(calls)

        state.phase =
          calls.length ? 'tools' : 'idle'

        break
      }

      case 'tool-result': {

        const next = state.pending[0]

        if (
          state.phase !== 'tools' ||
          next?.id !== e.toolCallId ||
          next?.name !== e.name
        ) {
          throw new Error('工具结果无法匹配')
        }

        state.messages.push({
          role: 'tool',
          toolCallId: e.toolCallId,
          content: e.content
        })

        state.pending.shift()

        state.phase =
          state.pending.length
            ? 'tools'
            : 'model'

        break
      }

      case 'checkpoint': {

        if (state.phase !== 'idle') {
          throw new Error('任务尚未完成')
        }

        state.checkpoints.push({
          seq: e.seq,
          label: e.label
        })

        break
      }
    }
  }

  return state
}

```

请注意，这个 `replay()` 函数没有执行任何实际工具。

如果历史上曾经调用过一百次 `read_file()`，回放时也不需要重新读取一百次文件。

**事件回放是重新计算状态，而不是重新执行历史上的动作。**

这是本课最重要的原则之一。

### 10.2 TypeScript 知识：Pure Function

理想情况下，`replay()` 是一个纯函数：

```typescript
const state = replay(events)
```

相同的输入，应该得到相同的输出。

```typescript
assert.deepEqual(
  replay(events),
  replay(events)
)
```

它不应该在内部调用：

```typescript
Date.now()
Math.random()
fetch(...)
tool.execute(...)
```

否则相同的历史事件可能无法重建相同的状态。

当然，这并不意味着真实模型必须产生相同的回答。我们恢复的是已经保存的回答和状态，而不是重新进行一次确定性模型推理。

### 10.3 TypeScript 知识：readonly 与 structuredClone

```typescript
entries: readonly Entry[]
```

表示函数不应该通过这个引用修改数组结构。

但 `readonly` 并不是深度不可变。

例如：

```typescript
type Event = {
  text: string
}

const log: readonly Event[] = [
  { text: '原始内容' }
]
```

以下操作仍然可能被允许：

```typescript
log[0].text = '修改后的内容'
```

因此，返回 Session 快照时，我们还需要复制内部数据。

```typescript
const snapshot = structuredClone(entries)
```

**浅拷贝**

两个数组仍然引用同一个内部对象。

**深拷贝**

副本内部对象也独立，修改不会影响原始历史。

这对于会话分支非常重要。

否则两个不同的 Session 可能共享同一个 ToolCall 对象，修改分支的数据时，意外污染原始会话。

## 第五部分：JSONL 持久化

### 11. 为什么选择 JSONL？

我们当然可以使用 SQLite 或 PostgreSQL。

但是为了理解持久化原理，本课先采用最简单的文件存储方式：JSON Lines。

JSONL 的基本特点是，每一行都是一个独立的 JSON 值。

例如：

```json
{"kind":"session","version":1,"id":"session-id"}
{"seq":1,"ts":1000,"type":"user","text":"你好"}
{"seq":2,"ts":1001,"type":"assistant","text":"你好！"}
{"seq":3,"ts":1002,"type":"checkpoint","label":"baseline"}
```

上面的 Session ID 和时间戳为教学示例。实际代码使用 UUID 和真实时间戳。

### 11.1 JSON 与 JSONL 的区别

普通 JSON 适合整体序列化，例如 `[{"seq":1},{"seq":2}]`。JSONL 则让每行成为一条独立记录。

```jsonl
{"seq":1}
{"seq":2}
{"seq":3}
```

可以直接在文件末尾追加一条新事件。

JSONL 非常适合学习 Append-only Log。

不过它没有数据库事务、自动索引和跨进程并发控制等功能。这些需要额外实现。

### 11.2 最小持久化实验

先编写一个独立的 TypeScript 文件。

```typescript

import {
  appendFile,
  readFile
} from 'node:fs/promises'

const path = './events.jsonl'

async function append(event: object) {

  const line =
    JSON.stringify(event) + '\n'

  await appendFile(
    path,
    line,
    'utf8'
  )
}

await append({
  type: 'user',
  text: '你好'
})

await append({
  type: 'assistant',
  text: '你好，有什么可以帮你？'
})

const content = await readFile(
  path,
  'utf8'
)

const events = content
  .trim()
  .split('\n')
  .map(line => JSON.parse(line))

console.log(events)

```

每次运行都会追加两条新事件。退出 Node.js 进程之后，文件仍然存在。

重新运行即可读取之前的历史。

这已经是最小持久化系统了。

### 11.3 为什么真正的 SessionStore 不能这么简单？

假设我们的代码是：

```typescript
session.log.push(entry)

await appendFile(path, serializedEntry)
```

如果磁盘空间不足，或者写入失败，会发生什么？

内存已经增加了一条事件，但是磁盘没有保存。

这样内存状态和磁盘状态就不一致了。

因此本课采用先持久化、后提交内存的顺序。

1. 校验事件类型、序号和状态转换。
2. 追加一条 JSONL 记录。
3. 调用 `fsync` 请求同步到底层存储。
4. 更新内存中的日志并返回成功。

本课 `store.ts` 中的真实实现：

```typescript
private async commit(
  s: Stored,
  event: SessionEvent
): Promise<Entry> {

  const entry: Entry = {
    ...parseEvent(event),
    seq: s.entries.length + 1,
    ts: Date.now()
  }

  replay([...s.entries, entry])

  try {
    await this.storage.append(
      s.header.id,
      entry
    )
  } catch (error) {
    s.poisoned = true
    throw error
  }

  s.entries.push(entry)

  return structuredClone(entry)
}
```

这里的 `replay([...s.entries, entry])` 是一次提交前检查。

我们先验证新增事件是否会让状态机进入非法状态，只有验证通过，才允许写入文件。

为了方便学习，当前实现每次提交都进行完整回放。生产环境通常使用增量状态更新和定期快照，否则随着历史增长，累计处理成本可能达到 \\(O(n^2)\\)。

#### 11.4 为什么还要调用 file.sync()？

```typescript
await file.sync()
```

应用调用 `write()` 成功后，数据可能仍然位于操作系统的缓存中。

`sync()` 用于请求将文件的数据和相关元数据同步到底层存储，提高持久性。

它并不意味着整个系统已经获得绝对的断电安全保证。例如新建文件的目录项也涉及单独的持久化问题。

本课没有模拟真实断电，只验证正常写入、进程重新打开、写入失败和损坏日志检测。

### 11.5 JSONL 文件损坏怎么办？

假设程序在写入时异常中断，磁盘内容可能变成：

```plaintext
{"seq":1,"type":"user","text":"你好",...}
{"seq":2,"type":"assistant","te
```

最后一条事件不完整。

本课选择了保守策略：拒绝打开损坏的日志，而不是自动丢弃最后一条事件。

因为缺失的内容可能涉及已经执行过的外部操作。静默删除它可能会导致恢复时错误判断任务状态。

真实系统可以提供专门的 Repair 工具，但应当在备份、识别损坏位置并明确恢复策略之后执行。

## 第六部分：Checkpoint 与会话恢复

### 12. Checkpoint 到底是什么？

在实际工程中，Checkpoint 可能包含不同含义。

| 类型                    | 保存什么               |
| --------------------- | ------------------ |
| Log Checkpoint        | 历史事件的位置，例如 seq=100 |
| State Snapshot        | 某个历史节点的完整状态        |
| Filesystem Checkpoint | 某个时刻的文件系统状态        |
| Execution Checkpoint  | 可恢复的任务执行状态         |

本课先实现第一种：**Log Checkpoint。**

它只是一个可识别的历史节点。

```typescript
const checkpoint =
  await store.checkpoint(
    sessionId,
    'before-refactor'
  )
```

对应日志：

```json
{
  "seq": 5,
  "ts": 1005,
  "type": "checkpoint",
  "label": "before-refactor"
}
```

Checkpoint 不会被转换成 LLM Message。

它只是为了帮助 Harness 定位历史状态。

### 12.1 Checkpoint 与 Snapshot 的区别

如果只有 Checkpoint，需要从头回放到这个位置。

如果同时拥有 State Snapshot，就可以直接加载快照，再回放快照之后的新事件。

第五课的 `snapshot()` 方法可以返回当前推导状态的副本，但还没有实现独立的磁盘快照文件和增量回放优化。

### 13. 会话恢复：Agent 在不同阶段崩溃怎么办？

这部分非常重要，也是普通聊天系统与复杂 Agent 状态管理的区别之一。

假设一次请求包含以下五个步骤。

<figure class="hx"><figcaption>工具执行的持久化边界</figcaption><div class="hx-map"><div><span>写入用户事件</span></div><div><span>调用模型，写入工具请求</span></div><div><span>执行工具<small>可能产生外部副作用</small></span></div><div><span>写入工具结果</span></div><div><span>继续请求模型</span></div></div></figure>

程序可能在其中任何一个位置退出。

我们应该根据已经持久化的事件，决定怎样恢复。

### 13.1 交互式故障恢复实验

<figure class="hx"><figcaption>追加提交与崩溃位置</figcaption><div class="hx-map"><div><span>Event Log<small>append + fsync</small></span></div><div><span>Projection<small>replay / pending</small></span></div><div><span>Run<small>按 phase 恢复</small></span></div></div><section data-scenarios="[[&quot;用户与工具调用已提交&quot;, [&quot;步骤 1｜用户事件写入并 fsync；phase=model&quot;, &quot;步骤 2｜assistant 请求 add；phase=tools&quot;, &quot;步骤 3｜外部执行未知；进程中断&quot;, &quot;步骤 4｜重放 phase=tools，pending 保留，不自动重试&quot;]], [&quot;完整工具结果已提交&quot;, [&quot;步骤 1｜工具结果 event append，fsync&quot;, &quot;步骤 2｜投影更新，pending 清空；phase=model&quot;, &quot;步骤 3｜重新打开文件，直接继续模型阶段&quot;, &quot;步骤 4｜最终 assistant 提交，phase=idle&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">用户与工具调用已提交</button><button type="button">完整工具结果已提交</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

虽然两者实际发生的事情不同，但它们持久化下来的 Event Log 完全相同。

系统仅通过日志，无法判断外部工具究竟有没有执行。

这引出了分布式系统中的一个经典问题。

### 13.2 Exactly-once Execution 的难点

假设工具执行的是：

```typescript
await externalService.submitOrder()
```

外部系统已经接受了订单，但是 Agent 在写入 ToolResult 之前崩溃。

恢复后如果重新执行：

```typescript
await externalService.submitOrder()
```

可能提交第二个订单。

因此，仅靠 Event Sourcing 并不能保证外部动作 Exactly-once。

实际系统还需要：

- 幂等键（Idempotency Key）。
- 外部执行状态查询。
- 去重记录。
- 事务协调或人工确认。
- 对不确定结果的明确处理。

#### 13.3 本课如何处理不确定的工具执行？

我们的实现使用：

```typescript
await store.resolveUnknown(
  sessionId,
  '无法确认工具是否执行成功，需人工核查'
)
```

它会追加一条带有特殊状态的 ToolResult：

```typescript
{
  type: 'tool-result',
  toolCallId: 'call_1',
  name: 'get_time',
  content: '无法确认工具是否执行成功',
  outcome: 'unknown'
}
```

这样，历史不会丢失，Agent 也不会把不确定状态伪装成执行成功。

处理完所有待确认的工具后，调用：

```typescript
await store.run(
  sessionId,
  undefined,
  model,
  execute
)
```

这里的 `undefined` 表示恢复已有任务，而不是追加新的用户消息。

需要强调：恢复机制不会自动重放历史上的旧 ToolCall，但新的模型调用仍然有可能再次提出类似的工具请求，因此真实系统还需要使用第四课的审批、幂等与权限机制进行控制。

## 第七部分：Branching 会话分支

### 14. 为什么 Agent 需要分支？

假设你正在让 Coding Agent 重构一个 TypeScript 项目。

它提供了两个方案：

- 方案 A：使用 class 实现。
- 方案 B：使用函数式编程实现。

你希望从相同的历史出发，分别尝试两种方案，但又不希望它们的后续对话互相干扰。

这就是会话分支的典型使用场景。

两条会话共享相同的历史前缀，但分支之后的事件相互独立。

### 14.1 手写 fork()

真实教学代码中的实现：

```typescript
fork(
  id: string,
  through?: number
) {
  return this.exclusive(id, async s => {

    const seq =
      through ?? s.entries.length

    if (
      !Number.isSafeInteger(seq) ||
      seq < 0 ||
      seq > s.entries.length
    ) {
      throw new Error('Invalid branch point')
    }

    const prefix = structuredClone(
      s.entries.slice(0, seq)
    )

    if (replay(prefix).phase !== 'idle') {
      throw new Error(
        'Branch requires completed turn'
      )
    }

    return this.createFrom(prefix, {
      id,
      through: seq
    })
  })
}
```

整个过程并不复杂：

读取原 Session，在指定位置截取历史前缀，复制数据，生成新的 Session ID，写入新文件。

本课只允许从已经完成的对话轮次创建分支，避免将尚未确认执行状态的工具调用复制到新的任务中。

#### 14.2 交互式会话分支实验

<figure class="hx"><figcaption>会话回放、分支与中断恢复</figcaption><div class="hx-map"><div><span>用户输入<small>追加事件</small></span></div><div><span>JSONL<small>按 seq 回放</small></span></div><div><span>投影<small>messages、phase、pending</small></span></div><div><span>idle<small>可建分支</small></span><span>model<small>继续请求</small></span><span>tools<small>核对结果</small></span></div></div><section data-scenarios="[[&quot;建立分支&quot;, [&quot;主线｜现在几点？ → get_time → 12:00:00。&quot;, &quot;idle｜记录 before experiment 检查点。&quot;, &quot;主线｜追加“主线方案”。&quot;, &quot;重启｜按原 ID 回放主线。&quot;, &quot;fork｜复制检查点及之前的记录，写入“分支方案”。&quot;, &quot;对照｜两边共享查时间的历史，各自只看到自己的方案。&quot;]], [&quot;工具中断&quot;, [&quot;提交｜记录 call_1，phase = tools。&quot;, &quot;中断｜没有对应的 tool-result。&quot;, &quot;重启｜pending 中仍有 call_1。&quot;, &quot;人工核对｜无法确认时记录 unknown，禁止自动重试。&quot;, &quot;恢复｜让模型继续，不重复调用工具。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">建立分支</button><button type="button">工具中断</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 14.3 分支是否意味着恢复文件系统？

这是一个非常容易误解的问题。

如果我们从 Coding Agent 的历史节点创建新分支：

```typescript
await store.fork(sessionId, 5)
```

这里只复制了前五条会话事件。

它不会自动撤销 Agent 之前对实际文件系统的修改。

所以：

\\[ \text{Conversation Branch} \neq \text{Filesystem Branch} \\]

如果你希望两个 Coding Agent 真正独立修改代码，还可能需要 Git Worktree、独立工作目录、容器或者其他隔离环境。

本课没有实现外部工作区的快照与回滚。

## 第八部分：并发会话隔离

### 15. Node.js 是单线程的，为什么还会出现并发问题？

这是今天最值得深入研究的 JavaScript 知识之一。

很多人认为 Node.js 主要使用一个 JavaScript 执行线程，因此不会发生竞态条件。

但只要存在 `await`，多个异步任务就可能交错执行。

假设同一个 Session 同时收到两个用户请求：

```typescript
await Promise.all([
  agent.run(session, '请求 A'),
  agent.run(session, '请求 B')
])
```

如果没有任何锁，可能出现这样的执行顺序：

#### 未加锁的同会话请求

最终 Session Log

User A → User B → Answer B → Answer A

请求上下文混乱，回答顺序不再对应原始请求。

即使每次 `append()` 都是同步执行的，也不能保证整个 Agent 任务具有原子性。

因为一个完整任务包括：

```plaintext
append user
await model
append assistant
await tool
append result
await model
append final answer
```

中间有多个异步等待点。

### 15.1 解决方案：每个 Session 一把锁

我们不希望所有用户都必须排队。

更合理的策略是：

**同一个 Session 内部串行，不同 Session 之间允许并发。**

A1 和 A2 不会同时执行，但 Session A、B、C 可以彼此独立运行。

### 16. 从零手写 Promise Mutex

本课没有依赖第三方锁库。

我们通过 Promise 链实现一个简单的 Mutex。

对应 `store.ts` 中的真实代码：

```typescript

class Mutex {

  private tail: Promise<void> =
    Promise.resolve()

  run<T>(
    work: () => Promise<T>
  ): Promise<T> {

    const result =
      this.tail.then(work)

    this.tail = result.then(
      () => {},
      () => {}
    )

    return result
  }
}

```

这段代码只有十几行，却值得花时间认真理解。

### 16.1 Promise 链如何实现排队？

假设执行：

```typescript
mutex.run(taskA)
mutex.run(taskB)
mutex.run(taskC)
```

第一次调用：

```typescript
const resultA =
  Promise.resolve().then(taskA)
```

第二次调用：

```typescript
const resultB =
  tailA.then(taskB)
```

第三次调用：

```typescript
const resultC =
  tailB.then(taskC)
```

形成了依赖关系：

<figure class="hx"><figcaption>同一会话排队</figcaption><div class="hx-map"><div><span>Promise.resolve()</span></div><div><span>then(taskA)</span></div><div><span>then(taskB)</span></div><div><span>then(taskC)</span></div></div></figure>

关键点是，`.then(work)` 接收的是一个尚未执行的函数，而不是一个已经启动的 Promise。

```typescript
mutex.run(() => taskA())
```

不能随意替换为先执行任务、再将结果放入队列的写法，否则任务可能在获得锁之前就已经开始。

### 16.2 为什么需要处理 Promise rejection？

观察：

```typescript
this.tail = result.then(
  () => {},
  () => {}
)
```

为什么不直接：

```typescript
this.tail = result
```

因为如果 taskA 失败，Promise 链进入 rejected 状态，后续通过普通 `.then(taskB)` 注册的任务可能全部无法执行。

我们希望：

- taskA 的错误仍然返回给 taskA 的调用者。
- taskA 的失败不会让队列永久失效。
- taskB 可以在 A 结束之后正常执行。

下面是两种行为的对比。

<figure class="hx"><figcaption>处理拒绝</figcaption><div class="hx-map"><div><span>任务 A 失败</span></div><div><span>未处理<small>后续 then 跳过</small></span><span>队列内部捕获<small>任务 B 和 C 可继续</small></span></div></div></figure>

注意，这并不是吞掉任务 A 的异常。

`return result` 仍然把原始 Promise 返回给 A 的调用者。

只有内部用于排队的 `tail` 被转换成了能够继续使用的 Promise。

### 16.3 完整可运行的 Mutex 实验

```typescript

class Mutex {

  private tail: Promise<void> =
    Promise.resolve()

  run<T>(
    work: () => Promise<T>
  ): Promise<T> {

    const result = this.tail.then(work)

    this.tail = result.then(
      () => {},
      () => {}
    )

    return result
  }
}

const mutex = new Mutex()

const sleep = (ms: number) =>
  new Promise<void>(resolve =>
    setTimeout(resolve, ms)
  )

async function task(name: string) {

  console.log(`${name}: start`)

  await sleep(500)

  console.log(`${name}: end`)
}

await Promise.all([
  mutex.run(() => task('A')),
  mutex.run(() => task('B')),
  mutex.run(() => task('C'))
])

```

预期结果：

```plaintext
A: start
A: end
B: start
B: end
C: start
C: end
```

尽管我们使用了 `Promise.all()`，三个任务仍然按照 Mutex 的队列顺序执行。

### 16.4 为什么要锁住整个 AgentLoop？

下面两种写法有本质区别。

错误思路：

```typescript
await lock.run(() => appendUser())

await model.stream(...)

await lock.run(() => appendAssistant())
```

虽然每次写入都被保护，但是模型调用期间，其他请求仍然可以插入同一 Session。

正确思路：

```typescript
await lock.run(async () => {

  await appendUser()

  await callModel()

  await executeTools()

  await appendAssistant()
})
```

锁覆盖完整的一轮任务。

本课 SessionStore 的 `run()` 正是使用这种方式。

需要注意，本课的 Mutex 不支持可重入。持有锁的回调不能再次调用同一个 Session 的外部加锁方法，否则可能形成等待自身释放锁的死锁。

## 第九部分：组装完整 SessionStore

### 17. 四个核心模块如何协作？

<figure class="hx"><figcaption>会话服务的分工</figcaption><div class="hx-map"><div><span>CLI 或 Agent</span></div><div><span>store.ts<small>创建、追加、快照和分支</small></span></div><div><span>projection.ts<small>推导状态</small></span><span>storage.ts<small>读写 JSONL</small></span></div></div></figure>

和前四课一样，我们将不同职责分离到了独立模块。

`projection.ts` 不知道磁盘存储在哪里。

`storage.ts` 不负责模型调用。

`store.ts` 负责协调 Session 生命周期，并在内部保护整个 Agent 请求。

### 17.1 SessionStore 如何初始化？

本课真实实现：

```typescript
static async open(root: string) {

  const storage =
    new JsonlStorage(root)

  const store =
    new SessionStore(storage)

  for (
    const { header, entries }
    of await storage.loadAll()
  ) {

    store.sessions.set(header.id, {
      header,
      entries,
      lock: new Mutex(),
      poisoned: false
    })
  }

  return store
}
```

与参考实现不同，初始化 SessionStore 时不再只是创建一个空 Map。

它会先扫描磁盘上的 JSONL 文件，检查格式，回放事件，然后恢复所有已保存的会话。

### 17.2 Agent Loop 需要怎样修改？

参考实现原版：

```typescript
session.append({
  type: 'assistant',
  text,
  toolCalls: calls
})

for (const call of calls) {
  const result = await tools.execute(...)
}
```

我们的持久化版本：

```typescript
await this.commit(s, {
  type: 'assistant',
  text,
  toolCalls: calls
})

for (const call of calls) {

  const content =
    await execute(structuredClone(call))

  await this.commit(s, {
    type: 'tool-result',
    toolCallId: call.id,
    name: call.name,
    content
  })
}
```

最重要的区别是：

```typescript
await this.commit(...)
```

我们必须等待工具调用意图成功持久化，然后才能执行实际工具。

工具执行完成后，也必须等待执行结果持久化，再继续下一轮模型调用。

这建立了明确的持久化边界，但仍不能让本地日志写入与外部工具执行天然成为同一个原子事务。

### 17.3 如何接入第三、第四课的代码？

本课的 Model 和 Execute 类型：

```typescript
export type Model = (
  messages: Message[]
) => AsyncIterable<Chunk>

export type Execute = (
  call: ToolCall
) => Promise<string> | string
```

它们是为了复用前几课的模块而定义的。

假设你已经创建了第三课的 `adapter` 和第四课的 `runtime`，可以在整合工程中通过下面的函数进行适配：

```typescript
const model: Model = messages =>
  adapter.stream({
    messages,
    tools: runtime.list()
  })

const execute: Execute = async call => {

  const result =
    await runtime.execute(call)

  return result.isError
    ? `工具失败 [${result.code}]: ${result.content}`
    : result.content
}
```

再运行：

```typescript
const store =
  await SessionStore.open('./sessions')

const id = await store.create()

const answer = await store.run(
  id,
  '现在几点？',
  model,
  execute,
  {
    onDelta: text =>
      process.stdout.write(text)
  }
)
```

这个片段展示了前三个教学模块之间的集成方式，需要将对应模块导入同一个工程。本课独立下载项目使用 Mock 模型和本地模拟工具，尚未与前几课的真实 Ollama 通信层进行联网集成测试。

## 第十部分：真正体验跨进程持久化

### 18. 动手运行命令行 SessionStore

本课特意增加了一个 `cli.ts`。

与 `demo.ts` 不同，CLI 不会在运行完成后删除会话日志。

因此，你可以真正观察到程序重启后会话仍然存在。

#### 18.1 创建 Session

在项目目录执行：

```bash
ID=$(node cli.ts new)

echo "$ID"
```

这会生成一个 UUID，并创建对应的 JSONL 文件。

#### 18.2 开始对话

```bash
node cli.ts ask "$ID" '现在几点？'
```

运行结束后，这个 Node.js 进程已经退出。

再运行：

```bash
node cli.ts ask "$ID" '我第一句话是什么？'
```

新进程会读取磁盘中的历史事件，Mock 模型将根据之前的用户消息回答。

查看日志：

```bash
node cli.ts show "$ID"
```

直接查看磁盘文件：

```bash
cat "sessions/$ID.jsonl"
```

这一步建议你在 VS Code 中直接打开 JSONL 文件，观察每次执行命令后新增了哪些事件。

#### 18.3 创建 Checkpoint

```bash
CP=$(node cli.ts checkpoint "$ID" 'baseline')

echo "$CP"
```

这里返回的是 Checkpoint 对应的事件序号。

#### 18.4 继续主线并创建分支

```bash
# 主线继续执行
node cli.ts ask "$ID" '采用 class 方案'

# 从之前的 checkpoint 创建分支
CHILD=$(node cli.ts fork "$ID" "$CP")

# 分支继续执行
node cli.ts ask "$CHILD" '采用函数式方案'
```

查看两份不同的历史：

```bash
node cli.ts show "$ID"

node cli.ts show "$CHILD"
```

你会看到两个会话拥有相同的历史前缀，但后续事件不同。

最后：

```bash
node cli.ts list
```

列出已保存的 Session ID。

这些命令应依次执行，不要同时启动多个 CLI 进程写入相同的目录，因为本课尚未实现跨进程文件锁。

## 第十一部分：自动化测试与源码对照

### 19. 本课实际测试结果

20 项测试覆盖事件回放、检查点、分支、并发写入及损坏记录。

运行：

```bash
npm test
```

即可在本地重复执行这些测试。

### 19.1 特别值得阅读的并发测试

下面是实际测试中的核心思想：

```typescript
const trace: string[] = []

const model: Model =
  async function* (messages) {

    const x =
      messages.at(-1)!.content

    trace.push('start:' + x)

    await new Promise(resolve =>
      setTimeout(resolve, 5)
    )

    trace.push('end:' + x)

    yield {
      type: 'text',
      text: x
    }
  }
```

然后同时发送两个请求：

```typescript
await Promise.all([
  store.run(id, 'A', model, noTool),
  store.run(id, 'B', model, noTool)
])
```

验证实际执行顺序：

```typescript
assert.deepEqual(trace, [
  'start:A',
  'end:A',
  'start:B',
  'end:B'
])
```

这比简单测试最终回答更加有价值。

我们验证的是整个 Harness 执行过程是否满足架构约束。

### 19.2 与参考架构对照

| 参考实现原版              | 第五课教学实现                 |
| ----------------------- | ----------------------- |
| `Session.log`           | `Entry[]`               |
| `Session.append()`      | `SessionStore.commit()` |
| `deriveMessages()`      | `replay().messages`     |
| `SessionStore.sessions` | `Map<string, Stored>`   |
| `crypto.randomUUID()`   | UUID 会话标识               |
| `session/event`         | 本课未实现 Event Bus         |
| 内存状态                    | JSONL 持久化               |
| 无独立状态机                  | idle / model / tools    |
| 无分支机制                   | `fork()`                |
| 无 Checkpoint            | `checkpoint()`          |
| 无完整请求级锁                 | 每会话 Promise Mutex       |

我们并没有改变原版 Session 的核心思想，而是在其基础上增加了持久化、恢复和状态完整性保护。

## 本课小结

日志可以重建当时记下的事实。若工具已经产生副作用、结果却还没落盘，回放只能恢复待确认状态。恢复流程需要先核对外部结果，避免重复执行。
