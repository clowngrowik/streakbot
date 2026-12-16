const path = require('node:path');
const { Client, Events, GatewayIntentBits, SlashCommandBuilder, MessageFlags } = require('discord.js');
const createStats = require('./stats');
const createKeeper = require('./voice');
const startDashboard = require('./dashboard');
const { duration } = createStats;

const env = process.env;
for (const key of ['DISCORD_TOKEN', 'GUILD_ID', 'VOICE_CHANNEL_ID'])
  if (!env[key]) throw new Error(`В .env не задано ${key}`);

const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
const stats = createStats({
  file: path.join(env.DATA_DIR || __dirname, 'data.db'),
  timeZone: env.TIMEZONE || 'UTC',
  minMinutes: Number(env.STREAK_MIN_MINUTES || 5),
});
const keeper = createKeeper(client, { guildId: env.GUILD_ID, channelId: env.VOICE_CHANNEL_ID });

let syncing = false;
async function track() {
  const guild = client.guilds.cache.get(env.GUILD_ID);
  if (syncing || !client.isReady() || !guild) return;
  syncing = true;
  try {
    const members = [];
    for (const vs of [...guild.voiceStates.cache.values()]) {
      if (vs.channelId !== env.VOICE_CHANNEL_ID) continue;
      const m = vs.member ?? await guild.members.fetch(vs.id).catch(() => null);
      if (m && !m.user.bot) members.push({ id: m.id, name: m.displayName, avatar: m.displayAvatarURL({ size: 128 }) });
    }
    stats.sync(members);
  } finally {
    syncing = false;
  }
}

const commands = [
  new SlashCommandBuilder().setName('top').setDescription('Кто больше всех сидит в войсе')
    .addIntegerOption(o => o.setName('period').setDescription('Период')
      .addChoices({ name: 'Сегодня', value: 1 }, { name: '7 дней', value: 7 }, { name: '30 дней', value: 30 }, { name: 'Всё время', value: 0 })),
  new SlashCommandBuilder().setName('stats').setDescription('Время в войсе и стрик')
    .addUserOption(o => o.setName('user').setDescription('Участник')),
  new SlashCommandBuilder().setName('sessions').setDescription('Последние голосовые сессии')
    .addUserOption(o => o.setName('user').setDescription('Участник')),
  new SlashCommandBuilder().setName('status').setDescription('Состояние бота'),
];

client.on(Events.InteractionCreate, async i => {
  if (!i.isChatInputCommand() || i.guildId !== env.GUILD_ID) return;
  let content;
  if (i.commandName === 'top') {
    const rows = stats.leaderboard(i.options.getInteger('period') ?? 7).slice(0, 10);
    content = rows.map((u, n) => `${n + 1}. <@${u.id}>: ${duration(u.total)}, 🔥 ${u.streak}`).join('\n') || 'Данных пока нет.';
  } else if (i.commandName === 'stats') {
    const id = (i.options.getUser('user') ?? i.user).id;
    const u = stats.leaderboard().find(x => x.id === id);
    content = u
      ? `<@${id}>: уровень ${u.level}, ${u.title} (${u.xp} XP)\nОбщее время: ${duration(u.all)}\nВ среднем за день: ${duration(u.avg)}\nРекорд за день: ${duration(u.bestDay)}\n🔥 Стрик: ${u.streak} дн. (рекорд ${u.best})\nЗначки: ${u.badges.join(', ') || 'пока нет'}`
      : 'Данных пока нет.';
  } else if (i.commandName === 'sessions') {
    content = stats.sessions(i.options.getUser('user')?.id ?? i.user.id, 10)
      .map(x => `${stats.stamp(x.start)} – ${stats.stamp(x.end)}: ${duration(x.end - x.start)}`).join('\n') || 'Сессий пока нет.';
  } else {
    const s = keeper.status;
    content = s.readySince ? `🟢 В канале ${duration(Date.now() - s.readySince)}` : `🔴 ${s.lastError ?? s.state}`;
  }
  await i.reply({ embeds: [{ color: 0x8b5cf6, title: 'StreakBot', description: content }], allowedMentions: { parse: [] }, flags: i.commandName === 'status' ? MessageFlags.Ephemeral : undefined })
    .catch(console.error);
});

// Отчёт за прошлую неделю: по понедельникам с 10:00
async function report() {
  const channelId = stats.get('reportChannel', env.REPORT_CHANNEL_ID);
  if (!channelId) return;
  const { day, hour } = stats.clock();
  const weekday = (new Date(day).getUTCDay() + 6) % 7;
  const monday = stats.shift(day, -weekday);
  if (stats.get('lastReport') === monday || (weekday === 0 && hour < 10)) return;
  const range = [stats.shift(monday, -7), stats.shift(monday, -1)];
  const users = stats.leaderboard(0, range);
  if (!users.length) return;
  const channel = await client.channels.fetch(channelId);
  if (channel.guildId !== env.GUILD_ID) return;
  const top = users.slice(0, 5).map((u, n) => `${n + 1}. <@${u.id}>: ${duration(u.total)}`).join('\n');
  const busiest = stats.days(...range).sort((a, b) => b.ms - a.ms)[0];
  const total = users.reduce((sum, u) => sum + u.total, 0);
  await channel.send({ allowedMentions: { parse: [] }, embeds: [{ color: 0x8b5cf6, title: 'StreakBot: итоги недели',
    description: `${top}\n\nОбщее время: ${duration(total)}\nУчастников: ${users.length}\nСамый активный день: ${busiest.day}` }] });
  stats.set('lastReport', monday);
}

let timers = [];
client.once(Events.ClientReady, async () => {
  console.log(`Бот запущен: ${client.user.tag}`);
  keeper.check();
  timers = [setInterval(keeper.check, 10_000), setInterval(() => track().catch(console.error), 15_000),
    setInterval(() => report().catch(console.error), 600_000)];
  await track();
  report().catch(console.error);
  await client.guilds.cache.get(env.GUILD_ID)?.commands.set(commands).catch(console.error);
});
client.on(Events.VoiceStateUpdate, () => track().catch(console.error));
client.on(Events.Error, console.error);
process.on('unhandledRejection', console.error);

const server = startDashboard({
  stats, status: keeper.status,
  host: env.HOST || '127.0.0.1', port: Number(env.PORT || 3000), password: env.DASHBOARD_PASSWORD,
});

async function shutdown() {
  timers.forEach(clearInterval);
  await track().catch(console.error);
  keeper.stop();
  server.close();
  await client.destroy();
  stats.close();
  process.exit(0);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);

// без выхода из процесса бот с неверным токеном «висел» бы с работающим дашбордом
client.login(env.DISCORD_TOKEN).catch(e => {
  console.error('Не удалось войти в Discord:', e.message);
  process.exit(1);
});
