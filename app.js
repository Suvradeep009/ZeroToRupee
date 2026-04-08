/* ============================================================
   PROJECT-TO-INCOME ENGINE v4.0 — app.js
   LLM: Groq API (Llama 3.3 70B) — called directly from browser
   Market Intel: DuckDuckGo Instant Answer API
   ============================================================ */

const GROQ_API_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_MODEL   = 'llama-3.3-70b-versatile';
const DDG_BASE     = 'https://api.duckduckgo.com/';
const TIMEOUT_MS   = 60000; // 60s — Groq is fast but be safe

// ==================== STATE ====================
let marketState = {
  redditResults:  [],
  marketResults:  [],
  paperResults:   [],
  sentiment:      50,
  lastQuery:      '',
  intelReady:     false,
};

let groqApiKey = sessionStorage.getItem('groq_api_key') || '';

// ============================================================
// API KEY MANAGEMENT
// ============================================================

function initApiKeyUI() {
  if (groqApiKey) {
    document.getElementById('apiKeyInput').value = groqApiKey;
    setKeyStatus('key-set', 'KEY ACTIVE ✓');
  }
}

function saveApiKey() {
  const val = document.getElementById('apiKeyInput').value.trim();
  if (!val) { setKeyStatus('key-err', 'ENTER A KEY'); return; }
  if (!val.startsWith('gsk_')) {
    setKeyStatus('key-err', 'INVALID KEY FORMAT');
    return;
  }
  groqApiKey = val;
  sessionStorage.setItem('groq_api_key', val);
  setKeyStatus('key-set', 'KEY ACTIVE ✓');
}

function setKeyStatus(dotClass, text) {
  const dot  = document.getElementById('keyDot');
  const label = document.getElementById('keyStatusText');
  dot.className  = `key-dot ${dotClass}`;
  label.textContent = text;
  label.style.color = dotClass === 'key-set' ? '#00CC44'
                    : dotClass === 'key-err'  ? '#FF3333'
                    : '#888';
}

function toggleKeyVisibility() {
  const input = document.getElementById('apiKeyInput');
  const btn   = document.getElementById('btnShowKey');
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = '🙈';
  } else {
    input.type = 'password';
    btn.textContent = '👁';
  }
}

// ============================================================
// UTILS
// ============================================================

function debounce(fn, delay) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), delay); };
}

