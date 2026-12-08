// Tiny local server: serves the page, keeps API keys on the server, and calls the models.
// Run: npm install, npm start, open http://localhost:3000, and paste API keys in the page.
// Keys in .env (optional) are used only when the page sends none.
import 'dotenv/config';
import http from 'node:http';
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import { MODELS } from './models.js';
import { buildPrompt, PAGE_SCHEMA, checkShape } from './prompt.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const MOCK = process.env.MOCK === '1';

const ENV_KEYS = { anthropic: process.env.ANTHROPIC_API_KEY || '', google: process.env.GEMINI_API_KEY || '' };

// One client per key, reused across requests.
const clients = new Map();
function clientFor(provider, apiKey) {
  const id = `${provider}:${apiKey}`;
  if (!clients.has(id)) clients.set(id, provider === 'anthropic' ? new Anthropic({ apiKey }) : new GoogleGenAI({ apiKey }));
  return clients.get(id);
}

// ---------- model calls ----------

// Claude structured outputs need every object closed (additionalProperties: false) and
// don't support array-length limits, so Claude gets a strict copy of PAGE_SCHEMA.
function strictSchema(s) {
  if (Array.isArray(s)) return s.map(strictSchema);
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum'].includes(k)) continue;
    out[k] = k === 'properties' ? Object.fromEntries(Object.entries(v).map(([p, ps]) => [p, strictSchema(ps)])) : strictSchema(v);
  }
  if (Array.isArray(out.type)) { // ['string', 'null'] -> anyOf
    const types = out.type; delete out.type;
    out.anyOf = types.map((t) => ({ type: t }));
  }
  if (out.type === 'object') out.additionalProperties = false;
  return out;
}
const CLAUDE_SCHEMA = strictSchema(PAGE_SCHEMA);

async function readWithClaude(model, { imageBase64, mimeType, pageNo, layoutHint }, apiKey) {
  // Current Claude models (Sonnet 5.5, Opus 5.5) reject forced tool_choice, so the JSON
  // shape is enforced with structured outputs (output_config.format) instead.
  const output_config = { format: { type: 'json_schema', schema: CLAUDE_SCHEMA } };
  if (model.claude?.effort) output_config.effort = model.claude.effort;
  const res = await clientFor('anthropic', apiKey).messages.create({
    model: model.id,
    max_tokens: 16000,
    output_config,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: mimeType, data: imageBase64 } },
        { type: 'text', text: buildPrompt({ pageNo, layoutHint }) },
      ],
    }],
  });
  const text = res.content.filter((c) => c.type === 'text').map((c) => c.text).join('');
  let json = null;
  try { json = JSON.parse(text); } catch { /* reported by readPage */ }
  return {
    json,
    raw: text || JSON.stringify(res.content, null, 2),
    usage: {
      input: res.usage?.input_tokens ?? 0,
      // Claude's output_tokens already include thinking; it is not reported separately.
      output: res.usage?.output_tokens ?? 0,
      thinking: 0,
    },
    stop: res.stop_reason,
  };
}

