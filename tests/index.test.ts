// The integration through its hooks, with Astro and Vite replaced by what they pass.

import fs, { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AstroIntegrationLogger } from "astro";
import type { Plugin } from "vite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import starbind from "../src/index.ts";

const CARD = `<article><h2 id="title"></h2></article>`;
/** A template with an error at line 2: the second element with the same id. */
const BROKEN = (id: string) => `<p id="${id}-a"></p>\n<p id="${id}_a"></p>`;
const COLLIDE = (id: string) =>
	`src/Broken.astro:2: ids "${id}-a" and "${id}_a" collide on "${id}A".`;

let root: string;
let srcDir: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "starbind-"));
	srcDir = path.join(root, "src");
	await mkdir(path.join(srcDir, "components"), { recursive: true });
	await writeFile(path.join(srcDir, "components/Card.astro"), CARD);
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

function fakeLogger() {
	return { error: vi.fn() };
}

/** A path as Vite writes it, in ids and in the files it passes: with `/`, on Windows too. */
const vitePath = (p: string) => p.split(path.sep).join("/");

/**
 * Vite's resolution, as the plugin is given it: a relative path, the `@/` alias of srcDir, or
 * a package in node_modules, as written, with `.ts` added, or as a folder's `index.ts`; a
 * virtual module; and a dependency Vite optimizes, whose file may not be written yet. An id
 * may carry a query.
 */
async function resolveLikeVite(specifier: string, importer: string) {
	if (specifier.startsWith("virtual:")) return { id: `\0${specifier}` };
	if (specifier.startsWith("optimized:"))
		return {
			id: vitePath(path.join(root, "node_modules/.vite/deps/dep.js?v=1")),
		};
	const base = specifier.startsWith("@/")
		? path.join(srcDir, specifier.slice(2))
		: /^\.\.?\//.test(specifier)
			? path.resolve(path.dirname(importer), specifier)
			: path.join(root, "node_modules", specifier);
	for (const file of [base, `${base}.ts`, path.join(base, "index.ts")]) {
		const stat = await fs.stat(file).catch(() => null);
		if (stat?.isFile()) return { id: `${vitePath(file)}?v=1` };
	}
	return null;
}

type Fn = (...args: never[]) => unknown;
/** A hook as a function, whether Vite's plugin gives it bare or as `{ handler }`. */
function hook<T extends Fn>(h: T | { handler: T } | undefined): T {
	if (h === undefined) throw new Error("missing hook");
	return typeof h === "function" ? h : h.handler;
}

/** The dev server configured, its SSR environment resolving with `resolveId`. */
function configureServer(plugin: Plugin, resolveId = resolveLikeVite): void {
	hook(plugin.configureServer as Fn)({
		environments: { ssr: { pluginContainer: { resolveId } } },
	} as never);
}

/**
 * Vite calls hotUpdate for an edited, added or removed file, once per environment, with
 * the modules it reloads; `loaded` are the module ids the environment has. It reloads a
 * module itself when a file load watches changes (tests/astro.test.ts).
 */
async function hotUpdate(
	plugin: Plugin,
	file: string,
	timestamp: number,
	loaded: string[] = [],
	type: "create" | "update" | "delete" = "update",
) {
	const environment = {
		moduleGraph: {
			getModuleById: (id: string) => (loaded.includes(id) ? { id } : undefined),
		},
	};
	return hook(plugin.hotUpdate as Fn).call(
		{ environment } as never,
		{ type, file: vitePath(file), timestamp, modules: [] } as never,
	);
}

/**
 * Vite's resolved config, as Astro's Vite has it: `env` with the variables of `envPrefix`,
 * which Astro sets, and the values Astro defines.
 */
function viteConfig(
	command: "dev" | "build",
	config: Record<string, unknown>,
): never {
	const dev = command === "dev";
	const mode = dev ? "development" : "production";
	return {
		root,
		mode,
		envDir: root,
		envPrefix: "PUBLIC_",
		env: { BASE_URL: "/", MODE: mode, DEV: dev, PROD: !dev },
		define: {},
		...config,
	} as never;
}

/**
 * The integration set up as Astro sets it up: the plugin, and the types file it injects.
 * `updated` is the config as other integrations' setup left it, which astro:config:done passes.
 */
async function setup(
	command: "dev" | "build" = "build",
	{
		site,
		vite: userVite,
		updated = { site, vite: userVite },
	}: {
		site?: string;
		vite?: Record<string, unknown>;
		updated?: {
			site?: string | undefined;
			vite?: Record<string, unknown> | undefined;
		};
	} = {},
) {
	const logger = fakeLogger();
	const integration = starbind();
	let vite: { plugins: Plugin[]; optimizeDeps: unknown } | undefined;
	await hook(integration.hooks["astro:config:setup"])({
		command,
		config: {
			root: pathToFileURL(`${root}/`),
			srcDir: pathToFileURL(`${srcDir}/`),
			site,
			vite: userVite,
		},
		updateConfig: (c: { vite: NonNullable<typeof vite> }) => {
			vite = c.vite;
		},
		logger: logger as unknown as AstroIntegrationLogger,
	} as never);
	const plugin = vite?.plugins[0];
	if (plugin === undefined) throw new Error("no plugin");

	const injectedFile = path.join(
		root,
		".astro/integrations/starbind/types.d.ts",
	);
	// The declarations, which the injected file references.
	const typesFile = path.join(
		root,
		".astro/integrations/starbind/bindings.d.ts",
	);
	const injected: string[] = [];
	const filenames: string[] = [];
	const done = () =>
		hook(integration.hooks["astro:config:done"])({
			config: {
				root: pathToFileURL(`${root}/`),
				srcDir: pathToFileURL(`${srcDir}/`),
				...updated,
			},
			injectTypes: ({
				filename,
				content,
			}: {
				filename: string;
				content: string;
			}) => {
				filenames.push(filename);
				injected.push(content);
				return pathToFileURL(injectedFile);
			},
			logger,
		} as never);
	/**
	 * Astro's config done, then Vite started as it starts. A server, astro dev's or the one
	 * astro build starts to sync content, is configured first, and runs buildStart in its
	 * client environment only; a build without one runs it in each environment, a server's
	 * first. `resolve` is the resolution of the environment that runs it.
	 */
	const start = async ({
		server = command === "dev",
		resolve = resolveLikeVite,
		config = {},
	}: {
		server?: boolean;
		resolve?: typeof resolveLikeVite;
		config?: Record<string, unknown>;
	} = {}) => {
		await done();
		await hook(plugin.configResolved as Fn)(viteConfig(command, config));
		if (server) configureServer(plugin);
		await hook(plugin.buildStart as Fn).call({ resolve } as never);
	};
	const types = () => readFile(typesFile, "utf8");
	return {
		integration,
		vite,
		plugin,
		logger,
		done,
		start,
		types,
		injected,
		filenames,
		typesFile,
	};
}

