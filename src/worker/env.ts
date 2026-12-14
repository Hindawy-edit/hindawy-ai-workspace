export interface WorkflowBinding {
  create(options: { id?: string; params?: unknown }): Promise<unknown>;
  get(id: string): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
  /** Present only when the FILES (R2) binding exists. */
  FILES?: R2Bucket;
  /** Present only when the UPLOADS (Workers KV) binding exists. Used when R2 is not bound. */
  UPLOADS?: KVNamespace;
  ASSETS: Fetcher;
  RUN_ROOM: DurableObjectNamespace;
  RUN_WORKFLOW: WorkflowBinding;

  ENVIRONMENT: string;
  AUTH_MODE: string;
  PROVIDER_MODE: string;
  FREE_ONLY: string;
  HYDROGEN_ENABLED?: string;
  MAX_HYDROGEN_CALLS_PER_RUN?: string;
  APP_NAME: string;
  ORCHESTRATOR?: string;
  /** Owner passcode for AUTH_MODE=passcode. Secret; never logged, never echoed. */
  OWNER_PASSCODE?: string;
  /** Extra secret mixed into the session HMAC. Optional; the passcode is used when absent. */
  SESSION_SECRET?: string;

  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL?: string;

  OPENROUTER_API_KEY?: string;
  OPENROUTER_BASE_URL?: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  GROQ_BASE_URL?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  NVIDIA_API_KEY?: string;
  NVIDIA_BASE_URL?: string;
  TAVILY_API_KEY?: string;
  /** Z.ai (Zhipu) GLM endpoints. Free Flash entitlement is per account; never assumed. */
  ZAI_API_KEY?: string;
  ZAI_BASE_URL?: string;
  /** BigModel / Zhipu open platform. Left unverified until the account proves access. */
  BIGMODEL_API_KEY?: string;
  BIGMODEL_BASE_URL?: string;
  /** FreeModel reseller gateway. One key, one shared free account pool for all its endpoints. */
  FREEMODEL_API_KEY?: string;
  FREEMODEL_BASE_URL?: string;
}

export interface Identity {
  email: string;
  subject: string;
  source: "access" | "dev" | "passcode";
}

export type AppEnv = {
  Bindings: Env;
  Variables: { identity: Identity; requestId: string };
};
