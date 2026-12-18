# Template specification

Exact rules for how starbind reads a `.astro` template and types its `Refs`. For an overview and usage, see [README.md](../README.md).

## Identifiers

Ids, as the browser reads them, become camelCase identifiers:

- Any character an identifier cannot hold, and `_`, separates words: `plan-type`, `plan_type` and `plan.type` are all `planType` (and so cannot be used together in one template).
- A character an identifier cannot start with, such as a digit, gets `_` before it (`2nd-step` → `_2ndStep`).
- An `id` must have at least one letter or digit.
- An `id` written in HTML (`id="…"`, `id=…`) has no `&`, which may start a character reference: write an id with `&` as an expression (`id={"a&b"}`), which Astro escapes, so the browser reads `a&b` (the reference `aB`).
- An `id` set at run time is named for its text, the values in it read as separators (`row-${item.id}` → `row`, `${a}-label` → `label`); with no letter or digit in its text, for its values (`${item.slug}` → `itemSlug`).

## Which elements are bound

An `id` is bound when it is on an element this template renders: written in HTML (`id="x"`, `id=x`), or as an expression ([Ids from expressions](#ids-from-expressions)). Attribute names are not case-sensitive (`ID="x"` is an `id`), and of two `id`s on an element the first is the one the browser keeps.

Not bound:

- An `id` that renders none: `id={}`, `id={null}`, `id={undefined}`, or a constant whose value is `null` or `undefined`.
- An `id` after a spread (`<div {...rest} id="x">`), where the spread may supply an earlier `id` that the browser keeps: write the `id` first.
- A component's `id` prop (`<Card id="x" />`), or an `id` on `<slot>` (`<slot is:inline>` is an element and is bound).
- Anything inside `<template>`, `<noscript>`, `<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, or `<plaintext>` (as HTML elements, not inside SVG or MathML), whose content the browser does not make elements.
- Anything inside an element, a component, or `<Fragment>` with `set:html` or `set:text`, which Astro renders in place of the children (a `<slot>` renders its own children either way).
- A `<style>` without `is:inline`, which Astro processes itself; the content of a `<script>` or `<style>`; and the frontmatter (except inside `is:raw`, below).

A `<script>` with an `id` is rendered as written (Astro processes only a `<script>` with no attribute but `src`), and so is a `<style is:inline>`: their `id`s are bound.

### `is:raw`

Markup inside an element with `is:raw`, which Astro renders as written, is read as the browser reads it: its elements with an `id`, `<script>` and `<style>` included, are bound as well.

### Ids from expressions

starbind evaluates what an `id={…}` renders at build time, as far as it can; Astro escapes the text, so the browser reads it as evaluated. What it cannot evaluate is left to run time ([Ids set at run time](#ids-set-at-run-time)). starbind evaluates:

- Literals, as the text Astro renders for them (`String(value)`): `"x"`, `1`, `true` → `true`, `/re/g` → `/re/g`, `1n` → `1`; template literals (`` `step-${"one"}` ``, `` `x-${null}` `` → `x-null`), `+` (two numbers add; with a string or an object, it joins their text; between other values it is left to run time, as they may add or throw), `( )`.
- `undefined`, unless a function or class around the element declares it.
- Constants: a name the frontmatter declares at its top level with `const`, or imports, whose value starbind evaluates in turn (`const PREFIX = "order"; const PLAN = PREFIX + "-plan";`).
- Readonly objects: the properties of an object literal written `as const`, and of the objects in it, read with `.key` or `["key"]` (`IDS.plan`, `IDS["plan-type"]`). An object without `as const` may be changed, so its properties are not read; nor are those of an object with a spread, a computed key or a getter. Of two values for one key, the last is the object's. `__proto__: …` (also `"__proto__": …`) sets the object's prototype, not a property of its own, so `.__proto__` and the properties it may give are left to run time; a shorthand `{ __proto__ }` is a property. Such an object renders `[object Object]`, unless it has a `toString`, `valueOf` or `__proto__` key, by which it may render anything: then it is left to run time.
- `as`, `satisfies` and `!` around any of these.

Imports are followed into the modules they name:

- Named imports (`import { PLAN, "plan-id" as PLAN_ID }`), default imports, and namespace imports (`import * as ids`), whose properties are read; a namespace itself has no `toString`, so it renders no text (`String` throws) and is left to run time.
- A module's constants are its top-level `const`s and imports, and its exports are `export const`, `export { a as b }`, `export { a } from`, `export * from` (all but `default`, after the module's own), `export * as ns from` and `export default`.
- A specifier is followed when it is a relative path (`./`, `../`), from the file that imports it, as Vite tries them: the file as written; for JavaScript, its TypeScript source (`.js` → `.ts`, then `.tsx`; `.mjs` → `.mts`; `.cjs` → `.cts`; `.jsx` → `.tsx`); then the file with `.mjs`, `.js`, `.mts`, `.ts`, `.jsx`, `.tsx`, then `.json` added. A directory's `index` file is not looked for.
- `astro dev` rereads a template's bindings when such a module is edited, or created where an import looked for it; a component's module that failed to load on a diagnostic is reloaded as well.

Not evaluated, so left to run time:

- Any other value: a prop, a `let`, a function call (`id={make()}`), an object without `as const`, a property not in its object.
- A name that a function or class around the element declares, which hides the frontmatter's: `{items.map((PLAN) => <p id={PLAN} />)}`. A function or class declares its name (a declaration's, also in the function around it), its parameters, and the variables, function and class declarations and `catch` parameters in it; not those of the functions and classes in it.
- Type-only imports and exports (`import type`, `{ type X }`, `export type`).
- A bare specifier, which names a package or an alias (`ids`, `@/ids`), and a module that cannot be read or parsed.

### Ids set at run time

An `id` with values only known at run time is a function of them: `ui.row(item.id)` finds the element whose id is `row-${item.id}`.

- The text starbind evaluates stays in the function. Each value it cannot evaluate is a parameter, typed `string | number`, and joins the id as its text (`String(value)`).
- In a template literal, each `${…}` is a value. `+` joins a value when a string is on its other side (`"row-" + item.id`); `+` between values that may both be numbers may add them, so the whole is one value (`1 + count`). Any other expression is one value.
- A parameter is named for its expression's words (`item.id` → `itemId`, `getId(item)` → `getId`, `item["kind"]` → `itemKind`), else `value`; a reserved word gets `Value` (`this.default` → `defaultValue`), and a repeated name a number (`a`, `a2`, `a3`).
- The function finds the element on each call, so it returns `T | null`; for an empty id, which no element has, `null`.

## Tag types and namespaces

Each tag is typed by your project's `lib.dom`, in the namespace the browser parses it in:

| Namespace | Looked up in                                                    | Fallback        |
| --------- | --------------------------------------------------------------- | --------------- |
| HTML      | `HTMLElementTagNameMap`, then `HTMLElementDeprecatedTagNameMap` | `HTMLElement`   |
| SVG       | `SVGElementTagNameMap`                                          | `SVGElement`    |
| MathML    | `MathMLElementTagNameMap`                                       | `MathMLElement` |

- In SVG, tag names get the case the browser gives them (`<clippath>` is `clipPath`).
- A custom element is typed by what you declare for it in `HTMLElementTagNameMap`.
- HTML again where the browser parses HTML:
  - Inside SVG's `<foreignObject>`, `<desc>` and `<title>`.
  - Inside MathML's `<mi>`, `<mo>`, `<mn>`, `<ms>` and `<mtext>` (but `<mglyph>` and `<malignmark>`, which stay MathML).
  - Inside MathML's `<annotation-xml encoding="text/html">` (or `application/xhtml+xml`).
- An HTML breakout tag inside SVG or MathML (`<p>`, `<span>`, `<div>`, `<font>` with `color`, `face` or `size`, and the like) closes the SVG and MathML elements it is in, up to one whose content is HTML. Where such a tag may or may not render (`{a && <p />}`), the elements after it are typed by both namespaces.
- Consequently, `<a>` is `HTMLAnchorElement` in HTML and `SVGAElement` inside `<svg>`.

## Required and nullable references

- **Required** (looked up once when `bind(root)` runs; throws if missing): when the element is always rendered — in the markup, as the whole of a `{…}` (`{<p id="x" />}`), or in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}` is `HTMLInputElement | HTMLTextAreaElement`), even if it also appears elsewhere where it may not. `<Fragment>` always renders its children.
- **Nullable** (looked up on every access via a live getter; `T | null`): when the element may be absent — in any other expression (`{a && …}`, `{a ?? …}`, a function, a variable), among a component's children (the component renders them only through a `<slot>`), in a component's props (`<Layout sidebar={<nav id="side-nav" />} />`, which the component renders where and if it chooses), or in a `<slot>`'s fallback content.
- **Live getters.** An element rendered after `bind` is found on access, and no reference to a removed one is kept.
- **Functions** (looked up on each call; `T | null`): an id set at run time ([Ids set at run time](#ids-set-at-run-time)).

## Unions and repeated ids

- An element bound in several places with different tags is typed by the union of their interfaces.
- An id set at run time is the same id wherever its text and values fall in the same places (`row-${a}` and `row-${b}`): one function, named for the values of the first.
- A function is typed by every element whose id its values may make, since `bind` finds the first: `row-${id}` by the element of `id="row-head"` as well, and `${slug}` by every element of the template. An id known at build time is typed by its own elements only.
- An `id` is one reference however many times it renders (twice in the template, or inside `.map`): it is typed by all its elements, and `bind` finds the first. To reach elements that render many times, give the element that holds them an `id`, and reach them through it (`ui.photoCards.children`), or give each its own id from its item, set at run time (``id={`photo-${photo.id}`}`` → `ui.photo(photoId)`).
