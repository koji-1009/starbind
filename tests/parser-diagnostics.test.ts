// Every diagnostic of a template: what it says, and the line it gives.

import { describe, expect, test } from "vitest";
import { dom, idOf, parse } from "./template.ts";

const errors = async (source: string) =>
	(await parse(source)).diagnostics.map((d) => d.message);

describe("diagnostics", () => {
	test("an id must have a letter or digit", async () => {
		expect(await errors(`<p id="--"></p><p id=""></p>`)).toEqual([
			'`id="--"` on <p> has no letter or digit to name it by.',
			'`id=""` on <p> has no letter or digit to name it by.',
		]);
	});

	test("an id known at build time that the template always renders more than once is a diagnostic: an id is unique", async () => {
		const parsed = await parse(`<p id="twice"></p>
<b id="twice"></b>
<p id={"tw" + "ice"}></p>
<p id="either"></p>
{a ? <b id="either"></b> : b ? <i id="either"></i> : <s id="either"></s>}
{a ? <b id="both"></b> : <i id="both"></i>}
{b ? <b id="both"></b> : <i id="both"></i>}
<div is:raw><p id="raw"></p><b id="raw"></b></div>`);
		expect(parsed.diagnostics).toEqual([
			{
				message:
					'`id="twice"` on <b> repeats the id of <p> on line 1: both always render, and an id must be unique.',
				line: 2,
			},
			{
				message:
					'`id={"tw" + "ice"}` on <p> repeats the id of <p> on line 1: both always render, and an id must be unique.',
				line: 3,
			},
			// A ternary each of whose branches renders the id always renders it once.
			{
				message:
					'`id="either"` on <b> repeats the id of <p> on line 4: both always render, and an id must be unique.',
				line: 5,
			},
			{
				message:
					'`id="both"` on <b> repeats the id of <b> on line 6: both always render, and an id must be unique.',
				line: 7,
			},
			{
				message:
					'`id="raw"` on <b> repeats the id of <p> on line 8: both always render, and an id must be unique.',
				line: 8,
			},
		]);
	});

	test("parts of a table in a `<table>` the template opens, and `<select>`s in an element it opens that a `<select>` the page opens does not reach, render wherever the component is placed: an id on two is a diagnostic", async () => {
		const parsed =
			await parse(`<table><tr id="row"></tr><tr id="row"></tr></table>
<table><caption id="caption"></caption><tbody><tr><td id="cell"></td><th id="cell"></th></tr></tbody></table><p id="caption"></p>
<object><select id="in-object"></select><select id="in-object"></select></object>
<table><tr><td><select id="in-table"></select><select id="in-table"></select></td></tr></table>
<svg><foreignObject><select id="in-svg"></select><select id="in-svg"></select></foreignObject></svg>
<math><mi><select id="in-math"></select><select id="in-math"></select></mi></math>`);
		const twice = (id: string, tag: string, first: string, line: number) => ({
			message: `\`id="${id}"\` on <${tag}> repeats the id of <${first}> on line ${line}: both always render, and an id must be unique.`,
			line,
		});
		expect(parsed.diagnostics).toEqual([
			twice("row", "tr", "tr", 1),
			twice("cell", "th", "td", 2),
			twice("caption", "p", "caption", 2),
			twice("in-object", "select", "select", 3),
			twice("in-table", "select", "select", 4),
			twice("in-svg", "select", "select", 5),
			twice("in-math", "select", "select", 6),
		]);
	});

	test("an id rendered twice only by one branch of a ternary, or by elements the browser may drop or merge as the component's place decides, is not a diagnostic", async () => {
		const parsed =
			await parse(`{a ? <i id="branch"></i> : <><i id="branch"></i><s id="branch"></s></>}
<form id="form"></form><form id="form"></form>
<select id="select"></select><select id="select"></select>
<tr id="row"></tr><tr id="row"></tr>
<td id="cell"></td><th id="cell"></th>
<caption id="caption"></caption><p id="caption"></p>
<body id="body"></body><body id="body"></body>
<div><frameset id="frameset"></frameset></div><p id="frameset"></p>
<table><form id="table-form"></form><form id="table-form"></form></table>
<td><select id="cell-select"></select><select id="cell-select"></select></td>
{a ? <Fragment set:html={"<table>"} /> : null}<tr id="maybe-table"></tr><tr id="maybe-table"></tr>`);
		expect(parsed.diagnostics).toEqual([]);
	});

	test("each element the browser may make none of, as the component's place decides, is known to render only in one that keeps it", async () => {
		const twice = (tag: string) =>
			`<${tag} id="x"></${tag}><${tag} id="x"></${tag}>`;
		for (const tag of [
			"body",
			"caption",
			"col",
			"colgroup",
			"form",
			"frame",
			"frameset",
			"head",
			"html",
			"select",
			"tbody",
			"td",
			"tfoot",
			"th",
			"thead",
			"tr",
		])
			expect(await errors(twice(tag)), tag).toEqual([]);
		// The table that keeps it may be around the component, outside the <div>.
		expect(await errors(`<div>${twice("td")}</div>`)).toEqual([]);
		// In SVG, it is an element as any other.
		expect(await errors(`<svg>${twice("td")}</svg>`)).toEqual([
			'`id="x"` on <td> repeats the id of <td> on line 1: both always render, and an id must be unique.',
		]);
		for (const [before, after] of [
			["<applet>", "</applet>"],
			["<marquee>", "</marquee>"],
			["<object>", "</object>"],
			["<table>", "</table>"],
			["<svg><desc>", "</desc></svg>"],
			["<svg><title>", "</title></svg>"],
			["<math><mi>", "</mi></math>"],
			["<math><mn>", "</mn></math>"],
			["<math><mo>", "</mo></math>"],
			["<math><ms>", "</ms></math>"],
			["<math><mtext>", "</mtext></math>"],
			[
				'<math><annotation-xml encoding="text/html">',
				"</annotation-xml></math>",
			],
		])
			expect(
				await errors(`${before}${twice("select")}${after}`),
				before,
			).toEqual([
				'`id="x"` on <select> repeats the id of <select> on line 1: both always render, and an id must be unique.',
			]);
	});

	test("an id that may render more than once only at run time is not a diagnostic: in a ternary's two branches, where it may be absent, in `.map`, or set at run time", async () => {
		const parsed = await parse(`{a ? <p id="either"></p> : <b id="either"></b>}
<p id="maybe"></p>
{open && <b id="maybe"></b>}
<ul>{items.map((item) => <li id="each"></li>)}</ul>
<p id="row-head"></p>
{items.map((item) => <li id={\`row-\${item.id}\`}></li>)}
<p id={slug}></p>
<i id="after"></i>`);
		expect(parsed.diagnostics).toEqual([]);
	});

	describe("an id on a tag the browser makes no element of, wherever the component is placed", () => {
		const none = (id: string, tag: string, within: string) =>
			`\`id=${id}\` on <${tag}> is on no element: the browser makes none of a <${tag}> in a <${within}>. Move it out.`;

		test("is a diagnostic: a `<form>` in a `<form>`, a `<select>` in a `<select>`, a `<head>` in any element but `<html>`, a `<frame>` in any but `<frameset>`, a `<frameset>` in one that lets the page have none", async () => {
			const parsed = await parse(`<form id="a">
	<div><form id="b"></form></div>
</form>
<select id="c">
	<div><select id="d"></select></div></select>
<div><head id="e"></head></div>
<svg><head id="f"></head></svg>
<div><frame id="g" /></div>
<ul><li><div><frameset id="h"></frameset></div></li></ul>
<frameset><head id="i"></head></frameset>`);
			expect(parsed.diagnostics).toEqual([
				{ message: none('"b"', "form", "form"), line: 2 },
				{ message: none('"d"', "select", "select"), line: 5 },
				{ message: none('"e"', "head", "div"), line: 6 },
				{ message: none('"f"', "head", "svg"), line: 7 },
				{ message: none('"g"', "frame", "div"), line: 8 },
				{ message: none('"h"', "frameset", "li"), line: 9 },
				{ message: none('"i"', "head", "frameset"), line: 10 },
			]);
			// Its type is that of the element there is once it is moved.
			expect(
				parsed.bindings.find(({ propName }) => propName === "b"),
			).toMatchObject({ domTypes: [dom("form")], isNullable: false });
		});

		test("is one where it may not render, and for an id set at run time", async () => {
			expect(
				await errors(
					`<form>{open && <div><form id="a"></form></div>}</form><form><form id={name}></form></form>`,
				),
			).toEqual([none('"a"', "form", "form"), none("{name}", "form", "form")]);
		});

		test("is none without an id, nor what is in it, nor where an element between, or one before that ends the outer one, has the browser make it", async () => {
			expect(
				await errors(`<html><head id="head"></head><body></body></html>
<form><form><input id="input"></form><form id="after-form"></form></form>
<select><select><option id="option"></option></select><select id="after-select"></select></select>
<form></form><form id="next"></form>
<svg><form><foreignObject><form id="in-svg"></form></foreignObject></form></svg>
<select><table><tr><td><select id="in-table"></select></td></tr></table></select>
<table><select><td><select id="in-cell"></select></td></select></table>
<table><select><tr><select id="in-row"></select></tr></select></table>
<select><caption><select id="in-caption"></select></caption></select>
<select><div><input></div><select id="after-input"></select></select>
<table><tr><td><select><td></td><select id="after-cell"></select></select></td></tr></table>
<select><object><select id="in-object"></select></object></select>
<select><svg><foreignObject><select id="in-foreign"></select></foreignObject></svg></select>
<form><template><form id="in-template"></form></template></form>
<tr id="row"></tr>
<frame id="frame" />
<frameset><frame id="in-frameset" /></frameset>
<div><frameset id="frameset"></frameset></div>`),
			).toEqual([]);
		});

		test("a `<form>` or `<select>` in a `<template>` ends none around it", async () => {
			expect(
				await errors(
					`<form><template><form></form></template><form id="a"></form></form>
<select><template><select></select></template><select id="b"></select></select>`,
				),
			).toEqual([none('"a"', "form", "form"), none('"b"', "select", "select")]);
		});

		test("nor does an end tag of one in an element that keeps it from the one around it", async () => {
			expect(
				await errors(
					`<form><template><Fragment set:html="</form>" /></template><form id="a"></form></form>
<select><object><Fragment set:html="</select>" /></object><select id="b"></select></select>`,
				),
			).toEqual([none('"a"', "form", "form"), none('"b"', "select", "select")]);
		});

		test("is none where the outer one may not render, or HTML not known may have ended it", async () => {
			expect(
				await errors(
					`{open && <Fragment set:html="<form>" />}<form id="a"></form>`,
				),
			).toEqual([]);
			expect(
				await errors(`<form>{content}<form id="b"></form></form>`),
			).toEqual([]);
		});

		test("the end tag of a `<form>` closes it alone: SVG around it stays open", async () => {
			const parsed = await parse(
				`<form><svg><foreignObject><form></form></foreignObject><a id="a"></a></svg></form><a id="b"></a>`,
			);
			expect(parsed.bindings.map((b) => [idOf(b), b.domTypes])).toEqual([
				["a", [dom("a", "svg")]],
				["b", [dom("a")]],
			]);
		});
	});

	test("two ids cannot become one identifier", async () => {
		expect(
			await errors(`<p id="plan-type"></p><p id="plan_type"></p>`),
		).toEqual(['ids "plan-type" and "plan_type" collide on "planType".']);
		// Nor can an id written as text and one set at run time, or two set at run time.
		expect(
			await errors(
				`<p id="row"></p>{items.map((i) => <li id={\`row-\${i}\`}></li>)}<i id={\`\${i}-row\`}></i>`,
			),
		).toEqual([
			`ids "row" and {\`row-\${i}\`} collide on "row".`,
			`ids "row" and {\`\${i}-row\`} collide on "row".`,
		]);
	});

	test("an id written in HTML has no `&`, which may start a character reference", async () => {
		expect(
			await errors(
				`<b id="a&amp;b" /><i id=c&#x41;d /><div is:raw><u id='e&f'></u></div><s id={"g&h"} />`,
			),
		).toEqual([
			'`id="a&amp;b"` on <b> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
			'`id="c&#x41;d"` on <i> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
			'`id="e&f"` on <u> has `&`, which the browser may read as a character reference: write the id as `id={"…"}`.',
		]);
	});

	test("content a test known at build time renders counts as if written alone", async () => {
		expect(
			await errors(
				`---\nconst ON = true;\n---\n{ON && <p id="dup"></p>}<b id="dup"></b>{!ON && <i id="dup"></i>}`,
			),
		).toEqual([
			'`id="dup"` on <b> repeats the id of <p> on line 4: both always render, and an id must be unique.',
		]);
	});

	test("an id rendered more than once is reported once", async () => {
		expect(
			await errors(`<svg>{xs.map(() => <g><p id="--"></p></g>)}</svg>`),
		).toEqual(['`id="--"` on <p> has no letter or digit to name it by.']);
	});

	test("an id that each branch of a ternary renders twice is a diagnostic; one that a branch renders once is none", async () => {
		expect(
			await errors(
				`{a ? <><i id="x" /><s id="x" /></> : <><b id="x" /><u id="x" /></>}`,
			),
		).toEqual([
			'`id="x"` on <s> repeats the id of <i> on line 1: both always render, and an id must be unique.',
		]);
		expect(
			await errors(`{a ? <><i id="x" /><s id="x" /></> : <b id="x" />}`),
		).toEqual([]);
	});

	test("a diagnostic of an id is at the line its source writes the id on, whatever is before it in its tag", async () => {
		const lineOf = async (tag: string) =>
			(await parse(`<p id="x"></p>\n${tag}`)).diagnostics.map((d) => d.line);
		expect(await lineOf(`<b title={"1\\n2\\n3"} id="x"></b>`)).toEqual([2]);
		expect(await lineOf(`<x-b title={"1\\n2"} id="x"></x-b>`)).toEqual([2]);
		for (const id of [`"x"`, `{"x"}`])
			expect(await lineOf(`<x-b\n\ttitle="1"\n\tid=${id}></x-b>`)).toEqual([4]);
		expect(await lineOf(`<b title="1\n2" id="x"></b>`)).toEqual([3]);
		expect(await lineOf(`<b\n\ttitle="1"\n\tid="x"\n></b>`)).toEqual([4]);
		expect(await lineOf(`<b\r\n\ttitle="1"\r\tID={"x"}></b>`)).toEqual([4]);
		expect(await lineOf(`<b {...{ title: "1\\n2", id: "x" }}></b>`)).toEqual([
			2,
		]);
		expect(await lineOf(`<i is:raw><b title="1\n2"\nid="x"></b></i>`)).toEqual([
			4,
		]);
	});

	test("each diagnostic gives the line of the element it is about", async () => {
		const parsed = await parse(`<div>
	<p id="--"></p>
	<p id="d-e"></p>
	<p id="d_e"></p>
</div>`);
		expect(parsed.diagnostics).toEqual([
			{
				message: '`id="--"` on <p> has no letter or digit to name it by.',
				line: 2,
			},
			{ message: 'ids "d-e" and "d_e" collide on "dE".', line: 4 },
		]);
	});
});
