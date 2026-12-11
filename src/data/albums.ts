import { desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { albums } from '../db/schema';

export type Album = typeof albums.$inferSelect;

/** Newest event first; albums of the same day keep the order they were added. */
export async function listAlbums(d1: D1Database) {
  return drizzle(d1).select().from(albums).orderBy(desc(albums.eventDate), desc(albums.id));
}

export async function findAlbum(d1: D1Database, id: number): Promise<Album | undefined> {
  const rows = await drizzle(d1).select().from(albums).where(eq(albums.id, id)).limit(1);
  return rows[0];
}

/** Albums grouped by the year of the event, newest year first (input must already be sorted). */
export function groupByYear(rows: Album[]) {
  const groups: { year: string; albums: Album[] }[] = [];
  for (const album of rows) {
    const year = album.eventDate.slice(0, 4);
    const last = groups.at(-1);
    if (last?.year === year) last.albums.push(album);
    else groups.push({ year, albums: [album] });
  }
  return groups;
}

/**
 * The day an album should stop taking new photos: one month after the event.
 * `2026-01-31` → `2026-02-28` (a short month ends the period on its last day).
 */
export function lockDueDate(eventDate: string) {
  const [y, m, d] = eventDate.split('-').map(Number) as [number, number, number];
  const nextMonth = new Date(Date.UTC(y, m, 1));
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  nextMonth.setUTCDate(Math.min(d, lastDay));
  return nextMonth.toISOString().slice(0, 10);
}

/** Still open for new photos although its month is over. `today` is `YYYY-MM-DD` in Taipei. */
export function needsLock(album: Pick<Album, 'eventDate' | 'lockedAt'>, today: string) {
  return !album.lockedAt && today >= lockDueDate(album.eventDate);
}

/** Only links to shared Google Photos albums are accepted. */
export function isGooglePhotosShareUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (url.hostname === 'photos.app.goo.gl') return url.pathname.length > 1;
  return url.hostname === 'photos.google.com' && url.pathname.startsWith('/share/');
}

const COVER_HOST = 'lh3.googleusercontent.com';
/**
 * Google's share page is about 1.4 MB and puts `og:image` near the 1.1-millionth character
 * (measured 2026-12-11), so the whole page has to be read. The cap only guards against a runaway
 * response.
 */
const MAX_PAGE_CHARS = 3_000_000;

/**
 * Reads the preview image (`og:image`) of a shared album page. Google Photos has no API for
 * albums the site did not create, so this is the only way to show a cover. Returns null on any
 * failure; the album is then shown with a placeholder.
 */
export async function fetchAlbumCover(url: string, fetcher: typeof fetch = fetch) {
  try {
    const response = await fetcher(url, {
      redirect: 'follow',
      headers: { 'Accept-Language': 'zh-TW' },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const html = (await response.text()).slice(0, MAX_PAGE_CHARS);
    const match =
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html) ??
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html);
    if (!match) return null;
    const cover = new URL(match[1]!.replaceAll('&amp;', '&'));
    return cover.protocol === 'https:' && cover.hostname === COVER_HOST ? cover.toString() : null;
  } catch {
    return null;
  }
}
