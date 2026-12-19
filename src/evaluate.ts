// An expression → its value as a build fixes it: a build-time constant, a value made of the
// props and slots a template is rendered with, or one not known until run time.

import { parse } from "@astrojs/compiler-rs";
import { toCamelCaseIdentifier } from "./dom-types.ts";

/** An ESTree node as the compiler's JSON gives it. */
export interface AstNode {
	type: string;
	[key: string]: unknown;
}

export function isNode(value: unknown): value is AstNode {
	return typeof (value as { type?: unknown } | null)?.type === "string";
}

/** A module a template imports: its id, by which modules it imports are read, and its source. */
export interface ModuleSource {
	id: string;
	source: string;
}

/**
 * Reads the module a specifier names, imported by the module with the id `importer` (null:
 * the template itself); null when there is none.
 */
export type ModuleReader = (
	specifier: string,
	importer: string | null,
) => ModuleSource | null;

/**
 * What a build fixes besides the source: `import.meta.env` as the server's modules read it,
 * and `Astro.site` and `Astro.generator`.
 */
export interface BuildConstants {
	env: Readonly<Record<string, unknown>>;
	site: string | undefined;
	generator: string;
}

/** A value not known until run time. */
export const UNKNOWN = Symbol("unknown");
export type Unknown = typeof UNKNOWN;

/**
 * An object, array or function known at build time: its properties, by key, each known or
 * not; the text it renders (`String`), null when not known; whether its properties are fixed
 * (`as const`, a module's namespace, an enum), and whether it may have properties it does
 * not list, which are then not known.
 */
export class ObjectValue extends Map<string, Known | Unknown> {
	readonly text: string | null;
	readonly kind: "object" | "function";
	readonly frozen: boolean;
	readonly open: boolean;
	constructor(
		options: {
			text?: string | null;
			kind?: "object" | "function";
			frozen?: boolean;
			open?: boolean;
		} = {},
	) {
		super();
		this.kind = options.kind ?? "object";
		this.text =
			options.text !== undefined
				? options.text
				: this.kind === "object"
					? "[object Object]"
					: null;
		this.frozen = options.frozen ?? true;
		this.open = options.open ?? this.kind === "function";
	}

	/** A property by key: one it may have without listing, or inherit, is not known. */
	property(key: string): Known | Unknown {
		if (this.has(key)) return this.get(key) as Known | Unknown;
		return this.open || key in {} ? UNKNOWN : undefined;
	}
}

/** An array: its items, by index. */
export class ArrayValue extends ObjectValue {
	readonly items: (Known | Unknown)[];
	constructor(items: (Known | Unknown)[], frozen: boolean) {
		// An array renders its items joined by `,`, `null` and `undefined` as nothing.
		const texts = items.map((item) =>
			item == null ? "" : item === UNKNOWN ? UNKNOWN : stringOf(item),
		);
		super({
			text: texts.includes(UNKNOWN) ? null : texts.join(","),
			frozen,
		});
		this.items = items;
	}

	override property(key: string): Known | Unknown {
		if (key === "length") return this.items.length;
		if (/^(0|[1-9]\d*)$/.test(key) && Number(key) < this.items.length)
			return this.items[Number(key)];
		return key in [] ? UNKNOWN : undefined;
	}
}

/** A component, an `.astro` module's default export: its text is its code, not known. */
export class Component extends ObjectValue {
	readonly module: ModuleSource;
	constructor(module: ModuleSource) {
		super({ kind: "function" });
		this.module = module;
	}
}

/** A regular expression, which renders its pattern and its flags. */
class RegExpValue extends ObjectValue {
	readonly pattern: string;
	readonly flags: string;
	constructor(pattern: string, flags: string) {
		super({ text: `/${pattern}/${flags}`, open: true });
		this.pattern = pattern;
		this.flags = flags;
	}
}

/** A function or namespace of the standard library that returns the same for the same arguments. */
class Builtin extends ObjectValue {
	readonly target: object;
	constructor(target: object) {
		super({
			kind: typeof target === "function" ? "function" : "object",
			text: null,
			open: true,
		});
		this.target = target;
	}
}

/**
 * Where a template renders: the props it is passed, as `Astro.props` reads them, and whether a
 * slot is passed markup.
 */
export interface Frame {
	props: PropsValue;
	slot(name: string): boolean | Unknown;
}

/**
 * `Astro.props` where a template renders, or the rest of it a pattern leaves
 * (`const { id, ...rest } = Astro.props`): the props passed, and whether a spread may pass
 * others (`open`); those `omitted` are `undefined`.
 */
export class PropsValue extends ObjectValue {
	readonly frame: Frame;
	readonly omitted: ReadonlySet<string>;
	constructor(
		frame: Frame,
		passed: ReadonlyMap<string, Known | Unknown>,
		open: boolean,
		omitted: ReadonlySet<string> = new Set(),
	) {
		super({
			text:
				open || passed.has("toString") || passed.has("valueOf")
					? null
					: "[object Object]",
			open,
		});
		for (const [key, value] of passed)
			if (!omitted.has(key)) this.set(key, value);
		this.frame = frame;
		this.omitted = omitted;
	}

	override property(key: string): Known | Unknown {
		return this.omitted.has(key) ? undefined : super.property(key);
	}

	without(keys: Iterable<string>): PropsValue {
		return new PropsValue(
			this.frame,
			this,
			this.open,
			new Set([...this.omitted, ...keys]),
		);
	}
}

/** Markup as a value (`<Layout sidebar={<nav />} />`): what it renders, in the frame it is written in. */
export class Markup extends ObjectValue {
	readonly content: unknown;
	readonly frame: Frame;
	constructor(content: unknown, frame: Frame) {
		super({ text: null, open: true });
		this.content = content;
		this.frame = frame;
	}
}

