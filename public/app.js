// Browser side: turn the upload into page images, send each page to the chosen models,
// and show the results next to the page image.
import * as pdfjs from '/vendor/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let MODELS = [];
let pages = [];          // [{ no, dataUrl, base64, mime }]
const results = {};      // results[pageNo][modelKey] = response
const checks = {};       // checks[pageNo][modelKey] = { marks: { pieceIndex: 'ok' | 'wrong' }, missed: n }
let running = false;
let run = null;          // current history entry: { id, name, created }
let savedImages = new Set(); // page numbers whose image is already in history

// ---------- setup ----------

const info = await fetch('/api/models').then((r) => r.json());
MODELS = info.models;
$('mode').hidden = !info.mock;

// ---------- models + API keys ----------
// Models are grouped by provider. A provider's key field shows once one of its models is ticked.
// Keys live in the page (and in localStorage only if "Remember" is ticked).
// Model ID edits are not secret, so they are always remembered.

const PROVIDERS = {
  anthropic: { group: 'Claude', keyLabel: 'Anthropic API key', placeholder: 'sk-ant-…', where: 'console.anthropic.com' },
  google: { group: 'Gemini', keyLabel: 'Gemini API key', placeholder: 'AIza…', where: 'aistudio.google.com' },
};
const DEFAULT_PICKED = ['gemini-flash']; // model keys from models.js ticked when the page opens
const KEY_STORE = 'modeltest.keys';
const ID_STORE = 'modeltest.modelIds';
const load = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };

const savedKeys = load(KEY_STORE);
const modelIds = load(ID_STORE);
const providers = [...new Set(MODELS.map((m) => m.provider))];

const keyFor = (provider) => $(`key-${provider}`)?.value.trim() || '';
const hasKey = (provider) => info.mock || !!keyFor(provider) || !!info.envKeys?.[provider];
const idFor = (key) => modelIds[key] || MODELS.find((m) => m.key === key).id;
const providerOf = (key) => MODELS.find((m) => m.key === key).provider;

$('models').innerHTML = providers.map((pv) => {
  const P = PROVIDERS[pv] || { group: pv, keyLabel: `${pv} API key`, placeholder: '', where: '' };
  const envNote = info.envKeys?.[pv] ? 'Leave empty to use the key from .env.' : `Get one at ${P.where}.`;
  return `
  <div class="group" data-provider="${esc(pv)}">
    <div class="gtitle">${esc(P.group)}</div>
    ${MODELS.filter((m) => m.provider === pv).map((m) => `
    <div class="model" data-key="${esc(m.key)}">
      <input type="checkbox" id="m-${esc(m.key)}" value="${esc(m.key)}" ${DEFAULT_PICKED.includes(m.key) ? 'checked' : ''}>
      <div>
        <label for="m-${esc(m.key)}">${esc(m.label)} <small>${esc(m.note || '')} · $${m.price.input} in / $${m.price.output} out per 1M</small></label>
        <input class="mid" type="text" spellcheck="false" value="${esc(idFor(m.key))}" placeholder="${esc(m.id)}" title="Model ID sent to the provider (default: ${esc(m.id)})">
      </div>
    </div>`).join('')}
    <label class="key" hidden>${esc(P.keyLabel)}
      <input id="key-${esc(pv)}" class="keyinput" type="password" autocomplete="off" spellcheck="false" placeholder="${esc(P.placeholder)}" value="${esc(savedKeys[pv] || '')}">
      <small>${esc(envNote)}</small>
    </label>
  </div>`;
}).join('');
$('remember').checked = Object.keys(savedKeys).length > 0;

function saveKeys() {
  if ($('remember').checked) localStorage.setItem(KEY_STORE, JSON.stringify(Object.fromEntries(providers.map((pv) => [pv, keyFor(pv)]))));
  else localStorage.removeItem(KEY_STORE);
}

document.querySelectorAll('#models .keyinput').forEach((el) => el.addEventListener('input', () => { saveKeys(); updateRun(); }));
$('remember').addEventListener('change', saveKeys);
$('showkeys').addEventListener('change', (e) => {
  document.querySelectorAll('#models .keyinput').forEach((el) => { el.type = e.target.checked ? 'text' : 'password'; });
});

