// The tests, run as Node runs src/ (type stripping, nothing built first); those named
// *.browser.test.ts run in Chromium through Playwright, as generated modules run in an app.

import { readFile } from "node:fs/promises";
import { playwright } from "@vitest/browser-playwright";
import type { Plugin } from "vite";
import { configDefaults, defineConfig } from "vitest/config";
import type { BrowserCommand } from "vitest/node";
import { generateRuntimeModule } from "./src/codegen.ts";
import { type Project, project } from "./tests/project.ts";

const BROWSER_TESTS = "tests/**/*.browser.test.ts";

/** tests/fixtures/<path>.astro in a project of Astro, started once and used one at a time. */
function fixtures() {
	let astro: Promise<Project> | undefined;
	let turn: Promise<unknown> = Promise.resolve();
	const inTurn = <T>(key: string, use: (p: Project, source: string) => T) => {
		astro ??= project();
		const started = astro;
		const done = turn.then(async () =>
			use(
				await started,
				await readFile(
					new URL(`tests/fixtures/${key}.astro`, import.meta.url),
					"utf8",
				),
			),
		);
		turn = done.catch(() => {});
		return done;
	};
	const prefix = "\0starbind:";
	/** `starbind:<path>`, generated as the integration does: from the template as Astro renders it. */
	const plugin: Plugin = {
		name: "starbind-fixtures",
		resolveId: (id) => (id.startsWith("starbind:") ? `\0${id}` : null),
		async load(id) {
			if (!id.startsWith(prefix)) return null;
			const key = id.slice(prefix.length);
			const { bindings } = await inTurn(key, (p, source) => p.parse(source));
			return generateRuntimeModule(key, bindings);
		},
		async buildEnd() {
			await (await astro)?.close();
		},
	};
	/** `commands.fixtureHtml(path, props)`: the template's HTML, as Astro renders it. */
	const fixtureHtml: BrowserCommand<[string, Record<string, unknown>?]> = (
		_,
		key,
		props,
	) => inTurn(key, (p, source) => p.html(source, props));
	return { plugin, commands: { fixtureHtml } };
}

const { plugin, commands } = fixtures();

export default defineConfig({
	test: {
		coverage: {
			// The table only: no report files.
			reporter: ["text"],
			include: ["src/**/*.ts"],
			thresholds: { lines: 100, branches: 100, functions: 100 },
		},
		projects: [
			{
				extends: true,
				test: {
					name: "node",
					include: ["tests/**/*.test.ts"],
					exclude: [...configDefaults.exclude, BROWSER_TESTS],
					// Only to end a test that hangs: a busy computer may take long for any.
					testTimeout: 60_000,
					hookTimeout: 60_000,
				},
			},
			{
				extends: true,
				plugins: [plugin],
				test: {
					name: "browser",
					include: [BROWSER_TESTS],
					browser: {
						enabled: true,
						provider: playwright(),
						headless: true,
						instances: [{ browser: "chromium" }],
						commands,
					},
				},
			},
		],
	},
});
