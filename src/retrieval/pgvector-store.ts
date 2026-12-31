import { createHash } from "node:crypto";
import pg from "pg";
import type { VectorHit, VectorRow, VectorStore } from "./vector-store.js";

export interface PgVectorStoreOptions {
  connectionString: string;
  dimensions: number;
  /** Table name; letters, digits and underscores only. */
  table?: string;
  pool?: pg.Pool;
}

const toVector = (v: number[]) => `[${v.join(",")}]`;
const rowHash = (r: VectorRow) =>
  createHash("sha256").update(r.docPath).update(toVector(r.vector)).digest("hex");

/**
 * Embeddings in Postgres with the pgvector extension, searched by cosine distance
 * through an HNSW index.
 *
 * `sync` is incremental: each row stores a hash of its vector, so a re-sync only writes
 * rows that are new or changed and deletes the ones that disappeared, in one transaction.
 */
export class PgVectorStore implements VectorStore {
  readonly name = "pgvector";
  private readonly pool: pg.Pool;
  private readonly table: string;
  private initialized?: Promise<void>;
  /** Rows written by the last sync, for tests and logs. */
  lastSync = { inserted: 0, updated: 0, deleted: 0, unchanged: 0 };

  constructor(private readonly options: PgVectorStoreOptions) {
    this.table = options.table ?? "verity_chunks";
    if (!/^[a-z_][a-z0-9_]*$/i.test(this.table))
      throw new Error(`Invalid table name "${this.table}"`);
    if (!Number.isInteger(options.dimensions) || options.dimensions < 1) {
      throw new Error(`Invalid dimensions ${options.dimensions}`);
    }
    this.pool = options.pool ?? new pg.Pool({ connectionString: options.connectionString, max: 4 });
  }

  private init(): Promise<void> {
    this.initialized ??= (async () => {
      const t = this.table;
      await this.pool.query("CREATE EXTENSION IF NOT EXISTS vector");
      await this.pool.query(
        `CREATE TABLE IF NOT EXISTS ${t} (
           id text PRIMARY KEY,
           doc_path text NOT NULL,
           embedding vector(${this.options.dimensions}) NOT NULL,
           row_hash text NOT NULL
         )`,
      );
      const { rows } = await this.pool.query<{ dims: number }>(
        `SELECT atttypmod AS dims FROM pg_attribute
          WHERE attrelid = $1::regclass AND attname = 'embedding'`,
        [t],
      );
      const dims = rows[0]?.dims;
      if (dims !== this.options.dimensions) {
        throw new Error(
          `Table ${t} stores ${dims}-dimensional vectors but the embedder makes ${this.options.dimensions}. ` +
            "Use another table or drop this one.",
        );
      }
      await this.pool.query(
        `CREATE INDEX IF NOT EXISTS ${t}_embedding_hnsw ON ${t} USING hnsw (embedding vector_cosine_ops)`,
      );
    })();
    return this.initialized;
  }

  async sync(rows: VectorRow[]): Promise<void> {
    await this.init();
    const t = this.table;
    const client = await this.pool.connect();
    const stats = { inserted: 0, updated: 0, deleted: 0, unchanged: 0 };
    try {
      await client.query("BEGIN");
      const existing = new Map(
        (
          await client.query<{ id: string; row_hash: string }>(`SELECT id, row_hash FROM ${t}`)
        ).rows.map((r) => [r.id, r.row_hash]),
      );
      for (const r of rows) {
        const hash = rowHash(r);
        const prev = existing.get(r.id);
        existing.delete(r.id);
        if (prev === hash) {
          stats.unchanged++;
          continue;
        }
        await client.query(
          `INSERT INTO ${t} (id, doc_path, embedding, row_hash) VALUES ($1, $2, $3::vector, $4)
           ON CONFLICT (id) DO UPDATE
             SET doc_path = EXCLUDED.doc_path, embedding = EXCLUDED.embedding, row_hash = EXCLUDED.row_hash`,
          [r.id, r.docPath, toVector(r.vector), hash],
        );
        if (prev === undefined) stats.inserted++;
        else stats.updated++;
      }
      if (existing.size) {
        await client.query(`DELETE FROM ${t} WHERE id = ANY($1::text[])`, [[...existing.keys()]]);
        stats.deleted = existing.size;
      }
      await client.query("COMMIT");
      this.lastSync = stats;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async search(vector: number[], k: number): Promise<VectorHit[]> {
    await this.init();
    const { rows } = await this.pool.query<{ id: string; score: number }>(
      `SELECT id, 1 - (embedding <=> $1::vector) AS score
         FROM ${this.table}
        ORDER BY embedding <=> $1::vector
        LIMIT $2`,
      [toVector(vector), k],
    );
    return rows.map((r) => ({ id: r.id, score: Number(r.score) }));
  }

  async count(): Promise<number> {
    await this.init();
    const { rows } = await this.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM ${this.table}`,
    );
    return Number(rows[0]?.n ?? 0);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
