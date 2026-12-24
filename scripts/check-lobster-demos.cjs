const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
class E {
  constructor(value='') { this.value=value; this.children=[]; this.textContent=''; this.style={}; this.dataset={}; this.checked=false; this.attrs={}; this.events={}; this.classList={toggle:(k,v)=>this.attrs[k]=v}; }
  append(...c){this.children.push(...c)}
  replaceChildren(...c){this.children=c}
  addEventListener(n, fn){this.events[n]=fn}
  setAttribute(n,v){this.attrs[n]=v}
  set(v){this.value=v;this.events.change()}
}
function lab(dict, controls=[]) {
  return {querySelector:s=>dict[s],querySelectorAll:s=>controls}
}
const os=new E('darwin'), osOut=new E()
const win=new E('64000'), res=new E('8192'), compOut=new E(), bar=new E(), input=new E(), output=new E(), reserved=new E()
const flags=['disable','replace','tune','extend'].map(key=>{const el=new E();el.dataset.patch=key;el.checked=true;return el})
const patchResult=new E(), yaml=new E()
const document={
  createElement:()=>new E(),
  querySelectorAll(selector){
    if(selector==='figure.hx')return []
    if(selector==='.hx-lobster-os') return [lab({'[data-os]':os,output:osOut})]
    if(selector==='.hx-lobster-compaction')return [lab({'[data-window]':win,'[data-headroom]':res,output:compOut,'.hx-budget':bar,'[data-input]':input,'[data-output]':output,'[data-reserved]':reserved})]
    if(selector==='.hx-lobster-patch') return [lab({'[data-result]':patchResult,'[data-yaml]':yaml},flags)]
    return []
  }
}
vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document})
const vals=e=>e.children.map(row=>row.children[1].textContent)
assert.match(vals(osOut)[1],/false · 启用/)
os.set('win32')
assert.match(vals(osOut)[1],/true · 禁用/)
assert.match(vals(osOut)[2],/false · 启用/)
os.set('linux')
assert.match(vals(osOut)[1],/false · 启用/)
assert.match(vals(osOut)[2],/true · 禁用/)
assert.match(vals(compOut)[0],/39,424 tokens/)
res.set('65536')
assert.match(vals(compOut)[0],/-17,920 tokens/)
assert(compOut.attrs['hx-invalid'])
win.set('128000')
assert.match(vals(compOut)[0],/46,080 tokens/)
assert(!compOut.attrs['hx-invalid'])
assert.match(yaml.textContent,/headroomTokens: 8192/)
assert.match(yaml.textContent,/lobster-approval-guard/)
for(const f of flags){f.checked=false;f.events.change()}
assert.match(yaml.textContent,/未应用 Patch/)
assert.equal(patchResult.children.length,6)
for(const f of flags){f.checked=true;f.events.change()}
assert.equal(patchResult.children.length,8)
assert.match(yaml.textContent,/lobster-web-search-bridge/)
console.log('Three interactive demos tested successfully (mock DOM).')

