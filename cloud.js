const MIN_FONT = 12;
const PAD = 5; // Includes the maximum animated drift on each side.

function hash(text) {
  let value = 2166136261;
  for (const ch of text) value = Math.imul(value ^ ch.codePointAt(0), 16777619);
  return value >>> 0;
}

function wordColors(entries, seed) {
  const offset = hash(seed) % 15;
  const used = new Set();
  const colors = new Map();
  // Take distinct positions around the hue wheel, in a word-seeded order.
  for (const word of entries.map(x => x.word).sort()) {
    const h = hash(`${seed}:${word}`);
    let slot = h % 24;
    while (used.has(slot)) slot = (slot + 5) % 24;
    used.add(slot);
    colors.set(word, `hsl(${offset + 15 * slot} ${66 + h % 9}% ${82 + h % 5}%)`);
  }
  return colors;
}

function position(node, item) {
  if (!item) { node.style.visibility = 'hidden'; return; }
  node.style.inlineSize = item.inlineSize || 'max-content';
  node.style.fontSize = `${item.font}px`;
  node.style.left = `${item.x}px`;
  node.style.top = `${item.y}px`;
  node.style.visibility = 'visible';
}

function spiral(nodes, entries, width, height, max) {
  const occupied = [];
  const plan = [];
  const bound = Math.max(MIN_FONT, Math.min(104, width*.22, height*.33));
  for (const [i,node] of nodes.entries()) {
    let font = Math.max(MIN_FONT, Math.round(MIN_FONT + (bound-MIN_FONT) * (entries[i].count/max)**.7 * (max===1 ? .68 : 1)));
    node.style.inlineSize = 'max-content';
    let fitted;
    for (let attempt=0; attempt<12 && !fitted; attempt++) {
      node.style.fontSize = `${font}px`;
      const w = node.offsetWidth/2+PAD, h = node.offsetHeight/2+PAD;
      for (let t=0; t<450; t++) {
        const r=t*1.25, spin=i*2.4+t*.32;
        const x=width/2+r*Math.cos(spin)*Math.min(1.9,width/height), y=height/2+r*Math.sin(spin);
        if(x-w<0 || x+w>width || y-h<0 || y+h>height) continue;
        if(occupied.some(o=>Math.abs(o.x-x)<o.w+w && Math.abs(o.y-y)<o.h+h))continue;
        fitted={x,y,w,h,font};
        occupied.push(fitted);
        break;
      }
      if(font===MIN_FONT) break;
      font=Math.max(MIN_FONT,Math.floor(font*.8));
    }
    plan.push(fitted);
  }
  return {plan, count:occupied.length};
}

function compactGrid(nodes, entries, width, height, max, beat) {
  // Try to keep more of the highest-frequency words visible without growing the card.
  // Check actual wrapped text bounds in each cell and retain a readable minimum size.
  const colsMax=Math.min(6,Math.max(1,Math.floor(width/90)));
  for(let count=nodes.length;count>beat;count--) {
    for(let cols=Math.min(count,colsMax);cols>=1;cols--) {
      const rows=Math.ceil(count/cols), cellW=width/cols, cellH=height/rows;
      if(cellW<25||cellH<MIN_FONT*1.13+2*PAD) continue;
      const plan=[];
      for(let i=0;i<count;i++) {
        const node=nodes[i];
        const inlineSize=`${Math.floor(cellW-2*PAD)}px`;
        node.style.inlineSize=inlineSize;
        let fitted;
        for(let font=Math.max(MIN_FONT,Math.round(Math.min(22,cellH*.52) * (.68+.32*Math.sqrt(entries[i].count/max))));font>=MIN_FONT;font--) {
          node.style.fontSize=`${font}px`;
          if(node.offsetHeight+2*PAD<=cellH && node.scrollWidth<=node.clientWidth+1) {
            fitted={x:(i%cols+.5)*cellW,y:(Math.floor(i/cols)+.5)*cellH,font,inlineSize};
            break;
          }
        }
        if(!fitted) break;
        plan.push(fitted);
      }
      if(plan.length===count) return {plan,count};
    }
  }
  return null;
}

export function paintCloud(container, list, words, seed='sample') {
  const {clientWidth:width,clientHeight:height}=container;
  if(!width||!height) return;
  const entries=words.slice(0,24);
  const max=entries[0]?.count||1;
  const colors=wordColors(entries,seed);
  container.replaceChildren();
  list.replaceChildren();
  if(!entries.length) return 0;
  const nodes=entries.map(({word,count})=>{
    const node=document.createElement('span');
    const drift=hash(`${seed}/${word}`);
    node.textContent=word;
    node.dir='auto';
    node.className='cloud-word';
    node.style.visibility='hidden';
    node.style.color=colors.get(word);
    node.style.setProperty('--drift-x',`${1+drift%3}px`);
    node.style.setProperty('--drift-y',`${drift%2===0 ? 2 : -2}px`);
    node.style.setProperty('--drift-duration',`${7+drift%5}s`);
    node.style.setProperty('--drift-delay',`-${drift%7}s`);
    container.append(node);
    const li=document.createElement('li'), term=document.createElement('bdi');
    term.textContent=word;
    li.append(term,`: ${count}`);
    list.append(li);
    return node;
  });
  const first=spiral(nodes,entries,width,height,max);
  const result=first.count===nodes.length ? first : compactGrid(nodes,entries,width,height,max,first.count)||first;
  nodes.forEach((node,i)=>{const item=result.plan[i];if(item) position(node,item);else node.remove();});
  return result.count;
}
