(() => {
  for (const fig of document.querySelectorAll('figure[data-cordis]')) {
    const mode = fig.dataset.cordis;
    const toggles = [...fig.querySelectorAll('[aria-pressed]')];
    const output = fig.querySelector('output');
    const initial = toggles.map(b => b.getAttribute('aria-pressed') === 'true');
    let flags = [...initial], step = 0;
    const next = fig.querySelector('[data-next]');
    function node(key, ok, message) {
      const el = fig.querySelector('[data-node="' + key + '"]');
      el.classList.toggle('on', ok === true);
      el.classList.toggle('wait', ok === false);
      el.querySelector('small').textContent = message;
    }
    function render() {
      toggles.forEach((b,i) => {
        b.setAttribute('aria-pressed', String(flags[i]));
        if (mode !== 'guard') b.querySelector('small').textContent = flags[i] ? '已安装 · 移除' : '点击安装';
      });
      const [model,tools,session,loop,memory,web] = flags;
      const ready = model && tools && session;
      const missing = ['LLM','Tools','Session'].filter((_,i) => !flags[i]).join('、');
      if (mode === 'build') {
        node('runtime', true, '已安装 ' + flags.filter(Boolean).length + ' 个插件');
        output.textContent = !loop ? '主循环未安装，已注册的服务仍可独立存在。' :
          !ready ? '主循环正在等待 ' + missing + '。' :
          '主循环可用。' + (web ? '网页入口已就绪。' : '可通过其他入口使用。') + (memory ? '已启用长期记忆。' : '未启用长期记忆，不影响当前会话。');
      } else if (mode === 'start') {
        node('agent',ready,ready ? 'ACTIVE · 正常运行' : 'PENDING · 等待依赖');
        output.textContent = ready ? '三个服务全部就绪。移除任意一项，观察主循环如何回到等待状态。' : '还缺少 ' + missing + '。注册顺序不影响最终结果。';
      } else if (mode === 'graph') {
        const up = model && tools;
        node('agent', up, up ? '运行中' : '等待 ' + (!model && !tools ? '两项服务' : model ? 'Tools' : 'LLM'));
        node('web',up,up ? '运行中' : '等待主循环');
        node('inspect',tools,tools ? '运行中' : '等待 Tools');
        output.textContent = !tools ? '工具服务消失，检查器和主循环都要停用，网页入口也随主循环停用。' :
          model ? '两条依赖路径均已就绪。试着只移除 LLM。' : '主循环和网页入口停用。检查器只依赖 Tools，仍可列出工具。';
      } else if (mode === 'cleanup') {
        fig.querySelectorAll('.row-c').forEach(row => {
          row.classList.toggle('off',!model);
          row.lastElementChild.textContent = model ? row.dataset.live : row.dataset.done;
        });
        next.textContent = model ? '卸载 MCP 插件' : '重新安装 MCP 插件';
        output.textContent = model ? '插件运行中，五类资源都登记了清理动作。' : '清理完成。重新安装只会建立一套新资源。';
      } else if (mode === 'guard') {
        const denied = step >= 2 && !model;
        node('log',step ? true : null,step === 3 ? '记录返回结果与耗时' : step ? '已记录请求' : '等待请求');
        node('check',step < 2 ? null : model,step < 2 ? '等待检查' : model ? '通过，继续' : '拒绝，直接返回');
        node('run',step === 3 && model ? true : null,denied ? '已跳过' : step === 3 ? '模拟执行完成' : '等待放行');
        output.textContent = step === 0 ? '选择审批结果，然后逐步跟踪请求。切换选项会重新开始。' :
          step === 1 ? '日志插件开始计时，将请求交给权限插件。' :
          step === 2 ? (model ? '权限插件调用 next()，请求可以到达工具。' : '权限插件没有调用 next()，请求到此为止。') :
          model ? '模拟执行结果返回日志插件，记录耗时。' : '拒绝结果也会返回日志插件。工具执行次数为 0。';
        next.textContent = ['发起请求','检查权限',denied ? '返回拒绝结果' : '模拟执行并返回','再走一遍'][step];
      }
    }
    toggles.forEach((button,i) => button.addEventListener('click',() => {
      if (mode === 'guard') { flags = [i === 0,i === 1]; step = 0; }
      else flags[i] = !flags[i];
      render();
    }));
    next?.addEventListener('click',() => {
      if (mode === 'cleanup') flags[0] = !flags[0];
      else step = (step + 1) % 4;
      render();
    });
    fig.querySelector('[data-reset]')?.addEventListener('click',() => {
      flags = mode === 'build' ? initial.map(() => false) : [...initial];
      step = 0;
      render();
    });
    if (mode === 'cleanup') flags = [true];
    render();
  }
})();