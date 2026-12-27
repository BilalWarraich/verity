import { createHash } from "node:crypto";
import { tokenize } from "./tokenize.js";

export interface Embedder {
  readonly name: string;
  readonly dimensions: number;
  embed(texts: string[]): number[][];
}

/**
 * Feature-hashing embedder: word unigrams, bigrams and character trigrams hashed into a
 * fixed-size, L2-normalised vector. It needs no model, no network and no key, and it is
 * fully deterministic, which is why the test suite and CI evals can use it.
 *
 * It captures lexical and sub-word similarity ("failover" ~ "fail over"), not meaning.
 * Swap in a real embedding model through the `Embedder` interface for semantic recall.
 */
export class HashingEmbedder implements Embedder {
  readonly name = "hashing";
  constructor(readonly dimensions = 512) {}

  embed(texts: string[]): number[][] {
    return texts.map((t) => this.embedOne(t));
  }

  private embedOne(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    const words = tokenize(text);
    const add = (feature: string, weight: number) => {
      const h = createHash("md5").update(feature).digest();
      const idx = h.readUInt32LE(0) % this.dimensions;
      const sign = (h[4] ?? 0) & 1 ? 1 : -1;
      v[idx] = (v[idx] ?? 0) + sign * weight;
    };
    words.forEach((w, i) => {
      add(`w:${w}`, 1);
      const next = words[i + 1];
      if (next) add(`b:${w}_${next}`, 0.5);
      const padded = `#${w}#`;
      for (let j = 0; j + 3 <= padded.length; j++) add(`c:${padded.slice(j, j + 3)}`, 0.25);
    });
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  }
}

export const cosine = (a: number[], b: number[]): number => {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return dot; // inputs are normalised
};
