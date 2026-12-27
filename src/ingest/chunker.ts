import type { Chunk } from "../retrieval/types.js";

export interface ChunkOptions {
  /** Soft cap on chunk size in characters. Paragraphs are never split mid-sentence. */
  maxChars?: number;
}

/**
 * Heading-aware Markdown chunker.
 *
 * Each chunk stays inside one section, so its heading trail ("Redis > Failover") is
 * accurate metadata for retrieval and for the citation shown to the user. Long sections
 * are packed paragraph by paragraph up to `maxChars`; the heading trail is repeated on
 * every piece so no chunk loses its context.
 */
export function chunkMarkdown(docPath: string, markdown: string, options: ChunkOptions = {}) {
  const maxChars = options.maxChars ?? 700;
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  let title = docPath;
  const trail: string[] = [];
  const sections: { section: string[]; paragraphs: string[] }[] = [];
  let current = { section: [] as string[], paragraphs: [] as string[] };
  let para: string[] = [];
  let inFence = false;

  const flushPara = () => {
    const text = para.join("\n").trim();
    if (text) current.paragraphs.push(text);
    para = [];
  };
  const startSection = () => {
    flushPara();
    if (current.paragraphs.length) sections.push(current);
    current = { section: [...trail], paragraphs: [] };
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) inFence = !inFence;
    const heading = !inFence ? /^(#{1,6})\s+(.*)$/.exec(line) : null;
    if (heading) {
      const level = (heading[1] ?? "#").length;
      const text = (heading[2] ?? "").trim();
      if (level === 1) {
        title = text;
        trail.length = 0;
      } else {
        trail.length = Math.max(0, level - 2);
        trail.push(text);
      }
      startSection();
      continue;
    }
    if (!inFence && line.trim() === "") flushPara();
    else para.push(line);
  }
  startSection();

  const chunks: Chunk[] = [];
  for (const { section, paragraphs } of sections) {
    let buf = "";
    const emit = () => {
      if (!buf.trim()) return;
      chunks.push({
        id: `${docPath}#${chunks.length}`,
        docPath,
        docTitle: title,
        section,
        text: buf.trim(),
      });
      buf = "";
    };
    for (const p of paragraphs) {
      if (buf && buf.length + p.length + 2 > maxChars) emit();
      buf = buf ? `${buf}\n\n${p}` : p;
    }
    emit();
  }
  return chunks;
}
