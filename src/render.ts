// What a template renders, rendered by Astro's runtime: each `{…}` runs on its own, in each way
// its tests not known at build time may go, and what renders is marked with where it comes
// from and with what is not known (docs/guide.md, "Required vs. nullable").

import { AsyncLocalStorage } from "node:async_hooks";
import type { AstroConfig } from "astro";
import type { ModuleRunner } from "vite/module-runner";
import { inOrder, isIn, type Node } from "./ast.ts";
import {
	attempt,
	isOpaque,
	NOT_KNOWN,
	opaque,
	SOME_TEXT,
	tracked,
	UNKNOWN_HANDLER,
	unknown,
} from "./evaluation.ts";
import { GENERATOR } from "./from-astro.ts";
import { endsScript } from "./html.ts";
import {
	type Body,
	type Hole,
	instrument,
	type JsonAttribute,
	REQUEST,
	type Template,
	type Test,
} from "./instrument.ts";
import {
	type Absence,
	absent,
	BARE_PARAM,
	hasParam,
	mark,
	SPREAD,
	TEXT,
	UNNAMED,
} from "./marks.ts";
import type { Dependencies, Module } from "./module.ts";
import { Realm } from "./realm.ts";
import type { Site } from "./source.ts";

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
 * not known and components render to tell where they put what it passes them; or as a page, with
 * every component it renders; or as a component, which is as a page whose slots are not known.
 */
export interface Context {
	page: boolean | "component";
	/** The files of the components rendering, outermost first. */
	ancestry: string[];
	/** Null but for a page. */
	route: Route | null;
}
const context = new AsyncLocalStorage<Context>();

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

/** A `{…}` running: the way each test not known goes, and the test to fork on. */
interface Frame {
	hole: number;
	assignment: Map<number, boolean>;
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

/** Whether one of some functions is not known; if reading them throws, nor is the code that does. */
const isAnyUnknown = (functions: () => unknown[]): boolean =>
	attempt(
		() => functions().some(isOpaque),
		() => true,
	);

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

/** What a template renders, rendered by Astro's runtime and marked. */
export class Renderer {
	readonly realm: Realm;
	/** As in `Tables`, which the marks number. */
	readonly sites: Site[] = [];
	readonly holes: Hole[] = [];
	readonly json: JsonAttribute[] = [];
	readonly pieces: Node[] = [];
	readonly #bodies: Body[] = [];
	readonly ids: RenderedId[] = [];
	readonly instances: Instance[] = [];
	/** Whether the template last rendered on its own has a component in it. */
	nests = false;
	readonly #scopes = new Map<Module, object>();
	readonly #components = new WeakMap<object, string>();
	/** The files of the components that may render a slot elsewhere than where a `<slot>` is. */
	readonly #takers = new Set<string>();
	/** How many slots the templates rendered on their own have passed, which the marks number. */
	#given = 0;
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

