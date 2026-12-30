import type { EvalRun } from "./runner.js";

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function renderReport(run: EvalRun): string {
  const s = run.summary;
  const failed = run.results.filter((r) => !r.passed);
  const lines = [
    `# Verity eval report`,
    "",
    `Model: \`${run.model}\` · Cases: ${s.cases} · Started: ${run.startedAt}`,
    "",
    run.regressions.length
      ? `**Regression gate: FAILED**\n\n${run.regressions.map((r) => `- ${r}`).join("\n")}`
      : "**Regression gate: passed**",
    "",
    "## Summary",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Pass rate | ${pct(s.passRate)} |`,
    `| Retrieval recall (answerable) | ${pct(s.retrievalRecall)} |`,
    `| MRR | ${s.mrr.toFixed(3)} |`,
    `| Evidence recall (key facts in retrieved passages) | ${pct(s.evidenceRecall)} |`,
    `| Keyword recall | ${pct(s.keywordRecall)} |`,
    `| Citation precision | ${pct(s.citationPrecision)} |`,
    `| Groundedness | ${pct(s.groundedness)} |`,
    `| Correct refusals (unanswerable) | ${pct(s.refusalAccuracy)} |`,
    `| False refusals (answerable) | ${pct(s.falseRefusalRate)} |`,
    `| Latency p50 / p95 | ${s.p50Ms} ms / ${s.p95Ms} ms |`,
    `| Avg model calls / tool calls | ${s.avgSteps.toFixed(2)} / ${s.avgToolCalls.toFixed(2)} |`,
    `| Tokens in / out | ${s.totalInputTokens} / ${s.totalOutputTokens} |`,
    "",
    "## Retrieval ablation (question as query, no model)",
    "",
    "| Retriever | Doc recall@4 | Doc MRR | Evidence recall@4 | Evidence MRR |",
    "|---|---|---|---|---|",
    ...run.ablation.map(
      (a) =>
        `| ${a.mode} | ${pct(a.recall)} | ${a.mrr.toFixed(3)} | ${pct(a.evidenceRecall)} | ${a.evidenceMrr.toFixed(3)} |`,
    ),
    "",
    `## Failures (${failed.length})`,
    "",
    ...(failed.length
      ? failed.flatMap((r) => [
          `### ${r.id}`,
          "",
          `> ${r.question}`,
          "",
          ...r.failures.map((f) => `- ${f}`),
          "",
          "```text",
          r.answer,
          "```",
          "",
        ])
      : ["None."]),
  ];
  return `${lines.join("\n")}\n`;
}
