import { Action, ActionPanel, Form, Icon, Toast, showToast, useNavigation } from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import { ActiveKey, ReplaceResult, keyHint, keyProblem, normalizeKey } from "./api-key";

const CONSOLE_KEYS_URL = "https://platform.claude.com/settings/keys";

/** Which key is in use and where it was entered, without showing the key. */
function describeCurrent(current: ActiveKey): string {
  if (!current.key) return "None yet";
  if (current.source === "settings") return `${keyHint(current.key)} · from Raycast's settings`;
  const day = current.savedAt
    ? ` on ${new Date(current.savedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`
    : "";
  return `${keyHint(current.key)} · entered here${day}`;
}

/**
 * The Change API Key screen, opened from Ask Claude's actions. The key is typed into a hidden
 * field and handed to `onSubmit`, which checks it with Anthropic and only then lets it take over;
 * until that reports success, the key in use stays the same. Leaving the screen cancels the check.
 */
export function ApiKeyForm({
  current,
  onSubmit,
}: {
  current: ActiveKey;
  onSubmit: (input: string, signal: AbortSignal) => Promise<ReplaceResult<unknown>>;
}) {
  const { pop } = useNavigation();
  const [error, setError] = useState<string | undefined>();
  const [checking, setChecking] = useState(false);
  const openRef = useRef(true);
  const checkRef = useRef<AbortController | null>(null);

  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
      checkRef.current?.abort();
    };
  }, []);

  async function submit(values: { apiKey?: string }) {
    if (checkRef.current) return false; // a check is already running
    const input = values.apiKey ?? "";
    const key = normalizeKey(input);
    const problem = keyProblem(key) ?? (key === current.key ? "That's the key already in use" : undefined);
    if (problem) {
      setError(problem);
      return false;
    }

    const controller = new AbortController();
    checkRef.current = controller;
    setChecking(true);
    try {
      return await check(input, key, controller.signal);
    } finally {
      checkRef.current = null;
      if (openRef.current) setChecking(false);
    }
  }

  /** Has the key checked and says how it went. True only once the new key is the one in use. */
  async function check(input: string, key: string, signal: AbortSignal): Promise<boolean> {
    const toast = await showToast({ style: Toast.Style.Animated, title: "Checking the key with Anthropic…" });
    const notReplaced = (why: string) => {
      toast.style = Toast.Style.Failure;
      toast.title = "API key not replaced";
      toast.message = current.key ? `${why}. Your current key is still in use.` : why;
      return false;
    };
    try {
      const result = await onSubmit(input, signal);
      if (result.ok) {
        toast.style = Toast.Style.Success;
        toast.title = "API key replaced";
        toast.message = `Now using ${keyHint(key)}`;
        if (openRef.current) pop();
        return true;
      }
      if (result.reason === "cancelled") {
        await toast.hide();
        return false;
      }
      // Only a problem with the key itself is marked on the field; the rest may work on a retry.
      if (openRef.current && result.reason !== "unchecked" && result.reason !== "unsaved") setError(result.message);
      return notReplaced(result.message);
    } catch {
      return notReplaced("Something went wrong");
    }
  }

  return (
    <Form
      navigationTitle="Change API Key"
      isLoading={checking}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Replace API Key" icon={Icon.Key} onSubmit={submit} />
          <Action.OpenInBrowser title="Open Claude Console" url={CONSOLE_KEYS_URL} />
        </ActionPanel>
      }
    >
      <Form.Description title="Current Key" text={describeCurrent(current)} />
      <Form.PasswordField
        id="apiKey"
        title="New Key"
        placeholder="sk-ant-…"
        info="Create one at platform.claude.com → API keys."
        error={error}
        onChange={() => setError(undefined)}
        autoFocus
      />
      <Form.Description
        text={
          "The new key is checked with Anthropic before anything changes. If it isn't accepted, " +
          (current.key ? "your current key stays in use." : "nothing is saved.")
        }
      />
      <Form.Description
        text={
          "Raycast keeps it encrypted on this Mac, and it's only ever sent to api.anthropic.com. " +
          "Replacing a key here doesn't cancel the old one: delete that in the Claude Console if you no longer use it."
        }
      />
    </Form>
  );
}
