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

如果 Agent 程序关闭再启动，它应该记得之前做过什么。直接覆盖一个 messages.json 很方便，但很难定位中间状态、分支位置以及工具在崩溃前是否已经执行。

[下载第 5 课完整 TypeScript 工程（ZIP）](/examples/harness-05.zip)

## 事件是事实，投影是视图

在 Event Sourcing 的思路下，保存的是顺序事件，messages 是从事件计算出来的结果。

```json
{"seq":1,"type":"user","content":"计算 12+30"}
{"seq":2,"type":"assistant","toolCalls":[{"id":"c1","name":"add","arguments":"{\"a\":12,\"b\":30}"}]}
{"seq":3,"type":"tool-result","callId":"c1","content":"42"}
{"seq":4,"type":"assistant","content":"结果是 42"}
```

这是简化的 JSONL 结构；实际练习还有 header、版本和时间等元数据。每行追加一个事件，从头 replay 得到当前消息、待执行调用和状态。replay 不实际执行工具。

## 会话回放、分支与中断恢复

打开 demo.ts，把进程重启前后的对象分开看。第一次打开存储时，模型通过 get_time 得到 12:00:00。完成这一轮后写下 checkpoint，再继续输入“主线方案”。第二次打开存储时，程序只拿到目录和会话 ID，依靠日志恢复全部状态。

选择 checkpoint 的序号创建分支，子会话只复制截至该位置的前缀。另一条实验路径故意在工具执行阶段中断。磁盘上有请求却没有结果，重启后只能得知调用待确认。resolveUnknown 将这种不确定性写入日志，让下一轮模型有依据继续。

<figure class="hx"><figcaption>会话回放、分支与中断恢复</figcaption><div class="hx-map"><div><span>用户输入<small>追加事件</small></span></div><div><span>JSONL<small>按 seq 回放</small></span></div><div><span>投影<small>messages、phase、pending</small></span></div><div><span>idle<small>可建分支</small></span><span>model<small>继续请求</small></span><span>tools<small>核对结果</small></span></div></div><section data-scenarios="[[&quot;建立分支&quot;, [&quot;主线｜现在几点？ → get_time → 12:00:00。&quot;, &quot;idle｜记录 before experiment 检查点。&quot;, &quot;主线｜追加“主线方案”。&quot;, &quot;重启｜按原 ID 回放主线。&quot;, &quot;fork｜复制检查点及之前的记录，写入“分支方案”。&quot;, &quot;对照｜两边共享查时间的历史，各自只看到自己的方案。&quot;]], [&quot;工具中断&quot;, [&quot;提交｜记录 call_1，phase = tools。&quot;, &quot;中断｜没有对应的 tool-result。&quot;, &quot;重启｜pending 中仍有 call_1。&quot;, &quot;人工核对｜无法确认时记录 unknown，禁止自动重试。&quot;, &quot;恢复｜让模型继续，不重复调用工具。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">建立分支</button><button type="button">工具中断</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 提交边界与并发

原练习中每个会话一个文件、一个 Promise 队列锁。先校验事件，再写入磁盘并 fsync，成功后才更新内存并返回。锁覆盖完整 run，而不只覆盖 append，因为两次提问的工具与模型事件不能随意交错。

这个实验假定单进程单写者，不能让两个 CLI 同时写同一目录。生产数据库事务、跨进程锁、尾部损坏恢复都需要额外工作。

## 崩溃后，从哪里继续？

| 重放状态 | 处理方式 |
| --- | --- |
| idle | 可以开始新 turn |
| model | 用户消息或全部工具结果已保存，可恢复模型阶段 |
| tools | 存在未记录结果的 tool call，需要确认外部执行状态 |

假如网络超时或程序崩溃时，工具可能已完成但结果还未写入日志。不能简单重放。先人工确认结果，追加匹配的结果；无法确认时记录 outcome unknown，再恢复模型阶段。模型仍可能再次提出调用，需要独立的幂等与审批策略。

## Checkpoint 与 Branch

Checkpoint 记录一个完成 turn 的日志位置，它不是文件系统快照。

```text
main:   e1 -> e2 -> e3 -> e4 [checkpoint] -> e5 -> e6
                              |
branch: e1 -> e2 -> e3 -> e4 -> b5 -> b6
```

