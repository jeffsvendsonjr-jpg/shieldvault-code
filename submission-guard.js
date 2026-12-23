// ShieldVault submission guard — closes mouse/tap and native form-submit gaps.
// Runs after content-script.js and reuses its local-only detection pipeline.
(() => {
  if (
    typeof resolveEditable !== "function" ||
    typeof getActiveEditable !== "function" ||
    typeof getValue !== "function" ||
    typeof handleDetection !== "function"
  ) {
    return;
  }

  const TEXT_INPUT_TYPES = new Set(["", "text", "search", "email", "url", "tel", "password"]);

  let lastEditable = null;
  let blockedPointerControl = null;

  function isUsableEditable(el) {
    if (!el || !el.isConnected) return false;
    if (String(el.tagName || "").toUpperCase() === "INPUT") {
      const type = String(el.type || (el.getAttribute && el.getAttribute("type")) || "").toLowerCase();
      if (!TEXT_INPUT_TYPES.has(type)) return false;
    }
    return typeof getValue(el) === "string";
  }

  function rememberEditable(target) {
    const el = resolveEditable(target);
    if (isUsableEditable(el)) {
      lastEditable = el;
      return el;
    }
    return null;
  }

  function editablesInForm(form) {
    if (!form || typeof form.querySelectorAll !== "function") return [];

    const ordered = [];
    const seen = new Set();
    const pushIfPopulated = (el) => {
      if (!el || seen.has(el) || !isUsableEditable(el)) return;
      const value = getValue(el);
      if (!value || !value.trim()) return;
      seen.add(el);
      ordered.push(el);
    };

    const active = getActiveEditable();
    if (active && form.contains(active)) pushIfPopulated(active);
    if (lastEditable && form.contains(lastEditable)) pushIfPopulated(lastEditable);

    const candidates = form.querySelectorAll(
      'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="password"], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]'
    );
    for (const candidate of candidates) {
      pushIfPopulated(resolveEditable(candidate));
    }

    return ordered;
  }

  function submissionEditables(trigger) {
    // Resolve native form ownership first so submitting clean Form B never inspects
    // or redacts a focused/remembered draft belonging to unrelated Form A.
    const form = trigger && String(trigger.tagName || "").toUpperCase() === "FORM"
      ? trigger
      : trigger && typeof trigger.closest === "function"
        ? trigger.closest("form")
        : null;
    if (form) {
      return editablesInForm(form);
    }

    // Form-less SPA controls (e.g., chat composers without <form>): inspect the
    // active and most recently edited populated fields without duplicates.
    const ordered = [];
    const seen = new Set();
    for (const el of [getActiveEditable(), lastEditable]) {
      if (!el || seen.has(el) || !isUsableEditable(el)) continue;
      const value = getValue(el);
      if (!value || !value.trim()) continue;
      seen.add(el);
      ordered.push(el);
    }
    return ordered;
  }

  function controlLabel(control) {
    return [
      control.getAttribute && control.getAttribute("aria-label"),
      control.getAttribute && control.getAttribute("title"),
      control.getAttribute && control.getAttribute("name"),
      control.value,
      control.textContent,
    ]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function controlTestId(control) {
    return [
      control.getAttribute && control.getAttribute("data-testid"),
      control.getAttribute && control.getAttribute("data-test"),
      control.getAttribute && control.getAttribute("data-cy"),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
  }

  function resolveSubmitControl(target) {
    if (!target || typeof target.closest !== "function") return null;

    const control = target.closest('button, input[type="submit"], input[type="button"], [role="button"]');
    if (!control) return null;
    if (control.disabled || control.getAttribute("aria-disabled") === "true") return null;

    const tag = String(control.tagName || "").toUpperCase();
    const type = String(control.getAttribute("type") || "").toLowerCase();

    // Native submit controls are unambiguous. A <button> inside a form defaults
    // to submit when no type is declared, matching browser behavior.
    if (type === "submit") return control;
    if (tag === "BUTTON" && !type && control.closest("form")) return control;

    // Many SPA chat composers use icon-only buttons with stable test IDs.
    if (/(?:^|[-_\s])(send|submit|post|reply|publish|comment|ask)(?:$|[-_\s])/i.test(controlTestId(control))) {
      return control;
    }

    // SPA chat composers often use type="button" with only an accessible label.
    // Keep this intentionally conservative to avoid intercepting unrelated UI.
    if (/\b(send|submit|post|reply|publish|comment|ask)\b/i.test(controlLabel(control))) {
      return control;
    }

    return null;
  }

  function inspectSubmission(event, trigger) {
    const editables = submissionEditables(trigger);
    for (const el of editables) {
      const value = getValue(el);
      if (!value || !value.trim()) continue;
      if (handleDetection(value, el, "submit", event) === true) {
        return true;
      }
    }
    return false;
  }

  // Keep a field reference across the focus change that normally happens when
  // the user clicks a send button. No content is copied or stored here.
  document.addEventListener(
    "focusin",
    (event) => {
      rememberEditable(event.target);
    },
    true
  );

  document.addEventListener(
    "input",
    (event) => {
      rememberEditable(event.target);
    },
    true
  );

  document.addEventListener(
    "paste",
    (event) => {
      rememberEditable(event.target);
    },
    true
  );

  // Native forms can submit through buttons, Enter behavior implemented by the
  // page, or script-triggered requestSubmit(). Catch the final cancelable event.
  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target && String(event.target.tagName || "").toUpperCase() === "FORM"
        ? event.target
        : null;
      const trigger = form || event.submitter;
      inspectSubmission(event, trigger);
    },
    true
  );

  // Some SPAs trigger submission on pointerdown before click fires.
  // Track the exact pointer gesture rather than a fixed timeout so long holds
  // still suppress the paired click cleanly without double-logging proofs.
  document.addEventListener(
    "pointerdown",
    (event) => {
      blockedPointerControl = null;
      if (typeof event.button === "number" && event.button !== 0) return;
      const control = resolveSubmitControl(event.target);
      if (!control) return;
      if (inspectSubmission(event, control)) {
        blockedPointerControl = control;
      }
    },
    true
  );

  document.addEventListener(
    "pointercancel",
    () => {
      blockedPointerControl = null;
    },
    true
  );

  // Many AI/chat apps never emit a form submit. Their Send button is an SPA
  // click handler, so inspect it during capture before the page receives it.
  document.addEventListener(
    "click",
    (event) => {
      const control = resolveSubmitControl(event.target);
      if (!control) {
        blockedPointerControl = null;
        return;
      }

      if (blockedPointerControl && blockedPointerControl === control) {
        blockedPointerControl = null;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      blockedPointerControl = null;
      inspectSubmission(event, control);
    },
    true
  );
})();
