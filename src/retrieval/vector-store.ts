import { cosine } from "./embeddings.js";

export interface VectorRow {
  /** Chunk id, e.g. `redis.md#3`. */
  id: string;
  docPath: string;
  vector: number[];
}

export interface VectorHit {
  id: string;
  /** Cosine similarity, higher is closer. */
  score: number;
}

/**
 * Where chunk embeddings live and get searched. The in-memory store is the default;
 * `PgVectorStore` keeps them in Postgres with pgvector. Swapping one for the other
 * changes nothing above this interface.
 */
export interface VectorStore {
  readonly name: string;
  /** Make the store hold exactly these rows: insert new ones, update changed ones, delete the rest. */
  sync(rows: VectorRow[]): Promise<void>;
  search(vector: number[], k: number): Promise<VectorHit[]>;
  count(): Promise<number>;
  close(): Promise<void>;
}

/** Brute-force cosine search over an in-process map. Fine to ~100k chunks. */
export class InMemoryVectorStore implements VectorStore {
  readonly name = "memory";
  private rows = new Map<string, VectorRow>();

  async sync(rows: VectorRow[]): Promise<void> {
    this.rows = new Map(rows.map((r) => [r.id, r]));
  }

  async search(vector: number[], k: number): Promise<VectorHit[]> {
    return [...this.rows.values()]
      .map((r) => ({ id: r.id, score: cosine(vector, r.vector) }))
      .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
      .slice(0, k);
  }

  async count(): Promise<number> {
    return this.rows.size;
  }

  async close(): Promise<void> {}
}
