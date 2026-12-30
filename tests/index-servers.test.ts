// The integration in `astro dev` as a server starts, starts again, or is an adapter's or a tool's: what
// environment the templates run in, and which check goes on.

import fs, { rename } from "node:fs/promises";
import path from "node:path";
import { type AstroInlineConfig, dev } from "astro";
import { getViteConfig } from "astro/config";
import {
	createServer,
	type EnvironmentOptions,
	type RunnableDevEnvironment,
	type ViteDevServer,
} from "vite";
import { describe, expect, test, vi } from "vitest";
import { startVitest } from "vitest/node";
import starbind from "../src/index.ts";
import {
	checksEnded,
	eachServer,
	eventually,
	heldWrite,
	hold,
	settled,
} from "./app.ts";
import {
	astroDev,
	BROKEN,
	CARD,
	COLLIDE,
	checksBegun,
	declaredIds,
	heldModule,
	ownRuntime,
	recorded,
	root,
	running,
	srcDir,
	startsEarly,
	tell,
	told,
	types,
	typesWrites,
	vitePath,
	write,
} from "./integration.ts";
import { unwatched, withoutOptimizer } from "./project.ts";

/**
 * `astro dev` started with an `astro.config.mjs`, its first check ended. Astro reads the file
 * again, integrations and all, as `edit` writes another word in it: `config` gives the config of
 * a word.
 */
async function astroDevOfFile(
	word: string,
	config: (word: string) => AstroInlineConfig,
) {
	const edit = (word: string) =>
		write({
			"astro.config.mjs": `export default globalThis.given("${word}");`,
		});
	let server: ViteDevServer | undefined;
	vi.stubGlobal("given", (word: string) => ({
		...config(word),
		integrations: [
			recorded([]),
			withoutOptimizer,
			unwatched,
			eachServer((s) => {
				server ??= s;
			}),
		],
	}));
	await edit(word);
	running.push(await dev({ root, logLevel: "silent", server: { port: 0 } }));
	const vite = server as ViteDevServer;
	told.push(vite);
	await checksEnded(vite);
	return { edit, server: vite };
}

/** Whether a declaration of `id` has been written since, through the `fs` starbind writes with. */
function typesWritten() {
	const write = vi.spyOn(fs, "writeFile");
	return (id: string) =>
		write.mock.calls.some(([, text]) => `${text}`.includes(`readonly "${id}"`));
}

