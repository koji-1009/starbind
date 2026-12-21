# Guide

What `bind` returns, and why each reference has the type it has. For setup, see the [README](../README.md); for the exact rules, the [specification](specification.md).

## References

Each `id` in the template becomes a property of the object `bind` returns. There are three kinds:

| Markup                                           | Type in `Refs`                                                      | Looked up                                      |
| ------------------------------------------------ | ------------------------------------------------------------------- | ---------------------------------------------- |
| `<select id="plan-type">` outside any `{…}`      | `readonly planType: HTMLSelectElement`                              | once, when `bind(root)` runs; missing → throws |
| `{cond && <div id="banner" />}` (conditional)    | `readonly banner: HTMLDivElement \| null`                           | on every access (getter)                       |
| ``<li id={`row-${item.id}`}>`` (set at run time) | `readonly row: (itemId: string \| number) => HTMLLIElement \| null` | on every call                                  |

- **Names.** An id becomes a camelCase name: `plan-type` → `planType`, `2nd-step` → `_2ndStep`.
- **Types.** Each element is typed by its tag, from your project's `lib.dom`: HTML, SVG, MathML, and the custom elements you declare in `HTMLElementTagNameMap`. An id used on different tags gets the union of their types.

## Required vs. nullable

An element is **required** when the template always renders it: it is in the markup, or in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}`). `bind` looks it up once, and throws if it is missing.

An element is **nullable** (`T | null`) when it may be absent: inside `{a && …}`, among a component's children or props, or in a `<slot>`'s fallback. It is looked up each time it is read, so an element added after `bind` is found, and a removed one is not kept.

### Elements after HTML the build does not decide

Some HTML is only known when the page renders: what `{content}` or `{photos.map(…)}` renders, `set:html` of such a value, a `<slot>`, or a component. It may leave a comment, a `<textarea>` or an `<svg>` open, so every element after it is nullable, and typed in each namespace the browser may create it in (`HTMLButtonElement | SVGElement | MathMLElement`).

Put the elements your script needs before such HTML. In the README's example, `<output id="selected-count">` comes before the `<ul>` with the `.map`, so it stays required.

### Conditions decided at build time

A condition that is a [build-time constant](#build-time-constants), such as `{SHOW && …}` with `const SHOW = true;` or `{import.meta.env.PROD ? … : …}`, is decided by starbind. Its content is typed as if the condition were not there, or, if it never renders, is not bound at all.

### A frontmatter `return`

When the frontmatter returns, Astro does not render the template. If it always returns (`return Astro.redirect("/login");`), nothing is bound. If it may return (`if (!user) return Astro.redirect("/login");`), every element is nullable.

## Repeated elements

An id rendered many times, such as inside `.map`, is still one reference, and `bind` finds the first element. To reach every item, give their container an id and use `ui.photoCards.children`, or give each item its own id, [set at run time](#ids-set-at-run-time).

## Ids from build-time constants

An `id={…}` whose value is a [build-time constant](#build-time-constants) is bound as if its text were written in the markup. Astro renders it with `String(value)`, and `null` or `undefined` renders no id. This lets you keep ids in one module, so that components do not reuse each other's:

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

## Ids set at run time

When an id depends on a value the build does not know, such as a `.map` item, the reference is a function. You pass the values, and it finds the element with that id on each call:

```astro
<div id="photo-cards">
	{photos.map((photo) => <button id={`photo-${photo.id}`}>…</button>)}
