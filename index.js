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
  file: path.join(__dirname, 'data.db'),
  timeZone: env.TIMEZONE || 'UTC',
  minDayMs: Number(env.STREAK_MIN_MINUTES || 5) * 60_000,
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
      if (m && !m.user.bot) members.push({ id: m.id, name: m.displayName });
    }
    stats.sync(members);
  } finally {
    syncing = false;
  }
}

const commands = [
  new SlashCommandBuilder().setName('top').setDescription('Кто больше всех сидит в войсе')
    .addIntegerOption(o => o.setName('period').setDescription('Период')
      .addChoices({ name: '7 дней', value: 7 }, { name: '30 дней', value: 30 }, { name: 'Всё время', value: 0 })),
  new SlashCommandBuilder().setName('stats').setDescription('Время в войсе и стрик')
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
      ? `<@${id}>\nСегодня: ${duration(u.today)}\nВсего: ${duration(u.total)}\n🔥 Стрик: ${u.streak} дн. (рекорд ${u.best})`
      : 'Данных пока нет.';
  } else {
    const s = keeper.status;
    content = s.readySince ? `🟢 В канале ${duration(Date.now() - s.readySince)}` : `🔴 ${s.lastError ?? s.state}`;
  }
  await i.reply({ content, allowedMentions: { parse: [] }, flags: i.commandName === 'status' ? MessageFlags.Ephemeral : undefined })
    .catch(console.error);
});

let timers = [];
client.once(Events.ClientReady, async () => {
  console.log(`Бот запущен: ${client.user.tag}`);
  keeper.check();
  timers = [setInterval(keeper.check, 10_000), setInterval(() => track().catch(console.error), 15_000)];
  await track();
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

client.login(env.DISCORD_TOKEN);
