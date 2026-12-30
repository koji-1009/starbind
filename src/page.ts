// The elements a page renders, or a template on its own, as starbind hands them to starbindpage, and
// what is wrong with those that name another by its id, or that the browser does not leave where
// they are written.

import type { Problem } from "./reporter.ts";

/** Where a template writes an element. */
export interface Place {
	tag: string;
	/** The file, by its path from the root, and the line, from 1. */
	name: string;
	line: number;
}

/** An element that renders, or may. */
export interface RenderedElement extends Place {
	/** Whether it is an HTML element, not one of SVG or MathML. */
	isHtml: boolean;
	/** Its attributes, by their names in lower case: null for a value not known, which may be none. */
	attributes: ReadonlyMap<string, string | null>;
	/** Whether it may have attributes not known besides them. */
	mayHaveMore: boolean;
	/** Whether it is in a `<form>`, wherever it renders. */
	isInForm: boolean;
	/** The innermost `<template>` it is in, told from others by a number; undefined for none. */
	template: number | undefined;
	/** Whether it always renders. */
	isCertain: boolean;
	/**
	 * What the browser does where it does not leave it in the element it is written in, `from`,
	 * wherever it renders; null where it may. `from` is null for a part of a table outside one.
	 */
	stray: { how: "ends" | "moves" | "drops"; from: Place | null } | null;
	/** Whether a template of the project writes it as an element: not what `set:html` renders. */
	isReported: boolean;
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
 * the components on their own, then with those they render, then the pages.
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
	/** Ids that no element of the page has. */
	missing: boolean;
}

/** What is reported. */
export interface PageChecks extends ReferenceChecks {
	/** Elements the browser does not leave in the element they are written in. */
	nesting: boolean;
}

/** The commands the browser has, by what they are of. */
const DIALOG_COMMANDS = ["show-modal", "close", "request-close"];
const POPOVER_COMMANDS = ["show-popover", "hide-popover", "toggle-popover"];

/** The attributes that name others by their ids, and the elements they do so on; null for any. */
const NAMING: ReadonlyMap<string, readonly string[] | null> = new Map([
	["popovertarget", ["button", "input"]],
	["commandfor", ["button"]],
	["for", ["label"]],
	[
		"form",
		["button", "fieldset", "input", "object", "output", "select", "textarea"],
	],
	["list", ["input"]],
	["headers", ["td", "th"]],
	["aria-labelledby", null],
	["aria-describedby", null],
]);
/** Those of them that name any number of ids. */
const LISTS = ["headers", "aria-labelledby", "aria-describedby"];

/** The elements that take a `<label>`, as a custom element may. */
const LABELABLE = [
	"button",
	"input",
	"meter",
	"output",
	"progress",
	"select",
	"textarea",
];

/** An attribute's value: undefined for none, and null for one not known, which may be none. */
export const attributeOf = (
	{
		attributes,
		mayHaveMore,
	}: Pick<RenderedElement, "attributes" | "mayHaveMore">,
	name: string,
) => (attributes.has(name) || !mayHaveMore ? attributes.get(name) : null);

/** Whether the checks read an element. */
export const isRead = ({
	attributes,
	stray,
}: {
	attributes: RenderedElement["attributes"];
	stray: object | null;
}) =>
	stray !== null ||
	typeof attributes.get("id") === "string" ||
	attributes.has("command") ||
	[...NAMING.keys()].some((name) => attributes.has(name));

type IsKind = (e: RenderedElement) => boolean;
const is =
	(tag: string): IsKind =>
	(e) =>
		e.isHtml && e.tag === tag;
const isNo =
	(tag: string): IsKind =>
	(e) =>
		!is(tag)(e);
const hasNoPopover: IsKind = (e) => attributeOf(e, "popover") === undefined;
const takesNoLabel: IsKind = ({ tag, isHtml, attributes }) =>
	!isHtml ||
	(!tag.includes("-") && !LABELABLE.includes(tag)) ||
	(tag === "input" && attributes.get("type")?.toLowerCase() === "hidden");

const describe = ({ tag, attributes, name, line }: RenderedElement) =>
	`<${tag} id="${attributes.get("id")}"> at ${name}:${line}`;

/** The element of an id, where whichever element has the id is of a kind. */
type Surely = (id: string, isKind: IsKind) => RenderedElement | undefined;
/** What is wrong, by the check that reports it. */
type Wrong = Generator<[keyof PageChecks, string]>;

