// A channel is where alerts go: Telegram, Slack, Discord, ntfy.
//   Channel: { name: 'telegram' | 'slack' | 'discord' | 'ntfy', photos: boolean,
//     send(alert): Promise<void>,                    resolves once delivered, throws otherwise
//     listen?(onUpdate, { signal }): Promise<void>,  two-way channels only; runs until signal aborts
//     close?(): Promise<void> }
//   Alert: { kind, title, text, link: string | null, photo: string | null, buttons: Button[][] | null, noButtons: string | null, menu: boolean }
//     noButtons: what an app without buttons says in their place, such as where to answer. null where the alert is as good without them.
// The notifier's send(kind, text, opts) hands the alert to every channel at once and resolves as soon as one has
// delivered it, to an array holding that channel's name (['telegram']); to null when every channel failed, when the kind
// is muted, or when there is no channel. The other channels go on delivering after that, their failures logged, and
// idle() resolves once every delivery started so far has finished.
const MUTE_MS = 30 * 60_000;
export const ALWAYS_SEND = new Set([
  'approval', 'booked', 'testStop', 'released', 'confirmFailed', 'crashed', 'status', 'refused', 'slotAlert',
  'uncertain', 'holdError', 'slotFound', 'handoff', 'manualBooked', 'watchAgain', 'notYet', 'captcha', 'alreadyBooked',
]);

const reason = err => String(err?.message ?? err);

export function createNotifier({ channels = [], now = () => Date.now(), log = () => {} }) {
  const lastSent = new Map();
  const going = new Set(); // the deliveries not finished yet, for idle()

  // One channel's delivery: the photo first where the channel takes photos, then the text alone.
  async function deliver(channel, alert) {
    const mine = channel.photos ? alert : { ...alert, photo: null };
    try {
      if (mine.photo) {
        try { await channel.send(mine); return true; }
        catch (err) { log({ kind: 'notify_photo_failed', alert: alert.kind, channel: channel.name, error: reason(err) }); }
        await channel.send({ ...mine, photo: null });
        return true;
      }
      await channel.send(mine);
      return true;
    } catch (err) {
      log({ kind: 'notify_failed', alert: alert.kind, channel: channel.name, error: reason(err) });
      return false;
    }
  }

  return {
    names: channels.map(c => c.name),
    // An app that the person can answer in shows buttons too.
    hasButtons: channels.some(c => c.listen),
    // scope: one restaurant's muted alerts must not mute another's.
    async send(kind, text, { photo = null, buttons = null, noButtons = null, menu = false, link = null, scope = '', title = 'table-sniper' } = {}) {
      const key = scope ? `${scope}:${kind}` : kind;
      if (!ALWAYS_SEND.has(kind)) {
        const t = lastSent.get(key);
        if (t !== undefined && now() - t < MUTE_MS) return null;
      }
      lastSent.set(key, now());
      if (!channels.length) { console.log(`[alerts off] ${text}`); return null; }
      const alert = { kind, title, text, link, photo, buttons, noButtons, menu };
      // The first channel to deliver answers: waiting for every one held each alert back by the slowest, and kept an
      // approval from waiting for its tap meanwhile. A delivery that rejects (only a log that throws) rejects the send, as
      // Promise.all did; once the send has its answer, nothing a delivery does reaches it.
      return new Promise((resolve, reject) => {
        let failed = 0;
        for (const c of channels) {
          const run = deliver(c, alert);
          going.add(run);
          run.then(took => {
            going.delete(run);
            if (took) resolve([c.name]);
            else if (++failed === channels.length) resolve(null);
          }, err => {
            going.delete(run);
            reject(err);
          });
        }
      });
    },
    // Before the channels close (sendOnce) or the bot exits (the stalled-loop watchdog), so an alert still on its way
    // to a slow channel is not cut off.
    idle: () => Promise.allSettled([...going]).then(() => {}),
  };
}

// One restaurant's notifier: its name in front of every message and as the title, its own mute clock.
export function scopedNotifier(notifier, { scope, name }) {
  return {
    names: notifier.names,
    hasButtons: notifier.hasButtons,
    send: (kind, text, opts = {}) => notifier.send(kind, `[${name()}] ${text}`, { ...opts, scope, title: name() }),
    idle: () => notifier.idle(),
  };
}

// The names of the two-way channels: where the person can answer the bot, and change its rules too.
export const chatsOf = channels => channels.filter(c => c.listen).map(c => c.name);

// Start every two-way channel listening. They stop when `signal` aborts; one that fails is logged, not fatal.
export function startListening(channels, onUpdate, { signal, log = console.error }) {
  for (const c of channels) {
    if (!c.listen) continue;
    c.listen(onUpdate, { signal }).catch(err => log(`${c.name} stopped listening: ${reason(err)}`));
  }
}
