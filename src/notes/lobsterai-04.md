---
title: "Model Bridge 与 Host Tools"
date: "2026-12-24"
description: "深入真实源码，理解 Provider 配置翻译、PiAiAdapter、模型热注册、推理等级、上下文窗口、本地 Ollama，以及 Host Tools 描述同步、Cordis 注册、原生工具反向执行与取消。"
series: agent
topic: lobsterai-practice
lesson: 2
subtitle: "Model Integration, Host Tools & Native Capability Bridge"
tags: [LobsterAI, DeepSeek Harness, Cordis, LLM, Model Bridge, Ollama, 工程实践]
draft: false
---

**[本课实战源码](https://github.com/moliq1/MoliDSH/tree/main/LobsterAI/lesson-02/)** · [mini-model-bridge.mjs](https://github.com/moliq1/MoliDSH/blob/main/LobsterAI/lesson-02/mini-model-bridge.mjs) · [mini-host-tools.mjs](https://github.com/moliq1/MoliDSH/blob/main/LobsterAI/lesson-02/mini-host-tools.mjs)

第一课与[通信机制补充阅读](/notes/lobsterai-03/)中，我们站在产品开发者的角度，理解了 LobsterAI 如何通过 Cordis Bundle 嵌入、裁剪和扩展 DeepSeek Harness（以下简称 DSH），以及 Electron Host 如何与独立的 DSH 进程通信。

正式第二课按照原计划分为两部分：**Model Bridge（模型接入）与 Host Tools（宿主工具接入）**。前半部分保留完整的模型接入讲解，后半部分从真实源码补完宿主能力的注册、执行与生命周期。

先从模型层深入一个非常核心的问题：

**DSH 本身已经具备模型调用、流式输出、工具调用等能力，为什么 LobsterAI 还要实现一个 Model Bridge？当用户在设置界面添加了一个模型，在聊天窗口切换了模型，DSH 又是怎么知道的？**

学习完本课，你应该能够理解：

- Provider、Model、API Protocol、LLM Adapter 分别是什么，为什么不能混为一谈。
- LobsterAI 如何把 SQLite 中的产品配置转换为 DSH 可使用的 Provider。
- 为什么不同的模型可以复用同一个 PiAiAdapter，而无需为每一种模型重写 Agent Loop。
- 如何在不重启整个 Harness 的情况下添加、修改、删除模型提供商。
- 如何处理模型别名、推理等级、会话级上下文窗口及模型兼容性。
- 如何通过本机或 SSH 隧道接入 Ubuntu GPU 服务器上的 Ollama。
- HostToolProvider 如何把产品工具描述同步到 DSH，转换为 Cordis Tool，并通过反向 Bridge 执行。
- 跨进程工具的热移除、工具路由、结果返回和取消如何工作。

本课基于 LobsterAI 源码快照 [`87c83fba5bd7`](https://github.com/netease-youdao/lobsterai/tree/87c83fba5bd7ee2711b323f5580934651270f7dc)，下面的真实源码片段均链接到这一固定版本；架构图和交互演示是帮助理解的简化，并不直接执行 LobsterAI 或向模型发起请求。

## 一、先建立整体认知：四个不同的概念

假设我们的 Agent 同时支持 DeepSeek API、OpenAI 兼容模型和本地 Qwen。

从用户界面来看，可能只是一个下拉框。但是从 Harness 角度看，一次模型调用至少涉及四层信息。

<figure class="hx"><figcaption>从用户的模型选择到实际 HTTP 请求</figcaption><div class="hx-map"><div><span>用户选择模型<small>例如 DeepSeek、云端 Qwen 或本地 Qwen</small></span></div><div><span>Provider<small>服务提供方、服务地址、鉴权方式、可用模型列表</small></span></div><div><span>Model<small>模型 ID、上下文长度、输出上限、推理/图片能力</small></span></div><div><span>API Protocol<small>OpenAI Completions / Responses、Anthropic Messages、Google Generative AI</small></span></div><div><span class="hx-custom">LLM Adapter<small>将 Harness 的统一调用转成协议请求，并把流式返回转成统一事件</small></span></div><div><span>上游模型服务<small>云 API / 本地推理服务</small></span></div></div></figure>

| 概念 | 负责什么 | 举例 |
| --- | --- | --- |
| Provider | 请求应该发给谁、如何鉴权 | DeepSeek 服务、某个 OpenAI 兼容网关、本机 Ollama |
| Model | 请求使用哪个模型及其能力 | 具体模型 ID、contextWindow、reasoning、input |
| API Protocol | 请求体和流式响应遵循什么格式 | openai-completions、anthropic-messages |
| Adapter | 在 Harness 内部屏蔽底层格式差异 | PiAiAdapter |

注意，**模型名称不等于协议，Provider 也不等于协议**。两个不同供应商可以使用相同的 OpenAI 兼容 API，一个供应商的不同模型也可能需要不同的协议。

如果把模型直接写死在 Agent Loop 中：

```typescript
// 反例：产品逻辑与模型 SDK 耦合
if (modelName === 'deepseek') {
  return runDeepSeek(messages);
}
if (modelName === 'qwen') {
  return runQwen(messages);
}
// 每新增一个模型，都要修改 Agent Loop
```

这套代码很快就会变得难以维护。还记得之前学习的 DSH LLM Adapter 吗？Agent Loop 并不应该关心一段推理究竟是由哪家的 HTTP 接口完成的。

LobsterAI 的设计是：**产品层管理模型配置，Harness 提供统一的 LLM 服务，Model Bridge 将两者连接起来。**

---

## 二、LobsterAI 的模型接入整体架构

<figure class="hx"><figcaption>LobsterAI 与 DSH 的模型接入架构</figcaption><div class="hx-map"><div><span>LobsterAI Renderer<small>模型设置、聊天模型选择</small></span></div><div><span>Electron Main<small>SQLite 配置 / Session / 凭据与授权</small></span></div><div><span class="hx-custom">dshProviderSync.ts<small>把产品配置翻译成 DSH Provider Payload</small></span></div><div><span class="hx-custom">dshBootstrap.ts / dshHostManager.ts<small>同步配置 → Host RPC syncProviders</small></span></div><div><span>DSH 进程 · ops-rpc.mjs<small>把 RPC action 分发至 Model Bridge</small></span></div><div><span class="hx-custom">model-bridge.mjs<small>内存模型 Profiles、Keys、Aliases、Adapter 注册</small></span></div><div><span>Cordis ctx.llm<small>统一模型服务、Middleware、Adapter 路由</small></span></div><div><span>DSH PiAiAdapter<small>统一模型调用、消息与流式事件转换</small></span></div><div><span>pi-ai 协议工厂<small>OpenAI Completions / Responses / Anthropic / Google</small></span><span>pi-ai 内置目录<small>复用目录 Provider 独有的请求逻辑</small></span></div><div><span>云端 API</span><span>本地模型服务</span><span>LobsterAI 鉴权代理</span></div></div></figure>

本课最重要的四个文件：

| 文件 | 职责 |
| --- | --- |
| `dshProviderSync.ts` | 配置翻译：把 LobsterAI Provider / Model 转为 DSH Payload |
| `model-bridge.mjs` | Cordis 插件：注册 Adapter、管理模型 Profiles、挂载 llm Hook |
| `model-bridge-helpers.mjs` | 协议分发、推理配置、上下文预检、请求兼容处理 |
| `dshRuntimeAdapter.ts` | 会话级模型及推理等级选择、上下文窗口绑定 |

第一课中 Cordis Patch 最关键的能力之一就是在 Runtime 中插入自定义插件。Model Bridge 正是一个实际案例。

```yaml
    - id: lobster-model-bridge
      name: './plugins/model-bridge.mjs'
```

[cordis.patch.yml · L251–252](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L251-L252)。Model Bridge 的插件入口也非常简单：

```javascript
export const name = 'lobster-model-bridge';
export const inject = ['llm'];
```

它依赖 DSH 已经提供的 `llm` 服务，而不是创建第二套独立的 LLM Runtime。这也是理解 Cordis DI 的一个很好的例子。

从两个方向看这套架构：

- **控制面（Control Plane）**：用户修改设置 → 转换配置 → RPC → 热注册 Provider。
- **数据面（Data Plane）**：Agent 发起 LLM 请求 → 解析路由 → Adapter → 上游 HTTP Stream → DSH 流式事件。

二者分开意味着，添加一个模型通常不需要修改 Agent Loop，也不需要把模型凭据与 Agent 核心代码耦合起来。

---

## 三、第一部分：Provider 配置如何从 LobsterAI 传到 DSH？

### 3.1 dshProviderSync.ts 是一个纯配置翻译器

打开 [dshProviderSync.ts · buildDshProvidersPayload](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshProviderSync.ts#L383-L671)。

文件开头明确说明：它将 LobsterAI 的 SQLite Provider 配置转换为宿主 Bundle 消费的内存 Payload，不依赖 Electron。这种做法有一个很明显的好处：配置翻译逻辑可以直接进行单元测试，不需要启动桌面应用或真正调用模型。

其返回结构是：

```typescript
export function buildDshProvidersPayload(options: BuildDshProvidersOptions): {
  providers: DshHostProviderSpec[];
  virtualAliases: Record<string, { provider: string; model: string }>;
} {
  const specs: DshHostProviderSpec[] = [];
  const specsById = new Map<string, DshHostProviderSpec>();
  const proxyUrl = options.modelAuthProxyUrl?.replace(/\/+$/, '') || '';
```

这里的 `providers` 是真正需要注册的提供方配置，而 `virtualAliases` 是逻辑模型名称到具体 Provider / Model 的映射。

比如我们在 LobsterAI 的模型设置中增加了一个本机 OpenAI 兼容模型。下面是教学示意：假设这一模型的真实服务窗口为 32,768，输出上限为 4,096（实际取值应由模型和推理服务配置决定）。

```javascript
const productConfig = {
  "custom-local": {
    enabled: true,
    baseUrl: "http://127.0.0.1:11434/v1",
    apiFormat: "openai",
    models: [{
      id: "qwen3:30b",
      name: "本地 Qwen",
      contextWindow: 32768,
      maxTokens: 4096,
      supportsImage: false
    }]
  }
};
```

经过翻译器后，发送的是类似下面的结构（示意，省略实际兼容字段及模型运行画像，实际 route ID 以 canonicalizeDshProviderId 的返回值为准）。

```javascript
{
  providers: [{
    id: "custom-local",
    displayName: "custom-local",
    api: "openai-completions",
    baseURL: "http://127.0.0.1:11434/v1",
    models: [{
      id: "qwen3:30b",
      name: "本地 Qwen",
      contextWindow: 32768,
      maxTokens: 4096,
      input: ["text"]
    }]
  }],
  virtualAliases: {}
}
```

你可以看到，产品里的 `apiFormat`、`baseUrl`、`supportsImage` 等概念，并不是原样交给 DSH，而是被规范化成 DSH / pi-ai 能理解的数据结构。

### 3.2 第一步：规范化 Provider ID 并过滤无效配置

```typescript
  for (const [rawKey, cfg] of Object.entries(options.providers ?? {})) {
    if (!cfg || cfg.enabled === false) continue;
    const rawId = rawKey.trim();
    if (!rawId) continue;

    const providerId = canonicalizeDshProviderId(rawId);
    if (!providerId) continue;

    // Avoid clashing with DSH's reserved built-in deepseek-official route.
    const routeId = providerId === 'deepseek-official' ? 'lobster-deepseek' : providerId;
```

为什么原生 `deepseek-official` 要被映射为 `lobster-deepseek`？

因为 Cordis 中的不同插件可能分别注册自己的 Adapter，而 DSH 自己已经存在预留的 `deepseek-official` 路由。如果直接占用同名 route，就会产生所有权冲突。模型的实际名称不必因此改变，变化的是 Harness 内部的 Provider 路由标识。

Provider ID 实际上属于统一路由表的命名空间。

这让我们看到，**复用插件化 Harness 不仅要做功能集成，还要处理插件之间的资源命名和所有权问题。**

### 3.3 第二步：确定协议和真实请求地址

```typescript
function mapApiFormat(
  providerId: string,
  apiFormat: string | undefined,
): NonNullable<DshHostProviderSpec['api']> {
  const fmt = (apiFormat ?? '').trim().toLowerCase();
  if (fmt === 'anthropic' || fmt === 'anthropic-messages') return 'anthropic-messages';
  if (fmt === 'openai-responses' || fmt === 'responses') return 'openai-responses';
  if (fmt === 'gemini' || fmt === 'google' || fmt === 'google-generative-ai') {
    return 'google-generative-ai';
  }
  if (providerId === ProviderName.Anthropic) return 'anthropic-messages';
  if (providerId === OpenClawProviderId.Google || providerId === ProviderName.Gemini) {
    return 'google-generative-ai';
  }
  return 'openai-completions';
}
```

这段代码没有去判断具体模型是 Qwen 还是 DeepSeek，而是先解析配置所声明的 API 格式，再按 Provider 进行默认映射。

<figure class="hx"><figcaption>API Format 如何映射成底层协议</figcaption><div class="hx-map"><div><span>LobsterAI apiFormat / Provider</span></div><div><span>anthropic → anthropic-messages</span><span>responses → openai-responses</span><span>gemini / google → google-generative-ai</span></div><div><span>如果没有命中显式格式，再检查 Provider 默认协议</span></div><div><span>其余情况 → openai-completions</span></div><div><span>Model 级别也可提供协议覆盖<small>最终协议由翻译和 Bridge 共同解析</small></span></div></div></figure>

实际项目还存在鉴权代理与目录 Provider 这两类路线：

```typescript
    const api = isCatalogRouted
      ? undefined
      : isCodexOAuth
        ? OpenClawApi.OpenAIResponses
        : mapApiFormat(providerId, cfg.apiFormat);

    const rawBaseURL = usesProxy
      ? `${proxyUrl}/v1/${encodeURIComponent(proxySegment!)}`
      : (cfg.baseUrl?.trim().replace(/\/+$/, '') || defaultBaseUrlForProvider(providerId));
```

例如 OAuth 登录类型的 OpenAI Codex 路线会选择 Responses 协议。某些目录型 Provider 没有显式指定 API，这时 Bridge 可以直接复用 pi-ai 内置 Provider 的实现，而不是强行转换成 OpenAI Completions。

URL 也需要经过规范化：Anthropic Messages SDK 与 OpenAI 兼容 SDK 拼接 endpoint 的方式不同。翻译器会针对协议处理尾部 `/v1` 或具体 endpoint 后缀，避免拼出错误地址（[dshProviderSync.ts · L430–447](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshProviderSync.ts#L430-L447)）。

### 3.4 第三步：决定鉴权方式与兼容性

```typescript
    const apiKey = usesProxy
      ? (options.modelAuthProxySecret || 'lobsterai-local-proxy')
      : (cfg.apiKey?.trim() || undefined);

    // Skip non-local remote providers that have neither an API key nor a proxy.
    const isLoopback = Boolean(baseURL) && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(baseURL!);
    if (!apiKey && !isLoopback) continue;
```

理解这里的三个分支：

| 类型 | Payload 使用的 Key | 请求路由 |
| --- | --- | --- |
| 普通 API Key 供应商 | 用户配置的 API Key | 供应商的 URL |
| 由本地鉴权代理接管的供应商 | 代理密钥或占位值 | 本机代理再转发 |
| 无需 Key 的本机兼容服务 | 可以不提供 Key | 127.0.0.1 / localhost |
| 非环回、无代理也没有 Key | 配置被跳过 | 不会注册 |

特别注意：代码中对无 Key 的判断是环回地址，而不是泛指所有“局域网地址”。所以 `192.168.x.x`、Tailscale 地址并不自动被当成允许空 Key 的本地服务。

Provider 级别如果走鉴权代理，翻译器还避免把代理的 Key 发送到由某个 Model 配置的任意覆盖 URL；它只对不走代理的模型使用普通端点覆盖，对特定 Anthropic 套餐代理另有专门处理（[dshProviderSync.ts · L455–475](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshProviderSync.ts#L455-L475)）。

另外，不同 OpenAI 兼容服务往往不是 100% 兼容。真实源码会针对非官方 OpenAI endpoint 关闭某些默认功能：

```typescript
    if (api === OpenClawApi.OpenAICompletions && baseURL) {
      if (!isNativeOpenAIEndpoint(baseURL)) {
        // pi-ai auto-enables supportsDeveloperRole and supportsStore for any
        // openai-completions URL outside its small built-in non-standard list.
        // Reasoning models then send system prompts with `role: "developer"`,
        // which OpenAI-compatible gateways (including lobsterai-server / Qwen /
        // custom proxies) reject.
        compat.supportsDeveloperRole = false;
        compat.supportsStore = false;
      }
      // Kimi / Moonshot thinking compatibility in OpenAI-compat mode.
      if (isMoonshotFamilyProvider(providerId)) {
        compat.requiresReasoningContentOnAssistantMessages = true;
      }
    }
```

例如某些网关不接受 `developer` role 或 `store` 字段，而 Kimi / Moonshot 某些场景需要将历史 assistant reasoning content 回放。**兼容性不是模型名字的一个简单 if-else，而是模型调用契约的一部分。**

<figure class="hx"><figcaption>同一套 Agent 如何选择不同接入路线</figcaption><section data-scenarios="[[&quot;DeepSeek 云 API&quot;,[&quot;产品配置｜选择 API Key、模型 ID 与服务地址。&quot;,&quot;配置翻译｜规范化 Provider ID，选择 API Protocol 与能力字段。&quot;,&quot;桥接注册｜将 Provider 和模型元数据注册到 DSH llm 服务。&quot;,&quot;执行｜PiAiAdapter 调用对应协议，携带真实供应商凭据。&quot;]],[&quot;本机 Ollama&quot;,[&quot;产品配置｜环回地址 http://127.0.0.1:11434/v1，OpenAI 兼容格式。&quot;,&quot;配置翻译｜识别为环回地址，允许没有 API Key。&quot;,&quot;桥接注册｜Adapter 对缺失 Key 的环回服务可以使用本地占位值。&quot;,&quot;执行｜HTTP 请求抵达本机 Ollama；Agent 工具仍在桌面端执行。&quot;]],[&quot;鉴权代理&quot;,[&quot;产品配置｜使用由 LobsterAI 接管鉴权的供应商。&quot;,&quot;配置翻译｜选择代理路径、协议与代理凭据。&quot;,&quot;桥接注册｜Model Bridge 注册路由并准备特定代理请求头。&quot;,&quot;执行｜模型请求先到本机代理，再由代理完成相应鉴权与上游转发。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同一套 Agent 如何选择不同接入路线</b><div class="hx-buttons"><button type="button">DeepSeek 云 API</button><button type="button">本机 Ollama</button><button type="button">鉴权代理</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 3.5 第四步：构建 Model 能力声明

真实的 `DshHostProviderModelSpec` 包含以下重要字段（[dshProviderSync.ts · L573–601](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshProviderSync.ts#L573-L601)）。

| 字段 | 含义 | 为什么重要 |
| --- | --- | --- |
| id / name | 模型 ID 与名称 | ID 用于真实请求，name 用于展示 |
| api / baseURL | 可选模型级协议与地址 | 同一 Provider 可能有不同模型路由 |
| contextWindow | 模型声明的总窗口 | 指导历史消息、工具 Schema 等预算 |
| maxTokens / defaultMaxTokens | 输出上限 / 默认输出预算 | 避免把最大输出能力等同于每次都生成这么多 |
| contextWindows | 可选窗口方案 | 描述同一模型的不同窗口配置 |
| input | text / image | 决定是否可以接收多模态输入 |
| reasoning / thinkingLevelMap | 推理能力及等级映射 | 让界面选择可以转换为实际请求参数 |
| runtimeProfile / compat | 特定模型运行配置和兼容规则 | 处理供应商细微差异 |
| customParams | 自定义参数 | 在限定兼容规则下补充请求字段 |

这里特别值得学习的是：一个新的模型会面对两种完全不同的问题。

第一种是**模型可不可用**：地址、Key、协议、模型 ID 正确。

第二种是**模型该怎么用**：是否支持工具调用、图片、推理，窗口有多大，默认输出预算是多少，历史消息如何回放。

仅仅能够发送一条普通对话请求，并不代表它已经能够在 Agent 系统里稳定工作。

---

## 四、第二部分：Provider 热注册与 Cordis LLM 服务

### 4.1 从 Electron Main 到 DSH 进程

配置翻译完后，需要把 Payload 真正发送至 DSH。

在 [dshBootstrap.ts · syncAllConfig](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshBootstrap.ts#L1942-L1966) 中：

```typescript
      const providersPayload = buildDshProvidersPayload({
        providers: input.providers,
        modelAuthProxyUrl: input.modelAuthProxyUrl,
        modelAuthProxySecret: input.modelAuthProxySecret,
        virtualAliases: input.virtualAliases,
      });
```

随后的核心同步任务会调用 `this.hostManager.syncProviders(providersPayload)`。Host Manager 调用 `getClient().callOps(DshOpsAction.SyncProviders, payload)`，同时保存最近的 Payload，以便 Host 重新连接或重启时恢复配置（[dshHostManager.ts · L1089–1102](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1089-L1102)、[dshHostManager.ts · L1482–1489](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1482-L1489)）。

在 DSH Runtime 内部，RPC 插件收到 action 后，将它转交给 Model Bridge 提供的函数：

```javascript
          case 'syncProviders': {
            if (!state.syncProviders) {
              return jsonResponse({ ok: false, error: 'lobster-model-bridge is not active' }, 503);
            }
            const result = await state.syncProviders(payload);
            return jsonResponse({ ok: true, result });
          }
```

[ops-rpc.mjs · L414–420](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L414-L420)。如果 Model Bridge 插件尚未就绪，会返回错误，而不是默默地把配置丢掉。

<figure class="hx"><figcaption>模型配置热同步时序（控制面）</figcaption><div class="hx-map"><div><span>用户保存 Provider 配置</span></div><div><span>Main · buildDshProvidersPayload</span></div><div><span>Host Manager · callOps(SyncProviders)</span></div><div><span>DSH ops-rpc · state.syncProviders(payload)</span></div><div><span class="hx-custom">Model Bridge · 构建新 Profiles / Keys，检查路由归属</span></div><div><span>ctx.llm.registerAdapter / registration.replace</span></div><div><span>返回 registeredRoutes / skippedConflicts / modelCount</span></div></div></figure>

这里也是通信机制补充阅读中 Host RPC 的实际应用：本来属于 Main Process 的模型配置，通过 RPC 投影到 DSH 的内存服务中。

### 4.2 Model Bridge 并不重新实现 LLM Adapter

打开 [model-bridge.mjs · Adapter 的创建](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L575-L649)，会看到三个数据结构：

```javascript
  /** @type {Map<string, ReturnType<typeof buildResolvedProfile>>} */
  let currentProfiles = new Map();
  /** @type {Map<string, string>} */
  const apiKeys = new Map();
  /** @type {Map<string, { provider: string, model: string }>} */
  const virtualAliases = new Map();
  /** @type {((() => void) & { replace: (routes: string[]) => void }) | undefined} */
  let registration;
```

分别负责：

- `currentProfiles`：当前生效的 Provider / Model 配置。
- `apiKeys`：由宿主同步来的有效凭据。
- `virtualAliases`：逻辑模型到实际模型的路由表。
- `registration`：Cordis LLM Adapter 的注册句柄。

接下来，LobsterAI 使用 DSH 对外提供的 `PiAiAdapter`。为了便于阅读，下面是真实构造参数的简化摘录（省略附件、请求头和回放回调）。

```javascript
const adapter = new PiAiAdapter({
  profiles: () => currentProfiles,
  resolveApiKey: async (provider) => {
    // 按 provider 查询同步进来的内存凭据
    // 环回服务允许本地占位值
    // 其余缺少凭据的情况，抛出 MISSING_CREDENTIAL
  },
  auth: emptyAuth,
  // 真实代码还有 prepareHeaders、resolveAttachments 等
});
```

注意 `profiles: () => currentProfiles` 这个设计。

如果传入的是一个固定的旧 Map，那么修改配置后，Adapter 可能还在使用旧的 Provider 列表。用一个取值函数，Adapter 可以读取当前快照。

这也是 Dependency Injection 的一种实际使用：**Adapter 依赖 Profile 查询能力，而不依赖具体的桌面产品存储。**

### 4.3 真正的热更新：先构建新快照，再替换路由

```javascript
  state.syncProviders = async (payload) => {
    const body = payload && typeof payload === 'object' ? payload : {};
    const providersList = Array.isArray(body.providers) ? body.providers : [];
    const { protocols, getBuiltinModel, catalogProviders } = await loadPiAiRuntime();

    const nextProfiles = new Map();
    const nextKeys = new Map();
    const existingProviders = new Set(ctx.llm.listProviders().map((p) => p.id));
    const ownedRoutes = new Set(currentProfiles.keys());

    const skippedConflicts = [];
    for (const entry of providersList) {
      if (!entry || typeof entry !== 'object') continue;
      const id = canonicalizeProviderId(String(entry.id || ''));
      if (!id) continue;
      // Never collide with an adapter owned by another plugin (e.g. deepseek-official).
      if (existingProviders.has(id) && !ownedRoutes.has(id)) {
        skippedConflicts.push(id);
        continue;
      }
      const resolved = buildResolvedProfile(
        { ...entry, id },
        protocols,
        getBuiltinModel,
        getRequestContext,
        ctx,
        state,
        catalogProviders,
      );
      nextProfiles.set(id, resolved);
      if (typeof entry.apiKey === 'string' && entry.apiKey.length > 0) {
        nextKeys.set(id, entry.apiKey);
      }
    }
```

它先从 Payload 构建 `nextProfiles`、`nextKeys`，而不是一边读取设置，一边向当前 Map 增删模型。构建阶段还会跳过其他插件所有的同名 Provider（如 DSH 的原生 Adapter）。

所有新 Profile 构建完成后，更新别名及内存数据，并执行下列路由注册逻辑：

```javascript
    // Commit profiles & keys before registering routes so PiAiAdapter.providerInfo() sees them.
    currentProfiles = nextProfiles;
    apiKeys.clear();
    for (const [k, v] of nextKeys) apiKeys.set(k, v);
    state.resetWebSearchCooldown?.();
    ctx.emit('web/providers-changed');

    const routes = [...currentProfiles.keys()];
    if (routes.length === 0) {
      if (registration) {
        registration();
        registration = undefined;
      }
    } else if (!registration) {
      registration = ctx.llm.registerAdapter(routes, adapter);
    } else {
      registration.replace(routes);
    }

    return {
      registeredRoutes: routes,
      skippedConflicts,
      modelCount: [...currentProfiles.values()].reduce(
        (sum, p) => sum + p.piProvider.getModels().length,
        0,
      ),
    };
```

[model-bridge.mjs · L905–985](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L905-L985)

这段逻辑很关键：

| 场景 | 行为 |
| --- | --- |
| 第一次有效同步 | registerAdapter(routes, adapter) |
| 用户修改 Provider 或模型 | 更新 Profiles / Keys，registration.replace(routes) |
| Payload 未包含此前的 Provider | 新快照不再包含该 Provider，删除对应路由 |
| 所有 LobsterAI 路由都为空 | 调用 registration() 注销本插件的 Adapter |
| 路由已经属于其他插件 | skippedConflicts 记录冲突，不接管其路由 |

这里的 Payload 具有**完整快照**语义，而不是单条增量修改语义。若宿主同步时只提供一个 Provider，就可能让其他 LobsterAI 负责的 Provider 消失。

也不要将其理解为“对正在运行的所有请求做数据库式原子事务”。代码先离线构建 Profiles，再同步提交内存数据和注册表；正在进行的流、外部 SDK 和跨进程失败仍需分别处理。

<figure class="hx"><figcaption>Provider 热注册与路由所有权</figcaption><section data-scenarios="[[&quot;新增和删除&quot;,[&quot;初始状态｜DSH 已有原生 deepseek-official；LobsterAI 当前没有 route。&quot;,&quot;第一次同步｜Payload 包含 local-qwen，构建快照，再通过 registerAdapter 注册。&quot;,&quot;第二次同步｜Payload 包含 local-qwen 和 cloud-a；registration.replace 替换路由集合。&quot;,&quot;第三次同步｜Payload 只有 cloud-a；local-qwen 从当前快照和 LobsterAI 路由中移除。&quot;,&quot;清空配置｜Payload providers 为空，注销本插件注册句柄；原生 Adapter 不受影响。&quot;]],[&quot;同名路由冲突&quot;,[&quot;初始状态｜另一个插件拥有 route deepseek-official。&quot;,&quot;收到配置｜Main 一般会先将该预留 ID 改为 lobster-deepseek；此演示假设直接收到冲突 ID。&quot;,&quot;冲突检查｜existingProviders.has(id) 为真，ownedRoutes.has(id) 为假。&quot;,&quot;结果｜跳过该项并返回 skippedConflicts；不夺取其他插件的路由。&quot;]],[&quot;构建阶段失败&quot;,[&quot;初始状态｜旧快照已注册 local-qwen。&quot;,&quot;收到配置｜新配置使用不受支持的 API 协议。&quot;,&quot;构建新快照｜buildResolvedProfile 在提交前抛出错误。&quot;,&quot;结果｜这次构建没有执行后续快照替换；宿主需要处理同步失败。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · Provider 热注册与路由所有权</b><div class="hx-buttons"><button type="button">新增和删除</button><button type="button">同名路由冲突</button><button type="button">构建阶段失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 4.4 Credential 与 Profile 的分离

Model Bridge 插件头部说明：Provider 和模型直接在内存中注册，从而避免把 API Key 写入用户的 `cordis.patch.yml` 或 `.credentials.yaml`。

真实的 `resolveApiKey` 先查询内存 Map，环回地址可以使用 `lobsterai-local-proxy` 占位值，否则抛出 `MISSING_CREDENTIAL`（[model-bridge.mjs · L597–614](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L597-L614)）。

这句话的边界也要理解：它并不意味着 LobsterAI 的产品设置从不持久化，或者所有凭据永远不会出现在磁盘上。这里只说明 Model Bridge 不通过重写 DSH 配置文件完成每次模型同步。

插件销毁时，Cordis 的 effect 会注销 Adapter，并清除宿主状态中的相关函数：

```javascript
  ctx.effect(() => () => {
    if (registration) {
      registration();
      registration = undefined;
    }
    state.syncProviders = null;
    state.listCatalogModels = null;
    state.testProviderConnection = null;
    state.getProviderAuth = null;
    state.workbenchModelSource = null;
    state.resolveSessionModelWindow = null;
    state.pluginsReady.modelBridge = false;
  }, 'lobster-model-bridge cleanup');
```

第一课学习的 Cordis 生命周期，这里可以直接看到：资源注册与资源回收成对出现。

---

## 五、第三部分：一个 PiAiAdapter 怎样调用多种模型？

我们已经知道了 Model Bridge 如何把 Provider 注册到 DSH。那么，Agent 真正调用模型时如何知道应使用哪个 SDK？

### 5.1 pi-ai 提供协议工厂和内置 Provider 目录

[model-bridge.mjs · loadPiAiRuntime](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L90-L133) 使用动态 import 懒加载 pi-ai 四种 API 协议工厂，以及其内置 Provider / Model Catalog。

真实代码返回的协议表中包含：

```javascript
      return {
        protocols: {
          'openai-completions': openAICompletionsApi,
          'openai-responses': openAIResponsesApi,
          'anthropic-messages': anthropicMessagesApi,
          'google-generative-ai': googleGenerativeAIApi,
        },
        getBuiltinModel: typeof catalogModule?.getBuiltinModel === 'function'
          ? catalogModule.getBuiltinModel
          : undefined,
        getBuiltinModels,
        catalogProviders,
      };
```

你可以把它理解成一个工厂注册表，而不是“一个模型对应一套 Agent”。

对于自定义 Provider，Model Bridge 会从配置解析出一个 `piProvider` 对象，提供：

- `getModels()`：列出模型及相关能力。
- `stream()`：发起流式模型调用。
- `streamSimple()`：使用 pi-ai 的简化流式接口。
- `auth`：模型服务所使用的鉴权描述。

```javascript
  const displayBaseUrl = spec.baseURL ?? spec.catalogProvider?.baseUrl;
  return {
    id: spec.provider,
    name: spec.displayName,
    ...(displayBaseUrl ? { baseUrl: displayBaseUrl } : {}),
    auth: {
      apiKey: {
        name: spec.displayName,
        resolve: ({ credential }) => Promise.resolve({
          auth: credential?.key === undefined ? {} : { apiKey: credential.key },
          source: spec.displayName,
        }),
      },
    },
    getModels: () => spec.models,
    stream: (model, context, options) => invokeStream('stream', model, context, options),
    streamSimple: (model, context, options) => invokeStream('streamSimple', model, context, options),
  };
```

[model-bridge.mjs · L167–246](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L167-L246)

这里有两层适配，容易混淆：

<figure class="hx"><figcaption>DSH 与 pi-ai 的两层适配</figcaption><div class="hx-map"><div><span>DSH Agent Loop<small>统一的 messages / tools / options</small></span></div><div><span>ctx.llm.stream<small>按 provider/model 路由</small></span></div><div><span>PiAiAdapter（DSH）<small>统一 DSH 调用接口、消息与 StreamChunks</small></span></div><div><span class="hx-custom">LobsterAI piProvider<small>选择实际 Model 与协议、调整 options 与兼容参数</small></span></div><div><span>OpenAI Completions</span><span>OpenAI Responses</span><span>Anthropic Messages</span><span>Google Generative AI / Catalog</span></div><div><span>模型服务<small>其自身的流式响应</small></span></div></div></figure>

PiAiAdapter 属于 DSH 的 LLM 适配层，底层 pi-ai 则提供模型和协议实现。**两者并不是 Pi Agent 的整个 Agent Loop。** LobsterAI 复用的是 pi-ai 的 LLM 层与 DSH 已有的适配器，并继续使用 DSH 自身的 Agent Loop、Session 和 Tool Runtime。

### 5.2 按模型的协议选择实际 API 工厂

真正的分发逻辑位于 [model-bridge-helpers.mjs · dispatchProviderStream](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1905-L1953)。

如果 Provider 由 pi-ai 内置目录接管，并且未声明显式 Provider API，就直接调用目录 Provider 的 `stream / streamSimple`，保留其自己特殊的请求逻辑。

否则，从模型或 Provider 配置得到 `targetApi`，再通过 Map 查找对应工厂：

```javascript
    const rawTargetApi = typeof model?.api === 'string' && model.api.trim().length > 0
      ? model.api.trim()
      : spec.api;
    const targetApi = protocols[rawTargetApi] ? rawTargetApi : normalizeProtocol(rawTargetApi);
    apiImpl = apiImplCache.get(targetApi);
    if (!apiImpl) {
      const factory = protocols[targetApi];
      if (!factory) {
        throw new Error(
          `lobster-model-bridge: unsupported protocol "${targetApi}" for model "${spec.provider}/${String(model?.id ?? 'unknown')}"`,
        );
      }
      apiImpl = factory();
      apiImplCache.set(targetApi, apiImpl);
    }
```

这一段是标准的策略模式加惰性初始化：

1. Model 可以覆盖 Provider 默认协议。
2. 相同协议的实现可通过 cache 复用。
3. 未知协议不应该静默发送，而是抛出明确错误。
4. 后续由 `invokeModelApiStream` 负责应用特定模型请求兼容规则。

也就是说，新接入一个遵循现有 OpenAI 兼容协议的模型，通常只需要新增配置。新接入一种真正不同的 wire protocol，才需要引入新的协议实现。

### 5.3 Catalog 的作用：配置和默认元数据结合

Model Bridge 构建 Profile 时，会尝试从 pi-ai 内置目录查找已有模型。Context Window、Max Tokens、模型 API 等字段可以使用目录里的信息。

```javascript
    const catalogContextWindow = Number.isInteger(catalogModel?.contextWindow) && catalogModel.contextWindow > 0
      ? catalogModel.contextWindow
      : undefined;
    const catalogMaxTokens = Number.isInteger(catalogModel?.maxTokens) && catalogModel.maxTokens > 0
      ? catalogModel.maxTokens
      : undefined;
    const contextWindow = Number.isInteger(rawModel.contextWindow) && rawModel.contextWindow > 0
      ? rawModel.contextWindow
      : (catalogContextWindow ?? defaultContextWindow);
    const rawMaxTokens = Number.isInteger(rawModel.maxTokens) && rawModel.maxTokens > 0
      ? rawModel.maxTokens
      : (catalogMaxTokens ?? defaultMaxTokens);
    const maxTokens = Math.min(rawMaxTokens, contextWindow);
```

优先级可以概括为：**已声明的有效模型配置 → 匹配的 Catalog 信息 → Bridge 默认值**。

源码中的 fallback 是 `DEFAULT_CONTEXT_WINDOW = 200_000` 和 `DEFAULT_MAX_TOKENS = 16_384`（[model-bridge.mjs · L62–67](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L62-L67)）。这仅仅是缺少有效配置时的默认值，绝不表示所有自定义模型真的支持 200K 上下文。

对于本地 Ollama 模型，尤其不能依靠这个 fallback 推断实际能力。必须根据模型、Ollama 的运行参数、显存和任务需求进行合理设置。

---

## 六、第四部分：模型选择不是全局变量，而是 Session 状态

现在考虑一个更实际的需求：用户同时打开两段聊天。

- 会话 A 使用本地 Qwen 做代码理解。
- 会话 B 使用云端模型做复杂投研。
- 用户把会话 A 切换成另外一个模型时，不希望把 B 的设置一起修改。

因此，**Provider 注册是整个 Runtime 的共享能力，模型选择是 Session 级状态，推理和预算还有请求级状态。**

<figure class="hx"><figcaption>Runtime / Session / Request 三层模型状态</figcaption><div class="hx-map"><div><span>Runtime Shared<small>已注册 Provider、Model Profiles、Key、Aliases</small></span></div><div><span>Session A<small>provider/model、thinkingLevel、contextWindow</small></span><span>Session B<small>另一组选择和窗口</small></span></div><div><span>Request A1<small>本轮消息、Tools、purpose、有效推理等级</small></span><span>Request B1<small>本轮消息、Tools、purpose、有效推理等级</small></span></div><div><span>同一个 ctx.llm / PiAiAdapter<small>依据每次请求对应的 route 分发</small></span></div></div></figure>

### 6.1 会话选择如何交给 DSH？

在 `dshRuntimeAdapter.ts` 中，开始新的会话轮次时会先解析目标模型：

```typescript
      // Resolve the target model before registering usage context so preset /
      // resolvedModelId headers and DSH selectModel stay completely aligned.
      const modelSelection = this.resolveModelSelection
        ? await this.resolveModelSelection(sessionId, session.modelOverride)
        : (session.modelOverride ? parseProviderModelRef(session.modelOverride) : null);
      if (abortController.signal.aborted) return;
```

随后构造与当前请求对应的会话上下文，绑定 `contextWindowSelection`、`contextWindowOverride`，并确保 DSH Session 选择已解析的模型和对应的 reasoning effort（[dshRuntimeAdapter.ts · L4420–4449](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4420-L4449)）。

这里的关键方法是 `selectModelWithReasoningFallback`：

```typescript
async function selectModelWithReasoningFallback(
  client: Pick<DshTypertClient, 'selectModel'>,
  params: { sessionId: string; provider: string; model: string; reasoningEffort?: string },
  checkAccess?: () => void,
): Promise<void> {
  const provider = canonicalizeDshProviderId(params.provider);
  const effort = normalizeDshReasoningEffort(params.reasoningEffort);
  try {
    checkAccess?.();
    await client.selectModel({
      sessionId: params.sessionId,
      provider,
      model: params.model,
      ...(effort ? { reasoningEffort: effort } : {}),
    });
  } catch (error) {
    if (!effort || isDshTransportError(error) || !/reasoning|effort/i.test(String(error))) throw error;
    // Retry without reasoningEffort when the target model does not declare
    // reasoning support or does not accept the requested effort level.
    console.warn(
      `[DshRuntimeAdapter] selectModel rejected reasoningEffort="${effort}" for ${provider}/${params.model}; retrying without reasoningEffort:`,
      error instanceof Error ? error.message : String(error),
    );
    checkAccess?.();
    await client.selectModel({
      sessionId: params.sessionId,
      provider,
      model: params.model,
    });
  }
```

第一次尝试会向 Typert Client 的 `selectModel` 提供 Provider、Model 和有效推理等级。只有当有推理等级且错误看起来与 reasoning / effort 有关、并非传输错误时，才会尝试去掉 reasoningEffort 再选择一次。

所以这不是“遇到任何错误就重试”，更不是“切换到其他模型”。

真实源码还会在检测到会话目标模型变化时清除之前缓存的上下文窗口选择（[dshRuntimeAdapter.ts · L4346–4360](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4346-L4360)），避免把旧模型的窗口误用于新模型。

### 6.2 虚拟模型别名：选择逻辑模型，调用具体模型

假设产品提供一个面向用户的“快速”模型入口，而真实上游随产品配置改变。用户不希望因为实际 model ID 改变，历史会话里的入口名称也必须改变。

Model Bridge 支持 `virtualAliases`。在 `llm/stream` 事件中，它会先查找 `provider/model` 全名，再查找裸 model 名：

```javascript
  ctx.on('llm/stream', (options, next) => {
    const aliasKey = `${options.provider}/${options.model}`;
    const target = virtualAliases.get(aliasKey) ?? virtualAliases.get(options.model);
    if (target && (target.provider !== options.provider || target.model !== options.model)) {
      return ctx.llm.stream({
        ...options,
        provider: target.provider,
        model: target.model,
      });
    }
```

[model-bridge.mjs · L842–895](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L842-L895)

如果命中另一个 route，就把 Provider / Model 改成真实目标，再走 `ctx.llm.stream`。这样别名与真实调用路径之间有一层路由间接性。

<figure class="hx"><figcaption>同一个会话，三种模型选择</figcaption><section data-scenarios="[[&quot;直接模型&quot;,[&quot;Session A｜选择 local-qwen/qwen3:30b。&quot;,&quot;绑定｜记录当前 Session 的窗口与推理配置。&quot;,&quot;selectModel｜把已解析 Provider 和 Model 提交给 DSH。&quot;,&quot;llm/stream｜未命中别名，继续 provider/model 的实际路由。&quot;]],[&quot;虚拟模型别名&quot;,[&quot;Session B｜选择逻辑入口 fast（教学别名）。&quot;,&quot;Alias Map｜fast → cloud-a/model-a（教学路由）。&quot;,&quot;llm/stream｜发现别名与实际目标不同，重新调用统一 LLM 服务。&quot;,&quot;真实请求｜PiAiAdapter 使用 cloud-a/model-a 的协议及凭据；Agent Loop 无需变化。&quot;]],[&quot;切换模型&quot;,[&quot;Session A｜原模型使用 32K 预算（假设）。&quot;,&quot;切换｜目标 provider/model 发生变化。&quot;,&quot;Runtime Adapter｜清除原模型相关的会话窗口缓存，重新绑定。&quot;,&quot;下一轮｜使用新模型对应的配置；Session B 的选择仍独立。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 同一个会话，三种模型选择</b><div class="hx-buttons"><button type="button">直接模型</button><button type="button">虚拟模型别名</button><button type="button">切换模型</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

工程上，构建别名表时应防止指向无效模型及循环别名。真实摘录展示的是路由转发逻辑，不能仅凭这一段就认为任意循环配置都已被防护。

---

## 七、第五部分：统一推理等级，为什么比一个 thinking: true 更复杂？

不同模型对于“思考”的支持可能差异巨大。有的接受等级，有的接受 token budget，有的只能关闭/开启，有的不能关闭，还有的模型不提供独立的推理设置。

因此，产品必须区分三个层次：

<figure class="hx"><figcaption>从界面思考等级到模型实际请求</figcaption><div class="hx-map"><div><span>用户界面 · Thinking Level<small>off / low / medium / high / max 等</small></span></div><div><span class="hx-custom">resolveDshReasoningEffort<small>模型专属 thinkingConfig / runtimeProfile 映射</small></span></div><div><span>DSH Session · reasoningEffort<small>统一的生成选项</small></span></div><div><span class="hx-custom">Model Bridge · Model Meta / thinkingLevelMap<small>根据能力和协议调整请求</small></span></div><div><span>标准模型参数</span><span>供应商特有参数</span><span>LobsterAI Server 版本化内部选项</span></div></div></figure>

### 7.1 产品层做统一映射

[dshProviderSync.ts · resolveDshReasoningEffort](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshProviderSync.ts#L200-L235)

这段代码先解析用户等级；如果缺失则根据模型声明的默认等级，或特殊模型 runtime profile 来确定。若存在具体 `thinkingConfig`，使用其中的等级映射；在普通分支，`max` 映射为 `xhigh`。

需要特别注意的是，源码也为具体的模型运行画像做了专门处理，因此不能将这一普通映射视作每一种模型的统一规则。

### 7.2 Model Bridge 还能做协议层转换

Bridge helper 的 `resolveModelThinkingLevelMap` 会先检查显式的 thinkingLevelMap，再考虑 thinkingConfig 派生的映射，之后参考 Catalog，最后才应用默认映射（[model-bridge-helpers.mjs · L687–716](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L687-L716)）。

对于声明支持 LobsterAI 版本化请求选项的模型，服务端代理还可以收到类似这样的内部结构：

```javascript
export function applyLobsterAIRequestOptions(payload, thinkingLevel) {
  payload[LOBSTERAI_REQUEST_OPTIONS_FIELD] = {
    version: LOBSTERAI_REQUEST_OPTIONS_VERSION,
    thinking: {
      level: thinkingLevel,
    },
  };
  if (thinkingLevel === 'off') {
    delete payload.reasoning_effort;
    delete payload.reasoning;
  } else if (isDisabledReasoningEffortValue(payload.reasoning_effort)) {
    delete payload.reasoning_effort;
  }
}
```

[model-bridge-helpers.mjs · L1524–1582](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1524-L1582)

`lobsterai_options` 是内部协议的一部分，由对应的服务端处理，不应假设普通第三方 API 认识这个字段。显式 `off` 和 `undefined` 也不相同：前者表示用户希望关闭思考（若模型允许），后者表示没有提供显式等级。

<figure class="hx"><figcaption>推理等级为什么需要映射</figcaption><section data-scenarios="[[&quot;标准等级模型&quot;,[&quot;UI｜用户选择 max。&quot;,&quot;配置翻译｜假设该模型没有特殊画像或 thinkingConfig；普通分支将 max 映射为 xhigh。&quot;,&quot;Session｜selectModel 携带解析后的 reasoningEffort。&quot;,&quot;协议层｜依据模型映射与能力发送它支持的参数。&quot;]],[&quot;不支持该等级&quot;,[&quot;UI｜用户选了一个当前模型不接受的推理等级。&quot;,&quot;selectModel｜DSH 返回与 reasoning/effort 相关的拒绝。&quot;,&quot;回退｜Runtime Adapter 尝试不传 reasoningEffort；网络错误不属于这一回退路径。&quot;,&quot;结果｜如果第二次也失败，错误继续向上抛出；不会伪造成功。&quot;]],[&quot;明确关闭 vs 未设置&quot;,[&quot;UI｜off 是明确请求；未选择不等于 off。&quot;,&quot;Bridge｜在 stream 包装中保留原始 reasoningEffort。&quot;,&quot;版本化内部协议｜支持该能力的套餐路线可以明确传 thinking.level=off，并清理冲突字段。&quot;,&quot;上游｜实际是否允许关闭还取决于该模型及服务定义。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 推理等级为什么需要映射</b><div class="hx-buttons"><button type="button">标准等级模型</button><button type="button">不支持该等级</button><button type="button">明确关闭 vs 未设置</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 7.3 为什么这里会用 AsyncLocalStorage？

你学习 Node.js AsyncIterator 时，已经知道流式请求可能是惰性启动的。构造 stream 对象时，不一定立即开始网络请求，而是消费者真正迭代后才执行。

问题在于：如果有两个会话或排队的请求同时运行，直接依靠一个全局变量记录“当前会话 ID / 推理等级 / Trace ID”，可能在真正发起 HTTP 请求之前被另一轮覆盖。

真实实现创建了每个异步请求的上下文存储：

```javascript
  const requestContextStorage = new AsyncLocalStorage();
  const getRequestContext = () => requestContextStorage.getStore();
  // A queued turn can replace the live binding before a lazy provider stream
  // prepares its headers. Keep attribution tied to the original stream.
  const captureBinding = sid => {
    const bound = sid ? resolveSessionContext(ctx, state, sid) : undefined;
    return bound && {
      coworkSessionId: bound.coworkSessionId, dshSessionId: bound.dshSessionId, traceId: bound.traceId,
      externalTurnActive: bound.externalTurnActive, externalTurnUserText: bound.externalTurnUserText,
      externalTurnTraceId: bound.externalTurnTraceId,
    };
  };
```

随后包装 `adapter.stream` 和 prepared call 的 `stream`，在请求上下文内迭代异步流（[model-bridge.mjs · L660–675](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L660-L675)、[model-bridge.mjs · L771–791](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L771-L791)）。

<figure class="hx"><figcaption>异步流的请求上下文隔离</figcaption><div class="hx-map"><div><span>请求 A<small>session A / effort low / trace A</small></span><span>请求 B<small>session B / effort high / trace B</small></span></div><div><span>AsyncLocalStorage · A</span><span>AsyncLocalStorage · B</span></div><div><span>共享的 Adapter / Provider 实现</span></div><div><span>A 的请求头和流式数据归属 A</span><span>B 的请求头和流式数据归属 B</span></div></div></figure>

这不是给每个会话复制一套 Adapter，而是让共享 Adapter 在并发请求中仍能读取到正确的请求级上下文。特别是鉴权代理、用量记录和流式输出归属，不能只依赖一个可被覆盖的全局“当前会话”。

---

## 八、第六部分：Context Window 与请求预算

之前在 DSH 的 Context Engineering 课程中，我们讲过上下文管理为什么是 Harness 的核心能力。这一课继续往产品层看。

假设一个用户在设置页把模型窗口填成 128K，但实际 Ollama 只分配了 32K。或者实际模型支持 128K，用户想在某个会话中限制到 16K 以降低延迟和显存压力。

窗口不是简单的一个数字，而是多个约束的组合。

### 8.1 区分四种预算

| 参数 | 含义 |
| --- | --- |
| contextWindow | 模型配置或目录声明的上下文总容量 |
| authorizedCeiling | Provider 同步配置中基础窗口与声明窗口方案的最大值 |
| sessionWindow | 当前会话实际采用的窗口，可能由会话选择覆盖 |
| maxTokens / defaultMaxTokens | 输出上限与默认的单次输出预算 |

真实 helper 按如下优先级计算会话窗口：

```javascript
export function resolveEffectiveContextWindow(model, selectionId, overrideTokens) {
  if (typeof overrideTokens === 'number' && Number.isInteger(overrideTokens) && overrideTokens > 0) {
    return overrideTokens;
  }
  if (typeof selectionId === 'string' && selectionId.trim().length > 0) {
    const trimmed = selectionId.trim();
    if (Array.isArray(model?.contextWindows)) {
      const matched = model.contextWindows.find(
        (entry) => entry && entry.id === trimmed && Number.isInteger(entry.contextWindow) && entry.contextWindow > 0,
      );
      if (matched) return matched.contextWindow;
    }
    const parsed = parseContextWindowSelectionTokens(trimmed);
    if (parsed !== undefined) return parsed;
  }
  return model.contextWindow;
}
```

[model-bridge-helpers.mjs · L781–821](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L781-L821)

显式正整数 override 优先，随后尝试 selection ID 对应的窗口方案或可解析数字，最后使用 model.contextWindow。Authorization Ceiling 本身是对 Provider 所声明的窗口方案求最大值，它和会话窗口是不同概念；这里的窗口解析函数本身并不把 override 简单截断到 ceiling。

在 `resolveSessionModelWindow` 中，Bridge 还会把默认输出预算和模型输出上限调整到当前会话窗口范围内。如果默认输出预算达到整个 sessionWindow，默认值会减到窗口的一半（[model-bridge.mjs · L704–742](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L704-L742)）。

<figure class="hx"><figcaption>从模型声明到本轮请求预算</figcaption><div class="hx-map"><div><span>Provider Model Spec<small>声明基础窗口、可选窗口、输出能力</small></span></div><div><span>Bridge · resolveSessionModelWindow<small>基础窗口 / authorizedCeiling</small></span></div><div><span class="hx-custom">会话绑定<small>contextWindowSelection / contextWindowOverride</small></span></div><div><span>实际 sessionWindow</span></div><div><span>估算输入<small>历史消息、系统上下文（已装配到消息时）、工具 Schema 等</small></span><span>输出预留<small>与 maxTokens、默认值、purpose、窗口大小有关</small></span></div><div><span>llm/stream 中执行预检<small>通过才进入上游调用</small></span></div></div></figure>

### 8.2 预检不是简单计算 maxTokens

在 `llm/stream` Hook 中，Model Bridge 在真正调用上游前执行预检：

```javascript
    const sid = options?.sessionId ?? getCurrentInitiatorSessionId(ctx);
    const win = resolveSessionModelWindow(options.provider, options.model, sid);
    if (win) {
      const preflight = evaluatePreflightContextBudget({
        options,
        contextWindow: win.sessionWindow,
        defaultMaxTokens: win.defaultMaxTokens,
      });
      if (!preflight.allowed) {
        ctx.logger.warn(
          `[LobsterAI:ModelBridge] preflight blocked "${win.provider}/${win.model}": ${preflight.message}`,
        );
        return createPreflightOverflowStream(preflight.message);
      }
```

[model-bridge-helpers.mjs · L1188–1236](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1188-L1236) 和 [model-bridge-helpers.mjs · L1259–1295](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1259-L1295) 给出了输入估算与输出预留算法。核心规则是：

```javascript
// 真实逻辑的核心关系（省略估算、错误返回等细节）
const totalEstimated =
  estimatedInputTokens + reservedOutputTokens;

const allowed = totalEstimated <= contextWindow;
```

这里的 `estimatedInputTokens` 包含已经拼装完成的 messages 和 tools，不是仅统计用户刚刚输入的那一句话。工具 Schema、历史工具结果等也会占用输入空间。

输出预留并不总是等于 maxTokens。当前版本正常请求会根据窗口容量、显式请求值或默认输出值确定预留上限：通用预留基线 8,192，较大窗口可以增加，另有约 20% 窗口的限制，小窗口也有相应保护。压缩请求另有专用分支。

我们用一组假设的估算量理解这一机制（普通用途、窗口 32,768、显式请求上限 4,096）。根据该版 helper，这组配置的预留为 4,096：

| 情况 | 估算输入 | 预留输出 | 总估算 | 结果 |
| --- | ---: | ---: | ---: | --- |
| 普通对话 | 8,000 | 4,096 | 12,096 | 通过 |
| 长历史与工具 | 27,000 | 4,096 | 31,096 | 通过 |
| 大量文档和工具结果 | 30,000 | 4,096 | 34,096 | 阻止 |

<figure class="hx"><figcaption>Context Window 预检演示（假设 Token 估算值）</figcaption><section data-scenarios="[[&quot;正常请求&quot;,[&quot;模型与会话｜sessionWindow = 32768，requestedMaxTokens = 4096。&quot;,&quot;装配请求｜输入估算 8000，包含历史消息和工具定义。&quot;,&quot;预算检查｜8000 + 4096 = 12096 ≤ 32768。&quot;,&quot;结果｜预检通过，可以继续向上游发起请求；真实服务仍可能因为其他原因失败。&quot;]],[&quot;输入过大&quot;,[&quot;模型与会话｜sessionWindow = 32768，requestedMaxTokens = 4096。&quot;,&quot;装配请求｜历史与工具结果增加，输入估算达到 30000。&quot;,&quot;预算检查｜30000 + 4096 = 34096，超过窗口 1328。&quot;,&quot;结果｜Bridge 返回 overflow stream，不直接派发该请求；由上层策略决定如何恢复。&quot;]],[&quot;缩小会话窗口&quot;,[&quot;会话覆盖｜用户把有效窗口调整为 16384；显式输出上限仍为 4096。&quot;,&quot;预留算法｜窗口的 20% 向下取整为 3276，因此预留为 3276。&quot;,&quot;预算检查｜假定输入仍是 14000，14000 + 3276 = 17276。&quot;,&quot;结果｜超出会话窗口 892，预检阻止；这不表示底层模型只支持 16K。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · Context Window 预检演示（假设 Token 估算值）</b><div class="hx-buttons"><button type="button">正常请求</button><button type="button">输入过大</button><button type="button">缩小会话窗口</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

这组数字用于演示预算规则，输入量是教学假设，不是实际 tokenizer 的测量数据。通过本地估算仍不保证服务端接受请求；不同模型的 tokenize 方式、实际服务上下文限制及图片计算等都可能造成差异。

### 8.3 为什么不仅需要 preflight，还要处理流式返回的 overflow？

一方面，在发送请求前可以尽早发现明显超过当前会话窗口的请求。另一方面，某些会话显式使用的窗口和底层 catalog window 不同，Adapter 报告的上下文溢出与实际服务返回可能存在差异。

Bridge 会包装上游流：

- 对特定原生输出上限路线，在符合条件且不是 compaction 请求时，使用 `fitRequestMaxTokens` 收窄本次请求预算，而不是修改全局模型定义。
- 通过 `reconcileSessionWindowOverflowStream`，结合窗口差异、流中 usage、可用输出等严格条件处理某些误判；也能识别会话窗口比 Adapter 声明窗口更小的情况。
- 用 `guardEmptyStopStream` 防止某些只有思考过程、没有可用内容却错误以 stop 结束的结果被当成一次成功答复。

见 [model-bridge.mjs · L872–895](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L872-L895)、[model-bridge-helpers.mjs · L1311–1398](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1311-L1398)。

尤其要区分：**Model Bridge 在这里做的是模型请求预算预检与 stream 兼容处理；DSH 的历史窗口组织、消息压缩、工具结果管理仍是相应 Context / Compaction 模块的职责。** 预检失败并不意味着 Model Bridge 自己完成了摘要压缩。

---

## 九、把全链路串起来：用户发一条消息，模型是如何被调用的？

<figure class="hx"><figcaption>一次完整的模型请求（数据面）</figcaption><div class="hx-map"><div><span>用户在 LobsterAI 发出消息<small>选择会话模型及思考等级</small></span></div><div><span>dshRuntimeAdapter<small>读取 Session Model Selection，绑定当前上下文</small></span></div><div><span>DSH Typert Client<small>selectModel → 触发本轮 Agent</small></span></div><div><span>DSH Agent Loop<small>组织 messages / tools / context</small></span></div><div><span>Cordis ctx.llm.stream<small>统一模型接口</small></span></div><div><span class="hx-custom">Model Bridge Hook<small>别名重定向 → sessionWindow → preflight</small></span></div><div><span>PiAiAdapter<small>构造协议层调用，取得 Key / Profile / Headers</small></span></div><div><span class="hx-custom">piProvider / dispatchProviderStream<small>选择对应 pi-ai 协议工厂或 Catalog Provider</small></span></div><div><span>上游模型 API<small>返回异步流</small></span></div><div><span>DSH StreamChunks<small>文本、推理、工具调用、usage、finish 等事件</small></span></div><div><span>Agent Loop<small>若模型请求执行工具，则执行后继续下一次 LLM 请求</small></span></div><div><span>Host 事件桥<small>将运行过程返回 Electron 界面</small></span></div></div></figure>

在这个过程中，模型调用是 Agent Loop 的一个依赖，并非 Agent 本身。

例如用户说：“分析某个 A 股公司最近的财务状况”，模型可能先返回工具调用，Agent 取得财务数据后，再带上工具结果发起第二次 LLM 请求。Model Bridge 接管的是每一次 LLM 调用的配置、协议和选项处理，而 Tool Runtime 决定如何运行具体工具。

这正好连接此前学过的 Agent Loop、Tool Calling、Session、Context Engineering 和 Cordis Service。

---

## 十、实践：用 Ubuntu 的 RTX 4090 + Ollama 接入 LobsterAI

如果我们已经有一台 Ubuntu GPU 服务器，运行 Ollama 和 Qwen，本地使用 macOS 或 Windows 做 Agent 开发，为什么还需要在桌面端运行 LobsterAI？

因为两台机器承担的是不同职责：

<figure class="hx"><figcaption>桌面 Agent + 远端本地推理的部署方式</figcaption><div class="hx-map"><div><span>Mac / Windows · LobsterAI<small>UI、DSH Runtime、Session、Tool Runtime</small></span></div><div><span>桌面环回 HTTP 地址<small>127.0.0.1:11434/v1</small></span></div><div><span>SSH 本地端口转发<small>经受信网络连接 Ubuntu</small></span></div><div><span>Ubuntu · Ollama<small>127.0.0.1:11434</small></span></div><div><span>RTX 4090<small>模型权重、推理、KV Cache</small></span></div></div></figure>

### 10.1 先确认 Ollama 正常工作

在 Ubuntu 服务器执行：

```bash
ollama list
curl http://127.0.0.1:11434/api/tags
```

选择一个实际已经安装并支持所需对话 / Tool Calling 能力的模型。下面使用 `qwen3:30b` 举例，具体标签以 `ollama list` 输出为准。

建议先通过 CLI 简单验证模型：

```bash
ollama run qwen3:30b
```

### 10.2 建立 SSH 隧道（推荐远端 GPU 场景）

在 Mac 或 Windows 客户端的终端执行，假设 Ubuntu 的 Ollama 服务监听其本机的 11434：

```bash
ssh -N -L 127.0.0.1:11434:127.0.0.1:11434 user@ubuntu-host
```

将 user 和 ubuntu-host 替换成自己的 SSH 用户和主机名或私有 IP。保持此终端运行。若桌面 11434 已被占用，改成其他本地端口，如 11435，并相应修改接下来的 URL。

从桌面另一个终端验证 OpenAI 兼容地址：

```bash
curl http://127.0.0.1:11434/v1/models
```

传统局域网直接使用 `http://服务器IP:11434/v1` 的方案，在此版本 LobsterAI 的配置翻译逻辑中，若没有有效的 API Key 或代理，会被过滤。若确有受保护的远端网关，可以配置它要求的凭据；不建议为了绕过校验而把未受保护的服务器暴露于公网。SSH 隧道则让桌面使用环回 URL，同时不要求 Ollama 裸露到外部网络。

### 10.3 在 LobsterAI 配置自定义模型

使用支持 OpenAI 兼容协议的自定义 Provider 设置（界面具体字段随版本变化）：

| 配置 | 教学示例 |
| --- | --- |
| API 格式 | OpenAI 兼容 Completions |
| Base URL | http://127.0.0.1:11434/v1 |
| API Key | 本版本源码允许环回服务缺省；若界面强制填写，需结合当前界面校验与本地服务行为 |
| Model ID | qwen3:30b（以本地安装的标签为准） |
| Context Window | 例如 32,768，前提是推理服务实际配置并能承载 |
| Max Tokens | 例如 4,096，仅为练习预算 |
| Image Input | 根据实际模型能力，不盲目勾选 |
| Thinking | 按模型和 Ollama API 的实际兼容情况配置 |

**不要把模型宣传的最大上下文直接作为 RTX 4090 实际运行窗口。** KV Cache、模型量化、并行数以及 offload 都会影响可用资源。

保存后，理论链路就是：

```text
产品配置 → buildDshProvidersPayload
         → syncProviders RPC
         → Model Bridge 热注册
         → PiAiAdapter / openai-completions
         → SSH 隧道 → Ollama
```

先测试普通对话，再验证模型是否正确处理工具 Schema、tool_calls、工具结果和第二轮模型请求，逐步增加历史长度。

### 10.4 连接测试成功并不代表 Agent 能力全部验证

Model Bridge 提供 `testProviderConnection` 的能力，测试路径会用有限的时间和输出预算发出探测请求（[model-bridge.mjs · L1033–1144](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L1033-L1144)，常量定义见 [model-bridge.mjs · L62–67](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L62-L67)）。

这一探测方法还会要求传入非空 apiKey，并基于传入的 Provider / Model 构建探测配置；它和通用的运行时热注册并非完全等价（运行时对环回地址允许缺省 Key）。因此，本机无 Key 模型的连接测试结果也要结合实际使用的探测入口判断。通过基础连接测试，不代表长上下文、正确工具调用、图片能力或各种推理参数都已通过完整测试。

| 现象 | 优先排查 |
| --- | --- |
| 模型没出现在列表中 | Enabled、Provider 是否被翻译、Key/URL 校验、路由冲突 |
| HTTP 404 | Base URL 是否正确、Model ID 是否与服务端匹配、协议是否正确 |
| HTTP 401 / MISSING_CREDENTIAL | Key、代理、是否满足环回条件 |
| 普通聊天成功，工具不工作 | 模型 / 模板是否支持 Tool Calling；检查工具 Schema 与返回格式 |
| 长对话 overflow | Session Window、实际运行窗口、输入估算、工具结果和输出预算 |
| 推理等级不生效 | thinkingConfig、runtime profile、模型 protocol 与服务实际支持度 |

这里只给出配置与诊断流程，没有替读者实际启动 Ollama 或部署 LobsterAI。

---

## 十一、动手实现一个 Mini Model Bridge

现在我们尝试自己实现一个极简版本，体会本课最核心的思想。无需 Electron、DSH 和真实 API Key，也无需安装依赖。

目标：

1. 统一注册 Provider 对象。
2. 对未知 API 协议和路由归属冲突做检查。
3. 每次 sync 都传入完整快照，校验完成后再交换当前配置。
4. 让不同 Session 选择各自的 Provider / Model。
5. 让 Agent 以统一 stream 接口消费模型结果。

以下是**独立教学代码**，模拟本课思想，不是 LobsterAI 的 API 替代实现。使用现代 Node.js，保存为 `mini-model-bridge.mjs`。


```javascript
import assert from 'node:assert/strict';

class MiniLLM {
  nativeRoutes = new Set(['deepseek-official']);
  providers = new Map();
  sessions = new Map();

  // 完整快照同步；模拟 Model Bridge 的 route 所有权
  syncProviders(entries) {
    const next = new Map();
    const skipped = [];
    for (const entry of entries) {
      if (this.nativeRoutes.has(entry.id)) {
        skipped.push(entry.id);
        continue;
      }
      if (!factories[entry.api]) {
        throw new Error('Unsupported API: ' + entry.api);
      }
      next.set(entry.id, {
        models: new Set(entry.models),
        stream: factories[entry.api],
      });
    }

    // 只有全部构建成功后才替换
    this.providers = next;
    return {
      routes: [...next.keys()],
      skipped,
    };
  }

  selectModel(session, provider, model) {
    if (!this.providers.get(provider)?.models.has(model)) {
      throw new Error('Unknown model');
    }
    this.sessions.set(session, { provider, model });
  }

  async *stream(session, prompt) {
    const { provider, model } = this.sessions.get(session);
    const profile = this.providers.get(provider);
    if (!profile?.models.has(model)) {
      throw new Error('Model no longer registered');
    }
    yield* profile.stream(model, prompt);
  }
}

// 模拟协议实现，不连接真实模型
const factories = {
  'openai-completions': async function* (model, prompt) {
    yield { type: 'text-delta', text: '[Completions] ' + model };
    yield { type: 'text-delta', text: ': ' + prompt };
    yield { type: 'finish' };
  },
  'anthropic-messages': async function* (model, prompt) {
    yield { type: 'text-delta', text: '[Messages] ' + model };
    yield { type: 'text-delta', text: ': ' + prompt };
    yield { type: 'finish' };
  },
};

async function collect(stream) {
  let text = '';
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') text += chunk.text;
  }
  return text;
}

const llm = new MiniLLM();
const qwen = {
  id: 'local-qwen',
  api: 'openai-completions',
  models: ['qwen'],
};
const cloud = {
  id: 'cloud-a',
  api: 'anthropic-messages',
  models: ['model-a'],
};

// 1. 首次注册
assert.deepEqual(llm.syncProviders([qwen]).routes, ['local-qwen']);
llm.selectModel('session-a', 'local-qwen', 'qwen');

// 2. 热更新并新增第二个 Provider；Session A 不受重新选择影响
assert.deepEqual(llm.syncProviders([qwen, cloud]).routes,
  ['local-qwen', 'cloud-a']);
llm.selectModel('session-b', 'cloud-a', 'model-a');

// 3. 同一个接口，两个独立的会话和协议
const [a, b] = await Promise.all([
  collect(llm.stream('session-a', 'hello')),
  collect(llm.stream('session-b', 'hello')),
]);
assert.equal(a, '[Completions] qwen: hello');
assert.equal(b, '[Messages] model-a: hello');
console.log(a);
console.log(b);

// 4. 无效配置在提交前失败，旧快照仍生效
assert.throws(() => llm.syncProviders([
  qwen, { id: 'bad', api: 'unknown', models: ['x'] },
]), /Unsupported API/);
assert.equal(await collect(llm.stream('session-b', 'still here')),
  '[Messages] model-a: still here');

// 5. 模拟外部插件的 route 所有权
const conflict = llm.syncProviders([
  cloud, { ...qwen, id: 'deepseek-official' },
]);
assert.deepEqual(conflict.skipped, ['deepseek-official']);
assert.deepEqual(conflict.routes, ['cloud-a']);
assert(llm.nativeRoutes.has('deepseek-official'));

// 6. 删除 Provider 后，引用旧 route 的会话报错
await assert.rejects(
  collect(llm.stream('session-a', 'hello')), /no longer registered/,
);
assert.equal(await collect(llm.stream('session-b', 'hello')), b);

// 7. 清空所有本插件拥有的 Provider
assert.deepEqual(llm.syncProviders([]).routes, []);
assert(llm.nativeRoutes.has('deepseek-official'));
console.log('All 7 checks passed.');
```

运行：

```bash
node mini-model-bridge.mjs
```

预期输出：

```text
[Completions] qwen: hello
[Messages] model-a: hello
All 7 checks passed.
```

这份练习代码需要掌握的不是 class 和 Map 的语法，而是三个重要机制：

- **路由注册与模型选择解耦**：注册 Provider 并不代表每个 Session 已经选择了它。
- **全量快照同步与冲突保护**：拥有自己的动态路由，但不能抢占另一个插件的路由；无效配置在提交前失败。
- **统一 Stream 接口**：Agent 不必知道底层究竟是 OpenAI Completions 还是 Anthropic Messages。

真正 LobsterAI 的实现比这个示例更完整：它还有凭据代理、模型目录、异步上下文、附件、Token 预算、reasoning 兼容、事件与 Cordis 生命周期等处理。这些都属于产品真正落地后的工程问题。

### 继续扩展练习

试着给这个 Mini Model Bridge 增加三个能力：

1. 增加 `aliases` Map，支持 `fast -> cloud-a/model-a`，并拒绝循环别名。
2. 在 Session 中记录 `contextWindow`，实现输入估算加输出预留大于窗口时拒绝派发。
3. 增加 `thinkingLevelMap`，把统一的 low/high 转换为不同协议的选项。

<details><summary>查看参考答案思路</summary>

别名属于 Runtime 注册配置，先验证目标存在并拒绝 alias 循环，然后在请求分发前解析为真实 route。窗口和推理等级属于会话/请求状态：同一 Provider 的不同 Session 可以有不同值。

```javascript
function preflight(inputEstimate, outputReserve, sessionWindow) {
  if (inputEstimate + outputReserve > sessionWindow) {
    throw new Error('Context window exceeded');
  }
  return true;
}

const thinkingLevelMap = {
  off: null,
  low: 'minimal',
  high: 'high',
};
```

注意这是教学版的估算和映射。真实系统必须按模型能力计算输入、输出预留，区分 off 和未设置，并让不同模型声明自己的映射，不能把这张表强制用到所有模型上。

</details>

---

## 十二、本课源码阅读顺序

本课源码相对较长，不建议从文件第一行一路读到最后一行。按调用链阅读，先理解数据如何流动，再看具体兼容逻辑。

| 顺序 | 真实源码 | 阅读重点 |
| --- | --- | --- |
| 1 | [cordis.patch.yml](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L251-L252) | Model Bridge 如何插入 DSH |
| 2 | [dshProviderSync.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshProviderSync.ts#L383-L671) | buildDshProvidersPayload |
| 3 | [dshBootstrap.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshBootstrap.ts#L1942-L1966) | syncAllConfig |
| 4 | [dshHostManager.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1089-L1102) | syncProviders RPC |
| 5 | [ops-rpc.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L414-L420) | RPC 分发到插件 |
| 6 | [model-bridge.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L905-L985) | Provider 热注册、冲突跳过、路由替换 |
| 7 | [model-bridge.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L252-L365) | Profile 解析、Catalog 元数据 |
| 8 | [model-bridge-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1905-L1953) | dispatchProviderStream |
| 9 | [dshRuntimeAdapter.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/agentEngine/dshRuntimeAdapter.ts#L4346-L4449) | 会话模型选择、窗口绑定、推理等级 |
| 10 | [model-bridge.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge.mjs#L847-L895) | llm/stream、别名路由、预算 |
| 11 | [model-bridge-helpers.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/model-bridge-helpers.mjs#L1188-L1295) | 上下文预估与输出预留 |

在 VS Code 中可以直接全局搜索：

```bash
rg -n 'buildDshProvidersPayload|syncProviders|registerAdapter' src dsh-bundles
rg -n 'dispatchProviderStream|selectModelWithReasoningFallback' src dsh-bundles
rg -n 'resolveSessionModelWindow|evaluatePreflightContextBudget' dsh-bundles
```

阅读时注意区分主进程的 TypeScript 文件与 DSH Bundle 内的 JavaScript 插件。它们在不同进程中，通过约定的 Payload / RPC 连起来。

---

## 十三、模型接入部分总结：为何 Model Bridge 是一个值得借鉴的设计？

把这节课浓缩成下面几条：

<figure class="hx"><figcaption>Model Bridge 的五层工程设计</figcaption><div class="hx-map"><div><span>配置翻译<small>产品的 Provider 配置 → Harness 所需规范化数据</small></span></div><div><span>内存热注册<small>动态 Provider Profiles / Keys / Aliases 与 route 所有权</small></span></div><div><span>协议复用<small>DSH PiAiAdapter + pi-ai 的工厂和 Catalog</small></span></div><div><span>会话及请求隔离<small>选择模型、推理等级、窗口、异步归属</small></span></div><div><span>运行时保护<small>兼容性、预算预检、流式结果处理、资源注销</small></span></div></div></figure>

第一课里，我们借助 Cordis Bundle 定制 Runtime；补充阅读中，我们将 Electron Host 与 Harness 的通信路径串起来；第二课的前半部分，我们看到了这两种机制在模型接入这一真实业务中的结合。

**LobsterAI 没有为每个模型再写一遍 Agent，也没有简单地把一个 OpenAI 客户端接到聊天框上，而是把产品层的模型配置与 Harness 的统一 LLM 服务解耦。**

这正是可以借鉴到自己的 Agent 中的架构思想。假如我们自己做投研 Agent，可以为高频资料提取使用本地 Qwen，为长上下文研究选择合适的云模型，为其他场景配置不同推理等级。但 Agent Loop、Session、Tool Runtime 和 Context Engineering 仍然可以是统一的一套。

本课通过固定版本的 LobsterAI GitHub 源码进行静态分析。文中的模型名、预算值、交互场景及 Mini Model Bridge 为教学设计；没有实际使用账号凭据调用云 API，也没有实际测试 RTX 4090 的模型速度或显存容量。请以本地部署和真实模型能力为准。

## 从模型层转向 Host Tools

第二课的下半部分继续学习 LobsterAI 的工具体系，重点研究如何把 Electron Host 的原生能力接入 DSH Tool Runtime，并区分原生 Host Tools 与外部 MCP 的接入路径。

主要解决的三个问题：

- LobsterAI 如何在不修改 DSH 原生 Tool Runtime 的情况下注册产品工具？
- Electron 端工具执行、权限审批、能力披露和 DSH 端工具调用如何关联？
- 原生 Host Tools 与外部 MCP 工具组的接入路径有哪些区别？

这样，我们将从本课模型层（LLM）继续进入 Agent 的行动层（Tools）。

---

## 下半部分：Host Tools——将产品能力接入 DSH

前半部分我们学习了 Model Bridge 如何接管模型配置和调用路线。现在把视角从 Agent 的“大脑”转向它的“手”。

假设用户在 LobsterAI 中说：“打开我已有的 Excel 文档，读取数据并生成分析表格。”

一个大模型可以决定调用哪个工具、输出参数，但它并不能自己读取桌面应用的编辑器状态。DSH 的标准工具也不一定知道 LobsterAI 的 Office 编辑器、内置浏览器或媒体生成服务。

**问题是：如何让独立运行的 DSH Agent 使用 Electron 主进程已经具备的原生能力，又不需要修改 DSH 的 Tool Runtime？**

这一部分继续使用相同的源码快照 `87c83fba5bd7`，重点走通四个步骤：

1. Electron Main 将原生能力表达为统一的工具描述（Descriptor）。
2. Host Manager 将描述同步给 DSH，后者使用 Cordis 注册真实 Tool。
3. DSH 调用 Tool 时，通过反向 HTTP Bridge 把请求交回 Electron Main。
4. Electron Main 路由到具体 Provider，返回结果，或将错误和取消传回 Harness。

至于哪些工具应该让模型看到，以及哪些操作必须经过权限审批，留到原计划第三课系统学习；本课先解决能力接入。

---

## 十四、从模型桥接到工具桥接

<figure class="hx"><figcaption>Model Bridge 与 Host Tools 的镜像结构</figcaption><div class="hx-map"><div><span>Electron Main<small>产品配置、业务服务、原生能力</small></span></div><div><span class="hx-custom">模型配置翻译器<small>Provider / Model / API Format</small></span><span class="hx-custom">HostToolProvider<small>Descriptor / execute</small></span></div><div><span>syncProviders RPC<small>Main → DSH</small></span><span>syncHostTools RPC<small>Main → DSH</small></span></div><div><span>Cordis ctx.llm<small>注册 PiAiAdapter</small></span><span>Cordis ctx.tools<small>注册 defineTool</small></span></div><div><span>DSH Agent Loop<small>决定何时调用模型，何时执行工具</small></span></div><div><span>模型路径<small>PiAiAdapter → 模型 API</small></span><span>工具路径<small>Host Tool → 反向 HTTP Bridge → Electron Main</small></span></div></div></figure>

这里有一个容易被忽视的区别：

| 比较 | Model Bridge | Host Tools |
| --- | --- | --- |
| 主要接入数据 | Provider、Model、API Key、能力信息 | 工具名、描述、输入 Schema、执行元数据 |
| Harness 服务 | ctx.llm | ctx.tools |
| 注册对象 | Adapter 与其 Provider 路由 | defineTool 生成的工具定义 |
| 配置方向 | Electron → DSH | Electron → DSH |
| 执行方向 | DSH 经 pi-ai 向模型服务发送请求 | DSH 回调 Electron Main 的宿主服务 |
| 热更新 | 更新 Provider 快照与路由 | 注销旧动态工具，再注册新列表 |
| 执行接口 | 模型异步流 | 工具 execute + 结果渲染 |
| 结果使用 | Agent Loop 接收生成事件 | Tool Runtime 将工具结果反馈给模型 |

这两类能力都利用 Cordis 暴露出的服务接口，而不是在 Agent Loop 里增加针对每个产品的 if-else。

### 14.1 三类工具的区别

<figure class="hx"><figcaption>三类工具：谁拥有执行实现？</figcaption><div class="hx-map"><div><span>DSH Agent Loop / ctx.tools</span></div><div><span>DSH 原生工具<small>例如文件、Shell 等由 DSH 插件提供</small></span><span class="hx-custom">LobsterAI Host Tools<small>DSH 侧包装定义；Main 侧拥有实现</small></span><span>外部 MCP 工具<small>通过 MCP Client / Server 提供</small></span></div><div><span>DSH 插件执行</span><span>本机 HTTP 回调 → Electron 原生服务</span><span>MCP 协议 → 外部服务</span></div></div></figure>

这张图是逻辑上的分类，而不是三种工具永远彼此隔离。某些产品工具会保留过去 MCP 的命名格式（例如 Office 工具），但在这一版本中实际走 Native Host Bridge。**判断工具的执行路径要看注册代码，而不是只看名称。**

外部 MCP Server 的连接与同步是另一条路径。本课用它作为对照，不把 MCP Client 实现、渐进披露策略或审批状态机提前混入 Host Tools 的注册流程。

### 14.2 Cordis Bundle 插入 Host Tools 插件

第一课看过 `cordis.patch.yml` 如何禁用、修改和插入插件。现在我们找到具体例子：

```yaml
    - id: lobster-host-tools
      name: './plugins/host-tools.mjs'

    - id: lobster-tool-disclosure
      name: './plugins/tool-disclosure.mjs'
```

[cordis.patch.yml · L260–270](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L260-L270)。在 `host-tools.mjs` 的入口中：

```javascript
export const name = 'lobster-host-tools';
export const inject = ['tools'];
```

依赖注入的 `tools` 正是 DSH 自己的 Tool Runtime 服务。LobsterAI 只需要实现合适的工具定义，再交给 `ctx.tools.register`。它并没有另起一个 Agent 工具运行时。

---

## 十五、第一步：Electron Main 如何描述宿主工具？

### 15.1 Descriptor 与真正的执行函数必须分开

打开 [dshHostManager.ts · DshHostToolDescriptor](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L153-L160)。

```typescript
export interface DshHostToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  timeoutMs?: number;
  deferLoading?: boolean;
  isConcurrencySafe?: boolean;
}
```

这里没有 execute 函数，因为它需要经过 RPC 序列化传给另一个进程。工具的名称、描述、JSON Schema、超时、延迟加载和并发安全元数据都可以用 JSON 表示；真正的 JS 函数、Electron 对象和 Office Editor 实例不能这样传递。

而 Main 进程内部的 Provider 契约是：

```typescript
export interface HostToolProvider {
  listDescriptors(): DshHostToolDescriptor[];
  execute(
    toolName: string,
    args: Record<string, unknown>,
    context: { remoteRequestId?: string; sessionId?: string; agentId: string; coworkSessionId?: string; callId?: string; signal?: AbortSignal },
  ): Promise<unknown>;
}
```

[dshHostBridgeWiring.ts · HostToolProvider](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L91-L98)。

这个接口的两个职责非常清楚：

- `listDescriptors()`：告诉 DSH 当前产品有哪些可注册的工具。
- `execute(toolName, args, context)`：真正执行指定工具，并接收所属 Session / Agent、callId、取消信号等上下文。

一个工具 Provider 可以提供多个工具，一个工具名由 Main 侧路由表对应到所属 Provider。

### 15.2 举例：Office 工具为什么不是三个新的 MCP 进程？

来看真实源码 [dshOfficeToolProvider.ts · createDshOfficeToolProvider](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshOfficeToolProvider.ts#L13-L58)。

它接收一个抽象的 `OfficeToolExecutionPort`，其中包括编辑器规格列表和实际 `callTool` 能力。

```typescript
export interface OfficeToolExecutionPort {
  readonly editors: readonly OfficeEditorSpec[];
  callTool(id: OfficeEditorId, tool: string, args: Record<string, unknown>): Promise<OfficeAgentToolResult>;
}
```

再遍历编辑器的工具定义，构造 Descriptor 和路由表：

```typescript
export function createDshOfficeToolProvider(office: OfficeToolExecutionPort): HostToolProvider {
  const routes = new Map<string, { editorId: OfficeEditorId; toolName: string }>();

  const buildDescriptors = (): DshHostToolDescriptor[] => {
    routes.clear();
    const descriptors: DshHostToolDescriptor[] = [];
    for (const spec of office.editors) {
      const serverName = spec.agent.serverName;
      const timeoutMs = spec.agent.timeoutMs + OFFICE_HOST_TOOL_TIMEOUT_BUFFER_MS;
      for (const tool of spec.agent.tools) {
        const fullName = `mcp__${serverName}__${tool.name}`;
        routes.set(fullName, { editorId: spec.id, toolName: tool.name });
        descriptors.push({
          name: fullName,
          description: tool.description,
          inputSchema: tool.inputSchema as Record<string, unknown>,
          timeoutMs,
        });
      }
    }
    return descriptors;
  };
```

你会发现工具名仍按 `mcp__<serverName>__<toolName>` 的格式生成，例如上游测试中的 `mcp__lobster-word__word_edit`。这么做可以保持与既有 Prompt、工具组和其他产品逻辑兼容。

但真正执行时，它只是根据 toolName 找到目标 Editor：

```typescript
  return {
    listDescriptors: () => buildDescriptors(),
    async execute(toolName, args) {
      const target = routes.get(toolName);
      if (!target) {
        throw new Error(`Unknown LobsterAI Office tool: ${toolName}`);
      }
      return office.callTool(target.editorId, target.toolName, args);
    },
  };
```

直接调用 `office.callTool`，并不是因为名字以 `mcp__` 开头就启动一个 stdio MCP Server。上游代码明确说明，采用这一原生 Bridge 后，不必为了 Word、Excel、PPT 工具在启动时各创建一个独立的 stdio MCP 进程。

<figure class="hx"><figcaption>Office Provider 的路由适配</figcaption><div class="hx-map"><div><span>Electron Office Editor Specs<small>各 Editor 的 agent.tools、Schema、timeout</small></span></div><div><span class="hx-custom">createDshOfficeToolProvider<small>遍历工具，生成统一 Descriptor</small></span></div><div><span>工具名：mcp__lobster-word__word_edit</span><span>其他 Word / Excel / PPT 工具</span></div><div><span>routes Map<small>完整工具名 → editorId + 原始工具名</small></span></div><div><span class="hx-custom">execute(toolName, args)<small>查询 route</small></span></div><div><span>office.callTool(editorId, toolName, args)<small>实际的宿主产品实现</small></span></div></div></figure>

还有一个工程细节：Descriptor 的 timeoutMs 由编辑器工具超时再加 5 秒缓冲。这是 Bridge / Tool Runtime 侧的超时配置，不能简单理解为具体操作一定会在这个时间内完成。

### 15.3 为什么要用统一的工具 Provider？

假设我现在想给自己的 Agent 添加“查询公司财务数据”的业务工具。与其新建一套 Agent，不如在宿主中实现一个 Provider。

下面是教学示意，模拟一个只返回演示数据的只读工具，不进行外部行情访问：

```typescript
const researchProvider = {
  listDescriptors() {
    return [{
      name: 'research_company_summary',
      description: '获取公司研究摘要',
      inputSchema: {
        type: 'object',
        properties: { ticker: { type: 'string' } },
        required: ['ticker']
      },
      isConcurrencySafe: true
    }];
  },

  async execute(toolName, args, context) {
    if (toolName !== 'research_company_summary') {
      throw new Error('Unknown tool');
    }
    if (typeof args.ticker !== 'string') {
      throw new Error('Expected ticker');
    }
    context.signal?.throwIfAborted();
    return { ticker: args.ticker, text: 'Mock research summary' };
  }
};
```

这样，Harness 不必理解自己的投研数据库结构；它只知道存在一个工具，什么时候可以选择它、需要哪些参数、如何使用结果。

真正业务代码仍需要独立做好合法性、授权、工作空间边界、错误处理和资源取消。

---

## 十六、第二步：宿主工具如何热同步到 DSH？

### 16.1 Main 侧的工具收集与归属表

在 [dshHostBridgeWiring.ts · collectDescriptors](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L717-L758) 中，LobsterAI 统一遍历产品的 Providers。

```typescript
  const providerByToolName = new Map<string, HostToolProvider>();
  const collectDescriptors = (): DshHostToolDescriptor[] => {
    providerByToolName.clear();
    const descriptors: DshHostToolDescriptor[] = [];
    for (const provider of providers) {
      for (const desc of provider.listDescriptors()) {
        if (!desc.name || providerByToolName.has(desc.name)) continue;
        providerByToolName.set(desc.name, provider);
        descriptors.push(desc);
      }
    }
    return descriptors;
  };
```

`providerByToolName` 很重要：它不只是工具清单，也是真正执行时的归属路由表。若两家 Provider 都声明同一个工具名，这里的策略是第一家占有该名字，后续重复项被跳过。

然后 wiring 暴露同步方法：

```typescript
syncDynamicHostTools: () =>
  hostManager.syncHostTools(collectDescriptors())
```

真实实现见 [dshHostBridgeWiring.ts · L748–758](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L748-L758)。在 Runtime 初始化或产品配置同步时，Bootstrap 可以调用此方法（[dshBootstrap.ts · L1973–1975](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshBootstrap.ts#L1973-L1975)）。

### 16.2 控制面：Main 向 DSH 发送工具描述

```typescript
  async syncHostTools(tools: DshHostToolDescriptor[]): Promise<Record<string, unknown>> {
    this.lastHostTools = tools;
    if (!this.isReady()) return { deferred: true };
    return this.getClient().callOps(DshOpsAction.SyncHostTools, { tools });
  }
```

[dshHostManager.ts · L1154–1158](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1154-L1158)。

Host Manager 将最近一次工具列表缓存为 lastHostTools。如果 DSH 尚未 Ready，这次发送会被延后；重连恢复阶段可把已保存的工具列表再次同步（[dshHostManager.ts · L1499–1501](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1499-L1501)）。

DSH 收到 `syncHostTools` action 后：

```javascript
          case 'syncHostTools': {
            if (!state.syncHostTools) {
              return jsonResponse({ ok: false, error: 'lobster-host-tools is not active' }, 503);
            }
            const result = await state.syncHostTools(payload);
            return jsonResponse({ ok: true, result });
          }
```

[ops-rpc.mjs · L830–836](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L830-L836)。

这里复用了补充阅读中讲过的 Host RPC。与模型同步一样，Host 负责发送业务配置、Cordis 插件负责将业务配置映射到 Harness 服务。

<figure class="hx"><figcaption>Host Tools 配置同步时序（Main → DSH）</figcaption><div class="hx-map"><div><span>应用初始化或产品配置发生变化</span></div><div><span>wireDshHostBridge<small>collectDescriptors() → 更新 toolName 所属 Provider Map</small></span></div><div><span class="hx-custom">DshHostManager<small>保存 lastHostTools；Ready 后 callOps(SyncHostTools, { tools })</small></span></div><div><span>DSH · ops-rpc<small>调用 state.syncHostTools(payload)</small></span></div><div><span class="hx-custom">host-tools.mjs<small>旧动态工具注销、新 descriptors 转成 defineTool 并注册</small></span></div><div><span>返回注册结果<small>builtinTools / dynamicTools / skipped</small></span></div></div></figure>

### 16.3 DSH 侧为什么有两套 Disposer？

在 `host-tools.mjs` 中，启动时立即把内置宿主工具注册进去。

```javascript
export function apply(ctx) {
  const state = getHostState(ctx);
  /** @type {Map<string, () => void>} */
  const builtinDisposers = new Map();
  /** @type {Map<string, () => void>} */
  const dynamicDisposers = new Map();

  // Register built-in memory & scheduler host tools immediately.
  for (const spec of BUILTIN_HOST_TOOL_SPECS) {
    const disposer = ctx.tools.register(createBridgeTool(ctx, state, spec));
    builtinDisposers.set(spec.name, disposer);
  }
```

其中包括记忆工具（search/get/save）和 Scheduler 工具。记忆与调度的产品生命周期会分别在第五、六课展开。本课只关心它们如何进入 Tool Registry。

动态工具则由 Main 发送的列表控制：

```javascript
  state.syncHostTools = async (payload) => {
    const body = payload && typeof payload === 'object' ? payload : {};
    const specs = Array.isArray(body.tools) ? body.tools : [];

    // Unregister previous dynamic host tools cleanly.
    for (const dispose of dynamicDisposers.values()) {
      try {
        dispose();
      } catch {
        // ignore disposal errors during hot swap
      }
    }
    dynamicDisposers.clear();

    const registered = [];
    const skipped = [];
    for (const spec of specs) {
      if (!spec || typeof spec !== 'object' || typeof spec.name !== 'string') continue;
      const toolName = spec.name.trim();
      if (!toolName || builtinDisposers.has(toolName) || dynamicDisposers.has(toolName)) {
        skipped.push(toolName);
        continue;
      }
      try {
        const dispose = ctx.tools.register(createBridgeTool(ctx, state, spec));
        dynamicDisposers.set(toolName, dispose);
        registered.push(toolName);
      } catch (error) {
        ctx.logger.warn(
          `[LobsterAI:HostTools] skipped tool "${toolName}": ${error instanceof Error ? error.message : String(error)}`,
        );
        skipped.push(toolName);
      }
    }

    return {
      builtinTools: [...builtinDisposers.keys()],
      dynamicTools: registered,
      skipped,
    };
  };
```

[host-tools.mjs · L285–338](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L285-L338)。

这段代码值得与前半部分的 Model Bridge 热更新比较：

- Model Bridge 先构造新 Profile 快照，再替换已注册的 Adapter route。
- Host Tools 是**先注销上一批动态工具，再逐个创建和注册新工具**。
- 内置工具由 builtinDisposers 管理，不会被这次动态清理删除。
- 同名、不可注册或非法的项会被跳过，返回 skipped；一个新工具注册失败，不会自动回滚到整个旧动态列表。
- 传入空工具列表会移除此前的动态工具，仍保留内置工具。

这是完整工具清单同步，不是“只新增这一个工具”。它也不同于保证没有中间状态的事务式替换。

最终插件销毁时，Cordis effect 会执行两类 disposer、清除同步函数并标记 hostTools 未就绪（[host-tools.mjs · L340–357](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L340-L357)）。资源归属仍由插件自身负责。

<figure class="hx"><figcaption>动态工具注册、冲突与禁用</figcaption><section data-scenarios="[[&quot;首次注册&quot;,[&quot;启动｜内置 lobster_memory_search/get/save 和 lobster_schedule 先注册。&quot;,&quot;Main｜Office Provider 返回一组 descriptors。&quot;,&quot;DSH｜syncHostTools 将这些描述转为 defineTool 并注册。&quot;,&quot;结果｜动态工具进入 ctx.tools Registry；是否向模型披露仍由后续策略决定。&quot;]],[&quot;配置改变&quot;,[&quot;旧状态｜动态工具包含教学示例 office_read 和 browser_view。&quot;,&quot;Main｜用户禁用浏览器能力；完整快照只剩 office_read。&quot;,&quot;DSH｜注销之前的动态工具，再注册 office_read。&quot;,&quot;结果｜browser_view 不再通过本插件注册；内置工具仍在。&quot;]],[&quot;同名或注册失败&quot;,[&quot;收到列表｜包含与内置工具同名的条目，以及一个无效工具定义。&quot;,&quot;冲突｜内置同名条目被跳过；其余逐项尝试注册。&quot;,&quot;失败｜注册异常被记录并加入 skipped，不能把失败项视为可用。&quot;,&quot;结果｜返回 builtinTools、dynamicTools、skipped；同步不是全量回滚事务。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 动态工具注册、冲突与禁用</b><div class="hx-buttons"><button type="button">首次注册</button><button type="button">配置改变</button><button type="button">同名或注册失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

---

## 十七、第三步：JSON Schema 如何转换成 DSH Tool 定义？

之前在 DeepSeek Harness 的 Tool Runtime 课里学习过 JSON Schema：它为 LLM 描述调用工具时参数的结构。

Host Tool Descriptor 的 `inputSchema` 是一般 JSON Schema；DSH 的 `defineTool` 则接受自己的 Value Schema / Parameter Map。二者不是直接复制就能等价使用。

真实的 `toDshValueSchema` 对对象类型做了这样的处理：

```javascript
  if (t === 'object') {
    const requiredSet = new Set(Array.isArray(raw.required) ? raw.required : []);
    const properties = {};
    if (raw.properties && typeof raw.properties === 'object') {
      for (const [k, v] of Object.entries(raw.properties)) {
        const compiled = toDshValueSchema(v);
        if (requiredSet.has(k)) compiled.required = true;
        properties[k] = compiled;
      }
    }
    return {
      type: 'object',
      ...desc,
      additionalProperties: typeof raw.additionalProperties === 'boolean' ? raw.additionalProperties : true,
      ...(Object.keys(properties).length > 0 ? { properties } : {}),
    };
  }
  return { type: 'json', ...desc };
}
```

```javascript
function toDshParameterMap(jsonSchema) {
  if (!jsonSchema || typeof jsonSchema !== 'object' || !jsonSchema.properties) {
    return {};
  }
  const requiredSet = new Set(Array.isArray(jsonSchema.required) ? jsonSchema.required : []);
  const map = {};
  for (const [key, propSchema] of Object.entries(jsonSchema.properties)) {
    const compiled = toDshValueSchema(propSchema);
    if (requiredSet.has(key)) compiled.required = true;
    map[key] = compiled;
  }
  return map;
}
```

[host-tools.mjs · L41–101](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L41-L101)。

对于教学示例：

```json
{
  "type": "object",
  "properties": {
    "sheet": { "type": "string" },
    "range": { "type": "string" }
  },
  "required": ["sheet"]
}
```

根参数转换为类似这样的 Parameter Map：

```javascript
{
  sheet: { type: 'string', required: true },
  range: { type: 'string' }
}
```

对于嵌套对象，会递归转换属性，并显式设置 additionalProperties（上游未提供布尔值时默认为 true）。源码还处理数组、基本类型、部分 enum/const 和 oneOf 等；无法识别的结构会落为 JSON 类型。

因此不要把它理解为任意 JSON Schema 约束都无损翻译。诸如复杂校验规则是否有对应 DSL 支持，要看实际转换代码。宿主执行函数仍然需要自己的业务校验。

### 17.1 createBridgeTool：从描述创建真正的 Tool

```javascript
function createBridgeTool(ctx, state, spec) {
  const toolName = String(spec.name || '').trim();
  if (!toolName || toolName === 'run_code') {
    throw new Error(`lobster-host-tools: invalid tool name "${toolName}"`);
  }
  return defineTool({
    name: toolName,
    description: String(spec.description || `LobsterAI host tool: ${toolName}`),
    parameters: toDshParameterMap(spec.inputSchema),
    output: {
      schema: { type: 'json' },
      render: renderHostToolOutput,
      presentationMeta: (_args, value) => Array.isArray(value?.content)
        ? { lobsterToolResult: { details: value.details ?? null, isError: value.isError === true } }
        : null,
    },
    ...(typeof spec.timeoutMs === 'number' && spec.timeoutMs > 0 ? { timeoutMs: spec.timeoutMs } : {}),
    ...(spec.deferLoading === true ? { deferLoading: true } : {}),
    ...(spec.isConcurrencySafe === true ? { isConcurrencySafe: () => true } : {}),
    async execute(args, exec) {
```

[host-tools.mjs · L201–220](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L201-L220)。

从这个片段可以反推完整结构：

<figure class="hx"><figcaption>Descriptor 到 DSH Tool 的转换</figcaption><div class="hx-map"><div><span>Host Descriptor<small>name / description / inputSchema / timeoutMs / deferLoading</small></span></div><div><span>toDshParameterMap<small>递归处理参数定义与 required</small></span></div><div><span class="hx-custom">defineTool({ ... })</span></div><div><span>parameters<small>模型可使用的参数结构</small></span><span>output<small>JSON 结果、渲染与 presentationMeta</small></span><span>execute<small>实际回调函数</small></span></div><div><span>ctx.tools.register<small>将定义加入 DSH Tool Registry</small></span></div></div></figure>

- `parameters` 是参数结构，不是执行权限。
- `output.schema` 为 JSON，并通过 render 提供文本结果及 presentationMeta。
- `timeoutMs` 来自工具描述（有效正数才设置）。
- `isConcurrencySafe` 仅当 Provider 显式声明 true 时才传入安全回调，并不替宿主证明线程或状态安全。
- `deferLoading` 是加载/暴露相关的元数据，不是凭据或权限本身。

真实代码拒绝非法空名字以及 `run_code`，并对 scheduler、memory 和交付工具存在专门检查。第三课会进一步分析这些能力如何受到统一治理。

---

## 十八、第四步：真正的工具调用为什么是反向通信？

前面所有代码只是将“能力描述”传给 DSH，还没有运行一个 Office Tool。

当 Agent 根据模型输出产生 Tool Call，例如某个 Office 工具，并由 Tool Runtime 进入 execute 时，真正的业务动作发生在 Electron Main。

### 18.1 DSH Wrapper：只发送执行所需数据

在 `createBridgeTool` 逻辑中，它从执行上下文解析 sessionId，并从宿主绑定获取 agentId、workspaceDir 等信息（[host-tools.mjs · L220–255](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L220-L255)）。

随后调用：

```javascript
      const result = await callLobsterBridge(
        state,
        '/dsh-bridge/tool-execute',
        {
          toolName,
          ...(Array.isArray(bound?.remoteAllowedAgentIds) ? { remoteRequestId: bound.remoteRequestId } : {}),
          args,
          callId: exec.callId,
          sessionId,
          agentId: bound?.agentId ?? 'main',
          coworkSessionId: bound?.coworkSessionId,
          ...(workspaceDir ? { workspaceDir } : {}),
        },
        exec.signal,
      );
      if (!result.available) {
        throw new Error(
          `Host tool "${toolName}" requires a live LobsterAI desktop bridge (${result.error})`,
        );
      }
      if (!result.ok) {
        throw new Error(result.error || `Host tool "${toolName}" failed`);
      }
      return result.data ?? { ok: true };
    },
```

[host-tools.mjs · L257–281](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L257-L281)。

特别关注这些字段：

| 字段 | 作用 |
| --- | --- |
| toolName | 选择宿主执行路由 |
| args | 模型实际传入、经 Tool Runtime 处理的参数 |
| callId | 对齐本次 Tool Call 与结果 |
| sessionId | DSH 会话标识 |
| coworkSessionId | 产品层会话标识（如果绑定存在） |
| agentId | 对应宿主 Agent；未绑定时默认 main |
| workspaceDir | 可用时传递工作空间上下文 |
| remoteRequestId | 特定远程调用绑定信息 |
| signal | DSH 当前执行的取消信号，传入 fetch 而非作为 JSON |

本质上，**注册工具与调用工具分别走两个方向**：

<figure class="hx"><figcaption>双向通信：配置控制面与执行数据面</figcaption><div class="hx-map"><div><span>Electron Main<small>Provider 列表、真实执行函数</small></span><span>DSH<small>Cordis Tool Runtime</small></span></div><div><span class="hx-custom">控制面：Main → DSH<small>HTTP RPC syncHostTools，将描述同步过去</small></span></div><div><span>DSH 注册 Tool / Agent 选择 Tool</span></div><div><span class="hx-custom">数据面：DSH → Main<small>POST /dsh-bridge/tool-execute，携带执行数据</small></span></div><div><span>Main · Host Bridge<small>鉴权、路由、运行 Provider</small></span></div><div><span>Main → DSH<small>JSON 结果 → Tool Runtime → Agent Loop</small></span></div></div></figure>

### 18.2 shared-state.mjs：真正的 Client

```javascript
export async function callLobsterBridge(state, pathname, payload, signal) {
  if (!state.bridgeUrl) {
    return { available: false, ok: false, error: 'LobsterAI host bridge URL is not configured' };
  }
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const url = `${state.bridgeUrl}${normalizedPath}`;
  const headers = {
    'content-type': 'application/json',
    'accept': 'application/json',
  };
  if (state.bridgeSecret) {
    headers['authorization'] = `Bearer ${state.bridgeSecret}`;
  }
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload ?? {}),
    signal,
  });
```

[shared-state.mjs · L272–307](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L272-L307)。

可以看出，Host Bridge 请求通过本机 HTTP POST 发出，Bearer secret（如已配置）放在 HTTP Header，而不是供模型填写的工具参数里，取消 signal 直接传给 fetch。

响应处理会区分 Bridge URL 未配置、无效 JSON、bridgeError、非 2xx 等状态；fetch 自身被取消或网络异常还可能直接抛出。DSH wrapper 在 Bridge 不可用或执行失败时会上抛错误。

### 18.3 Electron Main：Bridge Server 收到请求后如何路由？

Host Manager 在 `127.0.0.1` 监听操作系统分配的端口（[dshHostManager.ts · L1814–1814](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1814-L1814)），并校验 Bearer 凭据（[dshHostManager.ts · L1839–1857](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1839-L1857)）。它不是可以暴露到公网的通用工具执行服务。

对于特定远程调用还会检查远控授权绑定（[dshHostManager.ts · L1871–1876](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1871-L1876)）。

路由的核心逻辑是：

```typescript
        const tool = this.bridgeTools.get(request.toolName) ?? this.fallbackBridgeTool;
        if (!tool) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: `No host tool handler registered for "${request.toolName}"` }));
          return;
        }
```

[dshHostManager.ts · L1877–1922](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1877-L1922)。

`bridgeTools` 对应显式注册的内部 handler，例如内置 Memory 和 Scheduler；如果未命中，则走 fallback handler。在 `dshHostBridgeWiring.ts` 中设置的 fallback 如下：

```typescript
  hostManager.setFallbackBridgeToolHandler(async (req) => {
    const provider = providerByToolName.get(req.toolName);
    if (!provider) {
      throw new Error(`No native host tool provider registered for "${req.toolName}"`);
    }
    return provider.execute(req.toolName, req.args, {
      ...(req.remoteRequestId ? { remoteRequestId: req.remoteRequestId } : {}),
      sessionId: req.sessionId,
      agentId: req.agentId,
      coworkSessionId: req.coworkSessionId,
      callId: req.callId,
      ...(req.signal ? { signal: req.signal } : {}),
    });
  });
```

[dshHostBridgeWiring.ts · L733–746](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L733-L746)。

这就将 DSH 的通用 toolName / args 重新映射到具体产品 Provider 的 execute。对于我们之前的 Office 示例，实际会进入 editor 的 callTool。

<figure class="hx"><figcaption>从 Agent Tool Call 到宿主返回</figcaption><section data-scenarios="[[&quot;Office 调用&quot;,[&quot;模型｜生成 mcp__lobster-word__word_edit 的工具调用（仅模拟，不写入文档）。&quot;,&quot;DSH Tool Runtime｜定位已注册的 wrapper；前提是通过适用的治理策略。&quot;,&quot;Wrapper｜打包 toolName / args / callId / Session 等信息，POST 到 Host Bridge。&quot;,&quot;Main｜检查 Bridge 请求，再通过 fallback Map 找到 Office Provider。&quot;,&quot;Provider｜路由到目标编辑器的 callTool。&quot;,&quot;返回｜JSON 结果进入 DSH Tool Runtime，下一次模型请求可读取工具结果。&quot;]],[&quot;工具被移除&quot;,[&quot;模型｜引用一个上一轮仍存在的教学工具名。&quot;,&quot;DSH｜如果工具已从 Registry 移除，无法再正常分派。&quot;,&quot;另一种情况｜如果旧 wrapper 已开始执行但 Main 路由已移除，fallback 找不到 Provider 并抛错。&quot;,&quot;结果｜不能把未执行的工具报告为成功；需由上层处理并重新规划。&quot;]],[&quot;Bridge 未就绪&quot;,[&quot;DSH｜已注册工具并准备回调宿主。&quot;,&quot;Bridge Client｜发现未配置 URL，或回调请求失败。&quot;,&quot;Wrapper｜Bridge 不可用或失败时抛出错误。&quot;,&quot;结果｜工具没有正常结果；Agent 不应伪造执行成功。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 从 Agent Tool Call 到宿主返回</b><div class="hx-buttons"><button type="button">Office 调用</button><button type="button">工具被移除</button><button type="button">Bridge 未就绪</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 18.4 返回结果如何反馈给模型？

真实工具可以返回文本块数组，也可能返回普通对象。Host Tools 使用：

```javascript
function renderHostToolOutput(_args, value) {
  if (Array.isArray(value?.content) && value.content.every(block => block?.type === 'text' && typeof block.text === 'string')) {
    return value.content;
  }
  const text = typeof value === 'string' ? value
    : typeof value?.text === 'string' ? value.text : JSON.stringify(value ?? null);
  return [{ type: 'text', text }];
}
```

[host-tools.mjs · L103–110](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L103-L110)。

文本块可直接保留；其他值转成字符串或 JSON 文本。另外 `presentationMeta` 会在特定结果结构中保留 details 和 isError 等元数据。

所以原生工具返回一个结构化业务结果后，不需要 Electron 自己再写一轮模型调用。Tool Runtime 会按其工具执行流程将结果纳入上下文，随后由 Agent Loop 决定是否继续调用模型或其他工具。

记住：HTTP 回调成功与工具业务成功也不是同一个概念，结构化返回中还可能含有业务错误标记。

---

## 十九、取消与超时：跨进程工具不能只是一个 Promise

我们之前学习过 DSH 的 Effect、Fiber 与 AbortSignal。现在遇到一个真正的产品问题。

假设用户让 Agent 生成一份文档。原生操作可能要几十秒，甚至几分钟。用户点击“停止”时，如果只停止界面显示，Electron 仍继续执行工具，就会出现资源泄漏甚至用户不期望的副作用。

### 19.1 取消信号如何跨 HTTP 边界？

DSH 的 `exec.signal` 不是可以通过 JSON 序列化传递的对象。LobsterAI 采用了连接生命周期来传递取消。

Host Manager 的真实代码：

```typescript
        const controller = new AbortController();
        const onDisconnect = () => controller.abort();
        res.once('close', onDisconnect);
        // A desktop approval or a media render can outlast fetch's five-minute
        // header and body deadlines. Whitespace keeps the JSON response open.
        res.setHeader('content-type', 'application/json');
        const keepalive = setInterval(() => {
          if (!res.destroyed) res.write(' ');
        }, BRIDGE_KEEPALIVE_MS);
        keepalive.unref();
        try {
          if (res.destroyed) return;
          const data = await tool.execute({ ...request, signal: controller.signal });
          if (!res.destroyed) {
            res.end(JSON.stringify(data ?? { ok: true }));
          }
        } finally {
          clearInterval(keepalive);
          res.off('close', onDisconnect);
        }
```

[dshHostManager.ts · L1901–1920](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1901-L1920)。

<figure class="hx"><figcaption>跨进程取消传播链路</figcaption><div class="hx-map"><div><span>用户停止当前 Agent / Tool 执行</span></div><div><span>DSH exec.signal.abort()<small>中止 Host Bridge fetch</small></span></div><div><span>HTTP 回调连接关闭</span></div><div><span class="hx-custom">Electron Main<small>res close → controller.abort()</small></span></div><div><span>Provider.execute(context.signal)<small>可合作取消的原生工作收到信号</small></span></div><div><span>finally<small>清理 keepalive 与监听器</small></span></div></div></figure>

这里用到两个 AbortController 作用域：

- DSH 侧负责终止本次 fetch。
- Electron Main 侧根据请求响应连接的关闭创建本地取消信号，再把信号转交给执行 Provider。

要注意：**取消是协议与工具实现共同完成的合作式能力，不是自动回滚。** 有的 Provider 会检查 signal 并中止耗时操作；例如前面 Office Provider 的 execute 摘录没有继续转交 signal，因此不能仅凭 Bridge 层的取消设计就保证已经发起的所有 Office 操作均能被中断或撤回。

同样，服务器 keepalive 定时发送空白字符只是为了避免长耗时请求的连接过早因空闲而被关闭，它不是模型 token 流，也不是工具进度事件。Tool timeout、HTTP timeout 和实际业务执行时长需要分别考虑。

<figure class="hx"><figcaption>工具完成、失败与取消</figcaption><section data-scenarios="[[&quot;正常返回&quot;,[&quot;DSH｜发起 HTTP 回调，传入本次 exec.signal。&quot;,&quot;Main｜为此请求创建 AbortController，并开始等待工具。&quot;,&quot;Provider｜产生结果并完成 Promise。&quot;,&quot;Main｜返回 JSON，finally 清理定时器和连接监听。&quot;]],[&quot;中途取消&quot;,[&quot;DSH｜工具正在执行，用户停止。&quot;,&quot;Client｜exec.signal 中止 fetch，连接关闭。&quot;,&quot;Main｜res close 触发本地 AbortController.abort()。&quot;,&quot;Provider｜若实现合作式取消，则停止未完成工作；已完成的副作用不会自动回滚。&quot;]],[&quot;工具失败&quot;,[&quot;DSH｜发起已注册工具调用。&quot;,&quot;Main｜Provider 执行中遇到参数或业务问题。&quot;,&quot;Bridge｜将失败返回给 DSH；wrapper 不会伪造成功。&quot;,&quot;Agent｜根据 Tool Runtime 的错误处理继续、报告或结束。&quot;]]]" data-next="下一步"><span class="hx-count"></span><b>交互演示 · 工具完成、失败与取消</b><div class="hx-buttons"><button type="button">正常返回</button><button type="button">中途取消</button><button type="button">工具失败</button></div><div class="hx-track"><i></i></div><output aria-live="polite"></output><div class="hx-actions"><button type="button" data-back>上一步</button><button type="button" data-forward>下一步</button><button type="button" data-restart>重置</button></div></section></figure>

### 19.2 为什么不能用“已注册”代表“有权限执行”？

到现在我们解决的只是工具**接入**，还没有解决工具**治理**。生产级 Agent 至少有三个不同判断：

<figure class="hx"><figcaption>工具能力的三个不同层次</figcaption><div class="hx-map"><div><span>已注册 Registry<small>这个工具具备可调用的定义和执行路由</small></span></div><div><span>已披露 Disclosure<small>此 Session / 当前请求允许模型看到并选择它</small></span></div><div><span>获授权 Approval<small>具体调用满足权限规则或用户审批，才进入 execute</small></span></div></div></figure>

宿主与 DSH 之间的 Bearer secret 校验的是 Bridge 请求来源，并不是用户对具体工具操作的授权。Tool Schema 的参数合法性，也不能证明写文件、访问账号或修改业务数据已经被允许。

下一课将专门研究 `tool-disclosure.mjs`、`approval-guard.mjs` 及其在 Cordis Tool Runtime 中的 Hook；这里不提前把治理逻辑简化成一个 allow=true。

---

## 二十、动手实现 Mini Host Tools：一条真正的本机 HTTP 回调

前半部分我们实现了 Mini Model Bridge。现在实现独立的 Mini Host Tools，体会“描述在 DSH，实现在宿主”的核心思想。

目标：

1. 模拟 Electron Main 侧的 Provider、Descriptor 和按工具名归属的 Map。
2. 模拟 DSH 侧的 Registry 和完整列表同步。
3. 通过真实的本机 HTTP 回调执行一个虚拟表格读取工具。
4. 通过随机生成的临时 secret 验证请求。
5. 测试重复名称、参数错误、热移除和跨 HTTP 取消。

示例在一个 Node.js 进程中模拟两个角色，用真实环回 HTTP 连接把它们分开。它不启动 Electron 或 DSH，不读取或修改任何实际 Office 文件，不把服务暴露在公网，也不代替生产环境完整的安全策略。

保存为 `mini-host-tools.mjs`，使用现代 Node.js 运行。

```javascript
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

// Electron Main（模拟）：真正持有产品工具实现。
let enabled = true;
let executed = 0;
let notifyStarted;
let notifyCancelled;
const provider = {
  listDescriptors() {
    return enabled ? [{
      name: 'mock_office_read',
      description: '读取虚拟表格',
      inputSchema: {
        type: 'object',
        properties: { sheet: { type: 'string' } },
        required: ['sheet'],
      },
    }] : [];
  },
  async execute(name, args, { signal }) {
    assert.equal(name, 'mock_office_read');
    if (typeof args.sheet !== 'string') throw new Error('sheet must be a string');
    if (args.sheet === 'slow') {
      notifyStarted?.();
      try {
        await sleep(10_000, null, { signal });
      } catch (error) {
        notifyCancelled?.();
        throw error;
      }
    }
    executed++;
    return { content: [{ type: 'text', text: 'Mock sheet: ' + args.sheet }] };
  },
};
const owners = new Map();
function collectDescriptors(providers) {
  owners.clear();
  const tools = [];
  for (const p of providers) {
    for (const d of p.listDescriptors()) {
      if (!d.name || owners.has(d.name)) continue;
      owners.set(d.name, p);
      tools.push(d);
    }
  }
  return tools;
}

const secret = randomBytes(24).toString('hex');
const server = createServer(async (req, res) => {
  const reply = (status, data) => {
    if (!res.destroyed) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    }
  };
  if (req.method !== 'POST' || req.url !== '/dsh-bridge/tool-execute') {
    return reply(404, { error: 'Unknown endpoint' });
  }
  if (req.headers.authorization !== 'Bearer ' + secret) {
    return reply(401, { error: 'Unauthorized' });
  }
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  try {
    // 只接收本例自身的有限大小 JSON。
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 16_384) return reply(413, { error: 'Too large' });
    }
    const { toolName, args, sessionId, callId } = JSON.parse(raw);
    const owner = owners.get(toolName);
    if (!owner) return reply(404, { error: 'Unknown tool' });
    const result = await owner.execute(toolName, args, {
      sessionId, callId, signal: abort.signal,
    });
    reply(200, result);
  } catch (error) {
    reply(400, { error: error.message });
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port
  + '/dsh-bridge/tool-execute';

// DSH（模拟）：这里只保存工具定义和转发函数。
const builtins = new Set(['lobster_memory_search']);
const registry = new Map();

function syncHostTools(descriptors) {
  registry.clear(); // 模拟真实动态注册的先清理、后注册
  const skipped = [];
  for (const d of descriptors) {
    if (builtins.has(d.name) || registry.has(d.name)) {
      skipped.push(d.name);
      continue;
    }
    registry.set(d.name, {
      descriptor: d,
      async execute(args, context) {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer ' + secret,
          },
          body: JSON.stringify({
            toolName: d.name, args,
            sessionId: context.sessionId, callId: context.callId,
          }),
          signal: context.signal,
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        return body;
      },
    });
  }
  return { dynamicTools: [...registry.keys()], skipped };
}

async function invoke(name, args, signal) {
  const tool = registry.get(name);
  if (!tool) throw new Error('Tool not registered');
  return tool.execute(args, { sessionId: 's1', callId: 'c1', signal });
}

try {
  // 1. 同名 descriptor 去重，静态工具不可被动态条目覆盖。
  const specs = collectDescriptors([provider, provider]);
  assert.equal(specs.length, 1);
  assert.deepEqual(syncHostTools([
    ...specs, ...specs, { name: 'lobster_memory_search' },
  ]), { dynamicTools: ['mock_office_read'],
        skipped: ['mock_office_read', 'lobster_memory_search'] });

  // 2. 注册不会执行产品能力。
  assert.equal(executed, 0);

  // 3. DSH -> HTTP callback -> Main -> tool result。
  const result = await invoke('mock_office_read', { sheet: 'Summary' });
  assert.equal(result.content[0].text, 'Mock sheet: Summary');
  assert.equal(executed, 1);
  console.log(result.content[0].text);

  // 4. 无凭据的直接请求被拒绝。
  const unauthorized = await fetch(url, { method: 'POST' });
  assert.equal(unauthorized.status, 401);

  // 5. 宿主进行自己的参数校验。
  await assert.rejects(invoke('mock_office_read', {}), /sheet must be a string/);

  // 6. 中止 DSH fetch，宿主感知连接关闭并取消模拟工作。
  const started = new Promise(resolve => { notifyStarted = resolve; });
  const cancelled = new Promise(resolve => { notifyCancelled = resolve; });
  const abort = new AbortController();
  const running = assert.rejects(
    invoke('mock_office_read', { sheet: 'slow' }, abort.signal),
    { name: 'AbortError' },
  );
  await started;
  abort.abort();
  await running;
  await Promise.race([
    cancelled,
    sleep(2_000).then(() => { throw new Error('host cancel timed out'); }),
  ]);
  assert.equal(executed, 1);

  // 7. 禁用 Provider，重新同步，旧动态工具不可调用。
  enabled = false;
  assert.deepEqual(syncHostTools(collectDescriptors([provider])).dynamicTools, []);
  await assert.rejects(invoke('mock_office_read', { sheet: 'Summary' }),
    /Tool not registered/);
  assert(builtins.has('lobster_memory_search'));

  console.log('All 7 host tool checks passed.');
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
```

运行：

```bash
node mini-host-tools.mjs
```

预期输出：

```text
Mock sheet: Summary
All 7 host tool checks passed.
```

这个练习包含两张独立的路由表：

- Main 的 owners：toolName → 真正的执行 Provider。
- 模拟 DSH 的 registry：toolName → 工具描述和 HTTP 转发函数。

两张表并不能互相替代。只有 Main 描述了工具且 DSH 成功注册，正常的 Agent Tool Call 才能沿着路由抵达执行端。

为了减少代码量，示例未复现完整 DSH Value Schema 校验、审批策略、Cordis effect、重新连接或所有异常分支。它重点验证工具注册与真实 HTTP 回调之间的解耦，以及合作式取消传播。

### 20.1 扩展练习：为自己的研究 Agent 接入工具

在现有 mini 实现上增加一个只返回 mock 数据的 `research_get_financial_summary`，不要修改 Mini Registry 的 execute 分发逻辑。

1. 增加一个 ResearchProvider，声明 ticker 必填。
2. 让 OfficeProvider 和 ResearchProvider 同时注册。
3. 禁用 OfficeProvider 并同步完整清单，验证 ResearchProvider 仍可调用。
4. 对照原始 LobsterAI 代码，思考在第三课如何增加按 Session 的 Disclosure 与 Approval Guard。

<details><summary>查看参考答案思路</summary>

```javascript
const researchProvider = {
  listDescriptors: () => [{
    name: 'research_get_financial_summary',
    description: '查询虚拟财务摘要',
    inputSchema: {
      type: 'object',
      properties: { ticker: { type: 'string' } },
      required: ['ticker']
    }
  }],
  async execute(name, args, context) {
    if (name !== 'research_get_financial_summary'
        || typeof args.ticker !== 'string') {
      throw new Error('Invalid research request');
    }
    context.signal?.throwIfAborted();
    return { ticker: args.ticker, text: 'Mock financial summary' };
  }
};

// 完整快照：不必改变 Registry 的通用转发函数。
syncHostTools(collectDescriptors([provider, researchProvider]));
```

现有例子的 provider.enabled 逻辑在外层变量 enabled 中维护。将 enabled 设为 false 后重新同步上述两个 Provider，Office 工具消失，Research 工具仍保留。

启用或禁用工具不是审批行为；真正的权限守卫会在接下来的课程中研究。

</details>

---

## 二十一、Host Tools 源码阅读顺序与测试

建议按照这条链进行 VS Code 跟读：

| 顺序 | 真实源码 | 阅读重点 |
| --- | --- | --- |
| 1 | [cordis.patch.yml](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/cordis.patch.yml#L260-L270) | 插入 Host Tools 插件，和 Disclosure/Approval 的关系 |
| 2 | [dshHostBridgeWiring.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L91-L98) | HostToolProvider 接口 |
| 3 | [dshOfficeToolProvider.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshOfficeToolProvider.ts#L23-L58) | Office descriptors 与真实执行分离 |
| 4 | [dshHostBridgeWiring.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.ts#L717-L758) | 收集工具、Provider 路由、fallback |
| 5 | [dshHostManager.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1154-L1158) | Main → DSH 热同步 |
| 6 | [ops-rpc.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/ops-rpc.mjs#L830-L836) | RPC 到 Cordis 插件 |
| 7 | [host-tools.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L285-L357) | 动态工具生命周期与注册 |
| 8 | [host-tools.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L41-L110) | Schema 转换及 Tool 输出 |
| 9 | [host-tools.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/host-tools.mjs#L201-L283) | Tool wrapper、会话上下文与回调 |
| 10 | [shared-state.mjs](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/dsh-bundles/lobsterai-host/plugins/shared-state.mjs#L272-L307) | HTTP Client、鉴权头、取消信号 |
| 11 | [dshHostManager.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostManager.ts#L1877-L1922) | HTTP Server 反向执行及取消 |
| 12 | [dshHostBridgeWiring.test.ts](https://github.com/netease-youdao/lobsterai/blob/87c83fba5bd7ee2711b323f5580934651270f7dc/src/main/libs/dsh/dshHostBridgeWiring.test.ts#L333-L371) | 上游测试：mock Provider、同步与执行路由 |

上游测试使用 Mock Provider 和模拟 Host Manager，验证 descriptor 同步、内置 Memory handler 及 fallback 动态路由；它没有在该测试中真正修改 Word 文档。这种测试思路与我们刚才写的 Mini Host Tools 一样：先验证编排契约，再验证实际接入的产品能力。

```bash
rg -n 'HostToolProvider|collectDescriptors|syncHostTools' src/main dsh-bundles
rg -n 'createBridgeTool|toDshParameterMap|callLobsterBridge' dsh-bundles
rg -n 'tool-execute|fallbackBridgeTool' src/main/libs/dsh
```

---

## 二十二、第二课总结：接管 Agent 的大脑和手

<figure class="hx"><figcaption>Model Bridge 与 Host Tools 的完整闭环</figcaption><div class="hx-map"><div><span>用户选择模型并提出任务<small>Electron UI → Host RPC → DSH Session</small></span></div><div><span class="hx-custom">Model Bridge<small>Provider / Model / thinking / Context Window → ctx.llm</small></span></div><div><span>模型输出<small>文本或 Tool Call</small></span></div><div><span>DSH Tool Runtime<small>解析工具调用，执行适用的治理流程</small></span></div><div><span class="hx-custom">Host Tools<small>ctx.tools wrapper → 反向 HTTP Bridge → Main Provider</small></span></div><div><span>Tool Result<small>DSH Session / Agent Loop → 下一次模型调用</small></span></div><div><span>用户收到最终结果<small>Electron Host 事件桥接</small></span></div></div></figure>

现在我们可以清楚地看到，LobsterAI 在 Agent Loop 外围做了两件非常重要的事情：

- **Model Bridge 接管模型调用能力**：把产品的模型配置翻译成 DSH 所需的 Adapter / Provider 路由，复用 pi-ai 处理不同协议。
- **Host Tools 接管产品工具能力**：把宿主原生服务的描述与执行分开，在 DSH 注册轻量 wrapper，在 Electron Main 完成真实工作。

它没有用两套不同的 Agent Loop 来适配不同模型，也没有把 Office 等业务逻辑直接塞进 DSH 核心。

本课新增 Host Tools 部分基于同一固定版本的真实源码静态分析；图示和交互为教学模拟，Mini Host Tools 使用本机 HTTP 模拟两个角色，不代表实际 Electron/DSH 产品已做端到端集成测试。

## 下一课：Tool Disclosure 与 Approval Guard

按照六课计划，第三课研究的核心问题是：**工具越来越多时，如何让模型只看到需要的能力，并保证实际执行不会越过权限边界？**

我们将深入：

- `tool-disclosure.mjs`：渐进式工具披露与按 Session 的能力管理。
- `approval-guard.mjs`：执行前权限检查与 Cordis Hook。
- 工具注册、披露、权限判断和用户审批四者之间的关系。
- Host Tools、MCP、Skills 与不同执行场景中的工具治理。

第四课、第五课、第六课仍分别是 Multi-Agent 与 Persona Scope，Memory、Session、Compaction，以及 Scheduler、IM 与 Remote Control。之后继续按专题目录所列的正式六课主线学习，不将补充阅读另计为课次。
