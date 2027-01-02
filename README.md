# table-sniper

table-sniper is a free, open-source reservation bot for Resy and DoorDash. It watches for hard-to-get restaurant reservations and sends the booking link to your phone when a table opens. It works in New York, Los Angeles, Chicago, San Francisco, Miami and anywhere else restaurants take reservations on Resy or DoorDash. It runs on your own Mac or Windows PC, and you don't need to know how to program.

You'll need a computer to set it up. If you're on your phone now, send yourself a link to this page and open it on your Mac or PC later. In the meantime, you can install the app you'll use to get booking links. The setup suggests Telegram. If you already use Slack or Discord, you can get your links there instead. On Android, you can also use ntfy, which doesn't need an account. The bot can't use WhatsApp or iMessage.

**[Set it up](#quick-start)** · [See it in pictures](docs/GUIDE.md) · [Restaurants and release times](#restaurants-and-release-times) · [Questions and answers](#questions-and-answers)

<a href="docs/GUIDE.md"><picture><source media="(max-width: 700px)" srcset="docs/images/how-it-works-phone.png"><img src="docs/images/how-it-works.png" alt="The bot on your computer uses its own Chrome to look for tables on Resy and DoorDash. It sends a link to your phone through Telegram, Slack or Discord. You tap the link and book the table. In Telegram, you can also pause the bot from your phone."></picture></a>

As soon as the bot finds an open table at a restaurant you've chosen, it sends a link to your phone so you can tap it and book the table. You can also let the bot book for you. It can ask you first, or book on its own under a rule you set. The bot comes with a list of 14 New York restaurants, including Carbone, Tatiana and Lilia. New York was just the starting point because it's so hard to get a table there. To add a restaurant in any city, paste the link to its Resy or DoorDash page into the dashboard. It's for booking your own table, not for reselling reservations.

> This bot isn’t affiliated with or endorsed by Resy or DoorDash. Use it at your own risk and respect each platform’s terms. Your logins stay on your own computer. Every restaurant starts in links-only mode, so the bot sends you a link and you book the table yourself. The bot will only hold or book a table for you if you turn that feature on in that restaurant’s settings.

![On the left of the table-sniper dashboard, large yellow digits count down the 36 minutes until The Four Horsemen releases its tables. On the right, four paper tickets lie on a photo of a pizza. The front ticket says that a table at Or'esh is held for you, with the buttons Book it for me and Skip.](docs/images/dashboard.png)

The dashboard shows which restaurant will release its tables next and which tables are waiting for your answer. Click a restaurant to open its panel. There you choose what the bot may do, when it should expect new tables, and which days and times you want. The bookings and the release time in these pictures are made up.

![The list of watched restaurants shows which days and times you want at each one, when it releases its next tables and what the bot is doing there. A click opens the panel for The Four Horsemen, with the choices Links only, Hold for my OK and Book under my rule and, below them, the time when new tables come out. Then the page scrolls up to the countdown, and the ticket for Carbone comes to the front and asks whether you booked the table.](docs/images/dashboard.gif)

## Quick start

If you've never used a terminal, follow the [picture guide](docs/GUIDE.md). It shows all six steps with a picture for each. The [setup guide](docs/SETUP.md) explains them in more detail. Set aside about half an hour, or about 20 minutes if you use ntfy on an Android phone.

You need three things.

- **A Mac or a Windows PC.** The bot only watches while the computer is on and awake, so leave a laptop open and plugged in. If you can't do that all day, have it open around the time your restaurant [releases its tables](#restaurants-and-release-times).
- **[Google Chrome](https://www.google.com/chrome/)** on that computer, even if you normally use another browser.
- **A free alert app on your phone.** The setup suggests Telegram, which you join with your phone number, and shows you how to create a chat for your links. This step takes the longest, and you can do it later. If you already use Slack or Discord, you can get your links there instead. On an Android phone, [ntfy](#alert-apps) is the quickest to set up because it doesn't need an account. [WhatsApp, iMessage and text messages](#can-i-get-the-alerts-on-whatsapp-or-as-a-text-message) don't work.

To install the bot, paste one line into a terminal, a window where you type commands. It's wise to be careful with lines from websites. Before you paste this one, you can read [what it does and who made it](#what-the-line-does). Use the button in the right corner of the box to copy the line. The box shows only part of it.

**On a Mac**, press Command and the space bar, type `terminal` and press Return. Then paste this line into the window that opens and press Return. If your Mac says "Possible malware, Paste blocked", check that you copied the line from this page and click "Paste Anyway". It shows this to people who rarely use Terminal, whatever command they paste.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.sh)"
```

**On Windows**, press the Windows key, type `cmd` and press Enter. Then paste this line into the window that opens with Ctrl-V and press Enter.

```bat
powershell -c "irm https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.ps1 | iex"
```

The setup then starts in the same window. It asks for your time zone, which restaurants you want to watch and which alert app you want to use. It also sends a test message to your phone. None of your answers are saved until you say yes at the end. If the restaurants you want are in another city, enter that city's time zone. Your list then starts out empty, and you add the restaurants by pasting their links into the dashboard.

At the end, the setup offers to open Table Sniper for you. The app starts the bot and opens its dashboard in your browser. The bot also opens a Chrome window of its own, separate from the Chrome you use every day. After that, open the Table Sniper app whenever you want to start the bot. On a Mac, press Command and the space bar, type `table sniper` and press Return. On Windows, press the Windows key, type `table sniper` and press Enter.

On the dashboard, choose the days and times you want, and then leave the bot running. It can take days for a table to open at a popular restaurant. Every evening at 10 PM in the time zone you chose, the bot sends you a summary of what it did that day, so you know it's still watching.

You don't have to log in anywhere to get links. If you want the bot to hold or book a table, log in to Resy or DoorDash in the bot's Chrome, as the [setup guide](docs/SETUP.md#log-in-to-resy-or-doordash) explains. The bot never asks for your passwords. If you use Claude Desktop, you can also [ask Claude](docs/SETUP.md#ask-claude-to-do-it) to add a restaurant or pause the bot.

To update the bot later, close the window it runs in, open a new terminal and paste the same line again. Your restaurants and settings stay as they are.

### What the line does

The line creates a folder called `table-sniper` in your home folder and downloads the bot into it, along with a copy of [Node](https://nodejs.org), the program that runs the bot. The setup also adds a small app called Table Sniper that starts the bot. On a Mac, it's in the Applications folder. If you aren't an administrator, it's in the Applications folder inside your home folder. On Windows, it's in the Start menu. Nothing else on your computer changes, and nothing asks for an administrator's password or permission. To [remove the bot](docs/SETUP.md#remove-the-bot), you delete the `table-sniper` folder and the app.

Be careful with lines like this. Scammers use them too, often on pages that ask you to prove you're not a robot. Only paste a line if you know where it comes from. This line gets its script from raw.githubusercontent.com, where GitHub stores the files of its projects. The `LucasKSJang/table-sniper` part of the address stands for this project. [Lucas Jang](https://github.com/LucasKSJang) made the bot. Before you run the script, you or someone who programs can read it in [install.sh](install.sh) for a Mac or [install.ps1](install.ps1) for Windows. Use your own computer instead of one from work. If your antivirus program stops the line, leave that program on and [get help](#where-can-i-get-help).

### For programmers, with Git

If you want to change the code or look at the demo first, get the bot with [Git](https://git-scm.com) and [Node](https://nodejs.org) 24 or newer. On Windows, type the lines in Command Prompt, because PowerShell may refuse to run `npm`.

```bash
git clone https://github.com/LucasKSJang/table-sniper.git
cd table-sniper
npm ci
npm run demo
```

The demo shows the dashboard with made-up data at http://127.0.0.1:8690 without watching any restaurants. Press Control-C in the terminal to end it. If Windows then asks "Terminate batch job (Y/N)?", type `y` and press Enter.

To set the bot up, type `npm run setup`. You can then start it with the Table Sniper app, or stay in the terminal and type `./start-chrome.sh` on a Mac or `.\start-chrome.bat` on Windows, and then `npm start`. While the bot runs, its dashboard is at http://127.0.0.1:8686 on the same computer. To update a bot that you got with Git, type `git pull` and then `npm ci`.

## Restaurants and release times

Some of New York's hardest restaurants to book are already on the bot's list. Once you switch one on, the bot checks it all day. If a time is listed below, the bot watches most closely then, because that's when new tables come out.

| Restaurant | When new tables come out | You book on | What it is |
|---|---|---|---|
| The Eighty Six | no time announced, 2 weeks ahead | DoorDash | Steakhouse, West Village |
| Or'esh | 10 AM, 1 week ahead | DoorDash | Mediterranean, SoHo |
| The Corner Store | no time announced, 2 weeks ahead | DoorDash | American, SoHo |
| Straker's | 10 AM, 2 weeks ahead | Resy | Mediterranean, SoHo |
| Torrisi | 10 AM, 30 days ahead | Resy | Italian, Nolita |
| 4 Charles Prime Rib | 9 AM, 3 weeks ahead | Resy | Steakhouse, West Village |
| Carbone | 10 AM, 30 days ahead | Resy | Italian, Greenwich Village |
| Tatiana | noon, 4 weeks ahead | Resy | Afro-Caribbean, Lincoln Center |
| HUMM | noon, 3 weeks ahead | Resy | New American, West Village |
| Monkey Bar | 9 AM, 3 weeks ahead | Resy | American, Midtown East |
| Bungalow | 11 AM, 3 weeks ahead | Resy | Indian, East Village |
| Ambassadors Clubhouse | mid-month, for all of the next month | Resy | North Indian, NoMad |
| The Four Horsemen | 7 AM, 30 days ahead | Resy | New American, Williamsburg |
| Lilia | 10 AM, 4 weeks ahead | Resy | Italian, Williamsburg |

All times are New York time. They come from the restaurants themselves, [Resy's guide](https://blog.resy.com/the-one-who-keeps-the-book/toughest-restaurant-reservations-nyc/) and [The Infatuation](https://www.theinfatuation.com/new-york/guides/toughest-restaurant-reservations-nyc), and were last checked on December 30 and 31, 2026. Both guides say midnight for Straker's, but its Resy calendar opened the next date at 10 AM. If a time changes, you can update it on the dashboard. To watch any other restaurant, in New York or elsewhere, paste the link to its Resy or DoorDash page into the dashboard.

## Alert apps

The setup suggests Telegram because it's free, works on iPhone and Android, and lets you respond to the bot with one tap. You can use the other apps instead of Telegram or alongside it.

| App | What to know |
|---|---|
| **Telegram** | The alerts have buttons, so you can tell the bot that you've booked, approve a held table or pause the bot from your phone. |
| **Slack** | It's a good fit if you already use it. You create a small app of your own on Slack's website, and the alerts arrive in the channel you choose. The alerts have no buttons. |
| **Discord** | It's a good fit if you already use it. For a quick setup, you copy one address from your Discord server, and the alerts have no buttons. Creating a bot of your own there takes longer, but it gives you the same buttons as in Telegram. |
| **ntfy** | It's the quickest to set up, and you don't need an account. The alerts have no buttons. They go through ntfy.sh unless you run your own server. Whichever server you use can read the text of your alerts. On an iPhone, alerts through ntfy.sh can arrive late or not at all around the top of the hour, when many restaurants release their tables. |

An alert without buttons still gives you the booking link. If none of your apps has buttons, you use the dashboard at your computer instead. That's where you turn off a restaurant once you've booked a table there, and where you approve tables if you let the bot hold them.

WhatsApp, iMessage and text messages don't work with the bot.

## Questions and answers

### Is there a reservation bot for DoorDash?

Yes. table-sniper is a free reservation bot that works with DoorDash as well as Resy. You may know DoorDash for takeout, but some restaurants, such as The Eighty Six, take reservations there. The bot watches Resy and DoorDash at the same time and sends you the booking link the same way for both.

### Is it free?

Yes. There's no paid version, and the bot itself doesn't need an account. The code is open source under the [MIT license](LICENSE).

### Do I need to know how to program?

No. You paste one line and answer a few questions. After that, you use an app and a page in your browser. Some other reservation bots ask you to copy a token or a key out of your Resy account, but this one doesn't.

### Does it need my Resy or DoorDash password?

No. The bot looks for tables without a login, and you book on your phone as usual. You only log in if you want the bot to hold or book tables for you. You do that yourself, in the bot's own Chrome window, and the login stays on your computer.

### Can I get the alerts on WhatsApp or as a text message?

No. WhatsApp only lets businesses send messages through a program, and the bot can't send text messages, iMessages or emails either. Telegram, Slack, Discord and ntfy work on iPhone and Android, and you can use all four for free. On an iPhone, choose one of the first three, because [alerts through ntfy](#alert-apps) can arrive late or not at all there.

### Does it work outside New York?

Yes. It works with any restaurant that has a booking page on Resy or DoorDash. Enter the restaurants' time zone in the setup and paste their links into the dashboard. Only the list that comes with the bot is limited to New York.

### Can I run it on my phone?

No. The bot needs a Mac or a Windows PC, and your phone gets the links. With Telegram, or with a bot of your own on Discord, you can also pause the bot and answer it from your phone.

### Can the bot book the table for me?

Yes, if you turn it on for a restaurant and log in to Resy or DoorDash in the bot's own Chrome. The bot can ask you before it books, or book on its own under a rule you set. While it waits for your answer, it holds the table on DoorDash. Resy doesn't let anyone hold a table, so someone else can still take it. A few restaurants on Resy, such as Torrisi and 4 Charles Prime Rib, ask for a robot check. The bot never solves one, so you finish that booking yourself.

### Can I look for a table on one certain date, such as a birthday?

Yes. You tell the bot which days to leave out before and after that date. For a table on February 13, for example, add two "Exclude" rules in the restaurant's panel. One covers today through February 12, and the other covers February 14 through June 30. The bot then looks only for that date at this restaurant. For more than one date, also leave out the days between them. The [setup guide](docs/SETUP.md#5-say-which-tables-you-want) shows you where.

### What happens when I tap a link?

It opens the restaurant's page on Resy or DoorDash for that day and party size. You book the table there as usual. Log in to both on your phone beforehand, in your browser and in the app if you have it. At the most popular restaurants, a table can be gone within half a minute.

### How does the bot know that I've booked a table?

It can't see what you book through a link, so you need to tell it. Tap "I booked it" under the link, and you won't get any more links for that restaurant until the day of your reservation is over. If you tapped it by mistake, tap "Watch again" under the bot's answer. When an alert has no buttons, turn off the restaurant on the dashboard instead. The [setup guide](docs/SETUP.md#after-you-book-a-table) also says what to do if you still want another day there.

### How long does it take to get a table?

There's no way to know, and the bot can't guarantee you a table. At a popular restaurant, it can take days for one to open up. As long as the bot is running and your computer is awake, it keeps looking.

### How is it different from Resy's Notify?

Notify is part of Resy and doesn't need a computer. You choose a restaurant, a date and a time range, and Resy tells you when a table opens up. table-sniper watches Resy and DoorDash together, looks at every day and time you've chosen, and checks most often in the minutes when new tables come out. If you want, it also holds or books a table for you. You can use both at the same time.

### Can Resy or DoorDash close my account?

They can block the bot or close an account that uses one. As long as you only take links, the bot doesn't use your account at all, because it looks for tables without a login and you book them yourself. When you let it hold or book tables, it uses your account.

### Is a bot like this legal in New York?

New York has a law against trading in restaurant reservations. It bars websites and apps from listing or selling a restaurant's reservations without a written agreement with that restaurant. You can read it in [section 391-w of the General Business Law](https://www.nysenate.gov/legislation/laws/GBS/391-W). It doesn't mention people who use a program to find a table for themselves, and table-sniper neither lists nor sells reservations. This isn't legal advice, and the terms of Resy and DoorDash apply as well.

### Can I use my computer while the bot runs?

Yes. The bot works in its own Chrome, separate from yours. You can minimize its windows or lock the screen. Just don't close the windows or put the computer to sleep.

### What happens when I close my laptop or restart my computer?

The bot stops watching when you close your laptop and starts again when you open it. While it's closed, you miss any tables other people give up. The bot keeps an open laptop from falling asleep, but it can't do anything about a closed lid. If you take your laptop with you, open it a few minutes before your restaurant [releases its tables](#restaurants-and-release-times), because that's when the bot checks most often. Between 1 AM and 7 AM, it only checks restaurants that release their tables then. After a restart, open the Table Sniper app again, or [have it open by itself](docs/SETUP.md#keep-it-running) when you log in to the computer.

### Does it work on Windows?

Yes, on Windows 10 and 11. The bot's tests run on Windows after every change, and the whole setup has been tried on Windows Server 2025, which is closely related to Windows 11. If something looks different on your PC, please [open an issue](https://github.com/LucasKSJang/table-sniper/issues).

### Where can I get help?

The setup guide ends with [a list of messages](docs/SETUP.md#when-something-does-not-work) you may see and what to do about each one. If that doesn't help, [open an issue](https://github.com/LucasKSJang/table-sniper/issues). An issue is a public message on the project's GitHub page, and you need a free GitHub account to write one.

## Responsible use

- When Resy or DoorDash refuses a check, the bot waits before it checks that restaurant again. The wait starts at a minute and doubles with every further refusal, up to half an hour, and it's never shorter than the site asks for. If Resy only refuses to show the times for a day, the bot asks for them again at one of its next checks.
- When Resy or DoorDash shows a puzzle or a robot check, the bot leaves that restaurant alone for at least half an hour and tells you. It never solves one or looks for a way around it.
- The bot checks DoorDash no more than about five times a minute, all its restaurants together. No setting can speed this up. It checks a restaurant on Resy every 12 to 15 seconds in the few minutes around its release and about every ten minutes the rest of the time, with one to four requests per party size at each check.
- Resy may stop showing times on a network that asks for them very often. So the longer a day's times stay the same, the less often the bot asks for them again. Outside release times, it asks again about 60 times an hour at most, all Resy restaurants together, and up to twice as often right after a quiet hour. No setting can speed this up.
- The bot watches at most five restaurants at a time.
- Please book only tables you'll use and cancel any you can't use. On DoorDash, a table the bot holds for you is out of reach for everyone else for up to five minutes.
- Resy or DoorDash may block the bot or close an account that uses one.

## How it's built

table-sniper uses plain JavaScript for Node and needs no build step. It controls a real Google Chrome through the Chrome DevTools Protocol (CDP), with one loop for each restaurant on your list. It has been built and used since October 2026.

- The bot looks for tables in a window that isn't logged in, so its checks never use your account. It uses the window you can log in to only to check whether you're logged in and to hold or book a table. That's why each restaurant you watch also has a tab open there.
- All DoorDash checks share one queue and run at a rate of five a minute, with bursts of up to four. A restaurant releasing tables goes first.
- After booking a table, or once you've told it that you booked one, the bot stops checking that restaurant until the booking date has passed. If it can't tell whether the final button worked, even because it was closed at that very moment, it assumes the booking went through and asks you to check so it doesn't book a second table.
- A small supervisor restarts the bot after a crash. You get an alert on your phone when the bot's Chrome stays closed, when a restaurant's loop gets stuck and when the supervisor gives up.
- The dashboard is a single page of HTML and JavaScript with no framework. It's served only on 127.0.0.1:8686. Each call it makes requires a token from the page, which changes every time the bot starts, so no other website can control the bot.
- The bot needs two packages, playwright-core and discord.js, each at an exact version.
- More than 1,500 tests run with Node's own test runner on macOS and Windows. None of them uses a real Chrome or a real account. The app, the start files and the line that installs the bot have also been tried with a real Chrome, on a Mac and on Windows Server 2025.

If you want to change something, please read [CONTRIBUTING.md](CONTRIBUTING.md) first.

table-sniper is made by Lucas Jang, and its code is under the [MIT license](LICENSE).

## Credits

- The dish photos are AI-generated.
- The Doto typeface is used under the [SIL Open Font License](src/dashboard/assets/OFL.txt).
