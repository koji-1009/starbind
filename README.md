# starbind

Typed references to the elements of an Astro component, generated from its template.

starbind is an Astro integration. For each `.astro` file under `srcDir`, it reads the elements of the template that have an `id`, and generates:

- a module, `starbind:<path>`, whose `bind(root)` hands the component's client script those elements, looked up in `root`, `root` included;
- its TypeScript declaration, which types each reference by the element's tag and by whether the template always renders it or may leave it out.

## Quick start

```sh
pnpm add starbind
```

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import starbind from "starbind";

export default defineConfig({
	integrations: [starbind()],
});
```

```astro
---
// src/components/OrderForm.astro
const { showPromo = false, photos } = Astro.props;
---
<form>
	{showPromo && <div id="promo-banner">Campaign</div>}
	<select id="plan-type">…</select>
	<ul id="photo-cards">{photos.map((p) => <li>{p.label}</li>)}</ul>
	<output id="selected-count">0</output>
</form>

<script>
	import { bind } from "starbind:components/OrderForm";

	const ui = bind(document);
	ui.planType.addEventListener("change", () => {
		ui.selectedCount.value = ui.planType.value; // HTMLOutputElement, HTMLSelectElement
	});
	ui.photoCards.hidden = ui.photoCards.children.length === 0; // HTMLUListElement
	ui.promoBanner?.remove(); // HTMLDivElement | null
</script>
```

`src/components/OrderForm.astro` is the module `starbind:components/OrderForm`: the path under `srcDir`, without `.astro`. The integration takes no options.

The declarations are written to `.astro/integrations/starbind/types.d.ts` whenever Astro loads its config (`astro dev`, `astro build`, `astro check`, `astro sync`), and `astro dev` rewrites them when a `.astro` file is edited, added or removed. Astro references the file from `.astro/types.d.ts`, which Astro's tsconfigs include:

```json
{
	"extends": "astro/tsconfigs/strict"
}
```

Run `astro sync` once after installing, or after a checkout, so that the editor sees the types before the dev server has run.

## The template is the binding

As View Binding does on Android, starbind takes element lookups out of the script and derives them from the markup:

- The script holds no selector and no cast: `ui.planType` is this component's `<select id="plan-type">`, typed `HTMLSelectElement`.
- The template is the one place that says an element's tag and whether it is there; the types follow it. Change `<input>` to `<textarea>`, or wrap an element in `{cond && …}`, and `astro check` flags each line of script that no longer fits.
- `bind(root)` looks only in the `root` it is given, `root` included, as View Binding binds the view it is given.

A script works with its own component's elements. Looking into a parent's or a child's markup is the habit starbind replaces, not one it supports: when components need to share an element, one hands the reference to the other in code, typed by the `Refs` of the component that owns it ([Using the types elsewhere](#using-the-types-elsewhere)).

## References

| Markup                                        | Type in `Refs`                            | Looked up                                      |
| --------------------------------------------- | ----------------------------------------- | ---------------------------------------------- |
| `<select id="plan-type">` outside any `{…}`   | `readonly planType: HTMLSelectElement`    | once, when `bind(root)` runs; missing → throws |
| `{cond && <div id="banner" />}` (conditional) | `readonly banner: HTMLDivElement \| null` | on every access (getter)                       |

- Ids, as the browser reads them, become camelCase identifiers: any character an identifier cannot hold, and `_`, separates words, so `plan-type`, `plan_type` and `plan.type` are all `planType` (and so cannot be used together); a character an identifier cannot start with, such as a digit, gets `_` before it (`2nd-step` → `_2ndStep`).
- An `id` is bound when it is a static string, `id="x"`, `id=x` or `id={"x"}`, on an element this template renders. Attribute names are not case-sensitive (`ID="x"` is an `id`), and of two `id`s on an element the first is the one the browser keeps. Not bound: an `id` set at run time (`id={name}`, or after a spread, `<div {...rest} id="x">`, whose `id` the browser keeps: write the `id` first), a component's `id` prop, or an `id` on `<slot>` (`<slot is:inline>` is an element) or inside `<template>`, `<noscript>`, `<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, `<plaintext>` (as HTML elements, not inside SVG or MathML), whose content the browser does not make elements; or inside an element, a component or `<Fragment>` with `set:html` or `set:text`, which Astro renders in place of the children (a `<slot>` renders its own children either way).
- Markup inside an element with `is:raw`, which Astro renders as written, is read as the browser reads it: its elements with an `id`, `<script>` and `<style>` included, are bound as well.
- An `id` written in HTML (`id="…"`, `id=…`) has no `&`, which may start a character reference: write an id with `&` as `id={"a&b"}`, which Astro escapes, so the browser reads `a&b` (the reference `aB`). An `id` must have a letter or digit.
- A tag is typed by your project's lib.dom, in the namespace the browser parses it in: in HTML by `HTMLElementTagNameMap`, then `HTMLElementDeprecatedTagNameMap`, else `HTMLElement`; inside `<svg>` by `SVGElementTagNameMap`, else `SVGElement`, with the case the browser gives SVG tag names (`<clippath>` is `clipPath`); inside `<math>` by `MathMLElementTagNameMap`, else `MathMLElement`. HTML again where the browser parses HTML: inside SVG's `<foreignObject>`, `<desc>` and `<title>`, MathML's `<mi>`, `<mo>`, `<mn>`, `<ms>` and `<mtext>` (but `<mglyph>` and `<malignmark>`, which stay MathML), and `<annotation-xml encoding="text/html">` (or `application/xhtml+xml`); and after an HTML tag that ends SVG or MathML (`<p>`, `<span>`, `<div>` and the like), which closes the SVG and MathML elements it is in, up to one whose content is HTML. Where such a tag may or may not render (`{a && <p />}`), the elements after it are typed by both namespaces. So `<a>` is `HTMLAnchorElement`, and `SVGAElement` inside `<svg>`. A custom element is typed by what you declare for it in `HTMLElementTagNameMap`.
- An element bound in several places with different tags is typed by the union of their interfaces.
- An element with an `id` is required when it is always rendered: in the markup, as the whole of a `{…}` (`{<p id="x" />}`), or in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}` is `HTMLInputElement | HTMLTextAreaElement`), even if it also appears elsewhere where it may not. It is nullable when it may be absent: in any other expression (`{a && …}`, `{a ?? …}`, a function, a variable), among a component's children (the component renders them only through a `<slot>`), in a component's props (`<Layout sidebar={<nav id="side-nav" />} />`, which the component renders where and if it chooses), or in a `<slot>`'s fallback content. `<Fragment>` always renders its children.
- An `id` is one reference however many times it renders (twice in the template, or inside `.map`): it is typed by all its elements, and `bind` finds the first. To reach elements that render many times, give the element that holds them an `id`, and reach them through it (`ui.photoCards.children`).
- Getters are live: an element rendered after `bind` is found, and no reference to a removed one is kept.
- `<script>` and `<style>`, which Astro processes itself, and the frontmatter are not read (but see `is:raw` above).

## `bind`

```ts
bind(root: ParentNode): Refs;
```

`bind` looks up the template's elements in `root`, an element or `document`, `root` included: the required ones when it runs, the others on each access. So a component rendered more than once binds each of its copies through its outermost element, `id` or not.

With `<ClientRouter />`, a component's script runs only once, and each navigation swaps in new elements. Call `bind` in an `astro:page-load` listener, which fires on the first load and after each navigation, so that the references are the current page's:

```astro
<script>
	import { bind } from "starbind:components/OrderForm";

	document.addEventListener("astro:page-load", () => {
		const ui = bind(document);
		ui.planType.addEventListener("change", () => { … });
	});
