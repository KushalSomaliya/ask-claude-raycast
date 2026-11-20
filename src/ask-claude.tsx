import {
  Action,
  ActionPanel,
  Alert,
  Clipboard,
  Icon,
  LaunchProps,
  List,
  LocalStorage,
  Toast,
  confirmAlert,
  environment,
  getPreferenceValues,
  showToast,
  updateCommandMetadata,
  useNavigation,
} from "@raycast/api";
import { existsSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { useEffect, useRef, useState } from "react";
import { ActiveKey, KEY_ITEM, SavedKey, parseSavedKey, replaceApiKey, resolveKey } from "./api-key";
import { ApiKeyForm } from "./api-key-view";
import { UpdateView } from "./update-view";
import {
  clipboardPath,
  imageBlock,
  imagesDir,
  prepareImage,
  pruneImages,
  removeImages,
  saveClipboardImage,
  sniffImage,
  thumbnails,
} from "./images";
import {
  DEFAULT_FOLDER,
  checkForUpdates,
  expandHome,
  findTools,
  freshUpdateCount,
  isRepo,
  lastUpdateCount,
  readRun,
  recordUpdateCheck,
  saveRun,
  settleInterrupted,
  shouldOpenOnLaunch,
} from "./updater";

// ---------------------------------------------------------------------------
// Types & constants
// ---------------------------------------------------------------------------

type Prefs = {
  apiKey: string;
  webSearch?: boolean;
  maxSearches?: string;
  searchCountry?: string;
  webFetch?: boolean;
  aiTitles?: boolean;
  keepImages?: string; // days to keep pasted images; "0" keeps them forever
  sourceFolder?: string;
  updateCheck?: boolean;
};
type Source = { url: string; title?: string };
type Msg = {
  role: "user" | "assistant";
  content: string;
  images?: string[]; // pasted images, as file names in the images folder
  error?: boolean;
  searches?: string[]; // web search queries Claude ran for this answer
  fetches?: string[]; // pages Claude opened and read for this answer
  activity?: "search" | "fetch"; // what Claude is doing right now, if anything
  sources?: Source[]; // pages Claude cited or read
};
type Chat = { id: string; title: string; messages: Msg[]; updatedAt: number; aiTitled?: boolean };
type ModelInfo = { id: string; name: string };

const FALLBACK_MODEL = "claude-haiku-5-5"; // only used until the live model list loads
const MAX_TOKENS = 2048;
const MODELS_TTL_MS = 24 * 60 * 60 * 1000; // refresh the model list once a day
const STORE = { chats: "chats", model: "model", models: "models", fast: "fast" };

/**
 * The models with a fast mode: the same model, writing up to 2.5x faster, for twice the token
 * price. Anthropic's model list doesn't say which have one, so they are named here, from
 * platform.claude.com/docs/en/build-with-claude/fast-mode. Left out are the models where it is
 * an invite-only preview (Claude Opus 5) or being withdrawn (Claude Opus 4.8).
 */
const FAST_MODELS = ["claude-opus-5-5", "claude-fable-5-2", "claude-mythos-5-2"];

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const emptyChat = (): Chat => ({ id: newId(), title: "New chat", messages: [], updatedAt: Date.now() });

function parse<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Reads saved chats in any format, never throwing. Besides this version's list of chats, it
 * accepts the format written by the "v2-rebuild" branch ({ version: 2, chats: [{ turns }] }),
 * converting it back so chats made while trying that version aren't lost.
 */
export function loadSavedChats(raw: string | undefined): Chat[] {
  const data = parse<unknown>(raw, []);
  const list: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray((data as { chats?: unknown })?.chats)
      ? ((data as { chats: unknown[] }).chats)
      : [];
  return list.map(toChat).filter((c): c is Chat => c !== null && c.messages.length > 0);
}

type V2Turn = {
  question?: unknown;
  answer?: unknown;
  status?: unknown;
  error?: unknown;
  searches?: string[];
  fetches?: string[];
  sources?: Source[];
};

function toChat(raw: unknown): Chat | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as { id?: unknown; title?: unknown; updatedAt?: unknown; messages?: unknown; turns?: unknown; titleSource?: unknown; aiTitled?: unknown };
  if (typeof c.id !== "string") return null;
  const updatedAt = typeof c.updatedAt === "number" ? c.updatedAt : Date.now();
  let messages: Msg[] = [];
  if (Array.isArray(c.messages)) {
    messages = (c.messages as Msg[]).filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
  } else if (Array.isArray(c.turns)) {
    for (const t of c.turns as V2Turn[]) {
      if (!t || typeof t.question !== "string" || !t.question.trim()) continue;
      const answer = typeof t.answer === "string" ? t.answer : "";
      const failed = t.status === "error" || !answer.trim();
      const reason = typeof t.error === "string" && t.error ? t.error : "Stopped before Claude replied";
      messages.push(
        { role: "user", content: t.question },
        failed
          ? { role: "assistant", content: t.status === "error" ? `Couldn't get a response (${reason})` : "Stopped before Claude replied.", error: true }
          : { role: "assistant", content: answer, searches: t.searches, fetches: t.fetches, sources: t.sources },
      );
    }
  }
  const title = typeof c.title === "string" && c.title.trim() ? c.title : titleFrom(messages[0]?.content ?? "") || "New chat";
  return { id: c.id, title, messages, updatedAt, aiTitled: c.aiTitled === true || c.titleSource === "ai" || c.titleSource === "user" };
}

function titleFrom(question: string): string {
  const oneLine = question.replace(/\s+/g, " ").trim();
  return oneLine.length > 60 ? `${oneLine.slice(0, 57)}…` : oneLine;
}

