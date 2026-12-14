/**
 * Minimal fake D1 used by unit tests. A handler receives the SQL and bound params and
 * returns rows (array), a single row (object) or undefined. Nothing here touches the
 * network or the Workers runtime.
 */
export type FakeHandler = (sql: string, params: unknown[]) => unknown;

interface FakeStatement {
  _params: unknown[];
  bind(...params: unknown[]): FakeStatement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean; results: unknown[] }>;
}

export function fakeDb(handler: FakeHandler) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const db = {
    prepare(sql: string): FakeStatement {
      const stmt: FakeStatement = {
        _params: [],
        bind(...params: unknown[]) {
          stmt._params = params;
          return stmt;
        },
        async first<T>() {
          calls.push({ sql, params: stmt._params });
          const out = handler(sql, stmt._params);
          if (Array.isArray(out)) return ((out[0] ?? null) as T) ?? null;
          return (out as T) ?? null;
        },
        async all<T>() {
          calls.push({ sql, params: stmt._params });
          const out = handler(sql, stmt._params);
          if (Array.isArray(out)) return { results: out as T[] };
          return { results: out ? [out as T] : [] };
        },
        async run() {
          calls.push({ sql, params: stmt._params });
          const out = handler(sql, stmt._params) as { changes?: number } | undefined;
          const changes = out && typeof out === "object" && "changes" in out ? Number(out.changes) : 0;
          return { success: true, results: [], meta: { changes } };
        },
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, calls };
}
