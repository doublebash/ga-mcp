import { defineTools } from "@bashco/mcp-toolkit";
import { z } from "zod";
import {
  getMetadata,
  listProperties,
  resolveProperty,
  runReport,
  type GaMetadataField,
} from "./ga.js";
import type { Env } from "./types.js";

// A GA4 date is YYYY-MM-DD or a relative token: today, yesterday, or NdaysAgo.
const GA_DATE = /^(\d{4}-\d{2}-\d{2}|today|yesterday|\d+daysAgo)$/;
const GA_DATE_MSG = "must be YYYY-MM-DD, or one of: today, yesterday, NdaysAgo (e.g. 28daysAgo)";

// ── list_properties ──────────────────────────────────────────────────────────

async function listPropertiesImpl(env: Env): Promise<string> {
  const props = await listProperties(env);
  if (!props.length) {
    return "No GA4 properties are visible to the connected Google account. Confirm the account that minted the refresh token has at least Viewer access to a Google Analytics 4 property.";
  }
  const rows = props.map((p) => ({
    // Numeric id is the friendliest handle for an agent to pass back as `property`.
    property_id: p.property.replace(/^properties\//, ""),
    resource_name: p.property,
    display_name: p.displayName,
    account: p.accountName,
    ...(p.propertyType ? { type: p.propertyType } : {}),
  }));
  return JSON.stringify({ count: rows.length, properties: rows }, null, 2);
}

// ── search_schema ──────────────────────────────────────────────────────────────

const searchSchemaSchema = z.object({
  keyword: z.string().max(100).optional(),
  property: z.string().max(64).optional(),
  type: z.enum(["dimension", "metric", "both"]).optional(),
});

function mapField(f: GaMetadataField): Record<string, unknown> {
  return {
    api_name: f.apiName,
    ui_name: f.uiName ?? f.apiName,
    ...(f.category ? { category: f.category } : {}),
    ...(f.type ? { type: f.type } : {}),
    ...(f.customDefinition ? { custom: true } : {}),
  };
}

async function searchSchemaImpl(
  env: Env,
  args: z.infer<typeof searchSchemaSchema>,
): Promise<string> {
  const property = await resolveProperty(env, args.property);
  const { dimensions, metrics } = await getMetadata(env, property);
  const kw = args.keyword?.trim().toLowerCase();
  const type = args.type ?? "both";

  if (!kw) {
    return JSON.stringify(
      {
        property,
        note: 'Pass a keyword to find specific fields (e.g. "conversion", "channel", "page", "revenue"). Showing totals only to avoid dumping the whole schema.',
        dimension_count: dimensions.length,
        metric_count: metrics.length,
      },
      null,
      2,
    );
  }

  const match = (f: GaMetadataField) =>
    f.apiName.toLowerCase().includes(kw) ||
    (f.uiName ?? "").toLowerCase().includes(kw) ||
    (f.description ?? "").toLowerCase().includes(kw);

  const dims = type !== "metric" ? dimensions.filter(match).map(mapField) : [];
  const mets = type !== "dimension" ? metrics.filter(match).map(mapField) : [];

  return JSON.stringify(
    {
      property,
      keyword: kw,
      dimension_matches: dims.length,
      metric_matches: mets.length,
      dimensions: dims,
      metrics: mets,
    },
    null,
    2,
  );
}

// ── run_report ───────────────────────────────────────────────────────────────

const MATCH_TYPES = [
  "EXACT",
  "BEGINS_WITH",
  "ENDS_WITH",
  "CONTAINS",
  "FULL_REGEXP",
  "PARTIAL_REGEXP",
] as const;

const runReportSchema = z.object({
  property: z.string().max(64).optional(),
  metrics: z.array(z.string().min(1).max(128)).min(1).max(10),
  dimensions: z.array(z.string().min(1).max(128)).max(9).optional(),
  start_date: z.string().regex(GA_DATE, `start_date ${GA_DATE_MSG}`).optional(),
  end_date: z.string().regex(GA_DATE, `end_date ${GA_DATE_MSG}`).optional(),
  limit: z.number().int().min(1).max(10000).optional(),
  offset: z.number().int().min(0).optional(),
  order_by: z.string().max(128).optional(),
  order_desc: z.boolean().optional(),
  filters: z
    .array(
      z.object({
        dimension: z.string().min(1).max(128),
        match_type: z.enum(MATCH_TYPES).optional(),
        value: z.string().min(1).max(512),
        case_sensitive: z.boolean().optional(),
      }),
    )
    .max(10)
    .optional(),
});

async function runReportImpl(
  env: Env,
  args: z.infer<typeof runReportSchema>,
): Promise<string> {
  const property = await resolveProperty(env, args.property);
  const metrics = args.metrics;
  const dimensions = args.dimensions ?? [];
  const startDate = args.start_date ?? "28daysAgo";
  const endDate = args.end_date ?? "today";
  const limit = args.limit ?? 100;
  const offset = args.offset ?? 0;

  // Default ordering is "top N by the first metric, descending" — the common case.
  let orderBy: { field: string; isMetric: boolean; desc: boolean } | undefined;
  if (args.order_by) {
    // If the field is one of the metrics (or not one of the dimensions), treat as metric.
    const isMetric = metrics.includes(args.order_by) || !dimensions.includes(args.order_by);
    orderBy = { field: args.order_by, isMetric, desc: args.order_desc ?? true };
  } else if (metrics[0]) {
    orderBy = { field: metrics[0], isMetric: true, desc: true };
  }

  const filters = args.filters?.map((f) => ({
    dimension: f.dimension,
    matchType: f.match_type ?? "EXACT",
    value: f.value,
    ...(f.case_sensitive !== undefined ? { caseSensitive: f.case_sensitive } : {}),
  }));

  const result = await runReport(env, {
    property,
    startDate,
    endDate,
    dimensions,
    metrics,
    limit,
    offset,
    ...(orderBy ? { orderBy } : {}),
    ...(filters ? { filters } : {}),
  });

  const returned = result.rows.length;
  const total = result.rowCount;
  return JSON.stringify(
    {
      property,
      date_range: { start: startDate, end: endDate },
      dimensions,
      metrics,
      row_count: returned,
      total_rows: total,
      has_more: offset + returned < total,
      next_offset: offset + returned < total ? offset + returned : null,
      ...(total > 2500
        ? {
            note: `This query matches ${total} rows; ${returned} returned. Narrow it with filters or fewer dimensions, or page through with offset — don't pull everything into context.`,
          }
        : {}),
      rows: result.rows,
    },
    null,
    2,
  );
}

// ── Tool definitions ───────────────────────────────────────────────────────────

export const gaTools = defineTools<Env>({
  list_properties: {
    schema: z.object({}),
    description:
      "List the Google Analytics 4 properties the connected account can access, with each property's numeric property_id, display name, and owning account. Use the returned property_id (e.g. \"411509420\") as the property identifier for other tools.",
    handler: (env) => listPropertiesImpl(env),
  },

  search_schema: {
    schema: searchSchemaSchema,
    description:
      "Find GA4 dimensions and metrics by keyword for a property — the way to discover the exact api_name to pass to run_report (GA4 has hundreds of fields, plus this property's own custom ones). " +
      'keyword: substring matched against field name/label/description (e.g. "channel", "conversion", "page", "revenue"). Omit it to just get the dimension/metric counts. ' +
      "type: limit to \"dimension\", \"metric\", or \"both\" (default both). " +
      "property: numeric property_id (optional — defaults to the configured property). " +
      "Returns matches with api_name (use this in run_report), ui_name, category, metric type, and whether it is a custom field.",
    handler: (env, args) => searchSchemaImpl(env, args),
  },

  run_report: {
    schema: runReportSchema,
    description:
      "Run a flexible Google Analytics 4 report and return rows of dimensions + metrics. This is the core query tool. " +
      "metrics: REQUIRED array of GA4 metric api_names, e.g. [\"sessions\",\"activeUsers\",\"screenPageViews\",\"conversions\"] (find names with search_schema). " +
      "dimensions: optional array of dimension api_names to break the metrics down by, e.g. [\"sessionDefaultChannelGroup\"], [\"pagePath\"], [\"country\"], [\"date\"] (omit for property-wide totals). " +
      "start_date/end_date: YYYY-MM-DD or relative (today, yesterday, NdaysAgo). Default: last 28 days (28daysAgo–today). " +
      "order_by: field to sort by (defaults to the first metric, descending — i.e. top results first); set order_desc:false for ascending. " +
      "filters: optional array of {dimension, value, match_type (EXACT/BEGINS_WITH/ENDS_WITH/CONTAINS/FULL_REGEXP/PARTIAL_REGEXP, default EXACT), case_sensitive} — combined with AND. " +
      "limit: rows to return (default 100, max 10000); offset: for paging. Response includes total_rows, has_more, and next_offset.",
    handler: (env, args) => runReportImpl(env, args),
  },
});

export const toolDefinitions = gaTools.toolDefinitions;

export async function dispatchToolCall(env: Env, name: string, args: unknown): Promise<string> {
  const result = await gaTools.dispatch(env, name, args);
  return typeof result === "string" ? result : JSON.stringify(result, null, 2);
}
