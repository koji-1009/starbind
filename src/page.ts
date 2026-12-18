// A page and the components it always renders → the ids it renders twice for certain.

import type { ModuleSource } from "./evaluate.ts";
import type { BindingDiagnostic, Rendered } from "./parser.ts";

/** What the page check reads of a template. */
export interface Template {
	/** Its module id: its file. */
	id: string;
	/** Its path, as diagnostics name it. */
	name: string;
	rendered: Rendered;
	/** The module of the component a tag names, as its frontmatter imports it. */
	componentOf: (tag: string) => ModuleSource | null;
}

/** An element with an id the page always renders. */
interface Placed {
	id: string;
	tagName: string;
	line: number;
	frame: Frame;
	/**
	 * Whether it is the own element of a template with a check of its own, not passed to a
	 * slot: two of one frame are that check's, while markup passed to slots, and a template
	 * with no check of its own, are checked here only.
	 */
	own: boolean;
	/** The component written in the page that renders it; null for the page's own element. */
	through: { name: string; line: number } | null;
}

/** Where a template renders: the markup passed to each of its slots, and where that was written. */
interface Frame {
	template: Template;
	fills: Map<string, { rendered: Rendered; frame: Frame }>;
	/** The ids of the templates it renders within, itself included: one renders nothing more. */
	open: string[];
}

/**
 * The ids a page always renders twice, each reported at the second, in the page: elements of
 * the page, of the components it always renders, and of the markup passed to their slots,
 * each time it renders. Of a template's own elements rendered once, which its own check
 * reports, only the first counts. `templateOf` reads the template of a component's module;
 * `checked` tells whether a template, by its id, has a check of its own.
 */
export function pageDiagnostics(
	page: Template,
	templateOf: (module: ModuleSource) => Template,
	checked: (id: string) => boolean,
): BindingDiagnostic[] {
	const placed: Placed[] = [];
	const inPage = (frame: Frame) => frame.template === page;

	function walk(
		rendered: Rendered,
		frame: Frame,
		through: Placed["through"],
		own: boolean,
	): void {
		for (const { id, tagName, line } of rendered.ids)
			placed.push({
				id,
				tagName,
				line,
				frame,
				own,
				through: inPage(frame) ? null : through,
			});
		for (const slot of rendered.slots) {
			const fill = frame.fills.get(slot.name);
			if (fill !== undefined) walk(fill.rendered, fill.frame, through, false);
		}
		for (const component of rendered.components) {
			const module = frame.template.componentOf(component.name);
			// A component that renders itself renders nothing certain, past the first time.
			if (module === null || frame.open.includes(module.id)) continue;
			const template = templateOf(module);
			const fills = new Map(
				[...component.slots].map(([name, slot]) => [
					name,
					{ rendered: slot, frame },
				]),
			);
			walk(
				template.rendered,
				{ template, fills, open: [...frame.open, module.id] },
				inPage(frame)
					? { name: component.name, line: component.line }
					: through,
				checked(template.id),
			);
		}
	}
	walk(
		page.rendered,
		{ template: page, fills: new Map(), open: [page.id] },
		null,
		checked(page.id),
	);

	const lineInPage = (p: Placed) => p.through?.line ?? p.line;
	const describe = (p: Placed) =>
		p.through === null
			? `<${p.tagName}> on line ${p.line}`
			: `<${p.tagName}> at ${p.frame.template.name}:${p.line} through <${p.through.name}> on line ${p.through.line}`;

	const byId = new Map<string, Placed[]>();
	for (const p of placed) byId.set(p.id, [...(byId.get(p.id) ?? []), p]);
	const diagnostics: BindingDiagnostic[] = [];
	for (const [id, all] of byId) {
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
