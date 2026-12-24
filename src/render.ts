// What a template renders, rendered by Astro's runtime: each `{…}` runs on its own, in each way
// its tests not known at build time may go, and what renders is marked with where it comes
// from and with what is not known (docs/guide.md, "Required vs. nullable").

import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AstroConfig } from "astro";
import type {
	Environment,
	Plugin,
	ResolvedConfig,
	RunnableDevEnvironment,
	ViteDevServer,
} from "vite";
import type {
	FetchFunction,
	FetchResult,
	ModuleRunner,
} from "vite/module-runner";
import {
	attempt,
	type Compile,
	type Dependencies,
	FUNCTIONS,
	inOrder,
	isNode,
	type Module,
	NOT_KNOWN,
	type Node,
	opaque,
	patternNames,
	Realm,
	runnerImport,
	strip,
	tracked,
	UNKNOWN_HANDLER,
	unknown,
} from "./realm.ts";
import { GIVEN_UP } from "./waits.ts";

/** A mark in rendered HTML: a kind, and the number of what it is in a table. */
export const MARK = /\uE000([a-zA-Z])(\d*)\uE001/g;
const mark = (kind: string, n: number | "" = "") => `\uE000${kind}${n}\uE001`;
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

/** What the route that renders a page decides of `Astro`. */
export interface Route {
	routePattern: string;
	isPrerendered: boolean;
	params?: Record<string, never>;
}

/**
 * How a template renders: on its own, in the types of its file, where its props and slots are
 * not known and components render only what it passes them; or as a page, with every component
 * it renders.
 */
interface Context {
	page: boolean;
	/** The files of the components rendering, outermost first. */
	ancestry: string[];
	/** What renders it and each value in it: Astro's container keeps a route for each render. */
	container: Container;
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
	/** The templates in it. */
	templates: Template[];
	/** Its value where what the template writes first renders. */
	first: boolean;
}

/** A `{…}` of a template, with what renders where it is not known. */
export interface Hole extends Site {
	/** The templates in it, and the names the functions around each declare. */
	nested: Template[];
	/**
	 * The tests of its `?:`, `&&`, `||` and `??`, by where they end: `a && b`, the test of
	 * `a && b && c`, starts where `a` does.
	 */
	tests: Map<number, Test>;
	/** The names it reads, which may be markup the frontmatter writes. */
	names: Set<string>;
	/** For an attribute: its name; null for a spread, which may set an id. */
	attribute: string | null;
	/** For an `id`: the expression the template writes, which a diagnostic quotes. */
	expression: Node | null;
}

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
}