/** `Astro.slots`, whose `has` tells whether a slot is passed markup where the template renders. */
class SlotsValue extends ObjectValue {
	constructor() {
		super({ open: true });
	}
}

/** `Astro`, whose `props` are those the template is rendered with. */
class AstroValue extends ObjectValue {
	constructor() {
		super({ open: true });
	}
}

/**
 * An optional chain that met `null` or `undefined` (`a?.b.c`): the rest of the chain is not
 * read, and the chain is `undefined`.
 */
const SHORT = new ObjectValue();

/** A part of an object or array not known, which leaves the rest known. */
const HOLE = new ObjectValue();
const hole = (value: Value): Value => (value === UNKNOWN ? HOLE : value);
const unhole = (value: Known): Known | Unknown =>
	value === HOLE ? UNKNOWN : value;

/** A value known at build time. */
export type Known =
	string | number | boolean | bigint | null | undefined | ObjectValue;

/** A value made of the props and slots a template is rendered with: known where it renders. */
export class Deferred {
	readonly force: (frame: Frame) => Known | Unknown;
	constructor(force: (frame: Frame) => Known | Unknown) {
		this.force = force;
	}
}

/** The value of an expression. */
export type Value = Known | Unknown | Deferred;

/** `Astro.props`, as the frame the template renders in passes them. */
const PROPS = new Deferred((frame) => frame.props);

/** Names bound to values, each evaluated when it is first used. */
export type Scope = ReadonlyMap<string, () => Value>;

/**
 * What an expression is evaluated in: the names bound, those hidden by functions and classes
 * around it, and what each JSX element as a value renders.
 */
export interface Env {
	scope: Scope;
	shadowed: ReadonlySet<string>;
	markup?: (node: AstNode) => unknown;
}

/** A value where a template renders; one made of its props is not known without a frame. */
export function force(value: Value, frame: Frame | null): Known | Unknown {
	if (!(value instanceof Deferred)) return value;
	return frame === null ? UNKNOWN : value.force(frame);
}

/** Whether a value is known at build time, wherever the template renders. */
export function isKnown(value: Value): value is Known {
	return value !== UNKNOWN && !(value instanceof Deferred);
}

/**
 * `f` of known values; of values made of props, a value made of them; of a value not known,
 * none. What throws is not known: it fails the render.
 */
function lift(args: Value[], f: (...known: Known[]) => Value): Value {
	if (args.includes(UNKNOWN)) return UNKNOWN;
	if (args.some((a) => a instanceof Deferred))
		return new Deferred((frame) =>
			force(
				lift(
					args.map((a) => force(a, frame)),
					f,
				),
				frame,
			),
		);
	try {
		return f(...(args as Known[]));
	} catch {
		return UNKNOWN;
	}
}

/** Whether a value is truthy: every object is. */
export function truthy(value: Known): boolean {
	return value instanceof ObjectValue || Boolean(value);
}

/** The JavaScript value an operator reads: an object converts to its text, if known. */
const natives = new WeakMap<ObjectValue, object>();
function toJS(value: Known): unknown {
	if (!(value instanceof ObjectValue)) return value;
	if (value instanceof Builtin) return value.target;
	let native = natives.get(value);
	if (native === undefined) {
		const toPrimitive = () => {
			if (value.text === null) throw new TypeError("not known");
			return value.text;
		};
		// A function is an object `typeof` names "function": a bound one has no code of its own.
		native = Object.assign(
			value.kind === "function" ? Boolean.bind(null) : {},
			{ [Symbol.toPrimitive]: toPrimitive },
		);
		natives.set(value, native);
	}
	return native;
}

/** The text a value renders, as `String` gives it. */
export function stringOf(value: Known): string | Unknown {
	try {
		return String(toJS(value));
	} catch {
		return UNKNOWN;
	}
}

/** The id a value renders: none for `null` and `undefined`, else its text. */
export function idText(value: Known | Unknown): string | null | Unknown {
	if (value === UNKNOWN) return UNKNOWN;
	return value == null ? null : stringOf(value);
}

/** The key a value names a property by (`o[key]`, `{ [key]: v }`, `slot={key}`). */
export function keyOf(value: Known): string {
	const text = stringOf(value);
	if (text === UNKNOWN) throw new TypeError("not known");
	return text;
}

/**
 * A plain JavaScript copy of a value, for a function of the standard library; it throws for
 * one with any property not known, or a function.
 */
function toPlain(value: Known | Unknown): unknown {
	if (value === UNKNOWN) throw new TypeError("not known");
	if (!(value instanceof ObjectValue)) return value;
	if (value instanceof RegExpValue)
		return new RegExp(value.pattern, value.flags);
	if (value instanceof ArrayValue) return value.items.map(toPlain);
	if (value.open || value.text !== "[object Object]")
		throw new TypeError("not plain");
	return Object.fromEntries([...value].map(([k, v]) => [k, toPlain(v)]));
}

/**
 * A value a function of the standard library returns, given plain values: a primitive, or a
 * new object, whose properties may change.
 */
function fromPlain(value: unknown): Known | Unknown {
	if (value === null || typeof value !== "object") return value as Known;
	if (Array.isArray(value)) return new ArrayValue(value.map(fromPlain), false);
	if (Object.getPrototypeOf(value) !== Object.prototype) return UNKNOWN;
	const object = new ObjectValue({ frozen: false });
	for (const [key, item] of Object.entries(value))
		object.set(key, fromPlain(item));
	return object;
}

/**
 * A property of a known value: `Astro.props` is the frame's; a method of a primitive is called,
 * not read; a function of the standard library is one.
 */
