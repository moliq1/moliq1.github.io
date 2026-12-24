---
title: "Electron Host 与 DeepSeek Harness 通信机制"
date: "2026-12-24"
description: "沿着一次真实的聊天请求，理解 Electron IPC、Typert RPC、WebSocket Mux、流式事件、Host Bridge、工具审批与断线恢复的完整工作流程。"
series: agent
topic: lobsterai-practice
supplement: true
subtitle: "Electron Host and DeepSeek Harness Communication"
tags: [LobsterAI, DeepSeek Harness, Cordis, Agent, RPC, Streaming]
draft: false
---

第一课，我们研究了 LobsterAI 怎样将 DeepSeek Harness（DSH）打包进桌面应用，并利用 Cordis Bundle 实现对 Harness 的复用、裁剪、替换和扩展。

这篇补充阅读不占用正式课次，我们开始研究 **Agent 真正运行起来之后的完整工作流程**。

假设用户在 LobsterAI 中输入：

> 读取当前目录下的 README.md，分析项目结构，然后帮我生成一份项目说明文档。

我们需要搞清楚：

1. 用户的消息如何从 Electron 界面进入 DSH？
2. DSH 如何创建 Session 并启动 Agent Loop？
3. 模型的流式输出如何实时显示在界面上？
4. 当 Agent 需要调用 LobsterAI 自己的工具时，两个进程如何通信？
5. 工具执行需要用户审批时，Agent 如何暂停并等待用户决定？
6. WebSocket 断开后，如何恢复任务，而不是直接重新执行？

这些问题涉及之前学习过的 **RPC、Streaming、AsyncIterator、Event Bus、Middleware、Session 和 Cordis Service**，但这一次，我们把它们放在一个真实的 Agent 产品中理解。

---

## 一、首先理解 LobsterAI 的三个运行空间

第一课我们说过，LobsterAI 并不是将 Agent Loop 直接写在 Electron 主进程里面。

更准确地说，它有三个主要的运行空间。

<figure class="hx"><figcaption>LobsterAI 的三个运行空间</figcaption><div class="hx-map"><div><span>Electron Renderer<small>渲染进程：聊天输入框 · 消息展示 · 审批弹窗</small></span></div><div><span>Electron IPC / Preload<small>双向通信</small></span></div><div><span class="hx-custom">Electron Main<small>主进程：DshHostManager · DshRuntimeAdapter · DshTypertClient · Host Bridge Server · CoworkStore / SQLite · Native Tools</small></span></div><div><span>Typert RPC<small>HTTP + WebSocket ↕</small></span><span class="hx-custom">Host Bridge<small>本地 HTTP 回调 ↕</small></span></div><div><span>DSH Host Process<small>独立子进程：Agent Loop · Session · LLM · Tool Runtime · Cordis · LobsterAI Bundle</small></span></div><div><span>LLM API / 模型服务<small>DeepSeek、第三方 Provider 等</small></span></div></div></figure>

这里有三个容易混淆的通信边界：

| 通信边界 | 使用的技术 | 主要用途 |
| --- | --- | --- |
| Electron Renderer ↔ Main | Electron IPC | 用户操作、UI 更新 |
| Electron Main ↔ DSH | Typert HTTP RPC、WebSocket | 管理 Session、发送 Prompt、订阅事件 |
| DSH ↔ Electron Main | Host Bridge HTTP | 调用宿主原生工具、获取审批策略等 |

**Typert Client 和 Host Bridge 的作用不同。**

前者主要让 LobsterAI 管理 DSH；后者则让 DSH 能够反过来调用 LobsterAI 的能力。

这种双向通信，使得 DSH 不仅能够成为独立运行的 Agent Harness，也能够成为桌面应用的 Agent 执行引擎。

本课主要阅读以下真实源码：

| 文件 | 重点 |
| --- | --- |
| [preload.ts](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/preload.ts) | Renderer 与 Main 之间的接口 |
| [dshHostManager.ts](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts) | DSH 进程管理 |
| [dshTypertClient.ts](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts) | RPC、WebSocket、异步事件流 |
| [dshRuntimeAdapter.ts](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts) | 将 DSH 适配为 Cowork 的 Agent 引擎 |
| [ops-rpc.mjs](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs) | LobsterAI 专用管理 RPC |
| [host-tools.mjs](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs) | 原生工具桥接 |
| [approval-guard.mjs](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs) | 工具权限审批 |

这几个文件基本构成了 LobsterAI 与 DSH 之间最重要的通信体系。

## 二、DshHostManager：双方如何建立连接？

第一课中，我们已经知道 `DshHostManager` 会启动一个独立的 DSH 子进程。

但是启动进程并不意味着双方能够通信。

LobsterAI 还需要建立两条通信通道。

### 2.1 两个本地 HTTP Server

这是一个很有意思的设计：Electron Main 和 DSH 都拥有自己的本地服务端。

<figure class="hx"><figcaption>两个进程互为客户端和服务端</figcaption><div class="hx-scope"><div class="hx-members"><div class="hx-group"><b>Electron Main</b><span>Typert Client<small>访问 DSH</small></span><span>Bridge Server<small>接收 DSH 回调</small></span></div><div class="hx-group"><b>DSH Process</b><span>Typert Gateway<small>接收 Agent RPC</small></span><span>Bridge Client<small>调用宿主能力</small></span></div></div><div class="hx-direction"><b>Main → DSH</b><span>发送 Prompt / 管理 Session</span></div><div class="hx-direction"><b>DSH → Main</b><span>原生工具 / 策略评估</span></div><small class="hx-help">端口由系统动态分配。</small></div></figure>

在 `DshHostManager` 中，可以看到创建 Bridge Server 的真实代码：

```typescript
private async ensureBridgeServer(): Promise<void> {
  if (this.bridgeServer && this.bridgeUrl) return;

  const server = http.createServer((req, res) => {
    void this.handleBridgeRequest(req, res);
  });

  // 省略错误处理等逻辑

  server.listen(0, '127.0.0.1', () => {
    // 获取系统分配的端口
  });
}
```

源码：[dshHostManager.ts，L1807–1826](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1807-L1826)

其中：

- `127.0.0.1` 表示绑定本地回环地址。
- 端口 `0` 表示让操作系统分配一个可用端口。
- `handleBridgeRequest()` 负责处理 DSH 发回来的请求。

随后，LobsterAI 在启动 DSH 子进程时，将 Bridge URL 和认证密钥等信息传入子进程环境。

因此 DSH 启动后，就知道应该向哪里发送 Host Bridge 请求。

### 2.2 Typert Client 如何连接 DSH？

DSH 启动后会产生一个包含认证 Token 的本地启动 URL，形式类似：

```text
http://127.0.0.1:53127/?token=<启动令牌>
```

这里的端口仅用于示例。

LobsterAI 获取这个 URL，然后交给 `DshTypertClient`。

真实源码：

```typescript
async connect(authenticatedLaunchUrl: string) {
  this.disposed = false;

  const parsed = new URL(authenticatedLaunchUrl);
  const token = parsed.searchParams.get('token');

  if (!token) {
    throw new Error('DSH launch URL is missing a token');
  }

  this.origin = parsed.origin;

  this.connectUrl =
    `${this.origin}/connect?token=${encodeURIComponent(token)}&interactions=answer`;

  await this.openMuxAndEvents();

  return {
    origin: this.origin,
    hostHome: this.hostHome
  };
}
```

源码：[dshTypertClient.ts，L780–821](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L780-L821)

连接过程可以理解为：

<figure class="hx"><figcaption>Typert Client 连接与认证</figcaption><div class="hx-map"><div><span>DSH 子进程启动成功<small>产生带 Token 的启动 URL</small></span></div><div><span>GET /connect<small>使用启动 Token 进行认证</small></span></div><div><span>获取 API 会话 Cookie</span></div><div><span>建立 /api/remote.mux WebSocket</span></div><div><span>打开 $events 事件流<small>收到 ready 帧，完成客户端连接</small></span></div></div></figure>

之后还需要经过 Host 健康检查和配置同步，才能进入第一课提到的 Ready 状态。

注意：两个服务都运行在本机，并不意味着可以省略认证。LobsterAI 对 DSH API 使用会话认证，对自己的 Bridge Server 则采用 Bearer Token 认证。两套认证机制分别保护各自的通信入口。

---

## 三、Typert RPC：为什么不直接调用 Python 或 JavaScript 函数？

你可以把 Typert 理解为 DSH 提供的一套远程调用和流式通信机制。

假如 UI 和 Agent 在同一个 Node.js 进程中，我们可能直接写：

