(function () {
  'use strict';

  const SETTINGS_KEY = 'shieldvaultSettings';
  const DEFAULTS = {
    secretGuard: true,
    tokenGuard: true,
    passwordGuard: true,
    recoveryPhraseGuard: true,
    privateInfoGuard: true,
    clientDataGuard: true,
    largePasteGuard: true,
    screenshotReviewGuard: false,
    reputationGuard: false,
    lateNightPostAlert: false,
    emotionalPostWarning: false,
    soundOnBlock: false,
    catchSoundChoice: 'standard',
    emailReviewGuard: false,
    phoneReviewGuard: false,
    experimentalContextualGuard: false,
  };

  const ids = Object.keys(DEFAULTS).filter((id) => typeof DEFAULTS[id] === 'boolean');
  const savedMsg = document.getElementById('saved-msg');
  const soundChoice = document.getElementById('catchSoundChoice');
  const previewSound = document.getElementById('previewCatchSound');
  let isPro = false;
  let currentSettings = { ...DEFAULTS };

  function loadProStatus() {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage({ type: 'SHIELDVAULT_GET_ENTITLEMENT' }, function (response) {
          if (chrome.runtime.lastError) return resolve(false);
          resolve(Boolean(response && response.isPro === true));
        });
      } catch (_) {
        resolve(false);
      }
    });
  }

  function refreshProUI(state) {
    const upsell = document.getElementById('pro-upsell');
    if (upsell) upsell.style.display = isPro ? 'none' : '';
    const repNote = document.getElementById('reputation-pro-note');
    if (repNote) {
      const wantsReputation = state.reputationGuard || state.lateNightPostAlert || state.emotionalPostWarning;
      repNote.classList.toggle('show', !isPro && wantsReputation);
    }
    const ctxNote = document.getElementById('contextual-pro-note');
    if (ctxNote) {
      ctxNote.classList.toggle('show', !isPro && Boolean(state.experimentalContextualGuard));
    }
  }

  // ── Local Custom Protection Rules (stored in chrome.storage.local only) ───
  const CUSTOM_RULES_KEY = 'shieldvaultCustomRules';
  const MAX_CUSTOM_RULES = 50;
  let customRules = [];

  function showRuleError(msg) {
    const errEl = document.getElementById('custom-rule-error');
    if (!errEl) return;
    if (!msg) {
      errEl.textContent = '';
      errEl.style.display = 'none';
      return;
    }
    errEl.textContent = msg;
    errEl.style.display = 'block';
  }

  function renderCustomRules() {
    const listEl = document.getElementById('custom-rules-list');
    if (!listEl) return;
    listEl.textContent = '';
    for (const rule of customRules) {
      const li = document.createElement('li');
      const left = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = rule.label;
      const meta = document.createElement('span');
      meta.className = 'rule-meta';
      meta.textContent = `[${rule.mode}] ${rule.pattern}`;
      left.appendChild(strong);
      left.appendChild(meta);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'rule-del';
      delBtn.textContent = 'Remove';
      delBtn.addEventListener('click', async function () {
        customRules = customRules.filter((r) => r.id !== rule.id);
        await chrome.storage.local.set({ [CUSTOM_RULES_KEY]: customRules });
        renderCustomRules();
        showSaved();
      });

      li.appendChild(left);
      li.appendChild(delBtn);
      listEl.appendChild(li);
    }
  }

  async function loadCustomRules() {
    const data = await chrome.storage.local.get([CUSTOM_RULES_KEY]);
    const raw = data && Array.isArray(data[CUSTOM_RULES_KEY]) ? data[CUSTOM_RULES_KEY] : [];
    customRules = raw
      .filter((r) => r && typeof r.pattern === 'string' && r.pattern.trim().length >= 2)
      .slice(0, MAX_CUSTOM_RULES);
    renderCustomRules();
  }

  function wireCustomRulesForm() {
    const addBtn = document.getElementById('add-custom-rule');
    const labelInput = document.getElementById('custom-rule-label');
    const patternInput = document.getElementById('custom-rule-pattern');
    const modeSelect = document.getElementById('custom-rule-mode');
    if (!addBtn || !labelInput || !patternInput || !modeSelect) return;

    addBtn.addEventListener('click', async function () {
      showRuleError('');
      const pattern = patternInput.value.trim();
      const label = (labelInput.value.trim() || pattern).slice(0, 80);
      const mode = modeSelect.value === 'regex' ? 'regex' : 'term';

      if (pattern.length < 2) {
        showRuleError('Pattern must be at least 2 characters.');
        return;
      }
      if (customRules.length >= MAX_CUSTOM_RULES) {
        showRuleError(`Maximum of ${MAX_CUSTOM_RULES} local rules reached.`);
        return;
      }
      if (mode === 'regex') {
        if (/\([^)]*[+*][^)]*\)[+*]/.test(pattern)) {
          showRuleError('Nested quantifiers are not allowed for safety.');
          return;
        }
        try {
          new RegExp(pattern, 'gi');
        } catch (_) {
          showRuleError('Invalid regular expression syntax.');
          return;
        }
      }

      customRules.push({
        id: 'rule_' + Date.now() + '_' + Math.random().toString(16).slice(2, 8),
        label,
        mode,
        pattern: pattern.slice(0, 160),
        severity: 'HIGH',
        enabled: true,
      });
      await chrome.storage.local.set({ [CUSTOM_RULES_KEY]: customRules });
      labelInput.value = '';
      patternInput.value = '';
      renderCustomRules();
      showSaved();
    });
  }

  function merged(raw) {
    return { ...DEFAULTS, ...(raw || {}) };
  }

  function showSaved() {
    savedMsg.classList.add('show');
    setTimeout(function () {
      savedMsg.classList.remove('show');
    }, 1100);
  }

  async function save(state) {
    currentSettings = state;
    await chrome.storage.local.set({ [SETTINGS_KEY]: state });
    showSaved();
  }

  async function load() {
    const data = await chrome.storage.local.get([SETTINGS_KEY]);
    const state = merged(data && data[SETTINGS_KEY]);
    currentSettings = state;

    ids.forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(state[id]);
    });
    soundChoice.value = window.ShieldVaultCatchAudio
      ? window.ShieldVaultCatchAudio.normalize(state.catchSoundChoice)
      : 'standard';

    return state;
  }

  chrome.runtime.onMessage.addListener(function (message) {
    if (!message || message.type !== 'SHIELDVAULT_ENTITLEMENT_CHANGED') return;
    isPro = message.isPro === true;
    refreshProUI(currentSettings);
  });

  function collectState() {
    const state = {};
    ids.forEach(function (id) {
      const el = document.getElementById(id);
      state[id] = el ? Boolean(el.checked) : Boolean(currentSettings[id]);
    });
    state.catchSoundChoice = soundChoice.value;

    if (!state.reputationGuard) {
      state.lateNightPostAlert = false;
      state.emotionalPostWarning = false;
      document.getElementById('lateNightPostAlert').checked = false;
      document.getElementById('emotionalPostWarning').checked = false;
    }

    if (state.lateNightPostAlert || state.emotionalPostWarning) {
      state.reputationGuard = true;
      document.getElementById('reputationGuard').checked = true;
    }

    return state;
  }

  wireCustomRulesForm();

  Promise.all([load(), loadProStatus(), loadCustomRules()]).then(function (results) {
    const state = results[0];
    isPro = results[1];
    refreshProUI(state);

    ids.forEach(function (id) {
      const element = document.getElementById(id);
      if (!element) return;
      element.addEventListener('change', async function () {
        if (id === 'reputationGuard' && !document.getElementById('reputationGuard').checked) {
          document.getElementById('lateNightPostAlert').checked = false;
          document.getElementById('emotionalPostWarning').checked = false;
        }
        const updated = collectState();
        refreshProUI(updated);
        await save(updated);
      });
    });

    soundChoice.addEventListener('change', async function () {
      const updated = collectState();
      refreshProUI(updated);
      await save(updated);
    });

    previewSound.addEventListener('click', function () {
      if (window.ShieldVaultCatchAudio) window.ShieldVaultCatchAudio.play(soundChoice.value);
    });
  }).catch(function () {
    ids.forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(DEFAULTS[id]);
    });
    soundChoice.value = 'standard';
  });
})();
