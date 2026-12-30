// What starbindpage reports of the elements that name others by their ids, and what Chromium does
// with the same HTML.

import { type Browser, chromium, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { adapter, project } from "./project.ts";

const astro = await project();
afterAll(() => astro.close());

/** What is reported of a page alone, `line: message`, the page's path as `page.astro`. */
const reported = (source: string) => astro.references({ "page.astro": source });

const TARGETS = `<dialog id="dialog">d</dialog>
<div id="popover" popover>p</div>
<dialog id="both" popover>b</dialog>
<div id="plain">n</div>`;

let browser: Browser;
let page: Page;
beforeAll(async () => {
	browser = await chromium.launch();
	page = await browser.newPage();
});
afterAll(() => browser.close());

/** What a click on the element `#b` does in Chromium. */
async function clicked(html: string): Promise<string[]> {
	await page.setContent(`<!DOCTYPE html><body>${html}`);
	return page.evaluate(async () => {
		const seen: string[] = [];
		document.addEventListener("submit", (e) => {
			seen.push("submit");
			e.preventDefault();
		});
		document.addEventListener("reset", () => seen.push("reset"));
		document
			.querySelector("#plain")
			?.addEventListener("command", (e) =>
				seen.push((e as CommandEvent).command),
			);
		(document.querySelector("#b") as HTMLElement).click();
		await new Promise((done) => setTimeout(done, 20));
		for (const id of ["dialog", "popover", "both"]) {
			const element = document.getElementById(id);
			if (element?.matches(":modal")) seen.push(`${id} modal`);
			if (element?.matches(":popover-open")) seen.push(`${id} popover`);
		}
		return seen;
	});
}

const IN_FORM = (attribute: string, tag = "button") =>
	`${attribute} on <${tag}> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button".`;
const NONE = (attribute: string, tag: string, id: string) =>
	`${attribute} on <${tag}> names "${id}", an id that no element of the page has.`;
const NO_POPOVER =
	'<div id="plain"> at page.astro:5 has no popover attribute. Add popover to it.';
const NO_DIALOG = (tag: string, line: number) =>
	`<div id="${tag}"> at page.astro:${line} is no <dialog>. Make it one.`;

describe("a button that names another element", () => {
	test.each<[html: string, does: string[], problems: string[]]>([
		// In a form.
		[
			`<form><button id="b" popovertarget="popover">x</button></form>`,
			["submit"],
			[`1: ${IN_FORM("popovertarget")}`],
		],
		[
			`<form><button id="b" type="submit" popovertarget="popover">x</button></form>`,
			["submit"],
			[`1: ${IN_FORM("popovertarget")}`],
		],
		[
			`<form><button id="b" type="reset" popovertarget="popover">x</button></form>`,
			["reset"],
			[`1: ${IN_FORM("popovertarget")}`],
		],
		[
			`<form><input id="b" type="submit" popovertarget="popover"></form>`,
			["submit"],
			[`1: ${IN_FORM("popovertarget", "input")}`],
		],
		[
			`<form><input id="b" type="image" alt="x" popovertarget="popover"></form>`,
			["submit"],
			[`1: ${IN_FORM("popovertarget", "input")}`],
		],
		[
			`<form><button id="b" commandfor="dialog" command="show-modal">x</button></form>`,
			[],
			[`1: ${IN_FORM("commandfor")}`],
		],
		[
			`<form><button id="b" type="menu" commandfor="dialog" command="show-modal">x</button></form>`,
			[],
			[`1: ${IN_FORM("commandfor")}`],
		],
		[
			`<form><button id="b" type="submit" commandfor="dialog" command="show-modal">x</button></form>`,
			["submit"],
			[`1: ${IN_FORM("commandfor")}`],
		],
		[
			`<form><button id="b" commandfor="" popovertarget="popover">x</button></form>`,
			[],
			[`1: ${IN_FORM("popovertarget")}`],
		],
		[
			`<form id="f"></form><button id="b" form="f" popovertarget="popover">x</button>`,
			["submit"],
			[`1: ${IN_FORM("popovertarget")}`],
		],
		[
			`<form><button id="b" type="BUTTON" popovertarget="popover">x</button></form>`,
			["popover popover"],
			[],
		],
		[
			`<form><button id="b" type="button" commandfor="dialog" command="show-modal">x</button></form>`,
			["dialog modal"],
			[],
		],
		[
			`<form><input id="b" type="button" popovertarget="popover"></form>`,
			["popover popover"],
			[],
		],
		[
			`<form><button id="b" form="" popovertarget="popover">x</button></form>`,
			["popover popover"],
			[],
		],
		[
			`<form><button id="b" form="plain" popovertarget="popover">x</button></form>`,
			["popover popover"],
			[
				'1: form="plain" leaves <button> in no form: <div id="plain"> at page.astro:5 is no <form>. Name one.',
			],
		],
		[
			`<form></form><button id="b" popovertarget="popover">x</button>`,
			["popover popover"],
			[],
		],
		// The kind of the element it names.
		[
			`<button id="b" popovertarget="plain">x</button>`,
			[],
			[`1: popovertarget="plain" does nothing: ${NO_POPOVER}`],
		],
		[
			// Chromium tells the element of the command all the same.
			`<button id="b" commandfor="plain" command="show-popover">x</button>`,
			["show-popover"],
			[`1: command="show-popover" has no popover to act on: ${NO_POPOVER}`],
		],
		[
			`<button id="b" commandfor="plain" command="close">x</button>`,
			[],
			[`1: command="close" does nothing: ${NO_DIALOG("plain", 5)}`],
		],
		[
			`<button id="b" commandfor="popover" command="show-modal">x</button>`,
			[],
			[`1: command="show-modal" does nothing: ${NO_DIALOG("popover", 3)}`],
		],
		[
			`<button id="b" commandfor="both" command="show-modal">x</button>`,
			["both modal"],
			[],
		],
		[
			`<button id="b" commandfor="both" command="show-popover">x</button>`,
			["both popover"],
			[],
		],
		[
			`<button id="b" commandfor="dialog" command="SHOW-MODAL">x</button>`,
			["dialog modal"],
			[],
		],
		...["hide-popover", "toggle-popover"].map(
			(command): [string, string[], string[]] => [
				`<button id="b" commandfor="plain" command="${command}">x</button>`,
				[command],
				[`1: command="${command}" has no popover to act on: ${NO_POPOVER}`],
			],
		),
		[
			`<button id="b" commandfor="plain" command="request-close">x</button>`,
			[],
			[`1: command="request-close" does nothing: ${NO_DIALOG("plain", 5)}`],
		],
		// An <input> has no commands.
		[
			`<form><input id="b" type="button" commandfor="dialog" command="open"></form>`,
			[],
			[],
		],
		// The command.
		[
			`<button id="b" commandfor="plain" command="--spin">x</button>`,
			["--spin"],
			[],
		],
		[
			`<button id="b" commandfor="dialog" command="open">x</button>`,
			[],
			[
				'1: command="open" is no command the browser has: write show-modal, close, request-close, show-popover, hide-popover or toggle-popover, or a name of your own that starts with --.',
			],
		],
		[
			`<button id="b" commandfor="dialog">x</button>`,
			[],
			[
				'1: commandfor on <button> does nothing without a command. Add one, such as command="show-modal".',
			],
		],
		[
			`<button id="b" command="show-modal">x</button>`,
			[],
			[
				"1: command on <button> does nothing without a commandfor. Add one, with the id of the element the command is for.",
			],
		],
		// The command goes before the popover.
		[
			`<button id="b" popovertarget="plain" commandfor="dialog" command="show-modal">x</button>`,
			["dialog modal"],
			[],
		],
	])("%s", async (html, does, problems) => {
		const source = `${html}\n${TARGETS}`;
		expect(await clicked(source)).toEqual(does);
		expect(await reported(source)).toEqual(problems);
	});

	test("not an element in SVG after HTML not known in it, nor one whose popover is not known", async () => {
		expect(
			await reported(
				`<svg><Fragment set:html={Astro.props.html} /><button popovertarget="plain" /></svg>${TARGETS}`,
			),
		).toEqual([]);
		expect(
			await reported(
				`<button popovertarget="p">x</button><my-el id="p" popover={Astro.props.open}></my-el>`,
			),
		).toEqual([]);
	});

	test("a command on a button that has nothing else", async () => {
		expect(await reported(`<button command="show-modal">x</button>`)).toEqual([
			"1: command on <button> does nothing without a commandfor. Add one, with the id of the element the command is for.",
		]);
	});

	test("an <input> of text is no button, nor is an element in SVG, nor another with the type of one", async () => {
		expect(
			await reported(
				`<form><div type="button" popovertarget="plain"></div><input popovertarget="plain"><input type="submits" popovertarget="plain"><input type="my-submit" popovertarget="plain"><input type={Astro.props.t} popovertarget="plain"><svg><button popovertarget="plain" /></svg></form>${TARGETS}`,
			),
		).toEqual([]);
	});
});

describe("what is not certain is not reported", () => {
	test("an attribute whose value is not known, or that a spread may set", async () => {
		expect(
			await reported(`---
const { type, id, form, popover, rest } = Astro.props;
---
<form>
	<button type={type} popovertarget="popover">x</button>
	<button popovertarget={id}>x</button>
	<button form={form} popovertarget="popover">x</button>
	<button {...rest} popovertarget="popover">x</button>
	<button type="button" popovertarget="maybe">x</button>
	<button type="button" popovertarget="spread">x</button>
	<button type="button" commandfor={id} command="show-modal">x</button>
	<button type="button" commandfor="popover" command={id}>x</button>
	<button type="button" popovertarget="a&amp;b">x</button>
</form>
<div id="maybe" popover={popover}></div>
<div id="spread" {...rest}></div>
<div id={id}></div>
${TARGETS}`),
		).toEqual([]);
	});

	test("an element named whose `type` or `id` a spread before it may set", async () => {
		const LABEL = `<label for="a">x</label>`;
		const HIDDEN =
			'1: for="a" on <label> labels nothing: <input id="a"> at page.astro:2 takes no label. Name a control, such as an <input>.';
		for (const [element, problems] of [
			[`<input id="a" {...Astro.props.rest} type="hidden">`, []],
			[`<input id="a" type="hidden" {...Astro.props.rest}>`, [HIDDEN]],
			[`<div {...Astro.props.rest} id="a"></div>`, []],
		] as const) {
			expect(await reported(`${LABEL}\n${element}`), element).toEqual(problems);
			expect(
				await reported(`${LABEL}\n{Astro.props.a && ${element}}`),
				element,
			).toEqual(problems);
		}
	});

	test("what an element names or does by an attribute a spread may set, but by one before the spread", async () => {
		const REST = "{...Astro.props.rest}";
		const TAG = `---\nconst Tag = "button";\n---\n`;
		const NO_LABEL = `for="plain" on <label> labels nothing: <div id="plain"> at page.astro:5 takes no label. Name a control, such as an <input>.`;
		for (const [element, problems] of [
			[`<label for="plain" ${REST}>x</label>`, [`1: ${NO_LABEL}`]],
			[`<label ${REST} for="plain">x</label>`, []],
			[
				`<form><button type="submit" popovertarget="popover" ${REST}>x</button></form>`,
				// It may give a `form`.
				[],
			],
			[
				`<form id="f"></form><button form="f" type="submit" popovertarget="popover" ${REST}>x</button>`,
				[`1: ${IN_FORM("popovertarget")}`],
			],
			// It may give a `type`, a `commandfor` or a `command`.
			[
				`<form id="f"></form><button form="f" popovertarget="popover" ${REST}>x</button>`,
				[],
			],
			[`<button popovertarget="plain" ${REST}>x</button>`, []],
			[`<button command="show-modal" ${REST}>x</button>`, []],
			[`<button commandfor="dialog" ${REST}>x</button>`, []],
			[
				`<button commandfor="plain" command="close" ${REST}>x</button>`,
				[`1: command="close" does nothing: ${NO_DIALOG("plain", 5)}`],
			],
		] as const)
			expect(await reported(`${element}\n${TARGETS}`), element).toEqual(
				problems,
			);
		// Astro gives a tag that a value names the last of a name.
		for (const [element, problems] of [
			[`<Tag commandfor="plain" command="close" ${REST}>x</Tag>`, []],
			[
				`<Tag commandfor="plain" command="close" title={Astro.props.t}>x</Tag>`,
				[`4: command="close" does nothing: ${NO_DIALOG("plain", 8)}`],
			],
		] as const)
			expect(await reported(`${TAG}${element}\n${TARGETS}`), element).toEqual(
				problems,
			);
	});

	test("an attribute with a `&`, which may start a character reference", async () => {
		expect(
			await reported(
				`<button commandfor="plain" command="&#45;-spin">x</button>\n${TARGETS}`,
			),
		).toEqual([]);
	});

	test("an element whose tag a value names, whose attributes not known Astro's runtime is not given", async () => {
		expect(
			await reported(`---
const Tag = "button";
const Box = "div";
---
<form><Tag type={Astro.props.type} popovertarget="popover">x</Tag></form>
<form><Tag {...Astro.props.rest} popovertarget="popover">x</Tag></form>
<button popovertarget="box">x</button>
<Box id="box" popover={Astro.props.popover} />
${TARGETS}`),
		).toEqual([]);
	});

	test("but one whose tag a value names is, where all it is given is known", async () => {
		expect(
			await reported(`---
const Tag = "button";
const Box = "div";
---
<form><Tag popovertarget="box">x</Tag></form>
<Box id="box" />`),
		).toEqual([
			`5: ${IN_FORM("popovertarget")}`,
			'5: popovertarget="box" does nothing: <div id="box"> at page.astro:6 has no popover attribute. Add popover to it.',
		]);
	});

	test("no id, or one that an element of the right kind may have", async () => {
		expect(
			await reported(`<button popovertarget="b">x</button>
{Astro.props.b ? <div id="b"></div> : <div id="b" popover></div>}
<button popovertarget="">x</button>`),
		).toEqual([]);
	});

	describe("an element that may not render, where another may have its id instead", () => {
		const MAYBE = `<button popovertarget="a">x</button>
{Astro.props.a && <div id="a"></div>}`;
		const WRONG =
			'popovertarget="a" does nothing: <div id="a"> at page.astro:2 has no popover attribute. Add popover to it.';

		test("which none may in a page whose elements are all known", async () => {
			expect(await reported(MAYBE)).toEqual([`1: ${WRONG}`]);
			expect(
				await reported(`${MAYBE}<p {...{ id: "p" }}>{"text"}</p>`),
			).toEqual([`1: ${WRONG}`]);
			expect(
				await reported(
					`${MAYBE}<script>console.log(1);</script><style>p { color: red; }</style>`,
				),
			).toEqual([`1: ${WRONG}`]);
		});

		test.each([
			["HTML not known", "<Fragment set:html={Astro.props.html} />"],
			["a value not known, which may be HTML", "<p>{Astro.props.t}</p>"],
			["an id not known", "<p id={Astro.props.id}></p>"],
			["attributes not known", "<p {...Astro.props.rest}></p>"],
			["a component not known", "<Astro.props.C />"],
		])("which one may in a page with %s", async (_, unknown) => {
			expect(await reported(`${MAYBE}\n${unknown}`)).toEqual([]);
		});

		test("which none may by a spread not known after an `id`, the one the browser keeps", async () => {
			for (const known of [
				`<p id="b" {...Astro.props.rest}></p>`,
				`<p id={"b"} {...Astro.props.rest}></p>`,
				`<p {...{ id: "b" }} {...Astro.props.rest}></p>`,
				`<p id="b" {...Astro.props.rest} id="c"></p>`,
				`<p id="b" {...Astro.props.rest} {...Astro.props.more}></p>`,
				`<p id {...Astro.props.rest}></p>`,
				`<p id="b" {...Object.fromEntries(Astro.url.searchParams)}></p>`,
				`<my-el id="b" title={Astro.props.t}></my-el>`,
			]) {
				expect(await reported(`${MAYBE}\n${known}`), known).toEqual([
					`1: ${WRONG}`,
				]);
				expect(
					await reported(`<label for="c">x</label>${known}`),
					known,
				).toEqual([`warning 1: ${NONE("for", "label", "c")}`]);
			}
			await page.setContent(`<!DOCTYPE html><p id="b" id="c"></p>`);
			expect(await page.locator("p").getAttribute("id")).toBe("b");
		});

		test.each([
			`<p {...Astro.props.rest} id="b"></p>`,
			`<p {...Astro.props.rest} id="b" {...Astro.props.more}></p>`,
			`<p id={undefined} {...Astro.props.rest}></p>`,
			`<p id={Astro.props.id} {...Astro.props.rest}></p>`,
			`<Tag id="b" {...Astro.props.rest} />`,
			`<Tag {...Astro.props.rest} id="b" />`,
			`<Tag id={Astro.props.id} />`,
			`<my-el id="b" {...Astro.props.rest}></my-el>`,
		])("which one may by what may give it: %s", async (unknown) => {
			const TAG = `---\nconst Tag = "p";\n---\n`;
			expect(await reported(`${TAG}${MAYBE}\n${unknown}`)).toEqual([]);
			expect(
				await reported(`${TAG}<label for="c">x</label>${unknown}`),
			).toEqual([]);
		});

		test("but one that always renders is certain in any page, and in a component", async () => {
			const NAMES = `<button popovertarget="a">x</button>`;
			const UNKNOWN = "<p>{Astro.props.t}</p>";
			for (const always of [
				`<div id="a"></div>`,
				`{true && <div id="a"></div>}`,
			]) {
				const source = `${NAMES}\n${always}${UNKNOWN}`;
				expect(await reported(source), always).toEqual([`1: ${WRONG}`]);
				expect(await astro.references({ "A.astro": source }), always).toEqual([
					`1: ${WRONG.replace("page.astro", "A.astro")}`,
				]);
			}
			for (const maybe of [
				`{Astro.props.items.map(() => <div id="a"></div>)}`,
				`{Astro.props.a ? <div id="a"></div> : <p></p>}`,
				// It is text where the <textarea> renders.
				`{Astro.props.a && <Fragment set:html="<textarea>" />}<div id="a"></div>`,
			])
				expect(await reported(`${NAMES}\n${maybe}${UNKNOWN}`), maybe).toEqual(
					[],
				);
		});

		/** A page with a component whose elements are not read where its tag is. */
		const without = (component: string, tag: string) => ({
			"C.astro": component,
			"page.astro": `---
import C from "./C.astro";
---
${MAYBE}
${tag}`,
		});

		test("which one may in a page with a component that renders in itself", async () => {
			expect(
				await astro.references(
					without(
						"<p>{Astro.props.n && <Astro.self n={1} />}</p>",
						"<C n={1} />",
					),
				),
			).toEqual([]);
		});

		test("which one may in a page with a component that renders in a request of its own", async () => {
			const served = await project({ adapter });
			try {
				expect(
					await served.references(without("<p></p>", "<C server:defer />")),
				).toEqual([]);
			} finally {
				await served.close();
			}
		});

		test("which one may in the page that renders the component", async () => {
			expect(await astro.references({ "A.astro": MAYBE })).toEqual([]);
			expect(
				await astro.references({
					"A.astro": MAYBE,
					"page.astro": `---
import A from "./A.astro";
---
<A a={Astro.props.a} />`,
				}),
			).toEqual([
				`A.astro:1: ${WRONG.replace("page.astro", "A.astro")} (in page.astro)`,
			]);
		});
	});

	test("a button that may be in no form", async () => {
		expect(
			await reported(`<Fragment set:html={Astro.props.html} />
{Astro.props.a ? <p><button popovertarget="popover">x</button></p> : <form><button type="button" popovertarget="popover">x</button></form>}
${TARGETS}`),
		).toEqual([]);
	});

	test("what `set:html` renders, but as an element another names", async () => {
		expect(
			await reported(`<Fragment set:html={'<form><button popovertarget="html">x</button></form><p id="html"></p>'} />
<button popovertarget="html">x</button>`),
		).toEqual([
			'2: popovertarget="html" does nothing: <p id="html"> at page.astro:1 has no popover attribute. Add popover to it.',
		]);
	});
});

test("a button that may not render is reported: where it does, it is wrong", async () => {
	expect(
		await reported(`{Astro.props.a && <form><button popovertarget="popover">x</button></form>}
${TARGETS}`),
	).toEqual([`1: ${IN_FORM("popovertarget")}`]);
});

test("a <form> the browser makes none of is not what a button names, whatever HTML is before it in the <form> around it", async () => {
	expect(
		await reported(
			`<form><div><Fragment set:html={Astro.props.html} /><form id="x"></form></div></form><button popovertarget="x">x</button>`,
		),
	).toEqual([]);
});

test("reports are in the order of the page, also of markup the browser may read as text", async () => {
	expect(
		await reported(`{Astro.props.a ? <Fragment set:html="<textarea>" /> : <b></b>}<div is:raw>
<form><button popovertarget="popover">x</button></form></textarea>
<form><button popovertarget="popover">x</button></form></div>
${TARGETS}`),
	).toEqual([2, 3].map((line) => `${line}: ${IN_FORM("popovertarget")}`));
});

test("the content of a <template> is not what an element outside it names, but is what one in it does", async () => {
	expect(
		await reported(`<button popovertarget="row">x</button>
<template><p id="row"></p><button popovertarget="row">x</button><form><button popovertarget="row">x</button></form></template>
<form><template><button type="submit" popovertarget="p">x</button></template></form>`),
	).toEqual([
		'2: popovertarget="row" does nothing: <p id="row"> at page.astro:2 has no popover attribute. Add popover to it.',
		`2: ${IN_FORM("popovertarget")}`,
		`warning 3: ${NONE("popovertarget", "button", "p")}`,
	]);
});

test("one in a <template> names one in it, or in the page, but none of another <template>, which may not be cloned", async () => {
	const IN_ONE = `<template><button form="f" popovertarget="p">x</button></template>`;
	const OTHERS = `<form id="f"></form><p id="p"></p>`;
	const NO_POPOVER_ON = `popovertarget="p" does nothing: <p id="p"> at page.astro:2 has no popover attribute. Add popover to it.`;
	expect(await reported(`${IN_ONE}\n${OTHERS}`)).toEqual([
		`1: ${IN_FORM("popovertarget")}`,
		`1: ${NO_POPOVER_ON}`,
	]);
	expect(await reported(`${IN_ONE}\n<template>${OTHERS}</template>`)).toEqual(
		[],
	);
	// Which one it names is not known, where another <template> has one of the right kind.
	expect(
		await reported(
			`${IN_ONE}\n${OTHERS}<template><p id="p" popover></p></template>`,
		),
	).toEqual([`1: ${IN_FORM("popovertarget")}`]);
	// One outside names none inside.
	expect(
		await reported(
			`<button popovertarget="p">x</button>\n${OTHERS}<template><p id="p" popover></p></template>`,
		),
	).toEqual([`1: ${NO_POPOVER_ON}`]);
});

describe("an element that names another", () => {
	/** What Chromium makes of the element `#b`: its label's control, its form and its list. */
	const made = async (html: string) => {
		await page.setContent(`<!DOCTYPE html><body>${html}`);
		return page.evaluate(() => {
			const b = document.querySelector("#b") as HTMLInputElement &
				HTMLLabelElement;
			return [b.control, b.form, b.list].map((e) => e?.id).filter(Boolean);
		});
	};

	test.each<[html: string, names: string[], problems: string[]]>([
		[`<label id="b" for="a">x</label><input id="a">`, ["a"], []],
		...["button", "meter", "output", "progress", "select", "textarea"].map(
			(tag): [string, string[], string[]] => [
				`<label id="b" for="a">x</label><${tag} id="a"></${tag}>`,
				["a"],
				[],
			],
		),
		[
			`<label id="b" for="a">x</label><button id="a" type="hidden"></button>`,
			["a"],
			[],
		],
		[
			`<label id="b" for="a">x</label><div id="a"></div>`,
			[],
			[
				'1: for="a" on <label> labels nothing: <div id="a"> at page.astro:1 takes no label. Name a control, such as an <input>.',
			],
		],
		[
			`<label id="b" for="a">x</label><input id="a" type="HIDDEN">`,
			[],
			[
				'1: for="a" on <label> labels nothing: <input id="a"> at page.astro:1 takes no label. Name a control, such as an <input>.',
			],
		],
		[
			`<label id="b" for="a">x</label><svg><input id="a" /></svg>`,
			[],
			[
				'1: for="a" on <label> labels nothing: <input id="a"> at page.astro:1 takes no label. Name a control, such as an <input>.',
			],
		],
		// It may be one a script defines as a control.
		[`<label id="b" for="a">x</label><x-field id="a"></x-field>`, [], []],
		[`<form id="f"></form><input id="b" form="f">`, ["f"], []],
		[
			`<div id="f"></div><form id="g"><input id="b" form="f"></form>`,
			[],
			[
				'1: form="f" leaves <input> in no form: <div id="f"> at page.astro:1 is no <form>. Name one.',
			],
		],
		...["button", "fieldset", "object", "output", "select", "textarea"].map(
			(tag): [string, string[], string[]] => [
				`<div id="f"></div><form id="g"><${tag} id="b" form="f"></${tag}></form>`,
				[],
				[
					`1: form="f" leaves <${tag}> in no form: <div id="f"> at page.astro:1 is no <form>. Name one.`,
				],
			],
		),
		[`<input id="b" list="l"><datalist id="l"></datalist>`, ["l"], []],
		[
			`<input id="b" list="l"><ul id="l"></ul>`,
			[],
			[
				'1: list="l" on <input> suggests nothing: <ul id="l"> at page.astro:1 is no <datalist>. Name one.',
			],
		],
		// An attribute that names nothing on this element.
		[`<div id="b" form="p" list="p" for="p"></div><p id="p"></p>`, [], []],
	])("%s", async (html, names, problems) => {
		expect(await made(html)).toEqual(names);
		expect(await reported(html)).toEqual(problems);
	});

	test("by an id that no element of the page has is warned of", async () => {
		expect(
			await reported(`<button popovertarget="a">x</button>
<button commandfor="a" command="--b">x</button>
<label for="a">x</label>
<input form="a" list="b">
<p aria-labelledby=" a  p " aria-describedby="p b" id="p"></p>
<table><tr><td headers="p a">x</td></tr></table>
<svg aria-labelledby="a"></svg>
<input type="button" popovertarget="a">
<table><tr><th headers="a">x</th></tr></table>`),
		).toEqual([
			`warning 1: ${NONE("popovertarget", "button", "a")}`,
			`warning 2: ${NONE("commandfor", "button", "a")}`,
			`warning 3: ${NONE("for", "label", "a")}`,
			`warning 4: ${NONE("form", "input", "a")}`,
			`warning 4: ${NONE("list", "input", "b")}`,
			`warning 5: ${NONE("aria-labelledby", "p", "a")}`,
			`warning 5: ${NONE("aria-describedby", "p", "b")}`,
			`warning 6: ${NONE("headers", "td", "a")}`,
			`warning 7: ${NONE("aria-labelledby", "svg", "a")}`,
			`warning 8: ${NONE("popovertarget", "input", "a")}`,
			`warning 9: ${NONE("headers", "th", "a")}`,
		]);
	});

	test("but not where an element in SVG or in a <template> has it, or one not known may", async () => {
		const LABEL = `<p aria-labelledby="a"></p>`;
		expect(
			await reported(`${LABEL}<svg><title id="a">t</title></svg>`),
		).toEqual([]);
		expect(
			await reported(`${LABEL}<template><p id="a"></p></template>`),
		).toEqual([]);
		expect(await reported(`${LABEL}<svg {...Astro.props.icon} />`)).toEqual([]);
		expect(await astro.references({ "A.astro": LABEL })).toEqual([]);
	});
});

test("a <form> of a component is made or not as the page it is placed in decides", async () => {
	const files = (page: string) => ({
		"Owned.astro": `<form id="f"></form><button form="f" popovertarget="p">x</button>`,
		"page.astro": `---
import Owned from "./Owned.astro";
---
<p id="p" popover></p>
${page}`,
	});
	expect(await astro.references(files("<Owned />"))).toEqual([
		`Owned.astro:1: ${IN_FORM("popovertarget")} (in page.astro)`,
	]);
	expect(
		await astro.references(files("<form><Owned /></form>"), {
			nesting: false,
			missing: false,
		}),
	).toEqual([]);
});

describe("components", () => {
	const OPEN = `---
const { target, type } = Astro.props;
---
<p></p>
<button type={type} popovertarget={target}><slot /></button>`;

	test("what the page passes a component decides: reported in the component, with the page", async () => {
		expect(
			await astro.references({
				"Open.astro": OPEN,
				"page.astro": `---
import Open from "./Open.astro";
---
<form><Open target="menu">x</Open></form>
<Open target="menu">x</Open>
<Open target="other">x</Open>
<div id="menu" popover></div>
<div id="other"></div>`,
			}),
		).toEqual([
			`Open.astro:5: ${IN_FORM("popovertarget")} (in page.astro)`,
			'Open.astro:5: popovertarget="other" does nothing: <div id="other"> at page.astro:8 has no popover attribute. Add popover to it. (in page.astro)',
		]);
	});

	test("what is wrong in a component alone is reported once, however many render it", async () => {
		expect(
			await astro.references({
				"Form.astro": `<form><button popovertarget="menu">x</button></form>`,
				"Both.astro": `---
import Form from "./Form.astro";
---
<Form /><Form />`,
				"page.astro": `---
import Both from "./Both.astro";
---
<Both /><Both /><p id="menu" popover></p>`,
			}),
		).toEqual([`Form.astro:1: ${IN_FORM("popovertarget")}`]);
	});

	test("where a component renders what it is passed decides whether that is in the form", async () => {
		const passedTo = (name: string) =>
			astro.references({
				"Row.astro": "<template><slot /></template>",
				"Box.astro": "<div><slot /></div>",
				"page.astro": `---
import C from "./${name}.astro";
---
<form><C><button popovertarget="popover">x</button></C></form>
<p id="popover" popover></p>`,
			});
		expect(await passedTo("Row")).toEqual([]);
		expect(await passedTo("Box")).toEqual([
			`page.astro:4: ${IN_FORM("popovertarget")}`,
		]);
	});

	test("one of a package is not reported, as its author alone can mend it", async () => {
		expect(
			await astro.references({
				"node_modules/ui/Form.astro": `<form><button popovertarget="menu">x</button></form>`,
				"page.astro": `---
import Form from "./node_modules/ui/Form.astro";
---
<Form />`,
			}),
		).toEqual([]);
	});
});

test("each kind of report is turned off alone", async () => {
	const files = {
		"page.astro": `<form><button popovertarget="popover">x</button></form>
<button popovertarget="plain">x</button>
<button commandfor="dialog" command="open">x</button>
<button commandfor="dialog">x</button>
<label for="none">x</label>
<p><div></div></p>
${TARGETS}`,
	};
	const lines = async (checks: Parameters<typeof astro.references>[1]) =>
		(await astro.references(files, checks))
			.map((p) => p.split(":")[0]?.replace("warning ", ""))
			.sort();
	expect(await lines({})).toEqual(["1", "2", "3", "4", "5", "6"]);
	expect(await lines({ buttonType: false })).toEqual(["2", "3", "4", "5", "6"]);
	expect(await lines({ target: false })).toEqual(["1", "3", "4", "5", "6"]);
	expect(await lines({ command: false })).toEqual(["1", "2", "5", "6"]);
	expect(await lines({ missing: false })).toEqual(["1", "2", "3", "4", "6"]);
	expect(await lines({ nesting: false })).toEqual(["1", "2", "3", "4", "5"]);
});
