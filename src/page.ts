// What a template, or a page with the components it renders, renders → the ids it renders
// twice for certain.

import {
	ArrayValue,
	Component,
	FRAGMENT,
	type Frame,
	force,
	idText,
	isKnown,
	type Known,
	Markup,
	type ModuleSource,
	ObjectValue,
	PropsValue,
	stringOf,
	truthy,
	UNKNOWN,
	type Unknown,
} from "./evaluate.ts";
import { asRead, DROPPABLE } from "./html.ts";
import type {
	BindingDiagnostic,
	Pass,
	Rendered,
	RenderedComponent,
	RenderedId,
	SlotPass,
} from "./parser.ts";

/** What the page check reads of a template. */
export interface Template {
	/** Its module id: its file. */
	id: string;
	/** Its path, as diagnostics name it. */
	name: string;
	rendered: Rendered;
}

/**
 * What the page decides of `Astro`, for the route its template is: `routePattern`, `params` and
 * `isPrerendered`; a key not known is left out.
 */
export type PageRoute = Readonly<Record<string, Known>>;

/**
 * A page checked: its template; how the template of a component's module is read; whether a
 * template, by its id, has a check of its own; what its route decides of `Astro`.
 */
interface Page {
	template: Template;
	templateOf: (module: ModuleSource) => Template;
	checked: (id: string) => boolean;
	route: PageRoute;
}

/** Children passed to a slot where a template renders, and the frame they are written in. */
interface Fill {
	rendered: Rendered;
	frame: PageFrame | null;
}

/**
 * The slots a tag passes where it renders: by name, whether it passes the slot for certain or
 * may, and what fills it for certain; what fills slots whose names are not known, for certain,
 * which no later pass may replace; and whether such a slot is passed, which may be any.
 */
export interface Slots {
	entries: Map<string, { passed: boolean; fill: Fill | null }>;
	unnamed: Fill[];
	any: boolean;
}

/**
 * The slots a tag's passes pass, evaluated where the tag renders (`frame`; null for a template's
 * own check): each pass replaces any of its name before it; a pass of a name not known may
 * replace any; one by a test not known may be made, or not. The compiler passes the slots as
 * one object, later keys replacing earlier ones
 * (https://github.com/withastro/compiler-rs/blob/v0.6.0/crates/astro_codegen/src/printer/slots.rs#L527-L722),
 * merged by Astro (https://github.com/withastro/astro/blob/@astrojs/runtime@0.1.4/packages/runtime/src/server/index.ts#L51).
 */
export function evaluateSlots(
	passes: SlotPass[],
	frame: PageFrame | null,
): Slots {
	const slots: Slots = { entries: new Map(), unnamed: [], any: false };
	const apply = (pass: SlotPass, certain: boolean): void => {
		if ("any" in pass) {
			slots.any = true;
			for (const entry of slots.entries.values()) entry.fill = null;
			slots.unnamed = [];
			return;
		}
		if ("test" in pass) {
			const test = force(pass.test, frame);
			if (test === UNKNOWN)
				for (const p of [...pass.truthy, ...pass.falsy]) apply(p, false);
			else
				for (const p of truthy(test) ? pass.truthy : pass.falsy)
					apply(p, certain);
			return;
		}
		const value = force(pass.name, frame);
		const name = value === UNKNOWN ? UNKNOWN : stringOf(value);
		const fill = { rendered: pass.rendered, frame };
		if (name === UNKNOWN) {
			slots.any = true;
			for (const entry of slots.entries.values()) entry.fill = null;
			slots.unnamed = certain ? [fill] : [];
			return;
		}
		// A slot whose name is not known may be this one, which replaces it.
		slots.unnamed = [];
		const entry = slots.entries.get(name);
		if (certain) slots.entries.set(name, { passed: true, fill });
		else if (entry !== undefined) entry.fill = null;
		else slots.entries.set(name, { passed: false, fill: null });
	};
	for (const pass of passes) apply(pass, true);
	return slots;
}

/**
 * The id an element a string names renders (`<Tag id="x" {...rest}>`), where it renders
 * (`frame`; null without one): its props, as Astro merges them, the last of a name winning,
 * render as its attributes, in the order of their keys, and the browser keeps the first that is
 * an `id` (in any case), `null` and `undefined` rendering none. `pass` is the pass that gives
 * it; `open`, whether a spread whose properties are not known comes first, which may give it.
 * The sources are those of `readStringTagId` in parser.ts.
 */
