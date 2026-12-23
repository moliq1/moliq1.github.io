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
for(let i=5;i<=12;i++){
  const name='harness-'+String(i).padStart(2,'0')
  const html=fs.readFileSync('dist/notes/'+name+'/index.html','utf8')
  const sections=[...html.matchAll(/<section data-scenarios="([^"]+)" data-next="([^"]+)"/g)]
  assert(sections.length>=1,name+' missing step demo')
  assert(html.includes('https://github.com/moliq1/MoliDSH/tree/main/lessons/lesson-'+String(i).padStart(2,'0')),name+' missing source link')
  for(const [,raw,next] of sections){
    const scenarios=JSON.parse(decode(raw))
    if(!scenarios.every(x=>typeof x[0]==='string'&&Array.isArray(x[1]))) continue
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
console.log(checked+' Harness step demos tested successfully (mock DOM).')
