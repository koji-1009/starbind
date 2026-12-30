// The server's modules as Vite's module runner gives them, run one statement at a time in one
// node:vm realm: a name that a statement declares is a build-time constant unless what gives
// it its value failed or read what the build does not decide (docs/guide.md, "Build-time
// constants").

import vm from "node:vm";
import type { ModuleRunner } from "vite/module-runner";
import {
	declaredNames,
	FUNCTIONS,
	finderOf,
	inOrder,
	isFunction,
	isIn,
	type Node,
	outside,
	ownOf,
	patternNames,
	patternNodes,
} from "./ast.ts";
import {
	attempt,
	type Evaluation,
	enter,
	evaluation,
	leave,
	NOT_KNOWN,
	opaque,
	SOME_TEXT,
	tracked,
	UNKNOWN_HANDLER,
	unknown,
	views,
} from "./evaluation.ts";
import {
	type Dependencies,
	dottedNames,
	isAsConst,
	type Module,
	moduleOf,
	runnerImport,
	typeScriptDeclaration,
} from "./module.ts";
import { GIVEN_UP, Waits } from "./waits.ts";

/** What code run gives: its value, if known, and whether it returned for certain. */
interface Ran {
	value: unknown;
	known: boolean;
	returned: boolean;
}

/**
 * Leaves out the functions an object holds by the names that match: each is read as the function
 * it is, and only a call of it is not known.
 */
function leaveOut(
	holder: Record<string, () => unknown> | undefined,
	names: RegExp,
) {
	const functions = Object(holder);
	for (const name of Object.getOwnPropertyNames(functions))
		if (names.test(name))
			functions[name] = new Proxy(functions[name], { apply: unknown });
}

/** What a name is bound to: its value as the build knows it, or `NOT_KNOWN`. */
type Binder = (value: unknown) => unknown;
const asIs: Binder = (value) => value;
const notKnown: Binder = () => NOT_KNOWN;
/** How many items V8 is given of a value not known: more than a pattern names. */
const ITEMS = 1000;

/** How the runtime marks what it renders, and what a statement's names are bound to. */
interface Hooks {
	/** Edits an `.astro` module's code before it runs. */
	instrument(module: Module, scope: object): void;
	/**
	 * The exports of a module that runs outside the realm, as a module of it imports them:
	 * Astro's runtime, wrapped; null for any other, whose exports are bound as the template's
	 * own values are.
	 */
	external(namespace: Record<string, unknown>): Record<string, unknown> | null;
	/** Whether an object is known as it is: a component, markup, the props a page passes. */
	isKnown(value: unknown): boolean;
	/** Props as a template reads them: one that is `NOT_KNOWN` is not known. */
	passed(props: Record<string, unknown>): object;
}

/**
 * Throws where a literal is an invalid regular expression, which the parser does not say, and with
 * which JavaScript runs nothing of the module. Marked, as Vite's runner marks what the server could
 * not transform: it is Astro's to report too.
 */
function checkRegex({ regex }: Node, { file }: Module): void {
	if (!regex) return;
	const { pattern, flags } = regex as { pattern: string; flags: string };
	try {
		new RegExp(pattern, flags);
	} catch (err) {
		throw Object.assign(err as Error, { runnerError: err, id: file });
	}
}

/**
 * Makes a call of a function the source declares not known (docs/guide.md, "Build-time constants"):
 * every function in the code but those Vite (the getters of exports), Astro (a component's and
 * its slots', passed `$$result`) and TypeScript (the function that makes an enum or a namespace)
 * write. And puts `goOn` where code may go on after it waited, but around each `await`, which it
 * returns: that is inside any other edit that starts where the `await` does.
 */