describe("the environment the templates run in", () => {
	test("where an adapter runs the server's code in a runtime of its own, which it starts before other plugins are given the server, the templates run in Astro's", async () => {
		await write({
			"src/ids.ts": `export const PLAN = "plan";`,
			// A module built into the adapter's runtime, which Node does not have.
			"src/Region.astro": `---\nimport { REGION } from "runtime:env";\n---\n<p id="region">{REGION}</p>`,
			"src/Separator.astro": `---\nimport { sep } from "node:path";\n---\n<p id="separator">{sep}</p>`,
			"src/pages/index.astro": `---\nimport Card from "../components/Card.astro";\nimport { PLAN } from "../ids";\n---\n<Card /><h1 id="title"></h1><p id={PLAN}></p>`,
		});
		const { errors, request } = await astroDev({
			vite: {
				environments: {
					ssr: ownRuntime,
					// Bundled, as Cloudflare's adapter has it once the server listens, the runtime
					// would be another module than the one the templates ran with at the start.
					astro: {
						optimizeDeps: {
							noDiscovery: false,
							include: ["astro/compiler-runtime"],
						},
					},
				},
				plugins: [startsEarly],
			},
		});
		// It waits for the check, which begins once every plugin has been given the server.
		expect(await request("/@id/__x00__starbind:components/Card")).toContain(
			'"title": _e0',
		);
		expect(await types()).toContain('readonly "title"');
		expect(await types()).toContain('readonly "plan"');
		expect(await types()).toContain('readonly "region"');
		expect(await types()).toContain('readonly "separator"');
		expect(errors).toEqual([
			`src/pages/index.astro:5: id "title" renders twice on this page: <h2> at src/components/Card.astro:1 through <Card> on line 5, and <h1> on line 5.`,
		]);
		await write({ "src/ids.ts": `export const PLAN = "edited";` });
		await eventually(async () => {
			expect(await types()).toContain('readonly "edited"');
		});
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "heading"');
		});
	});

	test("the templates resolve what they import as the pages do: by the `ssr` options of Vite's config, and the `resolve` and `define` of its `ssr` environment", async () => {
		const conditional = (name: string) => ({
			[`node_modules/${name}/package.json`]: `{ "name": "${name}", "type": "module", "exports": { "own": "./own.js", "default": "./index.js" } }`,
			[`node_modules/${name}/own.js`]: `export const ID = "own";`,
			[`node_modules/${name}/index.js`]: `export const ID = "default";`,
		});
		await write({
			...conditional("conditional"),
			// Node cannot import it, so that Vite has to run the package.
			"node_modules/styled/package.json": `{ "name": "styled", "type": "module", "exports": "./index.js" }`,
			"node_modules/styled/index.js": `import "./style.css";\nexport const ID = "styled";`,
			"node_modules/styled/style.css": "p { color: red }",
			"src/Uses.astro": `---\nimport { ID as OWN } from "conditional";\nimport { ID } from "styled";\n---\n<p id={OWN}></p><p id={ID}></p><p id={DEFINED}></p>`,
		});
		await astroDev({
			vite: {
				ssr: { noExternal: ["conditional", "styled"] },
				environments: {
					ssr: {
						define: { DEFINED: `"defined"` },
						resolve: { conditions: ["own"] },
					},
				},
			},
		});
		expect(await declaredIds("Uses")).toEqual(["own", "styled", "defined"]);
	});

	test("what Astro runs itself in the templates' environment, as its content config, is run with an edited module it imports, also where a check has had the server make that before", async () => {
		await write({
			"src/ids.ts": `export const ID = "first";`,
			"src/through.ts": `export { ID } from "./ids";`,
			"src/config.ts": `export { ID } from "./through";`,
			"src/Uses.astro": `---\nimport { ID } from "./through";\n---\n<p id={ID}></p>`,
		});
		const { request, server } = await astroDev();
		const { runner } = server.environments.astro as RunnableDevEnvironment;
		// Not named as the config is: Astro's content layer would write its files after the test.
		const load = async () => (await runner.import("/src/config.ts")).ID;
		expect(await load()).toBe("first");
		// Loaded by the browser too, Astro does not have the server's code run it again.
		await request("/src/ids.ts");
		await write({ "src/ids.ts": `export const ID = "second";` });
		await eventually(async () => {
			expect(await declaredIds("Uses")).toEqual(["second"]);
		});
		await checksEnded(server);
		expect(await load()).toBe("second");
	});

	test("the templates are as Astro's compile wrote them in Astro's own environment, not in the one the pages run in", async () => {
		const { server } = await astroDev({
			vite: {
				environments: { ssr: ownRuntime },
				plugins: [
					{
						name: "other",
						enforce: "pre",
						load(id) {
							return this.environment.name === "ssr" &&
								id.endsWith("/Card.astro")
								? `<p></p>${CARD}`
								: null;
						},
					},
				],
			},
		});
		// As the adapter's runtime renders a page with it.
		await server.environments.ssr.transformRequest(
			"/src/components/Card.astro",
		);
		await write({ "src/New.astro": `<p id="fresh"></p>` });
		await eventually(async () => {
			expect(await types()).toContain('readonly "fresh"');
		});
		expect(await types()).toContain('readonly "title"');
	});
});

