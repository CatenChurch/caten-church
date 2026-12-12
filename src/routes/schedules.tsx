import { Hono } from 'hono';
import { raw } from 'hono/html';
import { getSettings, viewState, type AppEnv } from '../app';
import { loadPublicSchedule, resolveScheduleActor, taipeiTodayYmd } from '../data/schedules';
import { Page } from '../views/layout';

/** Public service schedule pages (`/schedules`) and the workbench shell (`/schedules/manage`). */
export const schedules = new Hono<AppEnv>();

schedules.get('/', async (c) => {
  const rawYear = Number(c.req.query('year'));
  const rawQuarter = Number(c.req.query('q'));
  const requestedYear =
    Number.isInteger(rawYear) && rawYear >= 2000 && rawYear <= 2100 ? rawYear : undefined;

  const [s, data, actor] = await Promise.all([
    getSettings(c),
    loadPublicSchedule(c.env.DB, requestedYear),
    resolveScheduleActor(c.env.DB, c.get('user')),
  ]);

  const today = taipeiTodayYmd();
  const currentYear = Number(today.slice(0, 4));
  const currentQuarter = Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1;
  const quarter =
    Number.isInteger(rawQuarter) && rawQuarter >= 1 && rawQuarter <= 4
      ? rawQuarter
      : data && data.year === currentYear
        ? currentQuarter
        : 1;

  const upcoming = data?.services.find((svc) => svc.date >= today) ?? null;
  const badges = (svc: { name: string; tags: string[] }) => [
    ...(svc.name ? [svc.name] : []),
    ...svc.tags,
  ];
  const rows = data?.services.filter((svc) => svc.quarter === quarter) ?? [];

  return c.html(
    <Page
      settings={s}
      view={viewState(c)}
      title="服事表"
      active="schedules"
      breadcrumb={[{ label: '服事表', href: '/schedules' }]}
      heading="主日服事表"
      lead={data ? `${data.year} 年各季主日服事安排` : '查詢教會主日各項服事同工安排'}
    >
      <div class="container">
        <div class="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-4">
          <div class="d-flex flex-wrap align-items-center gap-2">
            {data && data.years.length > 1 && (
              <div class="btn-group" role="group" aria-label="年份">
                {data.years.map((y) => (
                  <a
                    class={`btn btn-sm ${y === data.year ? 'btn-primary' : 'btn-outline-primary'}`}
                    href={`/schedules?year=${y}`}
                  >
                    {y} 年
                  </a>
                ))}
              </div>
            )}
            {data && (
              <div class="btn-group" role="group" aria-label="季度">
                {[1, 2, 3, 4].map((q) => (
                  <a
                    class={`btn btn-sm ${q === quarter ? 'btn-primary' : 'btn-outline-primary'}`}
                    href={`/schedules?year=${data.year}&q=${q}`}
                    aria-current={q === quarter ? 'page' : undefined}
                  >
                    第 {q} 季
                  </a>
                ))}
              </div>
            )}
          </div>
          <div class="d-flex flex-wrap gap-2">
            {c.get('user') && (
              <a class="btn btn-sm btn-outline-secondary" href="/account/schedules">
                <i class="bi bi-calendar-check me-1"></i>我的服事
              </a>
            )}
            {actor && (
              <a class="btn btn-sm btn-primary" href="/schedules/manage">
                <i class="bi bi-sliders me-1"></i>進入排班工作台
              </a>
            )}
          </div>
        </div>

        {!data ? (
          <div class="card p-4 text-center">
            <p class="text-muted mb-2">目前尚未發布服事表資料。</p>
            {actor && (
              <div>
                <a class="btn btn-primary btn-sm" href="/schedules/manage">
                  前往排班工作台建立年度資料
                </a>
              </div>
            )}
          </div>
        ) : (
          <>
            {upcoming && (
              <div class="card mb-4 border-primary-subtle">
                <div class="card-body">
                  <div class="d-flex flex-wrap align-items-baseline justify-content-between gap-2 mb-2">
                    <h2 class="h5 mb-0">
                      <i class="bi bi-calendar-event me-2 text-primary"></i>
                      {upcoming.extra ? '近期聚會' : '近期主日'}：{upcoming.label}
                      {badges(upcoming).length ? `（${badges(upcoming).join('、')}）` : ''}
                    </h2>
                    <span class="badge text-bg-light">第 {upcoming.quarter} 季</span>
                  </div>
                  <div class="row row-cols-2 row-cols-sm-3 row-cols-md-4 g-2">
                    {data.roles.map((role) => (
                      <div class="col">
                        <div class="border rounded p-2 h-100 bg-body-tertiary">
                          <div class="small text-muted">{role}</div>
                          <div class="fw-medium">{upcoming.cells[role]?.join('、') || '—'}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div class="table-responsive card">
              <table class="table table-hover align-middle mb-0">
                <thead class="table-light">
                  <tr>
                    <th scope="col" class="text-nowrap">
                      日期
                    </th>
                    {data.roles.map((role) => (
                      <th scope="col" class="text-nowrap">
                        {role}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 ? (
                    <tr>
                      <td colspan={data.roles.length + 1} class="text-center text-muted py-4">
                        這一季目前沒有聚會資料。
                      </td>
                    </tr>
                  ) : (
                    rows.map((svc) => (
                      <tr class={svc.date === upcoming?.date ? 'table-warning' : undefined}>
                        <th scope="row" class="text-nowrap">
                          {svc.label}
                          {badges(svc).map((b) => (
                            <span class="badge text-bg-secondary ms-1 fw-normal">{b}</span>
                          ))}
                        </th>
                        {data.roles.map((role) => (
                          <td class="text-nowrap">{svc.cells[role]?.join('、') || ''}</td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Page>,
  );
});

schedules.get('/manage', async (c) => {
  const user = c.get('user');
  if (!user) {
    return c.redirect('/login?next=%2Fschedules%2Fmanage');
  }
  const actor = await resolveScheduleActor(c.env.DB, user);
  if (!actor) {
    const s = await getSettings(c);
    c.status(403);
    return c.html(
      <Page
        settings={s}
        view={viewState(c)}
        title="排服事表工作台"
        active="schedules"
        breadcrumb={[
          { label: '服事表', href: '/schedules' },
          { label: '排班工作台', href: '/schedules/manage' },
        ]}
        heading="尚無排班工作台權限"
        lead="這個工作台僅開放給教會管理員與受邀的排班負責人使用"
      >
        <div class="container">
          <div class="card p-4">
            <p class="mb-3">
              你目前的登入帳號（<code>{user.email ?? '未提供 email'}</code>
              ）尚未在排班成員名單中。若你需要協助排班，請洽教會管理員邀請。
            </p>
            <div>
              <a class="btn btn-primary" href="/schedules">
                返回公開服事表
              </a>
            </div>
          </div>
        </div>
      </Page>,
    );
  }

  // Authorized workbench shell: static assets live under /schedules/assets/* (zero Worker CPU).
  return c.html(
    <html lang="zh-Hant-TW">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>茄典教會服事表｜排班工作台</title>
        <meta name="theme-color" content="#9c3d2e" />
        <link rel="icon" type="image/png" href="/brand.png" />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;700&family=Noto+Serif+TC:wght@600;700&display=swap"
        />
        <script>
          {raw(
            'try { var t = localStorage.getItem("service-schedule-theme"); if (t === "light" || t === "dark") document.documentElement.dataset.theme = t; } catch (e) {}',
          )}
        </script>
        <meta name="color-scheme" content="light dark" />
        <link rel="stylesheet" href="/schedules/style.css" />
        <script type="module" src="/schedules/assets/app.js"></script>
      </head>
      <body>
        <div id="app">
          <p class="muted" style="padding:16px">
            載入中…
          </p>
        </div>
      </body>
    </html>,
  );
});
