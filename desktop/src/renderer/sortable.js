'use strict';
// Press vs. drag for deck keys and sound pads, built on pointer events (no
// HTML5 drag & drop: that one has a laggy ghost and fires the key first).
//
//  - A click fires when the mouse is released (like a normal button), so a
//    drag never triggers the key.
//  - Keys that care about being held (a "hold" sound) fire after holding
//    still for a moment, and release on mouse up.
//  - Moving more than a few pixels lifts the key: it follows the cursor, the
//    other keys slide out of the way (animated), and it drops into place.
//    Dropping on a sidebar tab (page / bank) moves it there.
(function (global) {
  const DRAG_PX = 5;
  const HOLD_MS = 240;
  let active = null; // the gesture in progress

  /**
   * opts: {
   *   item: '.dk-btn',             selector of the sortable keys (direct children)
   *   scroller: Element,           scroll container (auto-scrolls while dragging)
   *   pressClass: 'down',
   *   holdFires(node) -> bool,     fire on a still hold instead of on release
   *   onPress(node), onRelease(node),
   *   onMove(id, beforeId|null),   committed when the order changed
   *   targets: () => [{ el, onDrop(id) }]   e.g. sidebar pages / banks
   *   onEnd(),                     after any drag (re-render deferred updates)
   * }
   */
  function attach(grid, opts) {
    grid.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || active) return;
      const node = e.target.closest(opts.item);
      if (!node || node.parentElement !== grid) return;
      e.preventDefault();
      const g = active = { grid, opts, node, id: node.dataset.id, pid: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, phase: 'pending' };
      grid.setPointerCapture(e.pointerId);
      node.classList.add(opts.pressClass);
      if (opts.holdFires && opts.holdFires(node)) {
        g.hold = setTimeout(() => {
          if (g.phase !== 'pending') return;
          g.phase = 'held';
          opts.onPress(node);
        }, HOLD_MS);
      }
    });
    grid.addEventListener('pointermove', (e) => {
      const g = active;
      if (!g || g.grid !== grid || e.pointerId !== g.pid) return;
      g.x = e.clientX; g.y = e.clientY;
      if (g.phase === 'pending' && Math.hypot(g.x - g.x0, g.y - g.y0) > DRAG_PX) startDrag(g);
      if (g.phase === 'drag') dragMove(g);
    });
    const end = (e, cancel) => {
      const g = active;
      if (!g || g.grid !== grid || e.pointerId !== g.pid) return;
      clearTimeout(g.hold);
      active = null;
      g.node.classList.remove(opts.pressClass);
      if (g.phase === 'pending' && !cancel) { opts.onPress(g.node); opts.onRelease(g.node); }
      else if (g.phase === 'held') opts.onRelease(g.node);
      else if (g.phase === 'drag') drop(g, cancel);
    };
    grid.addEventListener('pointerup', (e) => end(e, false));
    grid.addEventListener('pointercancel', (e) => end(e, true));
    grid.addEventListener('lostpointercapture', (e) => end(e, true));
  }

  // Esc while dragging: put the key back where it was.
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !active || active.phase !== 'drag') return;
    e.preventDefault();
    e.stopPropagation();
    active.grid.releasePointerCapture(active.pid); // → lostpointercapture → cancel
  }, true);

  function items(g) { return [...g.grid.children].filter((n) => n.matches(g.opts.item)); }

  function startDrag(g) {
    clearTimeout(g.hold);
    g.phase = 'drag';
    const { node, opts } = g;
    node.classList.remove(opts.pressClass);
    const r = node.getBoundingClientRect();
    g.dx = g.x0 - r.left; g.dy = g.y0 - r.top;
    // Every cell of the grid keeps its place; only which key sits in it
    // changes. Remember the cells (in scroll-independent coordinates) so hit
    // testing doesn't flicker while keys are animating.
    const st = opts.scroller ? opts.scroller.scrollTop : 0;
    g.st0 = st;
    g.cells = [...g.grid.children].map((n) => { const b = n.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top + st, b: b.bottom + st }; });
    g.start = items(g).indexOf(node);
    g.index = g.start;
    const ghost = node.cloneNode(true);
    ghost.classList.add('sort-ghost');
    ghost.classList.remove('sort-src');
    // inline, so key styles (position: relative, transitions) can't win
    // (percent padding would resolve against the viewport once fixed)
    Object.assign(ghost.style, { position: 'fixed', left: '0', top: '0', margin: '0', zIndex: '1000', padding: getComputedStyle(node).padding, boxSizing: 'border-box' });
    for (const x of ghost.querySelectorAll('button')) x.remove();
    ghost.style.width = r.width + 'px';
    ghost.style.height = r.height + 'px';
    (opts.ghostParent || g.grid.parentElement).append(ghost);
    g.ghost = ghost;
    node.classList.add('sort-src');
    document.body.classList.add('sorting');
    g.targets = (opts.targets ? opts.targets() : []).filter((t) => t.el);
    placeGhost(g);
    requestAnimationFrame(() => ghost.classList.add('lift'));
    g.raf = requestAnimationFrame(function loop() { autoScroll(g); if (active === g) g.raf = requestAnimationFrame(loop); });
  }

  function placeGhost(g) {
    // Over a sidebar tab the key shrinks into a badge beside the cursor.
    const mini = g.ghost.classList.contains('mini');
    g.ghost.style.transformOrigin = mini ? '0 0' : `${g.dx}px ${g.dy}px`;
    // `translate` (not transform) so the `scale` below doesn't shrink the offset
    g.ghost.style.translate = mini ? `${g.x + 14}px ${g.y + 12}px` : `${g.x - g.dx}px ${g.y - g.dy}px`;
  }

  function dragMove(g) {
    // sidebar tabs
    let over = null;
    for (const t of g.targets) {
      const b = t.el.getBoundingClientRect();
      const hit = g.x >= b.left && g.x <= b.right && g.y >= b.top && g.y <= b.bottom;
      t.el.classList.toggle('drop', hit);
      if (hit) over = t;
    }
    g.over = over;
    g.ghost.classList.toggle('mini', !!over); // small, so the tab under it stays visible
    placeGhost(g);
    if (over) return;
    // grid cell under the pointer → new index for the lifted key
    const st = g.opts.scroller ? g.opts.scroller.scrollTop : 0;
    const y = g.y + st;
    let cell = g.cells.findIndex((c) => g.x >= c.l && g.x <= c.r && y >= c.t && y <= c.b);
    if (cell < 0) return; // in a gap or outside: keep the current spot
    const n = items(g).length;
    const to = Math.min(cell, n - 1);
    if (to !== g.index) reorder(g, to);
  }

  function reorder(g, to) {
    const list = items(g);
    flip(list, () => {
      const rest = list.filter((x) => x !== g.node);
      const ref = rest[to];
      if (ref) g.grid.insertBefore(g.node, ref);
      else if (rest.length) rest[rest.length - 1].after(g.node);
    });
    g.index = to;
  }

  /** Animate keys from where they were to where the DOM change put them. */
  function flip(nodes, change) {
    const first = new Map(nodes.map((n) => [n, n.getBoundingClientRect()]));
    change();
    for (const n of nodes) {
      const a = first.get(n), b = n.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (!dx && !dy) continue;
      n.style.transition = 'none';
      n.style.transform = `translate(${dx}px, ${dy}px)`;
    }
    requestAnimationFrame(() => {
      for (const n of nodes) {
        if (!n.style.transform) continue;
        n.style.transition = 'transform .22s cubic-bezier(.2, .8, .2, 1)';
        n.style.transform = '';
      }
    });
  }

  function autoScroll(g) {
    const sc = g.opts.scroller;
    if (!sc || g.phase !== 'drag') return;
    const b = sc.getBoundingClientRect(), edge = 48;
    let v = 0;
    if (g.y < b.top + edge) v = -Math.ceil((b.top + edge - g.y) / 4);
    else if (g.y > b.bottom - edge) v = Math.ceil((g.y - (b.bottom - edge)) / 4);
    if (v) { sc.scrollTop += Math.max(-24, Math.min(24, v)); dragMove(g); }
  }

  function drop(g, cancel) {
    cancelAnimationFrame(g.raf);
    const { node, ghost, opts } = g;
    for (const t of g.targets) t.el.classList.remove('drop');
    document.body.classList.remove('sorting');
    let commit = null;
    if (!cancel && g.over) {
      commit = () => g.over.onDrop(g.id);
      ghost.classList.remove('lift', 'mini');
      ghost.classList.add('gone');
    } else if (cancel && g.index !== g.start) {
      reorder(g, g.start);
    } else if (!cancel && g.index !== g.start) {
      const next = items(g)[g.index + 1];
      const before = next ? next.dataset.id : null;
      commit = () => opts.onMove(g.id, before);
    }
    // Glide the ghost into its slot, then hand back to the real key.
    const r = node.getBoundingClientRect();
    if (!ghost.classList.contains('gone')) {
      ghost.classList.remove('lift');
      ghost.classList.add('land');
      ghost.style.transformOrigin = '0 0';
      ghost.style.translate = `${r.left}px ${r.top}px`;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      ghost.remove();
      node.classList.remove('sort-src');
      if (commit) commit();
      if (opts.onEnd) opts.onEnd();
    };
    ghost.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, 260);
  }

  global.SBSort = { attach, busy: () => !!(active && active.phase === 'drag') };
})(window);
