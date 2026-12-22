---
title: "Cordis 入门：从插件组装到动态生命周期"
date: "2026-12-17"
description: "从一个项目搜索工具出发，用架构图和五个交互演示理解 Cordis 如何组装插件、管理依赖和回收资源，并与 Pi Agent 对照。"
series: agent
topic: deepseek-harness
lesson: 0
shortTitle: "Cordis 入门"
subtitle: "A Practical Introduction to Cordis"
tags: [Cordis, DeepSeek Harness, Pi Agent, DI, 生命周期]
draft: false
---

给 Coding Agent 加一个项目搜索工具，第一版很容易写。启动时扫描代码目录，建立索引，再把搜索函数注册成工具。为了让搜索结果跟上文件变化，还可以加一个文件监听器。

麻烦出现在第二次启动。旧的监听器如果没关，保存一次文件就会触发两次索引更新。如果工具已经挂到了 Agent 上，索引服务却还没准备好，模型也可能调用一个暂时无法工作的工具。

我在读 DeepSeek Harness 时，发现从这个小功能入手，很容易看清 Cordis 在做的事。**它让插件声明自己需要哪些服务，跟踪这些服务的变化，并在插件停止时执行清理。** 下面用一个简化的项目搜索插件，把组装和运行两个阶段连起来看。

## 从六个组件到一张依赖图

一个最小的 Coding Agent 可以从模型、工具和会话开始。主程序把它们交给执行循环，再接上长期记忆和网页入口。每块代码的职责都很清楚。

<figure class="cd"><figcaption>Coding Agent 的六个组成部分</figcaption><div class="grid-c" style="--cols:3"><div class="node">LLM<small>调用模型</small></div><div class="node">Tools<small>执行工具</small></div><div class="node">Session<small>保存会话</small></div><div class="node">Agent Loop<small>推进任务</small></div><div class="node">Memory<small>长期记忆</small></div><div class="node">Web UI<small>用户交互</small></div></div><div class="tip">Session 保存当前对话的过程。Memory 可以在不同会话之间复用信息。</div></figure>

组件少时，直接把对象交给主循环就很方便。下面的伪代码省略了配置和异常处理。

```text
模型 = 创建模型服务()
工具 = 创建工具管理器()
会话 = 创建会话存储()
助手 = 创建主循环(模型, 工具, 会话)
```

加上模型路由、MCP、子 Agent、权限审批、追踪和调度以后，主程序还得决定启动顺序。一个模块停用时，它要找到所有仍在使用这个模块的地方。光看文件之间的 import 关系，很难判断哪些功能应该一起停。

<figure class="cd"><figcaption>一组可能的运行依赖</figcaption><div class="node">Web Server<small>接收请求</small></div><div class="flow">调用</div><div class="grid-c" style="--cols:2"><div class="node">Agent Loop<small>使用模型、工具和会话</small></div><div class="node">子 Agent<small>使用模型和部分工具</small></div></div><div class="flow">共享底层服务</div><div class="grid-c" style="--cols:3"><div class="node">LLM<small>模型路由</small></div><div class="node">Tools<small>工具目录</small></div><div class="node">Session<small>会话存储</small></div></div><div class="flow">记录运行过程</div><div class="node">Logger<small>多个模块共用同一套日志服务</small></div><div class="tip">这里的连线表示使用关系。一次请求的实际执行顺序还取决于模型和工具返回的结果。</div></figure>

Cordis 提供一套通用的插件运行机制。它关心模块依赖、启动、停用和清理。模型怎样生成文本、工具如何读文件，由安装进来的模块决定。即使没有任何 AI 组件，这套机制也能用于普通应用。

## 用插件和服务组装系统

### 用公司里的部门理解分工

<figure class="cd"><figcaption>公司里的协作关系</figcaption><div class="node on">公司管理系统 · Cordis<small>统一管理部门的设立、协作和撤销</small></div><div class="flow">通过办公平台 Context 连接</div><div class="grid-c" style="--cols:2"><div class="node">研发部<small>开发软件</small></div><div class="node">财务部<small>处理报销</small></div><div class="node">人事部<small>办理入职</small></div><div class="node">销售部<small>跟进客户</small></div></div><div class="tip">部门相当于 Plugin，其他部门能直接使用的办事能力相当于 Service。</div></figure>

