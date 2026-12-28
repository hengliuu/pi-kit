/**
 * Keeps the skills named in `hidden-skills.json` out of the system prompt, while `/skill:name` still loads them.
 * Pi can only drop a skill entirely, or hide it by editing its SKILL.md, which other agents share.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	const file = join(getAgentDir(), "hidden-skills.json");
	if (!existsSync(file)) return;

	let hidden: Set<string>;
	try {
		const names: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (!Array.isArray(names)) throw new Error("expected a list of skill names");
		hidden = new Set(names);
	} catch (error) {
		// Pi refuses to start when an extension throws while loading, and a typo here should not do that.
		pi.on("session_start", (_event, ctx) => ctx.ui.notify(`${file}: ${(error as Error).message}`, "warning"));
		return;
	}

	// Pi hands each run a fresh copy of the skills, so this has to happen every time.
	pi.on("before_agent_start", (event) => {
		for (const skill of event.systemPromptOptions.skills ?? []) {
			if (hidden.has(skill.name)) skill.disableModelInvocation = true;
		}
	});
}
