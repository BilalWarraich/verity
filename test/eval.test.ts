import { describe, expect, it } from "vitest";
import { loadDataset, loadThresholds } from "../src/eval/dataset.js";
import { evidenceRecall, percentile, retrievalScores } from "../src/eval/metrics.js";
import { renderReport } from "../src/eval/report.js";
import { checkThresholds, runEval } from "../src/eval/runner.js";
import { loadCorpus } from "../src/ingest/loader.js";
import { OfflineModel } from "../src/llm/offline.js";
import { KnowledgeBase } from "../src/retrieval/knowledge-base.js";

describe("metrics", () => {
  it("computes document recall and reciprocal rank", () => {
    expect(retrievalScores(["b.md"], ["a.md#0", "a.md#1", "b.md#0"])).toEqual({
      recall: 1,
      mrr: 0.5,
    });
    expect(retrievalScores(["x.md", "b.md"], ["b.md#0"])).toEqual({ recall: 0.5, mrr: 1 });
    expect(retrievalScores(["x.md"], ["a.md#0"])).toEqual({ recall: 0, mrr: 0 });
  });

  it("computes evidence recall over passage text", () => {
    expect(evidenceRecall(["5 minutes", "SEV1"], ["ack within 5 minutes", "other"])).toBe(0.5);
  });

  it("computes nearest-rank percentiles", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
  });
});

describe("eval suite on the bundled corpus (offline model)", async () => {
  const kb = new KnowledgeBase(await loadCorpus("corpus"));
  const cases = await loadDataset("evals/dataset.jsonl");
  const thresholds = await loadThresholds("evals/thresholds.json");
  const run = await runEval({ cases, model: new OfflineModel(), kb, thresholds });

  it("meets the committed regression thresholds", () => {
    expect(run.regressions).toEqual([]);
  });

  it("refuses every unanswerable question", () => {
    expect(run.results.filter((r) => !r.answerable).every((r) => r.refused)).toBe(true);
  });

  it("never produces a fabricated citation", () => {
    expect(run.results.every((r) => !r.failures.some((f) => f.startsWith("fabricated")))).toBe(
      true,
    );
  });

  it("renders a markdown report", () => {
    expect(renderReport(run)).toMatch(/## Retrieval ablation/);
  });

  it("detects regressions against thresholds", () => {
    expect(checkThresholds({ ...run.summary, passRate: 0.1 }, thresholds)).toEqual([
      `passRate 0.100 < ${thresholds.passRate}`,
    ]);
  });
});
