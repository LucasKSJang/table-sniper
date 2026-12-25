import fs from 'node:fs';
import path from 'node:path';
import { withRetry } from '../store.mjs';

// The dashboard's address and this start's token, for the Claude Desktop extension (extension/), which has no page to
// read the token from. Only the user can read the file. main() writes it once the dashboard holds its port, so a second
// start refused by the port lock leaves the running bot's file alone. Never printed, never committed.
export const TOKEN_FILE = 'dashboard-token.json';

export function writeTokenFile(dir, { url, token }) {
  const file = path.join(dir, TOKEN_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    withRetry(() => fs.writeFileSync(tmp, `${JSON.stringify({ url, token })}\n`, { mode: 0o600 }));
    // The mode above applies only to a file the write creates; one left behind by an earlier start keeps its own.
    fs.chmodSync(tmp, 0o600);
    withRetry(() => fs.renameSync(tmp, file));
  } catch (err) {
    // No copy of the token stays behind; the write's own error is the one reported.
    try { fs.rmSync(tmp, { force: true }); } catch { /* reported below */ }
    throw err;
  }
  return file;
}
