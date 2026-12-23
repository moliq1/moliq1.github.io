---
title: "Effect、资源作用域与取消"
date: "2026-12-17"
description: "将定时器、异步连接、后台任务绑定到一次激活，通过 AbortSignal、LIFO 和 join 处理清理竞态。"
series: agent
shortTitle: "资源作用域与取消"
subtitle: "Resource Scopes & Cancellation"
topic: deepseek-harness
lesson: 11
tags: [Cordis, Effect, ResourceScope, AbortSignal, Cancellation]
draft: false
---

一个插件加载成功后，定时器、模型连接、事件监听器和长期任务都可能继续运行。只改变状态为 DISPOSED 并不能保证资源真的释放。第十一课为每次激活增加独立 ResourceScope，把生命周期延伸到异步资源。

[下载第 11 课完整 TypeScript 工程（ZIP）](/examples/harness-11.zip) · [GitHub 完整实战源码](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-11)

## 创建与清理一起登记

最简单的 effect 是同步创建资源，并返回撤销函数。

```js
ctx.effect(() => {
  const timer = setInterval(tick, 1000)
  return () => clearInterval(timer)
})
```

资源严格来说属于一次激活而非插件定义。热重启时旧 scope 取消并释放，新激活再创建新 scope。逆序清理适合处理后获取的资源依赖先获取资源的情形。

## 资源作用域与协作取消

资源管理最容易出错的时刻，是插件已经要求退出、连接却刚刚建立。resources-demo.ts 用 gate 把获取动作卡住，先调用 dispose，再让连接成功。取消信号虽然已经发出，迟到的连接依然是真实资源，因此仍要执行它返回的清理函数。

这里有两个很像的操作。await handle 等待资源获取完成，await handle() 主动请求释放。前者读取一个可等待的句柄，后者先调用句柄。手动释放与作用域关闭可能碰到同一资源，清理必须幂等。

DisposableList 负责记录顺序，闭包保留释放所需的引用。理解 Map 与 WeakMap 时，先区分可遍历的登记表和按对象查找的关联信息。垃圾回收无法替你决定什么时候关闭连接。运行时间很长的任务通过 spawn 单独跟踪，避免一直阻塞插件的初始化。

<figure class="hx"><figcaption>资源作用域与协作取消</figcaption><div class="hx-map"><div><span>Fiber<small>一次激活</small></span></div><div><span>ResourceScope<small>登记与追踪</small></span></div><div><span>effect<small>等待获取</small></span><span>spawn<small>长期任务</small></span><span>signal<small>通知取消</small></span></div><div><span>收尾<small>等待在途工作，逆序清理</small></span></div></div><section data-scenarios="[[&quot;迟到的连接&quot;, [&quot;获取｜登记 effect，等待连接。&quot;, &quot;卸载｜signal.aborted 变为 true。&quot;, &quot;迟到｜连接仍然打开，计数变成 1。&quot;, &quot;释放｜执行迟到的清理函数。&quot;, &quot;结束｜连接 0，监听器 0。&quot;]], [&quot;后台任务&quot;, [&quot;spawn｜启动长期 worker。&quot;, &quot;ready｜插件进入 active。&quot;, &quot;dispose｜通知 worker 取消。&quot;, &quot;finally｜后台任务收尾，插件进入 disposed。&quot;]], [&quot;逆序清理&quot;, [&quot;登记｜先连接，再订阅。&quot;, &quot;释放｜unsubscribe begin&quot;, &quot;等待｜unsubscribe end&quot;, &quot;最后｜close connection，汇总清理异常。&quot;]], [&quot;超时&quot;, [&quot;启动｜将 signal 交给任务。&quot;, &quot;到期｜发出取消请求。&quot;, &quot;协作任务｜收到 AbortError 后退出。&quot;, &quot;忽略信号的任务｜调用方停止等待也不能保证任务已经停止。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">迟到的连接</button><button type="button">后台任务</button><button type="button">逆序清理</button><button type="button">超时</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 异步获取：迟到的资源

连接还在 await 时用户卸载插件。如果直接 race 一个超时 Promise 并丢弃后续结果，连接可能晚一点才建立，没有人知道如何关闭它。

```ts
const handle = ctx.effect(async signal => {
  signal.throwIfAborted()
  const resource = await acquire(signal)
  return () => resource.close()
}, 'connection')

await handle.ready
await handle()
```

这里 acquire 是教学示意。在教学接口中，ready 等待获取完成；handle() 释放，重复调用共享 Promise。即使获取过程尚未完成，也会等待并接收迟到 cleanup。加载阶段登记的 effect 必须完成，失败触发回滚。

## 后台任务与初始化不同

长期任务不应该阻塞插件激活，因此使用 spawn 来管理持续任务。例如监听消息、定时刷新或跟踪 Agent 请求。它返回包含 done、dispose、signal 的句柄。

卸载时先 abort 通知任务，随后 join 等待任务真正退出。signal 是协作式取消：任务必须观察它，任意 JS 循环和外部服务不会凭空停止。

```text
失效 -> abort
     -> 依赖者及子插件停止
     -> 等待资源获取与后台任务结束
     -> 逆序释放本地资源
     -> 聚合清理错误
```

