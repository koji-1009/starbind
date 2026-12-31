// HTML that is not a template's own elements, and markup it leaves unfinished: what `set:html` renders,
// a value not known, `is:raw`, and a `<template>`.

import { describe, expect, test } from "vitest";
import { bound, dom, idOf, ids, parse } from "./template.ts";

describe("what `set:html` renders, and HTML not known", () => {
	test("what `set:html` renders is read as the browser reads it: it binds nothing, but a `<textarea>` or a comment it leaves open makes what follows it text", async () => {
		const textarea = await parse(
			`<Fragment set:html={"<textarea>"} /><p id="in-textarea"></p><i id="d"></i><i id="d"></i>`,
		);
		expect(textarea.bindings).toEqual([]);
		expect(textarea.diagnostics).toEqual([]);
		expect(
			(await parse(`<div set:html="<!--"></div><p id="in-comment"></p>`))
				.bindings,
		).toEqual([]);
		// What it closes leaves what follows as it is.
		expect(
			ids(
				await parse(
					`<Fragment set:html={"<textarea></textarea><b id='inside'></b>"} /><p id="after"></p>`,
				),
			),
		).toEqual([["after", "after"]]);
	});

	test("markup `set:html` leaves unfinished, a comment or a tag, is finished by what follows it, as the browser reads it", async () => {
		const parsed = await parse(
			`<Fragment set:html={"<!--"} /><p id="hidden"></p><Fragment set:html={"-->"} /><p id="shown"></p>
<Fragment set:html={"<textarea title='"} /><b id="in-title"></b><Fragment set:html={"'>"} /><i id="in-textarea"></i><Fragment set:html={"</textarea>"} /><u id="after"></u>
<Fragment set:html={"<div title='"} /><b id="in-div-title"></b><Fragment set:html={"'>"} /><i id="in-div"></i><Fragment set:html={"</div>"} />`,
		);
		expect(
			parsed.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([
			["shown", "shown", false],
			["after", "after", false],
			["inDiv", "in-div", false],
		]);
		// An end tag, of an element whose content is text or not, begun in one and finished in
		// those after it; one begun that does not become one is text.
		const ended = await parse(
			`<Fragment set:html={"<textarea>"} /><i id="text"></i><Fragment set:html={"</text"} /><Fragment set:html={"area"} /><Fragment set:html={">"} /><b id="closed"></b>
<Fragment set:html={"<textarea></text"} /><Fragment set:html={"x>"} /><b id="open"></b><Fragment set:html={"</textarea>"} />
<svg><Fragment set:html={"</svg"} /><Fragment set:html={">"} /><a id="html-a"></a></svg>`,
		);
		expect(
			ended.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["closed", [dom("b")], false],
			["htmlA", [dom("a")], false],
		]);
		// What may render any number of times, left unfinished across itself, is read as the
		// number of times it renders, which the build does not decide, reads it: what follows
		// may render.
		const looped = await parse(`---
const { items } = Astro.props;
---
{items.map(() => <Fragment set:html={"<!--"} />)}<Fragment set:html={"-->"} /><p id="d"></p><p id="d"></p>`);
		expect(looped.diagnostics).toEqual([]);
		expect(
			looped.bindings.map((b) => [b.propName, idOf(b), b.isNullable]),
		).toEqual([["d", "d", true]]);
		// What leaves other elements open each time it renders leaves the browser, after it renders
		// any number of times, where the build does not decide.
		const growing = await parse(`---
const f = (x) => x;
---
<div>{f(<Fragment set:html={"</div><span><div>"} />) && <b></b>}</div><output id="after"></output><i id="d"></i><i id="d"></i>`);
		expect(growing.diagnostics).toEqual([]);
		expect(
			growing.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			[
				"after",
				[dom("output"), dom("output", "svg"), dom("output", "mathml")],
				true,
			],
			["d", [dom("i")], true],
		]);
	});

	test("HTML the build does not decide may leave markup unfinished: what follows it is nullable, typed in each namespace the browser may make it in, and renders no id twice for certain", async () => {
		const sources = [
			`<Fragment set:html={html} />`,
			`<div set:html={html}></div>`,
			`<script define:vars={{ label }}></script>`,
			`{content}`,
			`{f()}`,
			`{label || "none"}`,
			`<slot />`,
			// What it renders of a prop is not known.
			`<Card label={label} />`,
		];
		for (const source of sources) {
			const parsed = await parse(
				`---
import Card from "./Card.astro";
const { html, content, label } = Astro.props;
---
<p id="before"></p>${source}<button id="after"></button><i id="d"></i><i id="d"></i>`,
				{ "Card.astro": `<b></b>{Astro.props.label}` },
			);
			expect(parsed.diagnostics, source).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([
				["before", [dom("p")], false],
				[
					"after",
					[dom("button"), dom("button", "svg"), dom("button", "mathml")],
					true,
				],
				// `<i>` ends SVG and MathML.
				["d", [dom("i")], true],
			]);
		}
		// A falsy value `&&` renders, a custom element or a Fragment whose attributes are not
		// known, which Astro escapes, are not HTML not known.
		const decided = await parse(`---
const { show, kind } = Astro.props;
---
{show && <i></i>}<my-el id="custom" data-kind={kind}></my-el><Fragment data-kind={kind}><b id="in-fragment"></b></Fragment><p id="d"></p><p id="d"></p>`);
		expect(decided.diagnostics).toEqual([
			{
				line: 4,
				message:
					'`id="d"` on <p> repeats the id of <p> on line 4: both always render, and an id must be unique.',
			},
		]);
		expect(
			decided.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["custom", [dom("my-el")], false],
			["inFragment", [dom("b")], false],
			["d", [dom("p")], false],
		]);
	});

	test("markup a test in a `<Fragment>` is passed is known, what Astro's runtime renders of the request included", async () => {
		// Each is rendered by a function of the runtime that is passed the request.
		for (const markup of [
			`<b></b>`,
			`<Tag></Tag>`,
			`<script>const a = 1;</script>`,
			`<b transition:name="a"></b>`,
			`<template></template>`,
		]) {
			const parsed = await parse(`---
const { f } = Astro.props;
const Tag = "section";
---
<Fragment>{f(${markup}) && <i></i>}</Fragment><a id="after"></a>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				markup,
			).toEqual([["after", [dom("a")], false]]);
		}
	});
});

describe("JSON `set:html` renders of a value not known", () => {
	/** The element after it, as `[name, types, nullable]`, by the frontmatter and the source. */
	const following = async (frontmatter: string, source: string) => {
		const parsed = await parse(
			`---
const d = await (await fetch("x")).json();
const { esc, items } = Astro.props;
${frontmatter}
---
${source}<button id="after"></button>`,
			{
				"json.ts": `export default { stringify: (d) => d };
export const scriptJson = (d) => d;`,
			},
		);
		expect(parsed.diagnostics, source).toEqual([]);
		return parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]);
	};
	const script = (json: string) =>
		`<script type="application/json" set:html={${json}} />`;
	const REQUIRED = [["after", [dom("button")], false]];
	const NULLABLE = [
		[
			"after",
			[dom("button"), dom("button", "svg"), dom("button", "mathml")],
			true,
		],
	];
	const SAFE = String.raw`JSON.stringify(d).replaceAll("<", "\\u003c")`;

	test("is text where no `<` is left in it: what follows it stays required, typed in its own namespace", async () => {
		for (const json of [
			SAFE,
			String.raw`JSON.stringify(d).replace(/</g, "\\u003c")`,
			'JSON.stringify(d).replace(/[<>&]/g, "")',
			String.raw`(JSON.stringify(d as T) as string).replaceAll("<", "\\u003c")`,
			String.raw`JSON.stringify(await esc(d)).replaceAll("<", "\\u003c")`,
		]) {
			expect(await following("", script(json)), json).toEqual(REQUIRED);
			expect(
				await following(`const json = ${json};`, script("json")),
				`const ${json}`,
			).toEqual(REQUIRED);
		}
		for (const source of [
			`<div set:html={${SAFE}} />`,
			`<Fragment set:html={${SAFE}} />`,
		])
			expect(await following("", source), source).toEqual(REQUIRED);
	});

	test("is text where `scriptJson` of starbind/json writes it, by the name it is imported as", async () => {
		const IMPORT = 'import { scriptJson } from "starbind/json";';
		for (const [frontmatter, json] of [
			[IMPORT, "scriptJson(d)"],
			[IMPORT, "(scriptJson(await esc(d)) as string)"],
			[IMPORT, 'scriptJson("</script>")'],
			[`${IMPORT}\nconst json = scriptJson(d);`, "json"],
			['import { scriptJson as write } from "starbind/json";', "write(d)"],
		] as const)
			expect(await following(frontmatter, script(json)), json).toEqual(
				REQUIRED,
			);
		for (const [frontmatter, source] of [
			['import { scriptJson } from "./json.ts";', script("scriptJson(d)")],
			["const scriptJson = esc;", script("scriptJson(d)")],
			["", script("esc(d)")],
			[IMPORT, `{items.map((scriptJson) => ${script("scriptJson(d)")})}`],
			[IMPORT, script('scriptJson(d).replaceAll("u", "<")')],
			[`${IMPORT}\nconst write = scriptJson;`, script("write(d)")],
		] as const)
			expect(
				await following(frontmatter, source),
				`${frontmatter} ${source}`,
			).toEqual(NULLABLE);
	});

	test("is unknown HTML where one may be", async () => {
		for (const json of [
			"JSON.stringify(d)",
			String.raw`JSON.stringify(d).replace("<", "\\u003c")`,
			'JSON.stringify(d).replace(/</gy, "")',
			String.raw`JSON.stringify(d).replaceAll("</", "<\\/")`,
			'JSON.stringify(d).replaceAll("<", "$`")',
			`${SAFE}.replaceAll("u", "<")`,
			'JSON.stringify(d).replaceAll("<", esc)',
			"esc(d)",
			"String(d)",
		])
			expect(await following("", script(json)), json).toEqual(NULLABLE);
	});

	test("is found by the names JavaScript finds: a `const` of the frontmatter, where no function around declares it", async () => {
		const json = `const json = ${SAFE};`;
		for (const [frontmatter, source] of [
			[json, `{items.map((json) => ${script("json")})}`],
			["", `{items.map((JSON) => ${script(SAFE)})}`],
			[`let json = ${SAFE};`, script("json")],
			[`const { json } = { json: ${SAFE} };`, script("json")],
			["const JSON = esc;", script(SAFE)],
			[`import JSON from "./json.ts";`, script(SAFE)],
			["function JSON() {}", script(SAFE)],
			["const a = b;\nconst b = a;", script("a")],
		] as const)
			expect(
				await following(frontmatter, source),
				`${frontmatter} ${source}`,
			).toEqual(NULLABLE);
		// What a `const` of the frontmatter is written as names what the frontmatter declares. What
		// a function is passed may render: the `<button>` after the JSON in it is of HTML alone.
		const parsed = await parse(`---
const { d, items } = Astro.props;
const raw = JSON.stringify(d);
export const json = raw.replaceAll("<", "");
---
{items.map((raw, JSON) => <li>${script("json")}<button id="after"></button></li>)}`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([["after", [dom("button")], true]]);
	});

	test("is text a comment left unfinished before it may end in: what follows is nullable", async () => {
		expect(
			await following("", `<Fragment set:html="<!--" />${script(SAFE)}`),
		).toEqual(NULLABLE);
	});

	test("is not known where a test reads it: each way the test goes may render", async () => {
		for (const json of ["JSON.stringify(d)", SAFE])
			for (const test of [`${json}.length > 2`, `${json}.includes("x")`]) {
				const parsed = await parse(`---
const d = await (await fetch("x")).json();
---
{${test} ? <p id="some"></p> : <p id="none"></p>}`);
				expect(
					parsed.bindings.map((b) => [b.propName, b.isNullable]),
					test,
				).toEqual([
					["some", true],
					["none", true],
				]);
			}
	});
});

