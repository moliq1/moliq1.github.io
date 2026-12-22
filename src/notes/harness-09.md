---
title: "Event Bus 与 Waterfall：扩展执行流程"
date: "2026-12-17"
description: "实现 emit、parallel、serial、bail 和 waterfall，区分通知、短路决策与洋葱式中间件。"
series: agent
shortTitle: "事件总线与瀑布流"
subtitle: "Event Bus & Waterfall"
topic: deepseek-harness
lesson: 9
tags: [Cordis, Event Bus, Waterfall, Guard, Trace]
draft: false
---

如果日志、界面和权限检查都直接写在 Tool Runtime 中，每加一个功能就要修改核心模块。Event Bus 提供解耦的扩展方式，但事件不全是同一种语义。

[下载第 9 课完整 TypeScript 工程（ZIP）](/examples/harness-09.zip)

## 五种事件分发模式

本课教学实现明确规定如下行为：

| API | 语义 | 适合的场景 |
| --- | --- | --- |
| emit | 同步触发，不等待 Promise，不关心返回值 | 广播状态通知 |
| parallel | 并发等待并聚合错误 | 多个独立观察任务 |
| serial | 逐个 await，按规定返回值短路 | 顺序检查 |
| bail | 同步短路，拒绝 thenable | 即时决策 |
| waterfall | next 连接中间件与默认实现 | 执行前后拦截、包装 |

serial 与 bail 的继续条件在教学实现中是 undefined、null 或 false；其他返回值作为短路结果。这是当前练习的契约，不能套用到所有事件框架。

## Guard 和 Trace 的中间件顺序

先在 events-demo.ts 中保留 Guard。get_time 在 pre-execute 阶段被拒绝，Trace 没有机会打印 before 和 after。错误结果仍会进入 post-execute，因此也带有 [audit] 前缀。

再执行 await guard.dispose()。同一个工具、同一组输入，这一次 Trace 在默认实现前后各打印一行。把这两次输出并排看，可以分清“没有执行工具”和“没有产生结果”。这个示例的默认策略允许执行，仅用于展示中间件顺序。

<figure class="hx"><figcaption>Guard 和 Trace 的中间件顺序</figcaption><div class="hx-map"><div><span>pre-execute<small>Guard 判断</small></span></div><div><span>拒绝<small>直接构造错误</small></span><span>允许<small>Trace 包裹 execute</small></span></div><div><span>post-execute<small>统一添加审计前缀</small></span></div><div><span>tools/result<small>通知订阅者</small></span></div></div><section data-scenarios="[[&quot;安装 Guard&quot;, [&quot;pre｜get_time 被 demo policy 拒绝。&quot;, &quot;execute｜跳过工具与 Trace。&quot;, &quot;post｜附加 [audit]。&quot;, &quot;result｜[audit] DENIED: demo policy&quot;]], [&quot;移除 Guard&quot;, [&quot;pre｜默认允许。&quot;, &quot;Trace｜before get_time&quot;, &quot;工具｜返回 12:00:00 (mock)。&quot;, &quot;Trace｜after get_time&quot;, &quot;post｜添加前缀。&quot;, &quot;result｜[audit] 12:00:00 (mock)&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">安装 Guard</button><button type="button">移除 Guard</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 通知与决策

普通事件表示发生了什么。模型输出增量时，UI 和日志可以各自监听。

```js
ctx.on('tool-finished', recordDuration)
ctx.on('tool-finished', updatePanel)
ctx.emit('tool-finished', result)
```

但需要在工具真正执行前请求用户批准，就不能等完成事件。必须在执行路径设置能明确控制继续或拒绝的入口。

## Waterfall 的洋葱模型

```text
Trace before
  Guard before
    默认 execute
  Guard after
Trace after
```

```js
async function guard(request, next) {
  if (needsApproval(request) && !(await askUser(request))) {
    return { allow: false }
  }
  return await next()
}
```

返回或等待 next 的结果才能保持链路语义。单次 next 防护避免同一默认执行被重复调用；不能把 next 留到脱离本次调用的后台任务里。拒绝结果必须由调用点识别，否则事件本身不构成真正权限检查。

## 监听器也有生命周期

ctx.on 应给当前 Fiber 登记清理句柄。卸载插件将取消未来的注册；一次 dispatch 却使用监听快照，已捕获的监听器仍可能执行。手动 off 或卸载不意味着已运行的异步监听器被取消。

对于错误，emit 的同步异常与 detached Promise rejection 需要区分；parallel 等待所有监听器并聚合错误。日志观察者不要把敏感调用参数全部写出来。

## 原练习的文件

events.ts 定义监听、dispatch 与 middleware；context.ts 将 API 转发给共享 EventBus；fiber.ts / reflect.ts 发出生命周期观测；tool-runtime.ts 提供独立的 pre、execute、post waterfall 演示。

运行 npm run demo、npm run demo:di 和 npm test。之前的代码保留第八课 25 个回归测试，新增 23 个事件测试，共 48 项。它不包含跨进程事件持久化或完整事务。