function extractKeywords(text) {
  const stopwords = new Set([
    'a','an','the','and','or','but','in','on','at','to','for','of','with',
    'this','that','is','are','was','it','i','my','we','our','from','which',
    'can','will','how','what','why','when','where','have','has','had','be',
    'been','am','as','do','does','did','by','about','into','so','if','then',
    'than','also','its','their','your','some','just','like','very','get'
  ]);
  return text
    .replace(/[^a-z0-9\s]/gi, ' ')
    .split(/\s+/)
    .filter(w => w.length > 3 && !stopwords.has(w.toLowerCase()))
    .slice(0, 5)
    .join(' ');
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatNum(n) {
  if (n == null || isNaN(n)) return '0';
  return n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
}

// ============================================================
// DDG INSTANT ANSWER API
// ============================================================

async function ddgFetch(query) {
  const url = `${DDG_BASE}?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  try {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) { return null; }
}

function parseDDGItems(data, limit = 8) {
  if (!data) return [];
  const items = [];

  if (data.Abstract && data.AbstractURL) {
    items.push({
      title:   data.Heading || data.AbstractSource || 'Overview',
      url:     data.AbstractURL,
      snippet: data.Abstract,
      source:  data.AbstractSource || '',
    });
  }

  (data.Results || []).forEach(r => {
    if (r.FirstURL && r.Text)
      items.push({ title: r.Text.split(' - ')[0], url: r.FirstURL, snippet: r.Text, source: '' });
  });

  const flatten = (topics) => {
    (topics || []).forEach(t => {
      if (t.Topics) flatten(t.Topics);
      else if (t.FirstURL && t.Text)
        items.push({ title: t.Text.split(' - ')[0], url: t.FirstURL, snippet: t.Text, source: '' });
    });
  };
  flatten(data.RelatedTopics);

  return items.filter(i => i.title && i.url).slice(0, limit);
}

// ============================================================
// SENTIMENT CALCULATION
// ============================================================

function calcSentiment(items) {
  if (!items.length) return 50;
  const bullish = ['profitable','revenue','income','success','market','customers','growth',
    'launch','saas','startup','monetize','sell','scale','opportunity','demand','popular'];
  const bearish = ['difficult','hard','fail','dead','free','deprecated','broken',
    'illegal','spam','risky','saturated','loss','struggle'];
  let score = 50;
  const text = items.map(i => (i.title + ' ' + i.snippet).toLowerCase()).join(' ');
  bullish.forEach(w => { if (text.includes(w)) score += 3; });
  bearish.forEach(w => { if (text.includes(w)) score -= 2; });
  return Math.max(5, Math.min(95, score));
}

// ============================================================
// INPUT + DEBOUNCED FETCH
// ============================================================

const debouncedFetch = debounce((text) => {
  if (text.length > 20) fetchMarketIntelligence(text);
}, 1400);

function onInputChange(el) {
  const count = el.value.length;
  const max   = el.getAttribute('maxlength') || 1000;
  const display = document.getElementById('charCount');
  display.textContent = `${count} / ${max}`;
  display.style.color = count > max * 0.85 ? '#FF5533' : '#888';
  debouncedFetch(el.value.trim());
}

// ============================================================
// NAVBAR INTEL STATUS
// ============================================================

function setIntelStatus(state) {
  const dot    = document.getElementById('intelDot');
  const label  = document.getElementById('intelLabel');
  const sbLive = document.getElementById('sbLive');
  const map = {
    idle:     { dot: 'idle',     label: 'MARKET INTEL: IDLE',  sb: 'IDLE'       },
    scanning: { dot: 'scanning', label: 'SCANNING VIA DDG...', sb: 'SCANNING...' },
    ready:    { dot: 'ready',    label: 'INTEL: READY',        sb: 'LIVE ●'     },
    error:    { dot: 'error',    label: 'INTEL: PARTIAL',      sb: 'PARTIAL'    },
  };
  const s = map[state] || map.idle;
  dot.className     = `intel-dot ${s.dot}`;
  label.textContent = s.label;
  sbLive.textContent = s.sb;
}

// ============================================================
// RENDER — REDDIT PANEL
// ============================================================

function renderReddit(items) {
  const body  = document.getElementById('redditBody');
  const count = document.getElementById('redditCount');
  if (!items.length) {
    body.innerHTML = '<div class="intel-placeholder">No Reddit signals found via DuckDuckGo.</div>';
    count.textContent = '0';
    document.getElementById('redditStatNum').textContent = '0';
    return;
  }
  count.textContent = items.length;
  document.getElementById('redditStatNum').textContent = items.length;
  body.innerHTML = '';
  items.forEach((item, i) => {
    const a = document.createElement('a');
    a.className = 'reddit-item';
    a.href = item.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.animationDelay = `${i * 0.06}s`;
    const subMatch = item.url.match(/reddit\.com\/r\/([^/]+)/);
    const sub = subMatch ? subMatch[1] : 'reddit';
    const snippet = item.snippet.length > 100 ? item.snippet.slice(0, 100) + '...' : item.snippet;
    a.innerHTML = `
      <div class="ri-title">${escapeHtml(item.title)}</div>
      <div class="ri-meta">
        <span class="ri-sub">r/${escapeHtml(sub)}</span>
        <span class="ri-score">${escapeHtml(snippet)}</span>
      </div>`;
    body.appendChild(a);
  });
}

// ============================================================
// RENDER — MARKET/RESEARCH PANEL
// ============================================================

function renderScience(items) {
  const body  = document.getElementById('scienceBody');
  const count = document.getElementById('scienceCount');
  if (!items.length) {
    body.innerHTML = '<div class="intel-placeholder">No market signals found via DuckDuckGo.</div>';
    count.textContent = '0';
    document.getElementById('paperStatNum').textContent = '0';
    return;
  }
  count.textContent = items.length;
  document.getElementById('paperStatNum').textContent = items.length;
  body.innerHTML = '';
  items.forEach((item, i) => {
    const a = document.createElement('a');
    a.className = 'sci-item';
    a.href = item.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.style.animationDelay = `${i * 0.07}s`;
    const snippet = item.snippet.length > 90 ? item.snippet.slice(0, 90) + '...' : item.snippet;
    const host = (() => { try { return new URL(item.url).hostname.replace('www.', ''); } catch { return ''; } })();
    a.innerHTML = `
      <div class="sci-title">${escapeHtml(item.title)}</div>
      <div class="sci-meta">
        ${host ? `<span class="sci-year">${escapeHtml(host)}</span>` : ''}
        ${item.source ? `<span class="sci-citations">${escapeHtml(item.source)}</span>` : ''}
        <span class="sci-venue">${escapeHtml(snippet)}</span>
      </div>`;
    body.appendChild(a);
  });
}

// ============================================================
// RENDER — SENTIMENT
// ============================================================

function renderSentiment(score) {
  document.getElementById('sentimentFill').style.width = `${score}%`;
  const el = document.getElementById('sentimentText');
  el.className = 'stag active';
  if (score >= 68) {
    el.textContent = 'BULLISH'; el.style.background = '#00CC44'; el.style.color = '#000';
  } else if (score >= 40) {
    el.textContent = 'NEUTRAL'; el.style.background = '#FFD600'; el.style.color = '#000';
  } else {
    el.textContent = 'BEARISH'; el.style.background = '#FF3333'; el.style.color = '#fff';
  }
}

// ============================================================
// LIVE TICKER
// ============================================================

function updateTicker(redditItems, intelItems) {
  const track = document.getElementById('tickerTrack');
  const items = [];
  redditItems.slice(0, 4).forEach(i =>
    items.push(`<span class="ticker-item reddit">🔴 ${escapeHtml(i.title.slice(0, 60))}${i.title.length > 60 ? '...' : ''}</span>`));
  intelItems.slice(0, 4).forEach(i =>
    items.push(`<span class="ticker-item science">🔬 ${escapeHtml(i.title.slice(0, 60))}${i.title.length > 60 ? '...' : ''}</span>`));
  if (!items.length) return;
  track.innerHTML = [...items, ...items].join('<span class="ticker-item"> /// </span>');
}

// ============================================================
// FETCH MARKET INTELLIGENCE (DDG)
// ============================================================

async function fetchMarketIntelligence(text) {
  if (text === marketState.lastQuery) return;
  marketState.lastQuery = text;
  setIntelStatus('scanning');

  document.getElementById('redditBody').innerHTML =
    '<div class="intel-placeholder"><span class="ph-spinner">⟳</span> Querying DuckDuckGo...</div>';
  document.getElementById('scienceBody').innerHTML =
    '<div class="intel-placeholder"><span class="ph-spinner">⟳</span> Querying DuckDuckGo...</div>';

  const kw = extractKeywords(text);
  const [ddgReddit, ddgMarket, ddgPaper] = await Promise.all([
    ddgFetch(`site:reddit.com ${kw} startup monetize`),
    ddgFetch(`${kw} market analysis startup business`),
    ddgFetch(`${kw} research paper study academic`),
  ]);

  const redditItems = parseDDGItems(ddgReddit, 8);
  const marketItems = parseDDGItems(ddgMarket, 6);
  const paperItems  = parseDDGItems(ddgPaper,  6);

  const intelSet = new Map();
  [...marketItems, ...paperItems].forEach(i => { if (!intelSet.has(i.url)) intelSet.set(i.url, i); });
  const intelItems = [...intelSet.values()].slice(0, 8);

  marketState.redditResults = redditItems;
  marketState.marketResults = marketItems;
  marketState.paperResults  = paperItems;
  marketState.sentiment     = calcSentiment([...redditItems, ...intelItems]);
  marketState.intelReady    = true;

  renderReddit(redditItems);
  renderScience(intelItems);
  renderSentiment(marketState.sentiment);
  updateTicker(redditItems, intelItems);
  setIntelStatus(redditItems.length || intelItems.length ? 'ready' : 'error');
}

// ============================================================
// BUILD MARKET CONTEXT → injected into Llama prompt
// ============================================================

function buildMarketContext() {
  const ctx = [];
  if (marketState.redditResults.length) {
    ctx.push('REDDIT COMMUNITY SIGNALS (via DuckDuckGo):');
    marketState.redditResults.slice(0, 5).forEach(r =>
      ctx.push(`- "${r.title}" | ${r.snippet.slice(0, 100)}`));
  }
  const combined = [...marketState.marketResults, ...marketState.paperResults];
  if (combined.length) {
    ctx.push('\nMARKET & RESEARCH SIGNALS (via DuckDuckGo):');
    combined.slice(0, 5).forEach(r =>
      ctx.push(`- "${r.title}" | ${r.snippet.slice(0, 100)}`));
    ctx.push(`\nOverall market sentiment: ${marketState.sentiment}/100 (${
      marketState.sentiment >= 68 ? 'BULLISH' : marketState.sentiment >= 40 ? 'NEUTRAL' : 'BEARISH'
    })`);
  }
  return ctx.join('\n');
}

// ============================================================
// BUILD GROQ PROMPT
// ============================================================

function buildPrompt(projectText, marketContext) {
  return `You are an expert startup monetization strategist and product launch consultant. Analyze the following student project and return a complete monetization blueprint in JSON.

PROJECT DESCRIPTION:
${projectText}

${marketContext ? `LIVE MARKET INTELLIGENCE:\n${marketContext}\n` : ''}
Return ONLY a valid JSON object with EXACTLY this structure — no markdown, no backticks, no extra text:

{
  "target_users": ["Specific user group 1", "Specific user group 2", "Specific user group 3"],
  "monetization_paths": [
    {"title": "Strategy Name", "description": "Detailed, actionable description of how to implement this monetization strategy for this specific project"},
    {"title": "Strategy Name 2", "description": "..."},
    {"title": "Strategy Name 3", "description": "..."}
  ],
  "pricing_strategy": "Detailed explanation of recommended pricing model with specific price points and tiers (e.g., Free tier with X features, ₹499/month Pro with Y features, ₹1999/month Team)",
  "implementation_plan": [
    {
      "phase": "Phase 1: Foundation & Setup",
      "duration": "Week 1–2",
      "steps": [
        "Concrete, specific action step with exact tools/platforms to use",
        "Another concrete step with measurable outcome",
        "Step 3",
        "Step 4"
      ]
    },
    {
      "phase": "Phase 2: Build & Package",
      "duration": "Week 3–4",
      "steps": [
        "Step 1",
        "Step 2",
        "Step 3",
        "Step 4"
      ]
    },
    {
      "phase": "Phase 3: Launch & Acquire",
      "duration": "Week 5–6",
      "steps": [
        "Step 1",
        "Step 2",
        "Step 3",
        "Step 4"
      ]
    },
    {
      "phase": "Phase 4: Scale & Monetize",
      "duration": "Month 2–3",
      "steps": [
        "Step 1",
        "Step 2",
        "Step 3",
        "Step 4"
      ]
    }
  ]
}

IMPORTANT: Make every step SPECIFIC and ACTIONABLE for this exact project. Use real platform names, real numbers, real tools. Return ONLY the JSON object.`;
}

// ============================================================
// CALL GROQ API
// ============================================================

async function callGroq(projectText, marketContext, signal) {
  if (!groqApiKey) throw new Error('NO_API_KEY: Enter your Groq API key above.');

  const prompt = buildPrompt(projectText, marketContext);

  const res = await fetch(GROQ_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${groqApiKey}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.7,
      max_tokens: 2048,
      response_format: { type: 'json_object' },
    }),
    signal,
  });

  if (res.status === 401) throw new Error('INVALID_API_KEY: Check your Groq key.');
  if (res.status === 429) throw new Error('RATE_LIMITED: Groq free tier limit hit. Wait a moment.');
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GROQ_ERROR ${res.status}: ${body.slice(0, 120)}`);
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('EMPTY_RESPONSE: Groq returned no content.');

  // Parse the JSON the model returned
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (_) {
    // Try to extract JSON block if model wrapped it
    const match = content.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('PARSE_ERROR: Could not extract JSON from model response.');
    parsed = JSON.parse(match[0]);
  }

  if (!parsed.target_users || !parsed.monetization_paths || !parsed.pricing_strategy || !parsed.implementation_plan)
    throw new Error('MALFORMED_RESPONSE: Missing required fields in model output.');

  return parsed;
}

