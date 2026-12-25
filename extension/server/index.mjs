// The extension's MCP server, which Claude Desktop starts with node and speaks to over stdio. Its tools (tools.mjs) call
// the bot's local dashboard API (api.mjs), found by the token file in the bot's data folder: TS_DATA_DIR, which the
// extension's settings fill in, or else ~/table-sniper/data. serveStdio serves a client of the 2025 protocol from the
// same factory as a newer one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { createApi } from './api.mjs';
import { TOOLS, createTools } from './tools.mjs';

const { version } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const dataDir = process.env.TS_DATA_DIR || path.join(os.homedir(), 'table-sniper', 'data');
const tools = createTools(createApi({ dataDir }));

const id = z.string().describe('The restaurant\'s id, as list_restaurants gives it.');
const time = z.string().nullable();
const INPUTS = {
  list_restaurants: z.object({}),
  switch_restaurant: z.object({ id, on: z.boolean().describe('True to switch the restaurant on, false to switch it off.') }),
  add_restaurant: z.object({
    link: z.string().describe('A Resy venue link or a DoorDash reservations link.'),
    store_id: z.string().optional().describe('The store_id of the restaurant the person picked, when an earlier call listed several for the link.'),
  }),
  set_wanted_times: z.object({
    id,
    wants: z.array(z.object({
      days: z.array(z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])).describe('The days of the week the entry covers.'),
      from: time.describe("The earliest table time as HH:MM in the bot's time zone, or null, with to null too, for all day."),
      to: time.describe("The latest table time as HH:MM in the bot's time zone, or null, with from null too, for all day."),
    })).max(10).describe('The wanted days and times: at most 10 entries, and an empty list means any day at any time.'),
  }),
  pause: z.object({ until: z.enum(['1h', '7am', 'inf']).describe("1h pauses for one hour, 7am until 7 am in the bot's time zone, and inf until the bot is resumed.") }),
  resume: z.object({}),
  remove_restaurant: z.object({ id }),
  show_status: z.object({}),
  list_catalog: z.object({}),
};

serveStdio(() => {
  const server = new McpServer({ name: 'table-sniper', version });
  for (const { name, description } of TOOLS) {
    // A cancelled call aborts its request to the bot, which then adds or changes nothing.
    server.registerTool(name, { description, inputSchema: INPUTS[name] }, async (args, ctx) => {
      try {
        return { content: [{ type: 'text', text: await tools[name](args, { signal: ctx.mcpReq.signal }) }] };
      } catch (err) {
        return { isError: true, content: [{ type: 'text', text: String(err?.message ?? err) }] };
      }
    });
  }
  return server;
});