function member(object: Known, key: string): Value {
	if (object instanceof AstroValue && key === "props") return PROPS;
	if (object instanceof Builtin) {
		// One left out of a namespace (`Math.random`), or inherited, is not known; one the
		// standard library has not is `undefined`.
		if (!Object.hasOwn(object.target, key))
			return key in (WHOLE.get(object.target) ?? object.target)
				? UNKNOWN
				: undefined;
		const property = (object.target as Record<string, unknown>)[key];
		return typeof property === "object" || typeof property === "function"
			? new Builtin(property as object)
			: (property as Known);
	}
	if (object instanceof ObjectValue) return object.property(key);
	if (object == null) throw new TypeError("no properties");
	const property = (object as unknown as Record<string, unknown>)[key];
	return typeof property === "function" ? UNKNOWN : (property as Known);
}

/** The methods of a primitive or an array that return the same for the same arguments. */
const LOCALE = /^(localeCompare|toLocale)/;
const METHODS: Record<string, ReadonlySet<string>> = {
	string: new Set(
		Object.getOwnPropertyNames(String.prototype).filter(
			(name) => name !== "constructor" && !LOCALE.test(name),
		),
	),
	number: new Set([
		"toExponential",
		"toFixed",
		"toPrecision",
		"toString",
		"valueOf",
	]),
	bigint: new Set(["toString", "valueOf"]),
	boolean: new Set(["toString", "valueOf"]),
	array: new Set([
		"at",
		"concat",
		"flat",
		"includes",
		"indexOf",
		"join",
		"lastIndexOf",
		"slice",
		"toReversed",
		"toSorted",
		"toSpliced",
		"toString",
		"with",
	]),
};

/** The functions of the standard library that return the same for the same arguments, by name. */
const { random: _random, ...math } = Object.getOwnPropertyDescriptors(Math);
const MATH = Object.defineProperties({}, math);
const JSON_ = { stringify: JSON.stringify };
const OBJECT = {
	keys: Object.keys,
	values: Object.values,
	entries: Object.entries,
	freeze: Object.freeze,
};
const GLOBALS: Record<string, object> = {
	String,
	Number,
	Boolean,
	BigInt,
	parseInt,
	parseFloat,
	isNaN,
	isFinite,
	encodeURI,
	encodeURIComponent,
	decodeURI,
	decodeURIComponent,
	Math: MATH,
	JSON: JSON_,
	Object: OBJECT,
};
/** The namespace each of those that leave some of it out is part of. */
const WHOLE = new Map<object, object>([
	[MATH, Math],
	[JSON_, JSON],
	[OBJECT, Object],
]);

/**
 * A value bound to a name, or in an object frozen: an object whose properties may change
 * (`const o = {}`) is then known by its identity and type only.
 */
function seal(value: Known | Unknown): Known | Unknown {
	if (!(value instanceof ObjectValue) || value.frozen) return value;
	return new ObjectValue({ kind: value.kind, text: null, open: true });
}

/** `Object.freeze`: a copy whose own properties are fixed. */
function freeze(value: Known): Known {
	if (!(value instanceof ObjectValue) || value.frozen) return value;
	if (value instanceof ArrayValue)
		return new ArrayValue(value.items.map(seal), true);
	const copy = new ObjectValue({ text: value.text, open: value.open });
	for (const [key, item] of value) copy.set(key, seal(item));
	return copy;
}

/** A call: of a method of a primitive or an array, or of a function of the standard library. */
function call(
	callee: Known,
	receiver: Known | null,
	key: string,
	args: Known[],
): Known | Unknown {
	if (receiver !== null && !(receiver instanceof Builtin)) {
		// An object's own `toString` and `valueOf` leave its text not known.
		if (
			receiver instanceof ObjectValue &&
			!(receiver instanceof ArrayValue) &&
			(key === "toString" || key === "valueOf")
		) {
			if (receiver.text === null) return UNKNOWN;
			return key === "toString" ? receiver.text : receiver;
		}
		const type =
			receiver instanceof ArrayValue
				? "array"
				: receiver instanceof ObjectValue
					? ""
					: typeof receiver;
		if (!METHODS[type]?.has(key)) return UNKNOWN;
		const target = toPlain(receiver) as Record<
			string,
			(...a: unknown[]) => unknown
		>;
		return fromPlain(target[key]?.apply(target, args.map(toPlain)));
	}
	if (!(callee instanceof Builtin) || typeof callee.target !== "function")
		return UNKNOWN;
	if (callee.target === Object.freeze) return freeze(args[0]);
	return fromPlain(
		(callee.target as (...a: unknown[]) => unknown).apply(
			receiver?.target,
			args.map(toPlain),
		),
	);
}

const UNARY: Record<string, (a: never) => unknown> = {
	"-": (a: number) => -a,
	"+": (a: number) => +a,
	"~": (a: number) => ~a,
	typeof: (a) => typeof a,
};

const BINARY: Record<string, (a: never, b: never) => unknown> = {
	"+": (a: number, b: number) => a + b,
	"-": (a: number, b: number) => a - b,
	"*": (a: number, b: number) => a * b,
	"/": (a: number, b: number) => a / b,
	"%": (a: number, b: number) => a % b,
	"**": (a: number, b: number) => a ** b,
	// biome-ignore lint/suspicious/noDoubleEquals: the template's `==` converts as JavaScript's does.
	"==": (a, b) => a == b,
	// biome-ignore lint/suspicious/noDoubleEquals: the template's `!=` converts as JavaScript's does.
	"!=": (a, b) => a != b,
	"===": (a, b) => a === b,
	"!==": (a, b) => a !== b,
	"<": (a: number, b: number) => a < b,
	"<=": (a: number, b: number) => a <= b,
	">": (a: number, b: number) => a > b,
	">=": (a: number, b: number) => a >= b,
	"<<": (a: number, b: number) => a << b,
	">>": (a: number, b: number) => a >> b,
	">>>": (a: number, b: number) => a >>> b,
	"&": (a: number, b: number) => a & b,
	"|": (a: number, b: number) => a | b,
	"^": (a: number, b: number) => a ^ b,
};

