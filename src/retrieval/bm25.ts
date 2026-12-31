import { tokenize } from "./tokenize.js";
import type { Chunk, Retriever, ScoredChunk } from "./types.js";

export interface Bm25Options {
  k1?: number;
  b?: number;
}

/** Okapi BM25 over an in-memory inverted index. */
export class Bm25Index implements Retriever {
  private readonly postings = new Map<string, Map<number, number>>();
  private readonly lengths: number[] = [];
  private readonly avgLength: number;
  private readonly k1: number;
  private readonly b: number;

  constructor(
    private readonly chunks: Chunk[],
    options: Bm25Options = {},
  ) {
    this.k1 = options.k1 ?? 1.2;
    this.b = options.b ?? 0.75;
    chunks.forEach((chunk, i) => {
      const tokens = tokenize(`${chunk.docTitle} ${chunk.section.join(" ")} ${chunk.text}`);
      this.lengths.push(tokens.length);
      for (const t of tokens) {
        let list = this.postings.get(t);
        if (!list) {
          list = new Map();
          this.postings.set(t, list);
        }
        list.set(i, (list.get(i) ?? 0) + 1);
      }
    });
    const total = this.lengths.reduce((a, b) => a + b, 0);
    this.avgLength = chunks.length ? total / chunks.length : 0;
  }

  async search(query: string, k: number): Promise<ScoredChunk[]> {
    const scores = new Map<number, number>();
    const n = this.chunks.length;
    for (const term of new Set(tokenize(query))) {
      const list = this.postings.get(term);
      if (!list) continue;
      const idf = Math.log(1 + (n - list.size + 0.5) / (list.size + 0.5));
      for (const [doc, tf] of list) {
        const len = this.lengths[doc] ?? 0;
        const norm = tf + this.k1 * (1 - this.b + (this.b * len) / (this.avgLength || 1));
        scores.set(doc, (scores.get(doc) ?? 0) + idf * ((tf * (this.k1 + 1)) / norm));
      }
    }
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, k)
      .map(([i, score]) => ({ chunk: this.chunks[i] as Chunk, score }));
  }
}