document.querySelectorAll('#models .model').forEach((row) => {
  const key = row.dataset.key;
  const def = MODELS.find((m) => m.key === key).id;
  const mid = row.querySelector('.mid');
  mid.addEventListener('change', () => {
    const v = mid.value.trim();
    if (!v || v === def) { delete modelIds[key]; mid.value = def; } else modelIds[key] = v;
    localStorage.setItem(ID_STORE, JSON.stringify(modelIds));
  });
  row.querySelector('input[type=checkbox]').addEventListener('change', () => {
    updateModels();
    if (pages.length && !running) renderPages();
  });
});

// Show a provider's key field only while one of its models is ticked (never in mock mode).
function updateModels() {
  document.querySelectorAll('#models .group').forEach((g) => {
    const picked = !!g.querySelector('.model input[type=checkbox]:checked');
    g.querySelector('.key').hidden = info.mock || !picked;
    g.classList.toggle('on', picked);
  });
  updateRun();
}

// Run needs pages, at least one model, and a key for every picked model's provider.
function updateRun() {
  const picked = pickedModels();
  const missing = [...new Set(picked.map(providerOf))].filter((pv) => !hasKey(pv));
  $('keywarn').textContent = missing.length
    ? `Paste the ${missing.map((pv) => PROVIDERS[pv]?.keyLabel || pv).join(' and ')} to run.`
    : (!picked.length ? 'Tick at least one model.' : '');
  $('run').disabled = running || !pages.length || !picked.length || missing.length > 0;
}
updateModels();

$('file').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  if (!files.length) return;
  $('fileinfo').textContent = 'Preparing pages…';
  pages = [];
  for (const f of files) {
    if (f.type === 'application/pdf') pages.push(...await pdfToImages(f, Number($('dpi').value)));
    else pages.push(await imageFile(f));
  }
  pages.forEach((p, i) => { p.no = i + 1; p.file = `page-${p.no}${IMG_EXT[p.mime] || '.png'}`; });
  Object.keys(results).forEach((k) => delete results[k]);
  Object.keys(checks).forEach((k) => delete checks[k]);
  run = null;
  savedImages = new Set();
  fileName = files.map((f) => f.name).join(', ');
  $('savestate').textContent = '';
  $('fileinfo').textContent = `${pages.length} page${pages.length === 1 ? '' : 's'} ready`;
  updateRun();
  renderPages();
  renderSummary();
});

const IMG_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg' };
let fileName = '';

$('dpi').addEventListener('change', () => { if ($('file').files.length) $('file').dispatchEvent(new Event('change')); });

async function pdfToImages(file, dpi) {
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const out = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const viewport = page.getViewport({ scale: dpi / 72 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/png');
    out.push({ dataUrl, base64: dataUrl.split(',')[1], mime: 'image/png', w: canvas.width, h: canvas.height });
  }
  return out;
}

function imageFile(file) {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve({ dataUrl: r.result, base64: String(r.result).split(',')[1], mime: file.type || 'image/png' });
    r.readAsDataURL(file);
  });
}

function pickedPages() {
  const v = $('range').value.trim();
  if (!v || v === 'all') return pages;
  const keep = new Set();
  v.split(',').forEach((part) => {
    const [a, b] = part.split('-').map((x) => Number(x.trim()));
    for (let n = a; n <= (b || a); n++) keep.add(n);
  });
  return pages.filter((p) => keep.has(p.no));
}

function pickedModels() {
  return [...document.querySelectorAll('#models .model input[type=checkbox]:checked')].map((i) => i.value);
}

// ---------- run ----------

$('run').addEventListener('click', async () => {
  const todo = pickedPages();
  const models = pickedModels();
  if (!todo.length || !models.length || running) return;
  run ??= { id: `${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`, name: fileName || 'Untitled', created: new Date().toISOString() };
  running = true;
  $('run').disabled = true;
  renderPages();
  let done = 0;
  const total = todo.length * models.length;
  for (const p of todo) {
    await Promise.all(models.map(async (key) => {
      await runOne(p, key);
      done++;
      $('progress').textContent = `${done} / ${total} done`;
    }));
  }
  running = false;
  updateRun();
  $('download').disabled = false;
  $('progress').textContent = `Finished ${total} reads`;
});

