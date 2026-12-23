// ShieldVault catch guidance — explanation layer only.
// Exposes local deterministic guidance metadata for content-script.js to render
// inside the isolated closed Shadow DOM hard-block card.
// Detector names/categories are used; matched secret values are never shown or stored.
(() => {
  function normalize(names) {
    return (Array.isArray(names) ? names : []).map((name) => String(name || "").toLowerCase());
  }

  function includesAny(names, needles) {
    return needles.some((needle) => names.some((name) => name.includes(needle)));
  }

  function guidanceFor(detectorNames) {
    const names = normalize(detectorNames);

    if (includesAny(names, ["mongodb url", "postgresql url", "mysql url"])) {
      return {
        title: "Database credential detected",
        detailParts: [
          { text: "This connection link contains a " },
          { text: "username", danger: true },
          { text: " and " },
          { text: "password", danger: true },
          { text: " that may grant access to a database." },
        ],
        next: "Don’t share this connection link as-is. Use a version with the credentials removed or redacted. If it may already have been shared, rotate the database credential.",
      };
    }

    if (includesAny(names, ["redis url"])) {
      return {
        title: "Database credential detected",
        detailParts: [{ text: "This Redis connection link contains authentication details that may grant access to a database." }],
        next: "Don’t share this connection link as-is. Use a version with the authentication details removed or redacted. If it may already have been shared, rotate the Redis credential.",
      };
    }

    if (includesAny(names, ["recovery phrase mention"])) {
      return {
        title: "Recovery phrase mentioned",
        detailParts: [{ text: "This text refers to a recovery or seed phrase, but ShieldVault has not verified that recovery words are present." }],
        next: "Review the surrounding text. If it includes actual recovery words, remove them before sharing.",
      };
    }

    if (includesAny(names, ["private key"])) {
      return {
        title: "Private key detected",
        detailParts: [{ text: "This text may provide direct access to an account, wallet, or protected system." }],
        next: "Don’t share it. If it may already have been exposed, replace or revoke the credential before using it again.",
      };
    }

    if (includesAny(names, ["api key", "token", "pat", "webhook", "bearer", "basic auth", "service account", "connection string"])) {
      return {
        title: includesAny(names, ["token", "pat", "bearer"]) ? "Authentication token detected" : "API credential detected",
        detailParts: [{ text: "This text contains a credential that may authorize access to a service or account." }],
        next: "Remove or redact the credential before sharing. If it may already have been exposed, revoke or rotate it at the provider.",
      };
    }

    if (includesAny(names, ["password-like", "password"])) {
      return {
        title: "Password detected",
        detailParts: [{ text: "This text appears to contain a password that could grant account or system access." }],
        next: "Remove the password before sharing. If it may already have been exposed, change it anywhere it is still in use.",
      };
    }

    if (includesAny(names, ["credit card", "card number", "iban", "bank account"])) {
      return {
        title: "Financial information detected",
        detailParts: [{ text: "This text contains financial information that should not be shared unnecessarily." }],
        next: "Remove or redact the financial details before continuing.",
      };
    }

    if (includesAny(names, ["private personal info", "client/customer data"])) {
      return {
        title: includesAny(names, ["client/customer data"]) ? "Confidential client data detected" : "Private information detected",
        detailParts: [{ text: "This text may contain sensitive personal or confidential information." }],
        next: "Review the content and redact the sensitive fields before sharing.",
      };
    }

    return {
      title: "Sensitive credential detected",
      detailParts: [{ text: "ShieldVault found text that may grant access to an account, service, or protected resource." }],
      next: "Review the detected type before sharing. Remove or redact the credential if it is not meant to leave your device.",
    };
  }

  window.ShieldVaultCatchGuidance = {
    guidanceFor,
  };
})();
