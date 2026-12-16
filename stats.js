const { DatabaseSync } = require('node:sqlite');

const MAX_STEP = 60_000; // простой бота не засчитывается участникам

module.exports = function createStats({ file, timeZone, minDayMs }) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS daily(user_id TEXT, day TEXT, ms INTEGER, PRIMARY KEY(user_id, day));
           CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, name TEXT);`);
  const addTime = db.prepare(`INSERT INTO daily VALUES(?,?,?)
    ON CONFLICT(user_id, day) DO UPDATE SET ms = ms + excluded.ms`);
  const saveUser = db.prepare(`INSERT INTO users VALUES(?,?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name`);

  const format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = () => format.format(Date.now());
  const shift = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
  const present = new Map(); // userId -> когда считали в последний раз

  // members: все люди, которые сейчас в войсе
  function sync(members) {
    const now = Date.now();
    const ids = new Set(members.map(m => m.id));
    for (const [id, last] of present) {
      addTime.run(id, today(), Math.min(now - last, MAX_STEP));
      if (ids.has(id)) present.set(id, now);
      else present.delete(id);
    }
    for (const m of members) {
      saveUser.run(m.id, m.name);
      if (!present.has(m.id)) present.set(m.id, now);
    }
  }

  // period: число дней, 0 = всё время
  function leaderboard(period = 0) {
    const now = today();
    const from = period ? shift(now, 1 - period) : '';
    const byUser = new Map();
    for (const r of db.prepare('SELECT * FROM daily ORDER BY day').all()) {
      if (!byUser.has(r.user_id)) byUser.set(r.user_id, new Map());
      byUser.get(r.user_id).set(r.day, r.ms);
    }
    const names = new Map(db.prepare('SELECT * FROM users').all().map(u => [u.id, u.name]));

    return [...byUser].map(([id, days]) => {
      const active = d => (days.get(d) ?? 0) >= minDayMs;
      let total = 0, best = 0, run = 0, prev = null;
      for (const [day, ms] of days) {
        if (day >= from) total += ms;
        if (ms < minDayMs) continue;
        run = prev && shift(prev, 1) === day ? run + 1 : 1;
        best = Math.max(best, run);
        prev = day;
      }
      // стрик не сгорает, пока сегодняшний день не закончился
      let streak = 0;
      for (let d = active(now) ? now : shift(now, -1); active(d); d = shift(d, -1)) streak++;
      const history = Array.from({ length: 14 }, (_, i) => active(shift(now, i - 13)));
      return { id, name: names.get(id) ?? id, total, today: days.get(now) ?? 0, streak, best, history, online: present.has(id) };
    }).filter(u => u.total > 0).sort((a, b) => b.total - a.total);
  }

  return { sync, leaderboard, close: () => db.close() };
};

module.exports.duration = ms => `${Math.floor(ms / 36e5)} ч ${Math.floor(ms / 6e4) % 60} мин`;
