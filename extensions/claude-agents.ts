/**
 * Claude Code style view of pi-subagents: a tree of names when agents launch, and one live row per
 * running agent below the editor. pi-subagents' own widgets either name no agent or show only the run id.
 */

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Box, type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type Agent = {
	agent: string;
	role?: string;
	goal?: string;
	model?: string;
	startedAt: number;
	tokens: { total: number };
	activity?: string;
};
type StatusReply = { success: boolean; data?: { fleet?: { entries: Agent[]; omitted: number } } };
type LaunchTask = { agent?: string; label?: string; task?: string };
type LaunchArgs = LaunchTask & { tasks?: LaunchTask[]; async?: boolean };

const WIDGET = "claude-agents";

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const taskName = (task: LaunchTask): string => oneLine(task?.label ?? task?.task ?? task?.agent ?? "…");
const shortModel = (model = ""): string => model.replace(/^.*\//, "").replace(/^claude-/, "").replace(/-(\d+)-(\d+).*$/, " $1.$2");
const shortTokens = (total: number): string => (total < 1000 ? `${total}` : `${(total / 1000).toFixed(1)}k`);

function elapsed(since: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
	return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

const lines = (render: (width: number) => string[]): Component => ({
	invalidate() {},
	render: (width) => render(width).map((line) => truncateToWidth(line, width, "…")),
});

function agentRows(agents: Agent[], omitted: number, theme: Theme): string[] {
	const cells = agents.map((agent) => [agent.agent, shortModel(agent.model), `${shortTokens(agent.tokens.total)} tok`, elapsed(agent.startedAt)]);
	const widths = [0, 1, 2, 3].map((column) => Math.max(...cells.map((row) => visibleWidth(row[column]))));
	const rows = agents.map((agent, index) => {
		const columns = cells[index].map((cell, column) => cell + " ".repeat(widths[column] - visibleWidth(cell))).join("   ");
		const activity = agent.activity ? theme.fg("dim", ` · ${oneLine(agent.activity)}`) : "";
		return `  ○ ${theme.fg("warning", "RUN")}   ${theme.fg("dim", columns)}   ${oneLine(agent.role ?? agent.goal ?? "")}${activity}`;
	});
	return omitted > 0 ? [...rows, theme.fg("dim", `  +${omitted} more`)] : rows;
}

export default function (pi: ExtensionAPI) {
	let ui: ExtensionContext["ui"] | undefined;
	let agents: Agent[] = [];
	let omitted = 0;
	let requestRender: (() => void) | undefined;
	let requests = 0;

	const show = () => {
		if (!ui) return;
		if (agents.length === 0) {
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
				const timer = setInterval(() => tui.requestRender(), 1000);
				requestRender = () => tui.requestRender();
				return {
					...lines(() => agentRows(agents, omitted, theme)),
					dispose() {
						clearInterval(timer);
						requestRender = undefined;
					},
				};
			},
			{ placement: "belowEditor" },
		);
	};

	const refresh = () => {
		const request = ++requests;
		const requestId = `${WIDGET}-${request}`;
		const off = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, (data) => {
			off();
			const fleet = (data as StatusReply).data?.fleet;
			if (!fleet || request !== requests) return;
			// A workflow entry is only the wrapper around the agents listed next to it.
			agents = fleet.entries.filter((entry) => entry.agent !== "workflow");
			omitted = fleet.omitted;
			show();
		});
		pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method: "status", params: {} });
	};

	pi.events.on("subagent:jobs-changed", () => {
		if (ui) refresh();
	});
	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode === "tui") ui = ctx.ui;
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