export function elementId(
	passes: Pass[],
	frame: Frame | null,
): { id: string | null | Unknown; pass: Pass | null; open: boolean } {
	/** The props in the order their keys render; `key` null for those a spread may add. */
	const entries: {
		key: string | null;
		value: Known | Unknown;
		pass: Pass | null;
	}[] = [];
	const set = (key: string, value: Known | Unknown, pass: Pass) => {
		const entry = entries.find((e) => e.key === key);
		if (entry === undefined) entries.push({ key, value, pass });
		else {
			entry.value = value;
			entry.pass = pass;
		}
	};
	/** A spread whose properties are not known may set any, and add others. */
	const any = () => {
		for (const entry of entries) {
			entry.value = UNKNOWN;
			entry.pass = null;
		}
		entries.push({ key: null, value: UNKNOWN, pass: null });
	};
	for (const pass of passes) {
		if ("name" in pass) {
			set(pass.name, force(pass.value, frame), pass);
			continue;
		}
		const value = force(pass.spread, frame);
		if (typeof value === "string")
			for (const [i, char] of [...value].entries()) set(String(i), char, pass);
		else if (value instanceof ArrayValue)
			for (const [i, item] of value.items.entries()) set(String(i), item, pass);
		else if (value instanceof ObjectValue) {
			if (value.open) any();
			for (const [key, item] of value) set(key, item, pass);
			if (value instanceof PropsValue && value.open)
				for (const key of value.omitted) set(key, undefined, pass);
		} else if (value === UNKNOWN) any();
	}
	for (const entry of entries) {
		if (entry.key === null) return { id: UNKNOWN, pass: null, open: true };
		if (entry.key.toLowerCase() !== "id") continue;
		if (entry.value === UNKNOWN)
			return { id: UNKNOWN, pass: entry.pass, open: entry.pass === null };
		if (entry.value == null) continue;
		return { id: idText(entry.value), pass: entry.pass, open: false };
	}
	return { id: null, pass: null, open: false };
}

/**
 * Where a template renders in a page: the slots it is passed; the props passed, and whether a
 * spread may pass others, as may whatever renders a page; and the templates it renders within,
 * itself included, as one renders nothing more within itself.
 */
class PageFrame implements Frame {
	readonly page: Page;
	readonly template: Template;
	readonly slots: Slots;
	readonly passed: ReadonlyMap<string, Known | Unknown>;
	readonly spread: boolean;
	readonly open: readonly string[];
	readonly props: PropsValue;
	constructor(
		page: Page,
		template: Template,
		slots: Slots,
		passed: ReadonlyMap<string, Known | Unknown>,
		spread: boolean,
		open: readonly string[],
	) {
		this.page = page;
		this.template = template;
		this.slots = slots;
		this.passed = passed;
		this.spread = spread;
		this.open = open;
		// A prop not passed, or passed `undefined`, is `undefined`, and takes its default.
		this.props = new PropsValue(this, passed, spread);
	}

	slot(name: string): boolean | Unknown {
		const entry = this.slots.entries.get(name);
		if (entry?.passed) return true;
		return entry !== undefined || this.slots.any ? UNKNOWN : false;
	}

	astro(key: string): Known | Unknown {
		return Object.hasOwn(this.page.route, key)
			? (this.page.route[key] as Known)
			: UNKNOWN;
	}
}

/** An element with an id that renders for certain. */
interface Placed {
	id: string;
	tagName: string;
	text: string;
	start: number;
	line: number;
	frame: PageFrame | null;
	/**
	 * Whether it is the own element of a template with a check of its own, not passed to a
	 * slot nor rendered by its props: two of one frame are that check's, while the rest is
	 * checked here only.
	 */
	own: boolean;
	/** The component written in the page that renders it; null for the page's own element. */
	through: { name: string; line: number } | null;
}

/** The fills a tag renders: of an element, every slot's passed for certain; of a `Fragment`, the default one's. */
export function rendersOf(slots: Slots, fragment: boolean): Fill[] {
	const fills: Fill[] = [];
	for (const [name, entry] of slots.entries)
		if (
			entry.passed &&
			entry.fill !== null &&
			(!fragment || name === "default")
		)
			fills.push(entry.fill);
	return fragment ? fills : [...fills, ...slots.unnamed];
}

/**
 * The props a component's tag passes where it renders, in order: of two of a prop, the last.
 * A spread passes the properties of its value: of the template's props, those passed to it but
 * the ones it leaves out; of a value with properties not known, any prop, over those before it.
 */