function instrumentFunctions(
	module: Module,
	dependencies: Dependencies,
): Node[] {
	const { program, edits, keys } = module;
	const find = finderOf(
		dependencies,
		[
			...FUNCTIONS,
			"BlockStatement",
			"StaticBlock",
			"SwitchCase",
			"CallExpression",
			"ForOfStatement",
			"AwaitExpression",
			"Literal",
		],
		program,
	);
	for (const literal of find("Literal")) checkRegex(literal, module);
	const functions = find(...FUNCTIONS);
	// The compiler's own functions, named `$$` as its names are, hold only its code.
	const compilers = functions.filter((fn) =>
		((fn.id as Node | null)?.name as string | undefined)?.startsWith("$$"),
	);
	const all = (...types: Parameters<typeof find>) =>
		outside(find(...types), compilers);
	/** The statements in blocks. */
	const inner = all("BlockStatement", "StaticBlock", "SwitchCase").flatMap(
		(n) => (n.body ?? n.consequent) as Node[],
	);
	const statements = [...(program.body as Node[]), ...inner].sort(
		(a, b) => a.start - b.start,
	);
	const calls = all("CallExpression");
	/** The functions not to make unknown, as what they are passed to, or called by, writes them. */
	const given = new Set(
		calls
			.filter((c) => keys.includes((c.callee as Node).name as string))
			.flatMap((c) => c.arguments as Node[]),
	);
	/** The functions TypeScript makes, each called where it is written. */
	const made = new Set<Node>();
	for (const call of calls) {
		const fn = call.callee as Node;
		if (!isFunction(fn)) continue;
		// The innermost: a frontmatter's are in its component's function.
		const statement = statements.findLast((s) => isIn(call, s)) as Node;
		if (typeScriptDeclaration(module, statement)) made.add(fn);
	}
	for (const fn of all(...FUNCTIONS)) {
		if (
			given.has(fn) ||
			made.has(fn) ||
			((fn.params as Node[])[0]?.name as string) === "$$result"
		)
			continue;
		const { type, start, end } = fn.body as Node;
		if (type === "BlockStatement")
			edits.replace(start + 1, start + 1, "$sb.unknown();");
		else edits.wrap(start, end, "($sb.unknown(),", ")");
	}
	// In a block: maybe a `catch`, or after a loop that waits.
	for (const { start } of inner) edits.replace(start, start, "$sb.goOn();");
	for (const loop of all("ForOfStatement").filter((n) => n.await)) {
		const { start, end } = loop.body as Node;
		edits.wrap(start, end, "{$sb.goOn();", "}");
	}
	return all("AwaitExpression");
}

/** The methods of an array that do not change it. */
const CHANGES_NOTHING =
	/^(at|concat|entries|every|filter|find(Last)?(Index)?|flat(Map)?|forEach|includes|(lastI|i)ndexOf|join|keys|map|reduce(Right)?|slice|some|to(Reversed|Sorted|Spliced)|values|with)$/;

/** The realm the server's modules run in, with what the build does not decide taken out. */
export class Realm {
	readonly context = vm.createContext(
		{},
		{ codeGeneration: { strings: false, wasm: false } },
	);

	/** What the code put into modules calls: `unknown`, and the renderer's helpers. */
	readonly helpers: Record<string, unknown> = {
		unknown,
		/** A `return` reached: for certain, if nothing read before it is not known. */
		returns: () => {
			const store = evaluation.getStore() as Evaluation;
			store.returned ||= !store.unknown;
		},
		end: () => {
			(evaluation.getStore() as Evaluation).ended = true;
		},
		/**
		 * Where code may go on after it waited: code given up stops there, which other code of the
		 * check has settled what it waited for, and which might change what is known by then.
		 */
		goOn: (value: unknown) => {
			if (evaluation.getStore()?.givenUp) unknown();
			return value;
		},
	};
	/** JavaScript's own functions that change nothing but through a function they are passed. */
	readonly pure: Set<unknown>;
	readonly waits = new Waits();
	/** The modules run, by their ids. */
	readonly modules = new Map<string, Module>();
	/** The modules run, by the object of their exports. */
	readonly byExports = new WeakMap<object, Module>();
	readonly hooks: Hooks;
	readonly dependencies: Dependencies;
	readonly #global: object;