/** `key in object`: of an object with properties it does not list, not known. */
function has(key: string, object: Known): Known | Unknown {
	if (!(object instanceof ObjectValue)) throw new TypeError("not an object");
	if (object instanceof ArrayValue) return object.property(key) !== undefined;
	if (object.has(key)) return true;
	return object.open ? UNKNOWN : key in {};
}

/**
 * The test under which `content` renders in `{left && content}`, `{left || content}` and
 * `{left ?? content}`: `left` truthy, falsy, or `null` or `undefined`.
 */
export function conditionOf(left: Value, operator: string): Value {
	if (operator === "&&") return left;
	return lift([left], (l) => (operator === "||" ? !truthy(l) : l == null));
}

/** A template literal's text between its expressions. */
type Quasi = { value: { cooked: string; raw: string } };

/** The name an import or export specifier, or a property's key, gives: `x`, `"x"` or `1`. */
function nameOf(node: unknown): string {
	const name = node as AstNode;
	return String(name.type === "Literal" ? name.value : name.name);
}

/** `x` in `as const`. */
function isConstType(node: unknown): boolean {
	const type = node as AstNode;
	return (
		type.type === "TSTypeReference" &&
		(type.typeName as AstNode).type === "Identifier" &&
		(type.typeName as AstNode).name === "const"
	);
}

/** The items of a spread or pattern (`[...x]`, `f(...x)`, `[a] = x`): an array's, a string's characters. */
function itemsOf(value: Known): (Known | Unknown)[] {
	if (value instanceof ArrayValue) return value.items;
	if (typeof value === "string") return [...value];
	throw new TypeError("not iterable");
}

/** A function: known by its identity and type, as a class is, but not what it returns. */
function functionValue(): ObjectValue {
	return new ObjectValue({ kind: "function" });
}

/** An expression without what changes only its type, or makes it optional: `( )`, `as`, `!`, `?.`. */
function strip(node: unknown): AstNode {
	let inner = node as AstNode;
	while (
		[
			"ParenthesizedExpression",
			"TSAsExpression",
			"TSSatisfiesExpression",
			"TSNonNullExpression",
			"ChainExpression",
		].includes(inner.type)
	)
		inner = inner.expression as AstNode;
	return inner;
}

/**
 * The value of an expression. An object written `as const`, or in one, has its properties
 * fixed (`readonly`); any other object, bound to a name, may change.
 */
export function evaluate(node: unknown, env: Env, readonly = false): Value {
	if (!isNode(node)) return UNKNOWN;
	const inner = (child: unknown, frozen = readonly) =>
		evaluate(child, env, frozen);
	switch (node.type) {
		case "ParenthesizedExpression":
		case "TSSatisfiesExpression":
		case "TSNonNullExpression":
		case "TSTypeAssertion":
		case "TSInstantiationExpression":
			return inner(node.expression);
		case "TSAsExpression":
			return inner(
				node.expression,
				readonly || isConstType(node.typeAnnotation),
			);
		case "Literal":
			if (typeof node.bigint === "string") return BigInt(node.bigint);
			if (node.regex) {
				// The compiler gives the flags in their own order, as a RegExp renders them.
				const { pattern, flags } = node.regex as {
					pattern: string;
					flags: string;
				};
				return new RegExpValue(pattern, flags);
			}
			return node.value as Known;
		case "TemplateLiteral": {
			const quasis = node.quasis as Quasi[];
			return lift(
				(node.expressions as unknown[]).map((e) => inner(e)),
				(...values) =>
					values.reduce(
						(text: string, value, i) =>
							text +
							String(toJS(value)) +
							(quasis[i + 1] as Quasi).value.cooked,
						(quasis[0] as Quasi).value.cooked,
					),
			);
		}
		case "TaggedTemplateExpression": {
			// `String.raw` is the one tag of the standard library.
			const quasi = node.quasi as AstNode;
			const raw = (quasi.quasis as Quasi[]).map((q) => q.value.raw);
			return lift(
				[
					inner(node.tag),
					...(quasi.expressions as unknown[]).map((e) => inner(e)),
				],
				(tag, ...values) =>
					tag instanceof Builtin && tag.target === String.raw
						? String.raw({ raw }, ...values.map(toJS))
						: UNKNOWN,
			);
		}
		case "UnaryExpression": {
			const operator = node.operator as string;
			// `void` gives `undefined`, whatever its argument.
			if (operator === "void") return undefined;
			if (operator === "!")
				return lift([inner(node.argument)], (v) => !truthy(v));
			const f = UNARY[operator];
			if (f === undefined) return UNKNOWN;
			return lift([inner(node.argument)], (v) => f(toJS(v) as never) as Known);
		}
		case "BinaryExpression": {
			const operator = node.operator as string;
			const left = inner(node.left);
			const right = inner(node.right);
			if (operator === "in")
				return lift([left, right], (k, o) => has(keyOf(k), o));
			const f = BINARY[operator];
			if (f === undefined) return UNKNOWN;
			return lift(
				[left, right],
				(a, b) => f(toJS(a) as never, toJS(b) as never) as Known,
			);
		}
		case "LogicalExpression": {
			const operator = node.operator as string;
			const right = inner(node.right);
			return lift([inner(node.left)], (left) => {
				const takesRight =
					operator === "??"
						? left == null
						: truthy(left) === (operator === "&&");
				return takesRight ? right : left;
			});
		}
		case "ConditionalExpression": {
			const consequent = inner(node.consequent);
			const alternate = inner(node.alternate);
			return lift([inner(node.test)], (test) =>
				truthy(test) ? consequent : alternate,
			);
		}
		case "SequenceExpression":
			return inner((node.expressions as unknown[]).at(-1));
		case "Identifier": {
			const name = node.name as string;
			if (env.shadowed.has(name)) return UNKNOWN;
			const bound = env.scope.get(name);
			if (bound !== undefined) return bound();
			if (name === "undefined") return undefined;
			if (name === "NaN") return Number.NaN;
			if (name === "Infinity") return Number.POSITIVE_INFINITY;
			const global = GLOBALS[name];
			return global === undefined ? UNKNOWN : new Builtin(global);
		}
		case "ThisExpression":
			// Only a class's static initializer has a `this` known.
			return env.scope.get("this")?.() ?? UNKNOWN;
		case "MetaProperty":
			// Every scope has `import.meta`, a module's as a template's.
			return (env.scope.get("import.meta") as () => Value)();
		case "ChainExpression":
			return lift([inner(node.expression)], (v) =>
				v === SHORT ? undefined : v,
			);
		case "MemberExpression": {
			// `#name` is no property an object has by its name.
			if ((node.property as AstNode).type === "PrivateIdentifier")
				return UNKNOWN;
			const key = node.computed
				? inner(node.property)
				: ((node.property as AstNode).name as string);
			return lift([inner(node.object), key], (object, k) => {
				if (object === SHORT || (node.optional && object == null)) return SHORT;
				return member(object, keyOf(k));
			});
		}
		case "CallExpression":
			return callOf(node, env, readonly);
		case "ObjectExpression":
			return objectOf(node, env, readonly);
		case "ArrayExpression": {
			const elements = node.elements as (AstNode | null)[];
			// An item not known leaves the others known; a spread of one not known, none.
			return lift(
				elements.map((e) =>
					e === null
						? undefined
						: e.type === "SpreadElement"
							? inner(e.argument)
							: hole(inner(e)),
				),
				(...values) =>
					new ArrayValue(
						values.flatMap((v, i) =>
							elements[i]?.type === "SpreadElement" ? itemsOf(v) : [unhole(v)],
						),
						readonly,
					),
			);
		}
		case "ArrowFunctionExpression":
		case "FunctionExpression":
		case "FunctionDeclaration":
			return functionValue();
		case "ClassDeclaration":
		case "ClassExpression":
			return classOf(node, env);
		case "JSXElement":
		case "JSXFragment": {
			const content = env.markup?.(node);
			if (content === undefined) return UNKNOWN;
			return new Deferred((frame) => new Markup(content, frame));
		}
		default:
			return UNKNOWN;
	}
}