不要在自己的清理函数里 await 自己的 dispose，或者在 setup 中等待自己的 ready/global flush。这些操作可能互相等待。

## Timeout 不等于 Kill

教学 wrapper 在截止时间发出取消信号，并等待任务结束。非合作任务可能迟迟不返回，因此不能承诺硬截止。真实生产需要进程隔离、资源限制、请求排空与外部任务状态等更强机制。

已经开始的异步回调即使所属插件重启，也可能错误访问新服务。因此应该捕获本轮 signal，在 await 后检查取消，把长期任务明确纳入 scope，而不是随手启动 detached Promise。

## 原练习的阅读路线

resources.ts 定义资源列表、ResourceScope、effect 句柄、spawn、deadline 和 withTimeout；fiber.ts 每次激活创建 scope；context.ts 暴露 ctx.signal/effect/spawn；reflect.ts 管激活屏障、回滚和依赖者优先清理。

resources-demo.ts 演示迟到资源与长期任务；resources-test.ts 使用可控 Promise 构建竞态。旧练习记录 87 项测试通过（原有 61 项，加 26 项资源测试），尚未真实模型联调。

## 实践与延伸

实践：用可控制 Promise 延迟获取模拟连接，在它完成前卸载插件，再让它返回清理函数。断言 cleanup 恰好执行一次。随后安装一个协作式循环，验证 abort 后真正退出才结束卸载。

## Effect 与 DisposableList：谁创建，谁清理

在普通应用中，addEventListener、setInterval、连接池、订阅必须分别保存引用并显式取消。Effect 将安装动作和撤销函数登记到当前 Fiber 的作用域。DisposableList 记录资源；Map/WeakMap 等映射用于查找关联信息，并不能代替主动释放。LIFO 逆序清理能够处理后创建资源依赖前一个资源的情形。

### 同步、异步 Effect 与 thenable Disposable

`ctx.effect(setup)` 可同步返回 cleanup、也可异步获取资源后返回 cleanup。句柄是 callable thenable：`await handle` 解析为普通清理函数，不会自动释放；`await handle.ready` 等待获取；`await handle()` 请求释放。若此时获取尚未结束，仍必须等待并保留后到的 cleanup。重复释放共享同一 Promise，避免关闭两次。

LOADING 时登记的异步 Effect 进入激活屏障，即使 setup 没有显式 await，也要等获取完成才能 ACTIVE；若某项失败，回滚已登记的资源。ACTIVE 后动态 Effect 失败记录诊断，不默认重启。一个 effect 内获取多项资源后在返回 cleanup 前抛错，框架无法猜出怎么回收；应拆分 Effect 或使用局部 try/finally。

## 错误隔离和资源回收顺序

Promise.allSettled 可以收集多个异步清理的错误，而不因第一项异常丢失其他结果。但资源存在依赖时，严格 LIFO 又要求逐个 await，最后抛出 AggregateError。本课实现采用后一种策略：先发布 abort、禁止新注册；依赖者和子插件清理后逆序等待本地资源；异常记录但尽力完成后续项。

上游 Cordis fiber.ts / utils.ts 的 DisposableList 与 effect、_unload 中并行清理是阅读对象；教学版额外增加独立 ResourceScope、激活屏障、共享释放 Promise、严格 LIFO 与 spawn。reflect.ts 与 events.ts 则体现服务和监听解绑的资源归属。

## AbortController、AbortSignal 和协作式超时

AbortController.abort(reason) 只通知，不是 kill。持有 signal 的任务通过 throwIfAborted、监听 abort 或把 signal 传给 fetch/定时器来响应。`ctx.spawn` 注册长期任务并在卸载时 abort + join，单独 dispose 可以只取消该任务。若它拒绝并非由 signal.reason / cause 引起，则记录错误。

`deadline(ms, parent?)` 返回 signal、close，必须 finally 关闭定时器；`withTimeout` 发出截止信号并等待真正结束。对资源获取不能只 Promise.race 后丢弃迟到结果。外部操作是否产生副作用也不能从 timeout 推知。

## 动手实验

- 用 gate 模拟慢连接，dispose 早于获取返回，记录具体 cleanup 次数。
- 登记 A、B、C 三项并让 B 清理抛错，验证仍按 C、B、A 尝试。
- 在 setup 期间登记一个未显式等待的失败 effect，观察激活失败与回滚。
- 比较 cooperative timer 与忽略 signal 的 Promise，观察 abort 已触发却尚未结束的差别。
- 热重启后检查旧 signal 已取消、新 scope 拥有新的 signal；禁止旧 detached 回调读新激活服务。

<figure class="hx"><figcaption>LIFO 与资源释放</figcaption><div class="hx-map"><div><span>ResourceScope<small>activation</small></span></div><div><span>AbortController<small>发出取消</small></span></div><div><span>DisposableList<small>LIFO + join</small></span></div></div><section data-scenarios="[[&quot;迟到资源&quot;, [&quot;步骤 1｜effect 获取连接，仍在 await&quot;, &quot;步骤 2｜scope abort，释放入口关闭&quot;, &quot;步骤 3｜等待获取 Promise 完成&quot;, &quot;步骤 4｜迟到 cleanup 登记后执行一次&quot;]], [&quot;清理失败&quot;, [&quot;步骤 1｜资源 A、B、C 顺序登记&quot;, &quot;步骤 2｜清理 C 成功&quot;, &quot;步骤 3｜清理 B 抛错，记录&quot;, &quot;步骤 4｜清理 A 仍执行&quot;, &quot;步骤 5｜聚合错误；已释放资源不再执行&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">迟到资源</button><button type="button">清理失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 配套工程与源码

