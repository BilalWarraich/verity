import { cosine, type Embedder } from "./embeddings.js";
import type { Chunk, Retriever, ScoredChunk } from "./types.js";

/** The text a chunk is embedded from: its title and heading trail give it context. */
export const embeddingText = (c: Chunk) => `${c.docTitle} ${c.section.join(" ")} ${c.text}`;

/** Brute-force cosine search. Fine to ~100k chunks; beyond that use an ANN index. */
export class VectorIndex implements Retriever {
  readonly vectors: number[][];

  /** Pass `vectors` to reuse embeddings computed earlier (one per chunk, same order). */
  constructor(
    private readonly chunks: Chunk[],
    private readonly embedder: Embedder,
    vectors?: number[][],
  ) {
    if (vectors && vectors.length !== chunks.length) {
      throw new Error(`Got ${vectors.length} vectors for ${chunks.length} chunks`);
    }
    this.vectors = vectors ?? embedder.embed(chunks.map(embeddingText));
  }

  async search(query: string, k: number): Promise<ScoredChunk[]> {
    const [q] = this.embedder.embed([query]);
    if (!q) return [];
    return this.vectors
      .map((v, i) => ({ i, score: cosine(q, v) }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, k)
      .map(({ i, score }) => ({ chunk: this.chunks[i] as Chunk, score }));
  }
}
