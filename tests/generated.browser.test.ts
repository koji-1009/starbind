// Generated modules run in a browser against the HTML Astro renders for their templates,
// tests/fixtures/components/*.astro: vitest.config.ts serves both, as Vite and Astro serve them.

import { bind as bindCard } from "starbind:components/Card";
import { bind as bindEscapes } from "starbind:components/Escapes";
import { bind } from "starbind:components/OrderForm";
import { bind as bindRows } from "starbind:components/Rows";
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