function fallbackModelName(id: string): string {
  const [family, ...ver] = id.replace(/^claude-/, "").split("-");
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${ver.join(".")}`.trim();
}

function modelName(id: string, models: ModelInfo[]): string {
  return models.find((m) => m.id === id)?.name ?? fallbackModelName(id);
}

/** The model to start on when none has been picked: the newest Haiku, or else the first in the list. */
const defaultModel = (list: ModelInfo[]) => (list.find((m) => m.id.includes("haiku")) ?? list[0]).id;

/** Whether a model has a fast mode (a dated id such as claude-opus-5-5-20260921 counts too). */
export function hasFastMode(id: string): boolean {
  return FAST_MODELS.some((m) => id === m || id.startsWith(`${m}-`));
}

/** For someone on a model without fast mode: the ones to switch to, from their own key's list when it has any. */
export function fastModeHint(models: ModelInfo[]): string {
  const mine = models.filter((m) => hasFastMode(m.id)).map((m) => m.name);
  const names = (mine.length ? mine : FAST_MODELS.map(fallbackModelName)).map((n) => n.replace(/^Claude /, ""));
  return `Try ${names.join(" or ")} (⌘P)`;
}

type Turn = { role: "user" | "assistant"; content: string; images?: string[] };

/** Successful question/answer pairs only, so failed or stopped turns never confuse the API. */
export function toApiMessages(messages: Msg[]): Turn[] {
  const out: Turn[] = [];
  for (let i = 0; i + 1 < messages.length; i += 2) {
    const q = messages[i];
    const a = messages[i + 1];
    if (q.role === "user" && a.role === "assistant" && !a.error && a.content.trim()) {
      out.push({ role: "user", content: q.content, ...(q.images?.length ? { images: q.images } : {}) }, { role: "assistant", content: a.content });
    }
  }
  return out;
}

/** Turns as the API wants them: a message with images becomes image blocks followed by its text. */
export function withImages(turns: Turn[], dir: string): ApiMessage[] {
  return turns.map((t) => {
    const blocks = (t.images ?? []).map((name) => imageBlock(dir, name)).filter((b): b is Block => b !== null);
    if (!blocks.length && t.images?.length) {
      const note = "(An image was shared here but is no longer stored.)";
      return { role: t.role, content: t.content ? `${note}\n${t.content}` : note };
    }
    if (!blocks.length) return { role: t.role, content: t.content };
    return { role: t.role, content: t.content ? [...blocks, { type: "text", text: t.content }] : blocks };
  });
}

/** Backslash-escapes characters that would otherwise turn a prompt into markdown formatting. */
export function escapeMarkdown(text: string): string {
  return text.replace(/([\\`*_[\]<>#|~])/g, "\\$1");
}

/**
 * Your message as an italic quote, one quoted line per line you typed, so it never looks like
 * the `code` pills in Claude's answers. Long lines wrap inside the quote.
 */
export function chip(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `> *${escapeMarkdown(line)}*`)
    .join("  \n");
}

/** How many days pasted images are kept (0 = forever); 30 unless changed in preferences. */
export function keepImageDays(prefs: { keepImages?: string }): number {
  const days = parseInt(prefs.keepImages ?? "30", 10);
  return Number.isFinite(days) && days >= 0 ? days : 30;
}

/** Characters of recent conversation to show before folding older turns away. */
const RECENT_CHARS = 700;

/**
 * Which turn the pane starts from so the latest answer stays in view: walk back from the
 * newest question/answer pair until about RECENT_CHARS are shown (always at least one pair).
 */
export function firstVisibleIndex(messages: Msg[]): number {
  let start = Math.max(0, messages.length - 2);
  let total = messages.slice(start).reduce((n, m) => n + m.content.length, 0);
  while (start >= 2) {
    const pair = messages[start - 2].content.length + messages[start - 1].content.length;
    if (total + pair > RECENT_CHARS) break;
    total += pair;
    start -= 2;
  }
  return start;
}

/** Images waiting to be sent with the next message, shown under the open chat. */
export function pendingBlock(dir: string, pending: string[]): string {
  if (!pending.length) return "";
  const label = pending.length === 1 ? "1 image attached · ⌘⇧⌫ to remove" : `${pending.length} images attached · ⌘⇧⌫ to remove one`;
  return `---\n\n${thumbnails(dir, pending, 120)}\n\n_${label}_`;
}

/** The conversation as one markdown document: your messages as chips, Claude's as plain text. */
export function transcript(
  chat: Chat,
  currentModel: string,
  markUrl?: string,
  showAll = false,
  images: { dir: string; pending: string[] } = { dir: "", pending: [] },
): string {
  const pending = pendingBlock(images.dir, images.pending);
  if (chat.messages.length === 0) {
    return [
      markUrl ? `![](${markUrl}?raycast-width=64&raycast-height=64)` : "",
      "",
      "# How can I help?",
      "",
      "Ask anything in the bar above and press `Enter`.",
      "",
      "`⌘P` Switch model  ·  `⌘N` New chat  ·  `⌘1–9` Jump to chat  ·  `⌘V` Paste image",
      "",
      `_${currentModel}_`,
      ...(pending ? ["", pending] : []),
    ].join("\n");
  }
  const start = showAll ? 0 : firstVisibleIndex(chat.messages);
  const hiddenTurns = start / 2;
  const header = hiddenTurns
    ? [`_↑ ${hiddenTurns} earlier ${hiddenTurns === 1 ? "message" : "messages"} · ⌘E to show all_`]
    : [];
  const body = chat.messages.slice(start).map((m) => {
    if (m.role === "user") {
      const shown = thumbnails(images.dir, m.images, 160);
      const gone = m.images?.length && !shown ? "_Image no longer kept_" : "";
      return [shown || gone, chip(m.content)].filter(Boolean).join("\n\n");
    }
    if (m.error) return `⚠️ _${m.content}_`;
    return [activityLine(m), m.content || (m.activity ? "" : "_Thinking…_"), sourcesLine(m)]
      .filter(Boolean)
      .join("\n\n");
  });
  return [...header, ...body, ...(pending ? [pending] : [])].join("\n\n");
}

