/**
 * Claude Code style working row, `✳ Razzmatazzing… (2m 28s · ↓ 3.6k tokens)`, with a new word per
 * prompt, plus the short progress notes Claude Code's own system prompt asks the model for.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const GLYPHS = ["·", "✢", "✳", "✶", "✻", "✽"];
const PULSE = [...GLYPHS, ...GLYPHS.slice(1, -1).reverse()];

const WORDS = [
	"Razzmatazzing", "Pondering", "Noodling", "Simmering", "Percolating", "Tinkering", "Conjuring", "Marinating",
	"Untangling", "Brewing", "Puzzling", "Whirring", "Moseying", "Finagling", "Ruminating", "Doodling",
	"Meandering", "Sleuthing", "Kneading", "Juggling", "Hatching", "Wrangling", "Spelunking", "Ngulik",
];

const PROGRESS_NOTES = `The user watches the work live and sees tool calls only as one-line rows, so keep them posted:
- Before the first tool call of a task, say in one sentence what you will check or do first.
- While working, write one or two short sentences when you find something that matters, change direction, or have gone several tool calls without a word: what you found, and what you do next.
- Skip notes that only announce the next call. Write them in the user's language. The final answer must still stand on its own.`;

// Only the provider's final count is exact. Until a message ends, four characters is about one token.
const CHARS_PER_TOKEN = 4;

type Block = { type: string; text?: string; thinking?: string; arguments?: unknown };

function streamedTokens(content: Block[]): number {
	const chars = content.reduce(
		(total, block) => total + (block.text ?? block.thinking ?? (block.arguments ? JSON.stringify(block.arguments) : "")).length,
		0,
	);
	return Math.round(chars / CHARS_PER_TOKEN);
}

function duration(ms: number): string {
	const seconds = Math.floor(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const count = (tokens: number): string => (tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(1)}k`);

export default function (pi: ExtensionAPI) {
	let ui: ExtensionContext["ui"] | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let word = WORDS[0];
	let startedAt = 0;
	let finished = 0;
	let streaming = 0;

	const show = () => {
		if (!ui) return;
		const tokens = finished + streaming;
		const stats = [duration(Date.now() - startedAt), tokens > 0 ? `↓ ${count(tokens)} tokens` : ""].filter(Boolean).join(" · ");
		// Pi paints this row in the editor border color; coloring the text here keeps the border gray.
		ui.setWorkingMessage(`${ui.theme.fg("accent", `${word}…`)} ${ui.theme.fg("muted", `(${stats})`)}`);
	};
	const stop = () => {
		clearInterval(timer);
		timer = undefined;
	};

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		ui = ctx.ui;
		ui.setWorkingIndicator({
			frames: (["accent", "mdLink", "warning"] as const).flatMap((color) => PULSE.map((glyph) => ctx.ui.theme.fg(color, glyph))),
			intervalMs: 120,
		});
	});

	pi.on("before_agent_start", (event) => {
		if (ui) event.systemPromptOptions.sections.progress_notes = PROGRESS_NOTES;
	});

	pi.on("agent_start", () => {
		// Retries and queued messages start again before the run settles; they keep the running clock.
		if (!ui || timer) return;
		const others = WORDS.filter((other) => other !== word);
		word = others[Math.floor(Math.random() * others.length)];
		startedAt = Date.now();
		finished = 0;
		streaming = 0;
		show();
		timer = setInterval(show, 1000);
	});

	pi.on("message_update", (event) => {
		if (event.message.role === "assistant") streaming = streamedTokens(event.message.content as Block[]);
	});
	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		finished += event.message.usage.output;
		streaming = 0;
	});

	pi.on("agent_settled", stop);
	pi.on("session_shutdown", () => {
		stop();
		ui = undefined;
	});
}