研发部要报销，先得有财务部提供报销服务。这个要求就是依赖声明（Inject）。财务部尚未开办、正在工作还是准备撤销，记录在它的运行档案（Fiber）里。公司通知对应 Event，部门撤销时按登记清单收回资源，对应 Effect。

### Plugin 是安装单位

一个插件可以小到只增加一个时钟工具，也可以负责整个 Agent Loop。下面四行只表达安装动作。每次调用都把一个模块交给同一个 Context 管理。

```js
ctx.plugin(LLM)
ctx.plugin(Tools)
ctx.plugin(Session)
ctx.plugin(AgentLoop)
```

<figure class="cd" data-cordis="build"><figcaption>动手组装一个 Harness</figcaption><div class="grid-c" style="--cols:3"><button type="button" aria-pressed="true">LLM<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Tools<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Session<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Agent Loop<small>已安装 · 移除</small></button><button type="button" aria-pressed="false">Memory<small>点击安装</small></button><button type="button" aria-pressed="false">Web UI<small>点击安装</small></button></div><div class="flow">注册到</div><div class="node" data-node="runtime">Cordis Runtime<small>已安装 4 个插件</small></div><output aria-live="polite">主循环需要模型、工具和会话。网页和长期记忆是可选能力。</output><div class="actions"><button type="button" data-reset>清空插件</button></div></figure>

先移除 Web UI，再移除 LLM。前者只是少了一个交互入口，后者会使这个示例中的主循环失去必需服务。清空所有插件后，Cordis 运行时本身仍然存在。

### Service 是模块对外提供的能力

先把搜索功能拆开。索引插件负责扫描目录、监听文件变化，提供查询接口。搜索工具插件负责把这个接口包装成模型能调用的 `search_project`，再把匹配结果整理成文件名和行号。

拆开之后，编辑器里的搜索面板也可以复用同一份索引。即使暂时关闭 Agent 的搜索工具，面板仍然可以工作。

| 插件 | 提供的能力 | 使用者 |
| --- | --- | --- |
| 项目索引 | 查询项目中的文件和代码 | 搜索工具、编辑器面板 |
| 工具管理 | 注册、查找和执行工具 | 搜索工具、Agent Loop |
| 项目搜索 | 给模型增加一个可调用的工具 | 通过工具列表发现它的模型 |

第三行有个细节。搜索插件可以只在已有的工具列表里增加一项，无需再创建一个全局服务。同样，记录工具耗时的插件也可以只监听事件。

<figure class="cd"><figcaption>一个插件可以同时提供和使用服务</figcaption><div class="grid-c" style="--cols:2"><div class="panel"><b>模型插件</b><div class="flow">提供</div><div class="node on">llm<small>模型服务</small></div></div><div class="panel"><b>工具插件</b><div class="flow">提供</div><div class="node on">tools<small>工具服务</small></div></div></div><div class="flow">供主循环使用</div><div class="node">Agent Loop<small>向模型发送消息，按需调用工具</small></div><div class="tip">模型适配器可以更换，只要模型服务保持调用约定，主循环就能继续使用它。</div></figure>

### Context 是统一的访问入口

在 Cordis 中，插件通过上下文 `ctx` 访问当前可用的服务。可以把它想成公司内部的办公平台。财务部在平台上提供报销入口，研发部通过这个入口提交单据。

<figure class="cd"><figcaption>从主循环访问服务</figcaption><div class="node">Agent Loop<small>当前插件</small></div><div class="flow">通过 ctx 查找</div><div class="panel"><b>Context</b><div class="grid-c" style="--cols:2"><div class="node">ctx.llm<small>模型调用</small></div><div class="node">ctx.tools<small>工具管理</small></div><div class="node">ctx.sessions<small>会话管理</small></div><div class="node">ctx.logger<small>日志记录</small></div></div></div><div class="tip">服务名用于说明查找方式。这里的 Context 是插件运行环境，和发送给大模型的上下文窗口含义不同。</div></figure>

