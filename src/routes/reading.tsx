import { Hono } from 'hono';
import { raw } from 'hono/html';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { getSettings, setFlash, viewState, type AppContext, type AppEnv } from '../app';
import {
  findReader,
  listPublicReaders,
  MAX_DISPLAY_NAME,
  readDisplayName,
  saveReader,
  setBibleVersion,
  setRead,
  type Reader,
} from '../data/reading';
import { formatDate, parseId } from '../format';
import { findPlan } from '../data/reading-plans';
import { chaptersOf, clampDay, dateOfDay, dayOfPlan, readingOf, type Plan } from '../reading/plan';
import {
  cheerFor,
  dayLevel,
  daysDone,
  emptyProgress,
  GOAL_LABELS,
  GOALS,
  isDayDone,
  isGoal,
  isPart,
  isRead,
  missedDays,
  paceOf,
  PART_LABELS,
  partsOf,
  percentRead,
  streak,
  type Cheer,
  type Goal,
  type Pace,
  type ReaderProgress,
} from '../reading/progress';
import {
  BIBLE_VERSION_KEYS,
  BIBLE_VERSIONS,
  bibleUrl,
  isBibleVersion,
  resolveBibleVersion,
} from '../reading/versions';
import { Page } from '../views/layout';

/** Daily Bible reading plan: today's passages, the member's own ticks, and everyone's progress. */
export const reading = new Hono<AppEnv>();

const today = (plan: Plan) => dayOfPlan(plan.year, formatDate(new Date().toISOString()));
const dayPath = (day: number) => `/reading?day=${day}#day`;
const shortDate = (plan: Plan, day: number) => {
  const { month, date } = dateOfDay(plan.year, day);
  return `${month}/${date}`;
};

/** The plan an admin has opened, if any; without one the page does not exist. */
async function openPlan(c: AppContext) {
  const year = parseId((await getSettings(c)).readingYear);
  return year === null ? undefined : findPlan(c.env.DB, year);
}

// --- One-time encouragement, shown on the page after a tick ---

const CHEER_COOKIE = 'reading_cheer';
const cheerSchema = z.object({ title: z.string(), text: z.string() });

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
    const parsed = cheerSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    // A malformed cookie only costs the visitor the message
    return null;
  }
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

function WeekStrip(props: { plan: Plan; day: number; today: number; progress: ReaderProgress }) {
  const { plan } = props;
  const first = Math.min(Math.max(1, props.day - 3), plan.days - 6);
  const days = Array.from({ length: 7 }, (_, i) => first + i);
  const arrow = (day: number, label: string, icon: string) =>
    day >= 1 && day <= plan.days ? (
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
          class={`cell is-${dayLevel(props.progress, day)}${day > props.today ? ' is-future' : ''}`}
          href={dayPath(day)}
          aria-current={day === props.day ? 'date' : undefined}
        >
          <small>{dateOfDay(plan.year, day).weekday}</small>
          {shortDate(plan, day)}
          {isDayDone(props.progress, day) && <span class="visually-hidden">已讀完</span>}
        </a>
      ))}
      {arrow(props.day + 1, '後一天', 'bi-chevron-right')}
    </nav>
  );
}

