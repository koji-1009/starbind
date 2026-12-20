import { afterAll, describe, expect, test } from "vitest";
import {
	generateRuntimeModule,
	generateTypeDeclarationBlock,
} from "../src/codegen.ts";
import { resolveDomType } from "../src/dom-types.ts";
import { project } from "./project.ts";

const dom = (tag: string) => resolveDomType(tag, "html");
const astro = await project();
afterAll(() => astro.close());
const parsedOf = (source: string) => astro.parse(source);

const SOURCE = `---
const { show, items } = Astro.props;
---
<form>
	{show && <div id="promo-banner" />}
	<select id="plan-type"></select>
	<input id="handle" />
	{show ? <p id="note" /> : <span id="note" />}
	<ul id="photo-cards">{items.map((i) => <li>{i}</li>)}</ul>
</form>`;

/** Ids set at run time: each binding is a function of the values. */
const RUN_TIME = `<ul>{items.map((item) => <li id={\`row-\${item.id}\`}></li>)}</ul>
<p id={"cell-" + x + "-" + y}></p>
<i id={slug}></i>`;

/** A component rendered more than once, its ids made of its props. */
const COPIES = `---
const { id, open, items } = Astro.props;
---
<div class="counter">
	{open && <h2 id={\`title-\${id}\`}></h2>}
	<output id={\`value-\${id}\`}>0</output>
	<button type="button" id={\`increment-\${id}\`}>+</button>
	<ul>{items.map((item) => <li id={\`row-\${id}-\${item.id}\`}></li>)}</ul>
</div>`;

const FIND = `function find(root, id) {
	if (id === "") return null;
	const selector = "#" + CSS.escape(id);
	return root.matches?.(selector) ? root : root.querySelector(selector);
}
`;

const required = (moduleKey: string) => `function required(root, id) {
	const element = find(root, id);
	if (element === null)
		throw new Error("[starbind] Missing required bound element with id " + JSON.stringify(id) + " in component \\"${moduleKey}\\".");
	return element;
}
`;

const HAS = `function has(root, id, tags) {
	return tags.includes(find(root, id)?.localName);
}
`;

describe("generateRuntimeModule", () => {
	test("an id set at run time is a function that finds the element by the id its values make", async () => {
		const { bindings, copies } = await parsedOf(RUN_TIME);
		expect(generateRuntimeModule("Rows", bindings, copies)).toBe(`${FIND}
export function bind(root) {
	return {
		"row": (p0) => find(root, "row-" + String(p0)),
		"cell": (p0, p1) => find(root, "cell-" + String(p0) + "-" + String(p1)),
		"slug": (p0) => find(root, String(p0)),
	};
}

export function bindAll(root) {
	return [];
}
`);
	});

	test("finds required elements when bind runs, conditional ones on each access, and imports nothing; bindAll finds the one copy whose required elements are there", async () => {
		const { bindings, copies } = await parsedOf(SOURCE);
		expect(
			generateRuntimeModule("components/OrderForm", bindings, copies),
		).toBe(`${FIND}
${required("components/OrderForm")}
${HAS}
export function bind(root) {
	const _e0 = required(root, "plan-type");
	const _e1 = required(root, "handle");
	const _e2 = required(root, "note");
	const _e3 = required(root, "photo-cards");
	return {
		get "promoBanner"() { return find(root, "promo-banner"); },
		"planType": _e0,
		"handle": _e1,
		"note": _e2,
		"photoCards": _e3,
	};
}

export function bindAll(root) {
	if (!has(root, "plan-type", ["select"])) return [];
	if (!has(root, "handle", ["input"])) return [];
	if (!has(root, "note", ["p", "span"])) return [];
	if (!has(root, "photo-cards", ["ul"])) return [];
	return [{
		get "promoBanner"() { return find(root, "promo-banner"); },
		"planType": required(root, "plan-type"),
		"handle": required(root, "handle"),
		"note": required(root, "note"),
		"photoCards": required(root, "photo-cards"),
	}];
}
`);
	});

	test("bindAll finds a copy by each element with the tag of its first required element with values, and an id its parts and values make, whose values make the ids of its other required elements", async () => {
		const { bindings, copies } = await parsedOf(COPIES);
		expect(
			generateRuntimeModule("components/Counter", bindings, copies),
		).toBe(`${FIND}
${required("components/Counter")}
${HAS}
function withIds(root) {
	const elements = [...root.querySelectorAll("[id]")];
	return root.matches?.("[id]") ? [root, ...elements] : elements;
}

function split(id, parts, slots) {
	const ways = [];
	const from = (at, i, values) => {
		if (!id.startsWith(parts[i], at)) return;
		const end = at + parts[i].length;
		if (i === slots.length) {
			if (end === id.length) ways.push(values);
			return;
		}
		const known = values[slots[i]];
		if (known !== undefined) {
			if (id.startsWith(known, end)) from(end + known.length, i + 1, values);
			return;
		}
		for (let to = end; to <= id.length; to++) {
			const next = [...values];
			next[slots[i]] = id.slice(end, to);
			from(to, i + 1, next);
		}
	};
	from(0, 0, []);
	return ways;
}

export function bind(root) {
	return {
		"title": (p0) => find(root, "title-" + String(p0)),
		"value": (p0) => find(root, "value-" + String(p0)),
		"increment": (p0) => find(root, "increment-" + String(p0)),
		"row": (p0, p1) => find(root, "row-" + String(p0) + "-" + String(p1)),
	};
}

export function bindAll(root) {
	const copies = [];
	for (const element of withIds(root)) {
		if (!["output"].includes(element.localName)) continue;
		for (const v of split(element.id, ["value-", ""], [0])) {
			if (!has(root, "increment-" + v[0], ["button"])) continue;
			copies.push({
				get "title"() { return find(root, "title-" + v[0]); },
				"value": required(root, "value-" + v[0]),
				"increment": required(root, "increment-" + v[0]),
				"row": (p0) => find(root, "row-" + v[0] + "-" + String(p0)),
			});
			break;
		}
	}
	return copies;
}
`);
	});

	test("a module without required elements defines no required helper", async () => {
		const conditional = await parsedOf(`{a && <p id="a"></p>}`);
		expect(
			generateRuntimeModule("Plain", conditional.bindings, conditional.copies),
		).toBe(`${FIND}
export function bind(root) {
	return {
		get "a"() { return find(root, "a"); },
	};
}

export function bindAll(root) {
	return [];
}
`);
		const none = await parsedOf(`<p></p>`);
		expect(
			generateRuntimeModule("Plain", none.bindings, none.copies),
		).toBe(`export function bind(root) {
	return {
	};
}

export function bindAll(root) {
	return [];
}
`);
	});
});

