import { describe, expect, test } from "vitest";
import {
	generateRuntimeModule,
	generateTypeDeclarationBlock,
} from "../src/codegen.ts";
import { resolveDomType } from "../src/dom-types.ts";
import { parseAstroBindings } from "../src/parser.ts";

const dom = (tag: string) => resolveDomType(tag, "html");
const bindingsOf = (source: string) => parseAstroBindings(source).bindings;

const SOURCE = `---
const { show, items } = Astro.props;
---
<form>
	{show && <div id="promo-banner" />}
	<select id="plan-type"></select>
	<input id="handle" />
	<ul id="photo-cards">{items.map((i) => <li>{i}</li>)}</ul>
	{show ? <p id="note" /> : <span id="note" />}
</form>`;

/** Ids set at run time: each binding is a function of the values. */
const RUN_TIME = `<ul>{items.map((item) => <li id={\`row-\${item.id}\`}></li>)}</ul>
<p id={"cell-" + x + "-" + y}></p>
<i id={slug}></i>`;

describe("generateRuntimeModule", () => {
	test("an id set at run time is a function that finds the element by the id its values make", () => {
		expect(
			generateRuntimeModule("Rows", bindingsOf(RUN_TIME)),
		).toBe(`function find(root, id) {
	if (id === "") return null;
	const selector = "#" + CSS.escape(id);
	return root.matches?.(selector) ? root : root.querySelector(selector);
}

export function bind(root) {
	return {
		"row": (p0) => find(root, "row-" + String(p0)),
		"cell": (p0, p1) => find(root, "cell-" + String(p0) + "-" + String(p1)),
		"slug": (p0) => find(root, String(p0)),
	};
}
`);
	});

	test("finds required elements when bind runs, conditional ones on each access, and imports nothing", () => {
		expect(
			generateRuntimeModule("components/OrderForm", bindingsOf(SOURCE)),
		).toBe(`function find(root, id) {
	if (id === "") return null;
	const selector = "#" + CSS.escape(id);
	return root.matches?.(selector) ? root : root.querySelector(selector);
}

function required(root, id) {
	const element = find(root, id);
	if (element === null)
		throw new Error("[starbind] Missing required bound element with id " + JSON.stringify(id) + " in component \\"components/OrderForm\\".");
	return element;
}

export function bind(root) {
	const _e0 = required(root, "plan-type");
	const _e1 = required(root, "handle");
	const _e2 = required(root, "photo-cards");
	const _e3 = required(root, "note");
	return {
		get "promoBanner"() { return find(root, "promo-banner"); },
		"planType": _e0,
		"handle": _e1,
		"photoCards": _e2,
		"note": _e3,
	};
}
`);
	});

	test("a module without required elements defines no required helper", () => {
		expect(
			generateRuntimeModule("Plain", bindingsOf(`{a && <p id="a"></p>}`)),
		).toBe(`function find(root, id) {
	if (id === "") return null;
	const selector = "#" + CSS.escape(id);
	return root.matches?.(selector) ? root : root.querySelector(selector);
}

export function bind(root) {
	return {
		get "a"() { return find(root, "a"); },
	};
}
`);
		expect(
			generateRuntimeModule("Plain", bindingsOf(`<p></p>`)),
		).toBe(`export function bind(root) {
	return {
	};
}
`);
	});
});

describe("generateTypeDeclarationBlock", () => {
	test("declares the refs and bind", () => {
		expect(
			generateTypeDeclarationBlock(
				"components/OrderForm",
				"src/components/OrderForm.astro",
				bindingsOf(SOURCE),
			),
		).toBe(`declare module "starbind:components/OrderForm" {
	export interface Refs {
		/** Bound to <div> \`id="promo-banner"\` (live conditional/nullable getter) in \`src/components/OrderForm.astro\` */
		readonly "promoBanner": ${dom("div")} | null;
		/** Bound to <select> \`id="plan-type"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "planType": ${dom("select")};
		/** Bound to <input> \`id="handle"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "handle": ${dom("input")};
		/** Bound to <ul> \`id="photo-cards"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "photoCards": ${dom("ul")};
		/** Bound to <p> | <span> \`id="note"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "note": ${dom("p")} | ${dom("span")};
	}

	export function bind(root: ParentNode): Refs;
}`);
	});

	test("an id set at run time is a function of its values, typed by every element whose id they may make", () => {
		expect(
			generateTypeDeclarationBlock(
				"Rows",
				"src/Rows.astro",
				bindingsOf(RUN_TIME),
			),
		).toBe(`declare module "starbind:Rows" {
	export interface Refs {
		/** Bound to <li> | <i> \`id="row-\${itemId}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "row": (itemId: string | number) => ${dom("li")} | ${dom("i")} | null;
		/** Bound to <p> | <i> \`id="cell-\${x}-\${y}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "cell": (x: string | number, y: string | number) => ${dom("p")} | ${dom("i")} | null;
		/** Bound to <i> | <li> | <p> \`id="\${slug}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "slug": (slug: string | number) => ${dom("i")} | ${dom("li")} | ${dom("p")} | null;
	}

	export function bind(root: ParentNode): Refs;
}`);
	});

	test("an id cannot end its doc comment", () => {
		expect(
			generateTypeDeclarationBlock(
				"Plain",
				"src/Plain.astro",
				bindingsOf(`<p id="a*/b"></p>`),
			),
		).toBe(`declare module "starbind:Plain" {
	export interface Refs {
		/** Bound to <p> \`id="a*\\/b"\` (eager required) in \`src/Plain.astro\` */
		readonly "aB": ${dom("p")};
	}

	export function bind(root: ParentNode): Refs;
}`);
	});

	test("a template that binds nothing declares empty refs", () => {
		expect(
			generateTypeDeclarationBlock(
				"Plain",
				"src/Plain.astro",
				bindingsOf(`<p></p>`),
			),
		).toBe(`declare module "starbind:Plain" {
	export interface Refs {
	}

	export function bind(root: ParentNode): Refs;
}`);
	});
});