[下载第 11 课完整 TypeScript 工程（ZIP）](/examples/harness-11.zip)

解压后进入 `harness-11` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>resources.ts · 136 行</summary>

```ts
import type { Cleanup } from './types.ts'
export type EffectSetup = (signal: AbortSignal) => Cleanup | void | null | PromiseLike<Cleanup | void | null>
export type Disposable = (() => Promise<void>) & PromiseLike<() => Promise<void>> & { readonly ready: Promise<void>; readonly label: string }
export type ResourceIssue = { phase: 'acquire' | 'cleanup' | 'task'; label: string; error: unknown }

// Identity is the registration, not the cleanup function. Removal releases the entry.
export class DisposableList<T> {
  private id = 0
  private entries = new Map<number, T>()
  get size() { return this.entries.size }
  push(value: T) { const id = ++this.id; this.entries.set(id, value); return () => { this.entries.delete(id) } }
  reverseSnapshot(): T[] { return [...this.entries.values()].reverse() }
}

export class ResourceScope {
  private controller = new AbortController()
  readonly signal = this.controller.signal
  private list = new DisposableList<() => Promise<void>>()
  private pending = new Set<Promise<void>>()
  private acquisitionErrors: unknown[] = []
  private cleanupErrors: unknown[] = []
  private closing = false
  private releaseTask?: Promise<void>
  private reporter: (issue: ResourceIssue) => void
  readonly diagnosticErrors: unknown[] = []
  constructor(report: (issue: ResourceIssue) => void = () => {}) { this.reporter = report }
  private report(issue: ResourceIssue) { try { this.reporter(issue) } catch (e) { this.diagnosticErrors.push(e) } }
  get size() { return this.list.size }
  abort(reason: unknown = new DOMException('activation invalidated', 'AbortError')) { this.controller.abort(reason) }
  effect(setup: EffectSetup, label = 'anonymous'): Disposable {
    if (this.closing || this.signal.aborted) throw new Error('inactive resource scope')
    return this.register(setup, label)
  }
  // Internal setup-return cleanup: even if cancellation arrived, ownership must be recorded.
  track(cleanup: Cleanup, label = 'plugin cleanup'): Disposable {
    if (this.closing) throw new Error('resource scope closing')
    return this.register(() => cleanup, label)
  }
  private register(setup: EffectSetup, label: string): Disposable {
    let cleanup: Cleanup | undefined, settled = false, failed = false
    let resolveReady!: () => void, rejectReady!: (reason: unknown) => void
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
    // Observe immediately, while preserving rejection for explicit await callers.
    this.pending.add(ready)
    void ready.then(() => this.pending.delete(ready), () => this.pending.delete(ready))
    let disposal: Promise<void> | undefined
    const off = (): Promise<void> => {
      if (disposal) return disposal
      let resolve!: () => void, reject!: (e: unknown) => void
      disposal = new Promise<void>((res, rej) => { resolve = res; reject = rej })
      void disposal.catch(() => {})
      const finish = () => { remove(); cleanup = undefined; resolve() }
      const fail = (error: unknown) => { remove(); cleanup = undefined; this.cleanupErrors.push(error); this.report({ phase: 'cleanup', label, error }); reject(error) }
      const run = () => {
        if (failed || !cleanup) { finish(); return }
        try { Promise.resolve(cleanup()).then(finish, fail) } catch (e) { fail(e) }
      }
      // Sync cleanup starts immediately; pending acquisition must first settle.
      if (settled) run(); else void ready.then(run, run)
      return disposal
    }
    const remove = this.list.push(off) // reserve before setup
    const handle = Object.assign(off, { ready, label, then: <T1 = () => Promise<void>, T2 = never>(
      ok?: ((value: () => Promise<void>) => T1 | PromiseLike<T1>) | null,
      bad?: ((reason: any) => T2 | PromiseLike<T2>) | null,
    ) => ready.then(() => () => off()).then(ok, bad) }) satisfies Disposable
    const accept = (value: Cleanup | void | null) => {
      if (value != null && typeof value !== 'function') throw new TypeError('invalid effect result')
      cleanup = value ?? undefined; settled = true; resolveReady()
    }
    const acquisitionFailed = (error: unknown, asynchronous: boolean) => {
      failed = true; settled = true; remove(); rejectReady(error)
      if (asynchronous) { this.acquisitionErrors.push(error); this.report({ phase: 'acquire', label, error }) }
    }
    try {
      const result = setup(this.signal)
      if (result != null && (typeof result === 'object' || typeof result === 'function') && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).then(accept).catch(e => acquisitionFailed(e, true))
      } else accept(result as Cleanup | void | null)
    } catch (e) { acquisitionFailed(e, false); throw e }
    return handle
  }
  // Long-running work is NOT an acquisition barrier. It is cancelled and joined on disposal.
  spawn(work: (signal: AbortSignal) => void | PromiseLike<void>, label = 'task') {
    const controller = new AbortController()
    const signal = AbortSignal.any([this.signal, controller.signal])
    let done!: Promise<void>
    const dispose = this.effect(() => {
      done = Promise.resolve().then(() => { signal.throwIfAborted(); return work(signal) })
      void done.catch(error => { if (!isCancellation(error, signal)) this.report({ phase: 'task', label, error }) })
      return async () => {
        controller.abort(new DOMException('task disposed', 'AbortError'))
        await Promise.allSettled([done])
      }
    }, label)
    return { done, dispose, signal }
  }
  // Only the activation barrier uses this. Active-time failures are reported separately.
  async waitReady(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending])
    if (this.acquisitionErrors.length) throw this.acquisitionErrors[0]
  }
  release(): Promise<void> {
    if (this.releaseTask) return this.releaseTask
    this.closing = true
    // Install the shared task before dispatching abort (abort listeners run synchronously).
    this.releaseTask = Promise.resolve().then(async () => {
      for (const dispose of this.list.reverseSnapshot()) {
        try { await dispose() } catch { /* recorded by the individual handle */ }
      }
      if (this.cleanupErrors.length) throw new AggregateError([...this.cleanupErrors], 'cleanup failed')
    })
    this.abort()
    return this.releaseTask
  }
}

export function isCancellation(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted && (error === signal.reason || (error instanceof Error && error.cause === signal.reason))
}

// Deadline helper: the caller must close it even on failure. No Promise.race that loses ownership.
export function deadline(ms: number, parent?: AbortSignal) {
  if (!Number.isFinite(ms) || ms < 0 || ms > 2_147_483_647) throw new RangeError('invalid timeout')
  const controller = new AbortController()
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(new DOMException('deadline exceeded', 'TimeoutError')), ms)
  return { signal, close: () => clearTimeout(timer) }
}
// For ordinary operations, not resource acquisition that returns an owned handle.
// Wait for actual completion even if the operation ignores abort.
export async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => T | PromiseLike<T>, parent?: AbortSignal): Promise<T> {
  const d = deadline(ms, parent)
  try { d.signal.throwIfAborted(); const value = await work(d.signal); d.signal.throwIfAborted(); return value }
  finally { d.close() }
}
```

