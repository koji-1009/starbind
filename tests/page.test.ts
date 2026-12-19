import { describe, expect, test } from "vitest";
import type { BuildConstants, ModuleSource } from "../src/evaluate.ts";
import { pageDiagnostics, type Template } from "../src/page.ts";
import { parseAstroBindings } from "../src/parser.ts";

/**
 * The diagnostics of the page `/page.astro` among `files`, which import one another by their
 * names, each `line: message`.
 */
function check(
	files: Record<string, string>,
	constants: BuildConstants | null = null,
): string[] {
	const read = (specifier: string): ModuleSource | null => {
		const source = files[specifier];
		return source === undefined ? null : { id: specifier, source };
	};
	const templates = new Map<string, Template>();
	const templateOf = ({ id, source }: ModuleSource): Template => {
		let template = templates.get(id);
		if (template === undefined) {
			template = {
				id,
				name: id.slice(1),
				rendered: parseAstroBindings(source, read, constants).rendered,
			};
			templates.set(id, template);
		}
		return template;
	};
	const page = read("/page.astro") as ModuleSource;
	return pageDiagnostics(templateOf(page), templateOf, () => true).map(
		(d) => `${d.line}: ${d.message}`,
	);
}

/** The diagnostic of an id rendered by a component on `line`, and by `<b>` on the next line. */
const twice = (
	id: string,
	tag: string,
	at: string,
	through: string,
	line: number,
) =>
	`${line + 1}: id "${id}" renders twice on this page: <${tag}> at ${at} through <${through}> on line ${line}, and <b> on line ${line + 1}.`;

