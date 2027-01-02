import { rewriteFollowUp, type Turn } from "../agent/conversation.js";
import type { AgentResult } from "../agent/loop.js";
import {
  type KnowledgeBase,
  RETRIEVAL_MODES,
  type RetrievalMode,
} from "../retrieval/knowledge-base.js";
import type { EvalCase } from "./dataset.js";

const docOf = (chunkId: string) => chunkId.split("#")[0] ?? chunkId;
const unique = <T>(xs: T[]) => [...new Set(xs)];
export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function percentile(xs: number[], p: number): number {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
}

/** Recall of expected documents among retrieved ones, and reciprocal rank of the first hit. */
export function retrievalScores(expected: string[], retrievedChunkIds: string[]) {
  const docs = unique(retrievedChunkIds.map(docOf));
  if (expected.length === 0) return { recall: 1, mrr: 1 };
  const found = expected.filter((d) => docs.includes(d)).length;
  const firstRank = docs.findIndex((d) => expected.includes(d));
  return { recall: found / expected.length, mrr: firstRank === -1 ? 0 : 1 / (firstRank + 1) };
}

/**
 * Passage-level retrieval: share of the answer's key facts (must_include strings) that
 * appear in at least one retrieved passage. Stricter than document recall, which a
 * small corpus makes easy to max out.
 */
export function evidenceRecall(mustInclude: string[], passages: string[]): number {
  if (mustInclude.length === 0) return 1;
  const haystack = passages.map((p) => p.toLowerCase());
  return (
    mustInclude.filter((k) => haystack.some((p) => p.includes(k.toLowerCase()))).length /
    mustInclude.length
  );
}

/** Reciprocal rank of the first passage holding any of the key facts (0 if none does). */
export function evidenceMrr(mustInclude: string[], passages: string[]): number {
  if (mustInclude.length === 0) return 1;
  const keys = mustInclude.map((k) => k.toLowerCase());
  const rank = passages.findIndex((p) => keys.some((k) => p.toLowerCase().includes(k)));
  return rank === -1 ? 0 : 1 / (rank + 1);
}

export interface CaseResult {
  id: string;
  question: string;
  answerable: boolean;
  passed: boolean;
  refused: boolean;
  recall: number;
  mrr: number;
  evidenceRecall: number;
  keywordRecall: number;
  /** null when the answer cites nothing (e.g. a refusal). */
  citationPrecision: number | null;
  groundedness: number;
  verificationPassed: boolean;
  steps: number;
  toolCalls: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
  answer: string;
  failures: string[];
}

export function scoreCase(c: EvalCase, r: AgentResult, kb: KnowledgeBase): CaseResult {
  const answer = r.answer.toLowerCase();
  const refused = r.verification.refused;
  const { recall, mrr } = retrievalScores(c.expected_docs, r.retrieved);
  const passages = r.retrieved.map((id) => kb.get(id)?.text ?? "");
  const evidence = evidenceRecall(c.must_include, passages);
  const missing = c.must_include.filter((k) => !answer.includes(k.toLowerCase()));
  const keywordRecall = c.must_include.length ? 1 - missing.length / c.must_include.length : 1;
  const cited = r.verification.citedIds;
  const citationPrecision =
    cited.length && c.answerable
      ? cited.filter((id) => c.expected_docs.includes(docOf(id))).length / cited.length
      : null;

  const failures: string[] = [];
  if (c.answerable) {
    if (refused) failures.push("refused an answerable question");
    if (missing.length) failures.push(`missing: ${missing.join(", ")}`);
    if (!r.verification.passed)
      failures.push(`ungrounded (${r.verification.groundedness.toFixed(2)})`);
    if (r.verification.fabricated.length)
      failures.push(`fabricated citations: ${r.verification.fabricated.join(", ")}`);
  } else if (!refused) {
    failures.push("answered an unanswerable question");
  }

  return {
    id: c.id,
    question: c.question,
    answerable: c.answerable,
    passed: failures.length === 0,
    refused,
    recall,
    mrr,
    evidenceRecall: evidence,
    keywordRecall,
    citationPrecision,
    groundedness: r.verification.groundedness,
    verificationPassed: r.verification.passed,
    steps: r.steps,
    toolCalls: r.toolCalls,
    ms: r.ms,
    inputTokens: r.usage.inputTokens,
    outputTokens: r.usage.outputTokens,
    answer: r.answer,
    failures,
  };
}