```javascript
const session = agent.createSession();

await agent.sendMessage(session, '你好');
```

但 LobsterAI 和 DSH 是不同的进程。

因此需要将这种函数调用转换成网络请求。

### 3.1 最重要的 RPC 函数：call()

真实源码中的 `call()`：

```typescript
async call<TResult = unknown>(
  endpoint: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
  beforeSend?: () => void,
): Promise<TResult> {
  const rpcId = randomUUID();

  const res = await this.postWithPeer(
    `/api/${endpoint}`,
    JSON.stringify({
      type: 'client-request',
      rpcId,
      method: endpoint,
      payload: { args },
    }),
    signal,
    beforeSend
  );

  // 后续解析 HTTP 状态码及 RPC 响应

  return result.value as TResult;
}
```

这里省略了真实源码中的异常处理及响应解析。

源码：[dshTypertClient.ts，L914–960](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L914-L960)

核心思路非常简单：

```javascript
client.call('session/create', args)
```

转换为：

```http
POST /api/session/create
```

请求体的结构类似：

```json
{
  "type": "client-request",
  "rpcId": "rpc-001",
  "method": "session/create",
  "payload": {
    "args": {
      "request": {
        "cwd": "/workspace/my-project"
      }
    }
  }
}
```

上面的 ID 和路径是教学示例，消息结构来自源码。

DSH 返回响应后，Client 再从响应信封中提取 `result.value`。

这样调用方不需要亲自处理 HTTP、Cookie、JSON 编解码以及协议错误。

### 3.2 封装 Session 操作

下面三个函数就是直接建立在 `call()` 之上的真实接口。

```typescript
createSession(params: DshSessionCreateParams) {
  return this.call('session/create', { request: params });
}

promptSession(params: DshSessionPromptParams, beforeSend?: () => void) {
  return this.call('session/prompt', { request: params }, undefined, beforeSend);
}

cancelSession(sessionId: string) {
  return this.call('session/cancel', {
    request: { sessionId }
  });
}
```

源码：[dshTypertClient.ts，L1078–1090](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L1078-L1090)

其他类似接口还有：

| RPC | 功能 |
| --- | --- |
| `session/create` | 创建 Session |
| `session/prompt` | 提交用户消息 |
| `session/cancel` | 取消 Session 中的执行 |
| `session/follow` | 订阅 Session 的事件流 |
| `session/events` | 查询 Session 历史事件 |
| `session/control` | 观察 Session 控制状态 |
| 模型及插件相关 RPC | 切换模型、管理插件等 |

这里你可以联想 Python 中经常使用的 RPC Client、HTTP SDK 或微服务客户端。

`DshTypertClient` 本质上就是 LobsterAI 为 DSH 编写的专用客户端 SDK。

不过有一个重要区别：Agent 不同于普通的 API 服务，它不仅需要请求和响应，还需要长时间持续接收执行事件，以及处理反向的交互请求。

---

## 四、从点击发送到 Agent Loop：完整请求链路

### 4.1 Renderer 不能直接调用 DSH

Electron 通常通过 Preload 为 Renderer 暴露受控 API。

LobsterAI 在 `preload.ts` 中通过：

```typescript
contextBridge.exposeInMainWorld('electron', {
  // ...
});
```

将应用接口暴露给前端。

以启动会话为例，简化后的暴露逻辑为：

```javascript
cowork: {
  startSession: (options) =>
    ipcRenderer.invoke(
      CoworkIpcChannel.SessionStart,
      options
    ),

  continueSession: (options) =>
    ipcRenderer.invoke(
      CoworkIpcChannel.SessionContinue,
      options
    )
}
```

