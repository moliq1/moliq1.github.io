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

[下载第 10 课完整 TypeScript 工程（ZIP）](/examples/harness-10.zip) · [GitHub 完整实战源码](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-10)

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

## PENDING 到 DISPOSED：状态与期望状态

| 状态 | 含义 | 典型后续 |
| --- | --- | --- |
| PENDING | 等待依赖或配置符合要求 | LOADING，DISPOSED |
| LOADING | 当前 activation 正在初始化 | ACTIVE，FAILED，UNLOADING |
| ACTIVE | 依赖快照稳定、可以服务 | UNLOADING |
| FAILED | 本次初始化失败，错误保留 | 配置更新或 restart 后重试 |
| UNLOADING | 排空依赖者、子树、清理本地资源 | PENDING，DISPOSED |
| DISPOSED | 永久卸载 | 不能再次激活 |

状态是事实，epoch 是当前期望组合。仅比较状态无法判断 ACTIVE 插件绑定的是模型 A 还是 B。将 configVersion 与 provider UID、注册 revision 组合，当依赖缺失标记 __INACTIVE__，重新注册时 revision 增长，异步初始化返回后检查目标是否已经改变。

### Promise 微任务与异步竞态

JavaScript 并不是同时执行多个普通同步函数；但每次 await 都会将后续安排到微任务，期间其他更新可以发生。用可控 Promise 让加载 A 等待，在 A await 后调用 update(B)、update(C)，如果不验证 epoch，A 可能迟到覆盖 C。每 Fiber 的 inertia Promise 防止同一 Fiber 同时执行两个协调任务，dirty flag 接收等待期间的新变化；循环直到期望与实际一致。

容器广播 schedule 只唤醒，不阻塞独立插件初始化；app.flush 作为外部屏障检查当前工作稳定。fiber.ready 稳定可能是 PENDING，FAILED 时拒绝。不要在 setup 中 await 自己 ready 或全局 flush。Standard Schema 的同步最小接口可在 update 时校验配置，但对象仍按引用传递，更新后不能偷偷原地修改。

## 依赖热插拔与失败重试

provider 先撤下对新的 lookup 暴露，旧消费者（包括 LOADING）则仍保留旧 Impl 来完成清理。依赖者、子节点都退出后，provider 再卸载本地资源。重新启动后 consumer 的 appliedEpoch 捕获新快照。相同失败 epoch 不无限重试；显式 restart 或新的配置版本可以重试。

对照上游 Cordis：fiber.ts 中的 _setEpoch、_reload、_unload、thenable Fiber；reflect.ts 服务快照；registry.ts 插件配置。本课使用字符串状态、revision + configVersion、显式 ready 和 dirty loop，刻意不是逐行为复刻。

## 动手实验

在 lifecycle-demo.ts 使用 entered/gate Promise 复现 A→B→C；在 gate 释放之前检查 logger ACTIVE、Agent PENDING。记录每次 setup/cleanup 次数和 epoch，证明 B 可以被合并，C 最终生效。用抛错的 setup 验证 FAILED，修改配置后 restart；尝试在 LOADING 时 dispose，观察迟到初始化不会成为稳定服务。这一阶段不提供强制取消，下一课解决异步资源归属。

<figure class="hx"><figcaption>异步状态机与 Epoch</figcaption><div class="hx-map"><div><span>desired epoch<small>配置 + 依赖</small></span></div><div><span>inertia<small>per-Fiber 队列</small></span></div><div><span>applied epoch<small>当前运行组合</small></span></div></div><section data-scenarios="[[&quot;连续配置更新&quot;, [&quot;步骤 1｜LOADING A：await gate&quot;, &quot;步骤 2｜update B：dirty&quot;, &quot;步骤 3｜update C：dirty，B 被合并&quot;, &quot;步骤 4｜A 迟到，发现 epoch 变化，清理 A&quot;, &quot;步骤 5｜LOADING C → ACTIVE C&quot;]], [&quot;失败重试&quot;, [&quot;步骤 1｜LOADING A&quot;, &quot;步骤 2｜初始化抛错，FAILED&quot;, &quot;步骤 3｜相同 epoch 不无限重试&quot;, &quot;步骤 4｜update 或 restart，目标刷新&quot;, &quot;步骤 5｜初始化成功 → ACTIVE&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">连续配置更新</button><button type="button">失败重试</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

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


