/**
 * Talking to Anthropic's API: what every command needs, whatever it asks Claude for.
 * No Raycast imports, so it can be tested with plain Node.
 *
 * The key lives only in Raycast's encrypted database: its password preference, or its local
 * storage once the key has been replaced with Change API Key (see api-key.ts). It is never in
 * this extension's files, and is only ever sent to api.anthropic.com.
 */

export type ModelInfo = { id: string; name: string };

/** Only used until the live model list has been loaded once. */
export const FALLBACK_MODEL = "claude-haiku-5-5";

/** Where the list of models the key can use is kept in Raycast's local storage, as { at, list }. */
export const MODELS_ITEM = "models";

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
  const json = (await res.json()) as { data?: { id: string; display_name?: string }[] };
  return (json.data ?? []).map((m) => ({ id: m.id, name: m.display_name || fallbackModelName(m.id) }));
}

function fallbackModelName(id: string): string {
  const [family, ...ver] = id.replace(/^claude-/, "").split("-");
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${ver.join(".")}`.trim();
}

export function modelName(id: string, models: ModelInfo[]): string {
  return models.find((m) => m.id === id)?.name ?? fallbackModelName(id);
}