function propsOf(
	component: RenderedComponent,
	frame: PageFrame,
): { passed: Map<string, Known | Unknown>; spread: boolean } {
	const passed = new Map<string, Known | Unknown>();
	let spread = false;
	const any = () => {
		passed.clear();
		spread = true;
	};
	for (const pass of component.passes) {
		if ("name" in pass) {
			passed.set(pass.name, force(pass.value, frame));
			continue;
		}
		const value = force(pass.spread, frame);
		if (typeof value === "string")
			for (const [i, char] of [...value].entries()) passed.set(String(i), char);
		else if (value instanceof ArrayValue)
			for (const [i, item] of value.items.entries())
				passed.set(String(i), item);
		else if (value instanceof ObjectValue) {
			if (value.open) any();
			for (const [name, v] of value) passed.set(name, v);
			// The rest of props that may be any leaves out those read before it: `undefined`.
			if (value instanceof PropsValue && value.open)
				for (const name of value.omitted) passed.set(name, undefined);
		} else if (value === UNKNOWN) any();
	}
	return { passed, spread };
}

/** The markup `certain` is placing, within which it renders nothing again. */
const expanding = new Set<unknown>();

/**
 * The elements with an id that a template, or markup, renders for certain where it renders
 * (`frame`; null for its own check, which knows no frame), each time it renders: its own
 * elements; by a test, those of the side it takes, or, when it is not known, those both sides
 * render, once; and in a page, the markup its props pass that it renders, what fills its
 * slots, else their fallback, and what its components render.
 */
function certain(
	rendered: Rendered,
	frame: PageFrame | null,
	through: Placed["through"],
	own: boolean,
): Placed[] {
	const placed: Placed[] = [];
	const inPage = frame?.template === frame?.page.template;
	const place = (
		id: Pick<RenderedId, "text" | "start" | "line">,
		text: string,
		tagName: string,
		isOwn: boolean,
	) =>
		placed.push({
			id: asRead(text),
			tagName,
			text: id.text,
			start: id.start,
			line: id.line,
			frame,
			own: isOwn,
			through: inPage ? null : through,
		});
	// `null`, `undefined` and an empty id render none; an id made of the props is no
	// template's own.
	for (const id of rendered.ids) {
		const text = idText(force(id.id, frame));
		if (typeof text === "string" && text !== "")
			place(id, text, id.tagName, own && isKnown(id.id));
	}
	for (const branch of rendered.branches) {
		const test = force(branch.test, frame);
		const then = certain(branch.truthy, frame, through, own);
		const otherwise = certain(branch.falsy, frame, through, own);
		if (test === UNKNOWN) {
			// Either side renders: what both render, once.
			const inBoth = new Set(otherwise.map((p) => p.id));
			const seen = new Set<string>();
			for (const p of then)
				if (inBoth.has(p.id) && !seen.has(p.id)) {
					seen.add(p.id);
					placed.push(p);
				}
			continue;
		}
		// What the other side would render too is the template's own, as its check counts it.
		const [taken, other] = truthy(test) ? [then, otherwise] : [otherwise, then];
		const inOther = new Set(other.map((p) => p.id));
		for (const p of taken)
			placed.push(inOther.has(p.id) ? p : { ...p, own: false });
	}
	// Markup the frontmatter writes renders here, as the template's own; markup passed as a
	// prop, in the frame of the template that wrote it.
	for (const value of rendered.values) {
		const markup = force(value, frame);
		// Markup that renders itself (`a` in `b`, `b` in `a`) renders nothing more.
		if (!(markup instanceof Markup) || expanding.has(markup.content)) continue;
		expanding.add(markup.content);
		placed.push(
			...certain(
				markup.content as Rendered,
				markup.frame === null ? frame : (markup.frame as PageFrame),
				through,
				markup.frame === null && own,
			),
		);
		expanding.delete(markup.content);
	}
	if (frame !== null)
		for (const slot of rendered.slots) {
			const value = force(slot.name, frame);
			const name = value === UNKNOWN ? UNKNOWN : stringOf(value);
			if (name === UNKNOWN) continue;
			const entry = frame.slots.entries.get(name);
			if (entry?.passed && entry.fill !== null)
				placed.push(
					...certain(entry.fill.rendered, entry.fill.frame, through, false),
				);
			else if (entry === undefined && !frame.slots.any)
				placed.push(...certain(slot.fallback, frame, through, false));
		}
	for (const component of rendered.components) {
		const tag = force(component.tag, frame);
		// A string renders an element of that name, with its props as its attributes and the
		// children of every slot in it; `Fragment`, those of its default slot. What its owner's
		// own check counts too is its own.
		if (typeof tag === "string" || tag === FRAGMENT) {
			const fragment = tag === FRAGMENT;
			const ownTag = own && isKnown(component.tag);
			if (typeof tag === "string" && !DROPPABLE.has(tag.toLowerCase())) {
				const { id, pass } = elementId(component.passes, frame);
				if (typeof id === "string" && id !== "" && pass !== null)
					place(
						pass,
						id,
						tag,
						ownTag && elementId(component.passes, null).id === id,
					);
			}
			const alone = ownTag
				? new Set(
						rendersOf(evaluateSlots(component.slots, null), fragment).map(
							(f) => f.rendered,
						),
					)
				: new Set<Rendered>();
			for (const fill of rendersOf(
				evaluateSlots(component.slots, frame),
				fragment,
			))
				placed.push(
					...certain(fill.rendered, frame, through, alone.has(fill.rendered)),
				);
			continue;
		}
		// A component that renders itself renders nothing certain, past the first time.
		if (
			frame === null ||
			!(tag instanceof Component) ||
			frame.open.includes(tag.module.id)
		)
			continue;
		const slots = evaluateSlots(component.slots, frame);
		const template = frame.page.templateOf(tag.module);
		const { passed, spread } = propsOf(component, frame);
		placed.push(
			...certain(
				template.rendered,
				new PageFrame(frame.page, template, slots, passed, spread, [
					...frame.open,
					tag.module.id,
				]),
				inPage ? { name: component.name, line: component.line } : through,
				frame.page.checked(template.id),
			),
		);
	}
	return placed;
}

