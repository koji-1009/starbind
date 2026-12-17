# Template specification

Exact rules for how starbind reads a `.astro` template and types its `Refs`. For an overview and usage, see [README.md](../README.md).

## Identifiers

Ids, as the browser reads them, become camelCase identifiers:

- Any character an identifier cannot hold, and `_`, separates words: `plan-type`, `plan_type` and `plan.type` are all `planType` (and so cannot be used together in one template).
- A character an identifier cannot start with, such as a digit, gets `_` before it (`2nd-step` → `_2ndStep`).
- An `id` must have at least one letter or digit.
- An `id` written in HTML (`id="…"`, `id=…`) has no `&`, which may start a character reference: write an id with `&` as `id={"a&b"}`, which Astro escapes, so the browser reads `a&b` (the reference `aB`).

## Which elements are bound

An `id` is bound when it is a static string — `id="x"`, `id=x` or `id={"x"}` — on an element this template renders. Attribute names are not case-sensitive (`ID="x"` is an `id`), and of two `id`s on an element the first is the one the browser keeps.

Not bound:

- An `id` set at run time: `id={name}`, or after a spread (`<div {...rest} id="x">`, where the spread may supply an earlier `id` that the browser keeps: write the `id` first).
- A component's `id` prop (`<Card id="x" />`), or an `id` on `<slot>` (`<slot is:inline>` is an element and is bound).
- Anything inside `<template>`, `<noscript>`, `<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, or `<plaintext>` (as HTML elements, not inside SVG or MathML), whose content the browser does not make elements.
- Anything inside an element, a component, or `<Fragment>` with `set:html` or `set:text`, which Astro renders in place of the children (a `<slot>` renders its own children either way).
- A `<style>` without `is:inline`, which Astro processes itself; the content of a `<script>` or `<style>`; and the frontmatter (except inside `is:raw`, below).

A `<script>` with an `id` is rendered as written (Astro processes only a `<script>` with no attribute but `src`), and so is a `<style is:inline>`: their `id`s are bound.

### `is:raw`

Markup inside an element with `is:raw`, which Astro renders as written, is read as the browser reads it: its elements with an `id`, `<script>` and `<style>` included, are bound as well.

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

## Unions and repeated ids

- An element bound in several places with different tags is typed by the union of their interfaces.
- An `id` is one reference however many times it renders (twice in the template, or inside `.map`): it is typed by all its elements, and `bind` finds the first. To reach elements that render many times, give the element that holds them an `id`, and reach them through it (`ui.photoCards.children`).