	constructor(hooks: Hooks, dependencies: Dependencies) {
		this.hooks = hooks;
		this.dependencies = dependencies;
		const global = vm.runInContext("globalThis", this.context);
		this.#global = global;
		global.$sb = this.helpers;
		this.helpers.String = global.String;
		this.helpers.Boolean = global.Boolean;
		this.pure = new Set(
			[
				{
					holder: global,
					names: /^(String|Number|Boolean|is(NaN|Finite)|Map|RegExp|Set)$/,
				},
				{ holder: globalThis, names: /^URL(SearchParams)?$/ },
				{ holder: global.Math, names: /./ },
				{ holder: global.Object, names: /^(keys|values|entries)$/ },
				{ holder: global.String.prototype, names: /./ },
				{ holder: global.Array.prototype, names: CHANGES_NOTHING },
			].flatMap(({ holder, names }) =>
				Object.getOwnPropertyNames(holder)
					.filter((name) => names.test(name))
					.map((name) => holder[name]),
			),
		);
		// What gives another value for the same arguments: chance, the clock and the machine's time
		// zone, the locale.
		// Node has `Temporal` from 26.
		const temporal = Object(global.Temporal);
		leaveOut(global.Math, /^random$/);
		leaveOut(temporal.Now, /^/);
		const classes = [global, temporal].flatMap((holder) =>
			Object.getOwnPropertyNames(holder).map((name) => holder[name]),
		);
		for (const cls of [...classes, Object.getPrototypeOf(global.Int8Array)])
			leaveOut(cls?.prototype, /^(toLocale|localeCompare)/);
		// What the server makes (a `URL`, what `structuredClone` copies, the errors they throw, what a
		// package holds) is of the server's classes, not the realm's of the same names: `instanceof`
		// takes both for one.
		const isInstance = global.Function.prototype[Symbol.hasInstance];
		for (const [holder, servers] of [
			[global, globalThis],
			[temporal, Object(Reflect.get(globalThis, "Temporal"))],
		])
			for (const name of Object.getOwnPropertyNames(holder)) {
				const own = holder[name];
				if (own?.prototype === undefined) continue;
				const server = servers[name];
				Object.defineProperty(own, Symbol.hasInstance, {
					value(value: unknown) {
						return (
							isInstance.call(this, value) ||
							(this === own && value instanceof server)
						);
					},
				});
			}
		for (const name of ["Date", "Intl"])
			Object.defineProperty(global, name, { get: unknown });
		// What the source does not write: a function's text, which is the compiler's, and the
		// prototype of an object, which `readonly` does not keep.
		global.Function.prototype.toString = unknown;
		Object.defineProperty(global.Object.prototype, "__proto__", {
			get: unknown,
		});
		this.#literal = new Set([global.Object.prototype, global.Array.prototype]);
		for (const name of [
			"URL",
			"URLSearchParams",
			"atob",
			"btoa",
			"structuredClone",
		])
			global[name] = globalThis[name as keyof typeof globalThis];
		// A property of the global object the realm does not define is the server's, as a name is.
		global.globalThis = new Proxy(global, {
			get: (target, key) => (key in target ? target[key] : unknown()),
			has: (target, key) => key in target || unknown(),
		});
	}

	/**
	 * Runs code in a scope, and names or expressions at its end: what it returns there, or where it
	 * returns before that.
	 */
	async run(scope: object, code: string, values: string[] = []): Promise<Ran> {
		const { value, known, store } = await this.settled(() => {
			const fn = vm.compileFunction(
				`"use strict";return(async()=>{${code}\n;$sb.end();return[${values.join()}]})()`,
				[],
				{ parsingContext: this.context, contextExtensions: [scope] },
			);
			// Called with no `this`, as a module's code runs.
			return fn();
		});
		return {
			value,
			known,
			returned: !!store?.returned || (known && !store?.ended),
		};
	}

	/** Runs code to the end of what it awaits: its value, if known, and what it did. */
	async settled(run: () => Promise<unknown>) {
		let store: Evaluation | undefined;
		const place = this.waits.place();
		enter();
		try {
			let result: Promise<unknown>;
			[result, store] = tracked(run);
			const value = await this.waits.for(result, undefined, place);
			return { value, known: !store.unknown, store };
		} catch (err) {
			// What the server could not transform, which Vite's runner marks, is Astro's to report.
			if ((err as { runnerError?: Error } | null)?.runnerError !== undefined)
				throw err;
			if (err === GIVEN_UP) {
				(store as Evaluation).givenUp = true;
				// It may go on at any time, and make promises.
				enter();
			}
			return { value: undefined, known: false, store };
		} finally {
			leave();
		}
	}

