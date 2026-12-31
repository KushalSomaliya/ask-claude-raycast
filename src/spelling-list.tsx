/**
 * The spellings to choose from when Fix Spelling isn't sure, or when its hotkey was pressed again
 * for others. Enter puts one in place; Esc leaves the text alone.
 */
import {
  Action,
  ActionPanel,
  Icon,
  List,
  LocalStorage,
  PopToRootType,
  closeMainWindow,
  getPreferenceValues,
  showHUD,
} from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import { ModelInfo } from "./anthropic";
import { currentMac } from "./mac";
import { Suggestion, checkSpelling, listModels, problemText } from "./spelling";
import { settingsText, useSpellingSettings } from "./spelling-settings";
import { outcomeText } from "./spelling-text";
import { Target, replaceTarget } from "./target";

/** What Fix Spelling hands over when it opens this. */
export type SpellingContext = { suggestion: Suggestion; target: Target };

/** Longer than this doesn't fit on a row, so the whole text shows beside the list. */
const ROW_CHARS = 60;

/** Shows text as it is, though Raycast's detail pane reads Markdown. */
const asMarkdown = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|<>~&$]/g, "\\$&").replace(/\n/g, "  \n");

export function SpellingList({ suggestion: first, target }: SpellingContext) {
  const settingsKey = getPreferenceValues<{ apiKey?: string }>().apiKey ?? "";
  const [suggestion, setSuggestion] = useState<Suggestion | undefined>(first);
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(false);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    listModels(LocalStorage, settingsKey).then(setModels);
    return () => abortRef.current?.abort();
  }, []);

  async function check() {
    abortRef.current?.abort();
    const { signal } = (abortRef.current = new AbortController());
    setLoading(true);
    setProblem("");
    try {
      const found = await checkSpelling(target, { store: LocalStorage, settingsKey, choices: true, signal });
      if (!signal.aborted) setSuggestion(found);
    } catch (err) {
      if (signal.aborted) return;
      setSuggestion(undefined);
      setProblem(problemText(err));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  async function replace(option: string) {
    await closeMainWindow({ popToRootType: PopToRootType.Suspended }); // closing this for good would stop it here
    let done: string;
    try {
      const mac = await currentMac();
      await mac.wait(150); // the app needs the keyboard back
      done = outcomeText(await replaceTarget(mac, target, option), target.text, option);
    } catch (err) {
      done = problemText(err);
    }
    await showHUD(done, { popToRootType: PopToRootType.Immediate });
  }

  const settings = useSpellingSettings(models, check); // the same text again, so the two can be compared
  const more = (
    <>
      <ActionPanel.Section>
        <Action
          title={suggestion ? "Get More Suggestions" : "Try Again"}
          icon={Icon.ArrowClockwise}
          shortcut={{ modifiers: ["cmd"], key: "r" }}
          onAction={check}
        />
      </ActionPanel.Section>
      {settings}
    </>
  );

  const options = suggestion?.options ?? [];
  const long = options.some((o) => o.trim().length > ROW_CHARS || o.trim().includes("\n"));
  const word = target.text.trim();
  const heading = word.length > ROW_CHARS ? "Did you mean" : `Instead of “${word}”`;
  const answeredBy =
    suggestion && `${settingsText(suggestion.model, suggestion.effort, models)} · ${(suggestion.ms / 1000).toFixed(1)} s`;

  return (
    <List
      navigationTitle="Fix Spelling"
      isLoading={loading}
      isShowingDetail={long}
      searchBarPlaceholder="Enter replaces your text, Esc leaves it"
    >
      {options.length > 0 ? (
        <List.Section title={heading} subtitle={answeredBy}>
          {options.map((option, i) => (
            <List.Item
              key={option}
              title={option.replace(/\s+/g, " ").trim()}
              icon={i === 0 ? Icon.CheckCircle : Icon.Circle}
              detail={long ? <List.Item.Detail markdown={asMarkdown(option.trim())} /> : undefined}
              actions={
                <ActionPanel>
                  <Action title="Replace" icon={Icon.Pencil} onAction={() => replace(option)} />
                  <Action.CopyToClipboard content={option.trim()} />
                  {more}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : (
        <List.EmptyView
          icon={loading ? Icon.CircleProgress : problem ? Icon.ExclamationMark : Icon.CheckCircle}
          title={loading ? "Checking spelling…" : problem || "No other spellings"}
          description={loading ? undefined : answeredBy}
          actions={<ActionPanel>{more}</ActionPanel>}
        />
      )}
    </List>
  );
}
