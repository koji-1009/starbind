# starbind

Typed references to the elements of an Astro component, generated from its template.

In a component's `<script>`, `document.querySelector<HTMLSelectElement>("#plan-type")!` repeats three things the markup already says — the id, the tag's type, and that the element is always there — and goes stale silently when any of them changes.

starbind is an Astro integration that derives those lookups from the template instead. For each `.astro` file under `srcDir`, it reads the elements with an `id` and generates:

- a module, `starbind:<path>`, whose `bind(root)` hands the script those elements, looked up in `root`, `root` included;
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

The declarations are written to `.astro/integrations/starbind/bindings.d.ts` whenever Astro starts Vite (`astro dev`, `astro build`, `astro check`, `astro sync`), as imports are found with Vite's resolution, and `astro dev` rewrites them when a `.astro` file is edited, added or removed, a module whose constants its ids use is edited, or a file is created. starbind injects `.astro/integrations/starbind/types.d.ts`, which references that file, and Astro references it from `.astro/types.d.ts`, which Astro's tsconfigs include:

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

| Markup                                           | Type in `Refs`                                                      | Looked up                                      |
| ------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------- |
| `<select id="plan-type">` outside any `{…}`      | `readonly planType: HTMLSelectElement`                              | once, when `bind(root)` runs; missing → throws |
| `{cond && <div id="banner" />}` (conditional)    | `readonly banner: HTMLDivElement \| null`                           | on every access (getter)                       |
| ``<li id={`row-${item.id}`}>`` (set at run time) | `readonly row: (itemId: string \| number) => HTMLLIElement \| null` | on every call                                  |

- **Names.** Ids become camelCase identifiers (`plan-type` → `planType`, `2nd-step` → `_2ndStep`).
- **Types.** Each tag is typed by your project's `lib.dom` (HTML, SVG, MathML, and custom elements declared in `HTMLElementTagNameMap`). An `id` bound on different tags is typed by the union of their interfaces.
- **Required vs. nullable.** An element is required when the template always renders it — in the markup, or in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}`). It is nullable anywhere it may be absent (`{a && …}`, a component's children or props, a `<slot>`'s fallback). Conditional getters are live: elements rendered after `bind` are found, and removed ones are not kept.
- **Repeated elements.** An `id` rendered many times (such as inside `.map`) is still one reference, and `bind` finds the first. To reach repeated items, put the `id` on the element that holds them (`ui.photoCards.children`), or give each its own from its item (``id={`photo-${photo.id}`}``, [ids set at run time](#references)).
- **Ids from constants.** An `id={…}` that starbind can evaluate at build time is bound as if written as text: literals joined with template literals or `+`, rendered as Astro renders them (`String(value)`), the frontmatter's top-level `const`s, and constants imported from modules, found as Vite finds them (relative paths, aliases, packages), including the properties of objects written `as const`. Ids kept in one module stay apart across components:

  ```ts
  // src/components/ids.ts
  export const ORDER_IDS = { planType: "order-plan-type" } as const;
  ```

  ```astro
  ---
  import { ORDER_IDS } from "./ids";
  ---
  <select id={ORDER_IDS.planType}>…</select> <!-- ui.orderPlanType: HTMLSelectElement -->
  ```

- **Ids set at run time.** What starbind cannot evaluate (a prop, a `.map` item) is left to run time: the reference is a function of those values, which finds the element whose id they make, on each call. It is named for the id's text, else for its values (`id={item.slug}` → `ui.itemSlug(itemSlug)`), and its parameters for their expressions. Since `bind` finds the first element with an id, a function is typed by every element whose id its values may make:

  ```astro
  <div id="photo-cards">
  	{photos.map((photo) => <button id={`photo-${photo.id}`}>…</button>)}
  </div>
  <!-- ui.photo(photoId): HTMLButtonElement | HTMLDivElement | null, as `photo-${photoId}` may be "photo-cards" -->
  ```

For the full rules — static `id` forms, the expressions starbind evaluates and what it leaves to run time, character references, inert elements, `<script>` and `<style>`, Astro directives (`set:html`, `set:text`, `is:raw`), and SVG / MathML namespaces — see [docs/specification.md](https://github.com/koji-1009/starbind/blob/main/docs/specification.md).

## `bind`

```ts
bind(root: ParentNode): Refs;
```

`bind` looks up the template's elements in `root`, an element or `document`, `root` included: the required ones when it runs, the others on each access or call. So a component rendered more than once binds each of its copies through its outermost element, `id` or not.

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

Each diagnostic names its file and line (`src/components/OrderForm.astro:3: …`). They fail the build. In `astro dev` they never stop the server from starting: they are logged, and importing the module of a component with one fails, which shows it in the browser. Each one is a template whose types would not match what it renders, or a template or page that renders an id twice for certain:

- an `id` with no letter or digit;
- an `id` written in HTML with `&` (`id="a&amp;b"`): write it as `id={"…"}`;
- two ids that become the same identifier (`plan-type` and `plan_type`, or `row` and `` `row-${id}` ``);
- an id known at build time that every render of the template renders twice (`<p id="x"></p><b id="x"></b>`): HTML requires an id to be unique. Only what the template decides is checked; an id that may repeat depending on run time (in one branch of a ternary, in `{a && …}` or `.map`, set from a value, or in elements that scripts or other components add) is not, nor are elements the browser may drop or merge depending on where the component is placed (`<form>`, `<select>`, `<tr>`, `<body>`, …);
- an id known at build time that a page always renders twice through the components it renders: a layout's own element and one in the markup the page passes to its slot, or a component placed twice (`<Card /><Card />`). Every page is checked, those integrations add included. A component counts when the page, or a component it renders, always renders it, and is found as Vite finds it: by relative path, alias or package, and through modules that re-export it (`<UI.Card />`). What it renders is counted as above, and the markup passed to a slot counts each time the component always renders that `<slot>`, its own repeated ids included (`<Layout><h1 id="x" /><h2 id="x" /></Layout>`); a slot named at run time (`slot={name}`, `<slot name={name} />`) may be any, so what it renders is not counted. A template outside srcDir, which has no check of its own, has its own repeated ids counted here. In `astro dev` the pages are checked again as files change.

A template the Astro compiler cannot parse is Astro's to report.

## Not supported

- Reaching another component's elements: a parent's, or those a child renders. Share an element by passing its reference in code.
- Checking how pages combine components beyond ids rendered twice for certain: components chosen at run time or rendered by a framework, and ids that only some renders repeat.
- Files other than `.astro` under `srcDir`: framework components (`.jsx`, `.vue`, `.svelte`, …), Markdown and MDX.
- Following `<ClientRouter />` navigations: `bind` has to be called again for each page, and only on pages that render the component (see [`bind`](#bind)).
- Events, state and rendering: starbind changes neither the template nor the HTML it renders.

## What ships to the browser

Only the generated modules: each is its `bind`, which imports nothing. Parsing templates (`@astrojs/compiler-rs`) happens at build time and is not bundled.

## Requirements

- Astro 7 (`peerDependencies: { "astro": "^7.0.0" }`).
- The Node version Astro 7 requires. ES modules only.

## License

MIT