/** Someone reading one testament sees only that one; visitors see both. */
function Passages(props: { plan: Plan; day: number; reader: Reader | undefined }) {
  const { plan, day, reader } = props;
  const version = resolveBibleVersion(reader?.bibleVersion);
  const versionName = BIBLE_VERSIONS[version].name;
  return (
    <ul class="reading-passages">
      {partsOf(reader?.goal ?? 'all').map((part) => {
        const passage = readingOf(plan, day, part);
        const done = reader ? isRead(reader, part, day) : false;
        const label = (
          <span>
            <small>{PART_LABELS[part]}</small>
            {passage}
          </span>
        );
        return (
          <li class={done ? 'is-done' : undefined}>
            {reader ? (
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
            <div class="chapters">
              <i class="bi bi-book" aria-hidden="true"></i>
              {chaptersOf(passage).map(({ book, chapter, label: name }) => (
                <a
                  href={bibleUrl(version, book, chapter)}
                  target="_blank"
                  rel="noopener"
                  aria-label={`讀${book.name}${name}（另開 YouVersion，${versionName}）`}
                >
                  {name}
                </a>
              ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Lets a reader pick which YouVersion translation the chapter links open, without needing JS. */
function VersionPicker({ day, reader }: { day: number; reader: Reader }) {
  const current = resolveBibleVersion(reader.bibleVersion);
  return (
    <form method="post" action="/reading/version" class="reading-version">
      <input type="hidden" name="day" value={String(day)} />
      <label for="bible-version">聖經譯本</label>
      <div class="controls">
        <select class="form-select" id="bible-version" name="version">
          {BIBLE_VERSION_KEYS.map((key) => (
            <option value={key} selected={key === current}>
              {BIBLE_VERSIONS[key].name}
            </option>
          ))}
        </select>
        <button class="btn btn-outline-primary" type="submit">
          儲存
        </button>
      </div>
    </form>
  );
}

const PROGRESS_LABELS: Record<Goal, string> = {
  all: '全本聖經進度',
  ot: '舊約進度',
  nt: '新約進度',
};

function MyProgress(props: { plan: Plan; reader: ReaderProgress; today: number }) {
  const { plan, reader, today } = props;
  const missed = missedDays(reader, today);
  const [firstMissed] = missed;
  const done = daysDone(reader);
  const both = reader.goal === 'all';
  const numbers = [
    [String(done), both ? '天全部讀完' : '天讀完'],
    [String(streak(reader, today)), '天連續不間斷'],
    [`${Math.floor(percentRead(reader))}%`, PROGRESS_LABELS[reader.goal]],
  ];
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
        <p class="visually-hidden">
          {plan.days} 天中有 {done} 天讀完。要看某一天，請用上面的日期列。
        </p>
        {/* A shortcut for mouse and touch; the date strip above does the same for everyone else */}
        <div class="reading-year" aria-hidden="true">
          {plan.months.map(({ month, days }) => (
            <div class="month">
              <span>{month}月</span>
              {days.map((day) => (
                <a
                  class={`is-${dayLevel(reader, day)}${day > today ? ' is-future' : ''}${day === today ? ' is-today' : ''}`}
                  href={dayPath(day)}
                  title={shortDate(plan, day)}
                  tabindex={-1}
                ></a>
              ))}
            </div>
          ))}
        </div>
        <p class="reading-key">
          <span>
            <i class="is-2"></i>
            {both ? '兩段都讀完' : '讀完'}
          </span>
          {both && (
            <span>
              <i class="is-1"></i>讀了一段
            </span>
          )}
          <span>
            <i class="is-0"></i>還沒讀
          </span>
          <span>點格子可以跳到那一天</span>
        </p>
        {firstMissed ? (
          <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
            <span>
              有 {missed.length} 天可以慢慢補，從 {shortDate(plan, firstMissed)} 開始
            </span>
            <a class="btn btn-outline-primary" href={dayPath(firstMissed)}>
              去補讀
            </a>
          </div>
        ) : (
          today > 1 && <p>沒有落下的進度，跟上教會了。</p>
        )}
      </div>
    </section>
  );
}

function paceText(pace: Pace): string {
  switch (pace.kind) {
    case 'on-track':
      return '跟上了';
    case 'behind':
      return `還差 ${pace.days} 天`;
    case 'ahead':
      return `超前 ${pace.days} 天`;
  }
}

function PaceBadge({ pace }: { pace: Pace }) {
  return <span class={`reading-pace is-${pace.kind}`}>{paceText(pace)}</span>;
}

/** The member first, then the others in the order they joined: who keeps up, not a ranking. */
function Everyone(props: {
  plan: Plan;
  readers: (ReaderProgress & { displayName: string; tag: string })[];
  today: number;
}) {
  const { plan, today } = props;
  const started = today >= 1;
  const expected = Math.min(100, Math.max(0, (today / plan.days) * 100));
  const rows = props.readers.map((reader) => ({
    ...reader,
    percent: percentRead(reader),
    done: daysDone(reader),
    pace: paceOf(reader, today),
  }));
  const keepingUp = rows.filter((row) => row.pace.kind !== 'behind').length;
  return (
    <section class="section-inner">
      <h2 class="section-title">一起讀的人</h2>
      <p class="muted">
        {started
          ? `${rows.length} 個人一起讀，${keepingUp} 個人跟上進度。直線是教會今天的進度。`
          : `${rows.length} 個人一起讀。`}
      </p>
      <ul class="reading-people">
        {rows.map((row) => (
          <li>
            <div class="name">
              <strong>
                {row.displayName}
                {row.tag}
              </strong>
              {started && <PaceBadge pace={row.pace} />}
            </div>
            <div class="bar">
              <i style={`width:${row.percent.toFixed(1)}%`}></i>
              <u style={`left:${expected.toFixed(1)}%`}></u>
            </div>
            <div class="muted tabular-nums">
              {row.goal !== 'all' && `${GOAL_LABELS[row.goal]}，`}
              讀完 {row.done} 天（{Math.floor(row.percent)}%）
              {started && today <= plan.days && isDayDone(row, today) && '，今天讀完了'}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReaderForm(props: { name: string; goal: Goal; isPublic: boolean; submit: string }) {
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
      <fieldset class="mb-3">
        <legend class="form-label">今年想讀</legend>
        {GOALS.map((goal) => (
          <div class="form-check">
            <input
              class="form-check-input"
              type="radio"
              id={`goal-${goal}`}
              name="goal"
              value={goal}
              checked={goal === props.goal}
            />
            <label class="form-check-label" for={`goal-${goal}`}>
              {GOAL_LABELS[goal]}
            </label>
          </div>
        ))}
        <div class="form-text">之後可以改，已經打的勾都會留著</div>
      </fieldset>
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
        <div class="form-text">
          勾選後，登入並加入讀經計畫的人都看得到你的名字和進度；不勾的話，其他人看不到。為了年底認證，教會的網站管理員都看得到。
        </div>
      </div>
      <button class="btn btn-primary" type="submit">
        {props.submit}
      </button>
    </form>
  );
}

// --- Routes ---

/** Shown after the member's own name in the list. */
const ownTag = (reader: Reader) => (reader.isPublic ? '（你）' : '（你，其他人看不到）');

reading.get('/', async (c) => {
  const plan = await openPlan(c);
  if (!plan) return c.notFound();
  const user = c.get('user');
  const now = today(plan);
  const day = clampDay(plan, parseId(c.req.query('day')) ?? now);
  const [s, reader] = await Promise.all([
    getSettings(c),
    user ? findReader(c.env.DB, plan.year, user.id) : undefined,
  ]);
  // Names and progress are only for people who read along
  const others = reader
    ? (await listPublicReaders(c.env.DB, plan.year)).filter((row) => row.userId !== reader.userId)
    : [];
  const finishedToday = others.filter((row) => isDayDone(row, day)).map((row) => row.displayName);
  const cheer = takeCheer(c);
  const { month, date, weekday } = dateOfDay(plan.year, day);
  const description = `${plan.year} 年和教會一起，每天讀舊約和新約，一年讀完聖經一遍`;

  return c.html(
    <Page
      settings={s}
      view={viewState(c)}
      title={`${plan.year} 讀經計畫`}
      description={description}
      active="reading"
      breadcrumb={[{ label: '讀經', href: '/reading' }]}
      heading={`${plan.year} 讀經計畫`}
      lead={description}
    >
      <div class="container reading">
        {cheer && <CheerDialog cheer={cheer} />}
        <section id="day" class="reading-day">
          <WeekStrip
            plan={plan}
            day={day}
            today={now}
            progress={reader ?? emptyProgress(plan.days)}
          />
          <div class="d-flex align-items-end justify-content-between gap-2">
            <h2>
              第 {day} 天
              <small>
                {month}月{date}日 星期{weekday}
              </small>
            </h2>
            {day !== clampDay(plan, now) && (
              <a class="btn btn-sm btn-outline-primary" href="/reading#day">
                {now < 1 ? '回到第 1 天' : now > plan.days ? '到最後一天' : '回到今天'}
              </a>
            )}
          </div>
          <Passages plan={plan} day={day} reader={reader} />
          {reader && <VersionPicker day={day} reader={reader} />}
          {reader && isDayDone(reader, day) && day < plan.days && (
            <div class="reading-next">
              <span>
                <i class="bi bi-check-circle-fill" aria-hidden="true"></i> 這一天讀完了
              </span>
              <a class="btn btn-outline-primary" href={dayPath(day + 1)}>
                讀下一天
              </a>
            </div>
          )}
          {now > plan.days && <p class="muted">{plan.year} 年的讀經計畫結束了，漏掉的還可以補。</p>}
          {now < 1 ? (
            <p class="muted">還有 {1 - now} 天開始，1 月 1 日一起出發。</p>
          ) : day > now && !(reader && isDayDone(reader, day)) ? (
            <p class="muted">這一天還沒到，提前讀完也可以先打勾。</p>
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
            <ReaderForm
              name={readDisplayName(user.name)}
              goal="all"
              isPublic={true}
              submit="加入"
            />
          </div>
        )}
        {reader && (
          <>
            <MyProgress plan={plan} reader={reader} today={now} />
            <Everyone
              plan={plan}
              readers={[
                { ...reader, tag: ownTag(reader) },
                ...others.map((row) => ({ ...row, tag: '' })),
              ]}
              today={now}
            />
            <details class="tile">
              <summary>名字、目標與公開設定</summary>
              <div class="mt-3">
                <ReaderForm
                  name={reader.displayName}
                  goal={reader.goal}
                  isPublic={reader.isPublic}
                  submit="儲存"
                />
              </div>
            </details>
          </>
        )}
      </div>
    </Page>,
  );
});

reading.post('/join', async (c) => {
  const plan = await openPlan(c);
  if (!plan) return c.notFound();
  const user = c.get('user');
  if (!user) return c.redirect('/login?next=/reading');
  const form = await c.req.parseBody();
  const displayName = readDisplayName(form.displayName);
  if (!displayName) {
    setFlash(c, 'alert', '請填寫名字');
    return c.redirect('/reading');
  }
  const existing = await findReader(c.env.DB, plan.year, user.id);
  await saveReader(c.env.DB, plan, user.id, {
    displayName,
    goal: isGoal(form.goal) ? form.goal : 'all',
    isPublic: form.isPublic === '1',
  });
  setFlash(c, 'notice', existing ? '已儲存' : '歡迎加入，一起讀聖經');
  return c.redirect('/reading');
});

reading.post('/tick', async (c) => {
  const plan = await openPlan(c);
  if (!plan) return c.notFound();
  const user = c.get('user');
  if (!user) return c.redirect('/login?next=/reading');
  const form = await c.req.parseBody();
  const day = typeof form.day === 'string' ? parseId(form.day) : null;
  const { part } = form;
  if (!day || day > plan.days || !isPart(part)) return c.redirect('/reading');
  const before = await findReader(c.env.DB, plan.year, user.id);
  if (!before) return c.redirect('/reading');
  const tick = { part, day, done: form.done === '1' };
  const after = await setRead(c.env.DB, plan.year, user.id, tick);
  const cheer = after ? cheerFor(plan, before, after, { part, day, today: today(plan) }) : null;
  if (cheer) setCheer(c, cheer);
  return c.redirect(dayPath(day));
});

reading.post('/version', async (c) => {
  const plan = await openPlan(c);
  if (!plan) return c.notFound();
  const user = c.get('user');
  if (!user) return c.redirect('/login?next=/reading');
  const { day, version } = await c.req.parseBody();
  const back = clampDay(plan, parseId(typeof day === 'string' ? day : undefined) ?? today(plan));
  if (isBibleVersion(version) && (await setBibleVersion(c.env.DB, plan.year, user.id, version))) {
    setFlash(c, 'notice', `章節連結已切換為${BIBLE_VERSIONS[version].name}`);
  }
  return c.redirect(dayPath(back));
});
