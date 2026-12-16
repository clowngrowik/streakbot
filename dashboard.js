const http = require('node:http');
const crypto = require('node:crypto');
const { duration } = require('./stats');

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const PERIODS = [[1, 'Сегодня'], [7, 'Неделя'], [30, 'Месяц'], [0, 'Всё время']];
const CSS = `:root{color-scheme:dark}body{background:#0e0b18;color:#ece8f7;font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:auto;padding:1.5rem}
a{color:#b79cff}section{background:#181329;border-radius:14px;padding:1rem;margin:1rem 0;overflow-x:auto}h2{margin:0 0 .6rem;font-size:1.05rem}
table{width:100%;border-collapse:collapse;white-space:nowrap}td,th{text-align:left;padding:.4rem;border-bottom:1px solid #2c2447}
.podium{display:flex;align-items:end;justify-content:center;gap:.6rem;text-align:center}.podium div{flex:1;max-width:11rem;background:linear-gradient(#5b32b8,#241845);border-radius:12px 12px 0 0;padding:.6rem;overflow:hidden}
.podium img{width:56px;height:56px;border-radius:50%}.bars{display:flex;align-items:end;gap:4px;height:110px}.bars i{flex:1;background:#8b5cf6;border-radius:4px 4px 0 0;min-height:2px}
.heat{display:grid;grid-template-columns:2rem repeat(24,minmax(10px,1fr));gap:3px;font-size:11px}.heat i{height:16px;border-radius:3px}
input,button{font:inherit;background:#0e0b18;color:inherit;border:1px solid #5b32b8;border-radius:8px;padding:.4rem .7rem}`;

const table = (head, rows) => `<table><tr>${head.map(h => `<th>${h}`).join('')}</tr>${rows.join('')}</table>`;
const card = (title, body) => `<section><h2>${title}</h2>${body}</section>`;
const link = (id, name) => `<a href="/?u=${esc(id)}">${esc(name)}</a>`;

function sessionsCard(stats, id) {
  return card('История сессий', table(['Участник', 'Начало', 'Конец', 'Длительность'], stats.sessions(id).map(s =>
    `<tr><td>${link(s.user_id, s.name ?? s.user_id)}<td>${stats.stamp(s.start)}<td>${stats.stamp(s.end)}<td>${duration(s.end - s.start)}`)));
}

function home(stats, period) {
  const users = stats.leaderboard(period);
  const podium = [1, 0, 2].filter(i => users[i]).map(i => {
    const u = users[i];
    return `<div style="height:${[11, 9.5, 8.5][i]}rem">${u.avatar ? `<img src="${esc(u.avatar)}" alt="">` : ''}<br>${i + 1}. ${link(u.id, u.name)}<br>${duration(u.total)}</div>`;
  }).join('');
  const tabs = PERIODS.map(([p, label]) => p === period ? `<b>${label}</b>` : `<a href="/?p=${p}">${label}</a>`).join(' | ');
  const today = stats.clock().day;
  const byDay = new Map(stats.days(stats.shift(today, -13), today).map(r => [r.day, r.ms]));
  const last = Array.from({ length: 14 }, (_, i) => stats.shift(today, i - 13));
  const max = Math.max(1, ...byDay.values());
  const grid = stats.heatmap(), peak = Math.max(1, ...grid.flat());
  const heat = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((d, n) => `<span>${d}</span>` + grid[n].map((ms, h) =>
    `<i style="background:rgba(139,92,246,${0.08 + 0.92 * ms / peak})" title="${d} ${h}:00, ${duration(ms)}"></i>`).join('')).join('');

  return `<p>${tabs}</p>` + card('🏆 Лидеры', `<div class="podium">${podium || 'Данных пока нет'}</div>` +
    table(['#', 'Участник', 'Время', 'Стрик', 'Уровень'], users.map((u, i) =>
      `<tr><td>${i + 1}<td>${u.online ? '🔊 ' : ''}${link(u.id, u.name)}<td>${duration(u.total)}<td>🔥 ${u.streak}<td>${u.level}, ${u.title}`)))
    + card('📈 Активность за 14 дней', `<div class="bars">${last.map(d => `<i style="height:${100 * (byDay.get(d) ?? 0) / max}%" title="${d}: ${duration(byDay.get(d) ?? 0)}"></i>`).join('')}</div>`)
    + card('📊 Часы пик за 28 дней', `<div class="heat">${heat}</div>`) + sessionsCard(stats);
}

