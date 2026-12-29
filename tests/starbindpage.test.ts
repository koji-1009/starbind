// starbindpage in Astro projects: what `astro build`, `astro sync` and `astro dev` report with it
// beside starbind in a temporary folder, and what starbind hands it.

import nodeFs from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	type AstroInlineConfig,
	type AstroIntegration,
	build,
	dev,
	sync,
} from "astro";
import type { Plugin, ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import starbind, { starbinddata, starbindpage } from "../src/index.ts";
import type { PageReceiver, RenderedPage } from "../src/page.ts";
import {
	checksEnded,
	eachServer,
	eventually,
	linkModules,
	releaseHolds,
	removeFile,
	settled,
	withLogger,
	withoutTestEnv,
	writeFiles,
} from "./app.ts";
import { unwatched, withoutOptimizer } from "./project.ts";

let root: string;
/** The dev servers started, stopped after each test. */
let running: { stop(): Promise<void> }[] = [];
/** The Vite server told of what the test changes, as its own watcher says nothing (`unwatched`). */
let told: ViteDevServer[] = [];
/** Puts back the process's variables as they were before the test. */
let restoreEnv: () => void;
/** What waits for the process to end before the test: `astro sync` adds its check. */
let exits: NodeJS.ExitListener[];

const OPEN = `---
const { target } = Astro.props;
---
<button popovertarget={target}><slot /></button>`;
const PAGE = `---
import Open from "../components/Open.astro";
---
<form><Open target="menu">Menu</Open></form>
<div id="menu"></div>`;
const FORM = `<form>\n<button popovertarget="a">a</button>\n</form>`;

const IN_FORM =
	'popovertarget on <button> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button".';
const FORM_REPORT = `src/components/Form.astro:2: ${IN_FORM}`;
const OPEN_REPORTS = [
	`src/components/Open.astro:4: ${IN_FORM} (in src/pages/index.astro)`,
	'src/components/Open.astro:4: popovertarget="menu" does nothing: <div id="menu"> at src/pages/index.astro:5 has no popover attribute. Add popover to it. (in src/pages/index.astro)',
];
const REPORTS = [FORM_REPORT, ...OPEN_REPORTS];

beforeEach(async () => {
	restoreEnv = withoutTestEnv();
	exits = process.listeners("exit");
	root = await realpath(await mkdtemp(path.join(tmpdir(), "starbindpage-")));
	// As in `starbinddata.test.ts`.
	vi.spyOn(process, "cwd").mockReturnValue(root);
	await linkModules(root);
	await write({
		"src/pages/index.astro": PAGE,
		"src/components/Open.astro": OPEN,
		"src/components/Form.astro": FORM,
	});
});

afterEach(async () => {
	releaseHolds();
	for (const astro of running) await astro.stop();
	running = [];
	told = [];
	vi.restoreAllMocks();
	for (const listener of addedExits()) process.off("exit", listener);
	restoreEnv();
	await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

/** What the test has wait for the process to end. */
const addedExits = () =>
	process.listeners("exit").filter((listener) => !exits.includes(listener));

/** Writes files, by their paths from the root, and tells the server of each once. */
const write = (files: Record<string, string>) => writeFiles(root, files, told);

/** Removes a file, by its path from the root, and tells the server of it once. */
const remove = (name: string) => removeFile(path.join(root, name), told);

const configOf = (integrations: AstroIntegration[]): AstroInlineConfig => ({
	root,
	configFile: false,
	logLevel: "silent",
	integrations: [...integrations, withoutOptimizer],
});

/** `astro dev` started, the first check of its templates ended. */
async function astroDev(integrations: AstroIntegration[]) {
	let started: ViteDevServer | undefined;
	running.push(
		await dev({
			...configOf([
				...integrations,
				unwatched,
				eachServer((s) => {
					started = s;
				}),
			]),
			server: { port: 0 },
		}),
	);
	const server = started as ViteDevServer;
	told = [server];
	await checksEnded(server);
	return server;
}

/** starbindpage, what it logs kept in `log`. */
const logged = (log: string[], ...options: Parameters<typeof starbindpage>) =>
	withLogger(starbindpage(...options), {
		warn: (message) => log.push(`warn ${message}`),
		error: (message) => log.push(`error ${message}`),
	});

/** Keeps in `handed` what starbind hands starbindpage. */
function kept(handed: RenderedPage[][]): AstroIntegration {
	const plugin: Plugin = {
		name: "kept",
		configResolved({ plugins }) {
			const { api } = plugins.find(
				({ name }) => name === "vite-plugin-starbindpage",
			) as Plugin<PageReceiver>;
			if (api === undefined || vi.isMockFunction(api.checked)) return;
			const { checked } = api;
			vi.spyOn(api, "checked").mockImplementation((pages) => {
				handed.push(pages);
				checked(pages);
			});
		},
	};
	return {
		name: "kept",
		hooks: {
			"astro:config:setup": ({ updateConfig }) => {
				updateConfig({ vite: { plugins: [plugin] } });
			},
		},
	};
}

/** The error of a command with these reports. */
const errorOf = (reports: string[]) =>
	new Error(reports.map((r) => `[starbindpage] ${r}`).join("\n"));

describe("what it reports", () => {
	test.each([
		["before", () => [starbind(), starbindpage()]],
		["after", () => [starbindpage(), starbind()]],
	])(
		"fails a build, all in one, with starbind %s starbindpage",
		async (_, integrations) => {
			await expect(build(configOf(integrations()))).rejects.toThrow(
				errorOf(REPORTS),
			);
		},
	);

	test("fails `astro sync` as its process ends", async () => {
		await sync(configOf([starbind(), starbindpage()]));
		const written: string[] = [];
		vi.spyOn(nodeFs, "writeSync").mockImplementation(((
			_: number,
			text: string,
		) => {
			written.push(text);
			return text.length;
		}) as typeof nodeFs.writeSync);
		const { exitCode } = process;
		try {
			for (const listener of addedExits()) listener(0);
			expect(written).toEqual(
				REPORTS.map((r) => `[ERROR] [starbindpage] ${r}\n`),
			);
			expect(process.exitCode).toBe(1);
		} finally {
			process.exitCode = exitCode;
		}
	});

	test("the dev server logs once each, as a change makes it", async () => {
		const log: string[] = [];
		const server = await astroDev([starbind(), logged(log)]);
		await eventually(() => {
			expect(log).toEqual(REPORTS.map((r) => `error ${r}`));
		});
		/** What it logs of a change, once the checks have ended. */
		const logsOf = async (change: () => Promise<void>) => {
			log.length = 0;
			await change();
			await settled();
			await checksEnded(server);
			await new Promise((resolve) => setTimeout(resolve, 50));
			return [...log];
		};
		const fixed = PAGE.replace("<div ", "<div popover ");
		// The page is read again; what is wrong in the component alone is kept.
		expect(
			await logsOf(() => write({ "src/pages/index.astro": fixed })),
		).toEqual([]);
		expect(
			await logsOf(() => write({ "src/pages/index.astro": PAGE })),
		).toEqual([`error ${OPEN_REPORTS[1]}`]);
		// What is wrong in the page comes back with the component it renders.
		expect(
			await logsOf(() =>
				write({
					"src/components/Open.astro": OPEN.replace(
						"<button",
						'<button type="button"',
					),
				}),
			),
		).toEqual([]);
		expect(
			await logsOf(() => write({ "src/components/Open.astro": OPEN })),
		).toEqual([`error ${OPEN_REPORTS[0]}`]);
		expect(await logsOf(() => remove("src/components/Form.astro"))).toEqual([]);
		expect(
			await logsOf(() => write({ "src/components/Form.astro": FORM })),
		).toEqual([`error ${FORM_REPORT}`]);
	});

	test("passes a build where nothing is wrong, or all is turned off", async () => {
		await build(configOf([starbind(), starbindpage({ references: false })]));
		await write({
			"src/pages/index.astro": PAGE.replace("<form>", "")
				.replace("</form>", "")
				.replace("<div ", "<div popover "),
			"src/components/Form.astro": FORM.replace("<button", '$& type="button"'),
		});
		await build(configOf([starbind(), starbindpage()]));
	});

	test("is each turned off alone", async () => {
		await write({
			"src/components/Form.astro": `${FORM}\n<button commandfor="a">a</button>`,
		});
		const NO_COMMAND =
			'src/components/Form.astro:4: commandfor on <button> does nothing without a command. Add one, such as command="show-modal".';
		const [inForm, noPopover] = OPEN_REPORTS as [string, string];
		const reports = (references: Parameters<typeof starbindpage>[0]) =>
			build(configOf([starbind(), starbindpage(references)]));
		await expect(
			reports({ references: { buttonType: false } }),
		).rejects.toThrow(errorOf([NO_COMMAND, noPopover]));
		await expect(reports({ references: { target: false } })).rejects.toThrow(
			errorOf([FORM_REPORT, NO_COMMAND, inForm]),
		);
		await expect(reports({ references: { command: false } })).rejects.toThrow(
			errorOf(REPORTS),
		);
	});

	test("comes beside what starbinddata reports", async () => {
		await expect(
			build(
				configOf([starbind(), starbinddata({ types: false }), starbindpage()]),
			),
		).rejects.toThrow(errorOf(REPORTS));
	});
});

test("it needs starbind()", async () => {
	await expect(build(configOf([starbindpage()]))).rejects.toThrow(
		"[starbindpage] add starbind() to integrations: it reads the templates starbindpage checks.",
	);
});

describe("what starbind hands over", () => {
	const OF_PAGE = [
		"src/components/Form.astro",
		"src/components/Open.astro",
		"src/pages/index.astro",
		"src/pages/index.astro",
	];
	const namesOf = (pages: RenderedPage[] | undefined) =>
		pages?.map(({ name }) => name);

	test("is what each template renders alone, a component with those it renders, and each page", async () => {
		await write({
			"src/components/Both.astro": `---
import Form from "./Form.astro";
---
<Form />`,
		});
		const handed: RenderedPage[][] = [];
		await build(
			configOf([starbind(), starbindpage({ references: false }), kept(handed)]),
		);
		expect(handed.map(namesOf)).toEqual([
			[
				"src/components/Both.astro",
				...OF_PAGE.slice(0, 3),
				"src/components/Both.astro",
				"src/pages/index.astro",
			],
		]);
		expect(handed[0]?.map(({ isWhole }) => isWhole)).toEqual([
			false,
			false,
			false,
			false,
			false,
			true,
		]);
	});

	test("has nothing of a template that is removed, that Astro cannot build, or that renders no other any more", async () => {
		await write({
			"src/components/Both.astro": `---
import Form from "./Form.astro";
---
<Form />`,
			"src/pages/other.astro": "<p></p>",
		});
		const handed: RenderedPage[][] = [];
		const server = await astroDev([
			starbind(),
			starbindpage({ references: false }),
			kept(handed),
		]);
		/** The files of what is handed over once a change is checked. */
		const handedOf = async (change: () => Promise<void>) => {
			const before = handed.length;
			await change();
			await eventually(() => {
				expect(handed.length).toBeGreaterThan(before);
			});
			await settled();
			await checksEnded(server);
			return namesOf(handed.at(-1))?.map((name) => path.basename(name));
		};
		// The templates by their names, then the pages as Astro orders their routes.
		expect(
			await handedOf(() => write({ "src/components/Both.astro": "<b></b>" })),
		).toEqual([
			"Both.astro",
			"Form.astro",
			"Open.astro",
			"index.astro",
			"other.astro",
			"other.astro",
			"index.astro",
		]);
		expect(await handedOf(() => remove("src/components/Both.astro"))).toEqual([
			"Form.astro",
			"Open.astro",
			"index.astro",
			"other.astro",
			"other.astro",
			"index.astro",
		]);
		expect(
			await handedOf(() =>
				write({ "src/pages/other.astro": "---\nconst = ;\n---" }),
			),
		).toEqual(["Form.astro", "Open.astro", "index.astro", "index.astro"]);
	});
});
