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

const app = fileURLToPath(new URL("fixtures/astro-app/", import.meta.url));
/** Astro's CLI, run by Node: `.bin/astro` is a shell script, which Windows does not run. */
const astro = path.join(app, "node_modules/astro/bin/astro.mjs");
/** Astro run as in an app: without the test runner's environment (`astro dev` serves 404s under it). */
const options = {
	cwd: app,
	env: Object.fromEntries(
		Object.entries(process.env).filter(
			([name]) => name !== "NODE_ENV" && !name.startsWith("VITEST"),
		),
	),
};

/** The output of a command that fails, or "" when it succeeds; a command that cannot start fails too. */
function run(command: string): Promise<string> {
	return promisify(execFile)(process.execPath, [astro, command], options).then(
		() => "",
		(err: Error & { stdout: string; stderr: string }) =>
			err.stdout + err.stderr || err.message,
	);
}

/** Runs `astro <command>`, a server, until `use` is done with the URL it serves. */
async function serve(
	command: "dev" | "preview",
	use: (url: string) => Promise<void>,
): Promise<void> {
	// --ignore-lock: in the foreground, which Astro leaves when it detects a coding agent.
	const server = spawn(
		process.execPath,
		[astro, command, "--ignore-lock"],
		options,
	);
	try {
		const url = await new Promise<string>((resolve, reject) => {
			let output = "";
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
		await use(url);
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
			.poll(() => page.locator("#photo-b").getAttribute("title"))
			.toBe("found");
		// Each copy of a component rendered twice, bound on its own.
		await text("counter-a-value").toBe("0");
		await text("counter-b-value").toBe("0");
		await page.click("#counter-b-increment");
		await text("counter-b-value").toBe("1");
		await text("counter-a-value").toBe("0");
		return { errors, loads };
	} finally {
		await browser.close();
	}
}

describe("an Astro project using starbind", { timeout: 120_000 }, () => {
	test("astro check passes", async () => {
		expect(await run("check")).toBe("");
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
