import type { Turn } from "../agent/conversation.js";
import { type AgentOptions, runAgent } from "../agent/loop.js";
import type { ChatModel } from "../core/types.js";
import type { KnowledgeBase } from "../retrieval/knowledge-base.js";
import type { EvalCase, Thresholds } from "./dataset.js";
import {
  type AblationRow,
  type CaseResult,
  retrievalAblation,
  type Summary,
  scoreCase,
  summarize,
} from "./metrics.js";

export interface EvalRun {
  model: string;
  startedAt: string;
  summary: Summary;
  ablation: AblationRow[];
  results: CaseResult[];
  regressions: string[];
}

export interface RunEvalParams {
  cases: EvalCase[];
  model: ChatModel;
  kb: KnowledgeBase;
  thresholds?: Thresholds;
  agentOptions?: Partial<AgentOptions>;
  /** Cases run at once. Keep at 1 for offline/replay determinism; raise for real APIs. */
  concurrency?: number;
}

export async function runEval(params: RunEvalParams): Promise<EvalRun> {
  const startedAt = new Date().toISOString();
  const results: CaseResult[] = new Array(params.cases.length);
  const queue = params.cases.map((c, i) => ({ c, i }));
  const workers = Array.from({ length: Math.max(1, params.concurrency ?? 1) }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      // Play the earlier questions for real, so the follow-up sees genuine answers.
      const history: Turn[] = [];
      for (const question of item.c.history) {
        const prev = await runAgent({
          question,
          history,
          model: params.model,
          kb: params.kb,
          options: params.agentOptions,
        });
        history.push({ question, standalone: prev.standaloneQuestion, answer: prev.answer });
      }
      const r = await runAgent({
        question: item.c.question,
        history,
        model: params.model,
        kb: params.kb,
        options: params.agentOptions,
      });
      results[item.i] = scoreCase(item.c, r, params.kb);
    }
  });
  await Promise.all(workers);
  const summary = summarize(results);
  return {
    model: params.model.name,
    startedAt,
    summary,
    ablation: await retrievalAblation(params.kb, params.cases),
    results,
    regressions: params.thresholds ? checkThresholds(summary, params.thresholds) : [],
  };
}

export function checkThresholds(s: Summary, t: Thresholds): string[] {
  const out: string[] = [];
  const min = (name: string, value: number, floor: number) => {
    if (value + 1e-9 < floor) out.push(`${name} ${value.toFixed(3)} < ${floor}`);
  };
  min("passRate", s.passRate, t.passRate);
  min("retrievalRecall", s.retrievalRecall, t.retrievalRecall);
  min("mrr", s.mrr, t.mrr);
  min("evidenceRecall", s.evidenceRecall, t.evidenceRecall);
  min("citationPrecision", s.citationPrecision, t.citationPrecision);
  min("groundedness", s.groundedness, t.groundedness);
  min("refusalAccuracy", s.refusalAccuracy, t.refusalAccuracy);
  if (s.falseRefusalRate > t.maxFalseRefusalRate + 1e-9) {
    out.push(`falseRefusalRate ${s.falseRefusalRate.toFixed(3)} > ${t.maxFalseRefusalRate}`);
  }
  return out;
}
