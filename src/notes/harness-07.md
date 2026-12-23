---
title: "手写 Mini Cordis：Context 与 Plugin"
date: "2026-12-16"
description: "理解根与子 Context、插件定义身份、Runtime 和 Fiber 实例，从一套最小插件系统开始。"
series: agent
shortTitle: "手写 Mini Cordis"
subtitle: "Context & Plugins"
topic: deepseek-harness
lesson: 7
tags: [Cordis, Context, Plugin, Runtime, Fiber, Proxy]
draft: false
---

前六课构建了 Agent 的业务模块。从这一课开始，我把注意力转向组织这些模块的基础设施。不先做复杂 DI，而先解决一个问题：插件如何安装，并且可以独立卸载？

[下载第 7 课完整 TypeScript 工程（ZIP）](/examples/harness-07.zip) · [GitHub 完整实战源码](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-07)

## 五个概念的关系

- Context：插件运行时访问共享框架能力的入口。
- Plugin：一份功能定义，可使用函数、对象或 class 表示。
- Registry：记住插件定义的身份，并管理已创建实例。
- Runtime：同一插件定义对应的运行管理记录。
- Fiber：一次具体的安装，持有独立的状态与资源。

```text
Root Context
  └── Registry
        └── Runtime (Hello plugin definition)
              ├── Fiber A -> child Context A
              └── Fiber B -> child Context B
```

同一个函数对象被安装两次，可以对应同一 Runtime 但有两个 Fiber。即使两个函数代码完全相同，如果它们是不同的函数对象，也不一定是同一插件定义。

## 同一插件的两个实例与一棵插件树

先看 experiments.ts 中的 Object.create。子对象沿原型链读到共享属性，自己的字段则留在本层。再看 getter，访问从子对象开始时，receiver 决定了 getter 中的 this。这个细节决定了读取 pluginName 时，看到的是当前插件还是根上下文。

demo.ts 接着把同一个 hello 函数装两次。Registry 认出同一份插件定义，所以只有一个对应的 Runtime，但两次安装各有配置、Fiber 和清理函数。suite 通过自己的 ctx 安装 Worker，归属关系就记录在这次调用上。卸载 suite 时观察另外两个 hello 实例是否还在。

<figure class="hx"><figcaption>同一插件的两个实例与一棵插件树</figcaption><div class="hx-map"><div><span>根 Context<small>root #0</small></span></div><div><span>hello #1<small>配置 A</small></span><span>hello #2<small>配置 B</small></span><span>suite #3<small>父插件</small></span></div><div><span>suite #3 → Worker #4<small>仅属于 suite</small></span></div></div><section data-scenarios="[[&quot;安装与卸载&quot;, [&quot;挂载｜两次安装 hello，配置分别是 A、B。&quot;, &quot;就绪｜hello 共享 Runtime，fibers.size = 2。&quot;, &quot;对象插件｜suite 在自己的上下文中安装 Worker。&quot;, &quot;实例树｜root 下有 hello #1、hello #2、suite #3。Worker #4 属于 suite。&quot;, &quot;卸载 suite｜先清理 Worker，再执行 suite cleanup。&quot;, &quot;根节点｜两个 hello 仍处于 active。&quot;, &quot;卸载根｜按 B、A 的次序执行清理。&quot;]], [&quot;只卸载 A&quot;, [&quot;安装｜hello #1 和 #2 已就绪。&quot;, &quot;释放 #1｜只调用 cleanup: A。&quot;, &quot;再次查看｜#2 保留配置 B，共享 Runtime 仍有一个实例。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">安装与卸载</button><button type="button">只卸载 A</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 为什么要有子 Context？

插件需要访问共享框架能力，同时知道自己属于谁。以原型继承组织 Context 可以共享方法而保留本地身份；Proxy 可以为特定属性提供动态查找。

```js
const root = { shared: { count: 0 } }
const child = Object.create(root)
child.name = 'worker'
child.shared.count += 1
console.log(root.shared.count) // 1
```

