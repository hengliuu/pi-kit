/**
 * Applies the `Read(...)` deny rules of `~/.claude/settings.json` in pi, so both harnesses share one list of secrets.
 * Pi has no permission rules of its own. An .env file holds nothing but secrets, so any command that is handed one is blocked,
 * and recursive searches typed in bash skip it. The other rules cover the usual readers only, because tools need their config and certificates.
 * This is not a sandbox: a script file, a program that loads .env by itself, or a list of files such as `find -type f | xargs cat`
 * still reads it.
 */

import { existsSync, globSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

const PATH_TOOLS = new Set(["read", "edit", "write", "grep"]);
const PATTERN_FIRST = new Set(["grep", "egrep", "rg", "sed", "awk", "jq", "yq"]);
const READERS = new Set([...PATTERN_FIRST, "cat", "bat", "head", "tail", "less", "more", "nl", "strings", "xxd", "od", "base64", "cut", "sort", "diff"]);
// These touch the name of a file and never print what is in it.
const NAME_ONLY = new Set(["ls", "find", "echo", "printf", "test", "[", "[[", "rm", "touch", "chmod", "chown", "stat", "mkdir", "tee", "basename", "dirname", "realpath"]);
const LAST_IS_TARGET = new Set(["cp", "mv", "ln", "install", "rsync", "scp"]);
const GIT_READS = new Set(["show", "diff", "difftool", "grep", "cat-file", "blame", "log", "stash", "archive"]);
const SHELLS = new Set(["bash", "sh", "zsh", "eval", "ssh"]);
const INTERPRETERS = /^(python[\d.]*|node|deno|bun|ruby|perl|php|osascript)$/;
const WRAPPERS = new Set(["sudo", "time", "timeout", "nice", "nohup", "command", "exec", "env", "xargs"]);
const HEREDOC = /^(.*?)(?<!<)<<-?[ \t]*(["']?)([\w-]+)\2(.*)\n([\s\S]*?)^[ \t]*\3[ \t]*$/gm;
const FILE_FILTER = /^(-g|--glob|--iglob|--include)$/;
const GREPS = new Set(["grep", "egrep", "fgrep"]);
const RECURSIVE = /^(-[a-zA-Z]*[rR][a-zA-Z]*|--(dereference-)?recursive|--directories=recurse|-drecurse|recurse)$/;
const SHOWS_HIDDEN = /^(-[a-zA-Z.]*[u.][a-zA-Z.]*|--hidden|--no-ignore|--unrestricted)$/;
const LEAVES_ENV_OUT = /^(--exclude=|!)(\*\*\/)?\*?\.env/;
const GREP_LINE = /^(.+?)(?::\d+: |-\d+- )/;
const OPTION_WITH_VALUE = /^(-[ABCmgtef]|--arg|--argjson)$/;
// What may stand before the command: a shell keyword, a wrapper with its options and duration, an assignment.
const LEADING = /^(if|then|elif|else|while|until|do|!|\{|sudo|time|timeout|nice|nohup|command|exec|env|xargs|-.*|\d+[smh]?|\w+=.*)$/;
const TOKEN = /(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s;|&()`<>"'\\])+|[;|&()`<>\n]/g;

interface Rule {
	rule: string;
	regex: RegExp;
	env: boolean;
}

/** `read` is checked against every rule, `handed` against the .env rules only. */
interface Files {
	read: string[];
	handed: string[];
	/** A search through hidden files: `direct` ones find the search functions below, `indirect` ones run past them. */
	search?: "direct" | "indirect";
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
	return { rule, regex: new RegExp(`(^|/)${source}$`, "i"), env: basename(pattern).startsWith(".env") };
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

const named = (word: string): string => basename(word);
const quoted = (code: string): string[] => code.split(/["'`]/).filter((part) => part.length > 0 && part.length < 200 && !/\s/.test(part));

/** The file names a search is limited to. Wider globs are fine, because the search functions below leave the .env files out. */
function fileFilters(words: string[]): string[] {
	const globs = words.flatMap((word, i) => {
		const [option = "", value] = word.split(/=(.*)/s);
		return FILE_FILTER.test(option) ? [value ?? words[i + 1] ?? ""] : [];
	});
	return globs.filter((glob) => !glob.startsWith("!")).map((glob) => basename(glob).replace(/\*+$/, "")).filter((name) => !/[*?[]/.test(name));
}

function withoutExcludes(words: string[]): string[] {
	return words.filter((word, i) => !word.startsWith("--exclude") && words[i - 1] !== "--exclude");
}

/**
 * The files a shell line reads or hands to a program. `passedOn` means its output becomes file names for another command,
 * `otherShell` that a second shell runs it.
 */
function filesOf(command: string, { passedOn = false, otherShell = false } = {}): Files {
	const read: string[] = [];
	const handed: string[] = [];
	let search: Files["search"];
	const nested = (line: string, options: { passedOn?: boolean; otherShell?: boolean }) => {
		const files = filesOf(line, options);
		read.push(...files.read);
		handed.push(...files.handed);
		if (search !== "indirect") search = files.search ?? search;
	};
	const text = command.replace(/\\\n/g, "").replace(HEREDOC, (_all, before: string, _quote, _word, after: string, body: string) => {
		const receivers = `${before} ${after}`.split(/[\s;|&()]+/).map(named);
		if (receivers.some((word) => SHELLS.has(word))) nested(body, { otherShell: true });
		else if (receivers.some((word) => INTERPRETERS.test(word))) handed.push(...quoted(body));
		return `${before}${after}\n`;
	});

	const tokens = text.match(TOKEN) ?? [];
	let words: string[] = [];
	let raw: string[] = [];
	let redirect = "";
	let substitution = false;

	const flush = (end: number) => {
		let wrapped = false;
		while (words.length > 0 && LEADING.test(words[0] ?? "")) {
			const word = words.shift() ?? "";
			wrapped ||= WRAPPERS.has(word) && word !== "time";
			if (word.includes("=")) handed.push(word);
		}
		// `sudo -u app cat x`: the wrapper's option took a value, so the reader comes later.
		const reader = wrapped ? words.findIndex((word) => READERS.has(named(word))) : -1;
		if (reader > 0) words = words.slice(reader);

		const name = named(words[0] ?? "");
		let args = words.slice(1);
		if (name === "yq" && /^(e|eval)$/.test(args[0] ?? "")) args.shift();
		const next = tokens.findIndex((token, i) => i >= end && /^[;&\n]$/.test(token) && !/^[|>]$/.test(tokens[i - 1] ?? ""));
		const rest = tokens.slice(end, next < 0 ? undefined : next);
		const becomesArguments = passedOn || substitution || rest.includes("xargs") || rest.includes("read");
		const gitCommand = name === "git" ? args.find((arg, i) => !arg.startsWith("-") && !/^-[Cc]$/.test(args[i - 1] ?? "")) : undefined;

		if (words.some((word) => SHELLS.has(named(word)))) for (const arg of args) if (/\s/.test(arg)) nested(arg, { otherShell: true });
		if (words.some((word) => INTERPRETERS.test(named(word)))) handed.push(...raw.flatMap(quoted));

		if ((GREPS.has(name) && args.some((arg) => RECURSIVE.test(arg))) || (name === "rg" && args.some((arg) => SHOWS_HIDDEN.test(arg)))) {
			const bypasses = otherShell || wrapped || words[0] !== name;
			if (!bypasses) search ??= "direct";
			else if (!args.some((arg) => LEAVES_ENV_OUT.test(arg))) search = "indirect";
		}

		if (PATTERN_FIRST.has(name)) {
			read.push(...searchedFiles(args));
			handed.push(...fileFilters(args));
		} else if (READERS.has(name) || (name === "find" && args.includes("-exec"))) read.push(...args);
		else if (gitCommand ? GIT_READS.has(gitCommand) : !NAME_ONLY.has(name) || becomesArguments) {
			args = withoutExcludes(args);
			handed.push(...(LAST_IS_TARGET.has(name) ? args.slice(0, -1) : args));
		}
		words = [];
		raw = [];
		redirect = "";
	};

	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i] ?? "";
		if (/^[;|&()`\n]$/.test(token)) {
			flush(i);
			if (token === "(") substitution = tokens[i - 1]?.endsWith("$") ?? false;
			else if (token === "`") substitution = !substitution;
			else if (token === ")") substitution = false;
		} else if (token === "<" || token === ">") redirect = token;
		else if (token.startsWith("#")) while (i + 1 < tokens.length && tokens[i + 1] !== "\n") i++;
		else {
			const inner = /"[^]*?(?:\$\(([^]*)\)|`([^]*)`)/.exec(token);
			if (inner) nested(inner[1] ?? inner[2] ?? "", { passedOn: true, otherShell });
			const word = token.replace(/["']/g, "");
			if (redirect === "<") read.push(word);
			else if (redirect === "") {
				words.push(word);
				raw.push(token);
			}
			redirect = "";
		}
	}
	flush(tokens.length);
	// `--env-file=.env`, `f=@.env`, `HEAD:.env`, `{.env,a}`
	return { read, search, handed: [...handed, ...read].flatMap((word) => [word, ...word.split(/[=@:,{}]/)]).filter(Boolean) };
}

function expand(pattern: string, cwd: string): string[] {
	// JSON and code hold brackets too, and expanding their braces takes seconds. The parts between braces are checked on their own.
	if (/[{\s]/.test(pattern)) return [];
	try {
		const found = globSync(pattern.replace(/\*+/g, "*"), { cwd });
		// In a shell `*` leaves out the names that start with a dot.
		return basename(pattern).startsWith(".") ? found : found.filter((path) => !basename(path).startsWith("."));
	} catch {
		return []; // An unreadable folder. The command fails on it as well.
	}
}

/** The word itself, what its wildcard reaches from `cwd`, and where a link leads. */
function candidates(file: string, cwd: string): string[] {
	const names = /[*?[]/.test(file) ? [file.replace(/\*+$/, ""), ...expand(file, cwd)] : [file];
	return names.flatMap((name) => {
		try {
			return [name, realpathSync(resolve(cwd, name))];
		} catch {
			return [name]; // No such file, or no access to it.
		}
	});
}

/**
 * `grep -r` and `rg --hidden` name no file, so the command gets shell functions that leave the .env files out. An environment
 * variable would reach the scripts it starts too, and a setup script that no longer finds its key in .env writes it again.
 */
function searchFunctions(names: string[]): string {
	const define = (tool: string, option: string) => {
		const skip = names.map((name) => `'${option}${name}'`).join(" ");
		// The last filter wins, but after `--` an option would be read as a file.
		return `${tool}() {
	local arg args=() ended=
	for arg in "$@"; do
		if [ -z "$ended" ] && [ "$arg" = -- ]; then args+=(${skip}); ended=1; fi
		args+=("$arg")
	done
	if [ -z "$ended" ]; then args+=(${skip}); fi
	command ${tool} "\${args[@]}"
}
`;
	};
	const file = join(getAgentDir(), "claude-deny.sh");
	mkdirSync(getAgentDir(), { recursive: true });
	writeFileSync(file, ["grep", "egrep", "fgrep"].map((tool) => define(tool, "--exclude=")).join("") + define("rg", "--glob=!**/"));
	return file;
}

export default function (pi: ExtensionAPI) {
	const settings = join(homedir(), ".claude/settings.json");
	if (!existsSync(settings)) return;

	let rules: Rule[];
	let functions: string | undefined;
	try {
		const deny: string[] = JSON.parse(readFileSync(settings, "utf8")).permissions?.deny ?? [];
		rules = deny.map(toRule).filter((rule) => rule !== undefined);
		const envNames = rules.filter(({ env }) => env).map(({ rule }) => basename(rule.slice(0, -1).replace("Read(", "")));
		if (envNames.length > 0) functions = searchFunctions(envNames);
	} catch (error) {
		// Pi refuses to start when an extension throws while loading.
		pi.on("session_start", (_event, ctx) => ctx.ui.notify(`Secret files are not guarded. ${settings}: ${(error as Error).message}`, "warning"));
		return;
	}

	pi.on("tool_call", (event, ctx) => {
		const input = event.input as { path?: string; glob?: string; command?: string };
		let files: Files = { read: [], handed: [] };
		if (event.toolName === "bash") files = filesOf(input.command ?? "");
		else if (PATH_TOOLS.has(event.toolName)) files.read = [input.path?.replace(/^@/, ""), input.glob].filter((file) => file !== undefined);

		const check = (words: string[], against: Rule[]) => {
			for (const word of new Set(words)) {
				const names = candidates(word, ctx.cwd);
				const hit = against.find(({ regex }) => names.some((name) => regex.test(name)));
				if (hit) return hit;
			}
			return undefined;
		};
		const hit = check(files.read, rules) ?? check(files.handed, rules.filter(({ env }) => env));
		if (hit) return { block: true, reason: `Blocked by ${hit.rule} in ~/.claude/settings.json. Do not read it another way; ask the user for what you need.` };
		if (functions && files.search === "indirect") {
			return { block: true, reason: "This search would also print .env files. Start the command with grep or rg itself, or add --exclude='.env*' (rg: -g '!.env*')." };
		}
		if (functions && files.search === "direct") input.command = `. '${functions}'\n${input.command}`;
		return undefined;
	});

	// Pi's grep tool searches hidden files.
	pi.on("tool_result", (event) => {
		if (event.toolName !== "grep") return undefined;
		const allowed = (line: string) => {
			const path = GREP_LINE.exec(line)?.[1];
			return !path || !rules.some(({ env, regex }) => env && regex.test(path));
		};
		return { content: event.content.map((part) => (part.type === "text" ? { ...part, text: part.text.split("\n").filter(allowed).join("\n") } : part)) };
	});
}
