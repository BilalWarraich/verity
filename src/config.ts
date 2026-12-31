import { z } from "zod";

const Env = z.object({
  VERITY_PROVIDER: z.enum(["offline", "anthropic"]).default("offline"),
  VERITY_MODEL: z.string().optional(),
  VERITY_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),
  VERITY_CORPUS: z.string().default("corpus"),
  /** Where the index snapshot lives. Set to "off" to always build in memory. */
  VERITY_INDEX: z.string().default(".verity/index.json"),
  /** Where embeddings are stored and searched: in process, or Postgres with pgvector. */
  VERITY_VECTOR_STORE: z.enum(["memory", "pgvector"]).default("memory"),
  DATABASE_URL: z.string().optional(),
  VERITY_RETRIEVAL: z.enum(["bm25", "vector", "hybrid", "rerank"]).default("rerank"),
  VERITY_REPLAY: z.enum(["off", "record", "replay", "auto"]).default("off"),
  VERITY_CASSETTES: z.string().default("evals/cassettes"),
  VERITY_ON_UNGROUNDED: z.enum(["flag", "refuse"]).default("flag"),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default("0.0.0.0"),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = Env.parse(env);
  if (config.VERITY_VECTOR_STORE === "pgvector" && !config.DATABASE_URL) {
    throw new Error("VERITY_VECTOR_STORE=pgvector needs DATABASE_URL");
  }
  return config;
}