来源：[preload.ts，L952–1018](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/preload.ts#L952-L1018)

这样，Renderer 只需要调用类似下面的接口：

```javascript
await window.electron.cowork.startSession({
  prompt: '分析 README.md',
  cwd: '/workspace/my-project',
  agentId: 'main'
});
```

Renderer 不必知道 DSH 运行在哪个端口，也不必接触 DSH 的认证信息。

在 Main 进程中，真实的 IPC 注册逻辑为：

```typescript
ipcMain.handle(
  CoworkIpcChannel.SessionStart,
  (event, options) => submitStart(options, event.sender.id)
);

ipcMain.handle(
  CoworkIpcChannel.SessionContinue,
  (event, options) =>
    submitContinue(
      { ...options, editRequest: undefined },
      event.sender.id
    )
);
```

源码：[main.ts，L12220–12232](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/main.ts#L12220-L12232)

当前实现还经过命令提交层、会话业务逻辑和 Runtime Router，最后进入我们今天需要重点研究的 `DshRuntimeAdapter`。

### 4.2 为什么需要 DshRuntimeAdapter？

这是本篇补充阅读最值得学习的设计之一。

LobsterAI 在产品层有自己的一套会话和消息结构，而 DSH 也有自己的一套结构。

两者并不完全相同。

<figure class="hx"><figcaption>Runtime Adapter：适配整个 Agent Harness</figcaption><div class="hx-map"><div><span>Cowork 产品层<small>startSession() · continueSession() · CoworkMessage · CoworkSession</small></span><span>DSH Harness<small>session/create · session/prompt · session/follow · DSH Event / Session</small></span></div><div><span class="hx-custom">DshRuntimeAdapter<small>接口适配 · Session 映射 · 事件转换 · 生命周期管理</small></span></div></div></figure>

这个类的真实声明是：

```typescript
export class DshRuntimeAdapter
  extends EventEmitter
  implements CoworkRuntime {
  // ...
}
```

简单来说：

- `implements CoworkRuntime`：让 DSH 符合 LobsterAI 业务层要求的 Agent 接口。
- `extends EventEmitter`：让 DSH 适配器可以向 LobsterAI 发送业务事件。

如果你之前用 Python 开发过模型 Adapter，那么这两者的思想很类似：

```python
class DeepSeekAdapter(LLMInterface):
    def generate(self, messages):
        ...
```

只是这里适配的对象不再是一个 LLM，而是**一整个 Agent Harness**。

### 4.3 Cowork Session 与 DSH Session 的映射

用户在 LobsterAI 中创建一个会话，产品层有自己的 Session ID。

但 DSH 执行 Agent 时，也需要自己的 Session ID。

因此，一个会话可能具有下面这样的对应关系：

| 字段 | 教学示例 |
| --- | --- |
| Cowork Session ID | `cowork-001` |
| DSH Session ID | `native-abc` |
| Cowork 中保存的 DSH 标识 | `dsh:native-abc` |

真实代码创建 DSH Session 时调用：

```typescript
const nativeId = staged.read() ?? (
  await client.createSession({
    cwd: params.workspaceRoot || session.cwd,
    // 可选 agentPreset 等配置
  })
).sessionId;
```

接着，将映射关系保存起来：

```typescript
this.store.runSessionTransaction(() => {
  this.store.updateSession(sessionId, {
    claudeSessionId: formatStoredDshSessionId(nativeId)
  });

  staged.clear(nativeId);
});
```

源码：[dshRuntimeAdapter.ts，L4240–4256](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4240-L4256)

你可能会注意到这里居然还有一个字段叫 `claudeSessionId`。

这是当前源码中的兼容性遗留命名。它并不代表 LobsterAI 此时在使用 Claude Agent SDK；它实际可以存放带 `dsh:` 前缀的 DSH Session 标识。

这里保留两个 Session ID 的价值在于：**上层产品的会话标识不必与底层 Harness 的会话标识完全绑定。** 底层 Engine 变更、会话迁移或者创建新的 DSH Session 时，上层历史数据仍然可以由产品自己管理。

### 4.4 启动 Agent 之前绑定产品上下文

有了 DSH Session，还不能立即发送 Prompt。

DSH 原生 Session 不一定知道：

- 当前使用 LobsterAI 的哪个 Agent。
- Agent 应加载哪些 Skills。
- 当前工作目录是什么。
- 当前会话使用什么权限。
- 应使用哪些自定义 System Prompt。
- 当前模型的上下文窗口配置。

因此 LobsterAI 在提交请求前构造 `contextPayload`。

下面是真实字段的节选：

```typescript
const contextPayload: DshHostSessionContext = {
  sessionId: dshSessionId,
  agentId,
  coworkSessionId: sessionId,
  traceId: llmTrace.traceId,
  requestId,
  workspaceDir: params.workspaceRoot || session.cwd,
  allowedSkillIds,
  customSystemPrompt: boundCustomSystemPrompt,
  permissionPreset: effectivePermissionPreset,
  contextWindowSelection,
  contextWindowOverride,
};

await this.bindTurnContext(
  sessionId,
  contextPayload,
  params.checkAccount
);
```

源码：[dshRuntimeAdapter.ts，L4397–4424](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4397-L4424)

这里的绑定功能最终通过 LobsterAI 自己的 `ops-rpc.mjs` 实现，后面会详解。

可以把它理解成：

> DSH 负责 Agent 如何运行，LobsterAI 负责告诉它当前应该以什么身份、权限、业务上下文运行。

### 4.5 先订阅事件，再发送 Prompt

这是一个很重要的异步程序设计细节。

真实代码首先创建 Session Follow Stream：

```typescript
const followStream = client.followSession(
  {
    address: {
      kind: 'session',
      sessionId: dshSessionId
    },
    assistantStream: true,
    activate: true
  },
  abortController.signal
);

const streamTask = this.consumeFollowStream(
  turn,
  followStream
);
```

然后才进入 Prompt 提交流程：

```typescript
turn.admission = admitDshPrompt(client, {
  sessionId: dshSessionId,
  requestId,
  content: parts,
  mode: 'queue',
  // 其他参数省略
}, /* 恢复与权限检查相关参数 */);
```

源码：[dshRuntimeAdapter.ts，L4611–4684](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4611-L4684)

为什么要这么做？

假如先发送 Prompt，等返回后再开启订阅，Agent 可能已经产生了一些 Token、工具调用或者状态变化。

因此 LobsterAI 采用先启动事件消费、再发送 Prompt 的方式，尽量避免遗漏早期事件。这里还要注意，异步生成器的函数体通常要在开始迭代时才实际执行，所以仅仅创建 `followStream` 对象是不够的，启动 `consumeFollowStream()` 也很关键。

<figure class="hx"><figcaption>典型新会话的简化时序</figcaption><div class="hx-sequence"><div class="hx-seq-head"><b>Renderer</b><b>Main / Adapter</b><b>DSH</b></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-left">IPC: startSession →</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-right">session/create →</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-right">bindSessionContext →</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-right hx-seq-focus">session/follow →</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-right">session/prompt →</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-right">← 事件 / 流式输出</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-left">← IPC: messageUpdate</span></div><small class="hx-help">已存在的 DSH Session 通常不需要再次创建。高亮行表示先启动的事件订阅。</small></div></figure>

还要特别注意 `session/prompt` 的返回值：

```typescript
Promise<{ accepted: boolean }>
```

它表示的是 Prompt 是否被接收，而不是 Agent 的回答内容，更不表示整个任务已经完成。

Agent 的实际运行结果由另一个事件流持续返回。

---

## 五、WebSocket Mux：一条连接如何承载多个 Agent 事件流？

如果每次运行 Agent 都需要新建一条 WebSocket 连接，那么多个会话同时运行时，连接管理会越来越复杂。

DSH 提供了一个多路复用入口：

```typescript
export const DSH_REMOTE_MUX_PATH = '/api/remote.mux';
```

Mux 是 Multiplexing（多路复用）的缩写。

### 5.1 什么是多路复用？

<figure class="hx"><figcaption>WebSocket Mux 多路复用</figcaption><div class="hx-map"><div><span>Session A<small>stream-01</small></span><span>Session B<small>stream-02</small></span><span>$events<small>stream-03</small></span></div><div><span>单条 WebSocket /api/remote.mux<small>不同逻辑流的数据帧可以交错传输</small><span class="hx-frame-strip"><i data-stream="A">01</i><i data-stream="B">02</i><i data-stream="A">01</i><i data-stream="E">03</i><i data-stream="B">02</i><i data-stream="E">03</i><i data-stream="A">01</i></span></span></div><div><span>DshTypertClient<small>根据 streamId 将收到的数据交给对应消费者</small></span></div></div></figure>

一条物理 WebSocket 连接中，可以存在多个逻辑数据流：

- Session A 的 Agent 输出。
- Session B 的 Agent 输出。
- Host 转发的审批事件。
- Session 控制状态等。

每个逻辑流都有自己的 `streamId`。

为了理解这一层，我们需要看 `openStream()`。

### 5.2 openStream：将 WebSocket 变成 AsyncGenerator

真实代码的核心部分：

```typescript
async *openStream<TItem = unknown>(
  endpoint: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
  onOpen?: (send: (value: unknown) => void) => void,
): AsyncGenerator<TItem, void, void> {

  const streamId = randomUUID();
  const queue = new AsyncFrameQueue<PendingStreamFrame>();

  this.activeStreams.set(streamId, queue);

  // 省略连接与取消检查

  socket.send(JSON.stringify({
    type: 'open',
    streamId,
    endpoint,
    payload: { args },
  }));

  // 省略双向发送回调及清理逻辑

  while (true) {
    const next = await queue.next();

    if (next.done) return;

    const frame = next.value;

    if (frame.type === 'item') {
      yield frame.value as TItem;
      continue;
    }

    // 其他帧进行结束或错误处理
    return;
  }
}
```

源码：[dshTypertClient.ts，L1001–1076](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L1001-L1076)

你之前学习 AsyncGenerator 时，可能觉得它只是一个语言层面的概念。

但在这里，它真正解决了一个底层通信问题。

WebSocket 原本是一种事件驱动接口：

```javascript
socket.onmessage = (event) => {
  // 服务端随时可能推送数据
};
```

而业务层希望使用更自然的异步迭代形式：

```javascript
for await (const frame of stream) {
  handleFrame(frame);
}
```

`openStream()` 就负责完成二者之间的转换。

### 5.3 AsyncFrameQueue：连接 Push 与 Pull

你可以把 WebSocket 理解为 Push，而 AsyncIterator 理解为 Pull。

- Push：数据到了，发送事件。
- Pull：消费者调用 `next()`，取得下一条数据。

它们的运行节奏不一定相同。

因此，中间需要一个异步队列。

真实的 `AsyncFrameQueue.push()` 核心逻辑：

```typescript
push(item: T): void {
  if (this.ended || this.failure !== undefined) return;

  if (this.waiter) {
    const resolve = this.waiter;

    this.waiter = null;
    this.rejecter = null;

    resolve({ value: item, done: false });
    return;
  }

  this.items.push(item);
}
```

源码：[dshTypertClient.ts，L120–190](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L120-L190)

这里实际上分为两种情况。

<figure class="hx"><figcaption>AsyncFrameQueue 的两种分发情况</figcaption><div class="hx-map hx-parallel"><div><span>情况 A：消费者还没准备好</span><span>情况 B：消费者正在等待</span></div><div><span>WebSocket 收到数据</span><span>WebSocket 收到数据</span></div><div><span>队列 [A, B, C]<small>将数据缓存在队列中</small></span><span>resolve(waiting Promise)<small>直接唤醒消费者</small></span></div></div></figure>

还记得之前学习的 Promise 吗？

```javascript
const next = await queue.next();
```

当队列暂时没有数据时，可以返回一个还未完成的 Promise。

等 WebSocket 收到数据以后，再通过 `resolve()` 完成它。

这样就不需要使用循环反复检查队列。

### 5.4 收到 WebSocket 帧后如何分发？

这段源码非常直观：

```typescript
private handleMuxMessage(raw: string): void {
  let parsed: PendingStreamFrame;

  try {
    parsed = JSON.parse(raw) as PendingStreamFrame;
  } catch {
    return;
  }

  if (!parsed || typeof parsed.streamId !== 'string') {
    return;
  }

  const queue = this.activeStreams.get(parsed.streamId);

  if (!queue) return;

  queue.push(parsed);

  if (parsed.type === 'end' || parsed.type === 'error') {
    queue.end();
  }
}
```

源码：[dshTypertClient.ts，L1504–1518](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L1504-L1518)

整个过程最终是这样的：

```text
WebSocket onmessage
        ↓
解析 JSON
        ↓
根据 streamId 找到 AsyncFrameQueue
        ↓
queue.push(frame)
        ↓
await queue.next()
        ↓
AsyncGenerator yield
        ↓
业务层 for await 消费
```

**这就是你学过的 Promise、AsyncIterator 和 AsyncGenerator 在一个真实通信系统中的完整应用。**

另外，源码使用 `try/finally` 清理 `activeStreams`，移除 AbortSignal 监听器，并在消费者提前退出时尝试发送流取消帧。

需要区分：取消某条观察流，并不必然代表取消 Agent 的任务。后者还有独立的 Session Cancel 和轮次停止逻辑。

## 六、Streaming：模型输出如何最终显示在聊天界面？

上一节，我们已经知道 DSH 会通过 WebSocket 返回 Session Event。

但是 UI 不能直接显示这些底层事件。

例如，DSH 可能返回：

```json
{
  "type": "assistant-stream",
  "frame": {
    "type": "chunk",
    "chunk": {
      "type": "text-delta",
      "text": "你好"
    }
  }
}
```

这只是根据源码中的字段构造的简化事件示例。

LobsterAI 还需要把它转换成自己的聊天消息。

### 6.1 DSH 中有两类重要的数据

| 类型 | 作用 | 典型内容 |
| --- | --- | --- |
| `assistant-stream` | 实时展示模型生成过程 | 文本增量、推理增量、生成开始和结束 |
| Session Event | 记录实际发生的会话事件 | 用户消息、工具调用、工具结果、轮次结束 |

为什么需要区分它们？

因为模型正在生成的内容并不一定已经成为最终的 Session 历史。

例如模型生成到一半出现网络错误，DSH 可能执行重试。如果上一次失败的输出直接作为最终消息保存，就会造成历史记录混乱。

这涉及之前学习的 **Event Sourcing（事件溯源）与实时状态投影**。

### 6.2 consumeFollowStream：消费事件

真实的 `DshRuntimeAdapter` 通过异步迭代处理事件：

```typescript
for await (const frame of frames) {
  if (!authorized()) return;

  if (turn.abortController.signal.aborted) break;

  const done = this.handleFollowFrame(turn, frame);

  if (done) {
    turn.turnCompleted = true;
    break;
  }
}
```

源码：[dshRuntimeAdapter.ts，L5053–5088](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L5053-L5088)

其中 `frames` 并不是直接使用原始 WebSocket Stream，而是经过 `followDshTurn()` 包装的、具备一定恢复能力的事件流。

具体如何处理每个事件，由 `handleFollowFrame()` 决定。

### 6.3 处理 text-delta

真实源码节选：

```typescript
if (chunk.type === 'text-delta' && deltaText) {
  this.settleModelReconnect(
    turn,
    ModelReconnectStatus.Recovered
  );

  if (turn.currentThinkingMessageId) {
    this.finalizeActiveThinkingMessage(turn);
  }

  const msgId = this.ensureAssistantMessage(turn);

  turn.currentAssistantText += deltaText;

  this.streamUpdateThrottler.schedule({
    sessionId: coworkSessionId,
    messageId: msgId,
    content: turn.currentAssistantText,
    metadata: { isStreaming: true },
  });
}
```

源码：[dshRuntimeAdapter.ts，L5411–5444](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L5411-L5444)

它做了几件事：

1. 确认模型已经开始恢复输出。
2. 必要时结束上一段推理消息。
3. 获取或创建 Assistant Message。
4. 将增量文本追加到当前完整文本。
5. 调度 UI 更新和数据库写入。

例如 DSH 连续产生三个文本增量：

```javascript
"这是"
"一个"
"Agent"
```

Runtime Adapter 中的状态变化是：

```javascript
currentAssistantText = "这是"

currentAssistantText = "这是一个"

currentAssistantText = "这是一个Agent"
```

而不是每个 Token 都创建一条新的 Assistant Message。

### 6.4 为什么需要 Stream Update Throttler？

如果模型生成速度很快，比如 RTX 4090 上运行 Qwen 每秒可以产生上百个 Token，那么每个增量都触发一次：

- SQLite 数据库写入。
- EventEmitter 事件。
- Electron IPC 消息。
- React 状态更新。

可能会带来相当大的额外开销。

因此 LobsterAI 专门实现了一个流式更新节流器。

真实的默认配置：

```typescript
export const DEFAULT_DSH_STREAM_EMIT_THROTTLE_MS = 100;

export const DEFAULT_DSH_STREAM_PERSIST_THROTTLE_MS = 250;
```

源码：[dshStreamUpdateThrottler.ts](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshStreamUpdateThrottler.ts)

<figure class="hx"><figcaption>流式更新节流</figcaption><div class="hx-map"><div><span>DSH 持续产生文本增量<small>Lob · ster · AI · 是 · 一个 · 基于 · DSH · 的 · Agent</small></span></div><div><span class="hx-custom">累积文本 + StreamUpdateThrottler</span></div><div><span><strong class="hx-metric">100 ms</strong><small>UI 更新节流 · EventEmitter → IPC</small></span><span><strong class="hx-metric">250 ms</strong><small>持久化节流 · SQLite Store</small></span></div></div><section class="hx-help">这是同一消息的默认更新间隔，不是所有消息共享的全局固定刷新周期；消息结束时还会进行最终更新。</section></figure>

这是很典型的工程优化：

UI 更新需要比较及时，数据库写入没有必要同样频繁，两者可以采用不同的节流策略。

在 `dshRuntimeAdapter.ts` 的构造函数中：

```typescript
this.streamUpdateThrottler = new DshStreamUpdateThrottler({
  onPersist: ({ sessionId, messageId, content, metadata }) => {
    this.store.updateMessageContent(
      sessionId, messageId, content, metadata
    );
  },

  onEmit: ({ sessionId, messageId, content, metadata }) => {
    this.emit(
      'messageUpdate',
      sessionId, messageId, content, metadata
    );
  },
});
```

这里使用的 `onPersist` 和 `onEmit` 就是普通的回调函数注入。

### 6.5 EventEmitter 如何连接到 Electron IPC？

Main 进程中的代码会监听 Runtime 产生的消息更新事件。

```typescript
runtime.on(
  'messageUpdate',
  (sessionId, messageId, content, metadata) => {
    // 检查会话访问权限，处理输出内容

    win.webContents.send(
      CoworkIpcChannel.StreamMessageUpdate,
      {
        sessionId,
        messageId,
        content: safeContent,
        metadata
      }
    );
  }
);
```

源码：[main.ts，L3724–3744](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/main.ts#L3724-L3744)

Renderer 则通过 Preload 暴露的监听函数接收：

```typescript
ipcRenderer.on('cowork:stream:messageUpdate', handler);

return () =>
  ipcRenderer.removeListener(
    'cowork:stream:messageUpdate',
    handler
  );
```

源码：[preload.ts，L1276–1301](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/preload.ts#L1276-L1301)

于是我们得到了完整的模型流式输出链路：

<figure class="hx"><figcaption>模型流式输出的完整链路</figcaption><div class="hx-map"><div><span>LLM Streaming<small>模型产生文本增量</small></span></div><div><span>DSH Agent / Session<small>产生 assistant-stream 帧</small></span></div><div><span>Typert WebSocket Mux<small>跨进程传输</small></span></div><div><span>AsyncFrameQueue<small>将 Push 转换为异步 Pull</small></span></div><div><span>DshRuntimeAdapter<small>累积文本，投影为 CoworkMessage</small></span></div><div><span class="hx-custom">StreamUpdateThrottler<small>控制持久化和 UI 更新频率</small></span></div><div><span>EventEmitter<small>messageUpdate</small></span></div><div><span>Electron IPC<small>cowork:stream:messageUpdate</small></span></div><div><span>React Renderer<small>更新聊天气泡</small></span></div></div></figure>

这和之前手写的 LLM Adapter + SSE 系统有一定相似性。

不同之处在于，这里又增加了 Harness 事件协议、跨进程通信、业务消息适配、数据库持久化与 UI 节流。

### 6.6 工具事件如何显示？

当 DSH 返回一个 `tool/call` 事件时，Runtime Adapter 会创建 Cowork 的工具调用消息。

```typescript
const msg = this.store.addMessage(coworkSessionId, {
  type: 'tool_use',
  content: toolName,
  metadata: {
    toolUseId: callId,
    toolName,
    toolInput,
    seq: ev.seq,
  },
});

this.emit('message', coworkSessionId, msg);
```

工具执行完毕，DSH 产生 `tool/result` 事件，Runtime Adapter 再创建 `tool_result` 消息。

源码：[dshRuntimeAdapter.ts，L5619–5723](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L5619-L5723)

这里有几个重要 ID：

| ID | 用途 |
| --- | --- |
| `sessionId` | 标识会话 |
| `messageId` | 标识产品层中的一条消息 |
| `requestId` | 标识一次 Prompt 提交 |
| `callId` | 将工具调用与其执行结果关联 |
| `seq` | 标识 Session 中持久事件的位置 |
| `streamId` | 标识 WebSocket 中的一条逻辑流 |

一次 Agent 执行并不只是一个请求对应一个 ID。

这些 ID 分别解决不同层次的关联、排序、恢复和去重问题。

---

## 七、ops-rpc.mjs：利用 Cordis 扩展 DSH 通信协议

到目前为止，我们主要通过 DSH 原生 RPC 操作 Session。

但 LobsterAI 还需要一些自己的业务接口，例如同步：

- 模型 Provider。
- MCP Servers。
- Skills Policy。
- Agent 配置。
- 宿主工具列表。
- Session 的业务上下文。
- 权限配置。

DSH 原生接口未必能直接表达全部 LobsterAI 产品需求。

怎么办？

回想第一课中的 `cordis.patch.yml`：

```yaml
- id: lobster-ops-rpc
  name: './plugins/ops-rpc.mjs'
```

LobsterAI 通过这个 Cordis 插件，为 DSH 增加了产品专用的 RPC 接口。

### 7.1 在 Cordis Context 中注册 HTTP Route

真实源码：

```javascript
ctx.connection.fetch.register({
  path: OPS_ROUTE_PATH,
  methods: ['POST'],
  requestBody: 'buffered',

  fetch: async (request) => {
    // 解析 JSON 请求
    // 根据 action 执行相应操作
  }
});
```

这个插件注册的路径是：

```text
/api/lobsterai/ops
```

源码：[ops-rpc.mjs，L373–420](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L373-L420)

这里再次体现 Cordis 的价值。

LobsterAI 不需要重新实现一套 DSH HTTP Server，仅通过 DSH 已经提供的 `ctx.connection` 服务，就可以注册自己的接口。

### 7.2 call() 与 callOps() 的区别

<figure class="hx"><figcaption>两种 RPC 接口的对比</figcaption><div class="hx-scope"><div class="hx-members"><div class="hx-group"><b>DSH 原生 RPC</b><span>client.call()<small>/api/session/create · /api/session/prompt</small></span><small>管理 Agent Session 等原生能力。</small></div><div class="hx-group"><b>LobsterAI 扩展 RPC</b><span>client.callOps()<small>/api/lobsterai/ops</small></span><small>通过 action 同步产品专用配置。</small></div></div></div></figure>

Client 中的真实代码：

```typescript
const res = await this.postWithPeer(
  DSH_OPS_ROUTE_PATH,
  JSON.stringify({ action, payload }),
  signal,
  beforeSend
);
```

源码：[dshTypertClient.ts，L962–986](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L962-L986)

`ops-rpc.mjs` 根据 `action` 执行相应操作。

例如同步 Provider：

```javascript
case 'syncProviders': {
  if (!state.syncProviders) {
    return jsonResponse({
      ok: false,
      error: 'lobster-model-bridge is not active'
    }, 503);
  }

  const result = await state.syncProviders(payload);

  return jsonResponse({ ok: true, result });
}
```

这里的 `state.syncProviders` 则由相应的模型 Bridge 插件提供。

### 7.3 bindSessionContext 如何真正生效？

还记得第四节中提交的 `contextPayload` 吗？

`DshHostManager` 会调用：

```typescript
return this.getClient().callOps(
  DshOpsAction.BindSessionContext,
  context
);
```

DSH 内部的 `ops-rpc.mjs` 接收该请求，合并新的业务上下文，并写入：

```javascript
state.sessionContexts.set(sessionId, nextContext);
```

同时根据实际变化使 Skill 缓存失效、重新协调工具披露，并在适当的时候应用权限预设。

源码：[ops-rpc.mjs，L740–780](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L740-L780)

<figure class="hx"><figcaption>业务上下文如何进入 DSH</figcaption><div class="hx-map"><div><span class="hx-custom">LobsterAI Main<small>维护用户设置、Agent 人设及业务权限</small></span></div><div><span>callOps('bindSessionContext', payload)<small>ops-rpc.mjs</small></span></div><div><span>state.sessionContexts<small>DSH 内部的 Host 业务上下文</small></span></div><div><span>Persona / Skills</span><span>Host Tools</span><span>Approval Guard</span></div></div></figure>

这里的 `state` 是 LobsterAI Bundle 内的共享业务状态，与 Cordis 服务配合使用。它不是说所有插件都应该在一个全局变量中随意读写数据。

---

## 八、Host Bridge：DSH 如何调用 Electron 原生能力？

前面一直是 LobsterAI 调用 DSH。

现在反过来。

假如 Agent 正在执行过程中，需要读取 LobsterAI 的长期记忆，或者创建一个定时任务，但这些能力实际由 Electron Main 实现，不在 DSH 内部。

DSH 如何调用它们？

这正是 Host Bridge 存在的意义。

### 8.1 工具本身可以跨进程执行

从 LLM 的角度看来，无论是：

```text
read
```

还是：

```text
lobster_memory_search
```

都只是一个可供调用的 Tool。

但是在实际执行层，两者可能非常不同。

<figure class="hx"><figcaption>DSH 原生工具与 LobsterAI 宿主工具</figcaption><div class="hx-map hx-parallel"><div><span>DSH 原生工具</span><span>LobsterAI 宿主工具</span></div><div><span>Agent Loop</span><span>Agent Loop</span></div><div><span>read / grep 等</span><span class="hx-custom">Bridge Tool</span></div><div><span>DSH 工具实现</span><span>Electron Main 实现<small>通过 HTTP 调用</small></span></div></div></figure>

这是一个典型的远程 Tool Proxy。

也就是说，DSH 内部注册的工具可以只是一个代理，真正执行功能的代码位于另外一个进程。

### 8.2 host-tools.mjs：注册代理工具

真实源码中：

```javascript
export const name = 'lobster-host-tools';

export const inject = ['tools'];
```

这一句 `inject` 声明插件依赖 Cordis 的 Tools Service。

接下来：

```javascript
export function apply(ctx) {
  const state = getHostState(ctx);

  // 注册内置 Host Tools
  for (const spec of BUILTIN_HOST_TOOL_SPECS) {
    const disposer = ctx.tools.register(
      createBridgeTool(ctx, state, spec)
    );

    builtinDisposers.set(spec.name, disposer);
  }

  // 后续处理动态工具注册及资源清理
}
```

源码：[host-tools.mjs，L285–358](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L285-L358)

这是之前学习的 Cordis Plugin、Service DI 和作用域生命周期的一个完整案例。

注册 Tool 时，并没有指定所有业务实现细节，而是通过 `createBridgeTool()` 为每个工具构造一个代理。

### 8.3 createBridgeTool：工具调用转变为 HTTP 请求

下面是真实工具实现中的核心代码节选：

```javascript
async execute(args, exec) {
  // 省略会话绑定、工作目录及业务权限检查

  const result = await callLobsterBridge(
    state,
    '/dsh-bridge/tool-execute',
    {
      toolName,
      args,
      callId: exec.callId,
      sessionId,
      agentId: bound?.agentId ?? 'main',
      coworkSessionId: bound?.coworkSessionId,
    },
    exec.signal,
  );

  if (!result.available) {
    throw new Error('Host tool requires a live desktop bridge');
  }

  if (!result.ok) {
    throw new Error(result.error);
  }

  return result.data ?? { ok: true };
}
```

源码：[host-tools.mjs，L201–282](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L201-L282)

其中 `callLobsterBridge()` 在 `shared-state.mjs` 中实现，通过 HTTP 请求访问 Electron Main 的 Bridge Server，并携带认证信息和取消信号。

源码：[shared-state.mjs，L272–308](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L272-L308)

### 8.4 Electron Main 如何执行工具？

在 `DshHostManager.handleBridgeRequest()` 中，处理 `/dsh-bridge/tool-execute` 时会找到对应 Handler。

核心就是：

```typescript
const tool =
  this.bridgeTools.get(request.toolName)
  ?? this.fallbackBridgeTool;
```

然后执行：

```typescript
const data = await tool.execute({
  ...request,
  signal: controller.signal
});
```

源码：[dshHostManager.ts，L1877–1922](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1877-L1922)

这难道不是之前学习的 Tool Registry 吗？

只不过这里存在两层工具注册：

| 注册层 | 保存什么 |
| --- | --- |
| DSH `ctx.tools` | LLM 可见的工具定义与代理执行函数 |
| Electron `bridgeTools` | 真正实现宿主能力的 Handler |

两者通过 Tool Name、Call ID、Session Context 等信息建立联系。

### 8.5 真实案例：长期记忆查询

在 `dshHostBridgeWiring.ts` 中，LobsterAI 将自己的记忆服务绑定为原生工具 Handler。

逻辑节选：

```typescript
registerBuiltin(
  BUILTIN_MEMORY_TOOL_NAMES.Search,
  (req) => {
    const query =
      typeof req.args.query === 'string'
        ? req.args.query
        : '';

    // 省略记忆功能是否启用的判断

    const hits = memoryService.search(
      req.agentId,
      query,
      limit,
      {
        workspaceDir: req.workspaceDir,
        includeMainGlobal: true
      }
    );

    return {
      query,
      hits,
      // 格式化的文本结果
    };
  }
);
```

源码：[dshHostBridgeWiring.ts，L590–622](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L590-L622)

因此，假设你发送：

> 查一下以前保存的关于这个项目的记忆。

其工具执行过程可以理解为：

<figure class="hx"><figcaption>长期记忆查询的跨进程时序</figcaption><div class="hx-sequence"><div class="hx-seq-head"><b>Agent Loop</b><b>DSH Bridge Tool</b><b>Electron Main</b></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-left">memory_search(args) →</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-right">HTTP POST: tool-execute →</span></div><div class="hx-seq-row"><span class="hx-seq-local">MemoryService<small>执行真实查询</small></span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-right">← JSON 工具结果</span></div><div class="hx-seq-row"><span class="hx-seq-link hx-seq-left">← tool result</span></div><small class="hx-help">返回工具结果后继续 Agent Loop。</small></div></figure>

模型不需要知道记忆查询其实是跨进程完成的。

**对 LLM 而言，这就是一个普普通通的工具调用。**

这也意味着，如果未来想利用 Python 实现一个财务数据分析服务，那么理论上可以让 DSH 通过类似的 Bridge 调用 Python 后端，而不必将所有业务逻辑重新用 TypeScript 实现。

---

## 九、Approval Guard：Agent 如何暂停并等待用户审批？

这一节是整个通信机制中最有意思的部分。

假如 Agent 想执行一项需要人工确认的文件操作，那么通信就不再是简单的请求与响应。

Agent 必须：

1. 触发审批策略检查。
2. 暂停当前工具调用。
3. 通知 Electron 界面。
4. 等待用户点击允许或拒绝。
5. 把用户决定返回给原来的工具执行流程。

### 9.1 在 Tool Runtime 中插入 Middleware

第一课已经介绍过 LobsterAI 注册了自己的 `lobster-approval-guard` 插件。

真实源码：

```javascript
ctx.on('tools/pre-execute', async (exec, next) => {
  // 获取当前 Session 的业务上下文

  const response = await callLobsterBridge(
    state,
    '/dsh-bridge/approval-evaluate',
    {
      toolName: exec.name,
      args: exec.arguments,
      callId: exec.callId,
      sessionId,
      // 其他权限上下文省略
    },
    exec.signal,
  );

  // 根据宿主返回的决策继续处理
});
```

源码：[approval-guard.mjs，L141–245](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L141-L245)

这里的 `tools/pre-execute` 就是之前研究的 **Waterfall / Middleware** 机制。

所有受该工具执行体系管理的调用，在真正执行前可以经过多个检查模块。

Electron Main 中的审批评估器可以返回不同类型的决策：

| 决策 | 含义 |
| --- | --- |
| `allow` | 当前规则允许执行 |
| `deny` | 禁止执行 |
| `ask` | 需要进一步向用户申请审批 |
| `cancel` | 取消 |
| `passthrough` 等 | 交给后续规则继续处理 |

这里还有一个非常重要的区别：

**审批策略评估与用户实际审批是两个阶段。**

`/dsh-bridge/approval-evaluate` 的工作是判断应该允许、拒绝还是询问，它不等于直接显示一个弹窗并等待用户点击。

当决策为 `ask` 时，接下来的交互由 DSH 原生审批链和远程事件转发机制处理。

### 9.2 Waterfall 与普通 Event 有什么不同？

你可以把普通 EventEmitter 理解成广播：

```javascript
ctx.emit('message', data);
```

发送方通知了其他模块，但是不一定需要等待某一个模块返回结果。

Waterfall 不同：

```javascript
const decision = await requestApproval(toolCall);
```

调用方需要等待一个决定，才能继续后面的工作。

<figure class="hx"><figcaption>普通 Event 与 Approval Waterfall</figcaption><div class="hx-map hx-parallel"><div><span>普通 Event</span><span>Approval Waterfall</span></div><div><span>发布者</span><span>工具执行器</span></div><div><span>事件监听器<small>通知状态变化，不要求一个审批结果。</small></span><span class="hx-custom">审批处理器 ↕<small>等待明确决策，或继续交给下一个处理器。</small></span></div></div></figure>

LobsterAI 的 `DshRuntimeAdapter` 中注册了：

```typescript
client.onWaterfall(
  'approval/request',
  (evt) => this.handleHostWaterfall('approval', evt)
);

client.onWaterfall(
  'user-questions/request',
  (evt) => this.handleHostWaterfall('user-questions', evt)
);
```

源码：[dshRuntimeAdapter.ts，L3480–3485](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3480-L3485)

这意味着 DSH 中的审批和用户问题可以通过 `$events` 流转发给 Electron Main。

### 9.3 为什么可以暂停 Agent 而不阻塞整个进程？

关键还是 Promise。

`handleHostWaterfall()` 内部有下面这样的真实逻辑：

```typescript
return new Promise<DshWaterfallOutcome>((resolve) => {
  const pending: PendingInteraction = {
    localOnly: false,
    requestId,
    coworkSessionId,
    dshSessionId: evt.agentId,
    kind,
    request: permissionRequest,
    resolve,
  };

  this.pendingInteractions.set(requestId, pending);

  // 省略远程交互能力登记与取消处理

  this.emit(
    'permissionRequest',
    coworkSessionId,
    permissionRequest
  );
});
```

源码：[dshRuntimeAdapter.ts，L3809–3878](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3809-L3878)

最值得理解的是：

```javascript
this.pendingInteractions.set(requestId, pending);
```

`pending` 中保存了 Promise 的 `resolve` 函数。

此时 Promise 还没有完成。

用户点击允许或拒绝后，适配器可以通过对应的 `requestId` 找回这个未完成的交互。

对于本地处理的审批，真实代码中有：

```typescript
const outcomeValue =
  result.behavior === 'allow'
    ? 'allowed-once'
    : 'rejected';

pending.resolve({
  kind: 'result',
  value: outcomeValue
});
```

源码：[dshRuntimeAdapter.ts，L3148–3177](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L3148-L3177)

DSH Client 收到该 Waterfall Outcome 后，将其通过 `$events/result` 或支持回执的 `$events/lobster-result` 返回给 Host。

源码：[dshTypertClient.ts，L1591–1658](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTypertClient.ts#L1591-L1658)

整个过程中，暂停的是当前异步工具执行路径，而不是阻塞 Electron 或 DSH 的整个事件循环。

因此 UI 可以正常使用，其他不依赖该审批的会话也可以继续处理自己的工作。

### 9.4 审批过程交互演示

下面可以手动模拟一次工具审批生命周期。

<figure class="hx hx-lobster-approval"><figcaption>工具审批模拟器 <small class="hx-count" data-status>等待执行</small></figcaption><section><div class="hx-group"><b>模拟 Tool Call：写入项目说明文档</b><code>write({ path: "project-notes.md", content: "..." })</code></div><ol class="hx-approval-stages" data-stages><li><b>Agent 请求调用工具</b><small>DSH Tool Runtime</small></li><li><b>执行前置策略检查</b><small>tools/pre-execute</small></li><li><b>宿主返回 ask 决策</b><small>Host Bridge: approval-evaluate</small></li><li><b>创建待处理 Promise，弹窗等待用户</b><small>approval/request → Electron IPC</small></li><li><b>将审批结果返回 DSH</b><small>pending.resolve() → Waterfall Outcome</small></li><li><b>通过检查后执行工具</b><small>DSH 继续处理 Agent 任务</small></li></ol><div class="hx-group hx-approval-question" data-question hidden><b>是否允许 Agent 写入项目说明文档？</b><div class="hx-actions"><button type="button" data-deny>拒绝</button><button type="button" data-allow>允许一次</button></div></div><output data-outcome aria-live="polite"></output><div class="hx-actions"><button type="button" data-reset>重置演示</button><button type="button" data-next>开始工具调用</button></div><p class="hx-help">教学模拟，不会真正修改文件或向本地 DSH 发送请求。</p></section></figure>

### 9.5 为什么批准以后还需要最终 Guard？

真实系统还有一个比弹窗更深层的安全设计。

除了异步的 `tools/pre-execute`，LobsterAI 还注册了：

```javascript
ctx.tools.guard((exec) => {
  // 执行前的最终同步安全检查
});
```

这意味着，用户点击允许后，系统仍然需要检查实际准备执行的工具是否与之前审批的对象一致，权限是否已经改变，以及是否违反强制策略。

源码：[approval-guard.mjs，L35–139](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/approval-guard.mjs#L35-L139)

可以归纳成：

```text
前置安全检查
      ↓
异步审批策略
      ↓
必要时等待用户决定
      ↓
最终 Guard 复核
      ↓
真正执行工具
```

这是因为，审批发生时和执行发生时的状态可能不同。

另外，审批链只覆盖经过相应工具执行体系的操作，不能据此认为任意第三方 Cordis 插件的网络、文件或后台代码都已经受到完整沙箱保护。

---

## 十、断线重连：为什么不直接重新发送 Prompt？

这是从教学型 Agent 到真实产品非常重要的一步。

假设我们已经调用：

```javascript
await client.promptSession(params);
```

但是 HTTP 请求在等待响应期间发生网络错误。

我们知道 HTTP 连接断开了，却不知道 DSH 是否已经收到了 Prompt。

其实际情况可能是：

| 情况 | DSH 是否开始执行 | 直接重新发送的风险 |
| --- | --- | --- |
| 请求没有到达 | 否 | 需要重新提交 |
| 请求已经被接收，但响应丢失 | 是 | 可能造成重复任务 |
| 请求已经执行了一部分 | 是 | 可能重复产生副作用 |
| 任务已经完成，观察连接断开 | 已完成 | 不应再次运行 |

尤其当 Agent 在操作文件、发布内容或调用外部 API 时，盲目重试可能产生严重问题。

LobsterAI 为此实现了 [dshTurnRecovery.ts](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTurnRecovery.ts)。

### 10.1 requestId：判断原请求是否已被接收

`admitDshPrompt()` 会处理 Prompt 提交期间的通信异常。

当发生可恢复的传输错误时，它会等待重新连接，然后寻找原 `requestId` 对应的接收证据。

源码中的判断包括：

```typescript
return messages.some(
  message => record(record(message).source).rpcId === id
);
```

它通过查询 Session 的持久事件，查找：

- `user/message`
- `agent/inbox/spliced`

中是否存在同一个请求的 `requestId`。

在支持进一步接收证明的路径中，还会调用 `InspectRemoteTurn` 等专用操作查询状态。

<figure class="hx"><figcaption>Prompt 提交期间的通信故障恢复</figcaption><div class="hx-map"><div><span>session/prompt<small>携带 requestId</small></span></div><div><span class="hx-custom">响应丢失 / 传输错误</span></div><div><span>重新连接并检查接收证据</span></div><div><span>已确认接收<small>不再提交 Prompt</small></span><span>未找到接收证据<small>按恢复逻辑尝试提交</small></span><span class="hx-custom">无法验证状态<small>报告接收状态未确认</small></span></div></div></figure>

源码：[admitDshPrompt，L27–83](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTurnRecovery.ts#L27-L83)

这种恢复设计比直接捕获异常并重新发送更可靠，但不能仅凭客户端逻辑就断言所有外部工具副作用都具备严格的 Exactly-once 保证。

### 10.2 seq：恢复遗漏的事件

如果 Prompt 已经成功提交，但 WebSocket 断开了，又该怎么办？

这里需要使用 `followDshTurn()`。

真实代码中会跟踪已观察到的持久事件位置：

```typescript
let cursor: number | undefined;
```

收到新的 Session Event 后：

```typescript
if (typeof seq === 'number') {
  if (cursor !== undefined && seq <= cursor) {
    continue;
  }

  cursor = seq;
}
```

这样就可以避免重复处理已经消费过的事件。

当连接断开时，函数会重新获得可用 Client，再次打开 `session/follow`，通过 Session Snapshot 和历史事件补齐遗漏数据。

<figure class="hx"><figcaption>利用 seq 恢复 Session Event</figcaption><div class="hx-scope"><small>断线前已经观察到 seq=104</small><div class="hx-frame-strip hx-recovery"><i data-stream="B">101</i><i data-stream="B">102</i><i data-stream="B">103</i><i data-stream="B">104</i><i data-stream="E">105</i><i data-stream="E">106</i><i>107</i><i>108</i></div><div class="hx-recovery-legend"><span>已消费：101–104</span><span>断线期间遗漏：105–106</span><span>后续事件：107–108</span></div><div class="hx-group"><b>重新连接 &amp; 查询历史 / Snapshot</b><small>忽略不大于 104 的已消费事件</small></div><div class="hx-frame-strip"><i data-stream="A">105</i><i data-stream="A">106</i><i data-stream="A">107</i><i data-stream="A">108</i></div><small class="hx-help">示意最终补齐的事件，不需要重新执行已发生的工具操作。</small></div></figure>

但文本流式输出还需要另外一套索引。

因此真实的 `followDshTurn()` 还会追踪：

- `attemptId`：当前模型生成尝试。
- `nextChunk`：下一段流式输出的位置。
- `cursor`：已经消费的持久 Session Event 位置。

这正是为什么前面必须区分 `assistant-stream` 和 Session Event。

源码：[followDshTurn，L113–205](https://github.com/netease-youdao/LobsterAI/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshTurnRecovery.ts#L113-L205)

---

## 十一、实战：手写一个 Mini Typert 多路复用客户端

理论上已经讲得比较多了。现在我们用一个小例子把本课最核心的通信机制手写出来。

为了集中理解架构，下面使用 JavaScript，不引入复杂的 TypeScript 泛型，也不依赖 Cordis、Electron 或真实 WebSocket。

目标是模拟：

```text
服务端异步发送帧
          ↓
根据 streamId 分发
          ↓
AsyncFrameQueue
          ↓
AsyncGenerator
          ↓
多个 Agent 消费者
```

### 11.1 实现异步队列

创建 `mini-typert.mjs`：

```javascript
class AsyncFrameQueue {
  constructor() {
    this.items = [];
    this.waiters = [];
    this.ended = false;
  }

  push(item) {
    if (this.ended) return;

    // 有消费者正在等待
    if (this.waiters.length > 0) {
      const resolve = this.waiters.shift();

      resolve({
        value: item,
        done: false
      });

      return;
    }

    // 没有消费者，先缓存
    this.items.push(item);
  }

  next() {
    // 有缓存数据
    if (this.items.length > 0) {
      return Promise.resolve({
        value: this.items.shift(),
        done: false
      });
    }

    // 队列已结束
    if (this.ended) {
      return Promise.resolve({
        done: true
      });
    }

    // 暂时没有数据，保存 resolve
    return new Promise(resolve => {
      this.waiters.push(resolve);
    });
  }

  end() {
    this.ended = true;

    for (const resolve of this.waiters) {
      resolve({ done: true });
    }

    this.waiters = [];
  }
}
```

这个队列的关键是：

```javascript
return new Promise(resolve => {
  this.waiters.push(resolve);
});
```

在没有数据时，不需要忙等待，也不需要轮询。

生产者调用 `push()` 时，就会唤醒消费者。

### 11.2 实现一个多路复用 Client

继续添加代码：

```javascript
class MiniTypertClient {
  constructor() {
    this.activeStreams = new Map();
  }

  async *openStream(streamId) {
    const queue = new AsyncFrameQueue();

    this.activeStreams.set(streamId, queue);

    try {
      while (true) {
        const next = await queue.next();

        if (next.done) return;

        yield next.value;
      }
    } finally {
      this.activeStreams.delete(streamId);
    }
  }

  handleMessage(frame) {
    const queue = this.activeStreams.get(
      frame.streamId
    );

    if (!queue) return;

    if (frame.type === 'item') {
      queue.push(frame.value);
    }

    if (frame.type === 'end') {
      queue.end();
    }
  }
}
```

你会发现，这个核心结构已经相当接近真实的 `DshTypertClient`：

```javascript
Map<streamId, AsyncFrameQueue>
```

真实实现还需要处理认证、WebSocket、重连、取消、错误帧、双向数据等问题。

但底层的多路复用思想并不复杂。

### 11.3 模拟两个 Agent 同时运行

最后添加以下代码：

```javascript
const client = new MiniTypertClient();

async function consume(name, stream) {
  for await (const item of stream) {
    console.log(`[${name}] ${item}`);
  }

  console.log(`[${name}] completed`);
}

const taskA = consume(
  "Agent A",
  client.openStream("stream-a")
);

const taskB = consume(
  "Agent B",
  client.openStream("stream-b")
);

// 模拟 WebSocket 交错接收数据
const frames = [
  {
    type: "item",
    streamId: "stream-a",
    value: "正在分析项目"
  },
  {
    type: "item",
    streamId: "stream-b",
    value: "正在查询财务数据"
  },
  {
    type: "item",
    streamId: "stream-a",
    value: "已读取 README.md"
  },
  {
    type: "item",
    streamId: "stream-b",
    value: "公司财务数据已返回"
  },
  {
    type: "end",
    streamId: "stream-a"
  },
  {
    type: "end",
    streamId: "stream-b"
  }
];

for (const frame of frames) {
  client.handleMessage(frame);

  await new Promise(resolve =>
    setTimeout(resolve, 300)
  );
}

await Promise.all([taskA, taskB]);

console.log("All streams completed");
```

运行：

```bash
node mini-typert.mjs
```

预期输出：

```text
[Agent A] 正在分析项目
[Agent B] 正在查询财务数据
[Agent A] 已读取 README.md
[Agent B] 公司财务数据已返回
[Agent A] completed
[Agent B] completed
All streams completed
```

### 11.4 交互演示：多路复用数据分发

<figure class="hx hx-lobster-mux"><figcaption>WebSocket Mux 模拟器</figcaption><section><p class="hx-help">每次点击，模拟接收一条共享 WebSocket 数据帧。</p><div class="hx-group"><b>共享连接中的数据帧</b><div class="hx-frame-strip" data-frames><i>A</i><i>B</i><i>A</i><i>B</i><i>B</i><i>A</i></div><output data-progress aria-live="polite">已处理 0 / 6 帧</output></div><div class="hx-map"><div><span>activeStreams.get(streamId)</span></div><div><span>Agent A</span><span>Agent B</span></div></div><div class="hx-compare hx-mux-output"><div><b>Agent A</b><ul data-agent="A" aria-live="polite"><li>等待数据...</li></ul></div><div><b>Agent B</b><ul data-agent="B" aria-live="polite"><li>等待数据...</li></ul></div></div><div class="hx-actions"><button type="button" data-reset>重置</button><button type="button" data-next>接收下一帧</button></div></section></figure>

这一小段练习非常适合再次巩固之前的 AsyncIterator 与 AsyncGenerator 知识。

后续可以尝试再加入三个功能：

1. `error` 帧：让 `next()` 返回被拒绝的 Promise。
2. `cancel` 帧：通过 AbortSignal 取消单个 Stream。
3. `seq` 字段：过滤重连后收到的重复事件。

这些基本就是实际 DSH Client 中重要机制的简化实现。

---

## 十二、深入理解 LobsterAI 的架构价值

到这里，我们已经可以重新看待 LobsterAI 对 DSH 的使用方式。

它不是只调用几个 DSH API。

它实际上在两个进程之间形成了完整的产品集成层：

<figure class="hx"><figcaption>Harness Integration Layer</figcaption><div class="hx-map"><div><span>LobsterAI 产品层<small>UI · 用户设置 · 业务状态 · 本地服务</small></span></div></div><div class="hx-scope"><div class="hx-group"><b>Harness Integration Layer</b><div class="hx-members"><span>DshHostManager<small>进程与生命周期</small></span><span>DshRuntimeAdapter<small>业务接口与消息适配</small></span><span>DshTypertClient<small>HTTP RPC / WebSocket</small></span><span>Host Bridge Server<small>反向工具调用</small></span></div></div><div class="hx-group"><b>↕ DeepSeek Harness</b><div class="hx-members"><span>Agent Loop · Session · Context · Tools</span><span class="hx-custom">LobsterAI Cordis Bundle<small>ops-rpc · host-tools · approval-guard · model-bridge · persona-scope · 其他扩展插件</small></span></div></div></div></figure>

结合第一课，我们现在可以将 LobsterAI 的架构划分成三套关键机制：

| 机制 | 解决的问题 |
| --- | --- |
| DSH Runtime 嵌入 | 如何分发和启动 Harness？ |
| Cordis Bundle | 如何裁剪、替换和扩展 Harness？ |
| Host Communication | 如何将 Harness 与真实产品业务连接起来？ |

这三套机制是相辅相成的。

如果只有 Runtime 嵌入，那么产品可能只是一个 DSH CLI 的外壳。

如果没有 Cordis Bundle，宿主就很难定制 DSH 的工具、服务、策略和身份。

如果没有通信适配层，DSH 就很难融入自己的会话系统、UI、数据库和原生业务服务。

### 与 Pi Agent 集成方式的架构对比

结合之前学习的 Pi Agent，我们可以从两种集成思路观察差异：

| 维度 | 直接嵌入 Pi Agent SDK 的典型方式 | LobsterAI 集成 DSH 的实际方式 |
| --- | --- | --- |
| Agent 所在位置 | 可以位于宿主进程内部 | 独立 DSH 子进程 |
| Agent 控制 | SDK 函数调用 | Typert RPC |
| 事件消费 | SDK 事件订阅 | WebSocket + AsyncGenerator |
| 工具扩展 | 注册工具执行函数 | Cordis Plugin、原生工具或 Host Bridge |
| 业务定制 | SDK 接口与应用代码 | Runtime Adapter、Bundle、Service |
| 工程复杂度 | 通常较低 | 跨进程状态管理更加复杂 |
| 进程生命周期 | 通常由应用直接管理 | 独立 Host 监控、重启与状态恢复 |

这并不是 Pi Agent 与 DSH 的所有使用方式的对比。Pi Agent 也可以通过独立进程或 RPC 集成；这里主要对比的是之前学习的直接 SDK 集成方式与 LobsterAI 当前实际采用的 DSH 集成方式。

独立进程的架构更加复杂，但也能形成较清晰的模块边界，并允许宿主应用和 Harness 各自维护自己的生命周期。不过进程分离本身不等于完善的安全隔离。

---

## 十三、本课总结与阅读建议

建议在 VS Code 中重点跟踪以下函数，不需要一开始就通读几千行的 `dshRuntimeAdapter.ts`。

| 阅读顺序 | 函数或方法 | 学习重点 |
| --- | --- | --- |
| 1 | `DshTypertClient.connect()` | 连接与认证 |
| 2 | `DshTypertClient.call()` | 普通 RPC |
| 3 | `DshTypertClient.openStream()` | AsyncGenerator |
| 4 | `AsyncFrameQueue.next()` | Promise 异步等待 |
| 5 | `handleMuxMessage()` | 多路复用 |
| 6 | `DshRuntimeAdapter.runTurn()` | Agent 请求生命周期 |
| 7 | `handleFollowFrame()` | 事件到业务状态的映射 |
| 8 | `createBridgeTool()` | 跨进程工具执行 |
| 9 | `handleHostWaterfall()` | 用户审批与异步暂停 |
| 10 | `followDshTurn()` | 断线恢复与事件去重 |

这节课希望真正掌握五个设计思想：

- **Runtime Adapter**：把完整的 Harness 适配成自己的产品接口。
- **WebSocket Mux**：一条物理连接承载多个逻辑事件流。
- **AsyncFrameQueue**：将消息推送转换成异步迭代。
- **Host Bridge**：让 Harness 可以使用宿主的原生业务能力。
- **Event Recovery**：通过请求标识、历史事件和序列号进行状态恢复，而不是盲目重新执行任务。

本课使用了 LobsterAI 仓库中提交 `87c83fb` 的真实源码，源码链接均指向该版本，便于后续复习。分析以静态源码为依据，并未实际启动两个进程抓包验证。示意事件、交互演示和 Mini Typert 教学代码均进行了简化，教学代码不包含生产环境所需的完整可靠性和安全机制。

---

## 正式第二课：Model Bridge 与 Host Tools

[正式第二课](/notes/lobsterai-04/)将深入研究 LobsterAI 怎样利用 Cordis 复用 DSH 的 LLM Runtime，同时实现自己的多模型管理体系。

主要研究：

- `dshProviderSync.ts`
- `model-bridge.mjs`
- DSH Model Catalog
- Provider 注册及动态更新
- Session 模型选择
- Reasoning Effort
- Context Window 配置
- 本地 Ollama 与第三方模型接入

第二课将解决一个与本地模型使用场景非常相关的问题：

**一个原本以 DeepSeek 为核心的 Agent Harness，为什么能够被 LobsterAI 改造成支持多种模型、不同 API Provider 和自定义模型配置的通用 Agent 平台？**

届时，我们会将之前学习的 LLM Adapter、Cordis Service 和这篇补充阅读中的 Host RPC 再次串联起来，并深入学习 Host Tools 的注册与反向执行机制。