插件也通过这个入口安装子插件、监听事件和登记清理动作。把它仅仅看成一张存放对象的表，就容易漏掉这些和生命周期相关的工作。

### Inject 把启动条件交给框架

放回搜索工具，整个插件的意思可以用三行伪代码写完。这里的 `projectIndex` 是示例自定义的服务名。

```text
声明依赖  projectIndex、tools
启动时    向 ctx.tools 注册 search_project
查询时    调用 ctx.projectIndex 搜索代码
```

第一行就是依赖声明（Inject）。后面两行通过 Context 找到实际服务。一行决定**什么时候能启动**，另外两行决定**启动后怎样工作**。

假设工具管理服务先启动，索引还在扫描。为了避免模型拿到空结果，我们约定索引插件完成首次扫描后才对外提供服务。这样，即使搜索工具最先注册到 Cordis，它也会等两个必需服务都出现后才启动。

这里有一个设计上的取舍。假如索引插件刚开始扫描就把服务交给 Cordis，框架只能看到服务已经存在，无法推断数据是否完整。插件作者仍然需要定义好服务何时可用。

<figure class="cd" data-cordis="start"><figcaption>按任意顺序提供三个服务</figcaption><div class="grid-c" style="--cols:3"><button type="button" aria-pressed="false">LLM<small>点击安装</small></button><button type="button" aria-pressed="false">Tools<small>点击安装</small></button><button type="button" aria-pressed="false">Session<small>点击安装</small></button></div><div class="flow">全部就绪后启动</div><div class="node" data-node="agent">Agent Loop<small>PENDING · 等待依赖</small></div><output aria-live="polite">三个必需依赖缺一不可。</output><div class="actions"><button type="button" data-reset>重新演示</button></div></figure>

这里把注册和启动分成了两件事。先注册 Agent Loop 只是告诉 Cordis 这个插件存在。等最后一个必需服务出现，框架才运行它的初始化逻辑。不同插件可以按各自的条件启动。

### 从搜索工具看整个 Harness

把视角从一个工具放大到整个系统，同样的组合方式也适用于 Agent 本身。[DeepSeek Harness 的架构说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.zh.md)把 Agent 的公共接口和默认执行循环分开。默认的 Agent Loop 注册一个创建 Agent 的工厂，其他模块通过统一入口创建或恢复 Agent。

这和搜索面板复用索引服务的道理相同。调用方依赖一组约定，具体实现可以独立演进。要换掉默认执行循环，新实现仍然要遵守会话、取消和消息处理等约定。

## Fiber 与动态依赖

### 跟着一次索引重建看 Fiber

假设我们切换了工作目录，需要撤下旧的索引服务，等新目录扫描完成后再提供一份新索引。此时搜索工具已经运行了一段时间，工具列表中也有它的名字。

Cordis 为每个插件实例维护一个叫作 **Fiber** 的管理对象。可以把它理解成一份运行档案，记录这个插件在等哪些服务、现在处于什么状态、停止时有哪些清理工作。

<figure class="cd"><figcaption>一次插件激活与停用</figcaption><div class="node">PENDING<small>已注册，等待必需服务</small></div><div class="flow">依赖就绪</div><div class="node">LOADING<small>执行初始化</small></div><div class="flow">加载成功</div><div class="node on">ACTIVE<small>正常提供能力</small></div><div class="flow">必需服务撤下</div><div class="node">UNLOADING<small>撤销注册并释放资源</small></div><div class="flow">清理完成</div><div class="grid-c" style="--cols:2"><div class="node">PENDING<small>保留注册，等待恢复</small></div><div class="node">DISPOSED<small>永久移除该实例</small></div></div><div class="tip">图中展示常见路径。初始化或配置出错还可能进入 FAILED，排查时应查看错误原因。</div></figure>

