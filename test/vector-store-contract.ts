import { describe, expect, it } from "vitest";
import type { VectorRow, VectorStore } from "../src/retrieval/vector-store.js";

const row = (id: string, vector: number[]): VectorRow => ({
  id,
  docPath: id.split("#")[0] ?? id,
  vector,
});

/** Behaviour every VectorStore must have; the pgvector tests reuse it. */
export function vectorStoreContract(name: string, make: () => Promise<VectorStore>) {
  describe(`${name} store`, () => {
    it("returns nearest rows by cosine similarity", async () => {
      const store = await make();
      await store.sync([
        row("a.md#0", [1, 0, 0]),
        row("b.md#0", [0, 1, 0]),
        row("c.md#0", [0.8, 0.6, 0]),
      ]);
      const hits = await store.search([1, 0, 0], 2);
      expect(hits.map((h) => h.id)).toEqual(["a.md#0", "c.md#0"]);
      expect(hits[0]?.score).toBeCloseTo(1, 5);
      expect(hits[1]?.score).toBeCloseTo(0.8, 5);
      await store.close();
    });

    it("sync replaces, updates and deletes rows", async () => {
      const store = await make();
      await store.sync([row("a.md#0", [1, 0, 0]), row("b.md#0", [0, 1, 0])]);
      await store.sync([row("a.md#0", [0, 0, 1]), row("c.md#0", [0, 1, 0])]);
      expect(await store.count()).toBe(2);
      expect((await store.search([0, 0, 1], 1))[0]?.id).toBe("a.md#0");
      expect((await store.search([0, 1, 0], 3)).map((h) => h.id)).not.toContain("b.md#0");
      await store.close();
    });
  });
}
