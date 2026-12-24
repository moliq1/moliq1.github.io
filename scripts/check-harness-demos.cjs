const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
class E {
  constructor(){this.children=[]; this.textContent=''; this.style={}; this.dataset={}; this.attrs={}; this.disabled=false; this.classList={contains:()=>false}}
  append(...c){this.children.push(...c)}
  replaceChildren(...c){this.children=c}
  setAttribute(k,v){this.attrs[k]=v}
}
function decode(s){return s.replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16))).replace(/&#([0-9]+);/g,(_,n)=>String.fromCodePoint(Number(n))).replace(/&quot;/g,'"').replace(/&#(?:39|x27);/gi,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')}
let checked=0
for(let i=1;i<=12;i++){
  const name='harness-'+String(i).padStart(2,'0')
  const html=fs.readFileSync('dist/notes/'+name+'/index.html','utf8')
  const article=html.match(/<article\b[\s\S]*?<\/article>/)[0]
  assert(!/chatgpt-mermaid|utm_source=chatgpt|课后作业|综合测验|学习任务清单|动手练习/.test(article),name+' copied page residue')
  assert(article.includes('/examples/'+name+'.zip'),name+' missing download')
  const sections=[...article.matchAll(/<section data-scenarios="([^"]+)" data-next="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)]
  assert(sections.length>=1,name+' missing step demo')
  assert(article.includes('https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-'+String(i).padStart(2,'0')),name+' missing source link')
  for(const [,raw,next,markup] of sections){
    const scenarios=JSON.parse(decode(raw))
    if (i===6 && typeof scenarios[0][0]==='number') continue
    assert(scenarios.every(([label,steps])=>typeof label==='string' && steps.length && steps.every(step=>step.includes('｜'))),name+' invalid scenario')
    assert.equal((markup.match(/<button\b/g)||[]).length,scenarios.length+3,name+' scenario and navigation buttons')
    for (const attr of ['data-back','data-forward','data-restart']) assert(markup.includes(attr),name+' missing '+attr)
    const buttons=scenarios.map(()=>new E())
    const selectors={output:new E(),'.hx-count':new E(),'.hx-track i':new E(),'[data-forward]':new E(),'[data-back]':new E(),'[data-restart]':new E()}
    const root=new E();root.dataset={scenarios:decode(raw),next:decode(next)}
    root.querySelector=s=>selectors[s]??null
    root.querySelectorAll=()=>buttons
    const lab=new E();lab.querySelector=s=>s==='section'?root:null
    const document={createElement:()=>new E(),querySelectorAll:s=>s==='figure.hx'?[lab]:[]}
    vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document})
    for(let j=0;j<buttons.length;j++){
      buttons[j].onclick(); assert.equal(buttons[j].attrs['aria-pressed'],'true')
      assert(selectors['[data-back]'].disabled)
      for(let step=0;step<scenarios[j][1].length;step++){
        assert.equal(selectors.output.children.length,step+1)
        const latest=selectors.output.children.at(-1).children
        assert(latest[0].textContent.length>0)
        assert(latest[1].textContent.length>0)
        if(step+1<scenarios[j][1].length) selectors['[data-forward]'].onclick()
      }
      assert(selectors['[data-forward]'].disabled)
      if(scenarios[j][1].length>1){selectors['[data-back]'].onclick();assert.equal(selectors.output.children.length,scenarios[j][1].length-1)}
      selectors['[data-restart]'].onclick();assert.equal(selectors.output.children.length,1)
    }
    checked++
  }
}


// Exercise the two non-step controls using the data emitted by Astro.
function mountControl(lesson, className, selectors, scenarios) {
  const html=fs.readFileSync('dist/notes/harness-'+lesson+'/index.html','utf8')
  assert(html.includes(className))
  const section=new E()
  if(scenarios) section.dataset.scenarios=decode(html.match(/<section data-scenarios="(\[\[\d+,[^"]+)" data-next=/)[1])
  section.querySelector=key=>selectors[key]??null
  const lab=new E()
  lab.classList.contains=key=>key===className
  lab.querySelector=()=>section
  const document={createElement:()=>new E(),querySelectorAll:key=>key==='figure.hx'?[lab]:[]}
  vm.runInNewContext(fs.readFileSync('src/lib/harness.js','utf8'),{document,TextDecoder,TextEncoder})
  return section
}
const bytes={select:new E(),output:new E(),'.hx-track i':new E(),'[data-all]':new E(),'[data-read]':new E(),'[data-restart]':new E()}
mountControl('03','hx-bytes',bytes)
for (const size of [1,4,7,32]) {
  bytes.select.value=String(size)
  bytes.select.onchange()
  bytes['[data-all]'].onclick()
  assert.equal(bytes.output.children.at(-1).children[1].textContent,'查询中。')
  assert(bytes['[data-read]'].disabled)
  bytes['[data-restart]'].onclick()
  assert(!bytes['[data-read]'].disabled)
}
const budget={input:new E(),output:new E(),button:new E(),'.hx-count':new E(),'.hx-track i':new E()}
budget.input.value='3'
const control=mountControl('06','type="range"',budget,true)
for(const [i,[size]] of JSON.parse(control.dataset.scenarios).entries()) {
  budget.input.value=String(i)
  budget.input.oninput()
  assert.equal(budget.input.attrs['aria-valuetext'],size+' tokens')
  assert.equal(budget.output.children[1].children[0].textContent,i===0?'预算不足':'估算输入')
}
budget.button.onclick()
assert.equal(budget.input.value,'3')
console.log(checked+' Harness step demos, UTF-8 and budget controls tested successfully (mock DOM).')