// ============================================================
// RESET ENGINE
// ============================================================

function resetEngine() {
  document.getElementById('outputDashboard').classList.remove('visible');
  document.getElementById('projectInput').value = '';
  document.getElementById('charCount').textContent = '0 / 1000';
  document.getElementById('submitBtn').style.display = 'inline-flex';
  dismissError();
  marketState = { redditResults: [], marketResults: [], paperResults: [], sentiment: 50, lastQuery: '', intelReady: false };
  document.getElementById('redditBody').innerHTML  =
    '<div class="intel-placeholder"><span class="ph-spinner">⟳</span> Type your project to scan Reddit...</div>';
  document.getElementById('scienceBody').innerHTML =
    '<div class="intel-placeholder"><span class="ph-spinner">⟳</span> Type your project to fetch intelligence...</div>';
  document.getElementById('redditCount').textContent  = '0';
  document.getElementById('scienceCount').textContent = '0';
  document.getElementById('sentimentFill').style.width   = '0%';
  document.getElementById('redditStatNum').textContent   = '—';
  document.getElementById('paperStatNum').textContent    = '—';
  document.getElementById('sentimentText').textContent   = 'SCANNING';
  document.getElementById('sentimentText').style.background = '#FFD600';
  document.getElementById('sentimentText').style.color   = '#000';
  setIntelStatus('idle');
  document.querySelector('.input-zone').scrollIntoView({ behavior: 'smooth' });
}