	/** Runs a statement of a module in a scope, and binds what it declares there. */
	async declare(module: Module, scope: object, statement: Node): Promise<Ran> {
		let names = declaredNames(this.dependencies, statement);
		let binders = this.#bindersOf(module, statement, names);
		const declarators = (statement.declarations ?? []) as Node[];
		if (
			declarators.some((d, i) => i > 0 || (d.id as Node).type !== "Identifier")
		)
			return this.#declareEach(
				module,
				scope,
				declarators,
				new Map(names.map((name, i) => [name, binders[i] as Binder])),
			);
		let into = scope;
		const expression = statement.expression as Node | undefined;
		const call =
			expression?.type === "AssignmentExpression"
				? (expression.right as Node)
				: expression;
		const source =
			call?.type === "CallExpression"
				? typeScriptDeclaration(module, statement)
				: undefined;
		if (source !== undefined) {
			// A namespace, or an enum declared again, assigns the `let` its first declaration
			// declares (`A` of `namespace A.B`), as TypeScript writes it.
			const [name] = dottedNames(source) as [string];
			let assigned: { value: unknown } | null = null;
			into = Object.create(scope, {
				[name]: {
					get: () => (assigned ? assigned.value : Reflect.get(scope, name)),
					set: (value) => {
						assigned = { value };
					},
				},
			});
			names = [name];
			binders = [asIs];
		}
		const result = await this.run(
			into,
			module.edits.slice(statement.start, statement.end),
			names,
		);
		// What it returns, where it returns, is not what it declares.
		const values =
			result.known && !result.returned
				? (result.value as unknown[])
				: undefined;
		for (const [i, name] of names.entries())
			this.#bind(
				scope,
				name,
				values === undefined ? NOT_KNOWN : values[i],
				binders[i] as Binder,
			);
		return result;
	}

	/** Binds a name in a scope to a value. */
	#bind(scope: object, name: string, value: unknown, binder: Binder) {
		let bound: unknown = NOT_KNOWN;
		try {
			if (value !== NOT_KNOWN) bound = binder(value);
		} catch {
			// A value read through what is not known: a binder reads the object it binds.
		}
		Object.defineProperty(scope, name, {
			configurable: true,
			get: () =>
				bound === NOT_KNOWN || (bound === SOME_TEXT && !this.#asksText)
					? unknown()
					: bound,
			set: unknown,
		});
	}

	#asksText = false;
	/** Whether the name that `read` reads is bound to a primitive not known. */
	isText(read: () => unknown): boolean {
		this.#asksText = true;
		const isText = attempt(
			() => read() === SOME_TEXT,
			() => false,
		);
		this.#asksText = false;
		return isText;
	}

	readonly #passed = new WeakSet<Node>();
	/** Puts a call around what a pattern takes its names from, and around each of its defaults. */
	#passIn({ edits }: Module, { id, init }: Node) {
		if (!init || this.#passed.has(init as Node)) return;
		this.#passed.add(init as Node);
		for (const { right } of patternNodes(
			this.dependencies,
			"AssignmentPattern",
			id as Node,
		)) {
			const { type, start, end } = right as Node;
			// A function is named for what it is assigned to.
			if (/Function|Class/.test(type)) continue;
			const find = finderOf(
				this.dependencies,
				[...FUNCTIONS, "AwaitExpression"],
				{ type: "Program", start, end, body: [right] },
			);
			if (
				ownOf(find("AwaitExpression"), right as Node, find(...FUNCTIONS))
					.length > 0
			)
				edits.wrapAll(start, end, "(await $sbLater(async()=>(", ")))[0]");
			else edits.wrapAll(start, end, "$sbOr(()=>(", "))");
		}
		if ((id as Node).type !== "Identifier")
			edits.wrapAll((init as Node).start, (init as Node).end, "$sbFrom(", ")");
	}

	/**
	 * Runs each declaration of a statement in turn, as an assignment to names of the scope: V8
	 * destructures, and what is not known, which it is given as `PART`, leaves the other names known.
	 */
	async #declareEach(
		module: Module,
		scope: object,
		declarators: Node[],
		binders: Map<string, Binder>,
	): Promise<Ran> {
		let known = true;
		/** The names given a value since something was not known, which may change their objects. */
		const given = new Map<string, unknown>();
		const bindGiven = () => {
			for (const [name, value] of given)
				this.#bind(scope, name, value, binders.get(name) as Binder);
			given.clear();
		};
		const lost = () => {
			known = false;
			bindGiven();
			return PART;
		};
		/** What V8 copies a rest from, until a name is given that rest. */
		let copied: object | undefined;
		/**
		 * What V8 is given for a value not known as it destructures, whose properties and items are
		 * not known either. No code reads it: a name given it, or a rest of it, is not known.
		 */
		const PART: object = new Proxy(
			{},
			{
				...UNKNOWN_HANDLER,
				get: (_, key) => (key === Symbol.iterator ? items : PART),
				ownKeys: () => {
					copied = PART;
					return [];
				},
			},
		);
		/** Its items: V8 takes them all for a rest alone. */
		function* items() {
			for (let i = 0; i < ITEMS; i++) yield PART;
			copied = PART;
		}
		const objects = new WeakMap<object, object>();
		const own = (value: unknown) => objects.get(value as object) ?? value;
		/** An object as V8 takes names from it: each property not known is `PART`. */
		const partsOf = (object: unknown): unknown => {
			if (typeof object !== "object" || object === null || object === PART)
				return object;
			const parts = new Proxy(
				{},
				{
					get: (_, key) =>
						attempt<unknown>(
							() => {
								const value = Reflect.get(object, key);
								return key === Symbol.iterator
									? value.bind(object)
									: partsOf(value);
							},
							() => Reflect.get(lost(), key),
						),
					ownKeys: () =>
						attempt(
							() => {
								const keys = Reflect.ownKeys(object);
								copied = object;
								return keys;
							},
							() => Reflect.ownKeys(lost()),
						),
					getOwnPropertyDescriptor: (_, key) => ({
						configurable: true,
						enumerable: attempt(
							() => Object.prototype.propertyIsEnumerable.call(object, key),
							() => true,
						),
					}),
				},
			);
			objects.set(parts, object);
			return parts;
		};
		const into = Object.create(scope, {
			$sbFrom: { value: partsOf },
			$sbOr: {
				value: (run: () => unknown) => attempt(() => partsOf(run()), lost),
			},
			/** As `$sbOr`, for a default that awaits: in an array, as `await` waits for a promise. */
			$sbLater: {
				value: async (run: () => Promise<unknown>) => {
					const { value, known } = await this.settled(run);
					return [known ? partsOf(value) : lost()];
				},
			},
		});
		for (const name of binders.keys()) {
			this.#bind(scope, name, NOT_KNOWN, asIs);
			Object.defineProperty(into, name, {
				get: () =>
					given.has(name) ? given.get(name) : Reflect.get(scope, name),
				set: (value) => {
					let taken = own(value);
					if (copied !== undefined) {
						const from = copied;
						copied = undefined;
						if (from === PART) taken = PART;
						else
							for (const key of Reflect.ownKeys(value))
								value[key] = value[key] === PART ? NOT_KNOWN : own(value[key]);
						// The rest of what is known as it is, a frame's props, is too.
						if (this.hooks.isKnown(from)) taken = this.hooks.passed(value);
					}
					if (taken === SOME_TEXT) {
						lost();
						this.#bind(scope, name, taken, binders.get(name) as Binder);
					}
					// Vite gives `undefined` for an import not known.
					else if (taken !== PART && !evaluation.getStore()?.unknown)
						given.set(name, taken);
				},
			});
		}
		for (const d of declarators) {
			this.#passIn(module, d);
			const code = module.edits.slice(d.start, d.end);
			const ran = await this.run(
				into,
				`(${code}${d.init ? "" : "=undefined"})`,
			);
			if (!ran.known) lost();
		}
		bindGiven();
		return { value: undefined, known, returned: false };
	}

	/** The prototypes of what an object or array literal writes, without `__proto__:`. */
	readonly #literal: Set<unknown>;

	/**
	 * A value written `as const`: it and the objects in it are frozen, as `readonly` keeps them;
	 * a function or class in it, which it does not make readonly, is known only as itself, and
	 * so is a prototype `__proto__:` gives.
	 */
	#frozen: Binder = (value) => {
		if (
			typeof value === "object" &&
			value !== null &&
			value !== SOME_TEXT &&
			!Object.isFrozen(value)
		) {
			const prototype = Object.getPrototypeOf(value);
			if (prototype !== null && !this.#literal.has(prototype))
				Object.setPrototypeOf(value, opaque(prototype));
			const items = value as Record<string, unknown>;
			for (const [key, item] of Object.entries(items))
				if (typeof item === "function") items[key] = opaque(item);
				else this.#frozen(item);
			Object.freeze(value);
		}
		return value;
	};

	/**
	 * A value of the template's own, bound to a name: frozen, primitive, known as itself, or
	 * bound already.
	 */
	#bound: Binder = (value) =>
		(typeof value !== "object" && typeof value !== "function") ||
		value === null ||
		views.has(value) ||
		// A page's props with one not known among them do not say whether they are frozen.
		this.hooks.isKnown(value) ||
		Object.isFrozen(value)
			? value
			: opaque(value);

	/** What each name a statement declares is bound to, by what its source declares. */
	#bindersOf(module: Module, statement: Node, names: string[]): Binder[] {
		if (module.declarations === null) {
			// What the module runner gives: an import, which the module runner awaits.
			const imported = (statement.declarations as Node[] | undefined)?.every(
				(d) => runnerImport(module, d) !== undefined,
			);
			if (imported) return names.map(() => asIs);
			const mayChange = statement.kind === "let" || statement.kind === "var";
			return names.map(() => (mayChange ? notKnown : this.#bound));
		}
		const source = module.declarations.get(statement.start);
		switch (source?.type) {
			case "VariableDeclaration":
				if (source.kind !== "const") return names.map(() => notKnown);
				return (statement.declarations as Node[]).flatMap((d, i) => {
					const init = (source.declarations as Node[])[i]?.init as
						| Node
						| null
						| undefined;
					return patternNames(this.dependencies, d.id as Node).map(() =>
						isAsConst(init)
							? this.#frozen
							: init?.type === "ClassExpression" &&
									(d.id as Node).type === "Identifier"
								? this.#classOf(init)
								: this.#bound,
					);
				});
			case "FunctionDeclaration":
				return [this.#bound];
			case "ClassDeclaration":
				return [this.#classOf(source)];
			case "ExportDefaultDeclaration": {
				const declaration = source.declaration as Node;
				if (declaration.type === "ClassDeclaration")
					return [this.#classOf(declaration)];
				return [isAsConst(declaration) ? this.#frozen : this.#bound];
			}
			default:
				// An import, an enum or namespace, or what Astro or Vite writes.
				return names.map(() => asIs);
		}
	}

	/**
	 * A class is known as itself, but its `static readonly` properties: their values as it is
	 * defined. A decorator, which may replace the class, or a `static` block, which may set
	 * them, leaves none.
	 */
	#classOf(source: Node): Binder {
		const body = (source.body as Node).body as Node[];
		const keys =
			(source.decorators as Node[]).length > 0 ||
			body.some((m) => m.type === "StaticBlock")
				? []
				: body.filter(
						(m) =>
							m.type === "PropertyDefinition" &&
							m.static &&
							m.readonly &&
							!m.computed &&
							!m.declare &&
							(m.key as Node).type !== "PrivateIdentifier" &&
							(m.decorators as Node[]).length === 0,
					);
		return (value) => {
			const cls = value as Record<string, unknown>;
			const known = new Map(
				keys.map((m) => {
					const key = (m.key as Node).name ?? (m.key as Node).value;
					return [
						key,
						(isAsConst(m.value) ? this.#frozen : this.#bound)(
							cls[key as string],
						),
					];
				}),
			);
			const view = new Proxy(cls, {
				...UNKNOWN_HANDLER,
				get: (_, key) => (known.has(key) ? known.get(key) : unknown()),
			});
			views.add(view);
			return view;
		};
	}

	/** The exports of the modules that run as Vite runs them: Astro's runtime, and Node's. */
	readonly #native = new WeakSet<object>();
	/** Those exports as the realm's modules import them. */
	readonly #imported = new WeakMap<object, object>();
	#natively = false;

	/** Loads modules as Vite runs them, outside the realm: what renders, which is not the template's. */
	async natively<T>(load: () => Promise<T>): Promise<T> {
		this.#natively = true;
		try {
			return await load();
		} finally {
			this.#natively = false;
		}
	}

	/** An import of a module of the realm: the exports of one that runs outside it, bound. */
	#importing(request: (...args: unknown[]) => Promise<object>) {
		return async (...args: unknown[]) => {
			// The server, and the Vite plugins it transforms the module with, are not the template's code.
			const exports = await evaluation.run(undefined, () => request(...args));
			if (!this.#native.has(exports)) return exports;
			let imported = this.#imported.get(exports);
			if (imported === undefined) {
				imported =
					this.hooks.external(exports as Record<string, unknown>) ??
					// A module's namespace has no prototype.
					Object.assign(
						Object.create(null) as object,
						Object.fromEntries(
							Object.entries(exports).map(([k, v]) => [k, this.#bound(v)]),
						),
					);
				this.#imported.set(exports, imported);
			}
			return imported;
		};
	}

	/** The evaluator the module runner runs modules with. */
	evaluator(runner: () => ModuleRunner) {
		const { moduleRunner } = this.dependencies;
		const vite = new moduleRunner.ESModulesEvaluator();
		const importKeys = [
			moduleRunner.ssrImportKey,
			moduleRunner.ssrDynamicImportKey,
		];
		return {
			startOffset: vite.startOffset,
			runExternalModule: async (file: string) => {
				const exports = await this.waits.for(vite.runExternalModule(file));
				this.#native.add(exports);
				return exports;
			},
			runInlinedModule: async (
				context: Record<string, unknown>,
				code: string,
				node: { id: string; file: string },
			) => {
				if (this.#natively) {
					await vite.runInlinedModule(context as never, code);
					this.#native.add(context[moduleRunner.ssrModuleExportsKey] as object);
					return;
				}
				const module = moduleOf(
					this.dependencies,
					runner(),
					node,
					code,
					Object.keys(context),
				);
				// A name neither the realm nor the module declares is a global the server may
				// define when it runs; one the module declares later is not set yet, as in V8.
				const declared = new Set(
					(module.program.body as Node[]).flatMap((s) =>
						declaredNames(this.dependencies, s),
					),
				);
				const scope = Object.create(
					new Proxy(Object.create(null), {
						has: (_, key) =>
							typeof key === "string" &&
							!declared.has(key) &&
							!(key in this.#global),
						get: (_, key) =>
							key === Symbol.unscopables ? undefined : unknown(),
						set: unknown,
					}),
				);
				for (const [key, value] of Object.entries(context))
					Object.defineProperty(scope, key, {
						value: importKeys.includes(key)
							? this.#importing(value as never)
							: value,
					});
				this.modules.set(node.id, module);
				this.byExports.set(
					context[moduleRunner.ssrModuleExportsKey] as object,
					module,
				);
				const awaits = instrumentFunctions(module, this.dependencies);
				this.hooks.instrument(module, scope);
				for (const { start, end } of awaits)
					module.edits.wrap(start, end, "$sb.goOn(", ")");
				for (const statement of inOrder(module.program.body as Node[]))
					await this.declare(module, scope, statement);
			},
		};
	}
}
