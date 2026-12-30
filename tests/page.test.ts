import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import { adapter, type Project, project, unhandled } from "./project.ts";

const astro = await project();
afterAll(() => astro.close());

/**
 * The diagnostics of the page `page.astro` among `files`, which import one another by their
 * names, each `line: message`.
 */
const check = (files: Record<string, string>) => astro.page(files);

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
	test("a spread of a readonly object passes its properties; a mutable one, any", async () => {
		const C = `---
const { id = "d" } = Astro.props;
---
<p id={id}></p>`;
		expect(
			await check({
				"C.astro": C,
				"page.astro": `---
import C from "./C.astro";
const DEFAULTS = { id: "x" } as const;
---
<C {...DEFAULTS} />
<b id="x"></b>`,
			}),
		).toEqual([twice("x", "p", "C.astro:4", "C", 5)]);
		expect(
			await check({
				"C.astro": C,
				"page.astro": `---
import C from "./C.astro";
const DEFAULTS = { id: "x" };
---
<C {...DEFAULTS} />
<b id="x"></b>
<b id="d"></b>`,
			}),
		).toEqual([]);
	});

	test("an object or array that may change passes known only as itself, beside a prop not known as well: the component renders, and what it reads of it is not known", async () => {
		expect(
			await check({
				"C.astro": `<p id="x"></p><p id={Astro.props.opts.id}></p><p id={Astro.props.links[0].id}></p>`,
				"page.astro": `---
import C from "./C.astro";
const LINKS = [{ id: "y" }];
const OPTS = { id: "y" };
---
<C links={LINKS} opts={OPTS} other={Astro.props.other} />
<b id="x"></b><b id="y"></b>`,
			}),
		).toEqual([twice("x", "p", "C.astro:1", "C", 6)]);
	});

	test("a prop or a spread the page awaits is not known, as any other: the component renders", async () => {
		const C = `<p id="x"></p><p id={Astro.props.id}></p><slot />`;
		for (const given of [`id={await load()}`, `id="z" {...await load()}`])
			expect(
				await check({
					"C.astro": C,
					"page.astro": `---
import C from "./C.astro";
---
<C ${given}><i id="y"></i></C>
<b id="x"></b><b id="y"></b><b id="z"></b>`,
				}),
				given,
			).toEqual([
				twice("x", "p", "C.astro:1", "C", 4),
				`5: id "y" renders twice on this page: <i> on line 4, and <b> on line 5.`,
			]);
		// What a function awaits is not what the page does.
		expect(
			await check({
				"C.astro": `{Astro.props.load && <p id="x"></p>}`,
				"page.astro": `---
import C from "./C.astro";
---
<C load={async () => await load()} />
<b id="x"></b>`,
			}),
		).toEqual([twice("x", "p", "C.astro:1", "C", 4)]);
	});

	test("a component whose frontmatter returns in its frame renders no template; one that does not, its template", async () => {
		const C = `---
if (!Astro.props.ok) return Astro.redirect("/");
---
<p id="x"></p>`;
		const page = (ok: boolean) => `---
import C from "./C.astro";
---
<C ok={${ok}} />
<b id="x"></b>`;
		expect(await check({ "C.astro": C, "page.astro": page(false) })).toEqual(
			[],
		);
		expect(await check({ "C.astro": C, "page.astro": page(true) })).toEqual([
			twice("x", "p", "C.astro:4", "C", 4),
		]);
	});

	test("after a CR alone in an attribute's value, which Astro's compiler maps a line late, a component's tag is where the page writes it", async () => {
		// A CR alone ends a line, as the compiler and editors count lines.
		expect(
			await check({
				"C.astro": `<p id={Astro.props.id}></p>`,
				"page.astro": `---
import C from "./C.astro";
const N = 1;
---
<p title="a\rb"></p>
<C id={\`x-\${N}\`} />
<b id="x-1"></b>`,
			}),
		).toEqual([twice("x-1", "p", "C.astro:1", "C", 7)]);
	});

	test("an object, an array and a number pass as they are, also through the names the component destructures, and an id is made of them as JavaScript makes it", async () => {
		expect(
			await check({
				"C.astro": `---
const { opts, list } = Astro.props;
---
<p id={opts.id}></p><p id={list[1]}></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C opts={{ id: "o" }} list={["a", "l"]} />
<b id="o"></b><b id="l"></b>`,
			}),
		).toEqual([
			twice("o", "p", "C.astro:4", "C", 4),
			twice("l", "p", "C.astro:4", "C", 4),
		]);
		expect(
			await check({
				"C.astro": `<p id={Astro.props.opts.id}></p><p id={Astro.props.list[1]}></p><p id={\`n-\${Astro.props.n * 2}\`}></p>`,
				"page.astro": `---
import C from "./C.astro";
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

	test("a prop or a default not known leaves the other names the component destructures with it known, wherever it is, and so does what `Astro` has of the request; also through a name for the props", async () => {
		expect(
			await check({
				"C.astro": `---
const { label = t("label"), side, post: { slug }, id, hint = \`\${id}-hint\`, opts: { size, ...rest } } = Astro.props;
const { url, props: { id: again }, request: { headers } } = Astro;
const props = Astro.props;
---
<p id={id}></p><p id={hint}></p><p id={\`\${size}-\${rest.kind}\`}></p><p id={\`again-\${again}\`}></p><p id={\`props-\${props.id}\`}></p><i id={slug}></i><i id={side}></i>`,
				"page.astro": `---
import C from "./C.astro";
const POST = { slug: "slug" };
---
<C id="id" side={Astro.props.side} post={POST} opts={{ size: "lg", kind: "a" }} />
<b id="id"></b><b id="id-hint"></b><b id="lg-a"></b><b id="again-id"></b><b id="props-id"></b><b id="slug"></b>`,
			}),
		).toEqual([
			twice("id", "p", "C.astro:6", "C", 5),
			twice("id-hint", "p", "C.astro:6", "C", 5),
			twice("lg-a", "p", "C.astro:6", "C", 5),
			twice("again-id", "p", "C.astro:6", "C", 5),
			twice("props-id", "p", "C.astro:6", "C", 5),
		]);
	});

	test("what a pattern iterates, copies or awaits that is not known leaves the names after it known", async () => {
		for (const [pattern, taken] of [
			["list: [first]", "first"],
			["list: [, ...others]", "others[0]"],
			["list: { ...others }", "others.id"],
			["list: { first, ...others }", "others.id"],
			[`posts = await getCollection("blog")`, "posts"],
			[`posts = (await getCollection("blog")).length`, "posts"],
		])
			expect(
				await check({
					"C.astro": `---
const { ${pattern}, id, ...rest } = Astro.props;
---
<p id={id}></p><p id={rest.kind}></p><i id={${taken}}></i>`,
					"page.astro": `---
import C from "./C.astro";
---
<C id="id" kind="kind" list={Astro.props.list} />
<b id="id"></b><b id="kind"></b><b id="undefined"></b>`,
				}),
				pattern,
			).toEqual([
				twice("id", "p", "C.astro:4", "C", 4),
				twice("kind", "p", "C.astro:4", "C", 4),
			]);
		// An object that may change is known only as an object.
		for (const pattern of [
			"range: [from, to]",
			"range: [from, ...to]",
			"image: { src, ...to }",
		])
			expect(
				await check({
					"C.astro": `---
const { ${pattern}, id = "id" } = Astro.props;
---
<p id={id}></p><i id={to}></i>`,
					"page.astro": `---
import C from "./C.astro";
const RANGE = ["from", "to"];
const IMAGE = { src: "src", alt: "alt" };
---
<C range={RANGE} image={IMAGE} />
<b id="id"></b><b id="to"></b>`,
				}),
				pattern,
			).toEqual([twice("id", "p", "C.astro:4", "C", 6)]);
	});

	test("a prop not known that the component's pattern takes is not in the rest, which is known; one in the rest leaves it not known", async () => {
		expect(
			await check({
				"C.astro": `---
const { class: name, ["data-n"]: n, ...rest } = Astro.props;
---
<p class={name} {...rest}></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C id="a" class={Astro.props.class} data-n={Astro.props.n} />
<b id="a"></b>
<C id="b" title={Astro.props.title} />
<b id="b"></b>`,
			}),
		).toEqual([twice("a", "p", "C.astro:4", "C", 4)]);
	});

	test("what a component takes out of what it is passed as it destructures, it takes once", async () => {
		expect(
			await check({
				"C.astro": `---
const { items } = Astro.props;
const { id, label = t("untitled") } = items.shift();
let open: boolean, skipped = items.shift();
const { id: next } = items.shift();
---
<p id={id}></p><p id={next}></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C items={[{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }]} />
<b id="a"></b><b id="b"></b><b id="c"></b><b id="d"></b>`,
			}),
		).toEqual([
			twice("a", "p", "C.astro:7", "C", 4),
			twice("c", "p", "C.astro:7", "C", 4),
		]);
	});

	test("markup passed as a prop renders where the component renders the prop, in the frame it is written in, and may render where a function not known is given it; markup not in `{…}` passes the string `[JSX]`", async () => {
		expect(
			await check({
				"J.astro": `<p id={Astro.props.raw}></p>`,
				"page.astro": `---
import J from "./J.astro";
---
<J raw=<i /> />
<b id="[JSX]"></b>`,
			}),
		).toEqual([twice("[JSX]", "p", "J.astro:1", "J", 4)]);
		expect(
			await check({
				"C.astro": `<div>{Astro.props.side}</div>`,
				"Unused.astro": `<div></div>`,
				"Called.astro": `<div>{f(Astro.props.side)}</div>`,
				"page.astro": `---
import C from "./C.astro";
import Unused from "./Unused.astro";
import Called from "./Called.astro";
const ON = true;
---
<C side={<i id="z"></i>} />
<b id="z"></b>
<C side={ON ? <i id="m"></i> : null} />
<b id="m"></b>
<Unused side={<i id="u"></i>} />
<b id="u"></b>
<Called side={<i id="f"></i>} />
<b id="f"></b>`,
			}),
		).toEqual([
			`8: id "z" renders twice on this page: <i> on line 7, and <b> on line 8.`,
			`10: id "m" renders twice on this page: <i> on line 9, and <b> on line 10.`,
		]);
	});

	test("a spread of a string passes its characters, of an array its items, of `null` nothing; the rest of props that may be any is not known", async () => {
		expect(
			await check({
				"C.astro": `---
const { id = "d" } = Astro.props;
---
<p id={id}></p><p id={\`c-\${Astro.props[0]}\${Astro.props[1]}\`}></p>`,
				"D.astro": `---
import C from "./C.astro";
const { id, ...rest } = Astro.props;
---
<C {...rest} /><i id={rest.id ?? "omitted"}></i>`,
				"page.astro": `---
import C from "./C.astro";
import D from "./D.astro";
---
<C {..."ab"} id="s" {...null} />
<C {...["x", "y"]} id="a" />
<D {...Astro.props} />
<b id="c-ab"></b><b id="c-xy"></b><b id="d"></b><b id="omitted"></b>`,
			}),
		).toEqual([
			`8: id "c-ab" renders twice on this page: <p> at C.astro:4 through <C> on line 5, and <b> on line 8.`,
			`8: id "c-xy" renders twice on this page: <p> at C.astro:4 through <C> on line 6, and <b> on line 8.`,
		]);
	});

	test("HTML not known is taken to leave nothing open: what follows it is counted, in the page and in its components, but where markup before it is unfinished", async () => {
		expect(
			await check({
				"Layout.astro": `<title>{Astro.props.title}</title><Fragment set:html={f()} /><slot /><p id="footer"></p>`,
				"page.astro": `---
import Layout from "./Layout.astro";
const { title, posts } = Astro.props;
---
<Layout title={title}>
	<h1 id="title">{title}</h1>
	<ul>{posts.map((post) => <li id="post">{post.title}</li>)}</ul>
	<b id="title"></b>
	<b id="footer"></b>
</Layout>`,
			}),
		).toEqual([
			`8: id "title" renders twice on this page: <h1> on line 6, and <b> on line 8.`,
			`5: id "footer" renders twice on this page: <b> on line 9, and <p> at Layout.astro:1 through <Layout> on line 5.`,
		]);
		expect(
			await check({
				"page.astro": `<Fragment set:html={"<!--"} />{Astro.props.html}<p id="x"></p><b id="x"></b>`,
			}),
		).toEqual([]);
	});

	test("what a function not known returns may be any HTML, markup passed as a prop included: what follows it is counted", async () => {
		expect(
			await check({
				"Once.astro": `<b id="once"></b>`,
				"Called.astro": `---
import Once from "./Once.astro";
const { side } = Astro.props;
---
<Once /><Once />{f(side)}<Once /><Once />`,
				"page.astro": `---
import Called from "./Called.astro";
---
<Called side={<i></i>} />`,
			}),
		).toEqual(
			Array(3).fill(
				`4: id "once" renders twice on this page: <b> at Once.astro:1 through <Called> on line 4, and <b> at Once.astro:1 through <Called> on line 4.`,
			),
		);
	});

	test("a component's `.map` of what the page passes renders HTML not known: a comment it leaves open is not seen", async () => {
		expect(
			await check({
				"C.astro": `<ul>{Astro.props.items.map((i) => <li>{i}</li>)}</ul><p id="x"></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C items={[<Fragment set:html={"<!--"} />]} /><C items={[]} />`,
			}),
		).toEqual([
			`4: id "x" renders twice on this page: <p> at C.astro:1 through <C> on line 4, and <p> at C.astro:1 through <C> on line 4.`,
		]);
	});

	test("a component's `<form>` that the page's keeps the browser from making has no id that another repeats", async () => {
		expect(
			await check({
				"C.astro": `<form id="f"></form>`,
				"page.astro": `---
import C from "./C.astro";
---
<form><C /></form>
<b id="f"></b>`,
			}),
		).toEqual([]);
	});

	test("components in one `{…}` render as if written in its place, each with its props", async () => {
		expect(
			await check({
				"C.astro": `<b id={Astro.props.id}></b>`,
				"page.astro": `---
import C from "./C.astro";
---
{true && <><C id="x" /><C id="x" /><C id="y" /></>}`,
			}),
		).toEqual([
			`4: id "x" renders twice on this page: <b> at C.astro:1 through <C> on line 4, and <b> at C.astro:1 through <C> on line 4.`,
		]);
	});

	test("after a spread that may be any, whether a prop is there is known only for one passed after it, by `in` and `Object.hasOwn` alike", async () => {
		expect(
			await check({
				"C.astro": `{"a" in Astro.props && <p id="in-a"></p>}{"z" in Astro.props && <p id="in-z"></p>}{Object.hasOwn(Astro.props, "a") && <p id="own-a"></p>}{Object.hasOwn(Astro.props, "z") && <p id="own-z"></p>}`,
				"page.astro": `---
import C from "./C.astro";
---
<C {...Astro.props} a="1" />
<b id="in-a"></b><b id="in-z"></b><b id="own-a"></b><b id="own-z"></b>`,
			}),
		).toEqual([
			twice("in-a", "p", "C.astro:1", "C", 4),
			twice("own-a", "p", "C.astro:1", "C", 4),
		]);
	});

	test("a ternary renders one branch: an id both branches render always renders, once", async () => {
		expect(
			await check({
				"C.astro": `{Astro.props.a ? <p id="t"></p> : <i id="t"></i>}
{Astro.props.a ? <p id="half"></p> : null}`,
				"page.astro": `---
import C from "./C.astro";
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

	test("a test of the props passed picks its branch, in attribute values and prop defaults as well", async () => {
		expect(
			await check({
				"C.astro": `---
const ON = true;
const { show = ON, label } = Astro.props;
---
{show && <p id="d"></p>}
{label || <span id="no-label"></span>}
{label ?? <span id="nullish"></span>}
{Astro.props.kind === "big" ? <h1 id="big"></h1> : <h2 id="small"></h2>}
{!Astro.props.hide && <em id="shown"></em>}`,
				"page.astro": `---
import C from "./C.astro";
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

	test("a prop a test not known decides is not known, however many a tag passes; markup one decides renders each way", async () => {
		// Each way of twelve tests together would be 4096 ways to render the component.
		const props = Array.from(
			{ length: 12 },
			(_, i) => `p${i}={Astro.props.a${i} ? "x" : "y"}`,
		);
		expect(
			await check({
				"C.astro": `{Astro.props.p0 === "x" ? <p id="x"></p> : <p id="y"></p>}
{Astro.props.p1 === "z" && <p id="z"></p>}
{Astro.props.side}<p id={Astro.props.known}></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C ${props.join(" ")} side={Astro.props.b ? <i id="side"></i> : <s id="side"></s>} known="k" />
<b id="x"></b><b id="y"></b><b id="z"></b><b id="side"></b><b id="k"></b>`,
			}),
		).toEqual([
			`5: id "side" renders twice on this page: <i> on line 4, and <b> on line 5.`,
			twice("k", "p", "C.astro:3", "C", 4),
		]);
		for (const attribute of [
			`side={Astro.props.b && <i id="side"></i>}`,
			`side={Astro.props.b ? Astro.props.c && <i id="side"></i> : null}`,
			`{...(Astro.props.b && { side: "text" })}`,
		])
			expect(
				await check({
					"C.astro": `<p id="own"></p>{Astro.props.side}<p id={Astro.props.known}></p>`,
					"page.astro": `---
import C from "./C.astro";
---
<C ${attribute} known="k" />
<b id="own"></b><b id="side"></b><b id="k"></b>`,
				}),
			).toEqual([
				twice("own", "p", "C.astro:1", "C", 4),
				twice("k", "p", "C.astro:1", "C", 4),
			]);
	});
});

describe("slots", () => {
	const C = `<slot><p id="f"></p></slot><slot name="x" />`;

	test("a slot's fallback renders when nothing fills it: white space, a comment and `{}` fill none", async () => {
		expect(
			await check({
				"C.astro": C,
				"page.astro": `---
import C from "./C.astro";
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
			`9: id "f" renders twice on this page: <p> at C.astro:1 through <C> on line 4, and <p> at C.astro:1 through <C> on line 9.`,
			// The page's own check does not read <C>'s HTML: it renders the <b>s after it for
			// certain only here.
			`10: id "f" renders twice on this page: <p> at C.astro:1 through <C> on line 4, and <b> on line 10.`,
		]);
	});

	test("what fills it replaces the fallback; a slot named by a constant expression is that slot", async () => {
		expect(
			await check({
				"C.astro": C,
				"page.astro": `---
import C from "./C.astro";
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

	test("a slot named at run time, or by a value whose text is not known, may fill any slot, and leaves every fallback, and whether a slot is passed, not certain", async () => {
		expect(
			await check({
				"C.astro": `${C}{Astro.slots.has("x") && <p id="h"></p>}`,
				"page.astro": `---
import C from "./C.astro";
---
<C><i id="n" slot={Astro.props.where}></i></C>
<C><i id="n" slot={C}></i></C>
<b id="n"></b>
<b id="f"></b>
<b id="h"></b>`,
			}),
		).toEqual([]);
	});

	test("what renders any number of times, `.map` included, renders nothing certain; what a component's children render, visited for each way the browser may parse them, counts once", async () => {
		expect(
			await check({
				"Box.astro": `<slot />`,
				"C.astro": `---
import Box from "./Box.astro";
---
<svg><Box>{Astro.props.c && <p></p>}<slot><i id="fb"></i></slot></Box></svg>
{Astro.props.items.map(() => <slot><p id="m"></p></slot>)}`,
				"page.astro": `---
import C from "./C.astro";
import Box from "./Box.astro";
---
<b id="fb"></b>
<C c={Astro.props.c} />
{Astro.props.xs.map(() => <Box><i id="k"></i></Box>)}
<Box is:raw />
<b id="m"></b><b id="k"></b>`,
			}),
		).toEqual([
			`6: id "fb" renders twice on this page: <b> on line 5, and <i> at C.astro:4 through <C> on line 6.`,
		]);
	});

	test("an element in `{…}` passes the slot its `slot` names, as the compiler passes it: one element passes its slot, a ternary or `&&` the slots of the side its test takes, several are merged, an array's are collected", async () => {
		const L = `<slot name="a" /><slot name="b" /><slot><i id="fallback"></i></slot>`;
		expect(
			await check({
				"L.astro": L,
				"page.astro": `---
import L from "./L.astro";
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
			await check({
				"L.astro": `<slot />`,
				"page.astro": `---
import L from "./L.astro";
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
		const slots = {
			a: `<slot name="a"><i id="fa"></i></slot>`,
			b: `<slot name="b"><i id="fb"></i></slot>`,
			default: `<slot><i id="fd"></i></slot>`,
		};
		const ids = `<b id="fa"></b><b id="fb"></b><b id="fd"></b><b id="pa"></b><b id="pb"></b><b id="pd"></b>`;
		/**
		 * The ids rendered twice when the page passes `children` to a component with slots `a`, `b`
		 * and the default one, each with a fallback (`fa`, `fb`, `fd`), and renders each id after
		 * it: those its fallbacks and the children render for certain. With `order`, the slots are
		 * in that order and the ids before the component: what follows HTML not known passed to a
		 * slot renders nothing certain.
		 */
		const twiceWith = async (
			children: string,
			order?: (keyof typeof slots)[],
		) =>
			(
				await check({
					"Lay.astro": (order ?? ["a", "b", "default"])
						.map((name) => slots[name])
						.join(""),
					"page.astro": `---
import Lay from "./Lay.astro";
const ON = true;
const OFF = false;
const K = { i: "a" } as const;
const N = "a";
const OBJ = { a: () => "" } as const;
const ITEMS = ["a"] as const;
---
${order ? `${ids}\n` : ""}<Lay>${children}</Lay>${order ? "" : `\n${ids}`}`,
				})
			).map((m) => (/id "([^"]+)"/.exec(m) as RegExpExecArray)[1]);

		test("several elements are merged: each side its test takes passes the slots its elements name, `default` without one", async () => {
			expect(
				await twiceWith(
					`{OFF ? <p slot="a" id="pa"></p> : <p slot="b" id="pb"></p>}`,
				),
			).toEqual(["fa", "fd", "pb"]);
			expect(
				await twiceWith(
					`{(OFF ? <p slot="a" id="pa"></p> : OFF ? <p slot="b" id="pb"></p> : <p id="pd"></p>)}`,
				),
			).toEqual(["fa", "fb", "pd"]);
			// A test not known may take either side: a slot either passes may be passed.
			expect(
				await twiceWith(
					`{Astro.props.x ? <p slot="a" id="pa"></p> : <p slot="b" id="pb"></p>}`,
				),
			).toEqual(["fd"]);
			// What else it renders passes no slot, if a primitive, or any, if an object, an array
			// or a value not known.
			expect(
				await twiceWith(
					`{ON ? "text" : OFF ? <p slot="a"></p> : <p slot="b"></p>}`,
				),
			).toEqual(["fa", "fb", "fd"]);
			expect(
				await twiceWith(
					`{ON ? [<p slot="a"></p>] : <p slot="b"></p>}{ON ? f(<p slot="a"></p>) : <p slot="b"></p>}`,
				),
			).toEqual([]);
		});

		test("`&&`, `||` and `??` pass their right side's slots where it renders, else what their left side is", async () => {
			expect(
				await twiceWith(
					`{OFF || (OFF ? <p slot="a"></p> : <p slot="b" id="pb"></p>)}`,
				),
			).toEqual(["fa", "fd", "pb"]);
			expect(
				await twiceWith(`{OFF && (OFF ? <p slot="a"></p> : <p slot="b"></p>)}`),
			).toEqual(["fa", "fb", "fd"]);
			expect(
				await twiceWith(`{OBJ || (OFF ? <p slot="a"></p> : <p slot="b"></p>)}`),
			).toEqual([]);
			expect(
				await twiceWith(
					`{Astro.props.x ?? (OFF ? <p slot="a"></p> : <p slot="b"></p>)}`,
				),
			).toEqual([]);
			// A falsy left side of `&&` passes none.
			expect(
				await twiceWith(
					`{Astro.props.x && (OFF ? <p slot="a"></p> : <p slot="b"></p>)}`,
				),
			).toEqual(["fa", "fd"]);
		});

		test("an array's elements are collected, by their names, known or not; a spread may pass any", async () => {
			expect(
				await twiceWith(
					`{[, <p slot={N} id="pa"></p>, <p slot="b" id="pb"></p>]}`,
				),
			).toEqual(["fd", "pa", "pb"]);
			expect(
				await twiceWith(
					`{[Astro.props.x && <p slot="a"></p>, <p slot="b" id="pb"></p>]}`,
				),
			).toEqual(["fd", "pb"]);
			expect(await twiceWith(`{[<p slot="a" id="pa"></p>, ...rest]}`)).toEqual(
				[],
			);
			// One named by a value not known may replace any before it.
			expect(
				await twiceWith(
					`{[<p slot="a" id="pa"></p>, <p slot={Astro.props.x}></p>]}`,
				),
			).toEqual([]);
		});

		test("a slot a pass may make, by a test not known, may replace the one passed before it", async () => {
			expect(
				await twiceWith(
					`<i slot="a" id="pa"></i>{Astro.props.x ? <p slot="a"></p> : <p slot="b"></p>}`,
				),
			).toEqual(["fd"]);
			expect(
				await twiceWith(
					`{Astro.props.y ? <p slot={Astro.props.x}></p> : <p slot="b"></p>}`,
				),
			).toEqual([]);
			// Two children with one slot fill it together.
			expect(
				await twiceWith(`<i slot="a" id="pa"></i><i slot="a" id="pb"></i>text`),
			).toEqual(["fb", "pa", "pb"]);
		});

		test("a test of the component's props decides, where it renders, the slots it passes", async () => {
			expect(
				await check({
					"Lay.astro": `<slot name="a"><i id="fa"></i></slot><slot name="b"><i id="fb"></i></slot>`,
					"C.astro": `---
import Lay from "./Lay.astro";
---
<Lay>{Astro.props.x ? <p slot="a" id="pa"></p> : <p slot="b" id="pb"></p>}</Lay>`,
					"page.astro": `---
import C from "./C.astro";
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

		test("a slot named by what a function in it declares is collected from the value; a name it does not declare, or a property's name, is the slot of the whole", async () => {
			const collected = [
				`{ITEMS.map((i) => <p slot={i}></p>)}`,
				`{ITEMS.map((i) => <p slot={K[i]}></p>)}`,
				`{ITEMS.map((i) => <p slot={{ [i]: "a" }.a}></p>)}`,
				`{ITEMS.map(function () { const n = "a"; return <p slot={n}></p>; })}`,
				`{ITEMS.map(() => { try {} catch (e) { return <p slot={e}></p>; } })}`,
				`{ITEMS.map(() => { function g() {} class C {} return <p slot={g}></p>; })}`,
			];
			// What `ITEMS.map(…)` renders is not known: `a`, where it may go, is last.
			for (const children of collected)
				expect(
					await twiceWith(children, ["b", "default", "a"]),
					children,
				).toEqual([]);
			const whole = [
				`{ITEMS.map((i) => <p slot={K.i}></p>)}`,
				`{ITEMS.map((i) => <p slot={{ i: "a" }.i}></p>)}`,
				`{ON && <p slot={K.i}></p>}`,
			];
			for (const children of whole)
				expect(
					await twiceWith(children, ["b", "default", "a"]),
					children,
				).toEqual(["fb", "fd"]);
		});

		test("the elements a function a call is passed returns, a call's arguments and receiver, and an optional call are found", async () => {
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
			// What a function not known returns, or a function, renders HTML not known: the slot it
			// goes to is last.
			for (const children of one)
				expect(
					await twiceWith(children, ["b", "default", "a"]),
					children,
				).toEqual(["fb", "fd"]);
			// An optional member, a function called, and a member read pass the default slot.
			const none = [
				`{K?.i}`,
				`{(() => <p slot="a"></p>)()}`,
				`{ITEMS.find(() => <p slot="a"></p>).x}`,
			];
			for (const children of none)
				expect(
					await twiceWith(children, ["a", "b", "default"]),
					children,
				).toEqual(["fa", "fb"]);
		});
	});

	test("a prop whose value is partly not known in the frame is not known; the others are passed", async () => {
		expect(
			await check({
				"T.astro": `<p id={Astro.props.opts.id}></p><p id={Astro.props.known}></p>`,
				"page.astro": `---
import T from "./T.astro";
---
<T opts={{ id: "o", other: Astro.props.other }} known="k" />
<b id="o"></b><b id="k"></b>`,
			}),
		).toEqual([twice("k", "p", "T.astro:1", "T", 4)]);
	});

	test("what an item of an array changes is read by the items after it, each way its tests go", async () => {
		const page = (item: string) => ({
			"C.astro": `---
const { items, a } = Astro.props;
---
{[a && ${item}, items.length === 2 && <i id="x"></i>]}`,
			"page.astro": `---
import C from "./C.astro";
const { a } = Astro.props;
---
<C a={a} items={[1]} /><b id="x"></b>`,
		});
		expect(await check(page("items.push(1)"))).toEqual([]);
		expect(await check(page("[1].map((x) => items.push(x))"))).toEqual([]);
	});

	test("a copy of the props is made of them where each is known", async () => {
		expect(
			await check({
				"C.astro": `---
const { id } = structuredClone(Astro.props);
---
<p id={id}></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C id="x" />
<b id="x"></b>`,
			}),
		).toEqual([twice("x", "p", "C.astro:4", "C", 4)]);
	});

	test("`Astro.slots.has` tells whether the page passes the slot", async () => {
		expect(
			await check({
				"C.astro": `{Astro.slots.has("x") && <p id="h"></p>}{Astro.slots.has("y") ? null : <p id="none"></p>}`,
				"page.astro": `---
import C from "./C.astro";
---
<C><i slot="x"></i></C>
<b id="h"></b><b id="none"></b>`,
			}),
		).toEqual([
			twice("h", "p", "C.astro:1", "C", 4),
			twice("none", "p", "C.astro:1", "C", 4),
		]);
	});

	test("`Astro.slots.render` gives the slot's HTML; a promise made of the one it gives, awaited in a later statement or never, is not an error of the process", async () => {
		const rejected = await unhandled(async () => {
			expect(
				await check({
					"C.astro": `---
const slot = await Astro.slots.render("default");
const trimmed = Astro.slots.render("default").then((slot) => slot.trim());
const title = await trimmed;
Astro.slots.render("default").then((slot) => slot.trim());
---
<p id={slot} title={title}></p>`,
					"page.astro": `---
import C from "./C.astro";
---
<C>slot</C>
<b id="slot"></b>`,
				}),
			).toEqual([twice("slot", "p", "C.astro:7", "C", 4)]);
		});
		expect(rejected).toEqual([]);
	});
});

describe("what Astro warns of as it renders a page is Astro's to print: a check prints none, and reads what renders", () => {
	const warn = vi.spyOn(console, "warn");
	beforeEach(() => void warn.mockClear());
	afterAll(() => warn.mockRestore());

	test("`Astro.slots.render` with arguments, in an array or not, renders the slot: what a function in it, which they are for, gives is not known", async () => {
		expect(
			await check({
				"C.astro": `---
const text = await Astro.slots.render("default", "text");
const object = await Astro.slots.render("default", { a: 1 });
const none = await Astro.slots.render("default", null);
---
<p id={\`\${text}-\${object}-\${none}-\${Object.keys(Astro.slots)}\`}></p>`,
				"D.astro": `<Fragment set:html={Astro.slots.render("default", ["given"])} />`,
				"page.astro": `---
import C from "./C.astro";
import D from "./D.astro";
---
<C>slot</C>
<b id="slot-slot-slot-default"></b>
<D>{(id) => <p id={id}></p>}</D>`,
			}),
		).toEqual([twice("slot-slot-slot-default", "p", "C.astro:6", "C", 5)]);
		expect(warn.mock.calls).toEqual([]);
	});

	test("a `client:*` directive on an Astro component is a prop of it", async () => {
		expect(
			await check({
				"C.astro": `<p id={Object.keys(Astro.props).includes("client:load") ? "x" : "y"}></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C client:load />
<b id="x"></b>`,
			}),
		).toEqual([twice("x", "p", "C.astro:1", "C", 4)]);
		expect(warn.mock.calls).toEqual([]);
	});

	test("`set:html` and `set:text` in a spread render nothing, on an element, a custom element and a tag whose value is a name; the rest of the spread does", async () => {
		expect(
			await check({
				"C.astro": `---
const SPREAD = { "set:html": "<i></i>", "set:text": "text", id: "x" } as const;
const { id, ...DIRECTIVES } = SPREAD;
const Tag = "section";
---
<p {...SPREAD}></p>
<my-element {...DIRECTIVES}></my-element>
<Tag {...DIRECTIVES}></Tag>
<p {...undefined}></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C />
<b id="x"></b>`,
			}),
		).toEqual([twice("x", "p", "C.astro:6", "C", 4)]);
		expect(warn.mock.calls).toEqual([]);
	});
});

describe("what a tag renders", () => {
	test("a tag whose value is a component chosen by constants renders that component", async () => {
		expect(
			await check({
				"A.astro": `<p id="a"></p>`,
				"B.astro": `<p id="b"></p>`,
				"page.astro": `---
import A from "./A.astro";
import B from "./B.astro";
const ON = 1;
const Comp = ON > 0 ? A : B;
---
<Comp />
<b id="a"></b><b id="b"></b>`,
			}),
		).toEqual([twice("a", "p", "A.astro:1", "Comp", 7)]);
	});

	test("a component imported with `?container` is the component", async () => {
		expect(
			await check({
				"Card.astro": `---
const ID = "title";
---
<style>h2 { color: red; }</style>
<h2 id={ID}></h2>`,
				"page.astro": `---
import Card from "./Card.astro?container";
---
<Card />
<b id="title"></b>`,
			}),
		).toEqual([twice("title", "h2", "Card.astro:5", "Card", 4)]);
	});

	test("the component Astro makes of an SVG file, whose value is not known, renders HTML not known: what follows it is counted", async () => {
		// A rejection no one handles fails Vitest, as it ends `astro build`.
		expect(
			await check({
				"C.astro": `<p id="c"></p>`,
				"icon.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path id="c" /></svg>`,
				"page.astro": `---
import C from "./C.astro";
import Icon from "./icon.svg";
---
<C />
<b id="c"></b>
<Icon />
<C />`,
			}),
		).toEqual([
			twice("c", "p", "C.astro:1", "C", 5),
			`8: id "c" renders twice on this page: <p> at C.astro:1 through <C> on line 5, and <p> at C.astro:1 through <C> on line 8.`,
		]);
	});

	describe("a component with `server:defer`, a server island", () => {
		let served: Project;
		beforeAll(async () => {
			served = await project({ adapter });
		});
		afterAll(() => served.close());

		test("renders its `fallback` slot: its own HTML is another request's", async () => {
			expect(
				await served.page({
					"Avatar.astro": `<img id="avatar" /><slot />`,
					"page.astro": `---
import Avatar from "./Avatar.astro";
---
<Avatar server:defer>
	<i id="inner"></i>
	<p id="waiting" slot="fallback"></p>
</Avatar>
<Avatar server:defer />
<b id="avatar"></b><b id="inner"></b><b id="waiting"></b>
<Avatar />`,
				}),
			).toEqual([
				`9: id "waiting" renders twice on this page: <p> on line 6, and <b> on line 9.`,
				// What follows an island is known.
				`10: id "avatar" renders twice on this page: <b> on line 9, and <img> at Avatar.astro:1 through <Avatar> on line 10.`,
			]);
		});

		test("leaves the component whose template it is in as it is: read with the props and slots its tag passes, once within itself", async () => {
			expect(
				await served.page({
					"Avatar.astro": `<img id="avatar" />`,
					"Comment.astro": `---
import Avatar from "./Avatar.astro";
import Replies from "./Replies.astro";
---
<p id={Astro.props.id}></p>
<Avatar server:defer><i id="waiting" slot="fallback"></i></Avatar>
<slot /><Replies />`,
					"Replies.astro": `---
import Avatar from "./Avatar.astro";
import Comment from "./Comment.astro";
---
<Avatar server:defer /><u id="replies"></u><Comment id="within" />`,
					"page.astro": `---
import Comment from "./Comment.astro";
---
<Comment id="first"><s id="passed"></s></Comment>
<b id="first"></b><b id="waiting"></b><b id="passed"></b><b id="replies"></b><b id="within"></b>`,
				}),
			).toEqual([
				twice("first", "p", "Comment.astro:5", "Comment", 4),
				twice("waiting", "i", "Comment.astro:6", "Comment", 4),
				`5: id "passed" renders twice on this page: <s> on line 4, and <b> on line 5.`,
				twice("replies", "u", "Replies.astro:5", "Comment", 4),
			]);
		});

		test("is any component Astro's runtime makes, with a file of its own or not; that of an `.html` file is none, and renders HTML not known", async () => {
			expect(
				await served.page({
					"made.ts": `import { createComponent, render } from "astro/compiler-runtime";
export const Made = createComponent(() => render\`<i id="made"></i>\`);`,
					"part.html": `<i>part</i>`,
					"Wait.astro": `<p id="waiting"></p>`,
					"page.astro": `---
import { Made } from "./made.ts";
import Part from "./part.html";
import Wait from "./Wait.astro";
---
<Made server:defer><p id="waiting" slot="fallback"></p></Made>
<b id="made"></b>
<Wait />
<Part server:defer><Wait slot="fallback" /></Part>
<Wait />`,
				}),
			).toEqual([
				`8: id "waiting" renders twice on this page: <p> on line 6, and <p> at Wait.astro:1 through <Wait> on line 8.`,
				`10: id "waiting" renders twice on this page: <p> on line 6, and <p> at Wait.astro:1 through <Wait> on line 10.`,
			]);
		});
	});

	test("a component with a `transition:*` directive in its template is read with the props its tag passes", async () => {
		expect(
			await check({
				"C.astro": `<p id={Astro.props.id} transition:name="title"></p>`,
				"page.astro": `---
import C from "./C.astro";
---
<C id="title" />
<b id="title"></b>`,
			}),
		).toEqual([twice("title", "p", "C.astro:1", "C", 4)]);
	});

	test("a tag whose value is a string renders an element of that name, with all its children", async () => {
		expect(
			await check({
				"C.astro": `---
const Tag = "h2";
const Row = "tr";
const { as: As = "div" } = Astro.props;
---
<Tag id="s"></Tag>
<As id={Astro.props.id}><slot /><i slot="named" id="in"></i></As>
<Row id="row"></Row>
<Tag><i id="anywhere" slot={Astro.props.where}></i></Tag>`,
				"page.astro": `---
import C from "./C.astro";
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
			await check({
				"E.astro": `---
const { as: As } = Astro.props;
---
<As id="e"></As><As><i id="in"></i></As>`,
				"page.astro": `---
import E from "./E.astro";
---
<E as="tr" />
<b id="e"></b><b id="in"></b>`,
			}),
		).toEqual([twice("in", "i", "E.astro:4", "E", 4)]);
	});

	test("an element a string names renders its props, the last of a name winning, and the first `id` among them", async () => {
		expect(
			await check({
				"E.astro": `---
const { as: As = "div", ...rest } = Astro.props;
---
<As {...rest} id="after"></As><As id="before" {...rest}></As>`,
				"page.astro": `---
import E from "./E.astro";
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
			await check({
				"S.astro": `---
const { as: As = "div" } = Astro.props;
---
<As {...{ id: null, ID: "upper" }}></As><As {..."ab"} {...["c"]} {...null} {...Astro.props.none} id="spreads"></As>`,
				// The rest of props that may be any may set any.
				"R.astro": `---
const { id, ...rest } = Astro.props;
const T = "div";
---
<T {...rest} id="r"></T>`,
				"page.astro": `---
import S from "./S.astro";
import R from "./R.astro";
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

	test("`Fragment`, by any name, renders its default slot", async () => {
		expect(
			await check({
				"C.astro": `---
const W = Fragment;
---
<W><i id="w"></i><i slot="x" id="unrendered"></i></W>`,
				"page.astro": `---
import C from "./C.astro";
---
<C />
<b id="w"></b><b id="unrendered"></b>`,
			}),
		).toEqual([twice("w", "i", "C.astro:4", "C", 4)]);
	});

	test("what follows a `<template>` renders for certain; a component in one is not in the document", async () => {
		const page = (markup: string) => `---
import C from "./C.astro";
---
${markup}`;
		expect(
			await check({
				"C.astro": `<template></template><p id="own"></p>`,
				"page.astro": page("<C /><C />"),
			}),
		).toEqual([
			`4: id "own" renders twice on this page: <p> at C.astro:1 through <C> on line 4, and <p> at C.astro:1 through <C> on line 4.`,
		]);
		expect(
			await check({
				"C.astro": `<p id="own"></p>`,
				"page.astro": page("<template><C /></template><C />"),
			}),
		).toEqual([]);
	});
});

describe("a component is checked with the components it renders, as a page is", () => {
	const CHILDREN = {
		"Input.astro": `<input id={Astro.props.id} />`,
		"Label.astro": `<label id={Astro.props.id}></label>`,
		"Card.astro": `<h2 id="title"></h2>`,
		"Box.astro": `<div><slot /></div>`,
		"Two.astro": `<slot /><slot />`,
		"Side.astro": `<div>{Astro.props.side}</div>`,
	};
	/** Its template is on line 4. */
	const template = (source: string, names = ["F"]) =>
		`---\n${names.map((name) => `import ${name} from "./${name}.astro";`).join(" ")}\n---\n${source}`;
	const component = (source: string) =>
		template(
			source,
			Object.keys(CHILDREN).map((file) => file.replace(".astro", "")),
		);
	/** What is reported where a page renders `F` always, and where it may. */
	const inBoth = async (source: string) => {
		const files = { ...CHILDREN, "F.astro": component(source) };
		return Promise.all(
			["<F />", "{Astro.props.a && <F />}"].map((page) =>
				astro.repeated({ ...files, "page.astro": template(page) }),
			),
		);
	};
	const inF = (id: string, first: string, second: string) =>
		`F.astro:4: id "${id}" renders twice in this component: ${first}, and ${second}.`;
	const CARD = "<h2> at Card.astro:1 through <Card> on line 4";

	test("an id it renders twice for certain is reported once, in it, whether a page renders it, or may", async () => {
		for (const [source, message] of [
			[
				`<Label id="x" /><Input id="x" />`,
				inF(
					"x",
					"<label> at Label.astro:1 through <Label> on line 4",
					"<input> at Input.astro:1 through <Input> on line 4",
				),
			],
			[
				`<p id="x"></p><Input id="x" />`,
				inF(
					"x",
					"<p> on line 4",
					"<input> at Input.astro:1 through <Input> on line 4",
				),
			],
			[`<Card /><Card />`, inF("title", CARD, CARD)],
			// What follows a component its own check does not know.
			[
				`<Card /><p id="x"></p><b id="x"></b>`,
				inF("x", "<p> on line 4", "<b> on line 4"),
			],
			[`<Two><p id="x"></p></Two>`, inF("x", "<p> on line 4", "<p> on line 4")],
			[
				`<Side side={<p id="x"></p>} /><Input id="x" />`,
				inF(
					"x",
					"<p> on line 4",
					"<input> at Input.astro:1 through <Input> on line 4",
				),
			],
			[`<slot /><Card /><Card />`, inF("title", CARD, CARD)],
			// Whichever way the test goes.
			[
				`{Astro.props.a ? <Card /> : <Card />}<Card />`,
				inF("title", CARD, CARD),
			],
		] as const)
			expect(await inBoth(source), source).toEqual([[message], [message]]);
	});

	test("what the props, the slots or the route it is given decide is not known in it: the page that gives them reports it", async () => {
		const inPage = [
			`page.astro:4: id "title" renders twice on this page: <h2> at Card.astro:1 through <F> on line 4, and <h2> at Card.astro:1 through <F> on line 4.`,
		];
		for (const [source, always] of [
			[`{Astro.props.a ? <Card /> : <Card />}`, []],
			[`<Card />{Astro.props.a && <Card />}`, []],
			[`{Astro.props.a ? <Card /> : <><Card /><Card /></>}`, inPage],
			[`<Card /><slot><Card /></slot>`, inPage],
			[`<Card /><Box><slot><Card /></slot></Box>`, inPage],
			[`<Card />{Astro.slots.has("a") ? <i></i> : <Card />}`, inPage],
			[`<Label id={Astro.props.id} /><Input id={Astro.props.id} />`, []],
		] as const)
			expect(await inBoth(source), source).toEqual([always, []]);
		// A component that may render nothing.
		expect(
			await astro.repeated({
				...CHILDREN,
				"F.astro": `---
import Card from "./Card.astro";
if (!Astro.props.ok) return;
---
<Card /><Card />`,
				"page.astro": template("<F ok />"),
			}),
		).toEqual(inPage);
	});

	test("each component reports what is its own: those that render it, and the page, count it once", async () => {
		expect(
			await astro.repeated({
				...CHILDREN,
				"Pair.astro": template("<Card /><Card />", ["Card"]),
				"F.astro": template("<Pair /><Card />", ["Pair", "Card"]),
				"page.astro": template("<F /><F />"),
			}),
		).toEqual([
			`Pair.astro:4: id "title" renders twice in this component: ${CARD}, and ${CARD}.`,
			inF("title", "<h2> at Card.astro:1 through <Pair> on line 4", CARD),
			`page.astro:4: id "title" renders twice on this page: <h2> at Card.astro:1 through <F> on line 4, and <h2> at Card.astro:1 through <F> on line 4.`,
		]);
		// One tag, whose element a prop the page passes has render twice: only the page knows.
		const NAV = "<nav> at Nav.astro:1 through <F> on line 4";
		const OWN = "<p> at F.astro:4 through <F> on line 4";
		for (const [shell, slotted, id, twice] of [
			["drawer={Astro.props.drawer}", `<Nav slot="nav" />`, "nav", NAV],
			["{...Astro.props}", `<Nav slot="nav" />`, "nav", NAV],
			["{...Astro.props}", `<p slot="nav" id="x"></p>`, "x", OWN],
		])
			expect(
				await astro.repeated({
					"Nav.astro": `<nav id="nav"></nav>`,
					"Shell.astro": `<aside><slot name="nav" /></aside>{Astro.props.drawer && <dialog><slot name="nav" /></dialog>}<main><slot /></main>`,
					"F.astro": template(`<Shell ${shell}>${slotted}<slot /></Shell>`, [
						"Shell",
						"Nav",
					]),
					"page.astro": template("<F drawer><p>Text</p></F>"),
				}),
				`${shell} ${slotted}`,
			).toEqual([
				`page.astro:4: id "${id}" renders twice on this page: ${twice}, and ${twice}.`,
			]);
		// Two tags, of which its own check has one render, whichever way a test goes.
		const SIDE = "<ul> at Side.astro:1 through <F> on line 4";
		for (const [shell, pass, use] of [
			[
				`{Astro.props.compact ? <slot name="nav" /> : <Fragment><dialog><slot name="mobile" /></dialog><slot name="nav" /></Fragment>}`,
				"compact={Astro.props.compact}",
				"<F />",
			],
			[
				`{Astro.props.mobile ? <slot name="mobile" /> : <slot name="nav" />}{Astro.props.footer && <footer><slot name="nav" /></footer>}`,
				"{...Astro.props}",
				"<F mobile footer />",
			],
		] as const)
			expect(
				await astro.repeated({
					"Nav.astro": `<nav id="nav"></nav>`,
					"Side.astro": `<ul id="nav"></ul>`,
					"Shell.astro": shell,
					"F.astro": template(
						`<Shell ${pass}><Side slot="mobile" /><Nav slot="nav" /></Shell>`,
						["Shell", "Nav", "Side"],
					),
					"page.astro": template(use),
				}),
				shell,
			).toEqual([
				`page.astro:4: id "nav" renders twice on this page: ${SIDE}, and ${NAV}.`,
			]);
		// What is rendered over what it reports, in it or in one it renders.
		expect(
			await astro.repeated({
				...CHILDREN,
				"Pair.astro": template("<Card /><Card />", ["Card"]),
				"F.astro": template("<Pair />{Astro.props.more && <Pair />}", ["Pair"]),
				"page.astro": template("<F more />"),
			}),
		).toEqual([
			`Pair.astro:4: id "title" renders twice in this component: ${CARD}, and ${CARD}.`,
			`page.astro:4: id "title" renders twice on this page: <h2> at Card.astro:1 through <F> on line 4, and <h2> at Card.astro:1 through <F> on line 4.`,
		]);
		// Its own beside what the page passes it.
		expect(
			await astro.repeated({
				"F.astro": `<slot /><p id="x"></p>`,
				"page.astro": template(`<F><b id="x"></b></F>`),
			}),
		).toEqual([
			`page.astro:4: id "x" renders twice on this page: <b> on line 4, and <p> at F.astro:1 through <F> on line 4.`,
		]);
		// Its own two, which its own check reports, whichever way a page has the test go.
		expect(
			await astro.repeated({
				"F.astro": `<p id="x"></p>{Astro.props.a ? <i id="x"></i> : <b id="x"></b>}`,
				"page.astro": template("<F /><F a />"),
			}),
		).toEqual([
			`page.astro:4: id "x" renders twice on this page: <p> at F.astro:1 through <F> on line 4, and <p> at F.astro:1 through <F> on line 4.`,
		]);
	});
});

describe("what is certain of a component in a page", () => {
	/** The ids that `C`, by its tag, and a `<b id="x">` after it both render for certain. */
	const isTwice = async (component: string, tag: string) =>
		(
			await check({
				"C.astro": component,
				"page.astro": `---
import C from "./C.astro";
---
${tag}<b id="x"></b>`,
			})
		).length === 1;

	test("whether a prop is passed: not after a spread not known, nor for one whose value is not known", async () => {
		const WITHOUT = `{!("id" in Astro.props) && <p id="x"></p>}`;
		for (const [component, tag, expected] of [
			[WITHOUT, "<C />", true],
			[WITHOUT, "<C {...Astro.props.rest} />", false],
			[WITHOUT, "<C id={Astro.props.id} />", false],
			[
				`{Object.keys(Astro.props).length < 2 && <p id="x"></p>}`,
				"<C {...Astro.props.rest} />",
				false,
			],
			[
				`{Reflect.ownKeys(Astro.props).length > 0 && <p id="x"></p>}`,
				`<C {...Astro.props.rest} k="1" />`,
				false,
			],
		] as const)
			expect(await isTwice(component, tag), `${component} ${tag}`).toBe(
				expected,
			);
	});

	test("the value of a prop: not where a part of it is not known, and that of an object in one as it is", async () => {
		expect(
			await isTwice(
				`{Astro.props.id !== "a-1" && <p id="x"></p>}`,
				`<C id={\`a-\${Astro.props.n}\`} />`,
			),
		).toBe(false);
		expect(
			await isTwice(
				`---
const { inner } = Astro.props.opts;
---
<p id={inner.id}></p>`,
				`<C opts={{ inner: { id: "x" } }} />`,
			),
		).toBe(true);
		const rest = `---
const { a, ...rest } = Astro.props;
---
{rest.b && <p id="x"></p>}`;
		expect(await isTwice(rest, `<C a="1" b={Astro.props.b} />`)).toBe(false);
		expect(await isTwice(rest, `<C a="1" b="2" />`)).toBe(true);
	});

	test("that a page is passed no slot, and renders the fallback of its own", async () => {
		expect(await isTwice("", `{!Astro.slots.has("a") && <p id="x"></p>}`)).toBe(
			true,
		);
		expect(await isTwice("", `<slot><p id="x"></p></slot>`)).toBe(true);
	});

	test("but not of a component on its own, whose slots a page may pass", async () => {
		expect(
			await astro.repeated({
				"C.astro": `{Astro.slots.has("a") && <p id="x"></p>}{!Astro.slots.has("a") && <p id="y"></p>}<D /><b id="x"></b><b id="y"></b>`,
				"D.astro": "<i></i>",
			}),
		).toEqual([]);
		expect(
			await astro.repeated({
				"C.astro": `---
import D from "./D.astro";
---
<D /><slot><D /></slot>`,
				"D.astro": `<p id="x"></p>`,
			}),
		).toEqual([]);
		// Those of one it renders, it passes.
		expect(
			await astro.repeated({
				"C.astro": `---
import D from "./D.astro";
---
<D><i slot="s"></i></D><b id="x"></b>`,
				"D.astro": `{Astro.slots.has("s") && <p id="x"></p>}`,
			}),
		).toHaveLength(1);
	});

	test("nothing after markup left unfinished, which HTML not known may finish", async () => {
		for (const before of [
			`<Fragment set:html="<!--" />`,
			`{Astro.props.a ? <Fragment set:html="<!--" /> : <Fragment set:html="" />}`,
		])
			expect(
				await check({
					"page.astro": `${before}{Astro.props.content}<Fragment set:html="-->" /><p id="x"></p><b id="x"></b>`,
				}),
				before,
			).toEqual([]);
	});
});

describe("import.meta.env", () => {
	test("is what the server defines", async () => {
		const served = await project({}, { PUBLIC_ID: "pub" });
		try {
			expect(
				await served.page({
					"C.astro": `{import.meta.env.DEV && <p id={import.meta.env.PUBLIC_ID}></p>}{import.meta.env.PROD && <p id="prod"></p>}`,
					"page.astro": `---
import C from "./C.astro";
---
<C />
<b id="pub"></b><b id="prod"></b>`,
				}),
			).toEqual([twice("pub", "p", "C.astro:1", "C", 4)]);
		} finally {
			await served.close();
		}
	});
});
