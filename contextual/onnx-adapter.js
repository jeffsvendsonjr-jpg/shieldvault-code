// ShieldVault Layer 2A — Local Discriminative ONNX Runtime Web Adapter Contract
// Designed for chrome.offscreen (WASM / WebGPU) with:
//   - Local bundled ort runtime assets only (chrome.runtime.getURL('vendor/ort/'))
//   - SHA-256 weight integrity verification before loading cached ONNX models
//   - Hard inference timeout (default 500 ms) + automatic idle unload
//   - Prompt-injection immunity (discriminative encoder/NER produces labels & spans only)
//
// In Milestone 1, no model weights are bundled in the extension ZIP yet; this adapter
// exposes the exact production contract, availability diagnostics, and pluggable runner
// slot so M1 tests and Phase 2 offscreen wiring share one stable interface.

(function (root, factory) {
  let contract = root.ShieldVaultContextualContract;
  if (!contract && typeof require === 'function') {
    contract = require('./analyzer-contract.js');
  }
  const api = factory(contract);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.ShieldVaultOnnxAdapter = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (contract) {
  'use strict';

  const { RISK_LEVELS, normalizeRisk } = contract;

  const DEFAULT_TIMEOUT_MS = 500;
  const DEFAULT_IDLE_UNLOAD_MS = 5 * 60 * 1000;

  async function sha256Hex(buffer) {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
      const digest = await crypto.subtle.digest('SHA-256', buffer);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    }
    if (typeof require === 'function') {
      const nodeCrypto = require('crypto');
      return nodeCrypto.createHash('sha256').update(Buffer.from(buffer)).digest('hex');
    }
    throw new Error('SHA-256 unavailable in this runtime');
  }

  async function verifyModelIntegrity(arrayBuffer, expectedSha256) {
    if (!expectedSha256 || typeof expectedSha256 !== 'string') {
      return { ok: false, reason: 'missing_expected_hash' };
    }
    const actual = await sha256Hex(arrayBuffer);
    const ok = actual.toLowerCase() === expectedSha256.trim().toLowerCase();
    return { ok, actual, expected: expectedSha256.trim().toLowerCase() };
  }

  // Ensures ONNX Runtime Web never fetches remote .wasm or .mjs binaries from CDNs,
  // preserving MV3 compliance and zero-network privacy guarantees.
  function resolveLocalOrtPaths(runtimeGetUrl) {
    if (typeof runtimeGetUrl === 'function') {
      return runtimeGetUrl('vendor/ort/');
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
      return chrome.runtime.getURL('vendor/ort/');
    }
    return './vendor/ort/';
  }

  function createOnnxAnalyzer(options) {
    const opts = options || {};
    const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const idleUnloadMs =
      typeof opts.idleUnloadMs === 'number' ? opts.idleUnloadMs : DEFAULT_IDLE_UNLOAD_MS;
    const runner = typeof opts.runner === 'function' ? opts.runner : null;
    const onUnload = typeof opts.onUnload === 'function' ? opts.onUnload : null;

    let idleTimer = null;

    function resetIdleTimer() {
      if (idleTimer) clearTimeout(idleTimer);
      if (idleUnloadMs > 0 && onUnload) {
        idleTimer = setTimeout(() => {
          idleTimer = null;
          try {
            onUnload();
          } catch (_) {}
        }, idleUnloadMs);
      }
    }

    async function checkAvailability() {
      if (!runner) {
        return {
          supported: false,
          availability: 'not_bundled',
          wasmPaths: resolveLocalOrtPaths(opts.getURL),
          reason:
            'Milestone 1 contract mode: INT8 ONNX model weights are not bundled yet. Select candidate model after M1 benchmark gate.',
        };
      }
      return {
        supported: true,
        availability: 'available',
        wasmPaths: resolveLocalOrtPaths(opts.getURL),
        reason: 'Local ONNX runner ready.',
      };
    }

    async function analyze(text, callOptions) {
      const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!runner) {
        return {
          status: 'not_bundled',
          engine: 'layer2a-onnx',
          latencyMs: 0,
          findings: [],
        };
      }

      const cOpts = callOptions || {};
      const limitMs = typeof cOpts.timeoutMs === 'number' ? cOpts.timeoutMs : timeoutMs;
      let timer = null;
      let timedOut = false;

      try {
        resetIdleTimer();
        const runPromise = Promise.resolve(runner(text, cOpts));
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error('onnx_timeout'));
          }, limitMs);
        });

        const rawFindings = await Promise.race([runPromise, timeoutPromise]);
        const findings = Array.isArray(rawFindings)
          ? rawFindings
              .filter((f) => f && typeof f === 'object')
              .map((f) => ({
                layer: 'layer2a-onnx',
                category: String(f.category || 'sensitive_entity_combo'),
                risk:
                  normalizeRisk(f.risk) === RISK_LEVELS.CRITICAL
                    ? RISK_LEVELS.HIGH
                    : normalizeRisk(f.risk),
                label: String(f.label || 'Local ML contextual match'),
                explanation: String(f.explanation || 'On-device classifier detected sensitive content.'),
                spans: Array.isArray(f.spans) ? f.spans : [],
                confidence: typeof f.confidence === 'number' ? f.confidence : 0.8,
              }))
          : [];

        const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        return {
          status: 'ok',
          engine: 'layer2a-onnx',
          latencyMs: Math.max(0, endMs - startMs),
          findings,
        };
      } catch (err) {
        const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        return {
          status: timedOut ? 'timeout' : 'error',
          engine: 'layer2a-onnx',
          latencyMs: Math.max(0, endMs - startMs),
          findings: [],
          reason: err && err.message ? err.message : 'onnx_failed',
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    function destroy() {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (onUnload) {
        try {
          onUnload();
        } catch (_) {}
      }
    }

    return {
      engine: 'layer2a-onnx',
      checkAvailability,
      analyze,
      destroy,
    };
  }

  return {
    DEFAULT_TIMEOUT_MS,
    DEFAULT_IDLE_UNLOAD_MS,
    sha256Hex,
    verifyModelIntegrity,
    resolveLocalOrtPaths,
    createOnnxAnalyzer,
  };
});
