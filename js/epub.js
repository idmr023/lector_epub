/* Lectura de archivos EPUB en el navegador (usa JSZip).
   Uso: const libro = await Epub.open(arrayBuffer); const nodos = await libro.chapter(0); */
(function () {
  'use strict';

  const BLOCKED = 'script,style,link,iframe,object,embed,form,meta,base,audio,video,input,button,textarea,select';

  function resolvePath(base, rel) {
    const safeBase = base.split('/').map(encodeURIComponent).join('/');
    const url = new URL(rel, 'http://epub.local/' + safeBase);
    let hash = url.hash.slice(1);
    try { hash = decodeURIComponent(hash); } catch (e) { /* se deja tal cual */ }
    let path = url.pathname.slice(1);
    try { path = decodeURIComponent(path); } catch (e) { /* se deja tal cual */ }
    return { path, hash };
  }

  function byTag(node, name) {
    return Array.from(node.getElementsByTagNameNS('*', name));
  }

  function parseXml(text, type) {
    return new DOMParser().parseFromString(text, type || 'application/xml');
  }

  class Book {
    constructor(zip) {
      this.zip = zip;
      this.index = new Map();
      zip.forEach((path, entry) => { if (!entry.dir) this.index.set(path.toLowerCase(), entry); });
      this.urls = new Map();
      this.title = 'Libro';
      this.author = '';
      this.manifest = new Map();   // ruta -> { id, type, props }
      this.spine = [];             // rutas en orden de lectura
      this.toc = [];               // { label, path, hash, depth }
    }

    entry(path) {
      return this.zip.file(path) || this.index.get(path.toLowerCase()) || null;
    }

    async text(path) {
      const entry = this.entry(path);
      if (!entry) throw new Error('Falta el archivo ' + path);
      return entry.async('string');
    }

    async load() {
      const container = parseXml(await this.text('META-INF/container.xml'));
      const rootfile = byTag(container, 'rootfile')[0];
      if (!rootfile) throw new Error('El EPUB no indica dónde está su contenido.');
      const opfPath = rootfile.getAttribute('full-path');
      const opf = parseXml(await this.text(opfPath));

      const title = byTag(opf, 'title')[0];
      const creator = byTag(opf, 'creator')[0];
      if (title && title.textContent.trim()) this.title = title.textContent.trim();
      if (creator) this.author = creator.textContent.trim();

      const ids = new Map();
      let navPath = null;
      let ncxPath = null;
      for (const item of byTag(opf, 'item')) {
        const href = item.getAttribute('href');
        if (!href) continue;
        const path = resolvePath(opfPath, href).path;
        const type = item.getAttribute('media-type') || '';
        const props = item.getAttribute('properties') || '';
        ids.set(item.getAttribute('id'), path);
        this.manifest.set(path, { type, props });
        if (/\bnav\b/.test(props)) navPath = path;
        if (type === 'application/x-dtbncx+xml') ncxPath = path;
      }

      for (const ref of byTag(opf, 'itemref')) {
        const path = ids.get(ref.getAttribute('idref'));
        if (path && this.entry(path)) this.spine.push(path);
      }
      if (!this.spine.length) throw new Error('El EPUB no tiene capítulos para leer.');

      try {
        if (navPath) this.toc = await this.readNav(navPath);
        if (!this.toc.length && ncxPath) this.toc = await this.readNcx(ncxPath);
      } catch (e) {
        this.toc = [];
      }
      if (!this.toc.length) {
        this.toc = this.spine.map((path, i) => ({ label: 'Sección ' + (i + 1), path, hash: '', depth: 0 }));
      }
      return this;
    }

    async readNav(navPath) {
      const doc = parseXml(await this.text(navPath), 'application/xhtml+xml');
      const navs = byTag(doc, 'nav');
      const nav = navs.find((n) => /\btoc\b/.test(n.getAttribute('epub:type') || n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || '')) || navs[0];
      if (!nav) return [];
      const out = [];
      const walk = (list, depth) => {
        for (const li of Array.from(list.children).filter((c) => c.localName === 'li')) {
          const link = Array.from(li.children).find((c) => c.localName === 'a');
          if (link && link.getAttribute('href')) {
            const target = resolvePath(navPath, link.getAttribute('href'));
            out.push({ label: link.textContent.replace(/\s+/g, ' ').trim(), path: target.path, hash: target.hash, depth });
          }
          const sub = Array.from(li.children).find((c) => c.localName === 'ol');
          if (sub) walk(sub, depth + 1);
        }
      };
      const top = Array.from(nav.children).find((c) => c.localName === 'ol');
      if (top) walk(top, 0);
      return out.filter((t) => t.label);
    }

    async readNcx(ncxPath) {
      const doc = parseXml(await this.text(ncxPath));
      const map = byTag(doc, 'navMap')[0];
      if (!map) return [];
      const out = [];
      const walk = (parent, depth) => {
        for (const point of Array.from(parent.children).filter((c) => c.localName === 'navPoint')) {
          const label = byTag(point, 'text')[0];
          const content = Array.from(point.children).find((c) => c.localName === 'content');
          if (label && content && content.getAttribute('src')) {
            const target = resolvePath(ncxPath, content.getAttribute('src'));
            out.push({ label: label.textContent.replace(/\s+/g, ' ').trim(), path: target.path, hash: target.hash, depth });
          }
          walk(point, depth + 1);
        }
      };
      walk(map, 0);
      return out.filter((t) => t.label);
    }

    async blobUrl(path) {
      if (this.urls.has(path)) return this.urls.get(path);
      const entry = this.entry(path);
      if (!entry) return null;
      const info = this.manifest.get(path);
      const data = await entry.async('uint8array');
      const url = URL.createObjectURL(new Blob([data], { type: (info && info.type) || guessType(path) }));
      this.urls.set(path, url);
      return url;
    }

    /* Devuelve el capítulo como fragmento listo para insertar, sin scripts ni estilos del libro. */
    async chapter(i) {
      const path = this.spine[i];
      const raw = await this.text(path);
      let doc = parseXml(raw, 'application/xhtml+xml');
      if (doc.getElementsByTagName('parsererror').length || !doc.body) {
        doc = parseXml(raw, 'text/html');
      }
      const body = doc.body || doc.documentElement;

      body.querySelectorAll(BLOCKED).forEach((n) => n.remove());

      const jobs = [];
      for (const el of Array.from(body.querySelectorAll('*'))) {
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on') || name === 'style' || name === 'srcset' || name === 'class') {
            el.removeAttribute(attr.name);
          }
        }
        const tag = el.localName;
        if (tag === 'img') {
          const src = el.getAttribute('src');
          el.removeAttribute('src');
          el.removeAttribute('width');
          el.removeAttribute('height');
          if (src && !/^[a-z]+:/i.test(src)) {
            jobs.push(this.blobUrl(resolvePath(path, src).path).then((u) => { if (u) el.setAttribute('src', u); }));
          }
        } else if (tag === 'image') {
          const href = el.getAttribute('href') || el.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
          el.removeAttribute('href');
          el.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
          if (href && !/^[a-z]+:/i.test(href)) {
            jobs.push(this.blobUrl(resolvePath(path, href).path).then((u) => { if (u) el.setAttribute('href', u); }));
          }
        } else if (tag === 'a') {
          const href = el.getAttribute('href');
          if (!href) continue;
          el.removeAttribute('href');
          if (/^(https?:|mailto:)/i.test(href)) {
            el.setAttribute('href', href);
            el.setAttribute('target', '_blank');
            el.setAttribute('rel', 'noopener noreferrer');
          } else if (!/^[a-z]+:/i.test(href)) {
            const target = resolvePath(path, href);
            el.setAttribute('href', '#');
            el.setAttribute('data-epub-path', target.path);
            el.setAttribute('data-epub-hash', target.hash);
          }
        }
      }
      await Promise.all(jobs);

      const frag = document.createDocumentFragment();
      for (const node of Array.from(body.childNodes)) frag.appendChild(document.importNode(node, true));
      return frag;
    }

    destroy() {
      this.urls.forEach((u) => URL.revokeObjectURL(u));
      this.urls.clear();
    }
  }

  function guessType(path) {
    const ext = path.split('.').pop().toLowerCase();
    return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' })[ext] || 'application/octet-stream';
  }

  window.Epub = {
    async open(buffer) {
      let zip;
      try {
        zip = await JSZip.loadAsync(buffer);
      } catch (e) {
        throw new Error('Ese archivo no es un EPUB válido.');
      }
      return new Book(zip).load();
    },
  };
})();
