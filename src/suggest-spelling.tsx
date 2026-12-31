/**
 * Suggest Spelling: spellings for the selected text to choose from; Enter puts one in place.
 * Fix Spelling opens this when it isn't sure, handing over what it found.
 */
import {
  Action,
  ActionPanel,
  Icon,
  LaunchProps,
  List,
  LocalStorage,
  getPreferenceValues,
  getSelectedText,
} from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import { ModelInfo, modelName } from "./anthropic";
import { SPELLING_MODEL_ITEM, Suggestion, checkSpelling, listModels, problemText } from "./spelling";
import { SpellingModelMenu } from "./spelling-model-menu";

/** Longer than this doesn't fit on a row, so the whole text shows beside the list. */
const ROW_CHARS = 60;

/** Shows text as it is, though Raycast's detail pane reads Markdown. */
const asMarkdown = (text: string) => text.replace(/[\\`*_{}[\]()#+\-.!|<>~&$]/g, "\\$&").replace(/\n/g, "  \n");

export default function Command(props: LaunchProps<{ launchContext?: { suggestion?: Suggestion } }>) {
  const handedOver = props.launchContext?.suggestion;
  const settingsKey = getPreferenceValues<{ apiKey?: string }>().apiKey ?? "";

  const [suggestion, setSuggestion] = useState<Suggestion | undefined>(handedOver);
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(!handedOver);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [chosen, setChosen] = useState<string | undefined>();

  const originalRef = useRef(handedOver?.original ?? "");
  const abortRef = useRef<AbortController | null>(null);

  async function check() {
    abortRef.current?.abort();
    const abort = (abortRef.current = new AbortController());
    setLoading(true);
    setProblem("");
    try {
      originalRef.current ||= await getSelectedText().catch(() => "");
      const found = await checkSpelling(originalRef.current, {
        store: LocalStorage,
        settingsKey,
        choices: true,
        signal: abort.signal,
      });
      if (!abort.signal.aborted) setSuggestion(found);
    } catch (err) {
      if (abort.signal.aborted) return;
      setSuggestion(undefined);
      setProblem(problemText(err));
    } finally {
      if (!abort.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    if (!handedOver) check();
    LocalStorage.getItem<string>(SPELLING_MODEL_ITEM).then(setChosen);
    listModels(LocalStorage, settingsKey).then(setModels);
    return () => abortRef.current?.abort();
  }, []);

  async function chooseModel(id: string | undefined) {
    setChosen(id);
    if (id) await LocalStorage.setItem(SPELLING_MODEL_ITEM, id);
    else await LocalStorage.removeItem(SPELLING_MODEL_ITEM);
    await check(); // the same text again, so the two can be compared
  }

  const more = (
    <ActionPanel.Section>
      <Action
        title={suggestion ? "Get More Suggestions" : "Try Again"}
        icon={Icon.ArrowClockwise}
        shortcut={{ modifiers: ["cmd"], key: "r" }}
        onAction={check}
      />
      <SpellingModelMenu
        title="Change Spelling Model"
        models={models}
        chosen={chosen}
        shortcut={{ modifiers: ["cmd"], key: "p" }}
        onChoose={chooseModel}
      />
    </ActionPanel.Section>
  );

  const options = suggestion?.options ?? [];
  const long = options.some((o) => o.trim().length > ROW_CHARS || o.trim().includes("\n"));
  const heading = suggestion?.verdict === "correct" ? "Already spelled right. Did you mean" : "Did you mean";
  const timing = suggestion && `${modelName(suggestion.model, models)} · ${(suggestion.ms / 1000).toFixed(1)} s`;

  return (
    <List isLoading={loading} isShowingDetail={long} searchBarPlaceholder="Enter replaces your text, Esc leaves it">
      {options.length > 0 ? (
        <List.Section title={heading} subtitle={timing}>
          {options.map((option, i) => (
            <List.Item
              key={option}
              title={option.replace(/\s+/g, " ").trim()}
              icon={i === 0 ? Icon.CheckCircle : Icon.Circle}
              detail={long ? <List.Item.Detail markdown={asMarkdown(option.trim())} /> : undefined}
              actions={
                <ActionPanel>
                  <Action.Paste title="Replace Selected Text" content={option} />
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
          title={loading ? "Checking spelling…" : problem || "Spelling looks right"}
          description={!loading && suggestion ? timing : undefined}
          actions={<ActionPanel>{more}</ActionPanel>}
        />
      )}
    </List>
  );
}