// ============================================================
// ERROR BANNER
// ============================================================

function showError(message) {
  const banner = document.getElementById('errorBanner');
  banner.querySelector('.error-text').textContent = message || 'ERR: API CALL FAILED.';
  banner.classList.add('visible');
}

function dismissError() {
  document.getElementById('errorBanner').classList.remove('visible');
}

// ============================================================
// TERMINAL LOADER
// ============================================================

const LOADER_STEPS = [
  { id: 'tLine1', text: '> CONNECTING TO GROQ API (LLAMA-3.3-70B)...', delay: 0    },
  { id: 'tLine2', text: '> INJECTING DDG MARKET INTELLIGENCE...',       delay: 900  },
  { id: 'tLine3', text: '> RUNNING MONETIZATION ANALYSIS...',           delay: 1900 },
  { id: 'tLine4', text: '> COMPILING BLUEPRINT...',                      delay: 2900 },
];
let loaderInterval = null;
let stepTimeouts   = [];

function startLoader() {
  document.getElementById('terminalLoader').style.display = 'block';
  LOADER_STEPS.forEach(s => { document.getElementById(s.id).style.display = 'none'; });
  LOADER_STEPS.forEach(s => stepTimeouts.push(setTimeout(() => {
    document.getElementById(s.id).style.display = 'block';
  }, s.delay)));
  let p = 0;
  loaderInterval = setInterval(() => {
    p = Math.min(p + Math.random() * 7 + 2, 93);
    updateProgressBar(p);
  }, 380);
}

