import { Hono } from 'hono';
import { getSettings, viewState, type AppEnv } from '../app';
import { groupByYear, listAlbums } from '../data/albums';
import { Page } from '../views/layout';

export const albums = new Hono<AppEnv>();

albums.get('/', async (c) => {
  const [s, rows] = await Promise.all([getSettings(c), listAlbums(c.env.DB)]);
  const description = '教會活動與聚會的照片，點相簿會在 Google 相簿開啟';
  return c.html(
    <Page
      settings={s}
      view={viewState(c)}
      title="相簿"
      description={description}
      active="albums"
      breadcrumb={[{ label: '相簿', href: '/albums' }]}
      heading="相簿"
      lead={description}
    >
      <div class="container">
        {rows.length === 0 ? (
          <div class="empty-state">
            <i class="bi bi-images"></i>
            還沒有相簿
          </div>
        ) : (
          groupByYear(rows).map((group) => (
            <section class="mb-5">
              <h2 class="section-title tabular-nums">{group.year}</h2>
              <ul class="album-grid">
                {group.albums.map((album) => (
                  <li class="album-card">
                    <div class="album-cover">
                      {album.coverUrl ? (
                        <img
                          src={album.coverUrl}
                          alt=""
                          loading="lazy"
                          referrerpolicy="no-referrer"
                        />
                      ) : (
                        <i class="bi bi-images" aria-hidden="true"></i>
                      )}
                    </div>
                    <div class="album-body">
                      <a class="title" href={album.url} target="_blank" rel="noopener">
                        {album.title}
                      </a>
                      <div class="meta tabular-nums">{album.eventDate.replaceAll('-', '/')}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
        <p class="muted small">
          照片僅供瀏覽，請勿轉作商業用途。若希望移除某張有你的照片，請告訴教會辦公室。
        </p>
      </div>
    </Page>,
  );
});
