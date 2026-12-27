import type {
  ChatModel,
  ChatRequest,
  ChatResponse,
  ContentBlock,
  StopReason,
} from "../core/types.js";

export type Script = (request: ChatRequest, turn: number) => ChatResponse;

/** Test double: replays a fixed list of turns and records every request it saw. */
export class ScriptedModel implements ChatModel {
  readonly name = "scripted";
  readonly requests: ChatRequest[] = [];

  constructor(private readonly turns: (ChatResponse | Script)[]) {}

  async complete(request: ChatRequest): Promise<ChatResponse> {
    // Snapshot: the agent keeps mutating its history array after this call returns.
    this.requests.push(structuredClone(request));
    const turn = this.turns[this.requests.length - 1];
    if (!turn) throw new Error(`ScriptedModel ran out of turns at call ${this.requests.length}`);
    return typeof turn === "function" ? turn(request, this.requests.length - 1) : turn;
  }
}

export const reply = (content: ContentBlock[], stopReason?: StopReason): ChatResponse => ({
  content,
  stopReason: stopReason ?? (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
  usage: { inputTokens: 10, outputTokens: 10 },
  model: "scripted",
});

export const say = (text: string) => reply([{ type: "text", text }]);

export const callTool = (name: string, input: unknown, id = `toolu_${name}`) =>
  reply([{ type: "tool_use", id, name, input }]);
