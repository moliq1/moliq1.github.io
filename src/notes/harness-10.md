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

[MoliDSH 第 10 课](https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-10) · [下载源码 ZIP](/examples/harness-10.zip) · [运行说明](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-10/README.md)

阅读顺序：[`fiber.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-10/fiber.ts) · [`lifecycle-demo.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-10/lifecycle-demo.ts) · [`lifecycle-test.ts`](https://github.com/moliq1/MoliDSH/blob/main/lessons/lesson-10/lifecycle-test.ts)。

> 使用 Node.js 22.18 或更高版本。下载后进入 `harness-10`，或在仓库中进入 `lessons/lesson-10`。文中的 `packages/`、`apps/` 路径用于讲解参考架构，MoliDSH 的独立实现见上方文件。

第七课，我们学习了 Context 和 Plugin。

第八课，我们学习了 Service 和依赖注入。

第九课，我们学习了 Event Bus 和 Middleware。

今天，我们终于进入 Cordis 最核心的模块：**Fiber。**

之前学过的三个系统，最终都需要 Fiber 来协调生命周期。

- Context 通过 Fiber 确定当前插件的身份。
- Service 通过 Fiber 确定提供者及依赖状态。
- Event Bus 通过 Fiber 管理监听器的归属。
- Effect 通过 Fiber 管理资源的释放。
- Registry 通过 Fiber 管理每一次插件安装。

如果说 Context 是插件看到的世界，那么 **Fiber 就是插件在这个世界中的一生。**

本课尤其要解决一个困难的问题：当插件正在异步初始化时，它依赖的服务突然消失、恢复或者被替换，框架怎样保证不会同时启动两个插件实例，也不会遗留旧的监听器、服务引用和其他资源？

## 1. 本课知识地图

<figure class="hx"><figcaption>Fiber 协调插件生命周期</figcaption><div class="hx-map"><div><span>Registry<small>创建实例</small></span><span>ReflectService<small>依赖通知</small></span></div><div><span>Fiber<small>比较期望状态与实际状态</small></span></div><div><span>加载<small>建立资源</small></span><span>卸载<small>清理资源</small></span></div></div></figure>

这里的 Fiber 不等同于操作系统线程，也不是 React Fiber。

在参考实现中，它是一个负责插件实例、依赖状态及资源生命周期的运行时对象。

### 2. 精读参考代码的路线

| 源码                                                                                                                | 重点阅读内容                   |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `fiber.ts`       | 六种状态、Epoch、Inertia、加载与卸载 |
| `reflect.ts`   | 服务可用性、依赖通知、快照            |
| `registry.ts` | Fiber 创建、Thenable Proxy  |
| `docs/03-fiber.md`           | 作者对生命周期的讲解               |

本课以参考实现的迷你 Cordis 参考代码为依据，同时会分析其中的边界情况，并在教学实现中采用更显式的竞态处理策略。不能把这个复刻项目的全部行为直接等同于完整 DeepSeek Harness 的内部实现。

## 第一部分：为什么需要 per-Fiber 状态机？

### 3. 回顾第八、九课的全局协调器

之前的 Mini Cordis 使用一个全局 Reconcile Loop。

```typescript
private async reconcile() {

  while (true) {

    const next = findRunnableFiber()

    if (!next) break

    await start(next)
  }
}
```

这种实现容易理解，也能够解决乱序加载和基本的依赖热插拔问题。

但是，如果某个插件初始化非常慢：

```typescript
const slow = {
  async apply(ctx: Context) {

    await connectDatabase()
  }
}
```

那么全局协调器就可能一直等待这个插件完成。

其他与数据库毫无关系的插件，也可能被阻塞。

**全局串行协调器**

无关插件也需要等待前一个插件初始化完成。

**per-Fiber 独立协调**

没有依赖关系的插件可以独立进行异步初始化。

真正需要串行的，不是整个应用的所有插件。

而是**同一个 Fiber 的加载、卸载与重新加载操作**。

这就是 per-Fiber 状态协调的设计出发点。

这里的并发依然是 JavaScript 异步并发，并不意味着插件代码自动运行在不同 CPU 线程上。

### 4. Fiber 的三个核心约束

设计生命周期管理器时，至少要保证以下三个约束。

| 约束                     | 含义                   |
| ---------------------- | -------------------- |
| Single transition      | 同一个 Fiber 不同时执行两次初始化 |
| Dependency consistency | 只有依赖满足时才允许进入 ACTIVE  |
| Resource ownership     | 旧激活周期的资源清理后才能开始新周期   |

例如，某个 AgentLoop 的初始化还没有完成，此时 LLM 服务被替换了。

我们不能直接再启动一个 AgentLoop，否则可能同时存在两份工具监听器、两个模型请求处理器以及两组资源。

正确的基本思想是：

```plaintext
记录最新依赖状态
        ↓
等待当前初始化结束
        ↓
判断初始化结果是否已经过期
        ↓
清理旧激活周期
        ↓
根据最新依赖重新加载
```

这就是接下来要学习的 Epoch 和 Inertia。

## 第二部分：本课完整实战源码

### 5. 在第九课基础上升级 Mini Cordis

本课在第九课代码基础上进行了修改，保留了原有的 Service Container、Event Bus、Middleware 和 ToolRuntime。

```plaintext
harness-10/
├── fiber.ts              # 本课重点：per-Fiber 状态机
├── reflect.ts            # 依赖解析与生命周期协调
├── registry.ts           # 插件创建与配置校验
├── types.ts              # 插件及状态类型
├── lifecycle-demo.ts     # 并发初始化与热重启演示
├── lifecycle-test.ts     # 13 项新增测试
│
├── context.ts            # 保留 Context API
├── events.ts             # 保留第九课 Event Bus
├── service.ts            # Service 基类
├── services.ts           # 模拟 Agent 服务
├── tool-runtime.ts       # 工具 Middleware
├── events-test.ts        # 第九课 23 项测试
├── test.ts               # 第八课 25 项测试
├── type-experiments.ts   # 编译期类型测试
├── demo-output.txt       # 实际运行记录
├── test-output.txt       # 实际测试记录
└── README.md
```

解压后：

```bash
# Node.js >= 22.18
npm run demo

# 运行第八课 DI 演示
npm run demo:di

# 运行第九课 Event Bus 演示
npm run demo:events

# 运行全部 61 项自动化测试
npm test

# 安装开发依赖，进行类型检查
npm install
npm run check
```

实际验证环境为 Node.js 22.16.0（使用 `--experimental-strip-types`）与 TypeScript 5.8.3。

本课不需要模型 API、GPU 或第三方运行时依赖。

## 第三部分：Fiber 的六种状态

### 6. 精读真实 FiberState

打开参考实现的 `packages/cordis/src/fiber.ts`。

```typescript
export const FiberState = {

  PENDING: 0,

  LOADING: 1,

  ACTIVE: 2,

  FAILED: 3,

  DISPOSED: 4,

  UNLOADING: 5

} as const

export type FiberState =
  (typeof FiberState)[keyof typeof FiberState]
```

这六种状态构成了整个插件框架的生命周期协议。

| 状态        | 数值 | 含义             |
| --------- | -- | -------------- |
| PENDING   | 0  | 已安装，等待依赖或下一次加载 |
| LOADING   | 1  | 正在执行初始化        |
| ACTIVE    | 2  | 初始化完成，可以提供服务   |
| FAILED    | 3  | 初始化失败，等待恢复     |
| DISPOSED  | 4  | 当前普通插件实例已永久卸载  |
| UNLOADING | 5  | 正在执行资源清理       |

注意：状态的数字大小不代表生命周期的先后顺序。

### 6.1 TypeScript 知识：as const

如果写成：

```typescript
const State = {
  PENDING: 0,
  ACTIVE: 2
}
```

TypeScript 通常会将属性值推导为 `number`。

加入 `as const`：

```typescript
const State = {
  PENDING: 0,
  ACTIVE: 2
} as const
```

TypeScript 会保留字面量类型。

```typescript
State.PENDING
// 类型为 0，而不是 number

State.ACTIVE
// 类型为 2，而不是 number
```

然后：

```typescript
type State =
  (typeof State)[keyof typeof State]
```

最终得到：

```typescript
type State = 0 | 2
```

在真实 Fiber 中则是：

```typescript
type FiberState = 0 | 1 | 2 | 3 | 4 | 5
```

这是一种使用普通 JavaScript 对象构建 TypeScript 枚举式联合类型的常见方法。

### 7. Fiber 状态转换图

主要状态路径示意。FAILED 可以通过适当的重启、配置更新或依赖变化恢复；PENDING 也可以被主动卸载。DISPOSED 对普通插件是终止状态。

一个正常插件的完整生命周期可能是：

```plaintext
PENDING
    ↓
LOADING
    ↓
ACTIVE
    ↓
UNLOADING
    ↓
DISPOSED
```

但动态插件框架更常见的是循环生命周期：

```plaintext
PENDING
    ↓
LOADING
    ↓
ACTIVE
    ↓
UNLOADING
    ↓
PENDING
    ↓
LOADING
    ↓
ACTIVE
```

**一个 Fiber 可以拥有多个激活周期（Activation Cycles）。**

每个激活周期都可能创建新的 Service 对象、注册新的事件监听器以及打开新的资源。

然而，Fiber 本身仍然代表同一次插件安装。

### 7.1 交互式 Fiber 状态机

<figure class="hx"><figcaption>异步状态机与 Epoch</figcaption><div class="hx-map"><div><span>desired epoch<small>配置 + 依赖</small></span></div><div><span>inertia<small>per-Fiber 队列</small></span></div><div><span>applied epoch<small>当前运行组合</small></span></div></div><section data-scenarios="[[&quot;连续配置更新&quot;, [&quot;步骤 1｜LOADING A：await gate&quot;, &quot;步骤 2｜update B：dirty&quot;, &quot;步骤 3｜update C：dirty，B 被合并&quot;, &quot;步骤 4｜A 迟到，发现 epoch 变化，清理 A&quot;, &quot;步骤 5｜LOADING C → ACTIVE C&quot;]], [&quot;失败重试&quot;, [&quot;步骤 1｜LOADING A&quot;, &quot;步骤 2｜初始化抛错，FAILED&quot;, &quot;步骤 3｜相同 epoch 不无限重试&quot;, &quot;步骤 4｜update 或 restart，目标刷新&quot;, &quot;步骤 5｜初始化成功 → ACTIVE&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">连续配置更新</button><button type="button">失败重试</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这就是处理过期初始化结果的基本思想。

## 第四部分：深入理解 Fiber 对象

### 8. Fiber 的核心字段

下面是参考架构中最值得关注的字段。

```typescript
export class Fiber {

  uid: number | null

  ctx: Context

  parent: Context

  inject: Record<string, any>

  runtime: PluginRuntime | null

  config: any

  _config: any

  state: FiberState = FiberState.PENDING

  store: Record<string, Impl> | undefined

  inertia: Promise<void> | undefined

  _disposables =
    new DisposableList<Disposable>()

  _error: any

  _epoch = INACTIVE

  _store: Record<string, Impl> =
    Object.create(null)
}
```

可以将它们划分为四类。

| 分类     | 字段                              | 职责          |
| ------ | ------------------------------- | ----------- |
| 实例身份   | uid、ctx、parent、runtime          | 我是谁、由谁安装    |
| 期望状态   | inject、\_epoch、\_store、\_config | 接下来应该怎样运行   |
| 运行状态   | state、store、config、\_error      | 当前实际运行情况    |
| 生命周期控制 | inertia、\_disposables           | 如何切换状态并释放资源 |

这里最值得研究的是两组字段：

```typescript
_store
store
```

以及：

```typescript
_config
config
```

为什么需要两份数据？

因为**最新的期望状态，可能与正在运行的实际状态不同。**

<figure class="hx"><figcaption>一次更新中的两份状态</figcaption><div class="hx-map"><div><span>期望<small>配置 B 与新依赖</small></span><span>运行中<small>旧配置 A 正在卸载</small></span></div><div><span>协调<small>完成清理，读取最新目标</small></span></div></div></figure>

这种思想并不局限于 Agent Harness。

Kubernetes Controller、React 的部分更新机制以及其他声明式系统，也会区分期望状态与实际状态，并通过协调过程让两者趋于一致。

## 第五部分：Epoch 的精巧设计

### 9. Epoch 为什么是 Fiber 的核心？

假设 AgentLoop 依赖：

```typescript
static inject = [
  'llm',
  'tools',
  'sessions'
]
```

框架需要回答两个问题。

第一，所有依赖是否已经满足？

第二，这些依赖当前分别由谁提供？

参考实现使用一个字符串同时表达这两个问题。

```typescript
const INACTIVE = '__INACTIVE__'
```

真实 `_refresh()`：

```typescript
_refresh() {

  let epoch = ''

  for (
    const name
    of Object.keys(this.inject)
  ) {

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

例如：

| Service  | Provider UID |
| -------- | ------------ |
| llm      | 3            |
| tools    | 5            |
| sessions | 7            |

得到：

```typescript
epoch = ':3:5:7'
```

如果 LLM 被替换为另一个 Fiber：

```typescript
epoch = ':9:5:7'
```

如果 Tools 下线：

```typescript
epoch = '__INACTIVE__'
```

对于没有任何服务依赖的插件：

```typescript
epoch = ''
```

空字符串在这里是一个合法的、已经满足依赖的 Epoch，而不是未激活状态。

这也是为什么框架不能简单地写：

```typescript
if (epoch) {
  // 启动插件
}
```

必须与专门的 `INACTIVE` 标记比较。

### 9.1 _checkImpl() 与 _refresh() 的关系

参考代码：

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

职责划分非常明确。

- ReflectService._getImpl() · 查找当前 ACTIVE 服务提供者
- Fiber._checkImpl(name) · 更新单个依赖的解析结果
- Fiber._refresh() · 计算全部依赖的 Epoch
- Fiber._setEpoch(epoch) · 判断是否需要进行状态切换

### 10. Epoch 的一个潜在边界：ABA 问题

这是理解异步状态机之后，特别值得进一步研究的问题。

假设一个 Fiber 正在加载，初始 Epoch 是：

```plaintext
A = ":3:5"
```

加载期间依赖消失：

```plaintext
B = "__INACTIVE__"
```

随后依赖恢复到原来的提供者组合：

```plaintext
A = ":3:5"
```

当初始化完成时，如果我们只比较：

```typescript
oldEpoch === currentEpoch
```

会发现两个值相同。

但实际上，中间可能已经经历了一次依赖变化。

这就是典型的 **ABA 问题**：状态先由 A 变成 B，再变回 A，单纯比较最终值不能证明中间没有发生变化。

对于参考实现的 UID Epoch，这值得注意的场景包括：

- 同一个 Provider Fiber 重新注册了服务对象。
- 插件在 LOADING 时收到配置更新。
- 依赖在同一提供者身份下经历状态变化。

从当前源码可以推导出某些快速变化可能无法仅凭最终 UID 字符串区分。这里是源码层面的边界分析，并不是已经验证完整 Cordis 存在相同缺陷。

### 10.1 本课的增强版 Epoch

为了让竞态实验更清晰，本课给 Epoch 增加了两个信息。

```typescript
type Impl = {

  name: string

  value: unknown

  fiber: Fiber

  revision: number

  retiring: boolean
}
```

每次重新注册服务，分配新的 `revision`。

每次配置更新或显式重启，增加 `configRevision`。

最终：

```plaintext
configRevision | providerUid:serviceRevision
```

例如：

```plaintext
0|3:1,5:2
```

假设服务由同一个 Fiber 重新提供：

```plaintext
0|3:4,5:2
```

虽然 UID 相同，但是服务注册版本不同。

消费者可以检测出实际依赖对象发生了变化。

### 10.2 交互式 Epoch 与 ABA 实验

<figure class="hx"><figcaption>比较服务版本</figcaption><section data-scenarios="[[&quot;替换实例&quot;,[&quot;基准｜提供者 UID 3&quot;,&quot;变更｜切换为 UID 5&quot;,&quot;判断｜依赖身份不同，重载&quot;]],[&quot;原地修改&quot;,[&quot;基准｜提供者 UID 3&quot;,&quot;变更｜只修改内部字段&quot;,&quot;判断｜身份未变，不能只靠 UID 检测字段变化&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">替换实例</button><button type="button">原地修改</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这个设计很像数据库中的乐观锁版本号。

它不能解决所有并发问题，但能够帮助我们区分不同版本的状态，避免把过期的初始化结果误认为最新结果。

## 第六部分：Inertia —— Cordis 的异步协调核心

### 11. Inertia 到底是什么？

英文 inertia 表示惯性。

在参考实现中：

```typescript
inertia: Promise<void> | undefined
```

它代表当前正在进行的生命周期切换。

如果：

```typescript
fiber.inertia === undefined
```

通常表示目前没有正在执行的切换。

如果存在：

```typescript
fiber.inertia instanceof Promise
```

表示这个 Fiber 正在处理初始化、卸载或相关的连续状态切换。

它不是插件状态，也不是传统意义上的线程锁。

它更像一个 **正在进行的异步状态转换任务句柄**。

### 11.1 真实 _setEpoch()

这是整个 Fiber 源码中最值得逐行研究的函数之一。

```typescript
private _setEpoch(epoch: string) {

  const oldEpoch = this._epoch

  if (epoch === oldEpoch) return

  this._epoch = epoch

  if (this.inertia) return

  this._updateState(() => {

    if (
      epoch !== INACTIVE &&
      oldEpoch === INACTIVE
    ) {

      this.inertia = this._reload()

      return FiberState.LOADING

    } else {

      this.inertia = this._unload()

      return FiberState.UNLOADING
    }
  })
}
```

重点理解这两行：

```typescript
this._epoch = epoch

if (this.inertia) return
```

为什么要先更新 Epoch，再检查 inertia？

因为即使当前正在加载，框架也需要记住最新的依赖状态。

不能立即切换，不代表可以忽略变化。

<figure class="hx"><figcaption>协调循环</figcaption><div class="hx-map"><div><span>收到新 Epoch<small>记录最新目标</small></span></div><div><span>有任务<small>等待当前切换完成</small></span><span>空闲<small>立即检查</small></span></div><div><span>比较新旧状态，决定下一步</span></div></div></figure>

这个设计同时实现了两个目标。

同一个 Fiber 的生命周期切换不会随意重叠，而最新变化也不会因为旧任务仍然运行就被丢弃。

### 12. 为什么 JavaScript 单线程也会发生竞态？

这是你学习 TypeScript 异步编程时非常值得掌握的问题。

观察下面这段代码。

```typescript

let counter = 0

async function increment() {

  const old = counter

  await Promise.resolve()

  counter = old + 1
}

await Promise.all([
  increment(),
  increment()
])

console.log(counter)

```

输出不是 2，而是：

```plaintext
1
```

执行过程：

原因是两个任务都在 `await` 之前读取了旧值。

虽然 JavaScript 没有同时执行两条赋值语句，但不同的异步任务在等待边界发生了交错。

Fiber 同样面临这个问题。

例如：

```typescript
async function reload() {

  const dependency = currentDependency

  await initialize(dependency)

  state = 'active'
}
```

当 `initialize()` 等待期间，`currentDependency` 可能已经发生变化。

因此，初始化完成后不能直接假设自己仍然应该进入 ACTIVE。

必须再次验证期望状态。

## 第七部分：Promise 微任务与异步初始化

### 13. 为什么 _reload() 一开始需要 await Promise.resolve()？

参考代码：

```typescript
private async _reload() {

  this.store = {
    ...this._store
  }

  const oldEpoch = this._epoch

  try {

    await Promise.resolve()

    if (this._epoch === oldEpoch) {

      this.config = this.runtime

        ? resolveConfig(
            this.runtime,
            this._config
          )

        : this._config

      await this._execute()

      this._error = undefined
    }

  } catch (reason) {

    // 错误处理
  }

  // 状态切换
}
```

最关键的这行：

```typescript
await Promise.resolve()
```

有两个作用。

第一，让调用者的同步代码先完成。

第二，在真正执行插件之前，重新检查 Epoch 是否还有效。

### 13.1 JavaScript 微任务实验

```javascript

async function setup() {

  console.log('2. setup start')

  await Promise.resolve()

  console.log('4. setup resume')
}

console.log('1. before')

const task = setup()

console.log('3. after')

await task

console.log('5. done')

```

输出：

```plaintext
1. before
2. setup start
3. after
4. setup resume
5. done
```

注意：调用 async 函数时，它并不是等到未来某个时间才开始执行。

**async 函数会立即执行，直到遇到暂停点。**

这对下面的源码尤其重要：

```typescript
this.inertia = this._reload()
```

当 `_reload()` 被调用时，其中位于第一个 await 之前的代码会立即执行。

随后 `_reload()` 返回 Promise，框架才能完成 inertia 的赋值以及相关状态更新。

如果没有适当的异步边界，就可能在生命周期任务句柄尚未建立时执行复杂的插件初始化逻辑，带来重入问题。

### 13.2 交互式 Microtask Debugger

<figure class="hx"><figcaption>微任务的执行时机</figcaption><section data-scenarios="[[&quot;同一轮更新&quot;,[&quot;同步｜写入 A，安排微任务&quot;,&quot;同步｜更新为 B&quot;,&quot;微任务｜读取最新值 B&quot;]],[&quot;跨越 await&quot;,[&quot;同步｜写入 A&quot;,&quot;微任务｜开始处理 A&quot;,&quot;恢复｜再写入 B，安排后续协调&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">同一轮更新</button><button type="button">跨越 await</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

简化的 Promise 微任务执行示意，省略 JavaScript 引擎内部的其他 Promise jobs。

## 第八部分：精读真实 _reload()

### 14. 插件到底是如何加载的？

完整的加载流程可以拆解为七步。

1. 捕获依赖快照 · store = { ..._store }
2. 记录本次加载的 Epoch · const oldEpoch = _epoch
3. 让出一个微任务 · await Promise.resolve()
4. 检查 Epoch 是否仍有效 · 确认本次加载没有在执行前过期
5. 校验配置并执行插件 · resolveConfig() → _execute()
6. 处理错误或重新比较 Epoch · 检查初始化期间发生的变化
7. 进入 ACTIVE 或 UNLOADING · 根据最新期望状态继续协调

下面重点研究 `_reload()` 的后半部分。

参考代码：

```typescript
this._updateState(() => {

  if (this._epoch === oldEpoch) {

    this.inertia = undefined

  } else {

    this.inertia = this._unload()

    return FiberState.UNLOADING
  }
})
```

这一段是处理异步竞态的核心。

当初始化完成后：

| 当前情况      | 处理方式                     |
| --------- | ------------------------ |
| Epoch 未改变 | 结束切换，根据当前条件进入稳定状态        |
| Epoch 已改变 | 旧初始化结果不再符合期望，执行卸载        |
| 初始化失败     | 记录错误、设置 INACTIVE，并清理已有资源 |

这不是取消旧初始化，而是**等待旧初始化结束后，处理其结果是否仍然有效**。

这两种概念必须区分开。

### 15. _execute() 如何统一执行三种插件？

第七课学习过 Function、Object、Class 三种插件形式。

Registry 已经将它们统一转换为 callback。

Fiber 则真正执行这个 callback。

参考架构：

```typescript
private async _execute() {

  const callback: any =
    this.runtime!.callback

  let result: any

  if (isConstructor(callback)) {

    const instance = new callback(
      this.ctx,
      this.config
    )

    result =
      instance?.[symbols.init]?.()

  } else {

    result = callback(
      this.ctx,
      this.config
    )
  }

  result = await result

  if (typeof result === 'function') {

    this._disposables.push(result)

  } else if (!isNullable(result)) {

    throw new TypeError(
      'Invalid effect'
    )
  }
}
```

这里允许插件的初始化函数返回：

```typescript
undefined
```

或者：

```typescript
() => {
  // 清理资源
}
```

还可以返回 Promise：

```typescript
async function plugin(ctx: Context) {

  const connection =
    await connect()

  return async () => {

    await connection.close()
  }
}
```

框架等待初始化完成，并将返回的 cleanup 注册到 Fiber。

对于 Class Plugin，则支持：

```typescript
class Database extends Service {

  async [Service.init]() {

    // 执行异步初始化

    return () => {
      // 清理资源
    }
  }
}
```

这解释了为什么 Service 对象虽然在构造函数中已经注册，但仍需等待初始化完成才能作为普通依赖使用。

## 第九部分：精读真实 _unload()

### 16. 插件卸载时发生了什么？

参考代码：

```typescript
private async _unload() {

  await Promise.all(

    this._disposables.clear()
      .map(async dispose => {

        try {

          await Promise.resolve()

          await dispose()

        } catch (reason) {

          this.ctx.logger.error(reason)
        }
      })
  )

  this.store = undefined

  this._updateState(() => {

    if (this._epoch === INACTIVE) {

      this.inertia = undefined

    } else {

      this.inertia = this._reload()

      return FiberState.LOADING
    }
  })
}
```

这里最值得研究的有三个问题。

#### 16.1 为什么需要清空 disposables？

因为这些资源属于旧的激活周期。

如果 AgentLoop 因模型配置更新重新启动，那么旧周期注册的事件监听器、子插件和服务都需要被释放。

新周期会重新执行初始化，并建立新的一份资源清单。

<figure class="hx"><figcaption>实例与激活周期</figcaption><div class="hx-map"><div><span>Fiber #7<small>同一插件实例</small></span></div><div><span>激活 A<small>资源与旧快照</small></span></div><div><span>卸载<small>清理本周期资源</small></span></div><div><span>激活 B<small>新资源与新快照</small></span></div></div></figure>

Fiber ID 可以不变，但是插件创建的业务对象和资源已经发生变化。

#### 16.2 为什么使用 Promise.all()？

原版的每个 cleanup 都在独立的 async 回调中执行，并捕获自身异常。

因此，一个清理函数失败，不会让其他已经安排的清理函数全部停止。

不过要注意：

`_disposables.clear()` 按逆序取出资源，不代表所有异步清理都按照严格 LIFO 顺序执行完成。

例如：

```typescript
await Promise.all([
  closeSubscription(),
  closeConnection()
])
```

两者可能并发进行。

如果订阅关闭必须依赖数据库连接仍然可用，就需要额外协调资源释放顺序。

本课教学实现继续采用第八课的保守策略：等待依赖者，再串行清理提供者的本地资源。

第十一课会深入讨论异步 Effect、并发清理和资源依赖顺序。

#### 16.3 为什么卸载完成后还可能重新加载？

这是因为卸载期间，期望状态可能再次变化。

例如：

```plaintext
ACTIVE
    ↓
LLM 下线
    ↓
UNLOADING
    ↓
清理期间，新 LLM 上线
    ↓
清理完成
    ↓
LOADING
    ↓
ACTIVE
```

框架不能在开始卸载时就永久决定最终状态。

必须在清理完成后，重新读取最新 Epoch。

这就是动态生命周期管理。

## 第十部分：依赖通知与状态传播

### 17. _updateState() 为什么如此重要？

参考实现的实现：

```typescript
private _updateState(
  callback: () => void | FiberState
) {

  const oldState = this.state

  this.state =
    callback() ?? this._getState()

  if (oldState === this.state) return

  this.ctx.emit(
    'internal/status',
    this,
    oldState
  )

  if (
    oldState !== FiberState.ACTIVE &&
    this.state !== FiberState.ACTIVE
  ) return

  for (
    const impl
    of Object.values(this.ctx.reflect.store)
  ) {

    if (impl.fiber === this) {

      this.ctx.reflect.notify([
        impl.name
      ])
    }
  }
}
```

你会发现，它不仅修改 `state`。

它还负责：

- 发布内部状态变化事件。
- 在进入或离开 ACTIVE 时，通知依赖当前 Fiber 所提供服务的其他插件。

这就建立了 Fiber State Machine 与 Service Dependency Graph 之间的连接。

### 17.1 为什么只有进入或离开 ACTIVE 才特别重要？

因为普通依赖检查使用：

```typescript
_getImpl(name, strict = true)
```

只有 Provider 处于 ACTIVE 时，才允许消费者获得服务。

所以：

```plaintext
PENDING → LOADING
```

通常不会使依赖者获得新服务。

但是：

```plaintext
LOADING → ACTIVE
```

可能使多个消费者同时满足依赖。

同样：

```plaintext
ACTIVE → UNLOADING
```

可能触发多个消费者停止。

### 18. 状态如何跨插件传播？

假设：

```plaintext
LlmRuntime → AgentLoop → WebServer
```

卸载 LlmRuntime 时：

ACTIVE

停止提供服务并清理

状态传播示意。具体转换时间和资源清理完成顺序取决于异步任务。

这里并不需要 LlmRuntime 主动调用：

```typescript
agentLoop.stop()
webServer.stop()
```

它只需要退出 ACTIVE。

后面的变化由依赖通知机制传播。

这就是 Cordis 的一种重要能力：**生命周期变化能够沿着服务依赖关系自动传播。**

## 第十一部分：并发竞态专项分析

### 19. 最关键的五种生命周期竞态

下面五种情况，是自己编写插件框架时特别值得测试的。

| 场景                    | 正确处理目标             |
| --------------------- | ------------------ |
| LOADING 时依赖消失         | 不发布过期服务，初始化结束后清理   |
| LOADING 时连续更新配置       | 避免重复初始化，最终使用最新配置   |
| UNLOADING 时依赖恢复       | 先完成旧资源清理，再重新加载     |
| UNLOADING 时收到 dispose | 永久卸载优先，不再重新启动      |
| 某个 Fiber 初始化缓慢        | 不阻塞没有依赖关系的其他 Fiber |

### 19.1 竞态一：初始化期间依赖消失

关键不是在依赖下线时马上另起一个初始化任务，而是记录变化，让当前初始化自然结束，然后清理过期资源。

### 19.2 竞态二：连续更新配置

假设：

```typescript
fiber.update('Model B')

fiber.update('Model C')

fiber.update('Model D')
```

如果 Model A 正在运行或初始化，那么没有必要保证 B、C、D 每个版本都完整启动一次。

我们更关心的是：

最终运行的配置是否为 D，以及旧资源是否正确释放。

<figure class="hx"><figcaption>合并中间更新</figcaption><div class="hx-map"><div><span>初始化 A 期间<small>期望值依次变为 B、C、D</small></span></div><div><span>完成 A 的清理</span></div><div><span>按最新目标 D 加载</span></div></div></figure>

已经开始执行的中间版本仍可能需要完成并清理；只有尚未执行的更新才有机会被合并。

这属于 Update Coalescing（更新合并）。

本课教学版使用 `configRevision` 和最新期望配置实现这一行为。

### 20. 交互式竞态实验：配置更新与异步初始化

<figure class="hx"><figcaption>异步加载期间连续更新配置</figcaption><div class="hx-map"><div><span>配置变化<small>B、C、D</small></span><span>依赖变化<small>服务版本</small></span></div><div><span>期望 epoch<small>记录最新目标</small></span></div><div><span>加载中<small>等待旧任务收尾</small></span><span>已运行<small>比较已应用版本</small></span></div><div><span>清理与重新激活<small>仅发布仍有效的服务</small></span></div></div><section data-scenarios="[[&quot;A 加载时连发 B、C&quot;, [&quot;A｜model 正在 loading，agent 仍是 pending。&quot;, &quot;logger｜不依赖 cache，已经 active。&quot;, &quot;更新 B、C｜此时 A 还没结束，目标已改为 C。&quot;, &quot;打开 gate｜清理过期的 A。&quot;, &quot;启动 C｜agent sees C，provider uid 仍为 1。&quot;, &quot;稳定｜consumer epoch = 0|1:2。&quot;]], [&quot;C 更新为 D&quot;, [&quot;C｜agent 正在使用 C。&quot;, &quot;下线｜消费者先执行 cleanup agent C。&quot;, &quot;释放｜cleanup model C。&quot;, &quot;提供 D｜同一 provider 再次激活。&quot;, &quot;恢复｜agent sees D，consumer epoch = 0|1:3。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 模拟执行</b><div class="hx-buttons"><button type="button">A 加载时连发 B、C</button><button type="button">C 更新为 D</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

你会看到 Model B 和 C 不需要实际初始化。

## 第十二部分：错误隔离与 FAILED 状态

### 21. 一个插件失败，为什么不应该拖垮整个 Agent？

真实 `_reload()`：

```typescript
try {

  await Promise.resolve()

  if (this._epoch === oldEpoch) {

    this.config = resolveConfig(
      this.runtime!,
      this._config
    )

    await this._execute()

    this._error = undefined
  }

} catch (reason) {

  this.ctx.logger.error(reason)

  this._error = reason

  this._epoch = INACTIVE
}
```

假设某个监控插件初始化失败。

我们通常不希望因此导致 LLM、ToolRuntime 和所有 Session 同时不可用。

<figure class="hx"><figcaption>限制失败的影响范围</figcaption><div class="hx-map"><div><span>模型服务<small>正常</small></span><span>工具服务<small>初始化失败</small></span></div><div><span>依赖工具的消费者<small>等待</small></span><span>独立插件<small>继续运行</small></span></div></div></figure>

假设 Metrics 是非核心依赖。若 AgentLoop 显式依赖失败的服务，它也会受到影响。

错误隔离不意味着所有插件都不受影响。

它意味着：

失败沿着真实依赖关系影响相关模块，而不是无条件让整个框架退出。

### 21.1 原版如何计算稳定状态？

真实 `_getState()`：

```typescript
private _getState(): FiberState {

  if (this.uid === null) {

    return FiberState.DISPOSED
  }

  if (this._error) {

    return FiberState.FAILED
  }

  if (this._epoch !== INACTIVE) {

    return FiberState.ACTIVE
  }

  return FiberState.PENDING
}
```

它表达了稳定状态的判断优先级。

永久卸载优先；然后考虑错误；然后考虑依赖是否满足。

本课教学实现则显式记录 FAILED 状态，不依赖错误值的真值判断。

因为 JavaScript 允许：

```typescript
throw undefined
```

或者：

```typescript
throw 0
```

这些虽然不是推荐的异常写法，但也属于合法的 JavaScript。

本课还特意增加了一项测试，确认即使抛出的值是 `undefined`，Fiber 仍会进入 FAILED。

## 第十三部分：配置更新与自动重启

### 22. 真实 restart()

```typescript
async restart() {

  this.assertActive()

  this._setEpoch(INACTIVE)

  this._refresh()

  await this.await()
}
```

这里非常有意思。

框架并没有另外定义一套完全独立的重启流程。

它首先令当前 Epoch 失效，再重新检查依赖。

因此会复用正常的卸载与加载机制。

```plaintext
restart()
   ↓
Epoch = INACTIVE
   ↓
安排 UNLOADING
   ↓
重新解析依赖
   ↓
新 Epoch
   ↓
清理完成
   ↓
重新加载
```

### 22.1 真实 update()

```typescript
update(config: any) {

  this.assertActive()

  this._config = config

  this._error = undefined

  if (this.state !== FiberState.ACTIVE) {

    this._setEpoch(INACTIVE)

    this._refresh()

    return
  }

  return this.restart()
}
```

`update()` 首先保存新配置，然后通过 Epoch 变化触发生命周期协调。

值得注意的是，原版在非 ACTIVE 状态执行的 `update()` 分支并不总是返回等待切换完成的 Promise。

另外，如果更新发生在初始化途中，最终 Epoch 又恢复为相同 UID 组合，仅比较 Epoch 可能无法区分配置是否已经更新。

本课因此采用更显式的版本控制：

```typescript
update(config: unknown): Promise<void> {

  this.config = config

  return this.restart()
}

restart(): Promise<void> {

  this.configRevision++

  this.ctx.reflect.schedule()

  return this.ready
}
```

完整源码还包含对已卸载 Fiber 的检查。

每次重启都会增加配置版本，即使依赖服务没有变化，也能使旧激活周期失效。

### 23. Standard Schema 配置校验

参考实现的 Registry 支持：

```typescript
export interface StandardSchema<T = any> {

  '~standard': {

    validate(value: unknown):

      | { value: T; issues?: undefined }

      | {
          issues: readonly {
            message: string
            path?: readonly any[]
          }[]
        }
  }
}
```

Fiber 加载之前执行：

```typescript
export function resolveConfig(
  runtime: PluginRuntime,
  config: any
) {

  if (!runtime.Config) return config

  const result =
    runtime.Config['~standard']
      .validate(config)

  if ('then' in result) {

    throw new TypeError(
      'Async config validation is not supported'
    )
  }

  if (result.issues) {

    throw new ValidationError(
      result.issues
    )
  }

  return result.value
}
```

本课实现了同样思想的最小同步校验接口。

例如：

```typescript
const Config = {

  '~standard': {

    validate(value: unknown) {

      if (
        typeof value === 'number' &&
        value > 0
      ) {

        return { value }
      }

      return {

        issues: [
          {
            message:
              'positive number required'
          }
        ]
      }
    }
  }
}
```

创建插件：

```typescript
const fiber = app.plugin({

  Config,

  apply(ctx: Context, config: number) {

    console.log(config)
  }

}, -1)
```

由于配置不合法，初始化失败。

然后：

```typescript
await fiber.update(10)
```

Fiber 可以再次尝试加载。

这也是 Harness 配置系统需要与生命周期系统连接的原因。

修改配置并不只是修改一个对象字段，还可能意味着：

旧服务需要下线、旧监听器需要注销、新配置需要校验、新业务对象需要创建。

## 第十四部分：从零实现 per-Fiber 生命周期管理器

### 24. 本课的整体设计

- Context / Registry · plugin · update · restart · dispose
- ServiceContainer · 服务登记、Epoch 计算、依赖变化通知
- schedule() 唤醒需要重新协调的 Fiber。
- 每个 Fiber 分别维护自己的 inertia 和 dirty 标记，并独立运行 reconcile()。

每个 Fiber 独立管理自己的 Promise 任务。ServiceContainer 不再持有一个串行执行所有插件初始化的全局队列。

本课没有完全复制原版 `_setEpoch()` 调用链，而是采用一种更适合学习和测试的 per-Fiber Dirty Reconciliation Loop。

两种实现追求类似目标，但是具体调度语义有所不同。

### 25. 第一步：定义 Fiber 的期望状态

对应下载项目中的 `fiber.ts`。

```typescript
export class Fiber {

  state: State

  inertia?: Promise<void>

  private dirty = false

  closing = false

  config: unknown

  configRevision = 0

  activation = 0

  appliedEpoch = INACTIVE

  failedEpoch = INACTIVE

  // ...
}
```

这些字段分别回答不同的问题。

| 字段             | 问题                |
| -------------- | ----------------- |
| state          | 我现在处于哪个状态？        |
| inertia        | 我现在是否已有正在运行的协调任务？ |
| dirty          | 当前任务期间是否收到新的变化？   |
| closing        | 是否已经收到永久卸载请求？     |
| configRevision | 最新配置属于哪个版本？       |
| activation     | 尝试激活了多少次？         |
| appliedEpoch   | 当前激活周期使用哪组依赖及配置？  |
| failedEpoch    | 哪个期望版本已经失败？       |

`failedEpoch` 非常重要。

如果某个配置初始化必然失败，我们不应该不断自动重试它，否则会形成无限循环。

### 26. 第二步：实现 per-Fiber kick()

这是本课完整教学源码中最值得掌握的代码。

```typescript

kick(): void {

  if (this.state === 'disposed') {
    return
  }

  this.dirty = true

  if (this.inertia) return

  this.inertia = Promise.resolve()

    .then(async () => {

      while (this.dirty) {

        this.dirty = false

        await this.ctx.reflect
          .reconcile(this)
      }
    })

    .finally(() => {

      this.inertia = undefined

      if (this.dirty) {

        this.kick()
      }
    })
}

```

下面逐行解释。

```typescript
this.dirty = true
```

表示收到了新的生命周期协调请求。

然后：

```typescript
if (this.inertia) return
```

如果已经存在协调任务，就不再创建第二个。

最后：

```typescript
while (this.dirty)
```

保证当前协调任务完成一次处理之后，如果期间发生了新变化，还会继续处理。

### 26.1 为什么这里没有丢失更新？

假设执行 `reconcile()` 时：

```plaintext
dirty = false
inertia = Promise
```

此时其他模块调用：

```typescript
fiber.kick()
```

会将：

```plaintext
dirty = true
```

但是不会启动另一个任务。

旧任务恢复之后，会继续检查 while 条件。

- kick() #1 · dirty = true，创建 inertia
- 执行 reconcile() · dirty = false，开始异步初始化
- kick() #2 · dirty = true，已有 inertia，因此不另开任务
- 当前 reconcile() 完成 · 再次检查 dirty
- 执行下一次 reconcile() · 处理最新期望状态
- 无新变化 · 结束任务，清除 inertia

`finally()` 中再次检查 dirty，则用于处理任务即将结束阶段收到的新变化。

这是一种值得掌握的 JavaScript 异步协调模式。

它也能应用于自动保存、配置热更新、任务合并和其他状态同步系统。

### 27. 第三步：实现 reconcile()

对应 `reflect.ts`。

```typescript
async reconcile(f: Fiber) {

  if (f.state === 'disposed') return

  if (f.closing) {

    await this.stop(f)

    return
  }

  if (

    f.runtime &&

    f.state === 'active' &&

    f.epoch !== f.appliedEpoch

  ) {

    await this.stop(f)

    return
  }

  const retiring =
    [...f.provided.values()]
      .find(i => i.retiring)

  if (retiring) {

    await this.withdraw(retiring)

    return
  }

  if (!f.runtime) return

  const desired = f.epoch

  if (desired === INACTIVE) return

  if (

    f.state === 'failed' &&

    desired === f.failedEpoch

  ) return

  if (

    f.state === 'pending' ||

    f.state === 'failed'

  ) {

    await this.start(f, desired)
  }
}
```

这个函数本质上是一组状态协调规则。

1. 已永久卸载时结束。
2. 收到 dispose 请求时清理并终止。
3. 检查当前激活周期是否已过期，必要时先卸载。
4. 缺少依赖时等待，依赖满足时启动。
5. 异步操作结束后重新读取目标，判断是否继续。

与第八课不同，这里没有：

```typescript
await this.start(nextFiber)
```

这样的全局串行初始化。

每个 Fiber 自己调用：

```typescript
await reconcile(this)
```

同一个 Fiber 的操作串行，不同 Fiber 的异步工作可以并发。

### 28. 第四步：实现增强版 Epoch

本课 `reflect.ts`：

```typescript
epoch(f: Fiber): string {

  if (
    f.closing ||
    f.state === 'disposed'
  ) {

    return INACTIVE
  }

  if (!f.runtime) return ''

  const parent = f.parent!.fiber

  if (

    parent.closing ||

    !['loading', 'active']
      .includes(parent.state)

  ) {

    return INACTIVE
  }

  const impls = f.dependencies.map(
    name => this.getImpl(name)
  )

  if (impls.some(i => !i)) {

    return INACTIVE
  }

  return `${f.configRevision}|` +

    impls.map(i =>
      `${i!.fiber.uid}:${i!.revision}`
    ).join(',')
}
```

这里与原版最大的区别是：

我们使用 Provider UID、Service Revision 与 Config Revision 三者共同表示期望状态。

另外，父 Fiber 是否正在运行或加载，也会影响子插件是否能够开始初始化。

### 29. 第五步：实现 start()

以下是本课实际代码的核心摘录。

```typescript
private async start(
  f: Fiber,
  epoch: string
) {

  f.snapshot.clear()

  for (const name of f.dependencies) {

    f.snapshot.set(
      name,
      this.getImpl(name)!
    )
  }

  const config = f.config

  f.appliedEpoch = epoch

  f.activation++

  f.error = undefined

  f.transition('loading')

  try {

    await Promise.resolve()

    if (f.epoch !== epoch) {

      await this.stop(f)

      return
    }

    const cleanup = await f.setup!(config)

    if (typeof cleanup === 'function') {

      f.track(cleanup)

    } else if (cleanup !== undefined) {

      throw new TypeError(
        'invalid plugin return value'
      )
    }

  } catch (e) {

    f.error = e

    this.errors.push(e)

    await this.stop(f, true, epoch)

    return
  }

  if (f.epoch !== epoch) {

    await this.stop(f)

    return
  }

  f.transition('active')

  // 通知新服务上线
}
```

特别注意这里做了两次检查。

```typescript
if (f.epoch !== epoch)
```

第一次发生在真正执行初始化之前。

第二次发生在初始化结束之后。

<figure class="hx"><figcaption>异步初始化前后两次检查</figcaption><div class="hx-map"><div><span>捕获 Epoch E1</span></div><div><span>首次检查<small>已过期则跳过初始化</small></span></div><div><span>await setup(config)<small>等待期间依赖可能变化</small></span></div><div><span>再次检查<small>当前 Epoch 是否仍为 E1</small></span></div><div><span>匹配<small>进入 ACTIVE</small></span><span>过期<small>进入 UNLOADING 并清理</small></span></div></div></figure>

对于 Coding Agent，这种检查可以避免某些过期模块被错误发布为可用服务。

### 30. 第六步：实现 stop() 与依赖者排空

本课的教学策略比简单的：

```typescript
await Promise.all(cleanups)
```

更保守。

在关闭服务提供者的资源之前，我们需要先让依赖旧服务的消费者完成清理。

对应 `reflect.ts` 的核心方法：

```typescript
private async drain(impls: Impl[]) {

  const affected =
    this.fibers().filter(f =>

      impls.some(i =>

        f !== i.fiber &&

        f.dependencies.includes(i.name) &&

        f.snapshot.get(i.name) === i
      )
    )

  for (const f of affected) {

    f.kick()
  }

  await Promise.all(
    affected.map(f => f.settle())
  )
}
```

注意这里不是简单寻找：

```typescript
f.dependencies.includes(name)
```

而是进一步比较：

```typescript
f.snapshot.get(i.name) === i
```

因为真正需要等待的，是正在持有这份旧服务实现的消费者。

其中不仅包括 ACTIVE 消费者，还可能包括正在 LOADING 的消费者。

卸载流程：

```typescript
f.transition('unloading')

const provided =
  [...f.provided.values()]

for (const impl of provided) {

  impl.retiring = true
}

const children =
  [...f.children].reverse()

for (const child of children) {

  child.closing = true
}

this.schedule()

await Promise.all(
  children.map(child => child.settle())
)

await this.drain(provided)

await f.release()

// 删除旧服务登记，清空旧快照，
// 根据实际情况进入 pending / failed / disposed
```

完整源码还会处理清理异常。

这样可以实现下面的资源释放顺序。

- Provider 进入 UNLOADING · 禁止新的依赖解析获得旧服务
- 通知消费者与子插件 · 请求停止旧激活周期
- 等待消费者完成清理 · 消费者仍可使用旧服务快照
- 清理 Provider 自己的资源 · 释放本地连接、监听器等
- 移除旧服务登记 · 允许新的服务实现注册
- 重新计算最新期望状态 · 等待依赖、重新加载或永久卸载

这里需要强调：如果消费者自己在初始化或清理过程中等待 Provider 完成卸载，就可能形成循环等待。

per-Fiber 调度减少了全局阻塞，但不能自动消除任意用户代码造成的死锁。

## 第十五部分：await Fiber 与全局同步屏障

### 31. 原版 await() 的真实语义

```typescript
async await() {

  while (this.inertia) {

    await this.inertia
  }

  if (this._error) {

    throw this._error
  }

  return this
}
```

为什么要使用 `while`，而不是 `if`？

假设第一次 inertia 表示卸载操作。

卸载过程中发现依赖已经恢复，于是创建了新的 reload Promise。

那么旧 inertia 完成，并不代表全部状态切换已经完成。

```plaintext
inertia #1：UNLOADING
       ↓
inertia #2：LOADING
       ↓
inertia = undefined
```

`while` 可以等待连续的状态切换结束。

这也解释了为什么原版 `await app.plugin()` 可能返回一个仍然处于 PENDING 的 Fiber。

等待当前切换稳定，不等于等待未来某个尚未出现的服务。

### 31.1 本课的三个等待接口

| API              | 含义                            |
| ---------------- | ----------------------------- |
| `fiber.ready`    | 等待该 Fiber 当前协调任务稳定，FAILED 时拒绝 |
| `fiber.settle()` | 等待该 Fiber 当前协调任务稳定            |
| `app.flush()`    | 等待整个应用当前协调任务稳定                |

本课实际实现：

```typescript
async settle(): Promise<void> {

  while (this.inertia) {

    await this.inertia
  }
}

get ready(): Promise<void> {

  return this.settle().then(() => {

    if (this.state === 'failed') {

      throw this.error
    }
  })
}
```

而全局 flush：

```typescript
async flush(): Promise<void> {

  this.schedule()

  while (true) {

    const tasks = this.all()
      .flatMap(f =>
        f.inertia
          ? [f.inertia]
          : []
      )

    if (!tasks.length) return

    await Promise.all(tasks)
  }
}
```

`app.flush()` 只是一个外部同步屏障，不再负责串行运行所有插件。

### 31.2 与第九课相比有什么进步？

第九课如果在父插件初始化中这样写：

```typescript
async apply(ctx) {

  const child = ctx.plugin(Child)

  await child.ready
}
```

会因为全局协调器正在等待父插件而产生死锁。

第十课对于独立子插件，已经可以正常支持这种写法。

父 Fiber 和子 Fiber 拥有不同的 inertia。

但是，如果 Child 必须依赖 Parent 进入 ACTIVE 后提供的服务，而 Parent 又等待 Child 真正完成加载，仍然可能产生业务上的循环等待。

此外，也不应该在一个 Fiber 自己的初始化回调中等待自己的 `.ready`，或者等待包含自身的 `app.flush()`。

## 第十六部分：实际运行与综合演示

### 32. 实验一：独立插件并发初始化

使用一个手动控制的 Promise。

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

它允许我们决定异步初始化什么时候结束。

例如：

```typescript
const gate = deferred()

const slow = app.plugin(async () => {

  await gate.promise
})
```

这个 slow 插件会一直等待：

```typescript
gate.resolve()
```

这种方式比随意使用 `setTimeout(1000)` 更适合测试并发竞态，因为测试可以精准控制任务的暂停与恢复。

### 33. 实验二：模型配置连续更新

对应 `lifecycle-demo.ts`。

运行：

```bash
npm run demo
```

```plaintext
model#1: pending -> loading
setup model A

logger#3: pending -> loading
independent logger ready
logger#3: loading -> active

while model waits: loading pending active
```

此时三个插件的状态分别为：

<figure class="hx"><figcaption>依赖满足后再启动</figcaption><div class="hx-map"><div><span>Model Provider<small>LOADING</small></span></div><div><span>AgentLoop<small>PENDING</small></span></div><div><span>模型上线<small>消费者开始加载</small></span></div></div></figure>

然后连续执行：

```typescript
const u1 = provider.update('B')

const u2 = provider.update('C')

gate.resolve()

await Promise.all([u1, u2])

await app.flush()
```

实际输出：

```plaintext
model#1: loading -> unloading
cleanup model A
model#1: unloading -> pending

model#1: pending -> loading
setup model C
model#1: loading -> active

agent#2: pending -> loading
agent sees C
agent#2: loading -> active

after updates: C
provider uid: 1
consumer epoch: 0|1:2
```

这里验证了三件事。

**第一，过期的 Model A 不会被发布为 ACTIVE 服务。**

**第二，中间配置 B 被合并，不需要实际初始化。**

**第三，Agent Consumer 只在最新 Model C 完成初始化后启动。**

### 33.1 再次更新 ACTIVE 服务

接下来：

```typescript
await provider.update('D')

await app.flush()
```

实际运行结果：

```plaintext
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
```

比较 Provider 的 UID 与激活周期。配置更新可以复用 Fiber，同时创建新的服务实例。

这就是本课最重要的综合实验。

并没有重新执行 `app.plugin(AgentLoop)`，框架却自动让消费者停止并重新加载。

## 第十七部分：自动化测试

### 34. 本课实际验证结果

61 项测试涵盖之前的服务和事件机制，以及异步切换、过期加载、重复卸载和错误隔离。

实际测试摘要：

```plaintext
tests 61
pass 61
fail 0
cancelled 0
skipped 0
```

### 34.1 最值得研究的测试：同一个 Fiber 不重复初始化

这是本课新增测试中的核心逻辑。

```typescript
let running = 0

let max = 0

const fiber = app.plugin(
  async (_ctx, config: string) => {

    running++

    max = Math.max(max, running)

    trace.push('start ' + config)

    if (config === 'A') {

      entered.resolve()

      await gate.promise
    }

    running--

    return () => {

      trace.push('off ' + config)
    }
  },

  'A'
)
```

当 A 正在初始化时：

```typescript
await entered.promise

const a = fiber.update('B')

const b = fiber.update('C')

gate.resolve()

await Promise.all([a, b])
```

验证：

```typescript
assert.deepEqual(trace, [

  'start A',

  'off A',

  'start C'
])

assert.equal(max, 1)

assert.equal(fiber.activation, 2)

assert.equal(fiber.state, 'active')
```

这个测试验证了：

- A 的资源确实释放。
- B 被合并。
- C 最终生效。
- 同一个 Fiber 没有同时执行两个 setup。

### 34.2 一项回归测试为什么需要修改？

第九课有一项测试：

```typescript
app.plugin(db())

app.plugin(ctx => {

  const db = ctx.get('db')

  // 假设 db 已经可用
})
```

在第九课的全局串行协调器下，这个假设在测试中恰好能够成立。

但本课采用 per-Fiber 并发加载以后，没有声明依赖的消费者不应该假设先安装的提供者已经初始化完成。

因此，我将这项回归测试改为：

```typescript
await app.plugin(db()).ready

app.plugin(ctx => {

  const db = ctx.get('db')
})
```

这不是简单为了让测试通过，而是为了明确新的异步语义。

如果消费者必须依赖 db，更好的做法仍然是：

```typescript
app.plugin({

  inject: ['db'],

  apply(ctx) {

    console.log(ctx.db)
  }
})
```

## 第十八部分：参考代码与教学实现对照

### 35. 两种实现有什么差异？

| 参考架构               | 第十课教学实现                                  |
| -------------------------- | ---------------------------------------- |
| 数字 FiberState              | 六种字符串状态                                  |
| `_store`                   | 实时解析最新依赖                                 |
| `store`                    | snapshot                                 |
| `_epoch`                   | epoch getter                             |
| UID Epoch                  | UID + Service Revision + Config Revision |
| `inertia`                  | 每个 Fiber 独立的 Promise                     |
| `_setEpoch()`              | kick()                                   |
| `_reload()`                | start()                                  |
| `_unload()`                | stop()                                   |
| 状态切换链                      | dirty reconcile loop                     |
| `Fiber.await()`            | ready / settle                           |
| `update()` / `restart()`   | 支持                                       |
| Standard Schema            | 最小同步校验                                   |
| 并发执行多个 cleanup             | 串行清理本地资源                                 |
| 根 Fiber dispose 调用 restart | 根 Fiber 永久关闭                             |

本课特别增加了：

```typescript
configRevision
appliedEpoch
failedEpoch
serviceRevision
```

这些不是原版字段的简单改名，而是为了更容易研究配置更新与服务替换竞态而引入的教学设计。

因此不要将教学实现当作原版 Cordis 的兼容替代品。

## 第十九部分：为什么 Cordis 的 Fiber 对 Agent Harness 很有价值？

### 36. 回到普通 Agent 与 Cordis Agent 的区别

假设你正在开发一个功能不断增长的 Coding Agent。

它包含：

```plaintext
LLM
Tool Runtime
MCP Client
Session
Memory
Skills
Permission
Web UI
Telemetry
```

普通显式组装方式，可以让你非常清楚每个对象是怎样创建的。

```typescript
const llm = new LlmRuntime()

const tools = new ToolRuntime()

const agent = new AgentLoop(
  llm,
  tools
)
```

但随着插件和可选能力增加，你可能需要自行实现：

```typescript
await initializeModel()

await initializeTools()

await connectMcp()

await startAgent()

await startWebServer()
```

配置变化时，又要考虑停止和恢复哪些模块。

Cordis 将这一部分抽象为框架级能力。

<figure class="hx"><figcaption>谁管理生命周期</figcaption><div class="hx-map"><div><span>显式组装<small>应用逐个初始化和销毁</small></span><span>Cordis<small>声明依赖，由 Fiber 协调</small></span></div></div></figure>

框架根据各插件的期望状态协调生命周期。

这也让我们更接近你最初关注的 Cordis 和 Pi Agent 的架构比较。

真正需要比较的，不只是两者的 Agent Loop 是否相似，而是它们是否将依赖管理、扩展点、异步初始化、资源归属及动态重启统一抽象到框架层。

当然，显式组装架构也能够实现这些功能，而且在小型 Agent 中可能更简单。这里还不是对 Pi Agent 当前源码的逐文件功能比较。

## 本课小结

一个 Fiber 在等待初始化时仍可能收到新配置。Epoch 标记目标版本，inertia 串行协调本实例的切换。异步返回后再次比较版本，过期的结果进入清理流程。
