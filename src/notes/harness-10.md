---
title: "Fiber 生命周期与异步状态机"
date: "2026-12-17"
description: "使用六状态、epoch、revision 和每 Fiber 的异步队列，实现依赖变化协调与连续配置更新。"
series: agent
shortTitle: "Fiber 生命周期"
subtitle: "Fiber Lifecycle & State Machines"
topic: deepseek-harness
lesson: 10
tags: [Cordis, Fiber, State Machine, Epoch, Hot Reload]
draft: false
---

第八、九课使用一个全局协调队列。现在假设模型插件初始化要等几秒，而日志插件不依赖模型。全局串行会让日志也无法启动。怎样让互不依赖的模块分别运行，同时防止同一个模块并发重启？

[下载第 10 课完整 TypeScript 工程（ZIP）](/examples/harness-10.zip)

## 六种状态

```text
PENDING -> LOADING -> ACTIVE
              |        |
            FAILED   UNLOADING
                       |
             +---------+---------+
          PENDING            DISPOSED
```

PENDING 等待必要依赖。LOADING 正在 setup。ACTIVE 对外提供服务。UNLOADING 清理资源，再等待下一次激活或永久销毁。FAILED 记录初始化失败。实际实现中还需处理加载中卸载、失败恢复和子插件等转移，不只靠这张简图。

## 异步加载期间连续更新配置

lifecycle-demo.ts 用两个 Promise 精确控制加载过程。entered 用来确认 A 已经开始初始化，gate 则让它停在中途。这时独立的 logger 已经可以启动，依赖 cache 的 agent 仍需等待。

在 gate 放开之前，先后提交 B 和 C。A 返回时它的目标已经过期，需要清理，B 没有机会成为稳定服务。等 C 就绪后，再单独更新到 D。观察日志里的 provider uid 和 consumer epoch，前者没有改变，后者已经改变。

<figure class="hx"><figcaption>异步加载期间连续更新配置</figcaption><div class="hx-map"><div><span>配置变化<small>B、C、D</small></span><span>依赖变化<small>服务版本</small></span></div><div><span>期望 epoch<small>记录最新目标</small></span></div><div><span>加载中<small>等待旧任务收尾</small></span><span>已运行<small>比较已应用版本</small></span></div><div><span>清理与重新激活<small>仅发布仍有效的服务</small></span></div></div><section data-scenarios="[[&quot;A 加载时连发 B、C&quot;, [&quot;A｜model 正在 loading，agent 仍是 pending。&quot;, &quot;logger｜不依赖 cache，已经 active。&quot;, &quot;更新 B、C｜此时 A 还没结束，目标已改为 C。&quot;, &quot;打开 gate｜清理过期的 A。&quot;, &quot;启动 C｜agent sees C，provider uid 仍为 1。&quot;, &quot;稳定｜consumer epoch = 0|1:2。&quot;]], [&quot;C 更新为 D&quot;, [&quot;C｜agent 正在使用 C。&quot;, &quot;下线｜消费者先执行 cleanup agent C。&quot;, &quot;释放｜cleanup model C。&quot;, &quot;提供 D｜同一 provider 再次激活。&quot;, &quot;恢复｜agent sees D，consumer epoch = 0|1:3。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">A 加载时连发 B、C</button><button type="button">C 更新为 D</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## epoch 表示期望的组合

只记录插件状态还不够。模型 A 替换成 B 时，主循环可能仍显示 ACTIVE，却持有旧服务。

教学版将配置版本、提供者 UID 与服务 revision 组合成期望 epoch；appliedEpoch 表示当前实际运行的组合。每次重新注册服务都增加 revision，即使 provider UID 不变也能识别新旧。

```text
desired = configVersion | providerUID:revision
applied = current activation's epoch
desired != applied -> reconcile
```

缺失依赖时 desired 标为不可激活。配置对象按引用传递，调用 update 后不要原地偷偷修改对象；配置输入需要运行时验证。

## 每个 Fiber 一条协调任务

每次依赖或配置变化通过 kick 唤醒 Fiber，自身维护独立 inertia Promise。dirty 表示又有变化；已有任务就不并发启动第二条，而是待本轮结束后继续检查。

