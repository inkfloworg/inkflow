  // Mouvement décoratif uniquement. Aucun délai sur les changements d'état.
  const inkMotion = (() => {
    const enabled = typeof Element !== 'undefined' && Element.prototype.animate &&
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: no-preference)');
    const smooth = 'cubic-bezier(0.22, 1, 0.36, 1)';
    const running = new Set();
    const paper = new Set();
    let themeTransition;
    const canPlay = () => enabled?.matches && !document.hidden;
    function play(el, frames, duration = 200, delay = 0, group = null) {
      if (!el || !canPlay()) return;
      const animation = el.animate(frames, { duration, delay, easing: smooth, fill: 'backwards' });
      running.add(animation);
      group?.add(animation);
      animation.onfinish = animation.oncancel = () => {
        running.delete(animation);
        group?.delete(animation);
      };
      return animation;
    }
    function stopPaper() {
      themeTransition?.skipTransition();
      themeTransition = null;
      for (const animation of paper) animation.cancel();
      paper.clear();
    }
    function overlay(el, rect, frames, duration, delay = 0) {
      if (!rect?.width || !canPlay()) return;
      el.inert = true;
      el.setAttribute('aria-hidden', 'true');
      Object.assign(el.style, {
        position: 'fixed', pointerEvents: 'none', margin: '0', zIndex: '100000',
        top: rect.top + 'px', left: rect.left + 'px', width: rect.width + 'px', height: rect.height + 'px'
      });
      document.body.append(el);
      const animation = play(el, frames, duration, delay, paper);
      animation.finished.then(() => el.remove(), () => el.remove());
    }
    const center = r => [r.left + r.width / 2, r.top + r.height / 2];
    function between(a, b) {
      const [x, y] = center(a), [u, v] = center(b);
      return { translate: `${u - x}px ${v - y}px`, scale: `${b.width / a.width} ${b.height / a.height}` };
    }

    // Les menus restent positionnés par leurs contrôleurs. La couche visuelle
    // suit le bouton, même lorsque le menu a été contraint au bord de l'écran.
    let anchor, lastMenu;
    const boxes = new WeakMap();
    function menus(records) {
      if (!canPlay()) return;
      const changes = new Map();
      for (const { target, oldValue } of records) {
        if (!changes.has(target)) changes.set(target, oldValue.split(' ').includes('hidden'));
      }
      for (const [el, hidden] of changes) {
        if (!hidden && el.classList.contains('hidden') && boxes.has(el)) {
          // Un clic rapide peut interrompre l'ouverture en cours.
          for (const a of el.getAnimations({ subtree: true })) if (running.has(a)) a.cancel();
          lastMenu = { box: boxes.get(el), time: performance.now(), el };
        }
      }
      for (const [el, hidden] of changes) {
        if (!hidden || el.classList.contains('hidden')) continue;
        const box = el.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        boxes.set(el, box);
        const [cx, cy] = center(box);
        const [x, y] = anchor && performance.now() - anchor.time < 600 ? anchor.point : [cx, box.top];
        el.style.transformOrigin = `${x - box.left}px ${y - box.top}px`;
        const prev = lastMenu && lastMenu.el !== el && performance.now() - lastMenu.time < 180
          && el.closest('.gn-header') && lastMenu.el.closest('.gn-header') ? lastMenu.box : null;
        lastMenu = null;
        const start = prev ? { ...between(box, prev), transformOrigin: 'center' }
          : { scale: '.88', translate: `${(x - cx) * .06}px ${(y - cy) * .06}px` };
        play(el, [
          { ...start, opacity: prev ? .48 : 0, filter: 'blur(3px)', boxShadow: '0 2px 6px #0001' },
          { scale: '1', translate: '0px', opacity: 1, filter: 'blur(0px)', transformOrigin: prev ? 'center' : el.style.transformOrigin }
        ]);
        const body = el.querySelector('#gnPenMainView') || el;
        const rows = [...body.children].filter(c => !c.matches('.hidden,[class*="caret"]')).slice(0, 5);
        rows.forEach((row, i) => play(row, [{ opacity: 0, translate: '0 4px' }, { opacity: 1, translate: '0px' }], 120, (prev ? 50 : 0) + i * 20));
      }
    }

    function glide(from, to) {
      if (!from?.width || !to?.width || from.left === to.left && from.top === to.top) return;
      const lens = document.createElement('div');
      lens.className = 'ink-motion-lens';
      const [x, y] = center(from), [u, v] = center(to);
      overlay(lens, to, [
        { ...between(to, from), opacity: .8 },
        { translate: `${(x-u)*.45}px ${(y-v)*.45}px`, scale: '1.45 .9', opacity: 1, offset: .48 },
        { translate: '0px', scale: '1', opacity: 0 }
      ], 150);
    }

    // Le contour s'étire dans le sens du trajet, puis se comprime à l'arrivée.
    function bindToolIndicator() {
      const group = document.getElementById('gnBarCenter');
      const marker = document.createElement('span');
      marker.className = 'ink-tool-indicator';
      marker.setAttribute('aria-hidden', 'true');
      let destination = null;
      let flight = null;
      function reset() {
        if (!destination) return;
        destination = null;
        flight?.cancel();
        flight = null;
        marker.remove();
        group.classList.remove('tool-sliding');
        requestToolbarGlassRender(false);
      }
      function slide(current, btn) {
        // En cas de clic rapide, reprendre la position et la déformation visibles.
        const pose = flight ? new DOMMatrixReadOnly(getComputedStyle(marker).transform) : null;
        const x = pose ? pose.e : current.offsetLeft;
        const y = pose ? pose.f : current.offsetTop;
        const dx = btn.offsetLeft - x;
        const dy = btn.offsetTop - y;
        const distance = Math.hypot(dx, dy);
        flight?.cancel();
        destination = btn;
        if (distance < 1) return reset();

        const horizontal = Math.abs(dx) >= Math.abs(dy);
        const stretch = Math.min(0.52, distance / 190);
        const bounce = Math.min(0.085, 4 / distance);
        const frame = (offset, progress, along, across, easing) => {
          const sx = horizontal ? along : across;
          const sy = horizontal ? across : along;
          return {
            offset, easing,
            transform: `translate3d(${x + dx * progress}px, ${y + dy * progress}px, 0) scale(${sx}, ${sy})`
          };
        };
        flight = marker.animate([
          frame(0, 0, (horizontal ? pose?.a : pose?.d) ?? 1, (horizontal ? pose?.d : pose?.a) ?? 1, 'cubic-bezier(.36,0,.68,.5)'),
          frame(.32, .42, 1 + stretch, 1 - stretch * .28, 'cubic-bezier(.32,.35,.46,1)'),
          frame(.65, 1 + bounce, .91, 1.07, 'ease-in-out'),
          frame(.84, 1 - bounce * .28, 1.035, .98, 'ease-out'),
          frame(1, 1, 1, 1, 'linear')
        ], { duration: 255 + Math.min(85, distance * .3), fill: 'both' });
        flight.onfinish = event => {
          if (event.target === flight) reset();
        };
      }
      enabled.addEventListener('change', reset);
      const watcher = new MutationObserver(() => {
        if (destination && !destination.matches('.active:not(.toolbar-item-hidden)')) reset();
      });
      for (const btn of group.querySelectorAll('[data-tool]')) {
        watcher.observe(btn, { attributeFilter: ['class'] });
        btn.addEventListener('click', event => {
          const current = group.querySelector('[data-tool].active');
          if (!canPlay() || !event.detail || state.isDrawing || !current?.offsetWidth || !btn.offsetWidth) {
            reset();
            return;
          }
          if (current === btn) return;
          if (!destination) {
            const style = getComputedStyle(current);
            const bubbles = document.documentElement.dataset.toolbarLayout === 'bubbles';
            Object.assign(marker.style, {
              background: bubbles ? '' : style.background,
              border: bubbles ? '' : style.border,
              boxShadow: style.boxShadow,
              width: current.offsetWidth + 'px', height: current.offsetHeight + 'px'
            });
            group.prepend(marker);
            group.classList.add('tool-sliding');
          }
          marker.style.borderRadius = getComputedStyle(btn).borderRadius;
          slide(current, btn);
        }, { capture: true });
      }
    }

    // La lentille et les commandes partagent la même horloge. La bulle se
    // détache d'abord de l'icône, puis s'élargit sans déformer les pictogrammes.
    const railMotions = new Map();
    const railSources = new WeakMap();
    function stopRail() {
      for (const { animation } of railMotions.values()) animation.cancel();
    }

    function canAnimateRail() {
      const finish = document.documentElement.dataset.toolbarFinish;
      return canPlay() && (finish === 'classic' || finish === 'liquid-glass');
    }

    function openRail(event) {
      if (!state.toolOptionsOpen || !event?.detail || !canAnimateRail() || state.isDrawing) return;
      const panel = document.querySelector('.gn-header > .toolbar-glass-rail:not(.hidden):not([inert])');
      if (!panel) return;
      railSources.set(panel, event.currentTarget);
      animateRail(panel, event.currentTarget, false);
    }

    function setRailVisible(panel, visible) {
      const motion = railMotions.get(panel);
      if (visible && motion?.closing) {
        motion.animation.cancel();
        railMotions.delete(panel);
      }
      if (!visible && !panel.classList.contains('hidden')) {
        if (motion?.closing) return;
        const source = railSources.get(panel);
        if (source && canAnimateRail() && animateRail(panel, source, true)) return;
      }
      panel.classList.toggle('hidden', !visible);
    }

    function animateRail(panel, button, closing) {
      const source = button.getBoundingClientRect();
      const previous = railMotions.get(panel);
      const bounds = previous?.bounds || panel.getBoundingClientRect();
      const diameter = Math.min(source.width, source.height, bounds.width, bounds.height);
      if (!diameter) return;
      const start = previous?.progress() ?? (closing ? 1 : 0);
      previous?.animation.cancel();
      // Sortir la barre du flux pendant son retour pour laisser sa place
      // à l'outil suivant, y compris lorsque la barre est ancrée en bas.
      const host = panel.parentElement.getBoundingClientRect();
      const pin = closing ? {
        position: 'absolute', margin: '0px', left: (bounds.left - host.left) + 'px',
        ...(document.documentElement.classList.contains('toolbar-pos-bottom')
          ? { bottom: (host.bottom - bounds.bottom) + 'px', top: 'auto' }
          : { top: (bounds.top - host.top) + 'px', bottom: 'auto' }),
        width: bounds.width + 'px', height: bounds.height + 'px', pointerEvents: 'none'
      } : {};
      const [x, y] = center(source);
      const [cx, cy] = center(bounds);
      const shape = progress => {
        const closed = 1 - progress ** 5;
        return {
          dx: (x - cx) * closed, dy: (y - cy) * (1 - progress),
          insetX: (bounds.width - diameter) * closed / 2,
          insetY: (bounds.height - diameter) * (1 - progress) / 2
        };
      };
      // En classique, le fond et les commandes se déplacent ensemble.
      const glass = document.documentElement.dataset.toolbarFinish === 'liquid-glass';
      const baseOpacity = glass && panel.parentElement.classList.contains('toolbar-glass-ready') ? 0 : 0.45;
      const at = t => closing ? start * (1 - t) : start + (1 - start) * t;
      const frames = Array.from({ length: 25 }, (_, i) => {
        const t = at(i / 24);
        const { dx, dy, insetX, insetY } = shape(t);
        return {
          ...pin, transform: `translate3d(${dx}px,${dy}px,0)`,
          clipPath: `inset(${insetY}px ${insetX}px round 999px)`,
          opacity: baseOpacity + (1 - baseOpacity) * Math.max(0, (t - 0.55) / 0.45)
        };
      });
      const animation = play(panel, frames, closing ? Math.max(80, 240 * start) : 300);
      if (closing) animation.effect.updateTiming({ easing: 'cubic-bezier(.36,0,.4,1)', fill: 'both' });
      // Garder uniquement le fond de la bulle quand elle rejoint l'icône.
      const controls = [];
      if (!glass) {
        const timing = animation.effect.getTiming();
        const fade = frames.map((_, i) => ({
          opacity: Math.max(0, Math.min(1, (at(i / 24) - 0.72) / 0.26))
        }));
        for (const child of panel.children) {
          if (!child.classList.contains('hidden')) controls.push(child.animate(fade, timing));
        }
      }
      const progress = () => at(animation.effect.getComputedTiming().progress ?? 1);
      railMotions.set(panel, { bounds, animation, shape, progress, closing });
      requestToolbarGlassRender(false);
      const done = () => {
        for (const control of controls) control.cancel();
        if (railMotions.get(panel)?.animation === animation) {
          railMotions.delete(panel);
          if (closing) {
            panel.classList.add('hidden');
            railSources.delete(panel);
            animation.cancel();
          }
          requestToolbarGlassRender(false);
        }
      };
      animation.finished.then(done, done);
      return true;
    }

    function railFrame(panel) {
      const motion = railMotions.get(panel);
      return motion ? { bounds: motion.bounds, ...motion.shape(motion.progress()) } : null;
    }

    // Les onglets et la bibliothèque sont reconstruits lors du tri et des recherches.
    function layout(container, tabs = false) {
      if (!canPlay() || !container.getClientRects().length ||
          (container === dom.notebookList && dom.leftSidebar.classList.contains('collapsed'))) return () => {};
      const read = () => {
        const map = new Map();
        for (const el of container.children) {
          const key = tabs ? el.dataset.notebookId : el.dataset.motionKey;
          if (!key) continue;
          const rect = el.getBoundingClientRect();
          if (rect.top > innerHeight) break;
          if (rect.width && rect.bottom > 0) map.set(key, { el, rect });
        }
        return map;
      };
      const before = read();
      return () => {
        if (!before.size || !canPlay()) return;
        const after = read();
        for (const [key, { el, rect }] of after) {
          const old = before.get(key);
          if (!old) {
            play(el, [{ opacity: 0, scale: tabs ? '.5 1' : '.95' }, { opacity: 1, scale: '1' }]);
          } else if (old.rect.left !== rect.left || old.rect.top !== rect.top || old.rect.width !== rect.width) {
            play(el, [between(rect, old.rect), { translate: '0px', scale: '1' }]);
          }
        }
        if (!tabs) return;
        const active = map => [...map.values()].find(item => item.el.classList.contains('active'))?.rect;
        glide(active(before), active(after));
        for (const [id, { el, rect }] of before) {
          if (!after.has(id)) overlay(el.cloneNode(true), rect, [{ opacity: 1 }, { opacity: 0, scale: '.35 1' }], 150);
        }
      };
    }

    function cover(reverse = false, source = null) {
      if (!canPlay()) return;
      const card = source || [...document.querySelectorAll('.gn-file-notebook')].find(el => el.dataset.motionKey === 'nb:' + state.activeNotebookId);
      const visual = card?.querySelector('.gn-nb-visual,.notebook-cover-thumb') || card;
      const rect = visual?.getBoundingClientRect();
      if (!rect?.width || rect.bottom < 0 || rect.top > innerHeight) return;
      const sheet = document.createElement('div');
      sheet.className = 'ink-motion-sheet';
      sheet.style.backgroundColor = visual.style.backgroundColor || getActiveNotebook()?.coverColor || '#fff';
      const img = visual.querySelector('img');
      if (img) {
        const thumb = img.cloneNode();
        thumb.loading = 'eager';
        thumb.className = '';
        sheet.append(thumb);
      }
      const canvas = dom.canvasViewport.getBoundingClientRect();
      if (!canvas.width) return;
      const frames = [
        { ...between(canvas, rect), opacity: 1 },
        { opacity: .94, offset: reverse ? .38 : .62 },
        { scale: '1', translate: '0px', opacity: 0 }
      ];
      overlay(sheet, canvas, reverse ? frames.reverse() : frames, 350);
    }

    function page(kind, direction = 1) {
      if (!canPlay() || state.isDrawing || !dom.canvasViewport) return;
      stopPaper();
      const start = kind === 'paper' ? { clipPath: 'circle(0% at center)' }
        : kind === 'next' ? { translate: `${direction * 38}px 0`, opacity: .38 }
        : { translate: '0 -22px', scale: '.97', opacity: .2 };
      const end = kind === 'paper' ? { clipPath: 'circle(75% at center)' }
        : { translate: '0px', scale: '1', opacity: 1 };
      for (const layer of dom.canvasViewport.querySelectorAll(':scope > canvas, :scope > .world-objects-layer, :scope > .world-links-layer')) {
        if (kind === 'paper' && layer.id !== 'pdfBgCanvas') continue;
        play(layer, [start, end], 250, 0, paper);
      }
      if (kind === 'next') {
        const edge = document.createElement('div');
        edge.className = 'ink-motion-edge';
        const r = dom.canvasViewport.getBoundingClientRect();
        overlay(edge, { top: r.top, left: direction > 0 ? r.left : r.right - 1, width: 1, height: r.height },
          [{ translate: start.translate, opacity: 1 }, { translate: '0px', opacity: 0 }], 250);
      }
    }

    function discard(id) {
      if (!canPlay()) return;
      const img = [...document.querySelectorAll('[data-thumb-page-id]')].find(el => el.dataset.thumbPageId === id);
      const r = img?.getBoundingClientRect();
      if (!r?.width || r.right <= 0) return;
      const bin = img.closest('.page-thumb-card').querySelector('[data-page-action="del"]');
      const target = bin?.getBoundingClientRect();
      if (target?.width) overlay(img.cloneNode(), r, [{ opacity: 1 }, { ...between(r, target), rotate: '10deg', opacity: 0 }], 250);
    }

    function created(nb) {
      if (!canPlay()) return;
      const card = document.createElement('div');
      card.className = 'ink-motion-cover';
      card.style.backgroundColor = nb.coverColor || '#245ead';
      const title = document.createElement('span');
      title.textContent = nb.title;
      card.append(title);
      overlay(card, { left: innerWidth / 2 - 75, top: innerHeight / 2 - 98, width: 150, height: 196 },
        [{ opacity: 0, scale: '.8', rotate: '-6deg' }, { opacity: 1, scale: '1', offset: .28 },
          { opacity: 1, offset: .8 }, { opacity: 0, scale: '1.12' }], 750);
      play(title, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0)' }], 350, 100);
    }

    function imported(count) {
      if (!canPlay()) return;
      for (let i = 0; i < Math.min(3, count); i++) {
        const sheet = document.createElement('div');
        sheet.className = 'ink-motion-sheet';
        sheet.textContent = 'PDF · ' + (Math.min(3, count) - i);
        overlay(sheet, { top: innerHeight / 2 - 68, left: innerWidth / 2 - 50, width: 100, height: 136 },
          [{ opacity: 0, translate: '0 -45px', rotate: '-12deg' }, { opacity: 1, rotate: (i-2)*5 + 'deg', translate: '0px', offset: .45 },
            { opacity: 1, offset: .8 }, { opacity: 0 }], 500, i * 60);
      }
    }

    function theme(button, mode) {
      if (!canPlay() || !document.startViewTransition) return setAppThemeMode(mode);
      const [x, y] = center(button.getBoundingClientRect());
      const radius = Math.hypot(Math.max(x, innerWidth-x), Math.max(y, innerHeight-y));
      const transition = document.startViewTransition(() => { setAppThemeMode(mode); });
      themeTransition = transition;
      transition.finished.then(() => {
        if (themeTransition === transition) themeTransition = null;
      });
      transition.ready.then(() => {
        if (!canPlay()) return transition.skipTransition();
        document.documentElement.animate({
          clipPath: [0, radius].map(r => `circle(${r}px at ${x}px ${y}px)`)
        }, { duration: 450, easing: smooth, pseudoElement: '::view-transition-new(root)' });
      }, () => {});
    }

    function split(open) {
      if (!canPlay() || !dom.canvasViewport) return;
      stopPaper();
      const pane = document.getElementById('splitSecondaryPane');
      const divider = document.getElementById('splitResizer');
      const ratio = dom.canvasViewport.clientWidth / innerWidth;
      const scale = open ? 1 / Math.max(.25, ratio) : ratio;
      for (const canvas of dom.canvasViewport.querySelectorAll(':scope > canvas')) {
        play(canvas, [{ scale: scale + ' 1', transformOrigin: 'left' }, { scale: '1', transformOrigin: 'left' }], 250, 0, paper);
      }
      if (open) {
        play(pane, [{ translate: '100% 0' }, { translate: '0px' }], 250, 0, paper);
        play(divider, [{ opacity: 0, scale: '1 .6' }, { opacity: 1, scale: '1' }], 200, 50, paper);
      }
    }

    function focus(enter) {
      if (!canPlay()) return;
      const bottom = document.documentElement.classList.contains('toolbar-pos-bottom');
      // En plein écran la barre d'écriture doit rester accessible.
      for (const el of document.querySelectorAll('.unified-top-bar,.toolbar-glass-layer,.tool-options-panel:not(.hidden),.sidebar:not(.collapsed),.split-floating-zoom-bar,.doc-tabs-bar')) {
        const shift = el.matches('.sidebar') ? '-24px 0' : bottom ? '0 20px' : '0 -20px';
        const away = { opacity: 0, translate: shift };
        const here = { opacity: 1, translate: '0px' };
        play(el, enter ? [here, { ...away, offset: .35 }, here] : [away, here], enter ? 350 : 200);
      }
    }

    function check(id) {
      if (!canPlay()) return;
      const dot = document.getElementById(id);
      if (!dot || dot.closest('.collapsed,.hidden') || !dot.getClientRects().length) return;
      const mark = document.createElement('span');
      mark.className = 'ink-motion-check';
      dot.append(mark);
      const a = play(mark, [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0)', offset: .35 },
        { opacity: 1, offset: .85 }, { opacity: 0 }], 900);
      a.finished.then(() => mark.remove(), () => mark.remove());
    }

    function stackToasts(el) {
      if (!canPlay() || !el.previousElementSibling) return;
      const shift = el.offsetHeight + 6;
      for (let older = el.previousElementSibling; older; older = older.previousElementSibling) {
        play(older, [{ translate: '0 ' + shift + 'px' }, { translate: '0px' }]);
      }
    }

    function drawer() {
      const side = dom.leftSidebar;
      const handle = side.querySelector('.sidebar-header');
      let drag;
      handle.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'touch' || e.target.closest('button,input') || !e.isPrimary) return;
        drag = { x: e.clientX, id: e.pointerId };
        handle.setPointerCapture(e.pointerId);
      });
      handle.addEventListener('pointermove', e => {
        if (drag?.id !== e.pointerId) return;
        side.style.transition = 'none';
        side.style.transform = `translateX(${Math.min(0, e.clientX - drag.x)}px)`;
      });
      function end(e) {
        if (drag?.id !== e.pointerId) return;
        if (e.type === 'pointerup' && drag.x - e.clientX > side.clientWidth * .28) side.classList.add('collapsed');
        side.style.transition = side.style.transform = '';
        drag = null;
      }
      for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(event, end);
    }

    function init() {
      if (!enabled) return;
      enabled.addEventListener('change', () => {
        if (!enabled.matches) {
          stopPaper();
          for (const a of running) a.cancel();
        }
      });
      drawer();
      window.addEventListener('resize', stopRail);
      document.addEventListener('pointerdown', e => {
        stopPaper();
        if (!canPlay() || e.target.closest('#canvasViewport,#splitViewport')) {
          anchor = null;
          return;
        }
        const btn = e.target.closest('button,[role="button"]');
        anchor = { time: performance.now(), point: btn ? center(btn.getBoundingClientRect()) : [e.clientX, e.clientY] };
      }, { capture: true, passive: true });
      document.addEventListener('wheel', stopPaper, { capture: true, passive: true });
      const watcher = new MutationObserver(menus);
      document.querySelectorAll('.toolbar-panel:not(.tool-options-panel),.gn-files-popover,.gn-color-slot-menu').forEach(el => {
        el.classList.add('ink-motion-menu');
        watcher.observe(el, { attributeFilter: ['class'], attributeOldValue: true });
      });
      bindToolIndicator();
      const stack = () => {
        if (!canPlay() || dom.leftSidebar.classList.contains('collapsed') || dom.sectionPages.classList.contains('hidden')) return;
        [...dom.sectionPages.querySelectorAll('.page-thumb-card')].slice(0, 7).forEach((el, i) => {
          play(el, [{ opacity: 0, translate: '0 -16px', rotate: '-3deg' }, { opacity: 1, translate: '0px', rotate: '0deg' }], 200, i * 20);
        });
      };
      const sideWatcher = new MutationObserver(stack);
      for (const el of [dom.leftSidebar, dom.sectionPages]) sideWatcher.observe(el, { attributeFilter: ['class'] });
      // Infobulles de la barre et des sous-barres : supprimer définitivement
      // l'attribut title pour éviter l'infobulle native blanche carrée.
      const header = document.querySelector('.gn-header');
      const tipSelector = '.gn-toolbar [data-ink-tip], .gn-header > .toolbar-glass-rail [data-ink-tip]';
      const titleSelector = '.gn-toolbar [title], .gn-header > .toolbar-glass-rail [title]';
      let activeTip = null;
      function adoptTip(el) {
        if (!el || el.nodeType !== 1) return;
        const label = el.getAttribute('title');
        if (label) {
          el.dataset.inkTip = label;
          if (!el.hasAttribute('aria-label') || el.dataset.inkTipAutoAria === '1') {
            el.setAttribute('aria-label', label);
            el.dataset.inkTipAutoAria = '1';
          }
        }
        el.removeAttribute('title');
      }
      function hideTip() {
        if (!activeTip) return;
        clearTimeout(activeTip.timer);
        activeTip.tip?.remove();
        activeTip = null;
      }
      if (header) {
        header.querySelectorAll(titleSelector).forEach(adoptTip);
        const tipWatcher = new MutationObserver(records => {
          for (const rec of records) {
            if (rec.type === 'attributes') {
              if (rec.target.matches?.(titleSelector)) adoptTip(rec.target);
            } else {
              for (const node of rec.addedNodes) {
                if (node.nodeType !== 1) continue;
                if (node.matches?.(titleSelector)) adoptTip(node);
                node.querySelectorAll?.(titleSelector).forEach(adoptTip);
              }
            }
          }
        });
        tipWatcher.observe(header, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
        header.addEventListener('pointerover', e => {
          if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
          const target = e.target.closest?.(tipSelector);
          if (!target || target.disabled || !target.dataset.inkTip) {
            hideTip();
            return;
          }
          if (activeTip?.btn === target) return;
          hideTip();
          const entry = { btn: target, tip: null, timer: 0 };
          entry.timer = setTimeout(() => {
            if (activeTip !== entry || !target.isConnected || target.disabled || document.hidden) return;
            const tip = document.createElement('div');
            tip.className = 'ink-motion-tip';
            tip.textContent = target.dataset.inkTip;
            tip.setAttribute('aria-hidden', 'true');
            document.body.append(tip);
            const r = target.getBoundingClientRect();
            tip.style.left = Math.max(6, Math.min(innerWidth - tip.offsetWidth - 6, r.left + (r.width - tip.offsetWidth) / 2)) + 'px';
            tip.style.top = (r.bottom < innerHeight / 2 ? r.bottom + 8 : r.top - tip.offsetHeight - 8) + 'px';
            entry.tip = tip;
            if (canPlay()) play(tip, [{ opacity: 0, translate: '0 -4px' }, { opacity: 1, translate: '0px' }], 140);
          }, 450);
          activeTip = entry;
        });
        header.addEventListener('pointerout', e => {
          if (activeTip && (!e.relatedTarget || !activeTip.btn.contains(e.relatedTarget))) hideTip();
        });
        document.addEventListener('pointerdown', hideTip, { capture: true, passive: true });
        document.addEventListener('wheel', hideTip, { capture: true, passive: true });
        document.addEventListener('keydown', hideTip, { passive: true });
        window.addEventListener('blur', hideTip);
        document.addEventListener('visibilitychange', () => {
          if (document.hidden) hideTip();
        });
      }
    }

    // L'aperçu à 64 points est éphémère. Le modèle garde la géométrie exacte
    // et peut être validé dès le lever du stylet, même pendant le mouvement.
    const snaps = new WeakMap();
    function snap(points, shape) {
      if (!canPlay()) return;
      const { x1, y1, x2, y2, type, angle } = shape;
      const polygon = getClosedShapePolygonVertices(shape);
      const closed = polygon || type === 'ellipse';
      const source = resamplePolyline(points, 64);
      const outline = type === 'ellipse' ? sampleEllipseUniform((x1+x2)/2, (y1+y2)/2, Math.abs(x2-x1)/2, Math.abs(y2-y1)/2, angle, 96)
        : polygon || getShapeVertices(shape) || [{ x: x1, y: y1 }, { x: x2, y: y2 }];
      let target = samplePolylineUniform(outline, !!closed, 64);
      if (source.length !== 64 || target.length !== 64) return;
      if (closed) {
        // Choisir le point de départ et le sens qui déplacent le moins le trait.
        let best = Infinity, start = 0, step = 1;
        for (const dir of [-1, 1]) for (let k = 0; k < 63; k++) {
          let cost = 0;
          for (let i = 0; i < 63; i += 3) {
            const p = target[(k + dir*i + 63) % 63];
            cost += (source[i].x-p.x)**2 + (source[i].y-p.y)**2;
          }
          if (cost < best) { best = cost; start = k; step = dir; }
        }
        target = source.map((_, i) => target[(start + step*i + 63) % 63]);
      }
      snaps.set(shape, { source, target, time: performance.now() });
    }

    function preview(shape) {
      const morph = snaps.get(shape);
      if (!morph) return shape;
      const t = (performance.now() - morph.time) / 120;
      if (t >= 1 || !canPlay()) { snaps.delete(shape); return shape; }
      requestActiveRender();
      const vertices = morph.target.map((p, i) => ({
        x: p.x + (morph.source[i].x - p.x) * (1-t)**3,
        y: p.y + (morph.source[i].y - p.y) * (1-t)**3
      }));
      return { ...shape, type: 'polyline', vertices, filled: false };
    }
    return { init, layout, cover, page, created, imported, discard, theme, split, focus, check, stackToasts, snap, preview, openRail, railFrame, stopRail, setRailVisible, railMoving: () => railMotions.size > 0 };
  })();
