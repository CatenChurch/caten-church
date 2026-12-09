import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');

  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          // Shared Google Photos albums (test/albums.test.ts) get a canned share page instead of
          // the network; anything else is refused, so a test never reaches the internet
          outboundService: (request: Request) =>
            new URL(request.url).hostname === 'photos.app.goo.gl'
              ? new Response(
                  '<meta property="og:image" content="https://lh3.googleusercontent.com/pw/test-cover">',
                  { headers: { 'Content-Type': 'text/html' } },
                )
              : new Response('blocked', { status: 404 }),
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
