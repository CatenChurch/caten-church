import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Hono } from 'hono';
import type { Child } from 'hono/jsx';
import { setFlash, type AppContext, type AppEnv } from '../app';
import {
  fetchAlbumCover,
  findAlbum,
  isGooglePhotosShareUrl,
  listAlbums,
  lockDueDate,
  needsLock,
  type Album,
} from '../data/albums';
import { albums } from '../db/schema';
import { formatDate, parseId } from '../format';

type AdminPage = (
  c: AppContext,
  props: {
    title: string;
    crumbs?: { label: string; href: string }[];
    children: Child;
    status?: 200 | 422;
  },
) => Promise<Response>;

const albumsCrumb = { label: '相簿', href: '/admin/albums' };

interface AlbumForm {
  title: string;
  eventDate: string;
  url: string;
}
type AlbumErrors = Partial<Record<keyof AlbumForm, string>>;

function AlbumFormView(props: {
  action: string;
  values: AlbumForm;
  errors: AlbumErrors;
  submit: string;
}) {
  const { values, errors } = props;
  const cls = (field: keyof AlbumErrors) => `form-control${errors[field] ? ' is-invalid' : ''}`;
  const feedback = (field: keyof AlbumErrors) =>
    errors[field] && <div class="invalid-feedback">{errors[field]}</div>;
  return (
    <form method="post" action={props.action} novalidate>
      <div class="mb-3">
        <label class="form-label" for="title">
          相簿名稱
        </label>
        <input
          class={cls('title')}
          id="title"
          name="title"
          value={values.title}
          placeholder="聖誕靠岸中 福音茶會"
        />
        {feedback('title')}
      </div>
      <div class="mb-3">
        <label class="form-label" for="eventDate">
          活動日期
        </label>
        <input
          class={cls('eventDate')}
          id="eventDate"
          name="eventDate"
          type="date"
          value={values.eventDate}
        />
        <div class="form-text">活動後滿一個月，後台會提醒到 Google 相簿關閉「協作」。</div>
        {feedback('eventDate')}
      </div>
      <div class="mb-3">
        <label class="form-label" for="url">
          Google 相簿分享連結
        </label>
        <input
          class={cls('url')}
          id="url"
          name="url"
          type="url"
          value={values.url}
          placeholder="https://photos.app.goo.gl/..."
        />
        <div class="form-text">請貼「篩選過、可公開」的相簿連結。每次儲存都會重新抓相簿封面。</div>
        {feedback('url')}
      </div>
      <button type="submit" class="btn btn-purple">
        {props.submit}
      </button>
    </form>
  );
}

async function readAlbumForm(c: AppContext) {
  const form = await c.req.parseBody();
  const str = (key: string) => (typeof form[key] === 'string' ? form[key].trim() : '');
  const values: AlbumForm = { title: str('title'), eventDate: str('eventDate'), url: str('url') };
  const errors: AlbumErrors = {};
  if (!values.title) errors.title = '請填寫相簿名稱';
  else if (values.title.length > 100) errors.title = '名稱請在 100 字以內';
  // Round-trip through Date so impossible days such as 2026-02-31 are refused too
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(values.eventDate)
    ? new Date(`${values.eventDate}T00:00:00Z`)
    : null;
  if (
    !parsed ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== values.eventDate
  ) {
    errors.eventDate = '請填寫活動日期';
  }
  if (!isGooglePhotosShareUrl(values.url)) {
    errors.url = '請貼 Google 相簿的分享連結（photos.app.goo.gl 或 photos.google.com/share）';
  }
  return { values, errors };
}

function Status({ album, today }: { album: Album; today: string }) {
  if (album.lockedAt) {
    return <span class="badge text-bg-secondary">已鎖定 {formatDate(album.lockedAt)}</span>;
  }
  if (needsLock(album, today)) {
    return (
      <span class="badge text-bg-danger">該鎖定了（{lockDueDate(album.eventDate)} 到期）</span>
    );
  }
  return <span class="badge text-bg-success">開放上傳至 {lockDueDate(album.eventDate)}</span>;
}

