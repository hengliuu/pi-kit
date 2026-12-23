/**
 * Puts the last message back in the editor when Escape stops the run, so it can be fixed or extended.
 * Pi only returns messages that were still queued. The one it had started on is gone from the editor.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
	let last = "";

	pi.on("input", (event) => {
		if (event.source === "interactive") last = event.text;
	});

	pi.on("agent_settled", (event, ctx) => {
		// Queued messages pi returned, or a draft typed during the run, win over the old message.
		if (event.aborted && ctx.hasUI && !ctx.ui.getEditorText().trim()) ctx.ui.setEditorText(last);
	});
}
