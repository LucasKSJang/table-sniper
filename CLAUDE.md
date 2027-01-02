# table-sniper

table-sniper watches Resy and DoorDash for tables at restaurants that are hard to get into and sends its user the booking link. Where the user has allowed it, it also holds a table and asks, or books one under a rule. It runs on the user's own Mac or Windows PC and controls a Google Chrome of its own. `README.md` says what it does, `docs/SETUP.md` how a user sets it up, and `CONTRIBUTING.md` how to change it.

## Rules for every change

- The bot protection of Resy and DoorDash stays untouched. Write nothing that solves a puzzle, a captcha or a robot check, and nothing that goes around a block, such as a proxy or a VPN.
- Only the bot's own booking flow presses the final reservation button, never a script or a test.
- Never commit or print a secret: `.env`, logins, tokens or card data.
- Users log in themselves, in the bot's own Chrome. Nothing asks for a password.
- DoorDash gets five checks a minute, burst four, for all its restaurants together (`createPacer` in `src/platforms/doordash.mjs`), and none while it answers with 429 (too many requests). Don't raise the pace, and don't make it a setting.
- Resy may stop showing times on a network that asks for them very often. Outside release windows, a day that the bot has read waits longer the longer its times stay the same (`rereadAfter` in `src/platforms/resy.mjs`), and all Resy restaurants together read such days again about 60 times an hour at most (`createRereads`). Don't raise either, and don't make them a setting.
- At most five restaurants are on and 20 are on the list (`ON_MAX` and `ROSTER_MAX` in `src/rules.mjs`).
- `src/` stays in English (`test/english.test.mjs`).
- Tests never touch a real Chrome or a real account, and fixtures hold no personal data.

## A bot may be running from this folder

- `data/`, `.env` and `chrome-profile/` belong to the user, and an update leaves them alone. Don't open `.env` or `chrome-profile/`, and don't change `data/`.
- Whatever connects to the bot's Chrome (127.0.0.1:9286, or `TS_CDP_PORT`) acts with the user's accounts. Don't start, stop or connect to the bot or its Chrome unless the user asks for it.
- To look at the dashboard, use `npm run demo`. It shows invented data at http://127.0.0.1:8690, without the bot and without Chrome.
- `npm run resy-rehearse` opens a real booking window in the user's account. It can't book, but run it only when the user asks for it.

## Commands

| Command | What it does |
|---|---|
| `npm ci` | Installs the packages. |
| `npm test` | Runs all tests. In `extension/`, `npm ci` and `npm test` do the same for the extension. |
| `node --import ./test/keep-out.mjs --test test/rules.test.mjs` | Runs one test file. |
| `npm run demo` | Serves the dashboard with invented data. `npm run demo 8691` uses another port. |
| `npm run app` | Puts the Table Sniper app for this folder on the user's computer, in place of the one that is there. Run it only when the user asks for it. |

## Where things are

| Path | What it holds |
|---|---|
| `src/run.mjs`, `src/main.mjs` | `run.mjs` starts `main.mjs`, starts it again after a crash and keeps the computer awake. `main.mjs` connects all parts and runs one loop for each restaurant. |
| `src/machine.mjs` | What happens at one restaurant: check, alert, hold, ask and book. |
| `src/platforms/` | How the bot reads Resy and DoorDash and books there, and how often it may ask each of them. |
| `src/browser.mjs` | The one connection to the bot's Chrome. |
| `src/rules.mjs`, `src/schedule.mjs`, `src/sweep.mjs`, `src/store.mjs` | The user's list with its limits, when to check, which dates a check on DoorDash reads, and the files in `data/`. |
| `src/env.mjs` | The settings, from `.env` and the environment. |
| `src/catalog.json` | The restaurants that come with the bot. |
| `src/links.mjs`, `src/lookup.mjs`, `src/adding.mjs` | Which restaurant a pasted link means, looking it up in the bot's Chrome, and adding it to the list. |
| `src/channels/`, `src/notifier.mjs`, `src/messages.mjs`, `src/commands.mjs` | The alert apps, what the bot says, and what a chat can ask for. |
| `src/dashboard/` | The dashboard: `server.mjs` serves it, `index.html` is the page, `board.mjs` holds its logic, `glass.mjs` draws how its windows open and close, and `demo.mjs` invents the demo's data. |
| `install.sh`, `install.ps1` | What the line in the README runs on a Mac and on Windows. It puts the bot and a Node of its own (`.node/`) into `~/table-sniper`, or brings a bot that is there up to date, and then starts the setup. |
| `src/setup.mjs`, `src/setup-channels.mjs` | The setup, which `npm run setup` starts too. |
| `scripts/` | The small programs behind the start files and the `npm run` commands. `app.mjs` makes the Table Sniper app, and `open-dashboard.mjs` is what the app asks first. |
| `extension/` | The extension for Claude Desktop, which uses the dashboard's API. |
| `docs/index.html` | The project's page on the web. It repeats the README's lines to paste, its restaurants and its questions, so a change to one of them belongs in both. `test/docs.test.mjs` says where they differ. |
| `docs/81d66058514fe6a8059e9eebfbaec539.txt` | A key that lets Bing and other search engines check, when they are told about a change to the page, that its owner told them ([IndexNow](https://www.indexnow.org)). It is no secret. The name of the file and what stands in it are the same. |

## Tests

- They run with Node's own test runner. Write the test first and see it fail.
- A new test file begins with `import './keep-out.mjs';`. It keeps the test, and every program the test starts, out of this checkout's `data/` and `.env`, and away from the Table Sniper app of this computer.
- They have to pass on macOS and on Windows, so mind paths and line endings.

## Text that people read

Write full sentences in plain words for people who are not technical. Avoid jargon, and say what the person can do next.
