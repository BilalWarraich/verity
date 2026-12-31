import type { Retriever, ScoredChunk } from "./types.js";

/**
 * Reciprocal Rank Fusion (Cormack et al., 2009): score = sum over retrievers of
 * 1 / (k + rank). It fuses rankings without having to calibrate BM25 scores against
 * cosine similarities, which live on unrelated scales.
 */
export class HybridRetriever implements Retriever {
  constructor(
    private readonly retrievers: Retriever[],
    private readonly options: { rrfK?: number; candidates?: number } = {},
  ) {}

  async search(query: string, k: number): Promise<ScoredChunk[]> {
    const rrfK = this.options.rrfK ?? 60;
    const candidates = Math.max(k, this.options.candidates ?? 20);
    const fused = new Map<string, ScoredChunk>();
    const rankings = await Promise.all(this.retrievers.map((r) => r.search(query, candidates)));
    for (const ranking of rankings) {
      ranking.forEach((hit, rank) => {
        const prev = fused.get(hit.chunk.id);
        const add = 1 / (rrfK + rank + 1);
        fused.set(hit.chunk.id, { chunk: hit.chunk, score: (prev?.score ?? 0) + add });
      });
    }
    return [...fused.values()]
      .sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id))
      .slice(0, k);
  }
}
