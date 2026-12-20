// Generated modules run in a browser against the HTML Astro renders for their templates,
// tests/fixtures/components/*.astro: vitest.config.ts serves both, as Vite and Astro serve them.

import { bind as bindCard } from "starbind:components/Card";
import { bindAll as bindAllCopyBlocks } from "starbind:components/CopyBlock";
import { bindAll as bindAllCounters } from "starbind:components/Counter";
import { bind as bindEscapes } from "starbind:components/Escapes";
import { bind, bindAll } from "starbind:components/OrderForm";
import { bindAll as bindAllPairs } from "starbind:components/Pair";
import {
	bindAll as bindAllRows,
	bind as bindRows,
} from "starbind:components/Rows";
import { describe, expect, test } from "vitest";
import { commands } from "vitest/browser";

declare module "vitest/browser" {
	interface BrowserCommands {
		/** tests/fixtures/<path>.astro's HTML, as Astro renders it with `props`. */
		fixtureHtml(path: string, props?: Record<string, unknown>): Promise<string>;
	}
}

/** tests/fixtures/components/OrderForm.astro's HTML. */
const orderForm = (photos: string[], showPromo: boolean) =>
	commands.fixtureHtml("components/OrderForm", { photos, showPromo });

const form = () => document.querySelector("form") as HTMLFormElement;

describe("the generated module", () => {
	test("binds required elements now, conditional ones live", async () => {
		document.body.innerHTML = await orderForm(["a", "b"], false);
		const refs = bind(form());
		expect((refs.planType as HTMLSelectElement).value).toBe("a");
		expect((refs.photoCards as HTMLDivElement).children).toHaveLength(2);
		expect(refs.promoBanner).toBeNull();

		form().insertAdjacentHTML("afterbegin", `<div id="promo-banner"></div>`);
		expect(refs.promoBanner).not.toBeNull();
		expect(Object.keys(refs)).toEqual([
			"promoBanner",
			"planType",
			"selectedCount",
			"photoCards",
		]);
	});

	test("finds only the elements inside the root, not another component's with the same id", async () => {
		document.body.innerHTML = `<input id="plan-type" />${await orderForm([], false)}`;
		const refs = bind(form());
		expect((refs.planType as Element).tagName).toBe("SELECT");
	});

	test("finds the root itself when it is one of the elements: tests/fixtures/components/Card.astro, bound to each card", async () => {
		const card = await commands.fixtureHtml("components/Card");
		document.body.innerHTML = card + card;
		const [first, second] = document.querySelectorAll("article");
		const refs = bindCard(second as HTMLElement);
		expect(refs.card).toBe(second);
		expect(refs.cardTitle).toBe((second as HTMLElement).querySelector("h2"));
		expect(bindCard(document).card).toBe(first);
	});

	test("finds elements by the id the browser reads: tests/fixtures/components/Escapes.astro", async () => {
		document.body.innerHTML = await commands.fixtureHtml("components/Escapes");
		const refs = bindEscapes(document.body.firstElementChild as HTMLDivElement);
		expect(
			Object.entries(refs).map(([name, e]) => [name, (e as Element).id]),
		).toEqual([
			["aB", "a&b"],
			["lineFeed", "line\nfeed"],
			["quoteBackSlash", 'quote"back\\slash'],
		]);
	});

	test("finds an element by the id the values passed make, on each call: tests/fixtures/components/Rows.astro", async () => {
		document.body.innerHTML = await commands.fixtureHtml("components/Rows", {
			items: [
				{ id: 1, label: "one" },
				{ id: "two words", label: "two" },
			],
			slug: "a.b",
		});
		const root = document.body.firstElementChild as HTMLDivElement;
		const refs = bindRows(root) as {
			row: (id: string | number) => Element | null;
			slug: (slug: string | number) => Element | null;
		};
		expect(refs.row(1)?.textContent).toBe("one");
		expect(refs.row("two words")?.textContent).toBe("two");
		expect(refs.slug("a.b")?.tagName).toBe("P");
		// No element has an empty id: "#" is no selector.
		expect(refs.slug("")).toBeNull();
		expect(refs.row(3)).toBeNull();
		root.insertAdjacentHTML("beforeend", `<li id="row-3">three</li>`);
		expect(refs.row(3)?.textContent).toBe("three");
	});

	test("throws at bind when a required element is missing", () => {
		document.body.innerHTML = `<form></form>`;
		expect(() => bind(form())).toThrow(
			'[starbind] Missing required bound element with id "plan-type" in component "components/OrderForm".',
		);
	});
});

