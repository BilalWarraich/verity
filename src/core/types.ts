/**
 * Provider-neutral conversation types.
 *
 * The shape deliberately mirrors content-block APIs (text / tool_use / tool_result)
 * so that adapters stay thin, but nothing here depends on a vendor SDK. That is what
 * lets the same agent loop run against Claude, a deterministic offline model, a
 * scripted test double, or a recorded cassette.
 */

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolUseBlock {
  type: "tool_use";
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResultBlock {
  type: "tool_result";
  toolUseId: string;
  content: string;
  isError?: boolean;
}

/**
 * A block the agent loop must carry back to the provider byte-for-byte but never
 * interprets (for example Claude's thinking blocks). Keeping these opaque is what
 * makes the history append-only, which some providers verify.
 */
export interface OpaqueBlock {
  type: "opaque";
  provider: string;
  block: unknown;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock | OpaqueBlock;

export interface Message {
  role: "user" | "assistant";
  content: ContentBlock[];
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool input. */
  inputSchema: Record<string, unknown>;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "other";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChatRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  maxTokens: number;
}

export interface ChatResponse {
  content: ContentBlock[];
  stopReason: StopReason;
  usage: Usage;
  /** Model that actually served the request (may differ after a provider-side fallback). */
  model: string;
}

/** The only thing the agent knows about a language model. */
export interface ChatModel {
  readonly name: string;
  complete(request: ChatRequest): Promise<ChatResponse>;
}

export const textOf = (blocks: ContentBlock[]): string =>
  blocks
    .filter((b): b is TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
