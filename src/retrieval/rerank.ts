import { tokenize } from "./tokenize.js";
import type { Chunk, Retriever, ScoredChunk } from "./types.js";

/** Share of query terms that appear in the chunk's title or heading trail. */
export function headingMatch(terms: string[], chunk: Chunk): number {
  if (terms.length === 0) return 0;
  const heading = new Set(tokenize(`${chunk.docTitle} ${chunk.section.join(" ")}`));
  return terms.filter((t) => heading.has(t)).length / terms.length;
}

/**
 * How tightly the query terms cluster in the text: the shortest window that holds every
 * matched term, scored as coverage x density. A passage that mentions "replication" in one
 * paragraph and "lag" three paragraphs later scores lower than one that says "replication lag".
 */
export function proximity(terms: string[], text: string): number {
  const wanted = new Set(terms);
  if (wanted.size === 0) return 0;
  const tokens = tokenize(text);
  const matched = new Set(tokens.filter((t) => wanted.has(t)));
  if (matched.size === 0) return 0;
  const counts = new Map<string, number>();
  let have = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let left = 0, right = 0; right < tokens.length; right++) {
    const r = tokens[right] as string;
    if (matched.has(r)) {
      counts.set(r, (counts.get(r) ?? 0) + 1);
      if (counts.get(r) === 1) have++;
    }
    while (have === matched.size) {
      best = Math.min(best, right - left + 1);
      const l = tokens[left] as string;
      if (matched.has(l)) {
        counts.set(l, (counts.get(l) ?? 0) - 1);
        if (counts.get(l) === 0) have--;
      }
      left++;
    }
  }
  return (matched.size / wanted.size) * (matched.size / best);
}

/** Share of consecutive query-term pairs that also appear side by side in the text. */
export function phraseMatch(terms: string[], text: string): number {
  if (terms.length < 2) return 0;
  const tokens = tokenize(text);
  const pairs = new Set(tokens.slice(1).map((t, i) => `${tokens[i]} ${t}`));
  let hits = 0;
  for (let i = 1; i < terms.length; i++) if (pairs.has(`${terms[i - 1]} ${terms[i]}`)) hits++;
  return hits / (terms.length - 1);
}

export interface RerankWeights {
  /** Weight on the first-stage rank, so reranking adjusts the order rather than replacing it. */
  base: number;
  heading: number;
  proximity: number;
  phrase: number;
}

export const DEFAULT_WEIGHTS: RerankWeights = {
  base: 1,
  heading: 0.3,
  proximity: 0.3,
  phrase: 0.3,
};

/**
 * Second-stage reranker over the top candidates of another retriever. It uses cheap,
 * explainable features (heading match, term proximity, phrase match) instead of a
 * cross-encoder, so it needs no model and runs in microseconds per candidate.
 */
export class Reranker implements Retriever {
  constructor(
    private readonly inner: Retriever,
    private readonly options: { candidates?: number; weights?: Partial<RerankWeights> } = {},
  ) {}

  async search(query: string, k: number): Promise<ScoredChunk[]> {
    const n = Math.max(k, this.options.candidates ?? 20);
    const w = { ...DEFAULT_WEIGHTS, ...this.options.weights };
    const terms = [...new Set(tokenize(query))];
    const candidates = await this.inner.search(query, n);
    return candidates
      .map((hit, rank) => {
        const base = 1 - rank / candidates.length;
        const score =
          w.base * base +
          w.heading * headingMatch(terms, hit.chunk) +
          w.proximity * proximity(terms, hit.chunk.text) +
          w.phrase * phraseMatch(terms, hit.chunk.text);
        return { chunk: hit.chunk, score, rank };
      })
      .sort((a, b) => b.score - a.score || a.rank - b.rank)
      .slice(0, k)
      .map(({ chunk, score }) => ({ chunk, score }));
  }
}
