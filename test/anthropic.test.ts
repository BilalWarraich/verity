import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { ChatRequest } from "../src/core/types.js";
import { AnthropicModel, fromAnthropic, type MessagesClient } from "../src/llm/anthropic.js";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;

const message = (over: Partial<BetaMessage>): BetaMessage =>
  ({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-6",
    content: [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 50,
      cache_creation_input_tokens: 0,
    },
    ...over,
  }) as unknown as BetaMessage;

const fakeClient = (response: BetaMessage) => {
  const calls: unknown[] = [];
  const client: MessagesClient = {
    beta: {
      messages: {
        create: async (params) => {
          calls.push(params);
          return response;
        },
      },
    },
  };
  return { client, calls };
};

const request: ChatRequest = {
  system: "sys",
  maxTokens: 1000,
  tools: [
    { name: "search_docs", description: "d", inputSchema: { type: "object", properties: {} } },
  ],
  messages: [
    { role: "user", content: [{ type: "text", text: "hi" }] },
    {
      role: "assistant",
      content: [
        {
          type: "opaque",
          provider: "anthropic",
          block: { type: "thinking", thinking: "", signature: "sig" },
        },
        { type: "tool_use", id: "tu_1", name: "search_docs", input: { query: "x" } },
      ],
    },
    {
      role: "user",
      content: [{ type: "tool_result", toolUseId: "tu_1", content: "boom", isError: true }],
    },
  ],
};

describe("AnthropicModel", () => {
  it("builds a Messages request with fallbacks, caching and effort", async () => {
    const { client, calls } = fakeClient(
      message({ content: [{ type: "text", text: "ok", citations: null }] as never }),
    );
    await new AnthropicModel({ client, effort: "high" }).complete(request);
    const params = calls[0] as Record<string, unknown>;
    expect(params).toMatchObject({
      model: "claude-opus-5-6",
      max_tokens: 1000,
      system: "sys",
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      tools: [
        { name: "search_docs", description: "d", input_schema: { type: "object", properties: {} } },
      ],
    });
    expect(params).not.toHaveProperty("thinking");
  });

  it("sends opaque blocks back untouched and maps tool results", () => {
    const params = new AnthropicModel({ client: fakeClient(message({})).client }).toParams(request);
    expect(params.messages[1]?.content).toEqual([
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "tu_1", name: "search_docs", input: { query: "x" } },
    ]);
    expect(params.messages[2]?.content).toEqual([
      { type: "tool_result", tool_use_id: "tu_1", content: "boom", is_error: true },
    ]);
  });

  it("maps responses: tool calls, opaque thinking, stop reasons, usage, serving model", () => {
    const r = fromAnthropic(
      message({
        model: "claude-opus-4-8",
        stop_reason: "tool_use",
        content: [
          { type: "thinking", thinking: "", signature: "s" },
          { type: "tool_use", id: "tu", name: "search_docs", input: { query: "q" } },
        ] as never,
      }),
    );
    expect(r.stopReason).toBe("tool_use");
    expect(r.content[0]).toMatchObject({ type: "opaque", provider: "anthropic" });
    expect(r.content[1]).toEqual({
      type: "tool_use",
      id: "tu",
      name: "search_docs",
      input: { query: "q" },
    });
    expect(r.usage).toEqual({ inputTokens: 150, outputTokens: 20 });
    expect(r.model).toBe("claude-opus-4-8");

    expect(fromAnthropic(message({ stop_reason: "refusal" })).stopReason).toBe("refusal");
    expect(fromAnthropic(message({ stop_reason: "max_tokens" })).stopReason).toBe("max_tokens");
    expect(fromAnthropic(message({ stop_reason: "schema_enforcement_failed" })).stopReason).toBe(
      "other",
    );
  });
});
