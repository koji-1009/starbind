// What a template renders, rendered by Astro's runtime: each `{…}` runs on its own, in each way
// its tests not known at build time may go, and what renders is marked with where it comes
// from and with what is not known (docs/guide.md, "Required vs. nullable").

import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { AstroConfig } from "astro";
import type {
	Plugin,
	ResolvedConfig,
	RunnableDevEnvironment,
	ViteDevServer,
} from "vite";
import type { ModuleRunner } from "vite/module-runner";
import { endsScript } from "./html.ts";
import { type JsonExpression, jsonOf } from "./json.ts";
import {
	attempt,
	type Compile,
	type Dependencies,
	declaredNames,
	FUNCTIONS,
	finderOf,
	inOrder,
	isFunction,
	isIn,
	isOpaque,
	type Module,
	NOT_KNOWN,
	type Node,
	nodesOf,
	opaque,
	ownOf,
	patternNames,
	Realm,
	runnerImport,
	SOME_TEXT,
	strip,
	tracked,
	UNKNOWN_HANDLER,
	unknown,
} from "./realm.ts";
import { GIVEN_UP } from "./waits.ts";

/** A mark in rendered HTML: a kind, and the number of what it is in a table. */
export const MARK = /\uE000([a-zA-Z])(\d*)\uE001/g;
const mark = (kind: string, n: number | "" = "") => `\uE000${kind}${n}\uE001`;
/** Whether some of a rendered HTML is not known. */
export const hasUnknown = (html: string) => html.includes(mark("x"));
/** A value not known in an id's text, which a binding's function is passed: its piece. */
export const PARAM = /\uE000p(\d+)\uE001/;
const BARE_PARAM = new RegExp(`^${PARAM.source}$`);
/** Whether a value is text with a value not known in it. */
const hasParam = (x: unknown) => typeof x === "string" && x.includes("\uE000p");
/**
 * The key each spread whose properties are not known gives, which renders as an attribute: an
 * object keeps its keys in the order they are set, so those set after it are known.
 */
const SPREAD = "\uE000s";
/** The key each slot named by what is not known gives. */
const UNNAMED = "\uE000n";
/** Text not known, which Astro escapes. */
const TEXT = mark("t");
/** What stands for each slot of a component checked with those it renders: any may be passed. */
const ANY_SLOT = {};
const ANY_SLOTS = new Proxy({}, { get: () => ANY_SLOT });

/** What the route that renders a page decides of `Astro`. */
export interface Route {
	routePattern: string;
	isPrerendered: boolean;
	params?: Record<string, never>;
}

/**
 * How a template renders: on its own, in the types of its file, where its props and slots are
 * not known and components render only what it passes them; or as a page, with every component
 * it renders; or as a component, which is as a page whose slots are not known.
 */
interface Context {
	page: boolean | "component";
	/** The files of the components rendering, outermost first. */
	ancestry: string[];
	route: Route | null;
}
const context = new AsyncLocalStorage<Context>();

/** Where something of a template comes from: an offset of the code Astro's compile wrote. */
export interface Site {
	module: Module;
	at: number;
}

/** A template in a `{…}`, and the names the functions around it declare. */
interface Template {
	node: Node;
	shadowed: string[];
}

/** A test of a `{…}`. */
interface Test {
	/** Its code. */
	test: Node;
	/** Its value where what the template writes first renders. */
	first: boolean;
}

/**
 * A `{…}` of a template, or an item of an array it writes, which Astro renders as one of its own:
 * with what renders where it is not known.
 */
export interface Hole extends Site {
	/** For an item, or an array that is one of its own: what the array is in. */
	outer: Hole | null;
	/** The templates in it, and the names the functions around each declare. */
	nested: Template[];
	/**
	 * The tests of its `?:`, `&&`, `||` and `??`, by where they end: `a && b`, the test of
	 * `a && b && c`, starts where `a` does.
	 */
	tests: Map<number, Test>;
	/** For an attribute: its name; null for a spread, which may set an id. */
	attribute: string | null;
	/** For an `id`: the expression the template writes, which a diagnostic quotes. */
	expression: Node | null;
	/** Whether it is a `set:html`. */
	isHtml: boolean;
	/** For a `set:html`: the JSON it writes; null where it writes other than JSON. */
	json: JsonAttribute | null;
}

/** JSON that a `set:html` or a `data-…` of an HTML element writes. */
export interface JsonAttribute extends JsonExpression {
	module: Module;
	/** The attribute and the expression in it, as the source writes them. */
	attribute: Node;
	expression: Node;
	/**
	 * For a `set:html`: whether what it renders may end a `<script>`, of a value that is known by
	 * its text; undefined where it does not render.
	 */
	breaks: boolean | undefined;
}
const DATA = /^data-/i;

/** A component a page renders: its file, its tag's name, and the `{…}` that renders it. */
export interface Instance {
	file: string;
	name: string;
	hole: number;
}

/** An id rendered from a value: its text, values not known marked; the `{…}` of the `id`. */
export interface RenderedId {
	value: string;
	hole: number | null;
}

/** A component's function: the statements of its body, run in a scope of its own. */
interface Body {
	module: Module;
	params: string[];
	statements: Node[];
	/** Those with a `return` of its own in them. */
	returning: Set<Node>;
}

/** A `{…}` running: the way each test not known goes, and the test to fork on. */
interface Frame {
	hole: number;
	assignment: Map<number, boolean>;
	used: Set<number>;
	fork: number | undefined;
	/** Whether a call runs that is not known, whichever way the tests in it go: none is forked on. */
	calls: boolean;
	/** Whether an array runs whose items may change what others read: they go each way together. */
	together: boolean;
	/** Whether what is not known in such an array leaves it all not known, as what it may change. */
	strict: boolean;
	/** Whether text not known is in what it gives. */
	text: boolean;
}

/**
 * What reads a value: the `{…}`, which renders it, or a test: whether it is truthy, whether it is
 * `null` or `undefined`, or more; null for other code, in no test.
 */
type Reads = "html" | "truth" | "nullish" | "more" | null;

/**
 * The operators that may go each way where that is not known, by what is read of their value. That
 * value may be their left side, known only as what goes that way: as truthy, say. It is enough for
 * the HTML (what is falsy renders none, and the rest is not known), but not for a test that reads
 * more of it: in `(a ?? true) && b`, whether `a`, known only not to be `null`, is truthy.
 */
const DECIDED: Record<NonNullable<Reads>, string[]> = {
	html: ["&&", "||", "??"],
	truth: ["&&", "||"],
	nullish: ["||", "??"],
	more: [],
};

/** What gives a primitive, whatever its operands are: Astro renders it as text, or not at all. */
const PRIMITIVE = new Set([
	"BinaryExpression",
	"TemplateLiteral",
	"UnaryExpression",
	"UpdateExpression",
]);
/** What may give one of those, a call of `String`, or the name of a `const` bound to either. */
const MAY_BE_TEXT =
	/^(Binary|Call|Conditional|Logical|Unary|Update)Expression$|^(Identifier|TemplateLiteral)$/;

/** Whether one of some functions is not known; if reading them throws, nor is the code that does. */
const isAnyUnknown = (functions: () => unknown[]): boolean =>
	attempt(
		() => functions().some(isOpaque),
		() => true,
	);

/** The methods that call what they are passed, of those that change nothing (`Realm.pure`). */
const CALLS_PASSED =
	/^(every|filter|find|findIndex|findLast|findLastIndex|flatMap|forEach|map|reduce|reduceRight|replace|replaceAll|some|toSorted)$/;

/** Code that gives no function, or one written there. */
const NO_NAMED_FUNCTION =
	/^(Array|ArrowFunction|Function|Object)Expression$|^(Literal|TemplateLiteral)$/;

/** The methods of an array that give an array. */
const GIVES_ARRAY =
	/^(concat|copyWithin|fill|filter|flat|flatMap|map|reverse|slice|sort|splice|toReversed|toSorted|toSpliced|with)$/;

/** The methods of an array that call the function they are passed if the array has an item. */
const CALLS =
	/^(every|filter|find|findIndex|findLast|findLastIndex|flatMap|forEach|map|some)$/;

/** The methods of an array that give, of one with no item, one with none. */
const KEEPS_EMPTY =
	/^(copyWithin|filter|flat|flatMap|map|reverse|slice|sort|splice|toReversed|toSorted)$/;

/** The method of some code that calls one by its name, and what it calls it on. */
function methodOf(node: Node): { name: string; on: Node } | null {
	const callee = node.callee as Node | undefined;
	return node.type === "CallExpression" &&
		callee?.type === "MemberExpression" &&
		!callee.computed
		? {
				name: (callee.property as Node).name as string,
				on: callee.object as Node,
			}
		: null;
}

/** Whether code gives an array: one it writes, or what a method of such an array gives. */
function isArray(node: Node): boolean {
	const method = methodOf(node);
	return method === null
		? node.type === "ArrayExpression"
		: GIVES_ARRAY.test(method.name) && isArray(method.on);
}

/**
 * What an array the code writes is passed on its way through methods that keep one with no item
 * so: the functions each item goes through. Where one of them is not known, the code gives an
 * array with no item, or what is not known. Null for other code.
 */
