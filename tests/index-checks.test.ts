// The integration in `astro dev` as a check goes on: what the browser is given, and how many times the
// templates are checked and the types written.

import fs, { rm } from "node:fs/promises";
import path from "node:path";
import type { DevEnvironment } from "vite";
import { describe, expect, test, vi } from "vitest";
import { eventually, heldWrite, hold, settled } from "./app.ts";
import {
	astroDev,
	astroDevStarted,
	CARD,
	checksBegun,
	HEADER,
	heldModule,
	root,
	tell,
	types,
	typesFile,
	typesWrites,
	write,
} from "./integration.ts";

describe("what the browser is given as a check goes on", () => {
	test("astro dev starts as its first check goes on; the browser's request for a component's module waits for that check", async () => {
		let release = () => {};
		const { request } = await astroDevStarted({
			vite: {
				plugins: [
					{
						name: "holds",
						configureServer(s) {
							({ release } = heldModule(s, "src/components/Card.astro"));
						},
					},
				],
			},
		});
		expect(await types()).toBe(HEADER);
		const requested = request("/@id/__x00__starbind:components/Card");
		await settled();
		release();
		expect(await requested).toContain('"title": _e0');
		await eventually(async () => {
			expect(await types()).toContain('readonly "title"');
		});
	});

	test("the browser's request for a component's module is given what the first check has found, before it has read every template", async () => {
		await write({
			"src/components/A.astro": "<i></i>",
			"src/components/B.astro": "<i></i>",
		});
		const held: Record<string, ReturnType<typeof heldModule>> = {};
		const { request } = await astroDevStarted({
			vite: {
				plugins: [
					{
						name: "holds",
						configureServer(s) {
							for (const name of ["A", "B"])
								held[name] = heldModule(s, `src/components/${name}.astro`);
						},
					},
				],
			},
		});
		await held.A?.begun();
		const requested = request("/@id/__x00__starbind:components/Card");
		await settled();
		held.A?.release();
		await held.B?.begun();
		try {
			expect(
				await Promise.race([requested, settled().then(() => "waits")]),
			).toContain('"title": _e0');
		} finally {
			held.B?.release();
		}
	});

	describe("where Vite takes the modules a script imports, ahead of the browser, as the first check goes on", () => {
		/**
		 * What Vite logs as it takes the component's module a script imports, the first check held
		 * at `src/components/Card.astro`, and the browser's request for the module.
		 */
		const takenAhead = async (key: string) => {
			await write({ "src/entry.ts": `import "starbind:${key}";` });
			let release = () => {};
			const logged: string[] = [];
			const { request, server } = await astroDevStarted({
				vite: {
					plugins: [
						{
							name: "holds",
							configureServer(s) {
								({ release } = heldModule(s, "src/components/Card.astro"));
								const { logger } = s.environments.client;
								vi.spyOn(logger, "error").mockImplementation((message) => {
									logged.push(message);
								});
							},
						},
					],
				},
			});
			const url = `/@id/__x00__starbind:${key}`;
			expect(await request("/src/entry.ts")).toContain(`import "${url}"`);
			await settled();
			const { moduleGraph } = server.environments.client;
			expect(moduleGraph.getModuleById(`\0starbind:${key}`)).toBeDefined();
			expect(logged).toEqual([]);
			return { release, request: () => request(url) };
		};

		test("no error is logged, and the browser is given what the check finds", async () => {
			const { release, request } = await takenAhead("components/Card");
			const requested = request();
			await settled();
			release();
			expect(await requested).toContain('"title": _e0');
		});

		test("a missing component's module fails to load once the check has read the templates", async () => {
			const { release, request } = await takenAhead("Nowhere");
			release();
			expect(await request()).toContain(
				`Cannot find Astro component for \\"starbind:Nowhere\\".`,
			);
		});

		test("where the check fails, the module fails to load on its error", async () => {
			const { held, release } = hold();
			vi.spyOn(fs, "glob").mockImplementationOnce(async function* () {
				await held;
				yield* [];
				throw new Error("glob failed");
			} as never);
			const { request } = await takenAhead("components/Card");
			release();
			expect(await request()).toContain("[starbind] glob failed");
		});
	});

	describe("a component whose module the browser asks for as a check goes on", () => {
		const url = "/@id/__x00__starbind:components/Card";
		const names = ["A", "B", "Card"].map((name) => `src/components/${name}`);
		const using = (id: string) => ({
			"src/ids.ts": `export const ID = "${id}";`,
		});
		/** The check of an edit all three read, held at the first, as the browser asks for the last. */
		const askedAtA = async (query = "") => {
			await write({
				...using("first"),
				...Object.fromEntries(
					names.map((name) => [
						`${name}.astro`,
						`---\nimport { ID } from "../ids";\n---\n<p id={ID}></p>`,
					]),
				),
			});
			const { request, server } = await astroDev();
			const a = heldModule(server, "src/components/A.astro");
			const b = heldModule(server, "src/components/B.astro");
			await write(using("second"));
			await a.begun();
			const requested = request(`${url}${query}`);
			await settled();
			return { a, b, request, requested };
		};

		test("is given its module, with the query Vite gives its URL after an edit, before the templates left are read", async () => {
			const { a, b, requested } = await askedAtA("?t=1767052800000");
			a.release();
			await b.begun();
			try {
				expect(
					await Promise.race([requested, settled().then(() => "waits")]),
				).toContain('"second": _e0');
			} finally {
				b.release();
			}
		});

		test("is given its module, where the edit does not reach it, before the templates left are read", async () => {
			await write({ "src/components/Apart.astro": `<p id="apart"></p>` });
			const { a, b, request } = await askedAtA();
			const requested = request("/@id/__x00__starbind:components/Apart");
			await settled();
			a.release();
			await b.begun();
			try {
				expect(
					await Promise.race([requested, settled().then(() => "waits")]),
				).toContain('"apart": _e0');
			} finally {
				b.release();
			}
		});

		test("is read next, and its module given, before the templates left are read", async () => {
			const { a, b, requested } = await askedAtA();
			a.release();
			expect(await requested).toContain('"second": _e0');
			await b.begun();
			expect(await types()).not.toContain('readonly "second"');
			b.release();
			await eventually(async () => {
				expect(await types()).toContain('readonly "second"');
			});
			// In the order of their paths, whichever was read first.
			expect(
				[...(await types()).matchAll(/declare module "starbind:(.*?)"/g)].map(
					([, key]) => key,
				),
			).toEqual(["components/A", "components/B", "components/Card"]);
		});

		test("is given its module at once where the check has read it, before the templates left are read", async () => {
			const { a, b, request } = await askedAtA();
			a.release();
			await b.begun();
			const readA = request("/@id/__x00__starbind:components/A");
			try {
				expect(
					await Promise.race([readA, settled().then(() => "waits")]),
				).toContain('"second": _e0');
			} finally {
				b.release();
			}
		});

		test("waits for the next check where the check has read it, and an edit made since may reach it", async () => {
			const { a, b, request } = await askedAtA();
			a.release();
			await b.begun();
			await write(using("third"));
			await settled();
			const readA = request("/@id/__x00__starbind:components/A");
			await settled();
			b.release();
			expect(await readA).toContain('"third": _e0');
		});

		test("waits for the next check where an edit made since may reach it", async () => {
			const { a, b, requested } = await askedAtA();
			await write(using("third"));
			await settled();
			a.release();
			b.release();
			expect(await requested).toContain('"third": _e0');
		});
	});

	test("the browser has the update of an edit as its check goes on; its request for the component's module waits for that check", async () => {
		const { request, server } = await astroDev();
		const url = "/@id/__x00__starbind:components/Card";
		expect(await request(url)).toContain('"title": _e0');
		const sent = vi.spyOn(server.environments.client.hot, "send");
		const { begun, release } = heldModule(server, "src/components/Card.astro");
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await begun();
		await eventually(() => {
			expect(sent).toHaveBeenCalledWith(
				expect.objectContaining({ type: "full-reload" }),
			);
		});
		const requested = request(url);
		await settled();
		expect(await types()).toContain('readonly "title"');
		release();
		expect(await requested).toContain('"heading": _e0');
	});

	test("the browser is given a page added in astro dev as its check goes on", async () => {
		// With it, Astro's server gives no page.
		delete process.env.VITEST;
		const { request } = await astroDev();
		expect(await request("/added")).toContain("Not found");
		const { begun, release } = heldWrite();
		await write({ "src/pages/added.astro": `<h1 id="added"></h1>` });
		await begun();
		await eventually(async () => {
			expect(await request("/added")).toContain(`<h1 id="added"`);
		});
		expect(await types()).not.toContain('readonly "added"');
		release();
		await eventually(async () => {
			expect(await types()).toContain('readonly "added"');
		});
	});

	test("the browser is answered between two templates of a check", async () => {
		const names = Array.from({ length: 100 }, (_, i) => `src/T${i}.astro`);
		await write({
			"src/ids.ts": `export const ID = "first";`,
			...Object.fromEntries(
				names.map((name) => [
					name,
					`---\nimport { ID } from "./ids";\n---\n<p id={ID}></p>`,
				]),
			),
		});
		const { request, server } = await astroDev();
		const astro = server.environments.astro as DevEnvironment;
		const original = astro.fetchModule;
		const checked: string[] = [];
		/** How many the check had come to as the browser was answered. */
		let answered: Promise<number> | undefined;
		vi.spyOn(astro, "fetchModule").mockImplementation(function (
			this: DevEnvironment,
			...args
		) {
			if (/\/T\d+\.astro$/.test(args[0])) {
				checked.push(args[0]);
				answered ??= request("/src/a.ts").then(() => checked.length);
			}
			return original.apply(this, args);
		});
		await write({
			"src/a.ts": "",
			"src/ids.ts": `export const ID = "second";`,
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "second"');
		});
		expect(checked).toHaveLength(names.length);
		expect(await answered).toBeLessThan(names.length);
	});
});

