import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  fetchAlbumCover,
  isGooglePhotosShareUrl,
  lockDueDate,
  needsLock,
} from '../src/data/albums';
import { albums, users } from '../src/db/schema';
import { db, flashOf, get, post, signInAs } from './helpers';

const LINK = 'https://photos.app.goo.gl/EWv7c9SxfjW9VzRY9';
const COVER = 'https://lh3.googleusercontent.com/pw/AP1GczExample=w1200-h630-p-k-no-nu';
const SHARE_PAGE = `<html><head><meta property="og:title" content="聖誕靠岸中"><meta property="og:image" content="${COVER}"></head></html>`;

async function signedIn(isAdmin: boolean) {
  const [user] = await db()
    .insert(users)
    .values({ email: isAdmin ? 'admin@example.com' : 'member@example.com', isAdmin })
    .returning();
  return signInAs(user!.id);
}

async function createAlbum(values: Partial<typeof albums.$inferInsert> = {}) {
  const [album] = await db()
    .insert(albums)
    .values({ title: '福音茶會', eventDate: '2026-12-05', url: LINK, ...values })
    .returning();
  return album!;
}

const albumRow = async (id: number) =>
  (await db().select().from(albums).where(eq(albums.id, id)))[0];

describe('album rules', () => {
  it('is due one month after the event, ending short months on their last day', () => {
    expect(lockDueDate('2026-12-05')).toBe('2027-01-05');
    expect(lockDueDate('2026-01-31')).toBe('2026-02-28');
    expect(lockDueDate('2028-01-31')).toBe('2028-02-29');
  });

  it('needs locking only once the month is over and nobody has locked it', () => {
    const album = { eventDate: '2026-12-05', lockedAt: null };
    expect(needsLock(album, '2027-01-04')).toBe(false);
    expect(needsLock(album, '2027-01-05')).toBe(true);
    expect(needsLock({ ...album, lockedAt: '2027-01-06T00:00:00.000Z' }, '2027-02-01')).toBe(false);
  });

  it('accepts only Google Photos share links', () => {
    expect(isGooglePhotosShareUrl(LINK)).toBe(true);
    expect(isGooglePhotosShareUrl('https://photos.google.com/share/AF1Qip?key=abc')).toBe(true);
    expect(isGooglePhotosShareUrl('https://photos.google.com/album/AF1Qip')).toBe(false);
    expect(isGooglePhotosShareUrl('http://photos.app.goo.gl/abc')).toBe(false);
    expect(isGooglePhotosShareUrl('https://photos.app.goo.gl.evil.com/abc')).toBe(false);
    expect(isGooglePhotosShareUrl('javascript:alert(1)')).toBe(false);
  });

  it('reads the cover from the share page and ignores other hosts', async () => {
    const page = (html: string) => async () => new Response(html);
    expect(await fetchAlbumCover(LINK, page(SHARE_PAGE) as typeof fetch)).toBe(COVER);
    expect(
      await fetchAlbumCover(
        LINK,
        page('<meta property="og:image" content="https://evil.example/x.jpg">') as typeof fetch,
      ),
    ).toBeNull();
    // The real share page has about 1.1 million characters before its og:image
    const longPage = `<html><head><script>${'x'.repeat(1_200_000)}</script><meta property="og:image" content="${COVER}"></head></html>`;
    expect(await fetchAlbumCover(LINK, page(longPage) as typeof fetch)).toBe(COVER);
    const failing = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    expect(await fetchAlbumCover(LINK, failing)).toBeNull();
  });
});

describe('public album page', () => {
  it('groups albums by year, newest first, and links out to Google Photos', async () => {
    await createAlbum({ title: '七十週年感恩禮拜', eventDate: '2025-10-12' });
    await createAlbum({ title: '聖誕靠岸中', eventDate: '2026-12-05', coverUrl: COVER });
    const html = await (await get('/albums')).text();
    expect(html.indexOf('2026')).toBeLessThan(html.indexOf('2025'));
    expect(html.indexOf('聖誕靠岸中')).toBeLessThan(html.indexOf('七十週年感恩禮拜'));
    expect(html).toContain(`href="${LINK}"`);
    expect(html).toContain(COVER);
    expect(html).not.toContain('該鎖定');
  });

  it('shows an empty state', async () => {
    expect(await (await get('/albums')).text()).toContain('還沒有相簿');
  });
});

