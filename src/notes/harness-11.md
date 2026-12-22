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

[下载第 11 课完整 TypeScript 工程（ZIP）](/examples/harness-11.zip)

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