</details>

<details><summary>resources-demo.ts · 36 行</summary>

```ts
import { Context, ResourceScope, withTimeout, type Disposable } from './index.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import './services.ts'
import './tool-runtime.ts'
function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return {promise, resolve} }
const app = new Context()
app.on('internal/status', (f, old) => { if (f.uid) console.log(`${f.name}: ${old} -> ${f.state}`) })
const entered = deferred(), gate = deferred()
let handle!: Disposable
let opened = 0
const f = app.plugin({name:'mock-mcp', apply(ctx) {
  ctx.provide('cache','mock connection')
  ctx.on('greet',()=>console.log('listener hit'))
  handle = ctx.effect(async signal => {
    console.log('begin acquiring connection')
    entered.resolve(); await gate.promise // deliberately ignores abort
    opened++; console.log('late connection opened, aborted:', signal.aborted)
    return ()=>{opened--;console.log('late connection closed')}
  },'connection')
}})
await entered.promise
console.log('provider visible:',app.get('cache'))
const d=f.dispose()
console.log('cancel requested:',f.signal.aborted)
gate.resolve(); await d; await handle()
console.log('connections:',opened,'listeners:',app.events.count('greet'))
const worker=app.plugin({name:'worker',apply(ctx){
  ctx.spawn(async signal=>{try{console.log('worker running');await sleep(60000,undefined,{signal})}finally{console.log('worker finally')}},'long job')
}})
await worker.ready; console.log('worker ready:',worker.state); await worker.dispose()
const s=new ResourceScope()
s.effect(()=>()=>{console.log('close connection')})
s.effect(()=>async()=>{console.log('unsubscribe begin');await sleep(1);console.log('unsubscribe end');throw Error('unsubscribe failed')})
try{await s.release()}catch(e){console.log('cleanup error count:',(e as AggregateError).errors.length)}
try{await withTimeout(5,signal=>sleep(60000,undefined,{signal}))}catch(e){console.log('timeout:',(e as Error).name)}
await app.dispose()
```

</details>


### 补充源码：其余核心实现

以下是工程中的实际文件，可展开逐个阅读；自动化测试与配置在 GitHub 仓库及 ZIP 中完整保留。

<details><summary>fiber.ts · 80 行</summary>

