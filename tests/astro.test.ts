// starbind in a real Astro project, as an app installs it (the built package, dist/):
// tests/fixtures/astro-app. astro check compiles its scripts against the injected
// declarations; the page that astro build and astro dev serve binds in Chromium.

import { execFile, spawn } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { describe, expect, test } from "vitest";
import { cliEnv } from "./app.ts";

const app = fileURLToPath(new URL("fixtures/astro-app/", import.meta.url));
/** Another, with starbinddata and the TypeScript it needs, which `astro check` does not run on. */
const checked = fileURLToPath(new URL("fixtures/check-app/", import.meta.url));
/** Another, with starbindpage: a page whose elements it reports, and one whose it does not. */
const paged = fileURLToPath(new URL("fixtures/mpa-app/", import.meta.url));
/** Astro's CLI, run by Node: `.bin/astro` is a shell script, which Windows does not run. */
const ASTRO = "node_modules/astro/bin/astro.mjs";
const env = cliEnv();

/** The output of a command that fails, or "" when it succeeds; a command that cannot start fails too. */
function runs(cwd: string, script: string, ...args: string[]): Promise<string> {
	return promisify(execFile)(
		process.execPath,
		[path.join(cwd, script), ...args],
		{ cwd, env },
	).then(
		() => "",
		(err: Error & { stdout: string; stderr: string }) =>
			err.stdout + err.stderr || err.message,
	);
}
const run = (command: string) => runs(app, ASTRO, command);

/**
 * Runs `astro <command>`, a server, until `use` is done with the URL it serves; `output` gives
 * what it has written.
 */
async function serve(
	command: "dev" | "preview",
	use: (url: string, output: () => string) => Promise<void>,
	cwd = app,
): Promise<void> {
	// --ignore-lock: in the foreground, which Astro leaves when it detects a coding agent.
	const server = spawn(
		process.execPath,
		[path.join(cwd, ASTRO), command, "--ignore-lock"],
		{ cwd, env },
	);
	let output = "";
	try {
		const url = await new Promise<string>((resolve, reject) => {
			const read = (chunk: Buffer) => {
				output += chunk;
				const found = /http:\/\/localhost:\d+/.exec(output);
				if (found) resolve(found[0]);
			};
			server.stdout.on("data", read);
			server.stderr.on("data", read);
			server.on("error", reject);
			server.on("exit", () => reject(new Error(output)));
		});
		await use(url, () => output);
	} finally {
		server.kill();
	}
}

/** The module `starbind:components/ServerClock`, as the dev server at the URL serves it. */
function serverClockModule(url: string): Promise<string> {
	return fetch(`${url}/@id/__x00__starbind:components/ServerClock`).then((r) =>
		r.text(),
	);
}

/** What the fixture's scripts do with their bindings, read in Chromium, and the page's errors. */
async function boundPage(url: string) {
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage();
		const errors: string[] = [];
		page.on("pageerror", (err) => errors.push(err.message));
		let loads = 0;
		page.on("load", () => {
			loads += 1;
		});
		await page.goto(url);
		/** The text of a bound element, once a script has set it (dev transforms on request). */
		const text = (id: string) =>
			expect.poll(() => page.locator(`#${id}`).textContent(), {
				timeout: 30_000,
			});
		// Each script has bound its elements and used them.
		await text("page-status").toBe("ready");
		await text("selected-count").toBe("2");
		await text("bound-at").toMatch(/^bound \(rendered at /);
		// An id set at run time, found by the value passed.
		await expect
			.poll(() => page.locator("#photo-b").getAttribute("title"), {
				timeout: 30_000,
			})
			.toBe("found");
		return { errors, loads };
	} finally {
		await browser.close();
	}
}

