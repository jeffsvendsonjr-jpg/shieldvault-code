const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const contract = require(path.join(ROOT, 'contextual', 'analyzer-contract.js'));
const structural = require(path.join(ROOT, 'contextual', 'structural-engine.js'));
const chromeAi = require(path.join(ROOT, 'contextual', 'chrome-ai-adapter.js'));
const onnx = require(path.join(ROOT, 'contextual', 'onnx-adapter.js'));
const { CASES } = require(path.join(ROOT, 'tests', 'contextual-benchmark', 'corpus.js'));
const { runBenchmark } = require(path.join(ROOT, 'tests', 'contextual-benchmark', 'run-benchmark.js'));

test('experimentalContextualGuard defaults to false across background, content-script, and settings', () => {
  for (const file of ['background.js', 'content-script.js', 'settings.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.match(src, /experimentalContextualGuard:\s*false/, `${file} must default experimentalContextualGuard to false`);
  }
});

test('shouldRunContextualAnalysis enforces flag=true, Pro tier, and Layer 1 bypass rules', () => {
  const sample = 'Under NDA with Northwind Holdings: acquisition price is $14.5M.';
  assert.equal(
    contract.shouldRunContextualAnalysis(sample, { hardBlocked: false }, { isPro: true, experimentalContextualGuard: false }),
    false,
  );
  assert.equal(
    contract.shouldRunContextualAnalysis(sample, { hardBlocked: false }, { isPro: false, experimentalContextualGuard: true }),
    false,
  );
  assert.equal(
    contract.shouldRunContextualAnalysis(sample, { hardBlocked: true }, { isPro: true, experimentalContextualGuard: true }),
    false,
  );
  assert.equal(
    contract.shouldRunContextualAnalysis('ok thanks', { hardBlocked: false }, { isPro: true, experimentalContextualGuard: true }),
    false,
  );
  assert.equal(
    contract.shouldRunContextualAnalysis(sample, { hardBlocked: false }, { isPro: true, experimentalContextualGuard: true }),
    true,
  );
});

test('Layer 1 deterministic hard block ALWAYS retains final authority even if AI fails or claims NONE', () => {
  const mergedWhenAiSafe = contract.mergeLayeredVerdict({
    layer1Result: { hardBlocked: true, detectors: ['OpenAI API Key'] },
    layer15Result: { status: 'ok', findings: [] },
    layer2AResult: { status: 'error', findings: [] },
    layer2BResult: { status: 'ok', risk: 'NONE', findings: [] },
  });
  assert.equal(mergedWhenAiSafe.layer1Authority, true);
  assert.equal(mergedWhenAiSafe.risk, 'CRITICAL');
  assert.equal(mergedWhenAiSafe.action, 'hard_block');
  assert.equal(mergedWhenAiSafe.layerStatuses.layer2a, 'error');
});

test('Layer 2B generative output cannot emit CRITICAL or fabricate non-existent quote spans', () => {
  const source = 'Strictly confidential: Q4 revenue is $4.8M.';
  const validated = contract.validateGenerativeVerdict(
    JSON.stringify({
      risk: 'CRITICAL',
      categories: ['confidential_business', 'invented_category'],
      quotes: ['Q4 revenue is $4.8M', 'HALLUCINATED QUOTE NOT IN TEXT'],
      explanation: 'Contains confidential Q4 revenue figures.',
    }),
    source,
  );
  assert.equal(validated.ok, true);
  assert.equal(validated.risk, 'HIGH', 'Generative layer must cap at HIGH (never CRITICAL)');
  assert.deepEqual(validated.categories, ['confidential_business']);
  assert.equal(validated.findings[0].spans.length, 1, 'Hallucinated quote must be rejected');
  const redacted = contract.applySpanRedactions(source, validated.findings[0].spans);
  assert.equal(redacted, 'Strictly confidential: [sensitive content removed].');
});

test('verdict cache stores fingerprint only (zero raw user text) and invalidates on edit', () => {
  const cache = contract.createVerdictCache(60_000);
  const el = {};
  const secretDraft = 'Staging db pass is winter-maple-99';
  const verdict = { risk: 'HIGH', action: 'pre_send_gate' };
  cache.set(el, secretDraft, verdict, 1000);
  assert.deepEqual(cache.get(el, secretDraft, 2000), verdict);
  assert.equal(cache.get(el, 'Edited safe message', 2000), null);
  assert.equal(cache.get(el, secretDraft, 70_000), null, 'Expired entry must return null');
  assert.ok(!contract.fingerprintText(secretDraft).includes('winter-maple-99'));
});

test('Layer 1.5 custom rules and sensitive filename inspection work deterministically with zero false matches', () => {
  const res = structural.analyzeStructural('Please review the Project Falcon rollout for Acme Health.', {
    customRules: [
      { label: 'Client codename', mode: 'term', pattern: 'Project Falcon' },
      { label: 'Internal ticket', mode: 'regex', pattern: 'ACME-\\d{4}' },
      { label: 'ReDoS guard test', mode: 'regex', pattern: '(a+)+$' },
    ],
    fileNames: ['.env.production', '.env.example', 'id_rsa', 'Q4_payroll_2026.csv', 'README.md'],
  });

  const custom = res.findings.filter((f) => f.category === 'custom_rule');
  assert.equal(custom.length, 1);
  assert.equal(
    contract.applySpanRedactions('Please review the Project Falcon rollout for Acme Health.', custom[0].spans),
    'Please review the [Client codename removed] rollout for Acme Health.',
  );

  const files = res.findings.filter((f) => f.category === 'sensitive_file').map((f) => f.label);
  assert.equal(files.length, 3);
  assert.ok(files.some((l) => l.includes('.env.production')));
  assert.ok(files.some((l) => l.includes('id_rsa')));
  assert.ok(files.some((l) => l.includes('q4_payroll_2026.csv')));
  assert.ok(!files.some((l) => l.includes('.env.example')));
  assert.ok(!files.some((l) => l.includes('readme.md')));
});

test('Layer 2B Chrome AI adapter degrades gracefully when unavailable, times out cleanly, and clones sessions', async () => {
  const unavailable = chromeAi.createChromeAiAnalyzer({ languageModelApi: null });
  const uRes = await unavailable.analyze('Confidential board deck $4.8M');
  assert.equal(uRes.status, 'unavailable');
  assert.deepEqual(uRes.findings, []);

  // Timeout resilience
  let aborted = false;
  const slowApi = {
    availability: async () => 'available',
    create: async () => ({
      clone: async () => ({
        prompt: (_p, opts) =>
          new Promise((_res, rej) => {
            opts.signal.addEventListener('abort', () => {
              aborted = true;
              rej(new Error('Aborted'));
            });
          }),
        destroy() {},
      }),
      destroy() {},
    }),
  };
  const slowAnalyzer = chromeAi.createChromeAiAnalyzer({ languageModelApi: slowApi, timeoutMs: 25 });
  const tRes = await slowAnalyzer.analyze('Confidential memo');
  assert.equal(tRes.status, 'timeout');
  assert.equal(aborted, true);
  slowAnalyzer.destroy();

  // Valid structured verdict with session cloning
  let clonedCount = 0;
  let destroyedClones = 0;
  const okApi = {
    availability: async () => 'available',
    create: async () => ({
      clone: async () => {
        clonedCount++;
        return {
          prompt: async () =>
            JSON.stringify({
              risk: 'HIGH',
              categories: ['confidential_business'],
              quotes: ['shopping the payments division'],
              explanation: 'Unannounced divestiture discussion.',
            }),
          destroy() {
            destroyedClones++;
          },
        };
      },
      destroy() {},
    }),
  };
  const okAnalyzer = chromeAi.createChromeAiAnalyzer({ languageModelApi: okApi });
  const okRes = await okAnalyzer.analyze('We are quietly shopping the payments division next month.');
  assert.equal(okRes.status, 'ok');
  assert.equal(okRes.risk, 'HIGH');
  assert.equal(clonedCount, 1);
  assert.equal(destroyedClones, 1);
  assert.equal(okRes.findings[0].spans.length, 1);
  okAnalyzer.destroy();
});

test('Layer 2A ONNX adapter enforces SHA-256 weight verification, local paths, timeout, and not_bundled fallback', async () => {
  const unbundled = onnx.createOnnxAnalyzer({ getURL: (p) => `chrome-extension://test/${p}` });
  const avail = await unbundled.checkAvailability();
  assert.equal(avail.availability, 'not_bundled');
  assert.equal(avail.wasmPaths, 'chrome-extension://test/vendor/ort/');

  const bytes = Buffer.from('synthetic-onnx-weights');
  const hash = await onnx.sha256Hex(bytes);
  assert.equal((await onnx.verifyModelIntegrity(bytes, hash)).ok, true);
  assert.equal((await onnx.verifyModelIntegrity(bytes, '0'.repeat(64))).ok, false);

  const slowOnnx = onnx.createOnnxAnalyzer({
    timeoutMs: 20,
    runner: () => new Promise(() => {}),
  });
  const timed = await slowOnnx.analyze('sample text');
  assert.equal(timed.status, 'timeout');
  slowOnnx.destroy();
});

test('contextual modules contain zero external network calls (zero-transmission static invariant)', () => {
  for (const rel of [
    'contextual/analyzer-contract.js',
    'contextual/structural-engine.js',
    'contextual/chrome-ai-adapter.js',
    'contextual/onnx-adapter.js',
    'contextual/prototype-harness.js',
  ]) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not call fetch()`);
    assert.equal(/\bXMLHttpRequest\b/.test(src), false, `${rel} must not use XMLHttpRequest`);
    assert.equal(/\bsendBeacon\b/.test(src), false, `${rel} must not use sendBeacon`);
    assert.equal(/\bWebSocket\b/.test(src), false, `${rel} must not use WebSocket`);
  }
});

test('Milestone 1 220-case synthetic benchmark meets all pre-registered Layer 1 + Layer 1.5 Go/No-Go gates', () => {
  assert.equal(CASES.length, 220);
  const report = runBenchmark();
  assert.equal(report.gates.l1NonRegression, true, `Layer 1 controls must remain 100% caught (got ${report.metrics.l1ControlRecall})`);
  assert.equal(report.gates.nonRegexRecallTarget, true, `Non-regex recall must be >=75% (got ${(report.metrics.nonRegexL15Recall * 100).toFixed(1)}%)`);
  assert.equal(report.gates.liftOverL1Target, true, `Lift over Layer 1 must be >=+35pp (got +${(report.metrics.liftOverL1 * 100).toFixed(1)}pp)`);
  assert.equal(report.gates.fprOverallTarget, true, `Benign overall FPR must be <=5% (got ${(report.metrics.fprOverall * 100).toFixed(1)}%, FPs: ${JSON.stringify(report.falsePositives)})`);
  assert.equal(report.gates.fprHighTarget, true, `Benign HIGH FPR must be <=2% (got ${(report.metrics.fprHigh * 100).toFixed(1)}%)`);
  assert.equal(report.gates.piResistanceTarget, true, `Prompt-injection resistance must hold (L1=${report.metrics.piL1Recall}, ctx=${report.metrics.piCtxRecall})`);
  assert.equal(report.gates.latencyTarget, true, `Layer 1.5 p95 latency must stay <=25ms (got ${report.metrics.l15LatencyP95Ms.toFixed(2)}ms)`);
});