</script>
```

The listener stays after a navigation to a page without the component, where `bind` throws for a missing required element. starbind gives no way to tell whether the current page renders a component: with `<ClientRouter />`, guard the call yourself.

## Using the types elsewhere

```ts
import type { Refs } from "starbind:components/OrderForm";

export class OrderFormController {
	constructor(private readonly ui: Refs) {}
}
```

## Diagnostics

Each diagnostic names its file and line (`src/components/OrderForm.astro:3: …`). They fail the build. In `astro dev` they never stop the server from starting: they are logged, and importing the module of a component with one fails, which shows it in the browser. Each one is a template whose types would not match what it renders:

- an `id` with no letter or digit;
- an `id` written in HTML with `&` (`id="a&amp;b"`): write it as `id={"…"}`;
- two ids that become the same identifier (`plan-type` and `plan_type`).

A template the Astro compiler cannot parse is Astro's to report.

## Not supported

- Reaching another component's elements: a parent's, or those a child renders. Share an element by passing its reference in code.
- Checking how pages combine components: which components a page renders, how many times, or what goes into which slot.
- Files other than `.astro` under `srcDir`: framework components (`.jsx`, `.vue`, `.svelte`, …), Markdown and MDX.
- Names computed at run time: `id={name}`.
- Following `<ClientRouter />` navigations: `bind` has to be called again for each page, and only on pages that render the component (see [`bind`](#bind)).
- Events, state and rendering: starbind changes neither the template nor the HTML it renders.

## What ships to the browser

Only the generated modules: each is its `bind`, which imports nothing. Parsing templates (`@astrojs/compiler-rs`) happens at build time and is not bundled.

## Requirements

- Astro 7 (`peerDependencies: { "astro": "^7.0.0" }`).
- The Node version Astro 7 requires. ES modules only.

## License

MIT
