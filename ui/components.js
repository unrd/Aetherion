/* ==========================================================================
   EVERSPACE-Inspired Reusable Web Components (Vanilla JS, Zero Dependencies)
   Elements:
     <es-overlay>   — full-viewport menu / pause / modal backdrop + orbital rings
     <es-panel>     — bordered dark-glass tactical container
     <es-button>    — rectangular glass button with gold focus edge
     <es-tabs>      — Q / E navigable tab bar with <es-tab> items
     <es-select>    — arrow stepper + clickable pip bar with <es-option> items
     <es-toggle>    — rectangular ON/OFF tactical switch
     <es-slider>    — numeric slider with gold bar & readout
     <es-stat-card> — telemetry / attribute card with vertical pip meter
     <es-keycap>    — sharp key badge (ESC, Q, E, SPACE, etc.)
     <es-badge>     — compact status pill
     <es-footer>    — anchored bottom action bar
     <es-hud-strip> — compact glass HUD telemetry pill

   Global API:
     window.ESUI.setAudioHandler(fn)  // fn(type: 'hover'|'click'|'toggle'|'tab'|'back')
     window.ESUI.playSound(type)
   ========================================================================== */

(function () {
  'use strict';

  let audioHandler = null;
  let lastHoverTime = 0;

  const ESUI = {
    version: '1.0.0',
    setAudioHandler(fn) {
      audioHandler = typeof fn === 'function' ? fn : null;
    },
    playSound(type) {
      if (!audioHandler) return;
      if (type === 'hover') {
        const now = performance.now();
        if (now - lastHoverTime < 45) return;
        lastHoverTime = now;
      }
      try {
        audioHandler(type);
      } catch (_) {
        /* ignore audio callback errors */
      }
    },
  };

  window.ESUI = ESUI;

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    const overlay = el.closest('es-overlay');
    if (overlay && !overlay.hasAttribute('open')) return false;
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  /* ------------------------------------------------------------------------
     <es-overlay mode="menu|modal|pause" watermark="..." orbital open>
     ------------------------------------------------------------------------ */
  const ORBITAL_SVG = `
    <svg viewBox="0 0 1000 1000" fill="none" aria-hidden="true">
      <circle cx="500" cy="500" r="240" stroke="rgba(180,224,242,0.45)" stroke-width="1"/>
      <circle cx="500" cy="500" r="340" stroke="rgba(180,224,242,0.32)" stroke-width="1" stroke-dasharray="3 7"/>
      <circle cx="500" cy="500" r="445" stroke="rgba(243,201,91,0.28)" stroke-width="1"/>
      <circle cx="500" cy="500" r="480" stroke="rgba(180,224,242,0.2)" stroke-width="1" stroke-dasharray="1 10"/>
      <line x1="20" y1="500" x2="180" y2="500" stroke="rgba(180,224,242,0.24)" stroke-width="1"/>
      <line x1="820" y1="500" x2="980" y2="500" stroke="rgba(180,224,242,0.24)" stroke-width="1"/>
      <line x1="500" y1="20" x2="500" y2="120" stroke="rgba(243,201,91,0.3)" stroke-width="1"/>
      <line x1="500" y1="880" x2="500" y2="980" stroke="rgba(180,224,242,0.24)" stroke-width="1"/>
      <polygon points="500,51 505,56 500,61 495,56" fill="rgba(243,201,91,0.55)"/>
      <polygon points="945,500 940,505 935,500 940,495" fill="rgba(180,224,242,0.45)"/>
    </svg>
  `;

  class EsOverlay extends HTMLElement {
    static get observedAttributes() {
      return ['open', 'watermark', 'orbital'];
    }

    connectedCallback() {
      if (this._built) {
        this._sync();
        return;
      }
      this._built = true;

      const existing = Array.from(this.childNodes);
      this._orbit = makeEl('div', 'es-overlay-orbit');
      this._watermark = makeEl('div', 'es-overlay-watermark');
      this._watermark.setAttribute('aria-hidden', 'true');
      this._body = makeEl('div', 'es-overlay-body');

      let footerNode = null;
      for (const node of existing) {
        if (node.nodeType === 1 && node.tagName.toLowerCase() === 'es-footer') {
          footerNode = node;
        } else {
          this._body.appendChild(node);
        }
      }

      this.append(this._orbit, this._watermark, this._body);
      if (footerNode) this.appendChild(footerNode);
      this._sync();
    }

    attributeChangedCallback() {
      if (this._built) this._sync();
    }

    get open() {
      return this.hasAttribute('open');
    }

    set open(v) {
      if (v) this.setAttribute('open', '');
      else this.removeAttribute('open');
    }

    _sync() {
      const wm = this.getAttribute('watermark') || '';
      this._watermark.textContent = wm;
      this._watermark.hidden = !wm;

      const wantsOrbit = this.hasAttribute('orbital');
      if (wantsOrbit && !this._orbit.innerHTML) {
        this._orbit.innerHTML = ORBITAL_SVG;
      } else if (!wantsOrbit && this._orbit.innerHTML) {
        this._orbit.innerHTML = '';
      }

      this.setAttribute('aria-hidden', String(!this.open));
    }
  }

  /* ------------------------------------------------------------------------
     <es-panel title="..." subtitle="..." accent="gold|none" diamond>
     ------------------------------------------------------------------------ */
  class EsPanel extends HTMLElement {
    static get observedAttributes() {
      return ['title', 'subtitle'];
    }

    connectedCallback() {
      if (this._built) {
        this._syncHeader();
        return;
      }
      this._built = true;

      const existing = Array.from(this.childNodes);
      this._head = makeEl('header', 'es-panel-head');
      this._titleEl = makeEl('h3', 'es-panel-title');
      this._subEl = makeEl('span', 'es-panel-subtitle');
      this._head.append(this._titleEl, this._subEl);

      this._body = makeEl('div', 'es-panel-body');
      for (const node of existing) this._body.appendChild(node);

      this.append(this._head, this._body);
      this._syncHeader();
    }

    attributeChangedCallback() {
      if (this._built) this._syncHeader();
    }

    _syncHeader() {
      const title = this.getAttribute('title') || '';
      const sub = this.getAttribute('subtitle') || '';
      this._titleEl.textContent = title;
      this._subEl.textContent = sub;
      this._subEl.hidden = !sub;
      this._head.hidden = !title && !sub;
    }
  }

  /* ------------------------------------------------------------------------
     <es-button variant="menu|primary|ghost|danger" badge="..." active block disabled>
     ------------------------------------------------------------------------ */
  class EsButton extends HTMLElement {
    static get observedAttributes() {
      return ['badge', 'disabled', 'active'];
    }

    connectedCallback() {
      if (this._built) {
        this._sync();
        return;
      }
      this._built = true;

      const existing = Array.from(this.childNodes);
      this._btn = makeEl('button', 'es-btn');
      this._btn.type = 'button';

      this._label = makeEl('span', 'es-btn-label');
      for (const node of existing) this._label.appendChild(node);

      this._badge = makeEl('span', 'es-btn-badge');
      this._btn.append(this._label, this._badge);
      this.appendChild(this._btn);

      this._btn.addEventListener('pointerenter', () => {
        if (!this.hasAttribute('disabled')) ESUI.playSound('hover');
      });
      this._btn.addEventListener('click', (e) => {
        if (this.hasAttribute('disabled')) {
          e.preventDefault();
          e.stopImmediatePropagation();
          return;
        }
        ESUI.playSound(this.getAttribute('sound') || 'click');
      });

      this._sync();
    }

    attributeChangedCallback() {
      if (this._built) this._sync();
    }

    focus() {
      if (this._btn) this._btn.focus();
    }

    _sync() {
      const badge = this.getAttribute('badge') || '';
      this._badge.textContent = badge;
      this._badge.hidden = !badge;
      this._btn.disabled = this.hasAttribute('disabled');
    }
  }

  /* ------------------------------------------------------------------------
     <es-tabs value="graphics" keys> with <es-tab name="..." label="...">
     ------------------------------------------------------------------------ */
  class EsTabs extends HTMLElement {
    static get observedAttributes() {
      return ['value'];
    }

    connectedCallback() {
      if (this._built) {
        this._syncSelection(false);
        return;
      }
      if (!this.querySelector('es-tab')) {
        queueMicrotask(() => {
          if (this.isConnected && !this._built) this._init();
        });
        return;
      }
      this._init();
    }

    disconnectedCallback() {
      if (this._onKey) {
        window.removeEventListener('keydown', this._onKey);
        this._onKey = null;
      }
    }

    _init() {
      this._built = true;
      const tabEls = Array.from(this.querySelectorAll('es-tab'));
      this._tabs = tabEls.map((el) => ({
        name: el.getAttribute('name') || '',
        label: el.getAttribute('label') || el.textContent.trim(),
      }));
      this.innerHTML = '';

      const useKeys = this.hasAttribute('keys');
      if (useKeys) {
        const prevKey = makeEl('es-keycap', 'es-tab-key', 'Q');
        prevKey.title = 'Предыдущая вкладка (Q)';
        prevKey.addEventListener('click', () => this.step(-1));
        this.appendChild(prevKey);
      }

      this._list = makeEl('div', 'es-tabs-list');
      this._list.setAttribute('role', 'tablist');
      this._buttons = new Map();

      for (const tab of this._tabs) {
        const btn = makeEl('button', 'es-tab-btn', tab.label);
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        btn.dataset.tab = tab.name;
        btn.addEventListener('pointerenter', () => ESUI.playSound('hover'));
        btn.addEventListener('click', () => this.select(tab.name, true));
        this._list.appendChild(btn);
        this._buttons.set(tab.name, btn);
      }
      this.appendChild(this._list);

      if (useKeys) {
        const nextKey = makeEl('es-keycap', 'es-tab-key', 'E');
        nextKey.title = 'Следующая вкладка (E)';
        nextKey.addEventListener('click', () => this.step(1));
        this.appendChild(nextKey);

        this._onKey = (e) => {
          if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
          if (!isElementVisible(this)) return;
          const tag = document.activeElement?.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA') return;
          if (e.code === 'KeyQ') {
            e.preventDefault();
            this.step(-1);
          } else if (e.code === 'KeyE') {
            e.preventDefault();
            this.step(1);
          }
        };
        window.addEventListener('keydown', this._onKey);
      }

      if (!this.getAttribute('value') && this._tabs.length) {
        this.setAttribute('value', this._tabs[0].name);
      } else {
        this._syncSelection(false);
      }
    }

    attributeChangedCallback(name) {
      if (name === 'value' && this._built) this._syncSelection(false);
    }

    get value() {
      return this.getAttribute('value') || (this._tabs?.[0]?.name ?? '');
    }

    set value(v) {
      this.setAttribute('value', v);
    }

    select(name, userInitiated = false) {
      if (!this._tabs || !this._tabs.some((t) => t.name === name)) return;
      const changed = this.getAttribute('value') !== name;
      this.setAttribute('value', name);
      if (changed && userInitiated) {
        ESUI.playSound('tab');
        this.dispatchEvent(new CustomEvent('es-change', { bubbles: true, detail: { value: name } }));
      }
    }

    step(delta) {
      if (!this._tabs || !this._tabs.length) return;
      const idx = Math.max(0, this._tabs.findIndex((t) => t.name === this.value));
      const next = (idx + delta + this._tabs.length) % this._tabs.length;
      this.select(this._tabs[next].name, true);
    }

    _syncSelection() {
      const current = this.value;
      for (const [name, btn] of this._buttons) {
        btn.setAttribute('aria-selected', String(name === current));
      }
      const scope = this.closest('[data-tabs-scope]') || this.closest('es-overlay') || this.parentElement;
      if (scope) {
        for (const panel of scope.querySelectorAll('[data-tab-panel]')) {
          panel.hidden = panel.getAttribute('data-tab-panel') !== current;
        }
      }
    }
  }

  /* ------------------------------------------------------------------------
     <es-select value="auto" label="..." hint="..."> with <es-option>
     ------------------------------------------------------------------------ */
  class EsSelect extends HTMLElement {
    static get observedAttributes() {
      return ['value', 'label', 'hint'];
    }

    connectedCallback() {
      if (this._built) {
        this._sync();
        return;
      }
      if (!this._options && !this.querySelector('es-option')) {
        queueMicrotask(() => {
          if (this.isConnected && !this._built) this._init();
        });
        return;
      }
      this._init();
    }

    _init() {
      this._built = true;
      if (!this._options) {
        this._options = Array.from(this.querySelectorAll('es-option')).map((opt) => ({
          value: opt.getAttribute('value') ?? '',
          label: opt.getAttribute('label') || opt.textContent.trim(),
          sub: opt.getAttribute('sub') || '',
        }));
      }
      this.innerHTML = '';

      const row = makeEl('div', 'es-row');
      const meta = makeEl('div', 'es-row-meta');
      this._labelEl = makeEl('div', 'es-row-label');
      this._hintEl = makeEl('div', 'es-row-hint');
      meta.append(this._labelEl, this._hintEl);

      const ctrl = makeEl('div', 'es-select-control');
      const bar = makeEl('div', 'es-select-bar');

      const prevBtn = makeEl('button', 'es-select-arrow', '◄');
      prevBtn.type = 'button';
      prevBtn.setAttribute('aria-label', 'Предыдущее значение');
      prevBtn.addEventListener('click', () => this.step(-1));

      this._valWrap = makeEl('div', 'es-select-value');
      this._valText = makeEl('span');
      this._valSub = makeEl('span', 'es-select-sub');
      this._valWrap.append(this._valText, this._valSub);

      const nextBtn = makeEl('button', 'es-select-arrow', '►');
      nextBtn.type = 'button';
      nextBtn.setAttribute('aria-label', 'Следующее значение');
      nextBtn.addEventListener('click', () => this.step(1));

      bar.append(prevBtn, this._valWrap, nextBtn);

      this._pipsEl = makeEl('div', 'es-select-pips');
      this._pipButtons = [];
      for (const opt of this._options) {
        const pip = makeEl('button', 'es-select-pip');
        pip.type = 'button';
        pip.title = opt.sub ? `${opt.label} (${opt.sub})` : opt.label;
        pip.setAttribute('aria-label', opt.label);
        pip.addEventListener('click', () => this._pick(opt.value, true));
        this._pipsEl.appendChild(pip);
        this._pipButtons.push({ value: opt.value, el: pip });
      }

      ctrl.append(bar, this._pipsEl);
      row.append(meta, ctrl);
      this.appendChild(row);
      this._sync();
    }

    attributeChangedCallback() {
      if (this._built) this._sync();
    }

    get value() {
      return this.getAttribute('value') ?? (this._options?.[0]?.value ?? '');
    }

    set value(v) {
      this.setAttribute('value', String(v));
    }

    setOptions(list) {
      this._options = list;
      if (this._built) {
        this._built = false;
        this._init();
      }
    }

    step(delta) {
      if (!this._options || !this._options.length) return;
      const idx = Math.max(0, this._options.findIndex((o) => o.value === this.value));
      const next = (idx + delta + this._options.length) % this._options.length;
      this._pick(this._options[next].value, true);
    }

    _pick(val, userInitiated) {
      const changed = this.value !== val;
      this.setAttribute('value', val);
      if (changed && userInitiated) {
        ESUI.playSound('toggle');
        const option = this._options.find((o) => o.value === val) || null;
        this.dispatchEvent(new CustomEvent('es-change', { bubbles: true, detail: { value: val, option } }));
      }
    }

    _sync() {
      const label = this.getAttribute('label') || '';
      const hint = this.getAttribute('hint') || '';
      this._labelEl.textContent = label;
      this._hintEl.textContent = hint;
      this._hintEl.hidden = !hint;

      const active = this._options.find((o) => o.value === this.value) || this._options[0];
      if (active) {
        this._valText.textContent = active.label;
        this._valSub.textContent = active.sub || '';
        this._valSub.hidden = !active.sub;
      }
      for (const pip of this._pipButtons) {
        pip.el.dataset.active = String(active && pip.value === active.value);
      }
    }
  }

  /* ------------------------------------------------------------------------
     <es-toggle checked label="..." hint="..." on-label="ВКЛ" off-label="ВЫКЛ">
     ------------------------------------------------------------------------ */
  class EsToggle extends HTMLElement {
    static get observedAttributes() {
      return ['checked', 'label', 'hint', 'on-label', 'off-label'];
    }

    connectedCallback() {
      if (this._built) {
        this._sync();
        return;
      }
      this._built = true;

      const row = makeEl('div', 'es-row');
      const meta = makeEl('div', 'es-row-meta');
      this._labelEl = makeEl('div', 'es-row-label');
      this._hintEl = makeEl('div', 'es-row-hint');
      meta.append(this._labelEl, this._hintEl);

      this._btn = makeEl('button', 'es-toggle-btn');
      this._btn.type = 'button';
      this._btn.setAttribute('role', 'switch');
      this._offSeg = makeEl('span', 'es-toggle-seg');
      this._onSeg = makeEl('span', 'es-toggle-seg');
      this._btn.append(this._offSeg, this._onSeg);

      this._btn.addEventListener('click', () => {
        this.checked = !this.checked;
        ESUI.playSound('toggle');
        this.dispatchEvent(new CustomEvent('es-change', { bubbles: true, detail: { checked: this.checked } }));
      });

      row.append(meta, this._btn);
      this.appendChild(row);
      this._sync();
    }

    attributeChangedCallback() {
      if (this._built) this._sync();
    }

    get checked() {
      return this.hasAttribute('checked');
    }

    set checked(v) {
      if (v) this.setAttribute('checked', '');
      else this.removeAttribute('checked');
    }

    _sync() {
      const on = this.checked;
      this._labelEl.textContent = this.getAttribute('label') || '';
      const hint = this.getAttribute('hint') || '';
      this._hintEl.textContent = hint;
      this._hintEl.hidden = !hint;

      this._offSeg.textContent = this.getAttribute('off-label') || 'ВЫКЛ';
      this._onSeg.textContent = this.getAttribute('on-label') || 'ВКЛ';
      this._btn.setAttribute('aria-checked', String(on));
      this._onSeg.dataset.on = String(on);
      this._offSeg.dataset.off = String(!on);
    }
  }

  /* ------------------------------------------------------------------------
     <es-slider min="0" max="100" step="5" value="90" unit="%" label="..." hint="...">
     ------------------------------------------------------------------------ */
  class EsSlider extends HTMLElement {
    static get observedAttributes() {
      return ['min', 'max', 'step', 'value', 'unit', 'label', 'hint'];
    }

    connectedCallback() {
      if (this._built) {
        this._sync();
        return;
      }
      this._built = true;

      const row = makeEl('div', 'es-row');
      const meta = makeEl('div', 'es-row-meta');
      this._labelEl = makeEl('div', 'es-row-label');
      this._hintEl = makeEl('div', 'es-row-hint');
      meta.append(this._labelEl, this._hintEl);

      const wrap = makeEl('div', 'es-slider-wrap');
      const track = makeEl('div', 'es-slider-track');
      const rail = makeEl('div', 'es-slider-rail');
      this._fill = makeEl('div', 'es-slider-fill');
      rail.appendChild(this._fill);

      this._thumb = makeEl('div', 'es-slider-thumb');
      this._input = makeEl('input', 'es-slider-input');
      this._input.type = 'range';

      this._input.addEventListener('input', () => {
        this.setAttribute('value', this._input.value);
        this.dispatchEvent(new CustomEvent('es-input', { bubbles: true, detail: { value: Number(this._input.value) } }));
      });
      this._input.addEventListener('change', () => {
        ESUI.playSound('toggle');
        this.dispatchEvent(new CustomEvent('es-change', { bubbles: true, detail: { value: Number(this._input.value) } }));
      });

      track.append(rail, this._thumb, this._input);
      this._valEl = makeEl('div', 'es-slider-val');
      wrap.append(track, this._valEl);

      row.append(meta, wrap);
      this.appendChild(row);
      this._sync();
    }

    attributeChangedCallback() {
      if (this._built) this._sync();
    }

    get value() {
      return Number(this.getAttribute('value') ?? 0);
    }

    set value(v) {
      this.setAttribute('value', String(v));
    }

    _sync() {
      const min = Number(this.getAttribute('min') ?? 0);
      const max = Number(this.getAttribute('max') ?? 100);
      const step = Number(this.getAttribute('step') ?? 1);
      const val = Number(this.getAttribute('value') ?? min);
      const unit = this.getAttribute('unit') || '';

      this._labelEl.textContent = this.getAttribute('label') || '';
      const hint = this.getAttribute('hint') || '';
      this._hintEl.textContent = hint;
      this._hintEl.hidden = !hint;

      this._input.min = String(min);
      this._input.max = String(max);
      this._input.step = String(step);
      this._input.value = String(val);
      this._input.setAttribute('aria-label', this._labelEl.textContent);

      const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
      this._fill.style.width = `${pct}%`;
      this._thumb.style.left = `${pct}%`;
      this._valEl.textContent = `${val}${unit}`;
    }
  }

  /* ------------------------------------------------------------------------
     <es-stat-card label="РАЗРЕШЕНИЕ" value="615×346" accent="gold|cyan|blue|green" segments="6" filled="6">
     ------------------------------------------------------------------------ */
  class EsStatCard extends HTMLElement {
    static get observedAttributes() {
      return ['label', 'value', 'segments', 'filled'];
    }

    connectedCallback() {
      if (this._built) {
        this._sync();
        return;
      }
      this._built = true;

      const main = makeEl('div', 'es-stat-main');
      this._valEl = makeEl('div', 'es-stat-val');
      this._labelEl = makeEl('div', 'es-stat-label');
      main.append(this._valEl, this._labelEl);

      this._bars = makeEl('div', 'es-stat-bars');
      this.append(main, this._bars);
      this._sync();
    }

    attributeChangedCallback() {
      if (this._built) this._sync();
    }

    _sync() {
      this._valEl.textContent = this.getAttribute('value') || '—';
      this._labelEl.textContent = this.getAttribute('label') || '';

      const total = Number(this.getAttribute('segments') ?? 0);
      const filled = Number(this.getAttribute('filled') ?? 0);
      this._bars.hidden = total <= 0;
      if (total > 0) {
        if (this._bars.children.length !== total) {
          this._bars.innerHTML = '';
          for (let i = 0; i < total; i++) {
            this._bars.appendChild(makeEl('span', 'es-stat-pip'));
          }
        }
        for (let i = 0; i < total; i++) {
          this._bars.children[i].dataset.on = String(i < filled);
        }
      }
    }
  }

  /* Register custom elements safely (idempotent) */
  const defs = [
    ['es-overlay', EsOverlay],
    ['es-panel', EsPanel],
    ['es-button', EsButton],
    ['es-tabs', EsTabs],
    ['es-select', EsSelect],
    ['es-toggle', EsToggle],
    ['es-slider', EsSlider],
    ['es-stat-card', EsStatCard],
  ];

  for (const [name, ctor] of defs) {
    if (!customElements.get(name)) customElements.define(name, ctor);
  }
})();
