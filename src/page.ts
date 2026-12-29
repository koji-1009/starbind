// The elements a page renders, or a template on its own, as starbind hands them to starbindpage, and
// what is wrong with those that name another by its id.

import type { Problem } from "./check.ts";

/** An HTML element that renders, or may. */
export interface RenderedElement {
	tag: string;
	/** Its attributes, by their names in lower case: null for a value not known, which may be none. */
	attributes: ReadonlyMap<string, string | null>;
	/** Whether it may have attributes not known. */
	mayHaveMore: boolean;
	/** Whether it is in a `<form>`, wherever it renders. */
	isInForm: boolean;
	isInTemplate: boolean;
	/** Whether it always renders. */
	isCertain: boolean;
	/** Whether a template of the project writes it as an element: not what `set:html` renders. */
	isReported: boolean;
	/** The file that writes it, by its path from the root, and its line, from 1. */
	name: string;
	line: number;
}

/** What a page renders, or a template on its own or with its components, by its path from the root. */
export interface RenderedPage {
	name: string;
	elements: RenderedElement[];
	/** Whether it is a page that renders no other element, nor any id not known. */
	isWhole: boolean;
}

/** The name of a Vite plugin whose `api` starbind hands what renders, after each check. */
export const PAGE_RECEIVER = "vite-plugin-starbindpage";
export interface PageReceiver {
	/** `pages`: the templates on their own, then with their components, then the pages. */
	checked(pages: RenderedPage[]): void;
}

/** Which references by an id are reported. */
export interface ReferenceChecks {
	/** Buttons in a form whose `type` keeps them from doing what they name. */
	buttonType: boolean;
	/** Elements named that are of another kind than what names them needs. */
	target: boolean;
	/** `command`s the browser does not have, and those left out. */
	command: boolean;
}

/** The commands the browser has, by what they are of. */
const DIALOG_COMMANDS = ["show-modal", "close", "request-close"];
const POPOVER_COMMANDS = ["show-popover", "hide-popover", "toggle-popover"];

const isDialog = ({ tag }: RenderedElement) => tag === "dialog";
/** Whether the element is a popover, or may be. */
const mayBePopover = ({ attributes, mayHaveMore }: RenderedElement) =>
	mayHaveMore || attributes.has("popover");

/** What is wrong with what an element of a page names; `named` finds the elements of an id. */
function* wrongIn(
	{ isWhole }: RenderedPage,
	element: RenderedElement,
	named: (id: string) => RenderedElement[],
	checks: ReferenceChecks,
): Generator<string> {
	const { tag, attributes } = element;
	const type = attributes.get("type")?.toLowerCase();
	const isButton = tag === "button";
	if (
		!isButton &&
		!(tag === "input" && /^(submit|reset|button|image)$/.test(type ?? ""))
	)
		return;
	const popover = attributes.get("popovertarget");
	const commandFor = isButton ? attributes.get("commandfor") : undefined;
	const command = attributes.get("command");
	/**
	 * The element of an id, where each of that id is of another kind: one that always renders, or
	 * that no other element of the page can stand in for.
	 */
	const another = (id: string, isKind: (e: RenderedElement) => boolean) => {
		const elements = named(id);
		return elements.some(isKind)
			? undefined
			: elements.find(({ isCertain }) => isCertain || isWhole);
	};
	const describe = (e: RenderedElement, id: string) =>
		`<${e.tag} id="${id}"> at ${e.name}:${e.line}`;

	const form = attributes.get("form");
	const isOwned =
		form === undefined
			? element.isInForm
			: form && another(form, (e) => e.tag !== "form");
	const by = commandFor ? "commandfor" : popover ? "popovertarget" : null;
	if (
		checks.buttonType &&
		by &&
		isOwned &&
		attributes.get("type") !== null &&
		type !== "button"
	)
		yield `${by} on <${tag}> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button".`;

	if (checks.command && commandFor && command === undefined)
		yield `commandfor on <${tag}> does nothing without a command. Add one, such as command="show-modal".`;
	if (checks.command && isButton && command && !attributes.has("commandfor"))
		yield `command on <${tag}> does nothing without a commandfor. Add one, with the id of the element the command is for.`;
	if (commandFor && typeof command === "string") {
		const lower = command.toLowerCase();
		const isOfDialog = DIALOG_COMMANDS.includes(lower);
		if (isOfDialog || POPOVER_COMMANDS.includes(lower)) {
			const target = another(commandFor, isOfDialog ? isDialog : mayBePopover);
			if (checks.target && target)
				yield isOfDialog
					? `command="${command}" does nothing: ${describe(target, commandFor)} is no <dialog>. Make it one.`
					: `command="${command}" has no popover to act on: ${describe(target, commandFor)} has no popover attribute. Add popover to it.`;
		} else if (checks.command && !command.startsWith("--"))
			yield `command="${command}" is no command the browser has: write show-modal, close, request-close, show-popover, hide-popover or toggle-popover, or a name of your own that starts with --.`;
	}

	// Where it has a command, the browser runs that.
	if (checks.target && popover && commandFor === undefined) {
		const target = another(popover, mayBePopover);
		if (target)
			yield `popovertarget="${popover}" does nothing: ${describe(target, popover)} has no popover attribute. Add popover to it.`;
	}
}

/**
 * The references by an id that do nothing for certain, each once: with the page it is found in,
 * where the template that writes it does not decide it.
 */
export function misreferenced(
	pages: RenderedPage[],
	checks: ReferenceChecks,
): Problem[] {
	const found = new Map<string, Problem>();
	for (const page of pages) {
		const byId = Map.groupBy(page.elements, (e) => e.attributes.get("id"));
		for (const element of page.elements) {
			const { name, line, isInTemplate } = element;
			if (!element.isReported || element.mayHaveMore) continue;
			const named = (id: string) =>
				(byId.get(id) ?? []).filter((e) => isInTemplate || !e.isInTemplate);
			for (const message of wrongIn(page, element, named, checks)) {
				const key = `${name}:${line}: ${message}`;
				if (found.has(key)) continue;
				const where = page.name === name ? "" : ` (in ${page.name})`;
				found.set(key, {
					name,
					line,
					message: `${message}${where}`,
					isError: true,
				});
			}
		}
	}
	return [...found.values()];
}