describe("the props a page passes are build-time constants where the component renders", () => {
	test("a spread of a readonly object passes its properties; a mutable one, any", () => {
		const C = `---
const { id = "d" } = Astro.props;
---
<p id={id}></p>`;
		expect(
			check({
				"/C.astro": C,
				"/page.astro": `---
import C from "/C.astro";
const DEFAULTS = { id: "x" } as const;
---
<C {...DEFAULTS} />
<b id="x"></b>`,
			}),
		).toEqual([twice("x", "p", "C.astro:4", "C", 5)]);
		expect(
			check({
				"/C.astro": C,
				"/page.astro": `---
import C from "/C.astro";
const DEFAULTS = { id: "x" };
---
<C {...DEFAULTS} />
<b id="x"></b>
<b id="d"></b>`,
			}),
		).toEqual([]);
	});

	test("an object, an array and a number pass as they are, and an id is made of them as JavaScript makes it", () => {
		expect(
			check({
				"/C.astro": `<p id={Astro.props.opts.id}></p><p id={Astro.props.list[1]}></p><p id={\`n-\${Astro.props.n * 2}\`}></p>`,
				"/page.astro": `---
import C from "/C.astro";
---
<C opts={{ id: "o" }} list={["a", "l"]} n={-1.5} />
<b id="o"></b><b id="l"></b><b id="n--3"></b>`,
			}),
		).toEqual([
			twice("o", "p", "C.astro:1", "C", 4),
			twice("l", "p", "C.astro:1", "C", 4),
			twice("n--3", "p", "C.astro:1", "C", 4),
		]);
	});

	test("markup passed as a prop renders where the component renders the prop, in the frame it is written in; markup not in `{…}` passes the string `[JSX]`", () => {
		expect(
			check({
				"/J.astro": `<p id={Astro.props.raw}></p>`,
				"/page.astro": `---
import J from "/J.astro";
---
<J raw=<i /> />
<b id="[JSX]"></b>`,
			}),
		).toEqual([twice("[JSX]", "p", "J.astro:1", "J", 4)]);
		expect(
			check({
				"/C.astro": `<div>{Astro.props.side}</div>`,
				"/Unused.astro": `<div></div>`,
				"/page.astro": `---
import C from "/C.astro";
import Unused from "/Unused.astro";
const ON = true;
---
<C side={<i id="z"></i>} />
<b id="z"></b>
<C side={ON ? <i id="m"></i> : null} />
<b id="m"></b>
<Unused side={<i id="u"></i>} />
<b id="u"></b>`,
			}),
		).toEqual([
			`7: id "z" renders twice on this page: <i> on line 6, and <b> on line 7.`,
			`9: id "m" renders twice on this page: <i> on line 8, and <b> on line 9.`,
		]);
	});

	test("a spread of a string passes its characters, of an array its items, of `null` nothing; the rest of props that may be any leaves out those read before it", () => {
		expect(
			check({
				"/C.astro": `---
const { id = "d" } = Astro.props;
---
<p id={id}></p><p id={\`c-\${Astro.props[0]}\${Astro.props[1]}\`}></p>`,
				"/D.astro": `---
import C from "/C.astro";
const { id, ...rest } = Astro.props;
---
<C {...rest} /><i id={rest.id ?? "omitted"}></i>`,
				"/page.astro": `---
import C from "/C.astro";
import D from "/D.astro";
---
<C {..."ab"} id="s" {...null} />
<C {...["x", "y"]} id="a" />
<D {...Astro.props} />
<b id="c-ab"></b><b id="c-xy"></b><b id="d"></b><b id="omitted"></b>`,
			}),
		).toEqual([
			`8: id "c-ab" renders twice on this page: <p> at C.astro:4 through <C> on line 5, and <b> on line 8.`,
			`8: id "c-xy" renders twice on this page: <p> at C.astro:4 through <C> on line 6, and <b> on line 8.`,
			`8: id "d" renders twice on this page: <p> at C.astro:4 through <D> on line 7, and <b> on line 8.`,
			`8: id "omitted" renders twice on this page: <i> at D.astro:5 through <D> on line 7, and <b> on line 8.`,
		]);
	});

	test("a ternary renders one branch: an id both branches render always renders, once", () => {
		expect(
			check({
				"/C.astro": `{Astro.props.a ? <p id="t"></p> : <i id="t"></i>}
{Astro.props.a ? <p id="half"></p> : null}`,
				"/page.astro": `---
import C from "/C.astro";
---
<C a={Astro.props.anything} />
<b id="t"></b>
<b id="half"></b>
<C a={1} />`,
			}),
		).toEqual([
			twice("t", "p", "C.astro:1", "C", 4),
			`7: id "t" renders twice on this page: <p> at C.astro:1 through <C> on line 4, and <p> at C.astro:1 through <C> on line 7.`,
			`7: id "half" renders twice on this page: <b> on line 6, and <p> at C.astro:2 through <C> on line 7.`,
		]);
	});

	test("a test of the props passed picks its branch, in attribute values and prop defaults as well", () => {
		expect(
			check({
				"/C.astro": `---
const ON = true;
const { show = ON, label } = Astro.props;
---
{show && <p id="d"></p>}
{label || <span id="no-label"></span>}
{label ?? <span id="nullish"></span>}
{Astro.props.kind === "big" ? <h1 id="big"></h1> : <h2 id="small"></h2>}
{!Astro.props.hide && <em id="shown"></em>}`,
				"/page.astro": `---
import C from "/C.astro";
---
<C label="" kind="big" hide={0} />
<b id="d"></b><b id="no-label"></b><b id="nullish"></b><b id="big"></b><b id="small"></b><b id="shown"></b>`,
			}),
		).toEqual([
			twice("d", "p", "C.astro:5", "C", 4),
			twice("no-label", "span", "C.astro:6", "C", 4),
			twice("big", "h1", "C.astro:8", "C", 4),
			twice("shown", "em", "C.astro:9", "C", 4),
		]);
	});
});