const cleanQuery = (q: string) => q.replace(/[_*`[\]]/g, "").slice(0, 80);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One compact italic line about web activity, shown above an answer that used the web. */
export function activityLine(m: Msg): string {
  const searches = m.searches ?? [];
  const fetches = m.fetches ?? [];
  if (m.activity === "search") {
    return searches.length ? `_Searching “${cleanQuery(searches[searches.length - 1])}”…_` : "_Searching the web…_";
  }
  if (m.activity === "fetch") {
    return fetches.length ? `_Reading ${domainOf(fetches[fetches.length - 1])}…_` : "_Reading the page…_";
  }
  const parts: string[] = [];
  if (searches.length) parts.push(`Searched the web · ${plural(searches.length, "search", "searches")}`);
  if (fetches.length) parts.push(`${parts.length ? "read" : "Read"} ${plural(fetches.length, "page", "pages")}`);
  return parts.length ? `_${parts.join(" · ")}_` : "";
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** One line of source links under the answer. */
export function sourcesLine(m: Msg): string {
  if (!m.sources?.length) return "";
  const links = m.sources.filter((s) => /^https?:\/\//.test(s.url)).map((s) => `[${domainOf(s.url)}](${s.url})`);
  return links.length ? `**Sources** · ${links.join(" · ")}` : "";
}

export function plainTranscript(chat: Chat): string {
  return toApiMessages(chat.messages)
    .map((m) => `${m.role === "user" ? "You" : "Claude"}: ${m.images?.length ? "[image] " : ""}${m.content}`)
    .join("\n\n");
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

// The key lives only in Raycast's encrypted database: its password preference, or its local
// storage once the key has been replaced with Change API Key (see api-key.ts). It is never in
// this extension's files, and is only ever sent to api.anthropic.com.

const headers = (apiKey: string) => ({
  "x-api-key": apiKey,
  "anthropic-version": "2023-06-01",
  "content-type": "application/json",
});

/** Hides anything that looks like an Anthropic key, in case an error ever echoes one. */
export function redact(text: string): string {
  return text.replace(/sk-ant-[A-Za-z0-9_-]+/g, "sk-ant-•••");
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function apiError(res: Response): Promise<ApiError> {
  let msg = await res.text();
  try {
    msg = JSON.parse(msg).error.message;
  } catch {
    /* keep raw text */
  }
  msg = redact(msg).slice(0, 300);
  if (res.status === 401) msg = "Invalid API key. Press ⌘K and choose Change API Key to replace it.";
  return new ApiError(res.status, `${res.status}: ${msg}`);
}

/** Every model this API key can use, newest first, with Anthropic's display names. */
export async function fetchModels(apiKey: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  const res = await fetch("https://api.anthropic.com/v1/models?limit=1000", { headers: headers(apiKey), signal });
  if (!res.ok) throw await apiError(res);
  const json = (await res.json()) as { data?: { id: string; display_name?: string }[] };
  return (json.data ?? []).map((m) => ({ id: m.id, name: m.display_name || fallbackModelName(m.id) }));
}

/** Cleans a model-written title: one line, no quotes or trailing punctuation, at most 60 chars. */
export function cleanTitle(raw: string): string {
  const line =
    raw
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  const stripped = line
    .replace(/^(title:\s*)/i, "")
    .replace(/^[#*_"'“”‘’`\s]+|[#*_"'“”‘’`\s.!?:;,]+$/g, "")
    .trim();
  return stripped.length > 60 ? `${stripped.slice(0, 57)}…` : stripped;
}

/** A short title (2–6 words) for a conversation, written by a fast model. */
export async function generateTitle(apiKey: string, model: string, question: string, answer: string): Promise<string> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({
      model,
      max_tokens: 30,
      system:
        "You name conversations. Reply with a specific title of 2 to 6 words in the language of the conversation. " +
        "No quotes, no emoji, no trailing punctuation, nothing else.",
      messages: [
        {
          role: "user",
          content: `<question>\n${question.slice(0, 1500)}\n</question>\n<answer>\n${answer.slice(0, 1500)}\n</answer>\n\nTitle:`,
        },
      ],
    }),
  });
  if (!res.ok) throw await apiError(res);
  const json = (await res.json()) as { content?: { type: string; text?: string }[] };
  return cleanTitle(json.content?.find((b) => b.type === "text")?.text ?? "");
}

function systemPrompt(webSearch: boolean): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const now = new Date().toLocaleString("en-US", { dateStyle: "full", timeStyle: "short", timeZone: tz });
  return [
    "You answer questions typed into a Mac launcher.",
    "Be brief: one to three sentences, or a short list only when it truly helps.",
    "No preamble, no restating the question, no offers of further help.",
    `The user's local time is ${now} (${tz}).`,
    "A time or date given without a timezone is in the user's local time.",
    webSearch
      ? "If you have web tools, use them only when the answer depends on current or recent information (prices, " +
        "news, scores, today's events), on a link the user shared, or on facts you are unsure of; answer stable " +
        "knowledge and conversions directly. When the user shares a URL, read the page before answering about it."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Settings for Anthropic's server-side web search tool, or undefined when it's switched off. */
export function webSearchTool(prefs: Prefs) {
  if (prefs.webSearch === false) return undefined;
  const parsed = parseInt(prefs.maxSearches ?? "", 10);
  const maxUses = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 100) : 50;
  const country = (prefs.searchCountry ?? "IN").trim().toUpperCase();
  const rawZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timezone = rawZone === "Asia/Calcutta" ? "Asia/Kolkata" : rawZone; // macOS still reports the old name
  return {
    type: "web_search_20250305",
    name: "web_search",
    max_uses: maxUses,
    user_location: { type: "approximate", timezone, ...(/^[A-Z]{2}$/.test(country) ? { country } : {}) },
  };
}

/** Anthropic's server-side page reader. Only opens URLs from the user's messages or search results. */
export function webFetchTool(prefs: Prefs) {
  if (prefs.webFetch === false) return undefined;
  return { type: "web_fetch_20250910", name: "web_fetch", max_uses: 10, max_content_tokens: 30000 };
}