分支复制已完成前缀到新的会话，记录父 ID 与位置，再分别写入。原会话不会被修改；外部文件与服务也不会自动回滚。

## 原练习如何验证

types.ts 定义事件；projection.ts 做纯 replay；storage.ts 负责日志写入和读取；store.ts 负责会话锁、run 与恢复；cli.ts 演示跨进程调用。

```bash
ID=$(node cli.ts new)
node cli.ts ask "$ID" '现在几点？'
CP=$(node cli.ts checkpoint "$ID" 'baseline')
node cli.ts ask "$ID" '主线方案'
CHILD=$(node cli.ts fork "$ID" "$CP")
node cli.ts show "$CHILD"
```

旧课程记录为 20 项测试通过，包括独立 CLI 进程重启。日志损坏时教学实现拒绝打开，不自动丢弃尾部；失败后先备份核查。

实践：运行同一会话的多条 CLI 命令，比较分支前后日志；构造有 tool call 但没有结果的文件，确认恢复过程不会自动重执行副作用工具。

## 配套工程与源码

[下载第 5 课完整 TypeScript 工程（ZIP）](/examples/harness-05.zip)

解压后进入 `harness-05` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>projection.ts · 81 行</summary>

```ts
import type { Entry, Projection, SessionEvent, ToolCall } from './types.ts'

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object')
  return value as Record<string, unknown>
}
function str(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Expected string')
  return value
}
function nonempty(value: unknown): string {
  const s = str(value)
  if (!s.trim()) throw new Error('Expected nonempty string')
  return s
}
function call(value: unknown): ToolCall {
  const c = record(value)
  return { id: nonempty(c.id), name: nonempty(c.name), arguments: str(c.arguments) }
}
// Validate unknown data from disk or JS callers, then copy only supported fields.
export function parseEvent(value: unknown): SessionEvent {
  const e = record(value)
  switch (e.type) {
    case 'user': return { type: 'user', text: str(e.text) }
    case 'assistant': {
      if (e.toolCalls !== undefined && !Array.isArray(e.toolCalls)) throw new Error('Invalid toolCalls')
      return { type: 'assistant', text: str(e.text), ...(e.toolCalls === undefined ? {} : { toolCalls: e.toolCalls.map(call) }) }
    }
    case 'tool-result': {
      if (e.outcome !== undefined && e.outcome !== 'unknown') throw new Error('Invalid outcome')
      return { type: 'tool-result', toolCallId: nonempty(e.toolCallId), name: nonempty(e.name), content: str(e.content), ...(e.outcome === 'unknown' ? { outcome: 'unknown' as const } : {}) }
    }
    case 'checkpoint': return { type: 'checkpoint', label: nonempty(e.label) }
    default: throw new Error('Unknown event type')
  }
}
export function parseEntry(value: unknown): Entry {
  const e = record(value)
  if (typeof e.seq !== 'number' || !Number.isSafeInteger(e.seq) || e.seq < 1) throw new Error('Invalid seq')
  if (typeof e.ts !== 'number' || !Number.isSafeInteger(e.ts) || e.ts < 0) throw new Error('Invalid ts')
  return { ...parseEvent(e), seq: e.seq, ts: e.ts }
}

// Pure projection: no disk, model or tool calls. Replaying is not re-execution.
export function replay(entries: readonly Entry[]): Projection {
  const state: Projection = { phase: 'idle', messages: [], pending: [], checkpoints: [] }
  for (const [i, raw] of entries.entries()) {
    const e = parseEntry(raw)
    if (e.seq !== i + 1) throw new Error('Non-contiguous sequence')
    switch (e.type) {
      case 'user':
        if (state.phase !== 'idle') throw new Error('Previous turn incomplete')
        state.messages.push({ role: 'user', content: e.text })
        state.phase = 'model'
        break
      case 'assistant': {
        if (state.phase !== 'model') throw new Error('Assistant not expected')
        const calls = e.toolCalls ?? []
        if (new Set(calls.map(c => c.id)).size !== calls.length) throw new Error('Duplicate tool call id')
        state.messages.push({ role: 'assistant', content: e.text, ...(calls.length ? { toolCalls: structuredClone(calls) } : {}) })
        state.pending = calls
        state.phase = calls.length ? 'tools' : 'idle'
        break
      }
      case 'tool-result': {
        const next = state.pending[0]
        if (state.phase !== 'tools' || !next || next.id !== e.toolCallId || next.name !== e.name) throw new Error('Unexpected tool result (expected next pending call)')
        const content = e.outcome === 'unknown' ? `[OUTCOME_UNKNOWN: do not retry automatically] ${e.content}` : e.content
        state.messages.push({ role: 'tool', toolCallId: e.toolCallId, content })
        state.pending.shift()
        state.phase = state.pending.length ? 'tools' : 'model'
        break
      }
      case 'checkpoint':
        if (state.phase !== 'idle') throw new Error('Checkpoint requires completed turn')
        state.checkpoints.push({ seq: e.seq, label: e.label })
        break
    }
  }
  return state
}
```