Fiber 记录的是一个插件实例的状态。即使同一种插件安装到两个不同的项目里，每个实例也有自己的配置、依赖和资源清单。它和负责执行代码的系统线程是两个概念。

下面跟踪的是同一个搜索工具插件。假设工具管理服务始终可用，项目索引是搜索工具的必需依赖。

| 发生的事 | 搜索工具的状态 | 模型下次获取工具列表时 |
| --- | --- | --- |
| 索引还在扫描 | 等待依赖（PENDING） | 看不到搜索工具 |
| 索引服务就绪 | 正在启动（LOADING） | 插件开始注册工具 |
| 注册完成 | 正常运行（ACTIVE） | 可以使用搜索工具 |
| 旧索引服务撤下 | 正在停止（UNLOADING） | 插件撤销工具注册 |
| 清理完成，新索引尚未就绪 | 再次等待（PENDING） | 其他工具仍可用 |
| 新索引服务就绪 | 重新启动并进入 ACTIVE | 可以搜索新目录 |

这里最值得注意的是第五行。**插件还注册在 Cordis 里，只是暂时停止了工作。** 因此新索引出现时，Cordis 能重新激活它。如果彻底移除搜索插件，它就不会再随索引恢复。

依赖声明也决定了变化会影响多大范围。这个例子中，Agent Loop 依赖工具管理服务，只有搜索工具直接依赖项目索引。所以重建索引期间，Agent 仍可以读取文件、调用其他工具。若把索引写成整个 Agent 的必需依赖，局部维护就可能让整个 Agent 一起停下来。

### 依赖变化沿着哪些路径传播

换成一个网页助手。假设会话一直可用，网页入口依赖主循环，工具检查器只负责列出工具。两条路径共用 Tools，只有其中一条需要 LLM。

<figure class="cd" data-cordis="graph"><figcaption>移除服务，观察两条依赖路径</figcaption><div class="grid-c" style="--cols:2"><button type="button" aria-pressed="true">LLM<small>已安装 · 移除</small></button><button type="button" aria-pressed="true">Tools<small>已安装 · 移除</small></button></div><div class="flow">按下方声明管理启停</div><div class="lane"><div class="panel"><b>依赖 LLM 和 Tools</b><div class="node" data-node="agent">Agent Loop<small>运行中</small></div><div class="flow">提供给</div><div class="node" data-node="web">Web Server<small>运行中</small></div></div><div class="panel"><b>只依赖 Tools</b><div class="node" data-node="inspect">Tool Inspector<small>运行中</small></div></div></div><output aria-live="polite">移除 LLM，工具检查器仍可工作。</output><div class="actions"><button type="button" data-reset>恢复所有服务</button></div></figure>

这里的关键是**每个插件只声明自己直接需要的服务**。网页入口没有声明 LLM，仍会间接受到影响。工具检查器和它运行在同一进程里，却可以一直保持可用。服务恢复后，仍然注册着的插件会在条件满足时重新启动。

还要区分服务撤下和请求失败。远程模型返回一次超时，通常只意味着这次调用失败。只要本地模型服务仍在，依赖它的插件就不会因此全部停用。重试、模型切换和运行中任务的取消，需要由相应模块处理。演示只显示状态稳定后的结果。

## Effect 与资源回收

回到开头那个重复更新的问题。监听器通常在启动时创建，清理逻辑却容易被分散到关闭应用、切换目录、重新加载插件等多个位置。漏掉一个入口，旧监听器就可能继续工作。

Cordis 的做法是让插件在创建资源时，顺手登记释放它的方法。下面用伪代码表示一次 Effect。

```text
启动索引插件时
  开始监听当前目录，拿到一个监听器
  登记清理动作 → 停止这个监听器
```

插件停止时，Cordis 调用已登记的清理动作。外部文件监听器如何关闭，仍然由创建它的插件负责说明。

这个例子里，资源分属两个插件。索引插件拥有文件监听器，搜索工具插件拥有工具注册项。单独关掉搜索工具时，只需撤销注册，编辑器面板还可以继续接收索引更新。切换目录并停掉旧索引插件时，才需要关掉旧监听器。

