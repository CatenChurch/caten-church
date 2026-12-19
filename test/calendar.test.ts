import { describe, expect, it } from 'vitest';
import { fetchIcs, groupByMonth, parseIcs, upcoming, whenLabel } from '../src/data/calendar';
import { settings } from '../src/db/schema';
import { db, get } from './helpers';

const ics = (...events: string[][]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']),
    'END:VCALENDAR',
  ].join('\r\n');

const FEED = 'https://calendar.example/basic.ics';
const useFeed = (value = FEED) => db().insert(settings).values({ key: 'calendarIcsUrl', value });

describe('reading an iCal feed', () => {
  it('turns all-day events into inclusive date ranges', () => {
    const [single, multi] = parseIcs(
      ics(
        ['UID:a', 'DTSTART;VALUE=DATE:20270106', 'DTEND;VALUE=DATE:20270107', 'SUMMARY:主顯節'],
        ['UID:b', 'DTSTART;VALUE=DATE:20270712', 'DTEND;VALUE=DATE:20270718', 'SUMMARY:海洋營'],
      ),
    );
    expect(single).toMatchObject({
      kind: 'allDay',
      startDate: '2027-01-06',
      endDate: '2027-01-06',
    });
    expect(multi).toMatchObject({ kind: 'allDay', startDate: '2027-07-12', endDate: '2027-07-17' });
  });

  it('shows timed events in Taipei time, whatever zone the feed uses', () => {
    const events = parseIcs(
      ics(
        ['UID:utc', 'DTSTART:20270328T070000Z', 'DTEND:20270328T080000Z', 'SUMMARY:UTC'],
        [
          'UID:tpe',
          'DTSTART;TZID=Asia/Taipei:20270404T095000',
          'DTEND;TZID=Asia/Taipei:20270404T113000',
          'SUMMARY:台北',
        ],
        ['UID:tyo', 'DTSTART;TZID=Asia/Tokyo:20270405T100000', 'SUMMARY:東京'],
      ),
    );
    expect(events.map((e) => e.kind === 'timed' && [e.title, e.start, e.end])).toEqual([
      ['UTC', '2027-03-28T15:00', '2027-03-28T16:00'],
      ['台北', '2027-04-04T09:50', '2027-04-04T11:30'],
      ['東京', '2027-04-05T09:00', '2027-04-05T09:00'],
    ]);
  });

  it('unfolds long lines, unescapes text, skips cancelled events and alarms, and sorts', () => {
    const events = parseIcs(
      ics(
        ['UID:z', 'DTSTART;VALUE=DATE:20271225', 'SUMMARY:聖誕節'],
        [
          'UID:y',
          'DTSTART;VALUE=DATE:20270131',
          'SUMMARY:例行\\, 和會',
          ' （信徒大會）',
          'LOCATION:主堂\\;二樓',
          'BEGIN:VALARM',
          'SUMMARY:不是活動名稱',
          'END:VALARM',
        ],
        ['UID:x', 'DTSTART;VALUE=DATE:20270101', 'STATUS:CANCELLED', 'SUMMARY:取消了'],
      ),
    );
    expect(events.map((e) => [e.title, e.location])).toEqual([
      ['例行, 和會（信徒大會）', '主堂;二樓'],
      ['聖誕節', ''],
    ]);
  });

  it('labels when each event happens', () => {
    const events = parseIcs(
      ics(
        ['UID:1', 'DTSTART;VALUE=DATE:20270106', 'SUMMARY:a'],
        ['UID:2', 'DTSTART;VALUE=DATE:20270712', 'DTEND;VALUE=DATE:20270718', 'SUMMARY:b'],
        ['UID:3', 'DTSTART:20270801T015000Z', 'DTEND:20270801T033000Z', 'SUMMARY:c'],
      ),
    );
    expect(events.map(whenLabel)).toEqual(['全天', '7/12（一）至 7/17（六）', '09:50–11:30']);
  });

  it('keeps events that are still running and groups them by month', () => {
    const events = parseIcs(
      ics(
        ['UID:1', 'DTSTART;VALUE=DATE:20270101', 'SUMMARY:過了'],
        ['UID:2', 'DTSTART;VALUE=DATE:20270712', 'DTEND;VALUE=DATE:20270718', 'SUMMARY:進行中'],
        ['UID:3', 'DTSTART;VALUE=DATE:20270801', 'SUMMARY:八月'],
      ),
    );
    const left = upcoming(events, '2027-07-15');
    expect(left.map((e) => e.title)).toEqual(['進行中', '八月']);
    expect(groupByMonth(left).map((g) => [g.year, g.month, g.events.length])).toEqual([
      [2027, 7, 1],
      [2027, 8, 1],
    ]);
  });

  it('accepts only https feeds that really are iCal', async () => {
    const reply = (body: string, status = 200) =>
      (async () => new Response(body, { status })) as typeof fetch;
    expect(await fetchIcs('http://calendar.example/x.ics', reply('BEGIN:VCALENDAR'))).toBeNull();
    expect(await fetchIcs('not a url', reply('BEGIN:VCALENDAR'))).toBeNull();
    expect(await fetchIcs(FEED, reply('<html>sign in</html>'))).toBeNull();
    expect(await fetchIcs(FEED, reply('BEGIN:VCALENDAR', 500))).toBeNull();
    expect(await fetchIcs(FEED, reply('﻿BEGIN:VCALENDAR\r\nEND:VCALENDAR'))).not.toBeNull();
  });
});

describe('public calendar page', () => {
  it('is hidden until a feed is set', async () => {
    expect((await get('/calendar')).status).toBe(404);
    expect((await get('/calendar.ics')).status).toBe(404);
    const home = await (await get('/')).text();
    expect(home).not.toContain('href="/calendar"');
    expect(await (await get('/sitemap.xml')).text()).not.toContain('/calendar');
  });

  it('lists upcoming events in the site style with church-domain subscribe links', async () => {
    await useFeed();
    const response = await get('/calendar');
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('2099 年 7 月');
    expect(html).toContain('澎湖短宣＋海洋營');
    expect(html).toContain('7/12（日）至 7/17（五）');
    expect(html).toContain('15:00–16:00');
    expect(html).toContain('茄典永生園');
    expect(html).not.toContain('很久以前的主日');
    // Subscribing goes through this site, never an embedded or linked Google calendar feed
    expect(html).toContain('value="https://caten-church.org/calendar.ics"');
    expect(html).toContain('href="webcal://caten-church.org/calendar.ics"');
    expect(html).toContain(`cid=${encodeURIComponent('webcal://caten-church.org/calendar.ics')}`);
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('calendar.example');
    expect(html).toContain('href="/calendar" aria-current="page"');
  });

  it('can show past events too', async () => {
    await useFeed();
    const html = await (await get('/calendar?past=1')).text();
    expect(html).toContain('很久以前的主日');
    expect(html).toContain('只看接下來的活動');
  });

  it('serves the feed from the church domain', async () => {
    await useFeed();
    const response = await get('/calendar.ics');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/calendar; charset=utf-8');
    expect(await response.text()).toContain('SUMMARY:澎湖短宣＋海洋營');
    expect(await (await get('/sitemap.xml')).text()).toContain('/calendar</loc>');
  });

  it('says so when the feed cannot be read', async () => {
    await useFeed('https://unreachable.example/basic.ics');
    const page = await get('/calendar');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('暫時讀不到行事曆');
    expect((await get('/calendar.ics')).status).toBe(502);
  });
});