/** A `{…}` running: the way each test not known goes, and the test to fork on. */
interface Frame {
	hole: number;
	assignment: Map<number, boolean>;
	used: Set<number>;
	fork: number | undefined;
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

type Call = (...args: never[]) => unknown;

/** What the renderer calls of Astro's runtime (`astro/compiler-runtime`). */
interface Runtime {
	render: Call;
	createComponent: Call;
	addAttribute: Call;
	unescapeHTML: Call;
	renderComponent: Call;
	renderSlot: Call;
	Fragment: unknown;
}

/** What renders a component to a string: Astro's container. */
interface Container {
	renderToString(component: unknown, options: object): Promise<string>;
}

/**
 * The nodes of a type in code, not in the functions it writes; with `caught` false, not in a
 * `try` block whose `catch` may go on past them.
 */
function ownNodes(node: unknown, type: string, caught = true): Node[] {
	if (Array.isArray(node))
		return node.flatMap((n) => ownNodes(n, type, caught));
	if (!isNode(node) || FUNCTIONS.has(node.type)) return [];
	if (node.type === type) return [node];
	return Object.entries(node).flatMap(([key, value]) =>
		!caught && node.type === "TryStatement" && node.handler && key === "block"
			? []
			: ownNodes(value, type, caught),
	);
}

/** What gives the code in it a `this` of its own: an arrow function passes on the one around it. */
const BINDS_THIS = new Set([
	"FunctionDeclaration",
	"FunctionExpression",
	"PropertyDefinition",
	"AccessorProperty",
	"StaticBlock",
]);
/**
 * The function that passes on such a `this`, named with where the code starts and one of the names
 * declared in it: the value is its call's, which a template in it rendered on its own is without.
 */
const SELF = "$$self";

/** The request's result, as the compiler names it in a component's function and in a slot's. */
const REQUEST = "$$result";

/**
 * The names a function, or a class's `static` block, declares for the code in it: its name,
 * parameters and declarations.
 */
function namesDeclaredBy(fn: Node): string[] {
	const names = ((fn.params ?? []) as Node[]).flatMap(patternNames);
	if (fn.id) names.push((fn.id as Node).name as string);
	const visit = (node: unknown): void => {
		if (Array.isArray(node)) node.forEach(visit);
		if (!isNode(node)) return;
		if (node.type === "VariableDeclaration")
			for (const d of node.declarations as Node[])
				names.push(...patternNames(d.id as Node));
		if (node.type === "CatchClause")
			names.push(...patternNames(node.param as Node | null));
		if (FUNCTIONS.has(node.type) || node.type.startsWith("Class")) {
			if (node.type.endsWith("Declaration") && node.id)
				names.push((node.id as Node).name as string);
			return;
		}
		Object.values(node).forEach(visit);
	};
	visit(fn.body);
	return names;
}

/** What a name is declared as: the code it is a name in, and what a `const` binds it to. */
interface Declaration {
	scope: Node;
	init: Node | null;
}

/** What a `var` in it is a name in. */
const VAR_SCOPES = new Set([...FUNCTIONS, "StaticBlock"]);
/** What any other declaration in it is a name in. */
const BLOCKS = new Set([
	...VAR_SCOPES,
	"BlockStatement",
	"ForStatement",
	"ForInStatement",
	"ForOfStatement",
	"SwitchStatement",
]);

/** The declarations of a module, by name, wherever they are in it. */
function declarationsIn(program: Node): Map<string, Declaration[]> {
	const found = new Map<string, Declaration[]>();
	const declare = (id: unknown, scope: Node, init: Node | null = null) => {
		for (const name of patternNames(id as Node | null))
			found.set(name, [...(found.get(name) ?? []), { scope, init }]);
	};
	const visit = (node: unknown, block: Node, fn: Node): void => {
		if (Array.isArray(node)) for (const item of node) visit(item, block, fn);
		if (!isNode(node)) return;
		// An expression's name is declared inside it.
		if (/^(Function|Class)Declaration$/.test(node.type))
			declare(node.id, block);
		else if (/^(Function|Class)Expression$/.test(node.type))
			declare(node.id, node);
		if (FUNCTIONS.has(node.type))
			for (const param of node.params as Node[]) declare(param, node);
		if (node.type === "CatchClause") declare(node.param, node);
		if (node.type === "VariableDeclaration")
			for (const d of node.declarations as Node[]) {
				const isBound =
					node.kind === "const" && (d.id as Node).type === "Identifier";
				declare(
					d.id,
					node.kind === "var" ? fn : block,
					isBound ? (d.init as Node | null) : null,
				);
			}
		const inBlock = BLOCKS.has(node.type) ? node : block;
		const inFn = VAR_SCOPES.has(node.type) ? node : fn;
		for (const value of Object.values(node)) visit(value, inBlock, inFn);
	};
	visit(program, program, program);
	return found;
}

/**
 * What has its value only where it is written: what the function around it is called with, waits
 * for or yields, a class's private names; and a function, which is marked there as the source's.
 */
const IN_PLACE = new Set([
	...FUNCTIONS,
	"AwaitExpression",
	"ClassExpression",
	"MetaProperty",
	"PrivateIdentifier",
	"Super",
	"ThisExpression",
	"YieldExpression",
]);

/** The nodes of a tree, by type, in the order they start. */
const nodesByType = new WeakMap<Node, Map<string, Node[]>>();

/** The nodes of a type in a tree, which has some, in the order they start. */
function nodesOf(root: Node, type: string): Node[] {
	let nodes = nodesByType.get(root);
	if (nodes === undefined) {
		const all: Node[] = [];
		const visit = (node: unknown): void => {
			if (Array.isArray(node)) node.forEach(visit);
			if (!isNode(node)) return;
			all.push(node);
			Object.values(node).forEach(visit);
		};
		visit(root);
		all.sort((a, b) => a.start - b.start);
		nodes = Map.groupBy(all, (node) => node.type);
		nodesByType.set(root, nodes);
	}
	return nodes.get(type) as Node[];
}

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
	type: string,
): Node | null {
	const { positions } = compiledOf(module);
	const at = afterSpace(
		positions.source,
		positions.sourceOf(codeAt, false) as number,
	);
	return (
		nodesOf(module.template as Node, type).find((n) => n.start === at) ?? null
	);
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
		opensAt(source, positions.sourceOf(at, false), open) ??
		opensAt(source, copied(), open)
	);
}