继承不等于深拷贝。共享对象的修改对其他引用可见，子对象自己的属性仍然独立。Proxy 的 receiver 也很重要：getter 通过正确的接收者读取本地信息。第七课的 Proxy 只是为了练习这些语义，尚未实现完整服务查找。

## 一个最小安装接口

以下片段沿用个人教学项目的接口：

```ts
const app = new Context()
const fiber = app.plugin({
  name: 'hello',
  apply(ctx) {
    console.log(ctx.pluginName, ctx.fiber.uid)
    ctx.effect(() => () => console.log('cleanup'))
  }
})
await fiber.ready
await fiber.dispose()
await app.dispose()
```

plugin 立即返回 Fiber，setup 在 microtask 中运行。ready 等待该实例初始化，并不默认等待任意后代。effect 登记在当前 Fiber；父插件卸载时先处理子插件，再清理本地资源。

## 对比普通对象管理

手动 new 一个模块也能提供能力，但如果不同模块需要统一安装机制、拥有独立实例、跟踪父子关系和释放资源，则 registry + fiber 将这些工作集中起来。下一课会继续添加服务容器与依赖条件。

## 文件与实践

experiments.ts 用小实验观察 Object.create、Proxy 和 receiver；context.ts 负责根与子 Context；registry.ts 管身份与实例；fiber.ts 管 setup、ready 和卸载；demo.ts / test.ts 验证行为。

原练习里运行 npm run experiments、npm run demo、npm test，记录有 21 项测试通过。尝试把同一插件安装两次、只移除其中一个，再调用根 dispose 检查两个实例和子插件清理。还要验证清理函数重复调用时不会重复产生副作用。

此阶段不含自动 DI、事件总线、配置热更新或强制取消。插件是可信程序代码，Context 不是安全沙箱。

## JavaScript 原型链、Proxy 与 Reflect

普通对象属性查找顺着原型链向上；Object.create(root) 创建以 root 为原型的新对象，子对象不必复制根对象的方法。教学 `Context.extend` 通过 Reflect.ownKeys 加 Object.getOwnPropertyDescriptor 保留 symbol、getter 和不可枚举属性。相比 Object.assign，这不会把 getter 提前求值成普通字段。

`new Proxy(target, { get(target, prop, receiver) {...} })` 拦截属性读取。Reflect.get(target, prop, receiver) 保留真实接收者，所以共享 getter 能看到调用它的子 Context。在这一阶段，Proxy 的动态属性是 pluginName，还没有 LLM 服务查找。

## 插件的三种表示

| 形式 | 安装过程 | 生命周期 |
| --- | --- | --- |
| 函数 | (ctx, config) => cleanup | 返回同步或异步清理 |
| 对象 | { name, apply(ctx, config) } | 用 apply 声明行为 |
| class | new Plugin(ctx, config) | 可选 Symbol init 钩子 |

`types.ts` 使用函数类型、构造签名和 union 表达这三个入口，registry 归一化安装过程并保留 callback 的身份；这里仅识别普通 ES class，不承诺支持转译后的构造器。类实例可能有 Symbol init 方法，和构造函数不同，它能够异步获取资源。

## Registry、Runtime、Fiber 与模块扩展

同一个 callback 多次安装共享 Runtime，创建新的 Fiber 和子 Context；registry.delete 则卸载当时登记的同身份实例。父插件调用 ctx.plugin 时，新 Fiber 属于父节点，卸载父插件会先等待子树清理。函数定义的身份和实例 UID 是两回事。

`declare module './context.ts'` 是 TypeScript 声明合并机制，可以让插件模块为 Context 类型添加字段；编译器知道字段不代表运行时存在。根 Context 也不是全局单例；创建两个根应拥有相互隔离的注册表和插件树。

原版 Cordis 阅读路径：`packages/cordis/src/context.ts`、`registry.ts`、`reflect.ts`、`fiber.ts`。上游 Context 支持动态服务查找、Fiber Proxy 可等待、依赖快照以及更复杂的生命周期；本课的独立 Mini Cordis 仅建模原型、身份和清理，显式 await fiber.ready。