/**
 * The plugin's load, as an environment calls it; `resolve` is that environment's resolution,
 * which for the client may differ from the server's.
 */
async function load(plugin: Plugin, id: string, resolve = resolveLikeVite) {
	const watched: string[] = [];
	const ctx = {
		resolve,
		addWatchFile: (f: string) => watched.push(f),
		error: (message: string): never => {
			throw new Error(message);
		},
	};
	const resolved = hook(plugin.resolveId as Fn).call(ctx, id as never);
	const code = await hook(plugin.load as Fn).call(ctx, resolved as never);
	return { code, watched };
}

test("the integration is named starbind, and its Vite plugin vite-plugin-starbind", async () => {
	const { integration, plugin } = await setup();
	expect(integration.name).toBe("starbind");
	expect(plugin.name).toBe("vite-plugin-starbind");
});

describe("the declarations and diagnostics, as Vite starts", () => {
	test("types.d.ts is injected as a reference to bindings.d.ts, which starbind writes before Vite starts if missing, with no declaration, and as Vite starts with a declaration for every .astro file under srcDir in path order", async () => {
		await writeFile(path.join(srcDir, "Plain.astro"), `<p></p>`);
		// Only the extension is taken off the path: `starbind:x.astro.d/Card`.
		await mkdir(path.join(srcDir, "x.astro.d"));
		await writeFile(path.join(srcDir, "x.astro.d/Card.astro"), `<p></p>`);
		const { done, start, types, injected, filenames } = await setup();
		await done();
		expect(filenames).toEqual(["types.d.ts"]);
		expect(injected).toEqual(['/// <reference path="./bindings.d.ts" />\n']);
		expect(await types()).toBe(
			`// Auto-generated by starbind. Do not edit manually.
/* eslint-disable */
`,
		);
		await start();
		// In path order, by code unit: "P" before "c", and "c" before "x".
		expect(await types()).toBe(
			`// Auto-generated by starbind. Do not edit manually.
/* eslint-disable */

declare module "starbind:Plain" {
	export interface Refs {
	}

	export function bind(root: ParentNode): Refs;
}

declare module "starbind:components/Card" {
	export interface Refs {
		/** Bound to <h2> \`id="title"\` (eager required) in \`src/components/Card.astro\` */
		readonly "title": (HTMLElementTagNameMap extends { "h2": infer E } ? E : HTMLElementDeprecatedTagNameMap extends { "h2": infer E } ? E : HTMLElement);
	}

	export function bind(root: ParentNode): Refs;
}

declare module "starbind:x.astro.d/Card" {
	export interface Refs {
	}

	export function bind(root: ParentNode): Refs;
}
`,
		);
	});

	test("bindings.d.ts, once written, is kept as Astro loads its config again", async () => {
		const { done, start, types } = await setup();
		await start();
		const written = await types();
		await done();
		expect(await types()).toBe(written);
	});

	test("a diagnostic fails the build", async () => {
		await writeFile(path.join(srcDir, "Broken.astro"), BROKEN("x"));
		const { start } = await setup();
		await expect(start()).rejects.toThrow(`[starbind] ${COLLIDE("x")}`);
	});

	test("in dev a diagnostic is logged, so the server starts; loading the module fails", async () => {
		await writeFile(path.join(srcDir, "Broken.astro"), BROKEN("x"));
		const { start, logger, types, plugin } = await setup("dev");
		await start();
		expect(await types()).toContain('declare module "starbind:Broken"');
		expect(logger.error).toHaveBeenCalledWith(COLLIDE("x"));
		await expect(load(plugin, "starbind:Broken")).rejects.toThrow(
			`[starbind] ${COLLIDE("x")}`,
		);
	});

	test("a template's imports are read as Vite resolves them, from the file each is imported by: relative paths, aliases and packages; a virtual module, or one not found or not written, is left to run time", async () => {
		await mkdir(path.join(root, "shared"));
		await mkdir(path.join(root, "node_modules/pkg"), { recursive: true });
		await writeFile(
			path.join(root, "shared/ids.ts"),
			`import { PREFIX } from "./prefix"; export const SHARED = \`\${PREFIX}-shared\`;`,
		);
		await writeFile(
			path.join(root, "shared/prefix.ts"),
			`export const PREFIX = "nested";`,
		);
		await writeFile(
			path.join(srcDir, "alias.ts"),
			`export const ALIAS = "from-alias";`,
		);
		await writeFile(
			path.join(root, "node_modules/pkg/index.ts"),
			`export const PACKAGE = "from-package";`,
		);
		await writeFile(
			path.join(srcDir, "Uses.astro"),
			`---
import { SHARED } from "../shared/ids";
import { ALIAS } from "@/alias";
import { PACKAGE } from "pkg";
import { VIRTUAL } from "virtual:ids";
import { MISSING } from "./missing";
import { UNWRITTEN } from "optimized:dep";
---
<p id={SHARED}></p><p id={ALIAS}></p><p id={PACKAGE}></p><p id={VIRTUAL}></p><p id={MISSING}></p><p id={UNWRITTEN}></p>`,
		);
		const { start, types } = await setup();
		await start();
		const props = [...(await types()).matchAll(/readonly "(\w+)"/g)].map(
			(m) => m[1],
		);
		expect(props).toEqual([
			"nestedShared",
			"fromAlias",
			"fromPackage",
			"VIRTUAL",
			"MISSING",
			"UNWRITTEN",
			// src/components/Card.astro, after src/Uses.astro in path order.
			"title",
		]);
	});

	test("a syntax error is Astro's to report: the build goes on", async () => {
		await writeFile(
			path.join(srcDir, "Layout.astro"),
			`<div hidden id="x">{</div>`,
		);
		const { start, types } = await setup();
		await start();
		expect(await types()).toContain('declare module "starbind:Layout" {');
	});

	/** Each binding of the types written: its name, and whether it is required. */
	const kinds = async (types: () => Promise<string>) =>
		[
			...(await types()).matchAll(
				/\(([^)]+)\) in `src\/Env\.astro` \*\/\n\t\treadonly "(\w+)"/g,
			),
		].map((m) => [m[2], m[1]]);

	describe("import.meta.env", () => {
		// What Vitest sets in the process, which Astro would set over Vite's env as well.
		beforeEach(() => {
			for (const key of ["MODE", "DEV", "PROD", "SSR", "BASE_URL"])
				vi.stubEnv(key, undefined);
		});
		afterEach(() => {
			vi.unstubAllEnvs();
		});

		test("is what the build defines for the server: Vite's env, SSR, Astro's defines, and over them the variables of the env files and of the process Astro gives the server; Astro.site and Astro.generator are Astro's", async () => {
			vi.stubEnv("FROM_PROCESS", "proc");
			await writeFile(
				path.join(root, ".env"),
				"SECRET=s\nPUBLIC_SHOWN=p\nnot-a-name=x\n",
			);
			await writeFile(
				path.join(srcDir, "Env.astro"),
				`{import.meta.env.PROD && <p id="prod"></p>}
{import.meta.env.DEV && <p id="dev"></p>}
{import.meta.env.SSR && <p id={import.meta.env.MODE}></p>}
<p id={import.meta.env.PUBLIC_SHOWN}></p>
<p id={import.meta.env.SECRET}></p>
<p id={import.meta.env.SITE}></p>
<p id={import.meta.env.CODE}></p>
{import.meta.env.ASSETS_PREFIX ?? <p id="no-prefix"></p>}
<p id={Astro.site.hostname}></p>
<p id={Astro.generator.split(" ")[0]}></p>
<p id={import.meta.env.FROM_PROCESS}></p>`,
			);
			const { start, types } = await setup("build", {
				site: "https://example.com/",
			});
			await start({
				config: {
					env: {
						BASE_URL: "/",
						MODE: "production",
						DEV: false,
						PROD: true,
						PUBLIC_SHOWN: "p",
					},
					define: {
						"import.meta.env.SITE": '"https://example.com/"',
						"import.meta.env.ASSETS_PREFIX": "undefined",
						"import.meta.env.CODE": "globalThis.code",
						"process.env.OTHER": '"o"',
					},
				},
			});
			expect(await kinds(types)).toEqual([
				["prod", "eager required"],
				["production", "eager required"],
				["p", "eager required"],
				["s", "eager required"],
				["httpsExampleCom", "eager required"],
				["envCODE", "found on each call"],
				["noPrefix", "eager required"],
				["exampleCom", "eager required"],
				["Astro", "eager required"],
				["proc", "eager required"],
			]);
		});

		test("Astro reads the env files from the envDir and with the prefixes its Vite config sets; with envDir false, the process only", async () => {
			vi.stubEnv("FROM_PROCESS", "proc");
			await mkdir(path.join(root, "env"));
			await writeFile(path.join(root, "env/.env"), "SECRET=s\nMINE_X=m\n");
			await writeFile(
				path.join(srcDir, "Env.astro"),
				`<p id={import.meta.env.SECRET}></p><p id={import.meta.env.MINE_X}></p><p id={import.meta.env.FROM_PROCESS}></p>`,
			);
			const { start, types } = await setup("dev", {
				vite: { envDir: path.join(root, "env"), envPrefix: ["MINE_"] },
			});
			await start();
			expect(await kinds(types)).toEqual([
				// A prefixed variable is Vite's to give, in env: here it gives none, so it is
				// `undefined`, which renders no id.
				["s", "eager required"],
				["proc", "eager required"],
			]);
			const without = await setup("dev", { vite: { envDir: false } });
			await without.start();
			expect(await kinds(without.types)).toEqual([["proc", "eager required"]]);
		});

		test("the config is read as every integration's setup left it, at astro:config:done", async () => {
			await writeFile(path.join(root, ".env"), "SECRET=s\nMINE_X=m\n");
			await writeFile(
				path.join(srcDir, "Env.astro"),
				`<p id={Astro.site.hostname}></p><p id={import.meta.env.MINE_X}></p><p id={import.meta.env.SECRET}></p>`,
			);
			const { start, types } = await setup("build", {
				site: "https://set.example/",
				updated: {
					site: "https://updated.example/",
					vite: { envPrefix: "SECRET" },
				},
			});
			await start();
			expect(await kinds(types)).toEqual([
				["updatedExample", "eager required"],
				// Not of the prefix any more: Astro gives it the server.
				["m", "eager required"],
			]);
		});
	});

	test("a JSON module's top-level keys are named exports, unless Vite's `json.namedExports` is false", async () => {
		await writeFile(
			path.join(srcDir, "ids.json"),
			`{ "card": "card", "a-b": "dashed" }`,
		);
		await writeFile(
			path.join(srcDir, "Env.astro"),
			`---\nimport { card } from "./ids.json";\nimport ids from "./ids.json";\n---\n<p id={card}></p><p id={ids["a-b"]}></p>`,
		);
		const named = await setup();
		await named.start();
		// The whole is an object every module that imports it may change.
		expect(await kinds(named.types)).toEqual([
			["card", "eager required"],
			["idsAB", "found on each call"],
		]);
		const off = await setup();
		await off.start({ config: { json: { namedExports: false } } });
		expect(await kinds(off.types)).toEqual([
			["card", "found on each call"],
			["idsAB", "found on each call"],
		]);
	});
});