function updateProgressBar(pct) {
  const filled = Math.round((pct / 100) * 10);
  document.getElementById('progressBar').textContent     = '[' + '█'.repeat(filled) + ' '.repeat(10 - filled) + ']';
  document.getElementById('progressPercent').textContent = Math.round(pct) + '%';
}

function stopLoader(success = true) {
  clearInterval(loaderInterval);
  stepTimeouts.forEach(clearTimeout);
  stepTimeouts = [];
  if (success) {
    updateProgressBar(100);
    setTimeout(() => { document.getElementById('terminalLoader').style.display = 'none'; }, 500);
  } else {
    document.getElementById('terminalLoader').style.display = 'none';
  }
}

// ============================================================
// RENDER OUTPUT DASHBOARD
// ============================================================

function renderOutput(data) {
  // Card 1 — Target Users
  const usersList = document.getElementById('targetUsersList');
  usersList.innerHTML = '';
  (data.target_users || []).forEach((user, i) => {
    const li = document.createElement('li');
    li.textContent = user;
    li.style.animationDelay = `${i * 0.1}s`;
    usersList.appendChild(li);
  });

  // Card 2 — Monetization Paths
  const pathsContainer = document.getElementById('monetizationPaths');
  pathsContainer.innerHTML = '';
  (data.monetization_paths || []).forEach((path, i) => {
    const item = document.createElement('div');
    item.className = 'path-item';
    item.style.animationDelay = `${i * 0.12}s`;
    item.innerHTML = `
      <div class="path-title">${escapeHtml(path.title || `Path ${i + 1}`)}</div>
      <p class="path-desc">${escapeHtml(path.description || '')}</p>`;
    pathsContainer.appendChild(item);
  });

  // Card 3 — Pricing
  const pricingEl = document.getElementById('pricingStrategy');
  pricingEl.textContent = data.pricing_strategy || '';
  const badge = document.getElementById('pricingBadge');
  const pt = (data.pricing_strategy || '').toLowerCase();
  if      (pt.includes('freemium'))     badge.textContent = '⚡ FREEMIUM MODEL';
  else if (pt.includes('subscription')) badge.textContent = '🔁 SUBSCRIPTION MODEL';
  else if (pt.includes('one-time') || pt.includes('one time')) badge.textContent = '💳 ONE-TIME PURCHASE';
  else if (pt.includes('saas'))         badge.textContent = '☁ SAAS MODEL';
  else                                   badge.textContent = '✓ STRATEGY LOADED';

  renderSources();
  renderImplementationPlan(data.implementation_plan || []);

  const dashboard = document.getElementById('outputDashboard');
  dashboard.classList.add('visible');
  setTimeout(() => dashboard.scrollIntoView({ behavior: 'smooth', block: 'start' }), 200);
}