同样的原则放在 MCP 插件上更容易看出效果。它可能同时持有连接、工具注册项、进程和心跳定时器。只从界面上删除插件名称，并不能让这些资源自行消失。

<figure class="cd" data-cordis="cleanup"><figcaption>卸载 MCP 插件，观察资源清单</figcaption><div class="row-c" data-live="已连接" data-done="已断开"><span>MCP 连接</span><span>已连接</span></div><div class="row-c" data-live="已注册" data-done="已注销"><span>10 个工具</span><span>已注册</span></div><div class="row-c" data-live="监听中" data-done="已移除"><span>事件监听器</span><span>监听中</span></div><div class="row-c" data-live="计时中" data-done="已停止"><span>心跳定时器</span><span>计时中</span></div><div class="row-c" data-live="运行中" data-done="已退出"><span>插件启动的子进程</span><span>运行中</span></div><output aria-live="polite">假设每类资源都已登记清理动作。</output><div class="actions"><button type="button" data-next class="primary">卸载 MCP 插件</button></div></figure>

通过框架管理的监听器和支持自动撤销的工具注册项可以随插件一起清理。对于自己建立的连接、文件监听器和子进程，仍需明确提供关闭方法。把创建与释放放在相邻的位置，代码审查时就能直接核对两者是否成对。

## 插件之间的通知与拦截

### Event 让多个模块接收同一条消息

一次搜索还可能涉及计时、界面更新和访问范围检查。它们都发生在工具调用附近，参与方式却不同。

搜索完成后，日志和界面可以各自监听完成事件。日志插件记录耗时，界面显示匹配数量。搜索工具只需要发出通知，不必逐个调用这些模块。

<figure class="cd"><figcaption>工具完成事件的四个订阅者</figcaption><div class="node on">工具执行完成<small>发布一次通知</small></div><div class="flow">分别通知</div><div class="grid-c" style="--cols:2"><div class="node">日志插件<small>记录这次调用</small></div><div class="node">统计插件<small>汇总执行耗时</small></div><div class="node">用户界面<small>更新显示状态</small></div><div class="node">审计插件<small>保存操作记录</small></div></div><div class="tip">加入新订阅者时，发布事件的模块可以保持原样。</div></figure>

下面用自定义事件名表示双方的约定。发布方和接收方只要对事件名、数据格式和触发时机达成一致，就可以分别开发。

```js
// 工具执行完成后发布通知
ctx.emit("tool-finished", result)

// 日志插件在启动时订阅通知
ctx.on("tool-finished", recordLog)
```

### Waterfall 让插件参与正在进行的调用

访问范围检查必须更早发生。假设模型请求搜索项目目录之外的文件，等搜索结束再发通知已经太迟。这里可以用 **Waterfall**，让多个插件依次参与同一次调用。

1. 计时插件记下开始时间，把请求交给下一层。
2. 范围检查插件核对目标目录。超出允许范围就直接返回拒绝结果。
3. 检查通过后，搜索工具才查询索引。
4. 结果沿原路返回，计时插件记录耗时和执行结果。

在源码里，第二步是否继续，取决于插件有没有调用 `next()`。可以把它读成“交给下一层”。DeepSeek Harness 的模型流式请求和工具执行流程中都有这样的扩展点。

<figure class="cd" data-cordis="guard"><figcaption>跟踪一次搜索请求的往返过程</figcaption><div class="node">search_project<small>申请搜索一个需要审批的目录</small></div><div class="grid-c" style="--cols:2"><button type="button" aria-pressed="false">允许执行</button><button type="button" aria-pressed="true">拒绝执行</button></div><div class="flow">请求进入</div><div class="node" data-node="log">日志插件<small>等待请求</small></div><div class="flow">委托</div><div class="node" data-node="check">权限插件<small>等待检查</small></div><div class="flow">仅通过后继续</div><div class="node" data-node="run">搜索工具<small>等待放行</small></div><output aria-live="polite">模拟一次需要审批的调用。</output><div class="actions"><button type="button" data-next class="primary">发起请求</button><button type="button" data-reset>重置</button></div></figure>

