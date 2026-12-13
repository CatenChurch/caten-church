// 後台「Google 行事曆」：用教會的 Google 帳號授權一次，服事邀請就從那個帳號寄出。
import { decodeIdToken, generateCodeVerifier, generateState, Google } from 'arctic';
import { drizzle } from 'drizzle-orm/d1';
import type { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { setFlash, type AppContext, type AppEnv } from '../app';
import { calendarAuth } from '../data/schedule-calendar';
import { parseIdTokenClaims } from '../auth/providers';
import { googleCalendarAuth } from '../db/schema';
import { formatDateTime } from '../format';
import { CALENDAR_SCOPE } from '../schedule-calendar/google';

type AdminPage = (
  c: AppContext,
  props: {
    title: string;
    crumbs?: { label: string; href: string }[];
    children: Child;
    status?: 200 | 422;
  },
) => Promise<Response>;

const crumb = { label: 'Google 行事曆', href: '/admin/calendar' };
const COOKIE_PATH = '/admin/calendar';
const COOKIES = ['gcal_state', 'gcal_code_verifier'];
/** 建議用教會帳號授權，交接時不會卡在個人帳號。 */
const CHURCH_ACCOUNT = 'catenforjesus@gmail.com';

const redirectUri = (c: AppContext) => new URL('/admin/calendar/callback', c.req.url).toString();

function googleClient(c: AppContext) {
  const { GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret } = c.env;
  return id && secret ? new Google(id, secret, redirectUri(c)) : null;
}

export function registerCalendarRoutes(admin: Hono<AppEnv>, adminPage: AdminPage) {
  admin.get('/calendar', async (c) => {
    const auth = await calendarAuth(c.env.DB);
    const configured = googleClient(c) !== null;
    return adminPage(c, {
      title: 'Google 行事曆',
      crumbs: [crumb],
      children: (
        <div class="row justify-content-center">
          <div class="col-lg-8">
            <p>
              連結教會的 Google
              帳號後，排班者在服事表工作台按「發送到行事曆」，就會用這個帳號邀請當天服事的同工。
              同工會收到 Google 行事曆邀請，前一天下午 5 點提醒，看不到其他受邀的人。
            </p>
            {!configured ? (
              <div class="alert alert-warning">
                還沒設定 Google 登入（GOOGLE_CLIENT_ID／GOOGLE_CLIENT_SECRET），沒辦法連結。
              </div>
            ) : auth ? (
              <div class="card">
                <div class="card-body">
                  <p class="mb-1">
                    已連結 <strong>{auth.email}</strong>
                  </p>
                  <p class="text-muted small mb-3">連結時間：{formatDateTime(auth.connectedAt)}</p>
                  <div class="d-flex gap-2">
                    <a class="btn btn-outline-primary" href="/admin/calendar/connect">
                      重新連結
                    </a>
                    <form method="post" action="/admin/calendar/disconnect">
                      <button class="btn btn-outline-danger" type="submit">
                        取消連結
                      </button>
                    </form>
                  </div>
                </div>
              </div>
            ) : (
              <a class="btn btn-primary" href="/admin/calendar/connect">
                <i class="bi bi-google me-1"></i>用教會 Google 帳號連結
              </a>
            )}
            <ul class="text-muted small mt-4">
              <li>
                請用 {CHURCH_ACCOUNT}{' '}
                登入並同意「查看及編輯所有日曆中的活動」，邀請才會由教會帳號寄出。
              </li>
              <li>
                邀請寫進的行事曆和時間在「站台設定 → 服事邀請」調整；行事曆 ID 留空＝主要行事曆。
              </li>
              <li>
                同工要在會員資料填好跟服事表一樣的姓名，並用有 email 的帳號登入過，才收得到邀請。
              </li>
            </ul>
          </div>
        </div>
      ),
    });
  });

  admin.get('/calendar/connect', (c) => {
    const google = googleClient(c);
    if (!google) return c.notFound();
    const state = generateState();
    const codeVerifier = generateCodeVerifier();
    const cookie = {
      httpOnly: true,
      secure: new URL(c.req.url).protocol === 'https:',
      sameSite: 'Lax',
      path: COOKIE_PATH,
      maxAge: 10 * 60,
    } as const;
    setCookie(c, 'gcal_state', state, cookie);
    setCookie(c, 'gcal_code_verifier', codeVerifier, cookie);
    const url = google.createAuthorizationURL(state, codeVerifier, [
      'openid',
      'email',
      CALENDAR_SCOPE,
    ]);
    // 要拿到 refresh token：離線存取，而且每次都重新詢問同意
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    url.searchParams.set('login_hint', CHURCH_ACCOUNT);
    return c.redirect(url.toString());
  });

  admin.get('/calendar/callback', async (c) => {
    const google = googleClient(c);
    if (!google) return c.notFound();
    const state = getCookie(c, 'gcal_state');
    const codeVerifier = getCookie(c, 'gcal_code_verifier');
    for (const name of COOKIES) deleteCookie(c, name, { path: COOKIE_PATH });
    const code = c.req.query('code');
    if (!code || !state || !codeVerifier || c.req.query('state') !== state) {
      setFlash(c, 'alert', '連結逾時或已取消，請再試一次');
      return c.redirect('/admin/calendar');
    }
    try {
      const tokens = await google.validateAuthorizationCode(code, codeVerifier);
      if (tokens.hasScopes() && !tokens.scopes().includes(CALENDAR_SCOPE)) {
        setFlash(c, 'alert', '沒有勾選「查看及編輯所有日曆中的活動」，請重新連結並勾選');
        return c.redirect('/admin/calendar');
      }
      if (!tokens.hasRefreshToken()) {
        setFlash(c, 'alert', 'Google 沒有給長期授權，請重新連結一次');
        return c.redirect('/admin/calendar');
      }
      const claims = parseIdTokenClaims(decodeIdToken(tokens.idToken()));
      const row = {
        email: claims.email ?? '(未知帳號)',
        refreshToken: tokens.refreshToken(),
        connectedAt: new Date().toISOString(),
        connectedBy: c.get('user')!.id,
      };
      await drizzle(c.env.DB)
        .insert(googleCalendarAuth)
        .values({ id: 1, ...row })
        .onConflictDoUpdate({ target: googleCalendarAuth.id, set: row });
      setFlash(c, 'notice', `已連結 ${row.email} 的 Google 行事曆`);
    } catch (error) {
      console.error('calendar connect failed', error);
      setFlash(c, 'alert', '連結失敗，請再試一次');
    }
    return c.redirect('/admin/calendar');
  });

  admin.post('/calendar/disconnect', async (c) => {
    const auth = await calendarAuth(c.env.DB);
    if (auth) {
      // 順便撤銷授權；失敗也沒關係，本地已經不再使用
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: auth.refreshToken }),
      }).catch(() => undefined);
      await drizzle(c.env.DB).delete(googleCalendarAuth);
    }
    setFlash(c, 'notice', '已取消連結 Google 行事曆');
    return c.redirect('/admin/calendar');
  });
}
