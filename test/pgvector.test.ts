import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { HashingEmbedder } from "../src/retrieval/embeddings.js";
import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";
import { PgVectorStore } from "../src/retrieval/pgvector-store.js";
import { fixtureKb } from "./helpers.js";
import { vectorStoreContract } from "./vector-store-contract.js";

// Runs only when a Postgres with pgvector is available (CI starts one as a service).
const url = process.env.VERITY_TEST_DATABASE_URL;
const tables: string[] = [];
const freshTable = () => {
  const name = `verity_test_${process.pid}_${tables.length}`;
  tables.push(name);
  return name;
};

describe.skipIf(!url)("PgVectorStore", () => {
  afterAll(async () => {
    const pool = new pg.Pool({ connectionString: url });
    for (const t of tables) await pool.query(`DROP TABLE IF EXISTS ${t}`);
    await pool.end();
  });

  vectorStoreContract(
    "pgvector",
    async () =>
      new PgVectorStore({ connectionString: url as string, dimensions: 3, table: freshTable() }),
  );

  it("only writes rows that changed on re-sync", async () => {
    const store = new PgVectorStore({
      connectionString: url as string,
      dimensions: 3,
      table: freshTable(),
    });
    const a = { id: "a.md#0", docPath: "a.md", vector: [1, 0, 0] };
    const b = { id: "b.md#0", docPath: "b.md", vector: [0, 1, 0] };
    await store.sync([a, b]);
    expect(store.lastSync).toEqual({ inserted: 2, updated: 0, deleted: 0, unchanged: 0 });
    await store.sync([a, { ...b, vector: [0, 0, 1] }]);
    expect(store.lastSync).toEqual({ inserted: 0, updated: 1, deleted: 0, unchanged: 1 });
    await store.sync([a]);
    expect(store.lastSync).toEqual({ inserted: 0, updated: 0, deleted: 1, unchanged: 1 });
    await store.close();
  });

  it("refuses a table built for a different vector size", async () => {
    const table = freshTable();
    const three = new PgVectorStore({ connectionString: url as string, dimensions: 3, table });
    await three.sync([{ id: "a.md#0", docPath: "a.md", vector: [1, 0, 0] }]);
    await three.close();
    const four = new PgVectorStore({ connectionString: url as string, dimensions: 4, table });
    await expect(four.count()).rejects.toThrow(/3-dimensional vectors/);
    await four.close();
  });

  it("gives the knowledge base the same vector results as the in-memory store", async () => {
    const memory = fixtureKb();
    const embedder = new HashingEmbedder();
    const store = new PgVectorStore({
      connectionString: url as string,
      dimensions: embedder.dimensions,
      table: freshTable(),
    });
    const kb = new KnowledgeBase(memory.chunks, embedder, memory.vectors, store);
    await kb.ready();
    for (const q of ["eviction policy", "sentinel failover", "roll back a service"]) {
      const ids = async (k: KnowledgeBase) =>
        (await k.search(q, 3, "vector")).map((h) => h.chunk.id);
      expect(await ids(kb)).toEqual(await ids(memory));
    }
    await store.close();
  });
});