把同一条请求分别走一遍允许和拒绝两条路径。两次都会留下日志，只有一次会执行搜索。这个差别也解释了为什么日志放在外层，权限检查放在真正的工具执行之前。

除了决定是否继续，中间件还能在进入下一层前修改请求，例如规范化文件路径，也能在结果返回后截断过长的内容。若某一步必须完成才能继续，执行方就需要等待它。单纯广播一条通知无法保证这一点。

## Context 的作用域与服务隔离

Context 还决定了一个插件能看到哪些服务。例如，两个项目可以共用日志服务，同时通过作用域配置分别使用自己的索引。插件在两边都访问 `ctx.projectIndex`，查到的却是各自目录里的代码。这种隔离需要明确配置，创建子上下文本身并不会自动隔离所有服务。

<figure class="cd"><figcaption>两个 Agent 共享基础设施，各自使用局部能力</figcaption><div class="panel"><b>根 Context · 共享服务</b><div class="grid-c" style="--cols:3"><div class="node">数据库<small></small></div><div class="node">日志服务<small></small></div><div class="node">配置服务<small></small></div></div></div><div class="flow">继承公共能力，按需配置局部服务</div><div class="grid-c" style="--cols:2"><div class="panel"><b>Coding Agent</b><div class="node">DeepSeek<small>模型</small></div><div class="node">读写文件、终端<small>工具</small></div><div class="node">编程助手<small>系统提示词</small></div></div><div class="panel"><b>Research Agent</b><div class="node">Qwen<small>模型</small></div><div class="node">搜索、财务查询<small>工具</small></div><div class="node">投研助手<small>系统提示词</small></div></div></div><div class="tip">这是一种可选的服务配置。作用域控制插件看见的服务，文件访问权限仍需单独限制。</div></figure>

以日志为例，两个 Agent 可以把记录写到同一个地方。至于工具，给编程助手开放文件写入能力时，可以让投研助手仍然只看到检索工具。相同的插件代码放在不同上下文里，可以得到不同的服务组合。

## 串起一次完整的运行过程

沿着一个项目搜索请求回看系统，能看到几个平时容易混在一起的阶段。

<figure class="cd"><figcaption>从读取配置到撤销注册</figcaption><div class="node">01　读取 cordis.yml<small>确定插件与配置</small></div><div class="flow"></div><div class="node">02　创建根 Context<small>建立服务作用域</small></div><div class="flow"></div><div class="node">03　注册插件<small>为实例建立 Fiber</small></div><div class="flow"></div><div class="node">04　检查依赖<small>缺少必需服务的插件先等待</small></div><div class="flow"></div><div class="node on">05　初始化插件并提供服务<small>新服务出现后，再检查其他插件的依赖</small></div><div class="flow"></div><div class="node">06　接收请求<small>主循环向模型提供当前可用工具</small></div><div class="flow"></div><div class="node">07　执行工具<small>Waterfall 处理审批，Event 通知订阅者</small></div><div class="flow"></div><div class="node">08　切换项目或卸载<small>按登记的清理动作释放资源，重新检查依赖</small></div><div class="tip">这是阅读架构的顺序。注册、依赖检查和服务提供在实际启动时会交错发生。</div></figure>

用户发出“查找项目中读取配置的代码”时，模型能看到哪些工具，取决于当时已经注册的能力。模型选择搜索工具后，权限插件决定是否放行。搜索结束，工具把结果交还给主循环，界面和日志分别处理通知。等用户切换目录，才轮到生命周期机制回收旧资源。

## 用 Pi Agent 实现同一个搜索工具

