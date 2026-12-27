import Anthropic from "@anthropic-ai/sdk";
import type {
  ChatModel,
  ChatRequest,
  ChatResponse,
  ContentBlock,
  Message,
  StopReason,
} from "../core/types.js";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaCreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;

/** The slice of the SDK client this adapter uses, so tests can pass a fake. */
export interface MessagesClient {
  beta: { messages: { create(params: BetaCreateParams): Promise<BetaMessage> } };
}

export interface AnthropicModelOptions {
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  client?: MessagesClient;
}

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-6";

/**
 * Claude adapter over the official SDK.
 *
 * - Thinking is left at the model's default (adaptive); its blocks are carried back
 *   unchanged as opaque blocks, so the conversation stays append-only.
 * - Server-side fallbacks are on ("default"): if the model declines for policy reasons
 *   the API retries on a fallback model inside the same call. `response.model` says who
 *   actually answered and is surfaced in the trace.
 * - Top-level cache_control caches the stable prefix (system prompt + tools + history)
 *   across the agent's steps.
 * - The SDK already retries 429/5xx with backoff, so there is no retry loop here.
 */
export class AnthropicModel implements ChatModel {
  readonly name: string;
  private readonly client: MessagesClient;
  private readonly effort: AnthropicModelOptions["effort"];

  constructor(options: AnthropicModelOptions = {}) {
    this.name = options.model ?? DEFAULT_ANTHROPIC_MODEL;
    this.effort = options.effort ?? "medium";
    this.client = options.client ?? new Anthropic();
  }

  async complete(request: ChatRequest): Promise<ChatResponse> {
    const response = await this.client.beta.messages.create(this.toParams(request));
    return fromAnthropic(response);
  }

  toParams(request: ChatRequest): BetaCreateParams {
    return {
      model: this.name,
      max_tokens: request.maxTokens,
      system: request.system,
      messages: request.messages.map(toAnthropicMessage),
      tools: request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Beta.Messages.BetaTool["input_schema"],
      })),
      output_config: { effort: this.effort },
      cache_control: { type: "ephemeral" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    };
  }
}

export function toAnthropicMessage(message: Message): BetaMessageParam {
  return { role: message.role, content: message.content.map(toAnthropicBlock) };
}

function toAnthropicBlock(block: ContentBlock): BetaContentBlockParam {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "tool_use":
      return { type: "tool_use", id: block.id, name: block.name, input: block.input };
    case "tool_result":
      return {
        type: "tool_result",
        tool_use_id: block.toolUseId,
        content: block.content,
        ...(block.isError ? { is_error: true } : {}),
      };
    case "opaque":
      if (block.provider !== "anthropic") {
        throw new Error(`Cannot send a ${block.provider} block to Anthropic`);
      }
      return block.block as BetaContentBlockParam;
  }
}

export function fromAnthropic(response: BetaMessage): ChatResponse {
  const content: ContentBlock[] = response.content.map((block) => {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "tool_use") {
      return { type: "tool_use", id: block.id, name: block.name, input: block.input };
    }
    // thinking, redacted_thinking, fallback markers, ...: pass back untouched.
    return { type: "opaque", provider: "anthropic", block };
  });
  return {
    content,
    stopReason: mapStopReason(response.stop_reason),
    usage: {
      inputTokens:
        response.usage.input_tokens +
        (response.usage.cache_read_input_tokens ?? 0) +
        (response.usage.cache_creation_input_tokens ?? 0),
      outputTokens: response.usage.output_tokens,
    },
    model: response.model,
  };
}

function mapStopReason(reason: BetaMessage["stop_reason"]): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      // schema_enforcement_failed, pause_turn, ...: not expected with client tools only.
      return "other";
  }
}