/** What is wrong with what a button names. */
function* wrongInButton(element: RenderedElement, surely: Surely): Wrong {
	const { tag, isInForm } = element;
	const given = attributeOf(element, "type");
	const type = given?.toLowerCase();
	const isButton = tag === "button";
	if (
		!isButton &&
		!(tag === "input" && /^(submit|reset|button|image)$/.test(type ?? ""))
	)
		return;
	const popover = attributeOf(element, "popovertarget");
	const commandFor = isButton ? attributeOf(element, "commandfor") : undefined;
	const command = isButton ? attributeOf(element, "command") : undefined;

	const form = attributeOf(element, "form");
	const isOwned =
		form === undefined ? isInForm : form && surely(form, is("form"));
	const by = commandFor ? "commandfor" : popover ? "popovertarget" : null;
	if (by && isOwned && given !== null && type !== "button")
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
		const target = popover && surely(popover, hasNoPopover);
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
		const target = surely(commandFor, isNo("dialog"));
		if (target)
			yield [
				"target",
				`command="${command}" does nothing: ${describe(target)} is no <dialog>. Make it one.`,
			];
	} else if (POPOVER_COMMANDS.includes(lower)) {
		const target = surely(commandFor, hasNoPopover);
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

/** What is wrong with what an element names; `isMissing`: whether no element of the page has an id. */
function* wrongInNames(
	element: RenderedElement,
	surely: Surely,
	isMissing: (id: string) => boolean,
): Wrong {
	const { tag, attributes, isHtml } = element;
	if (isHtml) yield* wrongInButton(element, surely);
	for (const [attribute, tags] of NAMING) {
		const text = attributes.get(attribute);
		if (!text || (tags !== null && !(isHtml && tags.includes(tag)))) continue;
		const ids = LISTS.includes(attribute)
			? text.split(/[\t\n\f\r ]/).filter((id) => id !== "")
			: [text];
		for (const id of ids)
			if (isMissing(id))
				yield [
					"missing",
					`${attribute} on <${tag}> names "${id}", an id that no element of the page has.`,
				];
		if (attribute === "for") {
			const target = surely(text, takesNoLabel);
			if (target)
				yield [
					"target",
					`for="${text}" on <label> labels nothing: ${describe(target)} takes no label. Name a control, such as an <input>.`,
				];
		} else if (attribute === "form") {
			const target = surely(text, isNo("form"));
			if (target)
				yield [
					"target",
					`form="${text}" leaves <${tag}> in no form: ${describe(target)} is no <form>. Name one.`,
				];
		} else if (attribute === "list") {
			const target = surely(text, isNo("datalist"));
			if (target)
				yield [
					"target",
					`list="${text}" on <input> suggests nothing: ${describe(target)} is no <datalist>. Name one.`,
				];
		}
	}
}

/** What the browser does of an element that it does not leave where it is written. */
function strayed(
	tag: string,
	{ how, from }: NonNullable<RenderedElement["stray"]>,
): string {
	if (from === null)
		return `the browser makes no <${tag}> outside a <table>. Put it in one.`;
	const at = `the <${from.tag}> at ${from.name}:${from.line}`;
	switch (how) {
		case "ends":
			return `<${tag}> is not in ${at}: the browser ends the <${from.tag}> before it. Move it out.`;
		case "moves":
			return `<${tag}> is not in ${at}: the browser moves it before the table. Move it out, or into a <td>.`;
		case "drops":
			return `the browser makes no <${tag}> in ${at}. Move it out.`;
	}
}

/**
 * What is wrong for certain, each once: with the page it is found in, where the template that writes
 * it does not decide it.
 */
export function problemsOf(
	pages: RenderedPage[],
	checks: PageChecks,
): Problem[] {
	const found = new Map<string, Problem>();
	for (const page of pages) {
		const byId = Map.groupBy(
			page.elements.filter(({ stray }) => stray?.how !== "drops"),
			(e) => e.attributes.get("id"),
		);
		for (const element of page.elements) {
			const { name, line, stray, template } = element;
			if (!element.isReported) continue;
			const report = (check: keyof PageChecks, message: string) => {
				const key = `${name}:${line}: ${message}`;
				if (!checks[check] || found.has(key)) return;
				const where = page.name === name ? "" : ` (in ${page.name})`;
				// A script may make an element that is missing.
				const isError = check !== "missing";
				found.set(key, { name, line, message: `${message}${where}`, isError });
			};
			if (stray !== null) report("nesting", strayed(element.tag, stray));
			if (stray?.how === "drops") continue;
			/** Whether an element is there where this one is: a script may clone no other `<template>`. */
			const isThere = (e: RenderedElement) =>
				e.template === undefined || e.template === template;
			const wrong = wrongInNames(
				element,
				(id, isKind) => {
					// One in a `<template>` may be cloned beside what another holds.
					const named = (byId.get(id) ?? []).filter(
						(e) => template !== undefined || isThere(e),
					);
					// One that always renders, or that no other element of the page can stand in for.
					return named.every(isKind)
						? named.find((e) => isThere(e) && (e.isCertain || page.isWhole))
						: undefined;
				},
				// A script may clone one that is in a `<template>`.
				(id) => page.isWhole && !byId.has(id),
			);
			for (const [check, message] of wrong) report(check, message);
		}
	}
	return [...found.values()];
}