// Supplemental communication reading: drive both simulated approval outcomes and multiplexed frames.
const approvalRows = Array.from({length:6}, () => {
  const row = new E(), title = new E()
  row.querySelector = selector => selector === 'b' ? title : null
  row.removeAttribute = key => delete row.attrs[key]
  return row
})
const approval = Object.fromEntries(
  ['status','question','outcome','next','allow','deny','reset'].map(key => ['[data-'+key+']',new E()])
)
const muxCells = Array.from({length:6}, () => new E())
const mux = Object.fromEntries(['progress','next','reset'].map(key => ['[data-'+key+']',new E()]))
mux['[data-agent="A"]'] = new E()
mux['[data-agent="B"]'] = new E()
const doc2 = {
  createElement: () => new E(),
  querySelectorAll(selector) {
    if(selector === '.hx-lobster-approval') return [lab(approval, approvalRows)]
    if(selector === '.hx-lobster-mux') return [lab(mux, muxCells)]
    return []
  }
}
vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document:doc2})
const click = (controls,key) => controls['[data-'+key+']'].events.click()
assert.equal(approval['[data-status]'].textContent,'等待执行')
for(const decision of ['allow','deny']){
  click(approval,'reset')
  for(let i=0;i<3;i++) click(approval,'next')
  assert.equal(approval['[data-status]'].textContent,'等待用户')
  assert.equal(approval['[data-question]'].hidden,false)
  assert.equal(approval['[data-next]'].hidden,true)
  click(approval,'next')
  assert.equal(approval['[data-status]'].textContent,'等待用户','must wait for a decision')
  click(approval,decision)
  assert.equal(approval['[data-question]'].hidden,true)
  click(approval,'next')
  assert.equal(approval['[data-status]'].textContent,decision==='allow'?'已执行':'已拒绝')
  assert.match(approval['[data-outcome]'].textContent,decision==='allow'?/执行成功/:/被拒绝/)
  assert(approvalRows.every(row=>row.dataset.state==='done'))
}
click(approval,'reset')
assert.equal(approval['[data-outcome]'].textContent,'')
assert.equal(approval['[data-question]'].hidden,true)
assert.equal(mux['[data-progress]'].textContent,'已处理 0 / 6 帧')
const received = id => mux['[data-agent="'+id+'"]'].children.map(el=>el.textContent)
click(mux,'next')
assert.deepEqual(received('A'),['读取项目目录'])
assert.deepEqual(received('B'),['等待数据...'])
for(let i=1;i<6;i++) click(mux,'next')
assert.deepEqual(received('A'),['读取项目目录','分析 README','生成项目说明'])
assert.deepEqual(received('B'),['查询财务报表','计算 ROIC','生成研究结果'])
assert(mux['[data-next]'].disabled)
assert.equal(mux['[data-progress]'].textContent,'已处理 6 / 6 帧')
assert(muxCells.every(cell=>cell.dataset.state==='received'))
click(mux,'reset')
assert(!mux['[data-next]'].disabled)
assert.deepEqual(received('A'),['等待数据...'])
assert.deepEqual(received('B'),['等待数据...'])
console.log('Supplemental approval and WebSocket Mux demos tested successfully (mock DOM).')

 
// Formal lesson 2: verify every Model Bridge + Host Tools stepper using the built HTML.
class StepElement {
  constructor(){this.children=[]; this.textContent=''; this.style={}; this.dataset={}; this.attrs={}; this.disabled=false; this.classList={contains:()=>false}}
  append(...c){this.children.push(...c)}
  replaceChildren(...c){this.children=c}
  setAttribute(k,v){this.attrs[k]=v}
}
function decodeScenario(s){return s.replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16))).replace(/&#([0-9]+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')}
const secondHtml=fs.readFileSync('dist/notes/lobsterai-04/index.html','utf8');
const secondSections=[...secondHtml.matchAll(/<section data-scenarios="([^"]+)" data-next="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)];
assert(secondSections.length>=8, 'Model Bridge or Host Tools demo missing');
let paths=0;
for(const [,raw,next,markup] of secondSections){
  const scenarios=JSON.parse(decodeScenario(raw));
  assert.equal((markup.match(/<button\b/g)||[]).length,scenarios.length+3);
  for (const attr of ['data-back','data-forward','data-restart']) assert(markup.includes(attr));
  const buttons=scenarios.map(()=>new StepElement());
  const selectors={output:new StepElement(),'.hx-count':new StepElement(),'.hx-track i':new StepElement(),'[data-forward]':new StepElement(),'[data-back]':new StepElement(),'[data-restart]':new StepElement()};
  const root=new StepElement();root.dataset={scenarios:decodeScenario(raw),next:decodeScenario(next)}
  root.querySelector=s=>selectors[s]??null;root.querySelectorAll=()=>buttons;
  const lab=new StepElement();lab.querySelector=s=>s==='section'?root:null;
  const doc={createElement:()=>new StepElement(),querySelectorAll:s=>s==='figure.hx'?[lab]:[]};
  vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document:doc});
  for(let j=0;j<buttons.length;j++){
    buttons[j].onclick();assert.equal(buttons[j].attrs['aria-pressed'],'true');
    assert(selectors['[data-back]'].disabled);
    for(let step=0;step<scenarios[j][1].length;step++){
      assert.equal(selectors.output.children.length,step+1);
      const label=scenarios[j][1][step].split('｜')[0];
      const latest=selectors.output.children.at(-1).children;
      assert.equal(latest[0].textContent,label);assert(latest[1].textContent.length>0);
      if(step+1<scenarios[j][1].length)selectors['[data-forward]'].onclick();
    }
    assert(selectors['[data-forward]'].disabled);
    if(scenarios[j][1].length>1){selectors['[data-back]'].onclick();assert.equal(selectors.output.children.length,scenarios[j][1].length-1)}
    selectors['[data-restart]'].onclick();assert.equal(selectors.output.children.length,1);
    paths++;
  }
}
assert(paths>=24, '缺少原有或新增的互动路径');
console.log(paths+' Model Bridge and Host Tools scenarios passed (mock DOM).');

