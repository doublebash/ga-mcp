import { Hono } from "hono";
import {
  createBearerMiddleware,
  createCors,
  createMcpRouter,
  createOAuthServer,
  createRateLimit,
  DEFAULT_CLAUDE_ORIGINS,
  OAUTH_PUBLIC_PATHS,
  ToolError,
  timingSafeEqual,
} from "@bashco/mcp-toolkit";
import { listProperties } from "./ga.js";
import { dispatchToolCall, toolDefinitions } from "./tools.js";
import type { Env } from "./types.js";

const SERVER_NAME = "ga-mcp";
const SERVER_VERSION = "0.2.1";
const SUPPORTED_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26"] as const;
const DEFAULT_PROTOCOL_VERSION: (typeof SUPPORTED_PROTOCOL_VERSIONS)[number] = "2024-11-05";

// Hosts allowed to receive the OAuth redirect when a client connects to THIS
// worker (the MCP client → worker handshake; Google is never involved here).
const ALLOWED_REDIRECT_HOSTS = new Set([
  "claude.ai",
  "api.claude.ai",
  "claude.com",
  "api.claude.com",
  // Native-app OAuth callbacks (RFC 8252) for CLI clients like Claude Code,
  // Desktop, and the Hermes Agent. Localhost is only reachable from the same
  // machine, so tokens cannot be intercepted by remote attackers.
  "localhost",
  "127.0.0.1",
]);

const PUBLIC_PATHS = new Set<string>([...OAUTH_PUBLIC_PATHS, "/health", "/status"]);

const app = new Hono<{ Bindings: Env }>();

app.use("*", createCors({ allowedOrigins: DEFAULT_CLAUDE_ORIGINS }));
app.use(
  "*",
  createBearerMiddleware({
    kv: (env) => (env as Env).OAUTH_KV,
    publicPaths: PUBLIC_PATHS,
    realm: SERVER_NAME,
  }),
);

const oauth = createOAuthServer<Env>({
  serverName: SERVER_NAME,
  serverDescription:
    "Claude is requesting read-only access to your Google Analytics data. Enter the operator-only approval code to continue.",
  logo: "📊",
  approvalCodeName: "MCP_APPROVAL_CODE",
  kv: (env) => env.OAUTH_KV,
  approvalCodeSecret: (env) => env.MCP_APPROVAL_CODE,
  allowedRedirectHosts: ALLOWED_REDIRECT_HOSTS,
  allowedRedirectSchemes: new Set(["https:", "http:"]),
  rateLimiters: {
    approve: createRateLimit<Env>({
      binding: (env) => env.RATE_LIMIT_APPROVE,
      bucketName: "approve",
    }),
    token: createRateLimit<Env>({
      binding: (env) => env.RATE_LIMIT_TOKEN,
      bucketName: "token",
    }),
    register: createRateLimit<Env>({
      binding: (env) => env.RATE_LIMIT_REGISTER,
      bucketName: "register",
    }),
  },
});

const mcp = createMcpRouter<Env>({
  serverName: SERVER_NAME,
  serverVersion: SERVER_VERSION,
  protocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
  defaultProtocolVersion: DEFAULT_PROTOCOL_VERSION,
  toolDefinitions,
  dispatch: async (env, _ctx, name, args) => dispatchToolCall(env, name, args),
  rateLimiter: createRateLimit<Env>({
    binding: (env) => env.RATE_LIMIT_MCP,
    bucketName: "mcp",
  }),
});

// Public, unauthenticated liveness probe.
app.get("/health", (c) => c.json({ ok: true, server: SERVER_NAME, version: SERVER_VERSION }));

// Operator-only connectivity check: confirms the Google refresh token works
// end-to-end by listing visible GA4 properties. Gated by the approval code (sent
// as `X-Approval-Code`) rather than a client bearer, so a fresh deploy can be
// verified without first registering an MCP client.
// Throttled on the same bucket as /approve: both are guesses at the operator
// approval code, and this was the one code-checking route with no limiter.
app.get("/status", createRateLimit<Env>({
  binding: (env) => env.RATE_LIMIT_APPROVE,
  bucketName: "status",
}), async (c) => {
  const provided = c.req.header("X-Approval-Code") ?? "";
  const expected = c.env.MCP_APPROVAL_CODE ?? "";
  if (!expected || !(await timingSafeEqual(provided, expected))) {
    return c.json({ authenticated: false, error: "Missing or invalid operator approval code." }, 401);
  }
  try {
    const props = await listProperties(c.env);
    return c.json({
      authenticated: true,
      property_count: props.length,
      properties: props.map((p) => ({
        property_id: p.property.replace(/^properties\//, ""),
        display_name: p.displayName,
      })),
    });
  } catch (e) {
    const status = e instanceof ToolError ? (e.status ?? 502) : 502;
    const error = e instanceof ToolError ? e.userMessage : "Could not reach Google Analytics.";
    return c.json({ authenticated: false, error }, status as 401 | 403 | 500 | 502);
  }
});

app.route("/", oauth.routes);
app.route("/", mcp);

export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => app.fetch(req, env, ctx),
};
