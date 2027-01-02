import { readFile } from "node:fs/promises";
import { z } from "zod";

export const EvalCase = z.object({
  id: z.string(),
  question: z.string(),
  /** Documents that contain the answer. Empty for unanswerable questions. */
  expected_docs: z.array(z.string()),
  /** Strings the answer must contain (case-insensitive). */
  must_include: z.array(z.string()),
  answerable: z.boolean(),
  /** Earlier questions in the same conversation; the case question is a follow-up to the last. */
  history: z.array(z.string()).default([]),
});
export type EvalCase = z.infer<typeof EvalCase>;

export async function loadDataset(path: string): Promise<EvalCase[]> {
  const lines = (await readFile(path, "utf8")).split("\n").filter((l) => l.trim());
  return lines.map((line, i) => {
    const parsed = EvalCase.safeParse(JSON.parse(line));
    if (!parsed.success) throw new Error(`${path}:${i + 1}: ${parsed.error.message}`);
    return parsed.data;
  });
}

export const Thresholds = z.object({
  passRate: z.number(),
  retrievalRecall: z.number(),
  mrr: z.number(),
  evidenceRecall: z.number(),
  citationPrecision: z.number(),
  groundedness: z.number(),
  refusalAccuracy: z.number(),
  maxFalseRefusalRate: z.number(),
});
export type Thresholds = z.infer<typeof Thresholds>;

export async function loadThresholds(path: string): Promise<Thresholds> {
  return Thresholds.parse(JSON.parse(await readFile(path, "utf8")));
}
