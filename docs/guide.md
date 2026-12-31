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

An element is **required** when the template always renders it — it is in the markup, or in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}`) — and no [unknown HTML](#elements-after-unknown-html) comes before it. `bind` looks it up once, and throws if it is missing.

An element is **nullable** (`T | null`) when it may be absent: inside `{a && …}`, among a component's children where the component [may not render them](#elements-in-a-layout), in its props, or in a `<slot>`'s fallback. It is looked up each time it is read, so an element added after `bind` is found, and a removed one is not kept. The reference's doc comment, which an editor shows on hover, says why it is nullable:

```ts
/** Bound to <div> `id="banner"` (nullable: in a `{…}` that may not render it) in `src/components/Banner.astro` */
readonly "banner": HTMLDivElement | null;
```

### Elements after unknown HTML

**Unknown HTML** is HTML the build cannot know in advance:

- what a `{…}` renders when its value is not a [build-time constant](#build-time-constants), such as `{content}` or `{photos.map(…)}`;
- what `set:html` renders when its value is not a build-time constant, except [JSON without `<`](#json-in-a-script);
- what `define:vars` writes into a `<script>` when a value in it is not a build-time constant;
- a `<slot>`;
- a component, but for [the types of what is in it and after it](#elements-in-a-layout).

Unknown HTML may leave a comment, a `<textarea>` or an `<svg>` open. So every element after it is nullable, and is typed in each namespace the browser may create it in (`HTMLButtonElement | SVGElement | MathMLElement`). The check of a page, or of a component with those it renders, for [ids rendered twice](diagnostics.md#in-a-page) takes it to leave nothing open, and counts what follows.

Put the elements your script needs before unknown HTML. In the [README's example](../README.md), `<output id="selected-count">` comes before the `<ul>` with the `.map`, so it stays required.

Text is not unknown HTML, because Astro escapes it. The build cannot tell that a prop, `{title}`, is text, but it can of what the `{…}` itself writes as text: `{String(title)}`, a template literal, a sum such as `{count + 1}`, or the `join` of an array, `{[first, last].filter(Boolean).join(" ")}`; and of the name of a `const` that can only hold text, such as ``const full = `${title} | Site`;``. So a layout with `<title>{String(title)}</title>` or `<title>{full}</title>` keeps the elements after it required.

#### Elements in a layout

starbind reads the template of an `.astro` component to tell where its `<slot>` is, so an element passed to it is typed as if written there:

```astro
<Layout title="Prices">
	<script type="application/json" id="prices" set:html={…} /> <!-- ui.prices: HTMLScriptElement -->
</Layout>
```

It is an `SVGScriptElement` where the layout has its `<slot>` in an `<svg>`, and nullable where the layout may not render the `<slot>` (`{open && <slot />}`). An element after a component is typed in the same way, by what the component leaves open.

Where the layout renders unknown HTML before its `<slot>`, the element is nullable: `<title>{title}</title>` with a `title` the page does not know when it is built, such as `<Layout title={post.title}>`. Write `<title>{String(title)}</title>` in the layout to keep it required. With no `<body>` or `<div>` between that HTML and the `<slot>`, or where starbind cannot read the component, the element is typed in each namespace too ([the exact rules](specification.md#components-in-the-types)).

#### JSON in a script

JSON that a template writes for its script may hold any text, `</script>` included, which would end the `<script>` it is in. Write it with `scriptJson`, and the elements after it stay required:

```astro
---
import { scriptJson } from "starbind/json";

