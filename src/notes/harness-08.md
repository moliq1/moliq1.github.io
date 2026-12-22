---
title: "Service 与依赖注入：插件如何协同"
date: "2026-12-17"
description: "在 Mini Cordis 中增加服务容器、Inject 声明、服务快照与依赖传播，实现模型热插拔。"
series: agent
shortTitle: "服务与依赖注入"
subtitle: "Services & Dependency Injection"
topic: deepseek-harness
lesson: 8
tags: [Cordis, Service, DI, Inject, 服务注册表]
draft: false
---

第七课只知道插件怎样安装与卸载。现在的问题是：AgentLoop 依赖模型与工具服务，它们尚未注册时怎么办？后续被替换时又该怎么办？

[下载第 8 课完整 TypeScript 工程（ZIP）](/examples/harness-08.zip)

## Service 与 Plugin 是两个概念

Plugin 是安装单元，Service 是它提供给其他模块的能力。一个插件可以提供多项服务，另一个插件也可以只消费这些服务、登记工具。

服务容器使用名称索引注册记录，每条记录包含 service 对象、提供者 Fiber 与 revision。在本课的教学实现中，同名服务只允许一个登记项，对外只公开 ACTIVE 且未退休的提供者。

## 先安装消费者，再替换模型

在 services.ts 中，AgentLoop 同时扮演两个角色。它声明自己要用 llm 和 tools，又以 agentLoop 这个名字向外提供能力。把消费者放在 demo.ts 的第一行安装，flush 后系统可以稳定在 pending。队列里没有待处理的工作，并不代表每个插件都已启动。

第一次模型插件移除后，观察 app.get("agentLoop")。它会暂时变成 undefined。替换为 Mock Qwen 后，服务名仍是 llm，但实现记录已经改变。记录服务来源和版本，才能让消费者知道旧依赖已经失效。

<figure class="hx"><figcaption>先安装消费者，再替换模型</figcaption><div class="hx-map"><div><span>model<small>提供 llm</small></span><span>ToolRuntime<small>提供 tools</small></span></div><div><span>服务容器<small>可用实例与 revision</small></span></div><div><span>AgentLoop<small>声明 llm、tools</small></span></div><div><span>agentLoop<small>供其他插件访问</small></span></div></div><section data-scenarios="[[&quot;更换模型&quot;, [&quot;安装 AgentLoop｜pending，缺少 llm 和 tools。&quot;, &quot;安装工具｜仍然缺少 llm。&quot;, &quot;安装模型｜active，Mock DeepSeek: hello; tools=get_time。&quot;, &quot;卸载模型｜pending，app.get(\&quot;agentLoop\&quot;) 为 undefined。&quot;, &quot;安装新模型｜active，Mock Qwen: hello; tools=get_time。&quot;]], [&quot;先提供服务&quot;, [&quot;启动 ToolRuntime｜tools 可用。&quot;, &quot;安装 Mock Qwen｜llm 可用。&quot;, &quot;安装消费方｜依赖齐全，AgentLoop 启动。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">更换模型</button><button type="button">先提供服务</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## DI 不只是自动传参

```text
LLM Provider ── llm ─┐
                     ├── AgentLoop
ToolRuntime ─ tools ─┘
```

构造函数注入已经是一种 DI。这里更进一步，把依赖关系交给运行时：缺少任意依赖时消费者保持 PENDING；依赖出现后启动；依赖消失时先停止消费者，再释放提供者资源。

## 插件的启动不依赖安装顺序

本课真实练习中的演示接口：

```ts
const app = new Context()
const consumer = app.plugin(AgentLoop)
await app.flush()
console.log(consumer.state) // pending

app.plugin(ToolRuntime)
const provider = app.plugin(model, { name: 'A' })
await app.flush()
console.log(app.agentLoop.run('hello'))

await provider.dispose()
app.plugin(model, { name: 'B' })
await app.flush()
console.log(app.agentLoop.run('hello'))
```

前提是导入对应教学模块。等待 flush 是在宿主层观察当前可执行的协调工作结束，并不保证所有插件 ACTIVE：永远缺失的依赖仍然等待。不要在 setup 内部等待自己的 flush/ready/dispose，否则可能死锁。

## 服务快照为什么必要？

假设模型 A 连接正在被使用，B 准备接替。消费者在卸载时可能需要用旧服务完成清理，所以运行时需要保留本轮注入的对象引用，阻止新的调用获取退休服务，依赖者清理后再关闭旧提供者。