<figure class="cd"><figcaption>两种架构的扩展位置</figcaption><div class="grid-c" style="--cols:2"><div class="panel"><b>Pi Agent</b><div class="node">Extensions<small>工具、拦截、界面</small></div><div class="flow">通过扩展 API 介入</div><div class="node">AgentSession<small>会话与扩展协调</small></div><div class="flow">使用</div><div class="node on">Agent Core<small>执行循环与状态</small></div></div><div class="panel"><b>DeepSeek Harness</b><div class="node">Agent Loop<small>默认驱动器插件</small></div><div class="flow">使用服务</div><div class="node">模型、工具、会话<small>由插件提供</small></div><div class="flow">统一管理</div><div class="node on">Cordis<small>依赖与生命周期</small></div></div></div><div class="tip">示意图强调扩展入口。右侧的主循环和服务插件都由 Cordis 管理。</div></figure>

在 [Pi 的扩展机制](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)里，可以用 `pi.registerTool()` 注册搜索工具。如果索引只在当前会话使用，就可以在会话启动时创建监听器，在会话关闭时释放。对于一个自用的 Coding Agent，这样的实现很直接。

当搜索面板、Agent 和后台任务开始共用索引，三者又可能分别启停时，两种设计的差异就清楚了。

| 场景 | Pi 扩展的常见做法 | Cordis 的做法 |
| --- | --- | --- |
| 新增搜索工具 | 在扩展中注册工具 | 插件取得需要的服务后注册工具 |
| 等待首次扫描 | 扩展管理就绪状态，决定何时开放查询 | 索引就绪后提供服务，依赖它的插件随之启动 |
| 切换项目目录 | 扩展或应用协调旧索引清理和新索引初始化 | 撤下旧服务，框架协调依赖方停用与恢复 |
| 关闭监听器 | 在对应的会话或扩展清理逻辑中关闭 | 将清理动作绑定到拥有监听器的插件 |

Pi 也有事件、工具拦截和扩展重载机制。两者最明显的差别在于，Pi 的扩展通常围绕已有 Agent 的执行过程组织代码，Cordis 还把插件之间的服务依赖和启停关系交给运行时管理。

### 两种架构的取舍

| 维度 | Pi Agent | DeepSeek Harness 与 Cordis |
| --- | --- | --- |
| 主要扩展入口 | Agent 会话及 Extension API | Plugin、Service 和 Context |
| 工具、提示词与权限 | 通过扩展和事件调整 | 通过服务、事件和中间件调整 |
| 模型配置 | 选择模型或注册提供者 | 组合模型服务与适配器 |
| 生命周期 | 常围绕会话启动、关闭和扩展重载 | 每个插件实例由 Fiber 管理 |
| 依赖变更 | 通用的跨模块协调由应用安排 | 沿声明的服务依赖协调启停 |
| 资源管理 | 扩展管理自己启动的外部资源 | 外部资源的清理动作可以绑定到插件 |
| 服务共享与隔离 | 按实例、会话和应用配置组织 | 按 Context 与服务作用域组织 |
| 阅读成本 | 容易沿一次请求跟踪扩展行为 | 还需要结合插件配置和依赖关系理解运行状态 |

如果只是加一个独立工具，Pi 的扩展接口已经够用。引入 Cordis 之后，排查一个工具为什么没有出现，还得看它的 Fiber 状态、必需服务和所在作用域。只有当多个模块需要独立启停、共享资源或者切换实现时，这份额外的复杂度才更容易体现价值。

## 把生命周期放回具体功能里

这套设计可以沿着两条线记住。组装时，**Plugin** 提供 **Service**，通过 **Context** 使用其他服务，并用 **Inject** 声明启动条件。运行时，**Fiber** 记录插件状态，**Effect** 管理资源清理，**Event** 传递通知，**Waterfall** 让多个插件共同处理一次调用。

读完这部分，我会先想清楚一个功能应该跟谁一起启动、跟谁一起停止。只服务于一次会话的监听器，跟着会话走就很自然。多个模块共用的索引，适合拥有独立的生命周期。

对这个搜索工具来说，最直观的检验就是切换一次项目目录。扫描期间，其他工具照常工作。扫描完成后，搜索结果来自新目录。再保存一次文件，索引也只更新一次。

