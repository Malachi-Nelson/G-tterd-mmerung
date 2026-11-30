// Telegram plumbing: Bot API calls and checking that a Mini App sign-in is genuine.
import crypto from 'node:crypto';

export function makeBot(token) {
  const call = async (method, body) => {
    if (!token) return null;
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}),
      });
      const json = await res.json();
      if (!json.ok) console.warn(`Telegram ${method} failed: ${json.description}`);
      return json.ok ? json.result : null;
    } catch (err) {
      console.warn(`Telegram ${method} failed: ${err.message}`);
      return null;
    }
  };
  return {
    enabled: Boolean(token),
    call,
    send: (chatId, text, extra = {}) => call('sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra }),
    // Path the webhook listens on. Derived from the token so strangers cannot post fake updates.
    webhookPath: token ? `/tg/${crypto.createHash('sha256').update(token).digest('hex').slice(0, 32)}` : null,
  };
}

// Telegram signs the Mini App's initData with the bot token. Returns the user or null.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export function verifyInitData(initData, token, maxAgeSeconds = 86400, now = Date.now()) {
  if (!initData || !token) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = crypto.createHmac('sha256', secret).update(check).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || now / 1000 - authDate > maxAgeSeconds) return null;
  try {
    const user = JSON.parse(params.get('user') || 'null');
    if (!user || !user.id) return null;
    return { id: `tg${user.id}`, chatId: user.id, name: user.first_name || user.username || 'Commander' };
  } catch {
    return null;
  }
}