/**
 * A call: of `Astro.slots.has`, known where the template renders; of a method of a primitive
 * or an array; of a function of the standard library.
 */
function callOf(node: AstNode, env: Env, readonly: boolean): Value {
	const inner = (child: unknown) => evaluate(child, env, readonly);
	const nodes = node.arguments as AstNode[];
	const args = nodes.map((a) =>
		inner(a.type === "SpreadElement" ? a.argument : a),
	);
	const spread = (values: Known[]): Known[] =>
		values.flatMap((v, i) =>
			(nodes[i] as AstNode).type === "SpreadElement"
				? (itemsOf(v) as Known[])
				: [v],
		);
	const optional = node.optional === true;
	const callee = strip(node.callee);
	if (
		callee.type !== "MemberExpression" ||
		(callee.property as AstNode).type === "PrivateIdentifier"
	)
		return lift([inner(callee), ...args], (f, ...values) => {
			if (f === SHORT || (optional && f == null)) return SHORT;
			return call(f, null, "", spread(values));
		});
	const key = callee.computed
		? inner(callee.property)
		: ((callee.property as AstNode).name as string);
	return lift(
		[inner(callee.object), key, ...args],
		(receiver, k, ...values) => {
			if (receiver === SHORT || (callee.optional && receiver == null))
				return SHORT;
			const name = keyOf(k);
			// Whether a slot is passed markup is known where the template renders.
			if (receiver instanceof SlotsValue && name === "has") {
				const slot = keyOf(values[0]);
				return new Deferred((frame) => frame.slot(slot));
			}
			const method = member(receiver, name);
			if (optional && method == null) return SHORT;
			return call(method as Known, receiver, name, spread(values));
		},
	);
}

/** An object literal; written `as const`, or in one, its properties are fixed. */
function objectOf(node: AstNode, env: Env, readonly: boolean): Value {
	const inner = (child: unknown) => evaluate(child, env, readonly);
	const properties = node.properties as AstNode[];
	// A part not known leaves the rest known.
	const parts: Value[] = properties.flatMap((property) => {
		if (property.type === "SpreadElement")
			return [hole(inner(property.argument))];
		const key = property.computed ? inner(property.key) : nameOf(property.key);
		// An accessor may give any value; a method is a function.
		const value =
			property.kind !== "init"
				? UNKNOWN
				: property.method
					? functionValue()
					: inner(property.value);
		return [hole(key), hole(value)];
	});
	return lift(parts, (...values) => {
		let open = false;
		let text: string | null = "[object Object]";
		const entries = new Map<string, Known | Unknown>();
		/** After a part that may set any property, none known before is. */
		const forget = () => {
			open = true;
			for (const key of entries.keys()) entries.set(key, UNKNOWN);
		};
		let at = 0;
		for (const property of properties) {
			if (property.type === "SpreadElement") {
				const spread = values[at++] as Known;
				if (spread === HOLE) forget();
				else if (typeof spread === "string")
					for (const [i, char] of [...spread].entries())
						entries.set(String(i), char);
				else if (spread instanceof ArrayValue)
					for (const [i, item] of spread.items.entries())
						entries.set(String(i), item);
				else if (spread instanceof ObjectValue) {
					// Of one with properties it does not list, any may be set.
					if (spread.open) forget();
					for (const [key, item] of spread) entries.set(key, item);
				}
				continue;
			}
			const written = values[at++] as Known;
			const value = unhole(values[at++] as Known);
			const key = written === HOLE ? null : stringOf(written);
			if (key === null || key === UNKNOWN) {
				forget();
				continue;
			}
			// `__proto__:` sets the prototype, from which the object then inherits.
			if (
				key === "__proto__" &&
				!property.computed &&
				!property.shorthand &&
				!property.method
			) {
				text = null;
				if (value !== null) forget();
				continue;
			}
			entries.set(key, value);
		}
		if (entries.has("toString") || entries.has("valueOf")) text = null;
		const object = new ObjectValue({
			text: open ? null : text,
			frozen: readonly,
			open,
		});
		for (const [key, value] of entries) object.set(key, value);
		return object;
	});
}

