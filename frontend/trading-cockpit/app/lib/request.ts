import { createJsonRequestHeaders } from "./trading-api.mjs";

export const API_BASE = (process.env.NEXT_PUBLIC_TRADE_API_URL ?? "").replace(/\/$/, "");

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "请求失败，请稍后重试";
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(`${API_BASE}${path}`, {
    cache: "no-store",
    ...init,
    signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    headers: createJsonRequestHeaders({ headers: init?.headers, method: init?.method }),
  });
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    const detail = problem?.detail ?? problem?.message ?? problem?.error;
    throw new ApiRequestError(
      response.status,
      `${response.status} ${typeof detail === "string" ? detail : response.statusText}`,
    );
  }
  return response.status === 204 ? (undefined as T) : (response.json() as Promise<T>);
}