describe("a value not known that is text", () => {
	test("a value that can only be a primitive renders text, whatever it is: what follows it stays required, typed in its own namespace, and renders its ids for certain", async () => {
		const sources = [
			`<title>{String(label)}</title>`,
			`{\`\${label} items\`}`,
			`<p set:text={\`\${label}\`}></p>`,
			`{(label + 1)}`,
			`{label > 1}`,
			`{!label}`,
			`{typeof label}`,
			`{label++}`,
			`{[label + 1, String(label)]}`,
			`{[label, label.name].join()}`,
			`{[label].map((x) => x.name).filter(Boolean).join(", ")}`,
			`{label ? label + 1 : String(label)}`,
			`{label && String(label)}`,
			// What \`||\` and \`??\` render of it is the text.
			`{label + 1 || "none"}`,
			`{String(label) ?? 1}`,
			// Markup in it is not rendered: its text is, "[object Object]".
			`{String(label && <b id="in-text"></b>)}`,
		];
		for (const source of sources) {
			const parsed = await parse(`---
let { label } = Astro.props;
---
${source}<button id="after"></button><i id="d"></i><i id="d"></i>`);
			expect(
				parsed.diagnostics.map((d) => d.message),
				source,
			).toEqual([
				'`id="d"` on <i> repeats the id of <i> on line 4: both always render, and an id must be unique.',
			]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([
				["after", [dom("button")], false],
				["d", [dom("i")], false],
			]);
		}
	});

	test("a primitive not known is text only where it is rendered: code that reads it is not known", async () => {
		const parsed = await parse(`---
const { index } = Astro.props;
---
{[<i id="zero"></i>, <b id="one"></b>][\`\${index}\` || 1]}`);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["zero", true],
			["one", true],
		]);
	});

	test("a `String` the template declares is not JavaScript's: what it returns may be HTML", async () => {
		const own = "const String = (x) => x;";
		for (const [frontmatter, source] of [
			[own, `{String(<b id="b"></b>)}`],
			["", `{[1].map((String) => <u>{String(<b id="b"></b>)}</u>)}`],
		]) {
			const parsed = await parse(
				`---\n${frontmatter}\n---\n${source}<i id="after"></i>`,
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([
				["b", true],
				["after", true],
			]);
		}
		for (const frontmatter of [own, `export ${own}`]) {
			const parsed = await parse(
				`---\n${frontmatter}\n---\n{String(Astro.props.label)}<i id="after"></i>`,
			);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				frontmatter,
			).toEqual([["after", true]]);
		}
	});

	test("a primitive not known is text where the `{…}` writes it, and where it writes the name of a `const` bound to it", async () => {
		const parsed = await parse(`---
const full = \`\${Astro.props.title} | Site\`;
---
<title>{String(full)}</title><i id="text"></i>
<title>{full}</title><b id="after"></b>`);
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["text", false],
			["after", false],
		]);
	});

	describe("the name of a `const`", () => {
		const files = {
			"consts.ts": `export const SITE = "Site";
export const CONFIG = { site: "Site" } as const;
export const html = globalThis.process?.env.NOT_SET ?? {};`,
		};
		const bindingsOf = async (frontmatter: string, source: string) => {
			const parsed = await parse(
				`---
import { SITE, CONFIG, html } from "./consts.ts";
const { label, f } = Astro.props;
${frontmatter}
---
${source}`,
				files,
			);
			return parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]);
		};
		const HTML = [dom("button")];
		const ANY = [dom("button"), dom("button", "svg"), dom("button", "mathml")];

		test("is text where each value its code may give is a primitive: what follows stays required, typed in its own namespace", async () => {
			for (const frontmatter of [
				'const full = label + " | Site";',
				"const full = label + 1;",
				'const full = label + 1, other = "other";',
				"const full = String(label);",
				"let i = label;\nconst full = i++;",
				`const full = label ? \`\${label} | Site\` : "Site";`,
				`const name = \`\${label}\`;\nconst full = name;`,
				`const full = label ? \`\${label} | \${SITE}\` : SITE;`,
				`const full = label ? \`\${label}\` : CONFIG.site;`,
				`const full = label ? \`\${label}\` : undefined;`,
				`const full = label && \`\${label} | Site\`;`,
				`const full = \`\${label}\` || "none";`,
				`const full = \`\${await label} | Site\`;`,
				'const full = "Site " + (await f(label));',
				`const full = [label, "Site"].filter(Boolean).join(" | ");`,
				// Code that waits runs once, where it is: its name has the value.
				`const name = await Promise.resolve("a");\nconst full = label ? \`\${label}\` : name;`,
			])
				expect(
					await bindingsOf(frontmatter, `{full}<button id="after"></button>`),
					frontmatter,
				).toEqual([["after", HTML, false]]);
			for (const source of [
				"{(full)}",
				"{[full, 1]}",
				"{label ? full : 1}",
				'{full || "none"}',
				"<p set:text={full}></p>",
			])
				expect(
					await bindingsOf(
						`const full = label ? \`\${label} | \${SITE}\` : SITE;`,
						`${source}<button id="after"></button>`,
					),
					source,
				).toEqual([["after", HTML, false]]);
		});

		test("may have been given its value by code that changes the objects its `const` has so far", async () => {
			const parsed = await parse(`---
const words = "a b c".split(" "), full = Astro.props.on ? words.shift() : "", rest = words.join("-");
---
<p id={rest}></p>`);
			expect(ids(parsed)).toEqual([["rest", "{rest}"]]);
		});

		test("in a block is read by its code alone: whether the code returns by it is not known", async () => {
			for (const frontmatter of [
				`for (const old of ["a"]) { const isOld = label === old; if (isOld) return Astro.redirect("/new"); }`,
				`try { const slug = String(label); if (!slug) return Astro.redirect("/404"); } catch {}`,
				`{ const n = Number(label) + 1; if (n === 2) return Astro.redirect("/2"); }`,
			])
				expect(
					await bindingsOf(frontmatter, `<button id="after"></button>`),
					frontmatter,
				).toEqual([["after", HTML, true]]);
		});

		test("is looked for in what its tests choose, not in each way the tests in a call, an array or an object go", async () => {
			const classes = Array.from(
				{ length: 30 },
				(_, i) => `f.c${i} && "c${i}"`,
			);
			for (const list of [
				`f("btn", ${classes})`,
				`[${classes}].filter(Boolean).join(" ")`,
				`label ? [${classes}] : { list: [${classes}] }`,
			])
				expect(
					await bindingsOf(
						`const full = ${list};`,
						`<button id="after" class={full}></button>`,
					),
					list,
				).toEqual([["after", HTML, false]]);
		});

		test("is not where a value may be HTML, or is not known", async () => {
			for (const frontmatter of [
				"const full = label;",
				'const full = label || "Untitled";',
				`const full = label ? \`\${label}\` : html;`,
				`const full = label ? \`\${label}\` : /a/;`,
				`const full = label ? \`\${label}\` : f.join();`,
				// Read before it is bound, which throws.
				`const full = label ? \`\${label}\` : full;`,
				`let full = \`\${label}\`;\nif (f) full = label;`,
			])
				for (const source of ["{full}", '{full || "none"}'])
					expect(
						await bindingsOf(
							frontmatter,
							`${source}<button id="after"></button>`,
						),
						`${frontmatter} ${source}`,
					).toEqual([["after", ANY, true]]);
		});

		test("is the one JavaScript finds: that of the innermost function or block around the `{…}`", async () => {
			const item = `<li>{full}<button id="after"></button></li>`;
			const text = `const full = \`\${label}\`;`;
			for (const [frontmatter, source, types] of [
				[text, `{[1].map(() => ${item})}`, HTML],
				// One a function in the `{…}` declares is not looked into.
				["", `{[1].map((n) => { ${text} return ${item}; })}`, ANY],
				// A property is no name.
				[
					`const full = label ? \`\${label}\` : CONFIG.site;`,
					`{[1].map((site) => ${item})}`,
					HTML,
				],
				[text, `{[1].map((full) => ${item})}`, ANY],
				[text, `{[1].map(({ full }) => ${item})}`, ANY],
				[text, `{[1].map(() => { let full = f; return ${item}; })}`, ANY],
				[
					text,
					`{[1].map(() => { if (f) { var full = f; } return ${item}; })}`,
					ANY,
				],
				[text, `{[1].map(() => { function full() {} return ${item}; })}`, ANY],
				[text, `{[1].map(() => { class full {} return ${item}; })}`, ANY],
				[text, `{[1].map(function full() { return ${item}; })}`, ANY],
				[
					text,
					`{[1].map(() => { try { f(); } catch (full) { return ${item}; } })}`,
					ANY,
				],
				[
					text,
					`{[1].map(() => { for (const full of f) return ${item}; })}`,
					ANY,
				],
				// What it is bound to reads a name that is another's where the `{…}` is.
				[
					`const { name } = CONFIG;\nconst full = label ? \`\${label}\` : name;`,
					`{[1].map((name) => ${item})}`,
					HTML,
				],
			] as const)
				expect(await bindingsOf(frontmatter, source), source).toEqual([
					["after", types, true],
				]);
		});
	});

	test("text not known may finish a tag left unfinished before it, whichever way a test goes, or not: what follows is nullable; it finishes no element whose content is text", async () => {
		const text = "{String(Astro.props.label)}";
		for (const [source, isNullable] of [
			[`<Fragment set:html="<i title=" />${text}">`, true],
			[`{Astro.props.a ? <Fragment set:html="<" /> : null}${text}>`, true],
			[
				`<Fragment set:html="<textarea>" />${text}<Fragment set:html="</textarea>" />`,
				false,
			],
		] as const) {
			const parsed = await parse(`${source}<b id="after"></b>`);
			expect(
				parsed.bindings.map((b) => [b.propName, b.isNullable]),
				source,
			).toEqual([["after", isNullable]]);
		}
	});

	test("what is text for certain, and what may be HTML", async () => {
		for (const [source, isNullable] of [
			[`{items.map((i) => f(i)).join("")}`, true],
			[`{items.slice(1).join("")}`, true],
			[`{[a].at(0).join("")}`, true],
			[`{new String(b)}`, true],
			[`{(1, String(b))}`, false],
		] as const)
			expect(await bound(`${source}<b id="after"></b>`), source).toEqual([
				["after", isNullable],
			]);
		for (const [value, isNullable] of [
			["await Astro.props.load()", true],
			[`(await Astro.props.load()) || "none"`, true],
			[`\`\${await Astro.props.count()} items\``, false],
			[`\`\${Math.random()} items\``, false],
		] as const)
			expect(
				await bound(
					`{label}<b id="after"></b>`,
					`export const label = ${value};`,
				),
				value,
			).toEqual([["after", isNullable]]);
		// A tag left unfinished may end in it.
		expect(
			await bound(
				`<Fragment set:html="<i title=x" />{[a, b].join(" ")}<p id="x"></p>`,
			),
		).toEqual([["x", true]]);
	});
});

