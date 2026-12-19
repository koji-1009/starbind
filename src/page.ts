// What a template, or a page with the components it renders, renders → the ids it renders
// twice for certain.

import {
	ArrayValue,
	Component,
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
	Rendered,
	RenderedComponent,
	RenderedId,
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
 * A page checked: its template; how the template of a component's module is read; whether a
 * template, by its id, has a check of its own.
 */
interface Page {
	template: Template;
	templateOf: (module: ModuleSource) => Template;
	checked: (id: string) => boolean;
}

/** Children passed to a slot where a template renders, and the frame they are written in. */
interface Fill {
	rendered: Rendered;
	frame: PageFrame;
}

/**
 * The slots a component's tag passes children to: those that fill each, where known; the
 * names filled; and whether a slot whose name is not known is filled too, which may be any.
 */
interface Slots {
	fills: Map<string, Fill>;
	filled: Set<string>;
	any: boolean;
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
		return this.slots.filled.has(name) || (this.slots.any ? UNKNOWN : false);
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

/**
 * The children a component's tag passes to each slot where it renders, as Astro passes them:
 * those with a slot written as text, then each with one written as an expression, which
 * replaces any of its name before it. One whose name is not known may replace any.
 */
function slotsOf(component: RenderedComponent, frame: PageFrame): Slots {
	const slots: Slots = { fills: new Map(), filled: new Set(), any: false };
	const ordered = [
		...component.fills.filter((f) => !f.expression),
		...component.fills.filter((f) => f.expression),
	];
	for (const fill of ordered) {
		const value = force(fill.name, frame);
		const name = value === UNKNOWN ? UNKNOWN : stringOf(value);
		if (name === UNKNOWN) {
			slots.any = true;
			slots.fills.clear();
			continue;
		}
		slots.fills.set(name, { rendered: fill.rendered, frame });
		slots.filled.add(name);
	}
	return slots;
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
		id: RenderedId,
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
	if (frame === null) return placed;
	for (const value of rendered.values) {
		const markup = force(value, frame);
		if (markup instanceof Markup)
			placed.push(
				...certain(
					markup.content as Rendered,
					markup.frame as PageFrame,
					through,
					false,
				),
			);
	}
	for (const slot of rendered.slots) {
		const value = force(slot.name, frame);
		const name = value === UNKNOWN ? UNKNOWN : stringOf(value);
		if (name === UNKNOWN) continue;
		const fill = frame.slots.fills.get(name);
		if (fill !== undefined)
			placed.push(...certain(fill.rendered, fill.frame, through, false));
		else if (!frame.slots.any)
			placed.push(...certain(slot.fallback, frame, through, false));
	}
	for (const component of rendered.components) {
		const tag = force(component.tag, frame);
		// A string renders an element of that name, with the children of every slot in it,
		// whatever its name.
		if (typeof tag === "string") {
			const id = component.id;
			const text = id === null ? null : idText(force(id.id, frame));
			if (
				id !== null &&
				typeof text === "string" &&
				text !== "" &&
				!DROPPABLE.has(tag.toLowerCase())
			)
				place(id, text, tag, false);
			for (const fill of component.fills)
				placed.push(...certain(fill.rendered, frame, through, false));
			continue;
		}
		const slots = slotsOf(component, frame);
		// A component that renders itself renders nothing certain, past the first time.
		if (!(tag instanceof Component) || frame.open.includes(tag.module.id))
			continue;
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
 * whether a template, by its id, has a check of its own.
 */
export function pageDiagnostics(
	template: Template,
	templateOf: (module: ModuleSource) => Template,
	checked: (id: string) => boolean,
): BindingDiagnostic[] {
	const page: Page = { template, templateOf, checked };
	// A page is passed props not known, and no slot.
	const placed = certain(
		template.rendered,
		new PageFrame(
			page,
			template,
			{ fills: new Map(), filled: new Set(), any: false },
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
