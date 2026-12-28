/**
 * Applies the `Read(...)` deny rules of `~/.claude/settings.json` in pi, so both harnesses share one list of secrets.
 * Pi has no permission rules of its own. This stops an accidental read, not a determined one: a script can still open the file.
 */

import { existsSync, globSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PATH_TOOLS = new Set(["read", "edit", "write", "grep"]);
const PATTERN_FIRST = new Set(["grep", "egrep", "rg", "sed", "awk", "jq", "yq"]);
const READERS = new Set([...PATTERN_FIRST, "cat", "bat", "head", "tail", "less", "more", "nl", "strings", "xxd", "od", "base64", "cut", "sort", "diff"]);
const OPTION_WITH_VALUE = /^(-[ABCmgtef]|--arg|--argjson)$/;
// What may stand before the command: a shell keyword, a wrapper with its options and duration, an assignment.
const LEADING = /^(if|then|elif|else|while|until|do|!|\{|sudo|time|timeout|nice|nohup|command|env|xargs|-.*|\d+[smh]?|\w+=.*)$/;
const TOKEN = /(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s;|&()`<>"'\\])+|[;|&()`<>\n]/g;

interface Rule {
	rule: string;
	regex: RegExp;
}

function toRule(rule: string): Rule | undefined {
	const pattern = /^Read\((.*)\)$/.exec(rule)?.[1];
	if (!pattern) return undefined;
	// Every rule matches at any depth. That is wider than Claude Code for a rule tied to one folder, never narrower.
	const source = pattern
		.replace(/^(\*\*\/|~\/|\.\/|\/+)/, "")
		.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
		.replace(/\*+/g, (stars) => (stars.length > 1 ? ".*" : "[^/]*"));
	// macOS opens .ENV as .env.
	return { rule, regex: new RegExp(`(^|/)${source}$`, "i") };
}

/** Words of a search command that are files: not the pattern, and not the value of an option. */
function searchedFiles(words: string[]): string[] {
	const files: string[] = [];
	let patternSeen = false;
	for (let i = 0; i < words.length; i++) {
		const word = words[i] ?? "";
		if (word === "-e" || word === "-f") patternSeen = true;
		if (OPTION_WITH_VALUE.test(word)) i += word.startsWith("--arg") ? 2 : 1;
		else if (!word.startsWith("-")) files.push(word);
	}
	return patternSeen ? files : files.slice(1);
}

/** The files a shell line reads through the usual commands or `<`. */
function filesRead(command: string): string[] {
	const files: string[] = [];
	let words: string[] = [];
	let redirect = "";
	const flush = () => {
		while (words.length > 0 && LEADING.test(words[0] ?? "")) words.shift();
		const name = basename(words[0] ?? "");
		const args = words.slice(1);
		if (name === "yq" && /^(e|eval)$/.test(args[0] ?? "")) args.shift();
		if (PATTERN_FIRST.has(name)) files.push(...searchedFiles(args));
		else if (READERS.has(name) || (name === "find" && args.includes("-exec"))) files.push(...args);
		words = [];
		redirect = "";
	};
	for (const token of command.match(TOKEN) ?? []) {
		if (/^[;|&()`\n]$/.test(token)) flush();
		else if (token === "<" || token === ">") redirect = token;
		else {
			const word = token.replace(/["']/g, "");
			if (redirect === "<") files.push(word);
			else if (redirect === "") words.push(word);
			redirect = "";
		}
	}
	flush();
	return files;
}

/** The word itself, what its wildcard reaches from `cwd`, and where a link leads. */
function candidates(file: string, cwd: string): string[] {
	const names = file.includes("*") ? [file.replace(/\*+$/, ""), ...globSync(file.replace(/\*+/g, "*"), { cwd })] : [file];
	return names.flatMap((name) => {
		const path = resolve(cwd, name);
		return existsSync(path) ? [name, realpathSync(path)] : [name];
	});
}

export default function (pi: ExtensionAPI) {
	const settings = join(homedir(), ".claude/settings.json");
	if (!existsSync(settings)) return;

	let rules: Rule[];
	try {
		const deny: string[] = JSON.parse(readFileSync(settings, "utf8")).permissions?.deny ?? [];
		rules = deny.map(toRule).filter((rule) => rule !== undefined);
	} catch (error) {
		// Pi refuses to start when an extension throws while loading.
		pi.on("session_start", (_event, ctx) => ctx.ui.notify(`Secret files are not guarded. ${settings}: ${(error as Error).message}`, "warning"));
		return;
	}

	pi.on("tool_call", (event, ctx) => {
		const input = event.input as { path?: string; glob?: string; command?: string };
		let files: string[] = [];
		if (event.toolName === "bash") files = filesRead(input.command ?? "");
		else if (PATH_TOOLS.has(event.toolName)) files = [input.path?.replace(/^@/, ""), input.glob].filter((file) => file !== undefined);

		for (const file of files) {
			const names = candidates(file, ctx.cwd);
			const hit = rules.find(({ regex }) => names.some((name) => regex.test(name)));
			if (hit) return { block: true, reason: `Blocked by ${hit.rule} in ~/.claude/settings.json. Do not read it another way; ask the user for what you need.` };
		}
		return undefined;
	});
}
