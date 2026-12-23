/**
 * Drops the blank row pi puts above and below the text inside the user message box.
 * Pi has no setting for it (outputPad is horizontal only), so this patches the component.
 */

import { type ExtensionAPI, UserMessageComponent } from "@earendil-works/pi-coding-agent";

type Patchable = { rebuild(): void; render(width: number): string[]; children: { paddingY?: number }[] };

export default function (pi: ExtensionAPI) {
	const proto = UserMessageComponent.prototype as unknown as Patchable;
	const { rebuild, render } = proto;

	proto.rebuild = function () {
		rebuild.call(this);
		for (const child of this.children) if (child.paddingY) child.paddingY = 0;
	};

	// On a one-row message pi writes the zone end before the zone start, and jumping between
	// prompts only finds rows that begin with the start marker (133;A).
	proto.render = function (width) {
		const lines = render.call(this, width);
		if (lines.length === 1) lines[0] = lines[0].replace(/^(\x1b\]133;B\x07\x1b\]133;C\x07)(\x1b\]133;A\x07)/, "$2$1");
		return lines;
	};

	// Each /reload runs this file again; restoring first keeps the patches from stacking.
	pi.on("session_shutdown", () => {
		proto.rebuild = rebuild;
		proto.render = render;
	});
}
