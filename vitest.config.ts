import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/** The annual calendar feed (test/calendar.test.ts): one past, one multi-day and one timed event. */
const CALENDAR_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'X-WR-CALNAME:茄典教會年度行事曆',
  'BEGIN:VEVENT',
  'UID:past@test',
  'DTSTART;VALUE=DATE:20000102',
  'DTEND;VALUE=DATE:20000103',
  'SUMMARY:很久以前的主日',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:camp@test',
  'DTSTART;VALUE=DATE:20990712',
  'DTEND;VALUE=DATE:20990718',
  'SUMMARY:澎湖短宣＋海洋營',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:grave@test',
  'DTSTART:20990329T070000Z',
  'DTEND:20990329T080000Z',
  'SUMMARY:省墓禮拜',
  'LOCATION:茄典永生園',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          // Shared Google Photos albums (test/albums.test.ts) get a canned share page instead of
          // the network; anything else is refused, so a test never reaches the internet
          outboundService: (request: Request) => {
            const host = new URL(request.url).hostname;
            if (host === 'photos.app.goo.gl') {
              return new Response(
                '<meta property="og:image" content="https://lh3.googleusercontent.com/pw/test-cover">',
                { headers: { 'Content-Type': 'text/html' } },
              );
            }
            if (host === 'calendar.example') {
              return new Response(CALENDAR_ICS, { headers: { 'Content-Type': 'text/calendar' } });
            }
            return new Response('blocked', { status: 404 });
          },
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Google is configured, LINE and Facebook are not
            GOOGLE_CLIENT_ID: 'test-google-client',
            GOOGLE_CLIENT_SECRET: 'test-google-secret',
            DEV_LOGIN: 'true',
          },
        },
      }),
    ],
    test: {
      exclude: ['node_modules/**', 'test/schedule/**'],
      setupFiles: ['./test/apply-migrations.ts'],
    },
  };
});