### 补充源码：其余核心实现

以下是工程中的实际文件，可展开逐个阅读；自动化测试与配置在 GitHub 仓库及 ZIP 中完整保留。

<details><summary>reflect.ts · 119 行</summary>

```ts
import type { Context } from './context.ts'
import { INACTIVE, type Fiber } from './fiber.ts'
export type Impl = { name: string; value: unknown; fiber: Fiber; revision: number; retiring: boolean }
// Each fiber owns a queue. The container only resolves dependencies and wakes queues.
export class ServiceContainer {
  private store = new Map<string, Impl>()
  private revision = 0
  readonly root: Context
  readonly errors: unknown[] = []
  constructor(root: Context) { this.root = root }
  getImpl(name: string): Impl | undefined {
    const impl = this.store.get(name)
    return impl && !impl.retiring && !impl.fiber.closing && impl.fiber.state === 'active' ? impl : undefined
  }
  get(name: string): unknown { return this.getImpl(name)?.value }
  lookup(fiber: Fiber, name: string): unknown {
    if (!fiber.runtime) return this.get(name)
    const impl = fiber.snapshot.get(name)
    if (impl) return impl.value
    if (fiber.dependencies.includes(name)) throw new Error(`inactive dependency: ${name}`)
    throw new Error(`service ${name} requires inject`)
  }
  provide(fiber: Fiber, name: string, value: unknown): () => void {
    fiber.assertOpen()
    if (!name || name in this.root || name === 'then' || name === 'pluginName' || name.startsWith('_')) throw new Error(`reserved service: ${name}`)
    if (this.store.has(name)) throw new Error(`duplicate service: ${name}`)
    if (fiber.dependencies.includes(name)) throw new Error(`cannot provide own dependency: ${name}`)
    const impl: Impl = { name, value, fiber, revision: ++this.revision, retiring: false }
    this.store.set(name, impl); fiber.provided.set(name, impl); fiber.snapshot.set(name, impl)
    if (fiber.state === 'active') this.root.events.report('internal/service', name, value)
    this.schedule()
    return () => { if (this.store.get(name) === impl) { impl.retiring = true; this.schedule() } }
  }
  private fibers(): Fiber[] { return this.root.registry.values().flatMap(r => [...r.fibers]) }
  private all(): Fiber[] { return [this.root.fiber, ...this.fibers()] }
  missing(fiber: Fiber): string[] { return fiber.dependencies.filter(n => !this.getImpl(n)) }
  epoch(f: Fiber): string {
    if (f.closing || f.state === 'disposed') return INACTIVE
    if (!f.runtime) return ''
    const parent = f.parent!.fiber
    if (parent.closing || !['loading', 'active'].includes(parent.state)) return INACTIVE
    const impls = f.dependencies.map(n => this.getImpl(n))
    if (impls.some(i => !i)) return INACTIVE
    return `${f.configRevision}|${impls.map(i => `${i!.fiber.uid}:${i!.revision}`).join(',')}`
  }
  // Capture actual consumers of a retiring implementation, including LOADING consumers.
  private async drain(impls: Impl[]) {
    const affected = this.fibers().filter(f => impls.some(i => f !== i.fiber && f.dependencies.includes(i.name) && f.snapshot.get(i.name) === i))
    for (const f of affected) f.kick()
    await Promise.all(affected.map(f => f.settle()))
  }
  private remove(impl: Impl) {
    if (this.store.get(impl.name) === impl) { this.store.delete(impl.name); this.root.events.report('internal/service', impl.name, undefined) }
    if (impl.fiber.provided.get(impl.name) === impl) impl.fiber.provided.delete(impl.name)
    if (impl.fiber.snapshot.get(impl.name) === impl) impl.fiber.snapshot.delete(impl.name)
  }
  private async withdraw(impl: Impl) {
    impl.retiring = true; this.schedule()
    await this.drain([impl]); this.remove(impl); this.schedule()
  }
  private async stop(f: Fiber, failure = false, failureEpoch = f.appliedEpoch) {
    f.transition('unloading')
    const provided = [...f.provided.values()]
    for (const impl of provided) impl.retiring = true
    const children = [...f.children].reverse()
    for (const child of children) child.closing = true
    this.schedule()
    // Keep all old snapshots until dependents and children have finished cleanup.
    await Promise.all(children.map(child => child.settle()))
    await this.drain(provided)
    try { await f.release() } catch (e) { this.errors.push(e); f.error = e; failure = true }
    for (const impl of provided) this.remove(impl)
    f.snapshot.clear(); f.appliedEpoch = INACTIVE
    if (f.closing) { f.transition('disposed'); this.root.registry.detach(f) }
    else if (failure) { f.failedEpoch = failureEpoch; f.transition('failed') }
    else f.transition('pending')
  }
  private async start(f: Fiber, epoch: string) {
    f.snapshot.clear()
    for (const name of f.dependencies) f.snapshot.set(name, this.getImpl(name)!)
    const config = f.config
    f.appliedEpoch = epoch; f.activation++; f.error = undefined
    f.transition('loading')
    try {
      // Yield once so an invalidation before setup can skip stale work.
      await Promise.resolve()
      if (f.epoch !== epoch) { await this.stop(f); return }
      const cleanup = await f.setup!(config)
      if (typeof cleanup === 'function') f.track(cleanup)
      else if (cleanup !== undefined) throw new TypeError('invalid plugin return value')
    } catch (e) { f.error = e; this.errors.push(e); await this.stop(f, true, epoch); return }
    if (f.epoch !== epoch) { await this.stop(f); return }
    f.transition('active')
    for (const impl of f.provided.values()) if (!impl.retiring) this.root.events.report('internal/service', impl.name, impl.value)
  }
  async reconcile(f: Fiber) {
    // Only called from this fiber's own inertia task.
    if (f.state === 'disposed') return
    if (f.closing) { await this.stop(f); return }
    if (f.runtime && f.state === 'active' && f.epoch !== f.appliedEpoch) { await this.stop(f); return }
    const retiring = [...f.provided.values()].find(i => i.retiring)
    if (retiring) { await this.withdraw(retiring); return }
    if (!f.runtime) return
    const desired = f.epoch
    if (desired === INACTIVE) return
    if (f.state === 'failed' && desired === f.failedEpoch) return
    if (f.state === 'pending' || f.state === 'failed') await this.start(f, desired)
  }
  // Broad wakeup for teaching; can replace with reverse dependency index.
  schedule(): void { for (const f of this.all()) f.kick() }
  async flush(): Promise<void> {
    this.schedule()
    while (true) {
      const tasks = this.all().flatMap(f => f.inertia ? [f.inertia] : [])
      if (!tasks.length) return
      await Promise.all(tasks)
    }
  }
}
```

