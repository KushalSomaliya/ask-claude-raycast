# Ask Claude Changelog

## [Fix Spelling] - 2026-12-31

- New command: Fix Spelling corrects the word at the cursor, or every typo in the selected text, in any app; give it a hotkey in Raycast's settings
- It reads the text around the word to work out what you meant, and shows a list when it isn't sure or when you press the hotkey again
- It works on what you type in Raycast too; there, pressing the hotkey again swaps in the next spelling
- Spelling has its own model and effort level, separate from chats, starting on the fastest

## [Change API Key] - 2026-11-16

- Replace your API key from inside Ask Claude: `⌘K`, then **Change API Key**
- The new key is checked with Anthropic first; if it isn't accepted, your current key stays in use
- The model list switches to the new key's straight away

## [Images] - 2026-10-19

- Paste a screenshot or image with ⌘V and ask Claude about it; ⌘⇧⌫ removes one before sending
- Pasted images are deleted after 30 days by default (Keep Images in preferences)

## [One-Line Install] - 2026-10-19

- Install (or reinstall over a zip copy) with one Terminal command; see the README

## [Updates in Ask Claude] - 2026-10-16

- Updates now live inside Ask Claude: `⌘U` shows what's new and installs it
- Ask Claude checks for a new version in the background (at most once an hour) and shows the count in root search and in its actions
- The separate Update Ask Claude command is gone; its Extension Folder setting moved to Configure Extension

## [Update Command] - 2026-10-16

- New command: Update Ask Claude checks GitHub for a newer version and installs it, and can link a copy installed from a zip

## [Chat Titles] - 2026-10-16

- Claude writes a short title for each new chat after its first answer (can be turned off in preferences)

## [Initial Version] - 2026-10-12

- Chat with Claude using your own Anthropic API key
- Saved conversations with follow-ups
- Switch between every model your key can use
