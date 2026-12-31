import { describe, expect, it } from "vitest";
import { Bm25Index } from "../src/retrieval/bm25.js";
import { cosine, HashingEmbedder } from "../src/retrieval/embeddings.js";
import { HybridRetriever } from "../src/retrieval/hybrid.js";
import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";
import type { Chunk, Retriever } from "../src/retrieval/types.js";
import { fixtureKb } from "./helpers.js";

const chunk = (id: string, text = id): Chunk => ({
  id,
  docPath: id,
  docTitle: id,
  section: [],
  text,
});

describe("BM25", () => {
  it("ranks the passage containing the query terms first", async () => {
    const kb = fixtureKb();
    expect((await kb.search("eviction policy", 1, "bm25"))[0]?.chunk.id).toBe("redis.md#2");
    expect((await kb.search("roll back a service", 1, "bm25"))[0]?.chunk.id).toBe("deploys.md#0");
  });

  it("returns nothing for terms that are not in the corpus", async () => {
    expect(await new Bm25Index([chunk("a", "alpha beta")]).search("kafka", 5)).toEqual([]);
  });
});

describe("HashingEmbedder", () => {
  it("is deterministic and L2-normalised", () => {
    const e = new HashingEmbedder(256);
    const [a, b] = e.embed(["sentinel failover", "sentinel failover"]);
    expect(a).toEqual(b);
    expect(cosine(a as number[], a as number[])).toBeCloseTo(1, 6);
  });

  it("scores related text above unrelated text", () => {
    const e = new HashingEmbedder();
    const [q, near, far] = e.embed([
      "redis failover",
      "force a redis failover",
      "drain a kubernetes node",
    ]);
    expect(cosine(q as number[], near as number[])).toBeGreaterThan(
      cosine(q as number[], far as number[]),
    );
  });
});

describe("HybridRetriever (RRF)", () => {
  const fixed = (ids: string[]): Retriever => ({
    search: async (_q, k) => ids.slice(0, k).map((id, i) => ({ chunk: chunk(id), score: 10 - i })),
  });

  it("rewards documents ranked well by both retrievers", async () => {
    const hybrid = new HybridRetriever([fixed(["a", "b", "c"]), fixed(["b", "c", "a"])]);
    // b: 1/62 + 1/61, a: 1/61 + 1/63, c: 1/63 + 1/62
    expect((await hybrid.search("q", 3)).map((h) => h.chunk.id)).toEqual(["b", "a", "c"]);
  });

  it("includes documents that only one retriever found", async () => {
    const hybrid = new HybridRetriever([fixed(["a"]), fixed(["z"])]);
    const ids = (await hybrid.search("q", 5)).map((h) => h.chunk.id);
    expect(ids.sort()).toEqual(["a", "z"]);
  });
});

describe("KnowledgeBase with precomputed vectors", () => {
  it("gives the same results as embedding from scratch", async () => {
    const fresh = fixtureKb();
    const reused = new KnowledgeBase(fresh.chunks, new HashingEmbedder(), fresh.vectors);
    for (const q of ["eviction policy", "roll back", "sentinel failover"]) {
      const ids = async (kb: KnowledgeBase) => (await kb.search(q, 3)).map((h) => h.chunk.id);
      expect(await ids(reused)).toEqual(await ids(fresh));
    }
  });

  it("rejects vectors that don't line up with the chunks", () => {
    const kb = fixtureKb();
    expect(() => new KnowledgeBase(kb.chunks, new HashingEmbedder(), kb.vectors.slice(1))).toThrow(
      /vectors for/,
    );
  });
});