快照记录的是本次激活使用的服务引用，不是对象深拷贝，也无法撤销已被应用代码泄漏出去的引用。ctx.get 是动态查询，不能代替明确的生命周期依赖声明。

## 实现路线

reflect.ts 包含 ServiceContainer、服务表和协调；fiber.ts 保存依赖和快照；service.ts 演示自动提供服务的基类；services.ts 定义 Mock LLM、Tools、AgentLoop。

这一阶段使用全局串行协调器，便于理解。缺失依赖会保持 pending，循环依赖没有复杂诊断；慢 setup 可能拖住全局。第十课将改成每 Fiber 独立的调度机制。

## 实践与延伸

原练习 npm run demo 演示先装消费者、后装提供者，以及模型 A 换到 B，历史记录 25 项测试通过。

练习：颠倒两个 provider 的安装顺序，消费者仍应等到全部服务就绪。重复卸载同一个 provider，验证清理幂等。注意这种服务管理不自动取消已开始的业务请求。

## 配套工程与源码

[下载第 8 课完整 TypeScript 工程（ZIP）](/examples/harness-08.zip)

解压后进入 `harness-08` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>service.ts · 12 行</summary>

```ts
import type { Context } from './context.ts'
import { init } from './types.ts'
export abstract class Service {
  static readonly init: typeof init = init
  readonly ctx: Context
  readonly name: string
  constructor(ctx: Context, name?: string) {
    this.ctx = ctx
    this.name = name ?? (this.constructor as { provide?: string }).provide ?? ''
    ctx.provide(this.name, this)
  }
}
```

</details>

<details><summary>services.ts · 14 行</summary>

```ts
import { Service, type Context } from './index.ts'
export interface Llm { generate(input: string): string }
export interface Tools { list(): string[] }
declare module './context.ts' { interface Services { llm: Llm; tools: Tools; agentLoop: AgentLoop; cache: string; db: { name: string }; clock: { now(): number } } }
export class AgentLoop extends Service {
  static inject = ['llm', 'tools']
  constructor(ctx: Context) { super(ctx, 'agentLoop') }
  run(input: string) { return `${this.ctx.llm.generate(input)}; tools=${this.ctx.tools.list().join(',')}` }
}
export const model = { name: 'model', apply(ctx: Context, config: { name: string }) { ctx.provide('llm', { generate: (input: string) => `${config.name}: ${input}` }) } }
export class ToolRuntime extends Service implements Tools {
  constructor(ctx: Context) { super(ctx, 'tools') }
  list() { return ['get_time'] }
}
```

</details>

<details><summary>reflect.ts · 105 行</summary>

