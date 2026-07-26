import { describe, expect, it } from "vitest";
import { normalizePropertyId, resolveProperty } from "../src/ga.js";
import type { Env } from "../src/types.js";

const envWith = (id: string) => ({ GA_PROPERTY_ID: id }) as Env;

describe("normalizePropertyId", () => {
  it("accepts a bare numeric id", () => {
    expect(normalizePropertyId("411509420")).toBe("properties/411509420");
  });

  it("accepts the full resource-name form", () => {
    expect(normalizePropertyId("properties/411509420")).toBe("properties/411509420");
  });

  it("tolerates surrounding whitespace", () => {
    expect(normalizePropertyId("  411509420 ")).toBe("properties/411509420");
  });

  // The value is interpolated straight into the Analytics API URL path, so
  // anything that could steer the request elsewhere has to be rejected here.
  it.each([
    ["path traversal", "../../v1beta/properties/999"],
    ["a trailing path segment", "411509420/dataStreams"],
    ["an injected query string", "411509420?alt=media"],
    ["an injected fragment", "411509420#x"],
    ["a non-numeric id", "not-a-property"],
    ["an empty string", ""],
    ["whitespace only", "   "],
    ["a negative number", "-1"],
  ])("rejects %s", (_label, value) => {
    expect(() => normalizePropertyId(value)).toThrow();
  });
});

describe("resolveProperty", () => {
  it("prefers an explicitly supplied property", async () => {
    await expect(resolveProperty(envWith("411509420"), "308121888")).resolves.toBe(
      "properties/308121888",
    );
  });

  it("falls back to the configured default property", async () => {
    await expect(resolveProperty(envWith("411509420"))).resolves.toBe("properties/411509420");
  });

  it("rejects a malformed property argument before it reaches the API", async () => {
    await expect(resolveProperty(envWith("411509420"), "../../admin")).rejects.toThrow();
  });

  it("rejects a malformed configured default", async () => {
    await expect(resolveProperty(envWith("properties/../evil"))).rejects.toThrow();
  });
});