</details>

<details><summary>store.ts · 108 行</summary>

```ts
import { randomUUID } from 'node:crypto'
import { JsonlStorage } from './storage.ts'
import { parseEvent, replay } from './projection.ts'
import type { Entry, Execute, Header, Model, SessionEvent, ToolCall } from './types.ts'

class Mutex {
  private tail: Promise<void> = Promise.resolve()
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.tail.then(work)
    this.tail = result.then(() => {}, () => {}) // a rejected task does not poison the queue
    return result
  }
}
type Stored = { header: Header; entries: Entry[]; lock: Mutex; poisoned: boolean }
export class SessionStore {
  private storage: JsonlStorage
  private sessions = new Map<string, Stored>()
  private constructor(storage: JsonlStorage) { this.storage = storage }
  // Contract: one active Store/writer per directory; no cross-process lock.
  static async open(root: string) {
    const storage = new JsonlStorage(root)
    const store = new SessionStore(storage)
    for (const { header, entries } of await storage.loadAll()) {
      store.sessions.set(header.id, { header, entries, lock: new Mutex(), poisoned: false })
    }
    return store
  }
  private get(id: string): Stored {
    const session = this.sessions.get(id)
    if (!session) throw new Error('Unknown session')
    return session
  }
  private async createFrom(entries: Entry[], parent?: Header['parent']) {
    const header: Header = { kind: 'session', version: 1, id: randomUUID(), ...(parent ? { parent } : {}) }
    await this.storage.create(header, entries)
    this.sessions.set(header.id, { header, entries, lock: new Mutex(), poisoned: false })
    return header.id
  }
  create() { return this.createFrom([]) }
  ids() { return [...this.sessions.keys()] }
  private exclusive<T>(id: string, work: (s: Stored) => Promise<T>) {
    const s = this.get(id)
    return s.lock.run(async () => {
      if (s.poisoned) throw new Error('Write outcome uncertain; reopen and inspect the log')
      return work(s)
    })
  }
  private async commit(s: Stored, event: SessionEvent): Promise<Entry> {
    const entry: Entry = { ...parseEvent(event), seq: s.entries.length + 1, ts: Date.now() }
    replay([...s.entries, entry]) // validate transition before writing
    try { await this.storage.append(s.header.id, entry) }
    catch (error) { s.poisoned = true; throw error }
    s.entries.push(entry) // publish only after persistence succeeds
    return structuredClone(entry)
  }
  append(id: string, event: SessionEvent) {
    const safe = parseEvent(event) // copy before queuing
    return this.exclusive(id, s => this.commit(s, safe))
  }
  snapshot(id: string) {
    return this.exclusive(id, async s => ({ header: structuredClone(s.header), entries: structuredClone(s.entries), ...replay(s.entries) }))
  }
  checkpoint(id: string, label: string) { return this.append(id, { type: 'checkpoint', label }) }
  fork(id: string, through?: number) {
    return this.exclusive(id, async s => {
      const seq = through ?? s.entries.length
      if (!Number.isSafeInteger(seq) || seq < 0 || seq > s.entries.length) throw new Error('Invalid branch point')
      const prefix = structuredClone(s.entries.slice(0, seq))
      if (replay(prefix).phase !== 'idle') throw new Error('Branch requires completed turn')
      return this.createFrom(prefix, { id, through: seq })
    })
  }
  // Explicit operator decision: acknowledge an uncertain tool outcome without rerunning it.
  resolveUnknown(id: string, note: string) {
    return this.exclusive(id, async s => {
      if (!note.trim()) throw new Error('Recovery note required')
      const call = replay(s.entries).pending[0]
      if (!call) throw new Error('No pending tool')
      return this.commit(s, { type: 'tool-result', toolCallId: call.id, name: call.name, content: note, outcome: 'unknown' })
    })
  }
  // Lock the whole request, not just writes. Callbacks must not reenter this session's Store APIs.
  run(id: string, input: string | undefined, model: Model, execute: Execute, options: { maxSteps?: number; onDelta?: (text: string) => void; systemPrompt?: string } = {}) {
    const { maxSteps = 8, onDelta, systemPrompt = 'You are a helpful assistant.' } = options
    return this.exclusive(id, async s => {
      if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw new Error('Invalid maxSteps')
      if (input !== undefined) await this.commit(s, { type: 'user', text: input })
      else if (replay(s.entries).phase !== 'model') throw new Error('Resume requires model phase; inspect pending tools first')
      for (let step = 0; step < maxSteps; step++) {
        const state = replay(s.entries)
        if (state.phase !== 'model') throw new Error('Cannot invoke model with pending tools')
        let text = ''
        const calls: ToolCall[] = []
        for await (const chunk of model([{ role: 'system', content: systemPrompt }, ...state.messages])) {
          if (chunk.type === 'text') { text += chunk.text; onDelta?.(chunk.text) }
          else calls.push(structuredClone(chunk.call))
        }
        await this.commit(s, { type: 'assistant', text, toolCalls: calls })
        if (!calls.length) return text
        for (const call of calls) {
          const content = await execute(structuredClone(call))
          await this.commit(s, { type: 'tool-result', toolCallId: call.id, name: call.name, content })
        }
      }
      throw new Error('Step limit reached; session can resume from model phase')
    })
  }
}
```