describe("an Astro project using starbind", { timeout: 120_000 }, () => {
	test("astro check passes", async () => {
		expect(await run("check")).toBe("");
	});

	test("astro check logs a template's diagnostic, and checks the types all the same", async () => {
		const repeated = path.join(app, "src/components/Repeated.astro");
		const mistyped = path.join(app, "src/components/mistyped.ts");
		try {
			await writeFile(repeated, `<p id="twice"></p>\n<b id="twice"></b>\n`);
			await writeFile(mistyped, `export const wrong: number = "text";\n`);
			// As in a new clone.
			await rm(path.join(app, ".astro"), { recursive: true, force: true });
			const output = await run("check");
			expect(output).toContain('src/components/Repeated.astro:2: `id="twice"`');
			expect(output).toContain("ts(2322)");
			// The references to `starbind:` modules are found.
			expect(output).not.toContain("ts(2307)");
			await rm(mistyped);
			expect(await run("check")).toBe("");
		} finally {
			await rm(repeated, { force: true });
			await rm(mistyped, { force: true });
		}
	});

	test("the page astro build makes binds in a browser", async () => {
		expect(await run("build")).toBe("");
		await serve("preview", async (url) => {
			expect(await boundPage(url)).toEqual({ errors: [], loads: 1 });
		});
	});

	test("the page astro dev serves binds in a browser, on the first load", async () => {
		await serve("dev", async (url) => {
			expect(await boundPage(url)).toEqual({ errors: [], loads: 1 });
		});
	});

	test("in astro dev, an edit to a component reaches its module", async () => {
		const file = path.join(app, "src/components/ServerClock.astro");
		const original = await readFile(file, "utf8");
		await serve("dev", async (url) => {
			const module = () => serverClockModule(url);
			expect(await module()).not.toContain('"addedLater"');
			try {
				await writeFile(file, `${original}\n<i id="added-later"></i>\n`);
				await expect
					.poll(module, { timeout: 30_000 })
					.toContain('"addedLater"');
			} finally {
				await writeFile(file, original);
			}
		});
	});

	test("in astro dev, an edit to a module a component imports its ids from reaches the component's module", async () => {
		const file = path.join(app, "src/components/ids.ts");
		const original = await readFile(file, "utf8");
		await serve("dev", async (url) => {
			const module = () => serverClockModule(url);
			expect(await module()).toContain('"bound-at"');
			try {
				await writeFile(file, original.replace('"bound"', '"edited"'));
				await expect.poll(module, { timeout: 30_000 }).toContain('"edited-at"');
			} finally {
				await writeFile(file, original);
			}
		});
	});

	test("in astro dev, a file that a component's `import.meta.glob` finds, added and removed, and a module it imports, removed and added again, reach the page and the component's module", async () => {
		const file = path.join(app, "src/components/ServerClock.astro");
		const ids = path.join(app, "src/components/ids.ts");
		const found = path.join(app, "src/components/found-later.ts");
		const original = await readFile(file, "utf8");
		const originalIds = await readFile(ids, "utf8");
		try {
			await writeFile(
				file,
				`${original.replace(/^---\r?\n/, '---\nconst found = import.meta.glob("./found-*.ts", { eager: true })["./found-later.ts"]?.ID ?? "found-none";\n')}\n<i id={found}></i>\n`,
			);
			await serve("dev", async (url) => {
				/** Waits for the component's module to have an id, and looks for it in the page. */
				const shows = async (id: string) => {
					await expect
						.poll(() => serverClockModule(url), { timeout: 30_000 })
						.toContain(`"${id}"`);
					const page = await fetch(url).then((r) => r.text());
					expect(page).toContain(`id="${id}"`);
				};
				await shows("found-none");
				await writeFile(found, `export const ID = "found-later";\n`);
				await shows("found-later");
				await rm(found);
				await shows("found-none");
				await rm(ids);
				await expect
					.poll(() => serverClockModule(url), { timeout: 30_000 })
					.not.toContain('"found-none"');
				await writeFile(ids, originalIds.replace('"bound"', '"again"'));
				await shows("again-at");
			});
		} finally {
			await writeFile(file, original);
			await writeFile(ids, originalIds);
			await rm(found, { force: true });
		}
	});

	test("in astro dev, a component that imports a module not found binds nothing, as Astro cannot render it, until the module is created and the component changes", async () => {
		const file = path.join(app, "src/components/ServerClock.astro");
		const later = path.join(app, "src/components/later.ts");
		const original = await readFile(file, "utf8");
		// The checkout may end its lines with \r\n, as Git does on Windows.
		const importing = `${original.replace(/^---\r?\n/, '---\nimport { LATER } from "./later";\n')}\n<i id={LATER}></i><i id="waiting"></i>\n`;
		await serve("dev", async (url) => {
			const module = () => serverClockModule(url);
			expect(await module()).toContain('"bound-at"');
			try {
				await writeFile(file, importing);
				await expect
					.poll(module, { timeout: 30_000 })
					.not.toContain('"bound-at"');
				expect(await module()).not.toContain('"waiting"');
				// Vite keeps the component as it transformed it, the import not resolved.
				await writeFile(later, `export const LATER = "created-later";\n`);
				await writeFile(file, `${importing}\n`);
				await expect
					.poll(module, { timeout: 30_000 })
					.toContain('"createdLater"');
				expect(await module()).toContain('"waiting"');
			} finally {
				await writeFile(file, original);
				await rm(later, { force: true });
			}
		});
	});
});

