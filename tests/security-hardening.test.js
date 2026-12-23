'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function createDomHarness({ isPro = false, initialSettings = {} } = {}) {
  const listeners = new Map();
  const sentMessages = [];
  const storageState = {
    shieldvaultSettings: { ...initialSettings },
  };
  const storageListeners = [];
  const runtimeListeners = [];
  const shadowRootsByHost = new WeakMap();
  const computedStyles = new WeakMap();

  class FakeStyle {
    constructor() {
      this._props = new Map();
      this.cssText = '';
    }
    setProperty(name, value, priority) {
      this._props.set(name, { value: String(value), priority: priority || '' });
      this[name] = String(value);
    }
    getPropertyValue(name) {
      return this._props.has(name) ? this._props.get(name).value : '';
    }
    getPropertyPriority(name) {
      return this._props.has(name) ? this._props.get(name).priority : '';
    }
  }

  class FakeNode {
    constructor(tagName) {
      this.tagName = String(tagName || 'DIV').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.dataset = {};
      this.style = new FakeStyle();
      this._listeners = new Map();
      this.value = '';
      this.textContent = '';
      this.innerText = '';
      this.disabled = false;
      this.hidden = false;
      this.isContentEditable = false;
      this.focused = false;
      this._rect = { left: 100, top: 100, right: 220, bottom: 136, width: 120, height: 36 };
      this._shadowMode = null;
    }

    get id() {
      return this.attributes.get('id') || '';
    }
    set id(v) {
      this.attributes.set('id', String(v));
    }

    get type() {
      return this.attributes.get('type') || '';
    }
    set type(v) {
      this.attributes.set('type', String(v));
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get innerHTML() {
      return this._innerHTML || '';
    }
    set innerHTML(html) {
      this._innerHTML = String(html);
      this.children = [];
      if (this._innerHTML.includes('sv-behavior-title')) {
        const title = new FakeNode('div');
        title.id = 'sv-behavior-title';
        const lead = new FakeNode('p');
        lead.id = 'sv-behavior-lead';
        const list = new FakeNode('ul');
        list.id = 'sv-warning-list';
        const disableBtn = new FakeNode('button');
        disableBtn.id = 'sv-disable-btn';
        const editBtn = new FakeNode('button');
        editBtn.id = 'sv-edit-btn';
        const sendBtn = new FakeNode('button');
        sendBtn.id = 'sv-send-btn';
        sendBtn.textContent = 'Allow once';
        for (const child of [title, lead, list, disableBtn, editBtn, sendBtn]) {
          this.appendChild(child);
        }
      }
    }

    appendChild(child) {
      if (child.parentNode) child.remove();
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

    setAttribute(k, v) {
      this.attributes.set(k, String(v));
      if (k === 'contenteditable') {
        this.isContentEditable = String(v) !== 'false';
      }
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    hasAttribute(k) {
      return this.attributes.has(k);
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }

    focus() {
      this.focused = true;
      doc.activeElement = this;
    }

    getBoundingClientRect() {
      return this._rect;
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
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }

    dispatchEvent(event) {
      const fns = this._listeners.get(event.type) || [];
      for (const fn of [...fns]) fn(event);
      return !event.defaultPrevented;
    }

    click(trusted = false) {
      return this.dispatchEvent(createEvent('click', { target: this, isTrusted: trusted }));
    }

    matches(selector) {
      return selector.split(',').some((raw) => {
        const part = raw.trim();
        if (part.startsWith('#')) return this.id === part.slice(1);
        if (part === 'button') return this.tagName === 'BUTTON';
        if (part === 'form') return this.tagName === 'FORM';
        if (part === 'textarea') return this.tagName === 'TEXTAREA';
        if (part === 'input') return this.tagName === 'INPUT';
        if (part === 'input[type="submit"]') return this.tagName === 'INPUT' && this.type === 'submit';
        if (part === 'input[type="button"]') return this.tagName === 'INPUT' && this.type === 'button';
        if (part === '[role="button"]') return this.getAttribute('role') === 'button';
        if (part === "[role='textbox']" || part === '[role="textbox"]') return this.getAttribute('role') === 'textbox';
        if (part === "[contenteditable='true']" || part === '[contenteditable="true"]') {
          return this.getAttribute('contenteditable') === 'true';
        }
        if (part === '[contenteditable="plaintext-only"]') {
          return this.getAttribute('contenteditable') === 'plaintext-only';
        }
        if (part === 'input:not([type])') return this.tagName === 'INPUT' && !this.hasAttribute('type');
        if (part.startsWith('input[type="')) {
          const wanted = part.slice('input[type="'.length, -2);
          return this.tagName === 'INPUT' && this.type === wanted;
        }
        return false;
      });
    }

    closest(selector) {
      let cur = this;
      while (cur) {
        if (typeof cur.matches === 'function' && cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  class FakeHTMLInputElement extends FakeNode {
    constructor() {
      super('input');
    }
  }
  class FakeHTMLTextAreaElement extends FakeNode {
    constructor() {
      super('textarea');
    }
  }

  function createEvent(type, extra = {}) {
    const ev = {
      type,
      isTrusted: Boolean(extra.isTrusted),
      target: extra.target || null,
      submitter: extra.submitter || null,
      button: typeof extra.button === 'number' ? extra.button : 0,
      key: extra.key || '',
      shiftKey: Boolean(extra.shiftKey),
      clipboardData: extra.clipboardData || null,
      dataTransfer: extra.dataTransfer || null,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        this.propagationStopped = true;
      },
    };
    return ev;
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
    getElementById(id) {
      return this.body.querySelector(`#${id}`);
    },
    querySelector(sel) {
      return this.body.querySelector(sel);
    },
    querySelectorAll(sel) {
      return this.body.querySelectorAll(sel);
    },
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
    dispatchDocumentEvent(event) {
      const arr = listeners.get(event.type) || [];
      for (const fn of [...arr]) {
        fn(event);
        if (event.propagationStopped) break;
      }
      return event;
    },
    execCommand() {
      return false;
    },
  };
  doc.documentElement.appendChild(doc.body);

  const timers = [];
  const context = {
    console: { log() {}, warn() {}, error() {} },
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    WeakMap,
    RegExp,
    Promise,
    URL,
    Event: function Event(type) {
      return createEvent(type);
    },
    InputEvent: function InputEvent(type) {
      return createEvent(type);
    },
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
    matchMedia() {
      return { matches: false };
    },
    requestAnimationFrame() {
      return 1;
    },
    setTimeout(fn, ms) {
      const id = timers.length + 1;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const t = timers.find((x) => x.id === id);
      if (t) t.cleared = true;
    },
    setInterval() {
      return 1;
    },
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
        onMessage: {
          addListener(fn) {
            runtimeListeners.push(fn);
          },
        },
      },
      storage: {
        local: {
          get(keys, cb) {
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const k of list) {
              if (Object.prototype.hasOwnProperty.call(storageState, k)) {
                out[k] = storageState[k];
              }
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
        onChanged: {
          addListener(fn) {
            storageListeners.push(fn);
          },
        },
      },
    },
  };
  context.window = context;

  vm.createContext(context);

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const scripts = manifest.content_scripts[0].js;
  for (const script of scripts) {
    const code = fs.readFileSync(path.join(ROOT, script), 'utf8');
    vm.runInContext(code, context, { filename: script });
  }

  return {
    context,
    doc,
    createEvent,
    sentMessages,
    storageState,
    getClosedShadowRoot(host) {
      return shadowRootsByHost.get(host) || null;
    },
    setHostComputedStyle(host, styleObj) {
      computedStyles.set(host, styleObj);
    },
  };
}

test('manifest registers submission-guard.js immediately after content-script.js', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const scripts = manifest.content_scripts[0].js;
  assert.equal(scripts[0], 'content-script.js');
  assert.equal(scripts[1], 'submission-guard.js');
});

test('README preserves PR #44 privacy and release-source wording', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /no transmission of composer text to ShieldVault for detection/);
  assert.match(readme, /The repository's `main` branch may be ahead of the Chrome Web Store version/);
});

test('proofs.html does not advertise free catch sound or platform styling as Pro perks', () => {
  const html = fs.readFileSync(path.join(ROOT, 'proofs.html'), 'utf8');
  assert.equal(html.includes('Optional sound on block + platform-aware styling'), false);
});

test('proofs.html links active Pro users to the billing dashboard safely', () => {
  const html = fs.readFileSync(path.join(ROOT, 'proofs.html'), 'utf8');
  assert.match(
    html,
    /id="pro-manage-billing"[^>]*href="https:\/\/shieldvault\.site\/dashboard"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/
  );
});

test('content-script default settings match background/settings (email/phone review OFF)', () => {
  const h = createDomHarness();
  const defaults = vm.runInContext('SHIELDVAULT_DEFAULT_SETTINGS', h.context);
  assert.equal(defaults.emailReviewGuard, false);
  assert.equal(defaults.phoneReviewGuard, false);
  assert.equal(defaults.screenshotReviewGuard, false);
  assert.equal(defaults.catchSoundChoice, 'standard');
});

test('screenshot-guard review card is sealed in closed Shadow DOM and rejects untrusted disable clicks', async () => {
  const h = createDomHarness({
    initialSettings: { screenshotReviewGuard: true },
  });
  // Wait for screenshot-guard's async loadAndNormalizeSettings() microtask
  await new Promise((r) => setImmediate(r));

  const pasteEv = h.createEvent('paste', {
    target: h.doc.body,
    isTrusted: true,
    clipboardData: {
      getData() { return ''; },
      items: [{ type: 'image/png' }],
    },
  });
  h.doc.dispatchDocumentEvent(pasteEv);

  const host = h.doc.getElementById('shieldvault-screenshot-review');
  assert.ok(host, 'screenshot review host mounted');
  assert.equal(host._shadowMode, 'closed');
  assert.equal(host.querySelectorAll('button').length, 0);

  const shadowRoot = h.getClosedShadowRoot(host);
  const turnOff = shadowRoot.querySelectorAll('button').find((b) => b.textContent.includes('Turn off'));
  assert.ok(turnOff, 'Turn off button rendered in closed shadow DOM');

  // Untrusted click must NOT disable screenshotReviewGuard
  turnOff.click(false);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.storageState.shieldvaultSettings.screenshotReviewGuard, true);
  assert.equal(host.isConnected, true);

  // Trusted click disables screenshotReviewGuard and closes notice
  turnOff.click(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.storageState.shieldvaultSettings.screenshotReviewGuard, false);
  assert.equal(host.isConnected, false);
});

test('submission-guard blocks mouse click on icon-only data-testid send button and redacts secret', () => {
  const h = createDomHarness();
  const textarea = h.doc.createElement('textarea');
  textarea.value = 'Here is my key: sk-1234567890abcdefghij1234';
  const sendBtn = h.doc.createElement('button');
  sendBtn.type = 'button';
  sendBtn.setAttribute('data-testid', 'send-button');
  h.doc.body.appendChild(textarea);
  h.doc.body.appendChild(sendBtn);

  h.doc.dispatchDocumentEvent(h.createEvent('focusin', { target: textarea, isTrusted: true }));
  const clickEv = h.doc.dispatchDocumentEvent(h.createEvent('click', { target: sendBtn, isTrusted: true }));

  assert.equal(clickEv.defaultPrevented, true);
  assert.equal(textarea.value, 'Here is my key: [secret removed]');
  const prevented = h.sentMessages.filter((m) => m.type === 'SHIELDVAULT_PREVENTED');
  assert.equal(prevented.length, 1);
  assert.equal(prevented[0].vector, 'submit');
});

test('submission-guard blocks signal-only recovery phrase on pointerdown+click and logs only once', () => {
  const h = createDomHarness();
  const textarea = h.doc.createElement('textarea');
  textarea.value = 'Store this recovery phrase safely';
  const sendBtn = h.doc.createElement('button');
  sendBtn.type = 'button';
  sendBtn.setAttribute('aria-label', 'Send prompt');
  h.doc.body.appendChild(textarea);
  h.doc.body.appendChild(sendBtn);

  h.doc.dispatchDocumentEvent(h.createEvent('input', { target: textarea, isTrusted: true }));
  const pdEv = h.doc.dispatchDocumentEvent(h.createEvent('pointerdown', { target: sendBtn, button: 0, isTrusted: true }));
  const clickEv = h.doc.dispatchDocumentEvent(h.createEvent('click', { target: sendBtn, isTrusted: true }));

  assert.equal(pdEv.defaultPrevented, true);
  assert.equal(clickEv.defaultPrevented, true);
  const prevented = h.sentMessages.filter((m) => m.type === 'SHIELDVAULT_PREVENTED');
  assert.equal(prevented.length, 1);
});

test('submission-guard blocks native form submit and ignores unrelated UI buttons', () => {
  const h = createDomHarness();
  const form = h.doc.createElement('form');
  const textarea = h.doc.createElement('textarea');
  textarea.value = 'ghp_' + 'a'.repeat(36);
  const copyBtn = h.doc.createElement('button');
  copyBtn.type = 'button';
  copyBtn.textContent = 'Copy';
  form.appendChild(textarea);
  h.doc.body.appendChild(form);
  h.doc.body.appendChild(copyBtn);

  const copyEv = h.doc.dispatchDocumentEvent(h.createEvent('click', { target: copyBtn, isTrusted: true }));
  assert.equal(copyEv.defaultPrevented, false);

  const submitEv = h.doc.dispatchDocumentEvent(h.createEvent('submit', { target: form, isTrusted: true }));
  assert.equal(submitEv.defaultPrevented, true);
  assert.equal(textarea.value, '[secret removed]');
});

test('hard-block overlay is sealed in closed Shadow DOM and rejects synthetic clicks and clickjacking', () => {
  const h = createDomHarness();
  const textarea = h.doc.createElement('textarea');
  const secretText = 'key sk-1234567890abcdefghij1234';
  textarea.value = secretText;
  h.doc.body.appendChild(textarea);
  textarea.focus();

  const enterEv = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(enterEv.defaultPrevented, true);
  assert.equal(textarea.value, 'key [secret removed]');

  const host = h.doc.getElementById('shieldvault-blocked-overlay');
  assert.ok(host, 'overlay host is mounted');
  assert.equal(host._shadowMode, 'closed');
  assert.equal(host.shadowRoot, undefined, 'closed shadow root is hidden from page scripts');
  assert.equal(host.querySelectorAll('button').length, 0, 'no light-DOM buttons exposed');

  const shadowRoot = h.getClosedShadowRoot(host);
  assert.ok(shadowRoot, 'shadow root captured by harness');
  const buttons = shadowRoot.querySelectorAll('button');
  const allowOnce = buttons.find((b) => b.textContent.includes('Undo / allow once'));
  const guidanceToggle = buttons.find((b) => b.textContent === 'Safer next step');
  assert.ok(allowOnce, 'Allow once button rendered inside closed shadow DOM');
  assert.ok(guidanceToggle, 'catch-guidance rendered inside closed shadow DOM');

  // 1. Untrusted synthetic click from hostile page script MUST be rejected
  allowOnce.click(false);
  assert.equal(textarea.value, 'key [secret removed]', 'untrusted click must not restore secret');
  assert.equal(host.isConnected, true, 'overlay stays open after untrusted click');

  // 2. Hostile CSS clickjacking (low opacity on host) MUST reject even a trusted click
  h.setHostComputedStyle(host, { display: 'block', visibility: 'visible', opacity: '0.1', pointerEvents: 'auto' });
  allowOnce.click(true);
  assert.equal(textarea.value, 'key [secret removed]', 'occluded/faded host must reject trusted click');
  assert.equal(host.isConnected, true);

  // 3. Normal visible trusted user click MUST succeed and restore text
  h.setHostComputedStyle(host, { display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' });
  allowOnce.click(true);
  assert.equal(textarea.value, secretText, 'trusted visible click restores text');
  assert.equal(host.isConnected, false, 'overlay closes after trusted Allow once');
});

test('page-writable dataset.shieldvaultBypass cannot disable behavioral guard', async () => {
  const h = createDomHarness({
    isPro: true,
    initialSettings: { reputationGuard: true, emotionalPostWarning: true },
  });
  await h.context.loadShieldVaultSettings();

  const textarea = h.doc.createElement('textarea');
  textarea.value = 'You are an idiot for doing that';
  // Hostile page tries to forge legacy DOM attribute bypass
  textarea.dataset.shieldvaultBypass = 'true';
  h.doc.body.appendChild(textarea);
  textarea.focus();

  const enterEv = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(enterEv.defaultPrevented, true, 'forged dataset attribute must not bypass behavioral modal');

  const host = h.doc.getElementById('shieldvault-behavioral-modal');
  assert.ok(host, 'behavioral modal mounted');
  assert.equal(host._shadowMode, 'closed');
  assert.equal(host.querySelectorAll('button').length, 0);

  const shadowRoot = h.getClosedShadowRoot(host);
  const sendBtn = shadowRoot.querySelector('#sv-send-btn');
  assert.ok(sendBtn);

  // Untrusted click must not close modal or grant bypass
  sendBtn.disabled = false;
  sendBtn.click(false);
  assert.equal(host.isConnected, true);

  // Trusted click grants scoped WeakMap bypass for exact message
  sendBtn.click(true);
  assert.equal(host.isConnected, false);
  const retryEv = h.doc.dispatchDocumentEvent(h.createEvent('keydown', { key: 'Enter', isTrusted: true }));
  assert.equal(retryEv.defaultPrevented, false, 'exact message allowed after trusted Allow once');
});

test('paste resolves event.target and still shows closed overlay if target editable is null', () => {
  const h = createDomHarness();
  const pasteEv = h.createEvent('paste', {
    target: h.doc.body,
    isTrusted: true,
    clipboardData: {
      getData(type) {
        return type === 'text' ? 'sk-1234567890abcdefghij1234' : '';
      },
    },
  });

  h.doc.dispatchDocumentEvent(pasteEv);
  assert.equal(pasteEv.defaultPrevented, true);

  const host = h.doc.getElementById('shieldvault-blocked-overlay');
  assert.ok(host, 'overlay still shown when paste target could not be resolved');
  const shadowRoot = h.getClosedShadowRoot(host);
  const allowBtn = shadowRoot.querySelectorAll('button').find((b) => b.textContent.includes('Allow once'));
  assert.equal(allowBtn, undefined, 'no broken Allow once button when editable target is null');
});

test('submission-guard rejects focused input[type=submit] and inspects sibling secret field', () => {
  const h = createDomHarness();
  const form = h.doc.createElement('form');
  const textarea = h.doc.createElement('textarea');
  textarea.value = 'Store this recovery phrase safely';
  const submitInput = h.doc.createElement('input');
  submitInput.setAttribute('type', 'submit');
  submitInput.type = 'submit';
  submitInput.value = 'Send';
  form.appendChild(textarea);
  form.appendChild(submitInput);
  h.doc.body.appendChild(form);

  submitInput.focus();
  h.doc.dispatchDocumentEvent(h.createEvent('focusin', { target: submitInput, isTrusted: true }));
  const submitEv = h.doc.dispatchDocumentEvent(h.createEvent('submit', { target: form, submitter: submitInput, isTrusted: true }));
  assert.equal(submitEv.defaultPrevented, true, 'focused input[type=submit] must not mask sibling secret field');
});

test('submission-guard inspects all populated fields in a multi-field form even when focus is on a clean field', () => {
  const h = createDomHarness();
  const form = h.doc.createElement('form');
  const bodyField = h.doc.createElement('textarea');
  bodyField.value = 'Store this recovery phrase safely';
  const cleanTitle = h.doc.createElement('input');
  cleanTitle.setAttribute('type', 'text');
  cleanTitle.type = 'text';
  cleanTitle.value = 'Harmless subject line';
  form.appendChild(cleanTitle);
  form.appendChild(bodyField);
  h.doc.body.appendChild(form);

  cleanTitle.focus();
  h.doc.dispatchDocumentEvent(h.createEvent('focusin', { target: cleanTitle, isTrusted: true }));
  const submitEv = h.doc.dispatchDocumentEvent(h.createEvent('submit', { target: form, isTrusted: true }));
  assert.equal(submitEv.defaultPrevented, true, 'clean focused field must not hide secret in another field of the same form');
});

test('submission-guard scopes native form submit strictly to the submitted form', () => {
  const h = createDomHarness();
  const formA = h.doc.createElement('form');
  const secretA = h.doc.createElement('textarea');
  secretA.value = 'My key sk-1234567890abcdefghij1234';
  formA.appendChild(secretA);

  const formB = h.doc.createElement('form');
  const cleanB = h.doc.createElement('input');
  cleanB.setAttribute('type', 'text');
  cleanB.type = 'text';
  cleanB.value = 'Search query';
  formB.appendChild(cleanB);

  h.doc.body.appendChild(formA);
  h.doc.body.appendChild(formB);

  secretA.focus();
  h.doc.dispatchDocumentEvent(h.createEvent('focusin', { target: secretA, isTrusted: true }));
  const submitB = h.doc.dispatchDocumentEvent(h.createEvent('submit', { target: formB, isTrusted: true }));
  assert.equal(submitB.defaultPrevented, false, 'submitting clean Form B must not be blocked by Form A');
  assert.equal(secretA.value, 'My key sk-1234567890abcdefghij1234', 'Form A draft must not be redacted when Form B submits');
});

test('submission-guard suppresses paired click across long pointer holds and resets on pointercancel', () => {
  const h = createDomHarness();
  const textarea = h.doc.createElement('textarea');
  textarea.value = 'Mark this draft internal only before sharing';
  const sendBtn = h.doc.createElement('button');
  sendBtn.type = 'button';
  sendBtn.setAttribute('aria-label', 'Send prompt');
  h.doc.body.appendChild(textarea);
  h.doc.body.appendChild(sendBtn);

  h.doc.dispatchDocumentEvent(h.createEvent('focusin', { target: textarea, isTrusted: true }));
  const pdEv = h.doc.dispatchDocumentEvent(h.createEvent('pointerdown', { target: sendBtn, button: 0, isTrusted: true }));
  assert.equal(pdEv.defaultPrevented, true);

  // Paired click is suppressed cleanly without double-logging even without any short timer assumption
  const pairedClick = h.doc.dispatchDocumentEvent(h.createEvent('click', { target: sendBtn, isTrusted: true }));
  assert.equal(pairedClick.defaultPrevented, true);
  assert.equal(h.sentMessages.filter((m) => m.type === 'SHIELDVAULT_PREVENTED').length, 1);

  // Next independent pointerdown + pointercancel resets state so a later click runs detection
  h.doc.dispatchDocumentEvent(h.createEvent('pointerdown', { target: sendBtn, button: 0, isTrusted: true }));
  h.doc.dispatchDocumentEvent(h.createEvent('pointercancel', { target: sendBtn, isTrusted: true }));
  const laterClick = h.doc.dispatchDocumentEvent(h.createEvent('click', { target: sendBtn, isTrusted: true }));
  assert.equal(laterClick.defaultPrevented, true);
  assert.equal(h.sentMessages.filter((m) => m.type === 'SHIELDVAULT_PREVENTED').length, 3);
});