## 动手实验

1. 运行 experiments.ts，在原型对象加入 getter；用 Reflect.get 的不同 receiver 验证 this 的变化。
2. 将同一函数插件装两次，再装一个 class 与对象插件；查看 Runtime、Fiber UID 和父子归属。
3. 插件注册定时器 cleanup，删除父插件后仍保留独立的兄弟插件；验证幂等 dispose。
4. 用 type-experiments.ts 对比静态类型错误与运行时行为。不要在 setup/cleanup 等待自身或祖先的 dispose，也不要认为 Context 是安全沙箱。

<figure class="hx"><figcaption>安装与卸载插件树</figcaption><div class="hx-map"><div><span>Context<small>属性继承</small></span></div><div><span>Registry<small>插件身份</small></span></div><div><span>Runtime<small>多个 Fiber</small></span></div><div><span>Fiber<small>独立资源与子树</small></span></div></div><section data-scenarios="[[&quot;重复安装&quot;, [&quot;步骤 1｜根 Registry 接收 hello 定义&quot;, &quot;步骤 2｜创建 Runtime 和 Fiber A&quot;, &quot;步骤 3｜再次安装同一 callback，创建 Fiber B&quot;, &quot;步骤 4｜卸载 A，B 仍存在&quot;]], [&quot;父子插件&quot;, [&quot;步骤 1｜父 Fiber P 激活&quot;, &quot;步骤 2｜P.ctx.plugin 创建子 Fiber C&quot;, &quot;步骤 3｜dispose P，先等待 C 清理&quot;, &quot;步骤 4｜再清理 P，独立兄弟插件不受影响&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">重复安装</button><button type="button">父子插件</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

## 配套工程与源码

[下载第 7 课完整 TypeScript 工程（ZIP）](/examples/harness-07.zip)

解压后进入 `harness-07` 目录。下列文件可以直接展开阅读，工程中还包含其余模块和自动化测试。

<details><summary>context.ts · 44 行</summary>

```ts
import { Registry } from './registry.ts'
import { Fiber } from './fiber.ts'
import type { Cleanup, Plugin } from './types.ts'
export class Context {
  declare readonly root: Context
  declare readonly registry: Registry
  declare readonly fiber: Fiber
  constructor() {
    const self = new Proxy(this, {
      get(target, prop, receiver) {
        if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver)
        // A virtual property for learning receiver; real Cordis resolves services here.
        if (prop === 'pluginName') return (receiver as Context).fiber.name
        return Reflect.get(target, prop, receiver)
      }
    })
    Object.defineProperties(this, {
      root: { value: self },
      registry: { value: new Registry() },
      fiber: { value: new Fiber(self, null, 0) },
    })
    return self
  }
  extend<M extends object = Record<never, never>>(meta: M = {} as M): this & M {
    const child = Object.create(this) as this & M
    for (const key of Reflect.ownKeys(meta)) {
      Object.defineProperty(child, key, Reflect.getOwnPropertyDescriptor(meta, key)!)
    }
    return child
  }
  plugin(plugin: Plugin<undefined>): Fiber
  plugin<C>(plugin: Plugin<C>, config: C): Fiber
  plugin<C>(plugin: Plugin<C>, config?: C): Fiber {
    return this.registry.mount(this, plugin, config as C)
  }
  effect(setup: () => Cleanup | void): () => Promise<void> {
    return this.fiber.effect(setup)
  }
  dispose(): Promise<void> { return this.fiber.dispose() }
}
// Module augmentation declares a virtual property; Proxy implements it at runtime.
declare module './context.ts' {
  interface Context { readonly pluginName: string }
}
```

</details>

<details><summary>registry.ts · 50 行</summary>

