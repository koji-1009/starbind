// The code of an `.astro` module → with the marks and the renderer's helpers (`$sb`) in it, which
// have each `{…}` run on its own, and with what is where in the tables the marks number.

import {
	declaredNames,
	isFunction,
	isIn,
	type Node,
	ownOf,
	strip,
} from "./ast.ts";
import type { Edits } from "./code.ts";
import { type JsonExpression, jsonOf } from "./json.ts";
import { type Absence, mark } from "./marks.ts";
import { CALLS, calledBy, isJoin, methodOf, passedTo } from "./methods.ts";
import type { Dependencies, Module } from "./module.ts";
import { type Site, sourceNode } from "./source.ts";
import { TemplateCode } from "./template-code.ts";

/** A template in a `{…}`, and the names the functions around it declare. */
export interface Template {
	node: Node;
	shadowed: string[];
}

/** A test of a `{…}`. */
export interface Test {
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
	/** Why what is in it may not render, where it is not known: a tag is compiled to a `{…}` too. */
	absence: Absence;
}

/** Why what is in a tag may not render, by the runtime function the tag is compiled to a call of. */
const TAG_ABSENCES: Record<string, Absence> = {
	renderComponent: "component",
	renderSlot: "fallback",
};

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

/** A component's function: the statements of its body, run in a scope of its own. */
export interface Body {
	module: Module;
	params: string[];
	statements: Node[];
	/** Those with a `return` of its own in them. */
	returning: Set<Node>;
}

/** What the marks and the helpers' numbers are of. */
export interface Tables {
	/** The elements the templates write. */
	sites: Site[];
	holes: Hole[];
	/** The JSON the templates' attributes write. */
	json: JsonAttribute[];
	/** The source expressions the values of ids are named for, which may be parameters. */
	pieces: Node[];
	bodies: Body[];
}

/**
 * What reads a value: the `{…}`, which renders it, or a test: whether it is truthy, or more; null
 * for other code, in no test.
 */
type Reads = "html" | "truth" | "more" | null;

/**
 * The operators that may go each way where that is not known, by what is read of their value. That
 * value may be their left side, known only as what goes that way: as truthy, say. It is enough for
 * the HTML (what is falsy renders none, and the rest is not known), but not for a test that reads
 * more of it: in `(a ?? true) && b`, whether `a`, known only not to be `null`, is truthy.
 */
