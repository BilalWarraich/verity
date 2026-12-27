import { describe, expect, it } from "vitest";
import { chunkMarkdown } from "../src/ingest/chunker.js";
import { FIXTURE } from "./helpers.js";

describe("chunkMarkdown", () => {
  it("uses the H1 as title and keeps a heading trail per chunk", () => {
    const chunks = chunkMarkdown("redis.md", FIXTURE);
    expect(chunks.map((c) => c.section)).toEqual([[], ["Failover"], ["Eviction"]]);
    expect(chunks.every((c) => c.docTitle === "Redis Runbook")).toBe(true);
    expect(chunks.map((c) => c.id)).toEqual(["redis.md#0", "redis.md#1", "redis.md#2"]);
  });

  it("nests deeper headings under their parent", () => {
    const chunks = chunkMarkdown("x.md", "# T\n\n## A\n\n### B\n\ntext\n\n## C\n\nmore");
    expect(chunks.map((c) => c.section)).toEqual([["A", "B"], ["C"]]);
  });

  it("does not treat # inside code fences as headings", () => {
    const md = "# T\n\n## Run\n\n```bash\n# not a heading\nkubectl get pods\n```\n";
    const chunks = chunkMarkdown("x.md", md);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toContain("# not a heading");
  });

  it("packs long sections into several chunks without splitting paragraphs", () => {
    const para = "word ".repeat(60).trim();
    const md = `# T\n\n## S\n\n${para}\n\n${para}\n\n${para}`;
    const chunks = chunkMarkdown("x.md", md, { maxChars: 400 });
    expect(chunks.length).toBe(3);
    expect(chunks.every((c) => c.text === para && c.section[0] === "S")).toBe(true);
  });
});
