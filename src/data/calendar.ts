/**
 * 年度行事曆：從後台設定的 iCal（.ics）網址讀活動，整理成官網自己畫的月曆清單。
 * 只讀不寫；活動本身仍在 Google 日曆（或任何能匯出 .ics 的日曆）維護。
 */

const TAIPEI = 'Asia/Taipei';

interface CalendarEventBase {
  uid: string;
  title: string;
  location: string;
}

/** 整天的活動；日期都是 `YYYY-MM-DD`，`endDate` 是最後一天（含）。 */
export interface AllDayEvent extends CalendarEventBase {
  kind: 'allDay';
  startDate: string;
  endDate: string;
}

/** 有時段的活動；時間是台北時間 `YYYY-MM-DDTHH:MM`。 */
export interface TimedEvent extends CalendarEventBase {
  kind: 'timed';
  start: string;
  end: string;
}

export type CalendarEvent = AllDayEvent | TimedEvent;

export const firstDate = (event: CalendarEvent) =>
  event.kind === 'allDay' ? event.startDate : event.start.slice(0, 10);

export const lastDate = (event: CalendarEvent) =>
  event.kind === 'allDay' ? event.endDate : event.end.slice(0, 10);

const sortKey = (event: CalendarEvent) =>
  event.kind === 'allDay' ? `${event.startDate}T00:00` : event.start;

// --- Parsing -----------------------------------------------------------------------------------

interface Property {
  name: string;
  params: Map<string, string>;
  value: string;
}

/** `NAME;PARAM=a;PARAM2="x:y":value`：值從第一個不在引號裡的冒號之後開始。 */
function parseProperty(line: string): Property | null {
  let inQuotes = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (ch === ':' && !inQuotes) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const [name = '', ...rawParams] = line.slice(0, colon).split(';');
  const params = new Map<string, string>();
  for (const param of rawParams) {
    const eq = param.indexOf('=');
    if (eq > 0)
      params.set(param.slice(0, eq).toUpperCase(), param.slice(eq + 1).replace(/^"|"$/g, ''));
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

const unescapeText = (value: string) =>
  value.replace(/\\([\\;,nN])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));

const pad = (n: number) => String(n).padStart(2, '0');

/** 一個 UTC 時刻在台北的 `YYYY-MM-DDTHH:MM`。 */
function taipeiLocal(utcMs: number) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TAIPEI,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(utcMs))
      .map((part) => [part.type, part.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** 某時區在這個時刻比 UTC 快幾毫秒；時區名稱不認得就回傳 null。 */
function zoneOffset(utcMs: number, timeZone: string) {
  try {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      })
        .formatToParts(new Date(utcMs))
        .map((part) => [part.type, Number(part.value)]),
    );
    const asUtc = Date.UTC(
      p.year ?? 0,
      (p.month ?? 1) - 1,
      p.day ?? 1,
      p.hour ?? 0,
      p.minute ?? 0,
      p.second ?? 0,
    );
    return asUtc - utcMs;
  } catch {
    return null;
  }
}

type ParsedTime = { kind: 'date'; date: string } | { kind: 'time'; local: string };

/** DTSTART／DTEND 的值：整天的日期，或換成台北時間的時刻。 */
function parseTime(prop: Property): ParsedTime | null {
  const value = prop.value.trim();
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (date) return { kind: 'date', date: `${date[1]}-${date[2]}-${date[3]}` };

  const time = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (!time) return null;
  const [, y, mo, d, h, mi, s, z] = time;
  const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (z) return { kind: 'time', local: taipeiLocal(wall) };

  const tzid = prop.params.get('TZID');
  // 沒有時區（floating）或本來就是台北：牆上時間照用
  if (!tzid || tzid === TAIPEI) return { kind: 'time', local: `${y}-${mo}-${d}T${h}:${mi}` };
  const offset = zoneOffset(wall, tzid);
  if (offset === null) return { kind: 'time', local: `${y}-${mo}-${d}T${h}:${mi}` };
  return { kind: 'time', local: taipeiLocal(wall - offset) };
}

