// Tag names → the DOM interface a binding is typed as, and binding names → identifiers.

/** The namespace an element is parsed in: `<svg>` and `<math>` switch it, `<foreignObject>` switches back. */
export type Namespace = "html" | "svg" | "mathml";

/** lib.dom's tag name maps for each namespace, in the order a tag is looked up, and the fallback. */
const TAG_TYPES: Record<Namespace, { maps: string[]; otherwise: string }> = {
	html: {
		maps: ["HTMLElementTagNameMap", "HTMLElementDeprecatedTagNameMap"],
		otherwise: "HTMLElement",
	},
	svg: { maps: ["SVGElementTagNameMap"], otherwise: "SVGElement" },
	mathml: { maps: ["MathMLElementTagNameMap"], otherwise: "MathMLElement" },
};

/**
 * The DOM interface, as TypeScript source, of an element with this tag name in this
 * namespace: the type the project's lib.dom maps it to, custom elements declared in
 * `HTMLElementTagNameMap` included, else the namespace's base interface. So `<a>` is an
 * HTMLAnchorElement, and an SVGAElement inside `<svg>`.
 */
export function resolveDomType(tagName: string, namespace: Namespace): string {
	const tag = JSON.stringify(tagName);
	const { maps, otherwise } = TAG_TYPES[namespace];
	// `M extends { tag: infer E }`, not `tag extends keyof M ? M[tag]`: without a type
	// parameter TypeScript does not narrow the key, and rejects `M[tag]`.
	const lookup = maps.reduceRight(
		(rest, map) => `${map} extends { ${tag}: infer E } ? E : ${rest}`,
		otherwise,
	);
	return `(${lookup})`;
}

/**
 * `kebab-case`, `snake_case` or any other separators → `camelCase`: a character an
 * identifier cannot hold, or `_` or `$`, separates words. `_` before a character an
 * identifier cannot start with, such as a digit; empty when no letter or digit is left.
 */
export function toCamelCaseIdentifier(raw: string): string {
	const camel = raw
		.split(/[^\p{ID_Continue}]|_/u)
		.filter((word) => word !== "")
		.map((word, i) =>
			i === 0 ? word : word.charAt(0).toUpperCase() + word.slice(1),
		)
		.join("");
	if (!/[\p{L}\p{N}]/u.test(camel)) return "";
	return /^\p{ID_Start}/u.test(camel) ? camel : `_${camel}`;
}
