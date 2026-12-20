# starbind

Typed references to the elements of an Astro component, generated from its template.

In a component's `<script>`, `document.querySelector<HTMLSelectElement>("#plan-type")!` repeats three things the markup already says — the id, the tag's type, and that the element is always there — and goes stale silently when any of them changes.

starbind is an Astro integration that derives those lookups from the template instead. For each `.astro` file under `srcDir`, it reads the elements with an `id` and generates:

- a module, `starbind:<path>`, whose `bind(root)` hands the script those elements, looked up in `root`, `root` included, and whose `bindAll(root)` hands it those of each copy of the component in `root`;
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
	<output id="selected-count">0</output>
	<ul id="photo-cards">{photos.map((p) => <li>{p.label}</li>)}</ul>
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

The declarations are written to `.astro/integrations/starbind/bindings.d.ts` whenever Astro starts Vite (`astro dev`, `astro build`, `astro check`, `astro sync`), as imports are found with Vite's resolution, and `astro dev` rewrites them when a `.astro` file is edited, added or removed, or a module a template imports is edited. A component whose import finds no file is Astro's to report: it binds nothing until the file is created and the component is edited again. starbind injects `.astro/integrations/starbind/types.d.ts`, which references that file, and Astro references it from `.astro/types.d.ts`, which Astro's tsconfigs include:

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

## Build-time constants

starbind evaluates every expression the build decides, and leaves to run time only what it does not. A **build-time constant** is an expression whose value the source and the build alone decide, as JavaScript would compute it:

- the source: literals, the frontmatter's `const`s, what the modules it imports export (found as Vite finds them: relative paths, aliases, packages; an `.astro` module's `export const`s; a JSON module's keys, as Vite exports them), objects and arrays written `as const` (or `<const>`), `enum`s, `namespace`s, the `static readonly` properties of classes, and the standard library, called or constructed, but what does not return the same for the same arguments (`Math.random`, what reads the locale, `Date`, `Intl`), and what changes what it is passed (`push`, `Object.assign`, a global regular expression's `test`) only on a value made where it is called (`[1, 2].push(3)`, not `LIST.push(3)`): `String`, `Math.max`, `JSON.stringify`, `"a".toUpperCase()`, `[…].join()`, `"abc".match(/b/).index`, `new URL(…).pathname`, `new Map(…).get(k)`, …;
- the build: `import.meta.env` as the server reads it (`MODE`, `DEV`, `PROD`, `SSR`, `BASE_URL`, `SITE`, the variables of the env files and of the process), `Astro.site` and `Astro.generator`, from Astro's config as every integration leaves it;
- the frame: where a template renders, the props and slots it is passed (`Astro.props`, `Astro.slots.has(name)`), and the route that renders its page (`Astro.routePattern`, `Astro.isPrerendered`, `Astro.params` of a route with no parameter);
- operators on these, as JavaScript evaluates them: arithmetic, comparisons, `!`, `typeof`, `?:`, `&&`, `||`, `??`, `?.`, `new`, template literals, destructuring with defaults.

What is not decided is left to run time: a call of the template's own functions (`make()`), a `let`, an object that may change (one not written `as const`, bound to a name), what depends on the request (`Astro.url`), and anything that throws.

- **Types are per file.** A component's `Refs` hold for every page it renders in, so they cannot know the props a page passes: what is made of props is left to run time there (`{Astro.props.open && <dialog id="dlg" />}` is nullable). The page check knows them ([Diagnostics](#diagnostics)).
- **Each start has its env.** `astro dev` and `astro build` may type a component differently: `{import.meta.env.DEV && <p id="debug" />}` is required in dev, and never renders in a build.

## References

| Markup                                           | Type in `Refs`                                                      | Looked up                                      |
| ------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------- |
| `<select id="plan-type">` outside any `{…}`      | `readonly planType: HTMLSelectElement`                              | once, when `bind(root)` runs; missing → throws |
| `{cond && <div id="banner" />}` (conditional)    | `readonly banner: HTMLDivElement \| null`                           | on every access (getter)                       |
| ``<li id={`row-${item.id}`}>`` (set at run time) | `readonly row: (itemId: string \| number) => HTMLLIElement \| null` | on every call                                  |