/** `2027-01-07` → `2027-01-06`（iCal 整天活動的 DTEND 是隔天，不含）。 */
function dayBefore(date: string) {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

function toEvent(props: Property[]): CalendarEvent | null {
  const get = (name: string) => props.find((p) => p.name === name);
  if (get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED') return null;
  const startProp = get('DTSTART');
  const start = startProp ? parseTime(startProp) : null;
  if (!start) return null;
  const endProp = get('DTEND');
  const end = endProp ? parseTime(endProp) : null;

  const base = {
    uid: get('UID')?.value.trim() ?? '',
    title: unescapeText(get('SUMMARY')?.value ?? '').trim() || '（未命名活動）',
    location: unescapeText(get('LOCATION')?.value ?? '').trim(),
  };

  if (start.kind === 'date') {
    const endDate =
      end?.kind === 'date' && end.date > start.date ? dayBefore(end.date) : start.date;
    return { ...base, kind: 'allDay', startDate: start.date, endDate };
  }
  const endLocal = end?.kind === 'time' && end.local >= start.local ? end.local : start.local;
  return { ...base, kind: 'timed', start: start.local, end: endLocal };
}

/**
 * 讀 .ics 裡的 VEVENT，依開始時間排序。取消的活動不列；重複活動（RRULE）只列第一次。
 */
export function parseIcs(text: string): CalendarEvent[] {
  const lines = text
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n[ \t]/g, '') // 折行：下一行開頭的空白表示接續上一行
    .split('\n');

  const events: CalendarEvent[] = [];
  let current: Property[] | null = null;
  let nested = 0; // VEVENT 裡的 VALARM 等子元件
  for (const line of lines) {
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      current = [];
      nested = 0;
      continue;
    }
    if (!current) continue;
    if (upper === 'END:VEVENT') {
      const event = toEvent(current);
      if (event) events.push(event);
      current = null;
      continue;
    }
    if (upper.startsWith('BEGIN:')) nested++;
    else if (upper.startsWith('END:')) nested = Math.max(0, nested - 1);
    else if (nested === 0) {
      const prop = parseProperty(line);
      if (prop) current.push(prop);
    }
  }
  return events.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
}

// --- Presentation ------------------------------------------------------------------------------

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** `2027-03-28` → `日` */
export function weekday(date: string) {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] ?? '';
}

/** `2027-03-28` → `3/28（日）` */
export function shortDate(date: string) {
  const [, m = 0, d = 0] = date.split('-').map(Number);
  return `${m}/${d}（${weekday(date)}）`;
}

/** 列表上那一行說明：`全天`、`7/12（一）至 7/17（六）`、`09:50–11:30`。 */
export function whenLabel(event: CalendarEvent) {
  const from = firstDate(event);
  const to = lastDate(event);
  const range = to > from ? `${shortDate(from)}至 ${shortDate(to)}` : '';
  if (event.kind === 'allDay') return range || '全天';
  const startTime = event.start.slice(11);
  const endTime = event.end.slice(11);
  if (range) return `${shortDate(from)} ${startTime} 至 ${shortDate(to)} ${endTime}`;
  return event.end > event.start ? `${startTime}–${endTime}` : startTime;
}

/** 還沒結束的活動（`today` 是台北的 `YYYY-MM-DD`）。 */
export const upcoming = (events: CalendarEvent[], today: string) =>
  events.filter((event) => lastDate(event) >= today);

export interface MonthGroup {
  year: number;
  month: number;
  events: CalendarEvent[];
}

/** 依開始的月份分組（輸入要先排序好）。 */
export function groupByMonth(events: CalendarEvent[]) {
  const groups: MonthGroup[] = [];
  for (const event of events) {
    const [year = 0, month = 0] = firstDate(event).split('-').map(Number);
    const last = groups.at(-1);
    if (last?.year === year && last.month === month) last.events.push(event);
    else groups.push({ year, month, events: [event] });
  }
  return groups;
}

// --- Fetching ----------------------------------------------------------------------------------

/** Google 一年份的公開行事曆不到 100 KB；上限只是防止異常回應。 */
const MAX_ICS_CHARS = 2_000_000;
/** 外部日曆更新後，官網最多晚這麼久跟上。 */
export const CALENDAR_CACHE_SECONDS = 900;

/**
 * 讀設定的 .ics 網址。網址不是 https、讀不到、或內容不是 iCal 時回傳 null。
 * Cloudflare 會快取上游回應，所以每位訪客不會各打一次 Google。
 */
export async function fetchIcs(url: string, fetcher: typeof fetch = fetch) {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return null;
  }
  if (target.protocol !== 'https:') return null;
  try {
    const response = await fetcher(target.toString(), {
      headers: { Accept: 'text/calendar' },
      signal: AbortSignal.timeout(8000),
      cf: { cacheTtl: CALENDAR_CACHE_SECONDS, cacheEverything: true },
    });
    if (!response.ok) return null;
    const text = (await response.text()).slice(0, MAX_ICS_CHARS);
    return /^﻿?BEGIN:VCALENDAR/i.test(text.trimStart()) ? text : null;
  } catch {
    return null;
  }
}
