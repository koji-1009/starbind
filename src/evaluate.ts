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
	/** Whether a JSON module exports its top-level keys by name (Vite's `json.namedExports`). */
	jsonNamedExports?: boolean;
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
	/** Whether it is an array, whose items may not be known (one bound to a name). */
	readonly array: boolean;
	constructor(
		options: {
			text?: string | null;
			kind?: "object" | "function";
			frozen?: boolean;
			open?: boolean;
			array?: boolean;
		} = {},
	) {
		super();
		this.array = options.array ?? false;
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
			array: true,
		});
		this.items = items;
	}

	/** Its items, its length, and the properties it has besides (`index` of what `match` gives). */
	override property(key: string): Known | Unknown {
		if (key === "length") return this.items.length;
		if (/^(0|[1-9]\d*)$/.test(key) && Number(key) < this.items.length)
			return this.items[Number(key)];
		if (this.has(key)) return this.get(key) as Known | Unknown;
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

/** A function or namespace of the standard library: its own properties are read as they are. */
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
 * An object the standard library makes, neither an array nor a plain object (`new URL(…)`):
 * its properties, its own or its prototype's (`hostname`), are read as they are. It is new, so
 * bound to a name it may change.
 */
class NativeValue extends ObjectValue {
	readonly target: object;
	constructor(target: object) {
		let text: string | null;
		try {
			text = String(target);
		} catch {
			text = null;
		}
		// A function it returns is a `Builtin`.
		super({ text, open: true, frozen: false });
		this.target = target;
	}
}

/**
 * Where a template renders: the props it is passed, as `Astro.props` reads them; whether a slot
 * is passed markup; and what the page decides of `Astro` (`routePattern`, `params`,
 * `isPrerendered`).
 */
export interface Frame {
	props: PropsValue;
	slot(name: string): boolean | Unknown;
	astro(key: string): Known | Unknown;
}

/**
 * What `Astro` has that the page it renders in decides: the route's pattern and whether it is
 * prerendered (https://github.com/withastro/astro/blob/astro@7.5.2/packages/astro/src/core/fetch/fetch-state.ts#L641-L642),
 * and its params, `{}` for a route with none
 * (https://github.com/withastro/astro/blob/astro@7.5.2/packages/astro/src/core/render/params-and-props.ts#L86-L87).
 * `Astro.url` is the request's, which a rewrite changes
 * (https://github.com/withastro/astro/blob/astro@7.5.2/packages/astro/src/core/rewrites/handler.ts#L73).
 */
export const PAGE_KEYS: ReadonlySet<string> = new Set([
	"routePattern",
	"params",
	"isPrerendered",
]);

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

/**
 * Markup as a value: what it renders, in the frame it is written in. Written in the markup
 * (`<Layout sidebar={<nav />} />`), that is where the template renders; written in the
 * frontmatter (`const nav = <nav />`), `frame` is null, as it renders where the template
 * renders it (`{nav}`), and `node` is the markup, which renders there.
 */
export class Markup extends ObjectValue {
	readonly content: unknown;
	readonly frame: Frame | null;
	readonly node: AstNode | null;
	constructor(
		content: unknown,
		frame: Frame | null,
		node: AstNode | null = null,
	) {
		super({ text: null, open: true });
		this.content = content;
		this.frame = frame;
		this.node = node;
	}
}

/**
 * `Fragment`, which renders its default slot, as a component the compiler imports into every
 * template (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/mod.rs#L670),
 * so a name may hold it (`const Wrap = Fragment;`).
 */
export const FRAGMENT = new ObjectValue({ kind: "function" });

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

/**
 * A part of an object or array not known, which leaves the rest known: one not known at build
 * time, or not where the template renders.
 */
const HOLE = new ObjectValue();
const hole = (value: Value): Value =>
	value === UNKNOWN
		? HOLE
		: value instanceof Deferred
			? new Deferred((frame) => {
					const known = value.force(frame);
					return known === UNKNOWN ? HOLE : known;
				})
			: value;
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
	/** Whether it is the template's frontmatter, whose markup renders where the template renders it. */
	frontmatter?: boolean;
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

/**
 * A JavaScript stand-in for an object: its identity, its type (`typeof`, `Array.isArray`), and
 * its text, when known. Anything else read of it, or calling it, throws: it is not known.
 */
const standIns = new WeakMap<ObjectValue, object>();
/** The object each stand-in, or copy, is of. */
const originals = new WeakMap<object, ObjectValue>();
function notKnown(): never {
	throw new TypeError("not known");
}
/** What a function's stand-in is made over: callable, as a function is; its traps call nothing. */
const CALLABLE = Math.max.bind(null);
function standIn(value: ObjectValue): object {
	let proxy = standIns.get(value);
	if (proxy === undefined) {
		const toPrimitive = () => (value.text === null ? notKnown() : value.text);
		const target = value.kind === "function" ? CALLABLE : value.array ? [] : {};
		proxy = new Proxy(target, {
			// A symbol it does not have (`Symbol.iterator`, `Symbol.toStringTag`) is a protocol
			// it does not follow; a key it may have is not known.
			get: (_, key) =>
				key === Symbol.toPrimitive
					? toPrimitive
					: typeof key === "symbol"
						? undefined
						: notKnown(),
			has: notKnown,
			ownKeys: notKnown,
			getOwnPropertyDescriptor: notKnown,
			set: notKnown,
			defineProperty: notKnown,
			deleteProperty: notKnown,
			apply: notKnown,
			construct: notKnown,
		});
		standIns.set(value, proxy);
		originals.set(proxy, value);
	}
	return proxy;
}

/** The JavaScript value an operator reads: an object by its stand-in. */
function toJS(value: Known): unknown {
	if (!(value instanceof ObjectValue)) return value;
	if (value instanceof Builtin || value instanceof NativeValue)
		return value.target;
	return standIn(value);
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
 * The JavaScript values one call of the standard library is passed: each object by one copy,
 * so that the call sees the same object where it is passed twice (`L.includes(A)`), and what
 * it returns of them is the object it was passed.
 */
class Natives {
	readonly copies = new Map<ObjectValue, unknown>();

	/**
	 * A value as JavaScript has it: an array and a plain object whose properties are all known
	 * by a copy, a regular expression by a new one, and any other object by its stand-in. A
	 * function of the standard library that returns a different value each time, or changes
	 * what it is passed, is a stand-in too, so that it is not called.
	 */
	of(value: Known): unknown {
		if (!(value instanceof ObjectValue)) return value;
		if (value instanceof NativeValue) return value.target;
		if (value instanceof Builtin)
			return EXCLUDED.has(value.target) ? standIn(value) : value.target;
		if (this.copies.has(value)) return this.copies.get(value);
		let copy: unknown;
		if (value instanceof RegExpValue)
			copy = new RegExp(value.pattern, value.flags);
		else if (value instanceof ArrayValue && !value.items.includes(UNKNOWN)) {
			const items: unknown[] = [];
			copy = items;
			this.copies.set(value, copy);
			for (const item of value.items) items.push(this.of(item as Known));
		} else if (
			!value.array &&
			!value.open &&
			value.kind === "object" &&
			value.text === "[object Object]" &&
			![...value.values()].includes(UNKNOWN)
		) {
			const object: Record<string, unknown> = {};
			copy = object;
			this.copies.set(value, copy);
			for (const [key, item] of value) object[key] = this.of(item as Known);
		} else copy = standIn(value);
		this.copies.set(value, copy);
		if (typeof copy === "object" && copy !== null) originals.set(copy, value);
		return copy;
	}

	/**
	 * What the standard library returns, as a value: a primitive; an object it was passed; else
	 * a new object, whose properties may change: an array (with the properties it has besides,
	 * as `match` gives `index`), a plain object, a regular expression, or one of its own kind.
	 */
	from(value: unknown): Known | Unknown {
		if (typeof value === "symbol") return UNKNOWN;
		if (
			value === null ||
			(typeof value !== "object" && typeof value !== "function")
		)
			return value as Known;
		const original = originals.get(value);
		if (original !== undefined) return original;
		if (typeof value === "function") return new Builtin(value);
		if (Array.isArray(value)) {
			const array = new ArrayValue(
				Array.from(value, (item) => this.from(item)),
				false,
			);
			for (const key of Object.keys(value))
				if (!/^(0|[1-9]\d*)$/.test(key))
					array.set(
						key,
						this.from((value as unknown as Record<string, unknown>)[key]),
					);
			return array;
		}
		if (value instanceof RegExp)
			return new RegExpValue(value.source, value.flags);
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Object.prototype && prototype !== null)
			return new NativeValue(value);
		// One without a prototype has no `toString`: it renders no text.
		const object = new ObjectValue({
			frozen: false,
			text: prototype === null ? null : "[object Object]",
		});
		for (const [key, item] of Object.entries(value))
			object.set(key, this.from(item));
		return object;
	}
}

/**
 * A property of a known value: `Astro.props` is the frame's; a method of a primitive is called,
 * not read; a function of the standard library is one.
 */
function member(object: Known, key: string): Value {
	if (object instanceof AstroValue) {
		if (key === "props") return PROPS;
		if (PAGE_KEYS.has(key)) return new Deferred((frame) => frame.astro(key));
	}
	if (object instanceof Builtin) {
		// One inherited is not known; one the standard library has not is `undefined`.
		if (!Object.hasOwn(object.target, key))
			return key in object.target ? UNKNOWN : undefined;
		const property = (object.target as Record<string, unknown>)[key];
		return typeof property === "object" || typeof property === "function"
			? new Builtin(property as object)
			: (property as Known);
	}
	if (object instanceof NativeValue) {
		// Its own, or its prototype's (`hostname` of a URL), as JavaScript reads it.
		const property = (object.target as Record<string, unknown>)[key];
		return typeof property === "function"
			? new Builtin(property)
			: new Natives().from(property);
	}
	if (object instanceof RegExpValue && key !== "lastIndex") {
		// What its pattern and flags decide (`source`, `global`), as JavaScript reads it; where
		// it last matched changes as it matches.
		const property = (
			new RegExp(object.pattern, object.flags) as unknown as Record<
				string,
				unknown
			>
		)[key];
		return typeof property === "object" || typeof property === "function"
			? UNKNOWN
			: (property as Known);
	}
	if (object instanceof ObjectValue) return object.property(key);
	if (object == null) throw new TypeError("no properties");
	const property = (object as unknown as Record<string, unknown>)[key];
	return typeof property === "function" ? UNKNOWN : (property as Known);
}

/**
 * The functions of the standard library that do not return the same for the same arguments:
 * one that returns a different value each time (`Math.random`), and one that changes what it is
 * passed, an object a template may read again (`Object.assign`, `push`). Every other function
 * of the standard library is called as JavaScript would call it; one given a function a template
 * declares (`map`) calls it, and so is not known.
 */
const MUTATORS = [
	"copyWithin",
	"fill",
	"pop",
	"push",
	"reverse",
	"shift",
	"sort",
	"splice",
	"unshift",
];
const EXCLUDED: ReadonlySet<unknown> = new Set([
	Math.random,
	Object.assign,
	Object.defineProperty,
	Object.defineProperties,
	Object.setPrototypeOf,
	Object.preventExtensions,
	Object.seal,
	Reflect.set,
	Reflect.defineProperty,
	Reflect.deleteProperty,
	Reflect.setPrototypeOf,
	Reflect.preventExtensions,
	...MUTATORS.map(
		(name) => (Array.prototype as unknown as Record<string, unknown>)[name],
	),
]);

/** The methods of a primitive or a regular expression, or of an array, by their type. */
const PROTOTYPES: Record<string, object> = {
	string: String.prototype,
	number: Number.prototype,
	bigint: BigInt.prototype,
	boolean: Boolean.prototype,
	array: Array.prototype,
	regexp: RegExp.prototype,
	object: Object.prototype,
};
/** Methods whose value depends on the locale the server runs in. */
const LOCALE = /^(localeCompare|toLocale)/;

/**
 * The standard library a template can name: ECMAScript's, and the web's that every server
 * has, but those that read the time (`Date`), the locale (`Intl`), randomness, the environment
 * or that run code (`eval`, `Function`), or whose values a template cannot hold (`Symbol`).
 */
const GLOBALS: Record<string, object> = {
	String,
	Number,
	Boolean,
	BigInt,
	Array,
	Object,
	Math,
	JSON,
	Reflect,
	RegExp,
	Map,
	Set,
	WeakMap,
	WeakSet,
	ArrayBuffer,
	DataView,
	Int8Array,
	Uint8Array,
	Uint8ClampedArray,
	Int16Array,
	Uint16Array,
	Int32Array,
	Uint32Array,
	Float32Array,
	Float64Array,
	BigInt64Array,
	BigUint64Array,
	parseInt,
	parseFloat,
	isNaN,
	isFinite,
	encodeURI,
	encodeURIComponent,
	decodeURI,
	decodeURIComponent,
	escape,
	unescape,
	URL,
	URLSearchParams,
	atob,
	btoa,
	structuredClone,
};

/**
 * A value bound to a name, or in an object frozen: an object whose properties may change
 * (`const o = {}`) is then known by its identity and type only.
 */
function seal(value: Known | Unknown): Known | Unknown {
	if (!(value instanceof ObjectValue) || value.frozen) return value;
	return new ObjectValue({
		kind: value.kind,
		text: null,
		open: true,
		array: value.array,
	});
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

/**
 * The method a value inherits by a key, as JavaScript finds it: of a primitive's, an array's,
 * a regular expression's or a plain object's prototype; null for one it has as its own, which
 * may be anything, or one not known.
 */
function inherited(receiver: Known, key: string): unknown {
	let type: string;
	if (receiver instanceof RegExpValue) type = "regexp";
	else if (receiver instanceof ArrayValue) {
		if (receiver.has(key)) return null;
		type = "array";
	} else if (receiver instanceof ObjectValue) {
		if (receiver.open || receiver.has(key)) return null;
		type = "object";
	} else type = typeof receiver;
	const prototype = PROTOTYPES[type] as Record<string, unknown>;
	if (LOCALE.test(key) || !(key in prototype)) return null;
	return prototype[key];
}

/**
 * A call, as JavaScript makes it: of a method a primitive, an array, a regular expression or a
 * plain object inherits, or of a function of the standard library; an object's `toString` and
 * `valueOf` give its text and itself.
 */
function call(
	callee: Known,
	receiver: Known | null,
	key: string,
	args: Known[],
): Known | Unknown {
	if (
		receiver instanceof ObjectValue &&
		!receiver.array &&
		!(receiver instanceof Builtin) &&
		!(receiver instanceof NativeValue) &&
		!(receiver instanceof RegExpValue) &&
		(key === "toString" || key === "valueOf")
	) {
		// One of its own, or one it may have, leaves its text not known.
		if (receiver.text === null) return UNKNOWN;
		return key === "toString" ? receiver.text : receiver;
	}
	const method =
		receiver === null ||
		receiver instanceof Builtin ||
		receiver instanceof NativeValue
			? callee instanceof Builtin
				? callee.target
				: null
			: inherited(receiver, key);
	if (typeof method !== "function" || EXCLUDED.has(method)) return UNKNOWN;
	// A regular expression that is global or sticky reads and sets where it was last.
	if (
		receiver instanceof RegExpValue &&
		/[gy]/.test(receiver.flags) &&
		(key === "exec" || key === "test")
	)
		return UNKNOWN;
	if (method === Object.freeze) return freeze(args[0]);
	const natives = new Natives();
	const self =
		receiver instanceof Builtin || receiver instanceof NativeValue
			? receiver.target
			: receiver === null
				? undefined
				: natives.of(receiver);
	return natives.from(
		(method as (...a: unknown[]) => unknown).apply(
			self,
			args.map((a) => natives.of(a)),
		),
	);
}

/** `new`, of a constructor of the standard library. */
function construct(callee: Known, args: Known[]): Known | Unknown {
	if (!(callee instanceof Builtin) || typeof callee.target !== "function")
		return UNKNOWN;
	const natives = new Natives();
	return natives.from(
		Reflect.construct(
			callee.target as new (
				...a: unknown[]
			) => unknown,
			args.map((a) => natives.of(a)),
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
	// One the standard library made iterates as JavaScript iterates it (a `Set`).
	if (value instanceof NativeValue) {
		const natives = new Natives();
		return Array.from(value.target as Iterable<unknown>, (item) =>
			natives.from(item),
		);
	}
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
		case "NewExpression": {
			const nodes = node.arguments as AstNode[];
			return lift(
				[
					inner(node.callee),
					...nodes.map((a) =>
						inner(a.type === "SpreadElement" ? a.argument : a),
					),
				],
				(callee, ...values) =>
					construct(
						callee,
						values.flatMap((v, i) =>
							(nodes[i] as AstNode).type === "SpreadElement"
								? (itemsOf(v) as Known[])
								: [v],
						),
					),
			);
		}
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
			if (env.frontmatter) return new Markup(content, null, node);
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

/** Names bound in a scope of their own, within a parent's, whose names they may hide. */
class ChildScope extends Map<string, () => Value> {
	readonly parent: Scope | null;
	constructor(parent: Scope | null) {
		super();
		this.parent = parent;
	}

	override get(name: string): (() => Value) | undefined {
		return super.get(name) ?? this.parent?.get(name);
	}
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

/** A JSON module's top-level key Vite exports by name: an identifier, but a reserved word. */
const EXPORTED_KEY = /^[$_\p{ID_Start}](?:[$\p{ID_Continue}]|\u200c|\u200d)*$/u;

/**
 * The names of a frontmatter, and of each module it imports from modules `read` reads: its
 * `const`s, classes, enums, namespaces, functions and imports, each bound to its value, and its
 * other declarations to none known, as they hide the standard library's names. `markup` gives
 * what markup the frontmatter writes renders.
 */
export function frontmatterScope(
	frontmatter: unknown,
	read: ModuleReader,
	constants: BuildConstants | null = null,
	markup?: (node: AstNode) => unknown,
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
		if (module.id.endsWith(".json")) {
			// Vite's: the whole as `default`, and each top-level key of an object that is an
			// identifier, but a reserved word, `arguments`, `eval` or a value property of the global
			// object, by its name. Each is a new object, which may change. Vite 8 gives JSON to
			// rolldown's plugin (https://github.com/vitejs/vite/blob/v8.4.4/packages/vite/src/node/plugins/index.ts#L130),
			// which exports a key by name only for an object
			// (https://github.com/rolldown/rolldown/blob/v1.5.0/crates/rolldown_plugin_vite_json/src/lib.rs#L47)
			// that is a valid name
			// (https://github.com/rolldown/rolldown/blob/v1.5.0/crates/rolldown_plugin_utils/src/data_to_esm.rs#L75,
			// https://github.com/rolldown/rolldown/blob/v1.5.0/crates/rolldown_utils/src/ecmascript.rs#L14-L25,
			// https://github.com/oxc-project/oxc/blob/crates_v0.162.0/crates/oxc_syntax/src/keyword.rs#L35-L95).
			let data: unknown;
			try {
				data = JSON.parse(module.source);
			} catch {
				return exports;
			}
			const natives = new Natives();
			const whole = seal(natives.from(data));
			exports.names.set("default", () => whole);
			if (
				constants?.jsonNamedExports !== false &&
				typeof data === "object" &&
				data !== null &&
				!Array.isArray(data)
			)
				for (const [key, item] of Object.entries(data))
					if (
						EXPORTED_KEY.test(key) &&
						!RESERVED.has(key) &&
						!["undefined", "NaN", "Infinity", "globalThis"].includes(key)
					) {
						const value = seal(natives.from(item));
						exports.names.set(key, () => value);
					}
			return exports;
		}
		// The compiler parses a module as a frontmatter; one it cannot parse has no statements.
		// Of an `.astro` module, Astro exports what its frontmatter exports, which the compiler
		// hoists into the module, and its component
		// (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/mod.rs#L653-L663).
		const astroModule = module.id.endsWith(".astro");
		const { ast } = parse(
			astroModule ? module.source : `---\n${module.source}\n---\n`,
		);
		const frontmatter = (ast as AstNode).frontmatter as AstNode | null;
		if (frontmatter) link(frontmatter, module.id, exports);
		if (astroModule) {
			const component = new Component(module);
			exports.names.set("default", () => component);
		}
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
		return linkStatements(
			(frontmatter.program as AstNode).body as AstNode[],
			id,
			exports,
			null,
		);
	}

	/**
	 * The names statements declare and import, in a scope of their own within `parent` (a
	 * namespace's, in its module's); their exports go into `exports`.
	 */
	function linkStatements(
		body: AstNode[],
		id: string | null,
		exports: Exports,
		parent: Scope | null,
	): Scope {
		const scope = new ChildScope(parent);
		const env: Env = {
			scope,
			shadowed: new Set(),
			// The template's markup, written in its frontmatter, renders where the template renders it.
			...(id === null && markup !== undefined
				? { markup, frontmatter: true }
				: {}),
		};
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
					// An object bound to a name may change; one only destructured is not bound.
					scope.set(
						pattern.name as string,
						once(() => lift([value()], seal)),
					);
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
							// of anything else, a new object, which may change.
							const read = [...keys];
							bind(
								property.argument as AstNode,
								once(() =>
									lift([value(), ...read], (object, ...known) =>
										object == null
											? notKnown()
											: object instanceof PropsValue
												? object.without(known.map(keyOf))
												: new ObjectValue({
														frozen: false,
														text: null,
														open: true,
													}),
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
								? once(() => evaluate(declarator.init, env))
								: () => UNKNOWN,
							names,
						);
					break;
				case "TSModuleDeclaration": {
					// `namespace A.B {}` is `namespace A { export namespace B {} }`.
					const id = declaration.id as AstNode;
					if (id.type === "TSQualifiedName") {
						const inner: AstNode = {
							...declaration,
							id: id.right,
						};
						return declare({
							...declaration,
							id: id.left,
							body: {
								type: "TSModuleBlock",
								body: [
									{
										type: "ExportNamedDeclaration",
										declaration: inner,
										specifiers: [],
										source: null,
									},
								],
							},
						});
					}
					// `declare module "m"` declares a module elsewhere, and a `declare`d namespace
					// is defined elsewhere.
					if (id.type !== "Identifier") break;
					const before = scope.get(name) ?? (() => undefined);
					scope.set(
						name,
						declaration.declare
							? () => UNKNOWN
							: once(() =>
									namespaceDeclared(
										(declaration.body as AstNode).body as AstNode[],
										before(),
									),
								),
					);
					names.push(name);
					break;
				}
			}
			return names;
		};

		/**
		 * A namespace: an object of what its statements export, which may use the names around
		 * it. One declared again adds to it.
		 */
		const namespaceDeclared = (statements: AstNode[], before: Value): Value => {
			if (before !== undefined && !(before instanceof ObjectValue))
				return UNKNOWN;
			const own: Exports = { names: new Map(), open: false };
			// What the namespace declared before exports is in scope in it.
			const around = new ChildScope(scope);
			for (const [key, value] of before ?? []) around.set(key, () => value);
			linkStatements(statements, id, own, around);
			const names = [...own.names.keys()];
			return lift(
				names.map((name) => hole((own.names.get(name) as () => Value)())),
				(...values) => {
					const object = new ObjectValue({ text: "[object Object]" });
					for (const [key, value] of before ?? []) object.set(key, value);
					for (const [i, name] of names.entries())
						object.set(name, unhole(values[i] as Known));
					return object;
				},
			);
		};

		/** `export * from`, after the rest: a module's own exports come first. */
		const stars: AstNode[] = [];
		if (parent === null) {
			// The template, not a module it imports, has `Astro` and `Fragment`, unless it
			// declares its own.
			if (id === null) {
				scope.set("Astro", () => astro);
				scope.set("Fragment", () => FRAGMENT);
			}
			scope.set("import.meta", () => meta);
		}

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
