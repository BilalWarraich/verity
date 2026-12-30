import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type Embedder, HashingEmbedder } from "../retrieval/embeddings.js";
import { KnowledgeBase } from "../retrieval/knowledge-base.js";
import type { Chunk } from "../retrieval/types.js";
import { embeddingText } from "../retrieval/vector.js";
import { chunkMarkdown } from "./chunker.js";
import { type CorpusFile, readCorpusFiles } from "./loader.js";

/** Bump when the snapshot layout or the chunker's output changes. */
export const INDEX_VERSION = 1;

export interface DocEntry {
  path: string;
  hash: string;
  chunks: Chunk[];
  vectors: number[][];
}

export interface IndexSnapshot {
  version: number;
  embedder: { name: string; dimensions: number };
  corpusHash: string;
  createdAt: string;
  docs: DocEntry[];
}

export const hashText = (text: string) => createHash("sha256").update(text).digest("hex");

/** One hash for the whole corpus: changes if any file is added, removed or edited. */
export function corpusHash(files: CorpusFile[]): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    h.update(f.path).update("\0").update(hashText(f.content)).update("\n");
  }
  return h.digest("hex");
}

export function buildSnapshot(files: CorpusFile[], embedder: Embedder): IndexSnapshot {
  return {
    version: INDEX_VERSION,
    embedder: { name: embedder.name, dimensions: embedder.dimensions },
    corpusHash: corpusHash(files),
    createdAt: new Date().toISOString(),
    docs: files.map((f) => {
      const chunks = chunkMarkdown(f.path, f.content);
      return {
        path: f.path,
        hash: hashText(f.content),
        chunks,
        vectors: embedder.embed(chunks.map(embeddingText)),
      };
    }),
  };
}

/** Returns null for a missing, unreadable or older-format snapshot, so callers rebuild. */
export async function loadSnapshot(path: string): Promise<IndexSnapshot | null> {
  try {
    const snap = JSON.parse(await readFile(path, "utf8")) as IndexSnapshot;
    return snap.version === INDEX_VERSION && Array.isArray(snap.docs) ? snap : null;
  } catch {
    return null;
  }
}

/** Write to a temp file and rename, so a crash mid-write never leaves a torn index. */
export async function saveSnapshot(path: string, snap: IndexSnapshot): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(snap));
  await rename(tmp, path);
}

export const knowledgeBaseFrom = (snap: IndexSnapshot, embedder: Embedder) =>
  new KnowledgeBase(
    snap.docs.flatMap((d) => d.chunks),
    embedder,
    snap.docs.flatMap((d) => d.vectors),
  );

export interface OpenResult {
  kb: KnowledgeBase;
  /** "loaded": snapshot was current. "built": corpus or embedder changed, index rebuilt. */
  status: "loaded" | "built";
  snapshot: IndexSnapshot;
  /** Set when a rebuilt index couldn't be written (e.g. a read-only filesystem). */
  saveError?: string;
}

/**
 * Open the knowledge base for a corpus, reusing the snapshot at `indexPath` when it was
 * built from the same files with the same embedder, and rebuilding (and saving) it otherwise.
 */
export async function openKnowledgeBase(params: {
  corpusDir: string;
  indexPath?: string;
  embedder?: Embedder;
  save?: boolean;
}): Promise<OpenResult> {
  const embedder = params.embedder ?? new HashingEmbedder();
  const files = await readCorpusFiles(params.corpusDir);
  const existing = params.indexPath ? await loadSnapshot(params.indexPath) : null;
  const current =
    existing &&
    existing.corpusHash === corpusHash(files) &&
    existing.embedder.name === embedder.name &&
    existing.embedder.dimensions === embedder.dimensions;
  if (existing && current) {
    return { kb: knowledgeBaseFrom(existing, embedder), status: "loaded", snapshot: existing };
  }
  const snapshot = buildSnapshot(files, embedder);
  let saveError: string | undefined;
  if (params.indexPath && params.save !== false) {
    // A cache we can't write is not fatal: serve from memory and say why.
    await saveSnapshot(params.indexPath, snapshot).catch((err: unknown) => {
      saveError = err instanceof Error ? err.message : String(err);
    });
  }
  return { kb: knowledgeBaseFrom(snapshot, embedder), status: "built", snapshot, saveError };
}
