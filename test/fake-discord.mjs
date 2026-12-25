import { EventEmitter } from 'node:events';

// A small fake discord.js for tests that only send: a Client that becomes ready after login, a channel that
// records what it is sent, and counters for loads and destroyed clients. Nothing here reaches Discord.
// ready: false gives clients that never become ready. Their destroy() never resolves, as in discord.js 14.28.1. goodbye:
// false gives others whose destroy() does not either. silent: the requests that get no answer, as ['fetch'] or ['send'].
// fails: the errors that a login, the fetch of the channel and a send to it end in, as { login, fetch, send }.
// sendable: false gives a channel that nothing can be written in, such as a category.
export function fakeDiscord({ ready = true, goodbye = ready, silent = [], fails = {}, sendable = true } = {}) {
  const clients = [];
  let loads = 0;
  const answered = async request => { if (silent.includes(request)) await new Promise(() => {}); };
  class Client extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.sent = [];
      this.destroyed = false;
      clients.push(this);
      this.channels = {
        fetch: async () => {
          await answered('fetch');
          if (fails.fetch) throw fails.fetch;
          const send = async m => { await answered('send'); if (fails.send) throw fails.send; this.sent.push(m); };
          return { isSendable: () => sendable, send, guild: { commands: { set: async () => {} } } };
        },
      };
    }
    async login() { if (fails.login) throw fails.login; if (ready) setImmediate(() => this.emit('clientReady', this)); }
    async destroy() { this.destroyed = true; if (!goodbye) await new Promise(() => {}); }
  }
  return {
    clients, loads: () => loads,
    load: async () => { loads++; return { Client, Events: { ClientReady: 'clientReady', InteractionCreate: 'interactionCreate' }, GatewayIntentBits: { Guilds: 1 } }; },
  };
}
