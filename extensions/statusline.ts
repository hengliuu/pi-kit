/**
 * Footer that mirrors ~/.claude/statusline-command.sh:
 * dir | branch | model (thinking) | ctx [bar] used/window %, with a hint once it gets long | 5h % | 7d % | mem ✓ | extension statuses
 *
 * Plan usage comes from Anthropic's unified rate-limit response headers, which only
 * subscription (OAuth) responses carry, so it appears after the first Anthropic reply
 * and keeps its last value while a local model is active.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

async function isMemWorkerUp(): Promise<boolean> {
	try {
		const settings = JSON.parse(await readFile(join(homedir(), ".claude-mem", "settings.json"), "utf8"));
		const url = `http://${settings.CLAUDE_MEM_WORKER_HOST}:${settings.CLAUDE_MEM_WORKER_PORT}/api/health`;
		return (await fetch(url, { signal: AbortSignal.timeout(5000) })).ok;
	} catch {
		return false;
	}
}

// Every reply pays for the whole context again, so a long session costs most of its money past this point.
const LONG_CONTEXT = 300_000;

const formatTokens = (n: number) =>
	n >= 999_500 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;

export default function (pi: ExtensionAPI) {
	const planUsage: { h5?: number; d7?: number } = {};
	let requestRender: (() => void) | undefined;
	let memUp: boolean | undefined;

	const refreshMem = async () => {
		memUp = await isMemWorkerUp();
		requestRender?.();
	};

	pi.on("agent_end", () => {
		void refreshMem();
	});

	pi.on("after_provider_response", (event) => {
		let changed = false;
		for (const [key, value] of Object.entries(event.headers)) {
			const match = /^anthropic-ratelimit-unified-(5h|7d)-utilization$/i.exec(key);
			const ratio = Number(value);
			if (!match || !Number.isFinite(ratio)) continue;
			planUsage[match[1].toLowerCase() === "5h" ? "h5" : "d7"] = Math.round(ratio * 100);
			changed = true;
		}
		if (changed) requestRender?.();
	});

	pi.on("session_start", async (_event, ctx) => {
		if (!ctx.hasUI) return;
		void refreshMem();

		ctx.ui.setFooter((tui, theme, footerData) => {
			const unsub = footerData.onBranchChange(() => tui.requestRender());
			requestRender = () => tui.requestRender();
			const sep = theme.fg("dim", " | ");

			return {
				dispose() {
					unsub();
					requestRender = undefined;
				},
				invalidate() {},
				render(width: number): string[] {
					const parts: string[] = [];

					parts.push(theme.bold(theme.fg("accent", basename(ctx.cwd) || ctx.cwd)));

					const branch = footerData.getGitBranch();
					if (branch) parts.push(theme.fg("mdLink", branch));

					if (ctx.model) {
						const level = ctx.thinkingLevel && ctx.thinkingLevel !== "off" ? ` (${ctx.thinkingLevel})` : "";
						parts.push(theme.fg("dim", `${ctx.model.name || ctx.model.id}${level}`));
					}

					const usage = ctx.getContextUsage();
					if (usage?.tokens != null && usage.contextWindow > 0) {
						const pct = Math.min(100, Math.round((usage.tokens * 100) / usage.contextWindow));
						const filled = Math.floor(pct / 10);
						const long = usage.tokens >= LONG_CONTEXT;
						const color = pct >= 85 ? "error" : pct >= 60 || long ? "warning" : "success";
						const bar = theme.fg(color, "█".repeat(filled) + "░".repeat(10 - filled));
						parts.push(`${theme.fg("dim", "ctx [")}${bar}${theme.fg("dim", `] ${formatTokens(usage.tokens)}/${formatTokens(usage.contextWindow)} ${pct}%`)}${long ? theme.fg("warning", " try /tree") : ""}`);
					}

					for (const [label, pct] of [
						["5h", planUsage.h5],
						["7d", planUsage.d7],
					] as const) {
						if (pct == null) continue;
						const color = pct >= 85 ? "error" : pct >= 60 ? "warning" : "success";
						parts.push(`${theme.fg("dim", `${label} `)}${theme.fg(color, `${pct}%`)}`);
					}

					if (memUp != null) {
						parts.push(`${theme.fg("dim", "mem ")}${memUp ? theme.fg("success", "✓") : theme.fg("error", "✗")}`);
					}

					for (const status of footerData.getExtensionStatuses().values()) {
						if (status) parts.push(status);
					}

					return ["", truncateToWidth(` ${parts.join(sep)}`, width)];
				},
			};
		});
	});
}
