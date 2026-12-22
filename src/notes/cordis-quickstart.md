---
title: "Cordis 快速了解"
date: "2026-12-17"
description: "用公司的运作理解 Cordis 的插件、服务和依赖注入，通过交互演示了解动态生命周期、资源回收和事件通信，并与 Pi Agent 对比。"
series: agent
topic: deepseek-harness
lesson: 0
shortTitle: "Cordis 快速了解"
tags: [Cordis, DeepSeek Harness, Pi Agent, DI, 生命周期]
draft: false
---

## 为什么需要 Cordis？

假设我们现在要开发一个 Coding Agent，它包含以下六个组件。

<figure class="cd"><figcaption>Coding Agent 的六个组成部分</figcaption><div class="grid-c" style="--cols:3"><div class="node">LLM<small>调用模型</small></div><div class="node">Tools<small>执行工具</small></div><div class="node">Session<small>保存会话</small></div><div class="node">Agent Loop<small>推进任务</small></div><div class="node">Memory<small>长期记忆</small></div><div class="node">Web UI<small>用户交互</small></div></div><div class="tip">Session 保存当前对话的过程。Memory 可以在不同会话之间复用信息。</div></figure>

对于普通 Agent 框架，我们一般会编写一个主程序，把这些组件创建出来，然后连接在一起。

```typescript
llm = new LLM()
tools = new Tools()
session = new Session()

agent = new Agent(llm, tools, session)
```

这就是非常常见的架构，也是合理的架构。

但随着系统不断发展，你可能需要增加模型路由、MCP、SubAgent、权限审批、日志追踪、任务调度等几十个模块。而这些模块之间又存在复杂的依赖关系。

<figure class="cd"><figcaption>一组可能的运行依赖</figcaption><div class="node">Web Server<small>接收请求</small></div><div class="flow">调用</div><div class="grid-c" style="--cols:2"><div class="node">Agent Loop<small>使用模型、工具和会话</small></div><div class="node">子 Agent<small>使用模型和部分工具</small></div></div><div class="flow">共享底层服务</div><div class="grid-c" style="--cols:3"><div class="node">LLM<small>模型路由</small></div><div class="node">Tools<small>工具目录</small></div><div class="node">Session<small>会话存储</small></div></div><div class="flow">记录运行过程</div><div class="node">Logger<small>多个模块共用同一套日志服务</small></div><div class="tip">这里的连线表示使用关系。一次请求的实际执行顺序还取决于模型和工具返回的结果。</div></figure>

这时候你会遇到一系列问题。

- 谁负责创建这些组件？
- 哪些组件需要先启动？
- 一个组件如何找到自己需要的其他组件？
- 如果一个组件被卸载，依赖它的组件怎么办？
- 如何在不修改原有代码的情况下替换一个组件？

**Cordis 就是为了解决这一类问题的通用插件框架。**

即使完全没有 AI，你也可以用 Cordis 来开发一个普通的软件系统。

## 用一家公司的运作理解 Cordis

我们先不看代码。

假设你要成立一家软件公司，公司有研发部、财务部、人事部、销售部。

<figure class="cd"><figcaption>公司里的协作关系</figcaption><div class="node on">公司管理系统 · Cordis<small>统一管理部门的设立、协作和撤销</small></div><div class="flow">通过办公平台 Context 连接</div><div class="grid-c" style="--cols:2"><div class="node">研发部<small>开发软件</small></div><div class="node">财务部<small>处理报销</small></div><div class="node">人事部<small>办理入职</small></div><div class="node">销售部<small>跟进客户</small></div></div><div class="tip">部门相当于 Plugin，其他部门能直接使用的办事能力相当于 Service。</div></figure>

把公司里的各个角色和协作方式对应到 Cordis，就能得到下面这张表。

| 公司中的概念 | Cordis 中的概念 |
| --- | --- |
| 公司管理系统 | Cordis Runtime |
| 各个部门 | Plugin |
| 部门提供的能力 | Service |
| 内部办公平台 | Context |
| 部门之间的依赖关系 | Inject |
| 部门的运行状态 | Fiber |
| 公司内部通知 | Event |
| 部门撤销后的资源回收 | Effect |

接下来，我们先理解其中四个最基础的概念。

