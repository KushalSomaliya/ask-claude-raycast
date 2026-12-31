/** Fits some text on the one line Raycast shows when it's done. */
export function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 30 ? `${line.slice(0, 29)}…` : line;
}

/** What happened to a fix, in one line. */
export function outcomeText(outcome: "replaced" | "copied", original: string, fixed: string): string {
  if (outcome === "copied") return `Couldn't replace it there. ⌘V pastes the fix: ${short(fixed)}`;
  return original.trim().length > 30 ? "Spelling fixed" : `${short(original)} → ${short(fixed)}`;
}
