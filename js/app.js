/* Regalo + lector. Sin cuentas ni servidor: todo ocurre en el navegador. */
(function () {
  'use strict';

  const DEFAULT_BOOK = 'libro/libro.epub';
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ================= Nieve ================= */
  const snow = (function () {
    const canvas = $('snow');
    const ctx = canvas.getContext('2d');
    let flakes = [];
    let raf = 0;
    let w = 0;
    let h = 0;

    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.round(Math.min(140, (w * h) / 6500));
      flakes = Array.from({ length: count }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 0.8 + Math.random() * 2.6,
        v: 0.25 + Math.random() * 0.9,
        sway: Math.random() * Math.PI * 2,
        gold: Math.random() < 0.12,
      }));
      draw();
    }

    function draw() {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        ctx.beginPath();
        ctx.fillStyle = f.gold ? 'rgba(236,201,120,.8)' : 'rgba(255,255,255,' + (0.35 + f.r / 6) + ')';
        ctx.arc(f.x + Math.sin(f.sway) * 6, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function tick() {
      for (const f of flakes) {
        f.y += f.v;
        f.sway += 0.012;
        if (f.y > h + 4) { f.y = -4; f.x = Math.random() * w; }
      }
      draw();
      raf = requestAnimationFrame(tick);
    }

    return {
      start() {
        resize();
        window.addEventListener('resize', resize);
        if (!reduceMotion) raf = requestAnimationFrame(tick);
      },
      stop() {
        cancelAnimationFrame(raf);
        window.removeEventListener('resize', resize);
      },
    };
  })();

  /* ================= Guardado local ================= */
  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem('lector:' + key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem('lector:' + key, JSON.stringify(value)); } catch (e) { /* sin espacio o modo privado */ }
    },
  };

  const files = {
    db() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open('lector-epub', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('libros');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    },
    async save(buffer, name) {
      try {
        const db = await this.db();
        db.transaction('libros', 'readwrite').objectStore('libros').put({ buffer, name }, 'ultimo');
      } catch (e) { /* si no se puede guardar, igual se lee */ }
    },
    async load() {
      try {
        const db = await this.db();
        return await new Promise((resolve) => {
          const req = db.transaction('libros').objectStore('libros').get('ultimo');
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        });
      } catch (e) { return null; }
    },
  };

  /* ================= Ajustes ================= */
  const settings = Object.assign({ theme: 'lila', font: 'serif', size: 100 }, store.get('ajustes', {}));

  function applySettings() {
    root.dataset.theme = settings.theme;
    root.dataset.font = settings.font;
    root.style.setProperty('--read-size', (1.125 * settings.size / 100).toFixed(3) + 'rem');
    $('fontValue').textContent = settings.size + ' %';
    document.querySelectorAll('[data-theme-pick]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themePick === settings.theme)));
    document.querySelectorAll('[data-font-pick]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fontPick === settings.font)));
    store.set('ajustes', settings);
  }

  /* ================= Lector ================= */
  const flow = $('flow');
  const clip = $('clip');
  const state = { book: null, id: '', ch: 0, page: 0, pages: 1, step: 1, busy: false };

  function show(view) {
    $('uploadView').hidden = view !== 'upload';
    $('readerView').hidden = view !== 'reader';
    $('loading').hidden = view !== 'loading';
  }

  function layout() {
    const pad = clip.clientWidth < 560 ? 22 : 44;
    const width = Math.max(120, clip.clientWidth - pad * 2);
    flow.style.width = width + 'px';
    flow.style.marginLeft = pad + 'px';
    flow.style.setProperty('--pw', width + 'px');
    flow.style.setProperty('--gap', pad * 2 + 'px');
    flow.style.transform = 'none';
    state.step = width + pad * 2;
    state.pages = Math.max(1, Math.round((flow.scrollWidth + pad * 2) / state.step));
  }

  function place(animate) {
    state.page = Math.min(Math.max(0, state.page), state.pages - 1);
    flow.classList.toggle('no-anim', !animate);
    flow.style.transform = 'translateX(' + -state.page * state.step + 'px)';
    updateInfo();
    savePosition();
  }

  function currentTocIndex() {
    const toc = state.book.toc;
    let best = -1;
    for (let i = 0; i < toc.length; i++) {
      const at = state.book.spine.indexOf(toc[i].path);
      if (at !== -1 && at <= state.ch) best = i;
    }
    return best;
  }

  function updateInfo() {
    const total = state.book.spine.length;
    const done = (state.ch + (state.pages > 1 ? state.page / (state.pages - 1) : 1)) / total;
    const atEnd = state.ch === total - 1 && state.page === state.pages - 1;
    const pct = atEnd ? 100 : Math.min(99, Math.round(((state.ch + state.page / state.pages) / total) * 100));
    $('progressFill').style.width = (atEnd ? 100 : Math.min(100, done * 100)) + '%';
    $('progress').setAttribute('aria-valuenow', String(pct));
    $('percentInfo').textContent = pct + ' %';
    $('pageInfo').textContent = 'Página ' + (state.page + 1) + ' de ' + state.pages + ' · sección ' + (state.ch + 1) + ' de ' + total;
    const t = currentTocIndex();
    $('chapterTitle').textContent = t >= 0 ? state.book.toc[t].label : '';
    document.querySelectorAll('#tocList button').forEach((b, i) => b.setAttribute('aria-current', String(i === t)));
    $('prevButton').disabled = state.ch === 0 && state.page === 0;
    $('nextButton').disabled = atEnd;
  }

  function savePosition() {
    if (!state.id) return;
    store.set('pos:' + state.id, { ch: state.ch, frac: state.pages > 1 ? state.page / (state.pages - 1) : 0 });
  }

  function waitForImages() {
    const imgs = Array.from(flow.querySelectorAll('img'));
    const all = Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r; }))));
    return Promise.race([all, new Promise((r) => setTimeout(r, 2500))]);
  }

  /* where: { frac } | { hash } | 'start' | 'end' */
  async function goTo(ch, where) {
    if (state.busy || !state.book) return;
    ch = Math.min(Math.max(0, ch), state.book.spine.length - 1);
    state.busy = true;
    try {
      if (ch !== state.ch || !flow.hasChildNodes()) {
        const frag = await state.book.chapter(ch);
        flow.classList.add('no-anim');
        flow.replaceChildren(frag);
        state.ch = ch;
        await waitForImages();
      }
      layout();
      if (where === 'end') state.page = state.pages - 1;
      else if (where && where.hash) state.page = pageOfAnchor(where.hash);
      else if (where && typeof where.frac === 'number') state.page = Math.round(where.frac * (state.pages - 1));
      else state.page = 0;
      place(false);
    } finally {
      state.busy = false;
    }
  }

  function pageOfAnchor(hash) {
    const el = flow.querySelector('[id="' + CSS.escape(hash) + '"], [name="' + CSS.escape(hash) + '"]');
    if (!el) return 0;
    const x = el.getBoundingClientRect().left - flow.getBoundingClientRect().left;
    return Math.max(0, Math.floor((x + 1) / state.step));
  }

  function next() {
    if (state.page < state.pages - 1) { state.page++; place(true); }
    else if (state.ch < state.book.spine.length - 1) goTo(state.ch + 1, 'start');
  }

  function prev() {
    if (state.page > 0) { state.page--; place(true); }
    else if (state.ch > 0) goTo(state.ch - 1, 'end');
  }

  function relayout() {
    if (!state.book || $('readerView').hidden) return;
    const frac = state.pages > 1 ? state.page / (state.pages - 1) : 0;
    layout();
    state.page = Math.round(frac * (state.pages - 1));
    place(false);
  }

  function buildToc() {
    const list = $('tocList');
    list.replaceChildren();
    for (const item of state.book.toc) {
      const li = document.createElement('li');
      li.className = 'd' + Math.min(item.depth, 2);
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = item.label;
      b.addEventListener('click', () => {
        closePanels();
        const at = state.book.spine.indexOf(item.path);
        if (at !== -1) goTo(at, item.hash ? { hash: item.hash } : 'start');
      });
      li.appendChild(b);
      list.appendChild(li);
    }
  }

  async function openBook(buffer, id) {
    show('loading');
    const book = await Epub.open(buffer);
    if (state.book) state.book.destroy();
    state.book = book;
    state.id = id;
    state.ch = -1;
    flow.replaceChildren();
    $('bookTitle').textContent = book.title;
    $('bookAuthor').textContent = book.author;
    document.title = book.title;
    buildToc();
    show('reader');
    const pos = store.get('pos:' + id, { ch: 0, frac: 0 });
    await goTo(pos.ch || 0, { frac: pos.frac || 0 });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(relayout);
  }

  /* ================= Subir archivo ================= */
  function uploadError(message) {
    $('uploadError').textContent = message;
    $('uploadError').hidden = !message;
  }

  async function handleFile(file) {
    if (!file) return;
    uploadError('');
    if (!/\.epub$/i.test(file.name) && file.type !== 'application/epub+zip') {
      uploadError('Ese archivo no es un EPUB. Elige uno que termine en .epub.');
      return;
    }
    try {
      const buffer = await file.arrayBuffer();
      await openBook(buffer.slice(0), 'archivo:' + file.name + ':' + file.size);
      files.save(buffer, file.name);
      store.set('origen', 'archivo');
    } catch (e) {
      show('upload');
      uploadError((e && e.message) || 'No se pudo abrir el libro. Prueba con otro archivo EPUB.');
    }
  }

  async function loadInitialBook() {
    show('loading');
    const preferUpload = store.get('origen', 'regalo') === 'archivo';
    const tryGift = async () => {
      const res = await fetch(DEFAULT_BOOK);
      if (!res.ok) throw new Error('sin libro');
      await openBook(await res.arrayBuffer(), 'regalo');
      return true;
    };
    const tryUpload = async () => {
      const saved = await files.load();
      if (!saved) throw new Error('sin archivo');
      await openBook(saved.buffer, 'archivo:' + saved.name + ':' + saved.buffer.byteLength);
      return true;
    };
    const order = preferUpload ? [tryUpload, tryGift] : [tryGift, tryUpload];
    for (const attempt of order) {
      try { if (await attempt()) return; } catch (e) { /* se intenta lo siguiente */ }
    }
    show('upload');
  }

  /* ================= Paneles ================= */
  function closePanels() {
    $('tocDrawer').hidden = true;
    $('settingsSheet').hidden = true;
    $('scrim').hidden = true;
    $('tocButton').setAttribute('aria-expanded', 'false');
    $('settingsButton').setAttribute('aria-expanded', 'false');
  }

  function openPanel(panel, button) {
    const wasOpen = !panel.hidden;
    closePanels();
    if (wasOpen) return;
    panel.hidden = false;
    $('scrim').hidden = false;
    button.setAttribute('aria-expanded', 'true');
    if (panel === $('tocDrawer')) {
      const current = panel.querySelector('[aria-current="true"]');
      if (current) current.scrollIntoView({ block: 'center' });
    }
  }

  /* ================= Eventos ================= */
  function bind() {
    $('tocButton').addEventListener('click', () => openPanel($('tocDrawer'), $('tocButton')));
    $('settingsButton').addEventListener('click', () => openPanel($('settingsSheet'), $('settingsButton')));
    $('tocClose').addEventListener('click', closePanels);
    $('scrim').addEventListener('click', closePanels);
    $('prevButton').addEventListener('click', prev);
    $('nextButton').addEventListener('click', next);

    $('fontSmaller').addEventListener('click', () => { settings.size = Math.max(70, settings.size - 10); applySettings(); relayout(); });
    $('fontBigger').addEventListener('click', () => { settings.size = Math.min(200, settings.size + 10); applySettings(); relayout(); });
    document.querySelectorAll('[data-theme-pick]').forEach((b) => b.addEventListener('click', () => { settings.theme = b.dataset.themePick; applySettings(); }));
    document.querySelectorAll('[data-font-pick]').forEach((b) => b.addEventListener('click', () => { settings.font = b.dataset.fontPick; applySettings(); relayout(); }));

    $('otherBook').addEventListener('click', () => {
      closePanels();
      uploadError('');
      $('backToBook').hidden = !state.book;
      show('upload');
    });
    $('backToBook').addEventListener('click', () => { show('reader'); relayout(); });

    $('fileInput').addEventListener('change', (e) => { handleFile(e.target.files[0]); e.target.value = ''; });
    const drop = $('dropZone');
    ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('is-over'); }));
    ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('is-over'); }));
    drop.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));

    /* Tocar los lados de la página o deslizar para pasarla */
    let touch = null;
    let swiped = false;
    clip.addEventListener('touchstart', (e) => { touch = { x: e.touches[0].clientX, y: e.touches[0].clientY }; swiped = false; }, { passive: true });
    clip.addEventListener('touchend', (e) => {
      if (!touch) return;
      const dx = e.changedTouches[0].clientX - touch.x;
      const dy = e.changedTouches[0].clientY - touch.y;
      touch = null;
      if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        swiped = true;
        if (dx < 0) next(); else prev();
      }
    }, { passive: true });

    clip.addEventListener('click', (e) => {
      if (swiped) { swiped = false; return; }
      const link = e.target.closest && e.target.closest('a');
      if (link) {
        if (link.dataset.epubPath !== undefined) {
          e.preventDefault();
          const at = state.book.spine.indexOf(link.dataset.epubPath);
          if (at !== -1) goTo(at, link.dataset.epubHash ? { hash: link.dataset.epubHash } : 'start');
        }
        return;
      }
      if (String(window.getSelection()).length) return;
      const box = clip.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      if (x < 0.3) prev();
      else if (x > 0.7) next();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { closePanels(); return; }
      if ($('readerView').hidden || !$('giftScreen').hidden || !$('scrim').hidden) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey && e.target === document.body)) { e.preventDefault(); next(); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prev(); }
    });

    let timer = 0;
    window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(relayout, 120); });
  }

  /* ================= Regalo ================= */
  function initGift() {
    const screen = $('giftScreen');
    const stage = $('giftStage');
    snow.start();

    $('giftButton').addEventListener('click', () => {
      if (stage.classList.contains('is-open')) return;
      stage.classList.add('is-open');
      setTimeout(() => {
        stage.classList.add('is-gone');
        $('giftMessage').hidden = false;
        $('startReading').focus({ preventScroll: true });
      }, reduceMotion ? 0 : 1300);
    });

    $('startReading').addEventListener('click', () => {
      $('app').hidden = false;
      relayout();
      screen.classList.add('is-leaving');
      setTimeout(() => { screen.hidden = true; snow.stop(); }, reduceMotion ? 0 : 750);
    });
  }

  applySettings();
  bind();
  initGift();
  /* El libro se prepara mientras se abre el regalo. La app debe estar visible (aunque tapada) para medir las páginas. */
  $('app').hidden = false;
  loadInitialBook();
})();
