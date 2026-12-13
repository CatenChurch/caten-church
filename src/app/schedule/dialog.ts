// 頁內的確認框和提示框，取代瀏覽器的 confirm()／alert()。
// 有些瀏覽器（例如 Claude 的內建瀏覽器、部分 App 內嵌瀏覽器）會自動取消原生視窗，按了沒反應；
// 用 <dialog> 畫在頁面裡就沒有這個問題，樣式也跟著網站的主題。

interface DialogOptions {
  /** 確定按鈕的字，預設「確定」 */
  ok?: string;
  /** 取消按鈕的字；沒有就只顯示確定（提示框） */
  cancel?: string;
}

function open(message: string, opt: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'app-dialog';
    const text = document.createElement('p');
    text.className = 'app-dialog-text';
    text.textContent = message; // 保留換行靠 CSS white-space: pre-line
    const actions = document.createElement('div');
    actions.className = 'app-dialog-actions';
    const button = (label: string, cls: string, value: boolean) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = cls;
      b.textContent = label;
      b.addEventListener('click', () => dlg.close(value ? 'ok' : 'cancel'));
      return b;
    };
    if (opt.cancel) actions.append(button(opt.cancel, 'ghost', false));
    const ok = button(opt.ok ?? '確定', 'primary', true);
    actions.append(ok);
    dlg.append(text, actions);
    // Esc 或點旁邊：當成取消
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) dlg.close('cancel');
    });
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(dlg.returnValue === 'ok');
    });
    document.body.append(dlg);
    dlg.showModal();
    ok.focus();
  });
}

/** 問一個是非題；按確定回 true，取消、Esc 或點旁邊回 false。 */
export function ask(message: string, opt: Omit<DialogOptions, 'cancel'> = {}) {
  return open(message, { cancel: '取消', ...opt });
}

/** 告訴使用者一件事，等他按確定。 */
export async function tell(message: string): Promise<void> {
  await open(message, {});
}