describe("a check that fails", () => {
	test("a check that fails as the server starts is logged: the server starts, a component's module fails to load on the same error, but in the server's code, and an edit checks again", async () => {
		vi.spyOn(fs, "glob").mockImplementationOnce(() => {
			throw new Error("glob failed");
		});
		const { errors, module, server } = await astroDev();
		expect(errors).toEqual(["glob failed"]);
		await expect(module("starbind:components/Card")).rejects.toThrow(
			"[starbind] glob failed",
		);
		const onServer = await server.environments.ssr.transformRequest(
			"starbind:components/Card",
		);
		expect(onServer?.code).toContain("function bind(root)");
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "heading"');
		});
		expect(await module("starbind:components/Card")).toContain(
			'"heading": _e0',
		);
		await expect(module("starbind:Nowhere")).rejects.toThrow(
			'[starbind] Cannot find Astro component for "starbind:Nowhere".',
		);
	});

	test("the error of a check that failed is given for a missing component until the next one has read the templates: as that one goes on, a component's module gives what it found, and the missing one is not found", async () => {
		vi.spyOn(fs, "glob").mockImplementationOnce(() => {
			throw new Error("glob failed");
		});
		const { module, server } = await astroDev();
		const reading = heldModule(server, "src/components/Card.astro");
		const writing = heldWrite();
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await reading.begun();
		await expect(module("starbind:Nowhere")).rejects.toThrow(
			"[starbind] glob failed",
		);
		reading.release();
		await writing.begun();
		expect(await module("starbind:components/Card")).toContain(
			'"heading": _e0',
		);
		await expect(module("starbind:Nowhere")).rejects.toThrow(
			'[starbind] Cannot find Astro component for "starbind:Nowhere".',
		);
	});

	test("an error of starbind's own names it once, as it is logged and as a module fails to load on it", async () => {
		const { errors, module } = await astroDev({
			vite: {
				plugins: [
					{
						name: "changes-markup",
						enforce: "post",
						transform: (code, id) =>
							id.endsWith("/Card.astro")
								? { code: code.replace('"title"', '"other"'), map: null }
								: null,
					},
				],
			},
		});
		const error = `${vitePath(srcDir)}/components/Card.astro: a Vite plugin after Astro's compile changed the markup its templates write.`;
		expect(errors).toEqual([error]);
		await expect(module("starbind:components/Card")).rejects.toMatchObject({
			message: `[starbind] ${error}`,
		});
	});
});