describe("the Vite plugin", () => {
	test("resolves starbind: ids and nothing else", async () => {
		const { plugin } = await setup();
		const resolve = (id: string) =>
			hook(plugin.resolveId as Fn).call({}, id as never);
		expect(resolve("starbind:components/Card")).toBe(
			"\0starbind:components/Card",
		);
		expect(resolve("./other")).toBeNull();
		expect(await hook(plugin.load as Fn).call({}, "/other.ts" as never)).toBe(
			null,
		);
	});

	test("loads the module of a component and, in astro dev, watches its file", async () => {
		const { plugin, start } = await setup("dev");
		await start();
		const { code, watched } = await load(plugin, "starbind:components/Card");
		expect(code).toBe(`function find(root, id) {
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
		// As Vite writes a file, which it resolves a watched file as.
		expect(watched).toEqual([
			vitePath(path.join(srcDir, "components/Card.astro")),
		]);
	});

	test("watches the modules a component imports, so that an edit to one reloads the module: Vite resolves a watched file as an import, so only files that exist", async () => {
		await writeFile(path.join(srcDir, "ids.ts"), `export const PLAN = "plan";`);
		await writeFile(
			path.join(srcDir, "Uses.astro"),
			`---\nimport { PLAN } from "./ids";\nimport { LATER } from "./later";\n---\n<p id={PLAN}></p><p id={LATER}></p>`,
		);
		const { plugin, start } = await setup("dev");
		await start();
		const { code, watched } = await load(plugin, "starbind:Uses");
		expect(code).toContain('"plan": _e0');
		expect(watched).toEqual([
			vitePath(path.join(srcDir, "Uses.astro")),
			vitePath(path.join(srcDir, "ids.ts")),
		]);
	});

	describe("a module's ids are read as the server renders them, with the server's resolution, in every environment", () => {
		/** A package whose `browser` condition names another file than the server's. */
		beforeEach(async () => {
			await mkdir(path.join(root, "node_modules/cond"), { recursive: true });
			await writeFile(
				path.join(root, "node_modules/cond/index.ts"),
				`export const PLAN = "on-server";`,
			);
			await writeFile(
				path.join(root, "node_modules/cond/browser.ts"),
				`export const PLAN = "in-browser";`,
			);
			await writeFile(
				path.join(srcDir, "Cond.astro"),
				`---\nimport { PLAN } from "cond";\n---\n<p id={PLAN}></p>`,
			);
		});
		const resolveInBrowser = (specifier: string, importer: string) =>
			resolveLikeVite(
				specifier === "cond" ? "cond/browser.ts" : specifier,
				importer,
			);

		test("in a build, as the templates were checked", async () => {
			const { plugin, start } = await setup();
			await start();
			const { code, watched } = await load(
				plugin,
				"starbind:Cond",
				resolveInBrowser,
			);
			expect(code).toContain('"onServer": _e0');
			// A build reloads nothing.
			expect(watched).toEqual([]);
		});

		test("in a build that syncs content first, as the SSR environment of the server it syncs with resolves, though that server checks them in its client environment", async () => {
			const { plugin, start, types } = await setup();
			await start({ server: true, resolve: resolveInBrowser });
			expect(await types()).toContain('readonly "onServer"');
			const { code } = await load(plugin, "starbind:Cond", resolveInBrowser);
			expect(code).toContain('"onServer": _e0');
		});

		test("in astro dev, as the dev server's SSR environment resolves, from the first check, which the server runs in its client environment", async () => {
			const { plugin, start, types } = await setup("dev");
			await start({ resolve: resolveInBrowser });
			expect(await types()).toContain('readonly "onServer"');
			const { code } = await load(plugin, "starbind:Cond", resolveInBrowser);
			expect(code).toContain('"onServer": _e0');
		});
	});

	test("rejects a component that is missing or outside srcDir", async () => {
		await writeFile(path.join(root, "Outside.astro"), `<p></p>`);
		const { plugin } = await setup();
		await expect(load(plugin, "starbind:components/Nope")).rejects.toThrow(
			'[starbind] Cannot find Astro component for "starbind:components/Nope".',
		);
		await expect(load(plugin, "starbind:../Outside")).rejects.toThrow(
			'[starbind] "starbind:../Outside" is outside srcDir.',
		);
	});

	test("a build finds only the components it checked as it started", async () => {
		const { plugin, start } = await setup();
		await start();
		await writeFile(path.join(srcDir, "Later.astro"), `<p id="later"></p>`);
		await expect(load(plugin, "starbind:Later")).rejects.toThrow(
			'[starbind] Cannot find Astro component for "starbind:Later".',
		);
	});

	test("a syntax error is Astro's to report: the module still loads", async () => {
		await writeFile(path.join(srcDir, "Layout.astro"), `<div id="x">{</div>`);
		const { plugin, start } = await setup();
		await start();
		const { code } = await load(plugin, "starbind:Layout");
		expect(code).toBe("export function bind(root) {\n\treturn {\n\t};\n}\n");
	});

	describe("dev server", () => {
		test("an edited component rewrites the types once", async () => {
			const { plugin, start, typesFile } = await setup("dev");
			await start();
			await writeFile(typesFile, "");
			const file = path.join(srcDir, "components/Card.astro");
			await writeFile(file, CARD.replace('"title"', '"heading"'));

			await hotUpdate(plugin, file, 1);
			expect(await readFile(typesFile, "utf8")).toContain('readonly "heading"');

			// The same change in another environment: no second rewrite.
			await writeFile(typesFile, "");
			await hotUpdate(plugin, file, 1);
			expect(await readFile(typesFile, "utf8")).toBe("");
		});

		test("a rewrite waits for the one before it, so that the last change is the one written", async () => {
			const { plugin, start, typesFile } = await setup("dev");
			await start();
			const file = path.join(srcDir, "components/Card.astro");
			// The first rewrite reads the files, then its write is held.
			let release = () => {};
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			const write = fs.writeFile;
			const spy = vi
				.spyOn(fs, "writeFile")
				.mockImplementationOnce(async (...args) => {
					await held;
					return write(...args);
				});
			await writeFile(file, CARD.replace('"title"', '"first"'));
			const first = hotUpdate(plugin, file, 1);
			await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));

			await writeFile(file, CARD.replace('"title"', '"second"'));
			const second = hotUpdate(plugin, file, 2);
			await new Promise((resolve) => setTimeout(resolve, 100));
			release();
			await Promise.all([first, second]);
			spy.mockRestore();
			expect(await readFile(typesFile, "utf8")).toContain('readonly "second"');
		});

		test("an added or removed component rewrites the types", async () => {
			const { plugin, start, typesFile } = await setup("dev");
			await start();
			const added = path.join(srcDir, "New.astro");
			await writeFile(added, `<p id="fresh"></p>`);
			await hotUpdate(plugin, added, 1, [], "create");
			expect(await readFile(typesFile, "utf8")).toContain(
				'declare module "starbind:New"',
			);
			await rm(added);
			await hotUpdate(plugin, added, 2, [], "delete");
			expect(await readFile(typesFile, "utf8")).not.toContain(
				'declare module "starbind:New"',
			);
		});

		test("an edited or added module that a component's imports name rewrites the types", async () => {
			await writeFile(
				path.join(srcDir, "ids.ts"),
				`export const PLAN = "first";`,
			);
			await writeFile(
				path.join(srcDir, "Uses.astro"),
				`---\nimport { PLAN } from "./ids";\nimport { LATER } from "./later";\n---\n<p id={PLAN}></p><p id={LATER}></p>`,
			);
			const { plugin, start, typesFile } = await setup("dev");
			await start();

			await writeFile(
				path.join(srcDir, "ids.ts"),
				`export const PLAN = "second";`,
			);
			await hotUpdate(plugin, path.join(srcDir, "ids.ts"), 1);
			expect(await readFile(typesFile, "utf8")).toContain('readonly "second"');

			await writeFile(
				path.join(srcDir, "later.ts"),
				`export const LATER = "later";`,
			);
			await hotUpdate(plugin, path.join(srcDir, "later.ts"), 2, [], "create");
			expect(await readFile(typesFile, "utf8")).toContain('readonly "later"');
		});

		test("a module a component's imports name, added after the component loaded, reloads the component's module", async () => {
			await writeFile(
				path.join(srcDir, "Uses.astro"),
				`---\nimport { LATER } from "./later";\n---\n<p id={LATER}></p>`,
			);
			const { plugin, start } = await setup("dev");
			await start();
			await load(plugin, "starbind:Uses");
			const later = path.join(srcDir, "later.ts");
			await writeFile(later, `export const LATER = "later";`);

			// Reloaded in an environment that has loaded it; another has nothing to reload.
			expect(
				await hotUpdate(plugin, later, 1, ["\0starbind:Uses"], "create"),
			).toEqual([{ id: "\0starbind:Uses" }]);
			expect(await hotUpdate(plugin, later, 1, [], "create")).toBeUndefined();
			// Another file changed: Vite reloads what it reloads.
			const card = path.join(srcDir, "components/Card.astro");
			expect(
				await hotUpdate(plugin, card, 2, ["\0starbind:Uses"]),
			).toBeUndefined();

			// Loaded again, the module watches the file, which Vite then reloads it for.
			const { watched } = await load(plugin, "starbind:Uses");
			expect(watched).toContain(vitePath(later));
			expect(
				await hotUpdate(plugin, later, 3, ["\0starbind:Uses"]),
			).toBeUndefined();
		});

		test("an edit to a module a component's imports came to name in the change before, while that change is still checked, rewrites the types", async () => {
			const ids = path.join(srcDir, "ids.ts");
			await writeFile(ids, `export const PLAN = "first";`);
			const uses = path.join(srcDir, "Uses.astro");
			await writeFile(uses, `<p id="plain"></p>`);
			const { plugin, start, typesFile } = await setup("dev");
			await start();
			// The check of the change before has read the files; its write is held.
			let release = () => {};
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			const write = fs.writeFile;
			const spy = vi
				.spyOn(fs, "writeFile")
				.mockImplementationOnce(async (...args) => {
					await held;
					return write(...args);
				});
			await writeFile(
				uses,
				`---\nimport { PLAN } from "./ids";\n---\n<p id={PLAN}></p>`,
			);
			const imported = hotUpdate(plugin, uses, 1);
			await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));

			await writeFile(ids, `export const PLAN = "second";`);
			const edited = hotUpdate(plugin, ids, 2);
			release();
			await Promise.all([imported, edited]);
			spy.mockRestore();
			expect(await readFile(typesFile, "utf8")).toContain('readonly "second"');
		});

		test("a module that failed to load on a diagnostic is reloaded by an edit to a module it read, which Vite does not link to it", async () => {
			await writeFile(
				path.join(srcDir, "ids.ts"),
				`export const IDS = { a: "plan-type", b: "plan_type" } as const;`,
			);
			await writeFile(
				path.join(srcDir, "Uses.astro"),
				`---\nimport { IDS } from "./ids";\n---\n<p id={IDS.a}></p><p id={IDS.b}></p>`,
			);
			const { plugin, start } = await setup("dev");
			await start();
			await expect(load(plugin, "starbind:Uses")).rejects.toThrow("collide");
			const ids = path.join(srcDir, "ids.ts");
			await writeFile(
				ids,
				`export const IDS = { a: "plan-type", b: "plan-kind" } as const;`,
			);
			expect(await hotUpdate(plugin, ids, 1, ["\0starbind:Uses"])).toEqual([
				{ id: "\0starbind:Uses" },
			]);

			// Loaded, it is linked to the file it read: Vite reloads it.
			await load(plugin, "starbind:Uses");
			expect(
				await hotUpdate(plugin, ids, 2, ["\0starbind:Uses"]),
			).toBeUndefined();
		});

		test("a module that failed to load on a diagnostic is reloaded by an edit to its own template, which Vite does not link to it", async () => {
			const broken = path.join(srcDir, "Broken.astro");
			await writeFile(broken, BROKEN("x"));
			const { plugin, start } = await setup("dev");
			await start();
			await expect(load(plugin, "starbind:Broken")).rejects.toThrow(
				COLLIDE("x"),
			);
			await writeFile(broken, `<p id="fixed"></p>`);
			expect(await hotUpdate(plugin, broken, 1, ["\0starbind:Broken"])).toEqual(
				[{ id: "\0starbind:Broken" }],
			);

			// Loaded, it is linked to its template: Vite reloads it.
			await load(plugin, "starbind:Broken");
			expect(
				await hotUpdate(plugin, broken, 2, ["\0starbind:Broken"]),
			).toBeUndefined();
		});

		test("each diagnostic is logged once, until it changes", async () => {
			const broken = path.join(srcDir, "Broken.astro");
			await writeFile(broken, BROKEN("x"));
			const { plugin, start, logger } = await setup("dev");
			await start();
			expect(logger.error).toHaveBeenCalledTimes(1);

			// An edit elsewhere logs nothing again.
			const card = path.join(srcDir, "components/Card.astro");
			await writeFile(card, CARD.replace('"title"', '"heading"'));
			await hotUpdate(plugin, card, 1);
			expect(logger.error).toHaveBeenCalledTimes(1);

			// A changed diagnostic is logged.
			await writeFile(broken, BROKEN("y"));
			await hotUpdate(plugin, broken, 2);
			expect(logger.error).toHaveBeenLastCalledWith(COLLIDE("y"));
			expect(logger.error).toHaveBeenCalledTimes(2);
		});

		test("files that are not components under srcDir, nor read by one, are left alone", async () => {
			const { plugin, start, typesFile } = await setup("dev");
			await start();
			await writeFile(typesFile, "");
			await hotUpdate(plugin, path.join(srcDir, "a.ts"), 1);
			await hotUpdate(plugin, path.join(root, "Outside.astro"), 2);
			expect(await readFile(typesFile, "utf8")).toBe("");
		});

		test("a types file that cannot be written is logged", async () => {
			const { plugin, start, typesFile, logger } = await setup("dev");
			await start();
			// A directory where the file should be: the write fails.
			await rm(typesFile);
			await mkdir(typesFile);
			await hotUpdate(plugin, path.join(srcDir, "components/Card.astro"), 1);
			expect(logger.error).toHaveBeenCalledWith(
				expect.stringContaining("EISDIR"),
			);
		});
	});
});

describe("pages", () => {
	/** Astro's routes: the project's pages, an endpoint, a page since removed, an injected page. */
	const route = (type: string, entrypoint: string, pattern: string) => ({
		type,
		entrypoint,
		pattern,
		params: [],
		isPrerendered: true,
	});
	const ROUTES = [
		route("page", "src/pages/index.astro", "/"),
		route("endpoint", "src/pages/api.ts", "/api"),
		route("redirect", "src/pages/old.astro", "/old"),
		route("page", "src/pages/removed.astro", "/removed"),
		route("page", "node_modules/pkg/Injected.astro", "/injected"),
	];

	const INDEX = `src/pages/index.astro`;
	const SITE_TITLE = `${INDEX}:12: id "site-title" renders twice on this page: <h1> at src/layouts/Base.astro:1 through <Layout> on line 11, and <h1> on line 12.`;
	const TITLE = `${INDEX}:14: id "title" renders twice on this page: <h2> at src/components/Card.astro:1 through <UI.Card> on line 13, and <h2> at src/components/Card.astro:1 through <UI.nested.Card> on line 14.`;
	const SITE_FOOTER = `${INDEX}:15: id "site-footer" renders twice on this page: <footer> at src/layouts/Layout.astro:4 through <Layout> on line 11, and <p> on line 15.`;
	const BADGE = (by: string) =>
		`${INDEX}:16: id "badge" renders twice on this page: <span> at src/components/ui/Badge.astro:1 through <Badge> on line 16, and <span> at src/components/ui/Badge.astro:1 through <${by}> on line 16.`;
	const WIDGET = `${INDEX}:17: id "widget" renders twice on this page: <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 17, and <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 17.`;
	const INJECTED = `node_modules/pkg/Injected.astro:4: id "widget" renders twice on this page: <aside> on line 4, and <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 4.`;
	const TWICE = `node_modules/pkg/Injected.astro:4: id "twice" renders twice on this page: <i> on line 4, and <b> on line 4.`;

	beforeEach(async () => {
		await mkdir(path.join(srcDir, "pages"));
		await mkdir(path.join(srcDir, "layouts"));
		await mkdir(path.join(srcDir, "components/ui"));
		await mkdir(path.join(root, "node_modules/pkg"), { recursive: true });
		await writeFile(
			path.join(srcDir, "layouts/Base.astro"),
			`<html><body><header><h1 id="site-title"></h1></header><slot /><slot name="footer" /></body></html>`,
		);
		// A layout that wraps another passes its own slot on.
		await writeFile(
			path.join(srcDir, "layouts/Layout.astro"),
			`---\nimport Base from "./Base.astro";\n---\n<Base><main><slot /></main><footer slot="footer" id="site-footer"></footer></Base>`,
		);
		await writeFile(
			path.join(srcDir, "components/ui/Badge.astro"),
			`<span id="badge"></span>`,
		);
		// A module that re-exports components: by name, by default, through `export *` (here in
		// a cycle) and `export * as`; types and values are no components.
		await writeFile(
			path.join(srcDir, "components/ui/index.ts"),
			[
				`export { type Props, default as Card } from "../Card.astro";`,
				`export type { T } from "./t.ts";`,
				`export * from "./more.ts";`,
				`export * as nested from "./nested.ts";`,
				`import Shown from "./Badge.astro";`,
				`export default Shown;`,
				`export { Shown as Also };`,
				`export const value = 1;`,
			].join("\n"),
		);
		await writeFile(
			path.join(srcDir, "components/ui/more.ts"),
			`export { default as Badge } from "./Badge.astro";\nexport * from "./index.ts";`,
		);
		await writeFile(
			path.join(srcDir, "components/ui/nested.ts"),
			`export { default as Card } from "../Card.astro";\nexport default function () {}`,
		);
		await writeFile(
			path.join(root, "node_modules/pkg/Widget.astro"),
			`<aside id="widget"></aside>`,
		);
		// A component that renders itself, and a slot it is passed nothing for.
		await writeFile(
			path.join(srcDir, "components/Tree.astro"),
			`---\nimport Tree from "./Tree.astro";\n---\n<ul id="tree"><Tree /><slot /></ul>`,
		);
		// A page an integration injects, from a package: outside srcDir, no template check of its
		// own reports ids it renders twice, so the page check does.
		await writeFile(
			path.join(root, "node_modules/pkg/Injected.astro"),
			`---\nimport Widget from "pkg/Widget.astro";\n---\n<Widget /><aside id="widget"></aside><i id="twice"></i><b id="twice"></b>`,
		);
		await writeFile(
			path.join(srcDir, "pages/index.astro"),
			`---
import Layout from "@/layouts/Layout.astro";
import * as UI from "../components/ui/index.ts";
import { Badge } from "../components/ui/index.ts";
import Def from "../components/ui/index.ts";
import Widget from "pkg/Widget.astro";
import Virtual from "virtual:thing";
import Gone from "./Gone.astro";
import Missing from "../components/ui/missing.ts"; import Tree from "../components/Tree.astro"; import { Named } from "../components/Card.astro";
---
<Layout>
	<h1 id="site-title"></h1>
	<UI.Card />
	<UI.nested.Card />
	<p id="site-footer"></p>
	<Badge /><UI.Badge /><Def />
	<Widget /><Widget />
	<Virtual /><Gone /><UI.value.X /><UI.Nope /><Missing /><Unimported /><Tree /><Named />
</Layout>`,
		);
	});

	const routesResolved = (
		integration: ReturnType<typeof starbind>,
		logger: unknown,
		routes: unknown[] = ROUTES,
	) =>
		hook(integration.hooks["astro:routes:resolved"])({
			routes,
			logger,
		} as never);

	test("a build fails on a page that renders an id twice through its components, found as Vite finds them", async () => {
		const { integration, plugin, done, logger } = await setup();
		await done();
		await routesResolved(integration, logger);
		const buildStart = () =>
			hook(plugin.buildStart as Fn).call({ resolve: resolveLikeVite } as never);
		await expect(buildStart()).rejects.toThrow(`[starbind] ${SITE_TITLE}`);
		// Another environment's build: the pages were checked.
		await expect(buildStart()).resolves.toBeUndefined();
	});

	test("the dev server logs them, and checks again as files change", async () => {
		const { integration, plugin, done, logger } = await setup("dev");
		await done();
		// Before the server is there, nothing resolves: the pages wait for it.
		await routesResolved(integration, logger);
		expect(logger.error).not.toHaveBeenCalled();

		let resolveId: typeof resolveLikeVite = resolveLikeVite;
		configureServer(plugin, (s, i) => resolveId(s, i));
		const buildStart = () =>
			hook(plugin.buildStart as Fn).call({ resolve: resolveLikeVite } as never);
		await buildStart();
		const messages = () => logger.error.mock.calls.map(([message]) => message);
		expect(messages()).toEqual([
			SITE_TITLE,
			TITLE,
			SITE_FOOTER,
			BADGE("UI.Badge"),
			BADGE("Def"),
			WIDGET,
			INJECTED,
			TWICE,
		]);

		// Started once; the same routes again report nothing new.
		logger.error.mockClear();
		await buildStart();
		await routesResolved(integration, logger);
		expect(messages()).toEqual([]);

		// A module the components are found through changes: the page is reported again.
		const nested = path.join(srcDir, "components/ui/nested.ts");
		await writeFile(nested, `export {};`);
		await hotUpdate(plugin, nested, 1);
		expect(messages()).toEqual([
			SITE_TITLE,
			SITE_FOOTER,
			BADGE("UI.Badge"),
			BADGE("Def"),
			WIDGET,
		]);

		// The same change in another environment: no second check. A failed check is logged.
		logger.error.mockClear();
		resolveId = () => Promise.reject(new Error("resolve failed"));
		await hotUpdate(plugin, nested, 1);
		expect(messages()).toEqual([]);
		await hotUpdate(plugin, nested, 2);
		expect(messages()).toEqual(["resolve failed"]);
	});

	/** The dev server started on the routes, and the messages it logs. */
	async function startDev(routes: unknown[] = ROUTES) {
		const { integration, plugin, done, logger } = await setup("dev");
		await done();
		configureServer(plugin);
		await routesResolved(integration, logger, routes);
		const messages = () => logger.error.mock.calls.map(([message]) => message);
		return { integration, plugin, logger, messages };
	}

	test("what a page's route decides of `Astro` is a build-time constant in the page and the components it renders: its pattern, whether it is prerendered, and, with no parameter, its params; a template two routes render is rendered for either", async () => {
		await writeFile(
			path.join(srcDir, "components/Route.astro"),
			`<p id={\`r\${Astro.routePattern}\`}></p>{Astro.isPrerendered && <i id="pre"></i>}{Astro.params.slug ?? <b id="no-slug"></b>}`,
		);
		const page = `---\nimport Route from "../components/Route.astro";\n---\n<Route />\n<p id="r/"></p><p id="r/[slug]"></p><p id="pre"></p><p id="no-slug"></p>`;
		await writeFile(path.join(srcDir, "pages/index.astro"), page);
		await writeFile(path.join(srcDir, "pages/[slug].astro"), page);
		await writeFile(path.join(srcDir, "pages/shared.astro"), page);
		const { messages } = await startDev([
			route("page", "src/pages/index.astro", "/"),
			{
				...route("page", "src/pages/[slug].astro", "/[slug]"),
				params: ["slug"],
				isPrerendered: false,
			},
			route("page", "src/pages/shared.astro", "/a"),
			route("page", "src/pages/shared.astro", "/b"),
		]);
		const twice = (file: string, id: string, tag: string) =>
			`src/pages/${file}.astro:5: id "${id}" renders twice on this page: <${tag}> at src/components/Route.astro:1 through <Route> on line 4, and <p> on line 5.`;
		expect(messages()).toEqual([
			twice("index", "r/", "p"),
			twice("index", "pre", "i"),
			twice("index", "no-slug", "b"),
			twice("[slug]", "r/[slug]", "p"),
		]);
	});
	test("an edited page outside srcDir is checked again", async () => {
		const { plugin, logger, messages } = await startDev();
		logger.error.mockClear();
		const injected = path.join(root, "node_modules/pkg/Injected.astro");
		await writeFile(
			injected,
			`---\nimport Widget from "pkg/Widget.astro";\n---\n<Widget /><Widget />`,
		);
		await hotUpdate(plugin, injected, 1);
		expect(messages()).toEqual([
			`node_modules/pkg/Injected.astro:4: id "widget" renders twice on this page: <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 4, and <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 4.`,
		]);
	});

	test("ids in the markup passed to slots, a slot rendered twice, and a component's own repeated id each count; a slot named at run time, or one the component does not render, renders nowhere certain", async () => {
		await writeFile(
			path.join(srcDir, "components/Twice.astro"),
			`<div class="a"><slot /></div><div class="b"><slot /></div>`,
		);
		await writeFile(
			path.join(srcDir, "components/Logo.astro"),
			`<img id="logo" /><span id="logo"></span>`,
		);
		await writeFile(
			path.join(srcDir, "components/Pick.astro"),
			`<main><slot /><aside id="panel"></aside></main>{side && <slot name="side" />}`,
		);
		await writeFile(
			path.join(srcDir, "components/Named.astro"),
			`<slot name={which} />`,
		);
		await writeFile(
			path.join(srcDir, "components/Aside.astro"),
			`<main><slot /></main><aside><slot name="aside" /></aside><slot name="aside" />`,
		);
		await writeFile(
			path.join(srcDir, "pages/index.astro"),
			`---
import Layout from "@/layouts/Layout.astro";
import Twice from "../components/Twice.astro";
import Logo from "../components/Logo.astro";
import Pick from "../components/Pick.astro";
import Named from "../components/Named.astro"; import Repeat from "pkg/Repeat.astro"; import Aside from "../components/Aside.astro";
---
<header id="top"></header>
<Layout>
	<section id="top"></section>
	<h2 id="in"></h2>
	<h3 id="in"></h3>
</Layout>
<Twice><p id="hero"></p></Twice>
<div id="logo"></div>
<Logo />
<Pick><div slot={where} id="panel"></div><b slot={null} id="panel"></b></Pick>
<Named><p id="only"></p></Named><p id="only"></p>
<Repeat />
<Aside>{<p slot="aside" id="side"></p>}{(<p slot="none" id="nowhere"></p>)}</Aside><p id="nowhere"></p>`,
		);
		await writeFile(
			path.join(root, "node_modules/pkg/Repeat.astro"),
			`<i id="rep"></i><b id="rep"></b>`,
		);
		const { messages } = await startDev();
		expect(messages()).toEqual([
			// The component's own check.
			'src/components/Logo.astro:1: `id="logo"` on <span> repeats the id of <img> on line 1: both always render, and an id must be unique.',
			`${INDEX}:10: id "top" renders twice on this page: <header> on line 8, and <section> on line 10.`,
			`${INDEX}:12: id "in" renders twice on this page: <h2> on line 11, and <h3> on line 12.`,
			`${INDEX}:14: id "hero" renders twice on this page: <p> on line 14, and <p> on line 14.`,
			// Once, as the component's own check reports its second element.
			`${INDEX}:16: id "logo" renders twice on this page: <div> on line 15, and <img> at src/components/Logo.astro:1 through <Logo> on line 16.`,
			// Outside srcDir, no check of its own: both count.
			`${INDEX}:19: id "rep" renders twice on this page: <i> at node_modules/pkg/Repeat.astro:1 through <Repeat> on line 19, and <b> at node_modules/pkg/Repeat.astro:1 through <Repeat> on line 19.`,
			// An element that is all of `{…}` goes to the slot it names, as one written bare does.
			`${INDEX}:20: id "side" renders twice on this page: <p> on line 20, and <p> on line 20.`,
			INJECTED,
			TWICE,
		]);
	});

	test("an id a component renders from its props counts where the page passes a value known at build time, or passes none and the prop has a default, through each component that passes it on", async () => {
		await writeFile(
			path.join(srcDir, "components/ids.ts"),
			`export class Ids { static readonly toast = "toast"; }`,
		);
		await writeFile(
			path.join(srcDir, "components/Toast.astro"),
			`---\nconst { id } = Astro.props;\n---\n<div id={id} popover></div>`,
		);
		await writeFile(
			path.join(srcDir, "components/Wrap.astro"),
			`---\nimport Toast from "./Toast.astro";\n---\n<Toast id={\`\${Astro.props.name}-toast\`} />`,
		);
		await writeFile(
			path.join(srcDir, "components/Notice.astro"),
			`---\nconst { id = "notice" } = Astro.props;\n---\n<aside id={id}></aside>`,
		);
		await writeFile(
			path.join(srcDir, "components/Relay.astro"),
			`---\nimport Notice from "./Notice.astro";\n---\n<Notice id={Astro.props.target} />`,
		);
		await writeFile(
			path.join(srcDir, "components/Pass.astro"),
			`---\nimport Notice from "./Notice.astro";\nimport Toast from "./Toast.astro";\nconst { skip, ...rest } = Astro.props;\n---\n<Notice {...rest} /><Toast {...Astro.props} />`,
		);
		await writeFile(
			path.join(srcDir, "components/Cond.astro"),
			`{Astro.props.open && <dialog id="dlg"></dialog>}{Astro.props.label ?? <span id="unlabeled"></span>}{Astro.props.open ? null : <i id="closed"></i>}`,
		);
		await writeFile(
			path.join(srcDir, "components/Fallback.astro"),
			`<span id={Astro.props.id ?? "fb"}></span><b id={Astro.props.other || "or"}></b><i id={Astro.props.flag && "and"}></i>`,
		);
		// The props a page is passed are not known: its defaults are not counted.
		await writeFile(
			path.join(srcDir, "pages/index.astro"),
			`---
import Toast from "../components/Toast.astro";
import Wrap from "../components/Wrap.astro";
import { Ids } from "../components/ids.ts";
import Notice from "../components/Notice.astro"; const { pageId = "notice" } = Astro.props;
import Relay from "../components/Relay.astro"; import Fallback from "../components/Fallback.astro"; import Pass from "../components/Pass.astro"; import Cond from "../components/Cond.astro";
---
<Toast id={Ids.toast} />
<p id={Ids.toast}></p>
<Wrap name="site" /><p id="site-toast"></p>
<Toast id={unknown} /><Toast /><Toast id={null} /><Wrap /><p id="undefined"></p><p id="null"></p><p id="undefined-toast"></p>
<Toast id="" /><Toast id="" />
<Toast id="x" {...rest} /><p id="x"></p>
<Notice /><p id="notice"></p><Notice {...rest} /><Notice id={unknown} /><p id={pageId}></p>
<Notice id={undefined} />
<Relay />
<Fallback id={null} other="" flag /><p id="fb"></p><p id="or"></p><p id="and"></p><Fallback {...rest} />
<Fallback id="kept" /><Wrap {...rest} />
<Pass id="passed" skip /><p id="passed"></p><Notice {...Astro.props} />
<Cond open /><Cond /><p id="dlg"></p><p id="unlabeled"></p><p id="closed"></p><Cond {...rest} />`,
		);
		const { messages } = await startDev();
		// A prop not passed is `undefined`, which a text joins as its word.
		const notice = (line: number, through: string) =>
			`${INDEX}:${line}: id "notice" renders twice on this page: <p> on line 14, and <aside> at src/components/Notice.astro:4 through <${through}> on line ${line}.`;
		const fallback = (id: string, tag: string) =>
			`${INDEX}:17: id "${id}" renders twice on this page: <p> on line 17, and <${tag}> at src/components/Fallback.astro:1 through <Fallback> on line 17.`;
		expect(messages()).toEqual([
			`${INDEX}:9: id "toast" renders twice on this page: <div> at src/components/Toast.astro:4 through <Toast> on line 8, and <p> on line 9.`,
			`${INDEX}:10: id "site-toast" renders twice on this page: <p> on line 10, and <div> at src/components/Toast.astro:4 through <Wrap> on line 10.`,
			`${INDEX}:11: id "undefined-toast" renders twice on this page: <p> on line 11, and <div> at src/components/Toast.astro:4 through <Wrap> on line 11.`,
			notice(14, "Notice"),
			notice(15, "Notice"),
			notice(16, "Relay"),
			fallback("fb", "span"),
			fallback("or", "b"),
			fallback("and", "i"),
			`${INDEX}:18: id "or" renders twice on this page: <p> on line 17, and <b> at src/components/Fallback.astro:1 through <Fallback> on line 18.`,
			// A spread of the props passes them on, but those a rest leaves out; a page's may be any.
			`${INDEX}:19: id "passed" renders twice on this page: <p> on line 19, and <aside> at src/components/Notice.astro:4 through <Pass> on line 19.`,
			`${INDEX}:19: id "passed" renders twice on this page: <p> on line 19, and <div> at src/components/Toast.astro:4 through <Pass> on line 19.`,
			// What renders when the props passed meet a condition counts.
			`${INDEX}:20: id "dlg" renders twice on this page: <p> on line 20, and <dialog> at src/components/Cond.astro:1 through <Cond> on line 20.`,
			`${INDEX}:20: id "unlabeled" renders twice on this page: <p> on line 20, and <span> at src/components/Cond.astro:1 through <Cond> on line 20.`,
			`${INDEX}:20: id "unlabeled" renders twice on this page: <p> on line 20, and <span> at src/components/Cond.astro:1 through <Cond> on line 20.`,
			`${INDEX}:20: id "closed" renders twice on this page: <p> on line 20, and <i> at src/components/Cond.astro:1 through <Cond> on line 20.`,
			INJECTED,
			TWICE,
		]);
	});
});