/**
 * A class: its text is its code, and its `static readonly` properties are fixed as it is
 * defined, unless a decorator, which may replace the class or a property, or a `static` block,
 * which may assign them, changes them.
 */
function classOf(node: AstNode, env: Env): Value {
	const members = (node.body as AstNode).body as AstNode[];
	if (
		(node.decorators as unknown[]).length > 0 ||
		members.some((m) => m.type === "StaticBlock")
	)
		return UNKNOWN;
	const object = new ObjectValue({ kind: "function" });
	// In a static initializer, its name and `this` are the class, whose static properties
	// defined before have the values they were defined with, readonly or not.
	const defined = new ObjectValue({ kind: "function" });
	const scope = new Map(env.scope);
	scope.set("this", () => defined);
	const id = node.id as AstNode | null;
	if (id !== null) scope.set(id.name as string, () => defined);
	for (const m of members) {
		// A `declare`d field is defined elsewhere.
		if (
			m.type !== "PropertyDefinition" ||
			!m.static ||
			m.declare ||
			m.computed ||
			(m.key as AstNode).type === "PrivateIdentifier"
		)
			continue;
		const name = nameOf(m.key);
		// A decorator may change its value; a class is no template's, whose props it may use.
		const value =
			(m.decorators as unknown[]).length > 0
				? UNKNOWN
				: m.value === null
					? undefined
					: force(evaluate(m.value, { ...env, scope }), null);
		for (const known of m.readonly ? [defined, object] : [defined])
			known.set(name, seal(value));
	}
	return object;
}

/**
 * An enum: its members, numbered on from the one before when not given a value, each number
 * also naming its member. One declared again adds to it.
 */
function enumOf(node: AstNode, env: Env, before: Value): Value {
	if (before !== undefined && !(before instanceof ObjectValue)) return UNKNOWN;
	const object = new ObjectValue();
	for (const [key, value] of before ?? []) object.set(key, value);
	const scope = new Map(env.scope);
	scope.set((node.id as AstNode).name as string, () => object);
	let next: Known | Unknown = 0;
	for (const m of (node.body as AstNode).members as AstNode[]) {
		const evaluated: Known | Unknown =
			m.initializer === null
				? next
				: force(evaluate(m.initializer, { ...env, scope }), null);
		const value: number | string | Unknown =
			typeof evaluated === "number" || typeof evaluated === "string"
				? evaluated
				: UNKNOWN;
		const name = nameOf(m.id);
		object.set(name, value);
		if (typeof value === "number") object.set(String(value), name);
		scope.set(name, () => value);
		next = typeof value === "number" ? value + 1 : UNKNOWN;
	}
	return object;
}

/**
 * An id as an expression renders it: its text, around the values known only at run time,
 * each named for the parameter it is passed by. `parts` has one more item than `params`.
 */
export interface IdTemplate {
	parts: string[];
	params: string[];
}

/** Part of an id, and whether its value is surely a string, so that `+` joins it. */
interface Piece extends IdTemplate {
	string: boolean;
}

function join(a: Piece, b: Piece): Piece {
	return {
		parts: [
			...a.parts.slice(0, -1),
			(a.parts.at(-1) as string) + b.parts[0],
			...b.parts.slice(1),
		],
		params: [...a.params, ...b.params],
		string: true,
	};
}

/** The words an expression is written with: `item.id` → item, id; `getId(x)` → getId. */
function wordsOf(node: unknown): string[] {
	const expression = strip(node);
	switch (expression.type) {
		case "Identifier":
			return [expression.name as string];
		case "MemberExpression": {
			const object = wordsOf(expression.object);
			const key = expression.property as AstNode;
			if (!expression.computed) return [...object, key.name as string];
			return typeof key.value === "string" ? [...object, key.value] : object;
		}
		case "CallExpression":
			return wordsOf(expression.callee);
		default:
			return [];
	}
}

/** Words a parameter cannot be named, in strict mode. */
const RESERVED = new Set(
	"arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield".split(
		" ",
	),
);

/** The name of the parameter a value is passed by: from its expression, else `value`. */
function paramName(node: unknown): string {
	const name = toCamelCaseIdentifier(wordsOf(node).join("-")) || "value";
	return RESERVED.has(name) ? `${name}Value` : name;
}

