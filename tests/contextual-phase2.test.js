const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function createFullExtensionDomHarness({
  isPro = true,
  initialSettings = {},
  customRules = [],
} = {}) {
  const listeners = new Map();
  const sentMessages = [];
  const shadowRootsByHost = new WeakMap();
  const computedStyles = new WeakMap();
  const storageListeners = [];
  const storageState = {
    shieldvaultSettings: { ...initialSettings },
    shieldvaultCustomRules: [...customRules],
  };

  class FakeStyle {
    constructor() { this.map = new Map(); }
    setProperty(k, v) { this.map.set(String(k).toLowerCase(), String(v)); }
    getPropertyValue(k) { return this.map.get(String(k).toLowerCase()) || ''; }
    get cssText() { return Array.from(this.map.entries()).map(([k, v]) => `${k}:${v}`).join(';'); }
    set cssText(text) {
      this.map.clear();
      for (const part of String(text || '').split(';')) {
        const idx = part.indexOf(':');
        if (idx > 0) this.setProperty(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
      }
    }
  }

  class FakeNode {
    constructor(tagName) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.attrs = new Map();
      this.children = [];
      this.parentNode = null;
      this.style = new FakeStyle();
      this.listeners = new Map();
      this.dataset = {};
      this.disabled = false;
      this.isContentEditable = false;
      this._textContent = '';
      this._id = '';
      this._shadowMode = null;
      this.type = '';
      this.files = null;
    }
    get id() { return this._id || this.attrs.get('id') || ''; }
    set id(v) { this._id = String(v); this.attrs.set('id', String(v)); }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? '');
    }
    setAttribute(name, value) {
      const k = String(name).toLowerCase();
      this.attrs.set(k, String(value));
      if (k === 'id') this._id = String(value);
      if (k === 'type') this.type = String(value);
    }
    getAttribute(name) {
      const k = String(name).toLowerCase();
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(name) { return this.attrs.has(String(name).toLowerCase()); }
    removeAttribute(name) { this.attrs.delete(String(name).toLowerCase()); }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    attachShadow({ mode }) {
      this._shadowMode = mode;
      const root = new FakeNode('#shadow-root');
      root.host = this;
      shadowRootsByHost.set(this, root);
      if (mode === 'open') this.shadowRoot = root;
      return root;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(ev) {
      ev.target = ev.target || this;
      for (const fn of [...(this.listeners.get(ev.type) || [])]) {
        fn(ev);
        if (ev.propagationStopped) break;
      }
      return !ev.defaultPrevented;
    }
    click(isTrusted = true) {
      return this.dispatchEvent(createEvent('click', { target: this, isTrusted }));
    }
    focus() { doc.activeElement = this; }
    getBoundingClientRect() { return { left: 100, top: 100, right: 260, bottom: 136, width: 160, height: 36 }; }
    matches(selector) {
      return String(selector).split(',').map((s) => s.trim()).some((part) => {
        if (!part) return false;
        if (part.startsWith('#')) return this.id === part.slice(1);
        const m = part.match(/^([a-z]+)?(?:\[([^\]=]+)(?:="([^"]*)")?\])?$/i);
        if (!m) return false;
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        if (m[2]) {
          if (!this.hasAttribute(m[2])) return false;
          if (m[3] !== undefined && this.getAttribute(m[2]) !== m[3]) return false;
        }
        return true;
      });
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches && cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  class FakeHTMLInputElement extends FakeNode {
    constructor() { super('input'); this.value = ''; }
  }
  class FakeHTMLTextAreaElement extends FakeNode {
    constructor() { super('textarea'); this.value = ''; }
  }

  function createEvent(type, extra = {}) {
    return {
      type,
      target: extra.target || null,
      submitter: extra.submitter || null,
      isTrusted: extra.isTrusted !== undefined ? extra.isTrusted : true,
      button: typeof extra.button === 'number' ? extra.button : 0,
      key: extra.key || '',
      shiftKey: Boolean(extra.shiftKey),
      clipboardData: extra.clipboardData || null,
      dataTransfer: extra.dataTransfer || null,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.propagationStopped = true; },
    };
  }

  const doc = {
    documentElement: new FakeNode('html'),
    body: new FakeNode('body'),
    activeElement: null,
    createElement(tag) {
      const lower = String(tag).toLowerCase();
      if (lower === 'input') return new FakeHTMLInputElement();
      if (lower === 'textarea') return new FakeHTMLTextAreaElement();
      return new FakeNode(tag);
    },
    getElementById(id) { return this.body.querySelector(`#${id}`); },
    querySelector(sel) { return this.body.querySelector(sel); },
    querySelectorAll(sel) { return this.body.querySelectorAll(sel); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchDocumentEvent(ev) {
      for (const fn of [...(listeners.get(ev.type) || [])]) {
        fn(ev);
        if (ev.propagationStopped) break;
      }
      return ev;
    },
  };
  doc.documentElement.appendChild(doc.body);

  const context = {
    console: { log() {}, warn() {}, error() {} },
    Date, Math, Number, String, Boolean, Array, Object, Set, Map, WeakMap, RegExp, Promise, URL,
    Event: function Event(t) { return createEvent(t); },
    InputEvent: function InputEvent(t) { return createEvent(t); },
    HTMLInputElement: FakeHTMLInputElement,
    HTMLTextAreaElement: FakeHTMLTextAreaElement,
    location: { hostname: 'chatgpt.com' },
    document: doc,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle(node) {
      if (computedStyles.has(node)) return computedStyles.get(node);
      return {
        display: node.style.getPropertyValue('display') || 'block',
        visibility: node.style.getPropertyValue('visibility') || 'visible',
        opacity: node.style.getPropertyValue('opacity') || '1',
        pointerEvents: node.style.getPropertyValue('pointer-events') || 'auto',
      };
    },
    matchMedia() { return { matches: false }; },
    requestAnimationFrame() { return 1; },
    setTimeout() { return 1; },
    clearTimeout() {},
    setInterval() { return 1; },
    clearInterval() {},
    chrome: {
      runtime: {
        lastError: null,
        sendMessage(msg, cb) {
          sentMessages.push(msg);
          if (msg && msg.type === 'SHIELDVAULT_GET_ENTITLEMENT') {
            if (typeof cb === 'function') cb({ isPro, reason: isPro ? 'verified' : 'no_license' });
            return;
          }
          if (typeof cb === 'function') cb({ ok: true });
        },
        onMessage: { addListener() {} },
      },
      storage: {
        local: {
          get(keys, cb) {
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) {
              if (Object.prototype.hasOwnProperty.call(storageState, k)) out[k] = storageState[k];
            }
            if (typeof cb === 'function') {
              cb(out);
              return;
            }
            return Promise.resolve(out);
          },
          set(patch) {
            const changes = {};
            for (const [k, v] of Object.entries(patch)) {
              changes[k] = { oldValue: storageState[k], newValue: v };
              storageState[k] = v;
            }
            for (const fn of storageListeners) fn(changes, 'local');
            return Promise.resolve();
          },
        },
        onChanged: { addListener(fn) { storageListeners.push(fn); } },
      },
    },
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  for (const script of manifest.content_scripts[0].js) {
    const code = fs.readFileSync(path.join(ROOT, script), 'utf8');
    vm.runInContext(code, context, { filename: script });
  }

  return {
    context,
    doc,
    createEvent,
    sentMessages,
    storageState,
    getClosedShadowRoot: (host) => shadowRootsByHost.get(host) || null,
    setHostComputedStyle: (host, st) => computedStyles.set(host, st),
  };
}

test('Phase A2: default flag OFF performs zero contextual interception even on Pro tier', async () => {
  const h = createFullExtensionDomHarness({ isPro: true, initialSettings: {} });
  await h.context.loadShieldVaultSettings();

  const ta = h.doc.createElement('textarea');
  ta.value = 'The staging db pass is winter-maple-99 and port is 5432.';
  h.doc.body.appendChild(ta);
  ta.focus();

  const ev = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(ev.defaultPrevented, false);
  assert.equal(h.doc.getElementById('shieldvault-contextual-modal'), null);
});

test('Phase A2: Free tier with flag ON never triggers contextual modal, while Layer 1 still hard-blocks', async () => {
  const h = createFullExtensionDomHarness({
    isPro: false,
    initialSettings: { experimentalContextualGuard: true },
  });
  await h.context.loadShieldVaultSettings();

  const ta = h.doc.createElement('textarea');
  ta.value = 'The staging db pass is winter-maple-99 and port is 5432.';
  h.doc.body.appendChild(ta);
  ta.focus();

  const ctxEv = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(ctxEv.defaultPrevented, false);
  assert.equal(h.doc.getElementById('shieldvault-contextual-modal'), null);

  ta.value = 'My key is ' + ['sk', '1234567890abcdefghijklmnop'].join('-');
  const l1Ev = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(l1Ev.defaultPrevented, true);
  assert.ok(h.doc.getElementById('shieldvault-blocked-overlay'));
  assert.equal(h.doc.getElementById('shieldvault-contextual-modal'), null);
});

test('Phase A2: Pro + flag ON gates narrative credential synchronously, resists clickjacking, and redacts exact span', async () => {
  const h = createFullExtensionDomHarness({
    isPro: true,
    initialSettings: { experimentalContextualGuard: true },
  });
  await h.context.loadShieldVaultSettings();

  const ta = h.doc.createElement('textarea');
  ta.value = 'The staging db pass is winter-maple-99 and port is 5432.';
  const sendBtn = h.doc.createElement('button');
  sendBtn.type = 'button';
  sendBtn.setAttribute('data-testid', 'send-button');
  h.doc.body.appendChild(ta);
  h.doc.body.appendChild(sendBtn);

  h.doc.dispatchDocumentEvent(h.createEvent('focusin', { target: ta, isTrusted: true }));
  const clickEv = h.doc.dispatchDocumentEvent(h.createEvent('click', { target: sendBtn, isTrusted: true }));
  assert.equal(clickEv.defaultPrevented, true);

  const host = h.doc.getElementById('shieldvault-contextual-modal');
  assert.ok(host, 'contextual modal mounted');
  assert.equal(host._shadowMode, 'closed');
  assert.equal(host.querySelectorAll('button').length, 0, 'zero light-DOM controls exposed');

  const shadowRoot = h.getClosedShadowRoot(host);
  const redactBtn = shadowRoot.querySelector('#sv-ctx-redact-btn');
  assert.ok(redactBtn, 'surgical redact button present');

  // Untrusted click rejected
  redactBtn.click(false);
  assert.equal(ta.value, 'The staging db pass is winter-maple-99 and port is 5432.');
  assert.equal(host.isConnected, true);

  // Low-opacity clickjacking rejected
  h.setHostComputedStyle(host, { display: 'block', visibility: 'visible', opacity: '0.1', pointerEvents: 'auto' });
  redactBtn.click(true);
  assert.equal(ta.value, 'The staging db pass is winter-maple-99 and port is 5432.');

  // Trusted visible click redacts ONLY the credential span
  h.setHostComputedStyle(host, { display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' });
  redactBtn.click(true);
  assert.equal(ta.value, 'The staging db pass is [credential removed] and port is 5432.');
  assert.equal(host.isConnected, false);

  // Proof sent to background is metadata-only (zero raw secret text)
  const proofs = h.sentMessages.filter((m) => m.type === 'SHIELDVAULT_PREVENTED' && m.category === 'contextual');
  assert.equal(proofs.length, 1);
  assert.equal(JSON.stringify(proofs).includes('winter-maple-99'), false);
});

test('Phase A2: Allow once grants exact-text WeakMap bypass and editing re-triggers gate', async () => {
  const h = createFullExtensionDomHarness({
    isPro: true,
    initialSettings: { experimentalContextualGuard: true },
  });
  await h.context.loadShieldVaultSettings();

  const ta = h.doc.createElement('textarea');
  ta.value = 'STRICTLY CONFIDENTIAL Board deck: Q4 2026 ARR is $4.8M with 18% margin drop.';
  h.doc.body.appendChild(ta);
  ta.focus();

  const first = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(first.defaultPrevented, true);

  const host = h.doc.getElementById('shieldvault-contextual-modal');
  const allowBtn = h.getClosedShadowRoot(host).querySelector('#sv-ctx-allow-btn');
  allowBtn.click(true);
  assert.equal(host.isConnected, false);

  // Exact same text passes
  const second = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(second.defaultPrevented, false);

  // Edited text invalidates exact-text bypass
  ta.value += ' Extra note.';
  const third = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(third.defaultPrevented, true);
});

test('Phase A2: custom user protection rules block and redact locally', async () => {
  const h = createFullExtensionDomHarness({
    isPro: true,
    initialSettings: { experimentalContextualGuard: true },
    customRules: [{ id: 'r1', label: 'Client codename', mode: 'term', pattern: 'Project Falcon', severity: 'HIGH', enabled: true }],
  });
  await h.context.loadShieldVaultSettings();

  const ta = h.doc.createElement('textarea');
  ta.value = 'Summarize our Project Falcon rollout milestones for Q2.';
  h.doc.body.appendChild(ta);
  ta.focus();

  const ev = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(ev.defaultPrevented, true);

  const host = h.doc.getElementById('shieldvault-contextual-modal');
  const redactBtn = h.getClosedShadowRoot(host).querySelector('#sv-ctx-redact-btn');
  redactBtn.click(true);
  assert.equal(ta.value, 'Summarize our [Client codename removed] rollout milestones for Q2.');
});

test('Phase A2: sensitive file drop & file-input upload are blocked while benign files pass', async () => {
  const h = createFullExtensionDomHarness({
    isPro: true,
    initialSettings: { experimentalContextualGuard: true },
  });
  await h.context.loadShieldVaultSettings();

  // 1. Sensitive file drop (.env.production) is cancelled synchronously
  const dropEv = h.doc.dispatchDocumentEvent(
    h.createEvent('drop', {
      target: h.doc.body,
      isTrusted: true,
      dataTransfer: {
        files: [{ name: '.env.production' }],
        getData: () => '',
      },
    }),
  );
  assert.equal(dropEv.defaultPrevented, true);
  const host = h.doc.getElementById('shieldvault-contextual-modal');
  assert.ok(host);
  const allowFileBtn = h.getClosedShadowRoot(host).querySelector('#sv-ctx-allow-btn');
  allowFileBtn.click(true);

  // Exact same dropped file passes once after trusted Allow next upload once
  const dropRetry = h.doc.dispatchDocumentEvent(
    h.createEvent('drop', {
      target: h.doc.body,
      isTrusted: true,
      dataTransfer: {
        files: [{ name: '.env.production' }],
        getData: () => '',
      },
    }),
  );
  assert.equal(dropRetry.defaultPrevented, false);

  // 2. Sensitive <input type="file"> clears value and stops propagation
  const fileInput = h.doc.createElement('input');
  fileInput.setAttribute('type', 'file');
  fileInput.value = 'C:\\fakepath\\Q4_payroll_2026.csv';
  fileInput.files = [{ name: 'Q4_payroll_2026.csv' }];
  h.doc.body.appendChild(fileInput);

  const changeEv = h.doc.dispatchDocumentEvent(h.createEvent('change', { target: fileInput, isTrusted: true }));
  assert.equal(changeEv.defaultPrevented, true);
  assert.equal(fileInput.value, '', 'file input value must be cleared synchronously');

  // 3. Benign files (.env.example, README.md) pass untouched
  const benignInput = h.doc.createElement('input');
  benignInput.setAttribute('type', 'file');
  benignInput.value = 'C:\\fakepath\\.env.example';
  benignInput.files = [{ name: '.env.example' }, { name: 'README.md' }];
  h.doc.body.appendChild(benignInput);
  const benignEv = h.doc.dispatchDocumentEvent(h.createEvent('change', { target: benignInput, isTrusted: true }));
  assert.equal(benignEv.defaultPrevented, false);
  assert.equal(benignInput.value, 'C:\\fakepath\\.env.example');
});

test('Phase A2: contextual-guard.js has zero network calls and preserves manifest permissions/CSP', () => {
  const src = fs.readFileSync(path.join(ROOT, 'contextual', 'contextual-guard.js'), 'utf8');
  assert.equal(/\bfetch\s*\(/.test(src), false);
  assert.equal(/\bXMLHttpRequest\b/.test(src), false);
  assert.equal(/\bsendBeacon\b/.test(src), false);
  assert.equal(/\bWebSocket\b/.test(src), false);

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.permissions, ['activeTab', 'storage']);
  assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'self'");
});
