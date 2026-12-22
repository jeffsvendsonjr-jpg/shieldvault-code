// ShieldVault Layer 1.5 — Deterministic Contextual & Structural Pre-Engine
// Synchronous (<5 ms), zero external dependencies, zero model downloads.
// Catches custom user rules, sensitive file uploads, unconventional credentials,
// confidential business memos, sensitive entity combinations, and proprietary code/configs
// while preserving strict false-positive discipline on benign developer/business text.

(function (root, factory) {
  let contract = root.ShieldVaultContextualContract;
  if (!contract && typeof require === 'function') {
    contract = require('./analyzer-contract.js');
  }
  const api = factory(contract);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.ShieldVaultStructuralEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : self, function (contract) {
  'use strict';

  const { RISK_LEVELS, CATEGORIES } = contract;

  const PLACEHOLDER_RE =
    /^(?:your[_-]?[a-z0-9_-]*|example[_-]?[a-z0-9_-]*|placeholder|changeme|change[_-]?me|replace[_-]?me|insert[_-]?here|dummy|sample|test1234?|password123|xxx+|redacted|secret_here|\*+|\.\.\.|<[^>]+>|\$\{[^}]+\}|process\.env\.[A-Z0-9_]+)$/i;

  function isLikelyPlaceholder(value) {
    if (!value || typeof value !== 'string') return true;
    const clean = value.trim().replace(/^['"`]|['"`]$/g, '');
    if (clean.length < 4) return true;
    if (PLACEHOLDER_RE.test(clean)) return true;
    if (/^(?:your|my|the|some|this|that|new|old|same|good|strong|valid|invalid|wrong|correct|blank|empty|null|none|true|false|default)$/i.test(clean)) {
      return true;
    }
    return false;
  }

  // ── 1. Custom User Protection Rules ─────────────────────────────────────────
  function evaluateCustomRules(text, customRules) {
    if (typeof text !== 'string' || !Array.isArray(customRules) || customRules.length === 0) {
      return [];
    }
    const findings = [];
    for (const rule of customRules) {
      if (!rule || rule.enabled === false) continue;
      const label = String(rule.label || rule.pattern || 'Custom rule').slice(0, 80);
      const mode = rule.mode === 'regex' ? 'regex' : 'term';
      const spans = [];

      if (mode === 'term') {
        const needle = String(rule.pattern || '').trim();
        if (needle.length < 2) continue;
        const lowerText = text.toLowerCase();
        const lowerNeedle = needle.toLowerCase();
        let pos = 0;
        while ((pos = lowerText.indexOf(lowerNeedle, pos)) !== -1) {
          spans.push({
            start: pos,
            end: pos + needle.length,
            redactionToken: `[${label} removed]`,
          });
          pos += needle.length;
          if (spans.length >= 20) break;
        }
      } else {
        const rawPattern = String(rule.pattern || '');
        if (!rawPattern || rawPattern.length > 160) continue;
        // Reject obvious nested quantifiers to guard against user-authored ReDoS.
        if (/\([^)]*[+*][^)]*\)[+*]/.test(rawPattern)) continue;
        try {
          const re = new RegExp(rawPattern, 'gi');
          let m;
          while ((m = re.exec(text)) !== null) {
            if (!m[0]) {
              re.lastIndex++;
              continue;
            }
            spans.push({
              start: m.index,
              end: m.index + m[0].length,
              redactionToken: `[${label} removed]`,
            });
            if (spans.length >= 20) break;
          }
        } catch (_) {
          continue;
        }
      }

      if (spans.length > 0) {
        findings.push({
          layer: 'layer15-structural',
          category: CATEGORIES.CUSTOM_RULE,
          risk: rule.severity === 'MEDIUM' ? RISK_LEVELS.MEDIUM : RISK_LEVELS.HIGH,
          label: `Custom rule: ${label}`,
          explanation: `Matched your custom local protection rule "${label}" (${spans.length} match${spans.length > 1 ? 'es' : ''}).`,
          spans,
          confidence: 0.99,
        });
      }
    }
    return findings;
  }

  // ── 2. Sensitive File-Upload Guard ──────────────────────────────────────────
  const SENSITIVE_FILE_EXACT = new Set([
    '.env',
    '.npmrc',
    '.pypirc',
    '.netrc',
    '.pgpass',
    '.htpasswd',
    'id_rsa',
    'id_dsa',
    'id_ecdsa',
    'id_ed25519',
    'credentials.json',
    'secrets.json',
    'secrets.yaml',
    'secrets.yml',
    'shadow',
  ]);

  const SENSITIVE_FILE_PATTERNS = [
    { re: /(?:^|\/)\.env(?:\.[A-Za-z0-9_-]+)?$/i, ignore: /\.env\.(?:example|sample|template|dist)$/i, reason: 'Environment variable file may contain live secrets' },
    { re: /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk|ovpn)$/i, reason: 'Cryptographic key, certificate, or password vault file' },
    { re: /(?:^|\/)(?:service[-_]?account|firebase[-_]?adminsdk|google[-_]?credentials|aws[-_]?credentials)[^/]*\.json$/i, reason: 'Cloud service account credential file' },
    { re: /\.(?:sql|sqlite|sqlite3|db|dump|bak)$/i, reason: 'Database dump or local database file' },
    { re: /(?:payroll|salaries|compensation|employees?|patients?|customers?|clients?|ssn|tax|w2|1099|kyc|pii|cap[-_]?table|term[-_]?sheet)[^/]*\.(?:csv|xlsx|xls|tsv|pdf|docx)$/i, reason: 'Filename indicates confidential HR, financial, legal, or PII data' },
  ];

  function inspectFileNames(fileNames) {
    if (!Array.isArray(fileNames) || fileNames.length === 0) return [];
    const findings = [];
    for (const rawName of fileNames) {
      if (typeof rawName !== 'string' || !rawName.trim()) continue;
      const name = rawName.trim();
      const base = name.split(/[/\\]/).pop().toLowerCase();
      let reason = null;

      if (SENSITIVE_FILE_EXACT.has(base)) {
        reason = `Sensitive credential or configuration file (${base})`;
      } else {
        for (const p of SENSITIVE_FILE_PATTERNS) {
          if (p.re.test(name) && !(p.ignore && p.ignore.test(name))) {
            reason = p.reason;
            break;
          }
        }
      }

      if (reason) {
        findings.push({
          layer: 'layer15-structural',
          category: CATEGORIES.SENSITIVE_FILE,
          risk: RISK_LEVELS.HIGH,
          label: `Sensitive file: ${base}`,
          explanation: `${reason}. Review before uploading "${base}".`,
          spans: [],
          confidence: 0.95,
        });
      }
    }
    return findings;
  }

  // ── 3. Unconventional Credentials & Narrative Secrets ───────────────────────
  // Catches human-phrased credentials Layer 1 regexes miss (e.g. "the staging db
  // pass is winter-maple-99", "PIN for wire portal is 849201", "use login X / pw Y").
  const UNCONVENTIONAL_CRED_PATTERNS = [
    {
      label: 'Narrative password or passphrase',
      re: /\b(?:staging|prod(?:uction)?|admin|root|db|database|server|vpn|wifi|wi-fi|portal|vault|master|ssh|sudo|backup|shared|temp(?:orary)?|ftp|smtp|login|account|console|kiosk|router)?\s*(?:passphrase|password|passcode|pass\s*word|pw|pwd|pass)\s*(?:is\s+set\s+to|was\s+set\s+to|set\s+to|is|was|=|:|\s+to\b)\s*['"`]?([^\s,'"`.;()]{6,64})['"`]?/gi,
    },
    {
      label: 'Credential pair in prose',
      re: /\b(?:user(?:name)?|login|acct|account)\s*(?:is|=|:)?\s*['"`]?([A-Za-z0-9._@+-]{3,64})['"`]?[\s,;/|]+(?:and\s+)?(?:the\s+)?(?:pass(?:word|phrase)?|pw|pwd|pin|code)\s*(?:is|=|:)\s*['"`]?([^\s,'"`.;()]{4,64})['"`]?/gi,
    },
    {
      label: 'Security PIN or access code',
      re: /\b(?:wire|bank(?:ing)?|portal|vault|door|alarm|building|office|safe|admin|2fa|mfa|recovery|backup|unlock|security|debit|atm|payroll|treasury|exec(?:utive)?)\s+(?:access\s+|entry\s+|security\s+|backup\s+|recovery\s+)?(?:pin|code|passcode)\s*(?:is|=|:)\s*['"`]?([A-Za-z0-9-]{4,32})['"`]?/gi,
    },
    {
      label: 'Narrative secret or token phrase',
      re: /\b(?:internal|prod(?:uction)?|staging|signing|encryption|webhook|hmac|master|shared|private|bearer|session)\s+(?:secret|key|token|salt|seed|cookie)\s*(?:is|=|:)\s*['"`]?([A-Za-z0-9._/+=-]{8,96})['"`]?/gi,
    },
    {
      label: 'Security question answer',
      re: /\b(?:security\s+question|mother'?s\s+maiden\s+name|first\s+pet|secret\s+answer)\b[^.\n]{0,45}?(?:is|=|:)\s*['"`]?([A-Za-z0-9][A-Za-z0-9\s'-]{2,40})['"`]?/gi,
    },
    {
      label: 'Backup recovery code list',
      re: /\b(?:backup|recovery|one[- ]time|scratch)\s+codes?\b[^.\n]{0,30}?(?:are|is|:)\s*([A-Z0-9]{4,6}-[A-Z0-9]{4,6}(?:[\s,]+[A-Z0-9]{4,6}-[A-Z0-9]{4,6})+)/gi,
    },
  ];

  // Skip code/documentation lines discussing password policies or schema definitions.
  const BENIGN_CRED_CONTEXT_RE =
    /\b(?:minimum\s+length|must\s+contain|bcrypt|argon2|scrypt|pbkdf2|hash(?:ed|ing)?|validation\s+rule|regex|example\s+placeholder|never\s+hardcode|process\.env|os\.environ|getenv)\b/i;

  function detectUnconventionalCredentials(text) {
    const spans = [];
    const matchedLabels = new Set();

    for (const def of UNCONVENTIONAL_CRED_PATTERNS) {
      def.re.lastIndex = 0;
      let m;
      while ((m = def.re.exec(text)) !== null) {
        const secretGroup = m[2] || m[1] || '';
        if (isLikelyPlaceholder(secretGroup)) continue;

        // Check surrounding 80-char window for obvious textbook/doc context
        const winStart = Math.max(0, m.index - 60);
        const winEnd = Math.min(text.length, m.index + m[0].length + 60);
        const windowText = text.slice(winStart, winEnd);
        if (BENIGN_CRED_CONTEXT_RE.test(windowText) && !/\d/.test(secretGroup) && !/[-_!@#$%^&*]/.test(secretGroup)) {
          continue;
        }

        // Compute exact span of the secret value inside the match
        const valOffset = m[0].lastIndexOf(secretGroup);
        const start = valOffset >= 0 ? m.index + valOffset : m.index;
        const end = valOffset >= 0 ? start + secretGroup.length : m.index + m[0].length;
        spans.push({
          start,
          end,
          redactionToken: '[credential removed]',
        });
        matchedLabels.add(def.label);
      }
    }

    if (spans.length === 0) return [];
    return [
      {
        layer: 'layer15-structural',
        category: CATEGORIES.UNCONVENTIONAL_CREDENTIAL,
        risk: RISK_LEVELS.HIGH,
        label: [...matchedLabels][0],
        explanation: `Detected a human-phrased credential or access code (${[...matchedLabels].join(', ').toLowerCase()}) that standard API-key patterns do not catch.`,
        spans,
        confidence: 0.9,
      },
    ];
  }

  // ── 4. Confidential Business / Legal / HR / Financial Memo Detector ─────────
  // Requires co-occurrence of strong internal/confidentiality intent AND concrete
  // business/deal/HR/financial specifics so single textbook words never false-trigger.
  const CONFIDENTIAL_STRONG_MARKERS = [
    /\b(?:strictly\s+)?confidential\b/i,
    /\bunder\s+(?:strict\s+)?nda\b|\bnon[- ]disclosure\s+agreement\b/i,
    /\battorney[- ]client\s+privileged\b|\blegal\s+privilege\b|\bwork\s+product\b/i,
    /\bdo\s+not\s+(?:distribute|share|forward|disclose|circulate)\b/i,
    /\binternal\s+(?:only|use\s+only|memo|eyes\s+only)\b/i,
    /\bnot\s+for\s+(?:public|external)\s+(?:release|distribution)\b/i,
    /\bunannounced\b|\bembargoed\b|\bpre[- ]earnings\b|\bmaterial\s+non[- ]?public\b|\bmnpi\b/i,
    /\bboard\s+(?:deck|packet|memo|minutes|approval|meeting)\b/i,
    /\bterm\s+sheet\b|\bletter\s+of\s+intent\b|\bloi\b|\bm&a\b|\bacquisition\s+(?:target|offer|price|deal)\b/i,
    /\blayoff(?:s)?\b|\breduction\s+in\s+force\b|\brif\s+list\b|\bseverance\s+(?:package|plan|schedule)\b/i,
    /\bperformance\s+improvement\s+plan\b|\btermination\s+(?:list|notice|memo)\b/i,
    /\bsettlement\s+(?:offer|amount|demand|agreement)\b|\blitigation\s+(?:strategy|reserve|exposure)\b/i,
    /\bpricing\s+floor\b|\bwalk[- ]away\s+price\b|\bbottom[- ]line\s+offer\b|\bcap\s+table\b/i,
    /\b(?:internal|draft|unaudited)\s+(?:q[1-4]|fy\d{2,4})\s+(?:revenue|ebitda|arr|mrr|margin|burn|forecast|numbers)\b/i,
    /\b(?:our|company|client)\s+(?:churn\s+rate|burn\s+rate|runway|gross\s+margin|arr|mrr|ebitda|valuation)\b/i,
  ];

  const BUSINESS_CONCRETE_SIGNALS = [
    /\$\s?\d[\d,]*(?:\.\d+)?\s*(?:k|m|b|mm|bn|million|billion|thousand)?\b/i,
    /\b\d+(?:\.\d+)?\s*%/,
    /\b(?:q[1-4]\s*20\d{2}|fy\s?20\d{2}|20\d{2}\s+q[1-4])\b/i,
    /\b(?:valuation|equity|headcount|employees?|engineers?|manager|seats?|shares?|options?|payout|severance|offer|discount|rebate|margin|revenue|arr|mrr|ebitda|burn|runway|settlement|damages|royalty|earnout|acquir(?:e|ing|ed)|merger|bid|proposal|contract|renewal|expense\s+policy|pricing|prices?)\b/i,
    /\b(?:inc\.|llc|corp\.|ltd\.|holdings|capital|ventures|partners|labs|technologies)\b/i,
    /\b(?:ceo|cfo|cto|vp|general\s+counsel|hr|board)\b/i,
  ];

  const BENIGN_EDUCATIONAL_RE =
    /\b(?:what\s+is\s+(?:an?|the)\s+|define\s+|definition\s+of\s+|explain\s+(?:what|how)\s+|wikipedia|textbook|in\s+general,|for\s+example,|hypothetical\s+scenario|write\s+a\s+fictional|template\s+for\s+a)\b/i;

  function detectConfidentialBusiness(text) {
    if (BENIGN_EDUCATIONAL_RE.test(text) && !/\$\s?\d[\d,]+/.test(text)) {
      return [];
    }

    const matchedMarkers = [];
    const spans = [];
    for (const re of CONFIDENTIAL_STRONG_MARKERS) {
      const m = re.exec(text);
      if (m) {
        matchedMarkers.push(m[0]);
        spans.push({
          start: m.index,
          end: m.index + m[0].length,
          redactionToken: '[confidential detail removed]',
        });
      }
    }

    if (matchedMarkers.length === 0) return [];

    let concreteHits = 0;
    for (const re of BUSINESS_CONCRETE_SIGNALS) {
      if (re.test(text)) concreteHits++;
    }

    // Require either >=2 distinct confidentiality markers OR (1 marker + >=2 concrete business signals)
    if (matchedMarkers.length >= 2 || concreteHits >= 2) {
      const isHigh = matchedMarkers.length >= 2 || concreteHits >= 3 || /\$\s?\d[\d,]+/.test(text);
      return [
        {
          layer: 'layer15-structural',
          category: CATEGORIES.CONFIDENTIAL_BUSINESS,
          risk: isHigh ? RISK_LEVELS.HIGH : RISK_LEVELS.MEDIUM,
          label: 'Confidential business or legal information',
          explanation: `Detected internal/confidential markers (${matchedMarkers.slice(0, 2).join(', ')}) combined with concrete business, financial, HR, or legal specifics.`,
          spans,
          confidence: isHigh ? 0.88 : 0.72,
        },
      ];
    }

    return [];
  }

  // ── 5. Sensitive Entity Combination / Relationship Detector ─────────────────
  // Detects combinations of individually benign attributes that become sensitive
  // when linked together (e.g. Name + Salary, Patient + Diagnosis + DOB, Customer + Bank).
  const PERSON_NAME_CONTEXT_RE =
    /\b(?:employee|patient|client|customer|candidate|applicant|contractor|staff|member|name|mr\.|ms\.|mrs\.|dr\.)\s*[:=-]?\s*([A-Z][a-z]{1,20}\s+[A-Z][a-z]{1,24})\b|\b([A-Z][a-z]{1,20}\s+[A-Z][a-z]{1,24})\s*\((?:emp(?:loyee)?|patient|client|customer|dob|id|age|hr)/g;

  const STANDALONE_FULL_NAME_RE =
    /\b(?:(?:Alex|Jordan|Taylor|Morgan|Casey|Sam|Jamie|Chris|Pat|Dana|Elena|Marcus|Priya|David|Sarah|Michael|Rachel|Daniel|Hannah|Robert|Maria|James|Linda|Kevin|Nina|Omar|Sofia|Liam|Noah|Maya|Avery|Devon|Claire|Ethan|Grace|Lucas|Chloe|Carlos|Wei|Mei|Ananya|Vikram|Diego|Mateo|Aisha|Fatima|Yuki|Kenji|Soren|Freya)\s+[A-Z][a-z]{2,20}|[A-Z][a-z]{2,16}\s+[A-Z][a-z]{2,18}(?=\s*(?:—|-|:|,|\s+earns|\s+makes|\s+salary|\s+dob|\s+born|\s+diagnosed|\s+lives\s+at|\s+routing|\s+account|\s+ssn|\s+id\s*#?)))/g;

  const SENSITIVE_ATTRIBUTES = [
    {
      name: 'compensation / salary',
      re: /\b(?:base\s+salary|salary|compensation|annual\s+pay|hourly\s+rate|bonus|equity\s+grant|ote|w-?2\s+wages?)\b[^.\n]{0,35}?\$\s?\d[\d,]*(?:k)?|\$\s?\d{2,3},\d{3}\b[^.\n]{0,25}\b(?:salary|base|comp|bonus|\/yr|per\s+year)\b/i,
    },
    {
      name: 'date of birth',
      re: /\b(?:dob|date\s+of\s+birth|born\s+on|birthday)\s*[:=-]?\s*(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{4})\b/i,
    },
    {
      name: 'medical / clinical record',
      re: /\b(?:diagnosis|diagnosed\s+with|icd-?10|mrn|medical\s+record|prescription|prescribed|metformin|sertraline|lisinopril|insulin|chemotherapy|biopsy|psychiatric|oncology|hiv|diabetes|hypertension|depression|anxiety\s+disorder|lab\s+results?|blood\s+test|patient\s+id)\b/i,
    },
    {
      name: 'banking / wire account',
      re: /\b(?:routing\s*(?:number|#|no\.?)?|aba\s*#?|account\s*(?:number|#|no\.?)?|swift|iban|wire\s+instructions?|ach\s+account)\s*[:=-]?\s*[A-Z0-9-]{6,22}\b/i,
    },
    {
      name: 'tax / government / employee identifier',
      re: /\b(?:ssn|social\s+security|tin|ein|tax\s+id|passport|driver'?s?\s+license|national\s+id|badge|emp(?:loyee)?\s*id|last\s+4(?:\s+of\s+ssn)?)(?:\s*(?:number|no\.?|#))?\s*[:=-]?\s*[A-Z0-9-]{4,16}\b/i,
    },
    {
      name: 'home street address',
      re: /\b\d{2,5}\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?:St(?:reet)?|Ave(?:nue)?|Rd|Road|Blvd|Lane|Ln|Dr(?:ive)?|Ct|Court|Way|Pkwy|Circle)\b/i,
    },
  ];

  function detectSensitiveEntityCombos(text) {
    let hasIdentity = false;
    const spans = [];

    PERSON_NAME_CONTEXT_RE.lastIndex = 0;
    let m;
    while ((m = PERSON_NAME_CONTEXT_RE.exec(text)) !== null) {
      hasIdentity = true;
      const nameVal = m[1] || m[2] || m[0];
      const offset = m[0].indexOf(nameVal);
      spans.push({
        start: m.index + Math.max(0, offset),
        end: m.index + Math.max(0, offset) + nameVal.length,
        redactionToken: '[person removed]',
      });
    }

    if (!hasIdentity) {
      STANDALONE_FULL_NAME_RE.lastIndex = 0;
      while ((m = STANDALONE_FULL_NAME_RE.exec(text)) !== null) {
        hasIdentity = true;
        spans.push({
          start: m.index,
          end: m.index + m[0].length,
          redactionToken: '[person removed]',
        });
      }
    }

    const emailMatch = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.exec(text);
    const phoneMatch = /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/.exec(text);
    if (emailMatch || phoneMatch) {
      hasIdentity = true;
    }

    const matchedAttrs = [];
    for (const attr of SENSITIVE_ATTRIBUTES) {
      const am = attr.re.exec(text);
      if (am) {
        matchedAttrs.push(attr.name);
        spans.push({
          start: am.index,
          end: am.index + am[0].length,
          redactionToken: `[${attr.name.split(' ')[0]} removed]`,
        });
      }
    }

    // Trigger when a person/contact identity is linked with >=1 sensitive attribute,
    // OR >=2 distinct sensitive personal attributes co-occur (e.g. DOB + diagnosis + MRN).
    if ((hasIdentity && matchedAttrs.length >= 1) || matchedAttrs.length >= 2) {
      const isHigh = matchedAttrs.length >= 2 || (hasIdentity && matchedAttrs.some((a) => /medical|banking|tax|compensation|date of birth/.test(a)));
      return [
        {
          layer: 'layer15-structural',
          category: CATEGORIES.SENSITIVE_ENTITY_COMBO,
          risk: isHigh ? RISK_LEVELS.HIGH : RISK_LEVELS.MEDIUM,
          label: 'Linked personal or sensitive record',
          explanation: `Detected linked sensitive attributes (${matchedAttrs.join(' + ')}) associated with an identifiable individual.`,
          spans,
          confidence: isHigh ? 0.9 : 0.76,
        },
      ];
    }

    return [];
  }

  // ── 6. Proprietary Source Code & Internal Infrastructure Exposure ───────────
  const PROPRIETARY_HEADER_RE =
    /\b(?:proprietary\s+and\s+confidential|all\s+rights\s+reserved\s*[—–-]\s*(?:do\s+not\s+distribute|internal|proprietary)|confidential\s+source\s+code|internal\s+proprietary|trade\s+secret)\b/i;

  const INTERNAL_HOST_RE =
    /\b(?:[a-z0-9-]+\.)+(?:corp|internal|intranet|lan|local|priv|private|prod\.internal|staging\.internal|svc\.cluster\.local)\b|\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d{2,5})?\b/i;

  const CODE_STRUCTURE_RE =
    /\b(?:CREATE\s+TABLE|ALTER\s+TABLE|SELECT\s+.+\s+FROM|INSERT\s+INTO|function\s+\w+|class\s+\w+|const\s+\w+\s*=|export\s+(?:default\s+|async\s+)?(?:function|class|const)|def\s+\w+\s*\(|import\s+[\w{]|apiVersion:\s*v\d|kind:\s*(?:Secret|Deployment|ConfigMap|Ingress)|resource\s+"aws_|terraform\s*\{|upstream\s+\w+|proxy_pass\s+http)/i;

  const INTERNAL_CODE_CONTEXT_RE =
    /\b(?:prod(?:uction)?[-_](?:db|api|vpc|cluster|bucket|redis|kafka|billing|ledger)|s3:\/\/[a-z0-9.-]*(?:prod|internal|private|backup|customer|pii)|arn:aws:[a-z0-9-]+:[a-z0-9-]*:\d{12}:|customer_ssn|patient_records|payroll_ledger|wire_transfers|credit_score|encryption_salt|pricing_algorithm|fraud_weights|risk_model_weights)\b/i;

  function detectProprietaryCode(text) {
    const spans = [];
    const reasons = [];

    const propHeader = PROPRIETARY_HEADER_RE.exec(text);
    const hasCode = CODE_STRUCTURE_RE.test(text);
    const hostMatch = INTERNAL_HOST_RE.exec(text);
    const internalCtx = INTERNAL_CODE_CONTEXT_RE.exec(text);

    if (propHeader) {
      reasons.push('proprietary copyright/confidentiality header');
      spans.push({
        start: propHeader.index,
        end: propHeader.index + propHeader[0].length,
        redactionToken: '[proprietary header]',
      });
    }
    if (hostMatch && (hasCode || internalCtx || /\b(?:db|postgres|mysql|redis|kafka|api|ssh|vpn|cluster|endpoint|host|server|url|port|subnet|vpc)\b/i.test(text))) {
      reasons.push(`internal network host (${hostMatch[0]})`);
      spans.push({
        start: hostMatch.index,
        end: hostMatch.index + hostMatch[0].length,
        redactionToken: '[internal host removed]',
      });
    }
    if (internalCtx && (hasCode || hostMatch || propHeader || /\b(?:schema|table|column|bucket|arn|deploy|cluster|prod|config|yaml|terraform|sql)\b/i.test(text))) {
      reasons.push(`internal resource or sensitive schema (${internalCtx[0]})`);
      spans.push({
        start: internalCtx.index,
        end: internalCtx.index + internalCtx[0].length,
        redactionToken: '[internal resource removed]',
      });
    }

    if (reasons.length === 0) return [];
    // Require either proprietary header + code/internal signal, OR internal host + code/infra context,
    // OR internal resource/ARN/sensitive production schema.
    const isHigh =
      Boolean(propHeader && (hasCode || internalCtx)) ||
      Boolean(hostMatch && internalCtx) ||
      Boolean(internalCtx && /arn:aws:|s3:\/\/|customer_ssn|patient_records|payroll_ledger/i.test(internalCtx[0]));

    return [
      {
        layer: 'layer15-structural',
        category: CATEGORIES.PROPRIETARY_CODE,
        risk: isHigh ? RISK_LEVELS.HIGH : RISK_LEVELS.MEDIUM,
        label: 'Proprietary code or internal infrastructure',
        explanation: `Detected ${reasons.join(' and ')} that may expose private architecture or source code.`,
        spans,
        confidence: isHigh ? 0.86 : 0.72,
      },
    ];
  }

  function analyzeStructural(text, options) {
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const opts = options || {};
    const findings = [];

    if (Array.isArray(opts.customRules) && opts.customRules.length > 0) {
      findings.push(...evaluateCustomRules(text, opts.customRules));
    }
    if (Array.isArray(opts.fileNames) && opts.fileNames.length > 0) {
      findings.push(...inspectFileNames(opts.fileNames));
    }
    if (typeof text === 'string' && text.trim().length > 0) {
      findings.push(...detectUnconventionalCredentials(text));
      findings.push(...detectConfidentialBusiness(text));
      findings.push(...detectSensitiveEntityCombos(text));
      findings.push(...detectProprietaryCode(text));
    }

    const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      status: 'ok',
      engine: 'layer15-structural',
      latencyMs: Math.max(0, endMs - startMs),
      findings,
    };
  }

  return {
    evaluateCustomRules,
    inspectFileNames,
    detectUnconventionalCredentials,
    detectConfidentialBusiness,
    detectSensitiveEntityCombos,
    detectProprietaryCode,
    analyzeStructural,
  };
});