function renderSources() {
  const list = document.getElementById('sourcesList');
  list.innerHTML = '';
  marketState.redditResults.slice(0, 4).forEach(r => {
    const a = document.createElement('a');
    a.className   = 'source-tag reddit';
    a.href        = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = `\uD83D\uDD34 ${r.title.slice(0, 50)}`;
    list.appendChild(a);
  });
  [...marketState.marketResults, ...marketState.paperResults].slice(0, 4).forEach(r => {
    const a = document.createElement('a');
    a.className   = 'source-tag science';
    a.href        = r.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.textContent = `\uD83D\uDD2C ${r.title.slice(0, 50)}`;
    list.appendChild(a);
  });
}

// ============================================================
// RENDER IMPLEMENTATION PLAN
// ============================================================

function renderImplementationPlan(phases) {
  const container = document.getElementById('implPhases');
  container.innerHTML = '';

  // Remove old timeline if any
  const oldTimeline = document.querySelector('.impl-timeline');
  if (oldTimeline) oldTimeline.remove();

  if (!phases.length) {
    container.innerHTML = '<div style="padding:2rem;font-family:var(--mono);color:#aaa;font-size:0.8rem;">No implementation plan returned.</div>';
    return;
  }

  // Build phase cards
  phases.forEach((phase, pi) => {
    const card = document.createElement('div');
    card.className = 'phase-card';
    card.style.animationDelay = `${pi * 0.15}s`;

    const steps = (phase.steps || []);
    const stepsHtml = steps.map((step, si) => `
      <div class="step-item" style="animation-delay:${(pi * 0.15) + (si * 0.07)}s">
        <span class="step-num">${String(si + 1).padStart(2, '0')}</span>
        <span class="step-text">${escapeHtml(step)}</span>
      </div>`).join('');

    card.innerHTML = `
      <div class="phase-header">
        <div class="phase-number">// PHASE ${pi + 1}</div>
        <div class="phase-name">${escapeHtml(phase.phase || `Phase ${pi + 1}`)}</div>
        <span class="phase-duration">\u23F1 ${escapeHtml(phase.duration || '')}</span>
      </div>
      <div class="phase-steps">${stepsHtml}</div>`;

    container.appendChild(card);
  });

  // Build timeline bar after phases
  const timeline = document.createElement('div');
  timeline.className = 'impl-timeline';
  phases.forEach((phase, i) => {
    const tp = document.createElement('div');
    tp.className = 'timeline-phase';
    tp.innerHTML = `
      <span class="timeline-dot"></span>
      <span class="timeline-label">${escapeHtml(phase.duration || `Phase ${i + 1}`)}</span>
      ${i < phases.length - 1 ? '<span class="timeline-line"></span>' : ''}`;
    timeline.appendChild(tp);
  });
  container.parentElement.appendChild(timeline);
}