// Run both complete, self-contained teaching examples directly from Markdown.
const { execFileSync } = require('node:child_process');
const secondMd=fs.readFileSync('src/notes/lobsterai-04.md','utf8');
for(const [file, marker] of [['mini-model-bridge.mjs','All 7 checks passed.'],['mini-host-tools.mjs','All 7 host tool checks passed.']]){
  const code=secondMd.slice(secondMd.indexOf('`'+file+'`')).match(/\x60\x60\x60javascript\n([\s\S]*?)\n\x60\x60\x60/)?.[1];
  assert(code && code.includes(marker), 'Missing complete example ' + file);
  const output=execFileSync(process.execPath,['--input-type=module'],{input:code,encoding:'utf8',timeout:20000});
  assert(output.includes(marker), file+' did not finish');
}
console.log('Both complete LobsterAI lesson 2 examples executed successfully.');

// Formal lesson 3: drive every Tool Disclosure and Approval Guard scenario and run its full example.
const thirdHtml=fs.readFileSync('dist/notes/lobsterai-05/index.html','utf8');
const thirdSections=[...thirdHtml.matchAll(/<section data-scenarios="([^"]+)" data-next="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)];
assert(thirdSections.length>=8, 'Tool Disclosure or Approval Guard demo missing');
let thirdPaths=0;
for(const [,raw,next,markup] of thirdSections){
  const scenarios=JSON.parse(decodeScenario(raw));
  assert.equal((markup.match(/<button\b/g)||[]).length,scenarios.length+3);
  for (const attr of ['data-back','data-forward','data-restart']) assert(markup.includes(attr));
  const buttons=scenarios.map(()=>new StepElement());
  const selectors={output:new StepElement(),'.hx-count':new StepElement(),'.hx-track i':new StepElement(),'[data-forward]':new StepElement(),'[data-back]':new StepElement(),'[data-restart]':new StepElement()};
  const root=new StepElement();root.dataset={scenarios:decodeScenario(raw),next:decodeScenario(next)}
  root.querySelector=s=>selectors[s]??null;root.querySelectorAll=()=>buttons;
  const lab=new StepElement();lab.querySelector=s=>s==='section'?root:null;
  const doc={createElement:()=>new StepElement(),querySelectorAll:s=>s==='figure.hx'?[lab]:[]};
  vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document:doc});
  for(let j=0;j<buttons.length;j++){
    buttons[j].onclick();assert.equal(buttons[j].attrs['aria-pressed'],'true');
    assert(selectors['[data-back]'].disabled);
    for(let step=0;step<scenarios[j][1].length;step++){
      assert.equal(selectors.output.children.length,step+1);
      const label=scenarios[j][1][step].split('｜')[0];
      const latest=selectors.output.children.at(-1).children;
      assert.equal(latest[0].textContent,label);assert(latest[1].textContent.length>0);
      if(step+1<scenarios[j][1].length)selectors['[data-forward]'].onclick();
    }
    assert(selectors['[data-forward]'].disabled);
    if(scenarios[j][1].length>1){selectors['[data-back]'].onclick();assert.equal(selectors.output.children.length,scenarios[j][1].length-1)}
    selectors['[data-restart]'].onclick();assert.equal(selectors.output.children.length,1);
    thirdPaths++;
  }
}
assert(thirdPaths>=20, '第三课的互动路径缺失');
console.log(thirdPaths+' Tool Disclosure and Approval Guard scenarios passed (mock DOM).');


const thirdMd=fs.readFileSync('src/notes/lobsterai-05.md','utf8');
const governanceCode=thirdMd.slice(thirdMd.indexOf('\x60mini-tool-governance.mjs\x60')).match(/\x60\x60\x60javascript\n([\s\S]*?)\n\x60\x60\x60/)?.[1];
assert(governanceCode && governanceCode.includes('All 13 governance checks passed.'), 'Missing complete Tool Governance example');
const governanceOutput=execFileSync(process.execPath,['--input-type=module'],{input:governanceCode,encoding:'utf8',timeout:20000});
assert(governanceOutput.includes('All 13 governance checks passed.'));
console.log('All 13 Tool Governance example checks executed successfully.');