- **Names.** Ids become camelCase identifiers (`plan-type` → `planType`, `2nd-step` → `_2ndStep`).
- **Types.** Each tag is typed by your project's `lib.dom` (HTML, SVG, MathML, and custom elements declared in `HTMLElementTagNameMap`). An `id` bound on different tags is typed by the union of their interfaces.
- **Required vs. nullable.** An element is required when the template always renders it — in the markup, or in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}`) — and no HTML the build does not decide renders before it. It is nullable anywhere it may be absent (`{a && …}`, a component's children or props, a `<slot>`'s fallback). HTML the build does not decide — what a `{…}` renders whose value is not a [build-time constant](#build-time-constants) (`{content}`, `{photos.map(…)}`), `set:html` of such a value, a `<slot>`, a component — may leave a comment, a `<textarea>` or an `<svg>` open: every element after it is nullable, typed in each namespace the browser may make it in (`HTMLButtonElement | SVGElement | MathMLElement`), so put the elements a script needs before it, as `<output id="selected-count">` above. A condition that is a build-time constant (`const SHOW = true;` and `{SHOW && …}`, `{import.meta.env.PROD ? … : …}`), wherever it is, renders its content as if written alone, or never: content that never renders is not bound. A frontmatter `return` ends the component before its template, which Astro then does not render: where it returns for certain, nothing is bound; where it may (`if (!user) return Astro.redirect("/login");`), every element is nullable. Conditional getters are live: elements rendered after `bind` are found, and removed ones are not kept.
- **Repeated elements.** An `id` rendered many times (such as inside `.map`) is still one reference, and `bind` finds the first. To reach repeated items, put the `id` on the element that holds them (`ui.photoCards.children`), or give each its own from its item (``id={`photo-${photo.id}`}``, [ids set at run time](#references)).
- **Ids from build-time constants.** An `id={…}` that is a [build-time constant](#build-time-constants) is bound as if written as text, rendered as Astro renders it (`String(value)`); `null` and `undefined` render none. Ids kept in one module stay apart across components:

  ```ts
  // src/components/ids.ts
  export const ORDER_IDS = { planType: "order-plan-type" } as const;
  export class Ids {
  	static readonly toast = "toast";
  }
  ```

  ```astro
  ---
  import { ORDER_IDS } from "./ids";
  ---
  <select id={ORDER_IDS.planType}>…</select> <!-- ui.orderPlanType: HTMLSelectElement -->
  ```

- **Ids set at run time.** What is not a build-time constant (a `.map` item; a prop, in a component's own types, which hold for every page it renders in) is left to run time: the reference is a function of those values, which finds the element whose id they make, on each call. It is named for the id's text, else for its values (`id={item.slug}` → `ui.itemSlug(itemSlug)`), and its parameters for their expressions. Since `bind` finds the first element with an id, a function is typed by every element whose id its values may make:

  ```astro
  <div id="photo-cards">
  	{photos.map((photo) => <button id={`photo-${photo.id}`}>…</button>)}
  </div>
  <!-- ui.photo(photoId): HTMLButtonElement | SVGElement | MathMLElement | HTMLDivElement | null, as `photo-${photoId}` may be "photo-cards" -->
  ```

For the full rules — build-time constants and what is left to run time, static `id` forms, character references, inert elements, `<script>` and `<style>`, Astro directives (`set:html`, `set:text`, `is:raw`), and SVG / MathML namespaces — see [docs/specification.md](https://github.com/koji-1009/starbind/blob/main/docs/specification.md).

## `bind`

```ts
bind(root: ParentNode): Refs;
```

`bind` looks up the template's elements in `root`, an element or `document`, `root` included: the required ones when it runs, the others on each access or call. A component rendered more than once on a page binds each of its copies with [`bindAll`](#bindall).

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

The listener stays after a navigation to a page without the component, where `bind` throws for a missing required element: guard the call yourself, or call `bindAll`, which finds no copy there.

## `bindAll`

```ts
bindAll(root: ParentNode): CopyRefs[];
```

A component rendered more than once on a page cannot write its ids as text: an id must be unique, and the page check reports one rendered twice ([Diagnostics](#diagnostics)). It makes them of its props instead, and `bind` makes each reference a function of them, which the script, run once for every copy, does not have. `bindAll` finds each copy of the component in `root`, `root` included, and binds its elements:

```astro
---
// src/components/Counter.astro
const { id, label } = Astro.props;
---
<div class="counter">
	<output id={`${id}-value`}>0</output>
	<button type="button" id={`${id}-increment`}>{label}</button>
</div>

<script>
	import { bindAll } from "starbind:components/Counter";

	for (const ui of bindAll(document)) {
		ui.increment.addEventListener("click", () => { // HTMLButtonElement
			ui.value.value = String(Number(ui.value.value) + 1); // HTMLOutputElement
		});
	}
</script>
```

- **Found by its ids.** A copy is found by the template's first [required](#references) element whose id has values (`<output id={`${id}-value`}>`): each element in `root` of its tag whose id its text and values may make is a copy, its values the copy's, if every other required element with an id made of those values, or of none, is there with its tag. Values next to each other in one id (`` `${a}-${b}` ``) are split the first way, earlier values shortest, that the other elements accept. With no required element with values, there is one copy where those without are; with no required element at all, `bindAll` finds none and is typed `[]`.
- **The copy's values.** Another id has a value of the copy where it writes the same expression: a name the frontmatter declares with `const` or imports, or `Astro`, and properties of it (`id`, `Astro.props.id`, `props.id`). A `let`, a call, and a name a function around the id declares (a `.map` item) may be other values.
- **References.** In `CopyRefs`, a reference whose id is made of the copy's values, or of none, is an element: required where an element of it is required, else a live getter. One with other values stays a function of those: ``id={`${id}-row-${item.id}`}`` is `ui.row(itemId)`.
- **Ids of its own.** Elements of another component with those tags and ids are taken for a copy as well: give the ids text of the component's own (``id={`counter-${id}-value`}``).
- `bindAll` throws for no missing element: where the component is not rendered, it finds no copy.

## Using the types elsewhere

```ts
import type { Refs } from "starbind:components/OrderForm";

