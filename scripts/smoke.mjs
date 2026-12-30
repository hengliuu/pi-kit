// Loads this package the way pi does, in a throwaway config folder, and fails on anything pi would
// only print as a startup warning.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mock } from "node:test";
import { DefaultResourceLoader, UserMessageComponent, VERSION } from "@earendil-works/pi-coding-agent";

const root = resolve(import.meta.dirname, "..");
const agentDir = mkdtempSync(join(tmpdir(), "pi-kit-"));

try {
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [root] }));
	// slim-user-message.ts patches these, and pi does not promise to keep them.
	for (const method of ["rebuild", "render"]) {
		assert.equal(typeof UserMessageComponent.prototype[method], "function", `UserMessageComponent.${method} is gone`);
	}

	// claude-deny.ts reads the rules of the home folder, so the check brings its own.
	process.env.HOME = agentDir;
	mkdirSync(join(agentDir, ".claude"));
	const deny = ["Read(**/.env)", "Read(**/.env.*.local)", "Read(**/config.yaml)", "Read(**/*.pem)", "Read(~/.ssh/**)"];
	writeFileSync(join(agentDir, ".claude/settings.json"), JSON.stringify({ permissions: { deny } }));
	symlinkSync(join(agentDir, ".env"), join(agentDir, "innocent.txt"));
	writeFileSync(join(agentDir, ".env"), "FAKE=1");

	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir });
	await loader.reload();

	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.equal(extensions.length, readdirSync(join(root, "extensions")).length);

	const [guard] = extensions.find(({ path }) => path.endsWith("claude-deny.ts")).handlers.get("tool_call");
	const blocked = (toolName, input) => guard({ toolName, input }, { cwd: agentDir })?.block === true;
	for (const path of [".env", "@.env", "a/b/.env", "/x/.ENV", ".env.prod.local", "config/config.yaml", "k/a.pem", "~/.ssh/id_x", "innocent.txt"]) {
		assert.ok(blocked("read", { path }), `read ${path} got through`);
	}
	for (const path of [".env.example", "config.example.yaml", "src/env.ts", "x.env"]) assert.ok(!blocked("read", { path }), `read ${path} was blocked`);
	assert.ok(blocked("grep", { pattern: "KEY", glob: ".env*" }), "grep with a glob got through");
	assert.ok(!blocked("grep", { pattern: "config.yaml", path: "docs", glob: "*.ts" }), "a normal grep was blocked");
	for (const command of ["cat .env", "cd a && cat ./b/.env | head", "A=1 sudo cat .env", "grep -n KEY .env", "cat .env*", 'head -3 "a b/.env"', "x=$(cat .env)", "/bin/cat .env",
		"grep KEY < .env", "while read l; do echo $l; done < .env", "cat 2>/dev/null .env", "if true; then cat .env; fi", "timeout 5 cat .env",
		"find . -name .env -exec cat {} +", "head *.txt", "grep -e KEY .env", "rg -C 3 KEY .env"]) {
		assert.ok(blocked("bash", { command }), `${command} got through`);
	}
	for (const command of ["cat .env.example", "ls -la .env", "grep -rn config.yaml docs", "rg 'read .env first' README.md", 'git commit -m "cat .env"', "kubectl apply -f config.yaml",
		"rg -C 3 event.pem src", "rg -e event.pem src", "jq --arg id 5 .a.pem f.json", "yq eval .a.pem f.yaml", "echo x > .env", "cat a.txt > .env", "find . -name .env"]) {
		assert.ok(!blocked("bash", { command }), `${command} was blocked`);
	}

	const working = extensions.find(({ path }) => path.endsWith("claude-working.ts")).handlers;
	const emit = (name, event = {}) => working.get(name).forEach((handler) => handler(event, { mode: "tui", ui }));
	let row = "";
	const ui = { theme: { fg: (_color, text) => text }, setWorkingIndicator() {}, setWorkingMessage: (message) => (row = message) };
	const think = (...content) => {
		emit("message_update", { message: { role: "assistant", content } });
		mock.timers.tick(80);
		return row.replace(/ \([^(]*\)$/, "");
	};
	const thought = (thinking) => ({ type: "thinking", thinking });
	mock.timers.enable({ apis: ["setInterval", "Date"] });
	emit("session_start");
	emit("agent_start");
	const word = think();
	assert.match(word, /^\w+…$/);
	assert.equal(think(thought("I'm checking the san")), word, "a half-written clause was shown");
	assert.equal(think(thought("I'm checking the sandbox setup: schemas get a prefix")), "Checking the sandbox setup…");
	assert.equal(think(thought("I'm checking the sandbox setup: done.\n\nI'm wei")), "Checking the sandbox setup…");
	assert.equal(think(thought("Old one, done.\n\nSekarang saya sedang memeriksa `hotfix`. Lalu")), "Memeriksa hotfix…");
	assert.equal(think(thought("**Reading v1.2 config files**\n\n")), "Reading v1.2 config files…");
	const long = think(thought(`I need to ${"check every file ".repeat(9)}`));
	assert.ok(long.startsWith("Check every file") && long.length <= 45, long);
	assert.equal(think(thought("I'm running the tests."), { type: "toolCall", arguments: {} }), "Running the tests…");
	assert.equal(think(thought("I'm running the tests."), { type: "text", text: "Done" }), word, "a thought stayed up while the answer streams");
	const note = { type: "text", text: "Now the tests." };
	assert.equal(think(thought("I'm running the tests."), note, { type: "toolCall", arguments: {} }), "Running the tests…");
	assert.equal(think(thought('I’m reading the config.\n```json\n{\n  "a": 1\n}\n```\n')), "Reading the config…");
	assert.equal(think(thought("So far the tests pass, but")), "So far the tests pass…");
	assert.equal(think(thought("Now I'm going to fix the hook. Then")), "Fix the hook…");
	emit("agent_settled");
	mock.timers.reset();

	const { themes, diagnostics } = loader.getThemes();
	assert.deepEqual(diagnostics, []);
	const names = themes.map((theme) => theme.name);
	for (const file of readdirSync(join(root, "themes"))) assert.ok(names.includes(file.replace(".json", "")), `${file} did not load`);

	console.log(`pi ${VERSION}: ${extensions.length} extensions and ${readdirSync(join(root, "themes")).length} themes load`);
} finally {
	rmSync(agentDir, { recursive: true, force: true });
}