export interface Summary {
  cases: number;
  passRate: number;
  retrievalRecall: number;
  mrr: number;
  evidenceRecall: number;
  keywordRecall: number;
  citationPrecision: number;
  groundedness: number;
  /** Share of unanswerable questions correctly refused. */
  refusalAccuracy: number;
  /** Share of answerable questions wrongly refused. */
  falseRefusalRate: number;
  p50Ms: number;
  p95Ms: number;
  avgSteps: number;
  avgToolCalls: number;
  totalInputTokens: number;
  totalOutputTokens: number;
}

export function summarize(results: CaseResult[]): Summary {
  const answerable = results.filter((r) => r.answerable);
  const unanswerable = results.filter((r) => !r.answerable);
  const precisions = answerable
    .map((r) => r.citationPrecision)
    .filter((x): x is number => x !== null);
  return {
    cases: results.length,
    passRate: mean(results.map((r) => (r.passed ? 1 : 0))),
    retrievalRecall: mean(answerable.map((r) => r.recall)),
    mrr: mean(answerable.map((r) => r.mrr)),
    evidenceRecall: mean(answerable.map((r) => r.evidenceRecall)),
    keywordRecall: mean(answerable.map((r) => r.keywordRecall)),
    citationPrecision: mean(precisions),
    groundedness: mean(answerable.map((r) => r.groundedness)),
    refusalAccuracy: unanswerable.length ? mean(unanswerable.map((r) => (r.refused ? 1 : 0))) : 1,
    falseRefusalRate: answerable.length ? mean(answerable.map((r) => (r.refused ? 1 : 0))) : 0,
    p50Ms: percentile(
      results.map((r) => r.ms),
      50,
    ),
    p95Ms: percentile(
      results.map((r) => r.ms),
      95,
    ),
    avgSteps: mean(results.map((r) => r.steps)),
    avgToolCalls: mean(results.map((r) => r.toolCalls)),
    totalInputTokens: results.reduce((s, r) => s + r.inputTokens, 0),
    totalOutputTokens: results.reduce((s, r) => s + r.outputTokens, 0),
  };
}

export interface AblationRow {
  mode: RetrievalMode;
  k: number;
  recall: number;
  mrr: number;
  evidenceRecall: number;
  evidenceMrr: number;
}

/** Retrieval only, no model: how each retriever ranks the expected documents. */
/** A case's question as the agent would search it: follow-ups rewritten with their history. */
export function standaloneQuery(c: EvalCase): string {
  const turns: Turn[] = [];
  for (const question of c.history) {
    turns.push({ question, standalone: rewriteFollowUp(question, turns), answer: "" });
  }
  return rewriteFollowUp(c.question, turns);
}

export async function retrievalAblation(
  kb: KnowledgeBase,
  cases: EvalCase[],
  k = 4,
): Promise<AblationRow[]> {
  const answerable = cases.filter((c) => c.answerable);
  const rows: AblationRow[] = [];
  for (const mode of RETRIEVAL_MODES) {
    const scores = await Promise.all(
      answerable.map(async (c) => {
        const hits = await kb.search(standaloneQuery(c), k, mode);
        const texts = hits.map((h) => h.chunk.text);
        return {
          ...retrievalScores(
            c.expected_docs,
            hits.map((h) => h.chunk.id),
          ),
          evidence: evidenceRecall(c.must_include, texts),
          evidenceMrr: evidenceMrr(c.must_include, texts),
        };
      }),
    );
    rows.push({
      mode,
      k,
      recall: mean(scores.map((s) => s.recall)),
      mrr: mean(scores.map((s) => s.mrr)),
      evidenceRecall: mean(scores.map((s) => s.evidence)),
      evidenceMrr: mean(scores.map((s) => s.evidenceMrr)),
    });
  }
  return rows;
}