### Plugin：一个独立的功能模块

Plugin 就是插件，它代表系统中的一个功能模块。

在普通 Agent 中，LLM、Tools、Session 是几个由主程序管理的对象。

在 DeepSeek Harness 中，这些能力可以由插件提供，连 Agent Loop 本身也可以由插件实现。

我们可以把系统想象成一块积木底板。点击下面的模块，把它安装到 Cordis 中，或者从 Cordis 中移除。

<figure class="cd" data-cordis="build"><figcaption>动手组装一个 Harness</figcaption><div class="grid-c" style="--cols:3"><button type="button" aria-pressed="true">LLM<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Tools<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Session<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Agent Loop<small>已安装 · 移除</small></button><button type="button" aria-pressed="false">Memory<small>点击安装</small></button><button type="button" aria-pressed="false">Web UI<small>点击安装</small></button></div><div class="flow">注册到</div><div class="node" data-node="runtime">Cordis Runtime<small>已安装 4 个插件</small></div><output aria-live="polite">主循环需要模型、工具和会话。网页和长期记忆是可选能力。</output><div class="actions"><button type="button" data-reset>清空插件</button></div></figure>

Cordis 提供了一个非常简单的接口。

```typescript
ctx.plugin(LLM)
ctx.plugin(Tools)
ctx.plugin(Session)
ctx.plugin(AgentLoop)
```

不用研究这段代码的语法，只需要知道，`ctx.plugin()` 就是在向系统中安装一个插件。

**Cordis 是底板，Plugin 是积木，DeepSeek Harness 是最终搭建出来的系统。**

### Service：插件向外提供的能力

Plugin 和 Service 很容易混淆。还是以公司的例子来理解。

- 财务部是 Plugin。
- 财务部提供的报销服务是 Service。
- 研发部是 Plugin。
- 研发部提供的软件开发能力是 Service。

Plugin 是提供能力的模块，Service 是其他模块可以使用的能力。

<figure class="cd"><figcaption>一个插件可以同时提供和使用服务</figcaption><div class="grid-c" style="--cols:2"><div class="panel"><b>模型插件</b><div class="flow">提供</div><div class="node on">llm<small>模型服务</small></div></div><div class="panel"><b>工具插件</b><div class="flow">提供</div><div class="node on">tools<small>工具服务</small></div></div></div><div class="flow">供主循环使用</div><div class="node">Agent Loop<small>向模型发送消息，按需调用工具</small></div><div class="tip">模型适配器可以更换，只要模型服务保持调用约定，主循环就能继续使用它。</div></figure>

Agent Loop 不需要知道模型服务背后是 DeepSeek、OpenAI 还是 Ollama，它只需要知道有一个叫 `llm` 的服务可以使用。

这就是为什么模型实现可以与 Agent Loop 解耦。

另外，一个 Plugin 不一定要提供 Service。例如一个日志插件可以只监听事件，一个权限插件可以只拦截工具执行。

### Context：所有模块之间的连接平台

现在有一个问题，Agent Loop 怎么找到 LLM Service 呢？

这就是 Context 的作用。

可以把 `ctx` 理解成公司的内部办公平台。每个部门都可以通过它寻找其他部门提供的服务。

<figure class="cd"><figcaption>从主循环访问服务</figcaption><div class="node">Agent Loop<small>当前插件</small></div><div class="flow">通过 ctx 查找</div><div class="panel"><b>Context</b><div class="grid-c" style="--cols:2"><div class="node">ctx.llm<small>模型调用</small></div><div class="node">ctx.tools<small>工具管理</small></div><div class="node">ctx.sessions<small>会话管理</small></div><div class="node">ctx.logger<small>日志记录</small></div></div></div><div class="tip">服务名用于说明查找方式。这里的 Context 是插件运行环境，和发送给大模型的上下文窗口含义不同。</div></figure>

因此 Agent Loop 中可以直接写出下面这样的调用。

```typescript
ctx.llm.stream(...)
ctx.tools.execute(...)
ctx.sessions.get(...)
```

这里不需要自己创建 LLM，也不需要自己创建 Tools。服务已经由其他插件提供，并通过 Context 暴露出来。