describe('album admin', () => {
  it('is for admins only', async () => {
    expect((await get('/admin/albums', await signedIn(false))).status).toBe(404);
  });

  it('adds an album and stores its cover', async () => {
    const cookie = await signedIn(true);
    const response = await post(
      '/admin/albums',
      { title: '聖誕靠岸中 福音茶會', eventDate: '2026-12-05', url: LINK },
      cookie,
    );
    expect(response.status).toBe(302);
    expect(flashOf(response)?.message).toBe('新增相簿成功');
    const [row] = await db().select().from(albums);
    // vitest.config.ts answers photos.app.goo.gl with a canned share page
    expect(row).toMatchObject({
      title: '聖誕靠岸中 福音茶會',
      url: LINK,
      coverUrl: 'https://lh3.googleusercontent.com/pw/test-cover',
    });
  });

  it('rejects event dates that do not exist', async () => {
    const cookie = await signedIn(true);
    for (const eventDate of ['2026-02-31', '2026-13-01', '12/05/2026']) {
      const response = await post('/admin/albums', { title: '茶會', eventDate, url: LINK }, cookie);
      expect(response.status).toBe(422);
      expect(await response.text()).toContain('請填寫活動日期');
    }
    expect(await db().select().from(albums)).toHaveLength(0);
  });

  it('rejects links that are not Google Photos share links', async () => {
    const cookie = await signedIn(true);
    const response = await post(
      '/admin/albums',
      { title: '茶會', eventDate: '2026-12-05', url: 'https://example.com/photos' },
      cookie,
    );
    expect(response.status).toBe(422);
    expect(await response.text()).toContain('請貼 Google 相簿的分享連結');
    expect(await db().select().from(albums)).toHaveLength(0);
  });

  it('flags albums whose month is over and records locking', async () => {
    const old = await createAlbum({ title: '舊活動', eventDate: '2020-01-01' });
    const cookie = await signedIn(true);
    const html = await (await get('/admin/albums', cookie)).text();
    expect(html).toContain('有 1 本相簿已滿一個月');

    await post(`/admin/albums/${old.id}/lock`, {}, cookie);
    expect((await albumRow(old.id))!.lockedAt).not.toBeNull();
    expect(await (await get('/admin/albums', cookie)).text()).not.toContain('已滿一個月');

    await post(`/admin/albums/${old.id}/unlock`, {}, cookie);
    expect((await albumRow(old.id))!.lockedAt).toBeNull();
  });

  it('edits and removes an album', async () => {
    const album = await createAlbum({ coverUrl: COVER });
    const cookie = await signedIn(true);
    await post(
      `/admin/albums/${album.id}`,
      { title: '新名稱', eventDate: '2026-12-06', url: LINK },
      cookie,
    );
    // Every save fetches the cover again, so an expired cover URL is replaced
    expect(await albumRow(album.id)).toMatchObject({
      title: '新名稱',
      eventDate: '2026-12-06',
      coverUrl: 'https://lh3.googleusercontent.com/pw/test-cover',
    });

    await post(`/admin/albums/${album.id}/delete`, {}, cookie);
    expect(await albumRow(album.id)).toBeUndefined();
  });

  it('keeps the old cover when the share page cannot be read again', async () => {
    // The test outbound service refuses photos.google.com, so the fetch fails
    const url = 'https://photos.google.com/share/AF1QipExample';
    const album = await createAlbum({ url, coverUrl: COVER });
    const cookie = await signedIn(true);
    await post(
      `/admin/albums/${album.id}`,
      { title: '福音茶會', eventDate: '2026-12-05', url },
      cookie,
    );
    expect((await albumRow(album.id))!.coverUrl).toBe(COVER);
  });
});
