#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { runAgent } from "./agent/loop.js";
import { loadConfig } from "./config.js";
import { loadDataset, loadThresholds } from "./eval/dataset.js";
import { judgeFaithfulness } from "./eval/judge.js";
import { renderReport } from "./eval/report.js";
import { runEval } from "./eval/runner.js";
import { openKnowledgeBase } from "./ingest/index-store.js";
import { createModel } from "./llm/index.js";
import { HashingEmbedder } from "./retrieval/embeddings.js";
import type { RetrievalMode } from "./retrieval/knowledge-base.js";
import { PgVectorStore } from "./retrieval/pgvector-store.js";
import { buildApp } from "./server/app.js";

const USAGE = `verity <command> [options]

Commands:
  ingest                              Build the index snapshot for $VERITY_CORPUS
  ask "<question>" [--trace]          Answer one question from the corpus
  search "<query>" [--mode rerank]    Show raw retrieval results (bm25 | vector | hybrid | rerank)
  eval [--dataset f] [--thresholds f] [--out f] [--json f] [--concurrency n] [--judge]
                                      Run the eval suite; exits 1 on regression
  serve                               Start the HTTP API on $PORT

Environment: VERITY_PROVIDER (offline | anthropic), VERITY_MODEL, VERITY_EFFORT,
VERITY_CORPUS, VERITY_INDEX, VERITY_RETRIEVAL, VERITY_REPLAY (off | record | replay | auto), VERITY_CASSETTES.`;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      trace: { type: "boolean", default: false },
      mode: { type: "string", default: "rerank" },
      dataset: { type: "string", default: "evals/dataset.jsonl" },
      thresholds: { type: "string", default: "evals/thresholds.json" },
      out: { type: "string", default: "eval-report.md" },
      json: { type: "string" },
      concurrency: { type: "string", default: "1" },
      judge: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [command, ...rest] = positionals;
  if (!command || values.help) {
    console.log(USAGE);
    return;
  }

  const config = loadConfig();
  const embedder = new HashingEmbedder();
  const vectorStore =
    config.VERITY_VECTOR_STORE === "pgvector"
      ? new PgVectorStore({
          connectionString: config.DATABASE_URL as string,
          dimensions: embedder.dimensions,
        })
      : undefined;
  const opened = await openKnowledgeBase({
    corpusDir: config.VERITY_CORPUS,
    indexPath: config.VERITY_INDEX === "off" ? undefined : config.VERITY_INDEX,
    embedder,
    vectorStore,
  });
  const { kb } = opened;
  if (opened.saveError) console.error(`warning: could not save index: ${opened.saveError}`);
  const agentOptions = {
    onUngrounded: config.VERITY_ON_UNGROUNDED,
    retrieval: config.VERITY_RETRIEVAL,
  };

  try {
    switch (command) {
      case "ingest": {
        const { status, stats } = opened;
        const verb = { loaded: "Index is current", updated: "Updated index", built: "Built index" }[
          status
        ];
        console.log(
          `${verb}: ${opened.snapshot.docs.length} documents, ${kb.chunks.length} chunks -> ${config.VERITY_INDEX}`,
        );
        console.log(`  vectors: ${kb.vectorStore.name} (${await kb.vectorStore.count()} rows)`);
        if (status === "updated") {
          console.log(
            `  re-indexed ${stats.changed} changed and ${stats.added} new, removed ${stats.removed}, reused ${stats.reused}`,
          );
        }
        return;
      }
      case "search": {
        for (const hit of await kb.search(rest.join(" "), 5, values.mode as RetrievalMode)) {
          console.log(
            `${hit.score.toFixed(4)}  [c:${hit.chunk.id}]  ${hit.chunk.section.join(" > ")}`,
          );
        }
        return;
      }
      case "ask": {
        const model = createModel(config);
        const result = await runAgent({
          question: rest.join(" "),
          model,
          kb,
          options: agentOptions,
          onEvent: values.trace ? (e) => console.error(JSON.stringify(e)) : undefined,
        });
        console.log(result.answer);
        console.log(
          `\n— ${result.stoppedBecause} · grounded ${(result.verification.groundedness * 100).toFixed(0)}% · ` +
            `${result.steps} model calls · ${result.toolCalls} tool calls · ${result.ms} ms`,
        );
        for (const c of result.citations)
          console.log(`  [c:${c.id}] ${[c.title, ...c.section].join(" > ")}`);
        return;
      }
      case "eval": {
        const model = createModel(config);
        const cases = await loadDataset(values.dataset);
        const thresholds = await loadThresholds(values.thresholds).catch(() => undefined);
        const run = await runEval({
          cases,
          model,
          kb,
          thresholds,
          agentOptions,
          concurrency: Number(values.concurrency),
        });
        if (values.judge) {
          for (const r of run.results.filter((x) => x.answerable && !x.refused)) {
            const agent = await runAgent({
              question: r.question,
              model,
              kb,
              options: agentOptions,
            });
            const v = await judgeFaithfulness(model, kb, r.question, agent.answer, agent.citations);
            if (!v.faithful) r.failures.push(`judge: unfaithful (${v.reason})`);
            r.passed = r.failures.length === 0;
          }
        }
        const report = renderReport(run);
        await mkdir(dirname(values.out), { recursive: true });
        await writeFile(values.out, report);
        if (values.json) await writeFile(values.json, `${JSON.stringify(run, null, 2)}\n`);
        console.log(report);
        if (run.regressions.length) process.exitCode = 1;
        return;
      }
      case "serve": {
        const app = buildApp({ kb, model: createModel(config), agentOptions, logger: true });
        await app.listen({ port: config.PORT, host: config.HOST });
        const stop = async () => {
          await app.close();
          process.exit(0);
        };
        process.on("SIGTERM", stop);
        process.on("SIGINT", stop);
        return;
      }
      default:
        console.error(`Unknown command "${command}".\n\n${USAGE}`);
        process.exitCode = 2;
    }
  } finally {
    // The server keeps its connections; one-shot commands must release them to exit.
    if (command !== "serve") await kb.vectorStore.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
