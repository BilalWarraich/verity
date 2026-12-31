export interface Chunk {
  /** Stable id: `<docPath>#<index>`. Citations refer to this id. */
  id: string;
  docPath: string;
  docTitle: string;
  /** Heading trail, e.g. ["Redis", "Failover"]. */
  section: string[];
  text: string;
}

export interface ScoredChunk {
  chunk: Chunk;
  score: number;
}

/** Async so a retriever can be backed by a database or a remote index. */
export interface Retriever {
  search(query: string, k: number): Promise<ScoredChunk[]>;
}