</details>

<details><summary>demo.ts · 34 行</summary>

```ts
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionStore } from './store.ts'
import type { Model } from './types.ts'
const model: Model = async function* (messages) {
  const last = messages.at(-1)!
  if (last.role === 'tool') { yield { type: 'text', text: `时间：${last.content}` }; return }
  if (last.content.includes('几点')) { yield { type: 'tool-call', call: { id: 'call_1', name: 'get_time', arguments: '{}' } }; return }
  yield { type: 'text', text: `收到：${last.content}` }
}
const root = await mkdtemp(join(tmpdir(), 'nami05-'))
try {
  let store = await SessionStore.open(root)
  const id = await store.create()
  console.log(await store.run(id, '现在几点？', model, () => '12:00:00'))
  const cp = await store.checkpoint(id, 'before experiment')
  await store.run(id, '主线方案', model, () => '')
  // Simulated restart: abandon the first store before opening another.
  store = await SessionStore.open(root)
  const child = await store.fork(id, cp.seq)
  await store.run(child, '分支方案', model, () => '')
  for (const sid of [id, child]) {
    const s = await store.snapshot(sid)
    console.log(s.header, s.phase, s.messages)
  }
  const recovery = await store.create()
  try { await store.run(recovery, '现在几点？', model, () => { throw new Error('模拟工具执行中断') }) }
  catch (e) { console.log(String(e)) }
  store = await SessionStore.open(root)
  console.log('待确认工具:', (await store.snapshot(recovery)).pending)
  await store.resolveUnknown(recovery, '操作者未能确认执行结果，不自动重试')
  console.log('恢复:', await store.run(recovery, undefined, model, () => { throw new Error('Should not retry') }))
} finally { await rm(root, { recursive: true, force: true }) }
```

</details>

### 运行说明与实现边界

独立的 TypeScript 教学工程，不依赖第三方运行时包。Node.js >=22.18；22.16 可使用 `node --experimental-strip-types`。先阅读 types.ts → projection.ts → storage.ts → store.ts → demo.ts → test.ts。

```sh
npm run demo
npm test
npm install # 仅用于可选类型检查
npm run check
```

**跨进程持久化实验**

每次命令均启动新的 Node 进程。默认 ./sessions，或通过 SESSION_DIR 选择目录。不要同时运行两个 CLI 写入同一目录。