export class OrderFormController {
	constructor(private readonly ui: Refs) {}
}
```

`CopyRefs` types each copy `bindAll` finds, as `Refs` types what `bind` gives.

## Diagnostics

Each diagnostic names its file and line (`src/components/OrderForm.astro:3: …`). They fail the build. In `astro dev` they never stop the server from starting: they are logged, and a script's import of the module of a component with one fails, which shows it in the browser. Code the server runs (a frontmatter, a module it imports), which starbind runs to read the templates, imports the module as last read, and never fails on one. Each one is a template whose types would not match what it renders, or a template or page that renders an id twice for certain:

- an `id` with no letter or digit;
- an `id` written in HTML with `&` (`id="a&amp;b"`): write it as `id={"…"}`;
- two ids that become the same identifier (`plan-type` and `plan_type`, or `row` and `` `row-${id}` ``);
- an id that is a build-time constant and that every render of the template renders twice for certain (`<p id="x"></p><b id="x"></b>`): HTML requires an id to be unique. Content whose condition is a build-time constant counts on the side it renders, and an id both branches of a ternary render counts once. An id that may repeat depending on run time (in one branch of a ternary or in `{a && …}` whose test is not a build-time constant, in `.map`, after HTML the build does not decide, set from a value, or in elements that scripts or other components add) is not checked, nor are elements the browser may drop or merge depending on where the component is placed (`<form>`, `<select>`, `<tr>`, `<body>`, …), unless what the template opens around them keeps them (`<tr>` in its own `<table>`);
- an id that a page renders twice for certain through the components it renders: a layout's own element and one in the markup the page passes to its slot, or a component placed twice (`<Card /><Card />`: make its ids of its props, and bind each copy with [`bindAll`](#bindall)). Every page is checked, those integrations add included. Each component is checked in its frame, the props and slots its tag passes, which are build-time constants there: what it makes of them counts (`id={Astro.props.id}` with `<Toast id={Ids.toast} />`, a prop's default with `<Notice />`, `{Astro.props.open && <dialog id="dlg" />}` with `<Cond open />`, `{Astro.slots.has("aside") && …}`), through each component that passes them on (`<Toast id={Astro.props.target} />`, `<Toast {...Astro.props} />`, the `...rest` of `Astro.props`, `{...DEFAULTS}`). A component counts when it renders for certain, found as Vite finds it (relative path, alias, package, modules that re-export it: `<UI.Card />`), or chosen by a constant (`const Comp = WIDE ? Wide : Narrow;`); a tag whose value is a string renders that element, its props as its attributes (`const { as: Tag = "div" } = Astro.props;`), and `Fragment`, by any name, its default slot. The markup passed to a slot counts each time the component renders that `<slot>` for certain, its own repeated ids included (`<Layout><h1 id="x" /><h2 id="x" /></Layout>`), and a slot's fallback when nothing is passed to it; markup passed as a prop counts where the component renders that prop. Children pass slots as Astro's compiler passes them: `{SHOW && <p slot="aside" />}` passes `aside`, not the default slot, and `{OPEN ? <p slot="a" /> : <p slot="b" />}` the slot of the side its test takes. A slot named at run time (`slot={name}`) may be any, so neither it nor any fallback counts. A template outside srcDir, which has no check of its own, has its own repeated ids counted here. In `astro dev` the pages are checked again as files change.

A template Astro cannot build (one its compiler cannot parse, or whose module Vite cannot transform) is Astro's to report.

## Not supported

- Reaching another component's elements: a parent's, or those a child renders. Share an element by passing its reference in code.
- Checking how pages combine components beyond ids rendered twice for certain: components chosen by values that are not build-time constants or rendered by a framework, and ids that only some renders repeat.
- Files other than `.astro` under `srcDir`: framework components (`.jsx`, `.vue`, `.svelte`, …), Markdown and MDX.
- Following `<ClientRouter />` navigations: `bind` and `bindAll` have to be called again for each page, `bind` only on pages that render the component (see [`bind`](#bind)).
- Events, state and rendering: starbind changes neither the template nor the HTML it renders.

## What ships to the browser

Only the generated modules: each is its `bind` and `bindAll`, which import nothing. Reading templates happens at build time and is not bundled: starbind runs and renders them with the app's own Astro, its Vite and its compiler, and has no dependency of its own.

## Requirements

- Astro 7 (`peerDependencies: { "astro": "^7.0.0" }`).
- Node 24 or later (`engines: { "node": ">=24" }`). ES modules only.

## License

MIT
