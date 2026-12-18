const PALETTE = ['#E9FC8F', '#F7C1E2', '#CCB5FA', '#A4ECE3', '#FFDBAD', '#FFEEEE'];
// The same word and measured dimensions produce the same placement. No rotations or canvas shaping.
export function paintCloud(container, list, words) {
  const card = container.parentElement;
  card.classList.remove('dense-cloud');
  const {clientWidth: width, clientHeight: height} = container;
  if (!width || !height) return;
  const entries = words.slice(0, 24);
  const max = entries[0]?.count || 1;
  const bound = width < 460 ? 64 : Math.min(112, width * .13);
  container.replaceChildren();
  list.replaceChildren();
  const occupied = [];
  const elements = entries.map(({word, count}, i) => {
    const span = document.createElement('span');
    span.textContent = word;
    span.dir = 'auto';
    span.className = 'cloud-word';
    span.style.color = PALETTE[i % PALETTE.length];
    span.style.visibility = 'hidden';
    span.style.fontSize = `${Math.round(16 + (bound - 16) * Math.pow(count / max, .72) * (max === 1 ? .68 : 1))}px`;
    container.append(span);
    return span;
  });
  for (const [i, node] of elements.entries()) {
    const {word, count} = entries[i];
    const spin = i * 2.4;
    let fitted = false;
    for (let attempt = 0; attempt < 11 && !fitted; attempt++) {
      const rect = node.getBoundingClientRect();
      const w = rect.width / 2 + 4;
      const h = rect.height / 2 + 3;
      for (let t = 0; t < 430; t++) {
        const r = t * 1.24;
        const x = width / 2 + r * Math.cos(spin + t * .32) * Math.min(1.66, width / height);
        const y = height / 2 + r * Math.sin(spin + t * .32);
        if (x - w < 0 || x + w > width || y - h < 0 || y + h > height) continue;
        if (occupied.some(o => Math.abs(o.x - x) < o.w + w && Math.abs(o.y - y) < o.h + h)) continue;
        occupied.push({ x, y, w, h });
        node.style.left = `${x}px`;
        node.style.top = `${y}px`;
        node.style.visibility = 'visible';
        fitted = true;
        break;
      }
      if (!fitted) {
        const size = parseInt(node.style.fontSize, 10);
        if (size <= 13) break;
        node.style.fontSize = `${Math.max(13, Math.floor(size * .8))}px`;
      }
    }
    if (!fitted) node.style.visibility = 'hidden';
    const li = document.createElement('li');
    const term = document.createElement('bdi');
    term.textContent = word;
    li.append(term, `: ${count}`);
    list.append(li);
  }
  if (occupied.length === entries.length) return occupied.length;
  // Dense/long responses need more room than the spiral permits. Let the card grow,
  // keep every selected term, and wrap even an unusually long unbroken token.
  card.classList.add('dense-cloud');
  for (const [i, node] of elements.entries()) {
    node.style.left = '';
    node.style.top = '';
    node.style.visibility = 'visible';
    node.style.fontSize = `${Math.round(14 + (width < 310 ? 7 : width < 460 ? 11 : 20) * Math.sqrt(entries[i].count / max))}px`;
  }
  return entries.length;
}
