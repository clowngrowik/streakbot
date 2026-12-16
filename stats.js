const { DatabaseSync } = require('node:sqlite');

const MAX_STEP = 60_000; // простой бота не засчитывается
const TITLES = [[30, 'Легенда'], [20, 'Голос сервера'], [10, 'Завсегдатай'], [5, 'Собеседник'], [1, 'Новичок']];
const BADGES = [
  ['🎧 10 часов', u => u.all >= 36e6], ['💎 100 часов', u => u.all >= 36e7],
  ['🔥 Неделя подряд', u => u.best >= 7], ['🌋 Месяц подряд', u => u.best >= 30],
  ['🏃 Марафон 5 часов', u => u.longest >= 18e6],
];

module.exports = function createStats({ file, timeZone, minMinutes }) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS daily(user_id TEXT, day TEXT, ms INTEGER, PRIMARY KEY(user_id, day));
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE IF NOT EXISTS avatars(id TEXT PRIMARY KEY, url TEXT);
    CREATE TABLE IF NOT EXISTS hourly(day TEXT, hour INTEGER, ms INTEGER, PRIMARY KEY(day, hour));
    CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY, user_id TEXT, start INTEGER, end INTEGER);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);`);
  const q = sql => db.prepare(sql);
  const addTime = q('INSERT INTO daily VALUES(?,?,?) ON CONFLICT DO UPDATE SET ms = ms + excluded.ms');
  const addHour = q('INSERT INTO hourly VALUES(?,?,?) ON CONFLICT DO UPDATE SET ms = ms + excluded.ms');
  const saveUser = q('INSERT OR REPLACE INTO users VALUES(?,?)');
  const saveAvatar = q('INSERT OR REPLACE INTO avatars VALUES(?,?)');
  const open = q('INSERT INTO sessions(user_id, start, end) VALUES(?,?,?)');
  const touch = q('UPDATE sessions SET end = ? WHERE id = ?');

  const fmt = (locale, o) => new Intl.DateTimeFormat(locale, { timeZone, ...o });
  const dayFmt = fmt('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const hourFmt = fmt('en-GB', { hour: '2-digit', hourCycle: 'h23' });
  const stampFmt = fmt('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const clock = (t = Date.now()) => ({ day: dayFmt.format(t), hour: Number(hourFmt.format(t)) });
  const shift = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
  const get = (key, fallback) => q('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? fallback;
  const set = (key, value) => q('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, String(value));
  const minutes = () => Number(get('minutes', minMinutes));
  const present = new Map(); // userId -> { last, sid }

  function sync(members) {
    const now = Date.now();
    const { day, hour } = clock(now);
    const ids = new Set(members.map(m => m.id));
    for (const [id, p] of present) {
      const gap = now - p.last;
      addTime.run(id, day, Math.min(gap, MAX_STEP));
      addHour.run(day, hour, Math.min(gap, MAX_STEP));
      if (gap <= MAX_STEP) touch.run(now, p.sid);
      if (!ids.has(id) || gap > MAX_STEP) present.delete(id); else p.last = now;
    }
    for (const m of members) {
      saveUser.run(m.id, m.name);
      saveAvatar.run(m.id, m.avatar);
      if (!present.has(m.id)) present.set(m.id, { last: now, sid: open.run(m.id, now, now).lastInsertRowid });
    }
  }

  // period: число дней (0 = всё время), range: [с, по]
  function leaderboard(period = 0, range) {
    const now = clock().day;
    const [from, to] = range ?? [period ? shift(now, 1 - period) : '', now];
    const min = minutes() * 60_000;
    const map = (sql, key, value) => new Map(q(sql).all().map(r => [r[key], r[value]]));
    const names = map('SELECT * FROM users', 'id', 'name');
    const avatars = map('SELECT * FROM avatars', 'id', 'url');
    const longest = map('SELECT user_id, MAX(end - start) AS ms FROM sessions GROUP BY user_id', 'user_id', 'ms');
    const byUser = new Map();
    for (const r of q('SELECT * FROM daily ORDER BY day').all()) {
      if (!byUser.has(r.user_id)) byUser.set(r.user_id, new Map());
      byUser.get(r.user_id).set(r.day, r.ms);
    }
    return [...byUser].map(([id, days]) => {
      const active = d => (days.get(d) ?? 0) >= min;
      let total = 0, all = 0, bestDay = 0, best = 0, run = 0, prev = null, streak = 0;
      for (const [day, ms] of days) {
        all += ms;
        bestDay = Math.max(bestDay, ms);
        if (day >= from && day <= to) total += ms;
        if (ms < min) continue;
        run = prev && shift(prev, 1) === day ? run + 1 : 1;
        best = Math.max(best, run);
        prev = day;
      }
      for (let d = active(now) ? now : shift(now, -1); active(d); d = shift(d, -1)) streak++;
      const xp = Math.floor(all / 60_000); // 1 XP за минуту
      const level = Math.floor(Math.sqrt(xp / 30)) + 1;
      const u = { id, name: names.get(id) ?? id, avatar: avatars.get(id), total, all, bestDay, best, streak,
        avg: all / days.size, today: days.get(now) ?? 0, longest: longest.get(id) ?? 0, online: present.has(id),
        xp, level, title: TITLES.find(t => level >= t[0])[1] };
      u.badges = BADGES.filter(b => b[1](u)).map(b => b[0]);
      return u;
    }).filter(u => u.total > 0).sort((a, b) => b.total - a.total);
  }

  const days = (from, to) => q('SELECT day, SUM(ms) AS ms FROM daily WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day').all(from, to);

  function heatmap() { // последние 28 дней, [день недели][час]
    const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
    for (const r of q('SELECT * FROM hourly WHERE day >= ?').all(shift(clock().day, -27)))
      grid[(new Date(r.day).getUTCDay() + 6) % 7][r.hour] += r.ms;
    return grid;
  }

  const sessions = (userId = null, limit = 15) => q(`SELECT s.*, u.name FROM sessions s LEFT JOIN users u ON u.id = s.user_id
    WHERE s.user_id = COALESCE(?, s.user_id) ORDER BY start DESC LIMIT ?`).all(userId, limit);

  return { sync, leaderboard, days, heatmap, sessions, clock, shift, get, set, minutes,
    stamp: t => stampFmt.format(t), close: () => db.close() };
};

module.exports.duration = ms => `${Math.floor(ms / 36e5)} ч ${Math.floor(ms / 6e4) % 60} мин`;