describe("how many times the templates are checked, and the types written", () => {
	test("an edited component is checked once, and rewrites the types once", async () => {
		await astroDev();
		const checks = checksBegun();
		const writes = typesWrites();
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"heading"'),
		});
		await eventually(async () => {
			expect(await types()).toContain('readonly "heading"');
		});
		// Vite's watcher tells of the write of the types as well.
		tell("change", path.relative(root, typesFile));
		// Vite runs the hook once in each environment for one change, one after another.
		await settled();
		expect(checks()).toBe(1);
		expect(writes()).toBe(1);
	});

	test("an edit that changes no declaration leaves the types file as it is, which an editor reads again each time it is written", async () => {
		await astroDev();
		const checks = checksBegun();
		const writes = typesWrites();
		await write({ "src/components/Card.astro": `${CARD}<p></p>` });
		await eventually(() => {
			expect(checks()).toBe(1);
		});
		await settled();
		await write({ "src/New.astro": `<p id="fresh"></p>` });
		await eventually(async () => {
			expect(await types()).toContain('declare module "starbind:New"');
		});
		expect(writes()).toBe(1);
		// Removed, it is written again.
		await rm(typesFile);
		await write({ "src/components/Card.astro": CARD });
		await eventually(async () => {
			expect(await types()).toContain('declare module "starbind:New"');
		});
	});

	test("a rewrite waits for the one before it, so that the last change is the one written", async () => {
		await astroDev();
		// The first rewrite reads the files, then its write is held.
		const { begun, release } = heldWrite();
		const checks = checksBegun();
		await write({
			"src/components/Card.astro": CARD.replace('"title"', '"first"'),
		});
		await begun();
		await write({ "src/New.astro": `<p id="second"></p>` });
		await settled();
		expect(checks()).toBe(1);
		release();
		await eventually(async () => {
			expect(await types()).toContain('readonly "second"');
		});
		expect(await types()).toContain('readonly "first"');
	});
});