describe("is:raw", () => {
	test("Astro renders the markup as written, and the browser reads it as HTML", async () => {
		const parsed = await parse(`<div is:raw>
	<p id="raw-p">{a && <i id="raw-i"></i>}</p>
	<Card id="raw-card"></Card>
	<svg><circle id=raw-circle /><p id='raw-out'></p></svg>
	<textarea><b id="in-text"></b></textarea>
	<template><b id="in-template"></b></template>
	<template><svg><p id="breaks-out"></p></svg><b id="after-breakout"></b></template>
	<b id="raw-b" ID="ignored"></b><b id></b><b class="c" id="after-class"></b><b id=it's></b>
	<p id="--"></p>
	<script id="raw-script">var a = "<b id='in-script'>";</script><style id=raw-style><b id='in-style'></b></style>
</div>`);
		expect(parsed.diagnostics).toEqual([
			{
				message: '`id="--"` on <p> has no letter or digit to name it by.',
				line: 9,
			},
		]);
		expect(
			parsed.bindings.map((b) => [
				b.propName,
				b.tagNames,
				b.domTypes,
				b.isNullable,
			]),
		).toEqual([
			["rawP", ["p"], [dom("p")], false],
			["rawI", ["i"], [dom("i")], false],
			["rawCard", ["card"], [dom("card")], false],
			["rawCircle", ["circle"], [dom("circle", "svg")], false],
			["rawOut", ["p"], [dom("p")], false],
			["rawB", ["b"], [dom("b")], false],
			["afterClass", ["b"], [dom("b")], false],
			["itS", ["b"], [dom("b")], false],
			["rawScript", ["script"], [dom("script")], false],
			["rawStyle", ["style"], [dom("style")], false],
		]);
	});

	test("an element left open closes as the browser closes it", async () => {
		const parsed = await parse(
			`<div is:raw><svg><g></div><circle id="after"></circle><div is:raw />`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["after", [dom("circle")]],
		]);
	});

	test("in a `<Fragment is:raw>`, after text, a line end of any kind, or a character the compiler escapes, an element is where its source writes it", async () => {
		const parsed = await parse(
			'<Fragment is:raw>`text` <p id="a"></p>\n<i id="a"></i></Fragment>\r\n<div is:raw>\r\n<b id="b"></b>\r<s id="b"></s></div>',
		);
		expect(parsed.diagnostics).toEqual([
			{
				message:
					'`id="a"` on <i> repeats the id of <p> on line 1: both always render, and an id must be unique.',
				line: 2,
			},
			{
				message:
					'`id="b"` on <s> repeats the id of <b> on line 4: both always render, and an id must be unique.',
				line: 5,
			},
		]);
	});

	test("void elements, and SVG and MathML elements written self-closing, close as they open", async () => {
		const parsed = await parse(
			`<div is:raw><svg><foreignObject><img></foreignObject><circle id="after-void"></circle></svg><svg/><circle id="after-svg"></circle><svg><foreignObject/><circle id="after-foreign-object"></circle></svg></div>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["afterVoid", [dom("circle", "svg")]],
			["afterSvg", [dom("circle")]],
			["afterForeignObject", [dom("circle", "svg")]],
		]);
	});

	test("an end tag with no HTML element of its name open after the nearest HTML element is ignored", async () => {
		const parsed = await parse(
			`<div is:raw><svg><g><foreignObject><p></g><a id="after-g"></a></p></foreignObject></g></svg><svg><a><foreignObject><p></a><circle id="after-a"></circle></p></foreignObject></a></svg></div>`,
		);
		expect(parsed.bindings.map((b) => [b.propName, b.domTypes])).toEqual([
			["afterG", [dom("a")]],
			["afterA", [dom("circle")]],
		]);
	});

	test("`<![CDATA[` starts a comment up to `>` where no element is open", async () => {
		expect(
			await bound(
				`<Fragment set:html="<![CDATA[a><textarea>]]>" /><p id="p"></p>`,
			),
		).toEqual([]);
	});

	test("a CDATA section is skipped in SVG and MathML; in HTML, `<![CDATA[` starts a comment up to `>`", async () => {
		const parsed = await parse(
			`<div is:raw><p><svg><![CDATA[a>b<i id="in-cdata"></i>]]></svg></p><![CDATA[a>b<i id="after-comment"></i>]]></div>`,
		);
		expect(parsed.bindings.map((b) => b.propName)).toEqual(["afterComment"]);
	});

	test("ids in markup read in more than one way are in the order of the template", async () => {
		const parsed = await parse(
			`<svg>{c ? <p></p> : <g></g>}<g is:raw><textarea><b id="in-textarea"></b></textarea><b id="after-textarea"></b></g></svg>`,
		);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["inTextarea", [dom("b")], true],
			["afterTextarea", [dom("b")], false],
		]);
	});

	test("markup in conditional content, or that the browser reads only when SVG is open, is nullable", async () => {
		const parsed = await parse(`<div>
	{c && <div is:raw><p id="conditional"></p></div>}
	<svg>{c && <p></p>}<g is:raw><textarea><b id="breaks-out"></b></textarea></g></svg>
</div>
<Card is:raw><p id="slotted"></p></Card>`);
		expect(
			parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
		).toEqual([
			["conditional", [dom("p")], true],
			["breaksOut", [dom("b")], true],
			["slotted", [dom("p")], true],
		]);
	});

	test("markup that leaves an element open each time it renders ends", async () => {
		const parsed = await parse(
			`{xs.map(() => <div is:raw><div></div>)}<p id="after"></p>`,
		);
		// After the value of `xs.map(…)`, not known.
		expect(parsed.bindings.map((b) => [b.propName, b.isNullable])).toEqual([
			["after", true],
		]);
	});
});

describe("a `<template>`, whose content is not in the document", () => {
	/** What a template binds: each name, its types, and whether it is nullable. */
	const read = async (source: string) =>
		(await parse(source)).bindings.map((b) => [
			b.propName,
			b.domTypes,
			b.isNullable,
		]);
	const any = (tag: string) => [dom(tag), dom(tag, "svg"), dom(tag, "mathml")];

	test("leaves what follows it as if it were not there, whatever known it holds", async () => {
		const sources = [
			`<template></template>`,
			`<template><template><a id="in"></a></template><a id="in"></a></template>`,
			`<template>{String(label)}</template>`,
			`<template set:html={"<a id='in'></a>"} />`,
			`<template is:raw>{a}<a id="in"></a></template>`,
			`{label && <template></template>}`,
			`{label ? <template></template> : <template><a id="in"></a></template>}`,
			`{label(<template><a id="in"></a></template>) && <template></template>}`,
			`<Tag><template></template></Tag>`,
			`<Template><a id="in"></a></Template>`,
			`<svg><foreignObject><template><a id="in"></a></template></foreignObject></svg>`,
		];
		for (const source of sources) {
			const parsed = await parse(`---
const { label } = Astro.props;
const Tag = "section";
const Template = "template";
---
${source}<a id="after"></a><i id="d"></i><i id="d"></i>`);
			expect(parsed.diagnostics, source).toEqual([
				{
					line: 6,
					message:
						'`id="d"` on <i> repeats the id of <i> on line 6: both always render, and an id must be unique.',
				},
			]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([
				["after", [dom("a")], false],
				["d", [dom("i")], false],
			]);
		}
	});

	test("in SVG is an element like any other", async () => {
		expect(
			await read(
				`<svg><template id="t"><a id="in"></a></template><a id="after"></a></svg><a id="outside"></a>`,
			),
		).toEqual([
			["t", [dom("template", "svg")], false],
			["in", [dom("a", "svg")], false],
			["after", [dom("a", "svg")], false],
			["outside", [dom("a")], false],
		]);
	});

	test("with HTML not known in it, or in such HTML, leaves what follows it as that HTML does", async () => {
		const sources = [
			`<template>{html}</template>`,
			`<template set:html={html} />`,
			`<template><slot /></template>`,
			`{html.map(() => <template></template>)}`,
		];
		for (const source of sources) {
			const parsed = await parse(`---
const { html } = Astro.props;
---
${source}<a id="after"></a><i id="d"></i><i id="d"></i>`);
			expect(parsed.diagnostics, source).toEqual([]);
			expect(
				parsed.bindings.map((b) => [b.propName, b.domTypes, b.isNullable]),
				source,
			).toEqual([
				["after", any("a"), true],
				// `<i>` ends SVG and MathML.
				["d", [dom("i")], true],
			]);
		}
	});

	test("closes with all that opens in it", async () => {
		for (const open of [`<div><p>`, `<svg><g>`])
			expect(
				await read(
					`<template><Fragment set:html={${JSON.stringify(open)}} /></template><a id="after"></a>`,
				),
				open,
			).toEqual([["after", [dom("a")], false]]);
	});

	test("closed by known HTML in it leaves what follows where that HTML leaves the browser", async () => {
		for (const [html, ns] of [
			["</template>", "html"],
			["</template><template>", "html"],
			["</template><svg>", "svg"],
		] as const)
			expect(
				await read(
					`<template><Fragment set:html="${html}" /></template><a id="after"></a>`,
				),
				html,
			).toEqual([["after", [dom("a", ns)], false]]);
	});

	test("goes on after its end tag where that is text or in a comment", async () => {
		for (const [open, close] of [
			["<textarea>", "</textarea></template>"],
			["<!--", "--></template>"],
		])
			expect(
				await read(
					`<template><Fragment set:html={${JSON.stringify(open)}} /></template><a id="in"></a><Fragment set:html={${JSON.stringify(close)}} /><a id="after"></a>`,
				),
				open,
			).toEqual([["after", [dom("a")], false]]);
	});
});

describe("markup left unfinished, or closed, each time a loop renders", () => {
	const loop = (html: string) =>
		`{f(<Fragment set:html={${JSON.stringify(html)}} />) && <b></b>}`;

	test("leaves the browser where it is known, where each time leaves it so", async () => {
		for (const source of [
			`<div>${loop("<section>")}</div>`,
			`<div><div><div>${loop("</div>")}</div></div></div>`,
			`{a ? <Fragment set:html="<section>" /> : <Fragment set:html="<div>" />}${loop("<section>")}`,
			`{a ? <Fragment set:html="<div><div><div>" /> : <Fragment set:html="<section>" />}${loop("</div>")}`,
			// Each time it opens the <textarea>, or closes the one opened before.
			`<div>${loop(`<img title="</textarea><img title='"><textarea>'>`)}<Fragment set:html="</textarea>" /></div>`,
		]) {
			const { bindings } = await parse(`${source}<output id="after"></output>`);
			expect(
				bindings.map((x) => [x.propName, x.domTypes, x.isNullable]),
				source,
			).toEqual([["after", [dom("output")], false]]);
		}
	});

	test("leaves what follows nullable, where it differs with the times it renders", async () => {
		expect(
			await bound(
				`${loop("--><section><!--")}<Fragment set:html={"-->"} /><output id="after"></output>`,
			),
		).toEqual([["after", true]]);
	});
});
