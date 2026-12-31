import { Bm25Index } from "./bm25.js";
import { type Embedder, HashingEmbedder } from "./embeddings.js";
import { HybridRetriever } from "./hybrid.js";
import { Reranker } from "./rerank.js";
import type { Chunk, Retriever, ScoredChunk } from "./types.js";
import { VectorIndex } from "./vector.js";
import type { VectorStore } from "./vector-store.js";

export type RetrievalMode = "bm25" | "vector" | "hybrid" | "rerank";
export const RETRIEVAL_MODES: RetrievalMode[] = ["bm25", "vector", "hybrid", "rerank"];

/** The corpus plus its indexes. Built once at startup; read-only afterwards. */
export class KnowledgeBase {
  readonly retrievers: Record<RetrievalMode, Retriever>;
  private readonly byId: Map<string, Chunk>;
  private readonly vectorIndex: VectorIndex;

  constructor(
    readonly chunks: Chunk[],
    readonly embedder: Embedder = new HashingEmbedder(),
    vectors?: number[][],
    vectorStore?: VectorStore,
  ) {
    const bm25 = new Bm25Index(chunks);
    const vector = new VectorIndex(chunks, embedder, vectors, vectorStore);
    this.vectorIndex = vector;
    const hybrid = new HybridRetriever([bm25, vector]);
    this.retrievers = { bm25, vector, hybrid, rerank: new Reranker(hybrid) };
    this.byId = new Map(chunks.map((c) => [c.id, c]));
  }

  search(query: string, k: number, mode: RetrievalMode = "hybrid"): Promise<ScoredChunk[]> {
    return this.retrievers[mode].search(query, k);
  }

  /** Resolves once the vector store holds every chunk. Rejects if syncing it failed. */
  ready(): Promise<void> {
    return this.vectorIndex.ready;
  }

  get vectorStore(): VectorStore {
    return this.vectorIndex.store;
  }

  /** Chunk embeddings, in the same order as `chunks`. */
  get vectors(): number[][] {
    return this.vectorIndex.vectors;
  }

  get(id: string): Chunk | undefined {
    return this.byId.get(id);
  }

  get docCount(): number {
    return new Set(this.chunks.map((c) => c.docPath)).size;
  }
}
