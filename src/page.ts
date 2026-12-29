// The elements a page renders, or a template on its own, as starbind hands them to starbindpage, and
// what is wrong with those that name another by its id.

import type { Problem } from "./reporter.ts";

/** An HTML element that renders, or may. */
export interface RenderedElement {
	tag: string;
	/** Its attributes, by their names in lower case: null for a value not known, which may be none. */
	attributes: ReadonlyMap<string, string | null>;
	/** Whether it may have attributes not known. */
	mayHaveMore: boolean;
	/** Whether it is in a `<form>`, wherever it renders. */
	isInForm: boolean;
	/** The innermost `<template>` it is in, told from others by a number; undefined for none. */
	template: number | undefined;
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
	/** Those the checks read (`isRead`). */
	elements: RenderedElement[];
	/** Whether it is a page that renders no other element, nor any id not known. */
	isWhole: boolean;
}

/**
 * The name of a Vite plugin whose `api` (`Receiver`) starbind hands what renders, after each check:
 * the templates on their own, then with their components, then the pages.
 */
export const PAGE_RECEIVER = "vite-plugin-starbindpage";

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

/** Whether the checks read an element: one with an id, or that names another. */
export const isRead = ({ attributes }: Pick<RenderedElement, "attributes">) =>
	typeof attributes.get("id") === "string" ||
	["popovertarget", "commandfor", "command"].some((a) => attributes.has(a));

const isForm = ({ tag }: RenderedElement) => tag === "form";
const isNoDialog = ({ tag }: RenderedElement) => tag !== "dialog";
const isNoPopover = ({ attributes, mayHaveMore }: RenderedElement) =>
	!mayHaveMore && !attributes.has("popover");

const describe = ({ tag, attributes, name, line }: RenderedElement) =>
	`<${tag} id="${attributes.get("id")}"> at ${name}:${line}`;

/**
 * What is wrong with what an element names, by the check that reports it. `surely` gives the element
 * of an id where whichever element has the id is of a kind.
 */
function* wrongIn(
	{ tag, attributes, isInForm }: RenderedElement,
	surely: (
		id: string,
		isKind: (e: RenderedElement) => boolean,
	) => RenderedElement | undefined,
): Generator<[keyof ReferenceChecks, string]> {
	const type = attributes.get("type")?.toLowerCase();
	const isButton = tag === "button";
	if (
		!isButton &&
		!(tag === "input" && /^(submit|reset|button|image)$/.test(type ?? ""))
	)
		return;
	const popover = attributes.get("popovertarget");
	const commandFor = isButton ? attributes.get("commandfor") : undefined;
	const command = isButton ? attributes.get("command") : undefined;

	const form = attributes.get("form");
	const isOwned = form === undefined ? isInForm : form && surely(form, isForm);
	const by = commandFor ? "commandfor" : popover ? "popovertarget" : null;
	if (by && isOwned && attributes.get("type") !== null && type !== "button")
		yield [
			"buttonType",
			`${by} on <${tag}> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button".`,
		];

	// Where it has a commandfor, the browser does not read its popovertarget.
	if (commandFor === undefined) {
		if (command)
			yield [
				"command",
				`command on <${tag}> does nothing without a commandfor. Add one, with the id of the element the command is for.`,
			];
		const target = popover && surely(popover, isNoPopover);
		if (target)
			yield [
				"target",
				`popovertarget="${popover}" does nothing: ${describe(target)} has no popover attribute. Add popover to it.`,
			];
		return;
	}
	if (!commandFor || command === null) return;
	if (command === undefined) {
		yield [
			"command",
			`commandfor on <${tag}> does nothing without a command. Add one, such as command="show-modal".`,
		];
		return;
	}
	const lower = command.toLowerCase();
	if (DIALOG_COMMANDS.includes(lower)) {
		const target = surely(commandFor, isNoDialog);
		if (target)
			yield [
				"target",
				`command="${command}" does nothing: ${describe(target)} is no <dialog>. Make it one.`,
			];
	} else if (POPOVER_COMMANDS.includes(lower)) {
		const target = surely(commandFor, isNoPopover);
		if (target)
			yield [
				"target",
				`command="${command}" has no popover to act on: ${describe(target)} has no popover attribute. Add popover to it.`,
			];
	} else if (!command.startsWith("--"))
		yield [
			"command",
			`command="${command}" is no command the browser has: write show-modal, close, request-close, show-popover, hide-popover or toggle-popover, or a name of your own that starts with --.`,
		];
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
			const { name, line, template } = element;
			if (!element.isReported || element.mayHaveMore) continue;
			/** Whether an element is there where this one is: a script may clone no other `<template>`. */
			const isThere = (e: RenderedElement) =>
				e.template === undefined || e.template === template;
			const wrong = wrongIn(element, (id, isKind) => {
				// One in a `<template>` may be cloned beside what another holds.
				const named = (byId.get(id) ?? []).filter(
					(e) => template !== undefined || isThere(e),
				);
				// One that always renders, or that no other element of the page can stand in for.
				return named.every(isKind)
					? named.find((e) => isThere(e) && (e.isCertain || page.isWhole))
					: undefined;
			});
			for (const [check, message] of wrong) {
				const key = `${name}:${line}: ${message}`;
				if (!checks[check] || found.has(key)) continue;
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
