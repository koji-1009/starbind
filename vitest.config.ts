// The tests, run as Node runs src/ (type stripping, nothing built first); those named
// *.browser.test.ts run in Chromium through Playwright, as generated modules run in an app.

import { readFile } from "node:fs/promises";
import { playwright } from "@vitest/browser-playwright";
import type { Plugin } from "vite";
import { configDefaults, defineConfig } from "vitest/config";
import { generateRuntimeModule } from "./src/codegen.ts";
import { parseAstroBindings } from "./src/parser.ts";

const BROWSER_TESTS = "tests/**/*.browser.test.ts";

/** `starbind:<path>` for tests/fixtures/<path>.astro, generated as the integration does. */
function fixtureModules(): Plugin {
	const prefix = "\0starbind:";
	return {
		name: "starbind-fixtures",
		resolveId: (id) => (id.startsWith("starbind:") ? `\0${id}` : null),
		async load(id) {
			if (!id.startsWith(prefix)) return null;
			const key = id.slice(prefix.length);
			const source = await readFile(
				new URL(`tests/fixtures/${key}.astro`, import.meta.url),
				"utf8",
			);
			return generateRuntimeModule(key, parseAstroBindings(source).bindings);
		},
	};
}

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
				},
			},
			{
				extends: true,
				plugins: [fixtureModules()],
				test: {
					name: "browser",
					include: [BROWSER_TESTS],
					browser: {
						enabled: true,
						provider: playwright(),
						headless: true,
						instances: [{ browser: "chromium" }],
					},
				},
			},
		],
	},
});
