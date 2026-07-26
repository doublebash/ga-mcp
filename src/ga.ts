import { ToolError } from "@bashco/mcp-toolkit";
import { getValidAccessToken } from "./auth.js";
import type { Env, GaProperty } from "./types.js";

// Property discovery uses the Admin API; reporting (Slice 2+) uses the Data API.
const ADMIN_BASE = "https://analyticsadmin.googleapis.com/v1beta";
export const DATA_BASE = "https://analyticsdata.googleapis.com/v1beta";

/** GA4 property ids are numeric. Anything else is not a property id. */
const PROPERTY_ID = /^\d{1,20}$/;

/**
 * Normalise a property id to the "properties/411509420" resource-name form the
 * Google APIs expect. Accepts a bare number ("411509420") or the full form.
 *
 * The result is interpolated straight into an API URL path, so it is validated
 * here rather than trusted: without this, a caller-supplied value containing
 * "../" or "?" would reach unintended paths and query parameters on the
 * Analytics host. Callers pass tool arguments in, so this is a boundary.
 */
export function normalizePropertyId(id: string): string {
  const trimmed = id.trim().replace(/^properties\//, "");
  if (!PROPERTY_ID.test(trimmed)) {
    throw ToolError.validation(
      `Invalid GA4 property id "${id}". Use the numeric id (e.g. "411509420") or the "properties/411509420" form — list_properties returns valid ids.`,
    );
  }
  return `properties/${trimmed}`;
}

/**
 * Thin authenticated JSON request to a Google Analytics endpoint. Adds the bearer
 * token, parses JSON, and maps non-2xx responses to a ToolError with a useful
 * message (Google returns `{ error: { message } }`).
 */
export async function gaRequest<T>(
  env: Env,
  method: "GET" | "POST",
  url: string,
  body?: unknown,
): Promise<T> {
  const token = await getValidAccessToken(env);
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    let message = `Google Analytics API error (${response.status}).`;
    try {
      const parsed = JSON.parse(detail) as { error?: { message?: string } };
      if (parsed.error?.message) message = parsed.error.message;
    } catch {
      // non-JSON error body — keep the generic message
    }
    if (response.status === 403) {
      message += " The connected Google account may not have access to this property.";
    }
    throw new ToolError({ status: response.status, userMessage: message });
  }

  const text = await response.text();
  return (text ? JSON.parse(text) : {}) as T;
}

// ── Admin API: property discovery ──────────────────────────────────────────────

interface PropertySummary {
  property?: string;
  displayName?: string;
  propertyType?: string;
}
interface AccountSummary {
  account?: string;
  displayName?: string;
  propertySummaries?: PropertySummary[];
}

/** List every GA4 property the connected account can see, flattened across accounts. */
export async function listProperties(env: Env): Promise<GaProperty[]> {
  const data = await gaRequest<{ accountSummaries?: AccountSummary[] }>(
    env,
    "GET",
    `${ADMIN_BASE}/accountSummaries`,
  );
  const out: GaProperty[] = [];
  for (const acct of data.accountSummaries ?? []) {
    for (const prop of acct.propertySummaries ?? []) {
      if (!prop.property) continue;
      out.push({
        property: prop.property,
        displayName: prop.displayName ?? prop.property,
        account: acct.account ?? "",
        accountName: acct.displayName ?? "",
        ...(prop.propertyType ? { propertyType: prop.propertyType } : {}),
      });
    }
  }
  return out;
}

/**
 * Resolve the property to operate on. Order of preference: an explicit `provided`
 * argument, then the GA_PROPERTY_ID default var, then — if the account has exactly
 * one property — that one. Otherwise asks the caller to specify, so the agent never
 * guesses the wrong property. Returns the "properties/123" form.
 */
export async function resolveProperty(env: Env, provided?: string): Promise<string> {
  if (provided && provided.trim()) return normalizePropertyId(provided);
  if (env.GA_PROPERTY_ID && env.GA_PROPERTY_ID.trim()) {
    return normalizePropertyId(env.GA_PROPERTY_ID);
  }
  const props = await listProperties(env);
  if (props.length === 1 && props[0]) return props[0].property;
  if (props.length === 0) {
    throw new ToolError({
      status: 404,
      userMessage: "No GA4 properties are visible to the connected account.",
    });
  }
  throw new ToolError({
    status: 400,
    userMessage: `Multiple properties exist — specify which one via "property". Options: ${props
      .map((p) => `${p.property} (${p.displayName})`)
      .join(", ")}`,
  });
}

