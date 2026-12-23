/**
 * Claude Code style tool rows: one line for the call, one for the outcome, errors shown inline.
 * Expanding (ctrl+o) hands the row back to pi's own renderer, so diffs and highlighting stay.
 * Only the display changes. Tools without an entry in TITLES keep their own look.
 */

import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Box, type Component, truncateToWidth } from "@earendil-works/pi-tui";
import { homedir } from "node:os";

type Args = Record<string, unknown>;
type Content = { type: string; text?: string };
type Details = { diff?: string; calls?: unknown[]; truncation?: { truncated: boolean; totalLines: number } };

const ERROR_LINES = 3;

/** A hengliuu-skills gate holds a call once so the model loads a skill and retries: a pause, not a failure. */
const GATE = /^Golden Rule: (.+?) \(hengliuu-skills gate.*$/s;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const tidy = (text: string): string => text.replaceAll(homedir(), "~").replaceAll("\t", " ");

function scriptTitle(script: string): string {
	const lines = script.split("\n").filter((line) => line.trim());
	// A leading `cd` or codemode options line says nothing about what the script does.
	while (lines.length > 1 && /^\s*(cd\s+[^;&|]+|\/\/ @options:.*)$/.test(lines[0])) lines.shift();
	const first = (lines[0] ?? "…").trim().replace(/^cd\s+[^;&|]+(&&|;)\s*/, "");
	return first + (lines.length > 1 ? ` … +${lines.length - 1} lines` : "");
}

const pathTitle = (args: Args): string => str(args.path ?? args.file_path) || ".";
const searchTitle = (args: Args): string => `${str(args.pattern)} in ${pathTitle(args)}`;

const TITLES: Record<string, (args: Args) => string> = {
	bash: (args) => scriptTitle(str(args.command)),
	codemode: (args) => scriptTitle(str(args.code)),
	read: (args) => {
		const start = Number(args.offset ?? 1);
		const range = args.offset || args.limit ? `:${start}${args.limit ? `-${start + Number(args.limit) - 1}` : ""}` : "";
		return pathTitle(args) + range;
	},
	write: pathTitle,
	edit: pathTitle,
	ls: pathTitle,
	find: searchTitle,
	grep: searchTitle,
	web_search: (args) => (Array.isArray(args.queries) ? args.queries : [args.query]).map((query) => `"${str(query)}"`).join(", "),
	fetch_content: (args) => (Array.isArray(args.urls) ? args.urls.map(str).join(", ") : str(args.url)),
};

const LABELS: Record<string, string> = { web_search: "Web Search", fetch_content: "Fetch" };

function outcome(content: Content[], details: Details | undefined): string {
	if (details?.diff) {
		const count = (sign: string) => details.diff!.split("\n").filter((line) => line.startsWith(sign)).length;
		return `+${count("+")} -${count("-")}`;
	}
	if (content.some((part) => part.type === "image")) return "image";
	const lines = outputLines(content);
	const total = details?.truncation?.truncated ? details.truncation.totalLines : lines.length;
	const text = total === 0 ? "no output" : total === 1 ? lines[0].trim() : `${total} lines`;
	return details?.calls?.length ? `${details.calls.length} calls · ${text}` : text;
}

function outputLines(content: Content[]): string[] {
	return content
		.map((part) => part.text ?? "")
		.join("\n")
		.replace(/^Script (completed|failed)\nWall time .*\nOutput:\n/, "")
		.split("\n")
		.filter((line) => line.trim());
}

/** Cuts each line at the terminal width instead of wrapping it; `suffix` survives the cut. */
function fixedLines(lines: { text: string; suffix?: string }[], pad: number, theme: Theme): Component {
	return {
		invalidate() {},
		render(width) {
			return lines.map(({ text, suffix = "" }) => {
				const room = Math.max(1, width - pad - suffix.length);
				return " ".repeat(pad) + truncateToWidth(text, room, "…") + theme.fg("muted", suffix);
			});
		},
	};
}

export default function (pi: ExtensionAPI) {
	pi.registerToolRenderer((toolName, next) => {
		const native = next();
		const title = TITLES[toolName];
		if (!title || !native?.renderCall || !native.renderResult) return native;
		const { renderCall, renderResult } = native;
		const label = LABELS[toolName] ?? toolName[0].toUpperCase() + toolName.slice(1);

		// Native renderers reuse the component they returned last, so they must never be handed ours.
		const nativeSlots = (state: { compactNative?: Record<string, Component> }) => (state.compactNative ??= {});
		const framed = (component: Component, pad: number): Component => {
			if (native.renderShell === "self") return component;
			const box = new Box(pad, 0);
			box.addChild(component);
			return box;
		};

		return {
			renderShell: "self",
			renderCall(args, theme, context) {
				const slots = nativeSlots(context.state);
				if (context.expanded) {
					slots.call = renderCall(args, theme, { ...context, lastComponent: slots.call });
					return framed(slots.call, context.outputPad);
				}
				const call = `${theme.fg("toolTitle", theme.bold(label))}(${tidy(title((args ?? {}) as Args))}`;
				const line = {
					// Read at paint time: only the result, rendered after this row, tells a gate from an error.
					get text() {
						const color = context.state.gated ? "warning" : context.isError ? "error" : context.isPartial ? "muted" : "success";
						return `${theme.fg(color, "●")} ${call}`;
					},
					suffix: ")",
				};
				return fixedLines([line], context.outputPad, theme);
			},
			renderResult(result, options, theme, context) {
				const slots = nativeSlots(context.state);
				// Also run while collapsed after an expand, so pi's elapsed-time interval gets cleared.
				if (options.expanded || slots.result) {
					slots.result = renderResult(result, options, theme, { ...context, lastComponent: slots.result });
				}
				if (options.expanded) return framed(slots.result, context.outputPad);

				const row = (text: string, index = 0) => theme.fg("muted", index === 0 ? "  ⎿ " : "    ") + text;
				if (options.isPartial) return fixedLines([{ text: row(theme.fg("muted", "Running…")) }], context.outputPad, theme);
				const gate = context.isError ? GATE.exec(outputLines(result.content).join("\n")) : null;
				context.state.gated = gate !== null;
				if (gate) return fixedLines([{ text: row(theme.fg("warning", `Held once: ${gate[1]}`)) }], context.outputPad, theme);
				if (context.isError) {
					const lines = outputLines(result.content).slice(-ERROR_LINES);
					return fixedLines(
						lines.map((line, index) => ({ text: row(theme.fg("error", tidy(line)), index) })),
						context.outputPad,
						theme,
					);
				}
				const took = context.durationMs && context.durationMs >= 1000 ? ` · ${(context.durationMs / 1000).toFixed(1)}s` : "";
				const summary = theme.fg("muted", tidy(outcome(result.content, result.details)));
				return fixedLines([{ text: row(summary), suffix: `${took} (${context.keyText("app.tools.expand")})` }], context.outputPad, theme);
			},
		};
	});
}