/** What a template renders, rendered by Astro's runtime and marked. */
export class Renderer {
	readonly realm: Realm;
	/** The elements the templates write. */
	readonly sites: Site[] = [];
	readonly holes: Hole[] = [];
	readonly ids: RenderedId[] = [];
	/** The source expressions the values of ids are named for, which may be parameters. */
	readonly pieces: Node[] = [];
	readonly instances: Instance[] = [];
	readonly #bodies: Body[] = [];
	readonly #scopes = new Map<Module, object>();
	readonly #components = new WeakMap<object, string>();
	/** What is known as it is, once bound to a name: components, markup, a page's props. */
	readonly #known = new WeakSet<object>();
	readonly #frames: Frame[] = [];
	// Set by `start`, from the module runner the templates run in.
	runtime!: Runtime;
	#container!: () => Promise<Container>;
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
	 * Loads Astro's runtime and container through the module runner, as Vite runs them: the
	 * templates the runner runs then import that runtime.
	 */
	async start(runner: ModuleRunner, astroConfig: AstroConfig) {
		const [runtime, { experimental_AstroContainer }] =
			await this.realm.natively(() =>
				Promise.all([
					runner.import("astro/compiler-runtime"),
					runner.import("astro/container"),
				]),
			);
		this.runtime = runtime;
		this.#container = () => experimental_AstroContainer.create({ astroConfig });
		this.#valueComponent = runtime.createComponent(((
			_: unknown,
			props: { value: unknown },
		) => runtime.render(["", ""], props.value)) as never);
	}

	/** Renders a component: its HTML, marked. */
	async render(component: unknown, page: boolean, route: Route | null) {
		const container = await this.#container();
		return context.run({ page, ancestry: [], route, container }, () =>
			container.renderToString(component, {}),
		);
	}

	/**
	 * Renders a value as a child of a template: its HTML, or null if it is not known, which Astro
	 * reads (`renderChild`), and so throws. `place`: that of the wait for it, taken before the value
	 * was made (`Waits`).
	 */
	#renderValue(value: unknown, place?: number): Promise<string | null> {
		const { container } = context.getStore() as Context;
		return this.realm.waits.for<string | null>(
			container.renderToString(this.#valueComponent, { props: { value } }),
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
	 * The values each way the tests not known of a hole may go gives, or null where not known;
	 * and those tests, by where they end.
	 */
	#worlds(k: number, fn: () => unknown) {
		const worlds: ({ value: unknown } | null)[] = [];
		const forked: number[] = [];
		const visit = (assignment: Map<number, boolean>) => {
			const frame: Frame = {
				hole: k,
				assignment,
				used: new Set(),
				fork: undefined,
			};
			this.#frames.push(frame);
			const outcome = attempt(
				() => ({ value: fn() }),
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
	 * declare not known, and the markup the names it reads are bound to.
	 */
	async #maybe(
		{ module }: Hole,
		scope: object,
		templates: Template[],
		names: Set<string>,
	) {
		const parts = await Promise.all([
			...templates.map(async ({ node, shadowed }) => {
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
			...[...names].map(async (name) => {
				const result = await this.realm.run(scope, `return ${name}`);
				return result.known && this.#known.has(result.value as object)
					? this.#renderValue(result.value)
					: null;
			}),
		]);
		return mark("m") + parts.map((p) => p ?? "").join("") + mark("M");
	}

	/** Whether a value not known is text: what `values` gives, those it may be, are primitives. */
	#isText(values: (() => unknown[]) | null) {
		return (
			values !== null &&
			attempt(
				() => values().every((value) => Object(value) !== value),
				() => false,
			)
		);
	}

	readonly #helpers = {
		hole: (k: number, fn: (() => unknown) | null, scope: object) => {
			const hole = this.holes[k] as Hole;
			const place = this.realm.waits.place();
			const { worlds, forked } =
				fn === null ? { worlds: [null], forked: [] } : this.#worlds(k, fn);
			const rendered = worlds.map(
				(w) => w && this.#renderValue(w.value, place),
			);
			return (async () => {
				const html = await Promise.all(rendered);
				// A value not known may be HTML, which may leave markup unfinished.
				const maybe = html.includes(null)
					? mark("x") +
						(await this.#maybe(hole, scope, hole.nested, hole.names))
					: "";
				// A test not known is not rendered, but a call in it may render its markup.
				const tested = forked.flatMap(
					(t) => (hole.tests.get(t) as Test).templates,
				);
				const before =
					tested.length > 0
						? await this.#maybe(hole, scope, tested, new Set())
						: "";
				const parts = html.map((h) => h ?? maybe);
				const body =
					parts.length === 1
						? parts[0]
						: mark("f") + parts.join(mark("w")) + mark("F");
				return this.#html(mark("h", k) + before + body + mark("H"));
			})();
		},
		/** `values`: for a value `||` and `??` may render, as `text` is passed them. */
		test: (t: number, values: (() => unknown[]) | null, fn: () => unknown) => {
			const frame = this.#frames.at(-1) as Frame;
			return attempt(fn, () => {
				if (frame.used.has(t) || frame.fork !== undefined) unknown();
				const forced = frame.assignment.get(t);
				if (forced === undefined) {
					frame.fork = t;
					unknown();
				}
				frame.used.add(t);
				if (!forced) return null;
				return this.#isText(values) ? TEXT : opaque({});
			});
		},
		text: (values: () => unknown[], fn: () => unknown) =>
			attempt(fn, () => (this.#isText(values) ? TEXT : unknown())),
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
			const { module, params, statements } = this.#bodies[k] as Body;
			const scope = Object.create(this.#scopes.get(module) as object);
			Object.defineProperty(scope, "$$scope", { value: scope });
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
					mayReturn ||=
						!ran.known && ownNodes(statement, "ReturnStatement").length > 0;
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
	 * `Astro` as the build knows it: `site`, `generator`, the props and slots of a component a
	 * page renders, and the route of the page; anything else is not known.
	 */
	#patch(result: Record<string, unknown>) {
		// A result is one request's: each `{…}`, where a component's tag is, renders in its own.
		const create = result.createAstro as (...args: unknown[]) => object;
		result.createAstro = (...args: unknown[]) => {
			const astro = create.apply(result, args);
			const ctx = context.getStore() as Context;
			const known: Record<PropertyKey, unknown> = {
				...(ctx.page ? ctx.route : {}),
				...(ctx.ancestry.length === 1 ? { props: opaque({}) } : {}),
				...(ctx.page ? {} : { slots: opaque({}) }),
			};
			const own = (key: PropertyKey) =>
				["props", "slots", "site", "generator", "self"].includes(key as string);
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
			unescapeHTML: (...args: never[]) => [
				mark("r"),
				real.unescapeHTML(...args),
				mark("R"),
			],
			renderSlot: (...args: never[]) => {
				const ctx = context.getStore() as Context;
				if (ctx.page) return real.renderSlot(...args);
				// A slot in the types: what is passed to it is not known, and its fallback may render.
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
					// one set at run time (`start`); a Fragment renders none.
					const attributes = Object.fromEntries(
						Object.entries(props as object)
							.filter(([, value]) => value !== NOT_KNOWN)
							.map(([key, value]) => [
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
				// A component in the types: its own HTML, which is not read, is not known.
				if (!ctx.page)
					return unknownHTML(
						...Object.values(slots).map((slot) => slot(result)),
						...Object.values(props as object).map(async (value) =>
							this.#html((await this.#renderValue(value)) ?? ""),
						),
					);
				if (unnamed !== -1) unknown();
				// A server island renders its fallback: its component renders in a request of its own.
				if (
					"server:component-directive" in (props as object) &&
					this.#components.has(component as object)
				)
					return slots.fallback?.(result);
				const file = this.#components.get(component as object);
				if (file !== undefined && ctx.ancestry.includes(file)) return "";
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
				return imported ? patternNames(d?.id as Node) : [];
			}),
		);
		/** The runtime function a callee names (`X.render`, `(0, X.render)`). */
		const runtimeName = (callee: unknown) => {
			let node = strip(callee as Node | undefined);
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
		const { parseSync } = this.realm.dependencies;
		const compiled = parseSync(module.id, compiledOf(module).code, {
			lang: "ts",
			astType: "js",
		}).program as unknown as Node;
		// Its first statement imports the runtime.
		const runtimeImport = (compiled.body as Node[])[0] as Node;
		const render = (
			(runtimeImport.specifiers as Node[]).find(
				(x) => (x.imported as Node).name === "render",
			) as Node
		).local as Node;
		const written = nodesOf(compiled, "TaggedTemplateExpression").filter(
			(t) => (t.tag as Node).name === render.name,
		);
		const run = nodesOf(module.program, "TaggedTemplateExpression").filter(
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
		const awaits = (node: unknown): boolean => {
			if (Array.isArray(node)) return node.some(awaits);
			if (
				!isNode(node) ||
				FUNCTIONS.has(node.type) ||
				given.has(node) ||
				(node.type === "TaggedTemplateExpression" && run.includes(node))
			)
				return false;
			return (
				/^(Await|Yield)Expression$/.test(node.type) ||
				Object.values(node).some(awaits)
			);
		};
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
		const pieces = (code: Node, source: Node): void => {
			const node = strip(code) as Node;
			const src = strip(source) as Node;
			if (node.type === "TemplateLiteral")
				for (const [i, e] of (node.expressions as Node[]).entries())
					pieces(e, (src.expressions as Node[])[i] as Node);
			else if (node.type === "BinaryExpression" && node.operator === "+") {
				const left = node.left as Node;
				const right = node.right as Node;
				const p = piece(src);
				edits.wrap(node.start, node.end, `$sb.plus(${p},()=>(`, "))");
				edits.replace(left.end, right.start, "),()=>(");
				pieces(left, src.left as Node);
				pieces(right, src.right as Node);
			} else guard(node, `$sb.piece(${piece(src)},`);
		};

		/** Whether code writes markup: a `render` template in it. */
		const writesMarkup = (node: Node) =>
			run.some((t) => t.start >= node.start && t.end <= node.end);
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
		const declarations = declarationsIn(module.program);
		/** What a name is declared as for the code at a node: the innermost around it. */
		const declarationOf = (name: string, { start, end }: Node) =>
			(declarations.get(name) ?? [])
				.filter(({ scope }) => scope.start <= start && end <= scope.end)
				.sort((a, b) => b.scope.start - a.scope.start)[0];
		/** Whether a node's value can only be a primitive. */
		const isPrimitive = (node: Node) =>
			PRIMITIVE.has(node.type) ||
			(node.type === "Literal" && !("regex" in node)) ||
			(node.type === "CallExpression" &&
				(node.callee as Node).name === "String" &&
				declarationOf("String", node) === undefined);
		/** Whether code gives where `at` is what it gives where it is written. */
		const isSameAt = (code: unknown, at: Node): boolean => {
			if (Array.isArray(code)) return code.every((c) => isSameAt(c, at));
			if (!isNode(code)) return true;
			if (IN_PLACE.has(code.type) || run.includes(code)) return false;
			if (code.type === "Identifier") {
				const name = code.name as string;
				return (
					name !== "arguments" &&
					declarationOf(name, code) === declarationOf(name, at)
				);
			}
			if (code.type === "MemberExpression" && !code.computed)
				return (
					isSameAt(code.object, at) &&
					(code.property as Node).type === "Identifier"
				);
			return Object.values(code).every((value) => isSameAt(value, at));
		};
		/**
		 * The code of the values an expression may give, but those that can only be primitives. A
		 * `const` declared before it gives what it is bound to.
		 */
		const undecided = (value: Node): Node[] => {
			const node = strip(value) as Node;
			if (isPrimitive(node)) return [];
			if (node.type === "SequenceExpression")
				return undecided((node.expressions as Node[]).at(-1) as Node);
			if (node.type === "ConditionalExpression")
				return [node.consequent, node.alternate].flatMap((n) =>
					undecided(n as Node),
				);
			// What `&&` gives of its left side is falsy: a primitive.
			if (node.type === "LogicalExpression")
				return [
					...(node.operator === "&&" ? [] : undecided(node.left as Node)),
					...undecided(node.right as Node),
				];
			if (node.type === "Identifier") {
				const init = declarationOf(node.name as string, node)?.init;
				if (init && init.end <= node.start) {
					const values = undecided(init);
					if (values.every((v) => isSameAt(v, node))) return values;
				}
			}
			return [node];
		};
		/**
		 * The function that gives the values on which it depends whether what a `{…}` writes is text:
		 * of a name, those it may have; none for what can only be a primitive. `null` for any other.
		 */
		const textIf = (value: Node): string => {
			const node = strip(value) as Node;
			if (node.type !== "Identifier" && !isPrimitive(node)) return "null";
			const values = undecided(node);
			return values.includes(node)
				? "null"
				: `()=>[${values.map((v) => edits.code.slice(v.start, v.end)).join()}]`;
		};

		/**
		 * The props of a component's tag: props and spreads not known marked, ids made of their
		 * values.
		 */
		const componentProps = (call: Node, props: Node) => {
			const element = sourceNode(module, twin(call).start, "JSXOpeningElement");
			const sources = ((element?.attributes ?? []) as Node[]).filter(
				(a) =>
					a.type === "JSXAttribute" &&
					((a.name as Node).name as string).toLowerCase() === "id",
			);
			let i = 0;
			for (const p of props.properties as Node[]) {
				if (p.type === "SpreadElement") {
					known(p.argument as Node, "spread");
					continue;
				}
				// The compiler writes each key a tag gives as a string.
				const isId =
					!p.computed && String((p.key as Node).value).toLowerCase() === "id";
				const source = isId
					? (sources[i++]?.value as Node | null | undefined)
					: null;
				// A value written in HTML, a string or none, is known.
				known(p.value as Node, "prop", source?.expression as Node | undefined);
			}
		};

		/** `reads`: what reads the node's value. */
		const visit = (
			node: unknown,
			inHole: Hole | null,
			shadowed: string[],
			reads: Reads = null,
		): undefined => {
			if (Array.isArray(node)) {
				for (const item of node) visit(item, inHole, shadowed, reads);
				return;
			}
			if (!isNode(node)) return;
			if (reads === "html" && node.type !== "ParenthesizedExpression") {
				const text = textIf(node);
				if (text !== "null")
					edits.wrap(node.start, node.end, `$sb.text(${text},()=>(`, "))");
				// Astro renders the text of a primitive, not markup in what makes it.
				if (isPrimitive(node))
					return visit(Object.values(node), null, shadowed);
			}
			// Astro renders each item of an array.
			if (reads === "html" && node.type === "ArrayExpression")
				return visit(node.elements, inHole, shadowed, reads);
			// What code in a test reads of the values in it.
			const inner = reads && reads !== "html" ? "more" : null;
			if (run.includes(node)) {
				inHole?.nested.push({ node, shadowed });
				const quasi = node.quasi as Node;
				const quasis = quasi.quasis as Node[];
				for (const q of quasis)
					for (const m of edits.code
						.slice(q.start, q.end)
						.matchAll(/<[A-Za-z]/g)) {
						const at = q.start + m.index;
						edits.replace(at, at, mark("e", site(twin(q).start + m.index)));
					}
				for (const [i, e] of (quasi.expressions as Node[]).entries()) {
					const name = runtimeName((e as { callee?: unknown }).callee);
					// Astro counts the `<template>`s open in the request that renders them, by these two.
					// HTML not known in one may have closed it before its end tag, which is marked.
					const { start } = quasis[i + 1] as Node;
					if (name === "templateExit") edits.replace(start, start, mark("z"));
					else if (name !== "templateEnter") visitHole(e, shadowed);
				}
				return;
			}
			if (node.type === "ThisExpression") {
				const self = shadowed.findLast((name) => name.startsWith(SELF));
				// In parentheses, for `new this()`.
				if (self) edits.wrap(node.start, node.end, `(${self}(`, "))");
			}
			if (node.type === "Identifier" && !shadowed.includes(node.name as string))
				inHole?.names.add(node.name as string);
			if (node.type === "MemberExpression" && !node.computed)
				return visit(node.object, inHole, shadowed, inner);
			if (node.type === "Property" && !node.computed)
				return visit(
					node.value,
					given.has(node.value as Node) ? null : inHole,
					shadowed,
					inner,
				);
			if (node.type === "CallExpression") {
				const [fn] = node.arguments as Node[];
				if (
					runtimeName(node.callee) === "createComponent" &&
					fn?.type === "ArrowFunctionExpression"
				) {
					const body = fn.body as Node;
					const params = (fn.params as Node[]).flatMap(patternNames);
					const statements = body.body as Node[];
					const k = this.#bodies.push({ module, params, statements }) - 1;
					// A `return` before the template's, unless a `catch` may go on past it, returns
					// for certain once reached by what is known.
					for (const r of ownNodes(
						statements.slice(0, -1),
						"ReturnStatement",
						false,
					))
						edits.wrap(r.start, r.end, "{$sb.returns();", "}");
					edits.replace(
						body.start,
						body.end,
						`{return $sb.body(${k},${params.join()})}`,
					);
					return visit(body.body, null, []);
				}
			}
			if (node.type === "ParenthesizedExpression")
				return visit(node.expression, inHole, shadowed, reads);
			if (node.type === "SequenceExpression") {
				const before = [...(node.expressions as Node[])];
				const last = before.pop();
				visit(before, inHole, shadowed, inner);
				return visit(last, inHole, shadowed, reads);
			}
			if (
				inHole &&
				(node.type === "ConditionalExpression" ||
					(node.type === "LogicalExpression" &&
						(reads === null ||
							DECIDED[reads].includes(node.operator as string))))
			) {
				const test = (node.test ?? node.left) as Node;
				const text = reads === "html" ? textIf(test) : "null";
				guard(test, `$sb.test(${test.end},${text},`);
				const from = inHole.nested.length;
				visit(
					test,
					inHole,
					shadowed,
					node.operator === "??" ? "nullish" : "truth",
				);
				inHole.tests.set(test.end, {
					templates: inHole.nested.slice(from),
					// `a && X` renders `a` when `a` is falsy; `a || X`, `a ?? X` and `a ? X : Y`
					// render what they write first when it is truthy.
					first: node.operator !== "&&",
				});
				for (const value of Object.values(node))
					if (value !== test) visit(value, inHole, shadowed, reads);
				return;
			}
			const names = [...shadowed];
			if (VAR_SCOPES.has(node.type)) names.push(...namesDeclaredBy(node));
			// A class expression's name is declared inside it.
			if (node.type === "ClassExpression" && node.id)
				names.push((node.id as Node).name as string);
			if (BINDS_THIS.has(node.type)) {
				const self = SELF + node.start;
				Object.defineProperty(scope, self, { value: (own: unknown) => own });
				names.push(self);
			}
			// The key of a class's property is code around it.
			for (const [key, value] of Object.entries(node))
				visit(value, inHole, key === "key" ? shadowed : names, inner);
		};

		const visitHole = (e: Node, shadowed: string[]) => {
			const name = runtimeName((e as { callee?: unknown }).callee);
			const [value, attribute] = (e.arguments ?? []) as Node[];
			const hole = (attributeName: string | null, expression?: Node | null) =>
				this.holes.push({
					module,
					at: twin(e).start,
					nested: [],
					tests: new Map(),
					names: new Set(),
					attribute: attributeName,
					expression: expression ?? null,
				}) - 1;
			const named =
				name === "addAttribute" && typeof attribute?.value === "string"
					? attribute.value
					: undefined;
			if (named?.toLowerCase() === "id") {
				const v = value as Node;
				// The source writes the id's expression in `{…}`.
				const source = sourceNode(module, twin(e).start, "JSXAttribute");
				const expression = ((source as Node).value as Node).expression as Node;
				const k = hole("id", expression);
				const whole = piece(expression);
				edits.replace(e.start, v.start, `$sb.id(${k},${whole},()=>(`);
				edits.replace(v.end, e.end, "))");
				pieces(v, expression);
				return visit(v, null, shadowed);
			}
			if (named !== undefined || name === "spreadAttributes") {
				const k = hole(named ?? null);
				guard(e, `$sb.attr(${k},`);
				return visit(e, null, shadowed);
			}
			const k = hole("");
			// A value a hole awaits is the request's: the hole is not known.
			const isAwaited = awaits(e);
			if (isAwaited)
				edits.replace(e.start, e.end, `$sb.hole(${k},null,$$scope)`);
			else edits.wrap(e.start, e.end, `$sb.hole(${k},()=>(`, "),$$scope)");
			visit(e, this.holes[k] as Hole, shadowed, isAwaited ? null : "html");
		};

		// What a component's tag gives, before the `{…}` the tag is in.
		for (const call of nodesOf(module.program, "CallExpression")) {
			const props = (call.arguments as Node[])[3];
			if (
				runtimeName(call.callee) === "renderComponent" &&
				props?.type === "ObjectExpression"
			)
				componentProps(call, props);
		}
		for (const { computed, key, value } of nodesOf(
			module.program,
			"Property",
		)) {
			// A slot named by an expression: `{ [name]: ($$result) => … }`.
			const slot = value as Node;
			if (
				computed &&
				FUNCTIONS.has(slot.type) &&
				((slot.params as Node[])[0]?.name as string) === REQUEST
			)
				known(key as Node, "slot");
		}
		visit(module.program.body, null, []);
	}
}

/** What a template rendered: its HTML, marked, by the renderer that marked it. */
export interface Rendered {
	html: string;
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
	/** A template's component, rendered on its own or as a page. */
	render(
		file: string,
		page: boolean,
		route: Route | null,
	): Promise<Rendered | Reported>;
	/** The files of the templates' modules run, as Vite names them. */
	files(): string[];
	close(): Promise<void>;
}

/**
 * What Astro's compile wrote for each `.astro` module the templates run, by the module's id, in
 * each environment they run in (`templateEnvironment`).
 */
export type Compiled = WeakMap<Environment, Map<string, Compile>>;

/**
 * The environment of a server the templates run in: `ssr`, the one its pages run in, or where an
 * adapter runs that in a runtime of its own, as Cloudflare's does, Astro's, which runs in Node.
 */
export function templateEnvironment(
	vite: typeof import("vite"),
	{ environments: { ssr, astro } }: ViteDevServer,
): RunnableDevEnvironment {
	return (
		vite.isRunnableDevEnvironment(ssr) ? ssr : astro
	) as RunnableDevEnvironment;
}

/**
 * Gives Astro's own environment what the templates find only in `ssr`: the modules built into
 * the runtime of `ssr`, which Node does not have, so that what they hold is not known; and the
 * pages Astro's container reads, of which there are none, as it renders one component. Its
 * modules are as in an app without an adapter, not bundled: the bundle Cloudflare's asks for is
 * made once the server listens, and has another copy of Astro's runtime than the templates ran
 * with before.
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
 * Keeps the code and map of each `.astro` module as Astro's compile wrote it in the environments
 * the templates run in, those `compiled` holds: Vite passes on only the map of all its plugins,
 * in which one that prints the module again (`vite:define`) may place no element of a template.
 */
export function compiledTemplates(compiled: Compiled): Plugin {
	return {
		name: "vite-plugin-starbind-compiled",
		transform: {
			filter: { id: /\.astro$/ },
			handler(code, id) {
				compiled.get(this.environment)?.set(id, {
					code,
					map: this.getCombinedSourcemap() as unknown as Compile["map"],
				});
			},
		},
	};
}

/** What the server answers a runner about a module: that it has not changed, or what it is. */
type Answer = Partial<
	Extract<FetchResult, { cache: true }> & Extract<FetchResult, { code: string }>
>;

/** The environments whose pages are told of changes (`tellPages`). */
const told = new WeakSet<RunnableDevEnvironment>();

/**
 * Has the runner the pages run in told of each module that has changed since it was given it, so
 * that it runs the module again. The server tells only the first runner that asks for the module
 * after the change, which a check's may be. The pages' is told as it asks, as the first is, and
 * not before: it may have been given the module and be about to run it.
 *
 * It has that runner made where there is none yet, so a server's first check calls it: one made
 * before the server that a restart replaces has closed would lose its source maps as that does.
 */
function tellPages(environment: RunnableDevEnvironment): void {
	if (told.has(environment)) return;
	told.add(environment);
	const { moduleGraph, runner } = environment;
	const { evaluatedModules } = runner;
	/** The changes counted so far; 1 stands for all before the first check. */
	let changes = 1;
	/**
	 * The count at the last change of each module, by its URL, 0 for none. The server invalidates a
	 * module as it changes, and as one it imports does.
	 */
	const changed = new Map(
		[...moduleGraph.idToModuleMap.values()].map((module) => [
			module.url,
			// Invalidated for HMR, as where a plugin has Vite reload it, it has the other timestamp.
			Math.sign(
				Math.max(module.lastInvalidationTimestamp, module.lastHMRTimestamp),
			),
		]),
	);
	/** The count as the runner asked for what it was last given of each module, by its URL. */
	const asked = new Map<string, number>();
	const { invalidateModule } = moduleGraph;
	moduleGraph.invalidateModule = (module, ...how) => {
		changed.set(module.url, ++changes);
		invalidateModule.call(moduleGraph, module, ...how);
	};
	/**
	 * Whether a module has changed since the runner asked for what it was given of it: also where
	 * the answer was still on its way then.
	 */
	const isBehind = (id: string) => {
		const url = evaluatedModules.getModuleByUrl(id)?.url ?? id;
		return (changed.get(url) ?? 0) > (asked.get(url) ?? 0);
	};
	// Private in the runner's types: what it asks the server through. The server is not told who
	// asks, and `ssrLoadModule` has another runner, which asks in the same way.
	const { transport } = runner as unknown as {
		transport: {
			invoke(
				name: string,
				data: Parameters<FetchFunction>,
			): Promise<Answer | undefined>;
		};
	};
	const { invoke } = transport;
	transport.invoke = async (name, data) => {
		const [id, importer, options] = data;
		let at = changes;
		let answer = await invoke(name, data);
		// Another has asked since the change: the server knows of none.
		if (answer?.cache && isBehind(id)) {
			at = changes;
			answer = await invoke(name, [
				id,
				importer,
				{ ...options, cached: false },
			]);
		}
		if (answer?.url !== undefined) {
			if (isBehind(answer.url)) answer.invalidate = true;
			asked.set(answer.url, at);
		}
		return answer;
	};
}

/** A module as the app's Astro resolves it: its Vite, its compiler. */
export function fromAstro(specifier: string) {
	const astro = createRequire(import.meta.resolve("astro"));
	return import(pathToFileURL(astro.resolve(specifier)).href);
}

/**
 * Runs the templates in an environment of a server (`templateEnvironment`) with the Vite and
 * compiler of the app's Astro, in a container made with its config; `compiled` holds what
 * Astro's compile wrote for them (`compiledTemplates`).
 */
export async function openTemplates(
	environment: RunnableDevEnvironment,
	astroConfig: AstroConfig,
	compiled: Compiled,
): Promise<Templates> {
	const { parseSync }: typeof import("vite") = await fromAstro("vite");
	const compiler = await fromAstro("@astrojs/compiler-rs");
	const moduleRunner: typeof import("vite/module-runner") =
		await fromAstro("vite/module-runner");
	const templates = compiled.get(environment) as Map<string, Compile>;
	const renderer = new Renderer({
		parseSync,
		parseAstro: (source) => compiler.parse(source),
		moduleRunner,
		compiled: (id) => templates.get(id) as Compile,
	});
	tellPages(environment);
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
			// Asked for by its path, its module has that for its URL, where Vite gives an import of it
			// one from the root: a change of it then has the server make each module that imports it
			// again, also while it is not there, not only link it anew.
			// Where a plugin fails to resolve it, so does the runner's import.
			const node = await environment.moduleGraph
				.ensureEntryFromUrl(file)
				.catch(() => ({ id: file, url: file }));
			const { root } = environment.config;
			const id = node.id as string;
			node.url = id.startsWith(`${root}/`)
				? id.slice(root.length)
				: path.posix.join("/@fs/", id);
			// What the server could not transform, which Vite's runner marks, is Astro's to report;
			// any other error is ours.
			const imported = await waits.for(runner.import(file)).then(
				(exports) => ({ exports }),
				(err: { runnerError?: Error; id?: unknown }) => {
					if ((err as unknown) === GIVEN_UP) {
						// What has run exports a `then`, and the runner waits for it as for a promise. The
						// server does not end the transform of any other, which is Astro's to wait for.
						const ran = runner.evaluatedModules.getModuleById(id)?.exports;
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
			return { html, renderer, module, files: filesOf(module.id) };
		},
		files: () => [...modules.values()].map((m) => m.file),
		close: () => {
			process.off("beforeExit", waits.onExit);
			return runner.close();
		},
	};
}