async function runOne(p, key) {
  results[p.no] ??= {};
  results[p.no][key] = { pending: true };
  renderCell(p.no, key);
  try {
    await ensureBase64(p);
    const res = await fetch('/api/read', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelKey: key, modelId: idFor(key), apiKey: keyFor(MODELS.find((m) => m.key === key).provider), imageBase64: p.base64, mimeType: p.mime, pageNo: p.no, layoutHint: $('layout').value }),
    }).then((r) => r.json());
    results[p.no][key] = res;
  } catch (err) {
    results[p.no][key] = { error: err.message };
  }
  (checks[p.no] ??= {})[key] = { marks: {}, missed: 0 }; // a new answer needs a new check
  renderCell(p.no, key);
  renderSummary();
  scheduleSave();
}

// Pages opened from history only have an image URL; load the bytes before a re-run.
async function ensureBase64(p) {
  if (p.base64) return;
  const blob = await fetch(p.dataUrl).then((r) => r.blob());
  p.base64 = await new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1]);
    fr.readAsDataURL(blob);
  });
}

// ---------- checking ----------

function cellCheck(no, key) {
  return ((checks[no] ??= {})[key] ??= { marks: {}, missed: 0 });
}

function scoreOf(c, total) {
  const vals = Object.values(c?.marks || {});
  const ok = vals.filter((v) => v === 'ok').length;
  const missed = c?.missed || 0;
  const denom = vals.length + missed;
  return { checked: vals.length, ok, wrong: vals.length - ok, missed, total, acc: denom ? ok / denom : null };
}

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);

function updateReview(el, no, key) {
  const box = el.querySelector('[data-score]');
  if (!box) return;
  const s = scoreOf(cellCheck(no, key), (results[no]?.[key]?.json?.pieces || []).length);
  box.innerHTML = `${s.checked}/${s.total} checked · <span class="ok">${s.ok} ✓</span> · <span class="bad">${s.wrong} ✗</span>${s.missed ? ` · ${s.missed} missed` : ''} · <b>${pct(s.acc)}</b>`;
}

// ---------- history ----------

let saveTimer = null;
function scheduleSave() {
  if (!run) return;
  clearTimeout(saveTimer);
  $('savestate').textContent = '· saving…';
  saveTimer = setTimeout(saveRun, 800);
}

function modelSummary() {
  return MODELS.map((m) => {
    const rs = Object.entries(results).map(([no, byModel]) => [no, byModel[m.key]]).filter(([, r]) => r && !r.pending);
    if (!rs.length) return null;
    let ok = 0, checked = 0, missed = 0, cost = 0, pieces = 0;
    rs.forEach(([no, r]) => {
      const s = scoreOf(checks[no]?.[m.key], (r.json?.pieces || []).length);
      ok += s.ok; checked += s.checked; missed += s.missed; cost += r.cost || 0; pieces += s.total;
    });
    return { key: m.key, label: m.label, modelId: rs.find(([, r]) => r.modelId)?.[1].modelId || idFor(m.key), pages: rs.length, pieces, checked, ok, missed, accuracy: checked + missed ? ok / (checked + missed) : null, cost };
  }).filter(Boolean);
}

