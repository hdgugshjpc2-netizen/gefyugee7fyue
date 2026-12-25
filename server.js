const express = require('express'), http = require('http'), crypto = require('crypto'), path = require('path'), fs = require('fs');
const { Server } = require('socket.io'), Database = require('better-sqlite3');
const env = process.env, OWNER = String(env.OWNER_TELEGRAM_ID || ''), TOKEN = env.TELEGRAM_BOT_TOKEN;
const OWNER_PHONE = env.OWNER_PHONE || '+2480975', DIR = env.DATA_DIR || env.RAILWAY_VOLUME_MOUNT_PATH || './data';
fs.mkdirSync(DIR, { recursive: true });
const db = new Database(path.join(DIR, 'nova.db'));
db.pragma('journal_mode=WAL');
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, tg TEXT UNIQUE, username TEXT UNIQUE, pass TEXT, name TEXT, role TEXT, pro_until INTEGER, phone TEXT, hide_phone INT DEFAULT 0, hide_online INT DEFAULT 0, seen INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid INT, exp INTEGER);
CREATE TABLE IF NOT EXISTS codes(tg TEXT PRIMARY KEY, code TEXT, exp INTEGER);
CREATE TABLE IF NOT EXISTS chats(id INTEGER PRIMARY KEY, type TEXT, name TEXT, key TEXT UNIQUE, owner INT);
CREATE TABLE IF NOT EXISTS members(chat INT, uid INT, lr INT DEFAULT 0, PRIMARY KEY(chat,uid));
CREATE TABLE IF NOT EXISTS msgs(id INTEGER PRIMARY KEY AUTOINCREMENT, chat INT, uid INT, type TEXT, body TEXT, reply INT, fwd TEXT, color INT, reacts TEXT DEFAULT '{}', ts INTEGER);
CREATE TABLE IF NOT EXISTS buys(id INTEGER PRIMARY KEY, tg TEXT, months INT, status TEXT DEFAULT 'new');
CREATE TABLE IF NOT EXISTS logs(tg TEXT, uid INT, what TEXT, ts INTEGER);`);
const q = (s, ...a) => db.prepare(s).get(...a), all = (s, ...a) => db.prepare(s).all(...a), run = (s, ...a) => db.prepare(s).run(...a);
const fail = m => { throw new Error(m); };
const rand = n => crypto.randomBytes(n).toString('hex');
const hash = (p, s = rand(8)) => s + ':' + crypto.scryptSync(p, s, 32).toString('hex');
const roleOf = u => u.role === 'owner' || u.role === 'guest' ? u.role : (u.pro_until === 0 || u.pro_until > Date.now()) ? 'pro' : 'normal';
const premium = u => ['pro', 'owner'].includes(roleOf(u));

function makePro(months, tg) {
  const username = 'pro_' + rand(3), password = rand(6), until = months ? Date.now() + months * 30 * 864e5 : 0;
  run('INSERT INTO users(username,pass,name,role,pro_until) VALUES(?,?,?,?,?)', username, hash(password), username, 'pro', until);
  return `اکانت پرو ساخته شد\nنام کاربری: ${username}\nرمز: ${password}\nمدت: ${months ? months + ' ماه' : 'نامحدود'}`;
}
function session(u) {
  const token = rand(32), exp = Date.now() + (u.role === 'guest' ? 36e5 : 30 * 864e5);
  run('INSERT INTO sessions VALUES(?,?,?)', token, u.id, exp);
  run('INSERT INTO logs VALUES(?,?,?,?)', u.tg, u.id, 'login', Date.now());
  const saved = chatFor('saved', 'پیام‌های ذخیره‌شده', 'saved:' + u.id, u.id); addMember(saved, u.id);
  return { token };
}
function chatFor(type, name, key, owner) {
  run('INSERT OR IGNORE INTO chats(type,name,key,owner) VALUES(?,?,?,?)', type, name, key, owner);
  return q('SELECT id FROM chats WHERE key=?', key).id;
}
const addMember = (c, u) => run('INSERT OR IGNORE INTO members(chat,uid) VALUES(?,?)', c, u);
function useCode(tg, code) {
  const r = q('SELECT * FROM codes WHERE tg=?', String(tg));
  if (!r || r.code !== String(code) || r.exp < Date.now()) fail('کد نادرست یا منقضی است');
  run('DELETE FROM codes WHERE tg=?', r.tg);
}

const app = express(); app.set('trust proxy', 1); app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));
const hits = new Map();
const ownerExists = () => !!q("SELECT 1 FROM users WHERE role='owner'");
app.get('/api/meta', (r, s) => s.json({ ownerSetup: !ownerExists() }));
app.post('/api/auth/:kind', (req, res) => {
  try {
    let h = hits.get(req.ip); if (!h || h.t < Date.now()) hits.set(req.ip, h = { n: 0, t: Date.now() + 6e4 });
    if (++h.n > 10) fail('تلاش زیاد؛ یک دقیقه صبر کنید');
    const b = req.body || {}, k = req.params.kind; let u;
    if (k === 'guest') {
      const id = run("INSERT INTO users(name,role,pro_until) VALUES(?,'guest',-1)", 'مهمان ' + rand(2)).lastInsertRowid;
      u = q('SELECT * FROM users WHERE id=?', id);
    } else if (k === 'code') {
      const tg = String(b.tg || ''); useCode(tg, b.code);
      if (tg === OWNER) u = q("SELECT * FROM users WHERE role='owner'");
      if (!u) { run("INSERT OR IGNORE INTO users(tg,name,role,pro_until) VALUES(?,?,'normal',-1)", tg, 'کاربر ' + tg); u = q('SELECT * FROM users WHERE tg=?', tg); }
    } else if (k === 'pro') {
      u = q('SELECT * FROM users WHERE username=?', String(b.username || ''));
      if (!u || hash(String(b.password || ''), u.pass.split(':')[0]) !== u.pass) fail('نام کاربری یا رمز نادرست است');
    } else if (k === 'owner') {
      if (ownerExists() || b.phone !== OWNER_PHONE || !OWNER) fail('ورود مالک در دسترس نیست');
      useCode(OWNER, b.code);
      run("INSERT INTO users(tg,name,role,phone,pro_until) VALUES(?,'مالک','owner',?,0) ON CONFLICT(tg) DO UPDATE SET role='owner',phone=excluded.phone,pro_until=0", OWNER, OWNER_PHONE);
      u = q('SELECT * FROM users WHERE tg=?', OWNER);
    } else fail('نامعتبر');
    res.json(session(u));
  } catch (e) { res.status(400).json({ error: e.message }); }
});

const server = http.createServer(app), io = new Server(server, { maxHttpBufferSize: 2e6 });
const online = new Map();
const members = c => all('SELECT uid FROM members WHERE chat=?', c).map(r => r.uid);
const toChat = (c, ev, d) => members(c).forEach(id => io.to('u' + id).emit(ev, d));
const isMember = (c, u) => q('SELECT 1 FROM members WHERE chat=? AND uid=?', c, u) || fail('دسترسی ندارید');
const view = m => m && { ...m, reacts: JSON.parse(m.reacts), name: q('SELECT name FROM users WHERE id=?', m.uid).name };

function chatList(me) {
  return all('SELECT c.*,m.lr FROM chats c JOIN members m ON m.chat=c.id WHERE m.uid=?', me.id).map(c => {
    const last = q('SELECT * FROM msgs WHERE chat=? ORDER BY id DESC LIMIT 1', c.id);
    const o = { id: c.id, type: c.type, name: c.name, mine: c.owner === me.id, last: view(last),
      unread: q('SELECT COUNT(*) n FROM msgs WHERE chat=? AND id>? AND uid!=?', c.id, c.lr, me.id).n,
      seen: q('SELECT MAX(lr) n FROM members WHERE chat=? AND uid!=?', c.id, me.id).n || 0 };
    if (c.type === 'group' || c.type === 'channel') o.invite = c.key;
    if (c.type === 'pv') {
      const p = q('SELECT u.* FROM users u JOIN members m ON m.uid=u.id WHERE m.chat=? AND u.id!=?', c.id, me.id);
      o.name = p.name;
      o.status = p.hide_online ? 'آخرین بازدید به همین تازگی‌ها' : online.has(p.id) ? 'آنلاین' : 'آفلاین';
      if (p.phone && (!p.hide_phone || me.role === 'owner')) o.status += ' | ' + p.phone;
    }
    return o;
  }).sort((a, b) => (b.last?.ts || 0) - (a.last?.ts || 0));
}

const actions = {
  init: (d, me) => ({ me: { id: me.id, tg: me.tg, name: me.name, role: roleOf(me), phone: me.phone, hide_phone: me.hide_phone, hide_online: me.hide_online }, chats: chatList(me) }),
  history: ({ chat }, me) => { isMember(chat, me.id); return { msgs: all('SELECT * FROM (SELECT * FROM msgs WHERE chat=? ORDER BY id DESC LIMIT 200) ORDER BY id', chat).map(view) }; },
  read: ({ chat }, me) => {
    isMember(chat, me.id);
    const r = run('UPDATE members SET lr=(SELECT IFNULL(MAX(id),0) FROM msgs WHERE chat=@c) WHERE chat=@c AND uid=@u AND lr<(SELECT IFNULL(MAX(id),0) FROM msgs WHERE chat=@c)', { c: chat, u: me.id });
    if (r.changes) toChat(chat, 'refresh', {});
  },
  send: ({ chat, type = 'text', body, reply, forward, color }, me) => {
    isMember(chat, me.id);
    const c = q('SELECT * FROM chats WHERE id=?', chat);
    if (c.type === 'channel' && c.owner !== me.id) fail('فقط سازنده کانال می‌تواند پیام بفرستد');
    if (c.type === 'pv' && !premium(me)) {
      const boss = q("SELECT id FROM users WHERE role='owner'");
      if (boss && members(chat).includes(boss.id) && !q('SELECT 1 FROM msgs WHERE chat=? AND uid=?', chat, boss.id)) fail('تا وقتی مالک پیام ندهد، نمی‌توانید پیام بفرستید');
    }
    let fwd = null;
    if (forward) {
      const m = q('SELECT * FROM msgs WHERE id=?', forward) || fail('پیام پیدا نشد'); isMember(m.chat, me.id);
      ({ type, body } = m); fwd = m.fwd || view(m).name;
    } else {
      if (!['text', 'voice', 'sticker'].includes(type) || typeof body !== 'string' || !body.trim()) fail('پیام خالی است');
      if (type === 'sticker' && (!premium(me) || !/^([12]?\d)$/.test(body))) fail('استیکر پریمیوم است؛ برای خرید به مالک مراجعه کنید');
      if (type === 'voice' && !body.startsWith('data:audio/')) fail('صدا نامعتبر است');
      if (body.length > (type === 'voice' ? 15e5 : 4000)) fail('پیام خیلی بزرگ است');
    }
    if (reply && !q('SELECT 1 FROM msgs WHERE id=? AND chat=?', reply, chat)) reply = null;
    run('INSERT INTO msgs(chat,uid,type,body,reply,fwd,color,ts) VALUES(?,?,?,?,?,?,?,?)', chat, me.id, type, body, reply || null, fwd, color && premium(me) ? 1 : 0, Date.now());
    toChat(chat, 'refresh', { chat });
  },
  delete: ({ id }, me) => {
    const m = q('SELECT * FROM msgs WHERE id=?', id) || fail('پیدا نشد'); isMember(m.chat, me.id);
    if (m.uid !== me.id && q('SELECT owner FROM chats WHERE id=?', m.chat).owner !== me.id) fail('فقط پیام خودتان را حذف کنید');
    run('DELETE FROM msgs WHERE id=?', id); toChat(m.chat, 'refresh', { chat: m.chat });
  },
  react: ({ id, emoji }, me) => {
    const m = q('SELECT * FROM msgs WHERE id=?', id) || fail('پیدا نشد'); isMember(m.chat, me.id);
    if (!['👍', '❤️', '😂', '💎', '🔥', '👑'].includes(emoji)) fail('نامعتبر');
    if (['💎', '🔥', '👑'].includes(emoji) && !premium(me)) fail('ری‌اکشن پولی است؛ برای خرید به مالک مراجعه کنید');
    const r = JSON.parse(m.reacts), list = r[emoji] || [];
    r[emoji] = list.includes(me.id) ? list.filter(x => x !== me.id) : [...list, me.id];
    if (!r[emoji].length) delete r[emoji];
    run('UPDATE msgs SET reacts=? WHERE id=?', JSON.stringify(r), id); toChat(m.chat, 'refresh', { chat: m.chat });
  },
  create: ({ type, name }, me) => {
    if (!['group', 'channel'].includes(type) || !String(name || '').trim()) fail('نام لازم است');
    const id = chatFor(type, String(name).slice(0, 50), rand(8), me.id); addMember(id, me.id); return { id };
  },
  join: ({ invite }, me) => {
    const c = q("SELECT * FROM chats WHERE key=? AND type IN('group','channel')", String(invite)) || fail('لینک نامعتبر است');
    addMember(c.id, me.id); return { id: c.id };
  },
  pv: ({ to }, me) => {
    const t = String(to || '').trim();
    const u = (t === 'owner' ? q("SELECT * FROM users WHERE role='owner'") : q("SELECT * FROM users WHERE tg=@t OR username=@t OR (role='guest' AND name=@t)", { t })) || fail('کاربر پیدا نشد');
    if (u.id === me.id) fail('این خود شما هستید');
    const id = chatFor('pv', '', 'pv:' + [me.id, u.id].sort((a, b) => a - b), 0); addMember(id, me.id); addMember(id, u.id); return { id };
  },
  typing: ({ chat }, me) => { isMember(chat, me.id); members(chat).filter(i => i !== me.id).forEach(i => io.to('u' + i).emit('typing', { chat, name: me.name })); },
  settings: ({ name, phone, hide_phone, hide_online }, me) => {
    run('UPDATE users SET name=?,phone=?,hide_phone=?,hide_online=? WHERE id=?', String(name || me.name).slice(0, 30), String(phone || '').slice(0, 20), +!!hide_phone, +!!hide_online, me.id);
    io.emit('refresh', {});
  },
  buy: ({ months }, me) => {
    if (!me.tg) fail('برای خرید، با آیدی عددی تلگرام وارد شوید');
    if (![0, 1, 2, 3].includes(months)) fail('نامعتبر');
    if (q("SELECT 1 FROM buys WHERE tg=? AND status='new'", me.tg)) fail('یک درخواست در انتظار دارید');
    const id = run('INSERT INTO buys(tg,months) VALUES(?,?)', me.tg, months).lastInsertRowid;
    say(OWNER, `درخواست خرید از ${me.tg}: ${months || 'نامحدود'} ماه`, [[['تایید', 'ok:' + id], ['رد کردن', 'no:' + id]]]);
  },
};

io.use((s, next) => {
  const x = q('SELECT * FROM sessions WHERE token=? AND exp>?', String(s.handshake.auth.token), Date.now());
  if (!x) return next(new Error('expired'));
  s.data = x; next();
});
io.on('connection', s => {
  const { uid, exp } = s.data;
  s.join('u' + uid); online.set(uid, (online.get(uid) || 0) + 1); io.emit('refresh', {});
  const timer = setTimeout(() => { s.emit('expired'); s.disconnect(true); }, Math.min(exp - Date.now(), 2 ** 31 - 1));
  s.onAny((ev, data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (exp < Date.now()) { s.emit('expired'); return s.disconnect(true); }
      if (!Object.hasOwn(actions, ev)) fail('نامعتبر');
      reply(actions[ev](data || {}, q('SELECT * FROM users WHERE id=?', uid)) || {});
    } catch (e) { reply({ error: e.message }); }
  });
  s.on('disconnect', () => { clearTimeout(timer); const n = online.get(uid) - 1; n ? online.set(uid, n) : online.delete(uid); io.emit('refresh', {}); });
});

// Telegram bot (long polling)
const tg = (method, body) => fetch(`${env.TG_API || 'https://api.telegram.org'}/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
function say(chat_id, text, rows) {
  if (!TOKEN || !chat_id) return;
  tg('sendMessage', { chat_id, text, reply_markup: rows && { inline_keyboard: rows.map(r => r.map(([text, callback_data]) => ({ text, callback_data }))) } }).catch(() => {});
}
function onUpdate({ message: m, callback_query: c }) {
  const from = String((m || c)?.from?.id || ''), boss = from === OWNER;
  if (m?.text?.startsWith('/start') && m.chat.type === 'private') {
    const code = String(crypto.randomInt(1e9, 1e10));
    run('INSERT OR REPLACE INTO codes VALUES(?,?,?)', from, code, Date.now() + 3e5);
    say(from, `کد ورود شما (۵ دقیقه اعتبار):\n${code}\n\n⚠️ این کد را در اختیار هیچ‌کس قرار ندهید.`);
    if (boss) say(from, 'پنل مالک', [[['پرو‌ساز', 'pro'], ['لیست کاربران', 'users'], ['خریدها', 'buys']]]);
  }
  if (!c) return;
  tg('answerCallbackQuery', { callback_query_id: c.id }).catch(() => {});
  if (!boss) return;
  const [cmd, arg] = c.data.split(':');
  if (cmd === 'pro') say(from, 'مدت اکانت؟', [[['۱ ماه', 'mk:1'], ['۲ ماه', 'mk:2'], ['۳ ماه', 'mk:3'], ['نامحدود', 'mk:0']]]);
  if (cmd === 'mk' && ['0', '1', '2', '3'].includes(arg)) say(from, makePro(+arg));
  if (cmd === 'users') {
    const text = all('SELECT u.*,(SELECT MAX(ts) FROM logs WHERE uid=u.id) t,(SELECT COUNT(*) FROM logs WHERE uid=u.id) n FROM users u WHERE tg IS NOT NULL OR username IS NOT NULL')
      .map(u => `${u.tg || u.username} | ${roleOf(u)} | ${u.phone || '-'} | ورود: ${u.n} | ${u.t ? new Date(u.t).toISOString().slice(0, 16) : '-'}`).join('\n') || 'کاربری نیست';
    for (let i = 0; i < text.length; i += 4000) say(from, text.slice(i, i + 4000));
  }
  if (cmd === 'buys') {
    const list = all("SELECT * FROM buys WHERE status='new' LIMIT 20");
    if (!list.length) say(from, 'درخواستی نیست');
    list.forEach(b => say(from, `${b.tg}: ${b.months || 'نامحدود'} ماه`, [[['تایید', 'ok:' + b.id], ['رد کردن', 'no:' + b.id]]]));
  }
  if (cmd === 'ok' || cmd === 'no') {
    const b = q("SELECT * FROM buys WHERE id=? AND status='new'", +arg);
    if (!b) return say(from, 'قبلاً بررسی شده');
    run('UPDATE buys SET status=? WHERE id=?', cmd, b.id);
    say(b.tg, cmd === 'ok' ? makePro(b.months) : 'درخواست خرید شما رد شد.');
    say(from, cmd === 'ok' ? 'تایید شد' : 'رد شد');
  }
}
async function poll(offset = 0) {
  try {
    const r = await tg('getUpdates', { offset, timeout: 30 });
    if (!r.ok) throw new Error(r.description);
    for (const u of r.result) { offset = u.update_id + 1; try { onUpdate(u); } catch (e) { console.error(e.message); } }
    setTimeout(poll, 100, offset);
  } catch (e) { console.error('bot:', e.message); setTimeout(poll, 3000, offset); }
}
server.listen(env.PORT || 3000, () => { console.log('Nova Chat ready'); if (TOKEN) tg('deleteWebhook', {}).catch(() => {}).then(() => poll()); });