```ts
import type { Context } from './context.ts'
import { Fiber } from './fiber.ts'
import { init, type Plugin, type PluginInstance, type SetupResult } from './types.ts'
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
    const fiber = new Fiber(ctx, runtime, ++this.counter)
    runtime.fibers.add(fiber)
    ctx.fiber.children.add(fiber)
    fiber.start(async () => {
      // Native ES classes only; normal functions must be called, not constructed.
      if (/^class\s/.test(Function.prototype.toString.call(callback))) {
        const instance = Reflect.construct(callback, [fiber.ctx, config]) as PluginInstance
        return instance[init]?.()
      }
      return Reflect.apply(callback, undefined, [fiber.ctx, config]) as SetupResult | Promise<SetupResult>
    })
    return fiber
  }
  detach(fiber: Fiber) {
    const runtime = fiber.runtime
    if (!runtime) return
    runtime.fibers.delete(fiber)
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

<details><summary>demo.ts · 35 行</summary>

```ts
import { Context, init, type Fiber } from './index.ts'
const app = new Context()
const trace: string[] = []
const hello = (ctx: Context, config: { text: string }) => {
  trace.push(`${ctx.pluginName}#${ctx.fiber.uid}: ${config.text}`)
  ctx.effect(() => () => { trace.push(`cleanup: ${config.text}`) })
}
class Worker {
  private ctx: Context
  constructor(ctx: Context) { this.ctx = ctx }
  async [init]() { trace.push(`class: ${this.ctx.pluginName}`) }
}
const a = app.plugin(hello, { text: 'A' })
const b = app.plugin(hello, { text: 'B' })
let child!: Fiber
const parent = app.plugin({ name: 'suite', apply(ctx) {
  trace.push(`object: ${ctx.pluginName}`)
  child = ctx.plugin(Worker)
  return () => { trace.push('suite cleanup') }
}})
console.log('after mount:', trace, a.state)
await Promise.all([a.ready, b.ready, parent.ready])
await child.ready
console.log('shared runtime:', app.registry.get(hello)?.fibers.size)
function tree(f: Fiber, depth = 0) {
  console.log('  '.repeat(depth) + `${f.name}#${f.uid} (${f.state})`)
  for (const c of f.children) tree(c, depth + 1)
}
tree(app.fiber)
console.log(trace)
await parent.dispose()
console.log('after disposing suite:')
tree(app.fiber)
await app.dispose()
console.log(trace)
```

</details>

<details><summary>experiments.ts · 18 行</summary>

```ts
// Standalone JavaScript/TypeScript experiments for chapter 7.
const parent = { name: 'parent', shared: { count: 0 }, get label() { return this.name } }
const child = Object.create(parent) as typeof parent
child.name = 'child'
child.shared.count++
console.log('prototype:', Object.getPrototypeOf(child) === parent)
console.log('own name:', Object.hasOwn(child, 'name'), parent.name, child.name)
console.log('shared count:', parent.shared.count)
const target = { name: 'root', get label() { return this.name } }
const proxy = new Proxy(target, {
  get(t, key, receiver) {
    console.log('get:', String(key))
    return Reflect.get(t, key, receiver)
  },
})
const derived = Object.create(proxy) as typeof target
Object.defineProperty(derived, 'name', { value: 'plugin' })
console.log('receiver:', derived.label)
```

</details>


### 补充源码：其余核心实现

以下是工程中的实际文件，可展开逐个阅读；自动化测试与配置在 GitHub 仓库及 ZIP 中完整保留。

<details><summary>types.ts · 11 行</summary>

```ts
import type { Context } from './context.ts'
export type Cleanup = () => void | Promise<void>
export type SetupResult = void | Cleanup
export const init = Symbol('plugin.init')
export type PluginInstance = { [init]?: () => SetupResult | Promise<SetupResult> }
export type FunctionPlugin<C> = (ctx: Context, config: C) => SetupResult | Promise<SetupResult>
// `object` permits ordinary classes that don't implement the optional init hook.
export type ClassPlugin<C> = new (ctx: Context, config: C) => object
export type ObjectPlugin<C> = { name?: string; apply: FunctionPlugin<C>; call?: never }
export type Plugin<C = undefined> = FunctionPlugin<C> | ClassPlugin<C> | ObjectPlugin<C>
export type State = 'pending' | 'loading' | 'active' | 'failed' | 'disposing' | 'disposed'
```

</details>

<details><summary>fiber.ts · 87 行</summary>

```ts
import type { Context } from './context.ts'
import type { Runtime } from './registry.ts'
import type { Cleanup, SetupResult, State } from './types.ts'
export class Fiber {
  readonly ctx: Context
  readonly parent: Context | null
  readonly children = new Set<Fiber>()
  private cleanups: (() => Promise<void>)[] = []
  private closing = false
  private disposal?: Promise<void>
  private _state: State
  private _ready: Promise<void> = Promise.resolve()
  readonly runtime: Runtime | null
  readonly uid: number
  constructor(ctx: Context, runtime: Runtime | null, uid: number) {
    this.runtime = runtime
    this.uid = uid
    this.parent = runtime ? ctx : null
    this.ctx = runtime ? ctx.extend({ fiber: this }) : ctx
    this._state = runtime ? 'pending' : 'active'
  }
  get name() { return this.runtime?.name ?? 'root' }
  get state() { return this._state }
  get ready() { return this._ready }
  assertOpen() {
    if (this.closing || !['loading', 'active'].includes(this.state)) throw new Error('inactive context')
  }
  start(setup: () => Promise<SetupResult>) {
    if (!this.runtime || this.state !== 'pending') throw new Error('invalid start')
    this._state = 'loading'
    this._ready = Promise.resolve().then(async () => {
      if (this.closing) throw new Error('plugin disposed before loading')
      try {
        const cleanup = await setup()
        if (typeof cleanup === 'function') this.track(cleanup)
        else if (cleanup !== undefined) throw new TypeError('invalid plugin return value')
        this._state = 'active'
      } catch (error) {
        this.closing = true
        this._state = 'failed'
        try { await this.release() }
        catch (cleanupError) { throw new AggregateError([error, cleanupError], 'setup and cleanup failed') }
        throw error
      }
    })
    // Failure belongs to this fiber. Explicit await of ready still rejects.
    void this._ready.catch(() => {})
  }
  private track(cleanup: Cleanup): () => Promise<void> {
    let task: Promise<void> | undefined
    const off = () => task ??= Promise.resolve().then(cleanup)
    this.cleanups.push(off)
    return off
  }
  effect(setup: () => Cleanup | void): () => Promise<void> {
    this.assertOpen()
    const cleanup = setup()
    if (cleanup === undefined) return async () => {}
    if (typeof cleanup !== 'function') throw new TypeError('invalid effect')
    return this.track(cleanup)
  }
  private async release() {
    const errors: unknown[] = []
    // Educational policy: children first, then local cleanup in reverse order.
    for (const child of [...this.children].reverse()) {
      try { await child.dispose() } catch (e) { errors.push(e) }
    }
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      try { await cleanup() } catch (e) { errors.push(e) }
    }
    if (errors.length) throw new AggregateError(errors, 'cleanup failed')
  }
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal
    this.closing = true
    this.disposal = Promise.resolve().then(async () => {
      try { await this.ready } catch { /* setup error already exposed via ready */ }
      this._state = 'disposing'
      try { await this.release() }
      finally {
        this._state = 'disposed'
        this.ctx.registry.detach(this)
      }
    })
    return this.disposal
  }
}
```

</details>

<details><summary>index.ts · 4 行</summary>

```ts
export * from './context.ts'
export * from './registry.ts'
export * from './fiber.ts'
export * from './types.ts'
```

</details>

<details><summary>type-experiments.ts · 14 行</summary>

```ts
import { Context } from './index.ts'
// Compiled only by tsc. Function intentionally not invoked.
export function checkTypes(app: Context) {
  const hello = (_ctx: Context, config: { text: string }) => { console.log(config.text) }
  app.plugin(hello, { text: 'hello' })
  // @ts-expect-error config.text must be string
  app.plugin(hello, { text: 123 })
  // @ts-expect-error required config missing
  app.plugin(hello)
  const child = app.extend({ project: 'MoliDSH' })
  const value: string = child.project
  const label: string = child.pluginName
  return { value, label }
}
```

</details>

### 运行说明与实现边界

这是独立教学实现，不是原仓库的替换补丁。Node.js >= 22.18，无运行时第三方依赖。

```bash
npm run experiments  # Object.create / Proxy / receiver
npm run demo         # 三种插件、同一 Runtime、多实例、插件树
npm test             # 21 项自动化测试
npm install          # 仅开发依赖
npm run check        # strict TypeScript 类型检查，含 @ts-expect-error 反例
```

Node 22.16 可直接用 `node --experimental-strip-types experiments.ts`、`node --experimental-strip-types demo.ts`、`node --experimental-strip-types --test test.ts`。

**阅读顺序**

1. experiments.ts：原型、共享对象、getter 的 receiver。
2. types.ts：三种插件、Cleanup、Symbol init。
3. context.ts：根 Proxy、extend、插件方法委托、模块扩展。
4. registry.ts：函数身份与 Runtime、每次挂载新 Fiber。
5. fiber.ts：异步 setup、ready、资源记录、递归卸载与异常隔离。
6. demo.ts / test.ts：可观察行为。type-experiments.ts：编译期反例。

**使用**

```ts
import { Context } from './index.ts'
const app = new Context()
const fiber = app.plugin({ name: 'hello', apply(ctx) {
  console.log(ctx.pluginName, ctx.fiber.uid)
  ctx.effect(() => () => console.log('cleanup'))
}})
await fiber.ready
await fiber.dispose()
await app.dispose()
```

`ctx.plugin` 立即返回实例，setup 在 microtask 中启动。`.ready` 是当前实例的初始化 Promise，不等待所有未显式等待的后代。`ctx.effect` 同步注册、支持异步清理；插件的 setup 可异步返回清理函数。父节点先等待子节点清理，然后按本地注册逆序清理。`registry.delete` 卸载调用时登记的所有同身份实例。根 Context dispose 后不能重新使用。

**与 Mini Harness 的差异**

- 原版 `Context` root Proxy 查找服务，教学 Proxy 只提供虚拟属性 `pluginName` 用于演示 receiver。
- 原版通过 `Inject`、服务快照和 epoch 实现依赖到齐自动启动、重启；本课不实现 DI、服务提供、Event Bus、热重启、配置 Schema。
- 原版返回可 await 的 Fiber Proxy；本课显式使用 `.ready`，返回非 thenable Fiber。
- 仅识别普通 ES 原生 class（不支持转译/绑定构造器）；class 可选 `[init]()`，对象 apply 不绑定对象 this，和原版调用风格相同。
- 原版父子挂载以 effect 归属，逆序取出清理函数但异步清理并发；本课 children Set 单独记录且先子后父、各清理串行。原版状态包括 UNLOADING 等，教学状态为小型状态机。
- 本课假设插件是可信代码；原型和共享对象并非安全沙箱。请勿手动修改内部 Runtime/Fiber/children。不得在 setup/cleanup 中等待自身或祖先的 dispose；未结束的 setup 会阻塞卸载，无强制取消/超时。手动 off 幂等，但仍留在清理列表直到卸载。
- 无真实模型、无真实 Cordis 对照运行；测试验证教学实现自身的契约。Node 22.16 + TS 5.8.3 实测。

<details><summary>查看离线运行输出 · npm run demo</summary>

```text
after mount: [] loading
shared runtime: 2
root#0 (active)
  hello#1 (active)
  hello#2 (active)
  suite#3 (active)
    Worker#4 (active)
