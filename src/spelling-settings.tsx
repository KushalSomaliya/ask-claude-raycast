/** The model and effort level for Fix Spelling, kept apart from the ones chats use. */
import { Action, ActionPanel, Icon, LocalStorage } from "@raycast/api";
import { useEffect, useState } from "react";
import { EFFORTS, ModelInfo, modelName } from "./anthropic";
import { SPELLING_EFFORT_ITEM, SPELLING_MODEL_ITEM, canSkipThinking, fastestModel, spellingEffort, spellingModel } from "./spelling";

const save = (item: string, value: string | undefined) =>
  value ? LocalStorage.setItem(item, value) : LocalStorage.removeItem(item);

/**
 * One menu for both, for an action panel: picking a model opens its effort levels, and picking a
 * level sets the two together. `onChange` is told what's in use after that, once it's saved.
 */
export function useSpellingSettings(models: ModelInfo[], onChange: (now: string) => void) {
  const [chosenModel, setChosenModel] = useState<string | undefined>();
  const [chosenEffort, setChosenEffort] = useState<string | undefined>();

  useEffect(() => {
    LocalStorage.getItem<string>(SPELLING_MODEL_ITEM).then(setChosenModel);
    LocalStorage.getItem<string>(SPELLING_EFFORT_ITEM).then(setChosenEffort);
  }, []);

  const model = spellingModel(chosenModel, models);
  const effort = spellingEffort(chosenEffort, model, models);
  const automatic = model !== chosenModel && !effort;

  async function choose(nextModel?: string, nextEffort?: string) {
    await Promise.all([save(SPELLING_MODEL_ITEM, nextModel), save(SPELLING_EFFORT_ITEM, nextEffort)]);
    setChosenModel(nextModel);
    setChosenEffort(nextEffort);
    onChange(settingsText(spellingModel(nextModel, models), nextEffort, models));
  }

  const mark = (on: boolean) => (on ? Icon.CheckCircle : Icon.Circle);

  const choice = ({ id, name, efforts = [] }: ModelInfo) => {
    const inUse = id === model && !automatic;
    // Nothing to pick between, so choosing the model is all there is to it.
    if (!efforts.length) return <Action key={id} title={name} icon={mark(inUse)} onAction={() => choose(id)} />;
    const now = effort ?? (canSkipThinking(id) ? undefined : "low"); // what it runs at with no level picked
    return (
      <ActionPanel.Submenu key={id} title={name} icon={mark(inUse)}>
        {canSkipThinking(id) && (
          <Action title="No Thinking · Fastest" icon={mark(inUse && !now)} onAction={() => choose(id)} />
        )}
        {efforts.map((level) => (
          <Action
            key={level}
            title={`${EFFORTS[level] ?? level} Effort`}
            icon={mark(inUse && level === now)}
            onAction={() => choose(id, level)}
          />
        ))}
      </ActionPanel.Submenu>
    );
  };

  return (
    <ActionPanel.Section title={`Fix Spelling · ${settingsText(model, effort, models)}`}>
      <ActionPanel.Submenu title="Spelling Model" icon={Icon.Bolt} shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}>
        <Action
          title={`Fastest · ${modelName(fastestModel(models), models)}`}
          icon={mark(automatic)}
          onAction={() => choose()}
        />
        <ActionPanel.Section title="Model, Then Effort">{models.map(choice)}</ActionPanel.Section>
      </ActionPanel.Submenu>
    </ActionPanel.Section>
  );
}

/** "Claude Haiku 5.5", or "Claude Haiku 5.5, High Effort" when a level was picked. */
export function settingsText(model: string, effort: string | undefined, models: ModelInfo[]): string {
  return modelName(model, models) + (effort ? `, ${EFFORTS[effort] ?? effort} Effort` : "");
}