```js
// 示意：在一个 Fiber 内串行协调，多个 Fiber 可以独立运行
function kick() {
  dirty = true
  if (running) return
  running = drainChanges()
}
async function drainChanges() {
  try {
    while (dirty) {
      dirty = false
      await reconcileLatestDesiredState()
    }
  } finally { running = null }
}
```

真实实现须处理初始化异常、异步唤醒与 Promise 生命周期，不能仅凭这个简化段落应付所有竞态。

连续配置 A → B → C 可能合并，只保证最终收敛到 C，不保证 B 一定启动。这对于快速编辑配置是重要的语义。

## 如何安全替换 Provider

停止向新消费者暴露旧服务，保留旧快照供已有依赖者清理。等待使用它的消费者及子插件停止后，才释放 provider 本地资源。完成后重新加载消费者并绑定新 epoch。

如果 setup 或 cleanup 不 settle，卸载可能一直等待；依赖环也需要处理。本课没有强制取消能力，第十一课会继续解决资源获取和请求取消。

## 文件与实验

fiber.ts：状态、kick、settle、update、restart。reflect.ts：服务记录、epoch、依赖者排空及协调。registry.ts / types.ts：配置、实例和同步 Schema 校验。

运行 npm run demo，观察慢模型初始化时独立 logger 可以启动，连续更新合并、A 与 B 热插拔。原代码有 61 项测试（48 项原有测试与 13 项新增生命周期测试）通过。

实践：为模型 setup 加入可控制的 Promise，先安排两次配置更新，再释放 Promise；断言同一 Fiber 未同时运行两次 setup，并检查最终配置和清理顺序。

## 配套工程与源码

[下载第 10 课完整 TypeScript 工程（ZIP）](/examples/harness-10.zip)

解压后进入 `harness-10` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>fiber.ts · 88 行</summary>

```ts
import type { Context } from './context.ts'
import type { Runtime } from './registry.ts'
import type { Impl } from './reflect.ts'
import type { Cleanup, SetupResult, State } from './types.ts'
export const FiberState = { PENDING: 'pending', LOADING: 'loading', ACTIVE: 'active', FAILED: 'failed', UNLOADING: 'unloading', DISPOSED: 'disposed' } as const
export const INACTIVE = '__INACTIVE__'
export class Fiber {
  readonly ctx: Context
  readonly parent: Context | null
  readonly children = new Set<Fiber>()
  readonly snapshot = new Map<string, Impl>()
  readonly provided = new Map<string, Impl>()
  readonly dependencies: readonly string[]
  readonly runtime: Runtime | null
  readonly uid: number
  state: State
  error: unknown
  closing = false
  config: unknown
  configRevision = 0
  activation = 0
  appliedEpoch = INACTIVE
  failedEpoch = INACTIVE
  inertia?: Promise<void>
  private dirty = false
  setup?: (config: unknown) => Promise<SetupResult>
  private cleanups: (() => Promise<void>)[] = []
  constructor(ctx: Context, runtime: Runtime | null, uid: number, deps: readonly string[], config?: unknown) {
    this.runtime = runtime; this.uid = uid; this.dependencies = deps; this.config = config
    this.parent = runtime ? ctx : null
    this.ctx = runtime ? ctx.extend({ fiber: this }) : ctx
    this.state = runtime ? 'pending' : 'active'
  }
  transition(state: State) {
    const old = this.state
    if (old === state) return
    this.state = state
    this.ctx.events.report('internal/status', this, old)
    this.ctx.reflect.schedule()
  }
  get name() { return this.runtime?.name ?? 'root' }
  get epoch() { return this.ctx.reflect.epoch(this) }
  // Local queue only. A pending fiber with missing dependencies is settled, not active.
  get ready(): Promise<void> { return this.settle().then(() => { if (this.state === 'failed') throw this.error }) }
  async settle(): Promise<void> { while (this.inertia) await this.inertia }
  kick(): void {
    if (this.state === 'disposed') return
    this.dirty = true
    if (this.inertia) return
    this.inertia = Promise.resolve().then(async () => {
      while (this.dirty) {
        this.dirty = false
        await this.ctx.reflect.reconcile(this)
      }
    }).finally(() => {
      this.inertia = undefined
      if (this.dirty) this.kick()
    })
  }
  assertOpen() { if (this.closing || !['loading', 'active'].includes(this.state)) throw new Error('inactive context') }
  track(cleanup: Cleanup): () => Promise<void> {
    let task: Promise<void> | undefined
    const off = () => task ??= Promise.resolve().then(cleanup)
    this.cleanups.push(off); return off
  }
  effect(setup: () => Cleanup | void) {
    this.assertOpen(); const off = setup()
    if (off === undefined) return async () => {}
    if (typeof off !== 'function') throw new TypeError('invalid effect')
    return this.track(off)
  }
  async release(): Promise<void> {
    const errors: unknown[] = []
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      try { await cleanup() } catch (e) { errors.push(e) }
    }
    if (errors.length) throw new AggregateError(errors, 'cleanup failed')
  }
  dispose(): Promise<void> { this.closing = true; this.ctx.reflect.schedule(); return this.settle() }
  update(config: unknown): Promise<void> {
    if (!this.runtime || this.closing || this.state === 'disposed') throw new Error('cannot update inactive fiber')
    this.config = config; return this.restart()
  }
  restart(): Promise<void> {
    if (!this.runtime || this.closing || this.state === 'disposed') throw new Error('cannot restart inactive fiber')
    this.configRevision++; this.ctx.reflect.schedule(); return this.ready
  }
}
```

