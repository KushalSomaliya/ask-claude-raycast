/**
 * Talking to Anthropic's API: what every command needs, whatever it asks Claude for.
 * No Raycast imports, so it can be tested with plain Node.
 *
 * The key lives only in Raycast's encrypted database: its password preference, or its local
 * storage once the key has been replaced with Change API Key (see api-key.ts). It is never in
 * this extension's files, and is only ever sent to api.anthropic.com.
 */

/** `efforts` are the effort levels the model takes, lowest first; empty if it has none. */
export type ModelInfo = { id: string; name: string; efforts?: string[] };

/** Every effort level there is, lowest first, with the names to show for them. */
export const EFFORTS: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra High", max: "Max" };

/** Only used until the live model list has been loaded once. */
export const FALLBACK_MODEL = "claude-haiku-5-5";

/** Where the list of models the key can use is kept in Raycast's local storage, as { at, list }. */
export const MODELS_ITEM = "models";
const MODELS_TTL_MS = 24 * 60 * 60 * 1000; // refresh the model list once a day

/** Whether a saved model list can still be used. One saved before effort levels were kept can't. */
export function isFresh(saved: { at: number; list: ModelInfo[] }): boolean {
  return Date.now() - saved.at < MODELS_TTL_MS && saved.list.every((m) => m.efforts);
}

export const headers = (apiKey: string) => ({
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

export async function apiError(res: Response): Promise<ApiError> {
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
  type Raw = { id: string; display_name?: string; capabilities?: { effort?: Record<string, { supported?: boolean } | boolean> } };
  const json = (await res.json()) as { data?: Raw[] };
  return (json.data ?? []).map((m) => {
    const levels = m.capabilities?.effort;
    const takes = (level: string) => {
      const entry = levels?.[level];
      return typeof entry === "object" && entry?.supported === true;
    };
    // Without that information, assume the usual levels: a model that refuses one is asked again without it.
    const efforts = levels ? Object.keys(EFFORTS).filter(takes) : ["low", "medium", "high"];
    return { id: m.id, name: m.display_name || fallbackModelName(m.id), efforts };
  });
}

function fallbackModelName(id: string): string {
  const [family, ...ver] = id.replace(/^claude-/, "").split("-");
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${ver.join(".")}`.trim();
}

export function modelName(id: string, models: ModelInfo[]): string {
  return models.find((m) => m.id === id)?.name ?? fallbackModelName(id);
}
