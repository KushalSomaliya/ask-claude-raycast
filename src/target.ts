/**
 * What Fix Spelling should fix, and putting the fix in: the selected text, or the word at the
 * cursor when nothing is selected, along with the text around it.
 *
 * Most apps describe their text to macOS (Accessibility), so it can be read without touching
 * anything. Apps that don't (Google Docs, VS Code) are read the way a person would do it: with
 * ⌥⇧ and the arrow keys, putting the cursor back afterwards.
 *
 * Raycast's own window is a case apart: it floats over the app in front, so reading and pasting
 * the usual way would reach the app behind it. There, everything goes through the helper.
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
  closeRaycast(): Promise<void>;
  /** Runs the helper and returns its answer. If it can't be built or run: "missing", "", what's wrong, details. */
  helper(...args: string[]): Promise<string[]>;
};

export type Target = {
  text: string; // what to fix, exactly as it is in the app
  before: string; // the text around it, as far as it could be read
  after: string;
  /** Selected by the user; or a word at the cursor, found through Accessibility or with the arrow keys. */
  found: "selected" | "read" | "keys";
  inRaycast?: boolean; // typed in Raycast itself, not in an app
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
const STAND_IN = "\uFFFC";
const UNREADABLE = "Can't read the text here. Select the word first";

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

/**
 * Whether Raycast's search field holds what was typed to start Fix Spelling from there, rather
 * than something to fix: "fix sp", "spell" and the like.
 */
export function isCommandSearch(text: string): boolean {
  const name = "fixspelling";
  let at = 0;
  for (const letter of text.toLowerCase().replace(/\s/g, "")) {
    at = name.indexOf(letter, at) + 1;
    if (!at) return false;
  }
  return true;
}

/** Finds what to fix where you're typing, leaving the text, selection and cursor as they are. */
export async function findTarget(mac: Mac): Promise<Target> {
  let [status, place, ...answer] = await mac.helper("read", "auto");
  if (status === "secure") throw new SpellingError("Passwords can't be checked", place === "raycast");
  if (place === "raycast") {
    if (status !== "ok") throw new SpellingError("Can't read what's typed in Raycast", true, answer[0]);
    const [position, before, selected, after] = answer;
    const around = { before, after, inRaycast: true };
    if (selected.trim()) return { ...around, text: selected, found: "selected", position: Number(position), start: 0, end: 0 };
    if (!isCommandSearch(before + after)) {
      const word = wordAt(before, after);
      if (!word) throw new SpellingError(CHECK_SELECT, true);
      return { ...atCursor(word, before, after, "read", Number(position)), inRaycast: true };
    }
    // Started from Raycast's search: what to fix is in the app behind it.
    await mac.closeRaycast();
    await mac.wait(150); // the app needs the keyboard back
    [status, place, ...answer] = await mac.helper("read", "app");
    if (status === "secure") throw new SpellingError("Passwords can't be checked");
  }
  const editor = EDITORS.test(mac.app);
  const terminal = TERMINALS.test(mac.app);

  // Rich text boxes on web pages (Slack is one too) can answer with a stand-in for each paragraph
  // instead of its text, or say that the cursor is at the start wherever it is.
  const [position, before, marked, after] = status === "ok" && !editor ? answer : ["", "", "", ""];
  const readable = !(before + marked + after).includes(STAND_IN);
  const fromText = () => {
    const word = readable && !terminal && wordAt(before, after);
    return word ? atCursor(word, before, after, "read", Number(position)) : undefined;
  };
  if (readable) {
    if (marked.trim()) return { text: marked, before, after, found: "selected", start: 0, end: 0 };
    const word = before && fromText();
    if (word) return word;
    // An empty answer can mean an empty field, but also an app that keeps its real text to itself.
    if (before.trim()) throw new SpellingError(CHECK_SELECT);
  }

  const selected = await mac.selectedText();
  const wholeLine = editor && /^[^\n]*\n$/.test(selected);
  if (selected.trim() && !wholeLine) {
    if (!place) await mac.closeRaycast(); // without the helper there's no telling whether it's open
    return { text: selected, before: "", after: "", found: "selected", start: 0, end: 0 };
  }

  if (status === "denied") {
    throw new SpellingError("Allow Raycast in System Settings → Privacy & Security → Accessibility", true);
  }
  if (status === "missing") throw new SpellingError(answer[0], true, answer[1]);
  if (terminal || (status === "none" && NOT_TEXT.test(answer[0] ?? ""))) throw new SpellingError(CHECK_SELECT);

  if (readable && after && (await atStart(mac))) {
    const word = fromText();
    if (word) return word;
    throw new SpellingError(CHECK_SELECT);
  }
  const near = await readWithKeys(mac);
  const word = wordAt(near.before, near.after);
  const known = near.before || near.after || (status === "ok" && readable);
  if (!word) throw new SpellingError(known ? CHECK_SELECT : UNREADABLE);
  return atCursor(word, near.before, near.after, "keys");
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

/** Whether the cursor really is at the start of the text: then there's nothing before it to select. */
async function atStart(mac: Mac): Promise<boolean> {
  await mac.helper("keys", "sL1");
  if (!(await mac.selectedText())) return true;
  await mac.helper("keys", "R1");
  return false;
}

/** Selects a few words back and then forward to read them; → and ← put the cursor back in between. */
async function readWithKeys(mac: Mac): Promise<{ before: string; after: string }> {
  await mac.helper("keys", "osL8");
  const before = await mac.selectedText();
  await mac.helper("keys", "R1");
  if (!before) {
    // Either the app can't be read, or this is the start of the text and → went one character in.
    await mac.helper("keys", "sL1");
    const first = await mac.selectedText();
    await mac.helper("keys", first ? "L1" : "R1");
    if (!first) return { before: "", after: "" };
  }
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

/** Replaces something typed in Raycast. Pasting would go to the app behind it, so the fix is typed. */
async function replaceInRaycast(mac: Mac, target: Target, fixed: string): Promise<boolean> {
  if (/[\r\n]/.test(fixed)) return false; // typing a line break could send or run something
  if (target.found === "selected") {
    const [status, , position, , selected] = await mac.helper("read", "raycast");
    if (status !== "ok" || selected !== target.text || Number(position) !== target.position) return false;
  } else if (!(await selectWord(mac, target, "raycast"))) {
    return false;
  }
  await mac.helper("type", fixed);
  const [status, , , before] = await mac.helper("read", "raycast");
  if (status !== "ok" || !before.endsWith(fixed.slice(-100))) return false;
  if (gapAfter(target)) {
    const cursor = target.position! + fixed.length - target.text.length;
    await mac.helper("select", "raycast", String(cursor), "0");
  }
  return true;
}

/**
 * Replaces the target with its fix. If the text isn't what it was when it was read, or the app
 * can't be written to, the fix is copied instead and nothing in the app changes.
 */
export async function replaceTarget(mac: Mac, target: Target, fixed: string): Promise<"replaced" | "copied"> {
  if (target.inRaycast) {
    if (await replaceInRaycast(mac, target, fixed)) return "replaced";
    await mac.copy(fixed);
    return "copied";
  }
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

/**
 * Selects a word that was found by reading, as long as it's still there and the cursor hasn't
 * moved. Undefined when that's so, but the word can't be selected this way.
 */
async function selectWord(mac: Mac, target: Target, place: "app" | "raycast"): Promise<boolean | undefined> {
  const [status, , position, before, selected, after] = await mac.helper("read", place);
  const word = status === "ok" && !selected && Number(position) === target.position && wordAt(before, after);
  if (!word || word.text !== target.text || word.start !== target.start) return false;
  const [done, text] = await mac.helper("select", place, String(target.position! + target.start), String(target.text.length));
  return done === "ok" ? text === target.text : undefined;
}

/** Gets the target selected in the app, and makes sure that it really is what's selected. */
async function selectTarget(mac: Mac, target: Target): Promise<boolean> {
  if (target.found === "selected") {
    const [status, , , , selected] = await mac.helper("read", "app");
    const direct = status === "ok" && selected && !selected.includes(STAND_IN) && !EDITORS.test(mac.app);
    const now = direct ? selected : await mac.selectedText();
    return now === target.text;
  }

  if (target.found === "read") {
    const selected = await selectWord(mac, target, "app");
    if (selected !== undefined) return selected;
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