async function readWithGemini(model, { imageBase64, mimeType, pageNo, layoutHint }, apiKey) {
  const opts = model.gemini || {};
  // responseJsonSchema makes Gemini return exactly the PAGE_SCHEMA shape.
  // maxOutputTokens counts thinking too, so leave room for a dense page.
  const config = { responseMimeType: 'application/json', responseJsonSchema: PAGE_SCHEMA, maxOutputTokens: 32000 };
  if (opts.mediaResolution) config.mediaResolution = opts.mediaResolution;
  if (opts.thinkingLevel) config.thinkingConfig = { thinkingLevel: opts.thinkingLevel };

  const res = await clientFor('google', apiKey).models.generateContent({
    model: model.id,
    contents: [{
      role: 'user',
      parts: [
        { inlineData: { mimeType, data: imageBase64 } },
        { text: buildPrompt({ pageNo, layoutHint }) },
      ],
    }],
    config,
  });
  const text = res.text ?? '';
  let json = null;
  try { json = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { /* reported below */ }
  const u = res.usageMetadata || {};
  return {
    json,
    raw: text,
    usage: {
      input: u.promptTokenCount ?? 0,
      output: u.candidatesTokenCount ?? 0,
      thinking: u.thoughtsTokenCount ?? 0,
    },
    stop: res.candidates?.[0]?.finishReason,
  };
}

function mockRead(model, { pageNo }) {
  const json = {
    page: pageNo,
    pieces: [
      { type: 'question', label: { section: null, problem: 'I', part: null }, continuation: false, content: 'ចូរគណនាលីមីតខាងក្រោម ៖', figures: [], unsure: [] },
      { type: 'question', label: { section: null, problem: 'I', part: 'ក' }, continuation: false, content: '$\\lim_{x\\to+\\infty} x^{-5}\\ln x$', figures: [], unsure: [] },
      { type: 'question', label: { section: null, problem: 'I', part: 'ខ' }, continuation: false, content: '$\\lim_{x\\to+\\infty} \\dfrac{1+\\ln x}{x^2$', figures: [], unsure: ['mock: broken formula on purpose'] },
    ],
  };
  return new Promise((r) => setTimeout(() => r({
    json, raw: JSON.stringify(json, null, 2),
    usage: { input: 4300, output: 2000, thinking: model.provider === 'google' ? 500 : 0 }, stop: 'mock',
  }), 400 + Math.random() * 600));
}

async function readPage(model, input, apiKey, attempt = 1) {
  const run = MOCK ? mockRead : model.provider === 'anthropic' ? readWithClaude : readWithGemini;
  const out = await run(model, input, apiKey);
  // Some models wrap the answer in a list; accept [{page, pieces}] or a bare list of pieces.
  if (Array.isArray(out.json)) out.json = out.json[0]?.pieces ? out.json[0] : { page: input.pageNo, pieces: out.json };
  const problems = out.json ? checkShape(out.json) : [out.raw ? 'Answer was not valid JSON' : 'Empty answer'];
  const stoppedEarly = { max_tokens: 'hit the output token limit', MAX_TOKENS: 'hit the output token limit', SAFETY: 'blocked by safety filter', refusal: 'model declined (refusal)', RECITATION: 'blocked (recitation)', PROHIBITED_CONTENT: 'blocked (prohibited content)' }[out.stop];
  if (stoppedEarly) problems.unshift(`Stopped early: ${stoppedEarly}`);
  if (Array.isArray(out.json?.pieces) && !out.json.pieces.length) problems.push('Model returned zero pieces');
  if (problems.length && attempt < 2) {
    // One retry on a broken answer, like the real pipeline (which allows 3).
    const again = await readPage(model, input, apiKey, attempt + 1);
    again.usage = {
      input: again.usage.input + out.usage.input,
      output: again.usage.output + out.usage.output,
      thinking: again.usage.thinking + out.usage.thinking,
    };
    return again;
  }
  return { ...out, problems, attempts: attempt };
}

function cost(model, usage) {
  return (usage.input * model.price.input + (usage.output + usage.thinking) * model.price.output) / 1e6;
}

// ---------- http ----------

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png', '.jpg': 'image/jpeg' };

// ---------- history ----------
// Each run is a folder: history/<id>/run.json (results, checks, summary) + page-N.png images.

const HISTORY = path.join(ROOT, 'history');
const okId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);
const IMG_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg' };

async function saveRun(body) {
  if (!okId(body.id)) throw new Error('Bad run id');
  const dir = path.join(HISTORY, body.id);
  await mkdir(dir, { recursive: true });
  for (const [no, img] of Object.entries(body.images || {})) {
    const n = Number(no);
    if (!Number.isInteger(n) || n < 1 || typeof img?.base64 !== 'string') continue;
    await writeFile(path.join(dir, `page-${n}${IMG_EXT[img.mime] || '.png'}`), Buffer.from(img.base64, 'base64'));
  }
  const { images, ...run } = body;
  run.updated = new Date().toISOString();
  await writeFile(path.join(dir, 'run.json'), JSON.stringify(run));
  return { ok: true, updated: run.updated };
}

