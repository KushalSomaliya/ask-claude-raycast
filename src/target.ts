/**
 * What Fix Spelling should fix, and putting the fix in: the selected text, or the word at the
 * cursor when nothing is selected, along with the text around it.
 *
 * Most apps describe their text to macOS (Accessibility), so it can be read without touching
 * anything. Apps that don't (Google Docs, VS Code) are read the way a person would do it: with
 * ⌥⇧ and the arrow keys, putting the cursor back afterwards.
 * No Raycast imports, so it can be tested with plain Node.
 */
import { SpellingError } from "./spelling";

/** The Mac, as far as this needs it: Raycast's own calls, and the helper in assets/text-at-cursor.m. */
export type Mac = {
  app: string; // bundle ID of the app in front
  selectedText(): Promise<string>; // "" when nothing is selected
  paste(text: string): Promise<void>;
  copy(text: string): Promise<void>;
  wait(ms: number): Promise<void>;
  /** Runs the helper and returns its answer. Status "missing" when it couldn't be built. */
  helper(...args: string[]): Promise<string[]>;
};

export type Target = {
  text: string; // what to fix, exactly as it is in the app
  before: string; // the text around it, as far as it could be read
  after: string;
  /** Selected by the user; or a word at the cursor, found through Accessibility or with the arrow keys. */
  found: "selected" | "read" | "keys";
  position?: number; // where the cursor is in the app's text ("read" only)
  start: number; // where the word starts and ends, counted from the cursor
  end: number;
};

/** Pasting into these types at the prompt instead of replacing what's selected. */
const TERMINALS =
  /^(com\.apple\.Terminal|com\.googlecode\.iterm2|dev\.warp\.|com\.mitchellh\.ghostty|net\.kovidgoyal\.kitty|org\.alacritty|com\.github\.wez\.wezterm|co\.zeit\.hyper)/i;

/** With nothing selected these copy the whole line, and what they tell Accessibility isn't their real text. */
const EDITORS =
  /^(com\.microsoft\.VSCode|com\.vscodium|com\.todesktop\.230313mzl4w4u92|com\.exafunction\.windsurf|com\.sublimetext|dev\.zed\.|com\.jetbrains\.|com\.google\.android\.studio)/i;

/** Things that can have the keyboard but hold no text, where arrow keys would do something else. */
const NOT_TEXT = /^AX(List|Outline|Table|Browser|Row|Cell|Button|RadioButton|CheckBox|PopUpButton|Menu\w*|Slider|Image|TabGroup|Toolbar)$/;

const CHECK_SELECT = "Select a word first";

// ---------------------------------------------------------------------------
// Finding the word
// ---------------------------------------------------------------------------

/**
 * The word the cursor is in or touching, or else the last one before it: "hey thre |" gives
 * "thre", and "hey there ho|w are you" gives "how". Positions are counted from the cursor.
 */
