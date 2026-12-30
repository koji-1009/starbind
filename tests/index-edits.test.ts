// The integration in `astro dev` as files are added, edited and removed: what the page, the types and
// the components' modules follow, and what is logged.

import { existsSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
	checksEnded,
	eventually,
	heldWrite,
	hold,
	modules,
	settled,
} from "./app.ts";
import {
	astroDev,
	BROKEN,
	CARD,
	COLLIDE,
	checksBegun,
	declaredIds,
	remove,
	root,
	srcDir,
	tell,
	types,
	typesFile,
	vitePath,
	write,
} from "./integration.ts";

/** What has the browser load the page again. */
const FULL_RELOAD = expect.objectContaining({ type: "full-reload" });
const ID = (id: string) => `export const ID = "${id}";`;
const FOUND = `import.meta.glob("./found/*.ts", { eager: true })["./found/two.ts"]?.ID ?? "none"`;
const USES_ID = `---\nimport { ID } from "./id";\n---\n<p id={ID}></p>`;

describe("what the page and the types follow", () => {
	test("an added or removed component rewrites the types; a removed one's module is not found", async () => {
		const { module } = await astroDev();
		await write({ "src/New.astro": `<p id="fresh"></p>` });
		await eventually(async () => {
			expect(await types()).toContain('declare module "starbind:New"');
		});
		await rm(path.join(srcDir, "New.astro"));
		tell("unlink", "src/New.astro");
		await eventually(async () => {
			expect(await types()).not.toContain('declare module "starbind:New"');
		});
		await expect(module("starbind:New")).rejects.toThrow(
			'[starbind] Cannot find Astro component for "starbind:New".',
		);
	});

	describe.each([
		["before the browser has loaded the component's module", false],
		["once the browser has loaded the component's module", true],
	])("%s", (_, loads) => {
		test.each<{
			what: string;
			files: Record<string, string>;
			/** The file that `src/Uses.astro` is a link to. */
			link?: string;
			first: string;
			/** A file's text, or null as it is removed, and the ids that the component then has. */
			steps: [name: string, text: string | null, ids: string[]][];
		}>([
			{
				what: "a file its `import.meta.glob` finds",
				files: {
					"src/found/one.ts": ID("one"),
					"src/Uses.astro": `---\nconst id = ${FOUND};\n---\n<p id={id}></p>`,
				},
				first: "none",
				steps: [
					["src/found/two.ts", ID("two"), ["two"]],
					["src/found/two.ts", ID("edited"), ["edited"]],
					["src/found/two.ts", null, ["none"]],
				],
			},
			{
				what: "a file the `import.meta.glob` of a module it imports finds",
				files: {
					"src/found/one.ts": ID("one"),
					"src/id.ts": `export const ID = ${FOUND};`,
					"src/Uses.astro": USES_ID,
				},
				first: "none",
				steps: [
					["src/found/two.ts", ID("two"), ["two"]],
					["src/found/two.ts", null, ["none"]],
				],
			},
			{
				what: "a module it imports",
				files: { "src/id.ts": ID("first"), "src/Uses.astro": USES_ID },
				first: "first",
				steps: [
					["src/id.ts", null, []],
					["src/id.ts", ID("second"), ["second"]],
				],
			},
			{
				what: "the component itself",
				files: { "src/Uses.astro": `<p id="first"></p>` },
				first: "first",
				steps: [
					["src/Uses.astro", null, []],
					["src/Uses.astro", `<p id="second"></p>`, ["second"]],
					["src/Uses.astro", `<p id="third"></p>`, ["third"]],
				],
			},
			{
				what: "the component a link leads to",
				files: { "shared/Uses.astro": `<p id="first"></p>` },
				link: "shared/Uses.astro",
				first: "first",
				steps: [
					["shared/Uses.astro", null, []],
					["shared/Uses.astro", `<p id="second"></p>`, ["second"]],
					["shared/Uses.astro", `<p id="third"></p>`, ["third"]],
				],
			},
		])(
			"the page and the types follow $what as it is added, edited and removed",
			async ({ files, link, first, steps }) => {
				// Set, Astro's dev server gives no page.
				delete process.env.VITEST;
				await write({
					...files,
					"src/pages/index.astro": `---\nimport Uses from "../Uses.astro";\n---\n<Uses />`,
				});
				if (link !== undefined)
					await symlink(
						path.join(root, link),
						path.join(srcDir, "Uses.astro"),
						"file",
					);
				const { request } = await astroDev();
				/** The ids of the page, none where Astro shows an error; a script then imports the module. */
				const load = async () => {
					const page = await request("/");
					if (loads) await request("/@id/__x00__starbind:Uses");
					return [...page.matchAll(/<p id="(.*?)"/g)].map(([, id]) => id);
				};
				expect(await load()).toEqual([first]);
				for (const [name, text, ids] of steps) {
					if (text === null) await remove(name);
					else await write({ [name]: text });
					await eventually(async () => {
						expect(await declaredIds("Uses")).toEqual(ids);
					});
					expect(await load()).toEqual(ids);
				}
			},
		);
	});

	test("the types of what a component is passed follow an edit to where its template has the <slot>", async () => {
		await write({
			"src/Layout.astro": `<main><slot /></main>`,
			"src/pages/index.astro": `---\nimport Layout from "../Layout.astro";\n---\n<Layout><a id="link"></a></Layout>`,
		});
		await astroDev();
		const inSvg = `SVGElementTagNameMap extends { "a"`;
		await eventually(async () => {
			expect(await declaredIds("pages/index")).toEqual(["link"]);
		});
		expect(await types()).not.toContain(inSvg);
		await write({ "src/Layout.astro": `<svg><slot /></svg>` });
		await eventually(async () => {
			expect(await types()).toContain(inSvg);
		});
		expect(await types()).not.toContain(`HTMLElementTagNameMap extends { "a"`);
	});

	test("a module a component imports, removed, leaves the component's module to load, and rewrites the types as it is added again, also where another component is edited in between", async () => {
		await write({ "src/id.ts": ID("first"), "src/Uses.astro": USES_ID });
		const { module } = await astroDev();
		await remove("src/id.ts");
		await eventually(async () => {
			expect(await declaredIds("Uses")).toEqual([]);
		});
		expect(await module("starbind:Uses")).toBe(
			"export function bind(root) {\n\treturn {\n\t};\n}\n",
		);
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "heading"');
		});
		await write({ "src/id.ts": ID("second") });
		await eventually(async () => {
			expect(await declaredIds("Uses")).toEqual(["second"]);
		});
	});

	test("a component removed while a check that has found it goes on, and added again, reaches the page and the types", async () => {
		// Set, Astro's dev server gives no page.
		delete process.env.VITEST;
		await write({
			"src/A.astro": `<b id="a"></b>`,
			"src/pages/index.astro": `<p id="page"></p>`,
		});
		const edited = hold();
		let begun = false;
		const { request, server } = await astroDev({
			vite: {
				plugins: [
					{
						name: "slow",
						async transform(code, id) {
							if (!id.endsWith("/src/A.astro") || !code.includes("edited"))
								return;
							begun = true;
							await edited.held;
						},
					},
				],
			},
		});
		await writeFile(path.join(srcDir, "New.astro"), `<i id="gone"></i>`);
		await write({ "src/A.astro": `<b id="edited"></b>` });
		await eventually(() => {
			expect(begun).toBe(true);
		});
		await rm(path.join(srcDir, "New.astro"));
		edited.release();
		await checksEnded(server);
		await write({
			"src/New.astro": `<i id="again"></i>`,
			"src/pages/index.astro": `---\nimport New from "../New.astro";\n---\n<New />`,
		});
		await eventually(async () => {
			expect(await declaredIds("New")).toEqual(["again"]);
		});
		expect(await request("/")).toContain('id="again"');
	});

	test("a component is the file in srcDir also where an alias leads its path from the root elsewhere", async () => {
		await write({
			"src/Uses.astro": `<p id="own"></p>`,
			"other/Uses.astro": `<p id="other"></p>`,
		});
		await astroDev({
			vite: {
				resolve: { alias: { "/src": vitePath(path.join(root, "other")) } },
			},
		});
		expect(await declaredIds("Uses")).toEqual(["own"]);
	});

	test("a component that a plugin fails to resolve binds nothing, and the others are bound", async () => {
		await write({
			"src/Bad.astro": `<p id="bad"></p>`,
			"src/Uses.astro": `<p id="own"></p>`,
		});
		const { errors } = await astroDev({
			vite: {
				plugins: [
					{
						name: "refuses",
						enforce: "pre",
						resolveId(id) {
							if (id.endsWith("/src/Bad.astro")) throw new Error("refused");
						},
					},
				],
			},
		});
		expect(await declaredIds("Bad")).toEqual([]);
		expect(await declaredIds("Uses")).toEqual(["own"]);
		expect(errors).toEqual([]);
	});

	test("a file added that no template reads begins no check, also where a component's script imports a file not found", async () => {
		await write({
			"src/Uses.astro": `<p id="x"></p><script>import "./missing";</script>`,
		});
		const { request } = await astroDev();
		await request("/src/Uses.astro?astro&type=script&index=0&lang.ts");
		const checks = checksBegun();
		await write({ "notes/a.txt": "" });
		await settled();
		expect(checks()).toBe(0);
	});

	test("an edit to a stylesheet a component imports is the page's to take in place, also once the browser has loaded the component's module", async () => {
		await write({
			"src/style.css": "p { top: 1px }",
			"src/Uses.astro": `---\nimport "./style.css";\n---\n<p id="x"></p>`,
		});
		const { request, server } = await astroDev();
		await request("/@id/__x00__starbind:Uses");
		// The page has the browser load it as well.
		await request("/src/style.css?import");
		const sent = vi.spyOn(server.environments.client.hot, "send");
		await write({ "src/style.css": "p { top: 2px }" });
		await eventually(() => {
			expect(sent).toHaveBeenCalled();
		});
		await settled();
		expect(sent.mock.calls).toEqual([
			[
				{
					type: "update",
					updates: [
						expect.objectContaining({
							type: "js-update",
							path: "/src/style.css",
						}),
					],
				},
			],
		]);
	});

	test("a file outside the root that a plugin reads, which Vite does not watch of itself, is watched, also once it is removed and added again, and an edit to it rewrites the types; Vite is asked to watch none of srcDir's", async ({
		onTestFinished,
	}) => {
		const folder = await realpath(
			await mkdtemp(path.join(tmpdir(), "starbind-outside-")),
		);
		onTestFinished(() => rm(folder, { recursive: true }));
		const file = path.join(folder, "text.id");
		await writeFile(file, "first");
		await write({
			"src/Uses.astro": `---\nimport { ID } from "${vitePath(file)}";\n---\n<p id={ID}></p>`,
		});
		const { server } = await astroDev({
			vite: {
				plugins: [
					{
						name: "text",
						configureServer: ({ watcher }) => void vi.spyOn(watcher, "add"),
						load: async (id) =>
							id.endsWith("/text.id") ? ID(await readFile(id, "utf8")) : null,
					},
				],
			},
		});
		expect(await declaredIds("Uses")).toEqual(["first"]);
		const { mock } = vi.mocked(server.watcher.add);
		const asked = () => mock.calls.map(String);
		expect(asked()).toContain(vitePath(file));
		await writeFile(file, "second");
		server.watcher.emit("change", file);
		await eventually(async () => {
			expect(await declaredIds("Uses")).toEqual(["second"]);
		});
		await rm(file);
		server.watcher.emit("unlink", file);
		await eventually(async () => {
			expect(await declaredIds("Uses")).toEqual([]);
		});
		// The watcher has let go of the file as it was removed.
		mock.calls.length = 0;
		await writeFile(file, "third");
		server.watcher.emit("add", file);
		await eventually(async () => {
			expect(await declaredIds("Uses")).toEqual(["third"]);
		});
		expect(asked()).toContain(vitePath(file));
		expect(asked().filter((f) => f.startsWith(vitePath(srcDir)))).toEqual([]);
	});

	test("so is one that only a page outside srcDir reads, or a component outside it as it runs in another", async ({
		onTestFinished,
	}) => {
		const folder = await realpath(
			await mkdtemp(path.join(tmpdir(), "starbind-outside-")),
		);
		onTestFinished(() => rm(folder, { recursive: true }));
		const outside = (name: string) => path.join(folder, name);
		await writeFile(outside("page.id"), "page");
		await writeFile(outside("inner.id"), "inner");
		await writeFile(
			outside("Page.astro"),
			`---\nimport { ID } from "./page.id";\n---\n<p id={ID}></p>`,
		);
		await writeFile(
			outside("Inner.astro"),
			`---\nconst { ID } = await import("./inner.id");\n---\n<p id={ID}></p>`,
		);
		await write({
			"src/Outer.astro": `---\nimport Inner from "${vitePath(outside("Inner.astro"))}";\n---\n<Inner />`,
		});
		const { server } = await astroDev(
			{
				vite: {
					plugins: [
						{
							name: "text",
							configureServer: ({ watcher }) => void vi.spyOn(watcher, "add"),
							load: async (id) =>
								id.endsWith(".id") ? ID(await readFile(id, "utf8")) : null,
						},
					],
				},
			},
			[
				{
					name: "page",
					hooks: {
						"astro:config:setup": ({ injectRoute }) => {
							injectRoute({
								pattern: "/page",
								entrypoint: outside("Page.astro"),
							});
						},
					},
				},
			],
		);
		const asked = new Set(vi.mocked(server.watcher.add).mock.calls.map(String));
		expect([...asked].filter((f) => f.endsWith(".id")).sort()).toEqual([
			vitePath(outside("inner.id")),
			vitePath(outside("page.id")),
		]);
	});

	test("an edit to a component a link leads to rewrites the types of the link's", async () => {
		await write({
			"shared/Chip.astro": `<i id="chip"></i>`,
			"shared/more/Deep.astro": `<b id="deep"></b>`,
		});
		await symlink(
			path.join(root, "shared/Chip.astro"),
			path.join(srcDir, "Chip.astro"),
			"file",
		);
		await symlink(
			path.join(root, "shared/more"),
			path.join(srcDir, "linked"),
			"junction",
		);
		const { module } = await astroDev();
		expect(await module("starbind:Chip")).toContain('"chip": _e0');
		// Vite's watcher tells of an edit by the link's path as well.
		await write({ "shared/Chip.astro": `<i id="edited"></i>` });
		tell("change", "src/Chip.astro");
		await eventually(async () => {
			expect(await types()).toContain('readonly "edited"');
			expect(await module("starbind:Chip")).toContain('"edited": _e0');
		});
		await write({ "shared/more/Deep.astro": `<b id="deeper"></b>` });
		tell("change", "src/linked/Deep.astro");
		await eventually(async () => {
			expect(await types()).toContain('readonly "deeper"');
		});
	});

	test("where Vite keeps the names of links (`resolve.preserveSymlinks`), a linked component is read by the link's: what it imports is found from there", async () => {
		await write({
			"shared/Linked.astro": `---\nimport { ID } from "./id";\n---\n<p id={ID}></p>`,
			"src/id.ts": `export const ID = "beside";`,
		});
		// What Astro's packages import is then found from their links too: linked beside them, as
		// where npm installs them.
		const hoisted = path.join(modules, ".pnpm/node_modules");
		for (const name of await readdir(hoisted))
			if (!existsSync(path.join(root, "node_modules", name)))
				await symlink(
					path.join(hoisted, name),
					path.join(root, "node_modules", name),
					"junction",
				);
		await symlink(
			path.join(root, "shared/Linked.astro"),
			path.join(srcDir, "Linked.astro"),
			"file",
		);
		await astroDev({ vite: { resolve: { preserveSymlinks: true } } });
		expect(await declaredIds("Linked")).toEqual(["beside"]);
	});

	test("where the project's root is a link, which Vite names by where it leads, an added component rewrites the types, and a page's diagnostics name its files from the root", async ({
		onTestFinished,
	}) => {
		await write({
			"src/pages/index.astro": `---\nimport Card from "../components/Card.astro";\n---\n<Card /><p id="title"></p>`,
		});
		const folder = await mkdtemp(path.join(tmpdir(), "starbind-link-"));
		onTestFinished(() => rm(folder, { recursive: true }));
		const link = path.join(folder, "site");
		await symlink(root, link, "junction");
		const { errors, module } = await astroDev({ root: link });
		expect(errors).toEqual([
			`src/pages/index.astro:4: id "title" renders twice on this page: <h2> at src/components/Card.astro:1 through <Card> on line 4, and <p> on line 4.`,
		]);
		await write({ "src/New.astro": `<p id="fresh"></p>` });
		await eventually(async () => {
			expect(await types()).toContain('declare module "starbind:New"');
		});
		expect(await module("starbind:New")).toContain('"fresh": _e0');
	});

	test("a component that imports a module not found is Astro's to report until Vite transforms it again: once the module is created, an edit to the component binds it and reloads its module", async () => {
		const USES = `---\nimport { LATER } from "./later";\n---\n<p id={LATER}></p>`;
		await write({ "src/Uses.astro": USES });
		const { module, reloaded, request } = await astroDev();
		// Astro reports the template: it binds nothing.
		expect(await module("starbind:Uses")).toBe(
			"export function bind(root) {\n\treturn {\n\t};\n}\n",
		);
		expect(await reloaded("starbind:Uses")).toBe(0);
		// Vite keeps the component as it transformed it, the import not resolved: Astro
		// cannot render it until it changes.
		await write({ "src/later.ts": `export const LATER = "later";` });
		await write({ "src/Uses.astro": `${USES}\n` });
		await eventually(async () => {
			expect(await reloaded("starbind:Uses")).toBeGreaterThan(0);
		});
		expect(await request("/@id/__x00__starbind:Uses")).toContain(
			'"later": _e0',
		);
	});

	test("a component that imports a module Vite cannot read binds nothing until an edit to that module, which reloads the component's own", async () => {
		await write({
			"src/ids.ts": `export const ID = ;`,
			"src/Uses.astro": `---\nimport { ID } from "./ids";\n---\n<p id={ID}></p>`,
		});
		const { module, reloaded, request } = await astroDev();
		expect(await module("starbind:Uses")).toBe(
			"export function bind(root) {\n\treturn {\n\t};\n}\n",
		);
		expect(await reloaded("starbind:Uses")).toBe(0);
		await write({ "src/ids.ts": `export const ID = "fixed";` });
		await eventually(async () => {
			expect(await reloaded("starbind:Uses")).toBeGreaterThan(0);
		});
		expect(await request("/@id/__x00__starbind:Uses")).toContain(
			'"fixed": _e0',
		);
	});

	test("an edit to a module a component's imports came to name in the change before, while that change is still checked, rewrites the types", async () => {
		await write({
			"src/ids.ts": `export const PLAN = "first";`,
			"src/Uses.astro": `<p id="plain"></p>`,
		});
		await astroDev();
		// The check of the change before has read the files; its write is held.
		const { begun, release } = heldWrite();
		await write({
			"src/Uses.astro": `---\nimport { PLAN } from "./ids";\n---\n<p id={PLAN}></p>`,
		});
		await begun();
		await write({ "src/ids.ts": `export const PLAN = "second";` });
		await settled();
		release();
		await eventually(async () => {
			expect(await types()).toContain('readonly "second"');
		});
	});

	test("components edited one after another while a check goes on are all read again", async () => {
		await write({
			"src/One.astro": `<p id="one"></p>`,
			"src/Two.astro": `<p id="two"></p>`,
		});
		const { server } = await astroDev();
		const { begun, release } = heldWrite();
		await write({ "src/components/Card.astro": `<h2 id="heading"></h2>` });
		await begun();
		await write({
			"src/One.astro": `<p id="uno"></p>`,
			"src/Two.astro": `<p id="dos"></p>`,
		});
		await settled();
		release();
		await checksEnded(server);
		expect(await declaredIds("One")).toEqual(["uno"]);
		expect(await declaredIds("Two")).toEqual(["dos"]);
	});

	test("files that are not components under srcDir, nor read by one, are left alone", async () => {
		await astroDev();
		const checks = checksBegun();
		await write({ "src/a.ts": `export {};`, "Outside.astro": `<p></p>` });
		// Changes are checked in the order Vite passes them: one after, then.
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "heading"');
		});
		expect(checks()).toBe(1);
	});
});

