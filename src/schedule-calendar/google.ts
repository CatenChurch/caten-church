// Google Calendar API through a service account, with nothing but fetch and WebCrypto.
// The service account only needs "Make changes to events" on the church's schedule calendar.

export interface CalendarEvent {
  summary: string;
  description: string;
  /** Always `confirmed`, so updating an event someone deleted by hand brings it back. */
  status: 'confirmed';
  start: { dateTime: string; timeZone: string } | { date: string };
  end: { dateTime: string; timeZone: string } | { date: string };
}

export interface CalendarClient {
  /** Returns the new event's id. */
  insert(event: CalendarEvent): Promise<string>;
  /** Returns false when the event no longer exists (deleted by hand in Google Calendar). */
  update(eventId: string, event: CalendarEvent): Promise<boolean>;
  /** Deleting an event that is already gone is fine. */
  remove(eventId: string): Promise<void>;
}

interface ServiceAccount {
  client_email: string;
  private_key: string;
}

const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

const b64url = (bytes: ArrayBuffer | Uint8Array) => {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const b64urlJson = (v: unknown) => b64url(new TextEncoder().encode(JSON.stringify(v)));

function pemToDer(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

export function parseServiceAccount(json: string): ServiceAccount {
  let sa: Partial<ServiceAccount>;
  try {
    sa = JSON.parse(json) as Partial<ServiceAccount>;
  } catch {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON 不是 JSON');
  }
  if (!sa.client_email || !sa.private_key)
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON 缺少 client_email 或 private_key');
  return { client_email: sa.client_email, private_key: sa.private_key };
}

/** Signs the service account's JWT and trades it for an access token. */
export async function serviceAccountToken(
  sa: ServiceAccount,
  fetchFn: typeof fetch = fetch,
  now = Date.now(),
): Promise<string> {
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64urlJson({ alg: 'RS256', typ: 'JWT' })}.${b64urlJson({
    iss: sa.client_email,
    scope: SCOPE,
    aud: TOKEN_URL,
    iat,
    exp: iat + 3600,
  })}`;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(unsigned),
  );
  const res = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${b64url(sig)}`,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    error_description?: string;
    error?: string;
  };
  if (!res.ok || !data.access_token)
    throw new Error(`Google 授權失敗：${data.error_description ?? data.error ?? res.status}`);
  return data.access_token;
}

/** `sa` may be the raw JSON key; a bad key surfaces as an error on the first call. */
export function googleCalendarClient(
  sa: ServiceAccount | string,
  calendarId: string,
  fetchFn: typeof fetch = fetch,
): CalendarClient {
  let token: Promise<string> | null = null;
  const base = `${API}/calendars/${encodeURIComponent(calendarId)}/events`;
  const call = async (method: string, url: string, body?: unknown) => {
    token ??= Promise.resolve().then(() =>
      serviceAccountToken(typeof sa === 'string' ? parseServiceAccount(sa) : sa, fetchFn),
    );
    return fetchFn(url, {
      method,
      headers: {
        Authorization: `Bearer ${await token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  };
  const fail = async (res: Response, what: string) => {
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    return new Error(`Google 行事曆${what}失敗（${res.status}）：${data.error?.message ?? ''}`);
  };
  return {
    async insert(event) {
      const res = await call('POST', base, event);
      if (!res.ok) throw await fail(res, '新增活動');
      return ((await res.json()) as { id: string }).id;
    },
    async update(eventId, event) {
      const res = await call('PUT', `${base}/${encodeURIComponent(eventId)}`, event);
      if (res.status === 404 || res.status === 410) return false;
      if (!res.ok) throw await fail(res, '更新活動');
      await res.body?.cancel();
      return true;
    },
    async remove(eventId) {
      const res = await call('DELETE', `${base}/${encodeURIComponent(eventId)}`);
      if (res.status === 404 || res.status === 410) return;
      if (!res.ok) throw await fail(res, '刪除活動');
      await res.body?.cancel();
    },
  };
}
