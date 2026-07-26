import { createProxiedOAuthStore, type ProxiedOAuthStore, type TokenData } from "@bashco/mcp-toolkit";
import type { Env } from "./types.js";

const TOKENS_KEY = "ga_tokens";
const ENCRYPTION_NAMESPACE = "ga-mcp-v1";

// Google's OAuth 2.0 token endpoint (shared by all Google APIs).
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

// Read-only Analytics scope — the only access this server has. Covers both the
// Admin API (property discovery) and the Data API (reporting), read-only.
export const SCOPE_READONLY = "https://www.googleapis.com/auth/analytics.readonly";

function makeStore(env: Env): ProxiedOAuthStore {
  return createProxiedOAuthStore({
    kv: env.OAUTH_KV,
    tokensKey: TOKENS_KEY,
    // Key derives from the operator approval code — never from a runtime bearer.
    encryptionSecret: env.MCP_APPROVAL_CODE,
    encryptionNamespace: ENCRYPTION_NAMESPACE,
    refreshEndpoint: GOOGLE_TOKEN_URL,
    // Google's refresh response returns a new access_token (+ expires_in) but NO
    // new refresh_token, so the store keeps reusing our long-lived one.
    refreshBody: (refreshToken) => ({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: env.GA_CLIENT_ID,
      client_secret: env.GA_CLIENT_SECRET,
    }),
  });
}

/**
 * Seed the encrypted KV store from the GA_REFRESH_TOKEN secret if it isn't there
 * yet (first run, after a KV wipe, or after the refresh token / approval code is
 * rotated). The placeholder access_token + expires_at:0 force an immediate refresh
 * on the next getValidAccessToken() call.
 */
async function ensureSeeded(env: Env, store: ProxiedOAuthStore): Promise<void> {
  const existing = await store.getTokens();
  if (existing && existing.refresh_token === env.GA_REFRESH_TOKEN) return;
  const seed: TokenData = {
    access_token: "pending-first-refresh",
    refresh_token: env.GA_REFRESH_TOKEN,
    expires_at: 0,
  };
  await store.saveTokens(seed);
}

/** Return a valid Google access token, refreshing (and seeding) as needed. */
export async function getValidAccessToken(env: Env): Promise<string> {
  const store = makeStore(env);
  await ensureSeeded(env, store);
  try {
    return await store.getValidAccessToken();
  } catch (e) {
    // Keep the underlying cause: the store distinguishes a failed refresh call, a
    // malformed token response, and a lock timeout, and they need different fixes.
    // Swallowing it leaves you guessing when the refresh token is finally revoked.
    const cause = e instanceof Error ? e.message : String(e);
    throw new Error(
      `Could not obtain a Google access token (${cause}). Check GA_CLIENT_ID / GA_CLIENT_SECRET / GA_REFRESH_TOKEN are set correctly (the refresh token may have been revoked — re-mint it via the OAuth Playground against the analytics.readonly scope).`,
    );
  }
}
