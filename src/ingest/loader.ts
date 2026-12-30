import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Chunk } from "../retrieval/types.js";
import { type ChunkOptions, chunkMarkdown } from "./chunker.js";

export interface CorpusFile {
  /** Path relative to the corpus root, POSIX-style. */
  path: string;
  content: string;
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((e) => {
      const p = join(dir, e.name);
      return e.isDirectory()
        ? walk(p)
        : Promise.resolve(/\.(md|markdown)$/i.test(e.name) ? [p] : []);
    }),
  );
  return files.flat().sort();
}

/** Every Markdown file under `dir`, sorted by path. */
export async function readCorpusFiles(dir: string): Promise<CorpusFile[]> {
  const files = await walk(dir);
  return Promise.all(
    files.map(async (file) => ({
      path: relative(dir, file).split(sep).join("/"),
      content: await readFile(file, "utf8"),
    })),
  );
}

/** Load every Markdown file under `dir` into chunks. */
export async function loadCorpus(dir: string, options?: ChunkOptions): Promise<Chunk[]> {
  return (await readCorpusFiles(dir)).flatMap((f) => chunkMarkdown(f.path, f.content, options));
}
