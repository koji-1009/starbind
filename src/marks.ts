// The marks in rendered HTML: where what renders comes from, and what is not known of it.

/** A mark in rendered HTML: a kind, and the number of what it is in a table. */
export const MARK = /\uE000([a-zA-Z])(\d*)\uE001/g;
export const mark = (kind: string, n: number | "" = "") =>
	`\uE000${kind}${n}\uE001`;
/**
 * Why what is in a region may not render: a `{…}` whose value or tests are not known, a frontmatter
 * that may return, a component it is passed to, or a `<slot>` whose fallback it is.
 */
export const ABSENCES = [
	"expression",
	"return",
	"component",
	"fallback",
] as const;
export type Absence = (typeof ABSENCES)[number];
/** The mark that starts a region that may not render (`m`), a fork (`f`) or a component (`k`). */
export const absent = (kind: "m" | "f" | "k", why: Absence) =>
	mark(kind, ABSENCES.indexOf(why));
/** Whether some of a rendered HTML is not known. */
export const hasUnknown = (html: string) => html.includes(mark("x"));
/** A value not known in an id's text, which a binding's function is passed: its piece. */
export const PARAM = /\uE000p(\d+)\uE001/;
export const BARE_PARAM = new RegExp(`^${PARAM.source}$`);
/** Whether a value is text with a value not known in it. */
export const hasParam = (x: unknown) =>
	typeof x === "string" && x.includes("\uE000p");
/**
 * The key each spread whose properties are not known gives, which renders as an attribute: an
 * object keeps its keys in the order they are set, so those set after it are known.
 */
export const SPREAD = "\uE000s";
/** The key each slot named by what is not known gives. */
export const UNNAMED = "\uE000n";
/** Text not known, which Astro escapes. */
export const TEXT = mark("t");