不过，Context 不只是一个存储各种对象的字典，它还承担插件安装、事件通信、服务访问和作用域管理等职责。

暂时把它理解成 **Cordis 的统一操作入口** 就够了。

### Inject：让 Cordis 管理依赖关系

这是 Cordis 和普通框架开始产生明显差异的地方。

假设 Agent Loop 需要 LLM、Tools 和 Session 才能正常运行。它可以提前告诉 Cordis 自己的依赖。

```typescript
inject = ['llm', 'tools', 'sessions']
```

这句话的意思就是：

> 我需要这三个服务，请在它们全部准备好之后再启动我。

因此，插件不必由主程序严格按照依赖顺序手动初始化。可以试着按任意顺序安装下列服务。

<figure class="cd" data-cordis="start"><figcaption>按任意顺序提供三个服务</figcaption><div class="grid-c" style="--cols:3"><button type="button" aria-pressed="false">LLM<small>点击安装</small></button><button type="button" aria-pressed="false">Tools<small>点击安装</small></button><button type="button" aria-pressed="false">Session<small>点击安装</small></button></div><div class="flow">全部就绪后启动</div><div class="node" data-node="agent">Agent Loop<small>PENDING · 等待依赖</small></div><output aria-live="polite">三个必需依赖缺一不可。</output><div class="actions"><button type="button" data-reset>重新演示</button></div></figure>

这种机制叫做依赖注入（Dependency Injection）。

但是 Cordis 不仅仅负责注入依赖，它还负责根据依赖状态决定插件什么时候启动。

## 与 Pi Agent 的架构对比

<figure class="cd"><figcaption>两种架构的扩展位置</figcaption><div class="grid-c" style="--cols:2"><div class="panel"><b>Pi Agent</b><div class="node">Extensions<small>工具、拦截、界面</small></div><div class="flow">通过扩展 API 介入</div><div class="node">AgentSession<small>会话与扩展协调</small></div><div class="flow">使用</div><div class="node on">Agent Core<small>执行循环与状态</small></div></div><div class="panel"><b>DeepSeek Harness</b><div class="node">Agent Loop<small>默认驱动器插件</small></div><div class="flow">使用服务</div><div class="node">模型、工具、会话<small>由插件提供</small></div><div class="flow">统一管理</div><div class="node on">Cordis<small>依赖与生命周期</small></div></div></div><div class="tip">示意图强调扩展入口。右侧的主循环和服务插件都由 Cordis 管理。</div></figure>

Pi 提供 Extension API，使开发者能够添加工具、修改 Prompt、拦截事件等。

Cordis 的抽象范围则更大，它允许通过插件及服务契约组合整个应用系统。

Pi 也可以做依赖注入。Cordis 则将依赖注入和插件管理作为底层基础设施。

| 概念 | 一句话理解 |
| --- | --- |
| Cordis | 管理所有插件的框架 |
| Plugin | 一个独立功能模块 |
| Service | 插件向外提供的能力 |
| Context | 模块访问服务和框架能力的入口 |
| Inject | 告诉框架自己需要哪些服务 |

