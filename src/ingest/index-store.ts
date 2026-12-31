import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type Embedder, HashingEmbedder } from "../retrieval/embeddings.js";
import { KnowledgeBase } from "../retrieval/knowledge-base.js";
import type { Chunk } from "../retrieval/types.js";
import { embeddingText } from "../retrieval/vector.js";
import type { VectorStore } from "../retrieval/vector-store.js";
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

function buildDoc(file: CorpusFile, embedder: Embedder): DocEntry {
  const chunks = chunkMarkdown(file.path, file.content);
  return {
    path: file.path,
    hash: hashText(file.content),
    chunks,
    vectors: embedder.embed(chunks.map(embeddingText)),
  };
}

export interface IngestStats {
  /** Documents whose chunks and embeddings were reused from the snapshot. */
  reused: number;
  changed: number;
  added: number;
  removed: number;
}

/**
 * Build a snapshot for `files`, reusing the entries of `previous` whose content hash is
 * unchanged. Only new and edited documents are chunked and embedded again; deleted ones
 * drop out. Chunk ids are scoped to their document, so ids of unchanged documents (and
 * any citations to them) stay the same.
 */
export function buildSnapshot(
  files: CorpusFile[],
  embedder: Embedder,
  previous?: IndexSnapshot | null,
): { snapshot: IndexSnapshot; stats: IngestStats } {
  const old = new Map((previous?.docs ?? []).map((d) => [d.path, d]));
  const stats: IngestStats = { reused: 0, changed: 0, added: 0, removed: 0 };
  const docs = files.map((f) => {
    const prev = old.get(f.path);
    if (prev && prev.hash === hashText(f.content)) {
      stats.reused++;
      return prev;
    }
    if (prev) stats.changed++;
    else stats.added++;
    return buildDoc(f, embedder);
  });
  const current = new Set(files.map((f) => f.path));
  stats.removed = [...old.keys()].filter((p) => !current.has(p)).length;
  return {
    snapshot: {
      version: INDEX_VERSION,
      embedder: { name: embedder.name, dimensions: embedder.dimensions },
      corpusHash: corpusHash(files),
      createdAt: new Date().toISOString(),
      docs,
    },
    stats,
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

export async function knowledgeBaseFrom(
  snap: IndexSnapshot,
  embedder: Embedder,
  vectorStore?: VectorStore,
): Promise<KnowledgeBase> {
  const kb = new KnowledgeBase(
    snap.docs.flatMap((d) => d.chunks),
    embedder,
    snap.docs.flatMap((d) => d.vectors),
    vectorStore,
  );
  await kb.ready();
  return kb;
}

export interface OpenResult {
  kb: KnowledgeBase;
  /**
   * "loaded":  the snapshot was current and used as is.
   * "updated": some documents changed; only those were re-indexed.
   * "built":   no usable snapshot (missing, older format, other embedder); built from scratch.
   */
  status: "loaded" | "updated" | "built";
  stats: IngestStats;
  snapshot: IndexSnapshot;
  /** Set when a new index couldn't be written (e.g. a read-only filesystem). */
  saveError?: string;
}

/**
 * Open the knowledge base for a corpus. Reuses the snapshot at `indexPath` when it matches,
 * re-indexes only the documents that changed when it doesn't, and saves the result.
 */
export async function openKnowledgeBase(params: {
  corpusDir: string;
  indexPath?: string;
  embedder?: Embedder;
  /** Where embeddings are stored and searched. Defaults to in memory. */
  vectorStore?: VectorStore;
  save?: boolean;
}): Promise<OpenResult> {
  const embedder = params.embedder ?? new HashingEmbedder();
  const files = await readCorpusFiles(params.corpusDir);
  const loaded = params.indexPath ? await loadSnapshot(params.indexPath) : null;
  // Vectors from a different embedder are useless, so treat that snapshot as missing.
  const previous =
    loaded &&
    loaded.embedder.name === embedder.name &&
    loaded.embedder.dimensions === embedder.dimensions
      ? loaded
      : null;

  if (previous && previous.corpusHash === corpusHash(files)) {
    return {
      kb: await knowledgeBaseFrom(previous, embedder, params.vectorStore),
      status: "loaded",
      stats: { reused: previous.docs.length, changed: 0, added: 0, removed: 0 },
      snapshot: previous,
    };
  }

  const { snapshot, stats } = buildSnapshot(files, embedder, previous);
  let saveError: string | undefined;
  if (params.indexPath && params.save !== false) {
    // A cache we can't write is not fatal: serve from memory and say why.
    await saveSnapshot(params.indexPath, snapshot).catch((err: unknown) => {
      saveError = err instanceof Error ? err.message : String(err);
    });
  }
  return {
    kb: await knowledgeBaseFrom(snapshot, embedder, params.vectorStore),
    status: previous ? "updated" : "built",
    stats,
    snapshot,
    saveError,
  };
}
