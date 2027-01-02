/**
 * Shows background subagents under this pi in the agents list of the Herdr app. Herdr nests terminals, and a background
 * agent has none, so each one gets a read-only terminal that follows its output and ends with it.
 */

import { execFile } from "node:child_process";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Started = { id: string; mode: string; agent: string; description?: string; asyncDir: string; pid: number };

const MAX_NAME = 32;

// Tied to the agent's own process, so a pi that reloads or crashes leaves no row behind. The output is what the agent's
// commands printed, so its escape codes are dropped before a terminal acts on them.
const VIEW = String.raw`
printf '\033]7501;state=working:app=pi\033\\'
tail -n +1 -F "$1" 2>/dev/null | LC_ALL=C sed -u "s/$(printf '\033')//g" &
while kill -0 "$2" 2>/dev/null; do sleep 1; done
sleep 1
trap 'exit 0' TERM
kill 0
`;

/** Herdr Core takes 32 characters of a-z, 0-9, "-", "_" and "." */
function rowName({ agent, description = "" }: Started, suffix = ""): string {
	const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
	const name = [slug(agent.replace(/^.*\./, "")), slug(description)].filter(Boolean).join(".");
	return name.slice(0, MAX_NAME - suffix.length).replace(/[-.]$/, "") + suffix;
}

export default function (pi: ExtensionAPI) {
	const parent = process.env.HC_TERMINAL_ID;
	if (!parent) return;
	let interactive = false;

	pi.on("session_start", (_event, ctx) => {
		interactive = ctx.mode === "tui";
	});
	pi.events.on("subagent:async-started", (data) => {
		const run = data as Started;
		// A workflow is only the wrapper around its agents, which report their own start.
		if (!interactive || run.mode !== "single") return;
		const open = (name: string, onError: () => void) => {
			const view = ["/bin/sh", "-c", VIEW, "agent-view", join(run.asyncDir, "output-0.log"), `${run.pid}`];
			execFile("hc", ["run", "--bg", "--rm", "--no-notify", "--parent", parent, "--name", name, "--", ...view], (error) => error && onError());
		};
		// Names are unique among live terminals, and two agents can have the same task.
		open(rowName(run), () => open(rowName(run, `.${run.id.slice(0, 4)}`), () => {}));
	});
}