## 实践与延伸

练习：安装 trace、guard 两个插件；先拒绝后允许，检查实际执行次数。卸载 guard 观察后续事件链变化。在真实系统中，强制授权应独立存在，不能因可选观察插件被卸载而绕过。

## 配套工程与源码

[下载第 9 课完整 TypeScript 工程（ZIP）](/examples/harness-09.zip)

解压后进入 `harness-09` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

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
    ctx.effect(() => {
      this.hooks.set(name, list)
      if (prepend) list.unshift(hook); else list.push(hook)
      return off
    })
    return off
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
    // Each layer has its own single-use next. Unlike the reference implementation's shared shift cursor,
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

<details><summary>tool-runtime.ts · 48 行</summary>

```ts
import { Service, type Context } from './index.ts'
export type ToolExecution = { name: string; args: unknown; sessionId?: string }
export type ToolResult = { content: string; isError?: boolean }
export type Decision = { allow: boolean; reason?: string }
export type Tool = { name: string; execute(args: unknown): string | Promise<string> }
type MaybePromise<T> = T | Promise<T>
declare module './events.ts' {
  interface Events {
    'tools/change'(): void
    'tools/result'(exec: ToolExecution, result: ToolResult): void
    'agent/text-delta'(sessionId: string, text: string): void
    'resolve'(input: string): MaybePromise<string | number | boolean | null | undefined>
    'job'(name: string): MaybePromise<void>
    'greet'(this: { name: string } | null, who: string): void
  }
  interface MiddlewareEvents {
    'tools/pre-execute'(exec: ToolExecution, next: () => MaybePromise<Decision>): MaybePromise<Decision>
    'tools/execute'(exec: ToolExecution, next: () => MaybePromise<ToolResult>): MaybePromise<ToolResult>
    'tools/post-execute'(exec: ToolExecution, result: ToolResult, next: () => MaybePromise<ToolResult>): MaybePromise<ToolResult>
    'format'(input: string, next: () => string): string
  }
}
declare module './context.ts' { interface Services { toolRuntime: EventToolRuntime } }
export class EventToolRuntime extends Service {
  private tools = new Map<string, Tool>()
  constructor(ctx: Context) { super(ctx, 'toolRuntime') }
  register(tool: Tool): () => void {
    if (this.tools.has(tool.name)) throw new Error('duplicate tool')
    this.tools.set(tool.name, tool)
    this.ctx.emit('tools/change')
    return () => { if (this.tools.get(tool.name) === tool) { this.tools.delete(tool.name); this.ctx.emit('tools/change') } }
  }
  list() { return [...this.tools.keys()] }
  async execute(exec: ToolExecution): Promise<ToolResult> {
    const decision = await this.ctx.waterfall('tools/pre-execute', exec, () => ({ allow: true }))
    let result: ToolResult
    if (!decision.allow) result = { content: `DENIED: ${decision.reason ?? exec.name}`, isError: true }
    else result = await this.ctx.waterfall('tools/execute', exec, async () => {
      const tool = this.tools.get(exec.name)
      if (!tool) return { content: 'Unknown tool: ' + exec.name, isError: true }
      try { return { content: await tool.execute(exec.args) } }
      catch (e) { return { content: `Tool error: ${e instanceof Error ? e.message : String(e)}`, isError: true } }
    })
    result = await this.ctx.waterfall('tools/post-execute', exec, result, () => result)
    this.ctx.emit('tools/result', exec, result)
    return result
  }
}
```

</details>

<details><summary>events-demo.ts · 27 行</summary>

```ts
import { Context } from './index.ts'
import { EventToolRuntime } from './tool-runtime.ts'
const app = new Context()
app.on('internal/status', (f, old) => console.log(`${f.name}: ${old} -> ${f.state}`))
app.on('tools/result', (exec, result) => console.log('result', exec.name, result))
app.plugin(EventToolRuntime)
app.plugin({ name: 'time', inject: ['toolRuntime'], apply(ctx) {
  ctx.effect(() => ctx.toolRuntime.register({ name: 'get_time', execute: () => '12:00:00 (mock)' }))
}})
const guard = app.plugin({ name: 'guard', apply(ctx) {
  ctx.on('tools/pre-execute', (exec, next) => exec.name === 'get_time' ? { allow: false, reason: 'demo policy' } : next())
}})
app.plugin({ name: 'trace', apply(ctx) {
  ctx.on('tools/execute', async (exec, next) => {
    console.log('before', exec.name)
    try { return await next() } finally { console.log('after', exec.name) }
  })
  ctx.on('tools/post-execute', async (_exec, _result, next) => { const result = await next(); return { ...result, content: `[audit] ${result.content}` } })
}})
await app.flush()
const exec = { name: 'get_time', args: {} }
console.log('--- guard installed ---')
await app.toolRuntime.execute(exec)
await guard.dispose()
console.log('--- guard removed ---')
await app.toolRuntime.execute(exec)
await app.dispose()
```

