import { describe, expect, it } from "vitest";
import { EvidenceLog, searchDocs } from "../src/agent/tools.js";
import type { RetrievalMode } from "../src/retrieval/knowledge-base.js";
import { headingMatch, phraseMatch, proximity, Reranker } from "../src/retrieval/rerank.js";
import { tokenize } from "../src/retrieval/tokenize.js";
import type { Chunk, Retriever } from "../src/retrieval/types.js";
import { fixtureKb } from "./helpers.js";

const chunk = (id: string, text: string, section: string[] = []): Chunk => ({
  id,
  docPath: id,
  docTitle: "Doc",
  section,
  text,
});
const terms = (q: string) => [...new Set(tokenize(q))];

describe("rerank features", () => {
  it("headingMatch counts query terms in the heading trail", () => {
    const c = chunk("a", "body", ["Replication lag"]);
    expect(headingMatch(terms("replication lag alert"), c)).toBeCloseTo(2 / 3);
    expect(headingMatch(terms("disk space"), c)).toBe(0);
  });

  it("proximity prefers terms that sit together", () => {
    const close = proximity(
      terms("replication lag"),
      "The replication lag alert fires after 30 seconds.",
    );
    const far = proximity(
      terms("replication lag"),
      "Replication is streaming. Many words about hosts and disks and networks follow here. Then lag.",
    );
    expect(close).toBe(1);
    expect(far).toBeGreaterThan(0);
    expect(far).toBeLessThan(close);
    expect(proximity(terms("kafka"), "nothing relevant")).toBe(0);
  });

  it("phraseMatch counts adjacent query pairs", () => {
    expect(
      phraseMatch(terms("force a failover manually"), "To force a failover manually, run it."),
    ).toBe(1);
    expect(phraseMatch(terms("failover force"), "force a failover")).toBe(0);
    expect(phraseMatch(terms("failover"), "failover")).toBe(0);
  });
});

describe("Reranker", () => {
  const fixed = (chunks: Chunk[]): Retriever => ({
    search: async (_q, k) => chunks.slice(0, k).map((c, i) => ({ chunk: c, score: 10 - i })),
  });

  it("lifts a lower-ranked candidate that matches the query much better", async () => {
    const vague = chunk("vague", "Lag can happen. Replication is configured elsewhere.");
    const exact = chunk("exact", "The replication lag alert fires at 30 seconds.", [
      "Replication lag",
    ]);
    const reranker = new Reranker(fixed([vague, exact]));
    expect((await reranker.search("replication lag alert", 2)).map((h) => h.chunk.id)).toEqual([
      "exact",
      "vague",
    ]);
  });

  it("keeps the first-stage order when the features tie", async () => {
    const a = chunk("a", "alpha");
    const b = chunk("b", "beta");
    expect((await new Reranker(fixed([a, b])).search("gamma", 2)).map((h) => h.chunk.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("returns at most k results from a wider candidate pool", async () => {
    const pool = Array.from({ length: 30 }, (_, i) => chunk(`c${i}`, "text"));
    expect(await new Reranker(fixed(pool), { candidates: 25 }).search("q", 3)).toHaveLength(3);
  });
});

describe("search_docs retrieval mode", () => {
  it("searches with the retriever the agent was configured with", async () => {
    const kb = fixtureKb();
    const run = async (retrieval: RetrievalMode) =>
      await searchDocs.run(
        { query: "eviction policy" },
        { kb, evidence: new EvidenceLog(), defaultK: 1, retrieval },
      );
    const score = (out: string) => Number(/\(score ([\d.]+)\)/.exec(out)?.[1]);
    expect(score(await run("bm25"))).toBeGreaterThan(1); // raw BM25 score
    expect(score(await run("hybrid"))).toBeLessThan(0.1); // RRF score
    expect(await run("rerank")).toContain("[c:redis.md#2]");
  });
});
