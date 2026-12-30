/**
 * Asks before a recursive `rm`, because pi runs every command without asking. Folders under /tmp and
 * from `mktemp` go without a question, so the ones that matter still get read before they get a yes.
 */

import { existsSync, realpathSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Matched in the raw text on purpose: it also finds the rm inside `bash -c "..."`, `ssh` and `find -exec`.
const RM = /(?<![\w./-])(?:\/bin\/|\/usr\/bin\/)?rm(?![\w-])((?:[ \t]+[^\s;|&()]+)*)/g;
const RECURSIVE = /^(-[a-z]*r[a-z]*|--recursive)$/i;
const REDIRECT = /\s\d*[<>]+\s*\S*/g;
const HEREDOC = /^(.*?)(?<!<)<<-?[ \t]*(["']?)([\w-]+)\2(.*)\n[\s\S]*?^[ \t]*\3[ \t]*$/gm;
const RUNS_CODE = /\b(bash|sh|zsh|ssh|python[\d.]*|node|ruby|perl)\b/;
const TRAP_SIGNALS = /'(\s+(EXIT|INT|TERM|HUP|ERR))+\s*$/;
const ASSIGNMENT = /(?:^|[\s;&|(])(\w+)=((?:"[^"]*"|'[^']*'|\$\([^)]*\)|[^\s;&|"'])*)/g;
const MKTEMP = /^\$\(mktemp( [\w./-]+)*\)$/;
// Only a plain path is trusted. Spaces, variables and braces can all add a second folder.
const TEMP_PATH = /^\/(private\/)?tmp\/[\w.@+-][\w.@+/-]*\*?$/;
// Ways to fill a variable that leave its value unknown here.
const FILLED_ELSEWHERE = /\bfor\s+(\w+)|\bread\b([^;|&\n<]*)|(\w+)\+=/g;
const TEMP = existsSync("/tmp") ? realpathSync("/tmp") : "/tmp";

/** Variables with one known value in this command. */
function variables(command: string): Map<string, string> {
	const known = new Map<string, string>();
	const unknown = new Set<string>();
	for (const [, name = "", value = ""] of command.matchAll(ASSIGNMENT)) {
		if (known.has(name)) unknown.add(name);
		const path = value.replace(/["']/g, "");
		known.set(name, MKTEMP.test(path) ? "/tmp/mktemp" : path);
	}
	for (const [, loop, read = "", appended] of command.matchAll(FILLED_ELSEWHERE)) {
		for (const name of [loop, appended, ...read.split(/\s+/)]) if (name) unknown.add(name);
	}
	for (const name of unknown) known.delete(name);
	return known;
}

function isTemp(path: string): boolean {
	if (!TEMP_PATH.test(path) || path.includes("..")) return false;
	// A link under /tmp can lead to a real project.
	let existing = path;
	while (!existsSync(existing)) existing = dirname(existing);
	const real = realpathSync(existing);
	return real === TEMP || real.startsWith(`${TEMP}/`);
}

/** The recursive removals in a command that reach outside temporary folders. */
function removals(command: string): string[] {
	const text = command
		.replace(/\\\n/g, "")
		.replace(HEREDOC, (all, before: string, _quote, _word, after: string) => (RUNS_CODE.test(`${before} ${after}`) ? all : `${before}${after}\n`));
	const known = variables(text);
	const makesLink = /\bln\s/.test(text);
	return [...text.matchAll(RM)].flatMap(([found, tail = ""]) => {
		const words = tail.replace(TRAP_SIGNALS, "").replace(REDIRECT, "").replace(/["']/g, "").split(/\s+/).filter(Boolean);
		if (!words.some((word) => RECURSIVE.test(word))) return [];
		const targets = words.filter((word) => !word.startsWith("-")).map((word) => word.replace(/^\$\{?(\w+)\}?(?=\/|$)/, (all, name: string) => known.get(name) ?? all));
		return targets.length > 0 && !makesLink && targets.every(isTemp) ? [] : [found.trim()];
	});
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return undefined;
		const found = removals((event.input as { command?: string }).command ?? "");
		if (found.length === 0) return undefined;
		if (!ctx.hasUI) return { block: true, reason: "A recursive rm needs the user's yes, and nobody can be asked here. Leave it and report what should be deleted." };
		if (await ctx.ui.confirm("Delete for good?", `${found.join("\n")}\n\nin ${ctx.cwd}`)) return undefined;
		return { block: true, reason: "The user said no to this delete. Do not delete it another way." };
	});
}
