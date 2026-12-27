# table-sniper

table-sniper watches Resy and DoorDash for hard-to-get restaurant tables and sends you the booking link.

<a href="docs/GUIDE.md"><picture><source media="(max-width: 700px)" srcset="docs/images/how-it-works-phone.png"><img src="docs/images/how-it-works.png" alt="The bot on your computer uses its own Chrome to look for tables on Resy and DoorDash. It sends a link to your phone through Telegram. You tap the link and book the table. You can also pause and resume the bot from your phone."></picture></a>

As soon as the bot sees a table at a restaurant you've chosen, it sends the link to your phone. For each restaurant, you can also let it hold a table and wait for your OK, or book one under a rule you set. The bot runs on your Mac or Windows PC rather than on your phone, and that computer needs to stay on and awake while it's watching. It comes with a list of 15 New York restaurants, including Carbone, Tatiana and Lilia, and you can add any other restaurant that has a booking page on Resy or DoorDash by pasting its link. It's for booking your own table, not for reselling reservations.

> This bot isn’t affiliated with or endorsed by Resy or DoorDash. Use it at your own risk and respect each platform’s terms. Your logins stay on your own computer. Every restaurant starts in links-only mode, so the bot sends you a link and you book the table yourself. The bot will only hold or book a table for you if you turn that feature on in that restaurant’s settings.

The [picture guide](docs/GUIDE.md) shows every step on one page, from downloading the bot to booking your first table.

