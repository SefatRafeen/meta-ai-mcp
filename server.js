// Meta AI MCP Proxy — exposes Meta Model API as MCP tools over HTTP (stateless).
// MODEL_API_KEY is read ONLY from process.env at runtime. Never hard-code it.
'use strict';

const http = require('node:http');

const META_BASE = 'https://api.meta.ai/v1';
const DEFAULT_MODEL = 'muse-spark-1.3';
const KNOWN_MODELS = [
  { id: 'muse-spark-1.3', note: 'documented default' },
  { id: 'muse-wonder-1.0', note: 'documented alternate' },
];

const TOOLS = [
  {
    name: 'meta_ai_chat',
    description: 'Chat with Meta AI (Muse) via OpenAI-compatible chat completions. Pass full message history including any system message.',
    inputSchema: {
      type: 'object',
      properties: {
        messages: {
          type: 'array',
          description: 'Conversation messages, e.g. [{"role":"system","content":"You are helpful."},{"role":"user","content":"Hi"}]',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['role', 'content'],
          },
        },
        model: { type: 'string', description: `Model id (default: ${DEFAULT_MODEL})` },
        temperature: { type: 'number', description: 'Sampling temperature, e.g. 0.7' },
        max_tokens: { type: 'number', description: 'Max completion tokens' },
      },
      required: ['messages'],
    },
  },
  {
    name: 'meta_ai_list_models',
    description: 'List Meta models. Tries GET /v1/models live; falls back to the two documented models (muse-spark-1.3, muse-wonder-1.0) when the endpoint is unavailable or the key is missing. Response says which source was used.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'meta_ai_chat_completions',
    description: 'Raw passthrough: send an OpenAI-style chat-completion request body. Pass the body object as the "body" argument.',
    inputSchema: {
      type: 'object',
      properties: {
        body: {
          type: 'object',
          description: 'Full OpenAI-compatible chat completion body, e.g. {"model":"muse-spark-1.3","messages":[...]}',
        },
        endpoint: { type: 'string', description: 'Optional override, default /chat/completions' },
      },
      required: ['body'],
    },
  },
];

function getApiKey() {
  return process.env.MODEL_API_KEY || '';
}

function textResult(text, isError) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

async function metaFetch(path, options = {}) {
  const key = getApiKey();
  if (!key) {
    throw new Error('MODEL_API_KEY environment variable is not set on this server. Set it in Vercel Environment Variables (name: MODEL_API_KEY). Do not paste it in chat, code, or git.');
  }
  if (typeof fetch !== 'function') {
    throw new Error('Server runtime has no global fetch(). Use Node.js 18+.');
  }
  const res = await fetch(META_BASE + path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep raw text */ }
  return { status: res.status, json, text };
}

async function callMetaChat(args) {
  const messages = args && args.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    return textResult('Error: "messages" must be a non-empty array of {role, content}.', true);
  }
  const body = { model: args.model || DEFAULT_MODEL, messages };
  if (typeof args.temperature === 'number') body.temperature = args.temperature;
  if (typeof args.max_tokens === 'number') body.max_tokens = args.max_tokens;
  // Pass through common optional fields if provided.
  for (const k of ['top_p', 'stream']) {
    if (args[k] !== undefined) body[k] = args[k];
  }
  let r;
  try {
    r = await metaFetch('/chat/completions', { method: 'POST', body: JSON.stringify(body) });
  } catch (e) {
    return textResult(`Error calling Meta API: ${e.message}`, true);
  }
  if (r.status < 200 || r.status >= 300) {
    return textResult(`Meta API error (HTTP ${r.status}): ${r.text.slice(0, 2000)}`, true);
  }
  const data = r.json || {};
  const choice = data.choices && data.choices[0];
  const reply = choice && choice.message ? choice.message.content : JSON.stringify(data).slice(0, 8000);
  const modelName = data.model || body.model;
  const usage = data.usage ? `\n\n[usage: ${JSON.stringify(data.usage)}]` : '';
  return textResult(`${reply}\n\n[model: ${modelName}]${usage}`);
}