```ts
import type { Context } from './context.ts'
import type { Runtime } from './registry.ts'
import type { Impl } from './reflect.ts'
import type { Cleanup, SetupResult, State } from './types.ts'
import { ResourceScope, type EffectSetup } from './resources.ts'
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
  scope: ResourceScope
  private createScope() { return new ResourceScope(issue => { if (issue.phase === 'task' || (issue.phase === 'acquire' && this.state === 'active')) this.ctx.reflect.errors.push(issue.error) }) }
  beginScope() { this.scope = this.createScope() }
  get signal() { return this.scope.signal }
  constructor(ctx: Context, runtime: Runtime | null, uid: number, deps: readonly string[], config?: unknown) {
    this.runtime = runtime; this.uid = uid; this.dependencies = deps; this.config = config
    this.parent = runtime ? ctx : null
    this.ctx = runtime ? ctx.extend({ fiber: this }) : ctx
    this.state = runtime ? 'pending' : 'active'
    this.scope = this.createScope()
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
    if (this.closing || (this.runtime && ['loading', 'active'].includes(this.state) && this.epoch !== this.appliedEpoch)) this.scope.abort()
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
  assertOpen() { if (this.closing || this.signal.aborted || !['loading', 'active'].includes(this.state)) throw new Error('inactive context') }
  track(cleanup: Cleanup) { return this.scope.track(cleanup) }
  effect(setup: EffectSetup, label?: string) { this.assertOpen(); return this.scope.effect(setup, label) }
  spawn(work: (signal: AbortSignal) => void | PromiseLike<void>, label?: string) { this.assertOpen(); return this.scope.spawn(work, label) }
  release(): Promise<void> { return this.scope.release() }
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

<details><summary>context.ts · 59 行</summary>

```ts
import { EventBus, type EventName, type MiddlewareName, type Listener, type EventOptions, type CallArgs, type WaterfallTail, type MiddlewareResult, type ThisArg } from './events.ts'
import { Registry } from './registry.ts'
import { Fiber } from './fiber.ts'
import { ServiceContainer } from './reflect.ts'
import type { Inject, Plugin, FunctionPlugin } from './types.ts'
import type { EffectSetup } from './resources.ts'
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
  get signal(): AbortSignal { return this.fiber.signal }
  effect(setup: EffectSetup, label?: string) { return this.fiber.effect(setup, label) }
  spawn(work: (signal: AbortSignal) => void | PromiseLike<void>, label?: string) { return this.fiber.spawn(work, label) }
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

<details><summary>reflect.ts · 125 行</summary>

```ts
import { isCancellation } from './resources.ts'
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
    f.scope.abort()
    const provided = [...f.provided.values()]
    for (const impl of provided) impl.retiring = true
    const children = [...f.children].reverse()
    for (const child of children) child.closing = true
    this.schedule()
    // Keep all old snapshots until dependents and children have finished cleanup.
    await Promise.all(children.map(child => child.settle()))
    await this.drain(provided)
    try { await f.release() } catch (e) { this.errors.push(e); f.error = failure ? new AggregateError([f.error, e], 'setup and cleanup failed') : e; failure = true }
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
    f.appliedEpoch = epoch; f.activation++; f.error = undefined; f.beginScope()
    f.transition('loading')
    try {
      // Yield once so an invalidation before setup can skip stale work.
      await Promise.resolve()
      if (f.epoch !== epoch) { await this.stop(f); return }
      const cleanup = await f.setup!(config)
      if (typeof cleanup === 'function') f.track(cleanup)
      else if (cleanup !== undefined) throw new TypeError('invalid plugin return value')
      await f.scope.waitReady()
    } catch (e) {
      if (f.epoch !== epoch && isCancellation(e, f.signal)) { await this.stop(f); return }
      f.error = e; this.errors.push(e); await this.stop(f, true, epoch); return
    }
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

<details><summary>events.ts · 120 行</summary>

```ts
import type { Context } from './context.ts'
import type { Fiber } from './fiber.ts'
import type { State } from './types.ts'

export type DispatchMode = 'emit' | 'parallel' | 'serial' | 'bail' | 'waterfall'
// Extend these interfaces with declare module. Middleware has its own signature map.
export interface Events {
  'internal/dispatch'(mode: DispatchMode, name: string, args: readonly unknown[], thisArg: unknown): void
  'internal/status'(fiber: Fiber, oldState: State): void
  'internal/plugin'(fiber: Fiber, action: 'mount' | 'detach'): void
  'internal/service'(name: string, value: unknown): void
}
export interface MiddlewareEvents {}
type Fn = (...args: any[]) => any // erased heterogeneous storage boundary
export type EventName = keyof Events & string
export type MiddlewareName = keyof MiddlewareEvents & string
export type Listener<K extends EventName | MiddlewareName> = K extends EventName ? Events[K] : K extends MiddlewareName ? MiddlewareEvents[K] : never
export type EventArgs<K extends EventName> = Events[K] extends Fn ? Parameters<Events[K]> : never
export type EventResult<K extends EventName> = Events[K] extends Fn ? ReturnType<Events[K]> : never
type TailArgs<T extends unknown[]> = T extends [...infer A, unknown] ? A : never
export type MiddlewareArgs<K extends MiddlewareName> = MiddlewareEvents[K] extends Fn ? TailArgs<Parameters<MiddlewareEvents[K]>> : never
export type MiddlewareResult<K extends MiddlewareName> = MiddlewareEvents[K] extends Fn ? ReturnType<MiddlewareEvents[K]> : never
export type ThisArg = object | null
export type CallArgs<K extends EventName> = { [P in K]: [name: P, ...args: EventArgs<P>] | [thisArg: ThisArg, name: P, ...args: EventArgs<P>] }[K]
export type WaterfallTail<K extends MiddlewareName> = [...args: MiddlewareArgs<K>, inner: (...args: MiddlewareArgs<K>) => MiddlewareResult<K>]

