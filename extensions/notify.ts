/**
 * A desktop notification when pi finishes or waits for an answer, which pi does not send by itself.
 * It goes through a notifier app in ~/Applications, `pi` or else the one of the Claude Code hooks, because macOS takes the icon
 * from the app that sends. Without either it goes through the terminal.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	const notify = (ctx: ExtensionContext, message: string) => {
		if (ctx.mode !== "tui") return;
		const notifier = ["pi", "Claude Code"].map((app) => join(homedir(), `Applications/${app}.app/Contents/MacOS/notify`)).find((path) => existsSync(path));
		const text = `${message}: ${basename(ctx.cwd)}`;
		if (notifier) spawn(notifier, ["pi", text], { stdio: "ignore" }).on("error", () => {}).unref();
		else process.stdout.write(`\x1b]777;notify;pi;${text}\x07`);
	};

	pi.on("agent_settled", (event, ctx) => {
		if (!event.aborted) notify(ctx, "Finished");
	});
	pi.on("ui_prompt_start", (_event, ctx) => {
		// A prompt while pi is idle comes from a command the user just typed.
		if (!ctx.isIdle()) notify(ctx, "Needs your input");
	});
}
