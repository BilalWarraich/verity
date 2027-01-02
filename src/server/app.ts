import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { ConversationStore } from "../agent/conversation.js";
import { type AgentOptions, runAgent, type TraceEvent } from "../agent/loop.js";
import type { ChatModel } from "../core/types.js";
import type { KnowledgeBase } from "../retrieval/knowledge-base.js";

const AskBody = z.object({
  question: z.string().trim().min(3).max(2000),
  trace: z.boolean().optional(),
  /** Client-chosen id that ties follow-up questions to earlier ones. Omit for a one-off question. */
  sessionId: z
    .string()
    .regex(/^[\w.-]{1,100}$/, "letters, digits, '.', '_' or '-', up to 100 characters")
    .optional(),
});
type AskBody = z.infer<typeof AskBody>;

export interface AppDeps {
  kb: KnowledgeBase;
  model: ChatModel;
  agentOptions?: Partial<AgentOptions>;
  conversations?: ConversationStore;
  logger?: boolean;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: deps.logger ?? false });
  const conversations = deps.conversations ?? new ConversationStore();

  /** Run one question, with the session's earlier turns when it has a sessionId. */
  const ask = async (body: AskBody, onEvent?: (e: TraceEvent) => void) => {
    const history = body.sessionId ? conversations.history(body.sessionId) : [];
    const result = await runAgent({
      question: body.question,
      history,
      model: deps.model,
      kb: deps.kb,
      options: deps.agentOptions,
      onEvent,
    });
    if (body.sessionId) {
      conversations.append(body.sessionId, {
        question: body.question,
        standalone: result.standaloneQuestion,
        answer: result.answer,
      });
    }
    return { ...result, sessionId: body.sessionId };
  };

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    app.log.error(err);
    const status =
      typeof err.statusCode === "number" && err.statusCode < 500 ? err.statusCode : 500;
    reply.status(status).send({ error: status === 500 ? "internal error" : err.message });
  });

  app.get("/healthz", async () => ({
    status: "ok",
    model: deps.model.name,
    documents: deps.kb.docCount,
    chunks: deps.kb.chunks.length,
  }));

  app.get("/v1/documents", async () => {
    const docs = new Map<string, { path: string; title: string; chunks: number }>();
    for (const c of deps.kb.chunks) {
      const d = docs.get(c.docPath) ?? { path: c.docPath, title: c.docTitle, chunks: 0 };
      d.chunks++;
      docs.set(c.docPath, d);
    }
    return { documents: [...docs.values()] };
  });

  app.post("/v1/ask", async (req, reply) => {
    const body = AskBody.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: body.error.issues });
    const result = await ask(body.data);
    const { trace, ...rest } = result;
    return body.data.trace ? result : rest;
  });

  // Server-sent events: one event per agent step, then the final result.
  app.post("/v1/ask/stream", async (req, reply) => {
    const body = AskBody.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: body.error.issues });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    try {
      const { trace: _trace, ...result } = await ask(body.data, (e) => send(e.type, e));
      send("result", result);
    } catch (err) {
      app.log.error(err);
      send("error", { error: "internal error" });
    } finally {
      res.end();
    }
  });

  return app;
}
