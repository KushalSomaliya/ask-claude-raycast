/**
 * The Anthropic API key Ask Claude uses, and replacing it from inside Ask Claude.
 *
 * The first key is typed into Raycast's own settings, which an extension can read but never
 * change. So a key entered with Change API Key is kept in Raycast's local storage instead (the
 * same encrypted database Raycast keeps that settings field in) and takes over from it. Whichever
 * of the two was entered last is the one in use.
 * No Raycast imports, so it can be tested with plain Node.
 */
import { createHash } from "crypto";

/** Where a key entered with Change API Key lives in Raycast's local storage. */
export const KEY_ITEM = "apiKey";

/** How long Anthropic gets to answer the check before it counts as unreachable. */
const CHECK_TIMEOUT_MS = 20000;

/** The storage calls this needs: Raycast's LocalStorage in the extension, a stand-in in tests. */
export type KeyStore = {
  getItem(name: string): Promise<string | undefined>;
  setItem(name: string, value: string): Promise<void>;
  removeItem(name: string): Promise<void>;
};

/** A key entered with Change API Key. `replaced` marks which settings key it took over from. */
export type SavedKey = { key: string; replaced: string; savedAt: number };

export type ActiveKey = {
  key: string; // "" when there's no key anywhere
  source: "saved" | "settings" | "none";
  savedAt?: number;
  /** A saved key was passed over: a different key has been typed into Raycast's settings since. */
  outdated: boolean;
};

/**
 * A one-way mark of a key, so a change to the key in Raycast's settings can be noticed without
 * keeping a second copy of that key anywhere. Saved keys are matched against it, so how it's
 * worked out must never change: every saved key would look outdated and be dropped.
 */
export function fingerprint(key: string): string {
  return createHash("sha256").update(`ask-claude-key:${key}`).digest("hex");
}

/**
 * A pasted key without what often comes along with it: spaces, line breaks, invisible characters
 * and quotes. The field hides what was typed, so these can't be spotted and fixed by eye.
 */
export function normalizeKey(input: string): string {
  return input.replace(/[\s\u200B-\u200D\u2060\uFEFF]+/g, "").replace(/^["'`]+|["'`]+$/g, "");
}

/**
 * What's wrong with a key, or undefined if it's shaped like an Anthropic API key. Checked before
 * anything is sent, so something else pasted by mistake (a password, say) never leaves this Mac.
 */
export function keyProblem(key: string): string | undefined {
  if (!key) return "Paste your new API key";
  if (!key.startsWith("sk-ant-")) return "Anthropic keys start with sk-ant-";
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return "Keys have only letters, numbers, - and _";
  if (key.startsWith("sk-ant-admin")) return "That's an Admin key; use a regular API key";
  return undefined;
}

/** Enough of a key to recognise it by, the way the Claude Console shows one. Never the key itself. */
export function keyHint(key: string): string {
  const prefix = key.startsWith("sk-ant-") ? "sk-ant-" : "";
  return key.length >= 20 ? `${prefix}…${key.slice(-4)}` : `${prefix}…`;
}

/** Reads what Change API Key saved, or null if there's nothing usable. Never throws. */
export function parseSavedKey(raw: string | undefined): SavedKey | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<SavedKey> | null;
    if (!saved || typeof saved.key !== "string" || !saved.key.trim() || typeof saved.replaced !== "string") return null;
    return { key: saved.key.trim(), replaced: saved.replaced, savedAt: typeof saved.savedAt === "number" ? saved.savedAt : 0 };
  } catch {
    return null;
  }
}

/**
 * Which key to use. A saved key wins, unless a different key has been typed into Raycast's
 * settings since it was saved: that one is newer, and the saved key is outdated.
 */
export function resolveKey(settingsKey: string, saved: SavedKey | null): ActiveKey {
  const fromSettings = settingsKey.trim();
  if (saved && (!fromSettings || saved.replaced === fingerprint(fromSettings))) {
    return { key: saved.key, source: "saved", savedAt: saved.savedAt, outdated: false };
  }
  if (!fromSettings) return { key: "", source: "none", outdated: false };
  return { key: fromSettings, source: "settings", outdated: saved !== null };
}