```sh
ID=$(node cli.ts new)
node cli.ts ask "$ID" '现在几点？'
CP=$(node cli.ts checkpoint "$ID" 'baseline')
node cli.ts ask "$ID" '主线方案'
CHILD=$(node cli.ts fork "$ID" "$CP")
node cli.ts ask "$CHILD" '分支方案'
node cli.ts show "$ID"
node cli.ts show "$CHILD"
node cli.ts list
```

`demo.ts` 在临时目录运行，结束时删除临时目录；CLI 则保留日志。每个会话一个 UUID.jsonl，第一行为版本化 header，其余每行为带 seq/ts 的事件。正常提交：校验 → 写入并 fsync → 更新内存 → 返回。每个会话一把 Promise 队列锁，锁覆盖整个 run，而不是仅覆盖 append。不同会话可以并发。回调不能重新调用同一会话的 store API（否则等待自己持有的锁）。snapshot 也排队，所以不会返回运行中的半途视图。

**恢复策略**

- idle：可以开启新 turn。
- model：已有 user 或完整 tool-result，`store.run(id, undefined, model, execute)` 从模型阶段恢复，不重复追加 user。
- tools：有 assistant toolCalls 但缺少结果。不能自动重放外部副作用。先人工查证；确认结果后可 `append` 匹配的 tool-result；无法确认则 `resolveUnknown(id, note)`，逐个处理 pending。再恢复模型阶段。新模型可能提出新的调用，真实工具运行时仍需独立审批/去重；这不是自动阻止模型重复请求的机制。
- 数据文件损坏（包括无换行的尾部）：拒绝打开，不自动截断。先备份并人工核查。写入失败使当前会话进入不可继续写入的状态；重新打开并核查磁盘。没有模拟真实断电。

**Checkpoint / Branch**

Checkpoint 是已完成 turn 的日志位置标记，不是序列化快照或文件系统快照。fork 只允许 idle 前缀，复制前缀到新文件，记录 parent.id/through；原会话不变。无工具执行重放。快照/投影返回副本。分支不会恢复外部文件系统或第三方服务。

**范围**

单个活动 Store / 单进程写入者 / 可信本地目录。没有跨进程锁、身份认证、加密、磁盘配额、目录 fsync、校验和、数据库事务、自动损坏修复或 exactly-once 工具语义。创建通过临时文件和同文件系统硬链接发布，追加使用 r+ 和显式位置写入；只在单写入者前提下保持追加语义。没有防止外部修改文件。每次提交全量 replay 便于教学，大日志需增量投影/快照。部分模型文本只在流结束后提交，恢复会重新调用模型。没有保存全部执行遥测、原始提示词、模型配置或工具定义；不能保证重现真实模型输出。工具执行错误由调用方区分普通失败与结果不确定；抛出异常保留 pending。真实工具接入第四课 Runtime 后要落实权限/取消/幂等策略。

测试：`npm test`（20 项，含独立 CLI 进程重启测试）。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
时间：12:00:00
{
  kind: 'session',
  version: 1,
  id: 'id-d5c4ae'
} idle [
  { role: 'user', content: '现在几点？' },
  { role: 'assistant', content: '', toolCalls: [ [Object] ] },
  { role: 'tool', toolCallId: 'call_1', content: '12:00:00' },
  { role: 'assistant', content: '时间：12:00:00' },
  { role: 'user', content: '主线方案' },
  { role: 'assistant', content: '收到：主线方案' }
]
{
  kind: 'session',
  version: 1,
  id: 'id-7c7018',
  parent: { id: 'id-d5c4ae', through: 5 }
} idle [
  { role: 'user', content: '现在几点？' },
  { role: 'assistant', content: '', toolCalls: [ [Object] ] },
  { role: 'tool', toolCallId: 'call_1', content: '12:00:00' },
  { role: 'assistant', content: '时间：12:00:00' },
  { role: 'user', content: '分支方案' },
  { role: 'assistant', content: '收到：分支方案' }
]
Error: 模拟工具执行中断
待确认工具: [ { id: 'call_1', name: 'get_time', arguments: '{}' } ]
恢复: 时间：[OUTCOME_UNKNOWN: do not retry automatically] 操作者未能确认执行结果，不自动重试
```

</details>