</details>

### 运行说明与实现边界

第八课 Mini Cordis 的增量版本：保留 Context、Registry、Fiber、ServiceContainer 及 25 项 DI 回归测试，新增类型化事件总线与 23 项事件测试。无第三方运行时依赖。

**Run**

Node >= 22.18:

```sh
npm run demo       # ToolRuntime + guard + trace + lifecycle
npm run demo:di    # 第八课的热插拔演示
npm test           # 48 tests
npm install        # 仅安装开发依赖
npm run check      # strict TS + @ts-expect-error
```

Node 22.16 可使用 `node --experimental-strip-types events-demo.ts` 和 `node --experimental-strip-types --test test.ts events-test.ts`。

**Files**

- `events.ts`: 监听登记、dispatch、五种模式、类型表、诊断。
- `context.ts`: 共享 EventBus，Context API 的转发及插件身份。
- `fiber.ts`: 原有资源清理机制，新增 transition() 状态报告。
- `registry.ts`, `reflect.ts`: 插件与服务生命周期事件；延续第八课串行协调器。
- `tool-runtime.ts`: 独立的教学工具服务 `toolRuntime`，pre/execute/post 三段 waterfall。与旧 `tools` 服务区分，便于保留回归测试。
- `events-demo.ts`: 动态安装、卸载 guard，trace/audit 不需要修改工具服务。
- `events-test.ts`: 新增 23 项自动化测试。
- `test.ts`, `demo.ts`, `services.ts`: 第八课回归测试与示例。
- `type-experiments.ts`: 原 4 个与新增 6 个编译期反例。
- `README-lesson-08.md`: 上一课实现的详细说明。

**Semantics**

`emit` 同步调用，忽略返回值；不等待 Promise，异步 rejection 收集到 `app.events.detachedErrors`，同步错误直接抛出并中断。`parallel` 使用 allSettled，等待所有监听器完成并聚合错误。`serial` 逐个 await 并短路；`bail` 同步短路，拒绝 thenable（已经开始的异步工作不会被撤销）。只有 undefined/null/false 表示继续。`waterfall` 保留同步或异步结果，每个监听器得到单次调用的 next，默认实现只收到业务参数；必须 return/await next 的结果，不能把 next 留到脱离当前调用的任务中使用。

`ctx.on` 把清理函数登记到当前 Fiber。手动 off 同步取消未来的注册，并可重复调用。一次 dispatch 使用监听器快照；已捕获的监听器仍可能执行，已经开始的异步工作不会因 off/dispose 被取消。完整卸载后未来 dispatch 不再调用该监听器。重复注册同一函数按注册记录而非函数引用注销。

事件类型通过 `declare module './events.ts'` 扩展 `Events` 和 `MiddlewareEvents`。`thisArg` 是触发时指定的对象，不是注册者 Context；普通函数可读取它，箭头函数不能改变词法 this。教学实现不强制 thisArg 对象的具体结构与 listener this 类型匹配。类型表不做运行时 payload 校验。

`internal/dispatch` 在业务事件分发前触发（不递归观察 internal/*），其中 waterfall 的原始参数包含默认实现。`internal/status`、`internal/plugin`、`internal/service` 用于观察教学协调器，事件签名和精确时序与原版不同。框架生命周期报告捕获同步异常避免破坏协调，但普通事件的同步异常仍向调用者传播。诊断日志不要直接记录敏感参数。

**Boundaries**

- 仍使用第八课全局串行 reconcile；初始化/清理回调不能等待自身所在协调队列的 flush/ready/dispose。
- 无跨进程投递、事件持久化、自动取消 in-flight listeners、完整配置更新与 per-Fiber inertia。
- `waterfall` 的单次 next、同步 bail 检查和 detached error 收集是有意改进，不是原版行为的兼容复刻。
- 工具示例默认 allow，guard 是教学扩展，卸载后恢复默认行为；并非生产级授权。可信插件可以改写流程，真实系统需要独立的不可绕过的执行权限校验、参数校验等。
- Mock 工具无真实外部副作用，无 LLM/Ollama 请求。
- 基于 Mini Harness 仓库的源码阅读，没有运行完整真实 Cordis 兼容测试。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
EventToolRuntime: pending -> loading
EventToolRuntime: loading -> active
time: pending -> loading
time: loading -> active
guard: pending -> loading
guard: loading -> active
trace: pending -> loading
trace: loading -> active
--- guard installed ---
result get_time { content: '[audit] DENIED: demo policy', isError: true }
guard: active -> unloading
guard: unloading -> disposed
--- guard removed ---
before get_time
after get_time
result get_time { content: '[audit] 12:00:00 (mock)' }
root: active -> unloading
trace: active -> unloading
trace: unloading -> disposed
time: active -> unloading
time: unloading -> disposed
EventToolRuntime: active -> unloading
EventToolRuntime: unloading -> disposed
```

</details>