export type ReplaceFailure = {
  ok: false;
  /**
   * invalid: not shaped like a key · same: already the key in use · rejected: Anthropic said no ·
   * unchecked: Anthropic couldn't be asked · unsaved: storing it failed · cancelled: the form was left.
   */
  reason: "invalid" | "same" | "rejected" | "unchecked" | "unsaved" | "cancelled";
  message: string;
};

/** `saved` is what's now in storage: null when Raycast's settings already hold the new key. */
export type ReplaceResult<V> = { ok: true; saved: SavedKey | null; verified: V } | ReplaceFailure;

export type ReplaceOptions<V> = {
  store: KeyStore;
  /** The key in Raycast's settings right now. */
  settingsKey: string;
  /** What Change API Key saved before, if anything. */
  saved: SavedKey | null;
  /** Asks Anthropic whether it accepts the key. Must throw if not, with `status` set for an HTTP error. */
  verify: (key: string, signal: AbortSignal) => Promise<V>;
  /** Aborted when the user leaves the form: nothing is changed after that. */
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: number;
};

const cancelled: ReplaceFailure = { ok: false, reason: "cancelled", message: "" };

/**
 * Replaces the key in use with a new one, in an order that can't leave Ask Claude without a
 * working key: the new key is checked with Anthropic first, then saved in a single write and
 * read back. Only a result of `ok: true` means anything changed; on every failure the storage
 * and the key in use are as they were.
 */
export async function replaceApiKey<V>(input: string, opts: ReplaceOptions<V>): Promise<ReplaceResult<V>> {
  const key = normalizeKey(input);
  const problem = keyProblem(key);
  if (problem) return { ok: false, reason: "invalid", message: problem };
  if (key === resolveKey(opts.settingsKey, opts.saved).key) {
    return { ok: false, reason: "same", message: "That's the key already in use" };
  }
  if (opts.signal?.aborted) return cancelled;

  // 1. Ask Anthropic. Leaving the form stops the check; so does waiting too long for an answer.
  const check = new AbortController();
  const stopCheck = () => check.abort();
  opts.signal?.addEventListener("abort", stopCheck, { once: true });
  const timer = setTimeout(stopCheck, opts.timeoutMs ?? CHECK_TIMEOUT_MS);
  let verified: V;
  try {
    verified = await opts.verify(key, check.signal);
  } catch (err) {
    if (opts.signal?.aborted) return cancelled;
    const status = (err as { status?: unknown } | null)?.status;
    if (status === 401) return { ok: false, reason: "rejected", message: "Anthropic didn't accept this key" };
    if (typeof status === "number") {
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      return { ok: false, reason: "unchecked", message: `Couldn't check the key${detail}` };
    }
    return { ok: false, reason: "unchecked", message: "Couldn't reach Anthropic to check the key" };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", stopCheck);
  }
  if (opts.signal?.aborted) return cancelled;

  // 2. The key works: save it, and make sure it really is there before anything switches over.
  const settingsKey = opts.settingsKey.trim();
  try {
    if (key === settingsKey) {
      // Raycast's settings already hold this key, so a second copy isn't needed.
      await opts.store.removeItem(KEY_ITEM);
      if ((await opts.store.getItem(KEY_ITEM)) !== undefined) throw new Error("still saved");
      return { ok: true, saved: null, verified };
    }
    const saved: SavedKey = { key, replaced: fingerprint(settingsKey), savedAt: opts.now ?? Date.now() };
    await opts.store.setItem(KEY_ITEM, JSON.stringify(saved));
    if (parseSavedKey(await opts.store.getItem(KEY_ITEM))?.key !== key) throw new Error("not saved");
    return { ok: true, saved, verified };
  } catch {
    await restore(opts.store, opts.saved);
    return { ok: false, reason: "unsaved", message: "Couldn't save the new key" };
  }
}

/** After a failed save, puts back what was stored before, as far as that's possible. */
async function restore(store: KeyStore, saved: SavedKey | null): Promise<void> {
  try {
    if (saved) await store.setItem(KEY_ITEM, JSON.stringify(saved));
    else await store.removeItem(KEY_ITEM);
  } catch {
    /* storage isn't working; the failure is already being reported */
  }
}
