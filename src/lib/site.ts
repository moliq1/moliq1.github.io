export const site = {
  name: 'Mo Notes',
  author: 'Mo',
  github: 'https://github.com/moliq1',
  title: 'AI 与技术笔记',
  description: '我是 Mo，一名算法工程师。这里记录我读论文、拆解 Agent 源码和做实验的过程。',
};
export const topics = [
  {
    id: 'llm',
    name: '大模型原理',
    desc: '模型架构、训练与推理',
    keywords: 'LLM Transformer attention 注意力 语言模型',
  },
  {
    id: 'agent',
    name: 'Agent 开发',
    desc: '从一个最小 Agent 循环出发，逐步理解 DeepSeek Harness 的模块化架构、Cordis、工具、会话与上下文管理。',
    keywords: 'Harness MCP Skills 智能体 框架',
  },
  { id: 'papers', name: '论文研读', desc: '论文精读与实验复现', keywords: 'paper research 研究' },
  {
    id: 'engineering',
    name: '工程实践',
    desc: '源码解析与开发经验',
    keywords: '编程 Python TypeScript 源码 部署',
  },
] as const;