</details>

<details><summary>registry.ts · 59 行</summary>

```ts
import type { Context } from './context.ts'
import { Fiber } from './fiber.ts'
import { init, resolveInject, type Plugin, type PluginInstance, type SetupResult } from './types.ts'
export type Runtime = { name: string; callback: Function; fibers: Set<Fiber> }
export class Registry {
  private entries = new Map<Function, Runtime>()
  private counter = 0
  resolve<C>(plugin: Plugin<C>): Function {
    if (typeof plugin === 'function') return plugin
    if (plugin && typeof plugin === 'object' && typeof plugin.apply === 'function') return plugin.apply
    throw new TypeError('invalid plugin')
  }
  get<C>(plugin: Plugin<C>): Runtime | undefined { return this.entries.get(this.resolve(plugin)) }
  values(): Runtime[] { return [...this.entries.values()] }
  mount<C>(ctx: Context, plugin: Plugin<C>, config: C): Fiber {
    ctx.fiber.assertOpen()
    const callback = this.resolve(plugin)
    let runtime = this.entries.get(callback)
    if (!runtime) {
      runtime = { name: plugin.name || callback.name || 'anonymous', callback, fibers: new Set() }
      this.entries.set(callback, runtime)
    }
    const fiber = new Fiber(ctx, runtime, ++this.counter, resolveInject(plugin.inject), config)
    runtime.fibers.add(fiber)
    ctx.fiber.children.add(fiber)
    fiber.setup = async (config) => {
      if (plugin.Config) {
        const result = plugin.Config['~standard'].validate(config)
        if ('then' in result) throw new TypeError('async config validation is not supported')
        if (result.issues) throw new TypeError('invalid config: ' + result.issues.map(i => i.message).join('; '))
        config = result.value
      }
      // Native ES classes only; normal functions must be called, not constructed.
      if (/^class\s/.test(Function.prototype.toString.call(callback))) {
        const instance = Reflect.construct(callback, [fiber.ctx, config]) as PluginInstance
        return instance[init]?.()
      }
      return Reflect.apply(callback, undefined, [fiber.ctx, config]) as SetupResult | Promise<SetupResult>
    }
    ctx.events.report('internal/plugin', fiber, 'mount')
    ctx.reflect.schedule()
    return fiber
  }
  detach(fiber: Fiber) {
    const runtime = fiber.runtime
    if (!runtime) return
    runtime.fibers.delete(fiber)
    fiber.ctx.events.report('internal/plugin', fiber, 'detach')
    fiber.parent!.fiber.children.delete(fiber)
    if (!runtime.fibers.size && this.entries.get(runtime.callback) === runtime) this.entries.delete(runtime.callback)
  }
  async delete<C>(plugin: Plugin<C>): Promise<void> {
    const runtime = this.get(plugin)
    if (!runtime) return
    const results = await Promise.allSettled([...runtime.fibers].map(f => f.dispose()))
    const errors = results.flatMap(r => r.status === 'rejected' ? [r.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'plugin disposal failed')
  }
}
```

