import type { Context } from "hono";
import { ZodError } from "zod";

export class ApiError extends Error {
  code: string;
  status: number;
  retriable: boolean;
  details?: unknown;

  constructor(code: string, message: string, status = 400, retriable = false, details?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.retriable = retriable;
    this.details = details;
  }

  static notFound(what: string): ApiError {
    return new ApiError("not_found", `${what} not found`, 404);
  }
  static unauthorized(message = "Authentication required"): ApiError {
    return new ApiError("unauthorized", message, 401);
  }
  static forbidden(message = "Not allowed"): ApiError {
    return new ApiError("forbidden", message, 403);
  }
  static conflict(code: string, message: string): ApiError {
    return new ApiError(code, message, 409);
  }
  static quota(message: string, details?: unknown): ApiError {
    return new ApiError("quota_exhausted", message, 429, true, details);
  }
  static notConfigured(secretName: string, message: string): ApiError {
    return new ApiError("provider_not_configured", message, 409, false, { secret: secretName });
  }
}

export function errorBody(err: ApiError, requestId: string) {
  return {
    error: { code: err.code, message: err.message, request_id: requestId, retriable: err.retriable },
  };
}

export function onError(err: Error, c: Context) {
  const requestId = (c.get("requestId") as string) ?? "unknown";
  if (err instanceof ApiError) {
    return c.json(errorBody(err, requestId), err.status as 400);
  }
  if (err instanceof ZodError) {
    const issues = err.issues.map((issue) => (issue.path.join(".") || "body") + ": " + issue.message);
    const invalid = new ApiError("validation_error", issues.join("; "), 400, false, { issues });
    return c.json(errorBody(invalid, requestId), 400);
  }
  console.error(JSON.stringify({ level: "error", request_id: requestId, message: err.message, stack: err.stack }));
  return c.json(
    errorBody(new ApiError("internal_error", "Unexpected server error", 500, true), requestId),
    500,
  );
}