/** The pieces of an id: text known at build time, around the values left to run time. */
function pieceOf(node: unknown, env: Env, value = evaluate(node, env)): Piece {
	const text = isKnown(value) ? stringOf(value) : UNKNOWN;
	if (text !== UNKNOWN)
		return {
			parts: [text],
			params: [],
			string: typeof value === "string" || value instanceof ObjectValue,
		};
	const expression = strip(node);
	const piece = (child: unknown) => pieceOf(child, env);
	if (expression.type === "TemplateLiteral") {
		const quasis = expression.quasis as Quasi[];
		const text = (i: number): Piece => ({
			parts: [(quasis[i] as Quasi).value.cooked],
			params: [],
			string: true,
		});
		return (expression.expressions as unknown[]).reduce(
			(joined: Piece, child, i) =>
				join(join(joined, piece(child)), text(i + 1)),
			text(0),
		);
	}
	if (expression.type === "BinaryExpression" && expression.operator === "+") {
		const left = piece(expression.left);
		const right = piece(expression.right);
		// Values that may both be numbers may add: the sum is one value.
		if (left.string || right.string) return join(left, right);
	}
	return { parts: ["", ""], params: [paramName(expression)], string: false };
}

/**
 * The id an expression renders, else null for one that renders none: nothing (`{}`), `null`
 * or `undefined`. Any other value renders its text, as `String` gives it. The text known at
 * build time is evaluated; every other value is one the id's function is passed at run time.
 */
export function evaluateId(node: unknown, env: Env): IdTemplate | null {
	const value = evaluate(node, env);
	if (value == null || strip(node).type === "JSXEmptyExpression") return null;
	const { parts, params } = pieceOf(node, env, value);
	// Each parameter has its own name: `a`, `a2`, `a3`.
	const names = new Set<string>();
	const unique = params.map((param) => {
		let name = param;
		for (let n = 2; names.has(name); n++) name = `${param}${n}`;
		names.add(name);
		return name;
	});
	return { parts, params: unique };
}

/** The value a tag names (`Card`, `UI.Card`): a component, or a string, which names an element. */
export function tagValue(tag: string, env: Env): Value {
	const [first, ...keys] = tag.split(".");
	return keys.reduce(
		(value: Value, key) => lift([value], (object) => member(object, key)),
		evaluate({ type: "Identifier", name: first }, env),
	);
}

/** A value evaluated on first use; a use while it is being evaluated, as in a cycle, is not known. */
function once(evaluate: () => Value): () => Value {
	let started = false;
	let value: Value = UNKNOWN;
	return () => {
		if (!started) {
			started = true;
			value = evaluate();
		}
		return value;
	};
}

/** The exports of a module: by name; whether it may export names it does not list. */
interface Exports {
	names: Map<string, () => Value>;
	open: boolean;
}

/**
 * The names of a frontmatter, and of each module it imports from modules `read` reads: its
 * `const`s, classes, enums, functions and imports, each bound to its value, and its other
 * declarations to none known, as they hide the standard library's names.
 */