async function saveRun() {
  if (!run) return;
  const ranPages = pages.filter((p) => results[p.no]);
  const images = {};
  for (const p of ranPages) {
    if (savedImages.has(p.no)) continue;
    await ensureBase64(p);
    images[p.no] = { mime: p.mime, base64: p.base64 };
  }
  const body = {
    ...run,
    layout: $('layout').value,
    dpi: $('dpi').value,
    models: [...new Set(Object.values(results).flatMap((byModel) => Object.keys(byModel)))],
    pages: ranPages.map((p) => ({ no: p.no, w: p.w, h: p.h, mime: p.mime, file: p.file })),
    results: Object.fromEntries(Object.entries(results).map(([no, byModel]) => [no, Object.fromEntries(Object.entries(byModel).filter(([, r]) => !r.pending))])),
    checks,
    summary: modelSummary(),
    images,
  };
  try {
    const r = await fetch('/api/history', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((x) => x.json());
    if (r.error) throw new Error(r.error);
    Object.keys(images).forEach((no) => savedImages.add(Number(no)));
    $('savestate').textContent = `· saved ${new Date().toLocaleTimeString()}`;
    loadHistory();
  } catch (err) {
    $('savestate').textContent = `· not saved: ${err.message}`;
  }
}

async function loadHistory() {
  const runs = await fetch('/api/history').then((r) => r.json()).catch(() => []);
  $('histcount').textContent = `(${runs.length})`;
  $('histlist').innerHTML = runs.length ? `<table>
    <thead><tr><th>Run</th><th>Saved</th><th>Pages</th><th>Models · checked · accuracy</th><th>Cost</th><th></th></tr></thead>
    <tbody>${runs.map((h) => `<tr class="${run?.id === h.id ? 'current' : ''}">
      <td>${esc(h.name)}</td>
      <td>${esc(new Date(h.updated || h.created).toLocaleString())}</td>
      <td>${h.pageCount}</td>
      <td class="left">${h.summary.map((s) => `<div>${esc(s.label)} <small>${esc(s.modelId || '')}</small> · ${s.checked}/${s.pieces} · <b>${pct(s.accuracy)}</b></div>`).join('') || '—'}</td>
      <td>$${h.summary.reduce((t, s) => t + (s.cost || 0), 0).toFixed(4)}</td>
      <td><button type="button" data-open="${esc(h.id)}">Open</button> <button type="button" data-del="${esc(h.id)}">Delete</button></td>
    </tr>`).join('')}</tbody></table>` : '<p class="hint">No saved runs yet. Each run is saved here automatically, with your checks.</p>';
  $('histlist').querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openRun(b.dataset.open)));
  $('histlist').querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    const h = runs.find((x) => x.id === b.dataset.del);
    if (!confirm(`Delete "${h?.name}" (${h?.id}) from history? Its saved results, checks and page images are removed from disk and cannot be restored.`)) return;
    await fetch(`/api/history/${encodeURIComponent(b.dataset.del)}`, { method: 'DELETE' });
    if (run?.id === b.dataset.del) { run = null; $('savestate').textContent = ''; }
    loadHistory();
  }));
}

async function openRun(id) {
  if (running) return;
  const h = await fetch(`/api/history/${encodeURIComponent(id)}`).then((r) => r.json());
  if (h.error) return alert(h.error);
  run = { id: h.id, name: h.name, created: h.created };
  fileName = h.name;
  pages = (h.pages || []).map((p) => ({ ...p, dataUrl: `/history/${h.id}/${p.file}`, base64: null }));
  savedImages = new Set(pages.map((p) => p.no));
  [results, checks].forEach((o) => Object.keys(o).forEach((k) => delete o[k]));
  Object.assign(results, h.results || {});
  Object.assign(checks, h.checks || {});
  if (h.layout) $('layout').value = h.layout;
  if (h.dpi) $('dpi').value = h.dpi;
  $('range').value = '';
  $('file').value = '';
  document.querySelectorAll('#models .model input[type=checkbox]').forEach((box) => { box.checked = (h.models || []).includes(box.value); });
  $('fileinfo').textContent = `Opened from history: ${h.name} (${pages.length} page${pages.length === 1 ? '' : 's'})`;
  $('savestate').textContent = '· opened';
  $('download').disabled = false;
  updateModels();
  renderPages();
  renderSummary();
  loadHistory();
  $('summary').scrollIntoView({ behavior: 'smooth' });
}

$('download').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ when: new Date().toISOString(), layout: $('layout').value, dpi: $('dpi').value, results, checks, summary: modelSummary() }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `model-test-${Date.now()}.json`;
  a.click();
});

// ---------- math ----------

const STRICT = (code) => (code === 'unicodeTextInMathMode' ? 'ignore' : 'warn');

// Returns { html, bad } for one piece of content: Khmer text + $…$ math.
function renderContent(text) {
  let bad = 0;
  const html = String(text).split(/(\$[^$]+\$)/g).map((seg) => {
    if (seg.length > 2 && seg.startsWith('$') && seg.endsWith('$')) {
      const tex = seg.slice(1, -1);
      try {
        return katex.renderToString(tex, { throwOnError: true, strict: STRICT });
      } catch (e) {
        bad++;
        return `<span class="mathbad" title="${esc(e.message)}">${esc(seg)}</span>`;
      }
    }
    return esc(seg).replace(/\n/g, '<br>');
  }).join('');
  return { html, bad };
}

