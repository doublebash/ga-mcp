# ga-mcp

A read-only [Model Context Protocol](https://modelcontextprotocol.io) server that bridges Claude (and the Hermes agent) to **Google Analytics 4**, deployed on Cloudflare Workers. Built on [`@bashco/mcp-toolkit`](https://www.npmjs.com/package/@bashco/mcp-toolkit) — a fleet sibling to [`gsc-mcp`](https://github.com/doublebash/gsc-mcp).

GSC tells you how people *find* you (search); GA4 tells you what they *do once they arrive* (traffic, engagement, conversion). This server is **read-only** — it can never modify Analytics configuration or data.

## Design

Deliberately **thin**, following the official `googleanalytics/google-analytics-mcp` design rather than baking opinionated insight tools into the server (GA4's data model is too large and partly custom-per-property to pre-bake). The server exposes property discovery + a guarded flexible report; higher-level insights (channel ROI, funnel drop-offs, traffic-vs-conversion gaps) live as agent-side skills on top.

## Tools

Three tools, which is the whole point — see Design above.

| Tool | Description |
|------|-------------|
| `list_properties` | List the GA4 properties the connected account can access, with numeric `property_id`, display name and owning account. |
| `search_schema` | Keyword-find the dimensions and metrics available on a property — including that property's own custom fields — and get the exact `api_name` to pass to `run_report`. GA4 has hundreds of fields, so this is how you discover them rather than guessing. |
| `run_report` | The core query. A flexible Data API report: required `metrics`, optional `dimensions` to break them down, date ranges (absolute or relative), filters, sorting and paging. Guarded with row caps and a default 28-day window. |

> `tools/list` on the live server is always the authoritative surface, including each tool's full parameter documentation.

## Auth model

Upstream Google auth uses a long-lived refresh token (minted once via the OAuth Playground against `analytics.readonly`) swapped for short-lived access tokens server-side — no interactive login at runtime. The OAuth **client is shared with `gsc-mcp`** (same Google Cloud project), so `GA_CLIENT_ID` / `GA_CLIENT_SECRET` match that server; only `GA_REFRESH_TOKEN` differs.

Client → worker auth is the fleet-standard proxied-OAuth + bearer + operator approval code.

## Configure & deploy

1. `npm install`
2. `wrangler kv namespace create OAUTH_KV` → paste the id into `wrangler.jsonc`.
3. Set secrets:
   ```sh
   wrangler secret put GA_CLIENT_ID       # same as gsc-mcp
   wrangler secret put GA_CLIENT_SECRET   # same as gsc-mcp
   wrangler secret put GA_REFRESH_TOKEN   # minted against analytics.readonly
   wrangler secret put MCP_APPROVAL_CODE  # operator gate + at-rest encryption key
   ```
4. Set `vars.GA_PROPERTY_ID` in `wrangler.jsonc` (default property; numeric id).
5. `wrangler deploy`
6. Verify: `curl -H "X-Approval-Code: <code>" https://<your-worker>/status`

The MCP endpoint is `POST /mcp`. `/health` is a public liveness probe.

## License

MIT © Bashar Basheer