export type EventOptions = { prepend?: boolean }
type Hook = { ctx: Context; callback: Fn }
export const isBailed = (value: unknown) => value !== undefined && value !== null && value !== false
function isThenable(x: unknown): x is PromiseLike<unknown> { return (typeof x === 'object' && x !== null || typeof x === 'function') && typeof (x as PromiseLike<unknown>).then === 'function' }

export class EventBus {
  private hooks = new Map<string, Hook[]>()
  // Errors of detached emit promises and framework diagnostics, not ordinary synchronous emit errors.
  readonly detachedErrors: unknown[] = []
  on<K extends EventName | MiddlewareName>(ctx: Context, name: K, callback: Listener<NoInfer<K>>, options?: boolean | EventOptions): () => void {
    ctx.fiber.assertOpen()
    const hook: Hook = { ctx, callback: callback as Fn }
    const list = this.hooks.get(name) ?? []
    const prepend = typeof options === 'boolean' ? options : options?.prepend
    // Use registration identity, not callback identity: same callback may be registered twice.
    const off = () => {
      const i = list.indexOf(hook)
      if (i >= 0) list.splice(i, 1)
      if (!list.length && this.hooks.get(name) === list) this.hooks.delete(name)
    }
    const handle = ctx.effect(() => {
      this.hooks.set(name, list)
      if (prepend) list.unshift(hook); else list.push(hook)
      return off
    })
    return () => { void handle().catch(() => {}) }
  }
  count(name: string): number { return this.hooks.get(name)?.length ?? 0 }
  private dispatch(mode: DispatchMode, raw: unknown[]) {
    const thisArg = typeof raw[0] === 'string' ? null : raw.shift()
    const name = raw.shift()
    if (typeof name !== 'string') throw new TypeError('invalid event name')
    // Copy arguments for diagnostics; values remain references, not deep clones.
    if (!name.startsWith('internal/')) this.emit('internal/dispatch', mode, name, [...raw], thisArg)
    // Snapshot listener order: later registration/removal affects future dispatches.
    const callbacks = (this.hooks.get(name) ?? []).map(h => h.callback.bind(thisArg))
    return { callbacks, args: raw, thisArg }
  }
  emit<K extends EventName>(...raw: CallArgs<K>): void {
    const { callbacks, args } = this.dispatch('emit', raw)
    for (const cb of callbacks) {
      const result = cb(...args)
      if (isThenable(result)) void Promise.resolve(result).catch(e => { this.detachedErrors.push(e) })
    }
  }
  async parallel<K extends EventName>(...raw: CallArgs<K>): Promise<void> {
    const { callbacks, args } = this.dispatch('parallel', raw)
    const results = await Promise.allSettled(callbacks.map(async cb => cb(...args)))
    const errors = results.flatMap(r => r.status === 'rejected' ? [r.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'parallel listeners failed')
  }
  async serial<K extends EventName>(...raw: CallArgs<K>): Promise<Awaited<EventResult<K>> | undefined> {
    const { callbacks, args } = this.dispatch('serial', raw)
    for (const cb of callbacks) {
      const result = await cb(...args)
      if (isBailed(result)) return result
    }
  }
  bail<K extends EventName>(...raw: CallArgs<K>): EventResult<K> | undefined {
    const { callbacks, args } = this.dispatch('bail', raw)
    for (const cb of callbacks) {
      const result = cb(...args)
      if (isThenable(result)) {
        void Promise.resolve(result).catch(e => { this.detachedErrors.push(e) })
        throw new TypeError('bail requires synchronous listeners; use serial')
      }
      if (isBailed(result)) return result
    }
  }
  waterfall<K extends MiddlewareName>(name: K, ...args: WaterfallTail<NoInfer<K>>): MiddlewareResult<K>
  waterfall<K extends MiddlewareName>(thisArg: ThisArg, name: K, ...args: WaterfallTail<NoInfer<K>>): MiddlewareResult<K>
  waterfall(...raw: unknown[]): unknown {
    const { callbacks, args, thisArg } = this.dispatch('waterfall', raw)
    const inner = args.pop()
    if (typeof inner !== 'function') throw new TypeError('missing waterfall default')
    // Each layer has its own single-use next. Unlike the upstream Cordis implementation's shared shift cursor,
    // accidental double invocation cannot repeat the underlying tool.
    const invoke = (i: number): unknown => {
      if (i === callbacks.length) return Reflect.apply(inner, thisArg, args)
      let called = false
      const next = () => {
        if (called) throw new Error('next() called more than once')
        called = true
        return invoke(i + 1)
      }
      return callbacks[i](...args, next)
    }
    return invoke(0)
  }
  // Internal framework observers must not break the lifecycle coordinator.
  report<K extends EventName>(...raw: CallArgs<K>): void {
    try { this.emit<K>(...raw) } catch (e) { this.detachedErrors.push(e) }
  }
}
```

</details>

### 运行说明与实现边界

在第十课真实教学项目上增量修改。无需 API Key、GPU 或第三方运行依赖。Node.js >= 22.18；本次实际运行 Node 22.16.0 + --experimental-strip-types，TypeScript 5.8.3。

```sh
npm run demo             # 迟到资源、长期任务、LIFO、超时
npm run demo:lifecycle   # 第十课状态机
npm run demo:events      # 第九课 Event Bus
npm run demo:di          # 第八课 DI
npm test                # 61 原有 + 26 新测试
npm install
npm run check
```

**阅读路线**

- `resources.ts`：DisposableList、ResourceScope、Thenable Disposable、spawn、deadline、withTimeout。
- `fiber.ts`：每次激活新建 scope，kick 检测过期期望状态并 abort；旧的 scope.release 负责回收。
- `context.ts`：ctx.signal、ctx.effect、ctx.spawn；`reflect.ts`：加载前后检查、waitReady 激活屏障、依赖者优先清理、聚合初始化/回滚错误。
- `events.ts`：手动 off 走同一个资源句柄，保留同步注销行为；原有 dispatch snapshot 语义不变。
- `resources-demo.ts` / `resources-test.ts`：可控 Promise 竞态与离线演示。`test-output.txt`、`demo-output.txt` 为实际运行记录。

**API**

```ts
const handle = ctx.effect(async signal => {
  signal.throwIfAborted()
  const resource = await acquire(signal)
  return () => resource.close()
}, 'connection')
await handle.ready  // 获取完成；不释放
const off = await handle // 返回非 thenable 清理函数；不释放
await off()         // 释放；重复调用共享同一 Promise
// 也可直接 await handle()，即使获取尚未完成也会等待并释放
```

`acquire` 是示意函数，见 resources-demo.ts 的可运行 mock。setup 返回 void/null 或 cleanup（可异步）；同步 setup 立即执行，异步 setup 的失败通过 ready 和激活屏障传播。加载中未显式 await 的 effect 也会阻止 ACTIVE，失败触发回滚。ACTIVE 后动态注册的异步 effect 失败记录到 reflect.errors，不默认重启。手动清理失败由 handle() 拒绝，最终 scope.release 聚合。内部诊断回调的错误被隔离。`ctx.spawn` 用于长期运行任务，不阻塞激活屏障；返回 { done, dispose, signal }，卸载时 abort + join；手动 dispose 只取消该任务。task 失败记录到 reflect.errors，匹配 signal.reason 或 Error.cause 的取消不记为普通失败。

`deadline(ms, parent?)` 返回 `{signal, close}`；必须在 finally 调用 close。`withTimeout` 在截止时间发出取消信号，并等待任务真正结束；不是硬超时、不能强制停止不合作任务。普通计算/请求可以用它；拥有资源的获取必须保留迟到的 cleanup，不能用 race 或丢弃迟到结果。Node 定时器可能以 AbortError 拒绝（cause 为 TimeoutError）。

**资源释放策略与边界**

1. 每次激活新建 scope / AbortController。失效时先通知取消，关闭新资源注册入口；消费者仍可通过旧 snapshot 访问提供者对象做清理。真正关闭提供者资源应写在 cleanup 中，而非提前关闭的 abort 监听器里。
2. 依赖者、子插件清理完成后，再执行提供者本地资源严格逆序逐个 await。各 cleanup 出错也继续，最后 AggregateError；手动提前注销可改变顺序。已经开始的手动异步 cleanup 仍被 release 等待。
3. 同一 effect 内若获取多个资源后抛错而未返回 cleanup，框架不能凭空知道怎样释放；应分开登记或局部 try/finally。绝不在 cleanup 内 await 自己的 dispose/release，也不在 setup 内等待自身 ready/全局 flush。依赖循环与不合作任务仍可阻塞卸载。没有自动 kill、自动重试、资源泄漏证明或生产级隔离。
4. 旧 Context 对象仍被复用（第十课设计），非托管的旧异步回调若忽略取消可能错误访问新激活。应捕获本轮 signal，使用 spawn 管理长期任务、在 await 后检查 signal，不将 detached task 当作框架托管。注销事件不取消已经捕获的 dispatch snapshot。诊断数组无容量上限，生产需有界日志；外部持有清理句柄也可能保留作用域引用。
5. Mini Harness 源码使用 DisposableList + effect，异步 effect rejection 记录日志，_unload 通过 Promise.all 并发清理；本课的激活屏障、共享 disposal Promise、严格 LIFO、每激活取消与 spawn 属于教学扩展，不是原版兼容承诺。服务表、插件树仍沿用第十课的单独登记及依赖者优先清理，非逐行为复刻。仅离线 Mock 验证，无真实 MCP/LLM 联调。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
mock-mcp: pending -> loading
begin acquiring connection
provider visible: undefined
cancel requested: true
late connection opened, aborted: true
mock-mcp: loading -> unloading
late connection closed
mock-mcp: unloading -> disposed
connections: 0 listeners: 0
worker: pending -> loading
worker running
worker: loading -> active
worker ready: active
worker: active -> unloading
worker finally
worker: unloading -> disposed
unsubscribe begin
unsubscribe end
close connection
cleanup error count: 1
timeout: AbortError
```

</details>


## 完整工程运行指南

<details><summary>展开原实战工程 README（已统一项目命名）</summary>

在第十课真实教学项目上增量修改。无需 API Key、GPU 或第三方运行依赖。Node.js >= 22.18；本次实际运行 Node 22.16.0 + --experimental-strip-types，TypeScript 5.8.3。

```sh
npm run demo             # 迟到资源、长期任务、LIFO、超时
npm run demo:lifecycle   # 第十课状态机
npm run demo:events      # 第九课 Event Bus
npm run demo:di          # 第八课 DI
npm test                # 61 原有 + 26 新测试
npm install
npm run check
```

**阅读路线**

- `resources.ts`：DisposableList、ResourceScope、Thenable Disposable、spawn、deadline、withTimeout。
- `fiber.ts`：每次激活新建 scope，kick 检测过期期望状态并 abort；旧的 scope.release 负责回收。
- `context.ts`：ctx.signal、ctx.effect、ctx.spawn；`reflect.ts`：加载前后检查、waitReady 激活屏障、依赖者优先清理、聚合初始化/回滚错误。
- `events.ts`：手动 off 走同一个资源句柄，保留同步注销行为；原有 dispatch snapshot 语义不变。
- `resources-demo.ts` / `resources-test.ts`：可控 Promise 竞态与离线演示。`test-output.txt`、`demo-output.txt` 为实际运行记录。

**API**

```ts
const handle = ctx.effect(async signal => {
  signal.throwIfAborted()
  const resource = await acquire(signal)
  return () => resource.close()
}, 'connection')
await handle.ready  // 获取完成；不释放
const off = await handle // 返回非 thenable 清理函数；不释放
await off()         // 释放；重复调用共享同一 Promise
// 也可直接 await handle()，即使获取尚未完成也会等待并释放
```

`acquire` 是示意函数，见 resources-demo.ts 的可运行 mock。setup 返回 void/null 或 cleanup（可异步）；同步 setup 立即执行，异步 setup 的失败通过 ready 和激活屏障传播。加载中未显式 await 的 effect 也会阻止 ACTIVE，失败触发回滚。ACTIVE 后动态注册的异步 effect 失败记录到 reflect.errors，不默认重启。手动清理失败由 handle() 拒绝，最终 scope.release 聚合。内部诊断回调的错误被隔离。`ctx.spawn` 用于长期运行任务，不阻塞激活屏障；返回 { done, dispose, signal }，卸载时 abort + join；手动 dispose 只取消该任务。task 失败记录到 reflect.errors，匹配 signal.reason 或 Error.cause 的取消不记为普通失败。

`deadline(ms, parent?)` 返回 `{signal, close}`；必须在 finally 调用 close。`withTimeout` 在截止时间发出取消信号，并等待任务真正结束；不是硬超时、不能强制停止不合作任务。普通计算/请求可以用它；拥有资源的获取必须保留迟到的 cleanup，不能用 race 或丢弃迟到结果。Node 定时器可能以 AbortError 拒绝（cause 为 TimeoutError）。

**资源释放策略与边界**

1. 每次激活新建 scope / AbortController。失效时先通知取消，关闭新资源注册入口；消费者仍可通过旧 snapshot 访问提供者对象做清理。真正关闭提供者资源应写在 cleanup 中，而非提前关闭的 abort 监听器里。
2. 依赖者、子插件清理完成后，再执行提供者本地资源严格逆序逐个 await。各 cleanup 出错也继续，最后 AggregateError；手动提前注销可改变顺序。已经开始的手动异步 cleanup 仍被 release 等待。
3. 同一 effect 内若获取多个资源后抛错而未返回 cleanup，框架不能凭空知道怎样释放；应分开登记或局部 try/finally。绝不在 cleanup 内 await 自己的 dispose/release，也不在 setup 内等待自身 ready/全局 flush。依赖循环与不合作任务仍可阻塞卸载。没有自动 kill、自动重试、资源泄漏证明或生产级隔离。
4. 旧 Context 对象仍被复用（第十课设计），非托管的旧异步回调若忽略取消可能错误访问新激活。应捕获本轮 signal，使用 spawn 管理长期任务、在 await 后检查 signal，不将 detached task 当作框架托管。注销事件不取消已经捕获的 dispatch snapshot。诊断数组无容量上限，生产需有界日志；外部持有清理句柄也可能保留作用域引用。
5. 上游 Cordis 源码使用 DisposableList + effect，异步 effect rejection 记录日志，_unload 通过 Promise.all 并发清理；本课的激活屏障、共享 disposal Promise、严格 LIFO、每激活取消与 spawn 属于教学扩展，不是原版兼容承诺。服务表、插件树仍沿用第十课的单独登记及依赖者优先清理，非逐行为复刻。仅离线 Mock 验证，无真实 MCP/LLM 联调。

**源码对照**

- packages/cordis/src/fiber.ts
- packages/cordis/src/utils.ts
- packages/cordis/src/reflect.ts
- packages/cordis/src/events.ts

> 上述 TXT 为原课程离线运行记录（已统一项目命名）；以当前本地重新运行的 npm test 为准。

</details>

本次重新验证：Node.js v24.24.0，`npm test` 87/87 项通过，`npm run demo` 正常退出。历课测试含回归复用；未访问真实远程模型。
