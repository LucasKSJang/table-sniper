# table-sniper in pictures

This page shows how the bot works, how you set it up and what to do when a link arrives. The [setup guide](SETUP.md) explains the same steps in more detail.

In step 1, you paste one line into a terminal. You can't copy it out of the picture, so here it is. Use the button in the right corner of its box to copy it. This one is for a Mac.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.sh)"
```

This one is for Windows.

```bat
powershell -c "irm https://raw.githubusercontent.com/LucasKSJang/table-sniper/main/install.ps1 | iex"
```

<picture><source media="(max-width: 700px)" srcset="images/guide-phone.png"><img src="images/guide.png" alt="A picture guide to table-sniper. The bot runs on your computer, watches Resy and DoorDash, and sends the booking link to your phone. There are six steps to your first link. You paste one line into a terminal, answer a few questions, set up alerts with Telegram, Slack, Discord or ntfy, open Table Sniper, pick your days and times, and book when a link arrives. The guide also shows what you need, four things to avoid and how much you can let the bot do. The setup guide explains all of this in words."></picture>