describe("diagnostics as files change", () => {
	test("a page whose module failed to load on a diagnostic is reloaded by an edit to a module its component read, and is given the module it then has", async () => {
		await write({
			"src/ids.ts": `export const IDS = { a: "plan-type", b: "plan_type" } as const;`,
			"src/Uses.astro": `---\nimport { IDS } from "./ids";\n---\n<p id={IDS.a}></p><p id={IDS.b}></p>`,
			// The browser may load `ids.ts` too, and has not: Vite and Astro then reload nothing for it.
			"src/entry.ts": `import "starbind:Uses";\nexport const later = () => import("./ids");`,
		});
		const { module, request, server } = await astroDev();
		await module("/src/entry.ts");
		await module("starbind:Uses");
		await expect(module("starbind:Uses?diagnostic")).rejects.toThrow("collide");
		const sent = vi.spyOn(server.environments.client.hot, "send");
		await write({
			"src/ids.ts": `export const IDS = { a: "plan-type", b: "plan-kind" } as const;`,
		});
		await eventually(() => {
			expect(sent).toHaveBeenCalledWith(FULL_RELOAD);
		});
		expect(await request("/@id/__x00__starbind:Uses")).toContain(
			'"planKind": _e1',
		);
	});

	test("a page whose module failed to load on a diagnostic is reloaded by an edit to its component's template, and is given the module it then has", async () => {
		await write({
			"src/Broken.astro": BROKEN("x"),
			"src/entry.ts": `import "starbind:Broken";`,
		});
		const { module, request, server } = await astroDev();
		await module("/src/entry.ts");
		await module("starbind:Broken");
		await expect(module("starbind:Broken?diagnostic")).rejects.toThrow(
			COLLIDE("x"),
		);
		const sent = vi.spyOn(server.environments.client.hot, "send");
		await write({ "src/Broken.astro": `<p id="fixed"></p>` });
		await eventually(() => {
			expect(sent).toHaveBeenCalledWith(FULL_RELOAD);
		});
		expect(await request("/@id/__x00__starbind:Broken")).toContain(
			'"fixed": _e0',
		);
	});

	test("once a diagnostic is fixed, a script that accepts its updates is updated in place by an edit to a module it and its component read", async () => {
		await write({
			"src/ids.ts": `export const IDS = { a: "one" } as const;`,
			"src/Uses.astro": `---\nimport { IDS } from "./ids";\n---\n<p id={IDS.a}></p>`,
			"src/entry.ts": `import "starbind:Uses";\nimport "./ids";\nimport.meta.hot?.accept();`,
		});
		const { module, server } = await astroDev();
		for (const id of ["/src/entry.ts", "/src/ids.ts", "starbind:Uses"])
			await module(id);
		// As the fix arrives, Vite may ask for it once more: it then fails no longer.
		await module("starbind:Uses?diagnostic");
		const sent = vi.spyOn(server.environments.client.hot, "send");
		await write({
			"src/ids.ts": `export const IDS = { a: "two" } as const;`,
		});
		await eventually(() => {
			expect(sent).toHaveBeenCalled();
		});
		expect(sent).toHaveBeenCalledWith(
			expect.objectContaining({ type: "update" }),
		);
		expect(sent).not.toHaveBeenCalledWith(FULL_RELOAD);
	});

	test("each diagnostic is logged once, until it changes", async () => {
		await write({ "src/Broken.astro": BROKEN("x") });
		const { errors } = await astroDev();
		expect(errors).toEqual([COLLIDE("x")]);

		// An edit elsewhere logs nothing again.
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "heading"');
		});
		expect(errors).toEqual([COLLIDE("x")]);

		// A changed diagnostic is logged.
		await write({ "src/Broken.astro": BROKEN("y") });
		await eventually(() => {
			expect(errors).toEqual([COLLIDE("x"), COLLIDE("y")]);
		});
	});

	test("a diagnostic of a component removed and added again is logged again", async () => {
		await write({ "src/Broken.astro": BROKEN("x") });
		const { errors, server } = await astroDev();
		await remove("src/Broken.astro");
		await eventually(async () => {
			expect(await types()).not.toContain("starbind:Broken");
		});
		await checksEnded(server);
		await write({ "src/Broken.astro": BROKEN("x") });
		await eventually(() => {
			expect(errors).toEqual([COLLIDE("x"), COLLIDE("x")]);
		});
	});

	test("a types file that cannot be written is logged", async () => {
		const { errors } = await astroDev();
		// A directory where the file should be: the write fails.
		await rm(typesFile);
		await mkdir(typesFile);
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(() => {
			expect(errors).toEqual([expect.stringContaining("EISDIR")]);
		});
	});
});
