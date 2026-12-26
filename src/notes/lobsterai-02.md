---
title: "DSH 嵌入与 Cordis Bundle"
date: "2026-12-23"
description: "沿着 LobsterAI 的真实启动链路，理解 DSH Runtime 的构建、进程启动、Profile 与 Bundle 的组装，以及如何通过 Cordis 复用、裁剪、替换和扩展 Harness。"
series: agent
topic: lobsterai-practice
lesson: 1
subtitle: "Embedding DeepSeek Harness with Cordis Bundles"
tags: [LobsterAI, DeepSeek Harness, Cordis, Agent, 工程实践]
draft: false
---

**[本课实战源码](https://github.com/moliq1/MoliDSH/tree/main/LobsterAI/lesson-01/)** · [mini-bundle.mjs](https://github.com/moliq1/MoliDSH/blob/main/LobsterAI/lesson-01/mini-bundle.mjs)

仓库保留了本课的两份补丁，并补充了一个可离线运行的插件装配示例。它只模拟本课用到的配置规则。

这一课适合接在之前学习的 DeepSeek Harness（以下简称 DSH）和 Cordis 后面。

之前我们学习的是一个 Agent Harness 内部如何运行；现在我们换一个角度，看看**如何将一个已经实现好的 Harness 嵌入自己的产品，并在不重写整个 Harness 的情况下，对其进行深度定制。**

LobsterAI 正是一个很好的学习案例。

本课主要基于 LobsterAI GitHub 仓库中的三个真实源码文件：

- `build-dsh-runtime.cjs`：如何将 DSH 构建为可随桌面应用分发的运行时。
- `dshRuntime.ts`：如何定位、配置和引导 DSH Runtime。
- `cordis.patch.yml`：如何通过 Cordis 定制 DSH 的插件、服务和 Agent 能力。

为了串联完整的启动流程，我们还会涉及 `dshProfileManager.ts` 和 `dshHostManager.ts`。

## 一、先建立整体认知

LobsterAI 并不是从零开始实现一套 Agent Harness，也不是简单地在 DSH CLI 外面套上一层 Electron UI。

它采用的是一种更深入的集成方式：

<figure class="hx"><figcaption>LobsterAI 与 DeepSeek Harness 的逻辑架构（简化）</figcaption><div class="hx-map"><div><span>LobsterAI 桌面应用<small>Electron · React · 聊天界面 · 设置 · 任务管理</small></span></div><div><span>LobsterAI Host<small>进程管理 · IPC · Profile 管理 · Host Bridge</small></span></div><div><span>DeepSeek Harness Runtime<small>Cordis Context / Plugin Runtime</small></span></div><div><span>DSH 原生能力<small>Agent Loop · Session · Tool Runtime · 模型调用 · 上下文管理</small></span><span class="hx-custom">LobsterAI Bundle<small>插件裁剪 · 服务替换 · Agent Preset · Host Bridge · 自定义工具</small></span></div><div><span>LLM Provider / 模型 / 外部工具</span></div></div></figure>

其中最值得学习的是：**LobsterAI 保留了 DSH 的 Agent 基础设施，但通过 Cordis 改变了实际运行的插件集合、服务实现以及 Agent 的能力组合。**

这正是 Cordis 插件化架构在真实产品中的价值。

它让 LobsterAI 能够进行四类操作：

| 操作 | 含义 | LobsterAI 中的例子 |
| --- | --- | --- |
| 复用 | 保留 DSH 已经实现的功能 | Shell、文件操作、Session |
| 裁剪 | 禁用宿主产品不需要的插件 | 原生定时任务、Office 工具 |
| 替换 | 改变某项功能的实现 | Web Search、上下文压缩 |
| 扩展 | 添加 DSH 原本没有的产品能力 | Host Bridge、自定义 Agent 委派 |

不过，在研究 Cordis 之前，我们首先要解决一个更基础的问题：DSH 是如何进入 LobsterAI 安装包的？

---

## 二、build-dsh-runtime.cjs：如何将 DSH 嵌入产品

源码：[scripts/build-dsh-runtime.cjs](https://github.com/netease-youdao/lobsterai/blob/main/scripts/build-dsh-runtime.cjs)

### 2.1 LobsterAI 是直接引用 DSH 源码的吗？

不是。

在本课读取的 LobsterAI 主分支中，它在 `package.json` 里指定了 DSH 的发行版本。

```json
{
  "dsh": {
    "version": "0.3.0-rc.3",
    "npm": "@deepseek-ai/dsh",
    "pnpm": "11.28.5"
  }
}
```

这里省略了其他配置。

源码：[package.json](https://github.com/netease-youdao/lobsterai/blob/main/package.json)

这意味着 LobsterAI 使用的是 DSH 发布到 npm 的软件包，再经过二次构建形成自己的 Runtime，而不是将整个 DSH 源码仓库复制进项目。

与我们平时开发 Node.js 项目不同，它也不是简单执行：

```bash
npm install @deepseek-ai/dsh
```

因为作为一个桌面产品，LobsterAI 必须考虑：

- 用户电脑上可能没有 Node.js。
- 用户电脑上可能没有 npm 或 pnpm。
- Windows 和 macOS 需要不同的原生依赖。
- DSH 的版本必须与 LobsterAI 的扩展插件兼容。
- 安装包需要尽可能小。
- DSH 某些底层行为需要进行适配。

因此 LobsterAI 有专门的 Runtime 构建脚本。

### 2.2 Runtime 构建流程

<figure class="hx"><figcaption>Runtime 构建流程</figcaption><div class="hx-map"><div><span>package.json<small>指定 DSH 与 pnpm 版本</small></span></div><div><span>下载并解压 DSH<small>npm pack → tar extract</small></span></div><div><span>修改 manifest，安装生产依赖<small>处理平台、CPU 架构与原生模块</small></span></div><div><span>打包独立的 pnpm<small>供 DSH 插件管理器使用</small></span></div><div><span class="hx-custom">应用 LobsterAI 代码补丁<small>scripts/dsh-patches/&lt;version&gt;/</small></span></div><div><span>裁剪并校验 Runtime<small>删除不必要的文件，检查运行依赖</small></span></div><div><span>可分发的 DSH Runtime<small>vendor/dsh-runtime/</small></span></div></div></figure>

下面我们挑选几个关键步骤，看真实代码。

### 2.3 下载并安装 DSH

源码中的下载逻辑：

```javascript
const packArgs = [
  'pack',
  `${dshPackage}@${dshVersion}`,
  '--pack-destination',
  stagingDir,
  '--loglevel=error'
];

if (registry) packArgs.push(`--registry=${registry}`);

runOrFail('npm', packArgs, { cwd: stagingDir }, 'npm pack');
```

相当于执行：

```bash
npm pack @deepseek-ai/dsh@0.3.0-rc.3
```

接下来，脚本解压发行包，检查软件包的名称和版本是否正确，再复制到目标目录。

随后修改 DSH 的 `package.json`：

```javascript
delete runtimePkg.devDependencies;
delete runtimePkg.scripts;
runtimePkg.dependencies.zod = sharedZodVersion;
```

这里做了三件事：

1. 移除开发依赖。
2. 移除 DSH 根软件包自己的生命周期脚本。
3. 固定共享的 Zod 版本。

注意，第二项并不意味着所有依赖的安装脚本都被禁用了。像 `node-pty` 这样的原生模块，仍然需要相应的安装步骤。

固定 Zod 版本也值得关注：多个 Cordis 插件运行在同一个 Runtime 中，某些共享依赖需要保持兼容，不能任由每个插件加载不同版本。

源码：[下载、解压和安装依赖，L505–570](https://github.com/netease-youdao/lobsterai/blob/main/scripts/build-dsh-runtime.cjs#L505-L570)

### 2.4 随产品打包 pnpm

这是一个容易忽视的细节。

DSH 本身支持插件安装、升级和管理，因此用户在运行 LobsterAI 时，可能需要动态安装新的 Cordis 插件。

但用户不一定安装过 pnpm。

LobsterAI 调用：

```javascript
bundlePnpm();
```

将固定版本的 pnpm 作为独立的软件包放入 Runtime 中。

构建后的目录结构大致如下：

```text
vendor/
└── dsh-runtime/
    ├── mac-arm64/
    ├── mac-x64/
    ├── win-x64/
    └── current/
        ├── package.json
        ├── lib/
        │   └── bin.js
        ├── node_modules/
        │   ├── @deepseek-ai/
        │   └── ...
        ├── package-manager/
        │   └── pnpm/
        │       ├── package.json
        │       └── ...
        └── runtime-build-info.json
```

这是简化后的目录结构。在开发环境中，`current` 实际上可以通过软链接或 Windows Junction 指向当前平台的构建产物。

之所以把 pnpm 放在 `package-manager/pnpm`，而不是 DSH 自己的 `node_modules` 中，是为了避免包管理器进入 DSH 的依赖图，影响其正常的插件依赖管理。

源码：[打包 pnpm，L572–578](https://github.com/netease-youdao/lobsterai/blob/main/scripts/build-dsh-runtime.cjs#L572-L578)

### 2.5 应用底层代码补丁

这一步非常重要。

LobsterAI 虽然大量使用 Cordis 进行定制，但 Cordis 并不能解决所有兼容性问题。

`build-dsh-runtime.cjs` 还会寻找对应 DSH 版本的代码补丁：

```javascript
const patchesDir = path.join(
  rootDir,
  'scripts',
  'dsh-patches',
  dshVersion
);
```

然后逐个执行：

```javascript
for (const patchFile of listPatchFiles()) {
  // 加载补丁模块
  const transform = require(patchFile);

  // 修改 Runtime 中的实际文件
  transform.apply(outDir);
}
```

上面省略了原代码中的异常处理和日志逻辑。

补丁目录中包含诸如：

- `03-hmr-electron-module-binding.cjs`
- `18-plugin-runtime.cjs`
- `20-gateway-retry.cjs`

这些补丁针对的是 DSH 已经发布的 JavaScript 软件包及其安装后的依赖树。

换句话说，这里是真正的**修改代码**，而不是通过 Cordis 重新组合插件。

源码：[构建时补丁逻辑，L580–604](https://github.com/netease-youdao/lobsterai/blob/main/scripts/build-dsh-runtime.cjs#L580-L604)

因此要区分 LobsterAI 中两种不同的 Patch：

| | 构建时 Patch | Cordis Patch |
| --- | --- | --- |
| 文件 | `scripts/dsh-patches/*.cjs` | `cordis.patch.yml` |
| 执行阶段 | Runtime 构建时 | Runtime 启动及配置装载时 |
| 修改对象 | JavaScript 实现文件 | 插件树及配置 |
| 用途 | 底层兼容、行为修复 | 产品功能定制 |
| 对上游升级的耦合 | 通常较高 | 相对较低 |

**LobsterAI 的策略不是完全避免修改 DSH，而是尽可能使用可组合的插件完成产品定制，无法通过插件解决的问题才使用代码补丁。**

### 2.6 Runtime 裁剪与验证

最后：

```javascript
const prunedHeavyPackages = pruneRuntime();

verifyRuntimeLayout();
```

构建脚本会裁剪不需要的测试、文档、源码映射、其他平台的原生预编译文件，以及一些体积较大的可选依赖，例如部分 LibreOffice 和 Sherpa ONNX 相关软件包。

同时，它还会验证：

- DSH CLI 入口是否存在。
- 必要的 Cordis 插件软件包是否存在。
- Web 前端是否存在。
- pnpm 是否正确打包。
- Zod 版本是否符合要求。
- 原生模块是否包含目标平台需要的文件。

构建信息最终写入 `runtime-build-info.json`，包括 DSH 版本、pnpm 版本、目标平台、补丁哈希和构建器版本等。

下次构建时，脚本会利用这些信息判断是否可以复用已有 Runtime。

这提高了构建的一致性和可追溯性，但还不能简单等同于所有传递依赖都完全锁定的可复现构建。

---

## 三、dshRuntime.ts：如何启动嵌入式 DSH

源码：[src/main/libs/dshRuntime.ts](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dshRuntime.ts)

上一节解决的是构建问题。

这一节解决的是：用户双击 LobsterAI 图标以后，已经打包好的 DSH 如何真正运行起来？

### 3.1 寻找 DSH Runtime

`dshRuntime.ts` 中首先定义了几个重要的路径：

```typescript
export const DSH_RUNTIME_ENTRY_RELPATH = 'lib/bin.js';

export const DSH_PNPM_PACKAGE_RELPATH = 'package-manager/pnpm';

export const DSH_LAUNCHER_DIR_NAME = 'dsh-launcher';

export const DSH_LAUNCHER_FILENAME = 'launch.mjs';
```

第一个路径就是 DSH 的 CLI 入口。

随后，`resolveDshRuntimeCandidates()` 根据当前是否为打包后的 Electron 应用，返回不同的 Runtime 查找路径。

<figure class="hx"><figcaption>开发环境与发行环境的 Runtime 位置</figcaption><div class="hx-map"><div><span>开发环境<small>从项目目录定位：vendor/dsh-runtime/current/</small></span><span>发行环境<small>从资源目录定位：resources/app.asar/dsh-runtime 或 resources/dsh-runtime/</small></span></div><div><span>验证 Runtime 必要文件<small>lib/bin.js、node_modules、DSH Web 前端</small></span></div></div></figure>

源码：[Runtime 路径解析，L79–100](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dshRuntime.ts#L79-L100)

### 3.2 Electron 本身也可以作为 Node.js 运行时

在普通 Node.js 环境下，我们可能这样启动 DSH：

```bash
node lib/bin.js
```

但是用户的电脑不一定有 Node.js。

Electron 本身包含 Node.js 运行时。通过设置环境变量：

```bash
ELECTRON_RUN_AS_NODE=1
```

Electron 可执行程序就可以在相应模式下执行 Node.js 脚本。

因此，LobsterAI 可以利用自身已经携带的 Electron 运行时启动 DSH，用户不必另外安装 Node.js 才能使用嵌入式 Harness。

不仅如此，pnpm 也可以采用相同的运行方式。

真实的 `buildDshPackageManager()` 最终返回：

```typescript
return {
  command: electronPath,
  args: [pnpmEntry],
  env
};
```

它构造的 `env` 中包含 `ELECTRON_RUN_AS_NODE`，同时还会设置 PATH 和相关工具链路径。

源码：[buildDshPackageManager，L212–223](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dshRuntime.ts#L212-L223)

### 3.3 为什么还需要生成一个 launch.mjs？

这是第二个很值得学习的设计。

LobsterAI 不只是直接执行 `lib/bin.js`，还会生成一个 Launcher，将它自己打包的 pnpm 注入 DSH。

真实源码：

```typescript
export function buildDshLauncherSource(
  entryFileUrl: string,
  packageManager: DshPackageManager
): string {
  return [
    // 省略生成文件中的说明注释
    `import { runCli } from ${JSON.stringify(entryFileUrl)};`,
    '',
    `await runCli({ packageManager: ${JSON.stringify(packageManager, null, 2)} });`,
    '',
  ].join('\n');
}
```

源码：[buildDshLauncherSource，L225–239](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dshRuntime.ts#L225-L239)

不要被这里的 TypeScript 和字符串模板吓到。

它实际上就是在动态生成下面这样的 JavaScript 文件（路径为教学示例）：

```javascript
import { runCli } from 'file:///path/to/dsh-runtime/lib/bin.js';

await runCli({
  packageManager: {
    command: '/path/to/Electron',
    args: ['/path/to/pnpm-entry.js'],
    env: {
      ELECTRON_RUN_AS_NODE: '1'
    }
  }
});
```

这里的核心只有一句：

```javascript
await runCli({ packageManager });
```

DSH 提供了可以被宿主程序调用的 `runCli()` 入口，而不只是提供一个独立运行的命令行程序。

LobsterAI 利用这个入口注入了自己的包管理器实现。

<figure class="hx"><figcaption>Launcher 注入包管理器</figcaption><div class="hx-map"><div><span>LobsterAI 生成 launch.mjs</span></div><div><span>runCli({ packageManager })</span></div><div><span>DSH 启动逻辑<small>正常运行 Harness</small></span><span class="hx-custom">自带的 pnpm<small>接管插件包管理</small></span></div></div></figure>

从软件架构角度看，这也是一种**依赖注入**。

不过，它和我们之前学习的 Cordis Service DI 不完全一样。这里使用的是普通 JavaScript 函数参数注入。

还有一个源码细节值得注意：Launcher 使用的是静态 `import`，而不是动态 `import()`。源码注释说明，这样可以让 DSH 自身处于 Host 的模块依赖图中，避免在 DSH 的 HMR（热模块替换）机制下被错误地当成可重载模块。

### 3.4 LobsterAI 与 DSH 是不同的进程

当前真正负责启动 DSH 子进程的是 `dshHostManager.ts`。

它准备好参数，然后创建 `SupervisedProcess`：

```typescript
const args = [
  ...DSH_NODE_EXEC_ARGV,
  launchEntryPath,
  '--profile',
  this.launchProfile,
  '--no-open',
  '--host',
  '127.0.0.1',
  '--port',
  '0',
];

const child = new SupervisedProcess({
  executable: this.options.executablePath,
  args,
  options: {
    cwd: this.dshHomeDir,
    env: childEnv,
    windowsHide: true,
  },
});
```

源码：[dshHostManager.ts，L1601–1621](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dsh/dshHostManager.ts#L1601-L1621)

这里需要理解几个参数：

| 参数 | 作用 |
| --- | --- |
| `--profile` | 指定 DSH 使用哪个插件配置环境 |
| `--no-open` | 不自动打开系统浏览器 |
| `--host 127.0.0.1` | 在本地回环地址提供服务 |
| `--port 0` | 由系统分配可用端口 |
| `cwd` | 设置子进程工作目录 |
| `env` | 注入 DSH 运行环境 |

`dshRuntime.ts` 中也存在 `buildDshWebArgs()` 这样的辅助函数，它使用 `web` 子命令，但当前 `DshHostManager` 的实际启动路径使用的是上述 Profile 方式，阅读源码时不要将两者混为一谈。

<figure class="hx"><figcaption>两个进程的分工及通信</figcaption><div class="hx-map"><div><span>进程 A · Electron 主进程<small>DshHostManager：启动 · 监控 · 恢复 · 状态同步</small></span></div><div><span>↕ 双向通信<small>本地 WebSocket / RPC 等通信</small></span></div><div><span>进程 B · DSH Host 子进程<small>Cordis Plugin Runtime</small></span></div><div><span>Agent</span><span>Session</span><span>Tools</span></div></div></figure>

也就是说，LobsterAI 的 Electron 主进程不需要亲自执行 Agent Loop。

它负责管理 DSH 的整个生命周期，并通过接口与 DSH 交互。

### 3.5 独立的 DSH 运行环境

LobsterAI 还会配置自己的 `DSH_HOME`。

当前实际的环境隔离逻辑位于 `dshProfileManager.ts`，其中包括：

```typescript
env.DSH_HOME = params.dshHomeDir;

env.DSH_AGENTS_HOME = path.join(
  params.dshHomeDir,
  'agents-home'
);

env.DSH_TELEMETRY_DISABLED = '1';
```

同时还会过滤继承自外部环境的部分 DSH、DeepSeek 和包管理器配置，并为 npm、pnpm 配置独立缓存。

这样，用户即使在电脑上同时安装了官方 DSH CLI 和 LobsterAI，两者也不会默认共用同一套 DSH 配置环境。

源码：[buildIsolatedDshBaseEnv，L54–99](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dsh/dshProfileManager.ts#L54-L99)

注意，这里是进程运行环境和应用状态层面的隔离，并不等同于严格的操作系统安全沙箱。

---

## 四、Cordis Bundle 到底是什么？

现在进入这节课最核心的部分。

之前已经学习过 Cordis 的 Context、Plugin、Service、DI 和生命周期。

我们知道，Cordis 可以通过这种方式加载插件：

```typescript
ctx.plugin(SomePlugin, config);
```

一个 Harness 可以由多个插件组成：

```typescript
ctx.plugin(SessionPlugin);
ctx.plugin(AgentPlugin);
ctx.plugin(LLMPlugin);
ctx.plugin(ToolPlugin);
ctx.plugin(WebSearchPlugin);
```

但如果有几十个甚至几百个插件，每一个都通过 JavaScript 手工注册，管理起来就会越来越困难。

DSH 在 Cordis 之上进一步引入了 Profile 和 Bundle 等组织方式。

### 4.1 Plugin、Bundle 和 Profile 的区别

<figure class="hx"><figcaption>概念示意：Profile 组合多个 Bundle，每个 Bundle 声明或调整多个 Plugin</figcaption><div class="hx-scope"><b>Profile：完整的运行配置</b><div class="hx-group"><b>Bundle A：dsh-base</b><div class="hx-members"><span>Agent</span><span>Session</span><span>LLM</span></div></div><div class="hx-group"><b>Bundle B：dsh-web-app</b><div class="hx-members"><span>Web App</span><span>Gateway</span></div></div><div class="hx-group hx-custom"><b>Bundle C：LobsterAI Host</b><div class="hx-members"><span>Model Bridge</span><span>Search Bridge</span><span>Host Tools</span><span>Approval Guard</span></div></div><div class="hx-group hx-dashed">其他可选 Bundle / 第三方 Bundle</div></div></figure>

简单来说：

| 概念 | 理解方式 |
| --- | --- |
| Plugin | 一个功能模块 |
| Service | 插件向其他插件提供的能力 |
| Context | 插件和服务所处的运行环境 |
| Bundle | 一组插件及其配置、修改声明 |
| Profile | 一套完整运行环境的组装配置 |
| Runtime | 实际运行这套环境的程序与依赖 |

Bundle 不一定意味着一份独立的 Agent Runtime。

在 LobsterAI 中，它可以是一个普通的 ESM 软件包，包含 YAML 配置和一些插件文件，并共享 DSH Runtime 中已有的 Cordis 服务和依赖。

### 4.2 LobsterAI Host Bundle 的真实结构

源码目录：[dsh-bundles/lobsterai-host](https://github.com/netease-youdao/lobsterai/tree/main/dsh-bundles/lobsterai-host)

```text
dsh-bundles/
├── lobsterai-host/
│   ├── package.json
│   ├── cordis.patch.yml
│   └── plugins/
│       ├── log-forwarder.mjs
│       ├── model-bridge.mjs
│       ├── web-search-bridge.mjs
│       ├── persona-scope.mjs
│       ├── host-tools.mjs
│       ├── tool-disclosure.mjs
│       ├── agent-delegation.mjs
│       ├── compaction-engine.mjs
│       ├── approval-guard.mjs
│       └── ...
└── lobsterai-channels/
    ├── package.json
    ├── cordis.patch.yml
    └── plugins/
```

Host Bundle 的 `package.json` 中有下面这段声明：

```json
{
  "name": "@lobsterai/dsh-bundle",
  "type": "module",
  "dsh": {
    "bundle": {
      "patch": [
        "./cordis.patch.yml"
      ]
    }
  }
}
```

源码：[Host Bundle package.json](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/package.json)

因此，DSH 在装载这个 Bundle 时，就可以找到对应的 `cordis.patch.yml`。

这个软件包还通过 `peerDependencies` 声明了对 DSH Agent、Session、LLM、Tools、Web、Compaction 等软件包的依赖关系。

它不是重新实现一套 Cordis 运行环境，而是进入已有的运行环境中，与原有模块协同工作。

### 4.3 LobsterAI 如何组合 Bundle

真实的 `dshProfileManager.ts` 中有以下配置：

```typescript
const CORE_MANAGED_BUNDLES = [
  DSH_BASE_BUNDLE_NAME,
  DSH_WEB_APP_BUNDLE_NAME,
  DSH_HOST_BUNDLE_NAME,
] as const;
```

三个核心 Bundle 的顺序是：

```text
@deepseek-ai/dsh-base
@deepseek-ai/dsh-web-app
@lobsterai/dsh-bundle
```

如果 Channels Bundle 存在，还会添加 Channels Bundle。

然后将用户已经安装的其他 Bundle 保留下来：

```typescript
const bundles = [
  ...managedBundles,
  ...preservedUserBundles
];
```

源码：[mergeAppOwnedProfileManifest，L343–425](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dsh/dshProfileManager.ts#L343-L425)

<figure class="hx"><figcaption>Profile 组合 Bundle 的顺序</figcaption><div class="hx-map"><div><span>DSH Base<small>提供 Agent 基础运行能力</small></span></div><div><span>DSH Web App<small>加入 Web 应用与通信相关配置</small></span></div><div><span class="hx-custom">LobsterAI Host Bundle<small>禁用、修改、新增插件及 Agent Preset</small></span></div><div><span>Channels Bundle 与其他可选 Bundle<small>在核心组合之后继续装载</small></span></div><div><span>用于 LobsterAI 的插件配置</span></div></div></figure>

还有一个很好的工程实践：LobsterAI 不会通过覆盖用户自己的 `cordis.patch.yml` 来维护产品功能。

它管理自己的 Host Bundle，同时尽量保留用户已有的 Profile 配置、第三方 Bundle 和用户 Patch。

这相当于将**产品维护的配置与用户维护的配置分开**。

---

## 五、cordis.patch.yml：复用、裁剪、替换与扩展 DSH

源码：[dsh-bundles/lobsterai-host/cordis.patch.yml](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/cordis.patch.yml)

如果这一课只仔细阅读一个文件，我建议就是这个。

它可以让你非常直观地看到，一个成熟的 Agent 产品究竟是如何建立在通用 Harness 之上的。

### 5.1 先理解几个关键字段

```yaml
- id: some-plugin
  name: '@example/some-plugin'
  disabled: false
  config:
    option: value
```

| 字段 | 含义 |
| --- | --- |
| `id` | 插件实例的标识，也是 Patch 定位目标的重要依据 |
| `name` | 插件的模块路径或软件包名称 |
| `disabled` | 是否禁用插件 |
| `config` | 传给插件的配置 |
| `insert` | 向插件配置树中插入新的插件声明 |

`id` 和 `name` 并不是一个概念。

例如，同一个插件实现可以被用于不同的插件实例，而这些实例可以具有不同的标识和配置。

接下来分别看 LobsterAI 如何使用它们。

## 六、复用：保留 DSH 的核心 Agent 能力

LobsterAI 并没有重新实现完整的 Agent Loop、Session 和工具运行系统。

对于已经满足要求的功能，直接使用 DSH 的实现即可。

以下是真实的 Agent Preset 中的片段：

```yaml
- id: agent-instructions
  name: '@deepseek-ai/dsh-agent-instructions'
  config:
    maxBytes: 32768

- id: time-context
  name: '@deepseek-ai/dsh-time-context'

- id: tool-fs
  name: '@deepseek-ai/dsh-tool-fs'
  config:
    applyPatch: false

- id: tool-jobs
  name: '@deepseek-ai/dsh-tool-jobs'
  config:
    completionDelivery: quiet

- id: tool-skill
  name: '@deepseek-ai/dsh-tool-skill'
  config:
    catalogDescriptionMaxLength: 100
```

你可以看到，LobsterAI 大量复用了 DSH 提供的插件：

| DSH Plugin | 复用的能力 |
| --- | --- |
| `dsh-agent-instructions` | Agent 指令 |
| `dsh-time-context` | 时间上下文 |
| `dsh-tool-bash` | Bash 工具 |
| `dsh-tool-pwsh` | PowerShell 工具 |
| `dsh-tool-fs` | 文件操作 |
| `dsh-tool-fs-search` | 文件检索 |
| `dsh-tool-jobs` | 后台任务 |
| `dsh-tool-skill` | Skill 调用 |
| `dsh-tool-todo` | 任务列表 |
| `dsh-tool-ask-user` | 用户询问 |

更有意思的是，它还可以根据操作系统决定启用哪个插件：

```yaml
- id: tool-bash
  name: '@deepseek-ai/dsh-tool-bash'
  disabled: !!js process.platform === 'win32'

- id: tool-pwsh
  name: '@deepseek-ai/dsh-tool-pwsh'
  disabled: !!js process.platform !== 'win32'
```

<figure class="hx hx-lobster-os"><figcaption>交互演示：按平台选择插件</figcaption><section><label>操作系统 <select aria-label="操作系统" data-os><option value="darwin">macOS</option><option value="win32">Windows</option><option value="linux">Linux</option></select></label><output aria-live="polite"><div class="hx-record"><b>process.platform</b><span>darwin</span></div><div class="hx-record"><b>tool-bash</b><span>disabled: false · 启用</span></div><div class="hx-record"><b>tool-pwsh</b><span>disabled: true · 禁用</span></div></output></section></figure>

这段配置展示了插件化的一个明显优势：不需要在 Agent Loop 中写一堆针对操作系统的特殊处理代码。

只需要在组装 Agent 的时候，选择适合当前环境的插件。

---

## 七、裁剪：禁用不符合产品需求的插件

DSH 是一个通用 Harness，所以它可能包含 LobsterAI 不需要的功能。

### 7.1 禁用遥测和原生账号插件

真实源码：

```yaml
- id: session-log-deepseek
  disabled: true

- id: plugin-package-inventory-deepseek
  disabled: true

- id: session-telemetry-otel
  disabled: true

- id: deepseek-account
  disabled: true

- id: llm-deepseek-account
  disabled: true

- id: desktop-product-telemetry
  disabled: true

- id: product-analytics
  disabled: true
```

这使这些指定的上游插件处于禁用状态。

不需要删除上游实现，不需要逐个修改有关这些插件的调用代码。当然，这也不能据此推断 LobsterAI 的所有功能都不涉及联网或任何产品数据收集。

源码：[cordis.patch.yml，L12–33](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/cordis.patch.yml#L12-L33)

### 7.2 禁用 DSH 原有的定时任务

这是一个非常典型的产品化案例。

LobsterAI 已经有自己的任务调度系统 `LobsterScheduler`，使用 SQLite 管理任务，并支持桌面界面和消息投递。

因此，DSH 原生的定时任务插件不再需要。

```yaml
- id: schedule
  disabled: true

- id: ui-schedule
  disabled: true
```

LobsterAI 将自己的调度功能以 `lobster_schedule` 工具暴露给 Agent。

<figure class="hx"><figcaption>原生 DSH 与 LobsterAI 的定时任务实现</figcaption><div class="hx-map hx-parallel"><div><span>原生 DSH</span><span>LobsterAI</span></div><div><span>Agent</span><span>Agent</span></div><div><span>DSH Schedule</span><span class="hx-custom">lobster_schedule</span></div><div><span>DSH 调度实现</span><span>LobsterScheduler<small>SQLite · IM · Desktop UI</small></span></div></div></figure>

这样做避免了产品内同时存在两套定时任务管理系统。

### 7.3 禁用不必要的上下文与工具

例如：

```yaml
- id: mcp-resources
  disabled: true

- id: workspace-changes
  disabled: true

- id: ui-deliverables
  disabled: true

- id: office-kit
  disabled: true

- id: skill-office
  disabled: true
```

这些配置并不只是为了让用户界面更简洁。

按照源码注释：

- LobsterAI 内置的 MCP Server 不使用 MCP Resources，禁用后可以减少每轮请求中不必要的工具和提示词。
- LobsterAI 自己按需计算工作区变更，因此不需要 DSH 每轮执行相应的 Git 工作区快照操作。
- LobsterAI 自己提供相关 Office 能力，因此可以裁剪 DSH 的部分重型 Office 依赖。

最后这一点也呼应了前面的 Runtime 构建。

<figure class="hx"><figcaption>构建层裁剪与 Cordis 层裁剪</figcaption><div class="hx-scope"><div class="hx-members"><span>构建层裁剪<small>删除不需要的重型依赖，减小 Runtime 体积。</small></span><span>Cordis 层裁剪<small>确保相应插件不在运行时被启用。</small></span></div></div></figure>

这是两个层面的配合。如果只删除依赖，却不禁用仍然依赖它的插件，Runtime 启动时就可能出现模块缺失问题。

源码：[cordis.patch.yml，L40–87](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/cordis.patch.yml#L40-L87)

---

## 八、替换：利用 Cordis Service 改变功能实现

这部分最能体现之前学习的 Cordis Service 和 DI 的实际价值。

### 8.1 Web Search 服务替换

DSH 自带自己的搜索能力。

但 LobsterAI 希望根据不同的模型提供商，采用不同的搜索策略。

它先禁用了原生搜索插件：

```yaml
- id: web-search-deepseek
  disabled: true

- id: web-deepseek-api
  disabled: true
```

然后插入自定义插件：

```yaml
- insert:
    # 其他插件省略

    - id: lobster-web-search-bridge
      name: './plugins/web-search-bridge.mjs'
```

根据该 YAML 的源码注释，自定义搜索 Bridge 负责对 `ctx.web` 的搜索进行路由：

- 使用符合条件的个人 DeepSeek 官方 API Key 时，先尝试 DeepSeek 原生搜索，失败后回退。
- LobsterAI 套餐模型或其他第三方模型，走 LobsterAI 自己的浏览器搜索能力。

<figure class="hx"><figcaption>Web Search 服务替换与路由</figcaption><div class="hx-map"><div><span>Agent / tool-web<small>继续复用 DSH 的 Web 工具</small></span></div><div><span>ctx.web<small>Cordis 服务访问入口</small></span></div><div><span class="hx-custom">lobster-web-search-bridge<small>根据模型和 Provider 选择搜索路径</small></span></div><div><span>DeepSeek 原生搜索<small>符合条件的官方 API Key；失败时回退到应用内搜索</small></span><span>LobsterAI 搜索<small>其他模型或套餐模型</small></span></div></div></figure>

源码：[搜索策略配置，L94–108](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/cordis.patch.yml#L94-L108)

这其实就是我们之前学习的依赖倒置。

Agent 依赖的是 Web 服务的抽象，而不是某一个特定的搜索引擎实现。

用一个简化的 JavaScript 示例来理解（不是原仓库源码）：

```javascript
async function webSearchTool(ctx, query) {
  return await ctx.web.search(query);
}
```

原本：

```text
ctx.web → DeepSeekSearch
```

替换以后：

```text
ctx.web → LobsterWebSearchBridge
```

`webSearchTool()` 本身不需要因此被重新实现。

**这就是 Cordis Service 替换的价值：消费者不变，服务实现可以改变。**

### 8.2 替换 Context Compaction

我们之前学习 DSH Context Engineering 时，研究过上下文压缩的重要性。

LobsterAI 对 DSH 的压缩策略进行了两层调整。

第一层，修改已有插件的配置：

```yaml
- id: compaction-basic
  config:
    headroomTokens: 8192
```

源代码注释解释，原来的 65,536 token 预留量对一些较小上下文窗口的模型不合适，因此改为 8,192。

我们可以用源码注释里的计算关系，直观地看一下这个参数为什么重要。

<figure class="hx hx-lobster-compaction"><figcaption>交互演示：Compaction Headroom</figcaption><section><p>用于解释源码注释中上下文预算问题的简化模型。</p><div class="hx-lobster-fields"><label>模型上下文窗口 <select data-window aria-label="模型上下文窗口"><option value="64000">64K</option><option value="128000">128K</option><option value="200000">200K</option></select></label><label>Headroom Tokens <select data-headroom aria-label="Headroom Tokens"><option value="65536">DSH 原配置：65,536</option><option value="8192" selected>LobsterAI 配置：8,192</option></select></label></div><output aria-live="polite"><div class="hx-record"><b>输入预算</b><span>39,424 tokens · 预算有效</span></div></output><div class="hx-budget" role="img" aria-label="上下文预算分布"><i data-input style="width:61.6%"></i><i data-output style="width:25.6%"></i><i data-reserved style="width:12.8%"></i></div><div class="hx-legend"><span>输入预算</span><span>输出预留 16,384</span><span>Headroom</span></div><p class="hx-help">这里固定输出预算用于教学。真实的 Compaction 触发条件还涉及其他模型和运行时配置。若预算无效，图中仅显示窗口内的占用部分。</p></section></figure>

第二层，则是替换 Agent Preset 内的实际压缩引擎。

真实源码：

```yaml
- id: compaction
  name: cordis:group
  group: true
  isolate:
    compaction: true
    toolResultPruner: true
  config:
    - id: compaction-basic
      name: '@lobsterai/dsh-bundle/plugins/compaction-engine.mjs'
      config:
        headroomTokens: 8192

    - id: command-compact
      name: '@deepseek-ai/dsh-command-compact'

    - id: tool-result-pruner
      name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
      config:
        thresholdChars: 8192
        headChars: 4096
        tailChars: 1024
```

这里可以看到两种操作的区别：

```yaml
- id: compaction-basic
  config:
    headroomTokens: 8192
```

这是**修改配置**。

而：

```yaml
- id: compaction-basic
  name: '@lobsterai/dsh-bundle/plugins/compaction-engine.mjs'
```

这是 Agent Preset 内对压缩功能实际实现的定制。

LobsterAI 保留了 DSH 的压缩命令和工具结果裁剪插件，但将压缩引擎换成自己的实现。

### 8.3 为什么使用 cordis:group 和 isolate？

这段配置值得单独理解：

```yaml
name: cordis:group
group: true
isolate:
  compaction: true
  toolResultPruner: true
```

`cordis:group` 将一组相关插件组织到一起，并通过 `isolate` 对指定服务进行作用域隔离。

<figure class="hx"><figcaption>服务作用域：指定服务在隔离的组内组织，而非启动新进程</figcaption><div class="hx-scope"><b>外层 Host Context</b><div class="hx-group">外层 compaction 服务及其他全局服务</div><div class="hx-group hx-custom hx-dashed"><b>隔离作用域 · Agent Compaction Group</b><div class="hx-members"><span>自定义 Compaction Engine<small>提供组内压缩服务</small></span><span>DSH Tool Result Pruner<small>复用原有裁剪功能</small></span><span>DSH Compact Command</span></div></div></div></figure>

这对应了之前学习过的 Cordis Context 和服务作用域。

通过这样的机制，框架能够更精细地控制某一组插件使用哪些服务，而不必将所有能力都注册为无差别的全局单例。

源码：[Compaction Group，L209–227](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/cordis.patch.yml#L209-L227)

---

## 九、Agent Preset：重新组装一个 Agent

前面我们讲的都是局部功能的定制。

但 LobsterAI 更进一步，它还定义了自己的 Agent Preset。

真实源码：

```yaml
- id: agent-preset-registry
  config:
    default: lobsterai
```

随后插入新的 Preset：

```yaml
- insert:
    - id: preset-lobsterai
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: lobsterai
        name: LobsterAI
        description: LobsterAI 默认智能体配置
        order: 0
        plugins:
          # Agent 的完整插件组合
```

源码：[Agent Preset 定义，L118–247](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/cordis.patch.yml#L118-L247)

Preset 可以理解为一套 Agent 的能力配方。

例如一个 Coding Agent 需要：

```yaml
plugins:
  - tool-bash
  - tool-fs
  - tool-fs-search
  - tool-todo
  - compaction
```

一个投资研究 Agent 可能需要：

```yaml
plugins:
  - tool-web-search
  - tool-financial-data
  - tool-report
  - tool-valuation
```

上面两个 Preset 是用于理解概念的简化示例，并不是可以直接交给 DSH 运行的完整配置。

实际的 LobsterAI Agent Preset 大致如下：

<figure class="hx"><figcaption>按功能归类的简化示意，并非完整的插件声明顺序</figcaption><div class="hx-scope"><div class="hx-group"><b>Preset: lobsterai · 默认 Agent 能力组合</b><div class="hx-members"><span>基础能力<small>agent-instructions · time-context</small></span><span>文件与命令<small>tool-bash / pwsh · tool-fs · tool-fs-search</small></span><span>任务管理<small>tool-jobs · tool-todo · tool-goal</small></span><span>Planning<small>plan-mode · 独立 planMode 作用域</small></span><span>Context Engineering<small>自定义 compaction-engine · tool-result-pruner</small></span><span>协作与联网<small>tool-ask-user · tool-subagent-control · tool-web</small></span></div></div></div></figure>

这个设计非常有启发性。

以前我们可能会这样开发 Agent：

```python
class CodingAgent:
    def __init__(self):
        self.tools = [...]
        self.memory = ...
        self.llm = ...
```

然后又为另一个场景实现一个 `ResearchAgent`。

但使用 DSH 的这种架构，可以将大量通用能力沉淀为插件，不同的 Agent 通过不同的 Preset 组合能力。

Agent 的基础运行机制和 Agent 具体具备的业务能力就被分离开了。

---

## 十、扩展：向 DSH 增加 LobsterAI 自己的插件

在 `cordis.patch.yml` 的后半部分，LobsterAI 通过 `insert` 注册了一系列自己的插件。

例如：

```yaml
- id: lobster-log-forwarder
  name: './plugins/log-forwarder.mjs'

- id: lobster-model-bridge
  name: './plugins/model-bridge.mjs'

- id: lobster-web-search-bridge
  name: './plugins/web-search-bridge.mjs'

- id: lobster-persona-scope
  name: './plugins/persona-scope.mjs'

- id: lobster-host-tools
  name: './plugins/host-tools.mjs'

- id: lobster-tool-disclosure
  name: './plugins/tool-disclosure.mjs'

- id: lobster-agent-delegation
  name: './plugins/agent-delegation.mjs'

- id: lobster-approval-guard
  name: './plugins/approval-guard.mjs'
```

源码：[自定义插件注册，L249–292](https://github.com/netease-youdao/lobsterai/blob/main/dsh-bundles/lobsterai-host/cordis.patch.yml#L249-L292)

这些是 LobsterAI 在 DSH 基础上构建产品差异化能力的重要入口。

| 插件 | 主要用途 |
| --- | --- |
| `log-forwarder` | 日志转发 |
| `model-bridge` | 模型配置与能力的桥接 |
| `web-search-bridge` | 搜索服务路由 |
| `persona-scope` | Agent 个性配置、Skill 发现与范围控制 |
| `host-tools` | 将宿主工具暴露给 DSH |
| `tool-disclosure` | 工具能力披露管理 |
| `agent-delegation` | 自定义 Agent 委派 |
| `approval-guard` | 审批与权限保护 |
| `ops-rpc` | 宿主操作的 RPC 接口 |
| `workbench` | 工作台集成 |

### 10.1 一个典型案例：Agent Delegation

LobsterAI 的 Preset 没有直接使用原生的 `@deepseek-ai/dsh-tool-subagent`。

源码注释说明，LobsterAI 的 `lobster-agent-delegation` 会注册统一的 `subagent` 工具，既可以处理当前 Agent 的子任务，也可以通过 `agent_id` 委派给已配置的专业 Agent。

这种方式允许 LobsterAI 在复用 DSH Subagent 基础能力的同时，提供自己的多智能体产品逻辑。

这里就体现了 Cordis 架构的另一个价值：

**框架不仅允许宿主应用添加新的工具，还允许宿主应用重新定义已有工具背后的业务语义。**

### 10.2 这些自定义插件是怎样与 DSH 交互的？

结合之前学过的 Cordis，可以用一个教学版插件来理解。

假设我们要实现一个宿主搜索服务：

```javascript
export const name = 'my-search-bridge';

export const inject = ['web'];

export function apply(ctx) {
  // 取得已有的 Web 服务
  const webService = ctx.web;

  // 在这里实现扩展、事件订阅或服务适配
  console.log('Search bridge loaded:', webService);
}
```

这里不是 LobsterAI 实际的搜索插件代码，而是用于说明 Cordis 插件结构的简化示例。真实的服务注册和替换需要遵循相应 DSH 服务接口。

然后，通过 Bundle 的配置声明让 DSH 加载它：

```yaml
- insert:
    - id: my-search-bridge
      name: './plugins/my-search-bridge.mjs'
```

整个思路可以概括成：

1. 编写一个 Cordis Plugin。
2. 声明它需要的服务。
3. 通过 Context 与已有服务交互。
4. 在 Bundle 中声明加载这个插件。
5. 由 DSH 的插件生命周期管理机制负责其运行。

这正是我们之前学习的 Context、Service、DI、Plugin Lifecycle 在真实产品中的结合。

---

## 十一、交互演示：Cordis Patch 如何改变插件树

为了更直观地理解 Cordis Bundle，我们做一个简化的 Patch 模拟器。

左边代表 DSH 原有的插件配置，打开某个 Patch 操作后，观察最终形成的插件树。

<figure class="hx hx-lobster-patch"><figcaption>Cordis Patch 模拟器</figcaption><section><p>模拟插件组合的变化，不执行真实 DSH 代码。</p><div class="hx-checkboxes"><label><input type="checkbox" data-patch="disable" checked>裁剪：禁用原生 Schedule</label><label><input type="checkbox" data-patch="replace" checked>替换：使用 LobsterAI Search Bridge</label><label><input type="checkbox" data-patch="tune" checked>配置：调整 Compaction Headroom</label><label><input type="checkbox" data-patch="extend" checked>扩展：添加 Host Tools 与 Approval Guard</label></div><div class="hx-compare"><div><b>原始插件树</b><ul><li>agent</li><li>session</li><li>tool-fs</li><li>schedule</li><li>web-search-deepseek</li><li>compaction-basic · 65,536 tokens</li></ul></div><div><b>Patch 后</b><ul data-result aria-live="polite"><li>agent</li><li>session</li><li>tool-fs</li><li>schedule · 禁用</li><li>lobster-web-search-bridge · 替换</li><li>compaction-basic · 8,192 tokens</li><li>lobster-host-tools · 新增</li><li>lobster-approval-guard · 新增</li></ul></div></div><b>对应的简化 Patch 配置</b><pre><code data-yaml aria-live="polite">- id: schedule&#10;  disabled: true&#10;- id: web-search-deepseek&#10;  disabled: true&#10;- id: web-deepseek-api&#10;  disabled: true&#10;- id: compaction-basic&#10;  config:&#10;    headroomTokens: 8192&#10;- insert:&#10;    - id: lobster-web-search-bridge&#10;      name: './plugins/web-search-bridge.mjs'&#10;    - id: lobster-host-tools&#10;      name: './plugins/host-tools.mjs'&#10;    - id: lobster-approval-guard&#10;      name: './plugins/approval-guard.mjs'</code></pre></section></figure>

通过这个演示，你应该可以感受到，Patch 的本质并不是简单地替换某个配置文件，而是对一棵插件配置树进行调整。

---

## 十二、完整启动生命周期

现在，我们把这一节课的三个核心源码文件串起来。

<figure class="hx"><figcaption>完整启动生命周期</figcaption><div class="hx-map"><div><span>构建阶段 · build-dsh-runtime.cjs<small>下载、安装、修补、裁剪 DSH</small></span></div><div><span>应用内置 DSH Runtime</span></div><div><span>应用启动阶段 · dshRuntime.ts<small>定位 Runtime，构造包管理器与 Launcher</small></span></div><div><span>dshProfileManager.ts<small>准备独立环境与 App-Owned Profile</small></span></div><div><span>dshHostManager.ts<small>创建并监控 DSH 子进程</small></span></div><div><span>DSH 子进程 · runCli({ packageManager })</span></div><div><span>装载 Profile 与 Bundle<small>dsh-base · dsh-web-app · LobsterAI Host</small></span></div><div><span class="hx-custom">cordis.patch.yml<small>调整插件树和配置</small></span></div><div><span>Cordis 初始化插件和服务<small>建立 Agent 能力组合及通信服务</small></span></div><div><span>Host 连接、健康检查与状态同步<small>模型 · Skills · MCP · Tools · 权限</small></span></div><div><span>Ready<small>LobsterAI Agent 可以执行用户任务</small></span></div></div></figure>

这里最后的 Ready 也值得关注。

LobsterAI 并非检测到 DSH 子进程启动成功，就立即认为 Agent 可用。

在 `dshHostManager.ts` 中还有类似以下逻辑：

```typescript
await client.connect(launchUrl);

const health = await client.callOps(
  DshOpsAction.Health
);

if (health?.ok !== true) {
  throw new Error('DSH host health check failed');
}
```

真实代码还会检查 `approvalGuard` 是否可用，并在进入 Ready 状态前，重新同步模型提供商、Skills、Host Tools、MCP、Agent 配置和权限信息等。

这说明对于真正的 Agent 产品而言，**进程启动成功、插件初始化成功、业务状态就绪，是不同的阶段。**

源码：[DSH Host 启动与就绪检查，L1318–1447](https://github.com/netease-youdao/lobsterai/blob/main/src/main/libs/dsh/dshHostManager.ts#L1318-L1447)

---

## 十三、如果我们自己开发一个 Agent 产品，该如何借鉴？

假设要开发一个专门用于股票投资研究的 Agent，支持：

- 公司研究报告。
- 财务数据查询。
- A/H 股估值。
- 投研任务调度。
- 自定义研究框架与 Skills。
- 本地 Ollama 和 DeepSeek API。

如果使用和 LobsterAI 类似的架构，就可以考虑这样设计：

<figure class="hx"><figcaption>借鉴 LobsterAI 的投研 Agent 架构</figcaption><div class="hx-map"><div><span>AI Investment Research<small>投研产品 UI / API</small></span></div><div><span>App Host</span></div><div><span>DeepSeek Harness</span></div><div><span>复用 DSH Base<small>Agent Loop · Session · Context · LLM · Tools</small></span><span class="hx-custom">自定义 Investment Bundle<small>财务数据插件 · 估值分析插件 · 投研报告插件 · 行情查询插件 · 研究任务调度 · 投资研究 Preset</small></span></div></div></figure>

你就不需要首先花大量时间重新实现：

- Agent Loop。
- 流式模型调用。
- 工具执行系统。
- Session 持久化。
- 上下文压缩。
- 插件管理。
- Subagent 运行机制。

而是可以将主要精力放在投研业务能力的开发上。

当然，仍需评估 DSH 的稳定性、许可证、服务接口兼容性与实际部署条件。这是架构设计思路，并不是说构建生产级投研应用只需编写几个插件。

---

## 十四、本课源码阅读练习

建议在本地克隆仓库，使用 VS Code 进行对照阅读。

```bash
git clone https://github.com/netease-youdao/lobsterai.git

cd lobsterai
```

这一课暂时不需要安装依赖，也不需要构建整个项目。

按照下面的顺序阅读：

| 顺序 | 源码文件 | 重点关注 |
| --- | --- | --- |
| 1 | `package.json` | DSH 版本、npm 软件包 |
| 2 | `scripts/build-dsh-runtime.cjs` | 7 个构建步骤 |
| 3 | `src/main/libs/dshRuntime.ts` | Runtime 入口与 `runCli()` |
| 4 | `src/main/libs/dsh/dshProfileManager.ts` | Bundle 组合与独立 Profile |
| 5 | `dsh-bundles/lobsterai-host/package.json` | Bundle 的声明 |
| 6 | `dsh-bundles/lobsterai-host/cordis.patch.yml` | 插件的裁剪、替换、扩展 |
| 7 | `src/main/libs/dsh/dshHostManager.ts` | 进程启动与健康检查 |

### 动手练习：设计自己的 Bundle

不急着运行，先尝试设计一份教学版 `cordis.patch.yml`，让 DSH 变成一个投资研究 Agent 产品：

1. 禁用原生的 `schedule` 插件。
2. 禁用不需要的 `office-kit`。
3. 将 Context Compaction 的 `headroomTokens` 修改为 8192。
4. 增加自己的 `stock-research` 插件。
5. 增加自己的 `financial-data` 插件。

<details><summary>查看参考答案</summary>

```yaml
- id: schedule
  disabled: true

- id: office-kit
  disabled: true

- id: compaction-basic
  config:
    headroomTokens: 8192

- insert:
    - id: stock-research
      name: './plugins/stock-research.mjs'

    - id: financial-data
      name: './plugins/financial-data.mjs'
```

这里只完成了插件组装声明。要真正运行，还需要实现对应的插件模块，声明 Bundle 并加入 Profile。

</details>

---

## 十五、本课总结

这节课最重要的不是记住具体的 YAML 语法，而是理解 LobsterAI 与 DSH 的架构关系。

**build-dsh-runtime.cjs：负责交付 Harness**

将上游 DSH 软件包构建成可以随自己的产品分发的运行时。

**dshRuntime.ts：负责引导 Harness**

定位运行时、准备 Launcher、注入包管理器，并配合 Host Manager 启动 DSH。

**Profile：负责组装 Harness**

决定需要加载哪些 Bundle，并分离宿主应用与用户的配置。

**cordis.patch.yml：负责定制 Harness**

通过插件禁用、配置修改、服务替换和新插件注册，将通用 DSH 改造成 LobsterAI 所需要的 Agent Runtime。

结合之前学习过的 Pi Agent 和 DeepSeek Harness，我认为 LobsterAI 是一个特别值得研究的案例：它展示的不只是如何编写 Agent，而是**如何将一个插件化 Agent Harness 真正做成一个独立的产品**。

本课依据读取的 GitHub 主分支源码（DSH `0.3.0-rc.3`），进行了静态代码分析，没有实际构建或运行 LobsterAI。架构图、交互演示和教学版插件代码均为帮助理解而做的简化，真实代码以所附源码链接为准。

## 补充阅读：Electron Host 与 DSH 的通信机制

在正式第二课之前，可以先阅读[通信机制补充阅读](/notes/lobsterai-03/)，重点学习：

- `dshHostManager.ts`
- `dshTypertClient.ts`
- Host Bridge
- `ops-rpc.mjs`

主要解决一个问题：

**既然 LobsterAI 和 DSH 是两个进程，那么当用户在桌面界面输入一条消息时，它究竟是如何传递给 DSH Agent Loop，又如何将模型流式输出、工具调用、审批请求和执行结果返回给用户界面的？**

这会将之前学过的 SSE、Streaming、Event Bus、Session 和 Tool Runtime 再一次串联起来。

正式第二课为 [Model Bridge 与 Host Tools](/notes/lobsterai-04/)，将通信机制用于真实的模型与原生工具接入。
