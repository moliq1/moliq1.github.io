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

[MoliDSH 第 08 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-08) · [下载源码 ZIP](/examples/harness-08.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-08/README.md)

阅读顺序：[`service.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-08/service.ts) · [`reflect.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-08/reflect.ts) · [`services.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-08/services.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-08`，或在仓库中进入 `lessons/lesson-08`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

第七课，我们解决了 Context、PluginRuntime、Fiber 和插件树的问题。

但是，第七课的 Mini Cordis 还没有真正实现插件之间的依赖关系。

今天，我们要解释 DeepSeek Harness 中一个非常核心的设计：

```typescript
class AgentLoop extends Service {

  static inject = [
    'llm',
    'tools',
    'sessions',
    'systemPrompt'
  ]

  constructor(ctx: Context) {
    super(ctx, 'agentLoop')
  }
}
```

为什么 AgentLoop 不需要自己创建 LlmRuntime、ToolRuntime 和 SessionStore？

为什么可以先安装 AgentLoop，再安装它所依赖的模块？

为什么卸载 LlmRuntime 后，AgentLoop 能够自动停止，而重新安装 LlmRuntime 后，AgentLoop 又能够重新启动？

**Cordis 的依赖注入不仅仅是对象的获取机制，更是插件生命周期的协调机制。**

这一点，也是理解 Cordis 与普通 Agent 框架差异的关键。

## 1. 本课知识地图

<figure class="hx"><figcaption>服务如何连接插件</figcaption><div class="hx-map"><div><span>Provider<small>提供服务</small></span></div><div><span>容器<small>按名称登记与解析</small></span></div><div><span>Consumer<small>声明依赖，读取快照</small></span></div><div><span>Fiber<small>协调等待、启动与停止</small></span></div></div></figure>

本课涉及的软件工程概念有：

| 概念                   | 核心问题              |
| -------------------- | ----------------- |
| IoC                  | 谁负责创建和管理对象？       |
| Dependency Injection | 依赖如何交给消费者？        |
| Service Locator      | 消费者如何根据名称获取服务？    |
| Service Registry     | 如何记录服务及其提供者？      |
| Service Snapshot     | 如何保证运行和清理期间的服务引用？ |
| Dependency Graph     | 如何知道服务变化会影响哪些插件？  |
| Hot Plugging         | 如何动态替换服务并恢复消费者？   |

## 第一部分：从普通 Agent 架构到 Cordis

### 2. 为什么需要依赖注入？

我们先暂时不看 Cordis，而是从第二课的 AgentLoop 出发。

#### 2.1 V1：在类内部直接创建依赖

```typescript
class AgentLoop {

  private llm = new DeepSeekAdapter()

  private tools = new ToolRuntime()

  private sessions = new SessionStore()

  async run(input: string) {

    // 使用 llm、tools 和 sessions
  }
}
```

这种方式最直观，但 AgentLoop 与具体实现产生了强耦合。

<figure class="hx"><figcaption>直接创建依赖</figcaption><div class="hx-map"><div><span>AgentLoop</span></div><div><span>DeepSeekAdapter</span><span>ToolRuntime</span><span>Session</span></div></div></figure>

如果想切换到本地 Qwen，需要修改 AgentLoop。

如果想使用 Mock 模型进行单元测试，也需要修改 AgentLoop 或者增加额外的替换逻辑。

如果 SessionStore 需要异步初始化，AgentLoop 还必须负责等待它。

AgentLoop 承担了本不属于自己的职责。

#### 2.2 V2：Constructor Dependency Injection

我们在第二课其实已经采用过类似的设计。

```typescript
interface LlmAdapter {

  generate(input: string): Promise<string>
}

class AgentLoop {

  private llm: LlmAdapter

  constructor(llm: LlmAdapter) {

    this.llm = llm
  }

  async run(input: string) {

    return this.llm.generate(input)
  }
}
```

在应用入口创建具体对象：

```typescript
const llm = new DeepSeekAdapter()

const agent = new AgentLoop(llm)
```

或者替换为：

```typescript
const llm = new OllamaAdapter()

const agent = new AgentLoop(llm)
```

AgentLoop 不需要修改。

这就是构造函数依赖注入。

<figure class="hx"><figcaption>面向接口编程</figcaption><div class="hx-map"><div><span>DeepSeekAdapter</span><span>OllamaAdapter</span></div><div><span>LlmAdapter</span></div><div><span>AgentLoop</span></div></div></figure>

但是，我们仍然需要在应用入口手动创建、传递和管理所有依赖。

#### 2.3 V3：Service Locator

可以进一步引入服务登记表。

```typescript
class ServiceContainer {

  private services =
    new Map<string, unknown>()

  provide<T>(name: string, value: T) {

    this.services.set(name, value)
  }

  get<T>(name: string): T | undefined {

    return this.services.get(name) as T | undefined
  }
}
```

使用：

```typescript
const container = new ServiceContainer()

container.provide('llm', new DeepSeekAdapter())

container.provide('tools', new ToolRuntime())

const llm = container.get<LlmAdapter>('llm')
```

这样消费者只需要知道服务名称，就可以查找到对应对象。

这就是 Service Locator（服务定位器）。

需要注意，这里的泛型断言并不验证实际存储的对象类型。稍后我们会结合 Module Augmentation 进一步处理类型问题。

#### 2.4 V4：Cordis 动态依赖容器

Cordis 在 Service Locator 的基础上，还引入了显式依赖声明与生命周期管理。

```typescript
class AgentLoop extends Service {

  static inject = [
    'llm',
    'tools'
  ]

  constructor(ctx: Context) {

    super(ctx, 'agentLoop')
  }

  async run(input: string) {

    return this.ctx.llm.generate(input)
  }
}
```

应用入口：

```typescript
const app = new Context()

// 故意先挂载消费者
app.plugin(AgentLoop)

app.plugin(LlmRuntime)

app.plugin(ToolRuntime)
```

AgentLoop 可以等待服务就绪之后再执行初始化。

这种机制解决的不只是如何找到对象，而是：

- 什么时候允许消费者启动？
- 服务还没有初始化完成怎么办？
- 服务被卸载后，消费者怎么办？
- 如何清理消费者对旧服务的引用？
- 新服务上线后，如何重新加载消费者？

这些问题就是普通静态 DI 容器与 Cordis 动态插件容器的主要区别。

### 3. IoC、DI 与 Service Locator 的关系

这三个概念很容易混淆。

| 概念              | 全称                   | 含义                      |
| --------------- | -------------------- | ----------------------- |
| IoC             | Inversion of Control | 将对象创建、协调或生命周期等控制权交给外部框架 |
| DI              | Dependency Injection | 由外部提供对象所需要的依赖           |
| Service Locator | 服务定位器                | 消费者通过容器主动查找服务           |
| Cordis          | 动态插件框架               | 结合服务定位、声明式依赖和生命周期管理     |

IoC 是一种更广泛的设计思想，DI 是实现 IoC 的常见方式之一。

而 Service Locator 与传统构造函数 DI 的区别是：

```typescript
// DI：外部把 llm 交给我
constructor(llm: LlmAdapter) {
  this.llm = llm
}
```

```typescript
// Service Locator：我主动获取 llm
constructor(ctx: Context) {
  this.llm = ctx.get('llm')
}
```

Cordis 则采用一种混合方式：

```typescript
static inject = ['llm']

// 通过 Context 获取框架准备好的依赖
ctx.llm
```

因此，不宜简单地把 Cordis 等同于传统的构造函数注入容器。它实际上将依赖声明、服务快照、动态属性访问和插件生命周期组合在了一起。

## 第二部分：本课完整实战源码

### 4. 在第七课基础上扩展 Mini Cordis

本课是在第七课下载项目的基础上进行扩展，而不是重新编写一个无关的 DI 框架。

项目结构：

```plaintext
harness-08/
├── types.ts             # Plugin、Inject、State
├── context.ts           # Context、Proxy、provide、inject
├── registry.ts          # 插件注册与身份管理
├── fiber.ts             # 插件实例与服务快照
├── reflect.ts           # Service Container 与依赖协调
├── service.ts           # Service 基类
├── services.ts          # LLM、Tools、AgentLoop 示例
├── index.ts             # 框架统一入口
├── demo.ts              # 乱序加载与热插拔实验
├── test.ts              # 25 项自动化测试
├── type-experiments.ts  # 编译期类型测试
├── package.json
├── tsconfig.json
└── README.md
```

解压后使用 VS Code 打开：

```bash
# Node.js >= 22.18
npm run demo

# 自动化测试
npm test

# 安装开发依赖并进行类型检查
npm install
npm run check
```

本课没有第三方运行时依赖，不需要 GPU、Ollama 或 API Key。

## 第三部分：精读参考实现的 Service 源码

### 5. 本课源码阅读路线

| 源码                                                                                                                             | 本课关注点           |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| `service.ts`                | Service 基类      |
| `reflect.ts`                | 服务表、Proxy、依赖通知  |
| `registry.ts`              | Inject 声明处理     |
| `fiber.ts`                    | 服务快照、epoch、依赖检查 |
| `agent-loop/src/index.ts` | 真实服务消费者         |
| `tests/compat.ts`                          | 依赖等待、热插拔、服务冲突测试 |

配套阅读：`服务与依赖注入：ctx.llm 是怎么来的`。

这里的参考代码指参考实现仓库中的迷你 Cordis 实现。原始 DeepSeek Harness 的完整实现及兼容性并未在本课独立验证。

### 6. Service 基类到底做了什么？

对照的 `service.ts`。

你可能会惊讶：它的核心实现非常短。

```typescript
export abstract class Service {

  static readonly init:
    typeof symbols.init = symbols.init

  static readonly config:
    typeof symbols.config = symbols.config

  ctx: Context

  name: string

  constructor(ctx: Context, name?: string) {

    name ??=
      (this.constructor as any).provide as string

    this.ctx = ctx

    this.name = name

    ctx.provide(name, this)
  }
}
```

其中最重要的是最后一行：

```typescript
ctx.provide(name, this)
```

Service 基类本身没有负责复杂的依赖注入算法。

它的主要作用是：

**将当前 class 实例自动注册为一个服务。**

### 6.1 从零实现一个 Service

假设我们需要一个 Clock 服务。

```typescript
class ClockService extends Service {

  constructor(ctx: Context) {

    super(ctx, 'clock')
  }

  now() {

    return new Date().toISOString()
  }
}
```

然后：

```typescript
app.plugin(ClockService)
```

框架内部会执行：

```typescript
new ClockService(childContext)
```

进入构造函数：

```typescript
super(ctx, 'clock')
```

Service 基类随即执行：

```typescript
ctx.provide('clock', this)
```

- app.plugin(ClockService) · 安装插件定义
- Registry → Fiber · 创建插件实例及子 Context
- new ClockService(ctx) · 构造业务对象
- super(ctx, 'clock') · 进入 Service 基类构造函数
- ctx.provide('clock', this) · 注册当前业务对象
- Service Registry · 保存 clock → ClockService 实例

等 ClockService 完成初始化后，就可以被其他插件使用。

### 6.2 Plugin 和 Service 是什么关系？

这两个概念不能完全等同。

| 概念            | 职责                |
| ------------- | ----------------- |
| Plugin        | 框架可以安装、运行和卸载的功能模块 |
| Fiber         | 某次插件安装的运行实例       |
| Service       | 插件对外提供的可复用能力      |
| Service Class | 可以自动注册自身的 class   |

一个插件可以不提供任何服务，只注册事件监听器。

一个插件也可以提供多个服务。

例如：

```typescript
function storagePlugin(ctx: Context) {

  ctx.provide('database', {
    query() {}
  })

  ctx.provide('cache', {
    get() {}
  })
}
```

这里是一个 Plugin、一个 Fiber，但提供了两个 Service。

<figure class="hx"><figcaption>一个实例提供多项服务</figcaption><div class="hx-map"><div><span>storagePlugin</span></div><div><span>Fiber</span></div><div><span>database</span><span>cache</span></div></div></figure>

所以，Service 是插件可以提供的一种能力，而 Plugin 是框架管理功能及生命周期的基本单位。

### 7. TypeScript 知识：abstract、static、super

Service 源码中包含了三个值得掌握的 TypeScript 知识点。

#### 7.1 abstract class

```typescript
abstract class Service {

  constructor(
    publicName: string
  ) {}
}
```

`abstract` 表示这是一个抽象类。

TypeScript 不允许直接执行：

```typescript
new Service('clock')
```

但允许继承它：

```typescript
class Clock extends Service {

  constructor() {

    super('clock')
  }
}
```

抽象类可以包含已经实现的方法，也可以定义要求子类实现的抽象方法。

Cordis 的 Service 基类主要用于提供公共的注册行为。

#### 7.2 static 属性

```typescript
class AgentLoop extends Service {

  static inject = ['llm', 'tools']
}
```

这里的 `inject` 属于 class 本身，而不是它创建的实例。

因此：

```typescript
AgentLoop.inject
```

在 AgentLoop 实例尚未创建时就已经可以访问。

这是非常重要的设计。

如果依赖声明必须等到执行构造函数以后才能获取，框架就无法提前判断依赖是否满足。

- Class 本身 · AgentLoop.inject
- AgentLoop.Config · 安装前就可以读取的元数据
- Class Instance · agent.ctx
- agent.run() · 实例创建后拥有的状态与行为

#### 7.3 super 与 this

`super(ctx, 'agentLoop')` 调用父类构造函数。

父类中的：

```typescript
ctx.provide(name, this)
```

此时的 `this` 仍然是正在构造的 AgentLoop 实例，而不是另外创建的 Service 实例。

不过此时子类的构造过程可能尚未完成。

这也是为什么框架不能一注册服务，就立即允许消费者使用它。

## 第四部分：ctx.provide 与服务注册表

### 8. Service Registry 保存的是什么？

普通 DI 容器可能只是：

```typescript
Map<string, object>
```

但是 Cordis 需要知道这个服务由哪个插件提供。

因此，真实 `reflect.ts` 中定义了：

```typescript
export interface Impl {

  name: string

  value: any

  fiber: Fiber
}
```

以及：

```typescript
store: Record<string, Impl> =
  Object.create(null)
```

这里的 `Impl` 表示一个服务实现及其归属信息。

#### Service Registry 示例

| Name      | Value        | Provider |
| --------- | ------------ | -------- |
| llm       | LlmRuntime   | Fiber #1 |
| tools     | ToolRuntime  | Fiber #2 |
| sessions  | SessionStore | Fiber #3 |
| agentLoop | AgentLoop    | Fiber #4 |

一个服务名对应一个服务登记项，同时记录服务对象及其提供者。

这个设计为自动卸载和依赖检查提供了基础。

如果只有服务对象，框架无法知道提供者被卸载时应该删除哪些服务。

### 8.1 为什么使用 Object.create(null)？

我们在第七课学习了原型链。

普通对象：

```typescript
const store = {}

console.log(store.toString)
// function
```

即使没有注册 `toString` 服务，也能通过原型链访问到这个属性。

如果使用：

```typescript
const store = Object.create(null)

console.log(store.toString)
// undefined
```

这个对象没有 `Object.prototype` 原型。

<figure class="hx"><figcaption>服务表的原型</figcaption><div class="hx-map"><div><span>普通对象<small>继承 Object.prototype</small></span><span>Object.create(null)<small>无原型键</small></span></div></div></figure>

用于服务名称索引时，这可以减少继承属性与服务名称发生冲突的问题。

本课教学实现使用的是 `Map<string, Impl>`，同样不需要依赖对象原型作为键值查找机制。

### 9. ctx.provide() 参考代码

打开 `reflect.ts`，重点阅读下面这段代码。

```typescript
provide(
  ctx: Context,
  name: string,
  value?: any
) {

  return ctx.fiber.effect(() => {

    this.props[name] = true

    if (this.store[name]) {

      throw new Error(
        `service "${name}" has been registered`
      )
    }

    const impl: Impl = {
      name,
      value,
      fiber: ctx.fiber
    }

    this.store[name] = impl

    ctx.fiber.store![name] = impl

    if (ctx.fiber.state === FiberState.ACTIVE) {

      this.notify([name])
    }

    // 返回注销服务的清理函数
  })
}
```

这里省略了原版完整的错误信息与注销实现，后面单独分析。

整个函数有四个重点。

#### 9.1 provide 本身就是 Effect

```typescript
return ctx.fiber.effect(...)
```

这是我们第七课学习过的资源归属机制。

注册服务是一种资源获取操作。

因此，卸载插件时，框架可以自动执行对应的服务注销函数。

插件开发者不需要额外维护一份注销清单。

#### 9.2 同名服务不能直接覆盖

```typescript
if (this.store[name]) {
  throw new Error(...)
}
```

假设已经存在一个 `llm` 服务。

如果第二个插件也尝试注册 `llm`，参考实现会拒绝重复注册，而不是静默覆盖。

为什么？

因为其他插件可能已经持有旧服务对象。

静默覆盖会导致：

```plaintext
Service Registry → 新 LLM

AgentLoop A → 旧 LLM

AgentLoop B → 新 LLM
```

整个系统会出现不同的服务引用及生命周期状态。

因此，正确的服务替换通常需要经历旧服务下线、依赖方停止和新服务上线等步骤。

#### 9.3 同时写入两张表

这是整段代码最值得研究的地方。

```typescript
this.store[name] = impl

ctx.fiber.store![name] = impl
```

分别表示：

| 数据结构                   | 职责              |
| ---------------------- | --------------- |
| `ReflectService.store` | 应用的全局服务登记表      |
| `Fiber.store`          | 当前插件运行时可使用的服务快照 |

提供者不仅将服务登记到全局，还将自身提供的服务加入自己的运行时快照。

这也是为什么一个插件可以访问自己提供的服务。

#### 9.4 通知依赖方

```typescript
if (ctx.fiber.state === FiberState.ACTIVE) {

  this.notify([name])
}
```

服务已经注册，不代表服务一定已经可用。

如果提供者处于 LOADING 状态，消费者仍然需要等待。

只有提供者进入 ACTIVE 状态，才满足普通依赖解析的条件。

### 10. 服务注册和服务可用是两回事

假设我们实现一个需要异步初始化的数据库服务。

```typescript
class Database extends Service {

  private connected = false

  constructor(ctx: Context) {

    super(ctx, 'db')
  }

  async [Service.init]() {

    // 模拟连接数据库
    await new Promise<void>(
      resolve => setTimeout(resolve, 1000)
    )

    this.connected = true
  }

  query() {

    if (!this.connected) {

      throw new Error('Database not ready')
    }

    return 'query result'
  }
}
```

执行构造函数时，数据库对象已经被登记到 Service Registry。

但是连接还没有完成。

真实 Cordis 通过 `_getImpl()` 来检查状态。

```typescript
_getImpl(name: string, strict = true) {

  const impl = this.store[name]

  if (!impl) return

  if (
    strict &&
    impl.fiber.state !== FiberState.ACTIVE
  ) {

    return
  }

  return impl
}
```

默认情况下，只返回 ACTIVE 提供者所提供的服务。

注意原版的根 Context 属性访问使用了 `strict = false`，因此根 Context 有可能直接看到尚在初始化中的服务；普通依赖解析与 `ctx.get()` 则采用严格检查。

本课教学实现更保守：根 Context 与普通 `get()` 都只公开 ACTIVE 服务。

## 第五部分：static inject 与依赖声明

### 11. 为什么框架需要提前知道依赖？

假设 AgentLoop 初始化时直接这样做：

```typescript
constructor(ctx: Context) {

  super(ctx, 'agentLoop')

  const llm = ctx.get('llm')
}
```

如果 `llm` 还不存在，会返回 undefined。

AgentLoop 可以自行判断和等待，但每个消费者都需要重复实现类似逻辑。

更好的设计是让框架提前知道：

```typescript
static inject = ['llm', 'tools']
```

于是框架能够在 AgentLoop 的构造函数执行之前，判断：

\\[ \operatorname{Ready}(F) = \bigwedge\_{s\in\operatorname{Inject}(F)} \operatorname{Available}(s) \\]

也就是说，所有必需服务都可用，Fiber 才可以开始加载。

### 11.1 三种插件如何声明依赖？

函数式：

```typescript
function consumer(ctx: Context) {

  console.log(ctx.db)
}

consumer.inject = ['db']

app.plugin(consumer)
```

对象式：

```typescript
const consumer = {

  name: 'consumer',

  inject: ['db'],

  apply(ctx: Context) {

    console.log(ctx.db)
  }
}
```

类式：

```typescript
class Consumer extends Service {

  static inject = ['db']

  constructor(ctx: Context) {

    super(ctx, 'consumer')

    console.log(ctx.db)
  }
}
```

三种插件最终都会将 `inject` 信息传给对应的 Fiber。

### 11.2 Registry 如何处理 Inject？

真实 `registry.ts`：

```typescript
export type Inject =
  | string[]
  | Record<string, any>
```

因此支持两种形式：

```typescript
inject: ['llm', 'tools']
```

以及：

```typescript
inject: {
  llm: null,
  tools: null
}
```

真实的转换函数：

```typescript
export const Inject = {

  resolve(inject: Inject | null | undefined) {

    const result: Record<string, any> =
      Object.create(null)

    if (!inject) return result

    if (Array.isArray(inject)) {

      for (const name of inject) {

        result[name] = null
      }

    } else {

      for (const name of Object.keys(inject)) {

        result[name] = inject[name] ?? null
      }
    }

    return result
  }
}
```

统一转换后：

```typescript
{
  llm: null,
  tools: null
}
```

最后：

```typescript
const fiber = new Fiber(

  ctx,

  config,

  Inject.resolve(plugin.inject),

  runtime
)
```

这就是依赖声明从 Plugin Definition 进入 Fiber 的过程。

参考实现的简化实现主要使用其中的服务名称进行依赖检查，并没有在这里完整实现复杂的依赖配置语义。

### 12. 交互式依赖解析实验

<figure class="hx"><figcaption>先安装消费者，再替换模型</figcaption><div class="hx-map"><div><span>model<small>提供 llm</small></span><span>ToolRuntime<small>提供 tools</small></span></div><div><span>服务容器<small>可用实例与 revision</small></span></div><div><span>AgentLoop<small>声明 llm、tools</small></span></div><div><span>agentLoop<small>供其他插件访问</small></span></div></div><section data-scenarios="[[&quot;更换模型&quot;, [&quot;安装 AgentLoop｜pending，缺少 llm 和 tools。&quot;, &quot;安装工具｜仍然缺少 llm。&quot;, &quot;安装模型｜active，Mock DeepSeek: hello; tools=get_time。&quot;, &quot;卸载模型｜pending，app.get(\&quot;agentLoop\&quot;) 为 undefined。&quot;, &quot;安装新模型｜active，Mock Qwen: hello; tools=get_time。&quot;]], [&quot;先提供服务&quot;, [&quot;启动 ToolRuntime｜tools 可用。&quot;, &quot;安装 Mock Qwen｜llm 可用。&quot;, &quot;安装消费方｜依赖齐全，AgentLoop 启动。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">更换模型</button><button type="button">先提供服务</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这里最重要的区别是：

**PENDING 表示插件仍然安装在系统中，只是暂时不能运行；DISPOSED 表示插件实例已经被卸载。**

重新提供缺失服务，可以激活 PENDING 插件，但不会自动恢复已经 DISPOSED 的插件实例。

## 第六部分：Proxy 服务查找

### 13. ctx.llm 到底是怎样获取服务的？

第七课我们已经学会了 Proxy 和 receiver。

今天将这部分知识用于真正的服务查找。

假设：

```typescript
const consumer = {

  inject: ['llm'],

  apply(ctx: Context) {

    ctx.llm.generate('你好')
  }
}
```

首先 JavaScript 会尝试查找 `ctx.llm`。

由于 `llm` 不是 Context 自己定义的普通属性，访问会沿原型链到达根 Context 的 Proxy。

真实 `reflect.ts` 中：

```typescript
get(target, prop, ctx: Context) {

  if (
    isSpecialProperty(prop) ||
    Reflect.has(target, prop)
  ) {

    return Reflect.get(target, prop, ctx)
  }

  if (!ctx.fiber.runtime) {

    return target.reflect.get(prop, false)
  }

  let fiber = ctx.fiber

  while (true) {

    const impl = fiber.store?.[prop]

    if (impl) return impl.value

    if (prop in fiber.inject) {

      throw new Error(
        `cannot get required service "${prop}" in inactive context`
      )
    }

    if (!fiber.runtime) {

      throw new Error(
        `cannot get property "${prop}" without inject`
      )
    }

    fiber = fiber.parent.fiber
  }
}
```

现在我们逐步分析。

### 13.1 第一层：普通 Context 属性

```typescript
if (
  isSpecialProperty(prop) ||
  Reflect.has(target, prop)
)
```

例如：

```typescript
ctx.plugin
ctx.effect
ctx.registry
ctx.fiber
```

这些属性本来就在 Context 的对象结构中。

直接使用 `Reflect.get()` 获取即可。

### 13.2 第二层：根 Context 特殊规则

```typescript
if (!ctx.fiber.runtime) {
  return target.reflect.get(prop, false)
}
```

根 Fiber 没有 PluginRuntime。

它属于整个应用，而不是某个普通插件，因此可以直接访问全局服务。

例如：

```typescript
app.llm
app.tools
```

### 13.3 第三层：插件服务快照

```typescript
const impl = fiber.store?.[prop]

if (impl) return impl.value
```

普通插件优先访问自身 Fiber 的运行时服务快照。

这不是每次都直接访问全局服务表。

### 13.4 第四层：沿祖先 Fiber 查找

如果当前 Fiber 没有这个服务，也没有声明这个缺失依赖，就继续向父 Fiber 查找：

```typescript
fiber = fiber.parent.fiber
```

因此参考实现支持子插件访问祖先快照中存在的服务。

如果插件自己声明了某个服务，但是当前快照中缺少它，则直接抛出依赖不可用的错误，不会继续向祖先回退。

1. 读取 `childCtx.llm`，根代理收到的 receiver 是 childCtx。
2. 先查当前 Fiber 的服务快照，再按规则查找祖先快照。
3. 到达根 Fiber 仍未找到时抛出错误。

这里要与全局服务表区分开来。

原版插件属性查找沿 Fiber 的快照及祖先关系进行，并不是直接访问所有全局服务。

### 14. ctx.xxx、ctx.get()、ctx.inject() 有什么区别？

这是本课在 API 使用层面最重要的一组知识。

#### 14.1 ctx.xxx：访问已注入服务

```typescript
const consumer = {

  inject: ['db'],

  apply(ctx: Context) {

    ctx.db.query()
  }
}
```

适用于必需依赖。

数据库不存在，就不应该启动该插件。

#### 14.2 ctx.get()：动态查询服务

```typescript
function consumer(ctx: Context) {

  const cache = ctx.get('cache')

  if (cache) {

    // 使用可选缓存
  }
}
```

缓存不存在也没有关系。

但要注意：`ctx.get()` 不会自动为插件添加依赖声明，因此缓存下线时，框架不会仅因为这个查询而自动重启消费者。

#### 14.3 ctx.inject()：动态依赖子插件

```typescript
function consumer(ctx: Context) {

  console.log('主插件启动')

  ctx.inject(['cache'], child => {

    console.log('缓存服务已经就绪')

    return () => {

      console.log('缓存功能停止')
    }
  })
}
```

主插件不需要等待 cache，可以直接运行。

而这个子插件会等待 cache 出现；cache 消失时，该子插件自动停止。

真实 `registry.ts` 中：

```typescript
inject(
  ctx: Context,
  inject: Inject,
  callback: Plugin.Function<void>
) {

  return this.plugin(ctx, {

    inject,

    apply: callback,

    name: callback.name
  })
}
```

所以 `ctx.inject()` 并不是另外一套依赖注入系统。

**它实际上是在创建一个带依赖声明的匿名子插件。**

### 14.4 三种使用方式对比

| 特征       | `static inject` + `ctx.xxx` | `ctx.get()` | `ctx.inject()` |
| -------- | --------------------------- | ----------- | -------------- |
| 必须等待服务   | 是                           | 否           | 仅子插件等待         |
| 获取服务方式   | 运行时快照                       | 动态查询        | 子插件快照          |
| 缺失时      | 插件 PENDING                  | undefined   | 子插件 PENDING    |
| 服务下线自动停止 | 是                           | 否           | 子插件停止          |
| 服务恢复自动启动 | 是                           | 否           | 是              |
| 适合场景     | 核心依赖                        | 临时查询        | 可选功能模块         |

### 14.5 交互式可选依赖实验

<figure class="hx"><figcaption>缺少 cache 时</figcaption><section data-scenarios="[[&quot;必需&quot;,[&quot;声明｜cache required&quot;,&quot;状态｜PENDING，等待服务&quot;]],[&quot;可选&quot;,[&quot;声明｜cache optional&quot;,&quot;状态｜ACTIVE，使用无缓存路径&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">必需</button><button type="button">可选</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

在 Agent Harness 中，LLM、Tools、Session 通常属于核心依赖。

而缓存、额外的日志记录、可选持久化能力等功能，可以根据具体架构使用可选依赖。

## 第七部分：服务快照 Service Snapshot

### 15. 为什么不能每次都读取全局 Service Registry？

假设 AgentLoop 正在运行，使用的数据库是 Database A。

突然，我们希望将其替换为 Database B。

如果 AgentLoop 每次读取数据库时，都直接从全局服务表获取最新对象，那么可能出现：

```typescript
// 第一次操作
ctx.db.beginTransaction()

// 此时服务表切换到 Database B

// 第二次操作
ctx.db.commit()
```

第一次操作发生在 A，第二次操作却可能发生在 B。

这会造成严重的一致性问题。

Cordis 的服务快照机制，为每一次插件激活过程保存对应的服务实现引用。

### 15.1 参考实现中的两份依赖状态

在真实 `fiber.ts` 中：

```typescript
store:
  Record<string, Impl> | undefined
```

以及：

```typescript
_store: Record<string, Impl> =
  Object.create(null)
```

虽然名字很相似，但是它们的职责不同。

| 字段              | 职责                |
| --------------- | ----------------- |
| `_store`        | 最新一次依赖检查所得到的服务实现  |
| `store`         | 本次插件激活期间实际使用的服务快照 |
| `reflect.store` | 全局服务登记表           |

当插件重新加载时：

```typescript
private async _reload() {

  this.store = {
    ...this._store
  }

  // 执行插件初始化
}
```

框架将最新依赖检查结果复制到运行时快照中。

<figure class="hx"><figcaption>全局登记与局部快照</figcaption><div class="hx-map"><div><span>全局服务表<small>llm、tools、sessions</small></span></div><div><span>消费者声明 inject</span></div><div><span>激活快照<small>只记录本周期实际依赖</small></span></div></div></figure>

### 15.2 Snapshot 不是深拷贝

这个知识点非常容易误解。

```typescript
this.store = {
  ...this._store
}
```

只复制了外层对象。

内部 Impl 和 Service 实例仍然共享引用。

快照记录的是服务引用关系，不会冻结或复制服务内部的可变状态。

因此，服务快照主要保证依赖引用与插件激活周期相关联，而不是提供数据库事务、不可变对象或者内存隔离。

### 16. 交互式服务快照实验

下面模拟卸载旧数据库、等待消费者清理、安装新数据库的过程。

<figure class="hx"><figcaption>替换期间的两份引用</figcaption><section data-scenarios="[[&quot;更换服务&quot;,[&quot;初始｜全局 A，快照 A&quot;,&quot;替换｜全局 B，旧快照 A&quot;,&quot;协调｜清理旧激活周期&quot;,&quot;重载｜全局 B，新快照 B&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">更换服务</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

生命周期顺序教学模拟。真实框架的异步切换可能包含更多中间状态。

请特别观察第二、第三步。

此时：

```typescript
ctx.get('db')
// undefined
```

但是旧消费者在清理过程中：

```typescript
ctx.db
// 仍可能获得 Database A
```

因为一个来自全局登记表，一个来自旧激活周期的服务快照。

## 第八部分：依赖图与服务变化通知

### 17. Dependency Graph

我们在第七课区分了插件树和依赖图。

今天进一步研究依赖图。

假设：

```typescript
AgentLoop.inject = [
  'llm',
  'tools',
  'sessions',
  'systemPrompt'
]

WebServer.inject = [
  'agentLoop',
  'sessions'
]
```

对应关系如下：

箭头从服务提供者指向消费者，表示服务可用性对消费者生命周期的影响。

这意味着：

如果 LLM Runtime 被卸载，那么 AgentLoop 失去依赖，需要停止。

如果 AgentLoop 同时提供 `agentLoop` 服务，那么 WebServer 也会失去依赖。

于是产生了传递性的生命周期传播。

```plaintext
LLM Runtime 下线
        ↓
AgentLoop 停止
        ↓
agentLoop Service 下线
        ↓
WebServer 停止
```

这里可能完全不存在父子插件关系。

它们通过服务建立依赖。

### 17.1 交互式依赖图

<figure class="hx"><figcaption>依赖图的变化</figcaption><div class="hx-map"><div><span>ServiceContainer<small>provider + revision</small></span></div><div><span>依赖快照<small>llm / tools</small></span></div><div><span>AgentLoop<small>pending / active</small></span></div></div><section data-scenarios="[[&quot;乱序安装&quot;, [&quot;步骤 1｜安装 AgentLoop，缺 llm 和 tools，pending&quot;, &quot;步骤 2｜安装 Tools，仍缺 llm&quot;, &quot;步骤 3｜安装模型 A，绑定依赖快照&quot;, &quot;步骤 4｜AgentLoop active&quot;]], [&quot;模型热插拔&quot;, [&quot;步骤 1｜旧 llm A 退休，停止新查询&quot;, &quot;步骤 2｜消费者 cleanup 使用旧快照&quot;, &quot;步骤 3｜提供者清理，然后注册 B&quot;, &quot;步骤 4｜绑定新 Impl/ revision，重启 AgentLoop&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">乱序安装</button><button type="button">模型热插拔</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 18. notify() 如何找到受影响的消费者？

对照 `reflect.ts`。

```typescript
notify(names: string[]) {

  const fibers: Fiber[] = []

  for (const runtime of this.root.registry.values()) {

    for (const fiber of runtime.fibers) {

      let hasUpdate = false

      for (const name of names) {

        if (!(name in fiber.inject)) continue

        hasUpdate = true

        fiber._checkImpl(name)
      }

      if (!hasUpdate) continue

      fiber._refresh()

      fibers.push(fiber)
    }
  }

  // 广播 internal/service 事件

  return fibers
}
```

这是原版 Cordis 依赖变化通知的关键实现。

假设 LLM 服务发生变化：

```typescript
this.notify(['llm'])
```

框架会遍历 Registry 中所有 PluginRuntime，再遍历各 Runtime 对应的 Fiber。

只通知声明了 `llm` 依赖的实例。

<figure class="hx"><figcaption>只通知有关的消费者</figcaption><div class="hx-map"><div><span>notify<small>llm 变化</small></span></div><div><span>AgentLoop<small>重新检查</small></span><span>无关插件<small>跳过</small></span></div></div></figure>

当前实现采用遍历 Registry 的方式，不需要提前维护一个复杂的反向依赖索引。

对于大量插件的系统，也可以考虑建立：

```typescript
Map<string, Set<Fiber>>
```

例如：

```plaintext
llm    → {AgentLoop, DeepSeekPlugin}
tools  → {AgentLoop, TimePlugin}
```

这样服务发生变化时，可以直接找到相关消费者。

## 第九部分：Fiber 的依赖检查与 Epoch

### 19. _checkImpl() 做什么？

真实 `fiber.ts`：

```typescript
_checkImpl(name: string) {

  const impl =
    this.ctx.reflect._getImpl(name)

  if (impl) {

    this._store[name] = impl

  } else {

    delete this._store[name]
  }
}
```

这个函数解决一个问题：

**某个服务现在由谁提供，而且它是否已经可用？**

但是，单独知道某个服务可用还不够。

AgentLoop 可能需要四个服务，必须全部可用才能运行。

因此需要 `_refresh()`。

### 20. Epoch 是什么？

参考代码：

```typescript
_refresh() {

  let epoch = ''

  for (const name of Object.keys(this.inject)) {

    const impl = this._store[name]

    if (!impl) {

      epoch = INACTIVE

      break
    }

    epoch += ':' + impl.fiber.uid
  }

  this._setEpoch(epoch)
}
```

这里使用了一个非常巧妙的设计。

框架不只是记录“依赖是否齐全”，还记录“当前依赖由哪些 Fiber 提供”。

假设：

```plaintext
llm   → Fiber #3

tools → Fiber #5
```

那么：

```plaintext
epoch = ":3:5"
```

如果 LLM 服务提供者被替换为 Fiber #8：

```plaintext
epoch = ":8:5"
```

Epoch 发生变化，说明当前运行实例使用的依赖组合发生了变化，需要进行生命周期协调。

### 20.1 为什么不能只使用 Boolean？

如果只保存：

```typescript
dependenciesReady = true
```

那么下面两个状态完全一样：

| 状态  | LLM Provider | Tools Provider | Ready |
| --- | ------------ | -------------- | ----- |
| 旧状态 | #3           | #5             | true  |
| 新状态 | #8           | #5             | true  |

但是两种状态的服务提供者不同。

Epoch 可以区分这种情况：

| 状态  | Epoch  |
| --- | ------ |
| 旧状态 | `:3:5` |
| 新状态 | `:8:5` |

它不仅表达依赖是否满足，还表达当前的提供者组合。

### 20.2 交互式 Epoch 实验

<figure class="hx"><figcaption>何时需要重新协调</figcaption><section data-scenarios="[[&quot;同一实例&quot;,[&quot;初始｜提供者 UID 3&quot;,&quot;复查｜身份不变，继续运行&quot;]],[&quot;替换提供者&quot;,[&quot;初始｜UID 3&quot;,&quot;替换｜UID 5&quot;,&quot;比较｜依赖版本变化，重新加载&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">同一实例</button><button type="button">替换提供者</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这是原版 UID Epoch 算法的简化计算模型，不是完整 Fiber 状态机。

需要注意，Epoch 并不是服务对象的哈希。

它记录的是参考实现所使用的提供者 UID 组合，因此无法单独反映服务内部所有数据变化。

例如，一个 LlmRuntime 在内部切换 Adapter，并不一定意味着其 Fiber UID 改变。

第十课会深入研究：

```typescript
_epoch
_setEpoch()
_refresh()
_reload()
_unload()
inertia
```

特别是当插件正在 LOADING 时，依赖又发生变化，框架应该如何协调。

本课先使用较容易理解的串行协调器实现类似的依赖生命周期效果。

## 第十部分：服务卸载与热插拔

### 21. 为什么卸载顺序非常重要？

假设一个数据库服务正在被消费者使用。

消费者在停止时，需要执行最后一次保存操作。

如果提供者先关闭数据库，消费者再清理，就可能无法保存数据。

错误顺序：

```plaintext
关闭 Database
       ↓
通知 Consumer 停止
       ↓
Consumer 尝试保存
       ↓
失败
```

更合理的生命周期顺序：

```plaintext
停止接收新的服务消费者
       ↓
通知已有 Consumer 停止
       ↓
Consumer 使用旧引用完成清理
       ↓
关闭 Database
```

<figure class="hx"><figcaption>关闭数据库的顺序</figcaption><section data-scenarios="[[&quot;先关连接&quot;,[&quot;提供者｜关闭数据库&quot;,&quot;消费者｜清理时无法写回&quot;]],[&quot;先停消费者&quot;,[&quot;消费者｜写回并释放旧快照&quot;,&quot;提供者｜关闭数据库&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">先关连接</button><button type="button">先停消费者</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 21.1 参考实现的真实服务注销逻辑

`reflect.ts`：

```typescript
return async () => {

  delete this.store[name]

  const fibers = this.notify([name])

  await Promise.allSettled(

    fibers.map(
      fiber => fiber.await()
    )
  )

  if (ctx.fiber.store) {

    delete ctx.fiber.store[name]
  }
}
```

核心思想非常明确：

先从全局服务表中删除，然后通知依赖方，再等待它们完成状态切换。

最后才删除提供者快照中的服务记录。

依赖方在清理期间仍可能持有旧服务引用。

不过需要区分服务引用的生命周期与物理资源的生命周期。参考实现的 `_unload()` 会使用 `Promise.all()` 执行多个清理函数，不能仅凭以上代码就认为任意数据库连接、文件句柄等资源一定按照严格串行顺序关闭。

实际资源清理还需要遵循适当的依赖协调策略。

本课教学框架特意采用更保守的顺序：先等待依赖者清理完成，再执行提供者自己的资源清理。

### 21.2 热插拔不是简单替换 Map 中的值

完整的服务替换通常包含下面几个阶段。

- Provider A · ACTIVE · 消费者正在使用旧服务
- Provider A · UNLOADING · 旧服务不再接受新的依赖
- Consumer · UNLOADING · 依赖者清理自己的资源
- Consumer · PENDING · 保留插件安装信息，释放旧服务快照
- Provider B · ACTIVE · 新的服务实现完成初始化
- Consumer · LOADING · 重新解析依赖并构建快照
- Consumer · ACTIVE · 使用新的服务对象

这就是 Hot Plugging（热插拔）的基本机制。

这里的热插拔不等于零停机切换。

重新初始化可能存在短暂的不可用阶段，而且已经运行的 Agent 请求也不一定会自动取消。

真正的生产系统还需要请求排空、AbortSignal、连接池切换及其他业务协调机制。

## 第十一部分：从零手写 Service Container

### 22. 教学框架如何设计？

第七课已经有：

```typescript
Context
Registry
Fiber
Plugin
```

第八课增加：

```typescript
ServiceContainer
Service
Inject
ServiceSnapshot
DependencyReconciler
```

其中 DependencyReconciler 是本课教学设计中的协调机制，实际实现在 `reflect.ts` 内，并没有单独定义一个同名 class。

整体架构如下。

- Context API · plugin · provide · get · inject
- Registry 记录插件定义、实例和归属关系。
- ServiceContainer 管理全局服务表，检查依赖并协调状态。
- Fiber 保存依赖快照、提供的服务、运行状态和清理函数。

本课最重要的变化是：Registry 创建 Fiber 后，不再直接启动插件，而是交给 ServiceContainer 判断依赖是否满足。

### 23. 第一步：定义服务实现类型

本课 `reflect.ts`：

```typescript
export type Impl = {

  name: string

  value: unknown

  fiber: Fiber

  revision: number

  retiring: boolean
}
```

与原版相比，我们增加两个字段。

| 字段         | 用途                 |
| ---------- | ------------------ |
| `revision` | 区分不同的服务注册记录        |
| `retiring` | 表示服务正在退出，不再对新消费者开放 |

例如：

```typescript
{
  name: 'llm',
  value: llmRuntime,
  fiber: provider,
  revision: 1,
  retiring: false
}
```

如果同一个 Fiber 先撤销旧服务，再注册新服务，新的 Impl 会获得不同的 revision。

这个 revision 用于观察和区分服务注册记录；实际依赖变化检查则直接比较 Impl 对象引用。

### 24. 第二步：实现 Service Registry

本课 `reflect.ts` 的核心代码：

```typescript
export class ServiceContainer {

  private store =
    new Map<string, Impl>()

  private revision = 0

  readonly root: Context

  constructor(root: Context) {

    this.root = root
  }

  getImpl(name: string): Impl | undefined {

    const impl = this.store.get(name)

    return impl
      && !impl.retiring
      && !impl.fiber.closing
      && impl.fiber.state === 'active'

      ? impl

      : undefined
  }

  get(name: string): unknown {

    return this.getImpl(name)?.value
  }
}
```

这里只对外公开：

- 存在的服务。
- 尚未退休的服务。
- 没有请求卸载的提供者。
- 已经处于 ACTIVE 状态的提供者。

这样避免消费者在 Provider 初始化过程中获取未完成的服务。

### 25. 第三步：实现 provide()

下面是本课源码的核心摘录，省略了保留名称检查等细节。

```typescript
provide(

  fiber: Fiber,

  name: string,

  value: unknown

): () => void {

  fiber.assertOpen()

  if (this.store.has(name)) {

    throw new Error(
      `duplicate service: ${name}`
    )
  }

  const impl: Impl = {

    name,

    value,

    fiber,

    revision: ++this.revision,

    retiring: false
  }

  this.store.set(name, impl)

  fiber.provided.set(name, impl)

  fiber.snapshot.set(name, impl)

  this.schedule()

  return () => {

    if (this.store.get(name) === impl) {

      impl.retiring = true

      this.schedule()
    }
  }
}
```

注意这里维护了三个结构。

| 结构               | 内容          |
| ---------------- | ----------- |
| `store`          | 全局登记表       |
| `fiber.provided` | 当前插件所提供的服务  |
| `fiber.snapshot` | 当前插件可用的服务引用 |

当返回的注销函数被调用时，并不会立即删除服务对象。

它先将服务标记为 retiring，再由协调器完成依赖者停止与服务注销。

此外，它还使用：

```typescript
this.store.get(name) === impl
```

避免旧服务的注销函数误删同名的新服务。

这和第四课 Tool Registry 的注销保护是相同的设计思想。

### 26. 第四步：为 Fiber 添加依赖快照

本课的 `fiber.ts`：

```typescript
export class Fiber {

  readonly ctx: Context

  readonly parent: Context | null

  readonly children = new Set<Fiber>()

  readonly dependencies: readonly string[]

  readonly snapshot =
    new Map<string, Impl>()

  readonly provided =
    new Map<string, Impl>()

  readonly uid: number

  state: State

  closing = false

  setup?: () => Promise<SetupResult>

  // 其他生命周期与资源管理字段
}
```

启动插件之前，先构建它的依赖快照：

```typescript
f.snapshot.clear()

for (const name of f.dependencies) {

  f.snapshot.set(
    name,
    this.getImpl(name)!
  )
}
```

这里使用 `!` 非空断言，是因为协调器已经先检查过所有依赖是否满足。

实际工程中，不能在未检查服务是否存在时随意使用非空断言。

### 27. 第五步：实现依赖检查

对应 `reflect.ts`。

```typescript
missing(fiber: Fiber): string[] {

  return fiber.dependencies.filter(

    name => !this.getImpl(name)
  )
}
```

检查依赖是否缺失。

如果所有依赖都已满足，则：

```typescript
this.missing(fiber).length === 0
```

但对于已经 ACTIVE 的消费者，我们还需要检查它当前使用的服务实现是否已经过期。

```typescript
private invalid(fiber: Fiber): boolean {

  return fiber.dependencies.some(

    name =>

      this.getImpl(name)

      !==

      fiber.snapshot.get(name)
  )
}
```

这里体现出服务快照的价值。

只要当前全局服务实现与消费者快照中的实现不同，就说明当前激活周期的依赖需要重新协调。

这与原版的 Epoch 比较采用了不同实现方式，但都试图解决依赖组合发生变化的问题。

### 28. 第六步：实现协调器 Reconciler

这是本课最重要的编程实战。

我们需要一个不断检查系统状态的协调函数。

它负责：

1. 完成已经请求的插件卸载。
2. 处理已经请求下线的服务。
3. 停止依赖失效的消费者。
4. 启动依赖已经满足的 PENDING 插件。
5. 重复执行，直到没有新的可运行状态变化。

本课 `reflect.ts` 中的核心算法：

```typescript
private async reconcile() {

  while (true) {

    const all = this.fibers()

    const closing = all.find(
      f => f.closing &&
           f.state !== 'disposed'
    )

    if (closing) {

      await this.stop(closing, true)

      continue
    }

    const retiring =
      [...this.store.values()]
        .find(impl => impl.retiring)

    if (retiring) {

      await this.withdraw(retiring)

      continue
    }

    const invalid = all.find(

      f => f.state === 'active'

        && this.invalid(f)
    )

    if (invalid) {

      await this.stop(invalid, false)

      continue
    }

    const next = all.find(

      f => f.state === 'pending'

        && f.parent?.fiber.state === 'active'

        && !this.missing(f).length
    )

    if (next) {

      await this.start(next)

      continue
    }

    break
  }
}
```

以上是完整源码的简化摘录，省略了根 Context 整体卸载的分支。

这个算法属于一种 Reconciliation Loop：根据当前状态和依赖关系，逐步将系统协调到稳定状态。

### 28.1 为什么每次执行完一个操作，都要 continue？

假设我们刚刚启动了 Database Provider。

它可能提供新的 `db` 服务。

这意味着之前无法加载的 Cache 插件，现在可能已经满足条件。

Cache 启动后，又可能提供新的 `cache` 服务。

于是另一个消费者也可能可以启动。

所以每次状态发生变化，都应该重新检查系统。

**Iteration 1**

Database 无依赖，启动并提供 db。

**Iteration 2**

Cache 所需 db 已满足，启动并提供 cache。

**Iteration 3**

Agent 所需 cache 已满足，启动。

**Iteration 4**

没有新的可运行状态变化，结束协调。

这使得插件的安装顺序不再需要由用户严格维护。

### 29. 第七步：串行调度与 flush()

我们在第五课学习过 Promise Mutex。

这里使用类似的思想，确保同一时刻只有一个协调任务运行。

本课实际实现：

```typescript
private task?: Promise<void>

private dirty = false

schedule(): void {

  this.dirty = true

  if (!this.task) {

    this.task = Promise.resolve()

      .then(async () => {

        while (this.dirty) {

          this.dirty = false

          await this.reconcile()
        }
      })

      .finally(() => {

        this.task = undefined

        if (this.dirty) this.schedule()
      })
  }
}
```

这里的 `dirty` 可以理解为：

系统状态发生了变化，需要重新检查。

而：

```typescript
async flush(): Promise<void> {

  this.schedule()

  while (this.task) {

    await this.task
  }
}
```

用于等待当前协调队列达到稳定状态。

#### 29.1 为什么 flush 完成不代表所有插件 ACTIVE？

例如：

```typescript
const consumer = app.plugin({

  inject: ['db'],

  apply() {
    console.log('running')
  }
})

await app.flush()

console.log(consumer.state)
```

如果 `db` 从未注册，输出仍然是：

```plaintext
pending
```

因为系统已经处于一个稳定的等待状态，没有可以继续执行的操作。

这与等待所有插件最终启动是不同的语义。

本课保留了第七课的 `.ready` 接口，但在依赖不足时，它同样只等待当前协调结束，不能保证插件已 ACTIVE。

#### 29.2 一个重要的异步死锁问题

本课教学框架使用全局串行协调器。

因此不能在插件的初始化回调中写：

```typescript
app.plugin({

  async apply(ctx) {

    const child = ctx.plugin(Child)

    // 本课实现中不能这样等待
    await child.ready
  }
})
```

为什么？

正确的教学用法是：

```typescript
app.plugin({

  apply(ctx) {

    ctx.plugin(Child)
  }
})

// 在应用入口等待
await app.flush()
```

第十课会研究更加接近原版 Cordis 的每 Fiber 异步状态协调机制，以支持更复杂的生命周期切换。

## 第十二部分：重新实现 Context Proxy

### 30. 从虚拟属性变成真正的 Service Lookup

第七课我们使用 `ctx.pluginName` 来学习 Proxy。

这次真正支持：

```typescript
ctx.llm
ctx.tools
ctx.sessions
```

本课 `context.ts` 中：

```typescript
const self = new Proxy(this, {

  get(target, prop, receiver) {

    if (

      Reflect.has(target, prop)

      || typeof prop !== 'string'

      || prop === 'then'

      || prop.startsWith('_')

    ) {

      return Reflect.get(

        target,

        prop,

        receiver
      )
    }

    const ctx = receiver as Context

    if (prop === 'pluginName') {

      return ctx.fiber.name
    }

    return target.reflect.lookup(

      ctx.fiber,

      prop
    )
  }
})
```

第七课重点学习的 `receiver`，在这里终于发挥了真正的作用。

一个根 Proxy 可以根据 receiver 获得发起服务访问的具体 Fiber。

再根据 Fiber 的快照确定服务实现。

本课实现的查找函数：

```typescript
lookup(fiber: Fiber, name: string): unknown {

  if (!fiber.runtime) {

    return this.get(name)
  }

  const impl = fiber.snapshot.get(name)

  if (impl) {

    return impl.value
  }

  if (fiber.dependencies.includes(name)) {

    throw new Error(
      `inactive dependency: ${name}`
    )
  }

  throw new Error(
    `service ${name} requires inject`
  )
}
```

与原版不同，本课要求普通插件显式声明自己的依赖，不继续向祖先 Fiber 的快照查找。

这样可以减少本课的作用域复杂性，集中学习明确的依赖关系。

### 31. Module Augmentation 与类型安全

第七课学习过模块扩展。

现在将它用于完整的 Service Interface。

本课 `context.ts`：

```typescript
export interface Services {}
```

然后：

```typescript
export interface Context extends Services {

  readonly pluginName: string
}
```

在业务模块 `services.ts` 中定义：

```typescript
export interface Llm {

  generate(input: string): string
}

export interface Tools {

  list(): string[]
}
```

扩展 Services：

```typescript
declare module './context.ts' {

  interface Services {

    llm: Llm

    tools: Tools

    agentLoop: AgentLoop
  }
}
```

于是 TypeScript 可以正确推断：

```typescript
ctx.llm.generate('hello')

ctx.tools.list()

ctx.agentLoop.run('hello')
```

### 31.1 keyof 与 Indexed Access Types

本课还使用了一种比较实用的泛型类型设计。

```typescript
get<K extends keyof Services & string>(

  name: K

): Services[K] | undefined
```

假设：

```typescript
interface Services {

  llm: Llm

  cache: string

  tools: Tools
}
```

那么：

```typescript
keyof Services
```

得到：

```typescript
'llm' | 'cache' | 'tools'
```

而：

```typescript
Services['llm']
```

得到：

```typescript
Llm
```

这就是 Indexed Access Type（索引访问类型）。

<figure class="hx"><figcaption>服务名与返回类型</figcaption><section data-scenarios="[[&quot;llm&quot;,[&quot;K｜llm&quot;,&quot;返回｜Llm 或 undefined&quot;]],[&quot;cache&quot;,[&quot;K｜cache&quot;,&quot;返回｜Cache 或 undefined&quot;]],[&quot;tools&quot;,[&quot;K｜tools&quot;,&quot;返回｜Tools 或 undefined&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">llm</button><button type="button">cache</button><button type="button">tools</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

相比这样的写法：

```typescript
ctx.get<Llm>('llm')
```

利用 Services 类型映射，可以减少调用者自行指定错误类型的机会。

但是编译期仍然不能证明服务已经就绪。

因此 `ctx.get()` 的已知服务返回类型需要包含 `undefined`。

## 第十三部分：实际构建 Agent Harness

### 32. 将 AgentLoop 改造成 Service

现在把本课学到的框架能力应用到真实 Agent 架构的简化版本。

对应 `services.ts`。

#### 32.1 AgentLoop 消费者

```typescript
export class AgentLoop extends Service {

  static inject = [

    'llm',

    'tools'
  ]

  constructor(ctx: Context) {

    super(ctx, 'agentLoop')
  }

  run(input: string) {

    return (
      `${this.ctx.llm.generate(input)}; ` +

      `tools=${this.ctx.tools.list().join(',')}`
    )
  }
}
```

AgentLoop 不创建模型，也不创建工具运行时。

它只声明依赖并使用对应服务。

#### 32.2 模型提供者

```typescript
export const model = {

  name: 'model',

  apply(
    ctx: Context,

    config: {
      name: string
    }
  ) {

    ctx.provide('llm', {

      generate: (input: string) =>

        `${config.name}: ${input}`
    })
  }
}
```

这里使用 Mock 模型，只返回输入文本，不会调用真实模型 API。

#### 32.3 工具服务提供者

```typescript
export class ToolRuntime

  extends Service

  implements Tools {

  constructor(ctx: Context) {

    super(ctx, 'tools')
  }

  list() {

    return ['get_time']
  }
}
```

接下来进行乱序安装与热插拔实验。

### 33. 完整可运行的 demo.ts

```typescript

import { Context } from './index.ts'

import {
  AgentLoop,
  ToolRuntime,
  model
} from './services.ts'

const app = new Context()

// 1. 故意先安装消费者
const agent = app.plugin(AgentLoop)

await app.flush()

console.log(
  '1',
  agent.state,
  'missing:',
  app.reflect.missing(agent)
)

// 2. 再安装提供者
app.plugin(ToolRuntime)

const first = app.plugin(model, {
  name: 'Mock DeepSeek'
})

await app.flush()

console.log(
  '2',
  agent.state,
  app.agentLoop.run('hello')
)

// 3. 卸载 LLM
await first.dispose()

console.log(
  '3',
  agent.state,
  app.get('agentLoop')
)

// 4. 更换 LLM
app.plugin(model, {
  name: 'Mock Qwen'
})

await app.flush()

console.log(
  '4',
  agent.state,
  app.agentLoop.run('hello')
)

// 5. 清理整个应用
await app.dispose()

```

运行：

```bash
npm run demo
```

我实际获得的控制台输出：

```plaintext
1 pending missing: [ 'llm', 'tools' ]

2 active Mock DeepSeek: hello; tools=get_time

3 pending undefined

4 active Mock Qwen: hello; tools=get_time
```

特别注意：整个过程中，我们没有重新执行：

```typescript
app.plugin(AgentLoop)
```

原来的 AgentLoop Fiber 仍然存在。

但在恢复依赖后，它会重新执行初始化，并创建新的 AgentLoop Service 实例。

**同一个 Fiber 可以经历多个激活周期，而每个激活周期可以创建不同的 Service 实例。**

### 34. 交互式模型热插拔实验

<figure class="hx"><figcaption>切换模型的两个层次</figcaption><section data-scenarios="[[&quot;替换服务&quot;,[&quot;卸载｜旧 LlmRuntime 离线&quot;,&quot;等待｜AgentLoop 依赖缺失&quot;,&quot;安装｜新服务上线，消费者重载&quot;]],[&quot;替换适配器&quot;,[&quot;保留｜LlmRuntime 实例&quot;,&quot;替换｜内部模型适配器&quot;,&quot;结果｜消费者仍持有原服务&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">替换服务</button><button type="button">替换适配器</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这里需要区分两种模型切换方式。

| 方式                       | 影响                               |
| ------------------------ | -------------------------------- |
| 更换 LlmRuntime Service    | 可能导致所有相关消费者停止并重新加载               |
| 在 LlmRuntime 内更换 Adapter | 通常不需要重新创建 LlmRuntime 或 AgentLoop |

参考实现的 `llm-deepseek` 和 `llm-mock` 插件主要采用第二种方式。

它们依赖 `llm` 服务，然后向 LlmRuntime 注册不同的 Adapter。

```typescript
ctx.effect(() =>

  ctx.llm.registerAdapter(

    'deepseek',

    new DeepSeekAdapter(config)
  )
)
```

因此并不是每次切换具体模型，都需要重启整个 Agent。

本课的 Demo 故意替换整个 `llm` 服务，是为了演示更底层的依赖生命周期机制。

## 第十四部分：Cordis 与普通 Agent 框架的本质区别

### 35. 回到你学习 DeepSeek Harness 的初衷

这里对比 Cordis 和 Pi Agent 的架构区别。学习到这一课，实际上已经可以从依赖管理的层面理解一部分差异了。

我们先用典型的显式组装式 Agent 来对照 Cordis，而不是把所有普通框架都归为同一种实现。

<figure class="hx"><figcaption>两种组装方式</figcaption><div class="hx-map"><div><span>显式组装<small>应用创建依赖并传给 Agent</small></span><span>Cordis<small>插件声明依赖，容器协调可用性</small></span></div></div></figure>

模块作为插件安装，由框架协调服务关系和生命周期。

普通构造函数 DI 当然也可以实现热插拔、依赖等待和动态模块管理。

区别在于，Cordis 将这些能力变成框架级统一机制，而不是每个 Agent 模块自行实现。

| 维度    | 显式组装式架构    | Cordis 架构        |
| ----- | ---------- | ---------------- |
| 模块创建  | 应用主动创建     | 框架管理             |
| 依赖传递  | 构造函数、配置    | inject + Context |
| 初始化顺序 | 通常显式安排     | 根据服务状态协调         |
| 模块归属  | 应用自行维护     | Fiber 插件树        |
| 服务下线  | 调用者自行处理    | 声明依赖方可自动停止       |
| 服务恢复  | 手动协调或自定义机制 | 可自动重新加载          |
| 资源清理  | 手动或模块内部管理  | Effect 归属于 Fiber |
| 理解成本  | 相对较低       | 相对较高             |
| 调试难点  | 对象调用链      | 依赖图、动态状态、资源归属    |

这里不是对 Pi Agent 当前版本逐文件验证后的功能差异结论。Pi Agent 的专门源码对比，应结合其具体 Agent、Extension 和 Session 实现进一步研究。

但你现在已经掌握了判断两种架构的重要视角：

**Agent Loop 如何执行任务是一回事，框架如何组织和协调执行任务的各个模块是另一回事。**

## 第十五部分：自动化测试

### 36. 本课实际测试结果

25 项测试覆盖注册与撤销、快照、必需与可选依赖和服务恢复。

### 36.1 最值得阅读的测试：旧快照清理

下面是实际测试中的核心逻辑。

```typescript
const trace: string[] = []

const provider = app.plugin(ctx => {

  ctx.provide('db', {
    name: 'A'
  })

  return () => {

    trace.push(
      'close provider:' + ctx.db.name
    )
  }
})

const consumer = app.plugin({

  inject: ['db'],

  apply(ctx) {

    return () => {

      assert.equal(
        ctx.get('db'),
        undefined
      )

      trace.push(
        'save:' + ctx.db.name
      )
    }
  }
})

await app.flush()

await provider.dispose()
```

验证：

```typescript
assert.deepEqual(trace, [

  'save:A',

  'close provider:A'
])

assert.equal(
  consumer.state,
  'pending'
)
```

这个测试不仅验证服务能否卸载，还验证了卸载顺序是否满足设计约束。

它是本课最有价值的测试之一。

### 36.2 加载期间依赖下线测试

另一个实际通过的测试场景是：

```plaintext
Provider ACTIVE
       ↓
Consumer 开始异步初始化
       ↓
Provider 收到卸载请求
       ↓
Consumer 初始化结束
       ↓
检查依赖已经失效
       ↓
Consumer 清理并退回 PENDING
```

本课测试使用可手动控制的 Promise，而不是完全依赖固定时间的 `setTimeout()`。

例如：

```typescript
function deferred() {

  let resolve!: () => void

  const promise = new Promise<void>(r => {

    resolve = r
  })

  return {
    promise,
    resolve
  }
}
```

这样可以精确控制测试什么时候允许初始化继续。

这是测试异步生命周期时非常实用的技术。

### 36.3 与参考架构对照

| 参考实现             | 第八课教学实现             |
| ---------------------- | ------------------- |
| Service 基类             | `service.ts`        |
| `ReflectService.store` | `Map<string, Impl>` |
| `ctx.provide()`        | 支持                  |
| `static inject`        | 支持                  |
| `ctx.inject()`         | 支持                  |
| `ctx.get()`            | 支持                  |
| Proxy 服务访问             | 支持                  |
| `Fiber.store`          | `Fiber.snapshot`    |
| `Fiber._store`         | 动态依赖查询              |
| `notify()`             | `schedule()` + 全局协调 |
| UID Epoch              | Impl 引用比较           |
| 每 Fiber 的 inertia      | 本课暂未实现              |
| 依赖不足 PENDING           | 支持                  |
| 依赖变化重新加载               | 支持                  |
| 祖先快照查找                 | 本课简化为显式注入           |
| 插件树级联释放                | 支持                  |

这两种实现不是逐行为兼容的。

本课主要验证服务依赖的核心语义，并为第十课更接近原版的异步状态机做准备。

## 本课小结

服务登记、依赖声明和激活快照解决了三个问题：谁提供服务、谁需要服务、当前周期实际使用哪个实例。服务替换时，旧快照让消费者能完成清理，新快照用于下一次激活。
