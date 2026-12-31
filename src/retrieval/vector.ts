import type { Embedder } from "./embeddings.js";
import type { Chunk, Retriever, ScoredChunk } from "./types.js";
import { InMemoryVectorStore, type VectorStore } from "./vector-store.js";

/** The text a chunk is embedded from: its title and heading trail give it context. */
export const embeddingText = (c: Chunk) => `${c.docTitle} ${c.section.join(" ")} ${c.text}`;

/** Embeds chunks and queries, and delegates storage and nearest-neighbour search to a VectorStore. */
export class VectorIndex implements Retriever {
  readonly vectors: number[][];
  /** Resolves once the store holds this index's rows. */
  readonly ready: Promise<void>;
  private readonly byId: Map<string, Chunk>;

  /** Pass `vectors` to reuse embeddings computed earlier (one per chunk, same order). */
  constructor(
    chunks: Chunk[],
    private readonly embedder: Embedder,
    vectors?: number[][],
    readonly store: VectorStore = new InMemoryVectorStore(),
  ) {
    if (vectors && vectors.length !== chunks.length) {
      throw new Error(`Got ${vectors.length} vectors for ${chunks.length} chunks`);
    }
    this.vectors = vectors ?? embedder.embed(chunks.map(embeddingText));
    this.byId = new Map(chunks.map((c) => [c.id, c]));
    this.ready = store.sync(
      chunks.map((c, i) => ({ id: c.id, docPath: c.docPath, vector: this.vectors[i] as number[] })),
    );
    // Callers await `ready` (or the next search) to see a sync error; don't crash the process.
    this.ready.catch(() => {});
  }

  async search(query: string, k: number): Promise<ScoredChunk[]> {
    await this.ready;
    const [q] = this.embedder.embed([query]);
    if (!q) return [];
    const hits = await this.store.search(q, k);
    return hits.flatMap((h) => {
      const chunk = this.byId.get(h.id);
      return chunk ? [{ chunk, score: h.score }] : [];
    });
  }
}