function analyse(res) {
  const pieces = res?.json?.pieces || [];
  let bad = 0, unsure = 0;
  pieces.forEach((p) => { bad += renderContent(p.content).bad; unsure += (p.unsure || []).length; });
  return { pieces: pieces.length, bad, unsure };
}

// ---------- render ----------

function renderPages() {
  const models = pickedModels();
  $('pages').innerHTML = pickedPages().map((p) => `
    <article class="page" id="page-${p.no}">
      <h3>Page ${p.no}</h3>
      <div class="cols">
        <div class="col"><header><b>Original page</b><div class="stats">${p.w ? `${p.w}×${p.h}px` : ''}</div></header><div class="img"><img src="${p.dataUrl}" alt="Page ${p.no}"></div></div>
        ${models.map((k) => `<div class="col" id="cell-${p.no}-${k}"></div>`).join('')}
      </div>
    </article>`).join('');
  pickedPages().forEach((p) => models.forEach((k) => renderCell(p.no, k)));
}

function renderCell(no, key) {
  const el = $(`cell-${no}-${key}`);
  if (!el) return;
  const m = MODELS.find((x) => x.key === key);
  if (!m) return;
  const r = results[no]?.[key];
  const usedId = r?.modelId || idFor(key);
  const head = (stats = '') => `<header><b>${esc(m.label)}</b><small class="usedid">${esc(usedId)}</small><div class="stats">${stats}</div>
    <div class="tabs"><button type="button" data-tab="preview" class="on">Preview</button><button type="button" data-tab="json">JSON</button><button type="button" data-rerun>Re-run</button></div></header>`;

  if (!r) { el.innerHTML = head() + '<div class="wait">Not run yet</div>'; return bind(el, no, key); }
  if (r.pending) { el.innerHTML = head() + '<div class="wait">Reading page…</div>'; return; }
  if (r.error) { el.innerHTML = head() + `<div class="err">${esc(r.error)}</div>`; return bind(el, no, key); }

  const a = analyse(r);
  const u = r.usage || {};
  const stats = [
    `${(r.ms / 1000).toFixed(1)}s`,
    `${u.input?.toLocaleString()} in`,
    `${u.output?.toLocaleString()} out${u.thinking ? ` + ${u.thinking.toLocaleString()} thinking` : ''}`,
    `$${r.cost.toFixed(4)}`,
    `${a.pieces} pieces`,
    a.bad ? `<span class="bad">${a.bad} broken formula${a.bad > 1 ? 's' : ''}</span>` : '<span class="ok">all formulas render</span>',
    r.problems?.length ? `<span class="bad">${esc(r.problems.join('; '))}</span>` : '',
    r.attempts > 1 ? `<span class="bad">needed retry</span>` : '',
  ].filter(Boolean).map((s) => `<span>${s}</span>`).join('');

  const marks = cellCheck(no, key).marks;
  const review = `<div class="review"><span data-score></span>
    <label title="Questions or solutions on the page that this model left out">Missed <input type="number" min="0" step="1" data-missed value="${cellCheck(no, key).missed || 0}"></label>
    <button type="button" data-allok title="Mark every unmarked piece as correct">Rest ✓</button></div>`;

  const preview = (r.json?.pieces || []).map((p, i) => {
    const c = renderContent(p.content);
    const l = p.label || {};
    const label = [l.section, l.problem, l.part].filter(Boolean).join(' · ') || '—';
    return `<div class="piece ${c.bad ? 'bad' : ''} ${marks[i] ? `m-${marks[i]}` : ''}" data-i="${i}">
      <div class="meta"><span class="chip t-${esc(p.type)}">${esc(p.type)}</span><span class="chip">${esc(label)}</span>${p.continuation ? '<span class="chip">continues</span>' : ''}
        <span class="marks"><button type="button" data-mark="ok" title="Correct">✓</button><button type="button" data-mark="wrong" title="Wrong">✗</button></span></div>
      <div class="content">${c.html}</div>
      ${(p.figures || []).map((f) => `<div class="fig">▣ ${esc(f.kind)} [${(f.bbox || []).map((n) => Number(n).toFixed(2)).join(', ')}] ${esc(f.description || '')}</div>`).join('')}
      ${(p.unsure || []).map((n) => `<div class="note">? ${esc(n)}</div>`).join('')}
    </div>`;
  }).join('') || `<div class="err">No pieces returned${r.problems?.length ? `: ${esc(r.problems.join('; '))}` : ''}</div>
    <div class="wait">Stop reason: ${esc(r.stop ?? 'unknown')}. Open the JSON tab to see the raw answer.</div>`;

  el.innerHTML = head(stats).replace('</header>', `${review}</header>`) + `<div class="body" data-view="preview">${preview}</div><div class="body" data-view="json" hidden><pre>${esc(r.raw || '(empty answer)')}</pre></div>`;
  bind(el, no, key);
  bindChecks(el, no, key);
  updateReview(el, no, key);
}