export function buildTools(prefs: Prefs): Block[] | undefined {
  const tools = [webSearchTool(prefs), webFetchTool(prefs)].filter(Boolean) as Block[];
  return tools.length ? tools : undefined;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Block = Record<string, any>;
type ApiMessage = { role: "user" | "assistant"; content: string | Block[] };

export type StreamHandlers = {
  onText: (chunk: string) => void;
  onToolStart?: (kind: "search" | "fetch") => void; // a search or page read began
  onSearch?: (query: string) => void;
  onFetch?: (url: string) => void;
  onToolDone?: () => void;
  onFetched?: (source: Source) => void; // a page was read successfully
  onCitation?: (source: Source) => void;
  onStandardSpeed?: (reason: string) => void; // fast mode couldn't take the request, so it went again without it
};

/**
 * Streams one Messages API call. Reports text, web searches and citations as they arrive,
 * and returns the raw content blocks plus the stop reason (so a paused search can be resumed).
 */
export async function streamClaude(
  apiKey: string,
  body: Block,
  on: StreamHandlers,
  signal: AbortSignal,
): Promise<{ stopReason: string | null; content: Block[] }> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: headers(apiKey),
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });
  if (!res.ok || !res.body) throw await apiError(res);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const blocks: Block[] = [];
  const partialJson: Record<number, string> = {};
  let stopReason: string | null = null;
  let buffer = "";

  const handle = (event: Block) => {
    const i: number = event.index;
    switch (event.type) {
      case "content_block_start": {
        const block = structuredClone(event.content_block ?? {});
        blocks[i] = block;
        if (block.type === "server_tool_use") {
          partialJson[i] = "";
          on.onToolStart?.(block.name === "web_fetch" ? "fetch" : "search");
        } else if (block.type === "web_search_tool_result") {
          on.onToolDone?.();
        } else if (block.type === "web_fetch_tool_result") {
          const page = block.content;
          if (page?.type === "web_fetch_result" && typeof page.url === "string") {
            on.onFetched?.({ url: page.url, title: page.content?.title });
          }
          on.onToolDone?.();
        } else if (block.type === "text" && block.text) {
          on.onText(block.text);
        }
        break;
      }
      case "content_block_delta": {
        const d = event.delta ?? {};
        const block = blocks[i] ?? (blocks[i] = { type: "text", text: "" });
        if (d.type === "text_delta" && d.text) {
          block.text = (block.text ?? "") + d.text;
          on.onText(d.text);
        } else if (d.type === "input_json_delta") {
          partialJson[i] = (partialJson[i] ?? "") + (d.partial_json ?? "");
        } else if (d.type === "citations_delta" && d.citation) {
          (block.citations ??= []).push(d.citation);
          if (d.citation.url) on.onCitation?.({ url: d.citation.url, title: d.citation.title });
        }
        break;
      }
      case "content_block_stop": {
        const block = blocks[i];
        if (block?.type === "server_tool_use") {
          try {
            block.input = JSON.parse(partialJson[i] || "{}");
          } catch {
            block.input = {};
          }
          if (block.name === "web_fetch") {
            if (typeof block.input.url === "string") on.onFetch?.(block.input.url);
          } else if (typeof block.input.query === "string") {
            on.onSearch?.(block.input.query);
          }
        }
        break;
      }
      case "message_delta":
        stopReason = event.delta?.stop_reason ?? stopReason;
        break;
      case "error":
        throw new Error(redact(event.error?.message ?? "Stream error"));
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;

      let event: Block;
      try {
        event = JSON.parse(line.slice(5).trim());
      } catch {
        continue;
      }
      handle(event);
    }
  }
  return { stopReason, content: blocks.filter(Boolean) };
}

/**
 * Whether a request that asked for fast mode was turned down because of fast mode itself. It has
 * its own rate limit and capacity (429, 529), and a model or an account can be without it.
 */
function fastModeUnavailable(err: unknown): err is ApiError {
  if (!(err instanceof ApiError)) return false;
  return err.status === 429 || err.status === 529 || (err.status < 500 && /speed|fast/i.test(err.message));
}

/**
 * Runs a full answer: streams, and if a long search pauses the turn ("pause_turn"), sends the
 * partial answer back so the API can continue. Falls back to no search if the account or model
 * doesn't allow the web search tool, and to standard speed if fast mode can't take the request.
 */
export async function runAnswer(
  apiKey: string,
  model: string,
  messages: ApiMessage[],
  initialTools: Block[] | undefined,
  on: StreamHandlers,
  signal: AbortSignal,
  fast = false,
): Promise<void> {
  let convo = [...messages];
  let tools = initialTools;

  // A request fast mode turns down hasn't written anything yet, so it's safe to send again at
  // standard speed (and price). The rest of the answer then stays at that speed.
  const send = async (body: Block) => {
    if (fast) {
      try {
        return await streamClaude(apiKey, { ...body, speed: "fast" }, on, signal);
      } catch (err) {
        if (!fastModeUnavailable(err)) throw err;
        fast = false;
        on.onStandardSpeed?.(err.message);
      }
    }
    return streamClaude(apiKey, body, on, signal);
  };

  for (let round = 0; round < 6; round++) {
    const body = {
      model,
      max_tokens: MAX_TOKENS,
      system: systemPrompt(Boolean(tools)),
      messages: convo,
      ...(tools ? { tools } : {}),
    };
    let result: { stopReason: string | null; content: Block[] };
    try {
      result = await send(body);
    } catch (err) {
      if (tools && round === 0 && err instanceof ApiError && err.status === 400 && /web.?(search|fetch)|tool/i.test(err.message)) {
        tools = undefined; // web tools not available for this account/model: answer without them
        continue;
      }
      throw err;
    }
    if (result.stopReason !== "pause_turn") return;
    convo = [...convo, { role: "assistant", content: result.content }];
  }
}

// ---------------------------------------------------------------------------
// Command
// ---------------------------------------------------------------------------