[ 'hello#1: A', 'hello#2: B', 'object: suite', 'class: Worker' ]
after disposing suite:
root#0 (active)
  hello#1 (active)
  hello#2 (active)
[
  'hello#1: A',
  'hello#2: B',
  'object: suite',
  'class: Worker',
  'suite cleanup',
  'cleanup: B',
  'cleanup: A'
]
```

</details>


## 完整工程运行指南

<details><summary>展开原实战工程 README（已统一项目命名）</summary>

这是独立教学实现，不是原仓库的替换补丁。Node.js >= 22.18，无运行时第三方依赖。

```bash
npm run experiments  # Object.create / Proxy / receiver
npm run demo         # 三种插件、同一 Runtime、多实例、插件树
npm test             # 21 项自动化测试
npm install          # 仅开发依赖
npm run check        # strict TypeScript 类型检查，含 @ts-expect-error 反例
```

Node 22.16 可直接用 `node --experimental-strip-types experiments.ts`、`node --experimental-strip-types demo.ts`、`node --experimental-strip-types --test test.ts`。

**阅读顺序**

1. experiments.ts：原型、共享对象、getter 的 receiver。
2. types.ts：三种插件、Cleanup、Symbol init。
3. context.ts：根 Proxy、extend、插件方法委托、模块扩展。
4. registry.ts：函数身份与 Runtime、每次挂载新 Fiber。
5. fiber.ts：异步 setup、ready、资源记录、递归卸载与异常隔离。
6. demo.ts / test.ts：可观察行为。type-experiments.ts：编译期反例。

**使用**

```ts
import { Context } from './index.ts'
const app = new Context()
const fiber = app.plugin({ name: 'hello', apply(ctx) {
  console.log(ctx.pluginName, ctx.fiber.uid)
  ctx.effect(() => () => console.log('cleanup'))
}})
await fiber.ready
await fiber.dispose()
await app.dispose()
```

`ctx.plugin` 立即返回实例，setup 在 microtask 中启动。`.ready` 是当前实例的初始化 Promise，不等待所有未显式等待的后代。`ctx.effect` 同步注册、支持异步清理；插件的 setup 可异步返回清理函数。父节点先等待子节点清理，然后按本地注册逆序清理。`registry.delete` 卸载调用时登记的所有同身份实例。根 Context dispose 后不能重新使用。

**与上游实现的差异**

- 原版 `Context` root Proxy 查找服务，教学 Proxy 只提供虚拟属性 `pluginName` 用于演示 receiver。
- 原版通过 `Inject`、服务快照和 epoch 实现依赖到齐自动启动、重启；本课不实现 DI、服务提供、Event Bus、热重启、配置 Schema。
- 原版返回可 await 的 Fiber Proxy；本课显式使用 `.ready`，返回非 thenable Fiber。
- 仅识别普通 ES 原生 class（不支持转译/绑定构造器）；class 可选 `[init]()`，对象 apply 不绑定对象 this，和原版调用风格相同。
- 原版父子挂载以 effect 归属，逆序取出清理函数但异步清理并发；本课 children Set 单独记录且先子后父、各清理串行。原版状态包括 UNLOADING 等，教学状态为小型状态机。
- 本课假设插件是可信代码；原型和共享对象并非安全沙箱。请勿手动修改内部 Runtime/Fiber/children。不得在 setup/cleanup 中等待自身或祖先的 dispose；未结束的 setup 会阻塞卸载，无强制取消/超时。手动 off 幂等，但仍留在清理列表直到卸载。
- 无真实模型、无真实 Cordis 对照运行；测试验证教学实现自身的契约。Node 22.16 + TS 5.8.3 实测。

**原版源码**

- packages/cordis/src/context.ts
- packages/cordis/src/registry.ts
- packages/cordis/src/reflect.ts
- packages/cordis/src/fiber.ts
- docs/02-context.md

</details>

本次重新验证：Node.js v24.24.0，`npm test` 21/21 项通过，`npm run demo` 正常退出。历课测试含回归复用；未访问真实远程模型。
