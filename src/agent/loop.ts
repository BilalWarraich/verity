import type {
  ChatModel,
  Message,
  StopReason,
  ToolResultBlock,
  ToolUseBlock,
  Usage,
} from "../core/types.js";
import { textOf } from "../core/types.js";
import {
  correctionPrompt,
  REFUSAL_TEXT,
  type Verification,
  type VerifyOptions,
  verifyAnswer,
} from "../grounding/verify.js";
import type { KnowledgeBase, RetrievalMode } from "../retrieval/knowledge-base.js";
import { rewriteFollowUp, type Turn } from "./conversation.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { defaultTools, EvidenceLog, type Tool, type ToolContext, toToolSpec } from "./tools.js";

export interface AgentOptions {
  /** Hard cap on model calls per question, corrections included. */
  maxSteps: number;
  /** Hard cap on tool executions per question. */
  maxToolCalls: number;
  /** How many times the model may revise an answer that fails verification. */
  maxCorrections: number;
  maxTokens: number;
  defaultK: number;
  /** Which retriever search_docs uses. */
  retrieval: RetrievalMode;
  /** What to return when the answer is still ungrounded after corrections. */
  onUngrounded: "flag" | "refuse";
  verify: VerifyOptions;
}

export const DEFAULT_AGENT_OPTIONS: AgentOptions = {
  maxSteps: 8,
  maxToolCalls: 12,
  maxCorrections: 1,
  maxTokens: 4096,
  defaultK: 4,
  retrieval: "rerank",
  onUngrounded: "flag",
  verify: {},
};

export type TraceEvent =
  | {
      type: "model_call";
      step: number;
      model: string;
      stopReason: StopReason;
      usage: Usage;
      ms: number;
    }
  | { type: "tool_call"; step: number; id: string; name: string; input: unknown }
  | {
      type: "tool_result";
      step: number;
      id: string;
      name: string;
      isError: boolean;
      ms: number;
      preview: string;
    }
  | {
      type: "verification";
      attempt: number;
      passed: boolean;
      groundedness: number;
      fabricated: string[];
    }
  | { type: "correction"; attempt: number }
  | { type: "done"; stoppedBecause: AgentResult["stoppedBecause"] };

export interface Citation {
  id: string;
  docPath: string;
  title: string;
  section: string[];
}

export interface AgentResult {
  answer: string;
  /** The question as searched: the input itself, or its rewrite when it was a follow-up. */
  standaloneQuestion: string;
  stoppedBecause: "answered" | "refused_by_model" | "max_steps" | "max_tokens" | "ungrounded";
  verification: Verification;
  citations: Citation[];
  /** Chunk ids the tools surfaced, in first-seen order. */
  retrieved: string[];
  steps: number;
  toolCalls: number;
  usage: Usage;
  ms: number;
  trace: TraceEvent[];
}

export interface RunAgentParams {
  question: string;
  model: ChatModel;
  kb: KnowledgeBase;
  tools?: Tool[];
  options?: Partial<AgentOptions>;
  onEvent?: (e: TraceEvent) => void;
  /** Earlier turns of the same conversation, oldest first. */
  history?: Turn[];
}

/**
 * The agent loop. Written by hand rather than with an SDK tool runner because it has to:
 * run against any ChatModel (including offline and replayed ones), enforce step and tool
 * budgets, validate tool input before execution, and verify the final answer, sending
 * the model back to fix it when citations don't hold up.
 *
 * History is append-only: assistant turns are pushed back exactly as received
 * (opaque provider blocks included) and corrections arrive as new user turns.
 */
