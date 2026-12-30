// The integration's Vite plugin: the ids it resolves, the modules it loads, and what the check does where
// a plugin or the server's code asks for them. What the integration does besides is in the
// `index-*.test.ts` files.

import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Plugin, ViteDevServer } from "vite";
import { beforeEach, describe, expect, test } from "vitest";
import starbind from "../src/index.ts";
import { eventually, settled } from "./app.ts";
import {
	astroBuild,
	astroDev,
	CARD,
	heldModule,
	root,
	srcDir,
	types,
	vitePath,
	write,
} from "./integration.ts";

test("the integration is named starbind, and its Vite plugin vite-plugin-starbind", async () => {
	expect(starbind().name).toBe("starbind");
	const { server } = await astroDev();
	expect(
		server.config.plugins.some(
			(p: Plugin) => p.name === "vite-plugin-starbind",
		),
	).toBe(true);
});

describe("the Vite plugin", () => {
	test("resolves starbind: ids and nothing else", async () => {
		const { server } = await astroDev();
		const resolve = (id: string) =>
			server.environments.client.pluginContainer.resolveId(id);
		expect(await resolve("starbind:components/Card")).toMatchObject({
			id: "\0starbind:components/Card",
		});
		expect(await resolve("/src/components/Card.astro")).toMatchObject({
			id: vitePath(path.join(srcDir, "components/Card.astro")),
		});
	});

	test("names the ids it resolves and loads in its hooks' filters, so that Vite calls them for no other", async () => {
		const { server } = await astroDev();
		const { resolveId, load } = server.config.plugins.find(
			(p) => p.name === "vite-plugin-starbind",
		) as Plugin;
		const filterOf = (hook: unknown) =>
			(hook as { filter: { id: RegExp } }).filter.id.source;
		expect([filterOf(resolveId), filterOf(load)]).toEqual([
			"^starbind:",
			"^\0starbind:",
		]);
	});

	test("loads the module of a component and, in astro dev, watches its file", async () => {
		const { module } = await astroDev();
		expect(
			await module("starbind:components/Card"),
		).toBe(`function find(root, id) {
	if (id === "") return null;
	const selector = "#" + CSS.escape(id);
	return root.matches?.(selector) ? root : root.querySelector(selector);
}

function required(root, id) {
	const element = find(root, id);
	if (element === null)
		throw new Error("[starbind] Missing required bound element with id " + JSON.stringify(id) + " in component \\"components/Card\\".");
	return element;
}

export function bind(root) {
	const _e0 = required(root, "title");
	return {
		"title": _e0,
	};
}
`);
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await module("starbind:components/Card")).toContain(
				'"heading": _e0',
			);
		});
	});

	test("watches the modules a component imports, so that an edit to one reloads the module", async () => {
		await write({
			"src/ids.ts": `export const PLAN = "plan";`,
			"src/Uses.astro": `---\nimport { PLAN } from "./ids";\n---\n<p id={PLAN}></p>`,
		});
		const { module } = await astroDev();
		expect(await module("starbind:Uses")).toContain('"plan": _e0');
		await write({ "src/ids.ts": `export const PLAN = "edited";` });
		await eventually(async () => {
			expect(await module("starbind:Uses")).toContain('"edited": _e0');
		});
	});

	describe("a module's ids are read as the server renders them, with the server's resolution, in every environment", () => {
		/** A package whose `browser` condition names another file than the server's. */
		beforeEach(async () => {
			await write({
				"node_modules/cond/package.json": `{ "name": "cond", "type": "module", "exports": { "browser": "./browser.js", "default": "./index.js" } }`,
				"node_modules/cond/index.js": `export const PLAN = "on-server";`,
				"node_modules/cond/browser.js": `export const PLAN = "in-browser";`,
				"src/Cond.astro": `---\nimport { PLAN } from "cond";\n---\n<p id={PLAN}></p>`,
				"src/pages/index.astro": `<p></p><script>import { PLAN } from "cond"; import { bind } from "starbind:Cond"; globalThis.found = [PLAN, bind(document)];</script>`,
			});
		});

		test("in a build", async () => {
			await astroBuild();
			expect(await types()).toContain('readonly "onServer"');
			// Astro writes a script that imports nothing once bundled into the page.
			const code = await readFile(path.join(root, "dist/index.html"), "utf8");
			expect(code).toContain("in-browser");
			expect(code).toContain("on-server");
		});

		test("in astro dev", async () => {
			const { module } = await astroDev();
			expect(await types()).toContain('readonly "onServer"');
			expect(await module("starbind:Cond")).toContain('"onServer": _e0');
		});
	});

	test("rejects a component that is missing or outside srcDir", async () => {
		await write({ "Outside.astro": `<p></p>` });
		const { module } = await astroDev();
		await expect(module("starbind:components/Nope")).rejects.toThrow(
			'[starbind] Cannot find Astro component for "starbind:components/Nope".',
		);
		await expect(module("starbind:../Outside")).rejects.toThrow(
			'[starbind] "starbind:../Outside" is outside srcDir.',
		);
	});

	test("a build finds only the components it checked as it started", async () => {
		await write({
			"src/pages/index.astro": `<p></p><script>import { bind } from "starbind:Later"; bind(document);</script>`,
		});
		await expect(
			astroBuild({}, [
				{
					name: "later",
					hooks: {
						"astro:build:start": async () => {
							await write({ "src/Later.astro": `<p id="later"></p>` });
						},
					},
				},
			]),
		).rejects.toThrow(
			'[starbind] Cannot find Astro component for "starbind:Later".',
		);
	});

	describe("code the server runs, and the check as well, may import a component's module, which fails on nothing there", () => {
		beforeEach(async () => {
			await write({
				"src/form.ts": `import { bind } from "starbind:Form";\nexport const FORM = "form";\nexport const setup = () => bind(document);`,
				// Before src/Form.astro in path order: checked first.
				"src/Early.astro": `---\nimport { FORM } from "./form";\n---\n<b id={\`early-\${FORM}\`}></b>`,
				"src/Form.astro": `---\nimport { FORM } from "./form";\n---\n<p id={FORM}></p>`,
			});
		});

		test("in a build", async () => {
			await astroBuild();
			expect(await types()).toContain('readonly "earlyForm"');
			expect(await types()).toContain('readonly "form"');
		});

		test("in astro dev, as files change", async () => {
			const { module } = await astroDev();
			expect(await types()).toContain('readonly "earlyForm"');
			expect(await types()).toContain('readonly "form"');
			await write({
				"src/Form.astro": `---\nimport { FORM } from "./form";\n---\n<p id={\`\${FORM}-edited\`}></p>`,
			});
			await eventually(async () => {
				expect(await types()).toContain('readonly "formEdited"');
			});
			expect(await module("starbind:Form")).toContain('"formEdited": _e0');
		});

		test("in astro dev, where a Vite plugin runs it to load what a template reads: the check, which waits for the plugin, ends, and the server gives the module it found from then on", async () => {
			await write({
				"src/Form.astro": `---\nimport { FORM } from "virtual:form";\n---\n<p id={FORM}></p>`,
			});
			let given: ViteDevServer;
			const { server } = await astroDev({
				vite: {
					plugins: [
						{
							name: "runs",
							configureServer(s) {
								given = s;
							},
							resolveId: (id) =>
								id === "virtual:form" ? "\0virtual:form" : null,
							async load(id) {
								if (id !== "\0virtual:form") return null;
								const { FORM } = await given.ssrLoadModule("/src/form.ts");
								return `export const FORM = ${JSON.stringify(FORM)};`;
							},
						},
					],
				},
			});
			expect(await types()).toContain('readonly "form"');
			const module =
				await server.environments.ssr.transformRequest("starbind:Form");
			expect(module?.code).toContain('"form": _e0');
		});
	});

	test("where a Vite plugin takes the browser's module of a component to load what a template reads, a check, which waits for the plugin, ends", async () => {
		await write({
			"src/First.astro": `---\nimport { ID } from "virtual:first";\n---\n<p id={ID}></p>`,
		});
		let given: ViteDevServer;
		await astroDev({
			vite: {
				plugins: [
					{
						name: "takes",
						configureServer(s) {
							given = s;
						},
						resolveId: (id) =>
							/^virtual:(first|later)$/.test(id) ? `\0${id}` : null,
						async load(id) {
							const [, name] = /^\0virtual:(first|later)$/.exec(id) ?? [];
							if (name === undefined) return null;
							// As the server starts, no check has found the component yet.
							await given.environments.client
								.transformRequest("starbind:components/Card")
								.catch(() => null);
							return `export const ID = "${name}";`;
						},
					},
				],
			},
		});
		expect(await types()).toContain('readonly "first"');
		await write({
			"src/Later.astro": `---\nimport { ID } from "virtual:later";\n---\n<p id={ID}></p>`,
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "later"');
		});
	});

	test.each([
		["another id", CARD.replace('"title"', '"heading"'), '"heading": _e0'],
		["only a diagnostic", CARD + CARD, "starbind:components/Card?diagnostic"],
	])(
		"the browser's request for a component's module waits for the check of the last change, and is given what it finds, also where Vite took the module before: %s",
		async (_, edited, found) => {
			await write({ "src/entry.ts": `import "starbind:components/Card";` });
			const { module, request, server } = await astroDev();
			const url = "/@id/__x00__starbind:components/Card";
			expect(await request("/src/entry.ts")).toContain(`import "${url}"`);
			const { begun, release } = heldModule(
				server,
				"src/components/Card.astro",
			);
			await write({ "src/components/Card.astro": edited });
			await begun();
			// As Vite takes the modules a script imports, ahead of the browser.
			expect(await module("starbind:components/Card")).toContain(
				'"title": _e0',
			);
			const requested = request(url);
			await settled();
			release();
			expect(await requested).toContain(found);
		},
	);

	test("a syntax error is Astro's to report: the module still loads", async () => {
		await write({ "src/Layout.astro": `<div id="x">{</div>` });
		const { module } = await astroDev();
		expect(await module("starbind:Layout")).toBe(
			"export function bind(root) {\n\treturn {\n\t};\n}\n",
		);
	});
});
