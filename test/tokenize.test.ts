import { describe, expect, it } from "vitest";
import { stem, tokenize } from "../src/retrieval/tokenize.js";

describe("tokenize", () => {
  it("lowercases, drops stopwords and short tokens", () => {
    expect(tokenize("How do I restart THE Redis primary?")).toEqual(["restart", "redi", "primary"]);
  });

  it("splits camelCase alert names", () => {
    expect(tokenize("PostgresReplicationLagHigh")).toEqual([
      "postgr",
      "replication",
      "lag",
      "high",
    ]);
  });

  it("stems common suffixes to a shared root", () => {
    expect(stem("restarts")).toBe(stem("restarted"));
    expect(stem("acknowledge")).toBe(stem("acknowledged"));
    expect(stem("policies")).toBe("policy");
    expect(stem("2026")).toBe("2026");
  });
});