export function wordAt(before: string, after: string): { text: string; start: number; end: number } | undefined {
  const touching = /[\p{L}\p{M}\p{N}_'’]*$/u.exec(before)![0].length;
  const rest = /^[\p{L}\p{M}\p{N}_'’]*/u.exec(after)![0].length;
  const runs = [...before.matchAll(/[\p{L}\p{M}\p{N}_'’]+/gu)].map((m) => ({ text: m[0], start: m.index - before.length }));
  const here = { text: before.slice(before.length - touching) + after.slice(0, rest), start: -touching };
  for (const run of [here, ...runs.reverse()]) {
    const text = run.text.replace(/^['’]+|['’]+$/g, ""); // quotes around a word aren't part of it
    if (!/\p{L}/u.test(text)) continue;
    const start = run.start + run.text.indexOf(text);
    return { text, start, end: start + text.length };
  }
  return undefined;
}

/** Finds what to fix in the app in front, leaving its text, selection and cursor as they are. */
export async function findTarget(mac: Mac): Promise<Target> {
  const editor = EDITORS.test(mac.app);
  const [status, ...answer] = await mac.helper("read");
  if (status === "secure") throw new SpellingError("Passwords can't be checked");

  if (status === "ok" && !editor) {
    const [position, before, selected, after] = answer;
    if (selected.trim()) return { text: selected, before, after, found: "selected", start: 0, end: 0 };
    const word = !TERMINALS.test(mac.app) && wordAt(before, after);
    if (word) return atCursor(word, before, after, "read", Number(position));
    // An empty answer can mean an empty field, but also an app that keeps its real text to itself.
    if (before || after) throw new SpellingError(CHECK_SELECT);
  }

  const selected = await mac.selectedText();
  const wholeLine = editor && /^[^\n]*\n$/.test(selected);
  if (selected.trim() && !wholeLine) return { text: selected, before: "", after: "", found: "selected", start: 0, end: 0 };

  if (status === "denied") throw new SpellingError("Allow Raycast in System Settings → Privacy & Security → Accessibility");
  if (status === "missing" || TERMINALS.test(mac.app) || (status === "none" && NOT_TEXT.test(answer[0] ?? ""))) {
    throw new SpellingError(CHECK_SELECT);
  }
  const { before, after } = await readWithKeys(mac);
  const word = wordAt(before, after);
  if (!word) throw new SpellingError(CHECK_SELECT);
  return atCursor(word, before, after, "keys");
}

/** Splits the text around the cursor into the word and what's on either side of it. */
function atCursor(
  word: { text: string; start: number; end: number },
  before: string,
  after: string,
  found: "read" | "keys",
  position?: number,
): Target {
  const all = before + after;
  const start = before.length + word.start;
  return {
    ...word,
    before: all.slice(0, start),
    after: all.slice(start + word.text.length),
    found,
    position,
  };
}

/** Selects a few words back and then forward to read them; → and ← put the cursor back in between. */
async function readWithKeys(mac: Mac): Promise<{ before: string; after: string }> {
  await mac.helper("keys", "osL8");
  const before = await mac.selectedText();
  await mac.helper("keys", "R1");
  if (!before) return { before: "", after: "" }; // the start of the text, or an app that can't be read
  await mac.helper("keys", "osR5");
  let after = await mac.selectedText();
  if (after.endsWith("\n")) after = ""; // nothing to select there, so an editor gave its whole line
  if (after) await mac.helper("keys", "L1");
  return { before, after };
}

// ---------------------------------------------------------------------------
// Putting the fix in
// ---------------------------------------------------------------------------

/** How many times an arrow key has to be pressed to get past some text. */
const presses = (text: string) => [...new Intl.Segmenter().segment(text)].length;

/**
 * Replaces the target with its fix. If the text isn't what it was when it was read, or the app
 * can't be written to, the fix is copied instead and nothing in the app changes.
 */
export async function replaceTarget(mac: Mac, target: Target, fixed: string): Promise<"replaced" | "copied"> {
  if (TERMINALS.test(mac.app) || !(await selectTarget(mac, target))) {
    await mac.copy(fixed);
    return "copied";
  }
  await mac.paste(fixed);
  const gap = gapAfter(target);
  if (gap) {
    // The cursor was past the word ("thre |"), so typing should go on from there.
    await mac.wait(80);
    await mac.helper("keys", `R${presses(gap)}`);
  }
  return "replaced";
}

/** What's between the word and the cursor after it, such as the space in "thre |". */
const gapAfter = (target: Target) => (target.end < 0 ? target.after.slice(0, -target.end) : "");

/** Gets the target selected in the app, and makes sure that it really is what's selected. */
async function selectTarget(mac: Mac, target: Target): Promise<boolean> {
  if (target.found === "selected") {
    const [status, , , selected] = await mac.helper("read");
    const now = status === "ok" && selected && !EDITORS.test(mac.app) ? selected : await mac.selectedText();
    return now === target.text;
  }

  if (target.found === "read") {
    const [status, position, before, selected, after] = await mac.helper("read");
    const word = status === "ok" && !selected && Number(position) === target.position && wordAt(before, after);
    if (!word || word.text !== target.text || word.start !== target.start) return false;
    const [done, text] = await mac.helper("select", String(target.position! + target.start), String(target.text.length));
    if (done === "ok") return text === target.text;
    // Some web pages can be read this way but not selected in; the cursor hasn't moved, so use the keys.
  }

  const inside = target.end > 0 ? target.text.slice(-target.end) : ""; // the part of the word after the cursor
  const gap = gapAfter(target);
  const steps = presses(inside || gap);
  const [toEnd, back] = steps ? (inside ? [`R${steps}`, `L${steps}`] : [`L${steps}`, `R${steps}`]) : [];
  await mac.helper("keys", ...(toEnd ? [toEnd] : []), `sL${presses(target.text)}`);
  if ((await mac.selectedText()) === target.text) return true;
  await mac.helper("keys", "R1", ...(back ? [back] : [])); // let go of what that selected, and put the cursor back
  return false;
}
