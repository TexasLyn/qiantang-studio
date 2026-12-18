import { srcOf } from './model.js';

export function batch(api, { modal, on, closeDialog }) {
  const doc0 = api.doc;
  const docId = doc0 && doc0.id;
  const find = (doc, role) => ((doc && doc.blocks) || []).find(b => b && b.role === role);
  const itemsOf = b => {
    if (!b) return [];
    if (Array.isArray(b.items)) return b.items;
    if (b.gallery && Array.isArray(b.gallery.items)) return b.gallery.items;
    return [];
  };
  const putItems = (b, arr) => {
    if (!b) return;
    if (Array.isArray(b.items)) b.items = arr;
    else if (b.gallery && Array.isArray(b.gallery.items)) b.gallery.items = arr;
    else b.items = arr;
  };

  let seq = 0;
  let q = itemsOf(find(doc0, 'questions')).map(it => ({ it, uid: String(++seq) }));
  let a = itemsOf(find(doc0, 'answers')).map(it => ({ it, uid: String(++seq) }));
  const sel = { q: new Set(), a: new Set() };
  let done = false;

  const ea = s => esc(String(s == null ? '' : s));
  const card = (x, g) => {
    const it = x.it || {};
    const name = it.name || it.text || it.key || it.id || '未命名';
    const picked = sel[g].has(x.uid);
    return `<label class="batch-item${picked ? ' is-on' : ''}" title="${ea(name)}">`
      + `<input type="checkbox" data-pick data-group="${g}" data-uid="${x.uid}"${picked ? ' checked' : ''}>`
      + `<span class="batch-thumb"><img src="${ea(srcOf(it))}" alt="${ea(name)}" loading="lazy"></span>`
      + `<span class="batch-name">${ea(name)}</span></label>`;
  };
  const groupHtml = (g, title, moveLabel) => `
<section class="batch-group" data-group="${g}">
  <div class="batch-head">
    <h3>${title} <span class="batch-count">共 <b data-total="${g}">0</b> · 已选 <b data-count="${g}">0</b></span></h3>
    <div class="batch-tools">
      <button type="button" data-a="select-all" data-v="${g}">全选</button>
      <button type="button" data-a="invert" data-v="${g}">反选</button>
      <button type="button" data-a="move" data-v="${g}">${moveLabel}</button>
      <button type="button" data-a="reverse" data-v="${g}">组内倒序</button>
      <button type="button" data-a="remove" data-v="${g}">移除选中</button>
    </div>
  </div>
  <div class="batch-grid" data-grid="${g}"></div>
</section>`;
  const html = `
<div class="batch" id="batchRoot">
  <p class="batch-tip">勾选缩略图后批量调整，点击“应用”生效。原始 PDF 保持不变。</p>
  <div class="batch-groups">
    ${groupHtml('q', '试题', '移至答案末尾')}
    ${groupHtml('a', '答案', '移至试题末尾')}
  </div>
  <div class="batch-actions">
    <button type="button" class="primary" data-a="apply">应用</button>
    <button type="button" data-a="cancel">取消</button>
  </div>
</div>`;

  modal('批量编排', html, true);
  const root = document.querySelector('#dialogBody #batchRoot') || document.getElementById('batchRoot');
  if (!root) return;

  const arrOf = g => (g === 'q' ? q : a);
  const setArr = (g, arr) => { if (g === 'q') q = arr; else a = arr; };
  const renderGrid = g => {
    const grid = root.querySelector(`.batch-grid[data-grid="${g}"]`);
    if (!grid) return;
    const arr = arrOf(g);
    grid.innerHTML = arr.length ? arr.map(x => card(x, g)).join('') : '<div class="batch-empty">暂无图片</div>';
  };
  const updateUI = () => {
    for (const g of ['q', 'a']) {
      const total = root.querySelector(`[data-total="${g}"]`);
      const count = root.querySelector(`[data-count="${g}"]`);
      for (const el of root.querySelectorAll('button[data-v="'+g+'"]')) {
        el.disabled = !arrOf(g).length || (el.dataset.a==='reverse' ? sel[g].size<2 :
          ['move','remove'].includes(el.dataset.a) && !sel[g].size)
      }
      if (total) total.textContent = arrOf(g).length;
      if (count) count.textContent = sel[g].size;
      root.querySelectorAll(`input[data-pick][data-group="${g}"]`).forEach(cb => {
        const onNow = sel[g].has(cb.dataset.uid);
        cb.checked = onNow;
        const item = cb.closest('.batch-item');
        if (item) item.classList.toggle('is-on', onNow);
      });
    }
  };
  const renderAll = () => { renderGrid('q'); renderGrid('a'); updateUI(); };

  root.addEventListener('change', e => {
    const cb = e.target.closest && e.target.closest('input[data-pick]');
    if (!cb || done) return;
    const g = cb.dataset.group;
    if (g !== 'q' && g !== 'a') return;
    if (cb.checked) sel[g].add(cb.dataset.uid);
    else sel[g].delete(cb.dataset.uid);
    updateUI();
  });

  const selectAll = g => {
    sel[g] = new Set(arrOf(g).map(x => x.uid));
    updateUI();
  };
  const invert = g => {
    const next = new Set();
    for (const x of arrOf(g)) if (!sel[g].has(x.uid)) next.add(x.uid);
    sel[g] = next;
    updateUI();
  };
  const move = g => {
    const tg = g === 'q' ? 'a' : 'q';
    const from = arrOf(g);
    const to = arrOf(tg);
    const moved = from.filter(x => sel[g].has(x.uid));
    if (!moved.length) return;
    const ids = new Set(moved.map(x => x.uid));
    setArr(g, from.filter(x => !ids.has(x.uid)));
    setArr(tg, to.concat(moved));
    for (const x of moved) {
      sel[g].delete(x.uid);
      sel[tg].add(x.uid);
    }
    renderAll();
  };
  const reverse = g => {
    const arr = arrOf(g);
    const positions = [];
    arr.forEach((x, i) => { if (sel[g].has(x.uid)) positions.push(i); });
    if (positions.length < 2) return;
    const picked = positions.map(i => arr[i]).reverse();
    positions.forEach((p, i) => { arr[p] = picked[i]; });
    renderGrid(g);
    updateUI();
  };
  const remove = g => {
    const arr = arrOf(g);
    if (!sel[g].size) return;
    const kept = arr.filter(x => !sel[g].has(x.uid));
    if (kept.length !== arr.length) {
      setArr(g, kept);
      renderGrid(g);
    }
    sel[g].clear();
    updateUI();
  };

  on('select-all', v => { if (!done && (v === 'q' || v === 'a')) selectAll(v); });
  on('invert', v => { if (!done && (v === 'q' || v === 'a')) invert(v); });
  on('move', v => { if (!done && (v === 'q' || v === 'a')) move(v); });
  on('reverse', v => { if (!done && (v === 'q' || v === 'a')) reverse(v); });
  on('remove', v => { if (!done && (v === 'q' || v === 'a')) remove(v); });
  on('cancel', () => {
    if (done) return;
    done = true;
    closeDialog();
  });
  on('apply', () => {
    if (done) return;
    const cur = api.doc;
    if (cur !== doc0 && (docId == null || !cur || cur.id !== docId)) {
      done = true;
      closeDialog();
      return;
    }
    if (!find(cur, 'questions') || !find(cur, 'answers')) {
      done = true;
      closeDialog();
      return;
    }
    const nextQ = q.map(x => x.it);
    const nextA = a.map(x => x.it);
    done = true;
    try {
      api.mutate(d => {
        putItems(find(d, 'questions'), nextQ);
        putItems(find(d, 'answers'), nextA);
      }, '已更新');
    } catch (err) {
      done = false;
      throw err;
    }
    closeDialog();
  });

  renderAll();
}
