// The declarations the integration writes, and the diagnostics it reports, in `astro build`, `astro
// sync` and as `astro dev` starts.

import { execFile } from "node:child_process";
import fs, { readFile, symlink } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { sync } from "astro";
import { describe, expect, test, vi } from "vitest";
import starbind from "../src/index.ts";
import { checksEnded, cliEnv, modules } from "./app.ts";
import {
	astroBuild,
	astroDev,
	BROKEN,
	COLLIDE,
	checksBegun,
	configOf,
	HEADER,
	ownRuntime,
	root,
	running,
	srcDir,
	startsEarly,
	types,
	typesFile,
	vitePath,
	write,
} from "./integration.ts";
import { withoutOptimizer } from "./project.ts";

/** `astro build` in a process of its own, as a user runs it, and what it writes to stderr. */
async function buildAlone() {
	const { stderr } = await promisify(execFile)(
		process.execPath,
		[path.join(modules, "astro/bin/astro.mjs"), "build"],
		{ cwd: root, env: cliEnv() },
	);
	return stderr;
}

describe("the declarations and diagnostics, as Vite starts", () => {
	test("types.d.ts is injected as a reference to bindings.d.ts, which starbind writes before Vite starts if missing, with no declaration, and as Vite starts with a declaration for every .astro file under srcDir in path order", async () => {
		await write({
			"src/Plain.astro": `<p></p>`,
			// Only the extension is taken off the path: `starbind:x.astro.d/Card`.
			"src/x.astro.d/Card.astro": `<p></p>`,
		});
		// What the file is as the config is done, before Vite starts.
		const before: string[] = [];
		await astroBuild({}, [
			{
				name: "before",
				hooks: {
					"astro:config:done": async () => {
						before.push(await types());
					},
				},
			},
		]);
		expect(before).toEqual([HEADER]);
		expect(
			await readFile(
				path.join(root, ".astro/integrations/starbind/types.d.ts"),
				"utf8",
			),
		).toBe('/// <reference path="./bindings.d.ts" />\n');
		// In path order, by code unit: "P" before "c", and "c" before "x".
		expect(await types()).toBe(
			`${HEADER}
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

	/** The modules the types file declares, of the project or of one in a folder of it. */
	const declared = async (folder = ".") => {
		const file = path.join(root, folder, path.relative(root, typesFile));
		const text = await readFile(file, "utf8");
		return [...text.matchAll(/^declare module "(.+)"/gm)].map(([, id]) => id);
	};

	test("a link to a component, or to a folder of them, is the component it leads to, by the link's path; the page check counts the ids of one as of any other", async () => {
		await write({
			"shared/Chip.astro": `<i id="chip"></i>`,
			"shared/more/Deep.astro": `<b id="deep"></b><u id="deep"></u>`,
			"src/pages/index.astro": `---\nimport Chip from "../Chip.astro";\nimport Deep from "../linked/more/Deep.astro";\n---\n<Chip /><Deep /><p id="chip"></p>`,
		});
		await symlink(
			path.join(root, "shared/Chip.astro"),
			path.join(srcDir, "Chip.astro"),
			"file",
		);
		await symlink(
			path.join(root, "shared"),
			path.join(srcDir, "linked"),
			"junction",
		);
		const { errors, module } = await astroDev();
		expect(await declared()).toEqual([
			"starbind:Chip",
			"starbind:components/Card",
			"starbind:linked/Chip",
			"starbind:linked/more/Deep",
			"starbind:pages/index",
		]);
		expect(await module("starbind:Chip")).toContain('"chip": _e0');
		// An id a template renders twice on its own is the template's to report, not the page's.
		expect(errors).toEqual([
			`src/linked/more/Deep.astro:1: \`id="deep"\` on <u> repeats the id of <b> on line 1: both always render, and an id must be unique.`,
			`src/pages/index.astro:5: id "chip" renders twice on this page: <i> at shared/Chip.astro:1 through <Chip> on line 5, and <p> on line 5.`,
		]);
	});

	test("where srcDir holds node_modules, a package's components are not the project's: none is declared, nor checked", async () => {
		await write({
			"Own.astro": `<p id="own"></p>`,
			"node_modules/pkg/package.json": `{ "name": "pkg", "type": "module" }`,
			"node_modules/pkg/Broken.astro": BROKEN("x"),
		});
		await astroBuild({ srcDir: "." });
		expect(await declared()).toEqual([
			"starbind:Own",
			"starbind:src/components/Card",
		]);
	});

	test("the characters of a glob in the project's path are those of a name: the components are found, and a package's left out", async () => {
		const folder = "[client] {a,b}/site+(x)";
		await write({
			[`${folder}/ui/Own.astro`]: `<p id="own"></p>`,
			[`${folder}/node_modules/pkg/package.json`]: `{ "name": "pkg", "type": "module" }`,
			[`${folder}/node_modules/pkg/Broken.astro`]: BROKEN("x"),
			[`${folder}/ui/node_modules/pkg/Broken.astro`]: BROKEN("x"),
		});
		await astroBuild({ root: path.join(root, folder), srcDir: "." });
		expect(await declared(folder)).toEqual(["starbind:ui/Own"]);
	});

	test.each([
		["Astro's", "."],
		["another folder", "tests"],
		["a folder there is not", "nowhere"],
	])(
		"in a server Vitest starts, whose config is Astro's getViteConfig and whose root is %s, the components are those of Astro's srcDir",
		async (_, viteRoot) => {
			vi.stubGlobal("integrations", [starbind(), withoutOptimizer]);
			await write({
				"tests/unit.test.ts": "",
				"vitest.config.mjs": `import { getViteConfig } from "astro/config";
export default getViteConfig(
	{ root: ${JSON.stringify(path.join(root, viteRoot))} },
	{ root: import.meta.dirname, configFile: false, logLevel: "silent", integrations },
);`,
			});
			// As Vitest does, it passes Vite no root: the config's file gives it.
			const vite = await import("vite");
			const server = await vite.createServer({
				configFile: path.join(root, "vitest.config.mjs"),
				configLoader: "native",
				// As Vitest's: with `hmr`, Vite starts it again where told that the config's file changed.
				server: { middlewareMode: true, ws: false, hmr: false },
			});
			running.push({ stop: () => server.close() });
			await checksEnded(server);
			expect(await declared()).toEqual(["starbind:components/Card"]);
		},
	);

	test("bindings.d.ts, once written, is kept as Astro loads its config again", async () => {
		await astroBuild();
		const written = await types();
		const before: string[] = [];
		await astroBuild({}, [
			{
				name: "before",
				hooks: {
					"astro:config:done": async () => {
						before.push(await types());
					},
				},
			},
		]);
		expect(before).toEqual([written]);
	});

	test("diagnostics fail the build, in one error with all of them, after the declarations are written", async () => {
		await write({
			"src/Broken.astro": BROKEN("x"),
			"src/Twice.astro": `<p id="t"></p>\n<p id="t"></p>`,
			"src/pages/index.astro": `---\nimport Card from "../components/Card.astro";\n---\n<Card /><Card />`,
		});
		await expect(astroBuild()).rejects.toThrow(
			[
				`[starbind] ${COLLIDE("x")}`,
				'[starbind] src/Twice.astro:2: `id="t"` on <p> repeats the id of <p> on line 1: both always render, and an id must be unique.',
				'[starbind] src/pages/index.astro:4: id "title" renders twice on this page: <h2> at src/components/Card.astro:1 through <Card> on line 4, and <h2> at src/components/Card.astro:1 through <Card> on line 4.',
			].join("\n"),
		);
		for (const name of ["Broken", "Twice", "components/Card", "pages/index"])
			expect(await types()).toContain(`declare module "starbind:${name}"`);
	});

	test("in `astro sync`, which `astro check` runs first, each diagnostic is logged once, and Astro goes on to write what references the declarations", async () => {
		await write({
			"src/Broken.astro": BROKEN("x"),
			"src/pages/index.astro": `---\nimport Card from "../components/Card.astro";\n---\n<Card /><Card />`,
		});
		const errors: string[] = [];
		await sync(configOf(errors, {}, []));
		expect(errors).toEqual([
			COLLIDE("x"),
			'src/pages/index.astro:4: id "title" renders twice on this page: <h2> at src/components/Card.astro:1 through <Card> on line 4, and <h2> at src/components/Card.astro:1 through <Card> on line 4.',
		]);
		for (const name of ["Broken", "components/Card", "pages/index"])
			expect(await types()).toContain(`declare module "starbind:${name}"`);
		expect(
			await readFile(path.join(root, ".astro/types.d.ts"), "utf8"),
		).toContain('<reference path="integrations/starbind/types.d.ts" />');
	});

	test("`astro sync` fails on an error that is no diagnostic", async () => {
		vi.spyOn(fs, "glob").mockImplementationOnce(() => {
			throw new Error("glob failed");
		});
		await expect(sync(configOf([], {}, []))).rejects.toThrow("glob failed");
	});

	test("in dev a diagnostic is logged, so the server starts; loading the module fails, with the template's line for the error overlay", async () => {
		await write({ "src/Broken.astro": BROKEN("x") });
		const { errors, module } = await astroDev();
		expect(await types()).toContain('declare module "starbind:Broken"');
		expect(errors).toEqual([COLLIDE("x")]);
		const file = path.join(srcDir, "Broken.astro");
		// What fails is a module it imports: Vite links to a module that failed no file.
		expect(await module("starbind:Broken")).toContain(
			'export * from "/@id/__x00__starbind:Broken?diagnostic"',
		);
		await expect(module("starbind:Broken?diagnostic")).rejects.toMatchObject({
			message: `[starbind] ${COLLIDE("x")}`,
			id: vitePath(file),
			loc: { file, line: 2, column: 0 },
			// Vite's, of the file's code around that line.
			frame: expect.stringContaining('2  |  <p id="x_a"></p>\n'),
		});
	});

	test("a template's imports are read as Vite resolves them, from the file each is imported by: relative paths, aliases, packages and virtual modules; a template that imports a module not found is Astro's to report", async () => {
		await write({
			"shared/ids.ts": `import { PREFIX } from "./prefix"; export const SHARED = \`\${PREFIX}-shared\`;`,
			"shared/prefix.ts": `export const PREFIX = "nested";`,
			"src/alias.ts": `export const ALIAS = "from-alias";`,
			"node_modules/pkg/package.json": `{ "name": "pkg", "type": "module", "exports": "./index.js" }`,
			"node_modules/pkg/index.js": `export const PACKAGE = "from-package";`,
			"src/Uses.astro": `---
import { SHARED } from "../shared/ids";
import { ALIAS } from "@/alias";
import { PACKAGE } from "pkg";
import { VIRTUAL } from "virtual:ids";
---
<p id={SHARED}></p><p id={ALIAS}></p><p id={PACKAGE}></p><p id={VIRTUAL}></p>`,
			"src/Missing.astro": `---\nimport { MISSING } from "./missing";\n---\n<p id={MISSING}></p><p id="plain"></p>`,
		});
		await astroBuild({
			vite: {
				resolve: { alias: { "@": srcDir } },
				plugins: [
					{
						name: "virtual",
						resolveId: (id) => (id === "virtual:ids" ? "\0virtual:ids" : null),
						load: (id) =>
							id === "\0virtual:ids"
								? `export const VIRTUAL = "from-virtual";`
								: null,
					},
				],
			},
		});
		const props = [...(await types()).matchAll(/readonly "(\w+)"/g)].map(
			(m) => m[1],
		);
		expect(props).toEqual([
			// src/Missing.astro binds nothing.
			"nestedShared",
			"fromAlias",
			"fromPackage",
			"fromVirtual",
			// src/components/Card.astro, after src/Uses.astro in path order.
			"title",
		]);
		expect(await types()).toContain(
			`declare module "starbind:Missing" {\n\texport interface Refs {\n\t}`,
		);
	});

	test("a promise that nothing settles, which Astro does not wait for, ends no build: its value is not known, and the elements beside it are bound", async () => {
		const never = "Promise.race([])";
		await write({
			"package.json": `{ "type": "module" }`,
			"astro.config.mjs": `import starbind from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
export default { integrations: [starbind()] };`,
			"src/components/Card.astro": `<p id="card"></p>`,
			"src/Unused.astro": `---
const a = await ${never};
const a2 = await ${never};
const a3 = await ${never};
const b = "b";
---
<p id={a}></p><p id={a2}></p><p id={a3}></p><p id={b}></p>{${never}}`,
			"src/pages/index.astro": `---
import Card from "../components/Card.astro";
---
<Card p={${never}} /><p id="x"></p>`,
		});
		// Node ends a process that has nothing left to do.
		expect(await buildAlone()).toBe("");
		expect(
			await readFile(path.join(root, "dist/index.html"), "utf8").catch(
				() => "no page",
			),
		).toContain(`<p id="card"></p><p id="x"></p>`);
		expect(
			[...(await types()).matchAll(/^\t+readonly "(\w+)"/gm)].map(
				([, id]) => id,
			),
		).toEqual(["a", "a2", "a3", "b", "card", "x"]);
	});

	test("a check leaves the process's `Error.prepareStackTrace` as it is", async () => {
		await write({
			"package.json": `{ "type": "module" }`,
			// No page renders src/components/Card.astro: only the check has it transformed.
			"astro.config.mjs": `import starbind from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
const before = Error.prepareStackTrace;
const looks = {
	name: "looks",
	transform(_, id) {
		if (id.endsWith("/Card.astro"))
			console.error(Error.prepareStackTrace === before ? "as it was" : "replaced");
	},
};
export default { integrations: [starbind()], vite: { plugins: [looks] } };`,
			"src/pages/index.astro": `<p></p>`,
		});
		// Not in the tests' process, where Vitest has replaced it already.
		expect(await buildAlone()).toBe("as it was\n");
	});

	test("a syntax error is Astro's to report: the build goes on", async () => {
		await write({ "src/Layout.astro": `<div hidden id="x">{</div>` });
		await astroBuild();
		expect(await types()).toContain('declare module "starbind:Layout" {');
	});

	/** Each binding of the types written: its name, and whether it is required. */
	const kinds = async () =>
		[
			...(await types()).matchAll(
				/\(([^)]+)\) in `src\/Env\.astro` \*\/\n\t\treadonly "(\w+)"/g,
			),
		].map((m) => [m[2], m[1]]);

	describe("import.meta.env", () => {
		test("is what the build defines for the server: Vite's env, SSR, Astro's defines, and over them the variables of the env files and of the process Astro gives the server; Astro.site and Astro.generator are Astro's", async () => {
			vi.stubEnv("FROM_PROCESS", "proc");
			await write({
				".env": "SECRET=s\nPUBLIC_SHOWN=p\nnot-a-name=x\n",
				"src/Env.astro": `{import.meta.env.PROD && <p id="prod"></p>}
{import.meta.env.DEV && <p id="dev"></p>}
{import.meta.env.SSR && <p id={import.meta.env.MODE}></p>}
<p id={import.meta.env.PUBLIC_SHOWN}></p>
<p id={import.meta.env.SECRET}></p>
<p id={import.meta.env.SITE}></p>
{import.meta.env.ASSETS_PREFIX ?? <p id="no-prefix"></p>}
<p id={Astro.site.hostname}></p>
<p id={Astro.generator.split(" ")[0]}></p>
<p id={import.meta.env.FROM_PROCESS}></p>`,
			});
			await astroBuild({ site: "https://example.com/" });
			expect(await kinds()).toEqual([
				["prod", "eager required"],
				["production", "eager required"],
				["p", "eager required"],
				["s", "eager required"],
				["httpsExampleCom", "eager required"],
				["noPrefix", "eager required"],
				["exampleCom", "eager required"],
				["Astro", "eager required"],
				["proc", "eager required"],
			]);
		});

		test("Vite writes the env as one object: a define of a key to what the build does not decide, a global of the server, leaves it not known, but for the keys Astro writes in place", async () => {
			await write({
				"src/Env.astro": `<p id={import.meta.env.CODE}></p><p id={import.meta.env.MODE}></p><p id={import.meta.env.SITE}></p>`,
			});
			await astroBuild({
				site: "https://example.com/",
				vite: { define: { "import.meta.env.CODE": "globalThis.code" } },
			});
			expect(await kinds()).toEqual([
				["envCODE", "found on each call; null where no element has the id"],
				["envMODE", "found on each call; null where no element has the id"],
				["httpsExampleCom", "eager required"],
			]);
		});

		test("Astro reads the env files from the envDir and with the prefixes its Vite config sets; with envDir false, the process only", async () => {
			vi.stubEnv("FROM_PROCESS", "proc");
			await write({
				"env/.env": "SECRET=s\nMINE_X=m\n",
				"src/Env.astro": `<p id={import.meta.env.SECRET}></p><p id={import.meta.env.MINE_X}></p><p id={import.meta.env.FROM_PROCESS}></p>`,
			});
			await astroDev({
				vite: { envDir: path.join(root, "env"), envPrefix: ["MINE_"] },
			});
			expect(await kinds()).toEqual([
				// A prefixed variable is Vite's to give, in env: the server's has it.
				["s", "eager required"],
				["m", "eager required"],
				["proc", "eager required"],
			]);
			await astroDev({ vite: { envDir: false } });
			expect(await kinds()).toEqual([["proc", "eager required"]]);
		});

		test("the config is read as every integration's setup left it, at astro:config:done", async () => {
			await write({
				".env": "SECRET=s\nMINE_X=m\n",
				"src/Env.astro": `<p id={Astro.site.hostname}></p><p id={import.meta.env.MINE_X}></p><p id={import.meta.env.SECRET}></p>`,
			});
			await astroBuild({ site: "https://set.example/" }, [
				{
					name: "update",
					hooks: {
						"astro:config:setup": ({ updateConfig }) => {
							updateConfig({
								site: "https://updated.example/",
								vite: { envPrefix: "SECRET" },
							});
						},
					},
				},
			]);
			expect(await kinds()).toEqual([
				["updatedExample", "eager required"],
				["m", "eager required"],
				["s", "eager required"],
			]);
		});
	});

	test("a build whose adapter runs the server's code in a runtime of its own declares the components", async () => {
		await astroBuild({ vite: { environments: { ssr: ownRuntime } } });
		expect(await types()).toContain('readonly "title"');
	});

	test("where an adapter starts the server a build syncs with before other plugins are given it, the build waits for the check, the only one, and fails on a diagnostic", async () => {
		const checks = checksBegun();
		await astroBuild({ vite: { plugins: [startsEarly] } });
		expect(await types()).toContain('readonly "title"');
		expect(checks()).toBe(1);
		await write({ "src/Broken.astro": BROKEN("x") });
		await expect(
			astroBuild({ vite: { plugins: [startsEarly] } }),
		).rejects.toThrow(`[starbind] ${COLLIDE("x")}`);
	});

	test("a JSON module's top-level keys are named exports, unless Vite's `json.namedExports` is false", async () => {
		await write({
			"src/ids.json": `{ "card": "card", "a-b": "dashed" }`,
			"src/Env.astro": `---\nimport { card } from "./ids.json";\nimport ids from "./ids.json";\n---\n<p id={card}></p><p id={ids["a-b"]}></p>`,
		});
		await astroBuild();
		// The whole is an object every module that imports it may change.
		expect(await kinds()).toEqual([
			["card", "eager required"],
			["idsAB", "found on each call; null where no element has the id"],
		]);
		await astroBuild({ vite: { json: { namedExports: false } } });
		// Then Vite's module runner gives `card` no value: it renders no id.
		expect(await kinds()).toEqual([
			["idsAB", "found on each call; null where no element has the id"],
		]);
	});
});
