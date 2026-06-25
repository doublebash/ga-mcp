import type { CloudflareRateLimiter } from "@bashco/mcp-toolkit";

export interface Env {
  /** Stores per-client bearer tokens AND the encrypted upstream Google tokens. */
  OAUTH_KV: KVNamespace;

  // ── Google Analytics OAuth (read-only) ───────────────────────────────────────
  // A "Web application" OAuth client in the `gsc-mcp` Google Cloud project (SHARED
  // with the GSC server — same project), plus a long-lived refresh token minted
  // once via the OAuth Playground against the analytics.readonly scope. The Worker
  // swaps the refresh token for short-lived access tokens on demand — there is NO
  // interactive login flow at runtime.
  //
  // GA_CLIENT_ID / GA_CLIENT_SECRET are the SAME values as the GSC server's (one
  // OAuth client per project); only GA_REFRESH_TOKEN differs (analytics scope).
  GA_CLIENT_ID: string;
  GA_CLIENT_SECRET: string;
  GA_REFRESH_TOKEN: string;

  /**
   * Default GA4 property to operate on when a tool call omits `property`. Plain
   * numeric id (e.g. "411509420") or the "properties/411509420" form — both work.
   * Not a secret; lives in wrangler.jsonc vars.
   */
  GA_PROPERTY_ID: string;

  WORKER_URL: string;

  /**
   * Operator-only approval code. Gates client registration via the proxied OAuth
   * server, and derives the at-rest encryption key for the stored Google tokens.
   * NEVER returned to clients, NEVER used as a runtime bearer. Rotating it forces
   * the cached Google access token to be re-derived from GA_REFRESH_TOKEN.
   */
  MCP_APPROVAL_CODE: string;

  RATE_LIMIT_APPROVE: CloudflareRateLimiter;
  RATE_LIMIT_TOKEN: CloudflareRateLimiter;
  RATE_LIMIT_REGISTER: CloudflareRateLimiter;
  RATE_LIMIT_MCP: CloudflareRateLimiter;
}

/** A GA4 property visible to the connected account, flattened from accountSummaries. */
export interface GaProperty {
  /** Resource name, always in "properties/411509420" form. */
  property: string;
  /** Human-readable property name, e.g. "bashco.co.nz - GA4". */
  displayName: string;
  /** Owning account resource name, e.g. "accounts/123456". */
  account: string;
  /** Owning account's display name. */
  accountName: string;
  /** e.g. "PROPERTY_TYPE_ORDINARY" | "PROPERTY_TYPE_SUBPROPERTY" | "PROPERTY_TYPE_ROLLUP". */
  propertyType?: string;
}
