const { joinVoiceChannel } = require('@discordjs/voice');

// Autofix: одна проверка вместо нескольких обработчиков, поэтому нет двойных переподключений
module.exports = function createKeeper(client, { guildId, channelId }) {
  let connection = null;
  let notReadySince = Date.now();
  const status = { state: 'starting', readySince: null, rebuilds: -1, lastError: null };

  function fail(message) {
    if (status.lastError !== message) console.error('[voice]', message);
    status.lastError = message;
  }

  function join(guild) {
    if (connection && connection.state.status !== 'destroyed') connection.destroy();
    const conn = joinVoiceChannel({
      channelId, guildId,
      adapterCreator: guild.voiceAdapterCreator,
      selfMute: true, selfDeaf: true,
    });
    connection = conn;
    notReadySince = Date.now();
    status.rebuilds++;
    status.readySince = null;
    status.state = conn.state.status;
    conn.on('stateChange', (_, next) => {
      if (conn !== connection) return;
      status.state = next.status;
      if (next.status === 'ready') {
        status.readySince ??= Date.now();
        status.lastError = null;
      } else if (status.readySince) {
        status.readySince = null;
        notReadySince = Date.now();
      }
    });
    conn.on('error', e => fail(e.message));
  }

  function check() {
    if (!client.isReady()) return;
    try {
      const guild = client.guilds.cache.get(guildId);
      const channel = guild?.channels.cache.get(channelId);
      if (!channel) return fail('Сервер или голосовой канал не найден');
      if (!channel.permissionsFor(guild.members.me)?.has(['ViewChannel', 'Connect']))
        return fail('Нет прав View Channel / Connect');

      const state = connection?.state.status;
      const moved = state === 'ready' && guild.members.me.voice.channelId !== channelId;
      const dead = !connection || state === 'destroyed';
      const stuck = state !== 'ready' && Date.now() - notReadySince > 30_000;
      if (dead || moved || stuck) join(guild);
    } catch (e) {
      fail(e.message);
    }
  }

  function stop() {
    if (connection && connection.state.status !== 'destroyed') connection.destroy();
  }

  return { check, stop, status };
};