</details>

<details><summary>types.ts · 14 行</summary>

```ts
import type { Context } from './context.ts'
export type Cleanup = () => void | Promise<void>
export type SetupResult = void | Cleanup
export const init = Symbol('plugin.init')
export type PluginInstance = { [init]?: () => SetupResult | Promise<SetupResult> }
export type Inject = readonly string[] | Readonly<Record<string, unknown>>
export type StandardSchema<C = unknown> = { '~standard': { validate(value: unknown): { value: C; issues?: undefined } | { issues: readonly { message: string }[] } } }
type Meta = { name?: string; inject?: Inject; Config?: StandardSchema }
export type FunctionPlugin<C> = ((ctx: Context, config: C) => SetupResult | Promise<SetupResult>) & Meta
export type ClassPlugin<C> = (new (ctx: Context, config: C) => object) & Meta
export type ObjectPlugin<C> = Meta & { apply: FunctionPlugin<C>; call?: never }
export type Plugin<C = undefined> = FunctionPlugin<C> | ClassPlugin<C> | ObjectPlugin<C>
export type State = 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | 'disposed'
export function resolveInject(input?: Inject): string[] { return [...new Set(Array.isArray(input) ? input : Object.keys(input ?? {}))] }
```

</details>

<details><summary>context.ts · 56 行</summary>

