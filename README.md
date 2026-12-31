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

## Fix spelling anywhere

Press your hotkey in any app and the word at the cursor is corrected right there. `⌘Z` undoes it in most apps.

| Where the cursor (`│`) is | What gets fixed |
| --- | --- |
| `hey thre │` | `thre`, the word before it |
| `hey there hw│o are you` | `hwo`, the word it's in |
| some text is selected | every typo in it, up to a few sentences |

**Set it up once:**

1. Open Raycast Settings (`⌘,` in Raycast) → **Extensions** → **Ask Claude**, and record a **Hotkey** for **Fix Spelling**. Extensions can't set one for you.
2. If macOS or Raycast asks for Accessibility access, allow it (**System Settings → Privacy & Security → Accessibility → Raycast**). It's needed to read and replace text.

If a word could be several things, a list opens: `Enter` puts the highlighted one in place, `Esc` leaves your text alone. Not the word you meant? Press the hotkey again on it for other spellings.

Claude also gets the text around the word, so it can tell "their" from "there", but only the word itself is changed. Wording, grammar and punctuation stay as they were.

**In Raycast itself:** it also works on what you're typing in Raycast, such as its search field or a question in Ask Claude. A list would cover what you're typing, so there the best guess goes straight in, and pressing the hotkey again swaps in the next one.

**Model and effort:** Fix Spelling has its own setting, separate from your chats. It starts on **Fastest**: the newest Haiku your key has, without thinking first. When a newer Haiku comes out, it moves to that by itself within a day or so. To change it, press `⌘⇧P` in the list or in Ask Claude, pick a model, then pick its effort level. The list shows which model answered and how long it took, so you can compare. Higher effort is slower.

**How it finds the word:** most apps let macOS read their text. In those that don't (Google Docs, VS Code, some text boxes on web pages), Fix Spelling selects a few words around the cursor with the keyboard to read them, then puts the cursor back, so you'll see a quick flash. The first run takes a second or two longer, while it builds a small helper on your Mac from `assets/text-at-cursor.m`. That uses Apple's command line tools, which come with git; without them, select the word first. If the helper can't be built or run, the message says why. In a terminal, select the word and the fix is copied for you to paste.

## Images

Copy a screenshot (`⌘⌃⇧4`), a picture from a web page, or an image file in Finder, then press `⌘V` in Ask Claude. A thumbnail shows under the chat; ask your question and press Enter (or just press Enter to send the image on its own). `⌘⇧⌫` removes an attached image before sending (with several, it lets you pick which). Pasting text with `⌘V` works as usual.

Images are scaled down to 1568 px on the long side and saved in Ask Claude's own folder on your Mac. They're deleted after 30 days (the chat keeps its text; change this with **Keep Images** in Configure Extension), and deleting a chat deletes its images right away. A full-screen screenshot comes to about 2,000 input tokens, counted again with each follow-up in that chat.

## Web search

Claude searches the web on its own when a question needs current information (prices, news, "today"), and shows the sources under the answer. Each search costs about $0.01 plus tokens on your API key. Turn it off, cap searches per question, or change the country used for local results in **Configure Extension**.

Claude can also **read links**: paste a URL ("summarize https://…") and it opens the page. It only opens links from your messages or its own search results. There's no extra fee; the page text counts as tokens, capped at about 30k per page. Turn it off with **Read Links** in Configure Extension.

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
| `⌘.` | Stop the answer |
| `⌘E` | Show the full conversation (long chats show the latest messages first) |
| `⌘↵` | Copy last answer |
| `⌘V` | Paste an image (or text) |
| `⌘⇧⌫` | Remove an attached image |
| `⌘U` | Update (or check for updates) |
| `⌘⌥C` | Copy conversation |
| `⌃X` | Delete chat |

Fix Spelling's hotkey is yours to choose. In its list:

| Keys | Action |
| --- | --- |
| `Enter` | Replace the word |
| `⌘R` | Get more suggestions |
| `⌘⇧P` | Switch spelling model and effort (also in Ask Claude) |

## Privacy and security

- Your API key is stored by Raycast in its encrypted database on your Mac, whether you typed it on first launch or replaced it with **Change API Key**. It is **not** written to any file in this folder, so sharing this folder never shares your key.
- **Change API Key** hides what you type and only ever shows a key's last four characters. What you paste is sent to `api.anthropic.com` to be checked only if it's shaped like an Anthropic key (starts with `sk-ant-`), so something else pasted by mistake never leaves your Mac.
- Your questions and chats go to one server only: `https://api.anthropic.com`. The update check talks to this extension's GitHub repo (a plain `git fetch`), which sends nothing about you or your chats.
- Fix Spelling sends the word or selection, and up to 300 characters on each side of it, to `api.anthropic.com` when you press its hotkey, and never at any other time. Password fields are never read. Only the last thing it checked is kept, on your Mac, to notice when you press the hotkey again.
- Chats and the model list are saved in Raycast's local storage on your Mac, and pasted images in Ask Claude's folder there. Nothing is sent anywhere else.
- Error messages are scrubbed of anything that looks like an API key.
- If a key ever leaks, delete it in the Claude Console, create a new one, and switch to it with **Change API Key**.