```ts
import type { Context } from './context.ts'
import type { Fiber } from './fiber.ts'
export type Impl = { name: string; value: unknown; fiber: Fiber; revision: number; retiring: boolean }
// One serialized reconciliation queue. Setup/cleanup must not await this queue.
export class ServiceContainer {
  private store = new Map<string, Impl>()
  private revision = 0
  private task?: Promise<void>
  private dirty = false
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
    this.schedule()
    return () => { if (this.store.get(name) === impl) { impl.retiring = true; this.schedule() } }
  }
  private fibers(): Fiber[] { return this.root.registry.values().flatMap(r => [...r.fibers]) }
  missing(fiber: Fiber): string[] { return fiber.dependencies.filter(n => !this.getImpl(n)) }
  private invalid(fiber: Fiber): boolean { return fiber.dependencies.some(n => this.getImpl(n) !== fiber.snapshot.get(n)) }
  private async withdraw(impl: Impl) {
    impl.retiring = true
    // Dependents keep their old snapshots until their cleanup completes.
    for (const f of this.fibers()) {
      if (f.state === 'active' && f.dependencies.some(n => f.snapshot.get(n) === impl)) await this.stop(f, f.closing)
    }
    if (this.store.get(impl.name) === impl) this.store.delete(impl.name)
    if (impl.fiber.provided.get(impl.name) === impl) impl.fiber.provided.delete(impl.name)
    if (impl.fiber.snapshot.get(impl.name) === impl) impl.fiber.snapshot.delete(impl.name)
  }
  private async stop(f: Fiber, permanent: boolean, failure = false) {
    if (f.state === 'disposed' || f.state === 'unloading') return
    f.state = 'unloading'
    // First make all of this provider's services unavailable to NEW consumers.
    for (const impl of f.provided.values()) impl.retiring = true
    // Ownership: old activation's children are discarded even when parent will restart.
    for (const child of [...f.children].reverse()) { child.closing = true; await this.stop(child, true) }
    // Dependencies: stop other consumers before closing the actual resources.
    // Keep the provider's own snapshot during its cleanup.
    const provided = [...f.provided.values()]
    for (const impl of provided) {
      for (const consumer of this.fibers()) {
        if (consumer.state === 'active' && consumer.dependencies.some(n => consumer.snapshot.get(n) === impl)) await this.stop(consumer, consumer.closing)
      }
    }
    try { await f.release() } catch (e) { this.errors.push(e); f.error = e; failure = true }
    for (const impl of provided) await this.withdraw(impl)
    f.snapshot.clear()
    if (permanent || f.closing) { f.state = 'disposed'; this.root.registry.detach(f) }
    else f.state = failure ? 'failed' : 'pending'
  }
  private async start(f: Fiber) {
    f.snapshot.clear()
    for (const name of f.dependencies) f.snapshot.set(name, this.getImpl(name)!)
    f.state = 'loading'
    try {
      const cleanup = await f.setup!()
      if (typeof cleanup === 'function') f.track(cleanup)
      else if (cleanup !== undefined) throw new TypeError('invalid plugin return value')
      if (f.closing || this.invalid(f) || f.parent?.fiber.closing) await this.stop(f, f.closing || !!f.parent?.fiber.closing)
      else f.state = 'active'
    } catch (e) { f.error = e; this.errors.push(e); await this.stop(f, f.closing, true) }
  }
  private async reconcile() {
    while (true) {
      if (this.root.fiber.closing && this.root.fiber.state !== 'disposed') { await this.stop(this.root.fiber, true); continue }
      const all = this.fibers()
      const closing = all.find(f => f.closing && f.state !== 'disposed')
      if (closing) { await this.stop(closing, true); continue }
      const retiring = [...this.store.values()].find(i => i.retiring)
      if (retiring) { await this.withdraw(retiring); continue }
      const invalid = all.find(f => f.state === 'active' && this.invalid(f))
      if (invalid) { await this.stop(invalid, false); continue }
      const next = all.find(f => f.state === 'pending' && f.parent?.fiber.state === 'active' && !this.missing(f).length)
      if (next) { await this.start(next); continue }
      break
    }
  }
  schedule(): void {
    this.dirty = true
    if (!this.task) {
      this.task = Promise.resolve().then(async () => {
        while (this.dirty) { this.dirty = false; await this.reconcile() }
      }).finally(() => { this.task = undefined; if (this.dirty) this.schedule() })
    }
  }
  async flush(): Promise<void> { this.schedule(); while (this.task) await this.task }
}
```

</details>

<details><summary>demo.ts · 16 行</summary>

```ts
import { Context } from './index.ts'
import { AgentLoop, ToolRuntime, model } from './services.ts'
const app = new Context()
const agent = app.plugin(AgentLoop)
await app.flush()
console.log('1', agent.state, 'missing:', app.reflect.missing(agent))
app.plugin(ToolRuntime)
const first = app.plugin(model, { name: 'Mock DeepSeek' })
await app.flush()
console.log('2', agent.state, app.agentLoop.run('hello'))
await first.dispose()
console.log('3', agent.state, app.get('agentLoop'))
app.plugin(model, { name: 'Mock Qwen' })
await app.flush()
console.log('4', agent.state, app.agentLoop.run('hello'))
await app.dispose()
```

</details>

### 运行说明与实现边界

本课从第七课 zip 中的 `Context`、`Registry`、`Fiber`、三种插件类型及 Symbol init 钩子继续演化。保留原型继承、callback 身份、独立实例及父子归属，新增 `ServiceContainer`、`Service`、依赖声明和服务快照。此代码是独立教学框架，不是原版 Cordis 的替代品。

**运行**

Node.js >= 22.18：

```bash
npm run demo
npm test
npm install # 仅类型检查需要开发依赖
npm run check
```

Node.js 22.16 可使用 `node --experimental-strip-types demo.ts` 和 `node --experimental-strip-types --test test.ts`。实际验证环境 Node 22.16.0、TypeScript 5.8.3；25 项测试和严格类型检查通过。没有网络模型调用，不需要 GPU 或运行时依赖。

**文件**