export async function runAgent(params: RunAgentParams): Promise<AgentResult> {
  const started = Date.now();
  const opts: AgentOptions = {
    ...DEFAULT_AGENT_OPTIONS,
    ...params.options,
    verify: { ...DEFAULT_AGENT_OPTIONS.verify, ...params.options?.verify },
  };
  const tools = params.tools ?? defaultTools;
  const byName = new Map(tools.map((t) => [t.name, t]));
  const evidence = new EvidenceLog();
  const ctx: ToolContext = {
    kb: params.kb,
    evidence,
    defaultK: opts.defaultK,
    retrieval: opts.retrieval,
  };
  const trace: TraceEvent[] = [];
  const emit = (e: TraceEvent) => {
    trace.push(e);
    params.onEvent?.(e);
  };

  const history = params.history ?? [];
  const standaloneQuestion = rewriteFollowUp(params.question, history);
  // Earlier turns go in as plain text so the model sees the conversation; their tool calls
  // and evidence don't, so citations must come from passages retrieved for this question.
  const messages: Message[] = [
    ...history.flatMap((t): Message[] => [
      { role: "user", content: [{ type: "text", text: t.question }] },
      { role: "assistant", content: [{ type: "text", text: t.answer }] },
    ]),
    { role: "user", content: [{ type: "text", text: standaloneQuestion }] },
  ];
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let toolCalls = 0;
  let corrections = 0;
  let lastAnswer = "";
  let lastVerification = verifyAnswer("", evidence, opts.verify);

  const finish = (
    answer: string,
    stoppedBecause: AgentResult["stoppedBecause"],
    verification: Verification,
    steps: number,
  ): AgentResult => {
    emit({ type: "done", stoppedBecause });
    return {
      answer,
      standaloneQuestion,
      stoppedBecause,
      verification,
      citations: verification.citedIds
        .map((id) => evidence.get(id))
        .filter((c) => c !== undefined)
        .map((c) => ({ id: c.id, docPath: c.docPath, title: c.docTitle, section: c.section })),
      retrieved: [...evidence.order],
      steps,
      toolCalls,
      usage,
      ms: Date.now() - started,
      trace,
    };
  };

  for (let step = 1; step <= opts.maxSteps; step++) {
    const t0 = Date.now();
    const response = await params.model.complete({
      system: SYSTEM_PROMPT,
      messages,
      tools: tools.map(toToolSpec),
      maxTokens: opts.maxTokens,
    });
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    emit({
      type: "model_call",
      step,
      model: response.model,
      stopReason: response.stopReason,
      usage: response.usage,
      ms: Date.now() - t0,
    });
    messages.push({ role: "assistant", content: response.content });

    if (response.stopReason === "tool_use") {
      const calls = response.content.filter((b): b is ToolUseBlock => b.type === "tool_use");
      const results: ToolResultBlock[] = [];
      for (const call of calls) {
        emit({ type: "tool_call", step, id: call.id, name: call.name, input: call.input });
        const t1 = Date.now();
        const result = await executeTool(call, byName, ctx, toolCalls < opts.maxToolCalls);
        toolCalls++;
        results.push(result);
        emit({
          type: "tool_result",
          step,
          id: call.id,
          name: call.name,
          isError: result.isError ?? false,
          ms: Date.now() - t1,
          preview: result.content.slice(0, 160),
        });
      }
      // All results for one assistant turn go back in a single user turn.
      messages.push({ role: "user", content: results });
      continue;
    }

    const text = textOf(response.content);
    if (response.stopReason === "refusal") {
      return finish(
        text || REFUSAL_TEXT,
        "refused_by_model",
        verifyAnswer(REFUSAL_TEXT, evidence),
        step,
      );
    }
    if (response.stopReason === "max_tokens") {
      return finish(text, "max_tokens", verifyAnswer(text, evidence, opts.verify), step);
    }

    lastAnswer = text;
    lastVerification = verifyAnswer(text, evidence, opts.verify);
    emit({
      type: "verification",
      attempt: corrections,
      passed: lastVerification.passed,
      groundedness: lastVerification.groundedness,
      fabricated: lastVerification.fabricated,
    });
    if (lastVerification.passed) return finish(text, "answered", lastVerification, step);
    if (corrections >= opts.maxCorrections) break;
    corrections++;
    emit({ type: "correction", attempt: corrections });
    messages.push({
      role: "user",
      content: [{ type: "text", text: correctionPrompt(lastVerification) }],
    });
  }

  const steps = trace.filter((e) => e.type === "model_call").length;
  if (!lastAnswer)
    return finish(REFUSAL_TEXT, "max_steps", verifyAnswer(REFUSAL_TEXT, evidence), steps);
  if (opts.onUngrounded === "refuse") {
    return finish(REFUSAL_TEXT, "ungrounded", lastVerification, steps);
  }
  return finish(lastAnswer, "ungrounded", lastVerification, steps);
}

async function executeTool(
  call: ToolUseBlock,
  byName: Map<string, Tool>,
  ctx: ToolContext,
  withinBudget: boolean,
): Promise<ToolResultBlock> {
  const fail = (content: string): ToolResultBlock => ({
    type: "tool_result",
    toolUseId: call.id,
    content,
    isError: true,
  });
  if (!withinBudget)
    return fail("Tool budget for this question is used up. Answer with the evidence you have.");
  const tool = byName.get(call.name);
  if (!tool)
    return fail(`Unknown tool "${call.name}". Available: ${[...byName.keys()].join(", ")}.`);
  const parsed = tool.schema.safeParse(call.input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
    return fail(`Invalid input for ${call.name}: ${issues.join("; ")}`);
  }
  try {
    return { type: "tool_result", toolUseId: call.id, content: await tool.run(parsed.data, ctx) };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}