![On the left of the table-sniper dashboard, large yellow digits count down the 36 minutes until The Four Horsemen releases its tables. On the right, four paper tickets lie on a photo of a pizza. The front ticket says that a table at Or'esh is held for you, with the buttons Book it for me and Skip.](docs/images/dashboard.png)

The dashboard shows which restaurant will release its tables next and which tables are waiting for your answer. Click a restaurant to open its panel. There you choose what the bot may do, when it should expect new tables, and which days and times you want. The bookings and the release time in these pictures are made up.

![The list of watched restaurants shows which days and times you want at each one, when it releases its next tables and what the bot is doing there. A click opens the panel for The Four Horsemen, with the choices Links only, Hold for my OK and Book under my rule and, below them, the time when new tables come out. Then the page scrolls up to the countdown, and the ticket for Carbone comes to the front and asks whether you booked the table.](docs/images/dashboard.gif)

## Quick start

You need a Mac or a Windows PC with [Google Chrome](https://www.google.com/chrome/). You open a terminal, paste one line and press Return. If you've never used a terminal, follow the [setup guide](docs/SETUP.md) instead. It explains every step, starting with how to open one.

On a Mac, paste this line into Terminal.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.sh)"
```

If your Mac says "Possible malware, Paste blocked", check that you copied the line from this page and click "Paste Anyway". It shows this to people who rarely use Terminal, whatever command they paste.

On Windows, paste this one into Command Prompt.

```bat
powershell -c "irm https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.ps1 | iex"
```

The line downloads the bot into a new folder called `table-sniper` in your home folder, together with a copy of [Node](https://nodejs.org), the program that runs it. You don't have to install anything else, and you don't need an administrator's password. To see what the line does before you run it, read [install.sh](install.sh) or [install.ps1](install.ps1).

Then the setup starts in the same window. It asks for your time zone, the restaurants you want to watch and which alert app to use, and sends a test message to your phone. Nothing is saved until you say yes at the end. If the restaurants you want are in another city, enter that city's time zone. Your list then starts empty, and you add the restaurants on the dashboard by pasting their links.

The setup also puts an app called Table Sniper on your computer, and from then on you start the bot with that. On a Mac, press Command and the space bar, type `table sniper` and press Return. On Windows, press the Windows key, type `table sniper` and press Enter. The app starts the bot and opens its dashboard in your browser. The bot's own Chrome opens too, separate from the one you use every day.

You don't have to log in anywhere to get links. If you want the bot to hold or book a table, log in to Resy or DoorDash in the bot's Chrome, as the [setup guide](docs/SETUP.md#log-in-to-resy-or-doordash) explains. The bot never asks for your passwords.

The bot watches only while it's running and your computer is awake. The [setup guide](docs/SETUP.md) shows how to keep it running, what an alert looks like, how to let the bot hold or book a table, and what to do when something doesn't work. If you use Claude Desktop, you can also [ask Claude](docs/SETUP.md#ask-claude-to-do-it) to add a restaurant or pause the bot.

To update the bot later, close its window and paste the same line again. Your restaurants and settings stay as they are. If you no longer want the bot, the setup guide shows you how to [remove it](docs/SETUP.md#remove-the-bot).

### With Git

If you want to change the code or look at the demo first, get the bot with [Git](https://git-scm.com) and [Node](https://nodejs.org) 24 or newer. On Windows, type the lines in Command Prompt, because PowerShell may refuse to run `npm`.

```bash
git clone https://github.com/LucasKSJang/table-sniper.git
cd table-sniper
npm ci
npm run demo
```

The demo shows the dashboard with made-up data at http://127.0.0.1:8690 without watching any restaurants. Press Control-C in the terminal to end it. If Windows then asks "Terminate batch job (Y/N)?", type `y` and press Enter.

To set the bot up, type `npm run setup`. You can then start it with the Table Sniper app, or stay in the terminal and type `./start-chrome.sh` on a Mac or `.\start-chrome.bat` on Windows, and then `npm start`. While the bot runs, its dashboard is at http://127.0.0.1:8686 on the same computer. To update a bot that you got with Git, type `git pull` and then `npm ci`.

## Alert apps

The setup suggests Telegram because it's free, works on iPhone and Android, and lets you approve a held table with one tap of a button.

### Other apps

You can use these instead of Telegram or alongside it.

- **Discord** has the same buttons and is a good fit if you already use it. Setting it up takes a few more steps.
- **ntfy** shows plain notifications and doesn't require an account. The server that handles them can read every alert's text. That's ntfy.sh unless you run your own server. The notifications have no buttons, so if you use ntfy alone, you approve held tables at your computer, on the dashboard.

## Responsible use

- When Resy or DoorDash refuses a check, the bot waits before it checks that restaurant again. The wait starts at a minute and doubles with every further refusal, up to half an hour, and it's never shorter than the site asks for. If Resy only refuses to show the times for a day, the bot asks for them again at one of its next checks.
- When Resy or DoorDash shows a puzzle or a robot check, the bot leaves that restaurant alone for at least half an hour and tells you. It never solves one or looks for a way around it.
- The bot checks DoorDash no more than about five times a minute, all its restaurants together. No setting can speed this up. It checks a restaurant on Resy every 12 to 15 seconds in the few minutes around its release and about every ten minutes the rest of the time, with one to four requests per check.
- The bot watches at most five restaurants at a time.
- Please book only tables you'll use and cancel any you can't use. On DoorDash, a table the bot holds for you is out of reach for everyone else for up to five minutes.
- Resy or DoorDash may block the bot or close an account that uses one.

## How it's built

table-sniper uses plain JavaScript for Node and needs no build step. It controls a real Google Chrome through the Chrome DevTools Protocol (CDP), with one loop for each restaurant on your list. It has been built and used since October 2026.

- The bot looks for tables in a window that isn't logged in, so its checks never use your account. It uses the window you can log in to only to check whether you're logged in and to hold or book a table. That's why each restaurant you watch also has a tab open there.
- All DoorDash checks share one queue and run at a rate of five a minute, with bursts of up to four. A restaurant releasing tables goes first.
- After booking a table, the bot stops checking that restaurant until the booking date has passed. If it can't tell whether the final button worked, even because it was closed at that very moment, it assumes the booking went through and asks you to check so it doesn't book a second table.
- A small supervisor restarts the bot after a crash. You get an alert on your phone when the bot's Chrome stays closed, when a restaurant's loop gets stuck and when the supervisor gives up.
- The dashboard is a single page of HTML and JavaScript with no framework. It's served only on 127.0.0.1:8686. Each call it makes requires a token from the page, which changes every time the bot starts, so no other website can control the bot.
- The bot needs two packages, playwright-core and discord.js, each at an exact version.
- More than 1,500 tests run with Node's own test runner on macOS and Windows. None of them uses a real Chrome or a real account. The app, the start files and the line that installs the bot have also been tried with a real Chrome, on a Mac and on Windows Server 2025.

If you want to change something, please read [CONTRIBUTING.md](CONTRIBUTING.md) first.

table-sniper is made by Lucas Jang, and its code is under the [MIT license](LICENSE).

## Credits

- The dish photos are AI-generated.
- The Doto typeface is used under the [SIL Open Font License](src/dashboard/assets/OFL.txt).
