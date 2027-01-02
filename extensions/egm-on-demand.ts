/**
 * Keeps the four EGM tools out of the prompt until a message names an EGM skill or tool. Pi loads every tool of a package in
 * every session, and these take about 40% of all tool definitions for something used a few times a month.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// `/skill:egm-draft` arrives as typed, `/egm-draft` as the text of the skill. Every EGM skill names another one or a tool.
const NAMES_EGM = /\begm[_-][a-z]/;

export default function (pi: ExtensionAPI) {
	let wanted = false;

	const apply = () => {
		const others = pi.getActiveTools().filter((name) => !name.startsWith("egm_"));
		const egm = pi.getAllTools().map((tool) => tool.name).filter((name) => name.startsWith("egm_"));
		pi.setActiveTools(wanted ? [...others, ...egm] : others);
	};
	const readBranch = (_event: unknown, ctx: ExtensionContext) => {
		wanted = ctx.sessionManager.getBranch().some((entry) => entry.type === "message" && entry.message.role === "user" && NAMES_EGM.test(textOf(entry.message.content)));
		apply();
	};

	pi.on("session_start", readBranch);
	// Moving in the tree makes pi activate every tool the branch never mentioned.
	pi.on("session_tree", readBranch);

	pi.on("input", (event) => {
		if (wanted || !NAMES_EGM.test(event.text)) return;
		wanted = true;
		apply();
	});

	pi.on("before_agent_start", (event) => {
		// workflow-map takes a missing egm_goldfish for a missing package.
		if (!wanted && pi.getAllTools().some((tool) => tool.name === "egm_goldfish")) {
			event.systemPromptOptions.sections.egm =
				"EGM, the design review of the pi-elephant-goldfish package, is installed. Its tools (egm_goldfish, egm_ask) are hidden to save context and appear once the user runs /skill:egm-brainstorm, /skill:egm-draft or /skill:egm-review.";
		}
	});
}

function textOf(content: string | { type: string; text?: string }[]): string {
	return typeof content === "string" ? content : content.map((part) => part.text ?? "").join("\n");
}