```ts
import { EventBus, type EventName, type MiddlewareName, type Listener, type EventOptions, type CallArgs, type WaterfallTail, type MiddlewareResult, type ThisArg } from './events.ts'
import { Registry } from './registry.ts'
import { Fiber } from './fiber.ts'
import { ServiceContainer } from './reflect.ts'
import type { Cleanup, Inject, Plugin, FunctionPlugin } from './types.ts'
// Extend this interface from service modules.
export interface Services {}
export class Context {
  declare readonly root: Context
  declare readonly registry: Registry
  declare readonly fiber: Fiber
  declare readonly reflect: ServiceContainer
  declare readonly events: EventBus
  constructor() {
    const self = new Proxy(this, {
      get(target, prop, receiver) {
        if (Reflect.has(target, prop) || typeof prop !== 'string' || prop === 'then' || prop.startsWith('_')) return Reflect.get(target, prop, receiver)
        const ctx = receiver as Context
        if (prop === 'pluginName') return ctx.fiber.name
        return target.reflect.lookup(ctx.fiber, prop)
      },
    })
    Object.defineProperties(this, {
      root: { value: self }, events: { value: new EventBus() }, registry: { value: new Registry() },
      reflect: { value: new ServiceContainer(self) }, fiber: { value: new Fiber(self, null, 0, []) },
    })
    return self
  }
  extend<M extends object = Record<never, never>>(meta: M = {} as M): this & M {
    const child = Object.create(this) as this & M
    for (const key of Reflect.ownKeys(meta)) Object.defineProperty(child, key, Reflect.getOwnPropertyDescriptor(meta, key)!)
    return child
  }
  plugin(plugin: Plugin<undefined>): Fiber
  plugin<C>(plugin: Plugin<C>, config: C): Fiber
  plugin<C>(plugin: Plugin<C>, config?: C): Fiber { return this.registry.mount(this, plugin, config as C) }
  inject(deps: Inject, callback: FunctionPlugin<undefined>): Fiber { return this.plugin({ inject: deps, apply: callback }) }
  provide<K extends string>(name: K, value: NoInfer<K> extends keyof Services ? Services[NoInfer<K>] : unknown): () => void {
    return this.reflect.provide(this.fiber, name, value)
  }
  get<K extends keyof Services & string>(name: K): Services[K] | undefined
  get(name: string): unknown
  get(name: string): unknown { return this.reflect.get(name) }
  effect(setup: () => Cleanup | void) { return this.fiber.effect(setup) }
  on<K extends EventName | MiddlewareName>(name: K, listener: Listener<NoInfer<K>>, options?: boolean | EventOptions) { return this.events.on<K>(this, name, listener, options) }
  emit<K extends EventName>(...args: CallArgs<K>) { return this.events.emit<K>(...args) }
  parallel<K extends EventName>(...args: CallArgs<K>) { return this.events.parallel<K>(...args) }
  serial<K extends EventName>(...args: CallArgs<K>) { return this.events.serial<K>(...args) }
  bail<K extends EventName>(...args: CallArgs<K>) { return this.events.bail<K>(...args) }
  waterfall<K extends MiddlewareName>(name: K, ...args: WaterfallTail<NoInfer<K>>): MiddlewareResult<K>
  waterfall<K extends MiddlewareName>(thisArg: ThisArg, name: K, ...args: WaterfallTail<NoInfer<K>>): MiddlewareResult<K>
  waterfall(...args: unknown[]): unknown { return Reflect.apply(this.events.waterfall, this.events, args) }
  flush() { return this.reflect.flush() }
  dispose() { return this.fiber.dispose() }
}
export interface Context extends Services { readonly pluginName: string }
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


## 完整工程运行指南

<details><summary>展开原实战工程 README（已统一项目命名）</summary>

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

不是完整 Cordis 或真实 DeepSeek Harness 的兼容替代品。上游 Cordis使用数字状态、提供者 UID epoch、`_setEpoch` / `_reload` / `_unload` 和 thenable Fiber；教学版使用字符串状态、服务 revision + 配置版本、dirty loop、显式 `.ready`，依赖快照只支持显式注入。根 dispose 是永久关闭（原版根 dispose 调 restart）。教学版保留第九课 typed events、单次 next 防护与同步 effect，串行清理本地资源；原版支持异步 effect 并并发等待清理。本实现没有完整作用域、事件事务、异步 Effect、请求排空、强制取消、配置深拷贝、复杂循环依赖诊断或生产级安全隔离。服务只对 ACTIVE 提供者开放；监听器仍在 setup 时注册，不保证等 ACTIVE 才被事件调用。初始化与清理必须最终 settle；不要在自己的 setup/cleanup 中 await 自己的 ready/dispose 或 app.flush，也不要等待必须依赖自己 ACTIVE 才能完成的工作。仅测试正常无环依赖及部分竞态，不证明任意用户回调不会死锁。清理异常会记录但不能保证外部资源实际释放；失败不无限自动重试同一 epoch，更新配置或 restart 可重试。

**源码参考**

- packages/cordis/src/fiber.ts
- packages/cordis/src/reflect.ts
- packages/cordis/src/registry.ts
- docs/03-fiber.md

**实际测试结果**

61/61 运行测试通过，严格类型检查及继承的 10 项编译期反例检查通过；三个 demo 已离线运行。没有联调真实 LLM 或与原版进行兼容性测试。

> 上述 TXT 为原课程离线运行记录（已统一项目命名）；以当前本地重新运行的 npm test 为准。

</details>

本次重新验证：Node.js v24.24.0，`npm test` 61/61 项通过，`npm run demo` 正常退出。历课测试含回归复用；未访问真实远程模型。
