/**
 * Fix Spelling: fixes the selected text, or the word at the cursor when nothing is selected. A
 * clear fix is put in place without opening a window; otherwise the choices open in a list
 * (shown by Ask Claude's window, see spelling-list.tsx, so this stays a single command).
 */
import {
  LaunchType,
  LocalStorage,
  Toast,
  closeMainWindow,
  getPreferenceValues,
  launchCommand,
  showHUD,
  showToast,
} from "@raycast/api";
import { currentMac } from "./mac";
import { Suggestion, checkSpelling, problemText } from "./spelling";
import { findTarget, replaceTarget } from "./target";
import { outcomeText, short } from "./spelling-text";

/** Pressing the hotkey again on the same word means the first answer wasn't right: show the others. */
const LAST_ITEM = "lastSpelling";
const AGAIN_MS = 20000;

async function pressedAgain(text: string): Promise<boolean> {
  try {
    const last = JSON.parse((await LocalStorage.getItem<string>(LAST_ITEM)) ?? "null");
    return last?.text === text.trim() && Date.now() - last.at < AGAIN_MS;
  } catch {
    return false;
  }
}

const remember = (text: string) => LocalStorage.setItem(LAST_ITEM, JSON.stringify({ text: text.trim(), at: Date.now() }));

export default async function Command() {
  await closeMainWindow(); // only open if this was started from Raycast's search instead of a hotkey
  const progress = await showToast({ style: Toast.Style.Animated, title: "Checking spelling…" });
  try {
    const mac = await currentMac();
    const target = await findTarget(mac);
    const again = await pressedAgain(target.text);
    const { apiKey } = getPreferenceValues<{ apiKey?: string }>();
    const suggestion = await checkSpelling(target, { store: LocalStorage, settingsKey: apiKey ?? "", choices: again });
    const { verdict, options, original } = suggestion;
    await progress.hide();

    if (options.length && (again || verdict === "choose")) {
      await openList({ suggestion, target });
    } else if (verdict === "replace") {
      const outcome = await replaceTarget(mac, target, options[0]);
      await remember(options[0]);
      await showHUD(outcomeText(outcome, original, options[0]));
    } else if (again) {
      await showHUD(`No other spellings for ${short(original)}`);
    } else {
      await remember(original);
      await showHUD(`${short(original)} looks right. Press again for other spellings`);
    }
  } catch (err) {
    await progress.hide();
    await showHUD(problemText(err));
  }
}

async function openList(context: { suggestion: Suggestion; target: unknown }) {
  try {
    await launchCommand({ name: "ask-claude", type: LaunchType.UserInitiated, context: { spelling: context } });
  } catch {
    // Ask Claude is switched off in Raycast's settings, so there's no window to show the list in.
    await showHUD(`Did you mean: ${context.suggestion.options.map(short).join(", ")}?`);
  }
}