describe("slots", () => {
	const C = `<slot><p id="f"></p></slot><slot name="x" />`;

	test("a slot's fallback renders when nothing fills it: white space, a comment and `{}` fill none", () => {
		expect(
			check({
				"/C.astro": C,
				"/page.astro": `---
import C from "/C.astro";
---
<C>
	<!-- nothing -->
	{}
</C>
<b id="f"></b>
<C><i slot="x"></i></C>
<b id="f"></b>`,
			}),
		).toEqual([
			`8: id "f" renders twice on this page: <p> at C.astro:1 through <C> on line 4, and <b> on line 8.`,
			// The page's own second <b>, the page's own check reports.
			`9: id "f" renders twice on this page: <p> at C.astro:1 through <C> on line 4, and <p> at C.astro:1 through <C> on line 9.`,
		]);
	});

	test("what fills it replaces the fallback; a slot named by a constant expression is that slot", () => {
		expect(
			check({
				"/C.astro": C,
				"/page.astro": `---
import C from "/C.astro";
const ON = true;
---
<C><i id="n" slot={ON ? "x" : "y"}></i><i></i></C>
<b id="n"></b>
<b id="f"></b>`,
			}),
		).toEqual([
			`6: id "n" renders twice on this page: <i> on line 5, and <b> on line 6.`,
		]);
	});

	test("a slot named at run time, or by a value whose text is not known, may fill any slot, and leaves every fallback, and whether a slot is passed, not certain", () => {
		expect(
			check({
				"/C.astro": `${C}{Astro.slots.has("x") && <p id="h"></p>}`,
				"/page.astro": `---
import C from "/C.astro";
---
<C><i id="n" slot={Astro.props.where}></i></C>
<C><i id="n" slot={C}></i></C>
<b id="n"></b>
<b id="f"></b>
<b id="h"></b>`,
			}),
		).toEqual([]);
	});

	test("what renders any number of times, `.map` included, renders nothing certain; what a component's children render, visited for each way the browser may parse them, counts once", () => {
		expect(
			check({
				"/Box.astro": `<slot />`,
				"/C.astro": `---
import Box from "/Box.astro";
---
{Astro.props.items.map(() => <slot><p id="m"></p></slot>)}
<svg><Box>{Astro.props.c && <p></p>}<slot><i id="fb"></i></slot></Box></svg>`,
				"/page.astro": `---
import C from "/C.astro";
import Box from "/Box.astro";
---
<C />
{Astro.props.xs.map(() => <Box><i id="k"></i></Box>)}
<Box is:raw />
<b id="m"></b><b id="fb"></b><b id="k"></b>`,
			}),
		).toEqual([
			`8: id "fb" renders twice on this page: <i> at C.astro:5 through <C> on line 5, and <b> on line 8.`,
		]);
	});

	test("an element in `{…}` passes the slot its `slot` names, as the compiler passes it: one element passes its slot, a ternary or `&&` the slots of the side its test takes, several are merged, an array's are collected", () => {
		const L = `<slot name="a" /><slot name="b" /><slot><i id="fallback"></i></slot>`;
		expect(
			check({
				"/L.astro": L,
				"/page.astro": `---
import L from "/L.astro";
const SHOW = true;
const OFF = false;
---
<L>{SHOW && <p slot="a" id="x"></p>}</L>
<b id="x"></b><b id="fallback"></b>
<L>{OFF ? <p slot="a" id="y"></p> : <p slot="b" id="z"></p>}</L>
<b id="y"></b><b id="z"></b>
<L>{[<p slot="a" id="ca"></p>, <p slot="b" id="cb"></p>]}</L>
<b id="ca"></b><b id="cb"></b>`,
			}),
		).toEqual([
			`7: id "x" renders twice on this page: <p> on line 6, and <b> on line 7.`,
			// Nothing passes the default slot: its fallback renders, each time.
			`7: id "fallback" renders twice on this page: <i> at L.astro:1 through <L> on line 6, and <b> on line 7.`,
			`8: id "fallback" renders twice on this page: <i> at L.astro:1 through <L> on line 6, and <i> at L.astro:1 through <L> on line 8.`,
			`9: id "z" renders twice on this page: <p> on line 8, and <b> on line 9.`,
			`10: id "fallback" renders twice on this page: <i> at L.astro:1 through <L> on line 6, and <i> at L.astro:1 through <L> on line 10.`,
			`11: id "ca" renders twice on this page: <p> on line 10, and <b> on line 11.`,
			`11: id "cb" renders twice on this page: <p> on line 10, and <b> on line 11.`,
		]);
		// A component with no slot of that name renders none of it.
		expect(
			check({
				"/L.astro": `<slot />`,
				"/page.astro": `---
import L from "/L.astro";
const SHOW = true;
---
<L>{SHOW && <p slot="a" id="x"></p>}</L>
<b id="x"></b>
<L>{Astro.props.on && <p id="maybe"></p>}<i id="default"></i></L>
<b id="maybe"></b><b id="default"></b>`,
			}),
		).toEqual([
			`8: id "default" renders twice on this page: <i> on line 7, and <b> on line 8.`,
		]);
	});

	describe("the slots a `{…}` passes, as the compiler finds them", () => {
		/**
		 * The ids rendered twice when the page passes `children` to a component with slots `a`, `b`
		 * and the default one, each with a fallback (`fa`, `fb`, `fd`), and renders each id after
		 * it: those its fallbacks and the children render for certain.
		 */
		const twiceWith = (children: string) =>
			check({
				"/Lay.astro": `<slot name="a"><i id="fa"></i></slot><slot name="b"><i id="fb"></i></slot><slot><i id="fd"></i></slot>`,
				"/page.astro": `---
import Lay from "/Lay.astro";
const ON = true;
const OFF = false;
const K = { i: "a" } as const;
const N = "a";
const OBJ = { a: () => "" } as const;
const ITEMS = ["a"] as const;
---
<Lay>${children}</Lay>
<b id="fa"></b><b id="fb"></b><b id="fd"></b><b id="pa"></b><b id="pb"></b><b id="pd"></b>`,
			}).map((m) => (/id "([^"]+)"/.exec(m) as RegExpExecArray)[1]);

		test("several elements are merged: each side its test takes passes the slots its elements name, `default` without one", () => {
			expect(
				twiceWith(
					`{OFF ? <p slot="a" id="pa"></p> : <p slot="b" id="pb"></p>}`,
				),
			).toEqual(["fa", "fd", "pb"]);
			expect(
				twiceWith(
					`{(OFF ? <p slot="a" id="pa"></p> : OFF ? <p slot="b" id="pb"></p> : <p id="pd"></p>)}`,
				),
			).toEqual(["fa", "fb", "pd"]);
			// A test not known may take either side: a slot either passes may be passed.
			expect(
				twiceWith(
					`{Astro.props.x ? <p slot="a" id="pa"></p> : <p slot="b" id="pb"></p>}`,
				),
			).toEqual(["fd"]);
			// What else it renders passes no slot, if a primitive, or any, if an object, an array
			// or a value not known.
			expect(
				twiceWith(`{ON ? "text" : OFF ? <p slot="a"></p> : <p slot="b"></p>}`),
			).toEqual(["fa", "fb", "fd"]);
			expect(
				twiceWith(
					`{ON ? [<p slot="a"></p>] : <p slot="b"></p>}{ON ? f(<p slot="a"></p>) : <p slot="b"></p>}`,
				),
			).toEqual([]);
		});

		test("`&&`, `||` and `??` pass their right side's slots where it renders, else what their left side is", () => {
			expect(
				twiceWith(
					`{OFF || (OFF ? <p slot="a"></p> : <p slot="b" id="pb"></p>)}`,
				),
			).toEqual(["fa", "fd", "pb"]);
			expect(
				twiceWith(`{OFF && (OFF ? <p slot="a"></p> : <p slot="b"></p>)}`),
			).toEqual(["fa", "fb", "fd"]);
			expect(
				twiceWith(`{OBJ || (OFF ? <p slot="a"></p> : <p slot="b"></p>)}`),
			).toEqual([]);
			expect(
				twiceWith(
					`{Astro.props.x ?? (OFF ? <p slot="a"></p> : <p slot="b"></p>)}`,
				),
			).toEqual([]);
		});

		test("an array's elements are collected, by their names, known or not; a spread may pass any", () => {
			expect(
				twiceWith(`{[, <p slot={N} id="pa"></p>, <p slot="b" id="pb"></p>]}`),
			).toEqual(["fd", "pa", "pb"]);
			expect(twiceWith(`{[<p slot="a" id="pa"></p>, ...rest]}`)).toEqual([]);
			// One named by a value not known may replace any before it.
			expect(
				twiceWith(`{[<p slot="a" id="pa"></p>, <p slot={Astro.props.x}></p>]}`),
			).toEqual([]);
		});

		test("a slot a pass may make, by a test not known, may replace the one passed before it", () => {
			expect(
				twiceWith(
					`<i slot="a" id="pa"></i>{Astro.props.x ? <p slot="a"></p> : <p slot="b"></p>}`,
				),
			).toEqual(["fd"]);
			expect(
				twiceWith(
					`{Astro.props.y ? <p slot={Astro.props.x}></p> : <p slot="b"></p>}`,
				),
			).toEqual([]);
			// Two children with one slot fill it together.
			expect(
				twiceWith(`<i slot="a" id="pa"></i><i slot="a" id="pb"></i>text`),
			).toEqual(["fb", "pa", "pb"]);
		});

		test("a test of the component's props decides, where it renders, the slots it passes", () => {
			expect(
				check({
					"/Lay.astro": `<slot name="a"><i id="fa"></i></slot><slot name="b"><i id="fb"></i></slot>`,
					"/C.astro": `---
import Lay from "/Lay.astro";
---
<Lay>{Astro.props.x ? <p slot="a" id="pa"></p> : <p slot="b" id="pb"></p>}</Lay>`,
					"/page.astro": `---
import C from "/C.astro";
---
<C x />
<b id="fa"></b><b id="fb"></b><b id="pa"></b><b id="pb"></b>
<C />`,
				}),
			).toEqual([
				`5: id "fb" renders twice on this page: <i> at Lay.astro:1 through <C> on line 4, and <b> on line 5.`,
				`5: id "pa" renders twice on this page: <p> at C.astro:4 through <C> on line 4, and <b> on line 5.`,
				`6: id "fa" renders twice on this page: <b> on line 5, and <i> at Lay.astro:1 through <C> on line 6.`,
				`6: id "pb" renders twice on this page: <b> on line 5, and <p> at C.astro:4 through <C> on line 6.`,
			]);
		});

		test("a slot named by what a function in it declares is collected from the value; a name it does not declare, or a property's name, is the slot of the whole", () => {
			const collected = [
				`{ITEMS.map((i) => <p slot={i}></p>)}`,
				`{ITEMS.map((i) => <p slot={K[i]}></p>)}`,
				`{ITEMS.map((i) => <p slot={{ [i]: "a" }.a}></p>)}`,
				`{ITEMS.map(function () { const n = "a"; return <p slot={n}></p>; })}`,
				`{ITEMS.map(() => { try {} catch (e) { return <p slot={e}></p>; } })}`,
				`{ITEMS.map(() => { function g() {} class C {} return <p slot={g}></p>; })}`,
			];
			for (const children of collected)
				expect(twiceWith(children), children).toEqual([]);
			const whole = [
				`{ITEMS.map((i) => <p slot={K.i}></p>)}`,
				`{ITEMS.map((i) => <p slot={{ i: "a" }.i}></p>)}`,
				`{ON && <p slot={K.i}></p>}`,
			];
			for (const children of whole)
				expect(twiceWith(children), children).toEqual(["fb", "fd"]);
		});

		test("the elements a function a call is passed returns, a call's arguments and receiver, and an optional call are found", () => {
			const one = [
				`{ITEMS.map(function () {
	switch (ON) { case 1: return null; }
	if (ON) return null;
	if (ON) { return null; } else {}
	try {} catch {} finally {}
	try {} finally {}
	for (;;) {}
	for (const k in K) {}
	for (const k of ITEMS) {}
	while (OFF) {}
	do {} while (OFF);
	l: {}
	;
	return <p slot="a"></p>;
})}`,
				`{ITEMS.map(() => <p slot="a"></p>)}`,
				`{() => <p slot="a"></p>}`,
				`{[<p slot="a"></p>].map(String)}`,
				`{f?.(<p slot="a"></p>, ...rest)}`,
			];
			for (const children of one)
				expect(twiceWith(children), children).toEqual(["fb", "fd"]);
			// An optional member, a function called, and a member read pass the default slot.
			const none = [
				`{K?.i}`,
				`{(() => <p slot="a"></p>)()}`,
				`{ITEMS.find(() => <p slot="a"></p>).x}`,
			];
			for (const children of none)
				expect(twiceWith(children), children).toEqual(["fa", "fb"]);
		});
	});

	test("a prop whose value is partly not known in the frame still passes the parts that are", () => {
		expect(
			check({
				"/T.astro": `<p id={Astro.props.opts.id}></p>`,
				"/page.astro": `---
import T from "/T.astro";
---
<T opts={{ id: "o", other: Astro.props.other }} />
<b id="o"></b>`,
			}),
		).toEqual([twice("o", "p", "T.astro:1", "T", 4)]);
	});

	test("`Astro.slots.has` tells whether the page passes the slot", () => {
		expect(
			check({
				"/C.astro": `{Astro.slots.has("x") && <p id="h"></p>}{Astro.slots.has("y") ? null : <p id="none"></p>}`,
				"/page.astro": `---
import C from "/C.astro";
---
<C><i slot="x"></i></C>
<b id="h"></b><b id="none"></b>`,
			}),
		).toEqual([
			twice("h", "p", "C.astro:1", "C", 4),
			twice("none", "p", "C.astro:1", "C", 4),
		]);
	});
});