</details>

<details><summary>lifecycle-demo.ts · 27 行</summary>

```ts
import { Context } from './index.ts'
import './services.ts'
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
const app = new Context()
app.on('internal/status', (f, old) => console.log(`${f.name}#${f.uid}: ${old} -> ${f.state}`))
const entered = deferred(), gate = deferred()
const provider = app.plugin({name:'model', async apply(ctx: Context, config: string) {
  console.log('setup model', config)
  ctx.provide('cache', config)
  if (config === 'A') { entered.resolve(); await gate.promise }
  return () => { console.log('cleanup model', config) }
}}, 'A')
const consumer = app.plugin({name:'agent', inject:['cache'], apply(ctx) {
  console.log('agent sees', ctx.cache)
  return () => { console.log('cleanup agent', ctx.cache) }
}})
await entered.promise
const logger = app.plugin({name:'logger', apply() { console.log('independent logger ready') }})
await logger.ready
console.log('while model waits:', provider.state, consumer.state, logger.state)
const u1 = provider.update('B'), u2 = provider.update('C')
gate.resolve()
await Promise.all([u1,u2]); await app.flush()
console.log('after updates:', app.cache, 'provider uid:', provider.uid, 'consumer epoch:', consumer.appliedEpoch)
await provider.update('D'); await app.flush()
console.log('after hot reload:', app.cache, 'provider uid:', provider.uid, 'consumer epoch:', consumer.appliedEpoch)
await app.dispose()
```

</details>

### 运行说明与实现边界

在 Lesson 09 的代码上修改，不依赖真实模型或第三方运行时库。

**运行**

Node.js >=22.18：

```sh
npm run demo          # per-Fiber、连续配置更新、热插拔
npm run demo:di       # 第八课
npm run demo:events   # 第九课
npm test              # 61 项运行测试
npm install           # 可选，仅用于类型检查
npm run check
```

Node 22.16 可使用 `node --experimental-strip-types lifecycle-demo.ts` 和
`node --experimental-strip-types --test test.ts events-test.ts lifecycle-test.ts`。
验证环境：Node 22.16.0、TypeScript 5.8.3（本地已有 Node 类型定义）。

**阅读顺序**

1. `fiber.ts`：六种状态、局部 `inertia`、`kick`、`settle`、`update`、`restart`。
2. `reflect.ts`：服务表、期望 epoch、快照、独立协调、加载、卸载及依赖者排空。
3. `registry.ts` / `types.ts`：配置传递、同步 Standard Schema 校验、插件实例创建。
4. `lifecycle-demo.ts`：独立 logger 不被慢模型阻塞，A→B→C 合并更新，C→D 热重启。
5. `lifecycle-test.ts`：13 项新增测试；`test.ts` / `events-test.ts` 保留前两课 48 项回归测试。

**使用语义**

- `fiber.ready` 等待当前 Fiber 队列稳定；FAILED 时拒绝。依赖缺失时可能得到 PENDING，不表示最终 ACTIVE。`app.flush()` 等整个应用的当前任务稳定，不保证所有插件 ACTIVE。
- `fiber.update(config)` 修改期望配置并增加版本；`restart()` 使用现有配置增加版本。多个更新可合并，返回 Promise 等待本 Fiber 稳定，不保证每个中间配置都实际执行。配置对象按引用传递，调用方不要在提交后就地修改。update 接收 unknown，需运行时校验；`Config` 支持同步 Standard Schema 最小接口。
- `epoch` 是期望组合：配置版本 `|` 提供者 UID 与服务注册 revision；`appliedEpoch` 是本轮启动的组合。依赖缺失为 `__INACTIVE__`。每次注册服务分配新 revision，即使提供者 UID 未变也能区分新旧服务。
- `kick()` 只安排当前 Fiber 的任务；`dirty` 合并变化；`inertia` 未完成时不另开同一 Fiber 的任务。容器的 `schedule()` 广播唤醒，不等待所有插件。`flush()` 只用作外部同步屏障。
- Provider 下线时先停止暴露新服务，保留旧快照，等待仍持有旧 Impl 的消费者（包括 LOADING）和子插件清理，再清理自己的资源。消费者重新加载前清空旧快照。
- 原有一项 locator 回归测试新增 `await provider.ready`：没有声明依赖的插件不应假定先安装的模块已就绪。

**限制与差异**

不是完整 Cordis 或真实 DeepSeek Harness 的兼容替代品。Mini Harness 原版使用数字状态、提供者 UID epoch、`_setEpoch` / `_reload` / `_unload` 和 thenable Fiber；教学版使用字符串状态、服务 revision + 配置版本、dirty loop、显式 `.ready`，依赖快照只支持显式注入。根 dispose 是永久关闭（原版根 dispose 调 restart）。教学版保留第九课 typed events、单次 next 防护与同步 effect，串行清理本地资源；原版支持异步 effect 并并发等待清理。本实现没有完整作用域、事件事务、异步 Effect、请求排空、强制取消、配置深拷贝、复杂循环依赖诊断或生产级安全隔离。服务只对 ACTIVE 提供者开放；监听器仍在 setup 时注册，不保证等 ACTIVE 才被事件调用。初始化与清理必须最终 settle；不要在自己的 setup/cleanup 中 await 自己的 ready/dispose 或 app.flush，也不要等待必须依赖自己 ACTIVE 才能完成的工作。仅测试正常无环依赖及部分竞态，不证明任意用户回调不会死锁。清理异常会记录但不能保证外部资源实际释放；失败不无限自动重试同一 epoch，更新配置或 restart 可重试。

**实际测试结果**

61/61 运行测试通过，严格类型检查及继承的 10 项编译期反例检查通过；三个 demo 已离线运行。没有联调真实 LLM 或与原版进行兼容性测试。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
model#1: pending -> loading
setup model A
logger#3: pending -> loading
independent logger ready
logger#3: loading -> active
while model waits: loading pending active
model#1: loading -> unloading
cleanup model A
model#1: unloading -> pending
model#1: pending -> loading
setup model C
model#1: loading -> active
agent#2: pending -> loading
agent sees C
agent#2: loading -> active
after updates: C provider uid: 1 consumer epoch: 0|1:2
model#1: active -> unloading
agent#2: active -> unloading
cleanup agent C
agent#2: unloading -> pending
cleanup model C
model#1: unloading -> pending
model#1: pending -> loading
setup model D
model#1: loading -> active
agent#2: pending -> loading
agent sees D
agent#2: loading -> active
after hot reload: D provider uid: 1 consumer epoch: 0|1:3
root#0: active -> unloading
model#1: active -> unloading
agent#2: active -> unloading
logger#3: active -> unloading
cleanup agent D
logger#3: unloading -> disposed
agent#2: unloading -> disposed
cleanup model D
model#1: unloading -> disposed
```

</details>