describe("an Astro project using starbindpage", { timeout: 120_000 }, () => {
	const IN_FORM = (attribute: string) =>
		`${attribute} on <button> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button".`;
	/** All it reports: of `index.astro`, whose elements all do what they say, nothing. */
	const REPORTS = [
		`src/components/Filter.astro:6: ${IN_FORM("popovertarget")}`,
		`src/components/Filter.astro:8: ${IN_FORM("commandfor")}`,
		`src/components/Open.astro:10: ${IN_FORM("popovertarget")} (in src/pages/broken.astro)`,
		'src/components/Open.astro:10: popovertarget="plain" does nothing: <div id="plain"> at src/components/Panel.astro:9 has no popover attribute. Add popover to it. (in src/pages/broken.astro)',
		"src/components/Panel.astro:9: <div> is not in the <p> at src/pages/broken.astro:23: the browser ends the <p> before it. Move it out. (in src/pages/broken.astro)",
		"src/components/Row.astro:5: the browser makes no <tr> outside a <table>. Put it in one. (in src/pages/broken.astro)",
		'src/pages/broken.astro:17: command="show-modal" does nothing: <div id="plain"> at src/components/Panel.astro:9 is no <dialog>. Make it one.',
		'src/pages/broken.astro:18: command="open" is no command the browser has: write show-modal, close, request-close, show-popover, hide-popover or toggle-popover, or a name of your own that starts with --.',
		'src/pages/broken.astro:19: commandfor on <button> does nothing without a command. Add one, such as command="show-modal".',
		"src/pages/broken.astro:20: command on <button> does nothing without a commandfor. Add one, with the id of the element the command is for.",
		'src/pages/broken.astro:21: for="plain" on <label> labels nothing: <div id="plain"> at src/components/Panel.astro:9 takes no label. Name a control, such as an <input>.',
		'src/pages/broken.astro:22: form="plain" leaves <input> in no form: <div id="plain"> at src/components/Panel.astro:9 is no <form>. Name one.',
		'src/pages/broken.astro:22: list="menu" on <input> suggests nothing: <div id="menu"> at src/components/Panel.astro:9 is no <datalist>. Name one.',
		'src/pages/broken.astro:22: aria-describedby on <input> names "none", an id that no element of the page has.',
	];
	/** The reports in what a command writes, which may be JSON. */
	const reportsIn = (output: string) =>
		output
			.replaceAll('\\"', '"')
			.split(/\\n|\n/)
			.flatMap((line) => /src\/.*\.astro:\d+: .*(?:\.|\))/.exec(line) ?? []);

	/** What each button of a page opens, by the button's text, in Chromium. */
	async function opened(url: string) {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			const found: [string, string][] = [];
			await page.goto(url);
			// Not those of Astro's toolbar, which a locator finds in its shadow root.
			const count = await page.evaluate(
				() => document.querySelectorAll("button, input").length,
			);
			for (let i = 0; i < count; i++) {
				await page.goto(url);
				found.push(
					await page.evaluate(async (at) => {
						document.addEventListener("submit", (e) => e.preventDefault());
						const button = document.querySelectorAll<
							HTMLButtonElement | HTMLInputElement
						>("button, input")[at] as HTMLButtonElement;
						button.click();
						await new Promise((done) => setTimeout(done, 20));
						const open = document.querySelector(
							":modal, :popover-open, [data-opened]",
						);
						return [
							button.textContent.trim() || button.value,
							open?.id ?? "",
						] as [string, string];
					}, i),
				);
			}
			return found;
		} finally {
			await browser.close();
		}
	}

	/** What Chromium makes of a page's label, its text field, and what is in another element. */
	async function linked(url: string) {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			await page.goto(url);
			return await page.evaluate(() => {
				const input = document.querySelector<HTMLInputElement>("input[list]");
				return {
					label: document.querySelector("label")?.control?.id,
					form: input?.form?.id,
					list: input?.list?.id,
					within: [
						"p > #in-p",
						"#in-div tr",
						"#table > tbody > tr > td > #in-row",
					].filter((s) => document.querySelector(s)),
				};
			});
		} finally {
			await browser.close();
		}
	}

	test("astro sync and astro build fail with all that is wrong, and nothing else", async () => {
		expect(reportsIn(await runs(paged, ASTRO, "sync"))).toEqual(REPORTS);
		expect(
			// It logs the warnings before the errors it fails with.
			reportsIn(await runs(paged, ASTRO, "build"))
				.filter((r) => REPORTS.includes(r))
				.sort(),
		).toEqual(REPORTS.toSorted());
	});

	test("astro dev logs the same; in Chromium, nothing it reports works, and all else does", async () => {
		await serve(
			"dev",
			async (url, output) => {
				await expect
					.poll(() => reportsIn(output()), { timeout: 30_000 })
					.toEqual(REPORTS);
				for (const [text, id] of await opened(url)) expect(id).toBe(text);
				expect(
					(await opened(`${url}/broken`)).map(([, id]) => id).join(""),
				).toBe("");
				expect(await linked(url)).toEqual({
					label: "name",
					form: "form",
					list: "names",
					within: ["#table > tbody > tr > td > #in-row"],
				});
				expect(await linked(`${url}/broken`)).toEqual({ within: [] });
			},
			paged,
		);
	});
});

