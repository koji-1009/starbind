// What a template renders under conditions: a `{…}` in each way its tests may go, a value it awaits, and a
// frontmatter that returns.

import { describe, expect, test } from "vitest";
import { bound, dom, idOf, parse } from "./template.ts";

describe("a test", () => {
	test("content a test known at build time renders, or not, as if written alone; a test of the props, as content that may not render", async () => {
		const parsed = await parse(`---
const { show, label } = Astro.props;
const ON = true; const OFF = 0; const NONE = null;
---
{show && <p id="shown"></p>}
{show ? <i id="yes"></i> : <s id="no"></s>}
{show && (label && <u id="both"></u>)}
{unknown && <em id="unknown"></em>}
{ON && <p id="on"></p>}
{OFF && <p id="off"></p>}
{NONE ?? <p id="none"></p>}
{OFF ? <p id="t"></p> : <p id="f"></p>}
{OFF || <p id="or-on"></p>}
{ON || <p id="or-off"></p>}
{ON ?? <p id="nn-off"></p>}
{a && (show && <p id="deep"></p>)}
{ON ? <p id="t2"></p> : <p id="f2"></p>}
{label || <span id="no-label"></span>}
{label ?? <b id="no-label-b"></b>}
<svg><Box>{show && <p id="breakout"></p>}</Box></svg>`);
		expect(parsed.diagnostics).toEqual([]);
		// Content that never renders is not bound; content that always does is required. A
		// falsy value `&&` renders is not HTML; `label`, which `||` and `??` may render, may be.
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["shown", true],
			["yes", true],
			["no", true],
			["both", true],
			["unknown", true],
			["on", false],
			["none", false],
			["f", false],
			["orOn", false],
			["deep", true],
			["t2", false],
			["noLabel", true],
			["noLabelB", true],
			["breakout", true],
		]);
	});

	test("an element in every branch of a ternary is required, typed by the union of the branches", async () => {
		const parsed = await parse(`<div>
	{a ? <input id="field" /> : <textarea id="field" />}
	{a ? (<b id="mark" />) : b ? <i id="mark" /> : <u id="mark" />}
	{a ? <p id="only-one" /> : null}
	{a ? <><p id="nested" /></> : <div><p id="nested" /></div>}
	{a ? <p id="in-call" /> : (b ?? <p id="in-call" />)}
	{f(<p id="in-test" />) ? <i /> : null}
</div>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, b.tagNames, b.isNullable]),
		).toEqual([
			["field", ["input", "textarea"], false],
			["mark", ["b", "i", "u"], false],
			["onlyOne", ["p"], true],
			["nested", ["p"], false],
			// `b`, not known, renders where it is not `null` or `undefined`: HTML not known.
			["inCall", ["p"], true],
			// The test of a ternary is not rendered: a call in it may render the element.
			["inTest", ["p"], true],
		]);
	});

	test("an id in every branch of a ternary in a ternary is required", async () => {
		const { bindings } = await parse(
			`{a ? (b ? <p id="x" /> : <i id="x" />) : <b id="x" />}{a ? <div>{b ? <p id="y" /> : <i id="y" />}</div> : <b id="y" />}`,
		);
		const types = [dom("p"), dom("i"), dom("b")];
		expect(bindings.map((x) => [x.propName, x.domTypes, x.isNullable])).toEqual(
			[
				["x", types, false],
				["y", types, false],
			],
		);
	});

	test("a test that each way of another reaches renders, each way, what it renders: an id both of its ways render is required", async () => {
		const parsed = await parse(
			`{(a ? "1" : "2") && (b ? <p id="z"></p> : <i id="z"></i>)}{(a ? "1" : "") && (b ? <p id="w"></p> : <i id="w"></i>)}`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["z", false],
			["w", true],
		]);
		// An element in what a test gives is not rendered.
		expect(
			await bound(`{(a ? [<i id="tested"></i>] : 1) && <p id="x"></p>}`),
		).toEqual([["x", false]]);
	});

	test("`&&`, `||` and `??` whose left side is not known are not known where more is read of them than that side decides", async () => {
		const parsed = await parse(`---
const { open, status, size } = Astro.props;
const ON = true;
---
{(open ?? true) && <p id="open"></p>}
{(ON, open ?? true) && <p id="last"></p>}
{(size ? open ?? true : true) && <p id="side"></p>}
{Object.values({ on: open ?? true })[0] && <p id="valued"></p>}
{[size ?? "md"].includes("lg") && <p id="listed"></p>}
{(status ?? "draft") === "published" && <a id="published"></a>}
{(size || "md") === "lg" ? <p id="large"></p> : <p id="small"></p>}
{["lg", "xl"].includes(size ?? "md") && <i id="wide"></i>}
{typeof (size ?? "md") === "string" ? <s id="text"></s> : <u id="other"></u>}
{!(open ?? false) ? <i id="closed"></i> : <b id="opened"></b>}
{(open && null) ?? <b id="absent"></b>}
{((open, status) ?? "draft") === "draft" ? <i id="draft"></i> : null}
<p id="small"></p>`);
		// \`open\` may be \`false\`, \`status\` "published", \`size\` "lg".
		expect(parsed.diagnostics).toEqual([]);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["open", true],
			["last", true],
			["side", true],
			["valued", true],
			["listed", true],
			["published", true],
			["large", true],
			["small", true],
			["wide", true],
			["text", true],
			["other", true],
			["closed", true],
			["opened", true],
			["absent", true],
			["draft", true],
		]);
	});

	test("`&&`, `||` and `??` render, each way their left side goes, a side of theirs, wherever outside a test they are", async () => {
		const parsed = await parse(`---
const { a, b } = Astro.props;
const ON = true;
---
{[a && <p id="item"></p>, <i id="beside"></i>]}
{[a && <p id="kept"></p>, <i id="always"></i>].filter(Boolean)}
{[a && "New", b && "Sale"].filter(Boolean).join(", ")}
<p set:html={a && "<i>known</i>"}></p>
{(ON, b && <p id="last"></p>)}
{((a && b) || (b && a)) && ((a && <p id="either"></p>) || <i id="either"></i>)}
{(a || ON) ? <p id="always-on"></p> : <i id="never"></i>}
<b id="after"></b>`);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["item", true],
			["beside", false],
			["kept", true],
			["always", false],
			["last", true],
			["either", true],
			["alwaysOn", false],
			["after", false],
		]);
	});

	test("a call with a test in it goes each way of the test, and leaves one around it to go each way", async () => {
		for (const source of [
			`{f(b ? 1 : 2) ? <p id="x"></p> : <i id="x"></i>}`,
			`{Object.values({ on: a ? <p id="x">{new URL("http://a/").host}</p> : <i id="x"></i> })}`,
			`{[a ? <p id="x"></p> : <i id="x"></i>].at(0)}`,
			`{[...(a ? [] : [])].every(String) && <p id="x"></p>}`,
			`{[a ? 1 : 2].every(Number, String) && <p id="x"></p>}`,
			`{Object.keys(Object.assign({}, {}, {}, { k: 1 })).length === 1 && <p id="x"></p>}`,
		])
			expect(await bound(`${source}<b id="after"></b>`), source).toEqual([
				["x", false],
				["after", false],
			]);
		// A computed key names no slot, and is not known.
		expect(
			await bound(
				`{Object.keys({ [b]: () => 1 }).includes("k") ? <p id="x"></p> : null}`,
			),
		).toEqual([["x", true]]);
	});

	test("a call of the standard library is known each way the tests in it go; one in an optional chain as JavaScript runs it", async () => {
		const parsed = await parse(`---
const { a } = Astro.props;
const NONE = null;
const order = () => 0;
---
{Object.values({ on: a ? <p id="side"></p> : <i id="side"></i> })}
{Array.of(a ? <p id="of"></p> : <i id="of"></i>)}
{[a ? <p id="alone"></p> : <i id="alone"></i>].sort((x, y) => 0)}
{[a ? <p id="named"></p> : <i id="named"></i>].sort(order)}
{[...(a ? [1] : [])].sort(order)}
{[a && 0].filter(Boolean).map((x) => <u id="never">{x}</u>)}
{[, ...(a ? [] : [])].map((x) => <u id="no-item">{x}</u>)}
{NONE?.pick(a ? 1 : 2).name}
{[].concat([].map((x) => x), true ? <u id="known"></u> : null)}
<b id="after"></b>`);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["side", false],
			["of", false],
			// `sort` calls no function for one item, nor `map` for none.
			["alone", false],
			["named", false],
			["known", false],
			["after", false],
		]);
	});

	test("a call with a test in it is not known for a function that it calls whichever way the test goes, and only for one", async () => {
		for (const [call, expected] of [
			// It calls none: the array has no item, or the method compares its items.
			[`[...(a ? [] : [])].some(fn)`, [["no", false]]],
			[`[a ? fn : fn].includes(fn)`, [["yes", false]]],
			[
				`[a ? 1 : 2].some(fn)`,
				[
					["yes", true],
					["no", true],
				],
			],
		] as const)
			expect(
				await bound(
					`{${call} ? <p id="yes"></p> : <p id="no"></p>}`,
					`const { a } = Astro.props;
const fn = () => true;`,
				),
				call,
			).toEqual(expected);
	});

	test("an array a method passes what is not known leaves the other way of a test around it known: an <a> there is of HTML", async () => {
		for (const items of [
			`[b && 1].filter(Boolean).map(f)`,
			`[b && 1].filter(Boolean).map((x) => f(x))`,
			`[b ? 1 : 2].map(f)`,
		]) {
			const parsed = await parse(`---
const { a, b, f } = Astro.props;
---
{a ? <a id="x"></a> : ${items}}`);
			expect(
				parsed.bindings.map((x) => [x.propName, x.domTypes, x.isNullable]),
				items,
			).toEqual([["x", [dom("a")], true]]);
		}
	});

	test("a call of what may change something, with a test in it, is known where what it gives is", async () => {
		for (const call of [
			`[a ? "x" : "y", String.raw\`z\`].join("")`,
			`Object.values([a ? "x" : "y", String.raw\`z\`])`,
		])
			expect(await bound(`{${call}}<b id="after"></b>`), call).toEqual([
				["after", false],
			]);
	});

	test("what a comma gives is its last expression, read as it is on its own", async () => {
		for (const [source, bound] of [
			[`(1, 2, \`\${f}\`)`, [["after", false]]],
			[
				`(1, 2, [a ? <p id="x"></p> : <i id="x"></i>, f(1)])`,
				[
					["x", false],
					["after", true],
				],
			],
		] as const) {
			const parsed = await parse(`---
const { a, f } = Astro.props;
---
{${source}}<b id="after"></b>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual(bound);
		}
	});

	test("a test in an attribute value, a prop default or a slot name is evaluated where it is", async () => {
		const parsed = await parse(`---
const ON = true;
const { show = ON } = Astro.props;
---
<p id={ON ? "on" : "off"}></p>
{show && <i id="by-default"></i>}
<math><annotation-xml encoding={ON ? "text/html" : "x"}><div id="html"></div></annotation-xml></math>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["on", [dom("p")], false],
			// The default is a prop's value only where nothing is passed.
			["byDefault", [dom("i")], true],
			["html", [dom("div")], false],
		]);
	});

	test("an `id` a test not known decides is set at run time, also on an element a string names", async () => {
		const parsed = await parse(`---
const Tag = "div";
---
<div id={a ? "x" : "y"}></div>
<Tag id={a ? "x" : "y"}></Tag>
<Tag id="written" title={a && "t"} {...(a ? { hidden: true } : {})}></Tag>
<Tag id="spread" {...(a && { hidden: true })}></Tag>
<Tag id="own" {...(a && { id: "other" })}></Tag>
<Tag id="beside" data-x={a && <i></i>}></Tag>`);
		expect(parsed.diagnostics).toEqual([]);
		expect(
			parsed.bindings.map((b) => [b.propName, b.params, b.isNullable]),
		).toEqual([
			["value", ["value"], false],
			["written", [], false],
			["spread", [], false],
			["own", [], true],
			["other", [], true],
			["beside", [], false],
		]);
	});
});

