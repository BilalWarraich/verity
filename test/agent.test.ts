import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent/loop.js";
import type { ToolResultBlock } from "../src/core/types.js";
import { REFUSAL_TEXT } from "../src/grounding/verify.js";
import { callTool, reply, ScriptedModel, say } from "../src/llm/scripted.js";
import { fixtureKb } from "./helpers.js";

const GOOD =
  "Sentinel promotes a replica automatically when the primary is unreachable for 10 seconds. [c:redis.md#1]";
const toolResults = (model: ScriptedModel, call: number) =>
  model.requests[call]?.messages.at(-1)?.content as ToolResultBlock[];

describe("runAgent", () => {
  it("searches, answers with a verified citation and maps it to its source", async () => {
    const model = new ScriptedModel([
      callTool("search_docs", { query: "redis failover" }),
      say(GOOD),
    ]);
    const r = await runAgent({ question: "How does Redis fail over?", model, kb: fixtureKb() });

    expect(r.stoppedBecause).toBe("answered");
    expect(r.verification.passed).toBe(true);
    expect(r.citations).toEqual([
      { id: "redis.md#1", docPath: "redis.md", title: "Redis Runbook", section: ["Failover"] },
    ]);
    expect(r.retrieved).toContain("redis.md#1");
    expect(r.steps).toBe(2);
    expect(r.toolCalls).toBe(1);
    expect(model.requests[0]?.tools.map((t) => t.name)).toEqual([
      "search_docs",
      "read_chunk",
      "list_documents",
    ]);
  });

  it("returns invalid tool input to the model as an error instead of crashing", async () => {
    const model = new ScriptedModel([
      callTool("search_docs", { query: 42 }),
      callTool("search_docs", { query: "redis failover" }, "toolu_2"),
      say(GOOD),
    ]);
    const r = await runAgent({ question: "q", model, kb: fixtureKb() });
    const first = toolResults(model, 1)[0];
    expect(first?.isError).toBe(true);
    expect(first?.content).toMatch(/Invalid input for search_docs: query/);
    expect(r.stoppedBecause).toBe("answered");
  });

  it("reports unknown tools and tool exceptions as errors", async () => {
    const model = new ScriptedModel([
      reply([
        { type: "tool_use", id: "a", name: "delete_prod", input: {} },
        { type: "tool_use", id: "b", name: "read_chunk", input: { id: "nope#9" } },
      ]),
      say(REFUSAL_TEXT),
    ]);
    await runAgent({ question: "q", model, kb: fixtureKb() });
    const results = toolResults(model, 1);
    expect(results).toHaveLength(2); // both results in one user turn
    expect(results[0]?.content).toMatch(/Unknown tool "delete_prod"/);
    expect(results[1]?.content).toMatch(/No passage with id "nope#9"/);
  });

  it("sends a failed answer back for correction, then accepts the fix", async () => {
    const model = new ScriptedModel([
      callTool("search_docs", { query: "redis failover" }),
      say("Restart Redis twice and it will recover on its own eventually."),
      say(GOOD),
    ]);
    const r = await runAgent({ question: "q", model, kb: fixtureKb() });
    const correction = model.requests[2]?.messages.at(-1)?.content[0];
    expect(correction?.type === "text" && correction.text).toMatch(/failed citation verification/);
    expect(r.stoppedBecause).toBe("answered");
    expect(r.trace.filter((e) => e.type === "correction")).toHaveLength(1);
  });

  it("flags or refuses an answer that stays ungrounded", async () => {
    const turns = () => [
      callTool("search_docs", { query: "redis" }),
      say("Kafka offsets reset nightly on all brokers."),
      say("Kafka offsets reset nightly on all brokers, really."),
    ];
    const flagged = await runAgent({
      question: "q",
      model: new ScriptedModel(turns()),
      kb: fixtureKb(),
    });
    expect(flagged.stoppedBecause).toBe("ungrounded");
    expect(flagged.answer).toMatch(/Kafka/);
    expect(flagged.verification.passed).toBe(false);

    const refused = await runAgent({
      question: "q",
      model: new ScriptedModel(turns()),
      kb: fixtureKb(),
      options: { onUngrounded: "refuse" },
    });
    expect(refused.answer).toBe(REFUSAL_TEXT);
  });

  it("stops at maxSteps when the model never stops calling tools", async () => {
    const loop = Array.from({ length: 5 }, (_, i) => callTool("list_documents", {}, `t${i}`));
    const r = await runAgent({
      question: "q",
      model: new ScriptedModel(loop),
      kb: fixtureKb(),
      options: { maxSteps: 3 },
    });
    expect(r.stoppedBecause).toBe("max_steps");
    expect(r.steps).toBe(3);
    expect(r.answer).toBe(REFUSAL_TEXT);
  });

  it("enforces the tool-call budget", async () => {
    const model = new ScriptedModel([
      reply([
        { type: "tool_use", id: "a", name: "list_documents", input: {} },
        { type: "tool_use", id: "b", name: "list_documents", input: {} },
      ]),
      say(REFUSAL_TEXT),
    ]);
    await runAgent({ question: "q", model, kb: fixtureKb(), options: { maxToolCalls: 1 } });
    const [ok, over] = toolResults(model, 1);
    expect(ok?.isError).toBeUndefined();
    expect(over?.content).toMatch(/budget/);
  });

  it("passes a provider refusal through", async () => {
    const model = new ScriptedModel([reply([], "refusal")]);
    const r = await runAgent({ question: "q", model, kb: fixtureKb() });
    expect(r.stoppedBecause).toBe("refused_by_model");
    expect(r.answer).toBe(REFUSAL_TEXT);
  });

  it("keeps history append-only, opaque provider blocks included", async () => {
    const thinking = {
      type: "opaque",
      provider: "anthropic",
      block: { type: "thinking", signature: "s" },
    } as const;
    const model = new ScriptedModel([
      reply([
        thinking,
        { type: "tool_use", id: "x", name: "search_docs", input: { query: "failover" } },
      ]),
      say(GOOD),
    ]);
    await runAgent({ question: "q", model, kb: fixtureKb() });
    const history = model.requests[1]?.messages ?? [];
    expect(history[1]?.content[0]).toEqual(thinking);
    expect(model.requests[0]?.messages).toEqual(history.slice(0, 1));
  });

  it("emits a trace event stream", async () => {
    const events: string[] = [];
    const model = new ScriptedModel([callTool("search_docs", { query: "failover" }), say(GOOD)]);
    await runAgent({ question: "q", model, kb: fixtureKb(), onEvent: (e) => events.push(e.type) });
    expect(events).toEqual([
      "model_call",
      "tool_call",
      "tool_result",
      "model_call",
      "verification",
      "done",
    ]);
  });
});
