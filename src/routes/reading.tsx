import { Hono } from 'hono';
import { raw } from 'hono/html';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { getSettings, setFlash, viewState, type AppContext, type AppEnv } from '../app';
import {
  findReader,
  listPublicReaders,
  MAX_DISPLAY_NAME,
  readDisplayName,
  saveReader,
  setRead,
  type Reader,
} from '../data/reading';
import { formatDate, parseId } from '../format';
import {
  bibleUrl,
  cheerFor,
  clampDay,
  dateOfDay,
  dayOfPlan,
  daysDone,
  EMPTY_BITS,
  isDayDone,
  isPart,
  isRead,
  missedDays,
  PART_LABELS,
  PARTS,
  partsRead,
  percentRead,
  PLAN_DAYS,
  PLAN_YEAR,
  readingOf,
  streak,
  type Cheer,
  type Progress,
} from '../reading/progress';
import { Page } from '../views/layout';

/** Daily Bible reading plan: today's passages, the member's own ticks, and everyone's progress. */
export const reading = new Hono<AppEnv>();

const NOTHING_READ: Progress = { ot: EMPTY_BITS, nt: EMPTY_BITS };

const today = () => dayOfPlan(formatDate(new Date().toISOString()));
const dayPath = (day: number) => `/reading?day=${day}#day`;
const shortDate = (day: number) => {
  const { month, date } = dateOfDay(day);
  return `${month}/${date}`;
};

// --- One-time encouragement, shown on the page after a tick ---

const CHEER_COOKIE = 'reading_cheer';

function setCheer(c: AppContext, cheer: Cheer) {
  setCookie(c, CHEER_COOKIE, JSON.stringify(cheer), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/reading',
    maxAge: 60,
  });
}

function takeCheer(c: AppContext): Cheer | null {
  const value = getCookie(c, CHEER_COOKIE);
  if (!value) return null;
  deleteCookie(c, CHEER_COOKIE, { path: '/reading' });
  try {
    const cheer: unknown = JSON.parse(value);
    if (
      typeof cheer === 'object' &&
      cheer !== null &&
      'title' in cheer &&
      'text' in cheer &&
      typeof cheer.title === 'string' &&
      typeof cheer.text === 'string'
    ) {
      return { title: cheer.title, text: cheer.text };
    }
  } catch {
    // A malformed cookie only costs the visitor the message
  }
  return null;
}

/** Works without JavaScript as an open dialog; the script only adds the backdrop and Esc. */
function CheerDialog({ cheer }: { cheer: Cheer }) {
  return (
    <>
      <dialog id="cheer" class="reading-cheer" aria-labelledby="cheer-title" open>
        <i class="bi bi-award" aria-hidden="true"></i>
        <h2 id="cheer-title">{cheer.title}</h2>
        <p>{cheer.text}</p>
        <form method="dialog">
          <button class="btn btn-primary" type="submit">
            繼續加油
          </button>
        </form>
      </dialog>
      <script>
        {raw(
          `(()=>{const d=document.getElementById('cheer');if(d.showModal){d.close();d.showModal()}})();`,
        )}
      </script>
    </>
  );
}

// --- Parts of the page ---

function WeekStrip(props: { day: number; today: number; progress: Progress }) {
  const first = Math.min(Math.max(1, props.day - 3), PLAN_DAYS - 6);
  const days = Array.from({ length: 7 }, (_, i) => first + i);
  const arrow = (day: number, label: string, icon: string) =>
    day >= 1 && day <= PLAN_DAYS ? (
      <a class="arrow" href={dayPath(day)} aria-label={label}>
        <i class={`bi ${icon}`}></i>
      </a>
    ) : (
      <span class="arrow"></span>
    );
  return (
    <nav class="reading-week" aria-label="選擇日期">
      {arrow(props.day - 1, '前一天', 'bi-chevron-left')}
      {days.map((day) => (
        <a
          class={`cell is-${partsRead(props.progress, day)}${day > props.today ? ' is-future' : ''}`}
          href={dayPath(day)}
          aria-current={day === props.day ? 'date' : undefined}
        >
          <small>{dateOfDay(day).weekday}</small>
          {shortDate(day)}
          {isDayDone(props.progress, day) && <span class="visually-hidden">已讀完</span>}
        </a>
      ))}
      {arrow(props.day + 1, '後一天', 'bi-chevron-right')}
    </nav>
  );
}

