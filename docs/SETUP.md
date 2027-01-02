# Setting up table-sniper

This guide walks you through setting up table-sniper, a free bot that watches Resy and DoorDash for the tables you want and sends the booking link to your phone. You don't need to know how to program. You paste one line and answer some questions. If you'd rather follow pictures, open the [picture guide](GUIDE.md). If you're comfortable with a terminal, the [quick start](../README.md#quick-start) is shorter.

The steps cover both Mac and Windows. In the later sections, click "On Windows" to open the instructions for Windows. The bot's tests run on Windows after every change. A script has also gone through the setup, the app, the start files and the commands in this guide on Windows Server 2025, which is closely related to Windows 11.

Once the bot is running, you can learn more in these sections.

- [What happens at a release](#what-happens-at-a-release)
- [What an alert looks like](#what-an-alert-looks-like)
- [After you book a table](#after-you-book-a-table)
- [Let the bot hold or book a table](#let-the-bot-hold-or-book-a-table)
- [Add another restaurant](#add-another-restaurant)
- [Keep it running](#keep-it-running)
- [Pause, stop and update](#pause-stop-and-update)
- [Remove the bot](#remove-the-bot)
- [Ask Claude to do it](#ask-claude-to-do-it)
- [Your files and their copies](#your-files-and-their-copies)
- [Get the bot with Git](#get-the-bot-with-git)
- [When something does not work](#when-something-does-not-work)

## What you need

- The bot runs on a Mac with macOS 13.5 or newer, or on a PC with Windows 10 or 11. You can't set it up on a phone. The computer has to stay on and awake while the bot watches for tables, so leave a laptop open and plugged in. If you can't do that all day, have it open around the time your restaurant [releases its tables](../README.md#restaurants-and-release-times).
- The bot needs [Google Chrome](https://www.google.com/chrome/) on the computer it runs on, even if you normally use another browser.
- The links come to your phone through a free app. The setup suggests Telegram. If you already use Slack or Discord, you can get your links there instead. ntfy works too and doesn't need an account, but it's less reliable on an iPhone. The bot can't use WhatsApp, iMessage or text messages.
- To book a table, you need an account with Resy or DoorDash, depending on where the restaurant takes reservations. The bot can send you links without one.

## 1. Open a terminal

A terminal is a window where you type commands instead of clicking.

**On a Mac**, hold down Command, press the space bar, type `Terminal` and press Return. To copy something from this window, drag over it with the mouse and press Command-C.

**On Windows**, press the Windows key, type `cmd` and press Enter. The window that opens is called Command Prompt. Wherever this guide says Return, press Enter. To copy something from this window, drag over it with the mouse and then right-click. Don't use Ctrl-C for that, because it can stop what's running in the window.

## 2. Install table-sniper

Copy the line for your computer with the button in the right corner of its box. The box only shows part of the line.

**On a Mac**, paste this line into the terminal with Command-V and press Return. Your Mac may show the words "Possible malware, Paste blocked". If you rarely use Terminal, it can show this warning for any command that you paste from a website. Check that you copied the line from this page, and click "Paste Anyway".

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.sh)"
```

**On Windows**, paste this line into Command Prompt with Ctrl-V and press Enter.

```bat
powershell -c "irm https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.ps1 | iex"
```

The line creates a folder called `table-sniper` in your home folder and downloads the bot into it, along with a copy of Node, the program that runs the bot. On Windows, your home folder is your user folder, where you'll also find Documents and Downloads. This takes a minute or two, and you don't need a password. If something goes wrong along the way, the terminal tells you what it was. Nothing is installed then, so you can paste the same line again.

To see what the line does before you run it, read [install.sh](../install.sh), or [install.ps1](../install.ps1) for Windows. If you'd rather use Git, there's [another way](#get-the-bot-with-git) to get the bot.

## 3. Answer the setup's questions

When the bot is on your computer, the setup starts in the same window. When a question suggests an answer, press Return to accept it. None of your answers are saved until you say yes at the end. If you stop before that, paste the line from step 2 again, and the setup starts over.

1. **Choose the time zone.** For restaurants in New York, use `America/New_York` even if you're somewhere else, because they release tables on New York time. For restaurants in another city, enter that city's time zone. Your list then starts out empty, and you [add the restaurants](#add-another-restaurant) once the bot is running.
2. **Choose your restaurants.** The setup lists the 14 New York restaurants that come with the bot. Type the numbers of up to five restaurants, such as `1,7`. Then enter your group size, such as `4`. You can also enter more than one number, such as `2,4`. You can change this later on the dashboard and add restaurants that aren't on the list. That's also where you choose the days and times.
3. **Set up Telegram.** You'll get your alerts in a chat of your own, and you set it up here. The account that sends them is free. Telegram calls it a bot because a program runs it. The setup shows you each step on the screen. If you'd rather do this later, type `s`.
   - Install Telegram on your phone and sign up there. Open it on this computer too, in the app or at https://web.telegram.org, so you can copy and paste. Either one shows a code and tells you how to scan it with Telegram on your phone.
   - Search for @BotFather and press "Start". This is Telegram's own account for creating bots, and it has a blue check mark. Send it `/newbot`. It asks for a name first, and you can choose any name. The username it asks for next has to end in `bot`, and nobody else can have it yet. The setup suggests one you can copy.
   - It replies with a link to your new chat and a token made up of a number, a colon and a long string of letters and digits. Copy the token. Keep it to yourself, because anyone who has it can read and send your bot's messages.
   - In the same reply, click the link that starts with `t.me` and press "Start" in the chat that opens. Your alerts will arrive there.
   - Go back to the terminal and paste the token. The setup shows you who pressed "Start" and asks if that's you. Type `yes`, and you'll get a test message on your phone.
4. **Answer the last questions.** The setup shows you what it will save and where. Type `yes`. It also puts an app called Table Sniper on your computer and offers to open it. Press Return to open it.

If you already use Slack or Discord, you can type `slack` or `discord` when the setup suggests Telegram. On an Android phone, you can also type `ntfy`. It's the quickest to set up and doesn't need an account. To see all the apps or use more than one, type `o` instead. Then type the numbers of the apps you want, such as `2` or `1,4`.

<details>
<summary>Slack, step by step</summary>

In Slack, your alerts come from a small app of your own that can only post in the channel you choose. The alerts have no buttons. So once you've booked a table, you turn off that restaurant on the dashboard, at your computer. If you ever let the bot hold tables, you'll approve them there too.

1. Install Slack on your phone and sign in. If your company doesn't let you add apps, or you'd rather keep your alerts out of its workspace, create a free workspace of your own at https://slack.com/get-started.
2. On this computer, open https://api.slack.com/apps, sign in and press "Create New App". If Slack asks how you want to start, choose "Pick features" or "From scratch", whichever appears. Give the app a name and choose your workspace.
3. Open "Incoming Webhooks" on the left and turn on "Activate Incoming Webhooks".
4. Everyone in the channel you choose gets a notification for every alert. If you share the workspace with others, create a private channel for yourself first. Then press "Add New Webhook" at the bottom of the page, choose the channel and confirm.
5. Slack shows you an address that starts with `https://hooks.slack.com/services/`. Copy the entire address and paste it into the setup. Keep it to yourself, because anyone who has it can post in your channel.

At the end, a test message arrives in that channel.

Slack silences notifications on your phone while you use Slack on a computer and for up to ten minutes afterward. To get every link on your phone right away, open "Preferences" in Slack on this computer, and then "Notifications". Under "When I'm not active on desktop", choose "Immediately, even if I'm active".

</details>

<details>
<summary>Discord, step by step</summary>

There are two ways to connect Discord, and the setup asks which one you'd like to use. Either way, install the Discord app on your phone and open Discord on this computer too.

For **the quick way**, you copy one address from your Discord server. The alerts have no buttons. So once you've booked a table, you turn off that restaurant on the dashboard, at your computer. If you ever let the bot hold tables, you'll approve them there too.

1. Press + at the end of your list of servers and choose "Create My Own". That gives you a server just for you.
2. Click the server's name at the top, choose "Server Settings" and then "Integrations", and press "Create Webhook".
3. Open the new webhook in the list, press "Copy Webhook URL" and paste the address into the setup. Keep it to yourself, because anyone who has it can post in your channel.

At the end, a test message arrives in that channel.

With **a bot of your own**, the alerts have the same buttons as in Telegram. This takes longer, and the setup tells you what to enter as you go.

1. Open https://discord.com/developers/applications and log in. Press "New Application" and give it a name.
2. Open the "Bot" page, press "Reset Token" and copy the token. Discord shows it only once. Keep it to yourself, because anyone who has it can use your bot.
3. Open the "General Information" page and copy the Application ID.
4. In Discord itself, press + at the end of your list of servers and choose "Create My Own".
5. The setup shows you a link. Open it, choose your new server and press "Authorize" to let your bot join.
6. In Discord's settings, open "Advanced" and turn on "Developer Mode". Right-click the channel for your alerts and press "Copy Channel ID". Then right-click your own name and press "Copy User ID". Only the person with this ID can answer the alerts.

At the end, a test message arrives in that channel. Once the bot is running, you can also type `/status`, `/pause` and `/resume` there.

Discord may delay phone notifications while you use it on a computer. To get every link sooner, open Discord's settings on this computer, choose "Notifications" and select the shortest timeout for push notifications.

</details>

<details>
<summary>ntfy, step by step</summary>

ntfy shows plain notifications on your phone, and you don't need an account.

1. The setup asks which server to use for the alerts. Press Return for `https://ntfy.sh` unless you run your own server.
2. Install the ntfy app from the App Store or Google Play and allow it to send notifications.
3. The setup shows you a topic, which is a code of 16 lowercase letters like `kmtr-qxdw-hupn-brgc`. Press + in the app, type the code with the hyphens and subscribe. Keep it to yourself, because anyone who knows it can read your alerts.
4. On an Android phone, turn on "Instant delivery" for this topic. Without it, alerts can come late.
5. The setup sends a test message and asks whether it arrived.

There are three things to know about ntfy.

- On an iPhone, alerts through ntfy.sh can arrive late or not at all around the top of the hour, when many restaurants release their tables. Telegram is more reliable there.
- The server can read the text of every alert.
- The notifications have no buttons. If none of your apps has buttons, you use the dashboard at your computer to turn off a restaurant once you've booked a table there, and to approve a held table. Every restaurant starts in "Links only" mode, which never holds a table, so at first there's nothing to approve.

</details>

## 4. Start the bot

If you let the setup open Table Sniper, the bot is already starting. If you didn't, or whenever you want to start it again, open the app like this.

**On a Mac**, hold down Command, press the space bar, type `table sniper` and press Return.

**On Windows**, press the Windows key, type `table sniper` and press Enter.

The bot runs in a new window that opens when you start the app. On a Mac, that's a Terminal window. The bot's own Chrome opens too, separate from the Chrome you use every day. After a few seconds, the bot's dashboard opens in your browser, and you get a message on your phone saying table-sniper has started and listing the restaurants it watches. You don't need the window where you answered the setup's questions any more.

Leave the bot's window and the bot's Chrome open. You can minimize both, but if you close the bot's window, the bot stops. In its Chrome, the bot opens a tab for each restaurant it watches. It also opens a second, minimized window where it looks for tables without a login. If you close one of these two Chrome windows, the bot opens it again at its next check, minimized. Please don't use this Chrome for anything else.

A little later, the bot also tells you that its Chrome isn't logged in to Resy or DoorDash. You don't need a login for links, so you can ignore that message. You only need one if you want to [let the bot hold or book a table](#let-the-bot-hold-or-book-a-table).

From now on, this app is all you need. When the bot is already running, the app just opens the dashboard. To keep it at hand on a Mac, drag Table Sniper from your Applications folder to the Dock. If you don't see it there, your account isn't an administrator of this Mac, and you'll find the app in the Applications folder inside your home folder. On Windows, search for the app again, right-click it and choose "Pin to taskbar".

## 5. Say which tables you want

The page that has just opened in your browser is the dashboard. If you closed it, open Table Sniper again, or go to http://127.0.0.1:8686. It opens only on the computer running the bot. You can't open it on your phone.

At first, the bot looks for tables on any day and at any time for the party sizes you entered in the setup, so you may get a lot of links for one restaurant. The dashboard then says "Any day, any time" under the restaurant's name. At each check, the bot sends up to three links for a restaurant, starting with the nearest day and, on the same day, with the times closest to 7:00 PM. The rest follow at the next checks.

To get only the tables you want, click "Any day, any time". Until you've chosen days and times somewhere, the button "Choose days, times and people" under the big countdown takes you to the same place. The panel opens at "Party sizes", where you see what you entered in the setup. To change it, enter another number and press "Save". If more than one number is fine, put a comma between them, such as `2, 4`.

Right below that, under "Wanted days and times", check the boxes for the days you want, enter the earliest and latest times, and press "Add". For dinner on a Friday, check "Fri" and enter 6:00 PM as the earliest time and 9:00 PM as the latest. The line under the restaurant's name then says "Fri, 6:00–9:00 PM", and you can click it again to change that. Each restaurant has its own days and times, so do this for each one you watch.

The bot will also tell you about Fridays in the weeks to come. If only certain dates work for you, tell it which days to leave out. Further down in the panel, under "Rules", choose "Exclude". Enter the first and the last day you don't want, leave the times empty and press "Add".

- **For this week only**, leave out the days from next Monday to a day some months ahead.
- **For one date, such as a birthday**, add two of these rules. The first goes from today to the day before your date, and the second from the day after it to a day some months ahead. With both rules, the bot looks only for that date at this restaurant, so you won't get links for other dates there.
- **For more than one date**, also leave out the days between them. For January 22 and February 13, you'd add three rules. The first runs from today to January 21, the second from January 23 to February 12, and the third from February 14 to a day some months ahead.

To hear about those days again, delete the rule.

That was the last step. When a table opens up, you'll get a link on your phone. If you want one evening at a popular restaurant, that can take days. Until then, you can see under "Last check" on the dashboard that the bot is still looking for tables, and every evening at 10 PM in the time zone you chose, it sends you a summary of what it did that day.

The dashboard also fits in a narrow window at the side of your screen.

<img src="images/dashboard-mobile.png" width="260" alt="The dashboard in a narrow window. The countdown to the next release at The Four Horsemen stands above a paper ticket for a table held at Or'esh, with the buttons Book it for me and Skip.">

## What happens at a release

Many restaurants put new tables online at a fixed time, a fixed number of days in advance. The dashboard shows both under "New tables", for example `10:00 AM` and `30 days ahead` for Carbone. The restaurant that comes next shows the time left there instead, and the line under the big countdown names its hour. "Not set" means that the bot doesn't know the time, and [Add another restaurant](#add-another-restaurant) shows where to enter it. A few restaurants, like The Eighty Six, don't announce a time. In that case, you can leave it unset. The bot checks most often from two minutes before a release until about five minutes after it. During those minutes, it checks each restaurant on Resy every 12 to 15 seconds. DoorDash allows fewer checks, so the bot makes about five checks a minute across all DoorDash restaurants.

Outside those minutes, from 7 AM to 1 AM, the bot checks about every ten minutes for tables people have given up. Most tables for this week were released weeks ago, so this is how you get one at short notice. On Resy, every check shows which days have tables, so you hear about a day that has just opened up at the next check. If a day already has tables and its times stay the same, the bot looks at those times less and less often, because Resy may stop showing times on a network that asks for them very often. Another time on such a day usually reaches you within about twenty minutes, but it can take an hour or longer if your restaurants have dozens of open days between them (a day counts once for each party size). If that is too slow for you, pick fewer days under "Wanted days and times" or switch off a restaurant you care less about. DoorDash has to be asked about each date separately. The bot puts today and tomorrow first there, because people mostly give up a table on the day itself or the day before. The later dates take turns in between, and it can take half an hour or more until the same one comes up again.

When a release is due, it helps to be ready. At the most popular restaurants, a table can be gone within half a minute, and the bot can't change that. Log in to Resy or DoorDash on your phone beforehand, so you only have to open the link and book.

## What an alert looks like

```text
[Carbone] 🍽 Table open: Fri 1/15 7:30 PM · for 2
Book it: https://resy.com/cities/new-york-ny/venues/carbone?date=2027-01-15&seats=2

[ I booked it ]
```

The alert names the restaurant, the day, the time and the number of people. Open the link and book the table as usual. Then tap the button "I booked it" below the link, so that [the links stop](#after-you-book-a-table).

If a table disappears and comes back, the bot sends the link again. If that's too much, open "Settings" on the dashboard and switch off "Alert again for the same table".

DoorDash keeps some tables for DashPass members, and the alert says so when it is one of those. If you don't have DashPass, you can switch off "Tables for DashPass members" in the same place, and the bot leaves them out.

The buttons under the chat in Telegram work at any time. "Status" tells you what the bot is doing. "Pause" stops it from watching for tables, and "Resume" starts it again. Every evening at 10 PM, the bot also sends a summary of its day. If the summary doesn't arrive, either the bot has stopped or your computer was off or asleep between 10 PM and midnight.

## After you book a table

The bot can't see what you book through a link, so you need to tell it. Tap "I booked it" under the link. The bot answers with the table it has recorded, and you won't get any more links for that restaurant until the day of your reservation is over. It keeps watching your other restaurants.

The day after, the bot starts watching the restaurant again and tells you so. If you don't want any more links from there, turn off the restaurant on the dashboard.

If you tapped the button by mistake, or if you cancel your reservation later, tap "Watch again" under the bot's answer. The links for that restaurant then start again. Neither button changes your reservation. You can only change or cancel it on Resy or DoorDash.

Telegram shows these buttons, and so does Discord if you created a bot of your own there. The alerts in the other apps have no buttons. If you use one of those, turn off the restaurant on the dashboard once you have your table.

If you still want a table on another day at the same restaurant, don't tap "I booked it". Keep the restaurant on and [leave out the days](#5-say-which-tables-you-want) you no longer want.

## Let the bot hold or book a table

Every restaurant starts on "Links only". If you want the bot to hold or book tables there, log in first and then choose another mode.

### Log in to Resy or DoorDash

The bot books with your account, so it needs a login on the site where the restaurant takes reservations. Without one, it doesn't watch a restaurant that is set to hold or book. You log in yourself, in the bot's own Chrome, which opens when you start the bot.

1. Go to the regular window of the bot's Chrome, not the incognito one, and open a new tab. If you don't see the regular window, look for it in the Dock, or in the taskbar on Windows. The incognito window is there too, so pick the other one.
2. Type `resy.com` into the address bar and log in as usual. Please type the address yourself. A link that you click in this guide opens in the browser you use every day, and a login there doesn't reach the bot.
3. Do the same with `doordash.com`. If all the restaurants you want the bot to book are on one of the two sites, you only need to log in there.

The bot notices the login by itself and usually confirms it on your phone within about ten minutes. It never asks for your passwords. The logins stay on this computer, in the `chrome-profile` folder inside `table-sniper`, so never share that folder with anyone.

Use this Chrome for nothing else. The bot can control everything in it, so don't log in to your email or your bank there. While this Chrome is open, other programs on this computer can control it too, and so can other people who are logged in to the computer. So run the bot on a computer that only you use.

### Choose a mode

Click the restaurant's name on the dashboard and choose a mode.

| Mode | What the bot does when it finds a table |
|---|---|
| **Links only** | It sends you the link, and you book the table yourself. |
| **Hold for my OK** | It holds the table and asks whether you want to book it. You answer with a button in the alert or on the dashboard. The alert tells you how long you have, usually about five minutes. |
| **Book under my rule** | It books and pays without asking if the table matches one of your rules. It asks you about any other table. |

Resy doesn't let you hold a table. The bot opens the booking window and asks whether you want to book, but someone else can still take the table until you say yes.

**Test mode** is on for every restaurant at first. While it's on, the bot goes through every step and stops just before pressing the final button, so it books nothing and pays nothing. Try your chosen mode this way first. When you switch test mode off, the dashboard asks you to confirm because bookings are real from then on.

On DoorDash, nobody else can book a table while the bot holds it for you, and that is so in test mode too. If you don't want the table, press "Cancel" in the alert or "Skip" on the dashboard instead of letting the five minutes run out.

Here are a few things to know before you switch test mode off.

- You add a rule in the restaurant's panel. An "Auto-book" rule has a start date, an end date, an optional time of day and a charge cap. If the table costs more than the cap at booking time, or if the bot can't read the price, it asks you first. Without a cap, there's no limit. The cap doesn't count a fee for cancelling late or not coming, so the bot may book such a table without asking. Read the restaurant's policy in the message about the booking.
- An "Exclude" rule does the opposite. The bot ignores every table it covers, even if an "Auto-book" rule covers the same table.
- If several tables fit, the bot takes the nearest day first and, on the same day, the time closest to the "Preferred time" in the restaurant's panel. That is 7:00 PM at first.
- A rule doesn't choose between kinds of seats. The bot may book a table at the bar or outside, and the message about the booking names the seating.
- "Add auto-book" in the chat creates a rule for one date with no cap.
- When you tap "I'll book it" in an alert, the bot sends you the link and leaves the booking to you. Tap "I booked it" afterwards, or the bot may book a second table.
- If you've already booked through the link when the bot asks you about a table, tap "I booked it" under the link instead of answering. The bot then lets its table go and books nothing. If that link has no button, do what the bot's question says.
- While the bot holds or books a table, its Chrome comes to the front. Leave it alone until the next message arrives.
- After a booking, the bot stops watching that restaurant until the date has passed. To start watching again sooner, press "Forget this booking" in the restaurant's panel, or "Watch again" in the chat if you booked the table yourself. If one of your rules there still covers days to come, delete it first, or the bot books another table. Your reservation stays either way, and you cancel it yourself on Resy or DoorDash.
- Your rules for two restaurants can cover the same evening. Once a table is booked at one DoorDash restaurant, your rules at the other DoorDash restaurants ask you first. Two restaurants on Resy don't wait for each other, and neither do one on Resy and one on DoorDash, so the bot can book both. Give those different days.
- To book on Resy, the bot needs a card in your Resy account. You can add one in the Resy app under Account and then Payment Methods.
- Some restaurants on Resy, such as Torrisi and 4 Charles Prime Rib, ask for a robot check before booking. The bot never solves it. It sends you the link, and you finish the booking yourself.

## Add another restaurant

Press "Add a restaurant" at the top of the dashboard and paste the address of the restaurant's page. It looks like `https://resy.com/cities/new-york-ny/venues/lilia` on Resy and `https://www.doordash.com/reservations/r/theeightysix` on DoorDash. The bot may take a minute or two to look it up.

The new restaurant starts switched off, with "Links only" selected and test mode on. Press "Close", and click the name of the restaurant under "Not watching" to open its panel. Fill in three things there, from top to bottom.

1. Under "When new tables come out", enter the time and the number of days ahead, and press "Save". The restaurant's website or its page on Resy or DoorDash often says so, for example that new tables come out at 10 AM every day, 30 days ahead. Once the restaurant is on, the bot checks much more often in the minutes around that time. The panel then names the date whose tables come out next, so you can see whether the number of days is right. If you can't find out, leave both fields empty. The bot then checks about every ten minutes for tables in the next two weeks.
2. At a new restaurant, the bot looks for a table for 2 at first. If you need another number, enter it under "Party sizes" and press "Save". You can enter up to three, such as `2, 4`.
3. Under "Wanted days and times", choose the days and times you want.

Now close the panel and switch the restaurant on. Up to five restaurants can be on at the same time.

The list has room for 20 restaurants, and 14 are there from the start. To make room, switch a restaurant off, open its panel and press "Remove from the list" at the very end.

## Keep it running

The bot can only watch for tables while it's running and the computer is awake.

**The bot keeps your computer from going to sleep on its own**, though the screen may go dark. You can also lock the screen. The bot can't do anything about a closed lid, a power button or an empty battery. Plug the computer in and leave the lid open. If the computer still sleeps through a release, the bot tells you when it wakes up.

**The bot can start automatically whenever you log in to your Mac.** Open System Settings, click "General" and then "Login Items & Extensions", which older versions call "Login Items". Press + under "Open at Login" and choose Table Sniper in your Applications folder, or in the one inside your home folder if it isn't there. The dashboard then opens each time too. If you don't want that, choose `start.command` in the `table-sniper` folder instead.

<details>
<summary>On Windows</summary>

Press the Windows key and type `table sniper`. Right-click the app and choose "Open file location". A folder opens with the Table Sniper shortcut in it. Click the shortcut once and press Ctrl+C to copy it.

Now hold down the Windows key and press R. Type `shell:startup` and press Enter. A folder called "Startup" opens. Click an empty spot in it and press Ctrl+V. Windows will then start the bot whenever you log in.

</details>

## Pause, stop and update

**To pause the bot**, press "Pause all" at the top of the dashboard. You can pause it for an hour, until 7 in the morning, or until you press "Resume". If you'll be away for a while, open "Settings" and add a pause with a start and end time.

**To stop the bot**, close its Terminal window. When your Mac asks whether you want to terminate what's running there, click "Terminate". On Windows, close the bot's window, and the bot stops without asking. You can then close the bot's Chrome as well.

**To update the bot**, stop it first. Then open a terminal and paste the line from [step 2](#2-install-table-sniper) again. It downloads the newest version and leaves your restaurants and settings as they are. That includes the release times on your list, so if [the table in the README](../README.md#restaurants-and-release-times) shows a newer one, enter it on the dashboard. At the end, it asks whether you'd like to go through the setup questions again. Press Return for no, and open Table Sniper again.

**To go through the setup again**, for example to add another alert app, paste the same line and type `yes` at that question.

**To get the app again**, paste the same line too. You need this when you've deleted the app. You can also start the bot without the app, by double-clicking `start.command` in the `table-sniper` folder, or `start.bat` on Windows.

## Remove the bot

Everything the bot has put on your computer is in the `table-sniper` folder, apart from the small app that starts it. So you can remove it like any other file. Reservations you've made stay as they are.

1. Stop the bot by closing its Terminal window, and then close the bot's Chrome.
2. In the Finder, press Shift-Command-H to open your home folder, and drag the `table-sniper` folder to the Trash. Your list of restaurants, your settings and the logins in the bot's Chrome go with it. If you've [moved the data folder](#your-files-and-their-copies), drag that one to the Trash too.
3. Drag Table Sniper from your Applications folder to the Trash. If it isn't there, look in the Applications folder inside your home folder. If you've set the bot to start when you log in, open System Settings, click "General" and then "Login Items & Extensions", select it under "Open at Login" and press the − button.
4. In Telegram, send `/deletebot` to @BotFather and choose your bot, so that its token stops working. If you used Slack, delete your app at https://api.slack.com/apps instead. If you used Discord, open "Integrations" in your server's settings and delete the webhook there. If you created a bot of your own on Discord, delete its application at https://discord.com/developers/applications.

If you've connected Claude Desktop to the bot, remove the table-sniper extension in Claude Desktop's settings as well.

<details>
<summary>On Windows</summary>

1. Close the bot's window, and then close the bot's Chrome.
2. Press the Windows key, type `table sniper`, right-click the app and choose "Open file location". Delete the Table Sniper shortcut in the folder that opens. If you've set the bot to start when you log in, hold down the Windows key, press R, type `shell:startup`, press Enter and delete the shortcut there too.
3. Open your user folder, the one with Documents and Downloads in it, and delete the `table-sniper` folder.
4. Remove the bot from Telegram, Slack or Discord too, as described above.

</details>

## Ask Claude to do it

If you use the Claude Desktop app, you can connect it to your bot. Then you can ask Claude to show your restaurants, switch one on or off, add one from a link, set the days and times you want, pause the bot, or tell you what it's doing. Claude can't change a restaurant's mode, rules or test mode, and it can't tell the bot when new tables come out. You do that on the dashboard.

Claude can also remove a restaurant that is switched off. Its rules go with it, and so does any booking the bot has recorded there. A reservation you have at the restaurant stays.

1. Open a terminal, and copy and paste these lines one after another. They create a file called `table-sniper.mcpb` and open the folder it's in. Then you can close the terminal.

   ```bash
   cd ~/table-sniper
   export PATH="$PWD/.node/bin:$PATH"
   cd extension
   npm ci
   npm run build
   open dist
   ```

   On Windows, use these lines in Command Prompt. PowerShell may refuse to run `npm`.

   ```bat
   cd %USERPROFILE%\table-sniper
   set "PATH=%CD%\.node;%PATH%"
   cd extension
   npm ci
   npm run build
   start dist
   ```

2. Double-click that file. Claude Desktop asks whether you want to install the extension. If nothing opens, look for "Extensions" in Claude Desktop's settings and install the file from there.
3. Claude Desktop asks for the "table-sniper data folder". If you followed this guide, the suggested folder is the right one. If you put table-sniper somewhere else, choose the `data` folder inside it.
4. While the bot is running, ask Claude something like "Which restaurants is my table-sniper watching?"

## Your files and their copies

The `data` folder holds your list of restaurants, the bot's log and its screenshots. The `.env` file holds your settings, including the token or address of your alert app. The `chrome-profile` folder belongs to the bot's Chrome and holds your Resy and DoorDash logins, if you logged in there. All three are private, so never share the whole `table-sniper` folder with anyone.

The bot takes a screenshot of the booking page when it holds a table and when something goes wrong there. It sends the picture with the alert in Telegram, and also in Discord if you created a bot of your own there. The page can show your name and the last digits of your card. It never deletes these pictures from your computer. You'll find them in the `shots` folder inside `data`, and you can empty that folder whenever you like.

The lines in this section work in that folder. Open a terminal and type `cd table-sniper` first.

**You can move the data folder.** Choose a location for `data` on the computer's own disk. Avoid drives you unplug and folders that sync to the cloud. A new folder starts with its own list, and nothing moves over automatically. Stop the bot first, then copy the old folder.

```bash
cp -R data ~/table-sniper-data
open -e .env
```

The second line opens your settings. Add the following line at the end, save the file and start the bot again.

```text
TS_DATA_DIR=~/table-sniper-data
```

If you use the Claude Desktop extension, choose the new folder in its settings too. The extension has its own setting for the data folder.

**You can go back to an old copy.** When the setup replaces your list or settings, it keeps the old file alongside the new one. The first copy has the same name with `.bak` at the end. Later copies end in `.bak-2`, `.bak-3` and so on, so the one with the highest number is the newest. To go back, stop the bot, type the line for the file you want to restore and start the bot again.

```bash
cp data/rules.json.bak data/rules.json
cp .env.bak .env
```

The first line restores your list of restaurants, and the second restores your settings. Both take the first copy, so put in the name of a newer one if that is the one you want. If you have moved the data folder, the copies of your list are in the new folder.

<details>
<summary>On Windows</summary>

Use these lines to copy the data folder and open your settings.

```bat
xcopy data "%USERPROFILE%\table-sniper-data" /E /I
notepad .env
```

The line to add is the same as on a Mac. To go back to an old copy, use the first line for your list of restaurants and the second for your settings.

```bat
copy /Y data\rules.json.bak data\rules.json
copy /Y .env.bak .env
```

</details>

## Get the bot with Git

If you're used to Git or want to change the code, you can get the bot this way instead of pasting the line from step 2. You need [Git](https://git-scm.com) and [Node](https://nodejs.org) 24 or newer. On Windows, use Command Prompt, because PowerShell may refuse to run `npm`.

```bash
git clone https://github.com/LucasKSJang/table-sniper.git
cd table-sniper
npm ci
npm run setup
```

The rest of this guide is the same for you, except where it says to paste the line again. Type one of these in the `table-sniper` folder instead.

- `git pull` and then `npm ci` to update the bot. Stop it first, and open Table Sniper again afterwards.
- `npm run setup` to go through the setup again.
- `npm run app` to get the app again. You also need this when you've moved the folder.

## When something does not work

| What you see | What to do |
|---|---|
| "Possible malware, Paste blocked" | Your Mac shows this to people who rarely use Terminal and paste a command from a website, whatever the command is. Check that you copied the line from this guide, and click "Paste Anyway". |
| `dquote cmdsubst>` or `>` in the terminal, and nothing happens | The line you pasted is missing its end. Hold down Control and press C. Copy the line with the button in the right corner of its box, and then paste it again. |
| "This script contains malicious content and has been blocked by your antivirus software." | Your antivirus program stopped the line, and nothing was installed. Leave that program on. Check that you copied the line from this guide, and then [open an issue](https://github.com/LucasKSJang/table-sniper/issues) so that someone can look into it. |
| "table-sniper could not be downloaded.", "Node could not be downloaded." or "The packages could not be downloaded." | This usually means the computer has no internet connection. Check the connection and paste the line again. |
| "Sorry, this username is already taken." | @BotFather says this in Telegram when someone else has the username you sent. Send it another one that ends in `bot`. |
| "There is already a folder with that name, and it holds something else" | The line puts the bot into a folder called `table-sniper` in your home folder, and you have a different folder with that name there. Give yours another name and paste the line again. |
| "The new version could not be put in place." | The version you had is still there and works as before. On Windows, this usually means that another window has the bot's folder open, such as the Command Prompt in which you [connected Claude](#ask-claude-to-do-it). Close it and paste the line again. On a Mac, the line above the message tells you what was in the way. |
| "A puzzle check or a block page appeared. The bot does not solve it and has stopped." | You can simply wait. The message tells you when the bot will try again. It waits half an hour, or a day if this is the third time within 24 hours. |
| "The bot's Chrome isn't logged in to Resy." or "The bot's Chrome isn't logged in to DoorDash." | You don't need a login for links, so you can ignore this message. The dashboard then says "No login needed for links". As long as you only want links, the bot says it once for each site. If you want it to hold or book a table, [log in](#log-in-to-resy-or-doordash). A restaurant that is set to hold or book isn't watched until you do. |
| "You were logged out of Resy." or "You were logged out of DoorDash." | Log in again in the bot's Chrome, in the regular window and not in the incognito one. If you don't see the regular window, look for it in the Dock, or in the taskbar on Windows. The bot notices automatically, and it reminds you every three hours until then. Restaurants on "Links only" keep sending links in the meantime. |
| "Resy refused the bot's requests" or "DoorDash refused the bot's requests" | You can simply wait here too. The bot rests until the time in the message and then tries again. If it's refused again, it rests twice as long each time, up to half an hour, and never less than the site asks for. It only tells you the first time. |
| "The bot couldn't read the times." | The bot saw that Resy has a table that day, but not at what time. Open the link and pick a time on the page. If no times show up there either, Resy isn't showing any on the network you're on. This happens most on shared networks, such as the one at an office or a university, but it can happen at home too. Turn off Wi-Fi on your phone and open the link again. The bot keeps trying to read the times. Until it can, it doesn't hold or book a table on that day. If you've set the bot to check more often than every ten minutes, go back to ten in the restaurant's panel, under "Watching schedule", because Resy may stop showing times on a network that asks for them very often. |
| "The bot's Chrome is closed, so nothing has been watched for over 5 minutes." | Open Table Sniper again. It opens the bot's Chrome too when that is closed. |
| "Table Sniper can't find its folder." | You've moved or deleted the `table-sniper` folder. If you moved it, move it back to your home folder and open Table Sniper again. |
| Searching for "table sniper" finds nothing. | Paste the line from [step 2](#2-install-table-sniper) again. It makes the app again and leaves your restaurants and settings as they are. |
| "table-sniper is already running (port 8686 is taken). Exiting." | The bot is already running in another window, so keep that one open. On Windows, the new window closes by itself after 10 seconds. If you're sure that the bot isn't running, another program is using this port. Open your settings with `open -e .env` on a Mac or `notepad .env` on Windows, add the line `TS_DASHBOARD_PORT=8687` and start the bot again. The dashboard will then be at http://127.0.0.1:8687. |
| "Port 8690 is in use, perhaps by another demo." | This comes from `npm run demo`. Close the other demo, or type the line that the message suggests. |
| "Press any key to continue . . ." | On Windows, this means that the bot couldn't start or has given up. The lines above it tell you why, and some of them are explained in this table. Press any key to close the window. |
| "Node was not found." or "table-sniper needs Node 24 or newer." | Install Node from [nodejs.org](https://nodejs.org) and start the bot again. You can also paste the line from [step 2](#2-install-table-sniper), which brings its own Node, unless you got the bot with Git. |
| "npm ci failed; see the lines above." | This usually means the computer has no internet connection. Check the connection and start the bot again. |
| "npm.ps1 cannot be loaded because running scripts is disabled on this system." | You're using PowerShell. Close it and use Command Prompt. To open that, press the Windows key, type `cmd` and press Enter. |
| "Google Chrome did not start. Is it installed?" or "Google Chrome was not found." | Install Google Chrome from [google.com/chrome](https://www.google.com/chrome/). |
| No message arrives on your phone. | Open the alert app on your phone and look for the test message there. If you find it, allow the app to show notifications in your phone's settings. Slack and Discord can also delay phone notifications while you use them on a computer. [Step 3](#3-answer-the-setups-questions) shows you how to change that in both apps. In Discord, click your server's name, open "Notification Settings" and choose to be notified about all messages. If you don't find the test message, go [through the setup again](#pause-stop-and-update), and answer `no` when it asks whether to keep your alert apps. Choose the same apps as before, and press Return wherever the setup offers to keep what you had. It then sends another test message and tells you what's wrong if that fails. Type `yes` at the last question to save everything. In Telegram, also check that you pressed "Start" in the chat with your bot. In ntfy, compare the topic letter by letter. |
| Alerts through ntfy come late. | On an Android phone, turn on "Instant delivery" for the topic in the ntfy app. On an iPhone, the delay is outside the phone, so [go through the setup again](#pause-stop-and-update) and choose Telegram. |
| The bot is running, but no links arrive. | No tables matching your preferences have opened up. Check "Last check" on the dashboard. If the last check was no more than about ten minutes ago, everything is working. The bot rests between 1 AM and 7 AM. |
| "The bot isn't answering. This page reconnects by itself." | The bot is either restarting, which takes about half a minute, or isn't running at all. If the message stays on the screen, open Table Sniper. |
| "The bot stopped more than 10 times in an hour, so it no longer restarts." | Update the bot as described in [Pause, stop and update](#pause-stop-and-update) and start it again. |

If none of this helps, [open an issue](https://github.com/LucasKSJang/table-sniper/issues) and copy the last lines from the bot's window into it. An issue is a public message on the project's GitHub page, and you need a free GitHub account to write one. Leave out your tokens, and never attach the file `.env`.

<details>
<summary>On Windows</summary>

Drag over the lines with the mouse and then right-click to copy them. On Windows 10, the mouse may select nothing in the bot's window. In that case, right-click the bar at the top of the window, choose "Edit" and then "Mark", drag over the lines and press Enter. Don't use Ctrl-C to copy, because it can stop the bot.

</details>
