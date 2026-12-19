/** The subset of Cloudflare's D1Database we use. A node:sqlite shim implements the same surface,
 *  so one SQLite repo runs on Workers (D1) and on Node. */
export interface D1Result<T> { results: T[]; meta: { changes: number } }
export interface D1Stmt {
  bind(...values: unknown[]): D1Stmt;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result<unknown>>;
}
export interface D1Like {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<D1Result<unknown>[]>;
}
