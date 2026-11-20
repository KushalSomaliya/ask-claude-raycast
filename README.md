# Ask Claude

Chat with Claude from Raycast using your own Anthropic API key. Type a question, press Enter, keep typing to follow up. Chats are saved, and you can switch to any model your key can use.

## Install

You need a Mac with [Raycast](https://raycast.com) and [Node.js](https://nodejs.org) 22 or newer (`brew install node`). Then paste this into Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/KushalSomaliya/ask-claude-raycast/main/install.sh | bash
```

It downloads the extension to `~/raycast-extensions/ask-claude-ext`, installs what it needs, and adds it to Raycast, which takes about a minute. If macOS asks to install developer tools (for git), accept, then run the command again.

Running it again is safe: it updates an existing install, and a copy that came from a zip is moved aside and replaced. Your API key and chats are stored in Raycast, so they're kept.

<details>
<summary>Install by hand instead</summary>

```bash
git clone https://github.com/KushalSomaliya/ask-claude-raycast.git ~/raycast-extensions/ask-claude-ext
cd ~/raycast-extensions/ask-claude-ext
npm install
npm run dev
```

When Terminal says **built extension successfully**, press `Ctrl+C`. The extension stays in Raycast.

</details>

## Add your API key

1. Create a key at **platform.claude.com → API keys**. Use your own account; don't share keys between people.
2. Open **Ask Claude** in Raycast. On first launch it asks for the key; paste it and continue.

Tip: set a monthly **spend limit** on the workspace the key belongs to in the Claude Console, so a leaked key can't run up a big bill.

### Changing the key

Open Ask Claude, press `⌘K`, choose **Change API Key**, paste the new key and press `⌘↵`. Ask Claude checks it with Anthropic before anything changes: if the key isn't accepted, or can't be checked because you're offline, your current key stays in use. Once it's accepted, the new key takes over straight away, along with the list of models it can use.

Replacing a key here doesn't cancel the old one. If you no longer use it, delete it in the Claude Console (on the Change API Key screen, `⌘K` then **Open Claude Console** takes you there).

The key you typed on first launch stays in Raycast's own settings, unused, because an extension can't change that field. If you later type a different key there (`⌘K`, then **Configure Extension**), that one becomes the key in use.

## Images

Copy a screenshot (`⌘⌃⇧4`), a picture from a web page, or an image file in Finder, then press `⌘V` in Ask Claude. A thumbnail shows under the chat; ask your question and press Enter (or just press Enter to send the image on its own). `⌘⇧⌫` removes an attached image before sending (with several, it lets you pick which). Pasting text with `⌘V` works as usual.

Images are scaled down to 1568 px on the long side and saved in Ask Claude's own folder on your Mac. They're deleted after 30 days (the chat keeps its text; change this with **Keep Images** in Configure Extension), and deleting a chat deletes its images right away. A full-screen screenshot comes to about 2,000 input tokens, counted again with each follow-up in that chat.

## Web search

Claude searches the web on its own when a question needs current information (prices, news, "today"), and shows the sources under the answer. Each search costs about $0.01 plus tokens on your API key. Turn it off, cap searches per question, or change the country used for local results in **Configure Extension**.

Claude can also **read links**: paste a URL ("summarize https://…") and it opens the page. It only opens links from your messages or its own search results. There's no extra fee; the page text counts as tokens, capped at about 30k per page. Turn it off with **Read Links** in Configure Extension.

## Fast mode

Claude Opus 5.5, Fable 5.2 and Mythos 5.2 have a fast mode: the same model, writing its answer up to 2.5 times faster, with tokens billed at twice the usual price. With one of them selected, press `⌘⇧F` (or `⌘K`, then **Turn On Fast Mode**). The title bar shows **· Fast** while it's on. `⌘⇧F` again turns it off, and so does switching to a model that doesn't have one.

It speeds up how quickly Claude thinks and writes, so it shows most on longer answers; a web search takes as long as before. Fast mode has its own rate limit on your account: when it can't take a question, Ask Claude sends it again at standard speed and price, and tells you. Anthropic doesn't offer fast mode to new accounts that are still on its Evaluation usage tier.

## Chat titles

After a chat's first answer, Claude gives it a short title (2–6 words) using the fastest model your key has. It's one tiny extra request per chat. Turn it off with **Chat Titles** in Configure Extension.

## Updating

Ask Claude checks GitHub for a new version when you open it, at most once an hour. When there is one, Raycast's root search shows **2 updates available** next to Ask Claude, and its actions (`⌘K`) show **Update Ask Claude · 2 new**.

Press `⌘U` to see what's new, then **Enter** to install. It pulls the code, reinstalls dependencies if they changed, and rebuilds (the same as `git pull && npm run dev`, then `Ctrl+C`). It takes about 10 seconds and runs in the background; Ask Claude reloads with the new version and shows the result.

If this copy was installed from a zip, `⌘U` offers **Connect and Update** once, which links the folder to GitHub. Your chats and API key are stored in Raycast and aren't affected. If the extension lives somewhere other than `~/raycast-extensions/ask-claude-ext`, set **Extension Folder** in Configure Extension; turn the automatic check off with **Automatic Update Check** there (`⌘U` still works).

If Ask Claude ever won't open, update from Terminal instead: run `git pull && npm run dev` in the extension folder.

## Shortcuts

| Keys | Action |
| --- | --- |
| `Enter` | Send / reply |
| `⌘1`–`⌘9` | Jump to a chat |
| `⌘N` | New chat |
| `⌘P` | Switch model |
| `⌘⇧F` | Fast mode on / off (Opus 5.5, Fable 5.2, Mythos 5.2) |
| `⌘.` | Stop the answer |
| `⌘E` | Show the full conversation (long chats show the latest messages first) |
| `⌘↵` | Copy last answer |
| `⌘V` | Paste an image (or text) |
| `⌘⇧⌫` | Remove an attached image |
| `⌘U` | Update (or check for updates) |
| `⌘⌥C` | Copy conversation |
| `⌃X` | Delete chat |

## Privacy and security

- Your API key is stored by Raycast in its encrypted database on your Mac, whether you typed it on first launch or replaced it with **Change API Key**. It is **not** written to any file in this folder, so sharing this folder never shares your key.
- **Change API Key** hides what you type and only ever shows a key's last four characters. What you paste is sent to `api.anthropic.com` to be checked only if it's shaped like an Anthropic key (starts with `sk-ant-`), so something else pasted by mistake never leaves your Mac.
- Your questions and chats go to one server only: `https://api.anthropic.com`. The update check talks to this extension's GitHub repo (a plain `git fetch`), which sends nothing about you or your chats.
- Chats and the model list are saved in Raycast's local storage on your Mac, and pasted images in Ask Claude's folder there. Nothing is sent anywhere else.
- Error messages are scrubbed of anything that looks like an API key.
- If a key ever leaks, delete it in the Claude Console, create a new one, and switch to it with **Change API Key**.
