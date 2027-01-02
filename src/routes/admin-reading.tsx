import type { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { getSettings, requireAdmin, setFlash, type AppContext, type AppEnv } from '../app';
import { completionOf, listAllReaders, readersCsv } from '../data/reading';
import { findPlan, listPlans, saveDay, savePlan, setReadingYear } from '../data/reading-plans';
import { formatDate, formatDateTime, parseId } from '../format';
import { normalizeReading, parsePlan } from '../reading/import';
import { dateOfDay, dayOfPlan, daysInYear, missingChapters, type Plan } from '../reading/plan';
import { countRead, GOAL_LABELS, missedDays } from '../reading/progress';

type AdminPage = (
  c: AppContext,
  props: {
    title: string;
    crumbs?: { label: string; href: string }[];
    children: Child;
    status?: 200 | 422;
  },
) => Promise<Response>;

const readingCrumb = { label: '讀經計畫', href: '/admin/reading' };
const planCrumb = (year: number) => ({ label: `${year} 進度表`, href: `/admin/reading/${year}` });

const MAX_ERRORS = 20;
const thisYear = () => Number(formatDate(new Date().toISOString()).slice(0, 4));
const isPlanYear = (year: number | null): year is number =>
  year !== null && year >= 2000 && year <= 2100;

const dayLabel = (year: number, day: number) => {
  const { month, date, weekday } = dateOfDay(year, day);
  return `${month}/${date}（${weekday}）`;
};

function ImportForm(props: { year: string; text: string; errors: string[] }) {
  const hidden = props.errors.length - MAX_ERRORS;
  return (
    <form method="post" action="/admin/reading/import">
      {props.errors.length > 0 && (
        <div class="alert alert-danger" role="alert">
          <p class="mb-1">沒有儲存，請先修正：</p>
          <ul class="mb-0">
            {props.errors.slice(0, MAX_ERRORS).map((error) => (
              <li>{error}</li>
            ))}
            {hidden > 0 && <li>還有 {hidden} 個問題</li>}
          </ul>
        </div>
      )}
      <div class="mb-3">
        <label class="form-label" for="year">
          年份（西元）
        </label>
        <input
          class="form-control"
          id="year"
          name="year"
          inputmode="numeric"
          value={props.year}
          required
        />
      </div>
      <div class="mb-3">
        <label class="form-label" for="text">
          進度表
        </label>
        <textarea class="form-control" id="text" name="text" rows={12} required>
          {props.text}
        </textarea>
        <div class="form-text">
          {
            '在 Word 或 Excel 選取整張進度表，複製後貼在這裡。每天一列，要有舊約、新約兩欄；第幾天、星期、□ 等欄位可以留著，會自動略過。經文照原本的縮寫就好，例如「創一 1〜二 25」「詩七〜十篇」。已經有這一年的進度表時會整份換掉，會友打的勾不受影響。'
          }
        </div>
      </div>
      <button type="submit" class="btn btn-purple">
        檢查並儲存
      </button>
    </form>
  );
}

interface DayForm {
  ot: string;
  nt: string;
}

function DayFormView(props: { year: number; day: number; values: DayForm; errors: string[] }) {
  return (
    <form method="post" action={`/admin/reading/${props.year}/days/${props.day}`}>
      {props.errors.map((error) => (
        <div class="alert alert-danger" role="alert">
          {error}
        </div>
      ))}
      <div class="mb-3">
        <label class="form-label" for="ot">
          舊約
        </label>
        <input class="form-control" id="ot" name="ot" value={props.values.ot} required />
      </div>
      <div class="mb-3">
        <label class="form-label" for="nt">
          新約
        </label>
        <input class="form-control" id="nt" name="nt" value={props.values.nt} required />
        <div class="form-text">
          寫法例如「創世記 1:1–2:25」或「創一 1〜二 25」。改經文不會動到會友已經打的勾。
        </div>
      </div>
      <button type="submit" class="btn btn-purple">
        儲存
      </button>
    </form>
  );
}

export function registerReadingRoutes(admin: Hono<AppEnv>, adminPage: AdminPage) {
  const load = async (c: AppContext): Promise<Plan | undefined> => {
    const year = parseId(c.req.param('year'));
    return isPlanYear(year) ? findPlan(c.env.DB, year) : undefined;
  };
  const loadDay = async (c: AppContext) => {
    const plan = await load(c);
    const day = parseId(c.req.param('day'));
    const reading = plan && day !== null ? plan.readings[day - 1] : undefined;
    return plan && day !== null && reading ? { plan, day, reading } : undefined;
  };

  admin.get('/reading', async (c) => {
    const [s, plans] = await Promise.all([getSettings(c), listPlans(c.env.DB)]);
    return adminPage(c, {
      title: '讀經計畫',
      crumbs: [readingCrumb],
      children: (
        <>
          <div class="d-flex flex-wrap gap-2 mb-3">
            <a class="btn btn-purple" href="/admin/reading/import">
              <i class="bi bi-plus-lg me-1"></i>匯入進度表
            </a>
            {s.readingYear && (
              <a class="btn btn-outline-primary" href="/reading" target="_blank" rel="noopener">
                看公開頁面
              </a>
            )}
          </div>
          <div class="alert alert-light small">
            {
              '一次開放一年。開放後選單會出現「讀經」，會友可以加入、打勾；關閉後頁面會隱藏，已經打的勾都會留著。'
            }
          </div>
          <div class="table-responsive">
            <table class="table align-middle">
              <thead class="table-light">
                <tr>
                  <th>年份</th>
                  <th>狀態</th>
                  <th>參加人數</th>
                  <th>進度表更新</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {plans.map((plan) => {
                  const isOpen = s.readingYear === String(plan.year);
                  return (
                    <tr>
                      <td class="tabular-nums">{plan.year}</td>
                      <td>
                        {isOpen ? (
                          <span class="badge text-bg-success">開放中</span>
                        ) : (
                          <span class="badge text-bg-secondary">未開放</span>
                        )}
                      </td>
                      <td class="tabular-nums">{plan.readers}</td>
                      <td class="tabular-nums text-nowrap">{formatDateTime(plan.updatedAt)}</td>
                      <td class="text-nowrap">
                        <form
                          method="post"
                          action={`/admin/reading/${plan.year}/${isOpen ? 'close' : 'open'}`}
                          class="d-inline"
                        >
                          <button type="submit" class="btn btn-sm btn-outline-secondary me-1">
                            {isOpen ? '關閉' : '開放'}
                          </button>
                        </form>
                        <a
                          class="btn btn-sm btn-outline-primary me-1"
                          href={`/admin/reading/${plan.year}`}
                        >
                          進度表
                        </a>
                        <a
                          class="btn btn-sm btn-outline-primary"
                          href={`/admin/reading/${plan.year}/readers`}
                        >
                          參加者
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ),
    });
  });

  const importPage = (
    c: AppContext,
    props: { year: string; text: string; errors: string[]; status?: 422 },
  ) =>
    adminPage(c, {
      title: '匯入進度表',
      crumbs: [readingCrumb, { label: '匯入', href: '/admin/reading/import' }],
      status: props.status ?? 200,
      children: <ImportForm year={props.year} text={props.text} errors={props.errors} />,
    });

  admin.get('/reading/import', (c) => {
    const year = parseId(c.req.query('year'));
    return importPage(c, {
      year: String(isPlanYear(year) ? year : thisYear() + 1),
      text: '',
      errors: [],
    });
  });

  admin.post('/reading/import', async (c) => {
    const form = await c.req.parseBody();
    const str = (key: string) => (typeof form[key] === 'string' ? form[key].trim() : '');
    const text = str('text');
    const year = parseId(str('year'));
    if (!isPlanYear(year)) {
      const errors = ['年份要寫西元，例如 2028'];
      return importPage(c, { year: str('year'), text, errors, status: 422 });
    }
    const result = parsePlan(text, year);
    if (!result.ok) {
      return importPage(c, { year: String(year), text, errors: result.errors, status: 422 });
    }
    const userId = requireAdmin(c).id;
    await savePlan(c.env.DB, { year, readings: result.readings, userId });
    setFlash(c, 'notice', `已儲存 ${year} 年進度表，共 ${daysInYear(year)} 天`);
    return c.redirect(`/admin/reading/${year}`);
  });

  async function setPlanOpen(
    c: AppContext,
    nextFor: (year: string, current: string) => string,
    verb: '開放' | '關閉',
  ) {
    const plan = await load(c);
    if (!plan) return c.notFound();
    const { readingYear: current } = await getSettings(c);
    const year = String(plan.year);
    await setReadingYear(c.env.DB, {
      current,
      next: nextFor(year, current),
      userId: requireAdmin(c).id,
    });
    setFlash(c, 'notice', `${year} 讀經計畫已${verb}`);
    return c.redirect('/admin/reading');
  }

  admin.post('/reading/:year/open', (c) => setPlanOpen(c, (year) => year, '開放'));
  // Closing a year that is no longer the open one must not close the current one
  admin.post('/reading/:year/close', (c) =>
    setPlanOpen(c, (year, current) => (current === year ? '' : current), '關閉'),
  );

  admin.get('/reading/:year', async (c) => {
    const plan = await load(c);
    if (!plan) return c.notFound();
    const missing = missingChapters(plan);
    return adminPage(c, {
      title: `${plan.year} 進度表`,
      crumbs: [readingCrumb, planCrumb(plan.year)],
      children: (
        <>
          <a class="btn btn-outline-primary mb-3" href={`/admin/reading/import?year=${plan.year}`}>
            重新匯入整份
          </a>
          {missing.length > 0 ? (
            <div class="alert alert-warning">
              有 {missing.length} 章沒有排到：{missing.slice(0, 30).join('、')}
              {missing.length > 30 && '…'}
            </div>
          ) : (
            <div class="alert alert-light small">
              聖經每一章都有排到。這裡只檢查到「章」，一章裡漏了幾節要靠人工核對。
            </div>
          )}
          <div class="table-responsive">
            <table class="table table-sm align-middle">
              <thead class="table-light">
                <tr>
                  <th>天</th>
                  <th>日期</th>
                  <th>舊約</th>
                  <th>新約</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {plan.readings.map(([ot, nt], i) => (
                  <tr>
                    <td class="tabular-nums">{i + 1}</td>
                    <td class="tabular-nums text-nowrap">{dayLabel(plan.year, i + 1)}</td>
                    <td>{ot}</td>
                    <td>{nt}</td>
                    <td>
                      <a
                        href={`/admin/reading/${plan.year}/days/${i + 1}`}
                        aria-label={`編輯 ${dayLabel(plan.year, i + 1)}`}
                      >
                        編輯
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ),
    });
  });

  const dayPage = (
    c: AppContext,
    props: { year: number; day: number; values: DayForm; errors: string[]; status?: 422 },
  ) =>
    adminPage(c, {
      title: `${props.year} 年 ${dayLabel(props.year, props.day)}`,
      crumbs: [
        readingCrumb,
        planCrumb(props.year),
        { label: '編輯', href: `/admin/reading/${props.year}/days/${props.day}` },
      ],
      status: props.status ?? 200,
      children: (
        <DayFormView
          year={props.year}
          day={props.day}
          values={props.values}
          errors={props.errors}
        />
      ),
    });

  admin.get('/reading/:year/days/:day', async (c) => {
    const found = await loadDay(c);
    if (!found) return c.notFound();
    const [ot, nt] = found.reading;
    return dayPage(c, { year: found.plan.year, day: found.day, values: { ot, nt }, errors: [] });
  });

  admin.post('/reading/:year/days/:day', async (c) => {
    const found = await loadDay(c);
    if (!found) return c.notFound();
    const { day } = found;
    const { year } = found.plan;
    const form = await c.req.parseBody();
    const str = (key: string) => (typeof form[key] === 'string' ? form[key].trim() : '');
    const values: DayForm = { ot: str('ot'), nt: str('nt') };
    const ot = normalizeReading(values.ot, 'ot');
    const nt = normalizeReading(values.nt, 'nt');
    if (ot === null || nt === null) {
      const errors = [
        ...(ot === null ? [`看不懂舊約「${values.ot}」`] : []),
        ...(nt === null ? [`看不懂新約「${values.nt}」`] : []),
      ];
      return dayPage(c, { year, day, values, errors, status: 422 });
    }
    await saveDay(c.env.DB, { year, day, reading: [ot, nt], userId: requireAdmin(c).id });
    setFlash(c, 'notice', `已更新 ${dayLabel(year, day)}：${ot}、${nt}`);
    return c.redirect(`/admin/reading/${year}`);
  });

  const todayOf = (plan: Plan) => dayOfPlan(plan.year, formatDate(new Date().toISOString()));

  admin.get('/reading/:year/readers', async (c) => {
    const plan = await load(c);
    if (!plan) return c.notFound();
    const rows = await listAllReaders(c.env.DB, plan.year);
    const today = todayOf(plan);
    const finished = rows.map(completionOf);
    const total = (label: string) => finished.filter((value) => value === label).length;
    return adminPage(c, {
      title: `${plan.year} 讀經參加者`,
      crumbs: [
        readingCrumb,
        { label: `${plan.year} 參加者`, href: `/admin/reading/${plan.year}/readers` },
      ],
      children: (
        <>
          <div class="d-flex flex-wrap align-items-center gap-3 mb-3">
            <span class="text-muted">
              共 {rows.length} 位；已讀完全本 {total('全本')} 位、只有舊約 {total('舊約')}{' '}
              位、只有新約 {total('新約')} 位
            </span>
            <a
              class="btn btn-sm btn-outline-success"
              href={`/admin/reading/${plan.year}/readers.csv`}
            >
              <i class="bi bi-download me-1"></i>匯出 CSV
            </a>
          </div>
          <div class="alert alert-light small">
            {
              '這裡包含不公開進度的人，請只用在讀經運動的關心與年底認證。完成與否看實際打的勾，和選的目標無關。'
            }
          </div>
          <div class="table-responsive">
            <table class="table align-middle">
              <thead class="table-light">
                <tr>
                  <th>名字</th>
                  <th>會員姓名</th>
                  <th>目標</th>
                  <th>舊約</th>
                  <th>新約</th>
                  <th>已讀完</th>
                  <th>落後</th>
                  <th>公開</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr>
                    <td>{row.displayName}</td>
                    <td>
                      <a href={`/admin/members/${row.userId}`}>{row.name ?? '（未填）'}</a>
                    </td>
                    <td>{GOAL_LABELS[row.goal]}</td>
                    <td class="tabular-nums text-nowrap">
                      {countRead(row.ot)} / {plan.days}
                    </td>
                    <td class="tabular-nums text-nowrap">
                      {countRead(row.nt)} / {plan.days}
                    </td>
                    <td>{completionOf(row)}</td>
                    <td class="tabular-nums text-nowrap">{missedDays(row, today).length} 天</td>
                    <td>{row.isPublic ? '公開' : '不公開'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ),
    });
  });

  admin.get('/reading/:year/readers.csv', async (c) => {
    const plan = await load(c);
    if (!plan) return c.notFound();
    const rows = await listAllReaders(c.env.DB, plan.year);
    const filename = encodeURIComponent(`${plan.year}讀經運動名單.csv`);
    return c.body(readersCsv(rows, todayOf(plan)), 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
      'Cache-Control': 'no-store',
    });
  });
}
