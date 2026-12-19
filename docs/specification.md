# Template specification

Exact rules for how starbind reads a `.astro` template and types its `Refs`. For an overview and usage, see [README.md](../README.md).

## Build-time constants

starbind evaluates every expression the build decides, and leaves to run time only what it does not. A **build-time constant** is an expression whose value the source and the build alone decide, as JavaScript would compute it:

- **The source.** Literals; the names the frontmatter declares at its top level with `const`, and its imports, each evaluated in turn (`const PREFIX = "order"; const PLAN = PREFIX + "-plan";`); what the modules it imports export ([Imports](#imports)); objects and arrays written `as const`, and those in them; `enum`s and `const enum`s; TypeScript `namespace`s ([Namespaces](#namespaces)); the `static readonly` properties of classes ([Classes](#classes)); `undefined`, `NaN` and `Infinity`; `Fragment`, also through a name (`const Wrap = Fragment;`).
- **The standard library**, called with `new` or without, but where it does not return the same for the same arguments. Its globals `String`, `Number`, `Boolean`, `BigInt`, `Array`, `Object`, `Math`, `JSON`, `Reflect`, `RegExp`, `Map`, `Set`, `WeakMap`, `WeakSet`, `ArrayBuffer`, `DataView`, the typed arrays, `URL`, `URLSearchParams`, `parseInt`, `parseFloat`, `isNaN`, `isFinite`, `encodeURI`, `encodeURIComponent`, `decodeURI`, `decodeURIComponent`, `escape`, `unescape`, `atob`, `btoa` and `structuredClone`, with their properties and functions (`Number.parseInt`, `Object.keys`, `String.raw`); and the methods strings, numbers, bigints, booleans, arrays, regular expressions and objects inherit (`"a".toUpperCase()`, `[…].join()`, `"abc".match(/b/)`). Left out: what returns another value each time (`Math.random`); what changes what it is passed, which a template may read again (`Object.assign`, `Object.defineProperty`, `Object.defineProperties`, `Object.setPrototypeOf`, `Object.preventExtensions`, `Object.seal`, `Reflect.set`, `Reflect.defineProperty`, `Reflect.deleteProperty`, `Reflect.setPrototypeOf`, `Reflect.preventExtensions`, and the array methods `copyWithin`, `fill`, `pop`, `push`, `reverse`, `shift`, `sort`, `splice`, `unshift`); what reads the locale (`localeCompare`, the `toLocale…` ones); `exec` and `test` of a global or sticky regular expression, which read where it last matched; and `Date` and `Intl`, whose values depend on the clock, the time zone and the locale of the machine that renders, which the build does not decide. `Object.freeze` fixes what it returns. An object passed twice is one object (`L.includes(A)`), and one it returns of those it was passed is that object. What else it returns is read as JavaScript reads it: an array with the properties it has besides (`"abc".match(/b/).index`, `.groups`, `.input`), a plain object, a regular expression, or an object of its own kind, with its properties and those it inherits (`new URL(…).pathname`, `new Map(…).get(k)`, `[...new Set(…)]`); a new object, which may change once bound to a name. A regular expression's properties but `lastIndex` are what its pattern and flags decide (`/re/g.source`, `.flags`, `.global`). A function the template declares, passed to one (`map`), is called, so not known.
- **The build.** `import.meta.env` as the server's modules read it: Vite's `MODE`, `DEV`, `PROD`, `BASE_URL` and the variables of its `envPrefix`, `SSR` (`true`), what `define` sets in `import.meta.env` (Astro's `SITE`, `BASE_URL`, `ASSETS_PREFIX`), and, over them, the variables of the env files and of the process but those of the prefixes, which Astro sets for the server (it loads them with its Vite's `loadEnv`, from `vite.envDir`, else the root); a variable none of these sets is `undefined`. `Astro.site`, the configured `site` as a `URL` (`Astro.site.hostname`), else `undefined`; `Astro.generator` (`Astro v7.5.2`). Astro's config is read as every integration's setup leaves it.
- **The frame.** Where a template renders, the props and slots it is passed: `Astro.props` (also through a name, `const props = Astro.props;`, and the names its frontmatter destructures from it, with their defaults), and `Astro.slots.has(name)`; and, in a page and the components it renders, what the route that renders the page decides: `Astro.routePattern` (`/blog/[slug]`), `Astro.isPrerendered`, and `Astro.params`, `{}` for a route with no parameter (of a page two routes render, none of these). A template's types cannot know them, as they hold for every page it renders in; the page check knows them ([Pages](#pages)). `Astro.url`, `Astro.request` and the rest are the request's, which a rewrite may change: not decided.
- **Operators**, as JavaScript evaluates them: arithmetic, bitwise and comparison operators (`==` and `!=` converting as JavaScript does), `in`, `!`, `-`, `+`, `~`, `typeof`, `void`, `?:`, `&&`, `||`, `??` (each decided by its left side, or test, when that is a constant; else the whole is not), `?.`, `( )`, `,`, `new` (of the standard library), template literals, tagged with `String.raw`, spreads into arrays, objects and calls, and destructuring (nested, of arrays, with defaults, a property `undefined` taking its default), of any value, a name bound only to the parts it destructures (`const [first] = ["a", "b"];`, `const [, b] = "a-b".split("-");`). An object renders its text, as `String` gives it: `[object Object]`, an array its items joined by `,`, a regular expression its pattern and flags in their own order (`/re/yg` → `/re/gy`). `as`, `satisfies`, `!` and `<T>` change nothing.

Not a build-time constant, so left to run time:

- A call of a function the template or a module declares (`id={make()}`): its value is not decided, whatever it does. A tagged template other than `String.raw`.
- A `let`, a `var`, and what is `declare`d, which is defined elsewhere.
- An object or array not written `as const`, bound to a name, whose properties may change: it is known only as an object, whose text and properties are not (`const IDS = { a: "a" }; IDS.a`). So is the rest of a destructuring (`const [a, ...others] = …;`), the default export of a JSON module, and an object the standard library returns, once bound to a name. So are the properties of an object with a getter, or a spread or computed key not known; one with its own `toString` or `valueOf`, or `__proto__: …`, which sets its prototype, renders no text known.
- A property an object may have without listing it: of `Astro`, of an import namespace, of a function. A property an object written `as const` lists not, nor every object has, is `undefined`.
- `this` (but in a class's static initializer), a `#private` member, `instanceof`, `delete`, `new` of anything but the standard library.
- What throws, as JavaScript would (reading a property of `null`, `2n + 1`, `"a" in "b"`): the render fails.
- A name that a function or class around the expression declares, which hides the frontmatter's: `{items.map((PLAN) => <p id={PLAN} />)}`. A function or class declares its name (a declaration's, also in the function around it), its parameters, and the variables, function and class declarations and `catch` parameters in it; not those of the functions and classes in it.

Markup written in the frontmatter (`const nav = <nav id="nav" />`) renders where the template renders it (`<header>{nav}</header>`), as if written there ([Which elements are bound](#which-elements-are-bound)).

`import.meta.env` follows each start: `astro dev` and `astro build` may type a component differently (`{import.meta.env.DEV && <p id="debug" />}` is required in dev, and never renders in a build).

### Classes

A class the frontmatter or a module declares (`class Ids {}`, `export class`, `const Ids = class {}`) renders its code, which is not a constant; its `static readonly` properties, read as an object's (`Ids.toast`), are its values, fixed as the class is defined. In a static initializer, the class's name and `this` have the static properties defined before it, readonly or not, with the values they were defined with (``static readonly toast = `${Ids.prefix}-toast` ``, `this.prefix`). Not read: a property that is not both `static` and `readonly`, one with a computed key, a `#private` one, a `declare`d one, one with a decorator, and every property of a class with a decorator (which may replace the class) or a `static {}` block (which may assign them). A property's object is readonly only if it is itself written `as const`.

### Enums

An `enum` or `const enum` is an object of its members: one without a value is the one before plus one, from `0`; a member may use those before it (`B = A * 2`, `C = E.A`); a member that is a number also names its member (`E[0]` → `"A"`). An enum declared again adds to the one before. A member whose value is not a number or a string, and every member after it without a value, is not known; a `declare`d enum is defined elsewhere.

### Namespaces

A `namespace` (or `module` with a name) the frontmatter or a module declares is an object of what its statements export (`namespace Ids { export const card = "card"; }` and `Ids.card`); what it does not export is no property, so `undefined`. One declared again adds to the one before, whose exports are in scope in it; a dotted name nests them (`namespace A.B {}` is `A.B`). One merged with what is not an object, and a `declare`d one, which is defined elsewhere, are not known; `declare module "m"` declares nothing the template reads.

### Imports

Imports are followed into the modules they name:

- Named imports (`import { PLAN, "plan-id" as PLAN_ID }`), default imports, and namespace imports (`import * as ids`), whose properties are read; a namespace itself has no `toString`, so it renders no text (`String` throws).
- A module's constants are as a frontmatter's, and its exports are `export const`, `export { a as b }`, `export { a } from`, `export * from` (all but `default`, after the module's own), `export * as ns from` and `export default`, of a value or of a named class or function.
- A specifier is followed to the file Vite resolves it to, from the file that imports it: relative paths, aliases (tsconfig `paths`, `vite.resolve.alias`) and packages, with the extensions and `index` files Vite looks for. The frontmatter runs on the server, so it is resolved as the server resolves it (a package's `node` condition, not `browser`), in the declarations and in the module a client script imports alike: in `astro dev` by the dev server's SSR environment, in a build by the SSR environment of the server Astro starts first to sync content, or without one by the environment that starts first, which Astro builds before the client. A build has the `.astro` files that are there as it starts, and finds no other. An `.astro` module's default export is its component, whose text is no build-time constant; its other exports are what its frontmatter exports (`export const`), which Astro's compiler hoists into the module. Markup another module writes renders nothing the template binds.
- A JSON module is as Vite gives it: its whole as `default`, and, of an object, each top-level key that is a JavaScript name but a reserved word, `arguments`, `eval`, `undefined`, `NaN`, `Infinity` or `globalThis` by its name (`import { card } from "./ids.json"`), unless Vite's `json.namedExports` is `false`.
- `astro dev` rereads a template's bindings when such a module is edited, or when a file is created, which may be one an import could not find before; a component's module that failed to load on a diagnostic, or whose import found no file, is reloaded as well.
- Not followed: type-only imports and exports (`import type`, `{ type X }`, `export type`), a specifier Vite resolves to no file that can be read (a virtual module, one not found), and a module that cannot be parsed.

## Identifiers

Ids, as the browser reads them, become camelCase identifiers:

- Any character an identifier cannot hold, and `_`, separates words: `plan-type`, `plan_type` and `plan.type` are all `planType` (and so cannot be used together in one template).
- A character an identifier cannot start with, such as a digit, gets `_` before it (`2nd-step` → `_2ndStep`).
- An `id` must have at least one letter or digit.
- An `id` written in HTML (`id="…"`, `id=…`) has no `&`, which may start a character reference: write an id with `&` as an expression (`id={"a&b"}`), which Astro escapes, so the browser reads `a&b` (the reference `aB`).
- An `id` set at run time is named for its text, the values in it read as separators (`row-${item.id}` → `row`, `${a}-label` → `label`); with no letter or digit in its text, for its values (`${item.slug}` → `itemSlug`).

## Which elements are bound

An `id` is bound when it is on an element this template renders: written in HTML (`id="x"`, `id=x`), or as an expression ([Ids from expressions](#ids-from-expressions)). Attribute names are not case-sensitive (`ID="x"` is an `id`), and of two `id`s on an element the first is the one the browser keeps. A component tag whose value is a build-time constant string (`const Tag = "h2";` and `<Tag id="x" />`) renders an element of that name, as Astro renders it: its props are its attributes, in the order of their keys, the last of a name giving its value (`<Tag {...rest} id="x">` renders the keys of `rest`, then `id`), so the browser keeps the first of them that is an `id`, in any case, and not `null` or `undefined` (`<Tag {...{ id: null, ID: "x" }}>` is `x`); the children of all its slots are its content. Where a spread whose properties are not known comes first, which may render an `id` of its own (`<Tag {...rest} id="x">`, `<Tag id="x" {...rest}>`), the last `id` written is nullable. Markup the frontmatter writes renders where the template renders it: `{nav}` renders `nav`'s elements there, required where they would be if written there; a name bound to it in a function or `.map` may render them any number of times, so nullable.

Not bound:

- An `id` that renders none: `id={}`, or one whose value is `null` or `undefined` (`id={undefined}`, a constant that is).
- An `id` after a spread on an element (`<div {...rest} id="x">`), where the spread may supply an earlier `id` that the browser keeps: write the `id` first.
- A component's `id` prop (`<Card id="x" />`), or an `id` on `<slot>` (`<slot is:inline>` is an element and is bound).
- Anything inside `<template>`, `<noscript>`, `<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>`, or `<plaintext>` (as HTML elements, not inside SVG or MathML), whose content the browser does not make elements.
- Anything inside an element, a component, or `<Fragment>` with `set:html` or `set:text`, which Astro renders in place of the children (a `<slot>` renders its own children either way).
- A `<style>` without `is:inline`, which Astro processes itself; the content of a `<script>` or `<style>`; and the frontmatter (except inside `is:raw`, below).
- What renders never: content whose condition is a build-time constant that does not render it ([Required and nullable references](#required-and-nullable-references)).

A `<script>` with an `id` is rendered as written (Astro processes only a `<script>` with no attribute but `src`), and so is a `<style is:inline>`: their `id`s are bound.

### `is:raw`

Markup inside an element with `is:raw`, which Astro renders as written, is read as the browser reads it: its elements with an `id`, `<script>` and `<style>` included, are bound as well.

### Ids from expressions

An `id={…}` that is a build-time constant renders its text, as Astro renders it (`String(value)`): `id={1}` → `1`, `id={true}` → `true`, ``id={`step-${N * 2}`}`` → `step-4`; Astro escapes it, so the browser reads it as evaluated. One that is not, in whole or in part, is set at run time ([Ids set at run time](#ids-set-at-run-time)).

### Ids set at run time

An `id` with values only known at run time is a function of them: `ui.row(item.id)` finds the element whose id is `row-${item.id}`.

- The text that is a build-time constant stays in the function. Each value that is not is a parameter, typed `string | number`, and joins the id as its text (`String(value)`).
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
  - Inside MathML's `<annotation-xml encoding="text/html">` (or `application/xhtml+xml`), the `encoding` a build-time constant (`encoding={HTML ? "text/html" : "x"}`).
- An HTML breakout tag inside SVG or MathML (`<p>`, `<span>`, `<div>`, `<font>` with `color`, `face` or `size`, and the like) closes the SVG and MathML elements it is in, up to one whose content is HTML. Where such a tag may or may not render (`{a && <p />}`), the elements after it are typed by both namespaces; one that never renders closes nothing.
- Consequently, `<a>` is `HTMLAnchorElement` in HTML and `SVGAElement` inside `<svg>`.

## Required and nullable references

- **Required** (looked up once when `bind(root)` runs; throws if missing): when the element is always rendered — in the markup, as the whole of a `{…}` (`{<p id="x" />}`), or in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}` is `HTMLInputElement | HTMLTextAreaElement`), even if it also appears elsewhere where it may not. `<Fragment>`, by any name, always renders its default slot: its children but those with a `slot` (see [Pages](#pages) for which children pass which slot).
- **Nullable** (looked up on every access via a live getter; `T | null`): when the element may be absent — in any other expression (`{a && …}`, `{a ?? …}`, a function, a variable), among a component's children (the component renders them only through a `<slot>`), in a component's props (`<Layout sidebar={<nav id="side-nav" />} />`, which the component renders where and if it chooses), or in a `<slot>`'s fallback content.
- **Conditions that are build-time constants.** In `{test && …}`, `{test || …}` and `{test ?? …}`, the content renders when the test is truthy, falsy, or `null` or `undefined`, and in `{test ? a : b}`, `a` when it is truthy, else `b`, wherever these are: in the markup, nested, in an attribute's value, in a prop's default. A test that is a build-time constant (`const SHOW = true;` and `{SHOW && <p id="x" />}`, `{import.meta.env.PROD ? … : …}`, `{Kind.B === "bee" && …}`) renders the content, or the branch, as if written alone, so required where that would be, or never, so not bound at all; the other side of `&&`, `||` and `??` renders the test's value. A test made of the props is not one in the types, which hold for every page ([Build-time constants](#build-time-constants)): its content is nullable.
- **Live getters.** An element rendered after `bind` is found on access, and no reference to a removed one is kept.
- **Functions** (looked up on each call; `T | null`): an id set at run time ([Ids set at run time](#ids-set-at-run-time)).

## Unions and repeated ids

- An element bound in several places with different tags is typed by the union of their interfaces.
- An id set at run time is the same id wherever its text and values fall in the same places (`row-${a}` and `row-${b}`): one function, named for the values of the first.
- A function is typed by every element whose id its values may make, since `bind` finds the first: `row-${id}` by the element of `id="row-head"` as well, and `${slug}` by every element of the template. An id that is a build-time constant is typed by its own elements only.
- Otherwise an `id` is one reference however many times it renders (in elements that may be absent, or inside `.map`): it is typed by all its elements, and `bind` finds the first. To reach elements that render many times, give the element that holds them an `id`, and reach them through it (`ui.photoCards.children`), or give each its own id from its item, set at run time (``id={`photo-${photo.id}`}`` → `ui.photo(photoId)`).

## Ids rendered twice

HTML requires an id to be unique. An id that is a build-time constant and that renders twice for certain is a diagnostic, at the second. What renders for certain, each time its owner renders:

- an element that is always rendered (not nullable, see [Required and nullable references](#required-and-nullable-references)) and that the browser keeps wherever the component is placed: not `<html>`, `<head>`, `<body>`, `<form>`, `<select>`, `<frame>`, `<frameset>`, nor the parts of a table (`<caption>`, `<col>`, `<colgroup>`, `<tbody>`, `<thead>`, `<tfoot>`, `<tr>`, `<td>`, `<th>`), which the browser may drop or merge into another depending on what is open around them;
- content whose condition is a build-time constant, on the side it renders, as if written alone;
- of a ternary whose test is not, the ids each of its branches renders for certain, once, however many of its elements have them.

So `<p id="x" /><b id="x" />`, `<p id="x" /><b id={"x"} />`, `<p id="x" />{a ? <b id="x" /> : <i id="x" />}` and `{SHOW && <b id="x" />}` beside `<p id="x" />` with `const SHOW = true;` are diagnostics; `{a ? <p id="x" /> : <b id="x" />}`, `{a ? <i id="x" /> : <><i id="x" /><s id="x" /></>}` (twice only when `a` is false), `<p id="x" />{a && <b id="x" />}` and `{items.map(() => <li id="x" />)}` are not, since whether the id renders twice is decided at run time. Nor are ids set at run time, or made of props, in the template's own check, nor elements that scripts or other components add.

### Pages

A page (the `.astro` template of a page route Astro resolves, in `src/pages` or added by an integration) is checked with the components it renders, each in its frame: the props and slots the tag that renders it passes, which are build-time constants there ([Build-time constants](#build-time-constants)). A page itself is passed props not known, and no slot. What renders for certain is as above, each value and test evaluated in the frame it is written in, and:

- **Components.** A component tag's value, in its frame, is a component (`<Card />`, `<UI.Card />`, `<UI.nested.Card />` through `import * as` and `export * as`, or one a constant chooses: `const Comp = WIDE ? Wide : Narrow;`), a string, which renders an element of that name, its props as its attributes and the children of every slot in it ([Which elements are bound](#which-elements-are-bound); `const { as: Tag = "div" } = Astro.props;` and `<Tag id={…}>`), or `Fragment`, which renders its default slot. A component's template is the `.astro` file its import names, found with Vite's resolution (relative paths, aliases, packages) and through the modules that re-export it (`export { default as Card } from`, `export *`, `export default` of an import). A component renders, each time, what its template renders for certain, in a frame of its own. A component that renders itself renders nothing more within itself; one whose file is not found this way, such as a virtual module, or whose value is not known, renders nothing the check counts.
- **Props.** A component's tag passes each attribute as Astro does: `true` without a value, a string as written (`id="x"`, without reading character references), markup not in `{…}` (`a=<b />`) as the string `[JSX]`, an expression's value in the frame of the template that writes it (`id={Ids.toast}`, `id={null}`, `opts={{ id: "o" }}`, `id={Astro.props.target}`; `id={}` passes `undefined`); of two of a name, the last. A spread passes, over those before it, the properties of its value: the props of the template that writes it (`{...Astro.props}`), or their rest, which leaves out those its pattern reads (`const { skip, ...rest } = Astro.props;` and `{...rest}`), an object's (`{...DEFAULTS}` with `DEFAULTS` written `as const`), an array's items, a string's characters; a value with properties not known may pass any prop. A prop not passed is `undefined`, and a destructured one takes its default.
- **Markup in props.** Markup passed as a prop (`<Layout sidebar={<nav id="side-nav" />} />`) renders where the component renders that prop for certain (`{Astro.props.sidebar}`), in the frame of the template that wrote it.
- **Slots.** A tag's children pass slots as Astro's compiler passes them. An element passes the slot its first `slot` with a value names, else (no `slot`, or `slot` without a value) the default one. A `{…}` passes, by the elements with a `slot` the compiler finds in it (the element it is; both sides of a ternary; the right side of `&&`, `||` and `??`; inside `( )`; what an arrow, or a function a call is passed, returns; a call's other arguments and its receiver; an array's items; not inside a fragment, nor a function called where it is written): with none, the default slot; with one, that element's slot, all of it (`{SHOW && <p slot="aside" />}` passes `aside`); with more, or with an array of them, or with one named by what a function in it declares (`{items.map((i) => <p slot={i.slot} />)}`), the slots its value gives as it renders: a ternary's side its test takes (either, by a test not known), the right side of `&&`, `||` and `??` where it renders, else their left side (which may pass any, if an object or not known), each item of an array; anything else may pass any. White space, comments and `{}` pass none. Children with one slot named as text fill it together. A `slot={…}` names the slot its value's text names (`slot={null}` names `null`). The default slot passes first, then the slots named as text, then those named by an expression, then those a `{…}` gives as it renders; a pass replaces any of its name before it, one not known may replace any, and one a test not known may make may replace the one of its name. A `<slot>` renders for certain the children passed to it, in the frame of the template that passed them, each time; when nothing is passed to it, its fallback; when a pass not known may be it, neither. `Astro.slots.has(name)` is whether the tag passes that slot.

Two of one template's own elements, rendered once, are that template's own diagnostic when it is under `srcDir`, and only the first of them counts here; what a template renders from its props or its slots, or as markup another passed, is no template's own, and is checked here. A template outside `srcDir` (a page an integration adds, a package's component) has no check of its own: the ids it renders twice are checked here (`<i id="x" /><b id="x" />` in a package's component the page renders). Each is reported in the page's lines: `<Layout><h1 id="site-title" /></Layout>` where the layout renders `<h1 id="site-title" />`, `<Card /><Card />` where the card renders `<h2 id="title" />`, `<Toast id={Ids.toast} />` beside `<p id="toast" />`, `<Cond open />` where `Cond` renders `{Astro.props.open && <dialog id="dlg" />}` beside `<dialog id="dlg" />`. A build fails on the first; `astro dev` logs them, and checks the pages again when a file changes or the routes do.
