# Diagnostics

starbind reports a diagnostic where a template's types would not match what it renders, such as an id on a tag the browser makes no element of, or where a template, on its own or with the components it renders, renders the same id twice for certain. For the exact rules, see the [specification](specification.md#ids-rendered-twice). The exception is a template that reads [shared state written as a template renders](specification.md#shared-state-written-as-a-template-renders), such as a property of `globalThis`: an id may be reported there that does not render twice.

Each diagnostic names its file and line:

```
src/components/OrderForm.astro:3: …
```

## When they are reported

- **`astro build`** fails with every diagnostic, each on its own line.
- **`astro sync`** logs them, writes the [types](guide.md#generated-types) and succeeds.
- **`astro check`** runs `astro sync` first, so it logs them too, then checks the types. It fails on type errors only: run `astro build` to fail on a diagnostic.
- **`astro dev`** starts without waiting for them. They are logged once found, and a script that imports the module of a component with one fails to load, so the error shows in the browser, with the template's code at its line.
- **Code the server runs** (a frontmatter, or a module it imports) may import a `starbind:` module too. starbind runs that code to read the templates, so the import does not wait for that: it gets the references as last read, and never fails on a diagnostic. In `astro dev`, a page whose server code uses them has none until the templates are read for the first time, and after an edit has those from before it until the page is loaded again.

A check may also fail on an error that is no diagnostic, such as a Vite plugin that changes the markup Astro's compile wrote. `astro build`, `astro sync` and `astro check` then fail with that error. `astro dev` logs it and goes on: the types and modules stay as last read, a script that imports the module of a component not read yet fails to load on the same error, and the next edit to a component, or to a file one reads, checks again.

## In a template

- A [bound](specification.md#which-elements-are-bound) `id` with no letter or digit. An empty one without a value (`<p id>`) or from an expression (`id={""}`) is not bound.
- A bound `id` written on an element in HTML with `&` (`id="a&amp;b"`). Write it as `id={"…"}`.
- Two ids that become the same name (`plan-type` and `plan_type`, or `row` and `` `row-${id}` ``).
- A bound `id` on a tag the browser makes no element of, for certain: a `<form>` in a `<form>`, a `<select>` in a `<select>`, and [others](specification.md#ids-on-no-element). `bind` would find no element for it. Move the inner one out.
- An id that is a [build-time constant](guide.md#build-time-constants) and that the template renders twice for certain (`<p id="x"></p><b id="x"></b>`): HTML requires an id to be unique.
  - Content under a build-time condition counts on the side that renders. An id that each branch of a ternary renders once counts once.

What depends on run time is not checked:

- an id in one branch of a ternary, or in `{a && …}`, whose test is not a build-time constant;
- an id in `.map`, or set from a value; or after [unknown HTML](guide.md#elements-after-unknown-html), which [a page](#in-a-page) counts;
- elements that scripts or other components add;
- elements the browser may drop or merge depending on where the component is placed (`<form>`, `<select>`, `<tr>`, `<body>`, …), unless the template itself opens the element that keeps them, such as a `<tr>` inside its own `<table>`.

## In a component with those it renders

A component is also checked with the components it renders, whether a page renders it or not, as [a page](#in-a-page) is. It fails when they render an id twice for certain, for example:

- `<Label for="email" /><Input id="email" /><Input id="email" />`, where the input renders `<input id={Astro.props.id} />`;
- `<Card /><Card />`, where the card renders `<h2 id="title" />`.

What depends on the props and slots it is given (`{Astro.props.open && <Card />}`, a slot's fallback) or on the page's route is not known in it: the page that renders it is checked for that. What a component reports, no component or page that renders it reports again. Its types match what it renders, so its module loads.

## In a page

Every page is checked with the components it renders, including pages that integrations add. In `astro dev`, a page is checked again as a file it reads changes. A page fails when it renders an id twice for certain, for example:

- `<Layout><h1 id="site-title" /></Layout>`, where the layout also renders `<h1 id="site-title" />`;
- `<Card /><Card />` in the page, where the card renders `<h2 id="title" />`;
- `<Toast id={Ids.toast} />` beside `<p id="toast" />`;
- `<Cond open />` beside `<dialog id="dlg" />`, where `Cond` renders `{Astro.props.open && <dialog id="dlg" />}`.

Unlike a component's own types, the page check knows what each tag passes:

- **Props and slots.** Each component is read with the props and slots its tag passes: `id={Astro.props.id}` with `<Toast id={Ids.toast} />`, a prop's default with `<Notice />`, `{Astro.slots.has("aside") && …}`. This follows components that pass them on (`<Toast id={Astro.props.target} />`, `<Toast {...Astro.props} />`, the `...rest` of `Astro.props`, `{...DEFAULTS}`).
- **Which components count.** A component counts when it renders for certain and its file is found as Vite finds it (relative path, alias, package, or a module that re-exports it, as in `<UI.Card />`), or when a constant chooses it (`const Comp = WIDE ? Wide : Narrow;`). A tag whose value is a string renders that element (`const { as: Tag = "div" } = Astro.props;`), and `Fragment` renders its default slot. An `.astro` component with `server:defer` renders its `fallback` slot. One imported from an SVG file is [unknown HTML](guide.md#elements-after-unknown-html).
- **What follows unknown HTML** (`<title>{title}</title>`, `{posts.map(…)}`) counts: the page check takes that HTML to leave nothing open. If it does, as when a component maps `items={[<Fragment set:html="<!--" />]}`, an element the browser drops into the comment is counted all the same.
- **Markup passed to a slot** counts each time the component renders that `<slot>` for certain, including ids it repeats itself (`<Layout><h1 id="x" /><h2 id="x" /></Layout>`). Children fill slots as Astro's compiler assigns them: `{SHOW && <p slot="aside" />}` fills `aside`, not the default slot, and `{OPEN ? <p slot="a" /> : <p slot="b" />}` fills the slot of the side its test takes.
- **A slot's fallback** counts when nothing is passed to that slot.
- **A slot named at run time** (`slot={name}`) may be any slot, so nothing the component it is passed to renders counts.
- **Markup passed as a prop** counts where the component renders that prop.
- **Templates outside `srcDir`**, or in a `node_modules` in it, which have no check of their own, have their own repeated ids counted here.

## From starbinddata

`starbinddata()` is a second integration, beside `starbind()`: it checks the data the templates write for scripts. It reports only what is certain.

### Options

Everything it reports is on, and each kind is turned off by an option that is `false`:

| Option              | What it turns off                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------- |
| `dataAttributes`    | JSON in `data-…` attributes ([Data outside an element of its own](#data-outside-an-element-of-its-own)) |
| `defineVars`        | `<script define:vars={…}>` (the same)                                                                   |
| `types.scriptEnd`   | [JSON that ends its script](#json-that-ends-its-script)                                                 |
| `types.unsupported` | [Data JSON does not carry](#data-json-does-not-carry)                                                   |
| `types.any`         | Data read as `any` ([Data read as another type](#data-read-as-another-type))                            |
| `types.mismatch`    | Data read as a type it is not of (the same)                                                             |

```js
starbinddata({ dataAttributes: false, types: { any: false } });
```

`types: false` turns off all four of the types. No type is read then, and TypeScript is not needed.

Data with a value JSON does not carry is not compared with the type it is read as, also with `unsupported: false`.

### What it needs

For the types, it needs TypeScript 7.1 or later and `@astrojs/ts-content-mapper` in the project, and the content mapper in the `tsconfig.json` at Astro's root, or in one that file extends:

```json
"contentMappers": [{ "package": "@astrojs/ts-content-mapper", "extensions": [".astro"] }]
```

Astro stops as it reads its config, except in `astro preview`, where one is missing:

- `add starbind() to integrations: it reads the templates starbinddata checks.`
- `install typescript 7.1 or later and @astrojs/ts-content-mapper in the project.`
- `add { "package": "@astrojs/ts-content-mapper", "extensions": [".astro"] } to "contentMappers" in tsconfig.json.`

### When it reports

Each report names its file and line, as a diagnostic of starbind does. An error fails a command; a warning is only logged.

- **`astro build`** fails with every error before it builds the pages. Where starbind has a diagnostic, the build stops there, and starbinddata reports nothing.
- **`astro sync`** writes the types, then logs the reports, and exits with 1 where one is an error. starbind's own diagnostics do not change the exit code.
- **`astro dev`** logs them once the server has started, and after each change those that were not there before it.
- **`astro preview`** and Vitest check nothing.

The types are those of the project of the `tsconfig.json` at Astro's root, as `tsc` reads them: a file it does not include is not checked. Where TypeScript itself fails, a command fails with its error, and `astro dev` logs it and goes on.

### JSON that ends its script

- `the data may end the <script> it is written in: add .replaceAll("<", "\\u003c") to the JSON.` An error, for a `<script set:html={JSON.stringify(data)} />` of any `type`, where some value of `data`'s type has a string with `</script>` in it, or `<!-- <script>`, after which the browser takes the script's own end tag for text. Written as `JSON.stringify(data).replaceAll("<", "\\u003c")`, the data is read the same, and [the elements after it stay required](guide.md#json-in-a-script).

A string is any that may hold a `<`: `string`, `any`, `unknown`, a literal type or a property's name with a `<`, and a key of `Record<string, T>`. Numbers, booleans, a `Date`, and literal types without a `<` have none. Where the text is a [build-time constant](guide.md#build-time-constants), it is reported only if that text does end the script.

### Data JSON does not carry

- `"tags" is a Map, which JSON writes as {}.` An error, for a value written in a `<script>` whose type has a `Map`, `Set`, `WeakMap`, `WeakSet` or `RegExp`. Write its entries, `[...tags]`, or the `source` of a `RegExp`. An `Error` is not reported: JSON has the properties of its own that it may have, such as `code`, and not its `message`.
- `"id" is a bigint, which JSON.stringify throws on.` The same, for a `bigint`. Write `String(id)`.
- `"[].since" is a Date in the script's type, which JSON.parse never gives back: write what JSON has for it on the server.` An error, where the type a script gives the data has a `Date`, `RegExp`, `URL`, `Map`, `Set`, `WeakMap`, `WeakSet`, `bigint`, `symbol` or function. JSON of a `Date` is a string: give it the type `string`, and make the `Date` of it in the script. A property that may be absent (`since?: Date`) is reported only where the template writes it.

The name is the path of the value in the data: `[]` is an item of a list, or a value of a `Record`. Of data that is one itself, the message says `the data`.

### Data read as another type

A script reads the data of its own component through starbind's reference to the `<script>`:

```ts
const prices: Price[] = JSON.parse(bind(document).prices.text);
```

- `the data is read as any, which no change is checked against: give it the type of what the template writes.` An error, where nothing gives the result a type.
- `the template writes { n: number; }, not { s: string; }.` An error, where the JSON of what the template writes is of no such type. Two types of one name are written with the file each is from.

[The specification](specification.md#data-in-scripts) says which reads are matched with which data, and how the types are compared. Elements found by `getElementById` or `querySelector` are not checked, nor is `JSON.parse` with a second argument, nor what is written with a second argument to `JSON.stringify`.

### Data outside an element of its own

- `data-points holds JSON, which HTML has an element for: write it to <script type="application/json">.` A warning, for a `data-…` attribute of an HTML element, custom elements among them, whose value is [JSON](specification.md#json): `<div data-points={JSON.stringify(points)}>`. A string or a number in one (`data-id={id}`) is not reported, nor is a component's prop.
- `define:vars makes the script inline, one for each copy, with no imports and no types: write the data to <script type="application/json">.` A warning, for `<script define:vars={…}>`. A `<style define:vars={…}>` is not reported.
- `define:vars makes an inline script the page's Content Security Policy blocks: write the data to <script type="application/json">.` The same, as an error, where Astro's `security.csp` is on: the script does not run.

## From starbindpage

`starbindpage()` is a third integration, beside `starbind()`: it checks the HTML of each template, of each component with those it renders, and of each [page](#in-a-page), for elements that name another by its `id`, and for those the browser does not leave where they are written. It reports only what is certain, and needs `starbind()` in `integrations`, and no other package.

Each report is an error, but [an id that no element has](#ids-that-no-element-has), which is a warning. It names the file and line of the element that is wrong. What a template alone decides is reported there once. What only the page or component that renders it decides, such as a `<form>` around it or a prop it passes, is reported with that one's file, `(in src/pages/index.astro)`: once, with the first it is found in.

`astro build`, `astro sync` and `astro dev` report as they do [from starbinddata](#when-it-reports): a build fails with every error before it builds the pages.

### Its options

Everything it reports is on, and each kind is turned off by an option that is `false`:

| Option                  | What it turns off                                                           |
| ----------------------- | --------------------------------------------------------------------------- |
| `references.buttonType` | [Buttons in a form](#buttons-in-a-form)                                     |
| `references.target`     | [Elements of another kind](#elements-of-another-kind)                       |
| `references.command`    | [Commands that do nothing](#commands-that-do-nothing)                       |
| `references.missing`    | [Ids that no element has](#ids-that-no-element-has)                         |
| `nesting`               | [Elements not where they are written](#elements-not-where-they-are-written) |

```js
starbindpage({ references: { missing: false }, nesting: false });
```

`references: false` turns off all four of its own.

### Buttons in a form

- `popovertarget on <button> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button".` For a `<button>`, or an `<input>` that is a button, with `popovertarget` or `commandfor` and another `type`, or none. The browser submits or resets the form instead, or does nothing.

A button is one of the form its `form` attribute names, wherever it is, or else of the `<form>` around it. With `form=""` it is of none, and works.

### Elements of another kind

- `popovertarget="menu" does nothing: <div id="menu"> at src/components/Menu.astro:3 has no popover attribute. Add popover to it.` The same for `command="show-popover"`, `hide-popover` and `toggle-popover`, which have no popover to act on.
- `command="show-modal" does nothing: <div id="confirm"> at src/components/Confirm.astro:1 is no <dialog>. Make it one.` The same for `close` and `request-close`. A `<dialog popover>` takes both kinds of command.
- `for="name" on <label> labels nothing: <div id="name"> at src/components/Field.astro:2 takes no label. Name a control, such as an <input>.` An `<input type="hidden">` takes none either. A custom element is not reported, as a script may make it a control.
- `form="search" leaves <input> in no form: <div id="search"> at src/components/Search.astro:1 is no <form>. Name one.` For any control with a `form` attribute, which counts over the `<form>` around it.
- `list="cities" on <input> suggests nothing: <ul id="cities"> at src/components/Cities.astro:1 is no <datalist>. Name one.`

### Ids that no element has

- `aria-describedby on <input> names "hint", an id that no element of the page has.` A warning, as a script may add the element. For `popovertarget`, `commandfor`, a label's `for`, `form`, `list`, `headers`, `aria-labelledby` and `aria-describedby`, and for each id of those that hold several.

It is reported only of a page, and only where all the page renders is known: no [unknown HTML](guide.md#elements-after-unknown-html), id or attributes, and no `server:defer`. An element in SVG or in a `<template>` that has the id is enough.

### Commands that do nothing

- `command="open" is no command the browser has: …` The browser has the six above, in any case. One of your own, which a script listens for, starts with `--`.
- `commandfor on <button> does nothing without a command.`, and `command on <button> does nothing without a commandfor.`

### Elements not where they are written

The browser's HTML parser does not let every element be in every other. It says nothing, and what the page then has is not what the template writes: styles and scripts that count on one being in the other fail.

- `<div> is not in the <p> at src/pages/index.astro:7: the browser ends the <p> before it. Move it out.` The same for an `<a>` in an `<a>`, a `<button>` in a `<button>`, and the like.
- `<div> is not in the <tr> at src/components/Row.astro:1: the browser moves it before the table. Move it out, or into a <td>.`
- `the browser makes no <form> in the <form> at src/pages/index.astro:7. Move it out.` The same for a `<select>` in a `<select>`.
- `the browser makes no <tr> outside a <table>. Put it in one.` The same for the other parts of a table. A component that is one is not reported on its own, only on a page that places it outside a table.

What is in an element the browser makes none of is not reported again, nor is what comes after an element that has ended the one both are written in: of `<p><div></div><ul></ul></p>`, the `<div>` is reported. Nor is one that the parser may read otherwise:

- an `<input>` in a table whose `type` is not known, which may be `hidden`;
- what is given to a component or a function that is not known (`{items.map((item) => <tr>…</tr>)}`), of what is around that: it may put it in another element;
- what comes after a `set:html` that is not known, of what is around it: it may leave another element open;
- one that ends an element `set:html` renders, as HTML may leave out its end tag.

### What is not certain

- An element that may not render is reported where it is wrong whenever it does: `{open && <form><button popovertarget="menu">…</button></form>}`.
- An attribute whose value is not a [build-time constant](guide.md#build-time-constants), or that a spread not known may set, is not reported on. Nor is what is written in HTML (`set:html`), or by a package's component; both count as elements that others name.
- An element named that may not render is reported only where no other can have its id instead: on a page with no [unknown HTML](guide.md#elements-after-unknown-html), id or attributes, and no `server:defer`.
- A page that exports `partial`, unless as `false`, is checked as a component is: a script puts it in another page, whose elements may be around it and have the ids it names.
- In a `<template>`, an element is of no form outside it, and nothing outside it names one inside. What one in it names is in the same `<template>`, or in the page, where a script puts its content; nothing is reported by an element of another `<template>`, which a script may not put there.

## Reported by Astro

Astro, not starbind, reports a template it cannot build (one its compiler cannot parse, whose module Vite cannot transform, or with an invalid regular expression, such as `/(/`), and a component whose import finds no file. The template binds nothing until it is mended. In `astro dev`, a component whose import finds no file binds nothing until the file is created and the component is edited again. Where the file was there and has been removed, as by a change of branch, adding it again is enough, unless the component was edited in between.
