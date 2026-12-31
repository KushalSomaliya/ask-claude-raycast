/**
 * Fix Spelling: fixes the selected text, or the word at the cursor when nothing is selected. A
 * clear fix is put in place without opening a window; otherwise the choices open in a list
 * (shown by Ask Claude's window, see spelling-list.tsx, so this stays a single command).
 */
import { LaunchType, LocalStorage, Toast, getPreferenceValues, launchCommand, showHUD, showToast } from "@raycast/api";
import { currentMac } from "./mac";
import { SpellingError, Suggestion, checkSpelling, isSpellingSized, listModels, problemText } from "./spelling";
import { outcomeText, short } from "./spelling-text";
import { Mac, Target, findTarget, replaceTarget } from "./target";

/** Pressing the hotkey again on the same word means the first answer wasn't right: show the others. */
const LAST_ITEM = "lastSpelling";
const AGAIN_MS = 20000;

/** What the last run left in place, and the other spellings it knew of. */
type Last = { text: string; others: string[]; at: number };

async function lastRun(text: string): Promise<Last | undefined> {
  try {
    const last = JSON.parse((await LocalStorage.getItem<string>(LAST_ITEM)) ?? "null") as Last | null;
    return last && last.text === text.trim() && Date.now() - last.at < AGAIN_MS ? last : undefined;
  } catch {
    return undefined;
  }
}

function remember(text: string, others: string[] = []) {
  return LocalStorage.setItem(LAST_ITEM, JSON.stringify({ text: text.trim(), others, at: Date.now() }));
}

const check = (target: Target, choices: boolean) =>
  checkSpelling(target, {
    store: LocalStorage,
    settingsKey: getPreferenceValues<{ apiKey?: string }>().apiKey ?? "",
    choices,
  });

export default async function Command() {
  const progress = await showToast({ style: Toast.Style.Animated, title: "Checking spelling…" });
  let keepRaycast = false;

  /** The last word on how it went. A HUD closes Raycast's window, so not while someone's typing in it. */
  async function finish(text: string, ok = true, details = "") {
    if (keepRaycast) {
      progress.style = ok ? Toast.Style.Success : Toast.Style.Failure;
      progress.title = text;
      progress.message = details || undefined;
    } else {
      await progress.hide();
      await showHUD(text);
    }
  }

  try {
    const mac = await currentMac();
    const target = await findTarget(mac);
    keepRaycast = target.inRaycast === true;
    const last = await lastRun(target.text);
    if (target.inRaycast) return await finish(...(await fixInRaycast(mac, target, last)));

    const suggestion = await check(target, !!last);
    const { verdict, options, original } = suggestion;
    if (options.length && (last || verdict === "choose")) {
      await progress.hide();
      if (!(await openList({ suggestion, target }))) await finish(`Did you mean: ${options.map(short).join(", ")}?`);
    } else if (verdict === "replace") {
      const outcome = await replaceTarget(mac, target, options[0]);
      await remember(options[0]);
      await finish(outcomeText(outcome, original, options[0]));
    } else if (last) {
      await finish(`No other spellings for ${short(original)}`);
    } else {
      await remember(original);
      await finish(`${short(original)} looks right. Press again for other spellings`);
    }
  } catch (err) {
    const known = err instanceof SpellingError ? err : undefined;
    keepRaycast ||= known?.keepRaycast === true;
    await finish(problemText(err), false, known?.details);
  }
  // Once a day, now that nobody's waiting: "Fastest" should move on when a newer model comes out.
  await listModels(LocalStorage, getPreferenceValues<{ apiKey?: string }>().apiKey ?? "");
}

/**
 * In Raycast the list would take the place of what's being typed. So the best guess goes straight
 * in, and pressing the hotkey again swaps in the next one.
 */
async function fixInRaycast(mac: Mac, target: Target, last: Last | undefined): Promise<[text: string, ok?: boolean]> {
  let options = last?.others ?? [];
  if (!options.length) {
    const found = await check(target, !!last);
    options = found.options;
    if (!last && found.verdict === "correct") {
      await remember(target.text);
      return [`${short(target.text)} looks right. Press again for other spellings`];
    }
    if (!last) options = options.filter((o) => isSpellingSized(target.text, o)); // no list to check a bigger change in
    if (!options.length) return [`No other spellings for ${short(target.text)}`, false];
  }
  const [best, ...others] = options;
  const outcome = await replaceTarget(mac, target, best);
  await remember(best, others);
  const next = outcome === "replaced" && others.length ? `. Press again for ${short(others[0])}` : "";
  return [outcomeText(outcome, target.text, best) + next, outcome === "replaced"];
}

/** Opens the list in Ask Claude's window. False if Ask Claude is switched off in Raycast's settings. */
async function openList(spelling: { suggestion: Suggestion; target: Target }): Promise<boolean> {
  try {
    await launchCommand({ name: "ask-claude", type: LaunchType.UserInitiated, context: { spelling } });
    return true;
  } catch {
    return false;
  }
}