function passedTo(node: Node): Node[] | null {
	const method = methodOf(node);
	if (method === null) return node.type === "ArrayExpression" ? [] : null;
	const before = KEEPS_EMPTY.test(method.name) ? passedTo(method.on) : null;
	return (
		before && [
			...before,
			...(CALLS.test(method.name)
				? (node.arguments as Node[]).slice(0, 1)
				: []),
		]
	);
}

/**
 * Code whose methods are those of what some code gives, without running it: `[]`, `""`, a name, or
 * the `prototype` of the class it makes an object of.
 * Null for other code. What the code calls is read on its own (`stillIf`): `slice` gives an array
 * or a string, and a string has no method that changes it.
 */
function likeOf(node: Node, text: (name: Node) => string): string | null {
	if (isName(node)) return text(node);
	if (node.type === "ArrayExpression") return "[]";
	if (node.type === "TemplateLiteral" || typeof node.value === "string")
		return '""';
	if (node.type === "NewExpression" && isName(node.callee as Node))
		return `${text(node.callee as Node)}.prototype`;
	const method = methodOf(node);
	if (method === null) return null;
	if (method.name === "join") return '""';
	const { on, name } = method;
	if (on.name === "Object" || name === "split") return "[]";
	const like = likeOf(on, text);
	return like === '""' ? like : like && GIVES_ARRAY.test(name) ? "[]" : null;
}

/** Whether code joins an array, which gives text whatever is not known in it. */
function isJoin(node: Node): boolean {
	const method = methodOf(node);
	return method?.name === "join" && isArray(method.on);
}

/** Whether code is a name, or a property of one by its name: reading it again changes nothing. */
function isName(node: Node): boolean {
	return (
		node.type === "Identifier" ||
		(node.type === "MemberExpression" &&
			!node.computed &&
			isName(node.object as Node))
	);
}

type Call = (...args: never[]) => unknown;

/** What the renderer calls of Astro's runtime (`astro/compiler-runtime`). */
interface Runtime {
	render: Call;
	createComponent: Call;
	addAttribute: Call;
	unescapeHTML: Call;
	renderComponent: Call;
	renderSlot: Call;
	spreadAttributes: Call;
	Fragment: unknown;
}

/** The directives Astro leaves out of the attributes a spread gives, and warns of. */
const STATIC_DIRECTIVE = /^set:(html|text)$/;
const withoutDirectives = (props: object) =>
	Object.fromEntries(
		Object.entries(props).filter(([key]) => !STATIC_DIRECTIVE.test(key)),
	);

/** What renders a component to a string: a renderer of Astro's runtime (`createRenderer`). */
interface AstroRenderer {
	renderToString(component: unknown, options: object): Promise<string>;
}

/** Resolves a module as the app's Astro does. */
const ofAstro = createRequire(import.meta.resolve("astro"));
/** What `Astro.generator` is with the app's Astro. */
const GENERATOR = `Astro v${ofAstro("astro/package.json").version}`;

/** The request's result, as the compiler names it in a component's function and in a slot's. */
const REQUEST = "$$result";

/** The code Astro's compile wrote for a template's module, and where it is in the source. */
export const compiledOf = (module: Module) =>
	module.compiled as NonNullable<Module["compiled"]>;

/**
 * The node of a type in the template that an offset of the code Astro's compile wrote was
 * compiled from: the one that starts where the map's segment at or before the offset points,
 * or after only the HTML whitespace there, which the compiler leaves out before an element.
 * The offset is of a `{…}` or in one, whose `${` has a segment.
 */
export function sourceNode(
	module: Module,
	codeAt: number,
	type: keyof NonNullable<Module["template"]>,
): Node | null {
	const { positions } = compiledOf(module);
	const at = afterSpace(positions.source, positions.sourceOf(codeAt) as number);
	const nodes = (module.template as NonNullable<Module["template"]>)[type];
	return nodes.find((n) => n.start === at) ?? null;
}

/** Where the HTML whitespace at `from` ends: the compiler leaves it out before an element. */
function afterSpace(source: string, from: number): number {
	const space = /[ \t\n\f\r]*/y;
	space.lastIndex = from;
	space.exec(source);
	return space.lastIndex;
}

/**
 * Where a source opens an element with `open` (`<` and its name): at `from`, or after the
 * HTML whitespace there; else null, as for no `from`.
 */
