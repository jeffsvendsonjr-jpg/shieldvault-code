// ShieldVault Contextual Guard (Phase A2 — Layer 1.5 + Layer 3 + Layer 4)
// Isolated, flag-gated Pro protection runtime:
//   - Disabled by default (`experimentalContextualGuard: false`)
//   - Pro-only (`USER_TIER === "plus"`)
//   - Strictly subordinate to Layer 1 deterministic hard blocks (never downgrades or delays Layer 1)
//   - Synchronous (<1 ms) contextual detection, custom user rules, and sensitive file-upload guard
//   - Closed Shadow DOM review modal with surgical span redaction & trusted-click anti-clickjacking
//   - Zero external network calls and zero raw draft storage

(() => {
  'use strict';

  const contract = typeof ShieldVaultContextualContract !== 'undefined'
    ? ShieldVaultContextualContract
    : null;
  const structural = typeof ShieldVaultStructuralEngine !== 'undefined'
    ? ShieldVaultStructuralEngine
    : null;

  if (
    !contract ||
    !structural ||
    typeof resolveEditable !== 'function' ||
    typeof getActiveEditable !== 'function' ||
    typeof getValue !== 'function' ||
    typeof setValue !== 'function' ||
    typeof detectSecretMatches !== 'function' ||
    typeof createIsolatedOverlayHost !== 'function' ||
    typeof isTrustedOverlayAction !== 'function'
  ) {
    return;
  }

  const CUSTOM_RULES_KEY = 'shieldvaultCustomRules';
  const CONTEXTUAL_BYPASS_WINDOW_MS = 15000;
  const FILE_BYPASS_WINDOW_MS = 15000;
  const POINTER_CLICK_SUPPRESS_MS = 400;

  let customRules = [];
  let lastEditable = null;
  let recentPointerBlock = null;

  // Private WeakMap bypasses — host-page scripts cannot inspect or forge these.
  const fieldBypasses = new WeakMap();
  const fileBypassHashes = new Map();

  function normalizeCustomRules(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((r) => r && typeof r === 'object' && typeof r.pattern === 'string' && r.pattern.trim().length >= 2)
      .slice(0, 50)
      .map((r) => ({
        id: String(r.id || ''),
        label: String(r.label || r.pattern).trim().slice(0, 80),
        mode: r.mode === 'regex' ? 'regex' : 'term',
        pattern: r.pattern.trim().slice(0, 160),
        severity: r.severity === 'MEDIUM' ? 'MEDIUM' : 'HIGH',
        enabled: r.enabled !== false,
      }));
  }

  function loadCustomRules() {
    try {
      chrome.storage.local.get([CUSTOM_RULES_KEY], (result) => {
        if (chrome.runtime.lastError) return;
        customRules = normalizeCustomRules(result && result[CUSTOM_RULES_KEY]);
      });
    } catch (_) {
      customRules = [];
    }
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes[CUSTOM_RULES_KEY]) {
        customRules = normalizeCustomRules(changes[CUSTOM_RULES_KEY].newValue);
      }
    });
  } catch (_) {
    // Ignore storage listener errors when extension context is invalidated.
  }

  loadCustomRules();

  function isContextualActive() {
    if (typeof SHIELDVAULT_PAUSED !== 'undefined' && SHIELDVAULT_PAUSED) return false;
    if (typeof USER_TIER === 'undefined' || USER_TIER !== 'plus') return false;
    if (typeof SHIELDVAULT_SETTINGS === 'undefined' || !SHIELDVAULT_SETTINGS) return false;
    return SHIELDVAULT_SETTINGS.experimentalContextualGuard === true;
  }

  function hasFieldBypass(el, text) {
    if (!el) return false;
    const entry = fieldBypasses.get(el);
    if (!entry) return false;
    if (entry.expiresAt <= Date.now()) {
      fieldBypasses.delete(el);
      return false;
    }
    return entry.hash === contract.fingerprintText(text);
  }

  function setFieldBypass(el, text) {
    if (!el) return;
    fieldBypasses.set(el, {
      hash: contract.fingerprintText(text),
      expiresAt: Date.now() + CONTEXTUAL_BYPASS_WINDOW_MS,
    });
  }

  function fileSetFingerprint(names) {
    return contract.fingerprintText([...names].map((n) => String(n).toLowerCase()).sort().join('|'));
  }

  function hasFileBypass(names) {
    const fp = fileSetFingerprint(names);
    const expiresAt = fileBypassHashes.get(fp);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      fileBypassHashes.delete(fp);
      return false;
    }
    return true;
  }

  function setFileBypass(names) {
    fileBypassHashes.set(fileSetFingerprint(names), Date.now() + FILE_BYPASS_WINDOW_MS);
  }

  function hasLayer1HardMatch(text) {
    const matches = detectSecretMatches(text) || [];
    return matches.some((m) => m && !m.soft);
  }

  function isUsableEditable(el) {
    return Boolean(el && el.isConnected && typeof getValue(el) === 'string');
  }

  function rememberEditable(target) {
    const el = resolveEditable(target);
    if (el) lastEditable = el;
    return el;
  }

  function submissionEditable(trigger) {
    const active = getActiveEditable();
    if (isUsableEditable(active)) return active;
    const form = trigger && typeof trigger.closest === 'function' ? trigger.closest('form') : null;
    if (form && isUsableEditable(lastEditable) && form.contains(lastEditable)) {
      return lastEditable;
    }
    if (form && typeof form.querySelectorAll === 'function') {
      const candidates = form.querySelectorAll(
        'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]'
      );
      for (const candidate of candidates) {
        const el = resolveEditable(candidate);
        if (isUsableEditable(el) && getValue(el).trim()) return el;
      }
    }
    return isUsableEditable(lastEditable) ? lastEditable : null;
  }

  function controlLabel(control) {
    return [
      control.getAttribute && control.getAttribute('aria-label'),
      control.getAttribute && control.getAttribute('title'),
      control.getAttribute && control.getAttribute('name'),
      control.value,
      control.textContent,
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function controlTestId(control) {
    return [
      control.getAttribute && control.getAttribute('data-testid'),
      control.getAttribute && control.getAttribute('data-test'),
      control.getAttribute && control.getAttribute('data-cy'),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }

  function resolveSubmitControl(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const control = target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
    if (!control) return null;
    if (control.disabled || control.getAttribute('aria-disabled') === 'true') return null;

    const tag = String(control.tagName || '').toUpperCase();
    const type = String(control.getAttribute('type') || '').toLowerCase();
    if (type === 'submit') return control;
    if (tag === 'BUTTON' && !type && control.closest('form')) return control;
    if (/(?:^|[-_\s])(send|submit|post|reply|publish|comment|ask)(?:$|[-_\s])/i.test(controlTestId(control))) {
      return control;
    }
    if (/\b(send|submit|post|reply|publish|comment|ask)\b/i.test(controlLabel(control))) {
      return control;
    }
    return null;
  }

  function safeProofLabels(findings) {
    const labels = [];
    for (const f of findings) {
      if (f.category === contract.CATEGORIES.SENSITIVE_FILE) {
        labels.push('Sensitive file upload');
      } else if (f.category === contract.CATEGORIES.CUSTOM_RULE) {
        labels.push('Custom protection rule');
      } else {
        labels.push(String(f.label || f.category || 'Contextual protection').slice(0, 60));
      }
    }
    return [...new Set(labels)];
  }

  function showContextualModal(options) {
    const { el, text, merged, vector, fileNames } = options;
    if (!document.body) return;
    const mounted = createIsolatedOverlayHost('shieldvault-contextual-modal', 'center');
    if (!mounted) return;
    const { host, root } = mounted;

    const glass = typeof svGlassStyles === 'function' ? svGlassStyles('#4c6fff') : ['background:#fff;border:1px solid #4c6fff'];
    const accent = typeof surfaceAccentColor === 'function' ? surfaceAccentColor() : '#4c6fff';
    const surface = typeof currentSurfaceName === 'function' ? currentSurfaceName() : 'this site';

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.style.cssText = [
      'border-radius:12px',
      'box-sizing:border-box',
      ...glass,
      'color:#111827',
      'padding:20px 22px',
      'max-width:440px',
      'width:92vw',
      'font-family:system-ui,-apple-system,sans-serif',
      'font-size:14px',
      'line-height:1.5',
    ].join(';');

    const title = document.createElement('div');
    title.style.cssText = `font-size:16px;font-weight:700;margin-bottom:6px;color:${accent}`;
    title.textContent = fileNames && fileNames.length
      ? 'ShieldVault Pro — Sensitive File Blocked'
      : 'ShieldVault Pro — Contextual Protection';
    modal.appendChild(title);

    const lead = document.createElement('p');
    lead.style.cssText = 'margin:0 0 10px;color:#374151;font-size:13px';
    lead.textContent = fileNames && fileNames.length
      ? `Blocked before attaching to ${surface}. File inspection ran 100% locally.`
      : `Contextual protection paused this ${vector} before it leaves ${surface} (100% on-device):`;
    modal.appendChild(lead);

    const list = document.createElement('ul');
    list.style.cssText = 'margin:0 0 12px;padding-left:18px;color:#1f2937;font-size:13px';
    for (const f of merged.findings.slice(0, 4)) {
      const li = document.createElement('li');
      li.style.margin = '5px 0';
      const strong = document.createElement('div');
      strong.style.cssText = 'font-weight:600;color:#92400e';
      strong.textContent = f.label;
      const desc = document.createElement('div');
      desc.style.cssText = 'font-size:12px;color:#4b5563';
      desc.textContent = f.explanation;
      li.appendChild(strong);
      li.appendChild(desc);
      list.appendChild(li);
    }
    modal.appendChild(list);

    const note = document.createElement('p');
    note.style.cssText = 'margin:0 0 14px;color:#6b7280;font-size:12px';
    note.textContent = 'No content was transmitted or saved. Redact sensitive spans, edit your draft, or allow this exact item once.';
    modal.appendChild(note);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap';

    const canRedact = Boolean(el && typeof text === 'string' && Array.isArray(merged.spans) && merged.spans.length > 0 && vector !== 'paste' && vector !== 'drop');
    let redactBtn = null;
    if (canRedact) {
      redactBtn = document.createElement('button');
      redactBtn.type = 'button';
      redactBtn.id = 'sv-ctx-redact-btn';
      redactBtn.style.cssText = `padding:8px 12px;border-radius:7px;border:none;background:${accent};color:#fff;font-size:13px;font-weight:600;cursor:pointer`;
      redactBtn.textContent = 'Redact sensitive details';
      actions.appendChild(redactBtn);
    }

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.id = 'sv-ctx-edit-btn';
    editBtn.style.cssText = 'padding:8px 12px;border-radius:7px;border:1px solid #d1d5db;background:transparent;color:#111827;font-size:13px;cursor:pointer';
    editBtn.textContent = fileNames && fileNames.length ? 'Keep blocked' : 'Edit draft';
    actions.appendChild(editBtn);

    const allowBtn = document.createElement('button');
    allowBtn.type = 'button';
    allowBtn.id = 'sv-ctx-allow-btn';
    allowBtn.style.cssText = 'padding:8px 12px;border-radius:7px;border:1px solid #d1d5db;background:#f3f4f6;color:#111827;font-size:13px;font-weight:600;cursor:pointer';
    allowBtn.textContent = fileNames && fileNames.length ? 'Allow next upload once' : 'Allow once';
    actions.appendChild(allowBtn);

    modal.appendChild(actions);
    root.appendChild(modal);

    function close() {
      host.remove();
      document.removeEventListener('keydown', onEscape, true);
    }

    function onEscape(e) {
      if (e.key !== 'Escape' || e.isTrusted !== true) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      close();
      if (el && typeof el.focus === 'function') el.focus();
    }
    document.addEventListener('keydown', onEscape, true);

    if (redactBtn) {
      redactBtn.addEventListener('click', (ev) => {
        if (!isTrustedOverlayAction(ev, host, redactBtn)) return;
        const current = getValue(el);
        if (current === text) {
          setValue(el, contract.applySpanRedactions(text, merged.spans));
        }
        close();
        if (typeof el.focus === 'function') el.focus();
      });
    }

    editBtn.addEventListener('click', (ev) => {
      if (!isTrustedOverlayAction(ev, host, editBtn)) return;
      close();
      if (el && typeof el.focus === 'function') el.focus();
    });

    allowBtn.addEventListener('click', (ev) => {
      if (!isTrustedOverlayAction(ev, host, allowBtn)) return;
      if (fileNames && fileNames.length) {
        setFileBypass(fileNames);
      } else if (el && typeof text === 'string') {
        setFieldBypass(el, text);
      }
      close();
      if (el && typeof el.focus === 'function') el.focus();
    });
  }

  function showInlineReviewBadge(el, text, merged) {
    if (!document.body) return;
    const mounted = createIsolatedOverlayHost('shieldvault-contextual-review', 'corner');
    if (!mounted) return;
    const { host, root } = mounted;

    const glass = typeof svGlassStyles === 'function' ? svGlassStyles('#f4b740') : ['background:#fff;border:1px solid #f4b740'];
    const card = document.createElement('div');
    card.setAttribute('role', 'status');
    card.style.cssText = [
      'border-radius:10px',
      'box-sizing:border-box',
      ...glass,
      'color:#111827',
      'padding:12px 14px',
      'max-width:340px',
      'font-family:system-ui,-apple-system,sans-serif',
      'font-size:12px',
      'line-height:1.45',
    ].join(';');

    const head = document.createElement('div');
    head.style.cssText = 'font-weight:700;color:#92400e;margin-bottom:4px';
    head.textContent = 'ShieldVault Pro — Review Suggested';
    card.appendChild(head);

    const body = document.createElement('div');
    body.style.cssText = 'color:#374151;margin-bottom:8px';
    body.textContent = merged.findings[0] ? merged.findings[0].explanation : 'Possible sensitive context detected locally.';
    card.appendChild(body);

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end';

    if (el && Array.isArray(merged.spans) && merged.spans.length > 0) {
      const redactBtn = document.createElement('button');
      redactBtn.type = 'button';
      redactBtn.id = 'sv-ctx-inline-redact';
      redactBtn.style.cssText = 'padding:5px 10px;border-radius:6px;border:none;background:#4c6fff;color:#fff;font-size:11px;font-weight:600;cursor:pointer';
      redactBtn.textContent = 'Redact';
      redactBtn.addEventListener('click', (ev) => {
        if (!isTrustedOverlayAction(ev, host, redactBtn)) return;
        if (getValue(el) === text) {
          setValue(el, contract.applySpanRedactions(text, merged.spans));
        }
        host.remove();
      });
      row.appendChild(redactBtn);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.id = 'sv-ctx-inline-dismiss';
    dismissBtn.style.cssText = 'padding:5px 10px;border-radius:6px;border:1px solid #d1d5db;background:transparent;color:#374151;font-size:11px;cursor:pointer';
    dismissBtn.textContent = 'Dismiss';
    dismissBtn.addEventListener('click', (ev) => {
      if (!isTrustedOverlayAction(ev, host, dismissBtn)) return;
      host.remove();
    });
    row.appendChild(dismissBtn);

    card.appendChild(row);
    root.appendChild(card);
  }

  function inspectContextualText(text, el, vector, event) {
    if (!isContextualActive()) return false;
    if (event && event.defaultPrevented) return false;
    if (typeof text !== 'string' || !text.trim()) return false;

    // Layer 1 supremacy: if Layer 1 has a deterministic hard match, yield immediately.
    if (hasLayer1HardMatch(text)) return false;

    if (
      !contract.shouldRunContextualAnalysis(
        text,
        { hardBlocked: false },
        {
          isPro: true,
          experimentalContextualGuard: true,
          customRules,
        }
      )
    ) {
      return false;
    }

    if (el && hasFieldBypass(el, text)) return false;

    const l15 = structural.analyzeStructural(text, { customRules });
    const merged = contract.mergeLayeredVerdict({
      layer1Result: { hardBlocked: false, detectors: [] },
      layer15Result: l15,
    });

    if (merged.action === 'pre_send_gate') {
      if (event && typeof event.preventDefault === 'function') {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      showContextualModal({ el, text, merged, vector });
      if (typeof notifyBackground === 'function') {
        notifyBackground(safeProofLabels(merged.findings), vector, 'contextual');
      }
      return true;
    }

    if (merged.action === 'inline_review') {
      showInlineReviewBadge(el, text, merged);
      return false;
    }

    return false;
  }

  function inspectSensitiveFiles(fileList, vector, event, inputEl) {
    if (!isContextualActive()) return false;
    if (event && event.defaultPrevented) return false;
    if (!fileList || !fileList.length) return false;

    const names = [];
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (f && typeof f.name === 'string' && f.name.trim()) {
        names.push(f.name.trim());
      }
    }
    if (names.length === 0) return false;
    if (hasFileBypass(names)) return false;

    const l15 = structural.analyzeStructural('', { fileNames: names });
    if (!l15.findings.length) return false;

    const merged = contract.mergeLayeredVerdict({
      layer1Result: { hardBlocked: false, detectors: [] },
      layer15Result: l15,
    });

    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    if (inputEl) {
      try {
        inputEl.value = '';
      } catch (_) {}
    }

    showContextualModal({
      el: null,
      text: '',
      merged,
      vector,
      fileNames: names,
    });

    if (typeof notifyBackground === 'function') {
      notifyBackground(safeProofLabels(merged.findings), vector, 'contextual');
    }
    return true;
  }

  // Track active composer across focus shifts to submit controls.
  document.addEventListener('focusin', (e) => rememberEditable(e.target), true);
  document.addEventListener('input', (e) => rememberEditable(e.target), true);

  document.addEventListener(
    'paste',
    (e) => {
      rememberEditable(e.target);
      const pasted = (e.clipboardData || window.clipboardData)?.getData('text') || '';
      if (!pasted) return;
      const el = resolveEditable(e.target) || getActiveEditable();
      inspectContextualText(pasted, el, 'paste', e);
    },
    true
  );

  document.addEventListener(
    'drop',
    (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length > 0) {
        if (inspectSensitiveFiles(files, 'file-drop', e, null)) return;
      }
      const dropped = e.dataTransfer ? e.dataTransfer.getData('text') : '';
      if (!dropped) return;
      const el = resolveEditable(e.target) || getActiveEditable();
      inspectContextualText(dropped, el, 'drop', e);
    },
    true
  );

  document.addEventListener(
    'change',
    (e) => {
      const target = e.target;
      if (!target || String(target.tagName || '').toUpperCase() !== 'INPUT') return;
      if (String(target.type || target.getAttribute?.('type') || '').toLowerCase() !== 'file') return;
      if (target.files && target.files.length > 0) {
        inspectSensitiveFiles(target.files, 'file-upload', e, target);
      }
    },
    true
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      const el = getActiveEditable();
      if (!el) return;
      const value = getValue(el);
      if (!value) return;
      inspectContextualText(value, el, 'submit', e);
    },
    true
  );

  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target && String(e.target.tagName || '').toUpperCase() === 'FORM' ? e.target : null;
      const el = submissionEditable(e.submitter || form);
      if (!el) return;
      inspectContextualText(getValue(el), el, 'submit', e);
    },
    true
  );

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (typeof e.button === 'number' && e.button !== 0) return;
      const control = resolveSubmitControl(e.target);
      if (!control) return;
      const el = submissionEditable(control);
      if (!el) return;
      if (inspectContextualText(getValue(el), el, 'submit', e)) {
        recentPointerBlock = { control, at: Date.now() };
      }
    },
    true
  );

  document.addEventListener(
    'click',
    (e) => {
      const control = resolveSubmitControl(e.target);
      if (!control) return;
      if (
        recentPointerBlock &&
        recentPointerBlock.control === control &&
        Date.now() - recentPointerBlock.at <= POINTER_CLICK_SUPPRESS_MS
      ) {
        recentPointerBlock = null;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      recentPointerBlock = null;
      const el = submissionEditable(control);
      if (!el) return;
      inspectContextualText(getValue(el), el, 'submit', e);
    },
    true
  );
})();
