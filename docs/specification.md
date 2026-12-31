# Template specification

Exact rules for how starbind reads a `.astro` template and types its `Refs`. For an overview, see [README.md](../README.md); for usage, the [guide](guide.md); for what fails a build, [Diagnostics](diagnostics.md). The rules of the integrations beside it are in [starbinddata](starbinddata.md) and [starbindpage](starbindpage.md).

Terms used throughout:

- A **build-time constant** is an expression whose value the source and the build alone decide. starbind evaluates it as JavaScript would ([Build-time constants](#build-time-constants)).
- A value that is not a build-time constant is **not known**: starbind leaves it to run time.
- **Unknown HTML** is HTML the build does not decide, such as what `{content}` renders ([Unknown HTML](#unknown-html)).
- An object or array **written `as const`** is one asserted `as const` or `<const>`, which TypeScript reads the same.

## Which elements are bound

An `id` is bound when it is on an element this template renders, written in HTML (`id="x"`, `id=x`) or as an expression ([Ids from expressions](#ids-from-expressions)).

- Attribute names are not case-sensitive: `ID="x"` is an `id`.
- Of two `id`s on one element, the browser keeps the first.
- A `<script>` with an `id` is rendered as written (Astro processes only a `<script>` with no attribute but `src`), and so is a `<style is:inline>`: their `id`s are bound.

A component tag whose value is a build-time constant string (`const Tag = "h2";` and `<Tag id="x" />`) renders an element of that name, as Astro renders it:

- Its props are its attributes, in the order of their keys. Of two with one name, the last gives the value: `<Tag {...rest} id="x">` renders the keys of `rest`, then `id`.
- The browser keeps the first of them named `id`, in any letter case, whose value is not `null` or `undefined`: `<Tag {...{ id: null, ID: "x" }}>` is `x`.
- The children of all its slots are its content.
- A spread whose properties are not known, before the last `id` written or after it, may give an `id` the browser keeps in its place (`<Tag {...rest} id="x">`, `<Tag id="x" {...rest}>`): the last `id` written is nullable.

Astro renders a custom element (`<my-el id="x">`) from its props in the same way. What is said below of an empty `id`, of an `id` after a spread and of an `id` with `&` is for the other elements.

Not bound:

- An `id` that renders none: `id={}`, or one whose value is `null` or `undefined` (`id={undefined}`, or a constant that is).
- An empty `id` without a value (`<p id>`) or from an expression (`id={""}`).
- An `id` after a spread on an element whose properties are not known (`<div {...rest} id="x">`): the spread may give an earlier `id`, which the browser keeps. Write the `id` first. A spread whose properties are known gives them as if written: `<div {...{ id: "r" }} id="x">` is `r`.
- A component's `id` prop (`<Card id="x" />`), and an `id` on `<slot>` (but `<slot is:inline>` is an element, and is bound).
- Anything inside `<template>`, `<noscript>`, `<textarea>`, `<title>`, `<iframe>`, `<xmp>`, `<noembed>`, `<noframes>` or `<plaintext>`, as HTML elements (not inside SVG or MathML): the browser makes no elements of their content.
- Anything inside an element, a component or a `<Fragment>` with `set:html` or `set:text`, which Astro renders in place of the children (a `<slot>` renders its own children either way).
- What `set:html` renders, even when its value is a build-time constant ([Markup left unfinished](#markup-left-unfinished)).
- A `<style>` without `is:inline`, which Astro processes itself, except inside `is:raw` (below); the content of a `<script>` or `<style>`; and the frontmatter.
- What never renders: content whose condition is a build-time constant that does not render it ([Conditions that are build-time constants](#conditions-that-are-build-time-constants)).

### `is:raw`

Markup inside an element with `is:raw`, which Astro renders as written, is read as the browser reads it: its elements with an `id` are bound as well, `<script>` and `<style>` included.

Not supported, here and in what `set:html` renders: a `<script>` whose text has `<!--` and then `<script`. The browser takes the next `</script>` for text of the script, and starbind takes it for its end, so an element written after it in the script may be bound, though the browser makes none. Write `\x3C!--` or `\x3Cscript` in the script's strings.

### Ids from expressions

An `id={…}` that is a build-time constant renders its text, as Astro renders it (`String(value)`): `id={1}` → `1`, `id={true}` → `true`, ``id={`step-${N * 2}`}`` → `step-4`. Astro escapes it, so the browser reads it as evaluated. One that is not, in whole or in part, is set at run time ([Ids set at run time](#ids-set-at-run-time)).

### Ids set at run time

An `id` with values that are not known is a function of them: `ui.row(item.id)` finds the element whose id is `row-${item.id}`.

- The text that is a build-time constant stays in the function. Each value that is not known is a parameter, typed `string | number`, and joins the id as its text (`String(value)`).
- In a template literal, each `${…}` is a value. `+` joins a value when a string is on its other side (`"row-" + item.id`). `+` between values that may both be numbers may add them, so the whole is one value (`1 + count`). Any other expression is one value.
- A parameter is named for its expression's words (`item.id` → `itemId`, `getId(item)` and `await getId(item)` → `getId`, `item["kind"]` → `itemKind`), else `value`. A name a module cannot declare, as Vite's parser reads it (a reserved word, one reserved in strict code, `eval`, `arguments`), gets `Value` after it: `this.default` → `defaultValue`, `this.yield` → `yieldValue`. A repeated name gets a number: `a`, `a2`, `a3`.
- The function finds the element on each call, so it returns `T | null`. For an empty id, which no element has, it returns `null`.

## Identifiers

Ids, as the browser reads them, become camelCase identifiers:

- Any character an identifier cannot hold, and `_` and `$`, separates words: `plan-type`, `plan_type` and `plan.type` are all `planType` (and so cannot be used together in one template).
- A character an identifier cannot start with, such as a digit, gets `_` before it (`2nd-step` → `_2ndStep`).
- An `id` that is [bound](#which-elements-are-bound) must have at least one letter or digit.
- A bound `id` written on an element in HTML (`id="…"`, `id=…`) must not have `&`, which may start a character reference. Write an id with `&` as an expression (`id={"a&b"}`): Astro escapes it, so the browser reads `a&b`, named `aB`. So it does with the props of a tag whose value is a string (`<Tag id="a&b" />`).
- An `id` set at run time is named for its text, the values in it read as separators (`row-${item.id}` → `row`, `${a}-label` → `label`). With no letter or digit in its text, it is named for its values (`${item.slug}` → `itemSlug`).

## Required and nullable references

- **Required** (looked up once when `bind(root)` runs; throws if missing): an element that always renders, with no unknown HTML before it, even if it also appears elsewhere where it may not. An element always renders when it is:
  - in the markup;
  - in what a `{…}` is known to give (`{<p id="x" />}`);
  - in an item of an array a `{…}` writes (`{[<p id="x" />, <b id="y" />]}`), each being as a `{…}` of its own, also where `.filter(Boolean)` filters the array. Not so where an item with a test in it may change what another reads: it assigns, or calls what is not known to change nothing, such as a function of the template or a method of what another call gives;
  - in every branch of a ternary (`{a ? <input id="x" /> : <textarea id="x" />}` is `HTMLInputElement | HTMLTextAreaElement`);
  - in the default slot of a `<Fragment>`, by any name: its children but those with a `slot` ([Slots](#slots) says which children pass which slot);
  - among the children of a component that always renders them ([Components in the types](#components-in-the-types)).
- **Nullable** (looked up on every access via a live getter; `T | null`): an element that may be absent. That is an element:
  - in an expression that may not give it (`{a && …}`, `{a ?? …}`), or whose value is not known (such as what a function written in the source, or one that is not known, is passed or returns);
  - among a component's children, where the component may not render them, or is not read ([Components in the types](#components-in-the-types));
  - in a component's props (`<Layout sidebar={<nav id="side-nav" />} />`), also in an array or an object there (`<Tabs items={[{ label: "A", content: <p id="panel" /> }]} />`), which the component renders where and if it chooses;
  - in a `<slot>`'s fallback content;
  - after unknown HTML ([Unknown HTML](#unknown-html)).
- **Reasons.** The doc comment of a nullable reference, in the declaration, says why it is: `(nullable: …)`, with each reason once, separated by `;`. For an id on many elements, they are the reasons of all of them. An element has those of the first group that hold for it, or, where none does, those of the second:
  - what it is in may not render it:
    - ``in a `{…}` that may not render it``;
    - `passed to a component that may not render it`: among its children or in its props;
    - `` in the fallback of a `<slot>` ``;
    - `the frontmatter may return` ([A frontmatter `return`](#a-frontmatter-return));
  - it renders, but the browser may have no element of it, or one with another id:
    - `after unknown HTML`, in the template or in the component it is passed to;
    - `after HTML that may leave markup unfinished`: HTML that is known, but renders only one way a test goes (`{a && <Fragment set:html="<!--" />}`);
    - `where a component's HTML may keep it out of the document`: in a `<template>`, or where the browser makes none of it ([Components in the types](#components-in-the-types));
    - `` a spread may set another `id` ``.
- **Live getters.** An element rendered after `bind` is found on access, and no reference to a removed one is kept.
- **Functions** (looked up on each call; `T | null`): an id set at run time ([Ids set at run time](#ids-set-at-run-time)).

### Unknown HTML

Unknown HTML is:

- what a `{…}` renders whose value is not a build-time constant (`{content}`, `{f()}`, `{items.map(…)}`, `{label || …}` where it renders `label`), and any `{…}` that awaits a value outside the markup it writes (`{await f()}`, `{(await user) && …}`, but not `{user && <img src={await user.avatar()} />}`);
- what `set:html` renders of such a value, but [JSON](#json) with no `<` left in it;
- what `define:vars` writes of such a value into a `<script>` (`<script define:vars={{ theme }}>`);
- a `<slot>`;
- a component. In the types, one whose template is read is so only in part ([Components in the types](#components-in-the-types)).

It may be any HTML, so it may leave markup unfinished: a comment, an element whose content is text, a tag, `<svg>` or `<math>`. Whether the browser makes an element of what follows, and in which namespace, is then not known. So every element after it is nullable, typed in each namespace it may be made in ([Tag types and namespaces](#tag-types-and-namespaces)), and renders for certain nowhere, but in the check of a page ([Ids rendered twice](#ids-rendered-twice)).

Not unknown HTML:

- What a `{…}` writes that can only be a primitive, which Astro renders as text: a template literal (``{`${count} items`}``), `String(…)`, and what an arithmetic, bitwise or comparison operator gives, or `!`, `typeof`, `void`, `delete`, `in` or `instanceof` (`{count + 1}`, `{a > b}`), and `join` of an array it writes, also through the array's methods that give an array (`{[first, last].filter(Boolean).join(" ")}`). So is the name of a `const` of the frontmatter that can only hold a primitive (``const label = `${count} items`;`` and `{label}`): each value its `?:`, `&&`, `||` or `??` may give is one of these, a build-time constant that is a primitive (``title ? `${title} | ${SITE}` : SITE``), or the name of another such `const`. One that awaits a value can only hold a primitive where the whole is a template literal or what such an operator gives (``const label = `${await count()} items`;``). Any other name whose value is not known is unknown HTML: a prop, a `let`, a `const` that a function in the `{…}` declares, or one that may hold such a value (`const heading = title || "Untitled";`). After a tag, an end tag or a comment [left unfinished](#markup-left-unfinished), which it may finish, the text is unknown HTML.
- A falsy value `&&` renders (`{a && …}`), which is no HTML.
- An element with an attribute whose value is not known (`<my-el data-kind={kind}>`, `<img src={await user.avatar()} />`), which Astro escapes.
- A ternary, whose sides are known.

### Components in the types

The types read the template of a component, with the components it renders, for the elements passed to its slots, and those after it: whether they render, and in which namespace. It is read in the frame its tag passes, as on a page ([Components](#components), [Props](#props), [Slots](#slots)).

- An element among the component's children is as if written where the `<slot>` that renders it is. In `<Layout><script id="x" /></Layout>`, `<script>` is `HTMLScriptElement` where the layout has `<body><slot /></body>`, `SVGScriptElement` where it has `<svg><slot /></svg>`, and either where it has both, or one on each side of a test not known.
- It is nullable where the component may not render the `<slot>` (`{open && <slot />}`, `{items.map(() => <slot />)}`, or a frontmatter that may return), and where the elements the component has around it may have the browser make none of it, or put it in no document: in a `<template>`, a `<form>` in a `<form>`, or a `<tr>` in no `<table>`. That is no diagnostic of the template that passes it ([Ids on no element](#ids-on-no-element)).
- An element after the component is read by what is around it and what the component leaves open: in `<Card /><a id="x" />`, `<a>` is `HTMLAnchorElement`, and required, where the card has no unknown HTML and closes each `<svg>` it opens.
- Unknown HTML in the component is as anywhere: after `{Astro.props.title}` where the title is not known, a `<slot>` may be in any namespace, until a breakout tag such as `<body>` or `<div>` ([Tag types and namespaces](#tag-types-and-namespaces)), and what is in it is nullable. So is markup it leaves unfinished. `{String(title)}` is not unknown HTML.
- An id that repeats among the component's children or after it is a diagnostic only of the check with the components it renders ([Ids rendered twice](#ids-rendered-twice)).

These are nullable and typed in each namespace, as after any unknown HTML:

- the children of a slot the component does not render, or that it passes in a prop of another component;
- the children of a component, and what follows it, where its template is not read:
  - one no `.astro` file gives, or whose value is not known;
  - one within itself;
  - one with `server:defer`;
  - one passed a slot named at run time;
  - one that may render a slot elsewhere than where a `<slot>` is: its code reads `Astro.slots` for more than `Astro.slots.has(…)`, reads `Astro` other than by the name of a property (`const { slots } = Astro;`, `f(Astro)`), or has a `<slot>` named by an expression;
- markup in a component's props.

### JSON

`set:html={scriptJson(value)}`, with the `scriptJson` of `starbind/json`, renders text whatever `value` is, like the text above: what follows it is as if the text were written, and after markup [left unfinished](#markup-left-unfinished), which it may finish, it is unknown HTML. `scriptJson(value)` is `JSON.stringify(value).replaceAll("<", "\\u003c")`, and is known by the import of the frontmatter that declares its name: `import { scriptJson } from "starbind/json"`, or `{ scriptJson as write }`. One imported from another module, which exports it again, or called through a namespace (`import * as json`) or a `const` (`const write = scriptJson;`) is a function like any other.

So does `JSON.stringify(…)` with one or more `.replace(…)` or `.replaceAll(…)` after it, where they leave no `<`:

- One of them replaces each `<`: `.replaceAll("<", …)`, or `.replace` or `.replaceAll` of a regular expression with the flag `g`, without `y` or `v`, whose pattern is `<`, `\x3c`, `\u003c`, or one class that matches it (`/[<>&]/g`).
- Neither what it writes nor what one after it writes has a `<`. `` $` ``, `$&` and `$'` write a part of the JSON, which may have one.
- The arguments of each are a string or a regular expression, then a string, written as literals.

In both, a `.replace(…)` or `.replaceAll(…)` after it that writes a `<` may put one back, and `( )`, `as`, `satisfies`, `!` and `<T>` change nothing. A name is followed to what it is written as where it is a `const` the frontmatter declares at its top as a name alone, and no function around the expression declares it. `JSON` is JavaScript's own, not a name the frontmatter or such a function declares, and `scriptJson` is the imported one, not a name such a function declares.

Any other `set:html` whose value is not known renders unknown HTML: `JSON.stringify(value)` alone, one that replaces only the first `<` (`.replace("<", …)`) or only `</`, and what a function the source declares returns. The value of the expression is not known all the same: in `{JSON.stringify(value).length > 2 ? a : b}`, either may render.

### Markup left unfinished

What `set:html` renders when its value is a build-time constant binds nothing, but is read as the browser reads it. Markup it leaves unfinished (an element whose content is text, such as `<textarea>`; a comment; a tag; an end tag) is finished by what follows it, and the browser makes no elements of what follows until then: after `<Fragment set:html="<!--" />`, the markup up to a `-->` is a comment.

What may render any number of times (`{items.map(() => …)}`, markup passed to a function) is read as the browser reads it rendered any number of times:

- Markup it leaves unfinished across itself (`{items.map(() => <Fragment set:html="<!--" />)}`) reads differently with the number of times it renders, which is not known: the elements after it are nullable.
- Each time it renders, it may close one more of the elements open before it, so it is read up to as many times as elements are open before it, and once more. If it still leaves the browser somewhere new then, other than deeper inside the elements it left open (`<div>{f(<Fragment set:html="</div><span><div>" />) && …}</div>`), the elements after it are as after unknown HTML.

### Conditions that are build-time constants

In `{test && …}`, `{test || …}` and `{test ?? …}`, the content renders when the test is, respectively, truthy, falsy, or `null` or `undefined`. In `{test ? a : b}`, `a` renders when the test is truthy, else `b`. This holds wherever they are: in the markup, nested, in an attribute's value, in a prop's default. The other side of `&&`, `||` and `??` renders the test's value.

A test that is a build-time constant (`const SHOW = true;` and `{SHOW && <p id="x" />}`, `{import.meta.env.PROD ? … : …}`, `{Kind.B === "bee" && …}`) either renders the content, or the branch, as if written alone, so that it is required where that would be; or never renders it, so that it is not bound at all.

A test made of the props is not a build-time constant in the types, which hold for every page ([Build-time constants](#build-time-constants)): its content is nullable.

### A frontmatter `return`

A frontmatter `return` ends the component's function before its template, which Astro then does not render, whatever it returns (a `Response` such as `Astro.redirect(…)`, or a value Astro refuses).

- It returns for certain when what is known reaches it, and it returns whatever its value is (`return Astro.redirect("/");`, `if (!LOGGED_IN) return …;` with a constant `LOGGED_IN` that is false, `try { return …; } finally {}`): nothing is bound, and nothing renders for certain.
- It may return when a test not known may reach it (`if (!user) return …;`), or when it is inside a `try` whose `catch` may catch what its value throws (`try { return JSON.parse(input); } catch {}`): every element is nullable, and nothing renders for certain.
- A `return` in a function the frontmatter declares is that function's.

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
  - Inside MathML's `<annotation-xml>` whose `encoding` is `text/html` or `application/xhtml+xml`, written or as a build-time constant (`encoding={HTML ? "text/html" : "x"}`).
- An HTML breakout tag inside SVG or MathML (`<p>`, `<span>`, `<div>`, `<font>` with `color`, `face` or `size`, and the like) closes the SVG and MathML elements it is in, up to one whose content is HTML. Where such a tag may or may not render (`{a && <p />}`), the elements after it are typed by both namespaces; one that never renders closes nothing. The end tags `</p>` and `</br>` close them as well.
- `<image>` in HTML is `<img>`, as the browser makes it.
- Consequently, `<a>` is `HTMLAnchorElement` in HTML and `SVGAElement` inside `<svg>`.
- After unknown HTML, which may leave `<svg>` or `<math>` open ([Unknown HTML](#unknown-html)), an element is typed in each namespace the browser may make it in: `<button>` is `HTMLButtonElement | SVGElement | MathMLElement`. A breakout tag stays HTML, and leaves the browser in HTML, until an end tag may close an element that HTML left open; so do `</p>` and `</br>`: in `<p>{title}</p><button id="x" />`, `<button>` is `HTMLButtonElement`.
- After unknown HTML, the end tag of `<svg>`, `<math>`, or an element in them whose content is HTML (`<foreignObject>`) may close one that HTML left open, so the elements after it are typed in each namespace: in `<svg>{icon}</svg><a id="x" />`, `</svg>` may close an `<svg>` of `icon`, and `<a>` be in the outer one. It does not where it closes an element opened since (`{icon}<p /><svg></svg><a id="x" />`), or where an HTML element opened since is still open, in which the browser ignores it. The end tag of any other element but `<p>` and `<br>` is taken to close no such element.

## Unions and repeated ids

- An element bound in several places with different tags is typed by the union of their interfaces.
- Ids set at run time whose text and values fall in the same places (`row-${a}` and `row-${b}`) are one id: one function, named for the values of the first.
- A function is typed by every element whose id its values may make, since `bind` finds the first: `row-${id}` also by the element of `id="row-head"`, and `${slug}` by every element of the template. An id that is a build-time constant is typed by its own elements only.
- Otherwise an `id` is one reference however many times it renders (in elements that may be absent, or inside `.map`): it is typed by all its elements, and `bind` finds the first. To reach elements that render many times, give the element that holds them an `id` and reach them through it (`ui.photoCards.children`), or give each its own id from its item, set at run time (``id={`photo-${photo.id}`}`` → `ui.photo(photoId)`).

## Ids on no element

Of some tags in others, the browser makes no element, wherever the component is placed, and `bind` would find none for the reference their `id` has. An `id` on one, bound as any other, is a diagnostic at its tag, as HTML elements:

- a `<form>` in a `<form>`, however deep;
- a `<select>` in a `<select>`, but in an `<applet>`, `<marquee>`, `<object>`, `<table>` or part of a table in that one, SVG's `<foreignObject>`, `<desc>` or `<title>`, or MathML's `<mi>`, `<mo>`, `<mn>`, `<ms>`, `<mtext>` or `<annotation-xml>`;
- a `<head>` in any element but `<html>`;
- a `<frame>` in any element but `<html>`, unless it is in a `<frameset>`;
- a `<frameset>` in an `<applet>`, `<body>`, `<button>`, `<dd>`, `<dt>`, `<li>`, `<listing>`, `<marquee>`, `<object>`, `<pre>`, `<select>` or `<table>`.

The elements are those the template itself opens. The inner `<form>`'s end tag, and the start tag of the inner `<select>`, or of an `<input>` or a part of a table in a `<select>`, end the outer one: the browser makes an element of the next `<form>` or `<select>` in it, whose `id` is no diagnostic.

Not diagnostics:

- An `id` whose tag the browser makes an element of in some render: where the outer element may not render (`{open && <Fragment set:html="<form>" />}<form id="x" />`), or [unknown HTML](#unknown-html) between the two may end it.
- One on a tag that the elements a page or another component opens around the component have the browser drop.

## Ids rendered twice

HTML requires an id to be unique. An id that is a build-time constant and renders twice for certain is a diagnostic, at the second. Each time its owner renders, these render for certain:

- An element that always renders (not nullable, see [Required and nullable references](#required-and-nullable-references)) and that the browser keeps wherever the component is placed. Not so `<html>`, `<head>`, `<body>`, `<form>`, `<select>`, `<frame>`, `<frameset>`, and the parts of a table (`<caption>`, `<col>`, `<colgroup>`, `<tbody>`, `<thead>`, `<tfoot>`, `<tr>`, `<td>`, `<th>`): the browser may drop them, or merge them into another, depending on what is open around them, the page's elements included. The elements the template opens around one keep it, wherever the component is placed:
  - a part of a table, in a `<table>`;
  - a `<select>`, in an `<applet>`, `<marquee>`, `<object>` or `<table>`, SVG's `<foreignObject>`, `<desc>` or `<title>`, or MathML's `<mi>`, `<mo>`, `<mn>`, `<ms>`, `<mtext>` or `<annotation-xml>`, nearer than any `<select>` it opens: a `<select>` the page opens is not reached.
- Content whose condition is a build-time constant, on the side it renders, as if written alone.
- Of a ternary whose test is not a build-time constant, the ids each of its branches renders for certain, as many times as the branch that renders them the fewest times: once where each branch has one element with the id, twice where each has two.

Diagnostics:

- `<p id="x" /><b id="x" />`
- `<p id="x" /><b id={"x"} />`
- `<p id="x" />{a ? <b id="x" /> : <i id="x" />}`
- `{SHOW && <b id="x" />}` beside `<p id="x" />`, with `const SHOW = true;`
- `<table><tr id="x" /><tr id="x" /></table>`

Not diagnostics, since whether the id renders twice is decided at run time or by where the component is placed:

- `{a ? <p id="x" /> : <b id="x" />}`
- `{a ? <i id="x" /> : <><i id="x" /><s id="x" /></>}` (twice only when `a` is false)
- `<p id="x" />{a && <b id="x" />}`
- `{items.map(() => <li id="x" />)}`
- `{content}<p id="x" /><b id="x" />`, in the template's own check (`content` may leave a comment open; a page counts them, see [Pages](#pages))
- `<tr id="x" /><tr id="x" />` (outside a table, the browser drops them), `<form id="x" /><form id="x" />` (in the page's `<form>`, it drops the first)
- Ids set at run time, or made of props, in the template's own check.
- Elements that scripts or other components add.

### Pages

A page (the `.astro` template of a page route Astro resolves, in `src/pages` or added by an integration) is checked with the components it renders, each in its frame: the props and slots the tag that renders it passes, which are build-time constants there ([Build-time constants](#build-time-constants)). A page itself is passed props not known, and no slot. What renders for certain is as above, each value and test evaluated in the frame it is written in, with the rules below.

[Unknown HTML](#unknown-html) is taken to leave nothing open here, so what follows it renders for certain as if it were not there: `{content}<p id="x" /><b id="x" />` is a diagnostic of the page. If that HTML does leave a comment or an element open (`<List items={[<Fragment set:html="<!--" />]} />`, where `List` renders `items.map(…)`), what the browser then drops is counted all the same. After a comment, a tag or an end tag [left unfinished](#markup-left-unfinished), which unknown HTML may finish, nothing renders for certain.

#### Components

A component tag's value, in its frame, is one of:

- a component: `<Card />`, `<UI.Card />`, `<UI.nested.Card />` through `import * as` and `export * as`, or one a constant chooses (`const Comp = WIDE ? Wide : Narrow;`);
- a string, which renders an element of that name, with its props as its attributes and the children of every slot in it as its content ([Which elements are bound](#which-elements-are-bound)): `const { as: Tag = "div" } = Astro.props;` and `<Tag id={…}>`;
- `Fragment`, which renders its default slot.

A component's template is the `.astro` file its import names, found with Vite's resolution (relative paths, aliases, packages; with `?container` as without) and through the modules that re-export it (`export { default as Card } from`, `export *`, `export default` of an import).

- A component renders, each time, what its template renders for certain, in a frame of its own.
- A component that renders itself renders nothing more within itself.
- A component that no `.astro` file gives, such as a function, renders unknown HTML ([Unknown HTML](#unknown-html)).
- A component whose value is not known, such as the one Astro makes of an SVG file (`import Icon from "./icon.svg"`), or that is passed a slot named at run time, renders unknown HTML ([Unknown HTML](#unknown-html)).
- An `.astro` component with `server:defer`, a server island, renders its `fallback` slot: its own HTML is another request's.

#### Props

A component's tag passes each attribute as Astro does:

- without a value, `true`;
- a string, as written (`id="x"`), without reading character references;
- markup not in `{…}` (`a=<b />`), as the string `[JSX]`;
- an expression, as its value in the frame of the template that writes it (`id={Ids.toast}`, `id={null}`, `opts={{ id: "o" }}`, `id={Astro.props.target}`); `id={}` passes `undefined`;
- of two with one name, the last.

A prop whose value depends on a test not known (`size={big ? "lg" : "md"}`) is not known, like any expression that does ([Build-time constants](#build-time-constants)). Each way the test goes is read where the prop has markup in it ([Markup in props](#markup-in-props)) or a spread passes it (`{...(big && { size: "lg" })}`).

The objects it passes are known in the component as they are, also through the names the component destructures (`const { opts } = Astro.props;`). But an object that may change, bound to a name, passes known only as an object (`links={LINKS}` with `const LINKS = [{ id: "a" }];`).

A spread passes the properties of its value, over the props before it:

- the props of the template that writes it (`{...Astro.props}`), or their rest, without those its pattern reads (`const { skip, ...rest } = Astro.props;` and `{...rest}`);
- an object's (`{...DEFAULTS}` with `DEFAULTS` written `as const`);
- an array's items, and a string's characters;
- from a value whose properties are not known, any prop.

A prop not passed is `undefined`, and a destructured one takes its default.

#### Markup in props

Markup passed as a prop (`<Layout sidebar={<nav id="side-nav" />} />`) renders where the component renders that prop for certain (`{Astro.props.sidebar}`), in the frame of the template that wrote it. Where the component gives it to what is not known (`{f(sidebar)}`), it may render, in unknown HTML. Of a ternary whose test is not known (`sidebar={a ? <nav id="nav" /> : <aside id="nav" />}`), one side renders, as in the markup ([Ids rendered twice](#ids-rendered-twice)).

#### Slots

A tag's children pass slots as Astro's compiler passes them:

- An element passes the slot its first `slot` with a value names. With no `slot`, or a `slot` without a value, it passes the default slot.
- A `slot={…}` names the slot its value's text names: `slot={null}` names `null`.
- White space, comments and `{}` pass none.
- Children that name one slot as text fill it together.
- A `{…}` passes slots by the elements with a `slot` that the compiler finds in it. The compiler looks in the element the `{…}` is; both sides of a ternary; the right side of `&&`, `||` and `??`; inside `( )`; what an arrow returns, and what a function a call is passed returns; a call's other arguments and its receiver; an array's items. It does not look inside a fragment, nor in a function called where it is written. By what it finds, the `{…}` passes:
  - with none, the default slot;
  - with one, that element's slot, for all of the `{…}` (`{SHOW && <p slot="aside" />}` passes `aside`);
  - with more, with an array of them, or with one named by what a function in it declares (`{items.map((i) => <p slot={i.slot} />)}`), the slots its value gives as it renders. A ternary gives the side its test takes (either, for a test not known). `&&`, `||` and `??` give their right side where it renders, else their left side, which may pass any slot if it is an object or not known. An array gives each of its items'. Any other value may pass any slot.

The passes are made in this order: the default slot, the slots named as text, those named by an expression, then those a `{…}` gives as it renders. A pass replaces any earlier one of its name. A pass not known may replace any, and one that a test not known may make may replace the one of its name.

A `<slot>` renders for certain, each time:

- the children passed to it, in the frame of the template that passed them;
- its fallback, when nothing is passed to it;
- neither, when a pass not known may be it.

A `<slot>` whose name is not known renders unknown HTML. `Astro.slots.has(name)` is whether the tag passes that slot.

#### Components checked as pages

A template under `srcDir` that is no page and renders components is checked as a page is, whether a page renders it or not. Its props and slots, and the route, are not known in it: each `<slot>` of it renders unknown HTML, in which its fallback may render, and `Astro.slots.has(name)` is not known.

- `<Label id="x" /><Input id="x" />`, where each renders an element with `id={Astro.props.id}`, and `{Astro.props.a ? <Card /> : <Card />}<Card />`, where the card renders `<h2 id="title" />`, are its diagnostics.
- `{Astro.props.a ? <Card /> : <><Card /><Card /></>}` and `<Card /><slot><Card /></slot>` are not: the page that passes the props and slots is checked for them.

#### What the page check reports

When a template under `srcDir` renders one id twice in its own elements, rendered once, that is the template's own diagnostic, and the page check counts only the first of the two. So it does with what a component [checked as a page](#components-checked-as-pages) renders twice with those it renders, and so does the check of each component that renders it. What a template renders from its props or its slots, or as markup another passed it, is no template's own, and the page check checks it. A template outside `srcDir`, or in a `node_modules` in it (a page an integration adds, a package's component), has no check of its own: the page check checks the ids it renders twice (`<i id="x" /><b id="x" />` in a package's component the page renders).

Each is reported in the lines of the page, or of the component ([examples](diagnostics.md#in-a-page)). `astro build` fails with all of them, after those of the templates.

## Build-time constants

starbind evaluates every expression the build decides, and leaves to run time only what it does not. A build-time constant is an expression whose value these alone decide, as JavaScript would compute it:

- **The source**:
  - literals; `undefined`, `NaN` and `Infinity`; `this`, which is `undefined`, as at the top of any module, also in a function around the element ([Left to run time](#left-to-run-time)); in a class, it is known where the build makes the class or its object;
  - the names the frontmatter declares at its top level with `const`, and its imports, each evaluated in turn (`const PREFIX = "order"; const PLAN = PREFIX + "-plan";`);
  - what the modules it imports export ([Imports](#imports));
  - objects and arrays written `as const`, and those in them;
  - `enum`s and `const enum`s ([Enums](#enums)), TypeScript `namespace`s ([Namespaces](#namespaces)), and the `static readonly` properties of classes ([Classes](#classes));
  - `Fragment`, also through a name (`const Wrap = Fragment;`).
- **The standard library**, called with `new` or without ([The standard library](#the-standard-library)).
- **The build**:
  - `import.meta.env` as the server's modules read it: Vite's `MODE`, `DEV`, `PROD`, `BASE_URL` and the variables of its `envPrefix`; `SSR` (`true`); what `define` sets in `import.meta.env` (Astro's `SITE`, `BASE_URL`, `ASSETS_PREFIX`); and, over them, the other variables of the env files and of the process (those without the prefixes), which Astro sets for the server, loading them with its Vite's `loadEnv` from `vite.envDir`, else the root. A variable none of these sets is `undefined`.
  - A `define` that sets one key of `import.meta.env` to what is not known (`"import.meta.env.CODE": "globalThis.code"`, a global of the server) makes all of `import.meta.env` not known, since Vite writes it as one object at the start of each module. The keys Astro writes in place (`SITE`) stay known.
  - `Astro.site`: the configured `site` as a `URL` (`Astro.site.hostname`), else `undefined`. `Astro.generator`: `Astro v` and the version of the app's Astro (`Astro v7.5.2`).
  - Astro's config, as every integration's setup leaves it.
- **The frame**, where a template renders:
  - the props it is passed: `Astro.props`, also through a name (`const props = Astro.props;`), and the names its frontmatter destructures from it, with their defaults;
  - the slots it is passed: `Astro.slots.has(name)`;
  - in a page and the components it renders, what the route that renders the page decides: `Astro.routePattern` (`/blog/[slug]`), `Astro.isPrerendered`, and `Astro.params`, which is `{}` for a route with no parameter. For a page that two routes render, none of these is known.

  A template's types cannot know the frame, as they hold for every page it renders in; the page check knows it ([Pages](#pages)). `Astro.url`, `Astro.request` and the rest, which are the request's and which a rewrite may change, are not known.
- **Operators**, as JavaScript evaluates them:
  - arithmetic, bitwise and comparison operators (`==` and `!=` converting as JavaScript does), `in`, `instanceof`, `!`, `-`, `+`, `~`, `typeof`, `void` and `delete`;
  - `?:`, `&&`, `||` and `??`, each decided by its test, or left side, when that is a constant; otherwise the whole is not a constant;
  - `?.`, `( )`, `,`, `new` of the standard library, or of a class without a constructor where it is written (`new (class { id = "card"; })().id`), and `=`, whose value is the value it assigns (`(Astro.extra = "e")` is `"e"`);
  - in the frontmatter, `await` of a value that is a build-time constant (`await Promise.resolve("a")` is `"a"`); what the template awaits is the request's, so the `{…}`, attribute, spread, value in an `id`, prop or slot's name that awaits it is not known;
  - template literals, also tagged with `String.raw`; spreads into arrays, objects and calls;
  - destructuring (nested, of arrays, with defaults, a property `undefined` taking its default) of any value, each name bound only to the part it destructures (`const [first] = ["a", "b"];`, `const [, b] = "a-b".split("-");`). Of an initializer that is not known, no part is (`const { id } = { id: "x", label: t("label") };`). A declaration, a property or a default not known leaves the other names known (`const { label = t("label"), posts = await getCollection("blog"), id, ...rest } = Astro.props;`); after a key not known (`[t("key")]: value`) or an import not known, the names the pattern has yet to give are not;
  - `as`, `satisfies`, `!` and `<T>`, which change nothing.

An object renders its text as `String` gives it: `[object Object]`; an array, its items joined by `,`; a regular expression, its pattern and its flags in their own order (`/re/yg` → `/re/gy`).

`import.meta.env` follows each start: `astro dev` and `astro build` may type a component differently (`{import.meta.env.DEV && <p id="debug" />}` is required in dev, and never renders in a build). `astro dev` starts its server again when an env file is edited, and the types follow it.

### The standard library

These are evaluated, called with `new` or without:

- the globals of JavaScript itself, such as `String`, `Number`, `Boolean`, `BigInt`, `Symbol`, `Array`, `Object`, `Math`, `JSON`, `Reflect`, `RegExp`, `Map`, `Set`, `WeakMap`, `WeakSet`, `Promise`, `ArrayBuffer`, `DataView`, the typed arrays, `parseInt`, `parseFloat`, `isNaN`, `isFinite`, `encodeURI`, `encodeURIComponent`, `decodeURI`, `decodeURIComponent`, `escape` and `unescape`, and `Temporal`, which Node has from 26, and of the web platform, `URL`, `URLSearchParams`, `atob`, `btoa` and `structuredClone`, with their properties and functions (`Number.parseInt`, `Object.keys`, `String.raw`, `Symbol.iterator`);
- the methods strings, numbers, bigints, booleans, arrays, regular expressions and objects inherit (`"a".toUpperCase()`, `[…].join()`, `"abc".match(/b/)`).

Left out, as what may not return the same for the same arguments:

- what returns another value each time: `Math.random`;
- what reads the locale: `localeCompare` and the `toLocale…` methods, those of `Temporal`'s classes too;
- `Temporal.Now`, `Date` and `Intl`, whose values depend on the clock, the time zone and the locale of the machine that renders, which the build does not decide;
- `eval` and `Function`, which make code from a string: they throw ([Left to run time](#left-to-run-time)).

What is left out of `Math`, of the methods and of `Temporal` is read as the function it is (`Math.random.name` is `random`), and only what a call of it returns is not known; `Date` and `Intl` are left out whole. An object that a package Vite leaves to Node (not one in `ssr.noExternal`) makes and exports frozen has the methods of the server's own library, which are called as they are: the `toLocaleString()` of such a `Temporal.PlainDate` is known, in the locale of the machine that builds.

Everything else of `Temporal` is decided by its arguments, and evaluated: dates, times, durations, and instants in a time zone that is named (`Temporal.ZonedDateTime.from("2026-07-01T00:00[Asia/Tokyo]").epochMilliseconds`). The rules of a named time zone are those of the IANA Time Zone Database, which ECMAScript requires, in the release Node has: the machine's own time zone and locale do not change them.

What changes what it is passed (`Object.assign`, `Reflect.set`, `push`, `sort`, …), `delete`, and `exec`, `test` and `lastIndex` of a global or sticky regular expression, which read and write where it last matched, are evaluated on a value made where they are called, which nothing else reads: `[1, 2].push(3)` is `3`, `Object.assign({ a: 1 }, { b: 2 })` is `{ a: 1, b: 2 }`, `delete { a: 1 }.a` is `true`, `/a/g.test("a")` is `true`, `/a/g.lastIndex` is `0`. On an object or regular expression bound to a name, they are not known ([Left to run time](#left-to-run-time)); on one written `as const`, which is frozen, a change throws, and is not known either.

What they return:

- `Object.freeze` fixes what it returns.
- An object passed twice is one object (`L.includes(A)`), and an object returned from those passed is that object.
- What else they return is read as JavaScript reads it: an array with the other properties it has (`"abc".match(/b/).index`, `.groups`, `.input`), a plain object, a regular expression, or an object of its own kind, with its properties and those it inherits (`new URL(…).pathname`, `new Map(…).get(k)`, `[...new Set(…)]`). It is a new object, which may change once bound to a name ([Left to run time](#left-to-run-time)).
- A regular expression's properties are what its pattern and flags decide (`/re/g.source`, `.flags`, `.global`), and `lastIndex` what it last matched where it is made.
- A function the template declares, passed to one of them (`map`), is called, so what it returns is not known.

### Left to run time

These are not build-time constants:

- A call of a function the template or a module declares (`id={make()}`), whatever it does; a tagged template other than `String.raw`.
- A `let`, a `var`, and what is `declare`d, which is defined elsewhere.
- An object or array not written `as const`, once bound to a name, since its properties may change: it is known only as an object, and its text and properties are not (`const IDS = { a: "a" }; IDS.a`). The same holds for the rest of a destructuring (`const [a, ...others] = …;`), the default export of a JSON module, and an object the standard library returns, once bound to a name. The rest of the props a page passes, or of an object in them, is known as they are ([Props](#props)).
- What a getter written in the source returns, the properties of an object with a spread or computed key that is not known, and those of an object with a getter that is written `as const` and bound to a name.
- The text of an object whose `toString` is a function the source declares, and of one written `as const` and bound to a name with its own `toString`, or with `__proto__: …`, which sets its prototype.
- A property of `Astro` but those above, and of a function or class bound to a name, but a class's `static readonly` ones ([Classes](#classes)). A property that an import namespace does not export, or that an object written `as const` does not list and not every object has, is `undefined`.
- `new` of a class bound to a name, but in its own static initializers ([Classes](#classes)), and of any class with a constructor.
- A property of the `this` of a function around the element, which its call gives: `{items.map(function () { return <p id={this.id} />; }, options)}`.
- A name that a function or class around the expression declares, which hides the frontmatter's: `{items.map((PLAN) => <p id={PLAN} />)}`. A function or class declares its name (a declaration's, also in the function around it), its parameters, and the variables, function and class declarations and `catch` parameters in it; not those of the functions and classes in it.

What throws, as JavaScript would (reading a property of `null`, `2n + 1`, `"a" in "b"`), is not a build-time constant either: it is left to run time, where it fails the render (`id={2n + 1}` is bound as the function `ui.value(value)`). In a build, so is what waits for a promise that nothing settles (`await Promise.race([])`).

### Shared state written as a template renders

This is an exception to every rule here, and to what [Diagnostics](diagnostics.md) says is certain. **Shared state** is what code reaches beyond the values it makes and the names its template declares: a property of `globalThis`, of an object of the standard library (`Math`, `URL`), of an imported component or of `import.meta`. On the server it outlives the render and is shared by every request, so what it holds depends on what rendered before, which the build does not decide.

Where a `{…}` or a frontmatter writes shared state, what a template reads of it is not supported: it may be taken as known, with a value written in another way a test may go, or by another template. An element that depends on it may then be required where it may be absent, or not bound where it may render, and an id may be reported as rendered twice where it is not:

- `{[a ? (globalThis.n = 1, "") : "", globalThis.n === 1 && <p id="x" />]}`: `x` is required, though it is absent when `a` is false.

What does not read shared state that rendering writes is not affected. Pass a value to a component as a prop, and share one within a request through `Astro.locals`.

### Classes

A class the frontmatter or a module declares (`class Ids {}`, `export class`, `const Ids = class {}`) renders its code, which is not a constant. Its `static readonly` properties, read as an object's (`Ids.toast`), are its values, fixed as the class is defined. In a static initializer, the class's name and `this` have the static properties defined before it, readonly or not, and `#private` ones too, with the values they were defined with (``static readonly toast = `${Ids.prefix}-toast` ``, `this.#prefix`).

Not read:

- a property that is not both `static` and `readonly`;
- one with a computed key, a `#private` one, a `declare`d one, and one with a decorator;
- every property of a class with a decorator, which may replace the class, or with a `static {}` block, which may assign them.

A property's object is readonly only if it is itself written `as const`.

### Enums

An `enum` or `const enum` is an object of its members:

- A member without a value is the one before plus one, from `0`.
- A member may use those before it (`B = A * 2`, `C = E.A`).
- A member that is a number also names its member (`E[0]` → `"A"`).
- An enum declared again adds to the one before.
- A member whose value is not known makes every member of the enum not known.
- A `declare`d enum is defined elsewhere.

### Namespaces

A `namespace` (or `module` with a name) a module declares is an object of what its statements export (`namespace Ids { export const card = "card"; }` and `Ids.card`). What it does not export is no property, so `undefined`.

- One declared again adds to the one before. A dotted name nests them (`namespace A.B {}` is `A.B`).
- In one declared again, an export of the one before is no name: after `namespace Ids { export const card = "card"; }`, `namespace Ids { export const again = card; }` has no `card` (TypeScript reads it as `Ids.card`; Vite's transform does not). A statement that reads one fails, and the namespace is not known.
- One merged with what is not an object, and a `declare`d one, which is defined elsewhere, are not known. `declare module "m"` declares nothing the template reads.
- A namespace in the frontmatter, which TypeScript allows only at the top of a module, is Astro's to report.

### Imports

Imports are followed into the modules they name:

- Named imports (`import { PLAN, "plan-id" as PLAN_ID }`), default imports, and namespace imports (`import * as ids`), whose properties are read. A namespace itself has no `toString`, so it renders no text (`String` throws).
- A module's constants are as a frontmatter's. Its exports are `export const`, `export { a as b }`, `export { a } from`, `export * from` (all but `default`, after the module's own), `export * as ns from` and `export default`, of a value, a class or a function.
- A specifier is followed to the file Vite resolves it to, from the file that imports it: relative paths, aliases (tsconfig `paths`, `vite.resolve.alias`) and packages, with the extensions and `index` files Vite looks for. The frontmatter runs on the server, so a specifier is resolved as the server resolves it (a package's `node` condition, not `browser`), for the declarations and for the module a client script imports alike. A build has the `.astro` files that are there as it starts, and finds no other.
- An `.astro` module's default export is its component, whose text is no build-time constant. Its other exports are what its frontmatter exports (`export const`), which Astro's compiler hoists into the module.
- A JSON module is as Vite gives it: its whole as `default`, and, of an object, each top-level key that is a JavaScript name, but a reserved word, `arguments`, `eval`, `undefined`, `NaN`, `Infinity` or `globalThis`, by its name (`import { card } from "./ids.json"`), unless Vite's `json.namedExports` is `false`.
- A module whose name has no JavaScript or TypeScript extension (a virtual module a plugin loads, `virtual:ids`) runs as Vite gives it, and what it imports is its own. Of what it exports, a primitive or a frozen value is known; an object, which may change, is known only as an object; what a `let` or a `var` declares is not known.
- Templates run in Node, in the Vite environment `astro`, which is Astro's own, not in `ssr`, where the pages run. They resolve imports, and have `define`, as Vite's config sets them for `ssr`; a plugin that applies to `ssr` alone, or gives another module there, does not reach them.
- They do so also where an adapter runs the server's code in a runtime of its own (`@astrojs/cloudflare`): then with what the config sets for `astro`. What a module built into that runtime holds (`cloudflare:workers`) is not known, and `astro dev` resolves a package by its `node` condition, where a build takes the runtime's.
- `astro dev` reads a template again as what it imports changes ([In `astro dev`](guide.md#in-astro-dev)).
- Not followed: type-only imports and exports (`import type`, `{ type X }`, `export type`); a module not found, one that cannot be parsed, or one with an invalid regular expression, which Astro reports ([Reported by Astro](diagnostics.md#reported-by-astro)).
