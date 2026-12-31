/** The model and effort level for Fix Spelling, kept apart from the ones chats use. */
import { Action, ActionPanel, Icon, LocalStorage } from "@raycast/api";
import { useEffect, useState } from "react";
import { EFFORTS, ModelInfo, modelName } from "./anthropic";
import { SPELLING_EFFORT_ITEM, SPELLING_MODEL_ITEM, fastestModel, spellingEffort, spellingModel } from "./spelling";

/**
 * Both menus, for an action panel. `onChange` is told what's in use after a change, once it's saved.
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
  const levels = models.find((m) => m.id === model)?.efforts ?? [];

  async function choose(item: string, value: string | undefined) {
    if (value) await LocalStorage.setItem(item, value);
    else await LocalStorage.removeItem(item);
    const nextModel = item === SPELLING_MODEL_ITEM ? spellingModel(value, models) : model;
    const nextEffort = spellingEffort(item === SPELLING_EFFORT_ITEM ? value : chosenEffort, nextModel, models);
    if (item === SPELLING_MODEL_ITEM) setChosenModel(value);
    else setChosenEffort(value);
    onChange(settingsText(nextModel, nextEffort, models));
  }

  const option = (title: string, on: boolean, item: string, value?: string) => (
    <Action
      key={value ?? "automatic"}
      title={title}
      icon={on ? Icon.CheckCircle : Icon.Circle}
      onAction={() => choose(item, value)}
    />
  );

  return (
    <ActionPanel.Section title={`Fix Spelling · ${settingsText(model, effort, models)}`}>
      <ActionPanel.Submenu title="Spelling Model" icon={Icon.Bolt} shortcut={{ modifiers: ["cmd", "shift"], key: "p" }}>
        {option(`Fastest · ${modelName(fastestModel(models), models)}`, model !== chosenModel, SPELLING_MODEL_ITEM)}
        <ActionPanel.Section>
          {models.map((m) => option(m.name, m.id === chosenModel, SPELLING_MODEL_ITEM, m.id))}
        </ActionPanel.Section>
      </ActionPanel.Submenu>
      <ActionPanel.Submenu title="Spelling Effort" icon={Icon.Gauge} shortcut={{ modifiers: ["cmd", "shift"], key: "e" }}>
        {option("Fastest · Thinks as Little as Possible", !effort, SPELLING_EFFORT_ITEM)}
        <ActionPanel.Section title={levels.length ? undefined : `${modelName(model, models)} has no effort levels`}>
          {levels.map((level) => option(EFFORTS[level], level === effort, SPELLING_EFFORT_ITEM, level))}
        </ActionPanel.Section>
      </ActionPanel.Submenu>
    </ActionPanel.Section>
  );
}

/** "Claude Haiku 5.5", or "Claude Haiku 5.5, High Effort" when a level was picked. */
export function settingsText(model: string, effort: string | undefined, models: ModelInfo[]): string {
  return modelName(model, models) + (effort ? `, ${EFFORTS[effort] ?? effort} Effort` : "");
}
