import { z } from "zod";
import type { ToolSpec } from "../core/types.js";
import type { KnowledgeBase, RetrievalMode } from "../retrieval/knowledge-base.js";
import type { Chunk } from "../retrieval/types.js";

/** Everything the tools have shown the model in this run. Citations are checked against it. */
export class EvidenceLog {
  private readonly seen = new Map<string, Chunk>();
  /** Chunk ids in the order the model first saw them, used for retrieval metrics. */
  readonly order: string[] = [];

  record(chunk: Chunk) {
    if (!this.seen.has(chunk.id)) {
      this.seen.set(chunk.id, chunk);
      this.order.push(chunk.id);
    }
  }

  has(id: string) {
    return this.seen.has(id);
  }

  get(id: string) {
    return this.seen.get(id);
  }

  all(): Chunk[] {
    return [...this.seen.values()];
  }
}

export interface ToolContext {
  kb: KnowledgeBase;
  evidence: EvidenceLog;
  defaultK: number;
  retrieval?: RetrievalMode;
}

export interface Tool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run(input: z.infer<S>, ctx: ToolContext): string | Promise<string>;
}

const define = <S extends z.ZodType>(tool: Tool<S>): Tool => tool as unknown as Tool;

export const formatChunk = (c: Chunk, score?: number) =>
  [
    `[c:${c.id}] ${[c.docTitle, ...c.section].join(" > ")}${score === undefined ? "" : ` (score ${score.toFixed(3)})`}`,
    c.text,
  ].join("\n");

export const searchDocs = define({
  name: "search_docs",
  description:
    "Search the runbook corpus. Returns the most relevant passages, each prefixed with a citation id like [c:path#n]. " +
    "Call it once per distinct sub-question; rephrase and search again if the results look off-topic.",
  schema: z.object({
    query: z.string().min(2).describe("Search terms or a natural-language question"),
    k: z
      .number()
      .int()
      .min(1)
      .max(8)
      .optional()
      .describe("How many passages to return (default 4)"),
  }),
  async run({ query, k }, ctx) {
    const hits = await ctx.kb.search(query, k ?? ctx.defaultK, ctx.retrieval);
    if (hits.length === 0) return "No passages matched. Try different terms.";
    for (const h of hits) ctx.evidence.record(h.chunk);
    return hits.map((h) => formatChunk(h.chunk, h.score)).join("\n\n---\n\n");
  },
});

export const readChunk = define({
  name: "read_chunk",
  description:
    "Read one passage by its citation id, for example to see the text around a search hit.",
  schema: z.object({ id: z.string().describe("Citation id without brackets, e.g. redis.md#3") }),
  run({ id }, ctx) {
    const chunk = ctx.kb.get(id.replace(/^\[?c:/, "").replace(/\]$/, ""));
    if (!chunk) throw new Error(`No passage with id "${id}". Use an id returned by search_docs.`);
    ctx.evidence.record(chunk);
    return formatChunk(chunk);
  },
});

export const listDocuments = define({
  name: "list_documents",
  description: "List the documents in the corpus with their titles.",
  schema: z.object({}),
  run(_input, ctx) {
    const docs = new Map<string, string>();
    for (const c of ctx.kb.chunks) docs.set(c.docPath, c.docTitle);
    return [...docs].map(([path, title]) => `- ${path}: ${title}`).join("\n");
  },
});

export const defaultTools: Tool[] = [searchDocs, readChunk, listDocuments];

export function toToolSpec(tool: Tool): ToolSpec {
  const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(tool.schema) as Record<
    string,
    unknown
  >;
  return { name: tool.name, description: tool.description, inputSchema };
}
