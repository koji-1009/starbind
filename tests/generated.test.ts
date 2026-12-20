// A generated declaration checked by tsc against code that uses it as the README shows.
// tests/generated.browser.test.ts runs the module of the same template.

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { generateTypeDeclarationBlock } from "../src/codegen.ts";
import { project } from "./project.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

const astro = await project();
afterAll(() => astro.close());
/** The declaration of `starbind:<moduleKey>` for a template at `src/<moduleKey>.astro`. */
const declarationOf = async (moduleKey: string, source: string) => {
	const { bindings, copies } = await astro.parse(source);
	return generateTypeDeclarationBlock(
		moduleKey,
		`src/${moduleKey}.astro`,
		bindings,
		copies,
	);
};
const fixture = (name: string) =>
	readFile(path.join(here, `fixtures/components/${name}.astro`), "utf8");

/** Tags lib.dom maps in each of its tag name maps, and tags it does not. */
const TAGS = `<div>
	<a id="link"></a>
	<article id="article"></article>
	<marquee id="ticker"></marquee>
	<svg id="icon"><linearGradient id="gradient" /><a id="svg-link" /></svg>
	<math id="formula"><mi id="symbol">x</mi></math>
	<my-el id="custom"></my-el>
	<other-el id="undeclared"></other-el>
</div>`;
describe("the generated declaration", () => {
	let dir: string;

	beforeAll(async () => {
		dir = await mkdtemp(path.join(tmpdir(), "starbind-types-"));
	});

	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	test("types a controller and rejects what the template does not say", async () => {
		await writeFile(
			path.join(dir, "types.d.ts"),
			[
				await declarationOf("components/OrderForm", await fixture("OrderForm")),
				await declarationOf("components/Tags", TAGS),
				await declarationOf(
					"pages/[slug]",
					`<article><h1 id="title"></h1></article>`,
				),
				await declarationOf("components/Rows", await fixture("Rows")),
				await declarationOf("components/Counter", await fixture("Counter")),
			].join("\n"),
		);
		await writeFile(
			path.join(dir, "tags.ts"),
			`import type { Refs } from "starbind:components/Tags";
import type { Refs as SlugRefs } from "starbind:pages/[slug]";
import type { Refs as RowRefs, bindAll as bindAllRows } from "starbind:components/Rows";
import type { CopyRefs as CounterCopy } from "starbind:components/Counter";

declare global {
	interface MyEl extends HTMLElement {
		greet(): void;
	}
	interface HTMLElementTagNameMap {
		"my-el": MyEl;
	}
}

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Is<A, B> = Equal<A, B> extends true ? true : never;

export const checks: true[] = [
	true satisfies Is<Refs["link"], HTMLAnchorElement>,
	true satisfies Is<Refs["article"], HTMLElement>,
	true satisfies Is<Refs["ticker"], HTMLMarqueeElement>,
	true satisfies Is<Refs["icon"], SVGSVGElement>,
	true satisfies Is<Refs["gradient"], SVGLinearGradientElement>,
	true satisfies Is<Refs["svgLink"], SVGAElement>,
	true satisfies Is<SlugRefs["title"], HTMLHeadingElement>,
	true satisfies Is<Refs["formula"], MathMLElement>,
	true satisfies Is<Refs["symbol"], MathMLElement>,
	true satisfies Is<Refs["custom"], MyEl>,
	true satisfies Is<Refs["undeclared"], HTMLElement>,
	// An id set at run time: a function of its values, typed by every element whose id they may make.
	true satisfies Is<Parameters<RowRefs["row"]>, [itemId: string | number]>,
	true satisfies Is<ReturnType<RowRefs["row"]>, HTMLLIElement | HTMLParagraphElement | null>,
	true satisfies Is<ReturnType<RowRefs["slug"]>, HTMLParagraphElement | HTMLLIElement | null>,
	// In a copy, an id made of its values is an element; one with other values a function of those.
	true satisfies Is<CounterCopy["value"], HTMLOutputElement>,
	true satisfies Is<CounterCopy["title"], HTMLHeadingElement | null>,
	true satisfies Is<Parameters<CounterCopy["row"]>, [item: string | number]>,
	true satisfies Is<ReturnType<CounterCopy["row"]>, HTMLLIElement | null>,
	// With no required element, no copy is found.
	true satisfies Is<ReturnType<typeof bindAllRows>, []>,
];
`,
		);
		await writeFile(
			path.join(dir, "use.ts"),
			`import { bind, type Refs } from "starbind:components/OrderForm";
import { bindAll } from "starbind:components/Counter";
import { bindAll as bindAllRows } from "starbind:components/Rows";

export class Controller {
	constructor(readonly ui: Refs) {
		const plan: string = ui.planType.value;
		ui.selectedCount.value = plan;
		for (const card of ui.photoCards.children) card.remove(); // HTMLDivElement
		if (ui.promoBanner) ui.promoBanner.hidden = true;
		// @ts-expect-error A conditional element may be absent.
		ui.promoBanner.hidden = true;
		// @ts-expect-error The template binds no such element.
		ui.missing;
		// @ts-expect-error A required element is readonly.
		ui.planType = ui.planType;
		// @ts-expect-error A <select> has no "checked".
		ui.planType.checked;
	}

	rows(ui: import("starbind:components/Rows").Refs) {
		ui.row(1)?.remove();
		// @ts-expect-error The element may be absent.
		ui.row("a").remove();
		// @ts-expect-error The function is passed the value its id is made with.
		ui.row();
	}
}

new Controller(bind(document));

for (const ui of bindAll(document)) {
	ui.increment.addEventListener("click", () => {
		ui.value.value = String(Number(ui.value.value) + 1);
	});
	ui.row("x")?.remove();
	// @ts-expect-error A conditional element may be absent.
	ui.title.hidden = true;
	// @ts-expect-error The copy gives its own values: the function is passed the item's only.
	ui.row("a", "x");
}

for (const ui of bindAllRows(document))
	// @ts-expect-error With no required element, no copy is found.
	ui.row(1);
`,
		);
		await writeFile(
			path.join(dir, "tsconfig.json"),
			JSON.stringify({
				compilerOptions: {
					module: "preserve",
					target: "es2022",
					lib: ["es2022", "dom", "dom.iterable"],
					types: [],
					noEmit: true,
					strict: true,
					noUncheckedIndexedAccess: true,
					exactOptionalPropertyTypes: true,
					verbatimModuleSyntax: true,
				},
				include: ["types.d.ts", "use.ts", "tags.ts"],
			}),
		);
		const tsc = path.join(here, "../node_modules/.bin/tsc");
		const result = await promisify(execFile)(tsc, ["-p", dir]).then(
			() => "",
			(err: { stdout: string }) => err.stdout,
		);
		expect(result).toBe("");
	});
});
