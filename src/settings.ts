import { drizzle } from 'drizzle-orm/d1';
import { settings as settingsTable } from './db/schema';

/**
 * Site content that used to be hard-coded in the Rails views. Values in the `settings` table
 * override these defaults, so a fresh database renders the same site as before.
 */
export const DEFAULT_SETTINGS = {
  siteName: '茄典教會',
  siteDescription:
    '大家好，這裡是茄典長老基督教會的網站，歡迎會友透過此網站查看教會最新消息與活動!',
  legalName: '財團法人台灣基督長老教會高雄中會茄典教會',
  logoUrl: '/brand.png',
  faviconUrl: '/favicon.png',
  heroImageUrl: '/images/chapel-watercolor.jpg',
  shareImageUrl: '/images/sanctuary-worship.jpg',
  phone: '076178379',
  fax: '076191553',
  taxId: '20252897',
  email: 'catenforjesus@gmail.com',
  address: '826-47 高雄市梓官區茄苳里嘉展路 467 號',
  mapEmbedUrl:
    'https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d3822.8183443691373!2d120.25129795923615!3d22.734788517827976!2m3!1f0!2f0!3f0!3m2!1i1024!2i768!4f13.1!3m3!1m2!1s0x346e0f351291d611%3A0x875c9a5e732e89d4!2z6Ie654Gj5Z-6552j6ZW36ICB5pWZ5pyDIOiMhOWFuOaVmeacgw!5e0!3m2!1szh-TW!2stw!4v1501388342293',
  sundayService: '每週日 09:50 至 11:30',
  youthFellowship: '每週六 19:00 至 21:00',
  officeHours: '二 - 日 / 09:30 - 18:00',
  facebookUrl: 'https://www.facebook.com/caten.church',
  instagramUrl: 'https://www.instagram.com/caten_church',
  threadsUrl: 'https://www.threads.com/@caten_church',
  youtubeUrl: 'https://youtube.com/channel/UC-MvdM-JEdQUsT5h7Ratc2w',
  lineUrl: 'https://line.me/R/ti/p/@caten-church',
  githubUrl: 'https://github.com/CatenChurch',
  tithingBank: '梓官農會',
  tithingBankCode: '619',
  tithingAccount: '00141211139150',
  /** Google Analytics measurement id; empty disables the tag. */
  gaMeasurementId: '',
  /** 年度行事曆的 iCal（.ics）網址；留空就不顯示「行事曆」頁。 */
  calendarIcsUrl: '',
  /** 開放中的讀經計畫年份，在後台「讀經計畫」切換；空的就不顯示「讀經」頁。 */
  readingYear: '',
  /** 服事邀請寫進的 Google 行事曆 ID；留空＝後台連結的帳號的主要行事曆。 */
  scheduleCalendarId: '',
  /** 留空就是整天的活動（跟之前手動發的邀請一樣）。 */
  scheduleCalendarSundayTime: '',
} as const;

export type SettingKey = keyof typeof DEFAULT_SETTINGS;
export type Settings = Record<SettingKey, string>;