/**
 * The ids a template's own elements render twice for certain, each reported at the second:
 * HTML requires an id to be unique.
 */
export function templateDiagnostics(rendered: Rendered): BindingDiagnostic[] {
	const diagnostics: BindingDiagnostic[] = [];
	const placed = certain(rendered, null, null, true);
	for (const all of Map.groupBy(placed, (p) => p.id).values()) {
		const [first, ...again] = all.sort((a, b) => a.start - b.start) as [
			Placed,
			...Placed[],
		];
		for (const p of again)
			diagnostics.push({
				message: `\`id=${p.text}\` on <${p.tagName}> repeats the id of <${first.tagName}> on line ${first.line}: both always render, and an id must be unique.`,
				line: p.line,
			});
	}
	return diagnostics.sort((a, b) => a.line - b.line);
}

/**
 * The ids a page always renders twice, each reported at the second, in the page: elements of
 * the page, of the components it always renders, and of the markup passed to them, each time
 * it renders. Of a template's own elements rendered once, which its own check reports, only
 * the first counts. `templateOf` reads the template of a component's module; `checked` tells
 * whether a template, by its id, has a check of its own; `route` is what the page's route
 * decides of `Astro`.
 */
export function pageDiagnostics(
	template: Template,
	templateOf: (module: ModuleSource) => Template,
	checked: (id: string) => boolean,
	route: PageRoute = {},
): BindingDiagnostic[] {
	const page: Page = { template, templateOf, checked, route };
	// A page is passed props not known, and no slot.
	const placed = certain(
		template.rendered,
		new PageFrame(
			page,
			template,
			{ entries: new Map(), unnamed: [], any: false },
			new Map(),
			true,
			[template.id],
		),
		null,
		checked(template.id),
	);

	const lineInPage = (p: Placed) => p.through?.line ?? p.line;
	const describe = (p: Placed) =>
		p.through === null
			? `<${p.tagName}> on line ${p.line}`
			: `<${p.tagName}> at ${(p.frame as PageFrame).template.name}:${p.line} through <${p.through.name}> on line ${p.through.line}`;

	const diagnostics: BindingDiagnostic[] = [];
	for (const [id, all] of Map.groupBy(placed, (p) => p.id)) {
		const counted: Placed[] = [];
		for (const p of all.sort((a, b) => lineInPage(a) - lineInPage(b)))
			if (!p.own || !counted.some((c) => c.own && c.frame === p.frame))
				counted.push(p);
		const [first, ...again] = counted;
		for (const p of again)
			diagnostics.push({
				message: `id "${id}" renders twice on this page: ${describe(first as Placed)}, and ${describe(p)}.`,
				line: lineInPage(p),
			});
	}
	return diagnostics.sort((a, b) => a.line - b.line);
}