const DECIDED: Record<NonNullable<Reads>, string[]> = {
	html: ["&&", "||", "??"],
	truth: ["&&", "||"],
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

/** The request's result, as the compiler names it in a component's function and in a slot's. */
export const REQUEST = "$$result";

/** What some code is in; `reads`: what reads its value. */
interface Around {
	code: Node;
	inHole: Hole | null;
	shadowed: string[];
	reads: Reads;
}

/** What code in a test reads of the values in it. */
const innerOf = (reads: Reads) => (reads && reads !== "html" ? "more" : null);

/** The function that tells whether what a `{…}` writes is text; `null` where it may not be. */
function textIf(node: Node): string {
	if (PRIMITIVE.has(node.type) || isJoin(node)) return "()=>true";
	if (node.type === "Identifier") return `()=>$sb.isText(()=>${node.name})`;
	return (node.callee as Node | undefined)?.name === "String" &&
		node.type === "CallExpression"
		? "()=>String===$sb.String"
		: "null";
}

/**
 * Puts the marks and the helpers into the code of an `.astro` module. Whether a slot it is passed may
 * render elsewhere than where a `<slot>` is (`TemplateCode.takesSlots`).
 */
export function instrument(
	module: Module,
	dependencies: Dependencies,
	tables: Tables,
): boolean {
	return new Instrumenter(module, dependencies, tables).instrument();
}

class Instrumenter {
	readonly #module: Module;
	readonly #dependencies: Dependencies;
	readonly #tables: Tables;
	readonly #edits: Edits;
	readonly #code: TemplateCode;
	/**
	 * The values components' tags give that write no markup: each is not known on its own. So a
	 * test in a prop, if not known, leaves the prop not known: to go each way would render the
	 * component, and those in it, for each way of them all together.
	 */
	readonly #given = new Set<Node>();
	/** The values custom elements' tags give a `data-…`, with the attribute of each. */
	readonly #elementProps = new Map<Node, Node>();
	/** What the code met so far is in, that in other code after it: the visit goes from outside in. */
	readonly #arounds: Around[];
	/** The components' functions, whose statements the realm runs, which binds their names. */
	readonly #components = new Set<Node>();
	/** The arrays filtered by `Boolean`. */
	readonly #filtered = new Set<Node>();
	/** The holes of the values of `const`s, forked on the tests that choose the value alone. */
	readonly #constants = new Set<Hole | null>();

	constructor(module: Module, dependencies: Dependencies, tables: Tables) {
		this.#module = module;
		this.#dependencies = dependencies;
		this.#tables = tables;
		this.#edits = module.edits;
		this.#code = new TemplateCode(module, dependencies);
		this.#arounds = [
			{ code: module.program, inHole: null, shadowed: [], reads: null },
		];
	}

	instrument() {
		// What a component's tag gives, before the `{…}` the tag is in.
		for (const call of this.#code.calls) {
			const props = (call.arguments as Node[])[3];
			if (
				this.#code.runtimeName(call.callee) === "renderComponent" &&
				props?.type === "ObjectExpression"
			)
				this.#componentProps(call, props);
		}
		for (const { computed, key, value } of this.#code.properties) {
			// A slot named by an expression: `{ [name]: ($$result) => … }`.
			const slot = value as Node;
			if (
				computed &&
				isFunction(slot) &&
				((slot.params as Node[])[0]?.name as string) === REQUEST
			)
				this.#known(key as Node, "slot");
		}
		this.#statements(this.#module.program.body as Node[]);
		for (const { callee, arguments: args } of this.#code.calls) {
			const [fn] = args as Node[];
			if (
				this.#code.runtimeName(callee) === "createComponent" &&
				fn?.type === "ArrowFunctionExpression"
			)
				this.#component(fn);
		}
		this.#visit();
		return this.#code.takesSlots;
	}

	/** Has a component's function run its statements in the realm (`$sb.body`). */
	#component(fn: Node) {
		this.#components.add(fn);
		const { functions, returns, caught } = this.#code;
		const body = fn.body as Node;
		const params = (fn.params as Node[]).map((p) => p.name as string);
		const statements = body.body as Node[];
		const returning = new Set(
			statements.filter((s) => ownOf(returns, s, functions).length > 0),
		);
		const k =
			this.#tables.bodies.push({
				module: this.#module,
				params,
				statements,
				returning,
			}) - 1;
		// A `return` before the template's, unless a `catch` may go on past it, returns for
		// certain once reached by what is known.
		for (const s of statements.slice(0, -1))
			for (const r of ownOf(returns, s, [...functions, ...caught]))
				this.#edits.wrap(r.start, r.end, "{$sb.returns();", "}");
		this.#edits.replace(
			body.start,
			body.end,
			`{return $sb.body(${k},${params.join()})}`,
		);
		this.#statements(statements);
	}

	#site(at: number): number {
		return this.#tables.sites.push({ module: this.#module, at }) - 1;
	}

	#piece(source: Node): number {
		return this.#tables.pieces.push(source) - 1;
	}

	#newHole(
		at: number,
		attribute: string | null,
		expression: Node | null = null,
		outer: Hole | null = null,
	): { k: number; hole: Hole } {
		const hole: Hole = {
			module: this.#module,
			at,
			outer,
			nested: [],
			tests: new Map(),
			attribute,
			expression,
			isHtml: false,
			json: null,
			absence: "expression",
		};
		return { k: this.#tables.holes.push(hole) - 1, hole };
	}

	/**
	 * Whether code awaits a value, or yields one, but in what is not known on its own: a
	 * template's `{…}`, or what a component's tag gives.
	 */
	#awaits(code: Node): boolean {
		return this.#code.awaits(code, this.#given);
	}

	/**
	 * Has a helper, whose call `call` starts, give the value of some code, marked if not known:
	 * one the code awaits is the request's, and the function a helper calls may not await it.
	 */
	#guard(code: Node, call: string) {
		if (this.#awaits(code))
			this.#edits.replace(code.start, code.end, `${call}$sb.unknown)`);
		else this.#edits.wrap(code.start, code.end, `${call}()=>(`, "))");
	}

	/**
	 * Wraps the values of an id's expression, each of which may be a parameter: the source
	 * writes the same expression.
	 */
	#pieces(node: Node, source: Node): void {
		const src = strip(source);
		if (node.type === "TemplateLiteral")
			for (const [i, e] of (node.expressions as Node[]).entries())
				this.#pieces(e, (src.expressions as Node[])[i] as Node);
		else if (node.type === "BinaryExpression" && node.operator === "+") {
			const left = node.left as Node;
			const right = node.right as Node;
			const p = this.#piece(src);
			this.#edits.wrap(node.start, node.end, `$sb.plus(${p},()=>(`, "))");
			// With the `( )` each side is in, of which the `+` between them may leave a half.
			this.#edits.replace(node.start, left.start, "");
			this.#edits.replace(left.end, right.start, "),()=>(");
			this.#edits.replace(right.end, node.end, "");
			this.#pieces(left, src.left as Node);
			this.#pieces(right, src.right as Node);
		} else this.#guard(node, `$sb.piece(${this.#piece(src)},`);
	}

	/**
	 * Passes on a value a tag gives (a prop, a spread, a slot's name), marked if not known; one
	 * that writes markup it may render is not known as the hole it is in. `id`: the expression
	 * the source writes for an `id`, each value of which is marked on its own.
	 */
	#known(value: Node, helper: string, id?: Node) {
		const isPlain = !this.#code.writesMarkup(value);
		if (isPlain && id)
			this.#edits.wrap(value.start, value.end, `$sb.${helper}(()=>(`, "))");
		else if (isPlain) this.#guard(value, `$sb.${helper}(`);
		if (id) this.#pieces(value, id);
		if (isPlain) this.#given.add(value);
	}

	/**
	 * The props of a component's tag: props and spreads not known marked, ids made of their
	 * values.
	 */
	#componentProps(call: Node, props: Node) {
		const element = sourceNode(
			this.#module,
			this.#code.twin(call).start,
			"JSXOpeningElement",
		);
		const attributes = ((element?.attributes ?? []) as Node[]).filter(
			(a) => a.type === "JSXAttribute",
		);
		const sources = attributes.filter(
			(a) => ((a.name as Node).name as string).toLowerCase() === "id",
		);
		// The compiler writes a custom element's tag as its name.
		const isElement = typeof (call.arguments as Node[])[2]?.value === "string";
		let i = 0;
		for (const p of props.properties as Node[]) {
			if (p.type === "SpreadElement") {
				this.#known(p.argument as Node, "spread");
				continue;
			}
			// The compiler writes each key a tag gives as a string.
			const name = (p.key as Node).value;
			const isId = !p.computed && String(name).toLowerCase() === "id";
			const own = attributes.find((a) => (a.name as Node).name === name);
			if (isElement && own && DATA.test(String(name)))
				this.#elementProps.set(p.value as Node, own);
			const source = isId
				? (sources[i++]?.value as Node | null | undefined)
				: null;
			// A value written in HTML, a string or none, is known.
			this.#known(
				p.value as Node,
				"prop",
				source?.expression as Node | undefined,
			);
		}
	}

	/** Says what some code is in, before the visit comes to it. */
	#put(
		code: Node | null | undefined,
		inHole: Hole | null,
		shadowed: string[],
		reads: Reads = null,
	) {
		if (!code) return;
		if (
			this.#constants.has(inHole) &&
			!/^(Conditional|Logical)Expression$/.test(code.type)
		)
			inHole = null;
		if (reads === "html") {
			// With no test in it, a join is text whatever it changes.
			const text = !isJoin(code)
				? textIf(code)
				: this.#code.hasTest(code)
					? this.#code.stillIf([code])
					: "[]";
			const helper = isJoin(code) ? "joined" : "text";
			if (text && text !== "null")
				this.#edits.wrap(
					code.start,
					code.end,
					`$sb.${helper}(${text},()=>(`,
					"))",
				);
			// Astro renders the text of a primitive, not markup in what makes it.
			if (PRIMITIVE.has(code.type)) inHole = reads = null;
		}
		this.#arounds.push({ code, inHole, shadowed, reads });
	}

	/** Statements the realm runs, which binds their names: a `{…}` may write that of a `const`. */
	#statements(statements: Node[]) {
		for (const { kind, declarations } of statements)
			if (kind === "const")
				for (const d of declarations as Node[]) this.#constant(d);
	}

	/** Has the name of a `const` that may be text say so, where its value is not known. */
	#constant(d: Node) {
		const value = d.init as Node;
		const isAwaited = this.#awaits(value);
		if (
			(d.id as Node).type !== "Identifier" ||
			!(isAwaited ? PRIMITIVE.has(value.type) : MAY_BE_TEXT.test(value.type)) ||
			this.#code.writesMarkup(value)
		)
			return;
		if (isAwaited) {
			// It runs once: a promise it makes is not made again for each way its tests go.
			this.#edits.wrap(
				value.start,
				value.end,
				"(await $sb.later(async()=>(",
				")))[0]",
			);
			return;
		}
		const { k, hole } = this.#newHole(value.start, null);
		this.#edits.wrap(value.start, value.end, `$sb.value(${k},()=>(`, "))");
		this.#constants.add(hole);
		this.#put(value, hole, [], "html");
	}

	/** The JSON an attribute writes, if its value is JSON. */
	#jsonIn(
		attribute: Node | null | undefined,
		shadowed: string[],
	): JsonAttribute | null {
		// A string, or no value, has no expression.
		const value = attribute?.value as Node | null | undefined;
		const expression = value?.expression as Node | undefined;
		if (!attribute || !expression) return null;
		const json = jsonOf(expression, this.#module.constants, shadowed);
		if (json === null) return null;
		const written = {
			...json,
			module: this.#module,
			attribute,
			expression,
			breaks: undefined,
		};
		this.#tables.json.push(written);
		return written;
	}

	/** Has a `{…}` of a template run on its own: an `id`'s, another attribute's, or a child's. */
	#hole(e: Node, shadowed: string[]) {
		const name = this.#code.runtimeName((e as { callee?: unknown }).callee);
		const [value, attribute] = (e.arguments ?? []) as Node[];
		const { start } = this.#code.twin(e);
		/** The attribute the `{…}` is compiled from. */
		const source = () => sourceNode(this.#module, start, "JSXAttribute");
		const named =
			name === "addAttribute" && typeof attribute?.value === "string"
				? attribute.value
				: undefined;
		if (named?.toLowerCase() === "id") {
			const v = value as Node;
			// The source writes the id's expression in `{…}`.
			const expression = ((source() as Node).value as Node).expression as Node;
			const { k } = this.#newHole(start, "id", expression);
			const whole = this.#piece(expression);
			this.#edits.replace(e.start, v.start, `$sb.id(${k},${whole},()=>(`);
			this.#edits.replace(v.end, e.end, "))");
			this.#pieces(v, expression);
			return this.#put(e, null, shadowed);
		}
		if (named !== undefined || name === "spreadAttributes") {
			const { k } = this.#newHole(start, named ?? null);
			this.#guard(e, `$sb.attr(${k},`);
			if (named !== undefined && DATA.test(named))
				this.#jsonIn(source(), shadowed);
			return this.#put(e, null, shadowed);
		}
		const { k, hole } = this.#newHole(start, "");
		hole.absence = TAG_ABSENCES[name ?? ""] ?? hole.absence;
		// The compiler writes it for `set:html` alone.
		if (name === "unescapeHTML")
			Object.assign(hole, {
				isHtml: true,
				json: this.#jsonIn(source(), shadowed),
			});
		// A value a hole awaits is the request's: the hole is not known.
		if (this.#awaits(e))
			this.#edits.replace(e.start, e.end, `$sb.hole(${k},null,$$scope)`);
		else this.#edits.wrap(e.start, e.end, `$sb.hole(${k},()=>(`, "),$$scope)");
		this.#put(e, hole, shadowed, "html");
	}

	/** Visits the code from outside in, each node given what it is in. */
	#visit() {
		const on =
			(handle: (node: Node, around: Around) => void) => (node: unknown) => {
				const n = node as Node;
				const around = this.#arounds.findLast((a) => isIn(n, a.code)) as Around;
				handle(
					n,
					around.code === n
						? around
						: { ...around, reads: innerOf(around.reads) },
				);
			};
		const onScope = (namesOf: (node: Node) => string[]) =>
			on((node, { inHole, shadowed, reads }) => {
				if (!this.#components.has(node))
					this.#put(
						node,
						inHole,
						[...shadowed, ...namesOf(node)],
						innerOf(reads),
					);
			});
		const onFunction = onScope((node) => this.#code.namesDeclaredBy(node));
		const onTest = on((node, around) => this.#test(node, around));
		new this.#dependencies.Visitor({
			CallExpression: on((node, around) => this.#call(node, around)),
			TaggedTemplateExpression: on((node, around) =>
				this.#template(node, around),
			),
			// What a component's tag gives is not in the `{…}` the tag is in.
			Property: on(({ computed, value }, { shadowed }) => {
				if (computed || !this.#given.has(value as Node)) return;
				this.#put(value as Node, null, shadowed);
				this.#jsonIn(this.#elementProps.get(value as Node), shadowed);
			}),
			ArrayExpression: on((node, around) => this.#array(node, around)),
			SequenceExpression: on((node, { inHole, shadowed, reads }) =>
				this.#put((node.expressions as Node[]).at(-1), inHole, shadowed, reads),
			),
			ConditionalExpression: onTest,
			LogicalExpression: onTest,
			FunctionExpression: onFunction,
			ArrowFunctionExpression: onFunction,
			FunctionDeclaration: onFunction,
			StaticBlock: onFunction,
			// Its name is declared inside it.
			ClassExpression: onScope((node) =>
				declaredNames(this.#dependencies, node),
			),
		}).visit(this.#module.program as never);
	}

	/** Has a test go each way where it is not known, if that is enough for what reads its value. */
	#test(node: Node, { inHole, shadowed, reads }: Around) {
		if (!inHole) return;
		const { left, right, consequent, alternate, operator } = node;
		const test = (node.test ?? left) as Node;
		const values = [consequent, alternate, right] as (Node | undefined)[];
		if (operator && reads && !DECIDED[reads].includes(operator as string)) {
			for (const n of [test, ...values]) this.#put(n, inHole, shadowed, "more");
			return;
		}
		const text = reads === "html" ? textIf(test) : "null";
		this.#guard(test, `$sb.test(${test.end},${text},`);
		this.#put(test, inHole, shadowed, operator === "??" ? "more" : "truth");
		for (let hole: Hole | null = inHole; hole; hole = hole.outer)
			hole.tests.set(test.end, {
				test,
				// `a && X` renders `a` when `a` is falsy; `a || X`, `a ?? X` and `a ? X : Y`
				// render what they write first when it is truthy.
				first: operator !== "&&",
			});
		for (const n of values) this.#put(n, inHole, shadowed, reads);
	}

	/**
	 * Has a call with tests in it run knowing the functions it calls whichever way the tests go:
	 * what it calls, and what a method of an array with an item passes each. Where one is not
	 * known, nor is the call. An array Astro renders that may have no item is a `{…}` of its own.
	 */
	#call(node: Node, { inHole, shadowed, reads }: Around) {
		if (!inHole || this.#code.runtimeName(node.callee)) return;
		const args = node.arguments as Node[];
		const method = methodOf(node);
		// Of an array filtered by `Boolean`, Astro renders what it would of the array, but `0`.
		if (
			reads === "html" &&
			method?.name === "filter" &&
			(method.on.elements as unknown[] | undefined)?.length &&
			args[0]?.name === "Boolean"
		) {
			this.#edits.wrap(args[0].start, args[0].end, "$sb.boolean(()=>", ")");
			this.#filtered.add(method.on);
			this.#put(method.on, inHole, shadowed, reads);
			return;
		}
		if (
			!this.#code.hasTest(node) ||
			// What is after it in the chain may not run.
			this.#code.chains.some((c) => isIn(node, c)) ||
			this.#awaits(node)
		)
			return;
		const still = this.#code.stillIf([node]);
		if (!still) return;
		if (reads === "html" && this.#code.functionsOf(passedTo(node) ?? [])) {
			const { k, hole } = this.#itemHole(inHole);
			this.#edits.wrap(
				node.start,
				node.end,
				`$sb.inner(${k},()=>(`,
				`),$$scope,${still})`,
			);
			this.#put(node, hole, shadowed);
			return;
		}
		const called = calledBy(node);
		const hasItem =
			method?.on.type === "ArrayExpression" &&
			(method.on.elements as (Node | null)[]).some(
				(item) => item && item.type !== "SpreadElement",
			);
		const functions = this.#code.functionsOf([
			called,
			...(hasItem && CALLS.test(method.name) ? args.slice(0, 1) : []),
		]);
		if (functions)
			this.#edits.wrap(
				node.start,
				node.end,
				`$sb.call(${functions},${still},()=>(`,
				"))",
			);
	}

	/** Marks the elements a template writes, and has each of its `{…}` run on its own. */
	#template(node: Node, { inHole, shadowed }: Around) {
		if (!this.#code.run.includes(node)) return;
		for (let hole = inHole; hole; hole = hole.outer)
			hole.nested.push({ node, shadowed });
		const quasi = node.quasi as Node;
		for (const q of quasi.quasis as Node[])
			for (const m of this.#edits.code
				.slice(q.start, q.end)
				.matchAll(/<[A-Za-z]/g)) {
				const at = q.start + m.index;
				const site = this.#site(this.#code.twin(q).start + m.index);
				this.#edits.replace(at, at, mark("e", site));
			}
		for (const e of quasi.expressions as Node[]) {
			const name = this.#code.runtimeName((e as { callee?: unknown }).callee);
			// Astro counts the `<template>`s open in the request that renders them, by these two.
			if (name !== "templateEnter" && name !== "templateExit")
				this.#hole(e, shadowed);
		}
	}

	/** Has each item of an array Astro renders be one of its own, as Astro renders it. */
	#array(node: Node, around: Around) {
		if (around.reads !== "html") return;
		const items = (node.elements as (Node | null)[]).filter((i) => !!i);
		const isFiltered = this.#filtered.has(node);
		// Those whose tests may decide what others read.
		const still = this.#code.stillIf(
			items.slice(0, -1).filter((i) => this.#code.hasTest(i)),
		);
		this.#edits.wrap(
			node.start,
			node.end,
			`$sb.array(${still},${isFiltered},()=>(`,
			"))",
		);
		for (const item of items) this.#item(item, around, isFiltered);
	}

	/** A `{…}` of its own in another. */
	#itemHole(inHole: Hole) {
		return this.#newHole(inHole.at, inHole.attribute, null, inHole);
	}

	/**
	 * Has an item of an array Astro renders be a `{…}` of its own, but one it writes. What a
	 * `{…}` gives is a promise: `isFiltered`, it gives nothing for what `Boolean` leaves out.
	 */
	#item(item: Node, { inHole, shadowed }: Around, isFiltered: boolean) {
		if (!inHole || /^(TaggedTemplateExpression|Literal)$/.test(item.type))
			return this.#put(item, inHole, shadowed, "html");
		const { k, hole } = this.#itemHole(inHole);
		if (item.type === "SpreadElement") {
			const { start, end } = item.argument as Node;
			this.#edits.wrap(
				start,
				end,
				`[$sb.inner(${k},()=>[...(`,
				`)]${isFiltered ? ".filter((x)=>x)" : ""},$$scope)]`,
			);
			return this.#put(item.argument as Node, hole, shadowed);
		}
		this.#edits.wrap(
			item.start,
			item.end,
			`$sb.inner(${k},()=>(`,
			`)${isFiltered ? '||""' : ""},$$scope)`,
		);
		this.#put(item, hole, shadowed, "html");
	}
}