function opensAt(
	source: string,
	from: number | null | undefined,
	open: string,
): number | null {
	if (from == null) return null;
	const at = afterSpace(source, from);
	const end = at + open.length;
	// The source writes `{` after a name for an attribute.
	return source.startsWith(open, at) &&
		/^[\s/>{]/.test(source.slice(end, end + 1))
		? at
		: null;
}

/**
 * Where an element the code Astro's compile wrote writes starts in the source, by the map:
 * where the segment on its line at or before its `<` points; null if the source does not open
 * it there.
 */
export function sourceElement({ module, at }: Site): number | null {
	const { code, positions } = compiledOf(module);
	const { source } = positions;
	// The code writes `${` after a name for an attribute.
	const name = /<[^\s/>$]*/y;
	name.lastIndex = at;
	const open = (name.exec(code) as RegExpExecArray)[0];
	/**
	 * Markup Astro renders as written (`is:raw`), which the map does not place, is the text of
	 * the source but for line ends, which the compiler makes LF, and the characters it escapes
	 * (`` ` ``, `${`, `\`): the element is as many tags after where the segment before it points.
	 */
	const copied = () => {
		const segment = positions.segmentBefore(at);
		const tag = /<[A-Za-z]/g;
		const before = [...code.slice(segment.code, at).matchAll(tag)].length;
		return [...source.matchAll(tag)].filter((m) => m.index >= segment.source)[
			before
		]?.index;
	};
	// For the first element of a slot's function, the segment is the slot's object before it,
	// which only its own code follows.
	return (
		opensAt(source, positions.sourceOf(at), open) ??
		opensAt(source, copied(), open)
	);
}

/**
 * How many lines into its tag the source writes the `id` of the element that starts at `at`, or the
 * tag itself where a spread gives it; null in markup rendered as written (`is:raw`).
 */
export function linesToId(module: Module, at: number): number | null {
	const { positions } = compiledOf(module);
	const tag = (
		module.template as NonNullable<Module["template"]>
	).JSXOpeningElement.find((n) => n.start === at);
	if (tag === undefined) return null;
	const id = (tag.attributes as Node[]).find(
		(a) =>
			a.type === "JSXAttribute" &&
			((a.name as Node).name as string).toLowerCase() === "id",
	);
	return positions.lineOf((id ?? tag).start) - positions.lineOf(at);
}

/** What a template renders, rendered by Astro's runtime and marked. */
export class Renderer {
	readonly realm: Realm;
	/** The elements the templates write. */
	readonly sites: Site[] = [];
	readonly holes: Hole[] = [];
	/** The JSON the templates' attributes write. */
	readonly json: JsonAttribute[] = [];
	readonly ids: RenderedId[] = [];
	/** The source expressions the values of ids are named for, which may be parameters. */
	readonly pieces: Node[] = [];
	readonly instances: Instance[] = [];
	/** Whether the template last rendered on its own has a component in it. */
	nests = false;
	readonly #bodies: Body[] = [];
	readonly #scopes = new Map<Module, object>();
	readonly #components = new WeakMap<object, string>();
	/** What is known as it is, once bound to a name: components, markup, a page's props. */
	readonly #known = new WeakSet<object>();
	readonly #frames: Frame[] = [];
	// Set by `start`, from the module runner the templates run in.
	runtime!: Runtime;
	#astro!: AstroRenderer;
	#valueComponent: unknown;

	constructor(dependencies: Dependencies) {
		this.realm = new Realm(
			{
				instrument: (module, scope) => this.#instrument(module, scope),
				external: (namespace) => this.#external(namespace),
				isKnown: (value) => this.#known.has(value as object),
				passed: (props) => {
					const known = this.#passed(props);
					return this.#views.get(known) ?? known;
				},
			},
			dependencies,
		);
		Object.assign(this.realm.helpers, this.#helpers);
	}

	/**
	 * Loads Astro's runtime through the module runner, as Vite runs it: the templates the runner
	 * runs then import that runtime.
	 */
	async start(runner: ModuleRunner, { site }: AstroConfig) {
		const [runtime, { createRenderer }] = await this.realm.natively(() =>
			Promise.all([
				runner.import("astro/compiler-runtime"),
				runner.import("@astrojs/runtime"),
			]),
		);
		this.runtime = runtime;
		this.#astro = createRenderer({
			site,
			// Where a page would load what it hydrates from, which no element's id depends on.
			resolve: async (specifier: string) => specifier,
			// Astro warns of one on an Astro component; nothing else that renders here reads them, as
			// there is no renderer of a framework's.
			clientDirectives: new Map(),
		});
		this.#valueComponent = runtime.createComponent(((
			_: unknown,
			props: { value: unknown },
		) => runtime.render(["", ""], props.value)) as never);
	}

	/** Renders a component: its HTML, marked. */
	async render(component: unknown, page: Context["page"], route: Route | null) {
		this.nests = false;
		return context.run({ page, ancestry: [], route }, () =>
			this.#toString(component),
		);
	}

	/** Renders a component as part of a page, without the doctype a page starts with. */
	#toString(component: unknown, props = {}): Promise<string> {
		return this.#astro.renderToString(component, { props, partial: true });
	}

	/**
	 * Renders a value as a child of a template: its HTML, or null if it is not known, which Astro
	 * reads (`renderChild`), and so throws. `place`: that of the wait for it, taken before the value
	 * was made (`Waits`).
	 */
	#renderValue(value: unknown, place?: number): Promise<string | null> {
		return this.realm.waits.for<string | null>(
			this.#toString(this.#valueComponent, { value }),
			() => null,
			place,
		);
	}

	#html(text: string) {
		return this.runtime.unescapeHTML(text as never);
	}

	/** The numbers of the keys spreads and slot names not known give. */
	#unnamed = 0;
	/** The props given Astro, and how the templates passed them read them. */
	readonly #views = new WeakMap<object, object>();

	/**
	 * The props a component is passed as Astro is given them, the keys known for certain: Astro
	 * lists them (`validateComponentProps`). Its template reads them through a view where a prop
	 * not known, and after a spread not known any prop and the list of them, are not known.
	 */
	#passed(props: Record<string, unknown>): object {
		const entries = Object.entries(props);
		const after = entries.findLastIndex(([key]) => key.startsWith(SPREAD)) + 1;
		if (after === 0 && !entries.some(([, value]) => value === NOT_KNOWN)) {
			this.#known.add(props);
			return props;
		}
		const known = Object.fromEntries(
			entries.slice(after).filter(([, value]) => value !== NOT_KNOWN),
		);
		// With no spread not known, a prop not passed is `undefined`.
		const isKnown = (key: PropertyKey) =>
			Object.hasOwn(known, key) || (after === 0 && !Object.hasOwn(props, key));
		const view = new Proxy(known, {
			...UNKNOWN_HANDLER,
			get: (target, key) =>
				isKnown(key) ? Reflect.get(target, key) : unknown(),
			has: (target, key) =>
				isKnown(key) ? Reflect.has(target, key) : unknown(),
			getOwnPropertyDescriptor: (target, key) =>
				isKnown(key)
					? Reflect.getOwnPropertyDescriptor(target, key)
					: unknown(),
			ownKeys: () => (after === 0 ? Reflect.ownKeys(props) : unknown()),
		});
		this.#views.set(known, view);
		this.#known.add(view);
		return known;
	}

	/** A value read as text (an id's, a slot's name): its own, or `otherwise` if not known. */
	#text(fn: () => unknown, otherwise: () => string) {
		return attempt(() => {
			const value = fn();
			String(value);
			return value;
		}, otherwise);
	}

	/**
	 * The values each way the tests not known of a hole may go gives, or null where not known, with
	 * whether text not known is in them; and those tests, by where they end. `isEmptyOrUnknown`:
	 * whether each way gives nothing that renders, or what is not known, which may be nothing: after
	 * one that is not known, the others say no more.
	 */
	#worlds(k: number, fn: () => unknown, isEmptyOrUnknown = false) {
		const worlds: ({ value: unknown; text: boolean } | null)[] = [];
		const forked: number[] = [];
		const visit = (assignment: Map<number, boolean>) => {
			if (isEmptyOrUnknown && worlds.includes(null)) return;
			const frame: Frame = {
				hole: k,
				assignment,
				used: new Set(),
				fork: undefined,
				calls: false,
				together: false,
				strict: false,
				text: false,
			};
			this.#frames.push(frame);
			const outcome = attempt(
				() => ({ value: fn(), text: frame.text }),
				() => null,
			);
			this.#frames.pop();
			const t = frame.fork;
			if (t === undefined) return void worlds.push(outcome);
			if (!forked.includes(t)) forked.push(t);
			const { first } = (this.holes[k] as Hole).tests.get(t) as Test;
			visit(new Map(assignment).set(t, first));
			visit(new Map(assignment).set(t, !first));
		};
		visit(new Map());
		return { worlds, forked };
	}

	/**
	 * What may render where a hole is: each of its templates, the names the functions around it
	 * declare not known.
	 */
	async #maybe({ module }: Hole, scope: object, templates: Template[]) {
		const parts = await Promise.all(
			templates.map(async ({ node, shadowed }) => {
				const inner = Object.create(scope);
				Object.defineProperty(inner, "$$scope", { value: inner });
				// Astro passes a slot's function the request, which the scope has.
				for (const name of shadowed.filter((n) => n !== REQUEST))
					Object.defineProperty(inner, name, { get: unknown, set: unknown });
				const place = this.realm.waits.place();
				// Each `{…}` of the template is wrapped: it is known.
				const { value } = await this.realm.run(
					inner,
					`return ${module.edits.slice(node.start, node.end, true)}`,
				);
				return this.#renderValue(value, place);
			}),
		);
		return mark("m") + parts.join("") + mark("M");
	}

	/**
	 * Whether code that reads some functions, and no more than reads, changes nothing: each is one
	 * that changes nothing, or is not known, and so is not called. One that throws is not read.
	 */
	#isStill(reads: (() => unknown)[]): boolean {
		return reads.every((read) =>
			attempt(
				() => {
					const fn = read();
					return (
						typeof fn !== "function" || isOpaque(fn) || this.realm.pure.has(fn)
					);
				},
				() => true,
			),
		);
	}

	readonly #helpers = {
		/** `passed`: for an array that may have no item, the functions each item goes through. */
		hole: (
			k: number,
			fn: (() => unknown) | null,
			scope: object,
			passed?: () => unknown[],
		) => {
			const hole = this.holes[k] as Hole;
			const place = this.realm.waits.place();
			const { worlds, forked } =
				fn === null
					? { worlds: [null], forked: [] }
					: this.#worlds(k, fn, passed && isAnyUnknown(passed));
			const rendered = worlds.map(
				(w) => w && this.#renderValue(w.value, place),
			);
			return (async () => {
				const html = await Promise.all(rendered);
				const { json } = hole;
				if (json)
					json.breaks ||= html.some((h) =>
						h === null ? json.json === "unsafe" : endsScript(h),
					);
				// A value not known may be HTML, which may leave markup unfinished. JSON with no `<` is as
				// text: a `-->` in it may end a comment left unfinished before it.
				const maybe = !html.includes(null)
					? ""
					: json?.json === "safe"
						? TEXT
						: mark("x") + (await this.#maybe(hole, scope, hole.nested));
				// A test not known is not rendered, but a call in it may render its markup.
				const tested = forked.flatMap((t) => {
					const { test } = hole.tests.get(t) as Test;
					return hole.nested.filter(({ node }) => isIn(node, test));
				});
				const before =
					tested.length > 0 ? await this.#maybe(hole, scope, tested) : "";
				const parts = html.map((h) => h ?? maybe);
				const body =
					parts.length === 1
						? parts[0]
						: mark("f") + parts.join(mark("w")) + mark("F");
				return this.#html(mark("h", k) + before + body + mark("H"));
			})();
		},
		/** `isText`: for a value `||` and `??` may render, as `text` is passed it. */
		test: (t: number, isText: (() => boolean) | null, fn: () => unknown) => {
			const frame = this.#frames.at(-1) as Frame;
			return attempt(fn, () => {
				if (frame.calls || frame.used.has(t) || frame.fork !== undefined)
					unknown();
				const forced = frame.assignment.get(t);
				if (forced === undefined) {
					frame.fork = t;
					unknown();
				}
				frame.used.add(t);
				if (!forced) return null;
				return isText?.() ? TEXT : opaque({});
			});
		},
		/**
		 * Runs a call with tests in it. `functions` gives those it calls whichever way the tests go:
		 * where one is not known, nor is the call, unless a test decides what it changes (`still`).
		 */
		call: (
			functions: () => unknown[],
			still: (() => unknown)[],
			fn: () => unknown,
		) => {
			const frame = this.#frames.at(-1) as Frame;
			const { calls } = frame;
			frame.calls ||= this.#isStill(still) && isAnyUnknown(functions);
			try {
				return fn();
			} finally {
				frame.calls = calls;
			}
		},
		/** An array whose items are each a `{…}`, if they change nothing (`still`). */
		array: (
			still: (() => unknown)[] | null,
			isFiltered: boolean,
			fn: () => unknown,
		) => {
			const frame = this.#frames.at(-1) as Frame;
			const { together, strict } = frame;
			if (still === null || !this.#isStill(still)) {
				frame.together = true;
				frame.strict ||= isFiltered;
			}
			try {
				return fn();
			} finally {
				Object.assign(frame, { together, strict });
			}
		},
		/** A `{…}` in another, or code of the other's where that must go each way with the rest of it. */
		inner: (
			k: number,
			fn: () => unknown,
			scope: object,
			passed?: () => unknown[],
			still: (() => unknown)[] = [],
		) =>
			(this.#frames.at(-1) as Frame).together || !this.#isStill(still)
				? fn()
				: this.#helpers.hole(k, fn, scope, passed),
		/** The `Boolean` an array's items are filtered by; not known if it is the template's own. */
		boolean: (read: () => unknown) =>
			read() === this.realm.helpers.Boolean ? Boolean : unknown(),
		/** `isText`: whether the value, where it is not known, is a primitive. */
		text: (isText: () => boolean, fn: () => unknown) =>
			attempt(fn, () => {
				const frame = this.#frames.at(-1) as Frame;
				if (frame.strict || !isText()) unknown();
				frame.text = true;
				return TEXT;
			}),
		/** The text of an array joined: where not known, each way the tests in it go, if `still`. */
		joined: (still: (() => unknown)[], fn: () => unknown) => {
			if (!this.#isStill(still)) return fn();
			const frame = this.#frames.at(-1) as Frame;
			const { calls, strict } = frame;
			Object.assign(frame, { calls: true, strict: false });
			try {
				return this.#helpers.text(() => true, fn);
			} finally {
				Object.assign(frame, { calls, strict });
			}
		},
		isText: (read: () => unknown) => this.realm.isText(read),
		/** What a `const` is bound to: its value, or a primitive not known, if each it may have is one. */
		value: (k: number, fn: () => unknown) => {
			const { worlds } = this.#worlds(k, fn);
			const [only] = worlds;
			if (worlds.length === 1 && only && !only.text) return only.value;
			return worlds.every((w) => w && Object(w.value) !== w.value)
				? SOME_TEXT
				: unknown();
		},
		/** What a `const` whose code gives a primitive and awaits is bound to, in an array. */
		later: async (fn: () => Promise<unknown>) => {
			const { value, known } = await this.realm.settled(fn);
			return [known ? value : SOME_TEXT];
		},
		attr: (k: number, fn: () => unknown) =>
			attempt(fn, () => this.#html(mark("u", k))),
		/** The `id` attribute Astro renders for a value: its text in the table, marked. */
		id: (k: number, whole: number, fn: () => unknown) => {
			const value = this.#text(fn, () => mark("p", whole));
			return this.runtime.addAttribute(
				(this.#idMark(value, k) ?? value) as never,
				"id" as never,
			);
		},
		piece: (p: number, fn: () => unknown) => this.#text(fn, () => mark("p", p)),
		plus: (p: number, left: () => unknown, right: () => unknown) => {
			const a = left();
			const b = right();
			// `+` joins strings; a value not known may be a number, which it would add.
			const isString = (x: unknown) =>
				typeof x === "string" && !BARE_PARAM.test(x);
			if (!hasParam(a) && !hasParam(b)) return (a as number) + (b as number);
			return isString(a) || isString(b) ? `${a}${b}` : mark("p", p);
		},
		prop: (fn: () => unknown) =>
			attempt(
				() => {
					const value = fn();
					// A page renders only what its ids are: one made of values not known is not known.
					if ((context.getStore() as Context).page && hasParam(value))
						unknown();
					return value;
				},
				() => NOT_KNOWN,
			),
		spread: (fn: () => unknown) =>
			attempt(
				() => ({ ...(fn() as object) }),
				() => ({ [mark("s", this.#unnamed++)]: true }),
			),
		slot: (fn: () => unknown) =>
			this.#text(fn, () => mark("n", this.#unnamed++)),
		body: async (k: number, ...values: unknown[]) => {
			const ctx = context.getStore() as Context;
			const { module, params, statements, returning } = this.#bodies[k] as Body;
			const scope = Object.create(this.#scopes.get(module) as object);
			Object.defineProperty(scope, "$$scope", { value: scope });
			// Astro passes a component's function its result, its props and its slots.
			if (ctx.page === "component" && ctx.ancestry.length === 0)
				values[2] = ANY_SLOTS;
			for (const [i, name] of params.entries())
				Object.defineProperty(scope, name, {
					value: this.#views.get(values[i] as object) ?? values[i],
				});
			this.#patch(values[0] as Record<string, unknown>);
			if (ctx.page && ctx.ancestry.length > 0)
				for (const prop of Object.values(values[1] as object))
					this.#knowAll(prop);
			const inner = { ...ctx, ancestry: [...ctx.ancestry, module.file] };
			return context.run(inner, async () => {
				const last = statements.at(-1) as Node;
				let mayReturn = false;
				for (const statement of inOrder(statements.slice(0, -1))) {
					const ran = await this.realm.declare(module, scope, statement);
					// A `return` ends the function before its template, which Astro then does not render.
					if (ran.returned) return this.runtime.render([""] as never);
					mayReturn ||= !ran.known && returning.has(statement);
				}
				// It returns the template, each `{…}` of which is wrapped: it is known.
				const { value } = await this.realm.run(
					scope,
					module.edits.slice(last.start, last.end),
				);
				// Rendered, or not.
				return mayReturn
					? this.runtime.render(
							[mark("f"), mark("w") + mark("F")] as never,
							value as never,
						)
					: value;
			});
		},
	};

	/**
	 * The mark of an id Astro renders with a value, which the browser keeps: its text in the
	 * table; null for one it renders without.
	 */
	#idMark(value: unknown, hole: number | null): string | null {
		const rendered = this.runtime.addAttribute(value as never, "id" as never);
		return String(rendered).endsWith('"')
			? mark("v", this.ids.push({ value: String(value), hole }) - 1)
			: null;
	}

	/**
	 * The objects in the props a page passes are known as they are, but those known only as
	 * themselves (an object that may change, bound to a name; `Astro`), whose properties are not.
	 */
	#knowAll(value: unknown) {
		if (typeof value !== "object" || value === null || this.#known.has(value))
			return;
		let items: unknown[];
		try {
			// What it reads, not known, marks no evaluation but this one.
			[items] = tracked(() => Object.values(value));
		} catch {
			return;
		}
		this.#known.add(value);
		for (const item of items) this.#knowAll(item);
	}

	/**
	 * What a component may render of a value it is passed: what an array or a plain object holds,
	 * each object once. Not a text or a number, which Astro renders as text.
	 */
	#contents(value: unknown, seen = new Set<unknown>()): unknown[] {
		if (Object(value) !== value || seen.has(value)) return [];
		seen.add(value);
		return attempt(
			() => {
				if (this.#known.has(value as object)) return [value];
				const prototype = Object.getPrototypeOf(value);
				return Array.isArray(value) ||
					(prototype && Object.getPrototypeOf(prototype) === null)
					? Object.values(value as object).flatMap((v) =>
							this.#contents(v, seen),
						)
					: [value];
			},
			() => [value],
		);
	}

	/**
	 * `Astro` as the build knows it: `site`, `generator`, the props and slots of a component a
	 * page renders, and the route of the page; anything else is not known.
	 */
	#patch(result: Record<string, unknown>) {
		// A result is one request's: each `{…}`, where a component's tag is, renders in its own.
		const create = result.createAstro as (...args: unknown[]) => object;
		result.createAstro = (...args: unknown[]) => {
			const { props, self, ...page } = create.apply(result, args) as {
				props: unknown;
				self: unknown;
				slots: { render(name: unknown, args?: unknown): unknown };
			};
			const { slots } = page;
			const render = slots.render.bind(slots);
			// Astro renders a slot given what is not an array as given none, and warns of it.
			Object.defineProperty(slots, "render", {
				value: (name: unknown, args: unknown) =>
					render(name, Array.isArray(args) ? args : []),
			});
			// As in a page, where the rest is of the page's, not the object's own.
			const astro = Object.assign(Object.create(page), { props, self });
			const ctx = context.getStore() as Context;
			const known: Record<PropertyKey, unknown> = {
				// The runtime names its own version.
				generator: GENERATOR,
				...(ctx.page ? ctx.route : {}),
				...(ctx.ancestry.length === 1 ? { props: opaque({}) } : {}),
				...(!ctx.page || (ctx.page === "component" && ctx.ancestry.length === 1)
					? { slots: opaque({}) }
					: {}),
			};
			const own = (key: PropertyKey) =>
				["props", "slots", "site", "self"].includes(key as string);
			return new Proxy(astro, {
				get: (target, key) =>
					key in known
						? known[key]
						: own(key)
							? Reflect.get(target, key)
							: unknown(),
				has: (target, key) =>
					key in known || (own(key) ? Reflect.has(target, key) : unknown()),
			});
		};
	}

	/** Astro's runtime as compiled templates import it, what renders components, slots and HTML wrapped. */
	#external(namespace: Record<string, unknown>) {
		const real = this.runtime;
		if (namespace !== (real as object)) return null;
		const maybe = (...content: unknown[]) => [mark("m"), ...content, mark("M")];
		/** HTML not known, which may leave markup unfinished, around what may render in it. */
		const unknownHTML = (...content: unknown[]) => [
			mark("x"),
			...maybe(...content),
		];
		return {
			...namespace,
			render: (...args: never[]) => {
				const template = real.render(...args) as object;
				this.#known.add(template);
				return template;
			},
			// Without what it adds to the page's head (`server:defer`, `transition:*`), which Astro would
			// run it for before the page, outside the tag that renders it.
			createComponent: (factory: never, file: never) => {
				const component = real.createComponent(factory, file) as object;
				// Its text is the runtime's code, as a function's is the compiler's: not known.
				Object.defineProperty(component, "toString", { value: unknown });
				this.#components.set(component, file);
				this.#known.add(component);
				return component;
			},
			spreadAttributes: (values: object = {}, ...rest: never[]) =>
				real.spreadAttributes(withoutDirectives(values) as never, ...rest),
			unescapeHTML: (...args: never[]) => [
				mark("r"),
				real.unescapeHTML(...args),
				mark("R"),
			],
			renderSlot: (...args: never[]) => {
				const ctx = context.getStore() as Context;
				if (ctx.page && (args[1] as unknown) !== ANY_SLOT)
					return real.renderSlot(...args);
				// A slot of the template checked: what is passed to it is not known, and its fallback
				// may render.
				return unknownHTML(args[2]);
			},
			renderComponent: (...args: never[]) => {
				const [result, name, component, props, given = {}] = args as unknown[];
				const ctx = context.getStore() as Context;
				const names = Object.keys(given as object);
				const unnamed = names.findLastIndex((n) => n.startsWith(UNNAMED));
				// A slot named by what is not known may replace a pass before it, or be replaced.
				const slots = Object.fromEntries(
					names.map((n, i) => {
						const slot = (given as Record<string, (r: unknown) => unknown>)[
							n
						] as (r: unknown) => unknown;
						return [
							n,
							i > unnamed || i === names.length - 1
								? slot
								: (r: unknown) => maybe(slot(r)),
						];
					}),
				);
				if (typeof component === "string" || component === real.Fragment) {
					// The browser keeps the first `id` Astro renders: its value is in the table. An
					// attribute not known, whose value Astro escapes, is left out, as the parser reads
					// one set at run time (`start`), with a mark; a Fragment renders none.
					const passed = Object.entries(withoutDirectives(props as object));
					const known = passed.filter(([, value]) => value !== NOT_KNOWN);
					if (known.length < passed.length) known.push([mark("a"), true]);
					const attributes = Object.fromEntries(
						known.map(([key, value]) => [
							key,
							key.toLowerCase() === "id"
								? (this.#idMark(value, null) ?? value)
								: value,
						]),
					);
					return real.renderComponent(
						...([result, name, component, attributes, slots] as never[]),
					);
				}
				this.nests = true;
				// A component in the types: its own HTML, which is not read, is not known.
				if (!ctx.page)
					return unknownHTML(
						...Object.values(slots).map((slot) => slot(result)),
						...this.#contents(Object.values(props as object)).map(
							async (value) =>
								this.#html((await this.#renderValue(value)) ?? ""),
						),
					);
				if (unnamed !== -1) unknown();
				// A server island renders its fallback: its component renders in a request of its own, and
				// what it renders is not known here.
				if (
					"server:component-directive" in (props as object) &&
					this.#components.has(component as object)
				)
					return [mark("x"), slots.fallback?.(result)];
				const file = this.#components.get(component as object);
				// Nor is what a component renders in itself.
				if (file !== undefined && ctx.ancestry.includes(file)) return mark("x");
				const n =
					this.instances.push({
						file: file as string,
						name: name as string,
						hole: (this.#frames.at(-1) as Frame).hole,
					}) - 1;
				// Astro rejects a component not known (Vite gives `undefined` for an export whose value is
				// not), which makes the `{…}` not known.
				return [
					mark("c", n),
					real.renderComponent(
						...([
							result,
							name,
							component,
							this.#passed(props as Record<string, unknown>),
							slots,
						] as never[]),
					),
					mark("C"),
				];
			},
		};
	}

	/** Puts the marks and the helpers into the code of an `.astro` module. */
	#instrument(module: Module, scope: object) {
		Object.defineProperty(scope, "$$scope", { value: scope });
		this.#scopes.set(module, scope);
		if (module.template === null) return;
		const { edits } = module;
		const { dependencies } = this.realm;
		// The names the runtime is imported as: those of the import of `createComponent`.
		const runtime = new Set(
			(module.program.body as Node[]).flatMap((s) => {
				const [d] = (s.declarations ?? []) as Node[];
				const call = runnerImport(module, d);
				const options = (call?.arguments as Node[] | undefined)?.[1];
				const names = (options?.properties as Node[] | undefined)?.find(
					(p) => (p.key as Node).value === "importedNames",
				)?.value as Node | undefined;
				const imported = (names?.elements as Node[] | undefined)?.some(
					(e) => e.value === "createComponent",
				);
				return imported ? patternNames(dependencies, d?.id as Node) : [];
			}),
		);
		/** The runtime function a callee names (`X.render`, `(0, X.render)`). */
		const runtimeName = (callee: unknown) => {
			let node = callee as Node | undefined;
			if (node?.type === "SequenceExpression")
				node = (node.expressions as Node[]).at(-1) as Node;
			return node?.type === "MemberExpression" &&
				runtime.has((node.object as Node).name as string)
				? ((node.property as Node).name as string)
				: undefined;
		};
		// The templates that run, with those Astro's compile wrote, in the order they start: the
		// map Vite passes on may place no element of them, as when `vite:define` prints the
		// module again.
		// It may write TypeScript: read it into the AST the code that runs is read into.
		const compiled = dependencies.parseSync(
			module.id,
			compiledOf(module).code,
			{
				lang: "ts",
				astType: "js",
				preserveParens: false,
			},
		).program as unknown as Node;
		// Not always its first statement: another plugin may put an import before it.
		const runtimeImport = (compiled.body as Node[]).find(
			(s) => (s.source as Node | null)?.value === "astro/compiler-runtime",
		) as Node;
		const render = (
			(runtimeImport.specifiers as Node[]).find(
				(x) => (x.imported as Node).name === "render",
			) as Node
		).local as Node;
		const written = nodesOf(
			dependencies,
			"TaggedTemplateExpression",
			compiled,
		).filter((t) => (t.tag as Node).name === render.name);
		const all = finderOf(
			dependencies,
			[
				...FUNCTIONS,
				"ClassDeclaration",
				"ClassExpression",
				"VariableDeclaration",
				"CatchClause",
				"TryStatement",
				"ReturnStatement",
				"AwaitExpression",
				"YieldExpression",
				"CallExpression",
				"ChainExpression",
				"ConditionalExpression",
				"LogicalExpression",
				"AssignmentExpression",
				"UpdateExpression",
				"UnaryExpression",
				"NewExpression",
				"ForInStatement",
				"ForOfStatement",
				"Property",
				"TaggedTemplateExpression",
			],
			module.program,
		);
		const run = all("TaggedTemplateExpression").filter(
			(t) => runtimeName(t.tag) === "render",
		);
		const raws = (templates: Node[]) =>
			JSON.stringify(
				templates.map((t) =>
					((t.quasi as Node).quasis as Node[]).map(
						(q) => (q.value as { raw: string }).raw,
					),
				),
			);
		if (raws(run) !== raws(written))
			throw new Error(
				`[starbind] ${module.file}: a Vite plugin after Astro's compile changed the markup its templates write.`,
			);
		const twins = new Map<Node, Node>();
		for (const [i, t] of run.entries())
			for (const key of ["quasis", "expressions"])
				for (const [j, node] of ((t.quasi as Node)[key] as Node[]).entries())
					twins.set(
						node,
						(((written[i] as Node).quasi as Node)[key] as Node[])[j] as Node,
					);
		/** Where a quasi or `{…}` of a template that runs is in the code Astro's compile wrote. */
		const twin = (node: Node) => twins.get(node) as Node;
		const functions = all(...FUNCTIONS);
		const waiting = all("AwaitExpression", "YieldExpression");
		const returns = all("ReturnStatement");
		/** The `try` blocks whose `catch` may go on past what they return. */
		const caught = all("TryStatement")
			.filter((n) => n.handler)
			.map((n) => n.block as Node);
		const declaring = all(
			"VariableDeclaration",
			"CatchClause",
			"FunctionDeclaration",
			"ClassDeclaration",
		);
		const bodies = [
			...functions,
			...all("ClassDeclaration", "ClassExpression"),
		].map((n) => n.body as Node);
		/**
		 * The names a function, or a class's `static` block, declares for the code in it: its name,
		 * parameters and declarations.
		 */
		const namesDeclaredBy = (fn: Node) => [
			...((fn.params ?? []) as Node[]).flatMap((p) =>
				patternNames(dependencies, p),
			),
			...declaredNames(dependencies, fn),
			...ownOf(
				declaring,
				fn,
				// It may be the body of the function around it: `(a) => (b) => …`.
				bodies.filter((b) => b !== fn.body && b !== fn),
			).flatMap((n) =>
				n.type === "CatchClause" && n.param
					? patternNames(dependencies, n.param as Node)
					: declaredNames(dependencies, n),
			),
		];
		const site = (at: number) => this.sites.push({ module, at }) - 1;
		const piece = (source: Node) => this.pieces.push(source) - 1;

		/**
		 * The values components' tags give that write no markup: each is not known on its own. So a
		 * test in a prop, if not known, leaves the prop not known: to go each way would render the
		 * component, and those in it, for each way of them all together.
		 */
		const given = new Set<Node>();
		/**
		 * Whether code awaits a value, or yields one, but in what is not known on its own: a
		 * template's `{…}`, or what a component's tag gives.
		 */
		const awaits = (code: Node) =>
			ownOf(waiting, code, [...functions, ...given, ...run]).length > 0;
		/**
		 * Has a helper, whose call `call` starts, give the value of some code, marked if not known:
		 * one the code awaits is the request's, and the function a helper calls may not await it.
		 */
		const guard = (code: Node, call: string) => {
			if (awaits(code))
				edits.replace(code.start, code.end, `${call}$sb.unknown)`);
			else edits.wrap(code.start, code.end, `${call}()=>(`, "))");
		};

		/**
		 * Wraps the values of an id's expression, each of which may be a parameter: the source
		 * writes the same expression.
		 */
		const pieces = (node: Node, source: Node): void => {
			const src = strip(source);
			if (node.type === "TemplateLiteral")
				for (const [i, e] of (node.expressions as Node[]).entries())
					pieces(e, (src.expressions as Node[])[i] as Node);
			else if (node.type === "BinaryExpression" && node.operator === "+") {
				const left = node.left as Node;
				const right = node.right as Node;
				const p = piece(src);
				edits.wrap(node.start, node.end, `$sb.plus(${p},()=>(`, "))");
				// With the `( )` each side is in, of which the `+` between them may leave a half.
				edits.replace(node.start, left.start, "");
				edits.replace(left.end, right.start, "),()=>(");
				edits.replace(right.end, node.end, "");
				pieces(left, src.left as Node);
				pieces(right, src.right as Node);
			} else guard(node, `$sb.piece(${piece(src)},`);
		};

		/** Whether code writes markup: a `render` template in it. */
		const writesMarkup = (node: Node) => run.some((t) => isIn(t, node));
		/**
		 * Passes on a value a tag gives (a prop, a spread, a slot's name), marked if not known; one
		 * that writes markup it may render is not known as the hole it is in. `id`: the expression
		 * the source writes for an `id`, each value of which is marked on its own.
		 */
		const known = (value: Node, helper: string, id?: Node) => {
			const isPlain = !writesMarkup(value);
			if (isPlain && id)
				edits.wrap(value.start, value.end, `$sb.${helper}(()=>(`, "))");
			else if (isPlain) guard(value, `$sb.${helper}(`);
			if (id) pieces(value, id);
			if (isPlain) given.add(value);
		};
		const newHole = (
			at: number,
			attribute: string | null,
			expression: Node | null = null,
			outer: Hole | null = null,
		) =>
			this.holes.push({
				module,
				at,
				outer,
				nested: [],
				tests: new Map(),
				attribute,
				expression,
				isHtml: false,
				json: null,
			}) - 1;
		/** The function that tells whether what a `{…}` writes is text; `null` where it may not be. */
		const textIf = (node: Node): string => {
			if (PRIMITIVE.has(node.type) || isJoin(node)) return "()=>true";
			if (node.type === "Identifier") return `()=>$sb.isText(()=>${node.name})`;
			return (node.callee as Node | undefined)?.name === "String" &&
				node.type === "CallExpression"
				? "()=>String===$sb.String"
				: "null";
		};

		/** The values custom elements' tags give a `data-…`, with the attribute of each. */
		const elementProps = new Map<Node, Node>();
		/**
		 * The props of a component's tag: props and spreads not known marked, ids made of their
		 * values.
		 */
		const componentProps = (call: Node, props: Node) => {
			const element = sourceNode(module, twin(call).start, "JSXOpeningElement");
			const attributes = ((element?.attributes ?? []) as Node[]).filter(
				(a) => a.type === "JSXAttribute",
			);
			const sources = attributes.filter(
				(a) => ((a.name as Node).name as string).toLowerCase() === "id",
			);
			// The compiler writes a custom element's tag as its name.
			const isElement =
				typeof (call.arguments as Node[])[2]?.value === "string";
			let i = 0;
			for (const p of props.properties as Node[]) {
				if (p.type === "SpreadElement") {
					known(p.argument as Node, "spread");
					continue;
				}
				// The compiler writes each key a tag gives as a string.
				const name = (p.key as Node).value;
				const isId = !p.computed && String(name).toLowerCase() === "id";
				const own = attributes.find((a) => (a.name as Node).name === name);
				if (isElement && own && DATA.test(String(name)))
					elementProps.set(p.value as Node, own);
				const source = isId
					? (sources[i++]?.value as Node | null | undefined)
					: null;
				// A value written in HTML, a string or none, is known.
				known(p.value as Node, "prop", source?.expression as Node | undefined);
			}
		};

		/** What some code is in; `reads`: what reads its value. */
		interface Around {
			code: Node;
			inHole: Hole | null;
			shadowed: string[];
			reads: Reads;
		}
		/** What the code met so far is in, that in other code after it: `marking` goes from outside in. */
		const arounds: Around[] = [
			{ code: module.program, inHole: null, shadowed: [], reads: null },
		];
		/** Says what some code is in, before `marking` comes to it. */
		const put = (
			code: Node | null | undefined,
			inHole: Hole | null,
			shadowed: string[],
			reads: Reads = null,
		) => {
			if (!code) return;
			if (
				constants.has(inHole) &&
				!/^(Conditional|Logical)Expression$/.test(code.type)
			)
				inHole = null;
			if (reads === "html") {
				// With no test in it, a join is text whatever it changes.
				const text = !isJoin(code)
					? textIf(code)
					: tests.some((t) => isIn(t, code))
						? stillIf([code])
						: "[]";
				const helper = isJoin(code) ? "joined" : "text";
				if (text && text !== "null")
					edits.wrap(code.start, code.end, `$sb.${helper}(${text},()=>(`, "))");
				// Astro renders the text of a primitive, not markup in what makes it.
				if (PRIMITIVE.has(code.type)) inHole = reads = null;
			}
			arounds.push({ code, inHole, shadowed, reads });
		};
		/** The components' functions, whose statements the realm runs, which binds their names. */
		const components = new Set<Node>();
		/** What code in a test reads of the values in it. */
		const innerOf = (reads: Reads) =>
			reads && reads !== "html" ? "more" : null;
		/** A handler of a node, given what it is in. */
		const on =
			(handle: (node: Node, around: Around) => void) => (node: unknown) => {
				const n = node as Node;
				const around = arounds.findLast((a) => isIn(n, a.code)) as Around;
				handle(
					n,
					around.code === n
						? around
						: { ...around, reads: innerOf(around.reads) },
				);
			};
		const onTest = on((node, { inHole, shadowed, reads }) => {
			if (!inHole) return;
			const { left, right, consequent, alternate, operator } = node;
			const test = (node.test ?? left) as Node;
			const values = [consequent, alternate, right] as (Node | undefined)[];
			if (operator && reads && !DECIDED[reads].includes(operator as string)) {
				for (const n of [test, ...values]) put(n, inHole, shadowed, "more");
				return;
			}
			const text = reads === "html" ? textIf(test) : "null";
			guard(test, `$sb.test(${test.end},${text},`);
			put(test, inHole, shadowed, operator === "??" ? "nullish" : "truth");
			for (let hole: Hole | null = inHole; hole; hole = hole.outer)
				hole.tests.set(test.end, {
					test,
					// `a && X` renders `a` when `a` is falsy; `a || X`, `a ?? X` and `a ? X : Y`
					// render what they write first when it is truthy.
					first: operator !== "&&",
				});
			for (const n of values) put(n, inHole, shadowed, reads);
		});
		const onScope = (namesOf: (node: Node) => string[]) =>
			on((node, { inHole, shadowed, reads }) => {
				if (!components.has(node))
					put(node, inHole, [...shadowed, ...namesOf(node)], innerOf(reads));
			});
		const onFunction = onScope(namesDeclaredBy);
		const tests = all("ConditionalExpression", "LogicalExpression");
		const chains = all("ChainExpression");
		const calls = all("CallExpression");
		const constructions = all("NewExpression");
		/** What changes something, or may. */
		const changes = [
			...all(
				"AssignmentExpression",
				"UpdateExpression",
				"ForInStatement",
				"ForOfStatement",
			),
			...all("UnaryExpression").filter((n) => n.operator === "delete"),
			...all("TaggedTemplateExpression").filter((t) => !run.includes(t)),
		];
		const textOf = (node: Node) => edits.code.slice(node.start, node.end);
		/**
		 * The code of the functions some code calls, which changes nothing if they do not (`#isStill`);
		 * null if it may, or calls what is not read without running it.
		 */
		const stillIf = (codes: Node[]): string | null => {
			const inThem = (nodes: Node[]) =>
				nodes.filter((n) => codes.some((code) => isIn(n, code)));
			if (inThem(changes).length > 0) return null;
			// What only the code itself gives a value.
			const own = new Set(inThem(functions).flatMap(namesDeclaredBy));
			const isOwn = (node: Node): boolean =>
				node.type === "MemberExpression"
					? isOwn(node.object as Node)
					: own.has(node.name as string);
			const reads = new Set<string>();
			for (const call of inThem([...calls, ...constructions])) {
				if (runtimeName(call.callee)) continue;
				const callee = calledBy(call);
				if (isFunction(callee)) continue;
				const method = methodOf(call);
				const like = method && likeOf(method.on, textOf);
				if (!isName(callee) && !like) return null;
				const passed = CALLS_PASSED.test(method?.name ?? "")
					? (call.arguments as Node[]).filter(
							(a) => !NO_NAMED_FUNCTION.test(a.type),
						)
					: [];
				if (!passed.every(isName)) return null;
				const named = [...(isName(callee) ? [callee] : []), ...passed];
				if (named.some(isOwn)) return null;
				for (const name of named) reads.add(textOf(name));
				if (!isName(callee)) reads.add(`${like}.${method?.name}`);
			}
			return `[${[...reads].map((read) => `()=>${read}`).join()}]`;
		};
		/** What a call calls (`(0, X.f)()` calls `X.f`). */
		const calledBy = ({ callee }: Node) =>
			((callee as Node).expressions as Node[] | undefined)?.at(-1) ??
			(callee as Node);
		/** The code that gives those of some functions the build may not know; null if none is one. */
		const functionsOf = (nodes: Node[]) => {
			if (nodes.some(isFunction)) return "$sb.unknown";
			const names = nodes.filter(isName);
			return names.length > 0 ? `()=>[${names.map(textOf).join()}]` : null;
		};
		/**
		 * Has a call with tests in it run knowing the functions it calls whichever way the tests go:
		 * what it calls, and what a method of an array with an item passes each. Where one is not
		 * known, nor is the call. An array Astro renders that may have no item is a `{…}` of its own.
		 */
		const onCall = on((node, { inHole, shadowed, reads }) => {
			if (!inHole || runtimeName(node.callee)) return;
			const args = node.arguments as Node[];
			const method = methodOf(node);
			// Of an array filtered by `Boolean`, Astro renders what it would of the array, but `0`.
			if (
				reads === "html" &&
				method?.name === "filter" &&
				(method.on.elements as unknown[] | undefined)?.length &&
				args[0]?.name === "Boolean"
			) {
				edits.wrap(args[0].start, args[0].end, "$sb.boolean(()=>", ")");
				filtered.add(method.on);
				put(method.on, inHole, shadowed, reads);
				return;
			}
			if (
				!tests.some((t) => isIn(t, node)) ||
				// What is after it in the chain may not run.
				chains.some((c) => isIn(node, c)) ||
				awaits(node)
			)
				return;
			const still = stillIf([node]);
			if (!still) return;
			const passed =
				reads === "html" ? functionsOf(passedTo(node) ?? []) : null;
			if (passed) {
				const k = newHole(inHole.at, inHole.attribute, null, inHole);
				edits.wrap(
					node.start,
					node.end,
					`$sb.inner(${k},()=>(`,
					`),$$scope,${passed},${still})`,
				);
				put(node, this.holes[k] as Hole, shadowed);
				return;
			}
			const called = calledBy(node);
			const hasItem =
				method?.on.type === "ArrayExpression" &&
				(method.on.elements as (Node | null)[]).some(
					(item) => item && item.type !== "SpreadElement",
				);
			const functions = functionsOf([
				// One written where it is called runs as it is written.
				...(isFunction(called) ? [] : [called]),
				...(hasItem && CALLS.test(method.name) ? args.slice(0, 1) : []),
			]);
			if (functions)
				edits.wrap(
					node.start,
					node.end,
					`$sb.call(${functions},${still},()=>(`,
					"))",
				);
		});
		/** The arrays filtered by `Boolean`. */
		const filtered = new Set<Node>();
		/**
		 * Has an item of an array Astro renders be a `{…}` of its own, but one it writes. What a
		 * `{…}` gives is a promise: `isFiltered`, it gives nothing for what `Boolean` leaves out.
		 */
		const putItem = (
			item: Node,
			{ inHole, shadowed }: Around,
			isFiltered: boolean,
		) => {
			if (!inHole || /^(TaggedTemplateExpression|Literal)$/.test(item.type))
				return put(item, inHole, shadowed, "html");
			const k = newHole(inHole.at, inHole.attribute, null, inHole);
			const hole = this.holes[k] as Hole;
			if (item.type === "SpreadElement") {
				const { start, end } = item.argument as Node;
				edits.wrap(
					start,
					end,
					`[$sb.inner(${k},()=>[...(`,
					`)]${isFiltered ? ".filter((x)=>x)" : ""},$$scope)]`,
				);
				return put(item.argument as Node, hole, shadowed);
			}
			edits.wrap(
				item.start,
				item.end,
				`$sb.inner(${k},()=>(`,
				`)${isFiltered ? '||""' : ""},$$scope)`,
			);
			put(item, hole, shadowed, "html");
		};
		const marking = new dependencies.Visitor({
			CallExpression: onCall,
			TaggedTemplateExpression: on((node, { inHole, shadowed }) => {
				if (!run.includes(node)) return;
				for (let hole = inHole; hole; hole = hole.outer)
					hole.nested.push({ node, shadowed });
				// The templates and tests in it are those of its own `{…}`.
				put(node, null, shadowed);
				const quasi = node.quasi as Node;
				for (const q of quasi.quasis as Node[])
					for (const m of edits.code
						.slice(q.start, q.end)
						.matchAll(/<[A-Za-z]/g)) {
						const at = q.start + m.index;
						edits.replace(at, at, mark("e", site(twin(q).start + m.index)));
					}
				for (const e of quasi.expressions as Node[]) {
					const name = runtimeName((e as { callee?: unknown }).callee);
					// Astro counts the `<template>`s open in the request that renders them, by these two.
					if (name !== "templateEnter" && name !== "templateExit")
						visitHole(e, shadowed);
				}
			}),
			// What a component's tag gives is not in the `{…}` the tag is in.
			Property: on(({ computed, value }, { shadowed }) => {
				if (computed || !given.has(value as Node)) return;
				put(value as Node, null, shadowed);
				jsonIn(elementProps.get(value as Node), shadowed);
			}),
			// Astro renders each item of an array.
			ArrayExpression: on((node, around) => {
				if (around.reads !== "html") return;
				const items = (node.elements as (Node | null)[]).filter((i) => !!i);
				// Those whose tests may decide what others read.
				const still = stillIf(
					items.slice(0, -1).filter((i) => tests.some((t) => isIn(t, i))),
				);
				if (around.inHole && still !== "[]")
					edits.wrap(
						node.start,
						node.end,
						`$sb.array(${still},${filtered.has(node)},()=>(`,
						"))",
					);
				for (const item of items) putItem(item, around, filtered.has(node));
			}),
			SequenceExpression: on((node, { inHole, shadowed, reads }) =>
				put((node.expressions as Node[]).at(-1), inHole, shadowed, reads),
			),
			ConditionalExpression: onTest,
			LogicalExpression: onTest,
			FunctionExpression: onFunction,
			ArrowFunctionExpression: onFunction,
			FunctionDeclaration: onFunction,
			StaticBlock: onFunction,
			// Its name is declared inside it.
			ClassExpression: onScope((node) => declaredNames(dependencies, node)),
		});

		/** The holes of the values of `const`s, forked on the tests that choose the value alone. */
		const constants = new Set<Hole | null>();
		/** Statements the realm runs, which binds their names: a `{…}` may write that of a `const`. */
		const visitStatements = (statements: Node[]) => {
			for (const statement of statements)
				for (const d of statement.type === "VariableDeclaration" &&
				statement.kind === "const"
					? (statement.declarations as Node[])
					: []) {
					const value = d.init as Node;
					const isAwaited = awaits(value);
					if (
						(d.id as Node).type !== "Identifier" ||
						!(isAwaited
							? PRIMITIVE.has(value.type)
							: MAY_BE_TEXT.test(value.type)) ||
						writesMarkup(value)
					)
						continue;
					if (isAwaited) {
						// It runs once: a promise it makes is not made again for each way its tests go.
						edits.wrap(
							value.start,
							value.end,
							"(await $sb.later(async()=>(",
							")))[0]",
						);
						continue;
					}
					const k = newHole(value.start, null);
					edits.wrap(value.start, value.end, `$sb.value(${k},()=>(`, "))");
					constants.add(this.holes[k] as Hole);
					put(value, this.holes[k] as Hole, [], "html");
				}
		};

		/** The JSON an attribute writes, if its value is JSON. */
		const jsonIn = (
			attribute: Node | null | undefined,
			shadowed: string[],
		): JsonAttribute | null => {
			// A string, or no value, has no expression.
			const value = attribute?.value as Node | null | undefined;
			const expression = value?.expression as Node | undefined;
			if (!attribute || !expression) return null;
			const json = jsonOf(expression, module.constants, shadowed);
			if (json === null) return null;
			const written = {
				...json,
				module,
				attribute,
				expression,
				breaks: undefined,
			};
			this.json.push(written);
			return written;
		};
		const visitHole = (e: Node, shadowed: string[]) => {
			const name = runtimeName((e as { callee?: unknown }).callee);
			const [value, attribute] = (e.arguments ?? []) as Node[];
			const hole = (attributeName: string | null, expression?: Node) =>
				newHole(twin(e).start, attributeName, expression);
			/** The attribute the `{…}` is compiled from. */
			const source = () => sourceNode(module, twin(e).start, "JSXAttribute");
			const named =
				name === "addAttribute" && typeof attribute?.value === "string"
					? attribute.value
					: undefined;
			if (named?.toLowerCase() === "id") {
				const v = value as Node;
				// The source writes the id's expression in `{…}`.
				const expression = ((source() as Node).value as Node)
					.expression as Node;
				const k = hole("id", expression);
				const whole = piece(expression);
				edits.replace(e.start, v.start, `$sb.id(${k},${whole},()=>(`);
				edits.replace(v.end, e.end, "))");
				pieces(v, expression);
				return put(e, null, shadowed);
			}
			if (named !== undefined || name === "spreadAttributes") {
				const k = hole(named ?? null);
				guard(e, `$sb.attr(${k},`);
				if (named !== undefined && DATA.test(named)) jsonIn(source(), shadowed);
				return put(e, null, shadowed);
			}
			const k = hole("");
			// The compiler writes it for `set:html` alone.
			if (name === "unescapeHTML")
				Object.assign(this.holes[k] as Hole, {
					isHtml: true,
					json: jsonIn(source(), shadowed),
				});
			// A value a hole awaits is the request's: the hole is not known.
			const isAwaited = awaits(e);
			if (isAwaited)
				edits.replace(e.start, e.end, `$sb.hole(${k},null,$$scope)`);
			else edits.wrap(e.start, e.end, `$sb.hole(${k},()=>(`, "),$$scope)");
			put(e, this.holes[k] as Hole, shadowed, isAwaited ? null : "html");
		};

		// What a component's tag gives, before the `{…}` the tag is in.
		for (const call of calls) {
			const props = (call.arguments as Node[])[3];
			if (
				runtimeName(call.callee) === "renderComponent" &&
				props?.type === "ObjectExpression"
			)
				componentProps(call, props);
		}
		for (const { computed, key, value } of all("Property")) {
			// A slot named by an expression: `{ [name]: ($$result) => … }`.
			const slot = value as Node;
			if (
				computed &&
				isFunction(slot) &&
				((slot.params as Node[])[0]?.name as string) === REQUEST
			)
				known(key as Node, "slot");
		}
		visitStatements(module.program.body as Node[]);
		for (const { callee, arguments: args } of calls) {
			const [fn] = args as Node[];
			if (
				runtimeName(callee) !== "createComponent" ||
				fn?.type !== "ArrowFunctionExpression"
			)
				continue;
			components.add(fn);
			const body = fn.body as Node;
			const params = (fn.params as Node[]).map((p) => p.name as string);
			const statements = body.body as Node[];
			const returning = new Set(
				statements.filter((s) => ownOf(returns, s, functions).length > 0),
			);
			const k =
				this.#bodies.push({ module, params, statements, returning }) - 1;
			// A `return` before the template's, unless a `catch` may go on past it, returns for
			// certain once reached by what is known.
			for (const s of statements.slice(0, -1))
				for (const r of ownOf(returns, s, [...functions, ...caught]))
					edits.wrap(r.start, r.end, "{$sb.returns();", "}");
			edits.replace(
				body.start,
				body.end,
				`{return $sb.body(${k},${params.join()})}`,
			);
			visitStatements(statements);
		}
		marking.visit(module.program as never);
	}
}

/** What a template rendered: its HTML, marked, by the renderer that marked it. */
export interface Rendered {
	html: string;
	/** Whether it has a component in it. */
	nests: boolean;
	/** Whether it exports that, as a page, it is a partial, or may. */
	isPartial: boolean;
	renderer: Renderer;
	module: Module;
	/** The files it reads, as the module runner ran it: its own, and its imports'. */
	files: Set<string>;
}

/** A template Astro cannot build, which it reports: its file, and the module that failed. */
interface Reported {
	html: null;
	files: Set<string>;
}

/** The templates of a Vite server, run by one module runner. */
interface Templates {
	/** A template's component, rendered on its own, or with the components it renders (`Context`). */
	render(
		file: string,
		page: Context["page"],
		route: Route | null,
	): Promise<Rendered | Reported>;
	close(): Promise<void>;
}

/**
 * What Astro's compile wrote for each `.astro` module, by the module's id, in each environment:
 * Vite gives an environment's own to a plugin that runs in it.
 */
export type Compiled = ReturnType<
	typeof import("vite").perEnvironmentState<Map<string, Compile>>
>;

/**
 * The environment of a server the templates run in: Astro's own, which runs in Node whatever the
 * adapter. Not `ssr`, the one its pages run in: Vite tells only the first runner that asks for a
 * module after a change, which would be a check's, that the module has changed.
 */
export const templateEnvironment = ({ environments }: ViteDevServer) =>
	environments.astro as RunnableDevEnvironment;

/**
 * Gives Astro's own environment what the templates find only in `ssr`: how it resolves imports,
 * and its `define`, where Node runs `ssr` too; else only the names of the modules built into its
 * runtime, which Node does not have, so that what they hold is not known; and the pages the app's
 * manifest reads (`astro:actions`, `astro:config/server`), of which there are none, as Astro gives
 * them only to the environments that serve or build pages. Its modules are as in an app without an
 * adapter, not bundled: the bundle Cloudflare's asks for is made once the server listens, and has
 * another copy of Astro's runtime than the templates ran with before.
 */
export function astroEnvironment(): Plugin {
	const id = "\0starbind-pages";
	return {
		name: "vite-plugin-starbind-environment",
		configResolved({ environments }) {
			const { ssr, astro } = environments as Record<
				"ssr" | "astro",
				ResolvedConfig["environments"][string]
			>;
			// An adapter whose runtime is not Node makes the environment itself.
			if (ssr.dev.createEnvironment === astro.dev.createEnvironment)
				Object.assign(astro, { resolve: ssr.resolve, define: ssr.define });
			else
				astro.resolve.builtins = [
					...astro.resolve.builtins,
					...ssr.resolve.builtins,
				];
			Object.assign(astro.optimizeDeps, { noDiscovery: true, include: [] });
		},
		applyToEnvironment: (environment) => environment.name === "astro",
		resolveId: {
			filter: { id: /^virtual:astro:pages$/ },
			handler: () => id,
		},
		load: {
			filter: { id: new RegExp(`^${id}$`) },
			handler: () => "export const pageMap = new Map();",
		},
	};
}

/**
 * Keeps the code and map of each `.astro` module as Astro's compile wrote it: Vite passes on only
 * the map of all its plugins, in which one that prints the module again (`vite:define`) may place
 * no element of a template. Astro compiles a file imported with a query as well (`?container`), but
 * not each (`?raw`): it says of each module it compiles what it found (`meta.astro`).
 */
export function compiledTemplates(compiled: Compiled): Plugin {
	return {
		name: "vite-plugin-starbind-compiled",
		transform: {
			filter: { id: /\.astro(?:\?|$)/ },
			handler(code, id) {
				if (this.getModuleInfo(id)?.meta.astro === undefined) return;
				compiled(this).set(id, {
					code,
					map: this.getCombinedSourcemap() as unknown as Compile["map"],
				});
			},
		},
	};
}

/** A module as the app's Astro resolves it: its Vite, its compiler. */
export function fromAstro(specifier: string) {
	return import(pathToFileURL(ofAstro.resolve(specifier)).href);
}

/**
 * Runs the templates in an environment of a server (`templateEnvironment`) with the Vite and
 * compiler of the app's Astro, and the `site` of its config; `compiled` holds what Astro's
 * compile wrote for them (`compiledTemplates`).
 */
export async function openTemplates(
	environment: RunnableDevEnvironment,
	astroConfig: AstroConfig,
	compiled: Compiled,
): Promise<Templates> {
	const { parseSync, Visitor }: typeof import("vite") = await fromAstro("vite");
	const compiler = await fromAstro("@astrojs/compiler-rs");
	const { default: MagicString } = await fromAstro("magic-string");
	const moduleRunner: typeof import("vite/module-runner") =
		await fromAstro("vite/module-runner");
	// Of a plugin's context, it reads only the environment.
	const templates = compiled({ environment } as never);
	const renderer = new Renderer({
		parseSync,
		Visitor,
		parseAstro: (source) => compiler.parse(source),
		moduleRunner,
		MagicString,
		compiled: (id) => templates.get(id),
	});
	const runner: ModuleRunner = new moduleRunner.ModuleRunner(
		{
			// It asks the environment itself: the channel `createServerModuleRunner` asks through
			// closes with the server, and what a check then waits for never comes.
			transport: {
				invoke: (payload) => environment.hot.handleInvoke(payload),
			},
			createImportMeta: moduleRunner.createNodeImportMeta,
			hmr: false,
			sourcemapInterceptor: false,
		},
		renderer.realm.evaluator(() => runner) as never,
	);
	await renderer.start(runner, astroConfig);
	const { modules, waits } = renderer.realm;
	process.on("beforeExit", waits.onExit);
	// The files of the modules the realm ran, the template's own: not Astro's runtime.
	const filesOf = (id: string, files = new Set<string>()) => {
		const module = modules.get(id);
		if (module === undefined || files.has(module.file)) return files;
		files.add(module.file);
		const node = runner.evaluatedModules.getModuleById(id) as {
			imports: Set<string>;
		};
		for (const imported of node.imports) filesOf(imported, files);
		return files;
	};
	return {
		async render(file, page, route) {
			// What the server could not transform, which Vite's runner marks, is Astro's to report;
			// any other error is ours.
			const imported = await waits.for(runner.import(file)).then(
				(exports) => ({ exports }),
				(err: { runnerError?: Error; id?: unknown }) => {
					if ((err as unknown) === GIVEN_UP) {
						// What has run exports a `then`, and the runner waits for it as for a promise. The
						// server does not end the transform of any other, which is Astro's to wait for.
						const ran = runner.evaluatedModules.getModuleByUrl(file)?.exports;
						return ran ? { exports: ran } : { failed: file };
					}
					if (err.runnerError === undefined) throw err;
					return { failed: err.id };
				},
			);
			if (!("exports" in imported)) {
				const { failed } = imported;
				return {
					html: null,
					files: new Set(typeof failed === "string" ? [file, failed] : [file]),
				};
			}
			const { exports } = imported;
			// Found by what it exports: its file is another than `file` where that is a link.
			const module = renderer.realm.byExports.get(exports) as Module;
			// What a `{…}` renders that fails is not known (`#renderValue`).
			const html = await renderer.render(exports.default, page, route);
			return {
				html,
				nests: renderer.nests,
				isPartial: attempt(
					() => Boolean(exports.partial),
					() => true,
				),
				renderer,
				module,
				files: filesOf(module.id),
			};
		},
		close: () => {
			process.off("beforeExit", waits.onExit);
			return runner.close();
		},
	};
}
