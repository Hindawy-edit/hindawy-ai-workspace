export async function all<T = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const stmt = db.prepare(sql);
  const bound = params.length ? stmt.bind(...(params as never[])) : stmt;
  const res = await bound.all<T>();
  return res.results ?? [];
}

export async function first<T = Record<string, unknown>>(
  db: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T | null> {
  const rows = await all<T>(db, sql, ...params);
  return rows.length ? rows[0] : null;
}

export async function run(db: D1Database, sql: string, ...params: unknown[]): Promise<D1Result> {
  const stmt = db.prepare(sql);
  return params.length ? stmt.bind(...(params as never[])).run() : stmt.run();
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value !== "string") return value as T;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function parseJsonArray(value: unknown): string[] {
  const parsed = parseJson<unknown>(value, []);
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

export function bool(value: unknown): boolean {
  return value === 1 || value === true || value === "1";
}

/** Cursor pagination helper: `cursor` is the ISO timestamp of the last seen row. */
export function cursorClause(cursor: string | null, column = "created_at"): { sql: string; params: string[] } {
  if (!cursor) return { sql: "", params: [] };
  return { sql: ` AND ${column} < ?`, params: [cursor] };
}
