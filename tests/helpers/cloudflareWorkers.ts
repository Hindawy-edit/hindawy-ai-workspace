/** Test stub for the `cloudflare:workers` runtime module, aliased in vitest.config.ts. */
export class WorkflowEntrypoint<Env = unknown> {
  readonly ctx: unknown;
  readonly env: Env;
  constructor(ctx: unknown, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
  async run(_event: unknown, _step: unknown): Promise<unknown> {
    throw new Error("not implemented in tests");
  }
}

export interface WorkflowStep {
  do<T>(name: string, fn: () => Promise<T>): Promise<T>;
  sleep(name: string, duration: number | string): Promise<void>;
  sleepUntil(name: string, timestamp: number | Date): Promise<void>;
}

export type WorkflowEvent<T> = { payload: T; timestamp: Date; instanceId: string; workflowId: string };
