import { describe, expect, it } from "vitest";
import { HashingEmbedder } from "../src/retrieval/embeddings.js";
import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";
import { InMemoryVectorStore, type VectorStore } from "../src/retrieval/vector-store.js";
import { fixtureKb } from "./helpers.js";
import { vectorStoreContract } from "./vector-store-contract.js";

vectorStoreContract("in-memory", async () => new InMemoryVectorStore());

describe("KnowledgeBase over a custom vector store", () => {
  it("searches through the store it was given", async () => {
    const fresh = fixtureKb();
    const store = new InMemoryVectorStore();
    const kb = new KnowledgeBase(fresh.chunks, new HashingEmbedder(), fresh.vectors, store);
    await kb.ready();
    expect(await store.count()).toBe(fresh.chunks.length);
    const ids = async (k: KnowledgeBase) =>
      (await k.search("eviction policy", 2, "vector")).map((h) => h.chunk.id);
    expect(await ids(kb)).toEqual(await ids(fresh));
  });

  it("surfaces a store failure through ready()", async () => {
    const broken: VectorStore = {
      name: "broken",
      sync: async () => {
        throw new Error("connection refused");
      },
      search: async () => [],
      count: async () => 0,
      close: async () => {},
    };
    const kb = new KnowledgeBase(fixtureKb().chunks, new HashingEmbedder(), undefined, broken);
    await expect(kb.ready()).rejects.toThrow("connection refused");
  });
});
