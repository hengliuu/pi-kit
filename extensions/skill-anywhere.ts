/**
 * Lets `/` list skills anywhere in a message, and loads a skill named mid-sentence.
 * Pi does both only when the message starts with `/`, and it rejects "/" as a provider
 * trigger character, so the editor has to ask for the list itself.
 */

import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem, AutocompleteProvider } from "@earendil-works/pi-tui";

const PREFIX = "/skill:";

/** The `/word` being typed, unless it opens the message, where pi's own command menu applies. */
function slashToken(lines: string[], line: number, col: number): string | undefined {
	const before = (lines[line] ?? "").slice(0, col);
	const token = before.match(/(?:^|\s)(\/[\w:.-]*)$/)?.[1];
	if (token === undefined) return undefined;
	const opensMessage = line === 0 && before.trim() === token;
	return opensMessage ? undefined : token;
}

class SkillAnywhereEditor extends CustomEditor {
	override handleInput(data: string): void {
		const textBefore = this.getText();
		super.handleInput(data);
		// Only on a text change, or Escape would close the list and reopen it at once.
		if (this.isShowingAutocomplete() || this.getText() === textBefore) return;
		const { line, col } = this.getCursor();
		if (slashToken(this.getLines(), line, col) === undefined) return;
		(this as unknown as { tryTriggerAutocomplete(): void }).tryTriggerAutocomplete();
	}
}

export default function (pi: ExtensionAPI) {
	const skills = () => pi.getCommands().filter((command) => command.source === "skill");

	// Substring, not fuzzy: Enter accepts the open list, so a path like /tmp must not match a skill.
	const suggest = (token: string): AutocompleteItem[] => {
		const query = token.replace(/^\/(skill:)?/, "").toLowerCase();
		return skills()
			.map(({ name, description }) => ({ name: name.slice("skill:".length), description }))
			.filter(({ name }) => name.includes(query) || PREFIX.startsWith(token))
			.sort((a, b) => Number(b.name.startsWith(query)) - Number(a.name.startsWith(query)))
			.map(({ name, description }) => ({ value: `${PREFIX}${name}`, label: `skill:${name}`, description }));
	};

	const withSkills = (current: AutocompleteProvider): AutocompleteProvider => ({
		async getSuggestions(lines, line, col, options) {
			const token = slashToken(lines, line, col);
			// Tab (force) stays path completion.
			if (token === undefined || options.force) return current.getSuggestions(lines, line, col, options);
			const items = suggest(token);
			return items.length > 0 ? { items, prefix: token } : null;
		},
		applyCompletion(lines, line, col, item, prefix) {
			if (!item.value.startsWith(PREFIX)) return current.applyCompletion(lines, line, col, item, prefix);
			const text = lines[line] ?? "";
			const head = `${text.slice(0, col - prefix.length)}${item.value} `;
			return { lines: lines.with(line, head + text.slice(col)), cursorLine: line, cursorCol: head.length };
		},
		shouldTriggerFileCompletion: (lines, line, col) => current.shouldTriggerFileCompletion?.(lines, line, col) ?? true,
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ctx.ui.addAutocompleteProvider(withSkills);
		ctx.ui.setEditorComponent((tui, theme, keybindings) => new SkillAnywhereEditor(tui, theme, keybindings, { embedWorkingStatus: true }));
	});

	// Pi expands one skill, at the start of the message: put the first one named there and keep the sentence.
	pi.on("input", (event) => {
		if (event.source !== "interactive" || event.text.startsWith("/")) return;
		const known = new Set(skills().map(({ name }) => name));
		const named = [...event.text.matchAll(/(?<=\s)\/(skill:[\w.-]+)/g)].find(([, name]) => known.has(name));
		if (named) return { action: "transform", text: `/${named[1]} ${event.text}` };
	});
}
