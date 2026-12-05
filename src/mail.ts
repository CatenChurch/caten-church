export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Sends one email; resolves to false when it could not be sent. */
export type MailSender = (mail: Mail) => Promise<boolean>;

const DEFAULT_FROM = '茄典教會 <notify@caten-church.org>';

function parseFrom(from: string): string | { email: string; name: string } {
  const match = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(from);
  if (match && match[1]) return { name: match[1], email: match[2]! };
  return match ? match[2]! : from.trim();
}

/** Sends through Cloudflare Email Sending (`send_email` binding). */
export function emailSender(env: Env): MailSender {
  return async (mail) => {
    if (!env.EMAIL) {
      console.warn(`mail not sent (no EMAIL binding): "${mail.subject}"`);
      return false;
    }
    try {
      await env.EMAIL.send({
        to: mail.to,
        from: parseFrom(env.MAIL_FROM || DEFAULT_FROM),
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      });
      return true;
    } catch (error) {
      console.error(`mail failed for "${mail.subject}":`, error);
      return false;
    }
  };
}

export const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