async function callListModels() {
  // Try live first only if key is present.
  if (!getApiKey()) {
    return textResult(`MODEL_API_KEY not set, so live fetch was skipped. Showing documented models:\n${JSON.stringify(KNOWN_MODELS, null, 2)}\n\nSet MODEL_API_KEY in Vercel Environment Variables to enable live listing.`);
  }
  let r;
  try {
    r = await metaFetch('/models', { method: 'GET' });
  } catch (e) {
    return textResult(`Live models fetch failed (${e.message}). Showing documented models:\n${JSON.stringify(KNOWN_MODELS, null, 2)}`);
  }
  if (r.status >= 200 && r.status < 300 && r.json) {
    return textResult(`Live models from GET ${META_BASE}/models:\n${JSON.stringify(r.json, null, 2).slice(0, 8000)}`);
  }
  return textResult(`GET /models unavailable (HTTP ${r.status}): ${r.text.slice(0, 500)}\n\nFalling back to documented models:\n${JSON.stringify(KNOWN_MODELS, null, 2)}`);
}

async function callChatCompletions(args) {
  const body = args && args.body;
  if (!body || typeof body !== 'object') {
    return textResult('Error: "body" object is required (full OpenAI-style chat completion body).', true);
  }
  const endpoint = (args && args.endpoint) || '/chat/completions';
  let r;
  try {
    r = await metaFetch(endpoint, { method: 'POST', body: JSON.stringify(body) });
  } catch (e) {
    return textResult(`Error calling Meta API: ${e.message}`, true);
  }
  if (r.status < 200 || r.status >= 300) {
    return textResult(`Meta API error (HTTP ${r.status}): ${r.text.slice(0, 2000)}`, true);
  }
  return textResult(typeof r.json === 'string' ? r.json : JSON.stringify(r.json, null, 2).slice(0, 16000));
}

async function handleCallTool(name, args) {
  switch (name) {
    case 'meta_ai_chat': return callMetaChat(args || {});
    case 'meta_ai_list_models': return callListModels();
    case 'meta_ai_chat_completions': return callChatCompletions(args || {});
    default: return textResult(`Unknown tool: ${name}`, true);
  }
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

async function handleRpc(msg) {
  // Support single object; batch arrays are handled per-item by caller.
  const { id, method, params } = msg || {};
  const isNotification = id === undefined;
  const reply = async (payload) => (isNotification ? null : payload);

  switch (method) {
    case 'initialize': {
      const requested = params && params.protocolVersion;
      const protocolVersion =
        requested && ['2025-03-26', '2025-03-06', '2024-11-05'].includes(requested)
          ? requested
          : '2025-03-26';
      return reply(rpcResult(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'meta-ai-mcp', version: '1.0.0' },
      }));
    }
    case 'notifications/initialized':
      return null;
    case 'ping':
      return reply(rpcResult(id, {}));
    case 'tools/list':
      return reply(rpcResult(id, { tools: TOOLS }));
    case 'tools/call': {
      const name = params && params.name;
      if (!name) return reply(rpcError(id, -32602, 'tools/call requires params.name'));
      const result = await handleCallTool(name, (params && params.arguments) || {});
      return reply(rpcResult(id, result));
    }
    default:
      if (isNotification) return null;
      return reply(rpcError(id, -32601, `Method not found: ${method}`));
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handler(req, res) {
  // CORS for Wabi / browser clients.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Authorization, Mcp-Session-Id');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }

  if (req.method === 'GET') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      ok: true,
      server: 'meta-ai-mcp',
      version: '1.0.0',
      mcp_endpoint: 'POST /mcp',
      tools: TOOLS.map((t) => t.name),
      model_api_key_set: Boolean(getApiKey()),
      note: 'Set MODEL_API_KEY in Vercel Environment Variables. Never paste the key in chat or code.',
    }));
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Method not allowed. Use POST /mcp.' } }));
  }

  let raw;
  try { raw = await readBody(req); }
  catch { res.statusCode = 400; return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error.' } })); }

  let parsed;
  try { parsed = JSON.parse(raw || '{}'); }
  catch {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: invalid JSON.' } }));
  }

  // Accept single object or batch array.
  const batch = Array.isArray(parsed);
  try {
    if (batch) {
      const out = [];
      for (const item of batch) {
        const r = await handleRpc(item);
        if (r) out.push(r);
      }
      res.statusCode = out.length ? 200 : 202;
      res.setHeader('Content-Type', 'application/json');
      return res.end(out.length ? JSON.stringify(out) : '');
    }
    const r = await handleRpc(parsed);
    if (!r) { res.statusCode = 202; return res.end(); } // notification, no response
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(r));
  } catch (e) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify(rpcError(parsed && parsed.id !== undefined ? parsed.id : null, -32603, `Internal error: ${e.message}`)));
  }
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  const server = http.createServer(handler);
  server.listen(port, () => console.log(`meta-ai-mcp listening on :${port} → POST /mcp (key set: ${Boolean(getApiKey())})`));
}

module.exports = handler;