	/** Puts the marks and the helpers into the code of an `.astro` module. */
	#instrument(module: Module, scope: object) {
		this.#scopes.set(module, scope);
		if (module.template === null) return;
		const { sites, holes, json, pieces } = this;
		const tables = { sites, holes, json, pieces, bodies: this.#bodies };
		if (instrument(module, this.realm.dependencies, tables))
			this.#takers.add(module.file);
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
	 * whether text not known is in them; and those tests, by where they end. After one that is not
	 * known, which may be anything, the others say no more.
	 */
	#worlds(k: number, fn: () => unknown) {
		const worlds: ({ value: unknown; text: boolean } | null)[] = [];
		const forked = new Set<number>();
		const visit = (assignment: Map<number, boolean>) => {
			if (worlds.includes(null)) return;
			const frame: Frame = {
				hole: k,
				assignment,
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
			forked.add(t);
			const { first } = (this.holes[k] as Hole).tests.get(t) as Test;
			visit(new Map(assignment).set(t, first));
			visit(new Map(assignment).set(t, !first));
		};
		visit(new Map());
		return { worlds, forked: [...forked] };
	}

	/**
	 * What may render where a hole is: each of its templates, the names the functions around it
	 * declare not known.
	 */
	async #maybe(hole: Hole, scope: object, templates: Template[]) {
		const { module, absence } = hole;
		const parts = await Promise.all(
			templates.map(async ({ node, shadowed }) => {
				const inner = Object.create(scope);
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
		return absent("m", absence) + parts.join("") + mark("M");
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
						: absent("f", hole.absence) + parts.join(mark("w")) + mark("F");
				return this.#html(mark("h", k) + before + body + mark("H"));
			})();
		},
		/** `isText`: for a value `||` and `??` may render, as `text` is passed it. */
		test: (t: number, isText: (() => boolean) | null, fn: () => unknown) => {
			const frame = this.#frames.at(-1) as Frame;
			return attempt(fn, () => {
				if (frame.calls || frame.fork !== undefined) unknown();
				const forced = frame.assignment.get(t);
				if (forced === undefined) {
					frame.fork = t;
					unknown();
				}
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
			still: (() => unknown)[] = [],
		) =>
			(this.#frames.at(-1) as Frame).together || !this.#isStill(still)
				? fn()
				: this.#helpers.hole(k, fn, scope),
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
			// None but of a component another template renders.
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
							[absent("f", "return"), mark("w") + mark("F")] as never,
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
	 * `Astro` as the build knows it: `site`, `generator`, the props and slots of a component
	 * another template renders, and the route of the page; anything else is not known.
	 */
	#patch(result: Record<string, unknown>) {
		// A result is one request's: each `{…}`, where a component's tag is, renders in its own.
		const create = result.createAstro as (...args: unknown[]) => object;
		result.createAstro = (...args: unknown[]) => {
			const { props, self, ...page } = create.apply(result, args) as {
				props: unknown;
				self: unknown;
				slots: { render(name: unknown): unknown };
			};
			const { slots } = page;
			const render = slots.render.bind(slots);
			// What it is given with the name is for a function in the slot, whose call is not known;
			// Astro warns of what is not an array.
			Object.defineProperty(slots, "render", {
				value: (name: unknown) => render(name),
			});
			// As in a page, where the rest is of the page's, not the object's own.
			const astro = Object.assign(Object.create(page), { props, self });
			const ctx = context.getStore() as Context;
			const known: Record<PropertyKey, unknown> = {
				// The runtime names its own version.
				generator: GENERATOR,
				...ctx.route,
				...(ctx.ancestry.length === 1 ? { props: opaque({}) } : {}),
				...(ctx.page !== true && ctx.ancestry.length === 1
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
		const maybe = (why: Absence, ...content: unknown[]) => [
			absent("m", why),
			...content,
			mark("M"),
		];
		/** HTML not known, which may leave markup unfinished, around what may render in it. */
		const unknownHTML = (why: Absence, ...content: unknown[]) => [
			mark("x"),
			...maybe(why, ...content),
		];
		return {
			...namespace,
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
				if (
					(ctx.page || ctx.ancestry.length > 1) &&
					(args[1] as unknown) !== ANY_SLOT
				)
					return real.renderSlot(...args);
				// A slot of the template checked: what is passed to it is not known, and its fallback
				// may render.
				return unknownHTML("fallback", args[2]);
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
								: (r: unknown) => maybe("component", slot(r)),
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
				const file = this.#components.get(component as object);
				const isIsland = "server:component-directive" in (props as object);
				if (!ctx.page) {
					const contents = this.#contents(Object.values(props as object)).map(
						async (value) => this.#html((await this.#renderValue(value)) ?? ""),
					);
					// A component whose own HTML is not known, or that may put a slot anywhere.
					if (
						file === undefined ||
						this.#takers.has(file) ||
						ctx.ancestry.includes(file) ||
						unnamed !== -1 ||
						isIsland
					)
						return unknownHTML(
							"component",
							...Object.values(slots).map((slot) => slot(result)),
							...contents,
						);
					// What each slot renders is read where the component has its mark.
					const passed = Object.entries(slots).map(([n, slot]) => ({
						name: n,
						place: mark("q", this.#given),
						html: [mark("g", this.#given++), slot(result), mark("G")],
					}));
					// An id made of values not known is one of an element alone.
					const known = Object.fromEntries(
						Object.entries(props as object).map(([key, value]) => [
							key,
							hasParam(value) ? NOT_KNOWN : value,
						]),
					);
					const places = Object.fromEntries(
						passed.map(({ name, place }) => [name, () => this.#html(place)]),
					);
					return [
						absent("k", "component"),
						...passed.map(({ html }) => html),
						...contents,
						mark("w"),
						real.renderComponent(
							...([
								result,
								name,
								component,
								this.#passed(known),
								places,
							] as never[]),
						),
						mark("K"),
					];
				}
				if (unnamed !== -1) unknown();
				// A server island renders its fallback: its component renders in a request of its own, and
				// what it renders is not known here.
				if (isIsland && this.#components.has(component as object))
					return [mark("x"), slots.fallback?.(result)];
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
}