export function frontmatterScope(
	frontmatter: unknown,
	read: ModuleReader,
	constants: BuildConstants | null = null,
): Scope {
	/** The exports of each module read, by id. */
	const modules = new Map<string, Exports>();
	/** The namespace of each module read, by id: one object, whichever import gives it. */
	const namespaces = new Map<string, ObjectValue>();

	/** `import.meta`: its `env` as the server's modules read it. */
	const meta = new ObjectValue({ open: true });
	/** `Astro`, in a template's frontmatter and markup. */
	const astro = new AstroValue();
	astro.set("slots", new SlotsValue());
	if (constants !== null) {
		const env = new ObjectValue();
		for (const [key, value] of Object.entries(constants.env))
			env.set(key, value as Known);
		meta.set("env", env);
		astro.set("generator", constants.generator);
		let site: Known;
		if (constants.site !== undefined) {
			const url = new URL(constants.site);
			site = new ObjectValue({ text: url.href, open: true });
			for (const key of [
				"href",
				"origin",
				"protocol",
				"username",
				"password",
				"host",
				"hostname",
				"port",
				"pathname",
				"search",
				"hash",
			] as const)
				site.set(key, url[key]);
		}
		astro.set("site", site);
	}

	/** The exports of the module a specifier names, imported by `importer`; null for none read. */
	function exportsOf(module: ModuleSource | null): Exports | null {
		if (module === null) return null;
		const known = modules.get(module.id);
		if (known !== undefined) return known;
		const exports: Exports = { names: new Map(), open: false };
		// Known before it is linked, so that a cycle of imports ends.
		modules.set(module.id, exports);
		if (module.id.endsWith(".astro")) {
			const component = new Component(module);
			exports.names.set("default", () => component);
			return exports;
		}
		// The compiler parses a module as a frontmatter; one it cannot parse has no statements.
		const { ast } = parse(`---\n${module.source}\n---\n`);
		link((ast as AstNode).frontmatter as AstNode, module.id, exports);
		return exports;
	}

	/** An object of a module's exports, as `import * as` gives it. Having no prototype, it renders none. */
	function namespaceOf(module: ModuleSource | null): Value {
		const exports = exportsOf(module);
		if (module === null || exports === null) return UNKNOWN;
		let object = namespaces.get(module.id);
		if (object === undefined) {
			object = new ObjectValue({ text: null, open: exports.open });
			namespaces.set(module.id, object);
			for (const [name, value] of exports.names)
				object.set(name, force(value(), null));
		}
		return object;
	}

	/** The names a program declares and imports; its exports go into `exports`. */
	function link(
		frontmatter: AstNode,
		id: string | null,
		exports: Exports,
	): Scope {
		const body = (frontmatter.program as AstNode).body as AstNode[];
		const scope = new Map<string, () => Value>();
		const env: Env = { scope, shadowed: new Set() };
		const from = (statement: AstNode) =>
			read((statement.source as AstNode).value as string, id);
		const local = (name: string) => () => scope.get(name)?.() ?? UNKNOWN;
		const imported = (module: () => ModuleSource | null, name: string) => () =>
			exportsOf(module())?.names.get(name)?.() ?? UNKNOWN;

		/** Binds the names of a pattern to the parts of a value. */
		const bind = (
			pattern: AstNode,
			value: () => Value,
			names: string[],
		): void => {
			switch (pattern.type) {
				case "Identifier":
					scope.set(pattern.name as string, value);
					names.push(pattern.name as string);
					return;
				case "AssignmentPattern": {
					// `undefined` takes the default.
					const fallback = pattern.right;
					bind(
						pattern.left as AstNode,
						once(() => {
							const otherwise = evaluate(fallback, env);
							return lift([value()], (v) => (v === undefined ? otherwise : v));
						}),
						names,
					);
					return;
				}
				case "ObjectPattern": {
					/** The keys read before a rest. */
					const keys: Value[] = [];
					for (const property of pattern.properties as AstNode[]) {
						if (property.type === "RestElement") {
							// The rest of the template's props is its props but those read before it;
							// of anything else, a new object, whose properties may change.
							const read = [...keys];
							bind(
								property.argument as AstNode,
								once(() =>
									lift([value(), ...read], (object, ...known) =>
										object instanceof PropsValue
											? object.without(known.map(keyOf))
											: UNKNOWN,
									),
								),
								names,
							);
							continue;
						}
						const key: Value = property.computed
							? evaluate(property.key, env)
							: nameOf(property.key);
						keys.push(key);
						bind(
							property.value as AstNode,
							once(() =>
								lift([value(), key], (object, k) => member(object, keyOf(k))),
							),
							names,
						);
					}
					return;
				}
				case "ArrayPattern":
					for (const [i, element] of (
						pattern.elements as (AstNode | null)[]
					).entries()) {
						if (element === null) continue;
						const rest = element.type === "RestElement";
						bind(
							rest ? (element.argument as AstNode) : element,
							once(() =>
								lift([value()], (array) =>
									rest
										? new ArrayValue(itemsOf(array).slice(i), false)
										: itemsOf(array)[i],
								),
							),
							names,
						);
					}
					return;
			}
		};

		/** The names a declaration declares, each bound to its value. */
		const declare = (declaration: AstNode): string[] => {
			const names: string[] = [];
			const name = (declaration.id as AstNode | null | undefined)
				?.name as string;
			switch (declaration.type) {
				case "ClassDeclaration":
				case "FunctionDeclaration":
					// One `declare`d is defined elsewhere.
					scope.set(
						name,
						declaration.declare
							? () => UNKNOWN
							: once(() => evaluate(declaration, env)),
					);
					names.push(name);
					break;
				case "TSEnumDeclaration": {
					const before = scope.get(name) ?? (() => undefined);
					scope.set(
						name,
						declaration.declare
							? () => UNKNOWN
							: once(() => enumOf(declaration, env, before())),
					);
					names.push(name);
					break;
				}
				case "VariableDeclaration":
					for (const declarator of declaration.declarations as AstNode[])
						bind(
							declarator.id as AstNode,
							// A `let` or `var` may change, and one `declare`d is defined elsewhere.
							declaration.kind === "const" && !declaration.declare
								? once(() => lift([evaluate(declarator.init, env)], seal))
								: () => UNKNOWN,
							names,
						);
					break;
			}
			return names;
		};

		/** `export * from`, after the rest: a module's own exports come first. */
		const stars: AstNode[] = [];
		// The template, not a module it imports, has `Astro`, unless it declares its own.
		if (id === null) scope.set("Astro", () => astro);
		scope.set("import.meta", () => meta);

		for (const statement of body) {
			if (statement.importKind === "type" || statement.exportKind === "type")
				continue;
			switch (statement.type) {
				case "ImportDeclaration": {
					const source = () => from(statement);
					for (const specifier of statement.specifiers as AstNode[]) {
						if (specifier.importKind === "type") continue;
						scope.set(
							(specifier.local as AstNode).name as string,
							once(
								specifier.type === "ImportNamespaceSpecifier"
									? () => namespaceOf(source())
									: imported(
											source,
											specifier.type === "ImportDefaultSpecifier"
												? "default"
												: nameOf(specifier.imported),
										),
							),
						);
					}
					break;
				}
				case "ExportNamedDeclaration": {
					if (statement.declaration !== null) {
						for (const name of declare(statement.declaration as AstNode))
							exports.names.set(name, local(name));
						break;
					}
					for (const specifier of statement.specifiers as AstNode[]) {
						if (specifier.exportKind === "type") continue;
						const name = nameOf(specifier.local);
						exports.names.set(
							nameOf(specifier.exported),
							statement.source === null
								? local(name)
								: once(imported(() => from(statement), name)),
						);
					}
					break;
				}
				case "ExportDefaultDeclaration": {
					const declaration = statement.declaration as AstNode;
					const named = (declaration.id as AstNode | null | undefined)?.name as
						| string
						| undefined;
					if (named !== undefined) declare(declaration);
					exports.names.set(
						"default",
						named !== undefined
							? local(named)
							: once(() => evaluate(declaration, env)),
					);
					break;
				}
				case "ExportAllDeclaration":
					stars.push(statement);
					break;
				default:
					declare(statement);
			}
		}
		for (const star of stars) {
			if (star.exported !== null) {
				exports.names.set(
					nameOf(star.exported),
					once(() => namespaceOf(from(star))),
				);
				continue;
			}
			const module = exportsOf(from(star));
			// A module not read may export any name.
			if (module === null || module.open) {
				exports.open = true;
				continue;
			}
			for (const [name, value] of module.names)
				if (name !== "default" && !exports.names.has(name))
					exports.names.set(name, value);
		}
		return scope;
	}

	return link(frontmatter as AstNode, null, { names: new Map(), open: false });
}