function Passages(props: { day: number; today: number; reader: Reader | undefined }) {
  const { day, reader } = props;
  return (
    <ul class="reading-passages">
      {PARTS.map((part) => {
        const passage = readingOf(day, part);
        const done = reader ? isRead(reader, part, day) : false;
        const label = (
          <span>
            <small>{PART_LABELS[part]}</small>
            {passage}
          </span>
        );
        return (
          <li class={done ? 'is-done' : undefined}>
            {reader && day <= props.today ? (
              <form method="post" action="/reading/tick">
                <input type="hidden" name="day" value={String(day)} />
                <input type="hidden" name="part" value={part} />
                <input type="hidden" name="done" value={done ? '0' : '1'} />
                <button type="submit" aria-pressed={done ? 'true' : 'false'}>
                  <i class={`bi ${done ? 'bi-check-circle-fill' : 'bi-circle'}`}></i>
                  {label}
                </button>
              </form>
            ) : (
              <div class="passage">{label}</div>
            )}
            <a href={bibleUrl(passage)} target="_blank" rel="noopener">
              讀經文
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function MyProgress(props: { progress: Progress; today: number }) {
  const { progress } = props;
  const missed = missedDays(progress, props.today);
  const [firstMissed] = missed;
  const done = daysDone(progress);
  const numbers = [
    [String(done), '天全部讀完'],
    [String(streak(progress, props.today)), '天連續不間斷'],
    [`${Math.floor(percentRead(progress))}%`, '全本聖經進度'],
  ];
  const months = Array.from({ length: 12 }, (_, i) => i + 1).map((month) => ({
    month,
    days: Array.from({ length: PLAN_DAYS }, (_, i) => i + 1).filter(
      (day) => dateOfDay(day).month === month,
    ),
  }));
  return (
    <section class="section-inner">
      <h2 class="section-title">我的進度</h2>
      <div class="tile">
        <div class="reading-numbers">
          {numbers.map(([value, label]) => (
            <div>
              <strong>{value}</strong>
              <span>{label}</span>
            </div>
          ))}
        </div>
        <div class="reading-year" role="img" aria-label={`${PLAN_DAYS} 天中有 ${done} 天全部讀完`}>
          {months.map(({ month, days }) => (
            <div class="month">
              <span>{month}月</span>
              {days.map((day) => (
                <i
                  class={`is-${partsRead(progress, day)}${day > props.today ? ' is-future' : ''}${day === props.today ? ' is-today' : ''}`}
                ></i>
              ))}
            </div>
          ))}
        </div>
        <p class="reading-key">
          <span>
            <i class="is-2"></i>兩段都讀完
          </span>
          <span>
            <i class="is-1"></i>讀了一段
          </span>
          <span>
            <i class="is-0"></i>還沒讀
          </span>
        </p>
        {firstMissed ? (
          <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span>
              有 {missed.length} 天可以慢慢補，從 {shortDate(firstMissed)} 開始
            </span>
            <a class="btn btn-outline-primary" href={dayPath(firstMissed)}>
              去補讀
            </a>
          </div>
        ) : (
          props.today > 1 && <p>沒有落下的進度，跟上教會了。</p>
        )}
      </div>
    </section>
  );
}

function Everyone(props: {
  readers: (Progress & { displayName: string; isMe: boolean })[];
  today: number;
}) {
  const expected = Math.min(100, Math.max(0, (props.today / PLAN_DAYS) * 100));
  const rows = props.readers
    .map((reader) => ({ ...reader, percent: percentRead(reader), done: daysDone(reader) }))
    .sort((a, b) => b.percent - a.percent);
  const total = rows.reduce((sum, row) => sum + row.done, 0);
  return (
    <section class="section-inner">
      <h2 class="section-title">一起讀的人</h2>
      <p class="muted">
        {rows.length} 個人，一起讀完了 {total} 天的經文。直線是教會今天的進度。
      </p>
      <ul class="reading-people">
        {rows.map((row) => (
          <li>
            <div class="name">
              <strong>
                {row.displayName}
                {row.isMe && '（你）'}
              </strong>
              <span class="muted tabular-nums">
                {props.today >= 1 &&
                  props.today <= PLAN_DAYS &&
                  isDayDone(row, props.today) &&
                  '今天讀完了，'}
                {row.done} 天
              </span>
            </div>
            <div class="bar">
              <i style={`width:${row.percent.toFixed(1)}%`}></i>
              <u style={`left:${expected.toFixed(1)}%`}></u>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReaderForm(props: { name: string; isPublic: boolean; submit: string }) {
  return (
    <form method="post" action="/reading/join">
      <div class="mb-3">
        <label class="form-label" for="display-name">
          大家看到的名字
        </label>
        <input
          class="form-control"
          id="display-name"
          name="displayName"
          value={props.name}
          maxlength={MAX_DISPLAY_NAME}
          required
        />
        <div class="form-text">可以用暱稱，最多 {MAX_DISPLAY_NAME} 個字</div>
      </div>
      <div class="form-check mb-3">
        <input
          class="form-check-input"
          type="checkbox"
          id="is-public"
          name="isPublic"
          value="1"
          checked={props.isPublic}
        />
        <label class="form-check-label" for="is-public">
          讓一起讀的人看到我的進度
        </label>
      </div>
      <button class="btn btn-primary" type="submit">
        {props.submit}
      </button>
    </form>
  );
}

// --- Routes ---

reading.get('/', async (c) => {
  const user = c.get('user');
  const now = today();
  const day = clampDay(parseId(c.req.query('day')) ?? now);
  const [s, reader] = await Promise.all([
    getSettings(c),
    user ? findReader(c.env.DB, user.id) : undefined,
  ]);
  // Names and progress are only for people who read along
  const others = reader
    ? (await listPublicReaders(c.env.DB)).filter((row) => row.userId !== reader.userId)
    : [];
  const finishedToday = others.filter((row) => isDayDone(row, day)).map((row) => row.displayName);
  const cheer = takeCheer(c);
  const { month, date, weekday } = dateOfDay(day);
  const description = `${PLAN_YEAR} 年和教會一起，每天讀舊約和新約，一年讀完聖經一遍`;

  return c.html(
    <Page
      settings={s}
      view={viewState(c)}
      title={`${PLAN_YEAR} 讀經計畫`}
      description={description}
      active="reading"
      breadcrumb={[{ label: '讀經', href: '/reading' }]}
      heading={`${PLAN_YEAR} 讀經計畫`}
      lead={description}
    >
      <div class="container reading">
        {cheer && <CheerDialog cheer={cheer} />}
        <section id="day" class="reading-day">
          <WeekStrip day={day} today={now} progress={reader ?? NOTHING_READ} />
          <div class="d-flex align-items-end justify-content-between gap-2">
            <h2>
              第 {day} 天
              <small>
                {month}月{date}日 星期{weekday}
              </small>
            </h2>
            {day !== clampDay(now) && (
              <a class="btn btn-sm btn-outline-primary" href="/reading#day">
                {now < 1 ? '回到第 1 天' : '回到今天'}
              </a>
            )}
          </div>
          <Passages day={day} today={now} reader={reader} />
          {now < 1 ? (
            <p class="muted">還有 {1 - now} 天開始，1 月 1 日一起出發。</p>
          ) : day > now ? (
            <p class="muted">這一天還沒到，可以先看經文，當天再打勾。</p>
          ) : (
            finishedToday.length > 0 && (
              <p class="muted">
                這天已讀完：{finishedToday.slice(0, 8).join('、')}
                {finishedToday.length > 8 && ` 等 ${finishedToday.length} 人`}
              </p>
            )
          )}
        </section>

        {!user && (
          <div class="tile">
            <h3>登入後就能打勾</h3>
            <p>用 LINE 或 Google 登入，就可以記錄進度，也看得到一起讀的人。</p>
            <a class="btn btn-primary" href="/login?next=/reading">
              登入開始
            </a>
          </div>
        )}
        {user && !reader && (
          <div class="tile">
            <h3>加入一起讀</h3>
            <p>取一個名字，就可以開始打勾。</p>
            <ReaderForm name={readDisplayName(user.name)} isPublic={true} submit="加入" />
          </div>
        )}
        {reader && (
          <>
            <MyProgress progress={reader} today={now} />
            <Everyone
              readers={[
                { ...reader, isMe: true },
                ...others.map((row) => ({ ...row, isMe: false })),
              ]}
              today={now}
            />
            <details class="tile">
              <summary>名字與公開設定</summary>
              <div class="mt-3">
                <ReaderForm name={reader.displayName} isPublic={reader.isPublic} submit="儲存" />
              </div>
            </details>
          </>
        )}
      </div>
    </Page>,
  );
});

reading.post('/join', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login?next=/reading');
  const form = await c.req.parseBody();
  const displayName = readDisplayName(form.displayName);
  if (!displayName) {
    setFlash(c, 'alert', '請填寫名字');
    return c.redirect('/reading');
  }
  const existing = await findReader(c.env.DB, user.id);
  await saveReader(c.env.DB, user.id, { displayName, isPublic: form.isPublic === '1' });
  setFlash(c, 'notice', existing ? '已儲存' : '歡迎加入，一起讀完聖經');
  return c.redirect('/reading');
});

reading.post('/tick', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login?next=/reading');
  const form = await c.req.parseBody();
  const day = typeof form.day === 'string' ? parseId(form.day) : null;
  const { part } = form;
  const now = today();
  if (!day || day > PLAN_DAYS || !isPart(part)) return c.redirect('/reading');
  if (day > now) {
    setFlash(c, 'alert', '這一天還沒到，當天再打勾');
    return c.redirect(dayPath(day));
  }
  const before = await findReader(c.env.DB, user.id);
  if (!before) return c.redirect('/reading');
  const after = await setRead(c.env.DB, user.id, { part, day, done: form.done === '1' });
  const cheer = after ? cheerFor(before, after, { part, day, today: now }) : null;
  if (cheer) setCheer(c, cheer);
  return c.redirect(dayPath(day));
});
