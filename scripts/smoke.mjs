// Loads this package the way pi does, in a throwaway config folder, and fails on anything pi would
// only print as a startup warning.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DefaultResourceLoader, UserMessageComponent, VERSION } from "@earendil-works/pi-coding-agent";

const root = resolve(import.meta.dirname, "..");
const agentDir = mkdtempSync(join(tmpdir(), "pi-kit-"));

try {
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [root] }));
	// slim-user-message.ts patches these, and pi does not promise to keep them.
	for (const method of ["rebuild", "render"]) {
		assert.equal(typeof UserMessageComponent.prototype[method], "function", `UserMessageComponent.${method} is gone`);
	}

	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir });
	await loader.reload();

	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.equal(extensions.length, readdirSync(join(root, "extensions")).length);

	const { themes, diagnostics } = loader.getThemes();
	assert.deepEqual(diagnostics, []);
	const names = themes.map((theme) => theme.name);
	for (const file of readdirSync(join(root, "themes"))) assert.ok(names.includes(file.replace(".json", "")), `${file} did not load`);

	console.log(`pi ${VERSION}: ${extensions.length} extensions and ${readdirSync(join(root, "themes")).length} themes load`);
} finally {
	rmSync(agentDir, { recursive: true, force: true });
}