function bindChecks(el, no, key) {
  const c = cellCheck(no, key);
  const changed = () => { updateReview(el, no, key); renderSummary(); scheduleSave(); };
  const setMark = (piece, v) => {
    const i = piece.dataset.i;
    if (v) c.marks[i] = v; else delete c.marks[i];
    piece.classList.toggle('m-ok', v === 'ok');
    piece.classList.toggle('m-wrong', v === 'wrong');
  };
  el.querySelectorAll('[data-mark]').forEach((b) => b.addEventListener('click', () => {
    const piece = b.closest('.piece');
    setMark(piece, c.marks[piece.dataset.i] === b.dataset.mark ? null : b.dataset.mark);
    changed();
  }));
  el.querySelector('[data-allok]')?.addEventListener('click', () => {
    el.querySelectorAll('.piece[data-i]').forEach((piece) => { if (!c.marks[piece.dataset.i]) setMark(piece, 'ok'); });
    changed();
  });
  el.querySelector('[data-missed]')?.addEventListener('input', (e) => {
    c.missed = Math.max(0, Math.floor(Number(e.target.value) || 0));
    changed();
  });
}

function bind(el, no, key) {
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    el.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('on', x === b));
    el.querySelectorAll('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== b.dataset.tab; });
  }));
  el.querySelector('[data-rerun]')?.addEventListener('click', async () => {
    const p = pages.find((x) => x.no === no);
    if (p && !running) await runOne(p, key);
  });
}

function renderSummary() {
  const rows = MODELS.map((m) => {
    const rs = Object.values(results).map((byModel) => byModel[m.key]).filter((r) => r && !r.pending);
    if (!rs.length) return '';
    const ok = rs.filter((r) => !r.error);
    const sum = (f) => ok.reduce((s, r) => s + f(r), 0);
    const an = ok.map(analyse);
    const costAll = sum((r) => r.cost || 0);
    const s = modelSummary().find((x) => x.key === m.key) || {};
    return `<tr><td>${esc(m.label)}</td><td>${ok.length}</td><td>${rs.length - ok.length + ok.filter((r) => r.problems?.length).length}</td>
      <td>${an.reduce((s, a) => s + a.bad, 0)}</td><td>${an.reduce((s, a) => s + a.unsure, 0)}</td><td>${an.reduce((s, a) => s + a.pieces, 0)}</td>
      <td>${sum((r) => r.usage?.input || 0).toLocaleString()}</td><td>${sum((r) => r.usage?.output || 0).toLocaleString()}</td><td>${sum((r) => r.usage?.thinking || 0).toLocaleString()}</td>
      <td>${ok.length ? (sum((r) => r.ms) / ok.length / 1000).toFixed(1) + 's' : '—'}</td><td>$${costAll.toFixed(4)}</td><td>$${ok.length ? (costAll / ok.length).toFixed(4) : '—'}</td>
      <td>${s.checked ?? 0}/${s.pieces ?? 0}${s.missed ? ` (+${s.missed} missed)` : ''}</td><td><b>${pct(s.accuracy)}</b></td></tr>`;
  }).join('');
  $('sumbody').innerHTML = rows;
  $('summary').hidden = !rows;
}

renderSummary();
loadHistory();
