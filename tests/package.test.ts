// What the package publishes: src/ is the library, compiled one to one into dist/.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "vitest";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));

/** The exports entries: the files an app loads. TypeScript reads the .d.ts beside each. */
const entries: string[] = Object.values(pkg.exports);

test("every entry point is a dist/ file built from a source in src/", () => {
	for (const entry of entries) {
		const m = /^\.\/dist\/(.+)\.js$/.exec(entry);
		assert.ok(m, `${entry} is not in dist/`);
		assert.ok(existsSync(new URL(`src/${m[1]}.ts`, root)), entry);
	}
});

test("the package ships the entry points", () => {
	for (const entry of entries)
		assert.ok(
			(pkg.files as string[]).some((f) =>
				entry.replace(/^\.\//, "").startsWith(`${f}/`),
			),
			entry,
		);
});

test("the README links the docs the package ships, by relative paths", () => {
	const readme = readFileSync(new URL("README.md", root), "utf8");
	assert.doesNotMatch(readme, /github\.com\/koji-1009\/starbind\/blob\//);
	const linked = readme.match(/(?<=\]\()(?!https?:|#)[^)#]+/g);
	const docs = [
		"docs/diagnostics.md",
		"docs/guide.md",
		"docs/specification.md",
		"docs/starbinddata.md",
		"docs/starbindpage.md",
	];
	assert.deepEqual([...new Set(linked)].sort(), docs);
	for (const path of docs) assert.ok(existsSync(new URL(path, root)), path);
	assert.ok(pkg.files.includes("docs"));
});

test("the main entry exports the three integrations only: parser and codegen are internal", async () => {
	assert.deepEqual(Object.keys(await import("../src/index.ts")).sort(), [
		"default",
		"starbinddata",
		"starbindpage",
	]);
});

test("starbind/json exports scriptJson only, and imports nothing", async () => {
	assert.equal(pkg.exports["./json"], "./dist/script-json.js");
	const source = new URL("src/script-json.ts", root);
	assert.deepEqual(Object.keys(await import(source.href)), ["scriptJson"]);
	assert.doesNotMatch(readFileSync(source, "utf8"), /^import /m);
});

test("the package depends on Astro as a peer, as the README states", () => {
	assert.equal(pkg.peerDependencies.astro, "^7.5.0");
	assert.equal(pkg.dependencies, undefined);
});

// A range would fail `npm install` in an app that has another TypeScript and no starbinddata.
test("what only starbinddata needs is an optional peer, of any version: it tells of one it cannot use", () => {
	const { astro: _, ...optional } = pkg.peerDependencies;
	assert.deepEqual(optional, {
		"@astrojs/ts-content-mapper": "*",
		typescript: "*",
	});
	assert.deepEqual(pkg.peerDependenciesMeta, {
		"@astrojs/ts-content-mapper": { optional: true },
		typescript: { optional: true },
	});
});
