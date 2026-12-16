const http = require('node:http');
const { duration } = require('./stats');

const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

function page(users, status) {
  const up = status.readySince ? duration(Date.now() - status.readySince) : null;
  const rows = users.map(u => `<tr>
    <td>${u.online ? '🔊 ' : ''}${esc(u.name)}</td>
    <td><b>${u.streak}</b> / ${u.best}</td>
    <td class="days">${u.history.map(a => `<i class="${a ? 'on' : ''}"></i>`).join('')}</td>
    <td>${duration(u.today)}</td><td>${duration(u.total)}</td></tr>`).join('');

  return `<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30">
<title>Voice Streak</title><style>
:root{color-scheme:light dark;--bg:#f2f4fb;--text:#1b1f36;--line:#d5d9ea;--fire:#e8890c}
@media(prefers-color-scheme:dark){:root{--bg:#171a2e;--text:#e9ebf7;--line:#343957;--fire:#ffb02e}}
body{background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif;max-width:52rem;margin:auto;padding:1.5rem}
.wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}
th,td{text-align:left;padding:.6rem .5rem;border-bottom:1px solid var(--line)}
.days i{display:inline-block;width:8px;height:18px;margin-right:2px;border-radius:4px;background:var(--line)}
.days i.on{background:var(--fire)}
</style><h1>Voice Streak</h1>
<p>${up ? `🟢 Бот в канале без разрывов: ${up}` : `🔴 Нет соединения (${esc(status.state)})`}.
Переподключений: ${Math.max(status.rebuilds, 0)}.${status.lastError ? ' Ошибка: ' + esc(status.lastError) : ''}</p>
<div class="wrap"><table><tr><th>Участник<th>Стрик / рекорд<th>14 дней<th>Сегодня<th>Всего</tr>${rows}</table></div>
${users.length ? '' : '<p>Данных пока нет. Зайдите в голосовой канал, и через минуту вы появитесь здесь.</p>'}`;
}

module.exports = function startDashboard({ stats, status, host, port, password }) {
  if (host !== '127.0.0.1' && !password) throw new Error('Для внешнего HOST задайте DASHBOARD_PASSWORD');
  const auth = 'Basic ' + Buffer.from(`admin:${password}`).toString('base64');
  return http.createServer((req, res) => {
    if (password && req.headers.authorization !== auth) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="dashboard"' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page(stats.leaderboard(), status));
  }).listen(port, host, () => console.log(`Dashboard: http://${host}:${port}`));
};