- `types.ts`：插件形式、Inject、状态、Symbol init。
- `context.ts`：根 Proxy、子 Context、provide/get/inject、类型扩展。
- `registry.ts`：沿用第七课插件身份与 Fiber 创建机制。
- `fiber.ts`：依赖列表、运行时服务快照、资源跟踪。
- `reflect.ts`：服务注册表、ACTIVE 检查、串行 reconciliation、依赖级联停止与重启。
- `service.ts`：构造时自动提供服务的基类。
- `services.ts`：简化的 Mock LLM、Tools、AgentLoop，展示模块扩展。
- `demo.ts`：先装消费者、后装提供者；拔掉模型再换一个。
- `test.ts`：25 项运行测试；`type-experiments.ts`：编译期反例。

**学习入口**

```ts
import { Context } from './index.ts'
import { AgentLoop, ToolRuntime, model } from './services.ts'
const app = new Context()
const consumer = app.plugin(AgentLoop)
await app.flush()
console.log(consumer.state) // pending
app.plugin(ToolRuntime)
const provider = app.plugin(model, { name: 'A' })
await app.flush()
console.log(app.agentLoop.run('hello'))
await provider.dispose()
console.log(consumer.state) // pending
app.plugin(model, { name: 'B' })
await app.flush()
console.log(app.agentLoop.run('hello'))
await app.dispose()
```

**语义与边界**

- `ctx.plugin()` 返回非 Thenable Fiber；`await fiber.ready` 等待全局协调队列稳定并在该 Fiber FAILED 时抛错。PENDING 也算稳定，不代表一定 ACTIVE。`app.flush()` 等待当前可运行的工作全部结束，不等待永远缺失的依赖。
- 每个服务注册记录含名字、对象、提供者 Fiber 和递增 revision；只允许一个登记项。`getImpl` 仅公开 ACTIVE、未退休、未请求卸载的服务。`ctx.get` 是显式动态查找，不建立生命周期依赖。直接 `ctx.xxx` 使用本 Fiber 快照（显式注入和自提供服务），不向祖先回退，区别于原版。
- `provide` 返回请求撤销的同步函数；随后 `await app.flush()` 可确认协调完成。在 provider/consumer 清理前保留快照引用，先停止依赖者再关闭提供者本地资源。快照不是对象深拷贝，也不能撤销已被外部持有的引用。撤销单个服务时不停止提供者本身。旧撤销函数按 Impl 身份判断。
- 与原版不同，本课使用一个全局串行协调器，依赖变化通过扫描和 Impl 引用比较处理，而非每 Fiber 的 epoch/inertia。独立插件初始化不会并行，循环依赖只停在 pending，不检测/报出环。父插件 ACTIVE 后才加载子插件；重启时销毁旧子树，重新执行 setup 创建新子树。
- **禁止在 setup 或 cleanup 内 await `ctx.flush()`、`fiber.ready`、`fiber.dispose()` 或 `registry.delete()`**，否则会等待自身所在的协调队列而死锁。可在回调中声明子插件、注册或请求撤销服务；在应用入口等待稳定。异步 setup 必须最终结束；没有超时/取消、并发状态切换、自动重试 FAILED、配置 Schema、完整 Event Bus 或生产级故障隔离。清理异常记录到 `app.reflect.errors`，其余清理继续。`dispose` 最终移除实例，但不因清理错误拒绝；需检查 errors。
- `Context` 的类型扩展与已知服务的泛型参数只提供编译期帮助，不能证明 ACTIVE 或验证运行时对象。任意未声明服务可通过 `get` 查找为 unknown。原版根属性读取可以查看 LOADING 提供者，本课根读取和 get 都采用严格 ACTIVE 检查；原版 `has`/`set` trap、祖先快照继承、异步 effect、配置重启与可 await 的 Fiber Proxy 暂未实现。
- 不是安全沙箱。插件被视为可信代码；已启动的 Agent 请求也不会因为服务注销就自动取消。需要业务层 AbortSignal、排空请求等机制。

**真实源码阅读**

重点：service.ts、reflect.ts、registry.ts、fiber.ts，以及 docs/04-service.md。第九课研究 Event Bus，第十课再实现每 Fiber 的异步状态切换。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
1 pending missing: [ 'llm', 'tools' ]
2 active Mock DeepSeek: hello; tools=get_time
3 pending undefined
4 active Mock Qwen: hello; tools=get_time
```

</details>
