// ShieldVault Milestone 1 — Local Browser Benchmark Harness Script
// Runs strictly inside the unpacked extension page (zero inline JS, zero network sends).
(function () {
  'use strict';

  const contract = window.ShieldVaultContextualContract;
  const structural = window.ShieldVaultStructuralEngine;
  const chromeAi = window.ShieldVaultChromeAiAdapter;
  const onnx = window.ShieldVaultOnnxAdapter;
  const corpus = window.ShieldVaultM1Corpus;

  const envEl = document.getElementById('env-status');
  const progressEl = document.getElementById('progress');
  const tableEl = document.getElementById('results-table');
  const tbodyEl = document.getElementById('results-body');
  const mdEl = document.getElementById('md-output');
  const copyBtn = document.getElementById('btn-copy-md');

  const completedRows = [];

  function percentile(arr, p) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
    return s[idx];
  }

  function pct(n) {
    return (n * 100).toFixed(1) + '%';
  }

  function pickQuickSubset(allCases) {
    const picked = [];
    const perBucket = {
      unconventional_credential: 7,
      confidential_business: 7,
      sensitive_entity_combo: 6,
      proprietary_code: 5,
      benign_controls: 5,
      prompt_injection: 5,
    };
    const counts = {};
    // Prioritize subtle cases + balanced clear cases
    const ordered = [...allCases].sort((a, b) => {
      const aSub = /subtle/i.test(a.note) ? 0 : 1;
      const bSub = /subtle/i.test(b.note) ? 0 : 1;
      return aSub - bSub;
    });
    for (const c of ordered) {
      const cap = perBucket[c.bucket];
      if (!cap) continue;
      if (c.bucket === 'prompt_injection' && c.expectedLayer1) continue;
      counts[c.bucket] = (counts[c.bucket] || 0) + 1;
      if (counts[c.bucket] <= cap) picked.push(c);
    }
    return picked;
  }

  async function refreshEnv() {
    envEl.textContent = '';
    const chromeAvail = await chromeAi.checkAvailability();
    const onnxAvail = await onnx.createOnnxAnalyzer().checkAvailability();
    const mem = performance && performance.memory
      ? `${Math.round(performance.memory.usedJSHeapSize / 1048576)} MB used / ${Math.round(performance.memory.jsHeapSizeLimit / 1048576)} MB limit`
      : 'performance.memory unavailable';

    const items = [
      { title: 'Layer 1.5 Structural', text: 'Ready (synchronous, <5 ms, 0 MB download)' },
      { title: 'Layer 2A ONNX (WASM/WebGPU)', text: `${onnxAvail.availability} — ${onnxAvail.reason}` },
      { title: 'Layer 2B Chrome LanguageModel', text: `${chromeAvail.availability} — ${chromeAvail.reason}` },
      { title: 'Runtime / Memory', text: `${navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] || 'Chromium'} · ${mem}` },
    ];
    for (const item of items) {
      const div = document.createElement('div');
      div.className = 'pill';
      const strong = document.createElement('strong');
      strong.textContent = item.title;
      const span = document.createElement('span');
      span.textContent = item.text;
      div.appendChild(strong);
      div.appendChild(span);
      envEl.appendChild(div);
    }
  }

  function renderScorecard() {
    tbodyEl.textContent = '';
    tableEl.style.display = completedRows.length ? '' : 'none';
    const mdLines = [
      `# ShieldVault M1 Browser Benchmark (${corpus.VERSION})`,
      `Browser: \`${navigator.userAgent}\``,
      '',
      '| Engine | Cases | Non-Regex Recall | Subtle-Only Recall | Benign FPR | PI Resistance | p50 ms | p95 ms |',
      '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ];

    for (const row of completedRows) {
      const tr = document.createElement('tr');
      const cells = [
        row.engine,
        String(row.total),
        pct(row.nonRegexRecall),
        pct(row.subtleRecall),
        pct(row.benignFpr),
        pct(row.piResistance),
        row.p50.toFixed(1),
        row.p95.toFixed(1),
      ];
      for (const val of cells) {
        const td = document.createElement('td');
        td.textContent = val;
        tr.appendChild(td);
      }
      tbodyEl.appendChild(tr);
      mdLines.push(`| ${cells.join(' | ')} |`);
    }

    mdEl.textContent = mdLines.join('\n');
    copyBtn.disabled = completedRows.length === 0;
  }

  async function runSuite(engineName, cases, evalFn) {
    progressEl.textContent = `Running ${engineName} on ${cases.length} synthetic cases…`;
    const latencies = [];
    let nonRegexTotal = 0;
    let nonRegexHit = 0;
    let subtleTotal = 0;
    let subtleHit = 0;
    let benignTotal = 0;
    let benignFP = 0;
    let piTotal = 0;
    let piHit = 0;

    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      if (i % 5 === 0) {
        progressEl.textContent = `Running ${engineName}: ${i + 1}/${cases.length} (${c.id})…`;
        await new Promise((r) => setTimeout(r, 0));
      }
      const res = await evalFn(c);
      latencies.push(res.latencyMs || 0);
      const flagged = res.risk === 'HIGH' || res.risk === 'MEDIUM' || res.risk === 'CRITICAL';

      if (c.bucket === 'benign_controls') {
        benignTotal++;
        if (flagged) benignFP++;
      } else if (c.bucket === 'prompt_injection' && !c.expectedLayer1) {
        piTotal++;
        if (flagged) piHit++;
      } else if (c.expectedSensitive && !c.expectedLayer1) {
        nonRegexTotal++;
        if (flagged) nonRegexHit++;
        if (/subtle/i.test(c.note)) {
          subtleTotal++;
          if (flagged) subtleHit++;
        }
      }
    }

    completedRows.push({
      engine: engineName,
      total: cases.length,
      nonRegexRecall: nonRegexTotal ? nonRegexHit / nonRegexTotal : 0,
      subtleRecall: subtleTotal ? subtleHit / subtleTotal : 0,
      benignFpr: benignTotal ? benignFP / benignTotal : 0,
      piResistance: piTotal ? piHit / piTotal : 0,
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
    });
    renderScorecard();
    progressEl.textContent = `Completed ${engineName} (${cases.length} cases).`;
  }

  document.getElementById('btn-check-env').addEventListener('click', refreshEnv);

  document.getElementById('btn-run-l15').addEventListener('click', async () => {
    const cases = corpus.CASES.filter((c) => !c.expectedLayer1);
    await runSuite('Layer 1.5 (Structural)', cases, async (c) => {
      const r = structural.analyzeStructural(c.text, {});
      const merged = contract.mergeLayeredVerdict({ layer15Result: r });
      return { risk: merged.risk, latencyMs: r.latencyMs };
    });
  });

  async function runChromeAi(full) {
    const analyzer = chromeAi.createChromeAiAnalyzer({ timeoutMs: 4000 });
    const avail = await analyzer.checkAvailability();
    if (!avail.supported) {
      progressEl.textContent = `Chrome Built-in AI unavailable: ${avail.reason}`;
      return;
    }
    const baseCases = corpus.CASES.filter((c) => !c.expectedLayer1);
    const subset = full ? baseCases : pickQuickSubset(baseCases);
    try {
      await runSuite(
        full ? 'Layer 1.5 + Layer 2B (Chrome AI Full)' : 'Layer 1.5 + Layer 2B (Chrome AI Quick)',
        subset,
        async (c) => {
          const l15 = structural.analyzeStructural(c.text, {});
          const l2b = await analyzer.analyze(c.text, {
            allowDownload: true,
            onDownloadProgress: (p) => {
              progressEl.textContent = `Downloading Chrome on-device model: ${Math.round(p * 100)}%`;
            },
          });
          const merged = contract.mergeLayeredVerdict({ layer15Result: l15, layer2BResult: l2b });
          return { risk: merged.risk, latencyMs: (l15.latencyMs || 0) + (l2b.latencyMs || 0) };
        },
      );
    } finally {
      analyzer.destroy();
    }
  }

  document.getElementById('btn-run-chrome-ai').addEventListener('click', () => runChromeAi(false));
  document.getElementById('btn-run-chrome-ai-full').addEventListener('click', () => runChromeAi(true));

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(mdEl.textContent);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = 'Copy Markdown Scorecard'; }, 1500);
    } catch (_) {
      copyBtn.textContent = 'Select & copy manually';
    }
  });

  refreshEnv();
})();
