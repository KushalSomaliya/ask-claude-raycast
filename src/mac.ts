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

/** Runs a program and returns what it printed, or undefined if it failed. */
function run(cmd: string, args: string[], timeout: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      resolve(err ? undefined : stdout),
    );
  });
}

/**
 * The path of the built helper. It's named after its source, so a new version of it is built once
 * and then reused. Undefined without Apple's command line tools (they come with git).
 */
async function helperPath(): Promise<string | undefined> {
  try {
    const source = join(environment.assetsPath, `${HELPER}.m`);
    const version = createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 12);
    const built = join(environment.supportPath, `${HELPER}-${version}`);
    if (existsSync(built)) return built;

    // Running clang without the tools would make macOS pop up an installer, so look first.
    if (!(await run("/usr/bin/xcode-select", ["-p"], 5000))) return undefined;
    mkdirSync(environment.supportPath, { recursive: true });
    for (const old of readdirSync(environment.supportPath)) {
      if (old.startsWith(`${HELPER}-`)) rmSync(join(environment.supportPath, old), { force: true });
    }
    const fresh = `${built}.${process.pid}`;
    const flags = ["-O2", "-fobjc-arc", "-framework", "AppKit", "-framework", "ApplicationServices"];
    if ((await run("/usr/bin/clang", [...flags, "-o", fresh, source], 60000)) === undefined) return undefined;
    renameSync(fresh, built); // in one step, so a half-written helper is never run
    return built;
  } catch {
    return undefined;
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
      const answer = helper && (await run(helper, args, 5000));
      return answer === undefined || answer === "" ? ["missing"] : answer.split("\0");
    },
  };
}