describe("what a tag renders", () => {
	test("a tag whose value is a component chosen by constants renders that component", () => {
		expect(
			check({
				"/A.astro": `<p id="a"></p>`,
				"/B.astro": `<p id="b"></p>`,
				"/page.astro": `---
import A from "/A.astro";
import B from "/B.astro";
const ON = 1;
const Comp = ON > 0 ? A : B;
---
<Comp />
<b id="a"></b><b id="b"></b>`,
			}),
		).toEqual([twice("a", "p", "A.astro:1", "Comp", 7)]);
	});

	test("a tag whose value is a string renders an element of that name, with all its children", () => {
		expect(
			check({
				"/C.astro": `---
const Tag = "h2";
const Row = "tr";
const { as: As = "div" } = Astro.props;
---
<Tag id="s"></Tag>
<As id={Astro.props.id}><slot /><i slot="named" id="in"></i></As>
<Row id="row"></Row>
<Tag><i id="anywhere" slot={Astro.props.where}></i></Tag>`,
				"/page.astro": `---
import C from "/C.astro";
---
<C {...Astro.props} as="section" id="p" />
<b id="s"></b><b id="p"></b><b id="in"></b><b id="row"></b><b id="anywhere"></b>`,
			}),
		).toEqual([
			// A <tr> the browser may drop is not certain; children passed to a slot named at run
			// time are, in an element.
			twice("s", "h2", "C.astro:6", "C", 4),
			twice("p", "section", "C.astro:7", "C", 4),
			twice("in", "i", "C.astro:7", "C", 4),
			twice("anywhere", "i", "C.astro:9", "C", 4),
		]);
		// An element the browser may drop is not certain.
		expect(
			check({
				"/E.astro": `---
const { as: As } = Astro.props;
---
<As id="e"></As><As><i id="in"></i></As>`,
				"/page.astro": `---
import E from "/E.astro";
---
<E as="tr" />
<b id="e"></b><b id="in"></b>`,
			}),
		).toEqual([twice("in", "i", "E.astro:4", "E", 4)]);
	});

	test("an element a string names renders its props, the last of a name winning, and the first `id` among them", () => {
		expect(
			check({
				"/E.astro": `---
const { as: As = "div", ...rest } = Astro.props;
---
<As {...rest} id="after"></As><As id="before" {...rest}></As>`,
				"/page.astro": `---
import E from "/E.astro";
---
<E id="passed" />
<b id="after"></b><b id="passed"></b><b id="before"></b>
<E {...Astro.props} />`,
			}),
		).toEqual([
			twice("after", "div", "E.astro:4", "E", 4),
			twice("passed", "div", "E.astro:4", "E", 4),
		]);
		expect(
			check({
				"/S.astro": `---
const { as: As = "div" } = Astro.props;
---
<As {...{ id: null, ID: "upper" }}></As><As {..."ab"} {...["c"]} {...null} {...Astro.props.none} id="spreads"></As>`,
				// The rest of props that may be any may set any.
				"/R.astro": `---
const { id, ...rest } = Astro.props;
const T = "div";
---
<T {...rest} id="r"></T>`,
				"/page.astro": `---
import S from "/S.astro";
import R from "/R.astro";
---
<S />
<b id="upper"></b><b id="spreads"></b>
<R {...Astro.props} /><b id="r"></b>`,
			}),
		).toEqual([
			twice("upper", "div", "S.astro:4", "S", 5),
			twice("spreads", "div", "S.astro:4", "S", 5),
		]);
	});

	test("`Fragment`, by any name, renders its default slot; markup the frontmatter writes renders where the template renders it", () => {
		expect(
			check({
				"/C.astro": `---
const W = Fragment;
const card = <section id="card"></section>;
---
<W><i id="w"></i><i slot="x" id="unrendered"></i></W>{card}`,
				"/page.astro": `---
import C from "/C.astro";
---
<C />
<b id="w"></b><b id="unrendered"></b><b id="card"></b>`,
			}),
		).toEqual([
			twice("w", "i", "C.astro:5", "C", 4),
			twice("card", "section", "C.astro:3", "C", 4),
		]);
	});
});

describe("import.meta.env", () => {
	const constants: BuildConstants = {
		env: { DEV: false, PROD: true, MODE: "production", PUBLIC_ID: "pub" },
		site: undefined,
		generator: "Astro v7",
	};

	test("is what the build defines", () => {
		expect(
			check(
				{
					"/C.astro": `{import.meta.env.PROD && <p id={import.meta.env.PUBLIC_ID}></p>}{import.meta.env.DEV && <p id="dev"></p>}`,
					"/page.astro": `---
import C from "/C.astro";
---
<C />
<b id="pub"></b><b id="dev"></b>`,
				},
				constants,
			),
		).toEqual([twice("pub", "p", "C.astro:1", "C", 4)]);
	});
});
