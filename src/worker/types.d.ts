declare module "cloudflare:workers" {
  export interface WorkflowStep {
    do<T>(
      name: string,
      callback: () => Promise<T>,
      config?: { retries?: { limit: number; delay: string; backoff?: string }; timeout?: string },
    ): Promise<T>;
    sleep(name: string, duration: string | number): Promise<void>;
  }
  export interface WorkflowEvent<T> {
    payload: T;
    timestamp: Date;
    instanceId: string;
  }
  export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
    protected ctx: unknown;
    protected env: Env;
    run(event: WorkflowEvent<Params>, step: WorkflowStep): Promise<unknown>;
  }
}