</div>
<!-- ui.photo(photoId): HTMLButtonElement | SVGElement | MathMLElement | HTMLDivElement | null -->
```

- The function is named after the id's fixed text (`row-${item.id}` → `ui.row`), or after its values when there is none (`id={item.slug}` → `ui.itemSlug(itemSlug)`). Its parameters are named after their expressions.
- `bind` finds the first element with a given id, so the function's type includes every element whose id its values could make. Above, `photo-${photoId}` could be `photo-cards`, so the type includes `HTMLDivElement`.
- A component's props are not known in its own types, which hold for every page it is used on. An id made of a prop is therefore a function too.

## Build-time constants

starbind evaluates every expression whose value the build decides, as JavaScript would. These are **build-time constants**:

- **The source:** literals, the frontmatter's `const`s, what imported modules export (found as Vite finds them: relative paths, aliases, packages; an `.astro` module's `export const`s; a JSON module's keys), objects and arrays written `as const`, `enum`s, `namespace`s, and the `static readonly` properties of classes.
- **The standard library:** `String`, `Math.max`, `JSON.stringify`, `"a".toUpperCase()`, `[…].join()`, `new URL(…).pathname`, `new Map(…).get(k)`, and so on. Not what may return a different value for the same arguments (`Math.random`, what reads the locale, `Date`, `Intl`). Methods that change what they are passed (`push`, `Object.assign`, a global regular expression's `test`) are evaluated only on a value made in the same expression (`[1, 2].push(3)`, not `LIST.push(3)`).
- **The build:** `import.meta.env` as the server reads it (`MODE`, `DEV`, `PROD`, `SSR`, `BASE_URL`, `SITE`, and the variables of the env files and of the process), `Astro.site` and `Astro.generator`.
- **Where the template renders:** the props and slots it is passed (`Astro.props`, `Astro.slots.has(name)`), and the route that renders its page (`Astro.routePattern`, `Astro.isPrerendered`, `Astro.params` of a route with no parameter).
- **Operators** on these: arithmetic, comparisons, `!`, `typeof`, `?:`, `&&`, `||`, `??`, `?.`, `new`, template literals, and destructuring with defaults.

Everything else is left to run time: a call of the template's own functions (`make()`), a `let`, an object that may change (one not written `as const`, bound to a name), anything from the request (`Astro.url`), and anything that throws.

Two consequences:

- **Types are per file.** A component's `Refs` hold for every page it is used on, so they cannot know the props a page passes: `{Astro.props.open && <dialog id="dlg" />}` is nullable. The [page check](diagnostics.md#in-a-page) does know them.
- **Dev and build may differ.** `{import.meta.env.DEV && <p id="debug" />}` is required in `astro dev`, and never renders in `astro build`.

## `bind`

```ts
bind(root: ParentNode): Refs;
```

`bind` looks up the elements inside `root`, an element or `document`, `root` included. Required elements are looked up when it runs; the others each time they are read or called.

### A component used more than once

A page that renders the same id twice fails its [check](diagnostics.md#in-a-page), so a component placed more than once has to make its ids from its props. Its references are then [functions](#ids-set-at-run-time) of those props. starbind does not find the copies for you: the script, which runs once for all of them, finds each copy and passes the values its ids are made of. The template can put them in an attribute, such as `data-id={id}`.

### With `<ClientRouter />`

With `<ClientRouter />`, a component's script runs only once, and each navigation swaps in new elements. Call `bind` in an `astro:page-load` listener, which fires on the first load and after each navigation:

```astro
<script>
	import { bind } from "starbind:components/OrderForm";

	document.addEventListener("astro:page-load", () => {
		const ui = bind(document);
		ui.planType.addEventListener("change", () => { … });
	});
</script>
```

The listener stays after navigating to a page without the component, where `bind` throws for a missing required element. starbind cannot tell whether the current page renders a component, so guard the call yourself.

## Using the types elsewhere

Each module also exports `Refs`, the type `bind` returns, for code outside the component that receives the references:

```ts
import type { Refs } from "starbind:components/OrderForm";

export class OrderFormController {
	constructor(private readonly ui: Refs) {}
}
```

## Generated types

The declarations are written to `.astro/integrations/starbind/bindings.d.ts` whenever Astro starts Vite (`astro dev`, `astro build`, `astro check`, `astro sync`), because starbind needs Vite to run what the templates import. `astro dev` rewrites them when a `.astro` file is edited, added or removed, or when a module a template imports is edited.

starbind injects `.astro/integrations/starbind/types.d.ts`, which references that file, and Astro references it from `.astro/types.d.ts`, which Astro's tsconfigs include:

```json
{
	"extends": "astro/tsconfigs/strict"
}
```

Importing a path outside `srcDir` fails. So does a client script's import of a path with no `.astro` file under `srcDir`; code the server runs gets a `bind` with no references instead.

## A type you did not expect

| You see                                            | Why                                                                                                                                                                      | Rules                                                                                                                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `T \| null` on an element the markup always has    | HTML the build does not decide comes before it; it is among a component's children or props, or in a `<slot>`'s fallback; or the frontmatter may return                  | [Required and nullable references](specification.md#required-and-nullable-references), [Unknown HTML](specification.md#unknown-html), [A frontmatter `return`](specification.md#a-frontmatter-return) |
| `… \| SVGElement \| MathMLElement` on an HTML tag  | HTML the build does not decide may leave `<svg>` or `<math>` open; tags such as `<div>`, `<p>` and `<li>` stay HTML                                                      | [Tag types and namespaces](specification.md#tag-types-and-namespaces)                                                                                                                                 |
| A function instead of an element                   | Its id has a value the build does not decide                                                                                                                             | [Ids set at run time](specification.md#ids-set-at-run-time)                                                                                                                                           |
| A function that also returns other elements' types | Its values could make their ids, and `bind` finds the first                                                                                                              | [Unions and repeated ids](specification.md#unions-and-repeated-ids)                                                                                                                                   |
| A union of two interfaces                          | The id is on different tags, or in both branches of a ternary                                                                                                            | [Unions and repeated ids](specification.md#unions-and-repeated-ids)                                                                                                                                   |
| No reference at all                                | A build-time condition never renders it; the `id` comes after a spread; it is inside `<template>`, `<textarea>`, `set:html` or `set:text`; it is a component's `id` prop | [Which elements are bound](specification.md#which-elements-are-bound)                                                                                                                                 |
