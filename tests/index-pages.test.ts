// The integration's check of the pages, and of the components with those they render: what it reports in
// `astro build` and `astro dev`, and what it checks again as files change.

import fs, { symlink } from "node:fs/promises";
import path from "node:path";
import type { AstroInlineConfig, AstroIntegration } from "astro";
import type { DevEnvironment, ViteDevServer } from "vite";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { checksEnded, eventually, hold, settled } from "./app.ts";
import {
	astroBuild,
	astroDev,
	checksBegun,
	heldModule,
	remove,
	root,
	srcDir,
	types,
	write,
} from "./integration.ts";

describe("pages", () => {
	const INDEX = `src/pages/index.astro`;
	const SITE_TITLE = `${INDEX}:12: id "site-title" renders twice on this page: <h1> at src/layouts/Base.astro:1 through <Layout> on line 11, and <h1> on line 12.`;
	const TITLE = `${INDEX}:17: id "title" renders twice on this page: <h2> at src/components/Card.astro:1 through <UI.Card> on line 13, and <h2> at src/components/Card.astro:1 through <UI.nested.Card> on line 17.`;
	// Base renders its default slot before its footer slot: the page's <p> renders first.
	const SITE_FOOTER = `${INDEX}:11: id "site-footer" renders twice on this page: <p> on line 14, and <footer> at src/layouts/Layout.astro:4 through <Layout> on line 11.`;
	const BADGE = (by: string) =>
		`${INDEX}:15: id "badge" renders twice on this page: <span> at src/components/ui/Badge.astro:1 through <Badge> on line 15, and <span> at src/components/ui/Badge.astro:1 through <${by}> on line 15.`;
	const WIDGET = `${INDEX}:16: id "widget" renders twice on this page: <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 16, and <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 16.`;
	const INJECTED = `node_modules/pkg/Injected.astro:4: id "widget" renders twice on this page: <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 4, and <aside> on line 4.`;
	const TWICE = `node_modules/pkg/Injected.astro:4: id "twice" renders twice on this page: <i> on line 4, and <b> on line 4.`;

	/**
	 * Astro's config of the pages: the `@` alias of srcDir, a module a plugin gives, a redirect,
	 * and a page an integration injects, from a package.
	 */
	const PAGES: AstroInlineConfig = {
		redirects: { "/old": "/" },
		vite: {
			resolve: { alias: { "@": "/src" } },
			plugins: [
				{
					name: "virtual",
					resolveId: (id) =>
						id === "virtual:thing" ? "\0virtual:thing" : null,
					load: (id) =>
						id === "\0virtual:thing" ? `export default "virtual";` : null,
				},
			],
		},
	};
	const injected = (pattern: string, entrypoint: string): AstroIntegration => ({
		name: `inject ${pattern}`,
		hooks: {
			"astro:config:setup": ({ injectRoute }) => {
				injectRoute({ pattern, entrypoint });
			},
		},
	});
	const INJECT = [injected("/injected", "pkg/Injected.astro")];

	beforeEach(async () => {
		await write({
			"src/layouts/Base.astro": `<html><body><header><h1 id="site-title"></h1></header><slot /><slot name="footer" /></body></html>`,
			// A layout that wraps another passes its own slot on.
			"src/layouts/Layout.astro": `---\nimport Base from "./Base.astro";\n---\n<Base><main><slot /></main><footer slot="footer" id="site-footer"></footer></Base>`,
			"src/components/ui/Badge.astro": `<span id="badge"></span>`,
			// A module that re-exports components: by name, by default, through `export *` (here
			// in a cycle) and `export * as`; types and values are no components.
			"src/components/ui/index.ts": [
				`export { type Props, default as Card } from "../Card.astro";`,
				`export type { T } from "./t.ts";`,
				`export * from "./more.ts";`,
				`export * as nested from "./nested.ts";`,
				`import Shown from "./Badge.astro";`,
				`export default Shown;`,
				`export { Shown as Also };`,
				`export const value = 1;`,
			].join("\n"),
			"src/components/ui/more.ts": `export { default as Badge } from "./Badge.astro";\nexport * from "./index.ts";`,
			"src/components/ui/nested.ts": `export { default as Card } from "../Card.astro";\nexport default function () {}`,
			"node_modules/pkg/package.json": `{ "name": "pkg", "type": "module" }`,
			"node_modules/pkg/Widget.astro": `<aside id="widget"></aside>`,
			// A component that renders itself, and a slot it is passed nothing for.
			"src/components/Tree.astro": `---\nimport Tree from "./Tree.astro";\n---\n<ul id="tree"><Tree /><slot /></ul>`,
			// A page an integration injects, from a package: outside srcDir, no template check of
			// its own reports ids it renders twice, so the page check does.
			"node_modules/pkg/Injected.astro": `---\nimport Widget from "pkg/Widget.astro";\n---\n<Widget /><aside id="widget"></aside><i id="twice"></i><b id="twice"></b>`,
			"src/pages/api.ts": `export const GET = () => new Response("");`,
			"src/pages/index.astro": `---
import Layout from "@/layouts/Layout.astro";
import * as UI from "../components/ui/index.ts";
import { Badge } from "../components/ui/index.ts";
import Def from "../components/ui/index.ts";
import Widget from "pkg/Widget.astro";
import Virtual from "virtual:thing";
const Gone = Astro.props.gone;
import Missing from "../components/ui/nested.ts"; import Tree from "../components/Tree.astro"; import { Named } from "../components/Card.astro";
---
<Layout>
	<h1 id="site-title"></h1>
	<UI.Card />
	<p id="site-footer"></p>
	<Badge /><UI.Badge /><Def />
	<Widget /><Widget />
	<UI.nested.Card />
</Layout>
<Virtual /><Gone /><UI.value.X /><UI.Nope /><Missing /><Unimported /><Tree /><Named />`,
		});
	});

	/** In the order of Astro's routes, each page's in the order its elements render. */
	const ALL = [
		INJECTED,
		TWICE,
		SITE_TITLE,
		BADGE("UI.Badge"),
		BADGE("Def"),
		WIDGET,
		TITLE,
		SITE_FOOTER,
	];

	test("a build fails on the pages that render an id twice through their components, found as Vite finds them", async () => {
		await expect(astroBuild(PAGES, INJECT)).rejects.toThrow(
			ALL.map((message) => `[starbind] ${message}`).join("\n"),
		);
	});

	test("the dev server logs them, and checks again as files change", async () => {
		const { errors } = await astroDev(PAGES, INJECT);
		expect(errors).toEqual(ALL);

		// A module the components are found through changes: the page is reported again. Its
		// `<UI.nested.Card />` is no component, whose HTML is not known: its title is not counted.
		errors.length = 0;
		await write({ "src/components/ui/nested.ts": `export {};` });
		await eventually(() => {
			expect(errors).toEqual([
				SITE_TITLE,
				BADGE("UI.Badge"),
				BADGE("Def"),
				WIDGET,
				SITE_FOOTER,
			]);
		});

		// A failed check is logged.
		errors.length = 0;
		vi.spyOn(fs, "glob").mockImplementationOnce(() => {
			throw new Error("glob failed");
		});
		await write({ "src/New.astro": `<p></p>` });
		await eventually(() => {
			expect(errors).toEqual(["glob failed"]);
		});
	});

	test("in astro dev, the browser's request for a component's module waits until the templates are read, not until the pages are checked", async () => {
		await write({
			"outside/Page.astro": `---\nimport Card from "../src/components/Card.astro";\n---\n<Card />`,
		});
		const { request, server } = await astroDev(PAGES, [
			injected("/outside", "./outside/Page.astro"),
		]);
		// Outside srcDir, it is read only as a page.
		const { begun, release } = heldModule(server, "outside/Page.astro");
		await write({ "src/components/Card.astro": `<h2 id="heading"></h2>` });
		await begun();
		// Vite tells of the types, which starbind has written, as of any file.
		await settled();
		expect(await request("/@id/__x00__starbind:components/Card")).toContain(
			'"heading": _e0',
		);
		// So is one for a component that is not there.
		expect(
			await Promise.race([
				request("/@id/__x00__starbind:Nowhere"),
				settled().then(() => "waits"),
			]),
		).toContain("Cannot find Astro component");
		release();
	});

	test("in astro dev, what a component a link leads to repeats itself is reported of the page, once the link is removed", async () => {
		await write({
			"shared/Twice.astro": `<p id="twice"></p><b id="twice"></b>`,
			"src/pages/index.astro": `---\nimport Twice from "../../shared/Twice.astro";\n---\n<Twice />`,
		});
		await symlink(
			path.join(root, "shared/Twice.astro"),
			path.join(srcDir, "Twice.astro"),
			"file",
		);
		const { errors } = await astroDev();
		expect(errors).toEqual([
			'src/Twice.astro:1: `id="twice"` on <b> repeats the id of <p> on line 1: both always render, and an id must be unique.',
		]);
		errors.length = 0;
		await remove("src/Twice.astro");
		await eventually(() => {
			expect(errors).toEqual([
				`src/pages/index.astro:4: id "twice" renders twice on this page: <p> at shared/Twice.astro:1 through <Twice> on line 4, and <b> at shared/Twice.astro:1 through <Twice> on line 4.`,
			]);
		});
	});

	/** The templates the checks ask the server for from now on, by name, each time. */
	function asked(server: ViteDevServer) {
		const astro = server.environments.astro as DevEnvironment;
		const original = astro.fetchModule;
		const names: string[] = [];
		vi.spyOn(astro, "fetchModule").mockImplementation(function (
			this: DevEnvironment,
			...args
		) {
			if (args[0].endsWith(".astro")) names.push(path.basename(args[0]));
			return original.apply(this, args);
		});
		return names;
	}

	test("in astro dev, an edit has checked again what reads the file: the component, and what imports it", async () => {
		await write({
			// The one of these tests needs an alias: Astro cannot build it here.
			"src/pages/index.astro": "<p></p>",
			"src/components/Other.astro": `<p id="other"></p>`,
			"outside/Page.astro": `---\nimport Card from "../src/components/Card.astro";\n---\n<Card /><Card />`,
			"outside/Apart.astro": `---\nimport Other from "../src/components/Other.astro";\n---\n<Other />`,
		});
		const { errors, server } = await astroDev({}, [
			injected("/page", "./outside/Page.astro"),
			injected("/apart", "./outside/Apart.astro"),
		]);
		errors.length = 0;
		const names = asked(server);
		await write({ "src/components/Card.astro": `<h2 id="edited"></h2>` });
		await eventually(() => {
			expect(errors).toEqual([
				`outside/Page.astro:4: id "edited" renders twice on this page: <h2> at src/components/Card.astro:1 through <Card> on line 4, and <h2> at src/components/Card.astro:1 through <Card> on line 4.`,
			]);
		});
		await checksEnded(server);
		expect(new Set(names)).toEqual(new Set(["Card.astro", "Page.astro"]));
		expect(await types()).toContain('readonly "other"');
	});

	describe("in astro dev, what Astro cannot build, as something it imports through another is broken, is checked again once the one between them drops it", () => {
		const twice = (file: string) =>
			`${file}:4: id "mended" renders twice on this page: <p> on line 4, and <b> on line 4.`;

		test("a component, through a module", async () => {
			await write({
				"src/deep.ts": "export const ID = ;",
				"src/mid.ts": `export { ID } from "./deep";`,
				"src/Top.astro": `---\nimport { ID } from "./mid";\n---\n<p id={ID}></p>`,
			});
			await astroDev();
			expect(await types()).not.toContain('readonly "mended"');
			await write({ "src/mid.ts": `export const ID = "mended";` });
			await eventually(async () => {
				expect(await types()).toContain('readonly "mended"');
			});
		});

		test("a component, through another", async () => {
			const top = (id: string) =>
				`---\nimport Mid from "./Mid.astro";\n---\n<p id="${id}"></p><Mid />`;
			await write({
				"src/Deep.astro": "---\nconst = ;\n---\n<i></i>",
				"src/Mid.astro": `---\nimport Deep from "./Deep.astro";\n---\n<Deep />`,
				"src/Top.astro": top("mended"),
			});
			await astroDev();
			expect(await types()).not.toContain('readonly "mended"');
			await write({ "src/Mid.astro": "<i></i>" });
			await eventually(async () => {
				expect(await types()).toContain('readonly "mended"');
			});
		});

		test("a page", async () => {
			await write({
				"outside/deep.ts": "export const ID = ;",
				"outside/mid.ts": `export { ID } from "./deep";`,
				"outside/Page.astro": `---\nimport { ID } from "./mid";\n---\n<p id={ID}></p><b id="mended"></b>`,
			});
			const { errors } = await astroDev({}, [
				injected("/page", "./outside/Page.astro"),
			]);
			errors.length = 0;
			await write({ "outside/mid.ts": `export const ID = "mended";` });
			await eventually(() => {
				expect(errors).toEqual([twice("outside/Page.astro")]);
			});
		});
	});

	test("in astro dev, a component is checked again as a module changes that one it renders imports as it runs", async () => {
		await write({
			"src/ids.ts": `export const ID = "first";`,
			"src/Outer.astro": `---\nimport Inner from "./Inner.astro";\n---\n<Inner /><b id="second"></b>`,
			// The types do not run one that takes its slots.
			"src/Inner.astro": `---\nconst { slots } = Astro;\nconst { ID } = await import("./ids");\n---\n<p id={ID}></p>`,
		});
		const { errors, server } = await astroDev();
		// Checked alone: what it renders has not run before.
		await write({
			"src/Outer.astro": `---\nimport Inner from "./Inner.astro";\n---\n<Inner /><i id="second"></i>`,
		});
		await eventually(async () => {
			expect(await types()).toContain('"i": infer');
		});
		await checksEnded(server);
		errors.length = 0;
		await write({ "src/ids.ts": `export const ID = "second";` });
		await eventually(() => {
			expect(errors).toEqual([
				`src/Outer.astro:4: id "second" renders twice in this component: <p> at src/Inner.astro:5 through <Inner> on line 4, and <i> on line 4.`,
			]);
		});
	});

	test("in astro dev, an edit made as the pages are checked is checked before the pages left", async () => {
		const page = `---\nimport Card from "../src/components/Card.astro";\n---\n<Card />`;
		await write({
			"src/pages/index.astro": "<p></p>",
			"outside/A.astro": page,
			"outside/B.astro": page,
		});
		const { server } = await astroDev({}, [
			injected("/a", "./outside/A.astro"),
			injected("/b", "./outside/B.astro"),
		]);
		const { begun, release } = heldModule(server, "outside/A.astro");
		await write({ "src/components/Card.astro": `<h2 id="first"></h2>` });
		await begun();
		await write({ "src/components/Card.astro": `<h2 id="second"></h2>` });
		await settled();
		const names = asked(server);
		release();
		await eventually(() => {
			expect(names).toContain("B.astro");
		});
		await checksEnded(server);
		// The check of the first edit, which had come to A, has left B.
		expect(names.filter((name) => name !== "Card.astro")).toEqual([
			"A.astro",
			"B.astro",
		]);
		expect(await types()).toContain('readonly "second"');
	});

	describe("in astro dev, an edit made as the components are checked with those they render is checked before the components left", () => {
		const card = (id: string) => ({
			"src/components/Card.astro": `<h2 id="${id}"></h2>`,
		});
		/** The check of an edit to the card, held as it checks A with those it renders. */
		const heldAtA = async () => {
			await write({
				"outside/late.ts": "export {};",
				// The types do not run one that takes its slots.
				"outside/Inner.astro": `---\nconst { slots } = Astro;\nawait import("./late");\n---\n<i></i>`,
				"src/A.astro": `---\nimport Card from "./components/Card.astro";\nimport Inner from "../outside/Inner.astro";\n---\n<Card /><Inner />`,
				"src/B.astro": `---\nimport Card from "./components/Card.astro";\n---\n<Card /><p id="first"></p>`,
				"src/pages/index.astro": "<p></p>",
			});
			const { errors, server } = await astroDev();
			expect(errors).toEqual([]);
			// Only as it runs does the inner component import it.
			const { begun, release } = heldModule(server, "outside/late.ts");
			await write(card("first"));
			await begun();
			return { errors, server, release };
		};

		test("which the edit reaches: they are checked as it leaves them", async () => {
			const { errors, server, release } = await heldAtA();
			await write(card("second"));
			await settled();
			const names = asked(server);
			release();
			await checksEnded(server);
			expect(await types()).toContain('readonly "second"');
			expect(errors).toEqual([]);
			// The check of the first edit, which had come to A, has left B: the next begins with A.
			expect(names[0]).toBe("A.astro");
		});

		test("which the edit does not reach: they are checked after it", async () => {
			const { errors, server, release } = await heldAtA();
			await write({ "src/Other.astro": `<p id="other"></p>` });
			await write({ "src/Other.astro": `<p id="edited"></p>` });
			await settled();
			release();
			await checksEnded(server);
			expect(await types()).toContain('readonly "edited"');
			expect(errors).toEqual([
				`src/B.astro:4: id "first" renders twice in this component: <h2> at src/components/Card.astro:1 through <Card> on line 4, and <p> on line 4.`,
			]);
		});
	});

	test("a page Astro cannot build, as it imports a module not found, is Astro's to report", async () => {
		await write({
			"src/pages/gone.astro": `---\nimport Gone from "./Nowhere.astro";\n---\n<Gone /><p id="x"></p><p id="x"></p>`,
		});
		const { errors } = await astroDev(PAGES, INJECT);
		expect(errors.filter((e) => e.includes("gone.astro"))).toEqual([]);
	});

	test("what a page's route decides of `Astro` is a build-time constant in the page and the components it renders: its pattern, whether it is prerendered, and, with no parameter, its params; a template two routes render is rendered for either", async () => {
		// Astro reads `prerender` from a line of its own.
		// The page's ids before `<Route />`: with a parameter, what `Astro.params.slug ?? …`
		// renders is not known.
		const page = (more = "") =>
			`---\nimport Route from "../components/Route.astro";\n${more}\n---\n<p id="r/"></p><p id="r/[slug]"></p><p id="pre"></p><p id="no-slug"></p>\n<Route />`;
		await write({
			"src/components/Route.astro": `<p id={\`r\${Astro.routePattern}\`}></p>{Astro.isPrerendered && <i id="pre"></i>}{Astro.params.slug ?? <b id="no-slug"></b>}`,
			"src/pages/index.astro": page(),
			"src/pages/[slug].astro": page("export const prerender = false;"),
			"src/pages/shared.astro": page(),
		});
		const { errors } = await astroDev({}, [
			injected("/b", "./src/pages/shared.astro"),
		]);
		const twice = (file: string, id: string, tag: string) =>
			`src/pages/${file}.astro:6: id "${id}" renders twice on this page: <p> on line 5, and <${tag}> at src/components/Route.astro:1 through <Route> on line 6.`;
		// Astro's routes put `/[slug]` before `/`.
		expect(errors).toEqual([
			twice("[slug]", "r/[slug]", "p"),
			twice("index", "r/", "p"),
			twice("index", "pre", "i"),
			twice("index", "no-slug", "b"),
		]);
	});

	describe("in astro dev, a page is checked again as an edit changes what its route decides", () => {
		const page = (more = "") => ({
			"src/pages/index.astro": `---\nimport Mode from "../components/Mode.astro";\n${more}\n---\n<b id="live"></b><Mode />`,
		});
		const files = {
			"src/components/Mode.astro": `{Astro.isPrerendered ? null : <i id="live"></i>}`,
			...page(),
		};
		const TWICE = `src/pages/index.astro:5: id "live" renders twice on this page: <b> on line 5, and <i> at src/components/Mode.astro:1 through <Mode> on line 5.`;

		test("alone", async () => {
			await write(files);
			const { errors } = await astroDev();
			expect(errors).toEqual([]);
			await write(page("export const prerender = false;"));
			await eventually(() => {
				expect(errors).toEqual([TWICE]);
			});
		});

		test("which Astro tells of once the check of the edit has ended", async () => {
			await write(files);
			let isHeld = false;
			const { held, release } = hold();
			const slow: AstroIntegration = {
				name: "slow",
				hooks: {
					"astro:routes:resolved": async () => {
						if (isHeld) await held;
					},
				},
			};
			const { errors, server } = await astroDev({ integrations: [slow] });
			isHeld = true;
			await write(page("export const prerender = false;"));
			await settled();
			await checksEnded(server);
			expect(errors).toEqual([]);
			release();
			await eventually(() => {
				expect(errors).toEqual([TWICE]);
			});
		});
	});

	test("a page that is no template, as one of Markdown, is none that is checked", async () => {
		await write({
			"src/pages/index.astro": "<p></p>",
			"src/pages/about.md": `# About\n\n<p id="twice"></p><p id="twice"></p>\n`,
		});
		expect(await astroBuild()).toEqual([]);
	});

	test("an edited page outside srcDir is checked again: one Vite watches, not in node_modules", async () => {
		const OUTSIDE = `---\nimport Widget from "pkg/Widget.astro";\n---\n<Widget />`;
		await write({ "outside/Page.astro": OUTSIDE });
		const { errors } = await astroDev(PAGES, [
			injected("/outside", "./outside/Page.astro"),
		]);
		errors.length = 0;
		await write({ "outside/Page.astro": `${OUTSIDE}<Widget />` });
		await eventually(() => {
			expect(errors).toEqual([
				`outside/Page.astro:4: id "widget" renders twice on this page: <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 4, and <aside> at node_modules/pkg/Widget.astro:1 through <Widget> on line 4.`,
			]);
		});
	});

	test("a page outside srcDir is checked again as a module it imports, removed, is added again", async () => {
		const id = (id: string) => `export const ID = "${id}";`;
		await write({
			"outside/id.ts": id("first"),
			"outside/Page.astro": `---\nimport { ID } from "./id";\n---\n<p id={ID}></p><b id={ID}></b>`,
		});
		const { errors, server } = await astroDev(PAGES, [
			injected("/outside", "./outside/Page.astro"),
		]);
		errors.length = 0;
		const checks = checksBegun();
		await remove("outside/id.ts");
		await eventually(() => {
			expect(checks()).toBe(1);
		});
		await checksEnded(server);
		await write({ "outside/id.ts": id("second") });
		await eventually(() => {
			expect(errors).toEqual([
				`outside/Page.astro:4: id "second" renders twice on this page: <p> on line 4, and <b> on line 4.`,
			]);
		});
	});

	describe("a component that renders an id twice with the components it renders, which no page renders", () => {
		const FILES = {
			"src/components/Field.astro": `<input id="field" />`,
			"src/components/Form.astro": `---\nimport Field from "./Field.astro";\n---\n<form><Field /><Field /></form>`,
			"src/pages/index.astro": `<h1 id="title"></h1>`,
		};
		const twice = (id: string) => {
			const field =
				"<input> at src/components/Field.astro:1 through <Field> on line 4";
			return `src/components/Form.astro:4: id "${id}" renders twice in this component: ${field}, and ${field}.`;
		};

		test("fails a build", async () => {
			await write(FILES);
			await expect(astroBuild()).rejects.toThrow(
				`[starbind] ${twice("field")}`,
			);
		});

		test("is not reported again of a page that renders it", async () => {
			await write({
				...FILES,
				"src/pages/index.astro": `---\nimport Form from "../components/Form.astro";\n---\n<Form />`,
			});
			const { errors } = await astroDev();
			expect(errors).toEqual([twice("field")]);
		});

		test("is logged in astro dev, where its module loads, and checked again as one it renders changes", async () => {
			await write(FILES);
			const { errors, module } = await astroDev();
			expect(errors).toEqual([twice("field")]);
			expect(await module("starbind:components/Form")).toContain("bind");
			errors.length = 0;
			await write({ "src/components/Field.astro": `<input id="edited" />` });
			await eventually(() => {
				expect(errors).toEqual([twice("edited")]);
			});
		});

		test("is left to the next check where it is saved broken in astro dev, once it has rendered on its own", async () => {
			const form = FILES["src/components/Form.astro"];
			await write(FILES);
			const { errors, server } = await astroDev();
			errors.length = 0;
			const astro = server.environments.astro as DevEnvironment;
			const original = astro.fetchModule;
			const { held, release } = hold();
			let times = 0;
			vi.spyOn(astro, "fetchModule").mockImplementation(async function (
				this: DevEnvironment,
				...args
			) {
				// Asked for to render on its own, then with the field.
				if (args[0].endsWith("/Form.astro") && ++times === 2) await held;
				return original.apply(this, args);
			});
			await write({
				"src/components/Field.astro": `<input id="field" name="field" />`,
			});
			await eventually(() => {
				expect(times).toBe(2);
			});
			await write({
				"src/components/Form.astro": form.replace(
					"---\n<",
					"const = ;\n---\n<",
				),
			});
			await settled();
			release();
			await checksEnded(server);
			expect(errors).toEqual([]);
			await write({ "src/components/Form.astro": form });
			await eventually(() => {
				expect(errors).toEqual([twice("field")]);
			});
		});
	});

	test("a page added in astro dev is checked as a page", async () => {
		await write({ "src/components/Once.astro": `<b id="once"></b>` });
		const { errors } = await astroDev(PAGES, INJECT);
		errors.length = 0;
		await write({
			"src/pages/added.astro": `---\nimport Once from "../components/Once.astro";\n---\n<Once /><Once />`,
		});
		await eventually(() => {
			expect(errors).toEqual([
				`src/pages/added.astro:4: id "once" renders twice on this page: <b> at src/components/Once.astro:1 through <Once> on line 4, and <b> at src/components/Once.astro:1 through <Once> on line 4.`,
			]);
		});
	});

	test("ids in the markup passed to slots, a slot rendered twice, and a component's own repeated id each count; a slot named at run time, or one the component does not render, renders nowhere certain", async () => {
		await write({
			"src/components/Twice.astro": `<div class="a"><slot /></div><div class="b"><slot /></div>`,
			"src/components/Logo.astro": `<img id="logo" /><span id="logo"></span>`,
			"src/components/Pick.astro": `<main><slot /><aside id="panel"></aside></main>{side && <slot name="side" />}`,
			"src/components/Named.astro": `<slot name={which} />`,
			"src/components/Aside.astro": `<main><slot /></main><aside><slot name="aside" /></aside><slot name="aside" />`,
			"src/pages/index.astro": `---
import Layout from "@/layouts/Layout.astro";
import Twice from "../components/Twice.astro";
import Logo from "../components/Logo.astro";
import Pick from "../components/Pick.astro";
import Named from "../components/Named.astro"; import Repeat from "pkg/Repeat.astro"; import Aside from "../components/Aside.astro";
---
<header id="top"></header>
<Layout>
	<section id="top"></section>
	<h2 id="in"></h2>
	<h3 id="in"></h3>
</Layout>
<Twice><p id="hero"></p></Twice>
<div id="logo"></div>
<Logo />
<Repeat />
<Aside>{<p slot="aside" id="side"></p>}{(<p slot="none" id="nowhere"></p>)}</Aside><p id="nowhere"></p>
<Pick><div slot={where} id="panel"></div><b slot={null} id="panel"></b></Pick>
<Named><p id="only"></p></Named><p id="only"></p>`,
			"node_modules/pkg/Repeat.astro": `<i id="rep"></i><b id="rep"></b>`,
		});
		const { errors } = await astroDev(PAGES, INJECT);
		expect(errors).toEqual([
			// The component's own check.
			'src/components/Logo.astro:1: `id="logo"` on <span> repeats the id of <img> on line 1: both always render, and an id must be unique.',
			INJECTED,
			TWICE,
			`${INDEX}:10: id "top" renders twice on this page: <header> on line 8, and <section> on line 10.`,
			`${INDEX}:12: id "in" renders twice on this page: <h2> on line 11, and <h3> on line 12.`,
			`${INDEX}:14: id "hero" renders twice on this page: <p> on line 14, and <p> on line 14.`,
			// Once, as the component's own check reports its second element.
			`${INDEX}:16: id "logo" renders twice on this page: <div> on line 15, and <img> at src/components/Logo.astro:1 through <Logo> on line 16.`,
			// Outside srcDir, no check of its own: both count.
			`${INDEX}:17: id "rep" renders twice on this page: <i> at node_modules/pkg/Repeat.astro:1 through <Repeat> on line 17, and <b> at node_modules/pkg/Repeat.astro:1 through <Repeat> on line 17.`,
			// An element that is all of `{…}` goes to the slot it names, as one written bare does.
			`${INDEX}:18: id "side" renders twice on this page: <p> on line 18, and <p> on line 18.`,
			// What <Pick>, passed a slot named at run time, and <Named>, which renders one, render
			// is not known: what follows renders nothing certain.
		]);
	});

	test("an id a component renders from its props counts where the page passes a value known at build time, or passes none and the prop has a default, through each component that passes it on", async () => {
		await write({
			"src/components/ids.ts": `export class Ids { static readonly toast = "toast"; }`,
			"src/components/Toast.astro": `---\nconst { id } = Astro.props;\n---\n<div id={id} popover></div>`,
			"src/components/Wrap.astro": `---\nimport Toast from "./Toast.astro";\n---\n<Toast id={\`\${Astro.props.name}-toast\`} />`,
			"src/components/Notice.astro": `---\nconst { id = "notice" } = Astro.props;\n---\n<aside id={id}></aside>`,
			"src/components/Relay.astro": `---\nimport Notice from "./Notice.astro";\n---\n<Notice id={Astro.props.target} />`,
			"src/components/Pass.astro": `---\nimport Notice from "./Notice.astro";\nimport Toast from "./Toast.astro";\nconst { skip, ...rest } = Astro.props;\n---\n<Notice {...rest} /><Toast {...Astro.props} />`,
			"src/components/Cond.astro": `{Astro.props.open && <dialog id="dlg"></dialog>}{Astro.props.label ?? <span id="unlabeled"></span>}{Astro.props.open ? null : <i id="closed"></i>}`,
			"src/components/Fallback.astro": `<span id={Astro.props.id ?? "fb"}></span><b id={Astro.props.other || "or"}></b><i id={Astro.props.flag && "and"}></i>`,
			// The props a page is passed are not known: its defaults are not counted.
			"src/pages/index.astro": `---
import Toast from "../components/Toast.astro";
import Wrap from "../components/Wrap.astro";
import { Ids } from "../components/ids.ts";
import Notice from "../components/Notice.astro"; const { pageId = "notice" } = Astro.props;
import Relay from "../components/Relay.astro"; import Fallback from "../components/Fallback.astro"; import Pass from "../components/Pass.astro"; import Cond from "../components/Cond.astro";
---
<Toast id={Ids.toast} />
<p id={Ids.toast}></p>
<Wrap name="site" /><p id="site-toast"></p>
<Toast id={unknown} /><Toast /><Toast id={null} /><Wrap /><p id="undefined"></p><p id="null"></p><p id="undefined-toast"></p>
<Toast id="" /><Toast id="" />
<Toast id="x" {...rest} /><p id="x"></p>
<Notice /><p id="notice"></p><Notice {...rest} /><Notice id={unknown} /><p id={pageId}></p>
<Notice id={undefined} />
<Relay />
<Fallback id={null} other="" flag /><p id="fb"></p><p id="or"></p><p id="and"></p><Fallback {...rest} />
<Fallback id="kept" /><Wrap {...rest} />
<Pass id="passed" skip /><p id="passed"></p><Notice {...Astro.props} />
<Cond open /><Cond /><p id="dlg"></p><p id="unlabeled"></p><p id="closed"></p><Cond {...rest} />`,
		});
		const { errors } = await astroDev(PAGES, INJECT);
		// Each element with an id rendered before is paired with the first that rendered it.
		const NOTICE = `<aside> at src/components/Notice.astro:4 through <Notice> on line 14`;
		const fallback = (id: string, tag: string) =>
			`${INDEX}:17: id "${id}" renders twice on this page: <${tag}> at src/components/Fallback.astro:1 through <Fallback> on line 17, and <p> on line 17.`;
		const cond = (id: string, tag: string) =>
			`${INDEX}:20: id "${id}" renders twice on this page: <${tag}> at src/components/Cond.astro:1 through <Cond> on line 20, and <p> on line 20.`;
		expect(errors).toEqual([
			INJECTED,
			TWICE,
			`${INDEX}:9: id "toast" renders twice on this page: <div> at src/components/Toast.astro:4 through <Toast> on line 8, and <p> on line 9.`,
			`${INDEX}:10: id "site-toast" renders twice on this page: <div> at src/components/Toast.astro:4 through <Wrap> on line 10, and <p> on line 10.`,
			// A prop not passed is `undefined`, which a text joins as its word.
			`${INDEX}:11: id "undefined-toast" renders twice on this page: <div> at src/components/Toast.astro:4 through <Wrap> on line 11, and <p> on line 11.`,
			`${INDEX}:14: id "notice" renders twice on this page: ${NOTICE}, and <p> on line 14.`,
			`${INDEX}:15: id "notice" renders twice on this page: ${NOTICE}, and <aside> at src/components/Notice.astro:4 through <Notice> on line 15.`,
			`${INDEX}:16: id "notice" renders twice on this page: ${NOTICE}, and <aside> at src/components/Notice.astro:4 through <Relay> on line 16.`,
			fallback("fb", "span"),
			fallback("or", "b"),
			fallback("and", "i"),
			`${INDEX}:18: id "or" renders twice on this page: <b> at src/components/Fallback.astro:1 through <Fallback> on line 17, and <b> at src/components/Fallback.astro:1 through <Fallback> on line 18.`,
			// A spread of the props passes them on, but those a rest leaves out; a page's may be any.
			`${INDEX}:19: id "passed" renders twice on this page: <aside> at src/components/Notice.astro:4 through <Pass> on line 19, and <div> at src/components/Toast.astro:4 through <Pass> on line 19.`,
			`${INDEX}:19: id "passed" renders twice on this page: <aside> at src/components/Notice.astro:4 through <Pass> on line 19, and <p> on line 19.`,
			// What renders when the props passed meet a condition counts: `<Cond open />` renders
			// <dialog> and <span>, then `<Cond />` <span> and <i>.
			`${INDEX}:20: id "unlabeled" renders twice on this page: <span> at src/components/Cond.astro:1 through <Cond> on line 20, and <span> at src/components/Cond.astro:1 through <Cond> on line 20.`,
			cond("dlg", "dialog"),
			cond("unlabeled", "span"),
			cond("closed", "i"),
		]);
	});
});