describe("generateTypeDeclarationBlock", () => {
	test("declares the refs, the refs of a copy, bind and bindAll", async () => {
		const { bindings, copies } = await parsedOf(SOURCE);
		expect(
			generateTypeDeclarationBlock(
				"components/OrderForm",
				"src/components/OrderForm.astro",
				bindings,
				copies,
			),
		).toBe(`declare module "starbind:components/OrderForm" {
	export interface Refs {
		/** Bound to <div> \`id="promo-banner"\` (live conditional/nullable getter) in \`src/components/OrderForm.astro\` */
		readonly "promoBanner": ${dom("div")} | null;
		/** Bound to <select> \`id="plan-type"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "planType": ${dom("select")};
		/** Bound to <input> \`id="handle"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "handle": ${dom("input")};
		/** Bound to <p> | <span> \`id="note"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "note": ${dom("p")} | ${dom("span")};
		/** Bound to <ul> \`id="photo-cards"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "photoCards": ${dom("ul")};
	}

	export interface CopyRefs {
		/** Bound to <div> \`id="promo-banner"\` (live conditional/nullable getter) in \`src/components/OrderForm.astro\` */
		readonly "promoBanner": ${dom("div")} | null;
		/** Bound to <select> \`id="plan-type"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "planType": ${dom("select")};
		/** Bound to <input> \`id="handle"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "handle": ${dom("input")};
		/** Bound to <p> | <span> \`id="note"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "note": ${dom("p")} | ${dom("span")};
		/** Bound to <ul> \`id="photo-cards"\` (eager required) in \`src/components/OrderForm.astro\` */
		readonly "photoCards": ${dom("ul")};
	}

	export function bind(root: ParentNode): Refs;
	export function bindAll(root: ParentNode): CopyRefs[];
}`);
	});

	test("an id set at run time is a function of its values, typed by every element whose id they may make; with no required element, bindAll finds no copy", async () => {
		const { bindings, copies } = await parsedOf(RUN_TIME);
		expect(
			generateTypeDeclarationBlock("Rows", "src/Rows.astro", bindings, copies),
		).toBe(`declare module "starbind:Rows" {
	export interface Refs {
		/** Bound to <li> | <i> \`id="row-\${itemId}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "row": (itemId: string | number) => ${dom("li")} | ${dom("i")} | null;
		/** Bound to <p> | <i> \`id="cell-\${x}-\${y}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "cell": (x: string | number, y: string | number) => ${dom("p")} | ${dom("i")} | null;
		/** Bound to <i> | <li> | <p> \`id="\${slug}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "slug": (slug: string | number) => ${dom("i")} | ${dom("li")} | ${dom("p")} | null;
	}

	export interface CopyRefs {
		/** Bound to <li> | <i> \`id="row-\${itemId}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "row": (itemId: string | number) => ${dom("li")} | ${dom("i")} | null;
		/** Bound to <p> | <i> \`id="cell-\${x}-\${y}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "cell": (x: string | number, y: string | number) => ${dom("p")} | ${dom("i")} | null;
		/** Bound to <i> | <li> | <p> \`id="\${slug}"\` (found on each call) in \`src/Rows.astro\` */
		readonly "slug": (slug: string | number) => ${dom("i")} | ${dom("li")} | ${dom("p")} | null;
	}

	export function bind(root: ParentNode): Refs;
	export function bindAll(root: ParentNode): [];
}`);
	});

	test("in a copy, an id made of its values is an element, required where its element is; one with other values is a function of those", async () => {
		const { bindings, copies } = await parsedOf(COPIES);
		expect(
			generateTypeDeclarationBlock(
				"components/Counter",
				"src/components/Counter.astro",
				bindings,
				copies,
			),
		).toBe(`declare module "starbind:components/Counter" {
	export interface Refs {
		/** Bound to <h2> \`id="title-\${id}"\` (found on each call) in \`src/components/Counter.astro\` */
		readonly "title": (id: string | number) => ${dom("h2")} | null;
		/** Bound to <output> \`id="value-\${id}"\` (found on each call) in \`src/components/Counter.astro\` */
		readonly "value": (id: string | number) => ${dom("output")} | null;
		/** Bound to <button> \`id="increment-\${id}"\` (found on each call) in \`src/components/Counter.astro\` */
		readonly "increment": (id: string | number) => ${dom("button")} | null;
		/** Bound to <li> \`id="row-\${id}-\${itemId}"\` (found on each call) in \`src/components/Counter.astro\` */
		readonly "row": (id: string | number, itemId: string | number) => ${dom("li")} | null;
	}

	export interface CopyRefs {
		/** Bound to <h2> \`id="title-\${id}"\` (live conditional/nullable getter) in \`src/components/Counter.astro\` */
		readonly "title": ${dom("h2")} | null;
		/** Bound to <output> \`id="value-\${id}"\` (eager required) in \`src/components/Counter.astro\` */
		readonly "value": ${dom("output")};
		/** Bound to <button> \`id="increment-\${id}"\` (eager required) in \`src/components/Counter.astro\` */
		readonly "increment": ${dom("button")};
		/** Bound to <li> \`id="row-\${id}-\${itemId}"\` (found on each call) in \`src/components/Counter.astro\` */
		readonly "row": (itemId: string | number) => ${dom("li")} | null;
	}

	export function bind(root: ParentNode): Refs;
	export function bindAll(root: ParentNode): CopyRefs[];
}`);
	});

	test("an id cannot end its doc comment", async () => {
		const { bindings, copies } = await parsedOf(`<p id="a*/b"></p>`);
		expect(
			generateTypeDeclarationBlock(
				"Plain",
				"src/Plain.astro",
				bindings,
				copies,
			),
		).toBe(`declare module "starbind:Plain" {
	export interface Refs {
		/** Bound to <p> \`id="a*\\/b"\` (eager required) in \`src/Plain.astro\` */
		readonly "aB": ${dom("p")};
	}

	export interface CopyRefs {
		/** Bound to <p> \`id="a*\\/b"\` (eager required) in \`src/Plain.astro\` */
		readonly "aB": ${dom("p")};
	}

	export function bind(root: ParentNode): Refs;
	export function bindAll(root: ParentNode): CopyRefs[];
}`);
	});

	test("a template that binds nothing declares empty refs", async () => {
		const { bindings, copies } = await parsedOf(`<p></p>`);
		expect(
			generateTypeDeclarationBlock(
				"Plain",
				"src/Plain.astro",
				bindings,
				copies,
			),
		).toBe(`declare module "starbind:Plain" {
	export interface Refs {
	}

	export interface CopyRefs {
	}

	export function bind(root: ParentNode): Refs;
	export function bindAll(root: ParentNode): [];
}`);
	});
});
