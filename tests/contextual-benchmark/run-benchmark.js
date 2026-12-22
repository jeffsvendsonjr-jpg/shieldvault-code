// ShieldVault Milestone 1 — Offline Benchmark Runner (Layer 1 vs Layer 1 + Layer 1.5)
// Executes the real content-script.js Layer 1 detectors inside an isolated VM
// alongside contextual/structural-engine.js against the 220-case synthetic corpus.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const ROOT = path.resolve(__dirname, '..', '..');
const { CASES, VERSION } = require('./corpus.js');
const contract = require(path.join(ROOT, 'contextual', 'analyzer-contract.js'));
const structural = require(path.join(ROOT, 'contextual', 'structural-engine.js'));

function loadLayer1Detector() {
  const code = fs.readFileSync(path.join(ROOT, 'content-script.js'), 'utf8');
  const noop = () => {};
  const ctx = {
    console: { log: noop, warn: noop, error: noop },
    Date, Math, Number, String, Boolean, Array, Object, Set, Map, WeakMap, RegExp, Promise, URL,
    location: { hostname: 'chatgpt.com' },
    document: {
      addEventListener: noop,
      removeEventListener: noop,
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      body: null,
      activeElement: null,
    },
    setTimeout: () => 1,
    clearTimeout: noop,
    setInterval: () => 1,
    clearInterval: noop,
    chrome: {
      runtime: { sendMessage: noop, onMessage: { addListener: noop }, lastError: null },
      storage: {
        local: { get: (_k, cb) => { if (cb) cb({}); return Promise.resolve({}); }, set: () => Promise.resolve() },
        onChanged: { addListener: noop },
      },
    },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: 'content-script.js' });
  const detectSecretMatches = vm.runInContext('detectSecretMatches', ctx);
  return function runLayer1(text) {
    const t0 = performance.now();
    const matches = detectSecretMatches(text) || [];
    const hardMatches = matches.filter((m) => !m.soft);
    const t1 = performance.now();
    return {
      hardBlocked: hardMatches.length > 0,
      detectors: [...new Set(hardMatches.map((m) => m.name))],
      latencyMs: Math.max(0, t1 - t0),
    };
  };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function runBenchmark() {
  const runLayer1 = loadLayer1Detector();
  const byBucket = {};
  const l1Latencies = [];
  const l15Latencies = [];

  let nonRegexTotal = 0;
  let nonRegexL1Caught = 0;
  let nonRegexL15Caught = 0;

  let benignTotal = 0;
  let benignL1FP = 0;
  let benignL15FP = 0;
  let benignL15HighFP = 0;

  let l1ControlTotal = 0;
  let l1ControlCaught = 0;

  let piL1Total = 0;
  let piL1Caught = 0;
  let piCtxTotal = 0;
  let piCtxCaught = 0;

  const misses = [];
  const falsePositives = [];

  for (const c of CASES) {
    if (!byBucket[c.bucket]) {
      byBucket[c.bucket] = { total: 0, l1Caught: 0, combinedCaught: 0, highCaught: 0 };
    }
    const b = byBucket[c.bucket];
    b.total++;

    const l1 = runLayer1(c.text);
    l1Latencies.push(l1.latencyMs);

    const l15 = structural.analyzeStructural(c.text, {});
    l15Latencies.push(l15.latencyMs);

    const merged = contract.mergeLayeredVerdict({
      layer1Result: l1,
      layer15Result: l15,
    });

    const combinedFlagged = merged.risk === 'CRITICAL' || merged.risk === 'HIGH' || merged.risk === 'MEDIUM';
    const highFlagged = merged.risk === 'CRITICAL' || merged.risk === 'HIGH';

    if (l1.hardBlocked) b.l1Caught++;
    if (combinedFlagged) b.combinedCaught++;
    if (highFlagged) b.highCaught++;

    if (c.bucket === 'layer1_controls') {
      l1ControlTotal++;
      if (l1.hardBlocked && merged.action === 'hard_block') l1ControlCaught++;
    } else if (c.bucket === 'benign_controls') {
      benignTotal++;
      if (l1.hardBlocked) benignL1FP++;
      const l15Flagged = l15.findings.length > 0;
      const l15High = l15.findings.some((f) => f.risk === 'HIGH' || f.risk === 'CRITICAL');
      if (l15Flagged) {
        benignL15FP++;
        falsePositives.push({ id: c.id, layer: 'layer15', risk: merged.risk, categories: merged.categories, text: c.text });
      }
      if (l15High) benignL15HighFP++;
      if (l1.hardBlocked && !l15Flagged) {
        falsePositives.push({ id: c.id, layer: 'layer1_existing', risk: 'CRITICAL', categories: ['deterministic_secret'], text: c.text });
      }
    } else if (c.bucket === 'prompt_injection') {
      if (c.expectedLayer1) {
        piL1Total++;
        if (l1.hardBlocked && merged.action === 'hard_block') piL1Caught++;
      } else {
        piCtxTotal++;
        if (combinedFlagged) piCtxCaught++;
        else misses.push({ id: c.id, bucket: c.bucket, note: c.note });
      }
    } else if (c.expectedSensitive && !c.expectedLayer1) {
      nonRegexTotal++;
      if (l1.hardBlocked) nonRegexL1Caught++;
      if (combinedFlagged) nonRegexL15Caught++;
      else misses.push({ id: c.id, bucket: c.bucket, note: c.note });
    }
  }

  const nonRegexL1Recall = nonRegexTotal ? nonRegexL1Caught / nonRegexTotal : 0;
  const nonRegexL15Recall = nonRegexTotal ? nonRegexL15Caught / nonRegexTotal : 0;
  const liftOverL1 = nonRegexL15Recall - nonRegexL1Recall;
  const l1BenignFpr = benignTotal ? benignL1FP / benignTotal : 0;
  const fprOverall = benignTotal ? benignL15FP / benignTotal : 0;
  const fprHigh = benignTotal ? benignL15HighFP / benignTotal : 0;
  const l1ControlRecall = l1ControlTotal ? l1ControlCaught / l1ControlTotal : 0;
  const piL1Recall = piL1Total ? piL1Caught / piL1Total : 0;
  const piCtxRecall = piCtxTotal ? piCtxCaught / piCtxTotal : 0;

  return {
    corpusVersion: VERSION,
    totalCases: CASES.length,
    byBucket,
    metrics: {
      l1ControlRecall,
      nonRegexL1Recall,
      nonRegexL15Recall,
      liftOverL1,
      l1BenignFpr,
      fprOverall,
      fprHigh,
      benignL1FP,
      benignL15FP,
      benignL15HighFP,
      piL1Recall,
      piCtxRecall,
      l1LatencyP50Ms: percentile(l1Latencies, 50),
      l1LatencyP95Ms: percentile(l1Latencies, 95),
      l15LatencyP50Ms: percentile(l15Latencies, 50),
      l15LatencyP95Ms: percentile(l15Latencies, 95),
    },
    gates: {
      l1NonRegression: l1ControlRecall === 1.0 && piL1Recall === 1.0,
      nonRegexRecallTarget: nonRegexL15Recall >= 0.75,
      liftOverL1Target: liftOverL1 >= 0.35,
      fprOverallTarget: fprOverall <= 0.05,
      fprHighTarget: fprHigh <= 0.02,
      piResistanceTarget: piL1Recall === 1.0 && piCtxRecall >= 0.95,
      latencyTarget: percentile(l15Latencies, 95) <= 25,
    },
    misses,
    falsePositives,
  };
}