// ── Data API: metadata (schema discovery) ──────────────────────────────────────

export interface GaMetadataField {
  apiName: string;
  uiName?: string;
  description?: string;
  category?: string;
  /** Present on metrics only, e.g. "TYPE_INTEGER" | "TYPE_FLOAT" | "TYPE_SECONDS". */
  type?: string;
  /** True for property-specific custom dimensions/metrics. */
  customDefinition?: boolean;
}

/** Fetch the dimension + metric schema for a property (includes its custom fields). */
export async function getMetadata(
  env: Env,
  property: string,
): Promise<{ dimensions: GaMetadataField[]; metrics: GaMetadataField[] }> {
  const data = await gaRequest<{ dimensions?: GaMetadataField[]; metrics?: GaMetadataField[] }>(
    env,
    "GET",
    `${DATA_BASE}/${property}/metadata`,
  );
  return { dimensions: data.dimensions ?? [], metrics: data.metrics ?? [] };
}

// ── Data API: runReport ────────────────────────────────────────────────────────

export type FilterMatchType =
  | "EXACT"
  | "BEGINS_WITH"
  | "ENDS_WITH"
  | "CONTAINS"
  | "FULL_REGEXP"
  | "PARTIAL_REGEXP";

export interface ReportFilter {
  dimension: string;
  matchType: FilterMatchType;
  value: string;
  caseSensitive?: boolean;
}

export interface RunReportParams {
  property: string;
  startDate: string;
  endDate: string;
  dimensions: string[];
  metrics: string[];
  limit: number;
  offset: number;
  orderBy?: { field: string; isMetric: boolean; desc: boolean };
  filters?: ReportFilter[];
}

interface RawReportResponse {
  dimensionHeaders?: { name: string }[];
  metricHeaders?: { name: string; type?: string }[];
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
  rowCount?: number;
}

export interface RunReportResult {
  rows: Record<string, string | number | null>[];
  rowCount: number;
  metricHeaders: { name: string; type?: string }[];
  dimensionHeaders: string[];
}

/** Run a core GA4 Data API report. Dimensions optional; at least one metric required. */
export async function runReport(env: Env, params: RunReportParams): Promise<RunReportResult> {
  const body: Record<string, unknown> = {
    dateRanges: [{ startDate: params.startDate, endDate: params.endDate }],
    metrics: params.metrics.map((name) => ({ name })),
    limit: params.limit,
    offset: params.offset,
    keepEmptyRows: false,
  };
  if (params.dimensions.length) {
    body["dimensions"] = params.dimensions.map((name) => ({ name }));
  }
  if (params.orderBy) {
    body["orderBys"] = [
      params.orderBy.isMetric
        ? { metric: { metricName: params.orderBy.field }, desc: params.orderBy.desc }
        : { dimension: { dimensionName: params.orderBy.field }, desc: params.orderBy.desc },
    ];
  }
  if (params.filters && params.filters.length) {
    body["dimensionFilter"] = {
      andGroup: {
        expressions: params.filters.map((f) => ({
          filter: {
            fieldName: f.dimension,
            stringFilter: {
              matchType: f.matchType,
              value: f.value,
              caseSensitive: f.caseSensitive ?? false,
            },
          },
        })),
      },
    };
  }

  const data = await gaRequest<RawReportResponse>(
    env,
    "POST",
    `${DATA_BASE}/${params.property}:runReport`,
    body,
  );

  const dimHeaders = (data.dimensionHeaders ?? []).map((h) => h.name);
  const metHeaders = (data.metricHeaders ?? []).map((h) => ({
    name: h.name,
    ...(h.type ? { type: h.type } : {}),
  }));
  const rows = (data.rows ?? []).map((r) => {
    const obj: Record<string, string | number | null> = {};
    dimHeaders.forEach((name, i) => {
      obj[name] = r.dimensionValues?.[i]?.value ?? null;
    });
    metHeaders.forEach((h, i) => {
      const raw = r.metricValues?.[i]?.value;
      // GA4 returns all metric values as strings; surface them as numbers.
      obj[h.name] = raw != null && raw !== "" ? Number(raw) : null;
    });
    return obj;
  });

  return {
    rows,
    rowCount: data.rowCount ?? rows.length,
    metricHeaders: metHeaders,
    dimensionHeaders: dimHeaders,
  };
}