describe("a server that starts, or starts again, as a check goes on", () => {
	test("an edit to an env file, on which Vite starts its server again, rewrites the types and the module", async () => {
		await write({
			".env": "PUBLIC_ID=first\n",
			"src/Env.astro": `<p id={import.meta.env.PUBLIC_ID}></p>`,
		});
		const { errors, module } = await astroDev();
		expect(await module("starbind:Env")).toContain('"first": _e0');
		await write({ ".env": "PUBLIC_ID=second\n" });
		await eventually(async () => {
			expect(await types()).toContain('readonly "second"');
		});
		await eventually(async () => {
			expect(await module("starbind:Env")).toContain('"second": _e0');
		});
		// The server started again is the one that sees the edits after it.
		await write({ "src/Env.astro": `<b id="edited"></b>` });
		await eventually(async () => {
			expect(await module("starbind:Env")).toContain('"edited": _e0');
		});
		expect(errors).toEqual([]);
	});

	test.each<[string, Record<string, EnvironmentOptions>]>([
		["", {}],
		[", in an adapter's runtime", { ssr: ownRuntime }],
	])(
		"Vitest, whose server starts before the check has ended%s, runs the tests after it: they import the module the check found",
		async (_, environments) => {
			await write({
				"src/pages/index.astro": `---\nimport { bind } from "starbind:components/Card";\nexport const setup = () => bind(document);\n---\n<p id="page"></p>`,
				"tests/card.test.ts": `import { bind } from "starbind:components/Card";\nimport { expect, test } from "vitest";\ntest("the module", () => {\n\texpect(String(bind)).toContain('"title": _e0');\n});`,
			});
			const config = await getViteConfig(
				{
					environments,
					logLevel: "silent",
					plugins: [
						startsEarly,
						{
							name: "slow",
							async transform(_, id) {
								if (id.endsWith("/Card.astro"))
									await new Promise((resolve) => setTimeout(resolve, 1_000));
								return null;
							},
						},
					],
				},
				{
					root,
					configFile: false,
					logLevel: "silent",
					integrations: [starbind(), withoutOptimizer],
				},
			)({ mode: "test", command: "serve" });
			const vitest = await startVitest(
				[],
				{ root, config: false, watch: false, reporters: [{}] },
				config,
			);
			expect(
				vitest.state.getTestModules().map((module) => module.state()),
			).toEqual(["passed"]);
			expect(await types()).toContain('readonly "page"');
		},
	);

	test("a server an adapter starts before other plugins are given it does not wait for the check that goes on in the one before it", async () => {
		await write({
			".env": "PUBLIC_ID=first\n",
			"src/Env.astro": `<p id={import.meta.env.PUBLIC_ID}></p>`,
		});
		let given = 0;
		const { server } = await astroDev({
			vite: {
				plugins: [
					startsEarly,
					{
						name: "given",
						configureServer() {
							given++;
						},
					},
				],
			},
		});
		const { begun, release } = heldModule(server, "src/components/Card.astro");
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await begun();
		await write({ ".env": "PUBLIC_ID=second\n" });
		await eventually(() => {
			expect(given).toBe(2);
		});
		release();
		await eventually(async () => {
			expect(await types()).toContain('readonly "second"');
		});
		expect(await types()).toContain('readonly "heading"');
	});

	test("a server an adapter starts before other plugins are given it is checked once, also where a check goes on in the one before it", async () => {
		await write({
			".env": "PUBLIC_ID=first\n",
			"src/Env.astro": `<p id={import.meta.env.PUBLIC_ID}></p>`,
		});
		const { server } = await astroDev({ vite: { plugins: [startsEarly] } });
		const checks = checksBegun();
		const { begun, release } = heldModule(server, "src/components/Card.astro");
		const { environments } = server;
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await begun();
		await write({ ".env": "PUBLIC_ID=second\n" });
		// Vite gives the server the new one's environments once that one has started.
		await eventually(() => {
			expect(server.environments).not.toBe(environments);
		});
		release();
		await checksEnded(server);
		expect(await types()).toContain('readonly "second"');
		// The edit's, and the new server's.
		expect(checks()).toBe(2);
	});

	test("a check that goes on as an adapter starts a new server, which a plugin has yet to refuse, ends, and writes the types of its edit", async () => {
		await write({ ".env": "PUBLIC_ID=first\n" });
		const refusing = hold();
		const refused = hold();
		const { server } = await astroDev({
			vite: {
				plugins: [
					startsEarly,
					{
						name: "refuses",
						async configureServer(s) {
							if (s.config.env.PUBLIC_ID !== "refused") return;
							refusing.release();
							await refused.held;
							throw new Error("refused");
						},
					},
				],
			},
		});
		const { begun, release } = heldModule(server, "src/components/Card.astro");
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await begun();
		await write({ ".env": "PUBLIC_ID=refused\n" });
		await refusing.held;
		release();
		await checksEnded(server);
		expect(await types()).toContain('readonly "heading"');
	});

	test("where Vite starts its server again as its first check goes on, that check ends, and the server starts", async () => {
		let starts = 0;
		const { errors, module } = await astroDev({
			vite: {
				plugins: [
					{
						name: "again",
						configureServer(s) {
							if (starts++ > 0) return;
							const close = vi.spyOn(s.environments.ssr, "close");
							const { begun, release } = heldModule(
								s,
								"src/components/Card.astro",
							);
							const again = async () => {
								await begun();
								s.restart();
								await eventually(() => {
									expect(close).toHaveBeenCalled();
								});
								release();
							};
							again();
						},
					},
				],
			},
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "title"');
		});
		expect(starts).toBe(2);
		expect(await module("starbind:components/Card")).toContain('"title": _e0');
		expect(errors).toEqual([]);
	});

	test("where Vite starts its server again as a check goes on, that check ends, none that waits for it begins, and the new server's gives what there is, and logs no diagnostic again", async () => {
		await write({
			".env": "PUBLIC_ID=first\n",
			"src/Env.astro": `<p id={import.meta.env.PUBLIC_ID}></p>`,
			"added/Broken.astro": BROKEN("x"),
			"added/C.astro": `<p id="c"></p>`,
		});
		let ended = false;
		const { errors, server } = await astroDev({
			vite: {
				plugins: [
					{
						name: "end",
						buildEnd() {
							ended = true;
						},
					},
				],
			},
		});
		const checks = checksBegun();
		const writes = typesWrites();
		// Both come at once: held at the second, the check has logged what the first has.
		const { begun, release } = heldModule(server, "src/added/C.astro");
		await rename(path.join(root, "added"), path.join(srcDir, "added"));
		tell("add", "src/added/Broken.astro");
		tell("add", "src/added/C.astro");
		await begun();
		await write({ ".env": "PUBLIC_ID=second\n" });
		await eventually(() => {
			expect(ended).toBe(true);
		});
		release();
		await eventually(async () => {
			expect(await types()).toContain('readonly "second"');
		});
		expect(await types()).toContain('readonly "c"');
		await settled();
		expect(errors).toEqual([
			COLLIDE("x").replace("src/Broken", "src/added/Broken"),
		]);
		expect(checks()).toBe(2);
		expect(writes()).toBe(1);
	});

	test("where `astro.config.mjs` is edited as a check goes on, that check ends, and writes nothing over the new server's", async () => {
		await write({ "src/Word.astro": `<p id={__WORD__}></p>` });
		const { edit, server } = await astroDevOfFile("first", (word) => ({
			vite: { define: { __WORD__: JSON.stringify(word) } },
		}));
		const { begun, release } = heldModule(server, "src/Word.astro");
		await write({
			"src/Word.astro": `<p id={__WORD__}></p><b id="added"></b>`,
		});
		await begun();
		await edit("second");
		await eventually(async () => {
			expect(await types()).toContain('readonly "second"');
		});
		release();
		await settled();
		expect(await types()).toContain('readonly "second"');
		expect(await types()).toContain('readonly "added"');
	});

	test("where `astro.config.mjs` is edited and a plugin refuses the server Vite starts with it, after it has started for an adapter, the one before goes on, and the types follow it", async () => {
		await write({ "src/Word.astro": `<p id={__WORD__}></p>` });
		let refused = false;
		const { edit } = await astroDevOfFile("first", (word) => ({
			vite: {
				define: { __WORD__: JSON.stringify(word) },
				plugins: [
					startsEarly,
					{
						name: "refuses",
						configureServer() {
							if (word !== "refused") return;
							refused = true;
							throw new Error("refused");
						},
					},
				],
			},
		}));
		const written = typesWritten();
		await edit("refused");
		await eventually(() => {
			expect(refused).toBe(true);
		});
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "heading"');
		});
		expect(await types()).toContain('readonly "first"');
		expect(written("refused")).toBe(false);
	});

	test.each([
		["", []],
		[", after it has started for an adapter", [startsEarly]],
	])(
		"where the server Vite starts again fails%s, the one before goes on, and the types follow it",
		async (_, plugins) => {
			await write({
				".env": "PUBLIC_ID=first\n",
				"src/Env.astro": `<p id={import.meta.env.PUBLIC_ID}></p>`,
			});
			let failed = false;
			await astroDev({
				vite: {
					plugins: [
						...plugins,
						{
							name: "refuses",
							configureServer(s) {
								if (s.config.env.PUBLIC_ID !== "refused") return;
								failed = true;
								throw new Error("refused");
							},
						},
					],
				},
			});
			const written = typesWritten();
			await write({ ".env": "PUBLIC_ID=refused\n" });
			await eventually(() => {
				expect(failed).toBe(true);
			});
			await write({
				"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
			});
			await eventually(async () => {
				expect(await types()).toContain('readonly "heading"');
			});
			expect(await types()).toContain('readonly "first"');
			expect(written("refused")).toBe(false);
		},
	);

	test("where Vite starts its server again before the first has started, and that fails, the first is checked as it starts", async () => {
		const configured = hold();
		const started = hold();
		let starts = 0;
		const { errors } = await astroDev({
			vite: {
				plugins: [
					{
						name: "again",
						async configureServer(s) {
							if (starts++ === 0) {
								s.restart();
								return configured.held;
							}
							configured.release();
							await started.held;
							throw new Error("refused");
						},
						buildStart: () => started.release(),
					},
				],
			},
		});
		expect(starts).toBe(2);
		expect(await types()).toContain('readonly "title"');
		expect(errors).toEqual([]);
	});

	test("where a tool's own server, made with Astro's getViteConfig, starts again and a plugin refuses it as it starts, the one before goes on, and the types follow it", async () => {
		await write({
			".env": "PUBLIC_ID=first\n",
			"src/Env.astro": `<p id={import.meta.env.PUBLIC_ID}></p>`,
		});
		const config = await getViteConfig(
			{
				root,
				logLevel: "silent",
				// It starts as it is made, once every plugin has been given it.
				server: { middlewareMode: true, ws: false },
				plugins: [
					{
						name: "refuses",
						async buildStart() {
							const { env } = this.environment.getTopLevelConfig();
							if (env.PUBLIC_ID !== "refused") return;
							await eventually(async () => {
								expect(await types()).toContain('readonly "refused"');
							});
							throw new Error("refused");
						},
					},
				],
			},
			{
				root,
				configFile: false,
				logLevel: "silent",
				integrations: [starbind(), withoutOptimizer, unwatched],
			},
		)({ mode: "development", command: "serve" });
		const server = await createServer({ ...config, configFile: false });
		running.push({ stop: () => server.close() });
		told.push(server);
		await eventually(async () => {
			expect(await types()).toContain('readonly "first"');
		});
		const written = typesWritten();
		await write({ ".env": "PUBLIC_ID=refused\n" });
		await eventually(() => {
			expect(written("refused")).toBe(true);
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "first"');
		});
	});
});
