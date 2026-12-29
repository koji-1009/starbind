// The integration that checks the HTML of each page with the components it renders. starbind renders
// the templates, and hands it the elements.

import type { AstroIntegration } from "astro";
import {
	misreferenced,
	PAGE_RECEIVER,
	type ReferenceChecks,
	type RenderedPage,
} from "./page.ts";
import { reporter } from "./reporter.ts";

/** What it reports: each is on unless it is `false`. */
export interface StarbindpageOptions {
	/** What it finds of elements that name others by an id, all of it or each. */
	references?: boolean | Partial<ReferenceChecks>;
}

export function starbindpage({
	references = true,
}: StarbindpageOptions = {}): AstroIntegration {
	const all = references !== false;
	const {
		buttonType = all,
		target = all,
		command = all,
	} = typeof references === "object" ? references : {};
	return reporter<RenderedPage>({
		name: "starbindpage",
		plugin: PAGE_RECEIVER,
		problems: (pages) => misreferenced(pages, { buttonType, target, command }),
	});
}
