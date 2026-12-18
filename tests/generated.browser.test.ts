// A generated module run in a browser against the markup its template renders:
// tests/fixtures/components/OrderForm.astro, served by vitest.config.ts as Vite serves it.

import { bind as bindCard } from "starbind:components/Card";
import { bind as bindEscapes } from "starbind:components/Escapes";
import { bind } from "starbind:components/OrderForm";
import { bind as bindRows } from "starbind:components/Rows";
import { describe, expect, test } from "vitest";

const MARKUP = (photos: string[], promo: boolean) => `
<form>
	${promo ? `<div id="promo-banner">promo</div>` : ""}
	<select id="plan-type"><option value="a">a</option></select>
	<div id="photo-cards">${photos.map((p) => `<button type="button">${p}</button>`).join("")}</div>
	<output id="selected-count">0</output>
</form>`;

const form = () => document.body.firstElementChild as HTMLFormElement;

describe("the generated module", () => {
	test("binds required elements now, conditional ones live", () => {
		document.body.innerHTML = MARKUP(["a", "b"], false);
		const refs = bind(form());
		expect((refs.planType as HTMLSelectElement).value).toBe("a");
		expect((refs.photoCards as HTMLDivElement).children).toHaveLength(2);
		expect(refs.promoBanner).toBeNull();

		form().insertAdjacentHTML("afterbegin", `<div id="promo-banner"></div>`);
		expect(refs.promoBanner).not.toBeNull();
		expect(Object.keys(refs)).toEqual([
			"promoBanner",
			"planType",
			"photoCards",
			"selectedCount",
		]);
	});

	test("finds only the elements inside the root, not another component's with the same id", () => {
		document.body.innerHTML = `<input id="plan-type" />${MARKUP([], false)}`;
		const refs = bind(document.querySelector("form") as HTMLFormElement);
		expect((refs.planType as Element).tagName).toBe("SELECT");
	});

	test("finds the root itself when it is one of the elements: tests/fixtures/components/Card.astro, bound to each card", () => {
		document.body.innerHTML = `<article id="card"><h2 id="card-title">a</h2></article><article id="card"><h2 id="card-title">b</h2></article>`;
		const [first, second] = document.querySelectorAll("article");
		const refs = bindCard(second as HTMLElement);
		expect(refs.card).toBe(second);
		expect((refs.cardTitle as Element).textContent).toBe("b");
		expect(bindCard(document).card).toBe(first);
	});

	test("finds elements by the id the browser reads: tests/fixtures/components/Escapes.astro as Astro renders it", () => {
		document.body.innerHTML = `<div>
	<i id="a&amp;b"></i>
	<i id="line
feed"></i>
	<i id="quote&quot;back\\slash"></i>
</div>`;
		const refs = bindEscapes(document.body.firstElementChild as HTMLDivElement);
		expect(
			Object.entries(refs).map(([name, e]) => [name, (e as Element).id]),
		).toEqual([
			["aB", "a&b"],
			["lineFeed", "line\nfeed"],
			["quoteBackSlash", 'quote"back\\slash'],
		]);
	});

	test("finds an element by the id the values passed make, on each call: tests/fixtures/components/Rows.astro", () => {
		document.body.innerHTML = `<div>
	<ul><li id="row-1">one</li><li id="row-two words">two</li></ul>
	<p id="a.b"></p>
</div>`;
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
