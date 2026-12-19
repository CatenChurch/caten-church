import { Hono } from 'hono';
import { getSettings, viewState, type AppContext, type AppEnv } from '../app';
import {
  CALENDAR_CACHE_SECONDS,
  fetchIcs,
  firstDate,
  groupByMonth,
  parseIcs,
  upcoming,
  weekday,
  whenLabel,
} from '../data/calendar';
import { formatDate } from '../format';
import { Page } from '../views/layout';

/** 年度行事曆：官網樣式的活動清單 `/calendar` 與訂閱用的 `/calendar.ics`。 */
export const calendar = new Hono<AppEnv>();

const crumb = { label: '行事曆', href: '/calendar' };

/** 給別人訂閱的網址一律用官網網域，不露出背後的 Google 日曆。 */
function feedUrls(c: AppContext) {
  const base = (c.env.SITE_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  const ics = `${base}/calendar.ics`;
  const webcal = ics.replace(/^https?:/, 'webcal:');
  return {
    ics,
    webcal,
    google: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(webcal)}`,
  };
}

calendar.get('/calendar', async (c) => {
  const s = await getSettings(c);
  if (!s.calendarIcsUrl) return c.notFound();

  const showPast = c.req.query('past') === '1';
  const today = formatDate(new Date().toISOString());
  const text = await fetchIcs(s.calendarIcsUrl);
  const all = text === null ? null : parseIcs(text);
  const events = all && (showPast ? all : upcoming(all, today));
  const feed = feedUrls(c);
  const description = '教會一年的主日、節期與團契活動';

  return c.html(
    <Page
      settings={s}
      view={viewState(c)}
      title="行事曆"
      description={description}
      active="calendar"
      breadcrumb={[crumb]}
      heading="行事曆"
      lead={description}
    >
      <div class="container" style="max-width: 860px">
        <section class="tile calendar-subscribe mb-5" aria-labelledby="subscribe-heading">
          <h2 id="subscribe-heading">
            <i class="bi bi-calendar-plus me-2" aria-hidden="true"></i>加到我的日曆
          </h2>
          <p class="muted">訂閱一次就好，教會更新活動時，手機和電腦上的日曆會自動跟著更新。</p>
          <div class="calendar-subscribe-actions">
            <a class="btn btn-primary" href={feed.google} target="_blank" rel="noopener">
              <i class="bi bi-google me-1" aria-hidden="true"></i>Google 日曆／Android
            </a>
            <a class="btn btn-outline-primary" href={feed.webcal}>
              <i class="bi bi-apple me-1" aria-hidden="true"></i>iPhone／Mac
            </a>
          </div>
          <label class="form-label small muted mt-3 mb-1" for="calendar-feed">
            其他日曆程式：複製這個訂閱網址
          </label>
          <input
            id="calendar-feed"
            class="form-control tabular-nums"
            type="text"
            value={feed.ics}
            readonly
          />
        </section>

        {events === null ? (
          <div class="empty-state" role="status">
            <i class="bi bi-cloud-slash"></i>
            暫時讀不到行事曆，請稍後再試。
          </div>
        ) : events.length === 0 ? (
          <div class="empty-state">
            <i class="bi bi-calendar"></i>
            {showPast ? '行事曆裡還沒有活動' : '接下來沒有排定的活動'}
          </div>
        ) : (
          groupByMonth(events).map((group) => (
            <section class="mb-5">
              <h2 class="section-title tabular-nums">
                {group.year} 年 {group.month} 月
              </h2>
              <ul class="calendar-list">
                {group.events.map((event) => {
                  const date = firstDate(event);
                  return (
                    <li class="calendar-item">
                      <div class="date-badge" aria-hidden="true">
                        <span class="m">{group.month} 月</span>
                        <span class="d">{Number(date.slice(8))}</span>
                        <span class="y">週{weekday(date)}</span>
                      </div>
                      <div class="body">
                        <div class="title">{event.title}</div>
                        <div class="meta">
                          <span class="visually-hidden">
                            {group.month} 月 {Number(date.slice(8))} 日 週{weekday(date)}，
                          </span>
                          {whenLabel(event)}
                          {event.location && (
                            <>
                              <span aria-hidden="true"> · </span>
                              {event.location}
                            </>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}

        {events !== null && (
          <p class="text-center">
            {showPast ? (
              <a href="/calendar">只看接下來的活動</a>
            ) : (
              <a href="/calendar?past=1">也顯示已經過去的活動</a>
            )}
          </p>
        )}
      </div>
    </Page>,
  );
});

calendar.get('/calendar.ics', async (c) => {
  const s = await getSettings(c);
  if (!s.calendarIcsUrl) return c.notFound();
  const text = await fetchIcs(s.calendarIcsUrl);
  if (text === null) return c.text('暫時讀不到行事曆，請稍後再試。', 502);
  return c.body(text, 200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': 'inline; filename="caten-church.ics"',
    'Cache-Control': `public, max-age=${CALENDAR_CACHE_SECONDS}`,
  });
});