function profile(stats, id) {
  const u = stats.leaderboard().find(x => x.id === id);
  if (!u) return card('Участник не найден', '<a href="/">На главную</a>');
  const rows = [['Уровень', `${u.level}, ${u.title} (${u.xp} XP)`], ['Общее время', duration(u.all)],
    ['В среднем за активный день', duration(u.avg)], ['Рекорд за день', duration(u.bestDay)],
    ['Самая длинная сессия', duration(u.longest)], ['Стрик / рекорд', `${u.streak} / ${u.best} дн.`],
    ['Значки', u.badges.join(', ') || 'пока нет']];
  return '<p><a href="/">На главную</a></p>' + card(esc(u.name), table([], rows.map(r => `<tr><td>${r[0]}<td>${r[1]}`))) + sessionsCard(stats, id);
}

module.exports = function startDashboard({ stats, status, host, port, password }) {
  if (host !== '127.0.0.1' && !password) throw new Error('Для внешнего HOST задайте DASHBOARD_PASSWORD');
  const auth = 'Basic ' + Buffer.from(`admin:${password}`).toString('base64');
  const token = crypto.randomBytes(16).toString('hex');

  const handle = (req, res) => {
    const allowed = password ? req.headers.authorization === auth : /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host);
    if (!allowed) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="StreakBot"' });
      return res.end();
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 2000) req.destroy(); });
      return req.on('end', () => {
        const f = new URLSearchParams(body);
        const min = Number(f.get('minutes')), channel = f.get('channel')?.trim() ?? '';
        if (f.get('token') !== token || !(min >= 1 && min <= 1440) || !/^(\d{17,20})?$/.test(channel)) {
          res.writeHead(400);
          return res.end('Bad request');
        }
        stats.set('minutes', min);
        stats.set('reportChannel', channel);
        res.writeHead(303, { Location: '/?settings' });
        res.end();
      });
    }
    const url = new URL(req.url, 'http://localhost');
    const settings = url.searchParams.has('settings');
    const raw = Number(url.searchParams.get('p') ?? 7);
    const period = PERIODS.some(p => p[0] === raw) ? raw : 7;
    const id = url.searchParams.get('u');
    const body = settings
      ? '<p><a href="/">На главную</a></p>' + card('⚙️ Настройки', `<form method="post"><input type="hidden" name="token" value="${token}">
        <p>Минут в день для стрика <input name="minutes" type="number" min="1" max="1440" value="${stats.minutes()}"></p>
        <p>ID канала для отчётов <input name="channel" value="${esc(stats.get('reportChannel', process.env.REPORT_CHANNEL_ID ?? ''))}"></p>
        <button>Сохранить</button></form>`)
      : id ? profile(stats, id) : home(stats, period);
    const state = status.readySince ? `🟢 в канале ${duration(Date.now() - status.readySince)}` : `🔴 ${esc(status.lastError ?? status.state)}`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${settings ? '' : '<meta http-equiv="refresh" content="60">'}<title>StreakBot</title><style>${CSS}</style>
<h1>StreakBot</h1><p>${state}, переподключений: ${Math.max(status.rebuilds, 0)}. <a href="/?settings">Настройки</a></p>${body}`);
  };
  return http.createServer((req, res) => {
    // ошибка в одном запросе не должна ронять бота
    try { handle(req, res); } catch (e) { console.error(e.message); res.writeHead(400); res.end(); }
  }).listen(port, host, () => console.log(`Dashboard: http://${host}:${port}`));
};
