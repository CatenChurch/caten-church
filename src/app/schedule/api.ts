// 工作台呼叫 /api/schedules/* 的小工具。錯誤一律丟 ApiError，409 代表別人同時改過。
import { isRecord } from './dom';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/schedules${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const obj = isRecord(data) ? data : {};
    const msg = typeof obj.error === 'string' ? obj.error : `出錯了（${res.status}）`;
    throw new ApiError(res.status, msg, obj);
  }
  return data as T;
}
