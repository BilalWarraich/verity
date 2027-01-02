# verity

[![ci](https://github.com/BilalWarraich/verity/actions/workflows/ci.yml/badge.svg)](https://github.com/BilalWarraich/verity/actions/workflows/ci.yml)

Grounded question answering over a team's runbooks, in TypeScript. An agent searches the
docs with tools, answers with a citation on every sentence, and a verifier checks those
citations before the answer leaves the server. If they don't hold up, the model is sent
back to fix its answer. An eval suite measures retrieval, grounding and refusals and
gates CI.

I built it to learn the parts of LLM engineering that a demo skips: what the agent loop
looks like when you own it, how to stop a model from citing things it never read, and how
to know a change made things better rather than different. It runs with **no API key**:
a deterministic offline model drives the whole pipeline in tests and CI, and Claude takes
its place with one environment variable.

```text
$ verity ask "The payment processor is down. How do I keep checkout working?"
When the payment processor is down, enable the `payments_degraded_mode` feature flag. [c:payments-api.md#3]
If the processor is still down after 25 minutes, escalate to the Payments team lead. [c:payments-api.md#3]

— answered · grounded 100% · 2 model calls · 1 tool calls · 15 ms
  [c:payments-api.md#3] Payments API Runbook > Degraded mode

$ verity ask "How do I reset a Kafka consumer group offset?"
I couldn't find this in the runbooks.
```

- [How it works](#how-it-works): the pipeline, the agent loop and the verifier
- [Evals](#evals): what is measured, current numbers and the CI gate
- [Running it](#running-it): CLI, HTTP API, Docker, using Claude
- [Design decisions](#design-decisions) and [honest limits](#limits)

## How it works

```mermaid
flowchart LR
  Q[Question] --> A
  subgraph Agent loop
    A[ChatModel] -- tool_use --> T{Tools}
    T -- search_docs --> R[Hybrid retriever]
    T -- read_chunk / list_documents --> KB[(Chunks)]
    R --> BM[BM25] & V[Vectors]
    BM & V --> F[RRF fusion]
    F -- passages with ids --> A
    T -. every passage shown .-> E[(Evidence log)]
  end
  A -- final answer --> VF[Citation verifier]
  E --> VF
  VF -- fails: corrective turn --> A
  VF -- passes --> OUT[Answer + citations + trace]
```

**Ingest.** `src/ingest/chunker.ts` splits Markdown by headings, so every chunk lives in
one section and carries its heading trail (`Redis Runbook > Failover`). Long sections are
packed paragraph by paragraph; code fences are never split or mistaken for headings.
Chunk ids (`redis.md#3`) are what the model cites. `verity ingest` saves chunks and embeddings
to a snapshot with a content hash per document. Every command reloads it when nothing
changed; when files are added, edited or deleted, only those documents are chunked and
embedded again. Chunk ids are scoped to their document, so citations to unchanged
runbooks keep working.

**Retrieval.** BM25 over an inverted index plus cosine search over embeddings, fused with
Reciprocal Rank Fusion. RRF combines rankings rather than scores, so there is no need to
calibrate BM25 scores against cosine similarities. The default embedder is a feature
hashing model (word, bigram and character trigram features), which needs no network;
anything implementing `Embedder` can replace it. A second stage (`src/retrieval/rerank.ts`)
reorders the top 20 fused candidates with three cheap features: how many query terms are
in the section heading, how tightly the terms cluster in the text, and whether query word
pairs appear side by side. The agent uses this reranked search by default
(`VERITY_RETRIEVAL`).

**Vector storage.** Embeddings sit behind a small `VectorStore` interface
(`sync`, `search`, `count`). The default keeps them in memory; `PgVectorStore` keeps them
in Postgres with pgvector, searched by cosine distance through an HNSW index. Its `sync`
stores a hash per row, so re-indexing writes only rows that changed, in one transaction.
The same eval runs on both in CI and gives the same numbers.

**Agent loop** (`src/agent/loop.ts`). A hand-written tool-calling loop over a
provider-neutral `ChatModel` interface:

- Tools are defined once with Zod. The JSON Schema sent to the model is generated from
  the same schema that validates the model's input before the tool runs.
- Invalid input, unknown tools and tool exceptions go back to the model as `is_error`
  tool results, so it can recover instead of the request crashing.
- Parallel tool calls run in one step and all results go back in a single turn.
- Hard budgets on model calls and tool calls per question.
- History is append-only. Assistant turns, including provider blocks the loop doesn't
  understand (Claude's thinking blocks), are sent back byte-for-byte.
- Every step emits a trace event, streamed over SSE by the API.

**Verification** (`src/grounding/verify.ts`). Each tool call records which passages the
model was shown. The verifier splits the answer into sentences and marks each one:

| Status       | Meaning                                                                         |
| ------------ | ------------------------------------------------------------------------------- |
| `supported`  | cites a passage the agent retrieved, and most of its content words appear there |
| `weak`       | cites a retrieved passage that shares too few words with the claim              |
| `uncited`    | makes a claim with no citation                                                  |
| `fabricated` | cites an id the agent never retrieved                                           |

An answer passes when nothing is fabricated and at least 80% of its sentences are
supported. A failing answer gets one corrective turn listing each bad sentence and why.
If it still fails, the API either returns it flagged (`stoppedBecause: "ungrounded"`) or
replaces it with a refusal, depending on `VERITY_ON_UNGROUNDED`.

**Follow-up questions** (`src/agent/conversation.ts`). Pass a `sessionId` to `/v1/ask`
and the last 5 turns of that session are kept in memory (30-minute idle timeout, oldest
sessions dropped past 1,000). A follow-up such as "What about staging?" is rewritten into
a standalone query with the previous question's content words ("What about staging,
regarding deploy Friday afternoon?") before retrieval, and earlier turns go to the model
as plain text. Their evidence does not carry over, so every citation still has to come
from a passage retrieved for the current question.

**Models** (`src/llm`):

| Model            | Used for                                                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OfflineModel`   | Default. Deterministic and extractive: plans one search per sub-question, then quotes the best-matching sentences with citations, or refuses. No key, no network. |
| `AnthropicModel` | Claude through the official SDK. Default model `claude-opus-5-6`, effort configurable, server-side refusal fallbacks on, prompt caching on.                       |
| `ReplayModel`    | Wraps either one. Records exchanges to JSON cassettes keyed by a hash of the full request and replays them, so a real-model eval can be re-run in CI for free.    |
| `ScriptedModel`  | Test double that plays back fixed turns and records every request.                                                                                                |

## Evals

`evals/dataset.jsonl` holds 44 questions about the sample corpus: direct lookups,
paraphrases ("rollingback a bad release in argo"), multi-part questions, questions where
a look-alike document is the wrong source (the analytics Postgres cluster has different
thresholds from the production one), 4 follow-ups that only make sense after an earlier
question (the harness plays the earlier question first), and 5 questions the runbooks
can't answer.

For each question the harness runs the full agent and scores:

| Metric                                   | What it catches                                                                 |
| ---------------------------------------- | ------------------------------------------------------------------------------- |
| Doc recall, MRR                          | the right runbook wasn't retrieved, or ranked low                               |
| Evidence recall                          | the passage holding the actual fact wasn't retrieved (stricter than doc recall) |
| Keyword recall                           | the answer misses a required fact, such as the command or the threshold         |
| Citation precision                       | the answer cites the wrong document, such as the look-alike                     |
| Groundedness                             | sentences the verifier couldn't support                                         |
| Correct refusals / false refusals        | answering what isn't in the docs, or refusing what is                           |
| Latency, model calls, tool calls, tokens | cost and speed regressions                                                      |

It also runs a **retrieval ablation** (BM25 vs vectors vs hybrid, no model) on the same
questions. `verity eval` writes a Markdown report and exits non-zero if any metric falls
below `evals/thresholds.json`. CI runs it on every push and posts the report to the job
summary. `--judge` adds an LLM-as-judge faithfulness check when a real model is
configured.

Current results with the offline model ([full report](docs/eval-report.md)):

| Metric                          | Value         |
| ------------------------------- | ------------- |
| Doc recall / evidence recall    | 100% / 97.4%  |
| Citation precision              | 95.0%         |
| Groundedness                    | 100%          |
| Correct refusals (unanswerable) | 100% (5 of 5) |
| False refusals (answerable)     | 10.3%         |
| Keyword recall                  | 76.9%         |
| Pass rate                       | 79.5%         |

| Retriever         | Doc recall@4 | Doc MRR | Evidence recall@4 | Evidence MRR |
| ----------------- | ------------ | ------- | ----------------- | ------------ |
| BM25              | 100%         | 0.987   | 97.4%             | 0.932        |
| Vectors (hashing) | 98.7%        | 0.974   | 96.2%             | 0.872        |
| Hybrid (RRF)      | 100%         | 0.962   | 97.4%             | 0.885        |
| Hybrid + rerank   | 100%         | 0.970   | 97.4%             | 0.915        |

Evidence MRR is the reciprocal rank of the first passage that holds the fact, which is
what decides the passage the answer quotes.

How I read these:

- **Retrieval isn't the bottleneck.** The fact needed was in the retrieved passages 97% of
  the time, but the extractive model only answered 77.5% fully. Every failure in the
  report is the offline model picking the sentence that repeats the question's words
  instead of the one that answers it. That is the gap a real LLM is for, and the eval
  is set up to show it.
- **Hybrid doesn't beat BM25 here, and I left it that way.** The hashing embedder is
  lexical too, so fusing it adds little on an 11-document corpus. The ablation exists so
  that switching to a semantic embedding model is a measured decision, not an assumed one.
- **Reranking helps, but not enough to beat BM25 alone.** It moves the passage with the
  fact up (evidence MRR 0.885 to 0.915) and, when I added it on the original 40 questions,
  raised citation precision from 92.7% to 96.0% with the same pass rate, so it's the
  default. BM25 alone still ranks the evidence slightly better (0.932), which says the
  vector side is adding noise on this corpus. The weights are hand-set, not fitted to the
  eval set.
- **Follow-up rewriting earns its place on one case out of four.** Three of the follow-ups
  name enough on their own ("the analytics warehouse") to pass without any history; "What
  about staging?" after a question on Friday deploys only works with the rewrite.
- **Groundedness of 100% says the verifier and the offline model agree**, because the
  offline model quotes passages verbatim. The verifier's own behaviour is covered by unit
  tests with deliberately bad answers (uncited, weak and fabricated citations).

## Running it

Requires Node 22+.

```bash
npm install
npm test                    # unit and end-to-end tests, no network
npx tsx src/cli.ts ingest   # build the index snapshot (.verity/index.json)
npm run eval                # full eval suite + regression gate
npx tsx src/cli.ts ask "How do I drain a node under memory pressure?" --trace
npx tsx src/cli.ts search "replication lag" --mode bm25
npm run serve               # HTTP API on :3000
```

### HTTP API

```bash
curl -s localhost:3000/v1/ask -H 'content-type: application/json' \
  -d '{"question":"How long does break-glass access last?"}'
```

Returns the answer, `stoppedBecause`, the per-sentence verification, citations mapped to
document and section, retrieved chunk ids, step and token counts. Add `"trace": true` for
the step-by-step trace, and `"sessionId": "any-id"` to ask follow-ups in the same
conversation; the response then includes the `standaloneQuestion` that was searched.

| Endpoint              |                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------- |
| `POST /v1/ask`        | answer one question                                                                                           |
| `POST /v1/ask/stream` | same, as server-sent events: one event per model call, tool call, tool result and verification, then `result` |
| `GET /v1/documents`   | documents and chunk counts                                                                                    |
| `GET /healthz`        | status, model, corpus size                                                                                    |

### Docker

```bash
docker compose up --build
# with vectors in Postgres + pgvector:
VERITY_VECTOR_STORE=pgvector docker compose --profile pgvector up --build
```

Mount your own Markdown over `/app/corpus` to point it at real runbooks.

### Using Claude

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
VERITY_PROVIDER=anthropic npx tsx src/cli.ts ask "Can I deploy on Friday afternoon?"
VERITY_PROVIDER=anthropic npm run eval -- --concurrency 4 --judge
```

Claude Opus 5.6 requires 30-day data retention; under zero data retention set
`VERITY_MODEL=claude-opus-5-5`. To record a real-model eval once and replay it in CI
without a key: run with `VERITY_REPLAY=record`, commit `evals/cassettes/`, and set
`VERITY_REPLAY=replay` in CI. The workflow also has a manual `live` option that runs the
eval against Claude using an `ANTHROPIC_API_KEY` secret.

| Variable               | Default           |                              |
| ---------------------- | ----------------- | ---------------------------- |
| `VERITY_PROVIDER`      | `offline`         | `offline` or `anthropic`     |
| `VERITY_MODEL`         | `claude-opus-5-6` | Claude model id              |
| `VERITY_EFFORT`        | `medium`          | `low` to `max`               |
| `VERITY_CORPUS`        | `corpus`          | folder of Markdown files     |
| `VERITY_INDEX`         | `.verity/index.json` | snapshot path, or `off` to keep the index in memory only |
| `VERITY_RETRIEVAL`     | `rerank`          | retriever for `search_docs`: `bm25`, `vector`, `hybrid` or `rerank` |
| `VERITY_VECTOR_STORE`  | `memory`          | `memory` or `pgvector` (needs `DATABASE_URL`) |
| `VERITY_REPLAY`        | `off`             | `record`, `replay` or `auto` |
| `VERITY_ON_UNGROUNDED` | `flag`            | `flag` or `refuse`           |

## Design decisions

**A hand-written loop instead of an SDK tool runner.** The loop has to run against four
model implementations, enforce budgets, validate tool input, and verify the final answer
and loop back. All of that sits between "model said end_turn" and "return", which is the
part a generic runner hides. The `ChatModel` interface is small on purpose: three block
types plus an opaque one.

**Verification is lexical and on the hot path; the LLM judge is offline.** The lexical
check costs microseconds and catches the failures that matter most in a runbook tool:
citing something never retrieved, uncited claims, and citations to an unrelated passage.
It can't catch a paraphrase that changes a number, so the judge covers that in evals,
where latency and cost don't matter.

**Refusal is a first-class answer.** Five of the 44 eval questions are unanswerable, and the eval
scores refusals both ways, with a fixed refusal string the verifier recognises. A runbook assistant
that invents a Kafka procedure is worse than one that says it doesn't know.

**Evals in CI need determinism.** The offline model makes the gate deterministic and
free, so it can run on every push. It measures retrieval and grounding, not answer
quality; cassettes make a real-model run replayable when that's needed.

**Append-only history.** Claude's thinking blocks are signed and tied to the
conversation, so the loop never edits past turns. Corrections are new user turns, and
unknown blocks travel as `opaque`.

## Limits

- The corpus is 11 short, fictional runbooks. Numbers on a real corpus will be lower,
  and the thresholds would need re-baselining.
- BM25 always runs in memory, rebuilt from the snapshot on startup, and the snapshot is
  one JSON file rewritten on every change. Vectors can move to pgvector, but a pgvector
  sync still compares every row on startup, which suits thousands of chunks, not millions.
- HNSW search in pgvector is approximate. On this corpus it returns the same results as
  exact search; on a large one it would need its `ef_search` tuned against the eval.
- The hashing embedder is not semantic. "fail over the cache by hand" doesn't find
  "SENTINEL failover" well, which the paraphrase cases show.
- The stemmer is a dozen suffix rules, not Porter.
- The verifier checks word overlap, not meaning. A sentence can share words with its
  source and still misstate it.
- No auth, rate limiting or multi-tenant isolation on the API.
- Follow-up rewriting is a heuristic: it looks one turn back and carries over content
  words, so a follow-up that changes topic can pick up words that don't belong. Sessions
  live in one process's memory, so they don't survive a restart or span replicas.

## Project layout

```text
src/
  agent/       loop, tools (Zod), system prompt
  grounding/   citation verifier and correction prompt
  retrieval/   tokenizer, BM25, hashing embedder, vector index and stores (memory, pgvector),
               RRF, reranker, knowledge base
  ingest/      Markdown chunker and corpus loader
  llm/         Anthropic, offline, replay and scripted models
  eval/        dataset, metrics, runner, report, LLM judge
  server/      Fastify app with SSE streaming
  cli.ts       ask | search | eval | serve
corpus/        sample runbooks (fictional company)
evals/         dataset.jsonl, thresholds.json
test/          unit and end-to-end tests
```

## License

MIT
