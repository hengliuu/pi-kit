/**
 * Claude Code style view of pi-subagents: a tree of names when agents launch, and a table of them below the
 * editor. pi-subagents' own widgets drop an agent the moment it ends, so a failed one looks like a finished one.
 */

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Box, type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type State = "queued" | "running" | "complete" | "failed" | "partial" | "paused" | "stopped" | "rejected";
type Node = {
	id: string;
	kind: string;
	label: string;
	state: State;
	startedAt?: number;
	endedAt?: number;
	activity?: { currentTool?: string };
	progressText?: string;
	agent?: string;
	model?: string;
	children?: Node[];
};
type FleetEntry = { key: string; agent: string; role?: string; goal?: string; startedAt: number; tokens: { total: number } };
type StatusReply = { success: boolean; data?: { fleet?: { entries: FleetEntry[] }; asyncSnapshot?: { runs: Node[] } } };
type Row = { agent: string; task: string; model: string; state: State; startedAt: number; endedAt?: number; activity: string; tokens: number };
type LaunchTask = { agent?: string; label?: string; task?: string };
type LaunchArgs = LaunchTask & { tasks?: LaunchTask[]; async?: boolean };

const WIDGET = "claude-agents";
const MAX_ROWS = 8;
const MIN_TASK_WIDTH = 24;
const SAME_START_MS = 1000;

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const taskName = (task: LaunchTask): string => oneLine(task?.label ?? task?.task ?? task?.agent ?? "…");
const shortModel = (model = ""): string => model.replace(/^.*\//, "").replace(/^claude-/, "").replace(/-(\d+)-(\d+).*$/, " $1.$2");
const shortTokens = (total: number): string => (total < 1000 ? `${total}` : `${(total / 1000).toFixed(1)}k`);

const shortAgent = (name: string): string => name.replace(/^.*\./, "");
const isActive = ({ state }: Row): boolean => state === "running" || state === "queued";

function duration(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** The agents in a run. A run or a workflow is only the wrapper around its steps, and a host step is a command. */
function agentNodes(node: Node, path = "", seen = new Set<string>()): Array<Node & { path: string }> {
	// An agent started by another agent is listed under its step and under the run.
	if (seen.has(node.id)) return [];
	if (node.kind !== "step") seen.add(node.id);
	const id = `${path}/${node.id}`;
	const ended = node.state !== "running" && node.state !== "queued";
	// A chain that stops early leaves its later steps queued for good.
	const children = (node.children ?? []).filter((child) => child.kind !== "host-step" && !(ended && child.state === "queued"));
	const nested = children.flatMap((child) => agentNodes(child, id, seen));
	const isWrapper = node.kind === "workflow" || (node.kind !== "step" && (node.children ?? []).length > 0);
	return isWrapper ? nested : [{ ...node, path: id }, ...nested];
}

const lines = (render: (width: number) => string[]): Component => ({
	invalidate() {},
	render: (width) => render(width).map((line) => truncateToWidth(line, width, "…")),
});

const LOOK: Record<State, { icon: string; color: "accent" | "success" | "error" | "warning" | "dim"; word: string }> = {
	running: { icon: "●", color: "accent", word: "running" },
	queued: { icon: "○", color: "dim", word: "queued" },
	complete: { icon: "✓", color: "success", word: "done" },
	failed: { icon: "✗", color: "error", word: "failed" },
	rejected: { icon: "✗", color: "error", word: "failed" },
	partial: { icon: "!", color: "warning", word: "partial" },
	paused: { icon: "!", color: "warning", word: "paused" },
	stopped: { icon: "■", color: "dim", word: "stopped" },
};

const cell = (text: string, width: number): string => {
	const short = truncateToWidth(text, width, "…");
	return short + " ".repeat(Math.max(0, width - visibleWidth(short)));
};

function agentTable(rows: Row[], width: number, theme: Theme): string[] {
	const now = Date.now();
	const time = (row: Row) => duration((row.endedAt ?? now) - row.startedAt);
	const shown = [...rows.filter(isActive), ...rows.filter((row) => !isActive(row))].slice(0, MAX_ROWS);

	const columns = {
		model: shown.map((row) => row.model),
		tokens: shown.map((row) => (row.tokens > 0 ? shortTokens(row.tokens) : "")),
		time: shown.map(time),
		activity: shown.map((row) => (isActive(row) ? truncateToWidth(row.activity, 32, "…") : "")),
	};
	const widest = (cells: string[]) => Math.max(...cells.map(visibleWidth));
	const names = Math.min(widest(shown.map((row) => row.agent)), 20);
	const room = (kept: string[][]) => width - 3 - names - 2 - kept.reduce((sum, cells) => sum + (widest(cells) > 0 ? widest(cells) + 2 : 0), 0);
	// The task says which agent this is, so the other columns make way for it.
	const kept = [columns.model, columns.tokens, columns.time, columns.activity];
	for (const column of [columns.activity, columns.model, columns.tokens, columns.time]) {
		if (room(kept) >= MIN_TASK_WIDTH) break;
		kept.splice(kept.indexOf(column), 1);
	}
	const task = Math.max(1, Math.min(room(kept), widest(shown.map((row) => row.task))));

	const table = shown.map((row, index) => {
		const { icon, color } = LOOK[row.state];
		const details = kept.filter((cells) => widest(cells) > 0).map((cells) => {
			const text = cells[index];
			return cells === columns.tokens || cells === columns.time ? text.padStart(widest(cells)) : cell(text, widest(cells));
		});
		return ` ${theme.fg(color, icon)} ${theme.bold(cell(row.agent, names))}  ${cell(row.task, task)}${details.length > 0 ? theme.fg("dim", `  ${details.join("  ")}`) : ""}`;
	});
	if (rows.length > shown.length) table.push(theme.fg("dim", `   +${rows.length - shown.length} more`));
	if (rows.length === 1) return table;

	const words = new Map<string, number>();
	for (const row of [...rows].sort((a, b) => Object.keys(LOOK).indexOf(a.state) - Object.keys(LOOK).indexOf(b.state))) {
		words.set(LOOK[row.state].word, (words.get(LOOK[row.state].word) ?? 0) + 1);
	}
	const left = ` ${theme.bold("Agents")}  ${[...words].map(([word, total]) => `${total} ${word}`).join(", ")}`;
	const tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
	const last = rows.some(isActive) ? now : Math.max(...rows.map((row) => row.endedAt ?? now));
	const right = `${tokens > 0 ? `${shortTokens(tokens)} tok, ` : ""}${duration(last - Math.min(...rows.map((row) => row.startedAt)))}`;
	const gap = width - visibleWidth(left) - visibleWidth(right);
	return [gap >= 2 ? `${left}${" ".repeat(gap)}${theme.fg("dim", right)}` : left, ...table];
}

export default function (pi: ExtensionAPI) {
	let ui: ExtensionContext["ui"] | undefined;
	let rows: Row[] = [];
	let requestRender: (() => void) | undefined;
	let requests = 0;
	// Finished agents stay up until the next message of the user, so nobody has to watch for the moment they end.
	let seenUntil = Date.now();
	// The snapshot has no tokens and the fleet drops an agent when it ends, so the last count is kept here.
	const fleetFacts = new Map<string, { tokens: number; goal?: string }>();

	const show = () => {
		if (!ui) return;
		if (rows.length === 0) {
			ui.setWidget(WIDGET, undefined);
			return;
		}
		if (requestRender) {
			requestRender();
			return;
		}
		ui.setWidget(
			WIDGET,
			(tui, theme) => {
				const timer = setInterval(() => {
					if (rows.some(isActive)) tui.requestRender();
				}, 1000);
				requestRender = () => tui.requestRender();
				return {
					...lines((width) => agentTable(rows, width, theme)),
					dispose() {
						clearInterval(timer);
						requestRender = undefined;
					},
				};
			},
			{ placement: "belowEditor" },
		);
	};

	const dropSeen = () => {
		rows = rows.filter((row) => isActive(row) || (row.endedAt ?? 0) > seenUntil);
	};

	const refresh = () => {
		const request = ++requests;
		const requestId = `${WIDGET}-${request}`;
		const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, (reply) => {
			off();
			const { fleet, asyncSnapshot } = (reply as StatusReply).data ?? {};
			if (!asyncSnapshot || request !== requests) return;
			const matched = new Set<string>();
			rows = asyncSnapshot.runs.flatMap((run) => agentNodes(run)).map((node) => {
				const agent = node.agent ?? node.label;
				// The two views share no id, and their start times differ by a few milliseconds.
				const live = fleet?.entries.find(
					(entry) => !matched.has(entry.key) && entry.agent === agent && (entry.role ?? node.label) === node.label && Math.abs(entry.startedAt - (node.startedAt ?? 0)) < SAME_START_MS,
				);
				if (live) {
					matched.add(live.key);
					fleetFacts.set(node.path, { tokens: live.tokens.total, goal: live.goal });
				}
				const facts = fleetFacts.get(node.path);
				return {
					agent: shortAgent(agent),
					task: oneLine(node.label === agent ? (facts?.goal ?? "") : node.label),
					model: shortModel(node.model),
					state: node.state,
					startedAt: node.startedAt ?? Date.now(),
					endedAt: node.endedAt,
					activity: oneLine(node.progressText ?? node.activity?.currentTool ?? ""),
					tokens: facts?.tokens ?? 0,
				};
			});
			dropSeen();
			show();
		});
		pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method: "status", params: {} });
	};

	pi.events.on("subagent:jobs-changed", () => {
		if (ui) refresh();
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui") ui = ctx.ui;
		seenUntil = Date.now();
	});
	pi.on("before_agent_start", (event) => {
		if (event.messageType !== "user") return;
		seenUntil = Date.now();
		dropSeen();
		show();
	});
	pi.on("session_shutdown", () => {
		ui?.setWidget(WIDGET, undefined);
		ui = undefined;
	});

	pi.registerToolRenderer((toolName, next) => {
		const native = next();
		if (toolName !== "subagent" || !native?.renderCall || !native.renderResult) return native;
		const { renderCall, renderResult } = native;
		const framed = (component: Component, pad: number): Component => {
			if (native.renderShell === "self") return component;
			const box = new Box(pad, 0);
			box.addChild(component);
			return box;
		};

		return {
			renderShell: "self",
			renderCall(args, theme, context) {
				const launch = (args ?? {}) as LaunchArgs;
				const tasks = Array.isArray(launch.tasks) ? launch.tasks : launch.agent ? [launch] : [];
				if (context.expanded || tasks.length === 0) return framed(renderCall(args, theme, { ...context, lastComponent: undefined }), context.outputPad);

				const pad = " ".repeat(context.outputPad);
				const bullet = theme.fg(context.isError ? "error" : context.isPartial ? "muted" : "success", "●");
				const kind = launch.async === false ? "" : "background ";
				const title = `${tasks.length} ${kind}agent${tasks.length === 1 ? "" : "s"} ${context.isError ? "failed to launch" : context.isPartial ? "launching" : "launched"}`;
				return lines(() => [
					`${pad}${bullet} ${theme.bold(title)}${context.isError ? "" : theme.fg("dim", " (↓ to manage)")}`,
					...tasks.map((task, index) => `${pad}  ${theme.fg("dim", index === tasks.length - 1 ? "└" : "├")} ${taskName(task)}`),
				]);
			},
			renderResult(result, options, theme, context) {
				// A background launch has nothing to report yet; errors and foreground runs do.
				const quiet = !options.expanded && !context.isError && (context.args as LaunchArgs)?.async !== false;
				if (quiet) return lines(() => []);
				return framed(renderResult(result, options, theme, { ...context, lastComponent: undefined }), context.outputPad);
			},
		};
	});
}