describe("the items of an array a `{…}` writes", () => {
	test("an item of an array a `{…}` writes renders as a `{…}` of its own: one not known leaves those before it known", async () => {
		const parsed = await parse(`---
const { a, f } = Astro.props;
---
{[<p id="before"></p>, , a ? <i id="each"></i> : <b id="each"></b>, f(<s id="passed"></s>), <u id="after"></u>]}`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.tagNames, b.isNullable]),
		).toEqual([
			["before", ["p"], false],
			["each", ["i", "b"], false],
			["passed", ["s"], true],
			["after", ["u"], true],
		]);
		const others = await parse(`---
const { a, f } = Astro.props;
---
{[...(a ? [<p id="spread"></p>] : []), ...[<i id="known"></i>]]}<b id="b"></b>
{(f(), [a && <s id="unreached"></s>])}`);
		expect(others.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["spread", true],
			["known", false],
			["b", false],
			["unreached", true],
		]);
	});

	test("an item of an array a `{…}` writes leaves those before it known, whatever a test in it chooses", async () => {
		for (const item of [
			`a && f.name.slice(1).trim()`,
			`a && f.name.split(" ").join("-")`,
			`a && "text".trim().toUpperCase()`,
			`a && "text".concat(b + 1)`,
			`a && cx(1)`,
			`a && (() => "t")()`,
			`a && (0, 0, String)(1)`,
			`a && !b`,
			`a && typeof b`,
			`a && [1, 2].find(Number)`,
			`a && [1, 2].findIndex(Number)`,
			`a && [1, 2].findLast(Number)`,
			`a && [1, 2].flat().length`,
			`a && [1, 2].indexOf(1)`,
			`a && [1, 2].lastIndexOf(1)`,
			`a && [1, 2].reduce(Math.max)`,
			`a && [1, 2].reduceRight(Math.max)`,
			`a && [1, 2].toReversed().length`,
			`a && [1, 2].at(0)`,
			`new URL("http://a/").host`,
			`[a && new URL("http://a/").host].filter(Boolean), String(b)`,
			`c && new URL("http://a/").host, [b && "t", b].join(" "), a ? "1" : "2"`,
		])
			expect(
				await bound(
					`{[<p id="x"></p>, ${item}, f(1)]}`,
					`const { a, b, c, f } = Astro.props;
const cx = (...names) => names.join(" ");`,
				),
				item,
			).toEqual([["x", false]]);
	});

	test("an item with no test in it, and the last, leave the others apart, whatever they call", async () => {
		const each = `a ? <p id="each"></p> : <i id="each"></i>`;
		for (const items of [
			`${each}, b && f[0]()`,
			`String.raw\`z\`, ${each}, f[0]()`,
		])
			expect(await bound(`{[${items}]}`), items).toEqual([["each", false]]);
	});

	test("many tests in one `{…}` are read in time in proportion to them, each way each goes: in text, in an array, one filtered, joined or mapped, and in a call not known", async () => {
		const each = (write: (i: number) => string) =>
			Array.from({ length: 40 }, (_, i) => write(i)).join(", ");
		const texts = each((i) => `f.c${i} && "c${i}"`);
		const either = each((i) => `f.c${i} ? 1 : 2`);
		const items = each((i) => `f.c${i} && <p id="p${i}"></p>`);
		const spreads = each((i) => `...(f.c${i} ? [<p id="p${i}"></p>] : [])`);
		const all = Array.from({ length: 40 }, (_, i) => [`p${i}`, true]);
		const text = Array.from({ length: 40 }, (_, i) => `\${f.c${i} ? 1 : 2}`);
		for (const [source, bound, after] of [
			[`{\`${text.join(" ")}\`}`, [], false],
			[`{[${items}]}`, all, false],
			[`{[${items}].filter(Boolean)}`, all, false],
			[`{[${spreads}]}`, all, false],
			[`{[${texts}].filter(Boolean).join(" ")}`, [], false],
			[`{f("btn", ${texts})}`, [], true],
			[`{cx("btn", ${texts})}`, [], true],
			[`{imported(${texts})}`, [], true],
			[`{lib.imported([${texts}])}`, [], true],
			[`{[${texts}].filter(Boolean).map(cx)}`, [], true],
			[
				`{[${texts}].filter(Boolean).map((c) => <i id="mapped">{c}</i>)}`,
				[["mapped", true]],
				true,
			],
			[`{cx(${items})}`, all, true],
			...[
				`[${texts}].map(f)`,
				`[...(a ? [] : []), ${texts}].map(f)`,
				`[${either}].map(f)`,
				`[${either}].map(f.each)`,
				`[${either}].map((x) => f(x))`,
			].map(
				(mapped) =>
					[
						`{${mapped}.length > 0 && <p id="x"></p>}`,
						[["x", true]],
						false,
					] as const,
			),
		] as const) {
			const parsed = await parse(
				`---
import { imported } from "./lib";
import * as lib from "./lib";
const { a, f } = Astro.props;
const cx = (...names) => names.join(" ");
---
${source}<b id="after"></b>`,
				{ "lib.ts": "export const imported = (...names) => names.join();" },
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([...bound, ["after", after]]);
		}
	});

	test("what a test in a `{…}` changes is read by what follows it, each way the test goes", async () => {
		const each = Array.from({ length: 3 }, (_, i) => `f.c${i} && "c${i}"`);
		for (const [source, bound] of [
			// Which value it has is that of the way the item before went.
			[
				`[(globalThis.n = a ? 1 : 2, ""), globalThis.n === 2 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[(globalThis.n = a ? 1 : 2, ""), globalThis.n === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[[(globalThis.n = a ? 1 : 2, "")], [globalThis.n === 1 && <p id="x"></p>]]`,
				[["x", true]],
			],
			[
				`[a && void (globalThis.k = 1), globalThis.k === 1 && <p id="x"></p>].filter(Boolean)`,
				[["x", true]],
			],
			[
				`[a && Object.assign(globalThis, { o: 1 }), globalThis.o === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[a && [1].forEach((x) => Object.assign(globalThis, { e: x })), globalThis.e === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[a && [globalThis].map((g) => g.Object.assign(g, { l: 1 })), globalThis.l === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[a && [globalThis].concat([]).forEach(b ? f : f), <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[a && [[globalThis]].at(0).forEach((g) => Object.assign(g, { r: 1 })), globalThis.r === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[a && (b ? [1] : [1]).slice().forEach((x) => Object.assign(globalThis, { z: x })), globalThis.z === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[...(a ? [(globalThis.s = 1, "")] : [(globalThis.s = 2, "")]),globalThis.s === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[a && void delete globalThis.d.k, globalThis.d.k === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			// In a call that is not known.
			[
				`(f(a && (globalThis.c = 1)) && false, globalThis.c === 1 && <p id="x"></p>)`,
				[["x", true]],
			],
			// In an array of its own.
			[
				`[[a && (globalThis.m = 1)].filter(Boolean).map(f), globalThis.m === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			// In what is not known, though it is text.
			[
				`[a && void [2].forEach((x) => { globalThis.t = x; }), globalThis.t === 2 && <p id="x"></p>].filter(Boolean)`,
				[["x", true]],
			],
			[
				`[a && void [2].forEach((x) => Object.assign(globalThis, { v: x })), globalThis.v === 2 && <p id="x"></p>].filter(Boolean)`,
				[["x", true]],
			],
			[
				`[[a && (globalThis.w = 1)].join(), globalThis.w === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[[a && Object.assign(globalThis, { y: 1 })].join(), globalThis.y === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			// What a tag may change.
			[
				`[a && globalThis.p.push\`k\`, globalThis.p.length === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			// What an object made may change.
			[
				`[a && new Set([1]).forEach((x) => Object.assign(globalThis, { i: x })), globalThis.i === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			[
				`[a && new Set([1]).forEach((x) => { globalThis.j = x; }), globalThis.j === 1 && <p id="x"></p>]`,
				[["x", true]],
			],
			// What a function, or a method, it is passed or called on changes.
			...[
				`[globalThis.d].forEach(Object.freeze), Object.isFrozen(globalThis.d)`,
				`[globalThis.d].forEach(b ? Object.freeze : Object.freeze), Object.isFrozen(globalThis.d)`,
				`[{ k: 2 }, globalThis.d].sort(Object.assign), globalThis.d.k === 2`,
			].map(
				(items) =>
					[`[a && ${items} && <p id="x"></p>]`, [["x", true]]] as const,
			),
			...[
				`[1, 2].sort(hit)`,
				`"a b".split(" ").sort(hit)`,
				`[1].forEach(hit)`,
				`[1].forEach(b ? hit : hit)`,
				`[COUNTER].at(0).hit()`,
				`((counter) => counter.hit())(COUNTER)`,
			].map(
				(call) =>
					[
						`[a && ${call}, globalThis.hits === 1 && <p id="x"></p>]`,
						[["x", true]],
					] as const,
			),
			// What it is after such an array is as it was before it.
			[
				`[(globalThis.n = a ? 1 : 2, ""), [f].join(), a ? <p id="x"></p> : <i id="x"></i>]`,
				[["x", false]],
			],
			[
				`[(globalThis.n = a ? 1 : 2, ""), [(globalThis.n = a ? 3 : 4, ""), "t"].filter(Boolean), String(f), a ? <p id="x"></p> : <i id="x"></i>]`,
				[["x", false]],
			],
			// What changes nothing leaves the items apart.
			[
				`[a && [${each}].filter(Boolean).join(" ").trim(), f && Math.max(1, 2), f(a), a ? <p id="x"></p> : <p id="x"></p>]`,
				[["x", true]],
			],
		] as const) {
			const parsed = await parse(`---
const { a, b, f } = Astro.props;
const hit = () => ((globalThis.hits = 1), 0);
const COUNTER = Object.freeze({ hit });
globalThis.d = { k: 1 };
globalThis.p = [];
for (const name of "eijklmorstvwyz") globalThis[name] = 0;
---
{${source}}`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual(bound);
		}
	});

	test("many tests in an array are read in time in proportion to them where its items call what changes nothing", async () => {
		for (const call of [
			`f.name.trim()`,
			`Object.keys({ k: 1 }).map((k) => <i>{k}</i>)`,
			`["b"].concat("c").toSorted().join("-").toUpperCase()`,
			`\`t\`.split("").map(String)`,
			`"text".slice(1).trim()`,
			`f(1)`,
		]) {
			const items = Array.from(
				{ length: 40 },
				(_, i) => `f.c${i} && (${call})`,
			);
			const parsed = await parse(`---
const { f } = Astro.props;
---
{[<p id="x"></p>, ${items}]}`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				call,
			).toEqual([["x", false]]);
		}
	});

	test("an object an item makes, of a class known to change nothing or not known, leaves the items apart; one of another does not", async () => {
		for (const [item, isNullable] of [
			[`new Date(f).getFullYear()`, false],
			[`new URL("http://a/").host`, false],
			[`new Set([1]).size`, false],
			[`new f(1).name`, false],
			[`new f.C(1).name`, false],
			[`new Array(1).length`, true],
			[`new (pick(1))().name`, true],
		] as const) {
			const parsed = await parse(`---
const { a, f } = Astro.props;
const pick = () => Array;
---
{[<p id="x"></p>, a && ${item}, f(1)]}`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				item,
			).toEqual([["x", isNullable]]);
		}
	});

	test("an array it writes, joined, is text whatever its items call", async () => {
		for (const joined of [
			`[new Date(f).getFullYear(), f].join(" ")`,
			`[a && new Date(f).getFullYear(), f].join(" ")`,
			`[new Counter(), f].join(" ")`,
			`[count(), f].filter(Boolean).join(" ")`,
			`[f.list[0](), f].join(" ")`,
		]) {
			const parsed = await parse(`---
const { a, f } = Astro.props;
const count = () => (globalThis.count = 1);
class Counter { constructor() { count(); } }
---
{${joined}}<b id="after"></b>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				joined,
			).toEqual([["after", false]]);
		}
	});

	test("an array filtered by `Boolean` has no item that is `0`, which Astro renders", async () => {
		const parsed = await parse(`---
const { a } = Astro.props;
const ZERO = 0;
---
<Fragment set:html="<!-- -" />{[ZERO, a ? 0 : "", ...[0]].filter(Boolean)}<Fragment set:html="->" /><p id="p"></p>
{[].filter(Boolean)}<b id="b"></b>`);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["p", false],
			["b", false],
		]);
	});

	test("an array not filtered renders its `0`", async () => {
		for (const item of ["ZERO", "...[0]"])
			expect(
				await bound(
					`<Fragment set:html="<!-- -" />{[${item}]}<Fragment set:html="->" /><p id="p"></p>`,
					"const ZERO = 0;",
				),
				item,
			).toEqual([]);
	});

	test("a `Boolean` the template declares is not JavaScript's: what an array filtered by it gives is not known", async () => {
		for (const own of ["!x", "true"]) {
			const parsed = await parse(`---
const { a } = Astro.props;
const Boolean = (x) => ${own};
---
{[a && <p id="p"></p>, <i id="i"></i>].filter(Boolean)}<b id="after"></b>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				own,
			).toEqual([
				["p", true],
				["i", true],
				["after", true],
			]);
		}
		// One of JavaScript's by that name: it reads each item, not what stands for it.
		expect(
			await bound(
				`{[[<p id="p"></p>]].filter(Boolean)}`,
				"const Boolean = Object.freeze(Array.isArray);",
			),
		).toEqual([["p", true]]);
	});
});

describe("a value awaited", () => {
	test("a value a `{…}` awaits is the request's: what it may render, and what follows it, is nullable", async () => {
		const parsed = await parse(
			`<p>{await Promise.resolve(<i id="awaited"></i>)}</p><b id="after"></b>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["awaited", true],
			["after", true],
		]);
		// A primitive it makes of the value as well.
		for (const source of [
			`{\`\${await a}\`}`,
			`{String(await a)}`,
			`{(await a) + 1}`,
			`{!(await a)}`,
			`{(await a) && b + 1}`,
			`<p set:text={\`\${await a}\`}></p>`,
		]) {
			const { bindings } = await parse(
				`<i id="before"></i>${source}<b id="after"></b>`,
			);
			expect(
				bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([
				["before", false],
				["after", true],
			]);
		}
		const nested =
			await parse(`{a && <p id="greeting">{\`Hello \${await b}\`}</p>}
{items.map(async (i) => <li id="item">{(await i) + 1}</li>)}`);
		expect(nested.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["greeting", true],
			["item", true],
		]);
	});

	test("a value awaited in an attribute, a spread, an `id`, or a component's prop, spread or slot's name is as any other not known: only that value is not", async () => {
		const cases: [source: string, bound: [string, string, boolean][]][] = [
			...[
				`<img id="x" src={await user.avatar()} />`,
				`<p id="x" class:list={["a", await a]}></p>`,
				`<p id="x" title={\`of \${String(await a)}\`}></p>`,
				`<p id="x" title={f(<i title={await a}></i>)}></p>`,
				`<p id="x" {...await a}></p>`,
				`<Tag id="x" title={await a} />`,
				`<Tag {...await a} title="t"><i id="x"></i></Tag>`,
			].map((source): [string, [string, string, boolean][]] => [
				source,
				[
					["x", "x", false],
					["after", "after", false],
				],
			]),
			// In a `{…}`, whose own value awaits nothing.
			[
				`{b && <p id="x" title={await a}></p>}`,
				[
					["x", "x", true],
					["after", "after", false],
				],
			],
			[
				`{b ? <p id="x" title={await a}></p> : <i id="x" {...await a}></i>}`,
				[
					["x", "x", false],
					["after", "after", false],
				],
			],
			...[
				`{items.map(async (i) => <p id="x" title={await i.title}></p>)}`,
				// What a function awaits in a test, which is not known on its own either.
				`{items.map(async (i) => (await i.on) && <p id="x"></p>)}`,
				`{items.map(async (i) => (await i.on) ? <p id="x"></p> : null)}`,
				`{items.map(async (i) => { const t = (await i.t) ?? "t"; return <p id="x">{t}</p>; })}`,
				`{b && <i>{await a}{items.map(async (i) => (await i.off) || <p id="x"></p>)}</i>}`,
				`{[...(function* () { (yield 1) && (yield <p id="x" title={yield 2}></p>); })()]}`,
				`<C value={await a} {...await a}><p id="x" slot={await a}></p></C>`,
			].map((source): [string, [string, string, boolean][]] => [
				source,
				[
					["x", "x", true],
					["after", "after", true],
				],
			]),
			[
				`<p id={await getId(a)}></p>`,
				[
					["getId", "{getId}", true],
					["after", "after", false],
				],
			],
			[
				`<p id={\`row-\${await a.id}\`}></p>`,
				[
					["row", "row-{aId}", true],
					["after", "after", false],
				],
			],
			[
				`<Tag id={"row-" + (await a)} />`,
				[
					["row", "row-{a}", true],
					["after", "after", false],
				],
			],
		];
		for (const [source, bound] of cases) {
			const parsed = await parse(
				`---\nconst Tag = "h2";\n---\n<i id="before"></i>${source}<b id="after"></b>`,
			);
			expect(parsed.diagnostics, source).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
				source,
			).toEqual([["before", "before", false], ...bound]);
		}
	});
});

describe("a frontmatter that returns", () => {
	test("a frontmatter `return` ends the component before its template, which Astro then does not render: where it returns for certain, nothing is bound; where it may, every element is nullable", async () => {
		const template = (frontmatter: string) =>
			parse(`---\n${frontmatter}\n---\n<p id="a"></p><p id="a"></p>`);
		// For certain, whatever it returns, which a `finally` does not stop.
		for (const frontmatter of [
			`return Astro.redirect("/");`,
			`const LOGGED_IN = false;\nif (!LOGGED_IN) return Astro.redirect("/login");`,
			`try { return Astro.redirect("/"); } finally {}`,
			`try { return "x"; } catch {}`,
		])
			expect(await template(frontmatter)).toEqual({
				bindings: [],
				diagnostics: [],
				counted: new Map(),
				elements: new Map(),
			});
		// Maybe: by a test not known, or with a value a `catch` may catch.
		for (const frontmatter of [
			`const { user } = Astro.props;\nif (!user) return Astro.redirect("/login");`,
			`const { input } = Astro.props;\ntry { return JSON.parse(input); } catch {}`,
		]) {
			const parsed = await template(frontmatter);
			expect(parsed.diagnostics).toEqual([]);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["a", true],
			]);
		}
		// Never: the `return` of a function it declares, a test that is false, a value the
		// `catch` catches.
		for (const frontmatter of [
			`function f() { return 1; }\nconst g = () => { return 2; };`,
			`if (false) return Astro.redirect("/");`,
			`try { return JSON.parse("{"); } catch {}`,
		]) {
			const parsed = await parse(`---\n${frontmatter}\n---\n<p id="a"></p>`);
			expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
				["a", false],
			]);
		}
	});
});
