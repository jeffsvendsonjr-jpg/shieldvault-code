// ShieldVault Layer 2B — Chrome Built-in AI (LanguageModel / Gemini Nano) Adapter
// Optional progressive enhancement for eligible Chrome 138+ desktop devices.
// Enforces:
//   - Zero external network transmission of user text
//   - Strict JSON Schema output (responseConstraint)
//   - Hard AbortSignal timeout (default 2,500 ms)
//   - Randomized boundary delimiter + verbatim quote validation (prompt-injection hardening)
//   - Graceful degradation on unsupported hardware, download-pending, or runtime errors

(function (root, factory) {
  let contract = root.ShieldVaultContextualContract;
  if (!contract && typeof require === 'function') {
    contract = require('./analyzer-contract.js');
  }
  const api = factory(contract);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.ShieldVaultChromeAiAdapter = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (contract) {
  'use strict';

  const {
    GENERATIVE_RESPONSE_SCHEMA,
    buildUntrustedPromptPayload,
    validateGenerativeVerdict,
  } = contract;

  const DEFAULT_TIMEOUT_MS = 2500;
  const LANGUAGE_OPTIONS = Object.freeze({
    expectedInputs: [{ type: 'text', languages: ['en'] }],
    expectedOutputs: [{ type: 'text', languages: ['en'] }],
  });

  function resolveLanguageModelApi(customApi) {
    if (customApi) return customApi;
    if (typeof globalThis !== 'undefined' && globalThis.LanguageModel) {
      return globalThis.LanguageModel;
    }
    return null;
  }

  async function checkAvailability(options) {
    const opts = options || {};
    const api = resolveLanguageModelApi(opts.languageModelApi);
    if (!api || typeof api.availability !== 'function') {
      return {
        supported: false,
        availability: 'unavailable',
        reason: 'Chrome Built-in AI LanguageModel API is not present in this browser/context.',
      };
    }
    try {
      const status = await api.availability(LANGUAGE_OPTIONS);
      return {
        supported: status !== 'unavailable',
        availability: String(status || 'unavailable'),
        reason:
          status === 'available'
            ? 'On-device Gemini Nano is ready.'
            : status === 'downloadable'
              ? 'Device eligible; model download requires user gesture.'
              : status === 'downloading'
                ? 'On-device model is currently downloading.'
                : 'Device does not meet Chrome Built-in AI requirements (>=22 GB free disk + >4 GB VRAM or >=16 GB RAM / 4+ cores).',
      };
    } catch (err) {
      return {
        supported: false,
        availability: 'error',
        reason: err && err.message ? err.message : 'availability check failed',
      };
    }
  }

  function createChromeAiAnalyzer(options) {
    const opts = options || {};
    const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const api = resolveLanguageModelApi(opts.languageModelApi);
    let baseSession = null;

    async function ensureBaseSession(onProgress) {
      if (baseSession) return baseSession;
      if (!api || typeof api.create !== 'function') {
        throw new Error('LanguageModel API unavailable');
      }
      const { systemPrompt } = buildUntrustedPromptPayload('', 'SV_TEMPLATE');
      const createOpts = {
        ...LANGUAGE_OPTIONS,
        initialPrompts: [{ role: 'system', content: systemPrompt }],
      };
      if (typeof api.params === 'function') {
        try {
          const params = await api.params();
          if (params && typeof params.defaultTopK === 'number') {
            createOpts.temperature = 0;
            createOpts.topK = 1;
          }
        } catch (_) {
          // Use browser defaults if params() is unavailable
        }
      }
      if (typeof onProgress === 'function') {
        createOpts.monitor = (m) => {
          m.addEventListener('downloadprogress', (e) => {
            onProgress(typeof e.loaded === 'number' ? e.loaded : 0);
          });
        };
      }
      baseSession = await api.create(createOpts);
      return baseSession;
    }

    async function analyze(text, callOptions) {
      const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const cOpts = callOptions || {};
      const limitMs = typeof cOpts.timeoutMs === 'number' ? cOpts.timeoutMs : timeoutMs;

      const avail = await checkAvailability({ languageModelApi: api });
      if (avail.availability !== 'available' && !cOpts.allowDownload) {
        return {
          status: avail.availability,
          engine: 'layer2b-chrome-ai',
          latencyMs: 0,
          findings: [],
          reason: avail.reason,
        };
      }

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      let timer = null;
      let timedOut = false;
      let workerSession = null;

      try {
        const parent = await ensureBaseSession(cOpts.onDownloadProgress);
        // Isolate every classification into a fresh cloned session so no earlier
        // untrusted user draft can leak context or poison the next classification.
        if (typeof parent.clone === 'function') {
          workerSession = await parent.clone(controller ? { signal: controller.signal } : undefined);
        } else {
          workerSession = parent;
        }

        const { userPrompt } = buildUntrustedPromptPayload(text);
        const promptPromise = workerSession.prompt(userPrompt, {
          responseConstraint: GENERATIVE_RESPONSE_SCHEMA,
          ...(controller ? { signal: controller.signal } : {}),
        });

        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            if (controller) controller.abort();
            reject(new Error('chrome_ai_timeout'));
          }, limitMs);
        });

        const rawOutput = await Promise.race([promptPromise, timeoutPromise]);
        const validated = validateGenerativeVerdict(rawOutput, text);
        const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

        if (!validated.ok) {
          return {
            status: 'invalid_output',
            engine: 'layer2b-chrome-ai',
            latencyMs: Math.max(0, endMs - startMs),
            findings: [],
            reason: validated.error,
          };
        }

        return {
          status: 'ok',
          engine: 'layer2b-chrome-ai',
          latencyMs: Math.max(0, endMs - startMs),
          risk: validated.risk,
          categories: validated.categories,
          explanation: validated.explanation,
          findings: validated.findings,
        };
      } catch (err) {
        const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        return {
          status: timedOut ? 'timeout' : 'error',
          engine: 'layer2b-chrome-ai',
          latencyMs: Math.max(0, endMs - startMs),
          findings: [],
          reason: err && err.message ? err.message : 'chrome_ai_failed',
        };
      } finally {
        if (timer) clearTimeout(timer);
        if (workerSession && workerSession !== baseSession && typeof workerSession.destroy === 'function') {
          try {
            workerSession.destroy();
          } catch (_) {}
        }
      }
    }

    function destroy() {
      if (baseSession && typeof baseSession.destroy === 'function') {
        try {
          baseSession.destroy();
        } catch (_) {}
      }
      baseSession = null;
    }

    return {
      engine: 'layer2b-chrome-ai',
      checkAvailability: () => checkAvailability({ languageModelApi: api }),
      analyze,
      destroy,
    };
  }

  return {
    DEFAULT_TIMEOUT_MS,
    checkAvailability,
    createChromeAiAnalyzer,
  };
});