源码方面，只需要大致浏览 [context.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/vendor/cordis/src/context.ts)、[service.ts](https://github.com/deepseek-ai/deepseek-harness/blob/master/vendor/cordis/src/service.ts) 和 [Agent Loop](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/core/agent-loop) 即可，暂时不用研究具体实现。

## Cordis 的动态运行机制

前面解决了如何组装一个 Agent 系统的问题。现在我们来看看，当这个系统已经运行起来之后，如何管理各个插件。

这才是 Cordis 相比普通插件框架更有特色的地方。

### Fiber：每个插件都有自己的生命周期

假设你安装了一个 LLM 插件。

对于普通的程序，你可能只关心这个对象是否已经创建。但 Cordis 会为每个插件实例建立一个管理对象，这个对象就叫 Fiber。

你可以把 Fiber 理解为一个插件的运行档案，里面记录着插件的依赖关系、运行状态、配置以及需要清理的资源。

| Fiber 运行档案 | 示例 |
| --- | --- |
| 插件名称 | Agent Loop |
| 当前状态 | ACTIVE |
| 依赖服务 | LLM / Tools / Session |
| 提供服务 | agentLoop |
| 拥有资源 | 事件监听器、注册项 |
| 所属上下文 | Agent Context |

一个插件主要经历以下运行状态。

<figure class="cd"><figcaption>一次插件激活与停用</figcaption><div class="node">PENDING<small>已注册，等待必需服务</small></div><div class="flow">依赖就绪</div><div class="node">LOADING<small>执行初始化</small></div><div class="flow">加载成功</div><div class="node on">ACTIVE<small>正常提供能力</small></div><div class="flow">必需服务撤下</div><div class="node">UNLOADING<small>撤销注册并释放资源</small></div><div class="flow">清理完成</div><div class="grid-c" style="--cols:2"><div class="node">PENDING<small>保留注册，等待恢复</small></div><div class="node">DISPOSED<small>永久移除该实例</small></div></div><div class="tip">图中展示常见路径。初始化或配置出错还可能进入 FAILED，排查时应查看错误原因。</div></figure>

你可以把它理解成 Kubernetes 管理服务状态的思想，只不过这里管理的是 JavaScript 进程内部的插件。

Cordis 不仅知道有哪些插件，还知道每一个插件现在处于什么状态。

### 动态依赖：牵一发而动全身

这是我认为 Cordis 最有意思的机制。

假设我们现在运行着这样一个系统。

- Web Server 依赖 Agent Loop。
- Agent Loop 依赖 LLM、Tools。
- Tool Inspector 只依赖 Tools。

现在，如果我们卸载 LLM 服务，会发生什么？

<figure class="cd" data-cordis="graph"><figcaption>移除服务，观察两条依赖路径</figcaption><div class="grid-c" style="--cols:2"><button type="button" aria-pressed="true">LLM<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Tools<small>已安装 · 移除</small></button></div><div class="flow">按下方声明管理启停</div><div class="lane"><div class="panel"><b>依赖 LLM 和 Tools</b><div class="node" data-node="agent">Agent Loop<small>运行中</small></div><div class="flow">提供给</div><div class="node" data-node="web">Web Server<small>运行中</small></div></div><div class="panel"><b>只依赖 Tools</b><div class="node" data-node="inspect">Tool Inspector<small>运行中</small></div></div></div><output aria-live="polite">移除 LLM，工具检查器仍可工作。</output><div class="actions"><button type="button" data-reset>恢复所有服务</button></div></figure>

移除 LLM 后，Agent Loop 和 Web Server 停止运行，但 Tool Inspector 不依赖 LLM，因此不受影响。移除 Tools 后，依赖它的 Agent Loop 和 Tool Inspector 都无法正常运行。

注意，整个过程中，Agent Loop 不需要自己监控 LLM，Web Server 也不需要自己监控 Agent Loop。

它们只需要声明自己的依赖关系，Cordis 负责协调插件的启停。

**普通的依赖注入主要解决对象如何获得依赖，而 Cordis 进一步解决依赖发生变化之后怎么办。**

这就是响应式依赖管理。

### Effect：谁创建资源，谁负责清理

假设我们开发了一个 MCP 插件，这个插件启动时创建了很多资源。

<figure class="cd" data-cordis="cleanup"><figcaption>卸载 MCP 插件，观察资源清单</figcaption><div class="row-c" data-live="已连接" data-done="已断开"><span>MCP 连接</span><span>已连接</span></div><div class="row-c" data-live="已注册" data-done="已注销"><span>10 个工具</span><span>已注册</span></div><div class="row-c" data-live="监听中" data-done="已移除"><span>事件监听器</span><span>监听中</span></div><div class="row-c" data-live="计时中" data-done="已停止"><span>心跳定时器</span><span>计时中</span></div><div class="row-c" data-live="运行中" data-done="已退出"><span>插件启动的子进程</span><span>运行中</span></div><output aria-live="polite">假设每类资源都已登记清理动作。</output><div class="actions"><button type="button" data-next class="primary">卸载 MCP 插件</button></div></figure>

如果我们直接卸载 MCP 插件，却忘记关闭连接、删除工具或者停止定时器，就可能产生内存泄漏、重复执行以及失效工具等问题。

Cordis 提供了 Effect 机制。

它的核心思想是，在创建资源的时候，同时告诉框架应该如何销毁资源。

只需要理解下面这段伪代码。

```javascript
ctx.effect(() => {
    创建资源()
    return () => 销毁资源()
})
```

以后插件被卸载，Cordis 就会自动调用对应的清理函数。

通过 Cordis API 注册的事件监听器，以及 Harness 中支持生命周期管理的工具注册项，也能自动撤销。外部资源则需要插件主动提供清理方式。

这类似 React 的 `useEffect`，但管理的是整个软件系统中的插件资源。

### Event：让插件之间不需要互相认识

假设 Agent 执行了一次工具调用，我们希望四个插件分别做一些事情。

<figure class="cd"><figcaption>工具完成事件的四个订阅者</figcaption><div class="node on">工具执行完成<small>发布一次通知</small></div><div class="flow">分别通知</div><div class="grid-c" style="--cols:2"><div class="node">日志插件<small>记录这次调用</small></div><div class="node">统计插件<small>汇总执行耗时</small></div><div class="node">用户界面<small>更新显示状态</small></div><div class="node">审计插件<small>保存操作记录</small></div></div><div class="tip">加入新订阅者时，发布事件的模块可以保持原样。</div></figure>

如果采用直接调用的方式，Agent Loop 就需要知道这四个插件的存在。

但采用 Event Bus 的方式，Agent Loop 只需要发送一个事件，其他插件自行决定是否监听这个事件。

```javascript
// Agent 发送事件
ctx.emit("tool-finished", result)

// 日志插件监听事件
ctx.on("tool-finished", 记录日志)
```

这样 Agent Loop 不需要认识日志插件，日志插件也不需要修改 Agent Loop。

不过这种设计在 Pi Agent 中也有，Pi 同样支持事件监听。

Cordis 更值得关注的是它的另一种事件机制，Waterfall。

### Waterfall：让多个插件共同控制一次执行

普通 Event 是通知别人某件事情发生了。

Waterfall 则允许插件参与决策，甚至阻止某件事情发生。

例如，Agent 想执行下面的命令。

```bash
rm -rf ./workspace
```

我们可以设计三个插件共同处理这次请求。下面仅模拟权限拦截流程，不执行真实命令。

<figure class="cd" data-cordis="guard"><figcaption>工具执行中间件</figcaption><div class="node">模型发出的工具调用<small>rm -rf ./workspace</small></div><div class="grid-c" style="--cols:2"><button type="button" aria-pressed="false">允许执行</button><button type="button" aria-pressed="true">拒绝执行</button></div><div class="flow">请求进入</div><div class="node" data-node="log">日志插件<small>等待请求</small></div><div class="flow">委托</div><div class="node" data-node="check">权限插件<small>等待检查</small></div><div class="flow">仅通过后继续</div><div class="node" data-node="run">执行工具<small>等待放行</small></div><output aria-live="polite">模拟一次需要审批的调用。</output><div class="actions"><button type="button" data-next class="primary">发起请求</button><button type="button" data-reset>重置</button></div></figure>

Waterfall 有三个重要能力。

- 可以修改传入的请求。
- 可以决定是否继续执行。
- 可以处理下游返回的结果。

因此我们可以把日志、权限、重试、超时、结果过滤等功能做成独立插件。

DeepSeek Harness 在模型请求、Agent 执行步骤和工具执行等环节都使用了这种扩展机制。

### Context Scope：不同 Agent 使用不同服务

前面我们把 Context 理解成一个公司的办公平台。

实际上，一个系统还可以存在多个层级的 Context。

例如，你希望开发两个 Agent。

<figure class="cd"><figcaption>两个 Agent 共享基础设施，各自使用局部能力</figcaption><div class="panel"><b>根 Context · 共享服务</b><div class="grid-c" style="--cols:3"><div class="node">数据库<small></small></div><div class="node">日志服务<small></small></div><div class="node">配置服务<small></small></div></div></div><div class="flow">继承公共能力，按需配置局部服务</div><div class="grid-c" style="--cols:2"><div class="panel"><b>Coding Agent</b><div class="node">DeepSeek<small>模型</small></div><div class="node">读写文件、终端<small>工具</small></div><div class="node">编程助手<small>系统提示词</small></div></div><div class="panel"><b>Research Agent</b><div class="node">Qwen<small>模型</small></div><div class="node">搜索、财务查询<small>工具</small></div><div class="node">投研助手<small>系统提示词</small></div></div></div><div class="tip">这是一种可选的服务配置。作用域控制插件看见的服务，文件访问权限仍需单独限制。</div></figure>

两个 Agent 可以共享公共服务，同时通过服务隔离配置拥有各自的局部能力。

这样既避免重复创建公共基础设施，又可以满足不同 Agent 的个性化需求。

不过知道这个概念就够了，不需要深入研究它是如何通过 Proxy 和原型链实现的。

需要注意的是，完整的服务隔离是官方 Cordis 的能力，教学版省略了部分隔离机制，不能完全等同。

## 把所有知识串联起来

现在，假设我们启动一次 DeepSeek Harness。整个系统大致会经历以下过程。

<figure class="cd"><figcaption>从读取配置到撤销注册</figcaption><div class="node">01　读取 cordis.yml<small>确定插件与配置</small></div><div class="flow"></div><div class="node">02　创建根 Context<small>建立服务作用域</small></div><div class="flow"></div><div class="node">03　注册插件<small>为实例建立 Fiber</small></div><div class="flow"></div><div class="node">04　检查依赖<small>缺少必需服务的插件先等待</small></div><div class="flow"></div><div class="node on">05　激活 Fiber<small>依赖就绪的插件开始运行</small></div><div class="flow"></div><div class="node">06　提供 Services<small>通过 Context 暴露能力</small></div><div class="flow"></div><div class="node">07　接收用户请求<small>Agent Loop 调用其他服务</small></div><div class="flow"></div><div class="node">08　Event / Waterfall<small>各个插件参与执行和决策</small></div><div class="flow"></div><div class="node">09　卸载或更新插件<small>通过 Effect 回收资源、重新协调依赖</small></div><div class="tip">这是阅读架构的顺序。注册、依赖检查和服务提供在实际启动时会交错发生。</div></figure>

## Cordis 与 Pi Agent 的对比

| 特性 | Pi Agent | Cordis / DeepSeek Harness |
| --- | --- | --- |
| 设计思想 | 扩展一个 Agent | 组装一个 Agent 系统 |
| 核心 | Agent Runtime | Plugin Runtime |
| 添加工具 | 支持 | 支持 |
| 添加事件监听 | 支持 | 支持 |
| 权限拦截 | 支持 | 支持 |
| 动态模型配置 | 支持 | 支持 |
| 通用服务依赖管理 | 主要由应用负责 | 框架负责 |
| 插件独立生命周期 | 相对有限 | 核心机制 |
| 依赖变化自动传播 | 需要额外实现 | 核心机制 |
| 资源所有权管理 | 部分支持 | 统一生命周期机制 |
| 服务作用域管理 | 主要通过实例及会话 | 通用 Context 机制 |
| 架构复杂度 | 较低 | 较高 |

Pi 本身也有丰富的扩展能力和会话生命周期机制。Cordis 则把这些模块管理问题进一步抽象到了通用运行时层面。

## 八个核心概念

| 概念 | 含义 |
| --- | --- |
| Plugin | 独立的功能模块 |
| Service | 模块对外提供的能力 |
| Context | 查找和访问服务的入口 |
| Inject | 声明插件依赖的服务 |
| Fiber | 记录和管理插件实例的运行状态 |
| Effect | 登记资源的释放方式 |
| Event | 通知其他插件 |
| Waterfall | 让插件参与执行决策 |

本文以理解架构为目标，省略了 Epoch、Proxy、Reflect、Registry 内部实现、异步竞态处理等技术细节。所有交互演示都是简化的概念模型，并非实际运行 Cordis 源码。

Pi 的设计重点是让一个 Agent 不断扩展自己的能力，而 Cordis 的设计重点是让一个软件系统能够由相互独立、动态协作的插件组合而成，Agent 只是这个系统所提供的能力之一。

参考资料：[Cordis 官方中文教程](https://deepseek-harness.github.io/deepseek-harness/develop/cordis-tutorial/) · [DeepSeek Harness 架构文档](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.zh.md) · [Pi Extension 文档](https://docs.pi.dev/latest/extensions)
