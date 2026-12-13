// Google Calendar API with the church Google account's OAuth refresh token (fetch only).
// A service account can't invite guests on a consumer Gmail account, so the church account
// itself authorises the site once from the admin pages, and events go out as its invitations.

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3';

export interface CalendarEvent {
  summary: string;
  description: string;
  location?: string;
  /** Always `confirmed`, so updating an event someone deleted by hand brings it back. */
  status: 'confirmed';
  start: { dateTime: string; timeZone: string } | { date: string };
  end: { dateTime: string; timeZone: string } | { date: string };
  attendees: Array<{ email: string }>;
  /** Guests don't see who else is invited, like the invitations sent by hand before. */
  guestsCanSeeOtherGuests: false;
  guestsCanInviteOthers: false;
  reminders: {
    useDefault: false;
    overrides: Array<{ method: 'popup' | 'email'; minutes: number }>;
  };
}

export interface CalendarClient {
  /** Returns the new event's id. Guests get an invitation. */
  insert(event: CalendarEvent): Promise<string>;
  /** Returns false when the event no longer exists. Guests are told about the change. */
  update(eventId: string, event: CalendarEvent): Promise<boolean>;
  /** Deleting an event that is already gone is fine. Guests are told it was cancelled. */
  remove(eventId: string): Promise<void>;
}

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

/** Trades the stored refresh token for an access token. */
export async function refreshAccessToken(
  oauth: OAuthClient,
  refreshToken: string,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchFn(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: oauth.clientId,
      client_secret: oauth.clientSecret,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    const hint =
      data.error === 'invalid_grant' ? '（授權已失效，請到後台重新連結 Google 行事曆）' : '';
    throw new Error(
      `Google 授權失敗：${data.error_description ?? data.error ?? res.status}${hint}`,
    );
  }
  return data.access_token;
}

export function googleCalendarClient(
  oauth: OAuthClient,
  refreshToken: string,
  calendarId: string,
  fetchFn: typeof fetch = fetch,
): CalendarClient {
  let token: Promise<string> | null = null;
  const base = `${API}/calendars/${encodeURIComponent(calendarId)}/events`;
  const call = async (method: string, url: string, body?: unknown) => {
    token ??= refreshAccessToken(oauth, refreshToken, fetchFn);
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
  const q = '?sendUpdates=all';
  return {
    async insert(event) {
      const res = await call('POST', base + q, event);
      if (!res.ok) throw await fail(res, '新增活動');
      return ((await res.json()) as { id: string }).id;
    },
    async update(eventId, event) {
      const res = await call('PUT', `${base}/${encodeURIComponent(eventId)}${q}`, event);
      if (res.status === 404 || res.status === 410) return false;
      if (!res.ok) throw await fail(res, '更新活動');
      await res.body?.cancel();
      return true;
    },
    async remove(eventId) {
      const res = await call('DELETE', `${base}/${encodeURIComponent(eventId)}${q}`);
      if (res.status === 404 || res.status === 410) return;
      if (!res.ok) throw await fail(res, '刪除活動');
      await res.body?.cancel();
    },
  };
}
