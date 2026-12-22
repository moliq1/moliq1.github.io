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

第八、九课使用一个全局协调队列。现在假设模型插件初始化要等几秒，而日志插件不依赖模型。全局串行会让日志也无法启动。怎样让互不依赖的模块分别运行，同时防止同一个模块并发重启？

## 六种状态

```text
PENDING -> LOADING -> ACTIVE
              |        |
            FAILED   UNLOADING
                       |
             +---------+---------+
          PENDING            DISPOSED
```

PENDING 等待必要依赖。LOADING 正在 setup。ACTIVE 对外提供服务。UNLOADING 清理资源，再等待下一次激活或永久销毁。FAILED 记录初始化失败。实际实现中还需处理加载中卸载、失败恢复和子插件等转移，不只靠这张简图。

## epoch 表示期望的组合

只记录插件状态还不够。模型 A 替换成 B 时，主循环可能仍显示 ACTIVE，却持有旧服务。

教学版将配置版本、提供者 UID 与服务 revision 组合成期望 epoch；appliedEpoch 表示当前实际运行的组合。每次重新注册服务都增加 revision，即使 provider UID 不变也能识别新旧。

```text
desired = configVersion | providerUID:revision
applied = current activation's epoch
desired != applied -> reconcile
```

缺失依赖时 desired 标为不可激活。配置对象按引用传递，调用 update 后不要原地偷偷修改对象；配置输入需要运行时验证。

## 每个 Fiber 一条协调任务

每次依赖或配置变化通过 kick 唤醒 Fiber，自身维护独立 inertia Promise。dirty 表示又有变化；已有任务就不并发启动第二条，而是待本轮结束后继续检查。

```js
// 示意：在一个 Fiber 内串行协调，多个 Fiber 可以独立运行
function kick() {
  dirty = true
  if (running) return
  running = drainChanges()
}
async function drainChanges() {
  try {
    while (dirty) {
      dirty = false
      await reconcileLatestDesiredState()
    }
  } finally { running = null }
}
```

真实实现须处理初始化异常、异步唤醒与 Promise 生命周期，不能仅凭这个简化段落应付所有竞态。

连续配置 A → B → C 可能合并，只保证最终收敛到 C，不保证 B 一定启动。这对于快速编辑配置是重要的语义。

## 如何安全替换 Provider

停止向新消费者暴露旧服务，保留旧快照供已有依赖者清理。等待使用它的消费者及子插件停止后，才释放 provider 本地资源。完成后重新加载消费者并绑定新 epoch。

如果 setup 或 cleanup 不 settle，卸载可能一直等待；依赖环也需要处理。本课没有强制取消能力，第十一课会继续解决资源获取和请求取消。

## 文件与实验

fiber.ts：状态、kick、settle、update、restart。reflect.ts：服务记录、epoch、依赖者排空及协调。registry.ts / types.ts：配置、实例和同步 Schema 校验。

运行 npm run demo，观察慢模型初始化时独立 logger 可以启动，连续更新合并、A 与 B 热插拔。原代码有 61 项测试（48 项原有测试与 13 项新增生命周期测试）通过。

## 自测

<details><summary>fiber.ready 返回后一定 ACTIVE 吗？</summary><p>不一定。当前任务已经稳定但仍缺少依赖时，可以为 PENDING。</p></details>
<details><summary>为什么同一个 provider 重新注册仍要改变 revision？</summary><p>即使 UID 不变，服务实现可能已更换；epoch 需要识别变化，消费者重新绑定。</p></details>
<details><summary>连续 update A、B、C 是否一定按顺序启动三次？</summary><p>不一定。教学调度允许合并变化，目标是收敛到最终配置，不保证每个中间版本执行。</p></details>

实践：为模型 setup 加入可控制的 Promise，先安排两次配置更新，再释放 Promise；断言同一 Fiber 未同时运行两次 setup，并检查最终配置和清理顺序。