// ============================================================
// MAIN: ANALYZE PROJECT
// ============================================================

async function analyzeProject() {
  const input = document.getElementById('projectInput');
  const text  = input.value.trim();

  if (!text || text.length < 10) {
    input.focus();
    input.style.outline = '3px solid #FF3333';
    setTimeout(() => { input.style.outline = ''; }, 1500);
    return;
  }

  if (!groqApiKey) {
    document.getElementById('apiKeyInput').focus();
    showError('ERR: NO GROQ API KEY — Enter your key in the bar above and click SAVE KEY.');
    return;
  }

  dismissError();
  document.getElementById('outputDashboard').classList.remove('visible');
  document.getElementById('submitBtn').style.display = 'none';
  startLoader();

  if (!marketState.intelReady) fetchMarketIntelligence(text);

  const controller = new AbortController();
  const timeoutId  = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const marketContext = buildMarketContext();
    const data = await callGroq(text, marketContext, controller.signal);
    clearTimeout(timeoutId);
    stopLoader(true);
    renderOutput(data);
  } catch (err) {
    clearTimeout(timeoutId);
    stopLoader(false);
    document.getElementById('submitBtn').style.display = 'inline-flex';

    if (err.name === 'AbortError')
      showError('ERR: REQUEST TIMED OUT (60s). Try again.');
    else if (err.message.startsWith('NO_API_KEY'))
      showError('ERR: NO GROQ API KEY — Enter your key in the bar above.');
    else if (err.message.startsWith('INVALID_API_KEY'))
      showError('ERR: INVALID GROQ API KEY — Check console.groq.com.');
    else if (err.message.startsWith('RATE_LIMITED'))
      showError('ERR: GROQ RATE LIMIT HIT — Wait a moment and try again.');
    else
      showError(`ERR: ${err.message.toUpperCase().slice(0, 120)}`);

    console.error('[Engine] Groq Error:', err);
  }
}

// ============================================================
// KEYBOARD SHORTCUTS
// ============================================================

document.getElementById('projectInput').addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') analyzeProject();
});

document.addEventListener('keydown', (e) => {
  if (e.shiftKey && e.key === 'D') {
    const input = document.getElementById('projectInput');
    input.value = 'A Python FastAPI service that scrapes housing listings and sends real-time Telegram alerts to students when new off-campus rentals match their budget, distance, and pet-filter preferences. Built with BeautifulSoup, SQLite, and deployed on a Raspberry Pi.';
    onInputChange(input);
    input.focus();
  }
});

// ============================================================
// INIT
// ============================================================

initApiKeyUI();