/** A copy of tests/fixtures/components/Counter.astro, as bindAll gives it. */
interface Counter {
	title: HTMLHeadingElement | null;
	value: HTMLOutputElement;
	increment: HTMLButtonElement;
	row: (item: string) => HTMLLIElement | null;
}

describe("bindAll", () => {
	test("finds each copy by its first required element with values in its id, whose values make the ids of its other required elements: tests/fixtures/components/Counter.astro", async () => {
		const counter = (props: Record<string, unknown>) =>
			commands.fixtureHtml("components/Counter", props);
		document.body.innerHTML = [
			// Ids the first element's may be, without the other elements, or with one of another tag.
			`<output id="value-stray"></output><span id="value-span"></span><button id="increment-span"></button>`,
			`<output id="value-tag"></output><p id="increment-tag"></p>`,
			await counter({ id: "a" }),
			await counter({ id: "b-2", open: true, items: ["x", "y"] }),
		].join("");
		const copies = bindAllCounters(document) as unknown as Counter[];
		expect(copies.map((c) => [c.value.id, c.increment.id])).toEqual([
			["value-a", "increment-a"],
			["value-b-2", "increment-b-2"],
		]);
		const [a, b] = copies as [Counter, Counter];
		expect(a.title).toBeNull();
		expect(b.title?.id).toBe("title-b-2");
		// A function of the values that are not the copy's: each item's.
		expect(b.row("y")?.textContent).toBe("y");
		expect(a.row("x")).toBeNull();
		// Conditional elements are found on each access.
		a.value.insertAdjacentHTML("beforebegin", `<h2 id="title-a"></h2>`);
		expect(a.title?.id).toBe("title-a");
		// Only in the root.
		const second = document.querySelectorAll(".counter")[1] as HTMLElement;
		expect(
			(bindAllCounters(second) as unknown as Counter[]).map((c) => c.value),
		).toEqual([b.value]);
	});

	test("with an id all values, each element of its tag with an id is a copy, the root included: tests/fixtures/components/CopyBlock.astro", async () => {
		const copyBlock = (props: Record<string, unknown>) =>
			commands.fixtureHtml("components/CopyBlock", props);
		document.body.innerHTML = [
			await copyBlock({ id: "install", code: "pnpm add starbind" }),
			await copyBlock({ id: "config", code: "starbind()" }),
			`<p id="not-a-pre"></p>`,
		].join("");
		const texts = (root: ParentNode) =>
			bindAllCopyBlocks(root).map((c) => (c.id as HTMLPreElement).textContent);
		expect(texts(document)).toEqual(["pnpm add starbind", "starbind()"]);
		expect(texts(document.getElementById("config") as HTMLPreElement)).toEqual([
			"starbind()",
		]);
	});

	test("values next to each other in one id are split the first way, earlier values shortest, that the other required elements accept: tests/fixtures/components/Pair.astro", async () => {
		document.body.innerHTML = await commands.fixtureHtml("components/Pair", {
			a: "x-y",
			b: "z",
		});
		const copies = bindAllPairs(document);
		expect(
			copies.map((c) => [(c.aB as Element).id, (c.i as Element).id]),
		).toEqual([["x-y-z", "z-i"]]);
	});

	test("with no id made of values, the one copy is where the required elements are, each of its tag: tests/fixtures/components/OrderForm.astro", async () => {
		document.body.innerHTML = await orderForm(["a"], false);
		const copies = bindAll(document);
		expect(copies.map((c) => (c.planType as Element).tagName)).toEqual([
			"SELECT",
		]);
		expect(copies[0]?.promoBanner).toBeNull();
		document.body.innerHTML = `<input id="plan-type" /><output id="selected-count"></output><div id="photo-cards"></div>`;
		expect(bindAll(document)).toEqual([]);
		document.body.innerHTML = `<form></form>`;
		expect(bindAll(document)).toEqual([]);
	});

	test("with no required element, finds no copy: tests/fixtures/components/Rows.astro", async () => {
		document.body.innerHTML = await commands.fixtureHtml("components/Rows", {
			items: [{ id: 1, label: "one" }],
			slug: "a",
		});
		expect(bindAllRows(document)).toEqual([]);
	});
});
