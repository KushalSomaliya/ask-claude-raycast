/**
 * Fix Spelling: checks the selected text and, when the fix is clear, puts it in place without
 * opening a window. When it isn't clear, Suggest Spelling opens with the choices.
 */
import {
  Clipboard,
  LaunchType,
  LocalStorage,
  Toast,
  closeMainWindow,
  getPreferenceValues,
  getSelectedText,
  launchCommand,
  showHUD,
  showToast,
} from "@raycast/api";
import { Suggestion, checkSpelling, problemText } from "./spelling";

const short = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 30 ? `${line.slice(0, 29)}…` : line;
};

export default async function Command() {
  const original = await getSelectedText().catch(() => "");
  await closeMainWindow(); // only open if this was started from Raycast's search instead of a hotkey
  if (!original.trim()) {
    await showHUD("Select a word first");
    return;
  }

  const progress = await showToast({ style: Toast.Style.Animated, title: "Checking spelling…" });
  let suggestion: Suggestion;
  try {
    const { apiKey } = getPreferenceValues<{ apiKey?: string }>();
    suggestion = await checkSpelling(original, { store: LocalStorage, settingsKey: apiKey ?? "" });
  } catch (err) {
    await progress.hide();
    await showHUD(problemText(err));
    return;
  }
  await progress.hide();

  if (suggestion.verdict === "correct") {
    await showHUD(`Spelling looks right: ${short(original)}`);
  } else if (suggestion.verdict === "replace") {
    await replaceSelection(original, suggestion.options[0]);
  } else {
    try {
      await launchCommand({ name: "suggest-spelling", type: LaunchType.UserInitiated, context: { suggestion } });
    } catch {
      // Suggest Spelling is switched off in Raycast's settings, so there's no list to show.
      await showHUD(`Did you mean: ${suggestion.options.map(short).join(", ")}?`);
    }
  }
}

/** Puts the fix in, unless something else got selected while Claude was checking. */
async function replaceSelection(original: string, fixed: string) {
  const now = await getSelectedText().catch(() => "");
  if (now !== original) {
    await Clipboard.copy(fixed);
    await showHUD(`The selection changed. ⌘V pastes the fix: ${short(fixed)}`);
    return;
  }
  await Clipboard.paste(fixed);
  await showHUD(original.trim().length > 30 ? "Spelling fixed" : `${short(original)} → ${short(fixed)}`);
}