// Formal lesson 4: exercise all Multi-Agent and Persona Scope scenario paths.
function checkLessonScenarios(slug, minSections, minPaths) {
  const lessonHtml=fs.readFileSync('dist/notes/'+slug+'/index.html','utf8');
  const lessonSections=[...lessonHtml.matchAll(/<section data-scenarios="([^"]+)" data-next="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)];
  assert(lessonSections.length>=minSections, slug+' demo missing');
  let lessonPaths=0;
  for(const [,raw,next,markup] of lessonSections){
    const scenarios=JSON.parse(decodeScenario(raw));
    assert.equal((markup.match(/<button\b/g)||[]).length,scenarios.length+3);
    for (const attr of ['data-back','data-forward','data-restart']) assert(markup.includes(attr));
    const buttons=scenarios.map(()=>new StepElement());
    const selectors={output:new StepElement(),'.hx-count':new StepElement(),'.hx-track i':new StepElement(),'[data-forward]':new StepElement(),'[data-back]':new StepElement(),'[data-restart]':new StepElement()};
    const root=new StepElement();root.dataset={scenarios:decodeScenario(raw),next:decodeScenario(next)}
    root.querySelector=s=>selectors[s]??null;root.querySelectorAll=()=>buttons;
    const lab=new StepElement();lab.querySelector=s=>s==='section'?root:null;
    const doc={createElement:()=>new StepElement(),querySelectorAll:s=>s==='figure.hx'?[lab]:[]};
    vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document:doc});
    for(let j=0;j<buttons.length;j++){
      buttons[j].onclick();assert.equal(buttons[j].attrs['aria-pressed'],'true');
      assert(selectors['[data-back]'].disabled);
      for(let step=0;step<scenarios[j][1].length;step++){
        assert.equal(selectors.output.children.length,step+1);
        const label=scenarios[j][1][step].split('｜')[0];
        const latest=selectors.output.children.at(-1).children;
        assert.equal(latest[0].textContent,label);assert(latest[1].textContent.length>0);
        if(step+1<scenarios[j][1].length)selectors['[data-forward]'].onclick();
      }
      assert(selectors['[data-forward]'].disabled);
      if(scenarios[j][1].length>1){selectors['[data-back]'].onclick();assert.equal(selectors.output.children.length,scenarios[j][1].length-1)}
      selectors['[data-restart]'].onclick();assert.equal(selectors.output.children.length,1);
      lessonPaths++;
    }
  }
  assert(lessonPaths>=minPaths, slug+' 互动路径缺失');
  console.log(lessonPaths+' '+slug+' scenarios passed (mock DOM).');
}
checkLessonScenarios('lobsterai-06',9,33);
checkLessonScenarios('lobsterai-07',13,50);

const fourthMd=fs.readFileSync('src/notes/lobsterai-06.md','utf8');
const multiAgentCode=fourthMd.slice(fourthMd.indexOf('\x60mini-multi-agent.mjs\x60')).match(/\x60\x60\x60javascript\n([\s\S]*?)\n\x60\x60\x60/)?.[1];
assert(multiAgentCode && multiAgentCode.includes('All 15 multi-agent checks passed.'), 'Missing complete Multi-Agent example');
const multiAgentOutput=execFileSync(process.execPath,['--input-type=module'],{input:multiAgentCode,encoding:'utf8',timeout:20000});
assert(multiAgentOutput.includes('All 15 multi-agent checks passed.'));
console.log('All 15 Multi-Agent example checks executed successfully.');

const fifthMd=fs.readFileSync('src/notes/lobsterai-07.md','utf8');
const sessionMemoryCode=fifthMd.slice(fifthMd.indexOf('\x60mini-session-memory.mjs\x60')).match(/\x60\x60\x60javascript\n([\s\S]*?)\n\x60\x60\x60/)?.[1];
assert(sessionMemoryCode && sessionMemoryCode.includes('All 23 session checks passed.'), 'Missing complete session example');
const sessionMemoryOutput=execFileSync(process.execPath,['--input-type=module'],{input:sessionMemoryCode,encoding:'utf8',timeout:20000});
assert(sessionMemoryOutput.includes('All 23 session checks passed.'));
console.log('All 23 session example checks executed successfully.');

checkLessonScenarios('lobsterai-08',15,60);

const sixthMd=fs.readFileSync('src/notes/lobsterai-08.md','utf8');
const alwaysOnCode=sixthMd.slice(sixthMd.indexOf('\x60mini-always-on.mjs\x60')).match(/\x60\x60\x60javascript\n([\s\S]*?)\n\x60\x60\x60/)?.[1];
assert(alwaysOnCode && alwaysOnCode.includes('All 35 assistant checks passed.'), 'Missing complete assistant example');
const alwaysOnOutput=execFileSync(process.execPath,['--input-type=module'],{input:alwaysOnCode,encoding:'utf8',timeout:20000});
assert(alwaysOnOutput.includes('All 35 assistant checks passed.'));
console.log('All 35 assistant example checks executed successfully.');
