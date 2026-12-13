/** @jsxImportSource hono/jsx/dom */
// 「成員」頁：第一個改成元件的頁面（spike）。資料和畫面狀態都在元件裡，改動只重畫這一頁。
import { render, useEffect, useState } from 'hono/jsx/dom';
import { api } from '../api';
import { ask, tell } from '../dialog';

export interface Member {
  email: string;
  name: string;
  role: string;
  invited_by: string;
  created_at: string;
}

const ROLE_NAME: Record<string, string> = { admin: '管理員', scheduler: '排班者' };

interface Props {
  me: string;
  initial: Member[];
  onFlash: (msg: string) => void;
}

/** 掛到舊的工作台畫面裡（其他頁還沒改成元件之前用）。 */
export function mountMembers(el: HTMLElement, props: Props) {
  render(<Members {...props} />, el);
}

export function Members(props: Props) {
  const [members, setMembers] = useState(props.initial);
  const [form, setForm] = useState({ email: '', name: '', role: 'scheduler' });
  const reload = async () => setMembers(await api<Member[]>('GET', '/members'));
  useEffect(() => {
    if (!props.initial.length) reload().catch((e) => tell((e as Error).message));
  }, []);

  const invite = async (e: Event) => {
    e.preventDefault();
    try {
      await api('POST', '/members', form);
      await reload();
      props.onFlash(`已邀請 ${form.email}`);
      setForm({ email: '', name: '', role: form.role });
    } catch (err) {
      await tell((err as Error).message);
    }
  };
  const remove = async (email: string) => {
    if (!(await ask(`要移除 ${email} 嗎？`, { ok: '移除' }))) return;
    try {
      await api('DELETE', `/members/${encodeURIComponent(email)}`);
      await reload();
    } catch (err) {
      await tell((err as Error).message);
    }
  };
  const field = (key: keyof typeof form) => (e: Event) =>
    setForm({ ...form, [key]: (e.target as HTMLInputElement).value });

  return (
    <div>
      <p class="muted">
        這裡管理排服事表的權限（網站最高管理員自動具備管理員權限）。排班者可以改服事表、寫回排班結果，也可以改不能服事、行事曆、指定格子和規則；管理員另外可以改群組、崗位、特別聚會和管理成員。被邀請的人用教會官網的
        Google 或 LINE 帳號登入就能使用。
      </p>
      <form class="toolbar" onSubmit={invite}>
        <input
          type="email"
          placeholder="Google 帳號的 email"
          required
          value={form.email}
          onInput={field('email')}
        />
        <input placeholder="名字（可不填）" value={form.name} onInput={field('name')} />
        <select value={form.role} onChange={field('role')}>
          <option value="scheduler">排班者</option>
          <option value="admin">管理員</option>
        </select>
        <button class="primary" type="submit">
          邀請
        </button>
      </form>
      <div class="table-wrap">
        <table class="list">
          <tr>
            <th>email</th>
            <th>名字</th>
            <th>角色</th>
            <th>邀請人</th>
            <th></th>
          </tr>
          {members.map((m) => (
            <tr>
              <td>{m.email}</td>
              <td>{m.name}</td>
              <td>{ROLE_NAME[m.role] ?? m.role}</td>
              <td>{m.invited_by ?? ''}</td>
              <td>
                {m.email === props.me ? (
                  <span class="muted">你</span>
                ) : (
                  <button class="ghost" onClick={() => remove(m.email)}>
                    移除
                  </button>
                )}
              </td>
            </tr>
          ))}
        </table>
      </div>
    </div>
  );
}
