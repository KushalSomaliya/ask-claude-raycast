import { Action, ActionPanel, Icon, Keyboard } from "@raycast/api";
import { ModelInfo, modelName } from "./anthropic";
import { fastestModel, spellingModel } from "./spelling";

/** Picks the model for spelling only; chats keep their own. `chosen` is undefined on Automatic. */
export function SpellingModelMenu(props: {
  title: string;
  models: ModelInfo[];
  chosen: string | undefined;
  shortcut?: Keyboard.Shortcut;
  onChoose: (id: string | undefined) => void;
}) {
  const { title, models, chosen, shortcut, onChoose } = props;
  const pinned = chosen && spellingModel(chosen, models) === chosen ? chosen : undefined; // still available
  const mark = (on: boolean) => (on ? Icon.CheckCircle : Icon.Circle);
  return (
    <ActionPanel.Submenu title={title} icon={Icon.Bolt} shortcut={shortcut}>
      <Action
        title={`Automatic (Fastest) · ${modelName(fastestModel(models), models)}`}
        icon={mark(!pinned)}
        onAction={() => onChoose(undefined)}
      />
      <ActionPanel.Section>
        {models.map((m) => (
          <Action key={m.id} title={m.name} icon={mark(m.id === pinned)} onAction={() => onChoose(m.id)} />
        ))}
      </ActionPanel.Section>
    </ActionPanel.Submenu>
  );
}
