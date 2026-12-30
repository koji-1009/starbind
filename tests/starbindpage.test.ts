// starbindpage in Astro projects: what `astro build`, `astro sync` and `astro dev` report with it
// beside starbind in a temporary folder, and what starbind hands it.

import path from "node:path";
import { build, sync } from "astro";
import { describe, expect, test } from "vitest";
import starbind, { starbinddata, starbindpage } from "../src/index.ts";
import type { RenderedPage } from "../src/page.ts";
import {
	checksEnded,
	commandProject,
	eventually,
	handedTo,
	logging,
	logsOf,
	settled,
	stderrOf,
} from "./app.ts";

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

const { addedExits, astroDev, configOf, remove, write } = commandProject(
	"starbindpage-",
	{
		"src/pages/index.astro": PAGE,
		"src/components/Open.astro": OPEN,
		"src/components/Form.astro": FORM,
	},
);

/** Keeps in `handed` what starbind hands starbindpage. */
const kept = (handed: RenderedPage[][]) =>
	handedTo("vite-plugin-starbindpage", handed);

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

	test("is by file, also where a page decides what is wrong in the first", async () => {
		await write({
			"src/components/Button.astro": OPEN,
			"src/pages/index.astro": PAGE.replace("Open.astro", "Button.astro"),
		});
		await expect(build(configOf([starbind(), starbindpage()]))).rejects.toThrow(
			errorOf([
				...OPEN_REPORTS.map((r) => r.replace("Open.astro", "Button.astro")),
				FORM_REPORT,
			]),
		);
	});

	test("fails `astro sync` as its process ends", async () => {
		await sync(configOf([starbind(), starbindpage()]));
		const written = stderrOf();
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
		const server = await astroDev([starbind(), logging(log, starbindpage())]);
		await eventually(() => {
			expect(log).toEqual(REPORTS.map((r) => `error ${r}`));
		});
		const logs = (files: Record<string, string>) =>
			logsOf(log, server, () => write(files));
		const fixed = PAGE.replace("<div ", "<div popover ");
		// The page is read again; what is wrong in the component alone is kept.
		expect(await logs({ "src/pages/index.astro": fixed })).toEqual([]);
		expect(await logs({ "src/pages/index.astro": PAGE })).toEqual([
			`error ${OPEN_REPORTS[1]}`,
		]);
		// What is wrong in the page comes back with the component it renders.
		expect(
			await logs({
				"src/components/Open.astro": OPEN.replace(
					"<button",
					'<button type="button"',
				),
			}),
		).toEqual([]);
		expect(await logs({ "src/components/Open.astro": OPEN })).toEqual([
			`error ${OPEN_REPORTS[0]}`,
		]);
		expect(
			await logsOf(log, server, () => remove("src/components/Form.astro")),
		).toEqual([]);
		expect(await logs({ "src/components/Form.astro": FORM })).toEqual([
			`error ${FORM_REPORT}`,
		]);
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

	test("only warns of an id no element has; nesting is turned off beside the references", async () => {
		await write({
			"src/pages/index.astro": `<label for="none">x</label>\n<p><div></div></p>`,
			"src/components/Form.astro": "",
		});
		const NESTED =
			"src/pages/index.astro:2: <div> is not in the <p> at src/pages/index.astro:2: the browser ends the <p> before it. Move it out.";
		const MISSING =
			'warn src/pages/index.astro:1: for on <label> names "none", an id that no element of the page has.';
		const log: string[] = [];
		const reports = (options?: Parameters<typeof starbindpage>[0]) =>
			build(configOf([starbind(), logging(log, starbindpage(options))]));
		await expect(reports()).rejects.toThrow(errorOf([NESTED]));
		expect(log.splice(0)).toEqual([MISSING]);
		await expect(reports({ references: false })).rejects.toThrow(
			errorOf([NESTED]),
		);
		expect(log).toEqual([]);
		await reports({ nesting: false });
		expect(log.splice(0)).toEqual([MISSING]);
		await reports({ nesting: false, references: { missing: false } });
		expect(log).toEqual([]);
	});

	test("is nothing of a page that is a partial which the page it is put in may make right", async () => {
		const row = `<tr><td><label for="none">x</label></td></tr>`;
		await write({
			"src/pages/index.astro": `---\nexport const partial = true;\n---\n${row}`,
			"src/components/Form.astro": "",
		});
		const log: string[] = [];
		const reports = () =>
			build(configOf([starbind(), logging(log, starbindpage())]));
		await reports();
		expect(log).toEqual([]);
		await write({ "src/pages/index.astro": row });
		await expect(reports()).rejects.toThrow(
			errorOf([
				"src/pages/index.astro:1: the browser makes no <tr> outside a <table>. Put it in one.",
			]),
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
	const namesOf = (pages: RenderedPage[] | undefined) =>
		pages?.map(({ name }) => name);

	test("is what each component renders alone, and with those it renders, and each page", async () => {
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
				"src/components/Form.astro",
				"src/components/Open.astro",
				"src/components/Both.astro",
				"src/pages/index.astro",
			],
		]);
		expect(handed[0]?.map(({ isWhole }) => isWhole)).toEqual([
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
			"other.astro",
			"index.astro",
		]);
		expect(await handedOf(() => remove("src/components/Both.astro"))).toEqual([
			"Form.astro",
			"Open.astro",
			"other.astro",
			"index.astro",
		]);
		expect(
			await handedOf(() =>
				write({ "src/pages/other.astro": "---\nconst = ;\n---" }),
			),
		).toEqual(["Form.astro", "Open.astro", "index.astro"]);
		expect(
			await handedOf(() =>
				write({ "src/components/Form.astro": "---\nconst = ;\n---" }),
			),
		).toEqual(["Open.astro", "index.astro"]);
	});
});
