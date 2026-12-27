import { cosine, type Embedder } from "./embeddings.js";
import type { Chunk, Retriever, ScoredChunk } from "./types.js";

/** Brute-force cosine search. Fine to ~100k chunks; beyond that use an ANN index. */
export class VectorIndex implements Retriever {
  private readonly vectors: number[][];

  constructor(
    private readonly chunks: Chunk[],
    private readonly embedder: Embedder,
  ) {
    this.vectors = embedder.embed(
      chunks.map((c) => `${c.docTitle} ${c.section.join(" ")} ${c.text}`),
    );
  }

  search(query: string, k: number): ScoredChunk[] {
    const [q] = this.embedder.embed([query]);
    if (!q) return [];
    return this.vectors
      .map((v, i) => ({ i, score: cosine(q, v) }))
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, k)
      .map(({ i, score }) => ({ chunk: this.chunks[i] as Chunk, score }));
  }
}
