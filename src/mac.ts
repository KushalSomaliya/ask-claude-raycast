/**
 * The Mac side of Fix Spelling: Raycast's calls for reading and pasting text, plus the small
 * helper that reads text at the cursor (assets/text-at-cursor.m), built the first time it's needed.
 */
import { Clipboard, closeMainWindow, environment, getFrontmostApplication, getSelectedText } from "@raycast/api";
import { execFile } from "child_process";
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "fs";
import { join } from "path";
import { Mac } from "./target";

const HELPER = "text-at-cursor";

/** What came of running a program: what it printed, or why it failed. */
type Outcome = { output: string; failure?: string };

function run(cmd: string, args: string[], timeout: number): Promise<Outcome> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ output: stdout });
      const { signal, code } = err as { signal?: string | null; code?: unknown };
      resolve({ output: "", failure: stderr?.trim() || (signal ? `stopped by ${signal}` : `failed with ${code ?? err.message}`) });
    });
  });
}

/** The line of a program's complaints that says what's wrong, without the path in front of it. */
function mainLine(failure: string): string {
  const lines = failure.split("\n").map((line) => line.trim()).filter(Boolean);
  const line = lines.find((l) => /error:|undefined symbol/i.test(l)) ?? lines[0] ?? "";
  return line.replace(/^\S*\/(?=[^/\s]+:\d+:)/, "");
}

/** Everything the helper needs is named here, rather than counting on one framework to bring in the others. */
const FRAMEWORKS = ["Foundation", "CoreFoundation", "CoreGraphics", "AppKit", "ApplicationServices"];

/**
 * The path of the built helper, or what's wrong when there isn't one. It's named after its source,
 * so a new version of it is built once and then reused.
 */
async function helperPath(): Promise<{ path: string } | { problem: string; details: string }> {
  try {
    const source = join(environment.assetsPath, `${HELPER}.m`);
    const version = createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 12);
    const built = join(environment.supportPath, `${HELPER}-${version}`);
    if (existsSync(built)) return { path: built };

    // Running clang without the tools would make macOS pop up an installer, so look first.
    const tools = await run("/usr/bin/xcode-select", ["-p"], 5000);
    if (tools.failure) return { problem: "Select a word first", details: "or run xcode-select --install in Terminal" };
    mkdirSync(environment.supportPath, { recursive: true });
    for (const old of readdirSync(environment.supportPath)) {
      if (old.startsWith(`${HELPER}-`)) rmSync(join(environment.supportPath, old), { force: true });
    }
    const fresh = `${built}.${process.pid}`;
    const flags = ["-O2", "-fobjc-arc", ...FRAMEWORKS.flatMap((name) => ["-framework", name])];
    const { failure } = await run("/usr/bin/clang", [...flags, "-o", fresh, source], 60000);
    if (failure) {
      console.error(failure); // in full where `npm run dev` is running
      return { problem: "Helper didn't build", details: mainLine(failure) };
    }
    renameSync(fresh, built); // in one step, so a half-written helper is never run
    return { path: built };
  } catch (err) {
    return { problem: "Helper didn't build", details: err instanceof Error ? err.message : String(err) };
  }
}

/** The Mac as it is right now, with the app that's in front. */
export async function currentMac(): Promise<Mac> {
  const [app, helper] = await Promise.all([getFrontmostApplication().catch(() => undefined), helperPath()]);
  return {
    app: app?.bundleId ?? "",
    selectedText: () => getSelectedText().catch(() => ""),
    paste: (text) => Clipboard.paste(text),
    copy: (text) => Clipboard.copy(text),
    closeRaycast: () => closeMainWindow(),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    helper: async (...args) => {
      if ("problem" in helper) return ["missing", "", helper.problem, helper.details];
      const { output, failure } = await run(helper.path, args, 5000);
      if (output) return output.split("\0");
      rmSync(helper.path, { force: true }); // built anew next time, in case that's what's wrong
      return ["missing", "", "Helper didn't run", mainLine(failure ?? "it said nothing")];
    },
  };
}
