import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Chunk } from "../retrieval/types.js";
import { type ChunkOptions, chunkMarkdown } from "./chunker.js";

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

/** Load every Markdown file under `dir` into chunks. Paths are stored relative and POSIX-style. */
export async function loadCorpus(dir: string, options?: ChunkOptions): Promise<Chunk[]> {
  const files = await walk(dir);
  const chunks: Chunk[] = [];
  for (const file of files) {
    const docPath = relative(dir, file).split(sep).join("/");
    chunks.push(...chunkMarkdown(docPath, await readFile(file, "utf8"), options));
  }
  return chunks;
}