async function listRuns() {
  const ids = (await readdir(HISTORY).catch(() => [])).filter(okId);
  const runs = [];
  for (const id of ids) {
    const run = await readFile(path.join(HISTORY, id, 'run.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (run) runs.push({ id, name: run.name, created: run.created, updated: run.updated, models: run.models, pageCount: run.pages?.length || 0, summary: run.summary || [] });
  }
  return runs.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/models') {
      return send(res, 200, {
        mock: MOCK,
        envKeys: { anthropic: !!ENV_KEYS.anthropic, google: !!ENV_KEYS.google },
        models: MODELS.map((m) => ({ key: m.key, label: m.label, provider: m.provider, id: m.id, price: m.price, note: m.note })),
      });
    }

    if (req.method === 'POST' && req.url === '/api/read') {
      const { modelKey, modelId, apiKey, imageBase64, mimeType = 'image/png', pageNo = 1, layoutHint = 'questions_first' } = await readBody(req);
      const base = MODELS.find((m) => m.key === modelKey);
      if (!base) return send(res, 400, { error: 'Unknown model' });
      const id = typeof modelId === 'string' && modelId.trim() ? modelId.trim() : base.id;
      if (!/^[\w.:\/-]{1,120}$/.test(id)) return send(res, 400, { error: 'Model ID has characters that are not allowed' });
      const key = (typeof apiKey === 'string' && apiKey.trim()) || ENV_KEYS[base.provider];
      if (!MOCK && !key) return send(res, 400, { error: `No API key for ${base.provider === 'anthropic' ? 'Anthropic' : 'Gemini'}: paste one in the page` });
      const model = { ...base, id };
      const started = Date.now();
      try {
        const out = await readPage(model, { imageBase64, mimeType, pageNo, layoutHint }, key);
        return send(res, 200, { ...out, modelId: id, ms: Date.now() - started, cost: cost(model, out.usage) });
      } catch (err) {
        return send(res, 200, { error: err?.message || String(err), ms: Date.now() - started });
      }
    }

    if (req.url === '/api/history') {
      if (req.method === 'GET') return send(res, 200, await listRuns());
      if (req.method === 'POST') return send(res, 200, await saveRun(await readBody(req)));
    }
    const hist = req.url.match(/^\/api\/history\/([\w-]{1,64})$/);
    if (hist && req.method === 'GET') {
      const run = await readFile(path.join(HISTORY, hist[1], 'run.json'), 'utf8').catch(() => null);
      return run ? send(res, 200, run, 'application/json; charset=utf-8') : send(res, 404, { error: 'Run not found' });
    }
    if (hist && req.method === 'DELETE') {
      await rm(path.join(HISTORY, hist[1]), { recursive: true, force: true });
      return send(res, 200, { ok: true });
    }

    if (req.method === 'GET') {
      const file = req.url === '/' ? 'index.html' : req.url.split('?')[0].replace(/^\/+/, '');
      if (file.includes('..')) return send(res, 400, 'Bad path', 'text/plain');
      // /history/<id>/page-N.png = saved page images.
      if (file.startsWith('history/')) {
        const [, id, name] = file.split('/');
        if (!okId(id) || !/^page-\d+\.(png|jpg)$/.test(name || '')) return send(res, 404, 'Not found', 'text/plain');
        const img = await readFile(path.join(HISTORY, id, name)).catch(() => null);
        return img ? send(res, 200, img, TYPES[path.extname(name)]) : send(res, 404, 'Not found', 'text/plain');
      }
      // /vendor/* = libraries served from node_modules (PDF.js, KaTeX), so no CDN is needed.
      const vendor = { 'vendor/pdf.min.mjs': 'pdfjs-dist/build/pdf.min.mjs', 'vendor/pdf.worker.min.mjs': 'pdfjs-dist/build/pdf.worker.min.mjs', 'vendor/katex.min.js': 'katex/dist/katex.min.js', 'vendor/katex.min.css': 'katex/dist/katex.min.css' };
      const full = file.startsWith('vendor/fonts/')
        ? path.join(ROOT, 'node_modules/katex/dist/fonts', path.basename(file))
        : vendor[file] ? path.join(ROOT, 'node_modules', vendor[file]) : path.join(ROOT, 'public', file);
      const data = await readFile(full).catch(() => null);
      if (!data) return send(res, 404, 'Not found', 'text/plain');
      return send(res, 200, data, TYPES[path.extname(full)] || 'application/octet-stream');
    }

    send(res, 405, 'Method not allowed', 'text/plain');
  } catch (err) {
    send(res, 500, { error: err?.message || String(err) });
  }
});

server.listen(PORT, () => {
  console.log(`Model test running on http://localhost:${PORT}${MOCK ? '  (MOCK mode: no real API calls)' : ''}`);
  console.log(`  API keys: paste them in the page${ENV_KEYS.anthropic || ENV_KEYS.google ? ' (.env keys found, used as fallback)' : ''}`);
});