const { prices } = Astro.props;
---
<script type="application/json" id="prices" set:html={scriptJson(prices)} />
<output id="total"></output> <!-- ui.total: HTMLOutputElement -->
```

`scriptJson(value)` returns `JSON.stringify(value)` with every `<` written as `\u003c`, which `JSON.parse` reads as `<`. It throws on a value that has no JSON, such as `undefined`.

`JSON.stringify(prices).replaceAll("<", "\\u003c")`, written out, is read the same, also with `.replace(/</g, …)`. starbind reads either in the `set:html` or in a `const` of the frontmatter. What a function of your own returns is still unknown HTML ([the exact rules](specification.md#json)).

### Conditions decided at build time

starbind evaluates a condition that is a [build-time constant](#build-time-constants), such as `{SHOW && …}` with `const SHOW = true;`, or `{import.meta.env.PROD ? … : …}`. Content it renders is typed as if the condition were not there; content it never renders is not bound.

### A frontmatter `return`

When the frontmatter returns, Astro does not render the template. If it always returns (`return Astro.redirect("/login");`), nothing is bound. If it may return (`if (!user) return Astro.redirect("/login");`), every element is nullable.

## Repeated elements

An id rendered many times, such as inside `.map`, is still one reference, and `bind` finds the first element. To reach every item, give their container an id and use `ui.photoCards.children`, or give each item its own id, [set at run time](#ids-set-at-run-time).

## Ids from build-time constants

An `id={…}` whose value is a [build-time constant](#build-time-constants) is bound as if its text were written in the markup. Astro renders it with `String(value)`, and `null` or `undefined` renders no id. This lets you keep ids in one module, so that two components do not use the same id:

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

When an id depends on a value that is not a build-time constant, such as a `.map` item, the reference is a function. You pass the values, and it finds the element with that id on each call:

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
- **The standard library:** `String`, `Math.max`, `JSON.stringify`, `"a".toUpperCase()`, `[…].join()`, `new URL(…).pathname`, `new Map(…).get(k)`, `Temporal.PlainDate.from(…).year`, and so on. Excluded: anything that may return a different value for the same arguments (`Math.random`, what reads the locale, `Date`, `Intl`, `Temporal.Now`). Methods that change what they are passed (`push`, `Object.assign`, a global regular expression's `test`) are evaluated only on a value made in the same expression (`[1, 2].push(3)`, not `LIST.push(3)`).
- **The build:** `import.meta.env` as the server reads it (`MODE`, `DEV`, `PROD`, `SSR`, `BASE_URL`, `SITE`, and the variables of the env files and of the process), `Astro.site` and `Astro.generator`.
- **Where the template renders:** the props and slots it is passed (`Astro.props`, `Astro.slots.has(name)`), and the route that renders its page (`Astro.routePattern`, `Astro.isPrerendered`, `Astro.params` of a route with no parameter).
- **Operators** on these: arithmetic, comparisons, `!`, `typeof`, `?:`, `&&`, `||`, `??`, `?.`, `new`, template literals, and destructuring with defaults.

Everything else is left to run time: a call of the template's own functions (`make()`), a `let`, an object that may change (one not written `as const`, bound to a name), anything from the request (`Astro.url`), what the template itself awaits (`id={await getId()}`; an `await` in the frontmatter is evaluated where its value is a constant), anything that throws, and, in a build, what waits for a promise that nothing settles.

One exception: a template must not read shared state that rendering writes, such as a property of `globalThis` a `{…}` or a frontmatter assigns. Its references and diagnostics may then be wrong ([Shared state written as a template renders](specification.md#shared-state-written-as-a-template-renders)). Use props, or `Astro.locals`.

Two consequences:

- **Types are per file.** A component's `Refs` hold for every page it is used on, so they cannot know the props a page passes, nor where it places the component: `{Astro.props.open && <dialog id="dlg" />}` is nullable. The [page check](diagnostics.md#in-a-page) does know them.
- **Dev and build may differ.** `{import.meta.env.DEV && <p id="debug" />}` is required in `astro dev`, and never renders in `astro build`.

## Modules

A component's module is named by its path under `srcDir`, without `.astro`: `src/components/OrderForm.astro` is `starbind:components/OrderForm`.

Importing a path outside `srcDir` fails. So does a client script's import of a path with no `.astro` file under `srcDir`; code the server runs gets a `bind` with no references instead.

A link to a `.astro` file, or to a folder of them, counts as what it leads to, by the link's path: where `src/shared` is a link to `../shared`, `../shared/Card.astro` is `starbind:shared/Card`. Node searches linked folders from 24.16 and, of Node 26, from 26.1; Node 25 does not.

Where `srcDir` holds `node_modules` (`srcDir: "."`), the components in it are their packages', and have no module.

## `bind`

```ts
bind(root: ParentNode): Refs;
```

`bind` looks up the elements inside `root`, an element or `document`, `root` included. Required elements are looked up when it runs; the others each time they are read or called.

### A component used more than once

A page or a component that renders the same id twice for certain, with the components it renders, fails its [check](diagnostics.md#in-a-component-with-those-it-renders), so a component placed more than once has to make its ids from its props. Its references are then [functions](#ids-set-at-run-time) of those props.

starbind does not find the copies for you. The script runs once for all copies: it has to find each copy itself, read the value its ids are made from, and pass it to the function. The template can expose that value in an attribute, such as `data-id={id}`.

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

The declarations are written to `.astro/integrations/starbind/bindings.d.ts` whenever Astro starts Vite (`astro dev`, `astro build`, `astro check`, `astro sync`), because starbind needs Vite to run what the templates import. The file is written only when a declaration changes.

starbind injects `.astro/integrations/starbind/types.d.ts`, which references that file, and Astro references it from `.astro/types.d.ts`, which Astro's tsconfigs include:

```json
{
	"extends": "astro/tsconfigs/strict"
}
```

Astro writes those two files after it has started Vite. An `astro build` that a [diagnostic](diagnostics.md) fails stops before that, so in a new clone, `starbind:` modules are not found until a build succeeds, or `astro sync`, `astro check` or `astro dev` runs, which no diagnostic stops.

### In `astro dev`

`astro dev` does not wait for the types. starbind reads the templates once the server has started, and again after a change, once Vite has sent the browser the update:

- A template is read again when it, a file it imports, itself or through another, or one its `import.meta.glob` finds is edited, added or removed. One that Astro could not build is read again at any edit.
- All are read again when a template is added or removed, or an env file is edited, on which Astro starts its server again.
- A component or a page is [checked](diagnostics.md#in-a-page) again with the components it renders in the same way, and a page also when its route changes.

The browser's request for a component's module has its template read next, and waits only for that; where an edit was made meanwhile that the template reads, for its reading after the edit. A page that failed to load a component's module on a diagnostic is reloaded by an edit to a file the template reads.

## A type you did not expect

The doc comment of a nullable reference says which of the reasons below holds for it.

| You see                                            | Why                                                                                                                                                                                                                       | Rules                                                                                                                                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `T \| null` on an element the markup always has    | Unknown HTML comes before it, in the template or in the component it is passed to; that component may not render it, or is not read; it is in a component's props or a `<slot>`'s fallback; or the frontmatter may return | [Required and nullable references](specification.md#required-and-nullable-references), [Unknown HTML](specification.md#unknown-html), [A frontmatter `return`](specification.md#a-frontmatter-return) |
| `… \| SVGElement \| MathMLElement` on an HTML tag  | Unknown HTML before it, in the template or in the component it is passed to, may leave `<svg>` or `<math>` open; tags such as `<div>`, `<p>` and `<li>` stay HTML                                                         | [Tag types and namespaces](specification.md#tag-types-and-namespaces), [Components in the types](specification.md#components-in-the-types)                                                            |
| A function instead of an element                   | Its id has a value that is not a build-time constant                                                                                                                                                                      | [Ids set at run time](specification.md#ids-set-at-run-time)                                                                                                                                           |
| A function that also returns other elements' types | Its values could make their ids, and `bind` finds the first                                                                                                                                                               | [Unions and repeated ids](specification.md#unions-and-repeated-ids)                                                                                                                                   |
| A union of two interfaces                          | The id is on different tags, for example in the two branches of a ternary                                                                                                                                                 | [Unions and repeated ids](specification.md#unions-and-repeated-ids)                                                                                                                                   |
| No reference at all                                | A build-time condition never renders it; the `id` comes after a spread whose properties are not known; it is inside `<template>`, `<textarea>`, `set:html` or `set:text`; it is a component's `id` prop                   | [Which elements are bound](specification.md#which-elements-are-bound)                                                                                                                                 |