describe("an Astro project using starbinddata", { timeout: 120_000 }, () => {
	const TSC = "node_modules/typescript/bin/tsc";
	const mistyped = path.join(checked, "src/scripts/mistyped.ts");
	const MISTYPED = `import type { Refs } from "starbind:components/PriceTable";

export const read = ({ prices }: Refs): { since: number }[] =>
	JSON.parse(prices.text);
`;
	// Astro logs in JSON where it detects a coding agent, with the label apart from the message.
	const REPORT =
		/src\/scripts\/mistyped\.ts:4: the template writes \{ name: string; price: number; since: Date; .*\}\[\], not \{ since: number; \}\[\]\./;

	/** Reads the page in Chromium: its data has reached the script, whatever the data holds. */
	async function shown(url: string) {
		const browser = await chromium.launch();
		try {
			const page = await browser.newPage();
			const errors: string[] = [];
			page.on("pageerror", (err) => errors.push(err.message));
			await page.goto(url);
			await expect
				.poll(() => page.locator("#total").textContent(), { timeout: 30_000 })
				.toBe("7");
			expect(await page.locator("#names li").allTextContents()).toEqual([
				"tea (2026)",
				"</script><!-- <script> (2026)",
			]);
			expect(errors).toEqual([]);
		} finally {
			await browser.close();
		}
	}

	test("astro sync, then tsc, pass in a new clone", async () => {
		await rm(path.join(checked, ".astro"), { recursive: true, force: true });
		expect(await runs(checked, ASTRO, "sync")).toBe("");
		expect(await runs(checked, TSC, "--noEmit", "--runExternalCode")).toBe("");
	});

	test("astro sync and astro build fail on data read as of another type", async () => {
		try {
			await writeFile(mistyped, MISTYPED);
			await rm(path.join(checked, ".astro"), { recursive: true, force: true });
			expect(await runs(checked, ASTRO, "sync")).toMatch(REPORT);
			// The types are written all the same: tsc finds nothing wrong with the script.
			expect(await runs(checked, TSC, "--noEmit", "--runExternalCode")).toBe(
				"",
			);
			expect(await runs(checked, ASTRO, "build")).toMatch(REPORT);
		} finally {
			await rm(mistyped, { force: true });
		}
	});

	test("the page astro build makes has the data in a browser", async () => {
		expect(await runs(checked, ASTRO, "build")).toBe("");
		await serve("preview", shown, checked);
	});

	test("astro dev serves it too, and logs what a new script reads as of another type", async () => {
		try {
			await serve(
				"dev",
				async (url, output) => {
					await shown(url);
					expect(output()).not.toMatch(REPORT);
					await writeFile(mistyped, MISTYPED);
					await expect.poll(output, { timeout: 30_000 }).toMatch(REPORT);
				},
				checked,
			);
		} finally {
			await rm(mistyped, { force: true });
		}
	});
});
