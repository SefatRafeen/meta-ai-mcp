# meta-ai-mcp

Tiny remote MCP proxy that lets Wabi (or any MCP client) chat with Meta AI
via the official Meta Model API (`https://api.meta.ai/v1`, OpenAI-compatible).

Zero build step, zero npm dependencies — plain Node.js (`http`) + global
`fetch()` (Node 18+). Deploys as a single Vercel serverless function.

## Tools exposed

| Tool | What it does |
|---|---|
| `meta_ai_chat` | `{ messages: [{role, content}], model?, temperature?, max_tokens? }` → POST `/v1/chat/completions`, returns assistant text + model name. Default model: `muse-spark-1.3`. |
| `meta_ai_list_models` | `{}` → tries `GET /v1/models` live; falls back to the documented `muse-spark-1.3` / `muse-wonder-1.0` with a note saying which source was used. |
| `meta_ai_chat_completions` | `{ body: {...} }` → raw passthrough of an OpenAI-style completion body. |

## Security

- The Meta key is read **only** from the `MODEL_API_KEY` environment variable
  at runtime (`process.env.MODEL_API_KEY`). It is never in code, git, chat, or memory.
- If the variable is missing, `meta_ai_chat` returns:
  `MODEL_API_KEY environment variable is not set on this server...`
- The key is never logged.
- **The endpoint is public if deployed without auth.** Anyone who knows the
  URL can call it (and spend your Meta quota). Keep the URL private.

## Setup (Vercel)

1. Import this repo in the Vercel dashboard: **Add New → Project → Import Git Repository**.
2. In the project: **Settings → Environment Variables**, add:
   - Name: `MODEL_API_KEY`
   - Value: *(your key from dev.meta.ai — paste it only here, never in chat)*
3. Deploy. No build/install command needed.
4. Your MCP endpoint will be:
   `https://<your-project-name>.vercel.app/mcp`

## Local dev

```bash
npm install   # no deps; this is a no-op but keeps npm happy
cp .env.example .env   # then put a real key in .env (local only, never commit)
MODEL_API_KEY=xxx npm start
# → meta-ai-mcp listening on :3000 → POST /mcp
```

Check health: `curl http://localhost:3000/` → JSON with `model_api_key_set: true`.

## Add to Wabi via connect_mcp

In Wabi, add an MCP server with:

- URL: `https://<your-project-name>.vercel.app/mcp`
- Server name: `meta-ai`
- Transport: HTTP / Streamable HTTP (POST)

Then `meta_ai_chat`, `meta_ai_list_models`, and `meta_ai_chat_completions`
appear for Sefatul to use.

Docs: https://dev.meta.ai/docs/quickstart · https://dev.meta.ai/docs/api-reference