export function registerAlbumRoutes(admin: Hono<AppEnv>, adminPage: AdminPage) {
  admin.get('/albums', async (c) => {
    const rows = await listAlbums(c.env.DB);
    const today = formatDate(new Date().toISOString());
    const due = rows.filter((album) => needsLock(album, today)).length;
    return adminPage(c, {
      title: '相簿',
      crumbs: [albumsCrumb],
      children: (
        <>
          <div class="d-flex flex-wrap gap-2 mb-3">
            <a class="btn btn-purple" href="/admin/albums/new">
              <i class="bi bi-plus-lg me-1"></i>新增相簿
            </a>
            <a class="btn btn-outline-primary" href="/albums" target="_blank" rel="noopener">
              看公開頁面
            </a>
          </div>
          <div class="alert alert-light small">
            活動後一個月內開放大家把照片加進相簿；滿一個月請到 Google 相簿 →
            相簿右上角「⋮」→「選項」，關閉「協作」（和「留言與按讚」），再回來按「已鎖定」。
            連結外流時，關掉「連結分享」再打開會換新連結，記得回來更新。
          </div>
          {due > 0 && (
            <div class="alert alert-danger">
              有 {due} 本相簿已滿一個月，請到 Google 相簿關閉協作。
            </div>
          )}
          <div class="table-responsive">
            <table class="table align-middle">
              <thead class="table-light">
                <tr>
                  <th>活動日期</th>
                  <th>相簿名稱</th>
                  <th>狀態</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((album) => (
                  <tr>
                    <td class="tabular-nums text-nowrap">{album.eventDate}</td>
                    <td>
                      <a href={album.url} target="_blank" rel="noopener">
                        {album.title}
                      </a>
                      {!album.coverUrl && (
                        <span class="text-danger small ms-2">（沒抓到封面）</span>
                      )}
                    </td>
                    <td>
                      <Status album={album} today={today} />
                    </td>
                    <td class="text-nowrap">
                      <form
                        method="post"
                        action={`/admin/albums/${album.id}/${album.lockedAt ? 'unlock' : 'lock'}`}
                        class="d-inline"
                      >
                        <button type="submit" class="btn btn-sm btn-outline-secondary me-1">
                          {album.lockedAt ? '改回開放' : '已鎖定'}
                        </button>
                      </form>
                      <a
                        class="btn btn-sm btn-outline-primary me-1"
                        href={`/admin/albums/${album.id}/edit`}
                      >
                        編輯
                      </a>
                      <form
                        method="post"
                        action={`/admin/albums/${album.id}/delete`}
                        class="d-inline"
                        onsubmit="return confirm('確定要從官網移除這本相簿嗎？Google 相簿裡的照片不會被刪除。')"
                      >
                        <button type="submit" class="btn btn-sm btn-outline-danger">
                          移除
                        </button>
                      </form>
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

  admin.get('/albums/new', (c) =>
    adminPage(c, {
      title: '新增相簿',
      crumbs: [albumsCrumb, { label: '新增', href: '/admin/albums/new' }],
      children: (
        <AlbumFormView
          action="/admin/albums"
          values={{ title: '', eventDate: formatDate(new Date().toISOString()), url: '' }}
          errors={{}}
          submit="新增相簿"
        />
      ),
    }),
  );

  admin.post('/albums', async (c) => {
    const { values, errors } = await readAlbumForm(c);
    if (Object.keys(errors).length > 0) {
      return adminPage(c, {
        title: '新增相簿',
        crumbs: [albumsCrumb, { label: '新增', href: '/admin/albums/new' }],
        status: 422,
        children: (
          <AlbumFormView action="/admin/albums" values={values} errors={errors} submit="新增相簿" />
        ),
      });
    }
    const coverUrl = await fetchAlbumCover(values.url);
    await drizzle(c.env.DB)
      .insert(albums)
      .values({ ...values, coverUrl });
    setFlash(
      c,
      'notice',
      coverUrl ? '新增相簿成功' : '新增相簿成功，但沒抓到封面（相簿可能還沒開連結分享）',
    );
    return c.redirect('/admin/albums');
  });

  admin.get('/albums/:id/edit', async (c) => {
    const id = parseId(c.req.param('id'));
    const album = id === null ? undefined : await findAlbum(c.env.DB, id);
    if (!album) return c.notFound();
    return adminPage(c, {
      title: '編輯相簿',
      crumbs: [albumsCrumb, { label: album.title, href: `/admin/albums/${album.id}/edit` }],
      children: (
        <AlbumFormView
          action={`/admin/albums/${album.id}`}
          values={{ title: album.title, eventDate: album.eventDate, url: album.url }}
          errors={{}}
          submit="更新相簿"
        />
      ),
    });
  });

  admin.post('/albums/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    const album = id === null ? undefined : await findAlbum(c.env.DB, id);
    if (!album) return c.notFound();
    const { values, errors } = await readAlbumForm(c);
    if (Object.keys(errors).length > 0) {
      return adminPage(c, {
        title: '編輯相簿',
        crumbs: [albumsCrumb, { label: album.title, href: `/admin/albums/${album.id}/edit` }],
        status: 422,
        children: (
          <AlbumFormView
            action={`/admin/albums/${album.id}`}
            values={values}
            errors={errors}
            submit="更新相簿"
          />
        ),
      });
    }
    // Every save looks again, so an expired cover URL is replaced. If Google does not answer this
    // time, the old cover stays as long as the link is the same.
    const sameLink = values.url === album.url;
    const coverUrl = (await fetchAlbumCover(values.url)) ?? (sameLink ? album.coverUrl : null);
    await drizzle(c.env.DB)
      .update(albums)
      .set({ ...values, coverUrl, updatedAt: new Date().toISOString() })
      .where(eq(albums.id, album.id));
    setFlash(
      c,
      'notice',
      coverUrl ? '更新相簿成功' : '更新相簿成功，但沒抓到封面（相簿可能還沒開連結分享）',
    );
    return c.redirect('/admin/albums');
  });

  for (const action of ['lock', 'unlock'] as const) {
    admin.post(`/albums/:id/${action}`, async (c) => {
      const id = parseId(c.req.param('id'));
      const album = id === null ? undefined : await findAlbum(c.env.DB, id);
      if (!album) return c.notFound();
      const now = new Date().toISOString();
      await drizzle(c.env.DB)
        .update(albums)
        .set({ lockedAt: action === 'lock' ? now : null, updatedAt: now })
        .where(eq(albums.id, album.id));
      setFlash(
        c,
        'notice',
        action === 'lock' ? `「${album.title}」已標記為鎖定` : `「${album.title}」改回開放`,
      );
      return c.redirect('/admin/albums');
    });
  }

  admin.post('/albums/:id/delete', async (c) => {
    const id = parseId(c.req.param('id'));
    const album = id === null ? undefined : await findAlbum(c.env.DB, id);
    if (!album) return c.notFound();
    await drizzle(c.env.DB).delete(albums).where(eq(albums.id, album.id));
    setFlash(c, 'notice', '已從官網移除相簿');
    return c.redirect('/admin/albums');
  });
}