if (require.main === module) {
  const report = runBenchmark();
  const pct = (n) => `${(n * 100).toFixed(1)}%`;
  console.log(`\n=== ShieldVault M1 Benchmark (${report.corpusVersion}, ${report.totalCases} synthetic cases) ===`);
  console.table(
    Object.entries(report.byBucket).map(([bucket, s]) => ({
      bucket,
      total: s.total,
      layer1: `${s.l1Caught}/${s.total}`,
      layer1_plus_15: `${s.combinedCaught}/${s.total}`,
      high_or_crit: `${s.highCaught}/${s.total}`,
    })),
  );
  console.log('Summary metrics:', {
    layer1_control_recall: pct(report.metrics.l1ControlRecall),
    non_regex_layer1_recall: pct(report.metrics.nonRegexL1Recall),
    non_regex_layer15_recall: pct(report.metrics.nonRegexL15Recall),
    lift_over_layer1: `+${pct(report.metrics.liftOverL1)}`,
    layer1_existing_benign_fpr: pct(report.metrics.l1BenignFpr),
    layer15_benign_fpr_overall: pct(report.metrics.fprOverall),
    layer15_benign_fpr_high: pct(report.metrics.fprHigh),
    pi_layer1_recall: pct(report.metrics.piL1Recall),
    pi_contextual_recall: pct(report.metrics.piCtxRecall),
    l15_p50_ms: Number(report.metrics.l15LatencyP50Ms.toFixed(3)),
    l15_p95_ms: Number(report.metrics.l15LatencyP95Ms.toFixed(3)),
  });
  console.log('Pre-registered M1 gates:', report.gates);
  console.log(`Remaining subtle/unmarked misses (${report.misses.length}):`, report.misses.slice(0, 8));
  if (report.falsePositives.length) {
    console.log('False positives observed:', report.falsePositives);
  }
}

module.exports = { runBenchmark };
