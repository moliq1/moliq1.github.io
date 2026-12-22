export const site = {
  author: 'Mo',
  github: 'https://github.com/moliq1',
  title: 'AI 与技术笔记',
  description: '我是 Mo，一名算法工程师。这里记录我读论文、拆解 Agent 源码和做实验的过程。',
};

// Keep existing /topics/... series URLs so bookmarks still work.
export const series = [
  { id: 'llm', name: '大模型原理', desc: '模型架构、训练与推理' },
  { id: 'agent', name: 'Agent 开发', desc: '从一次模型调用出发，逐步写出能使用工具、管理会话和加载插件的 Agent。' },
  { id: 'papers', name: '论文研读', desc: '论文精读与实验复现' },
  { id: 'engineering', name: '工程实践', desc: '源码解析与开发经验' },
].map(s => ({ ...s, href: import.meta.env.BASE_URL + 'topics/' + s.id + '/' }));

export const topics = [
  {
    id: 'deepseek-harness',
    series: 'agent',
    name: 'DeepSeek Harness - Cordis 入门',
    desc: '从 Cordis 的插件机制入手，跟着一次请求看清 Agent 如何调用模型和工具，再动手写一个自己的 Harness。',
    stages: [
      { start: 1, title: '跑通主循环', desc: '从用户提问到工具返回结果' },
      { start: 5, title: '管理状态与插件', desc: '保存对话，组装服务与依赖' },
      { start: 9, title: '控制执行流程', desc: '处理事件与取消，完成综合实战' },
    ],
  },
  {
    id: 'lobsterai-practice',
    series: 'agent',
    name: 'DeepSeek Harness - LobsterAI 实战',
    desc: '从 LobsterAI 的真实源码出发，学习如何嵌入、裁剪和扩展 DeepSeek Harness，构建完整的 Agent 产品。',
    stages: [
      { start: 1, title: '项目认识与运行时集成', desc: '了解产品架构、运行时与 Cordis Bundle' },
    ],
  },
].map(t => ({ ...t, href: import.meta.env.BASE_URL + t.id + '/' }));

export const number = (n: number) => String(n).padStart(2, '0');