export default function Command(props: LaunchProps<{ arguments: { prompt?: string } }>) {
  const prefs = getPreferenceValues<Prefs>();
  const { push } = useNavigation();
  const folder = expandHome(prefs.sourceFolder?.trim() || DEFAULT_FOLDER);

  const [chats, setChats] = useState<Chat[]>([]);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [input, setInput] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null); // chat showing its full history
  const [model, setModel] = useState(FALLBACK_MODEL);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [fast, setFast] = useState(false); // fast mode: only ever on while the model has one
  const [updateCount, setUpdateCount] = useState(() => lastUpdateCount(environment.supportPath, folder));
  const [pending, setPending] = useState<string[]>([]); // pasted images waiting to be sent
  const [attaching, setAttaching] = useState(false);
  const imgDir = imagesDir(environment.supportPath);

  // Refs mirror state so async code always sees the latest values.
  const chatsRef = useRef<Chat[]>([]);
  const selectedRef = useRef<string | undefined>(undefined);
  const modelRef = useRef(FALLBACK_MODEL);
  const modelsRef = useRef<ModelInfo[]>([]);
  const fastRef = useRef(false);
  const busyRef = useRef(false);
  const pendingRef = useRef<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const savedKeyRef = useRef<SavedKey | null>(null); // the key entered with Change API Key, if any

  const initialText = (props.fallbackText ?? props.arguments?.prompt ?? "").trim();
  const launchedRef = useRef(false);
  const echoRef = useRef(initialText);

  // ---- state helpers ------------------------------------------------------

  function commit(update: (prev: Chat[]) => Chat[], save = false) {
    const next = update(chatsRef.current);
    chatsRef.current = next;
    setChats(next);
    if (save) {
      LocalStorage.setItem(STORE.chats, JSON.stringify(next.filter((c) => c.messages.length > 0)));
    }
  }

  function setPendingImages(next: string[]) {
    pendingRef.current = next;
    setPending(next);
  }

  function select(id: string | undefined) {
    selectedRef.current = id;
    setSelectedId(id);
  }

  function storeModels(list: ModelInfo[]) {
    modelsRef.current = list;
    setModels(list);
  }

  function applyModel(id: string) {
    modelRef.current = id;
    setModel(id);
    if (fastRef.current && !hasFastMode(id)) {
      // Fast mode doesn't carry over to a model without one.
      saveFast(false).catch(() => {
        /* it's off either way, and a leftover is cleared the next time Ask Claude opens */
      });
    }
  }

  /** Turns fast mode on or off, and keeps it that way for the next launch. */
  async function saveFast(on: boolean) {
    fastRef.current = on;
    setFast(on);
    await (on ? LocalStorage.setItem(STORE.fast, "on") : LocalStorage.removeItem(STORE.fast));
  }

  // ---- models -------------------------------------------------------------

  async function loadModels(force = false): Promise<ModelInfo[] | undefined> {
    const cached = parse<{ at: number; list: ModelInfo[] } | null>(
      await LocalStorage.getItem<string>(STORE.models),
      null,
    );
    if (cached && !force && Date.now() - cached.at < MODELS_TTL_MS) {
      storeModels(cached.list);
      return cached.list;
    }
    const apiKey = currentKey().key;
    if (!apiKey) return cached?.list;
    try {
      const list = await fetchModels(apiKey);
      storeModels(list);
      await LocalStorage.setItem(STORE.models, JSON.stringify({ at: Date.now(), list }));
      if (force) await showToast({ style: Toast.Style.Success, title: `Found ${list.length} models` });
      return list;
    } catch (err) {
      if (cached) storeModels(cached.list);
      if (force) {
        await showToast({
          style: Toast.Style.Failure,
          title: "Couldn't load models",
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return cached?.list;
    }
  }

  async function switchModel(id: string) {
    const wasFast = fastRef.current;
    applyModel(id);
    await LocalStorage.setItem(STORE.model, id);
    await showToast({
      style: Toast.Style.Success,
      title: `Now using ${modelName(id, models)}`,
      message: fastRef.current ? "Fast mode is on" : wasFast ? "Fast mode off (not on this model)" : undefined,
    });
  }

  /**
   * ⌘⇧F. Fast mode doubles the price of tokens, so it is only ever on for a model that has it,
   * where the title shows it: it can't be left on unseen and start billing after a model switch.
   */
  async function toggleFast() {
    const on = !fastRef.current;
    if (on && !hasFastMode(modelRef.current)) {
      await showToast({
        style: Toast.Style.Failure,
        title: `No fast mode on ${modelName(modelRef.current, modelsRef.current)}`,
        message: fastModeHint(modelsRef.current),
      });
      return;
    }
    await saveFast(on);
    await showToast({
      style: Toast.Style.Success,
      title: on ? "Fast mode on" : "Fast mode off",
      message: on ? "Faster answers, tokens cost 2×" : undefined,
    });
  }

  /** The model list belongs to the key: show the new key's models, and leave a model it can't use. */
  async function adoptModels(list: ModelInfo[]) {
    if (!list.length) return;
    storeModels(list);
    const unavailable = !list.some((m) => m.id === modelRef.current);
    if (unavailable) applyModel(defaultModel(list));
    try {
      await LocalStorage.setItem(STORE.models, JSON.stringify({ at: Date.now(), list }));
      if (unavailable) await LocalStorage.removeItem(STORE.model);
    } catch {
      /* only a cache; the list is fetched again when it's needed */
    }
  }

  // ---- API key ------------------------------------------------------------

  /** The key in use right now: the one entered with Change API Key, or else the one in Raycast's settings. */
  function currentKey(): ActiveKey {
    return resolveKey(prefs.apiKey ?? "", savedKeyRef.current);
  }

  /**
   * Reads the key saved by Change API Key when Ask Claude opens. If a different key has been typed
   * into Raycast's settings since, that one is in use now, and the saved key is deleted for good.
   */
  async function loadSavedKey(raw: string | undefined): Promise<SavedKey | null> {
    const saved = parseSavedKey(raw);
    if (!resolveKey(prefs.apiKey ?? "", saved).outdated) return saved;
    await LocalStorage.removeItem(KEY_ITEM).catch(() => {
      /* it's passed over either way, and deleted the next time Ask Claude opens */
    });
    return null;
  }

  /**
   * Change API Key: checks the new key with Anthropic and only then lets it take over, so a
   * mistyped or cancelled key never replaces one that works (the steps are in api-key.ts).
   */
  async function changeKey(input: string, signal: AbortSignal) {
    const result = await replaceApiKey(input, {
      store: LocalStorage,
      settingsKey: prefs.apiKey ?? "",
      saved: savedKeyRef.current,
      verify: fetchModels,
      signal,
    });
    if (!result.ok) return { ...result, message: redact(result.message) };
    savedKeyRef.current = result.saved; // from here on, every request uses the new key
    await adoptModels(result.verified).catch(() => {
      /* the key is replaced whatever happens to the model list */
    });
    return result;
  }

  function openChangeKey() {
    push(<ApiKeyForm current={currentKey()} onSubmit={changeKey} />);
  }

  async function showKeyProblem(title: string) {
    await showToast({
      style: Toast.Style.Failure,
      title,
      message: "Press ⌘K and choose Change API Key",
      primaryAction: {
        title: "Change API Key",
        onAction: (toast) => {
          toast.hide();
          openChangeKey();
        },
      },
    });
  }

  // ---- chat actions -------------------------------------------------------

  /**
   * After a chat's first answer, asks the fastest model for a short title (once per chat).
   * Failures are ignored: the chat keeps its question-based title.
   */
  async function maybeGenerateTitle(chatId: string) {
    if (prefs.aiTitles === false) return;
    const apiKey = currentKey().key;
    const chat = chatsRef.current.find((c) => c.id === chatId);
    if (!apiKey || !chat || chat.aiTitled || chat.messages.length !== 2) return;
    const [q, a] = chat.messages;
    if (a.error || !a.content.trim()) return;
    const fast = modelsRef.current.find((m) => m.id.includes("haiku"))?.id ?? modelRef.current;
    try {
      const title = await generateTitle(apiKey, fast, q.content || "(shared an image)", a.content);
      if (title) commit((prev) => prev.map((c) => (c.id === chatId ? { ...c, title, aiTitled: true } : c)), true);
    } catch {
      /* titles are a nicety */
    }
  }

  async function ask(text: string, targetId?: string) {
    const question = text.trim();
    const images = pendingRef.current;
    if (!question && !images.length) return;
    if (busyRef.current) {
      await showToast({ style: Toast.Style.Failure, title: "Claude is still replying", message: "Press ⌘. to stop it" });
      return;
    }
    const apiKey = currentKey().key;
    if (!apiKey) {
      await showKeyProblem("No API key");
      return;
    }

    let chat = chatsRef.current.find((c) => c.id === (targetId ?? selectedRef.current));
    if (!chat) {
      const created = emptyChat();
      commit((prev) => [created, ...prev]);
      chat = created;
    }
    const chatId = chat.id;
    const history = toApiMessages(chat.messages);
    const isFirst = chat.messages.length === 0;

    commit((prev) =>
      prev.map((c) =>
        c.id === chatId
          ? {
              ...c,
              title: isFirst ? titleFrom(question) || "Image" : c.title,
              messages: [
                ...c.messages,
                { role: "user", content: question, ...(images.length ? { images } : {}) },
                { role: "assistant", content: "" },
              ],
              updatedAt: Date.now(),
            }
          : c,
      ),
    );
    select(chatId);
    setInput("");
    setPendingImages([]);
    busyRef.current = true;
    setStreamingId(chatId);
    setExpandedId(null); // a new message jumps back to the latest turns

    const controller = new AbortController();
    abortRef.current = controller;

    const patchLast = (fn: (m: Msg) => Msg) =>
      commit((prev) =>
        prev.map((c) => {
          if (c.id !== chatId) return c;
          const msgs = [...c.messages];
          msgs[msgs.length - 1] = fn(msgs[msgs.length - 1]);
          return { ...c, messages: msgs };
        }),
      );

    // Pages Claude read or cited, once each, at most six, http(s) only.
    const addSource = (source: Source) =>
      patchLast((m) =>
        !/^https?:\/\//.test(source.url) ||
        m.sources?.some((s) => s.url === source.url) ||
        (m.sources?.length ?? 0) >= 6
          ? m
          : { ...m, sources: [...(m.sources ?? []), source] },
      );

    try {
      await runAnswer(
        apiKey,
        modelRef.current,
        withImages([...history, { role: "user", content: question, images }], imgDir),
        buildTools(prefs),
        {
          onText: (chunk) => patchLast((m) => ({ ...m, activity: undefined, content: m.content + chunk })),
          onToolStart: (kind) => patchLast((m) => ({ ...m, activity: kind })),
          onSearch: (query) => patchLast((m) => ({ ...m, searches: [...(m.searches ?? []), query] })),
          onFetch: (url) => patchLast((m) => ({ ...m, fetches: [...(m.fetches ?? []), url] })),
          onToolDone: () => patchLast((m) => ({ ...m, activity: undefined })),
          onFetched: addSource,
          onCitation: addSource,
          onStandardSpeed: (reason) => {
            showToast({
              style: Toast.Style.Failure,
              title: "Fast mode unavailable",
              message: `Sent at standard speed instead (${reason})`,
            });
          },
        },
        controller.signal,
        fastRef.current,
      );
      patchLast((m) => ({ ...m, activity: undefined }));
    } catch (err) {
      patchLast((m) => ({ ...m, activity: undefined }));
      if (controller.signal.aborted) {
        patchLast((m) => (m.content ? m : { ...m, content: "Stopped before Claude replied.", error: true }));
      } else {
        const msg = redact(err instanceof Error ? err.message : String(err));
        patchLast((m) => ({ ...m, content: `Couldn't get a response (${msg})`, error: true }));
        if (err instanceof ApiError && err.status === 401) showKeyProblem("Invalid API key");
      }
    } finally {
      busyRef.current = false;
      abortRef.current = null;
      setStreamingId(null);
      commit((prev) => prev, true);
    }
    if (isFirst) maybeGenerateTitle(chatId);
  }

  function newChat() {
    const blank = chatsRef.current.find((c) => c.messages.length === 0);
    if (blank) {
      commit((prev) => prev.map((c) => (c.id === blank.id ? { ...c, updatedAt: Date.now() } : c)));
      select(blank.id);
    } else {
      const created = emptyChat();
      commit((prev) => [created, ...prev]);
      select(created.id);
    }
    setInput("");
  }

  function deleteChat(id: string) {
    if (streamingId === id) abortRef.current?.abort();
    removeImages(imgDir, chatsRef.current.find((c) => c.id === id)?.messages.flatMap((m) => m.images ?? []) ?? []);
    commit((prev) => prev.filter((c) => c.id !== id), true);
    const remaining = [...chatsRef.current].sort((a, b) => b.updatedAt - a.updatedAt);
    if (remaining.length) select(remaining[0].id);
    else newChat();
  }

  async function deleteAll() {
    const ok = await confirmAlert({
      title: "Delete all chats?",
      message: "This can't be undone.",
      primaryAction: { title: "Delete All", style: Alert.ActionStyle.Destructive },
    });
    if (!ok) return;
    abortRef.current?.abort();
    pruneImages(imgDir, new Set(pendingRef.current));
    const created = emptyChat();
    commit(() => [created], true);
    select(created.id);
  }

  // ---- images -------------------------------------------------------------

  /**
   * ⌘V: attaches the clipboard's image (a screenshot, a copied picture or image file). Anything
   * else is pasted into the bar as text, as ⌘V normally would.
   */
  async function paste() {
    const { text, file, html } = await Clipboard.read();
    let source = file ? clipboardPath(file) : "";
    if (source && !sniffImage(source)) source = "";
    let temp = "";
    // "Copy Image" in a browser can put the picture next to some text or HTML; look for it then too.
    if (!source && (!text.trim() || /^image\b/i.test(text.trim()) || /<img\b/i.test(html ?? ""))) {
      // Raw image data Raycast didn't hand over as a file: ask macOS for it.
      temp = join(tmpdir(), `ask-claude-clipboard-${Date.now()}.png`);
      if (await saveClipboardImage(temp)) source = temp;
    }
    if (!source) {
      if (temp) rmSync(temp, { force: true });
      if (text) setInput((prev) => prev + text);
      else await showToast({ style: Toast.Style.Failure, title: "Nothing to paste" });
      return;
    }
    setAttaching(true);
    try {
      const name = await prepareImage(source, imgDir, newId());
      setPendingImages([...pendingRef.current, name]);
    } catch (err) {
      await showToast({ style: Toast.Style.Failure, title: "Couldn't attach the image", message: err instanceof Error ? err.message : String(err) });
    } finally {
      setAttaching(false);
      if (temp) rmSync(temp, { force: true });
    }
  }

  /** Removes one attached image (by file name), or all of them. */
  function removeImage(which: string | "all") {
    const removed = which === "all" ? pendingRef.current : pendingRef.current.filter((name) => name === which);
    removeImages(imgDir, removed);
    setPendingImages(pendingRef.current.filter((name) => !removed.includes(name)));
  }

  // ---- updates ------------------------------------------------------------

  /** Shows the number of waiting updates in the actions and next to Ask Claude in root search. */
  function showUpdateCount(count: number) {
    setUpdateCount(count);
    updateCommandMetadata({ subtitle: count > 0 ? `${count} ${count === 1 ? "update" : "updates"} available` : null }).catch(() => {
      /* cosmetic */
    });
  }

  function openUpdates() {
    push(<UpdateView folder={folder} onCount={showUpdateCount} />);
  }

  /** Checks GitHub for a newer version in the background, at most once an hour. Never shows errors. */
  async function checkForUpdatesQuietly() {
    if (prefs.updateCheck === false) return showUpdateCount(0);
    const dir = environment.supportPath;
    const run = readRun(dir);
    if (run?.state === "running") return; // the update itself is using the folder
    const fresh = freshUpdateCount(dir, folder);
    if (fresh !== null) return setUpdateCount(fresh);
    try {
      if (!existsSync(join(folder, "package.json")) || !isRepo(folder)) return showUpdateCount(0);
      const status = await checkForUpdates(folder, await findTools());
      recordUpdateCheck(dir, status);
      showUpdateCount(status.commits.length);
    } catch {
      /* offline, or git isn't set up: try again next time */
    }
  }

  /** Raycast restarts Ask Claude when an update's new build loads; pick the update screen back up. */
  function resumeUpdate(): boolean {
    const dir = environment.supportPath;
    const saved = readRun(dir);
    if (!saved) return false;
    const run = settleInterrupted(saved);
    if (run !== saved) saveRun(dir, run);
    if (!shouldOpenOnLaunch(run)) return false;
    openUpdates();
    return true;
  }

  // ---- launch -------------------------------------------------------------

  useEffect(() => {
    if (launchedRef.current) return; // guards against a double mount in dev mode
    launchedRef.current = true;

    (async () => {
      const [rawChats, savedModel, rawKey, savedFast] = await Promise.all([
        LocalStorage.getItem<string>(STORE.chats),
        LocalStorage.getItem<string>(STORE.model),
        LocalStorage.getItem<string>(KEY_ITEM),
        LocalStorage.getItem<string>(STORE.fast),
      ]);
      savedKeyRef.current = await loadSavedKey(rawKey); // before anything below can send a request
      const saved = loadSavedChats(rawChats);
      pruneImages(imgDir, new Set(saved.flatMap((c) => c.messages.flatMap((m) => m.images ?? []))), keepImageDays(prefs));
      const fresh = emptyChat();
      commit(() => [fresh, ...saved]);
      select(fresh.id);
      if (savedModel) applyModel(savedModel);
      if (savedFast) {
        // Fast mode is as it was left, unless the model it was left on doesn't have one (any more).
        saveFast(hasFastMode(modelRef.current)).catch(() => {
          /* it's set for this session either way */
        });
      }
      setLoaded(true);

      if (!resumeUpdate()) checkForUpdatesQuietly();

      if (initialText) ask(initialText);

      const list = await loadModels();
      if (!savedModel && list?.length) applyModel(defaultModel(list));
    })();
  }, []);

  function onSearchTextChange(text: string) {
    // Raycast may copy the root-search text into this bar on launch; that text was already sent.
    if (echoRef.current && text === echoRef.current) {
      echoRef.current = "";
      setInput(" ");
      setTimeout(() => setInput(""), 0);
      return;
    }
    echoRef.current = "";
    setInput(text);
  }

  // ---- render -------------------------------------------------------------

  const currentModel = fast ? `${modelName(model, models)} · Fast` : modelName(model, models);
  const markUrl = `file://${encodeURI(`${environment.assetsPath}/thread-icon.png`)}`;
  const sorted = [...chats].sort((a, b) => b.updatedAt - a.updatedAt);
  const selected = chats.find((c) => c.id === selectedId);
  const placeholder = pending.length
    ? `Ask about the ${pending.length === 1 ? "image" : "images"}…`
    : selected && selected.messages.length > 0
      ? "Reply to Claude…"
      : "Ask Claude anything…";

  const actionsFor = (chat: Chat) => {
    const lastAnswer = [...chat.messages].reverse().find((m) => m.role === "assistant" && !m.error && m.content);
    const hasMessages = chat.messages.length > 0;
    const isOpen = chat.id === selectedId;

    const copyLastAnswer = lastAnswer ? (
      <Action.CopyToClipboard
        title="Copy Last Answer"
        content={lastAnswer.content}
        shortcut={{ modifiers: ["cmd"], key: "return" }}
      />
    ) : null;

    const modelMenu = (
      <ActionPanel.Submenu title="Change Model" icon={Icon.Stars} shortcut={{ modifiers: ["cmd"], key: "p" }}>
        {models.length > 0 ? (
          models.map((m) => (
            <Action
              key={m.id}
              title={m.name}
              icon={m.id === model ? Icon.CheckCircle : Icon.Circle}
              onAction={() => switchModel(m.id)}
            />
          ))
        ) : (
          <Action title="Load Models" icon={Icon.ArrowClockwise} onAction={() => loadModels(true)} />
        )}
      </ActionPanel.Submenu>
    );

    // The first action is what Enter runs. Raycast's ⌘1–9 first selects (opens) a chat and then
    // runs that same action, so it must never copy or close: on the open chat it is Send, which
    // does nothing while the bar is empty. On any other chat it just opens it.
    const primary: "send" | "open" = input.trim() || isOpen ? "send" : "open";

    const updateAction = (
      <Action
        title={updateCount > 0 ? `Update Ask Claude · ${updateCount} new` : "Check for Updates"}
        icon={updateCount > 0 ? { source: Icon.Download, tintColor: "#D97757" } : Icon.ArrowClockwise}
        shortcut={{ modifiers: ["cmd"], key: "u" }}
        onAction={openUpdates}
      />
    );

    return (
      <ActionPanel>
        <ActionPanel.Section>
          {primary === "send" ? (
            <Action
              title={hasMessages ? "Send Reply" : "Send"}
              icon={Icon.ArrowRight}
              onAction={() => ask(input, chat.id)}
            />
          ) : (
            <Action title="Open Chat" icon={Icon.Message} onAction={() => select(chat.id)} />
          )}
          {copyLastAnswer}
          {streamingId && (
            <Action
              title="Stop Response"
              icon={Icon.Stop}
              shortcut={{ modifiers: ["cmd"], key: "." }}
              onAction={() => abortRef.current?.abort()}
            />
          )}
          <Action title="New Chat" icon={Icon.Plus} shortcut={{ modifiers: ["cmd"], key: "n" }} onAction={newChat} />
          <Action title="Paste Image" icon={Icon.Image} shortcut={{ modifiers: ["cmd"], key: "v" }} onAction={paste} />
          {pending.length === 1 && (
            <Action
              title="Remove Image"
              icon={Icon.XMarkCircle}
              shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}
              onAction={() => removeImage(pending[0])}
            />
          )}
          {pending.length > 1 && (
            <ActionPanel.Submenu title="Remove Image" icon={Icon.XMarkCircle} shortcut={{ modifiers: ["cmd", "shift"], key: "delete" }}>
              <Action title="All Images" icon={Icon.Trash} onAction={() => removeImage("all")} />
              {pending.map((name, i) => (
                <Action
                  key={name}
                  title={`Image ${i + 1}`}
                  icon={{ source: join(imgDir, name), fallback: Icon.Image }}
                  onAction={() => removeImage(name)}
                />
              ))}
            </ActionPanel.Submenu>
          )}
          {updateCount > 0 ? updateAction : null}
        </ActionPanel.Section>

        <ActionPanel.Section title={`Model · ${currentModel}`}>
          {modelMenu}
          <Action
            title={fast ? "Turn Off Fast Mode" : "Turn On Fast Mode"}
            icon={fast ? Icon.BoltDisabled : Icon.Bolt}
            shortcut={{ modifiers: ["cmd", "shift"], key: "f" }}
            onAction={toggleFast}
          />
          <Action title="Refresh Model List" icon={Icon.ArrowClockwise} onAction={() => loadModels(true)} />
        </ActionPanel.Section>

        <ActionPanel.Section>
          {(expandedId === chat.id || firstVisibleIndex(chat.messages) > 0) && (
            <Action
              title={expandedId === chat.id ? "Show Latest Only" : "Show Full Conversation"}
              icon={expandedId === chat.id ? Icon.ArrowDown : Icon.ArrowUp}
              shortcut={{ modifiers: ["cmd"], key: "e" }}
              onAction={() => setExpandedId(expandedId === chat.id ? null : chat.id)}
            />
          )}
          {hasMessages && (
            <Action.CopyToClipboard
              title="Copy Conversation"
              content={plainTranscript(chat)}
              shortcut={{ modifiers: ["cmd", "opt"], key: "c" }}
            />
          )}
          {hasMessages && (
            <Action
              title="Delete Chat"
              icon={Icon.Trash}
              style={Action.Style.Destructive}
              shortcut={{ modifiers: ["ctrl"], key: "x" }}
              onAction={() => deleteChat(chat.id)}
            />
          )}
          <Action
            title="Delete All Chats"
            icon={Icon.Trash}
            style={Action.Style.Destructive}
            shortcut={{ modifiers: ["ctrl", "shift"], key: "x" }}
            onAction={deleteAll}
          />
        </ActionPanel.Section>

        <ActionPanel.Section>
          {updateCount > 0 ? null : updateAction}
          <Action title="Change API Key" icon={Icon.Key} onAction={openChangeKey} />
        </ActionPanel.Section>
      </ActionPanel>
    );
  };

  return (
    <List
      isLoading={!loaded || streamingId !== null || attaching}
      filtering={false}
      searchText={input}
      onSearchTextChange={onSearchTextChange}
      searchBarPlaceholder={placeholder}
      isShowingDetail
      selectedItemId={selectedId}
      onSelectionChange={(id: string | null) => select(id ?? undefined)}
      navigationTitle={`Ask Claude · ${currentModel}`}
    >
      {sorted.map((chat) => (
        <List.Item
          key={chat.id}
          id={chat.id}
          title={chat.title}
          icon={
            chat.id === streamingId
              ? chat.messages[chat.messages.length - 1]?.activity === "search"
                ? Icon.MagnifyingGlass
                : chat.messages[chat.messages.length - 1]?.activity === "fetch"
                  ? Icon.Globe
                  : Icon.CircleProgress
              : chat.messages.length
                ? Icon.Message
                : Icon.Plus
          }
          detail={
            <List.Item.Detail
              markdown={transcript(chat, currentModel, markUrl, expandedId === chat.id, {
                dir: imgDir,
                pending: chat.id === selectedId ? pending : [],
              })}
            />
          }
          actions={actionsFor(chat)}
        />
      ))}
    </List>
  );
}
