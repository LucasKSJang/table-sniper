# Contributing

table-sniper acts at real restaurants and, when its user allows it, with a real account and a real card. These rules therefore hold for every change.

## Rules

- **The bot protection of Resy and DoorDash stays untouched.** Nothing in this project solves a puzzle, a captcha or a robot check, and nothing goes around a block, for example with a proxy or a VPN. When one appears, the bot stops and says so.
- **Only the bot's own booking flow presses the final reservation button.** No script and no test ever does.
- **Secrets are never committed or printed.** That means `.env`, logins, tokens and card data.
- **Users log in themselves**, in the bot's own Chrome. The bot never asks for a password.
- **DoorDash gets five checks a minute, with a burst of four, for all its restaurants together.** This is `createPacer` in `src/platforms/doordash.mjs`. The bot sends no check while DoorDash answers with 429 (too many requests). Please don't raise the pace or turn it into a setting.
- **Resy is asked less and less often about a day whose times stay the same, and such days are read again about 60 times an hour at most, all Resy restaurants together.** This is `rereadAfter` and `createRereads` in `src/platforms/resy.mjs`. A day that has just opened and the minutes around a release don't count toward that. Resy may stop showing times on a network that asks for them very often, so please don't raise the numbers or turn them into a setting.
- **At most five restaurants are on at a time, and at most 20 are on the list.** These are `ON_MAX` and `ROSTER_MAX` in `src/rules.mjs`.
- **Everything in `src/` is in English.** `test/english.test.mjs` checks this.
- **Tests never touch a real Chrome or a real account**, and the files in `test/fixtures/` hold no personal data.

## Run it from the code

You need Node 24 or newer.

```bash
npm ci
npm test
npm run demo
```

`npm run demo` serves the dashboard with invented data at http://127.0.0.1:8690. It needs no bot and no Chrome, and it sends nothing. To use another port, type for example `npm run demo 8691`.

The table in [CLAUDE.md](CLAUDE.md#where-things-are) says what each part of the code does. To try your copy of the bot, type `npm run setup` in it. The line in the README always installs what is on `main` here, so use it for a bot of your own and not for your changes.

The extension for Claude Desktop has its own packages and its own tests:

```bash
cd extension
npm ci
npm test
```

## Tests

The tests use Node's own test runner. When you change what the bot does, add a test that fails without your change.

A new test file begins with this line:

```js
import './keep-out.mjs';
```

It keeps the test, and every program the test starts, out of the `data` folder and the `.env` file of this checkout, and away from the Table Sniper app on this computer. A bot may be running from the same folder, and a test must not read or change its files. Tests write to a temporary folder instead.

To run a single file, type for example:

```bash
node --import ./test/keep-out.mjs --test test/rules.test.mjs
```

GitHub runs all tests with Node 24 on macOS and Windows, for every push and every pull request. So please write paths and line endings that work on both.

## Send a change

Send a small fix as a pull request. Please open an issue before a bigger change, so that the idea can be talked over first. What you send is published under the [MIT license](LICENSE).

## Text that people read

The dashboard, the alerts and the setup speak to people who are not technical. Write full sentences in plain words, and say what the person can do next.