/** How the admin settings page groups and labels the settings. */
export const SETTING_GROUPS: {
  title: string;
  note?: string;
  fields: { key: SettingKey; label: string }[];
}[] = [
  {
    title: '基本資料',
    fields: [
      { key: 'siteName', label: '站名' },
      { key: 'siteDescription', label: '網站簡介（搜尋結果與分享時顯示）' },
      { key: 'legalName', label: '法人全名（奉獻戶名）' },
    ],
  },
  {
    title: '聯絡方式',
    fields: [
      { key: 'phone', label: '電話' },
      { key: 'fax', label: '傳真' },
      { key: 'email', label: 'Email' },
      { key: 'address', label: '地址' },
      { key: 'taxId', label: '統一編號' },
      { key: 'mapEmbedUrl', label: 'Google 地圖嵌入網址' },
    ],
  },
  {
    title: '聚會與上班時間',
    fields: [
      { key: 'sundayService', label: '主日崇拜' },
      { key: 'youthFellowship', label: '青少年團契' },
      { key: 'officeHours', label: '上班時間' },
    ],
  },
  {
    title: '網路社群',
    note: '留空的社群不會出現在網站上。',
    fields: [
      { key: 'facebookUrl', label: 'Facebook' },
      { key: 'instagramUrl', label: 'Instagram' },
      { key: 'threadsUrl', label: 'Threads' },
      { key: 'youtubeUrl', label: 'YouTube' },
      { key: 'lineUrl', label: 'LINE 官方帳號（加好友連結）' },
      { key: 'githubUrl', label: 'GitHub' },
    ],
  },
  {
    title: '奉獻帳號',
    note: '這裡的資料會直接顯示在奉獻方式頁面，改錯會讓奉獻匯到別的帳戶。修改前請再三確認，每次修改都會留下紀錄。',
    fields: [
      { key: 'tithingBank', label: '金融機構' },
      { key: 'tithingBankCode', label: '銀行代碼' },
      { key: 'tithingAccount', label: '帳戶' },
    ],
  },
  {
    title: '圖片與分析',
    fields: [
      { key: 'logoUrl', label: 'Logo 網址' },
      { key: 'faviconUrl', label: 'Favicon 網址' },
      { key: 'heroImageUrl', label: '首頁主視覺圖網址' },
      { key: 'shareImageUrl', label: '分享預覽圖網址' },
      { key: 'gaMeasurementId', label: 'Google Analytics 評估 ID（例如 G-XXXXXXXXXX）' },
    ],
  },
  {
    title: '年度行事曆',
    note: '貼上公開日曆的 iCal 網址（Google 日曆：日曆設定 →「整合日曆」→「公開網址 (iCal 格式)」，日曆要先設為公開）。填了之後選單會出現「行事曆」頁，用官網的樣式列出活動，並在 /calendar.ics 提供訂閱網址；Google 日曆改了活動，官網約 15 分鐘內跟上。重複的活動只會列出第一次。留空就隱藏行事曆頁。',
    fields: [{ key: 'calendarIcsUrl', label: 'iCal（.ics）網址' }],
  },
  {
    title: '服事邀請（Google 行事曆）',
    note: '先到後台「Google 行事曆」用教會帳號連結一次。排好服事表後，在工作台按「發送到行事曆」，就會用教會帳號邀請當天服事的同工（依會員資料的姓名對到 email）。行事曆 ID 留空＝教會帳號的主要行事曆。主日時間格式例如 09:50-11:30，留空或寫錯就是整天的活動；特別聚會的時間在服事表設定的「特別聚會」各自填。',
    fields: [
      { key: 'scheduleCalendarId', label: '行事曆 ID（留空＝主要行事曆）' },
      { key: 'scheduleCalendarSundayTime', label: '主日服事時間' },
    ],
  },
];

/** The church's social accounts, in the order the site shows them; empty ones are left out. */
const SOCIAL_LINKS = [
  { key: 'facebookUrl', name: 'Facebook', label: '粉絲專頁', icon: 'facebook' },
  { key: 'instagramUrl', name: 'Instagram', label: '帳號', icon: 'instagram' },
  { key: 'threadsUrl', name: 'Threads', label: '帳號', icon: 'threads' },
  { key: 'youtubeUrl', name: 'YouTube', label: '頻道', icon: 'youtube' },
  { key: 'lineUrl', name: 'LINE', label: '官方帳號', icon: 'line' },
] as const;

export function socialLinks(s: Settings) {
  return SOCIAL_LINKS.map((link) => ({ ...link, url: s[link.key] })).filter((link) => link.url);
}

function isSettingKey(key: string): key is SettingKey {
  return key in DEFAULT_SETTINGS;
}

export async function loadSettings(db: D1Database): Promise<Settings> {
  const rows = await drizzle(db).select().from(settingsTable);
  const merged: Settings = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (isSettingKey(row.key)) merged[row.key] = row.value;
  }
  return merged;
}
