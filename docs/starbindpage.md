# starbindpage

`starbindpage()` is an integration beside `starbind()`. It checks the HTML of each template, of each component with those it renders, and of each [page](diagnostics.md#in-a-page), for elements that name another by its `id`, and for those the browser does not leave where they are written. It reports only what is certain, as Chromium does it, and changes no type or diagnostic of `starbind()`.

## Setup

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import starbind, { starbindpage } from "starbind";

export default defineConfig({
	integrations: [starbind(), starbindpage()],
});
```

It needs no other package, and works with or without [`starbinddata()`](starbinddata.md). Without `starbind()`, Astro stops as it reads its config, except in `astro preview`.

## Options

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

`references: false` turns off all four of the references.

## When it reports

Each report is an error, but [an id that no element has](#ids-that-no-element-has), which is a warning. An error fails a command; a warning is only logged.

- **`astro build`** fails with every error before it builds the pages. Where `starbind()` has a diagnostic, the build stops there, and nothing is reported here.
- **`astro sync`** writes the types, then logs the reports, and exits with 1 where one is an error.
- **`astro check`**, which runs `astro sync` first, logs the reports once it has checked the types, and exits with 1 where one is an error. Where it finds a type error, it exits without them.
- **`astro dev`** logs them once the server has started, and after each change those that were not there before it.
- **`astro preview`** and Vitest check nothing.

A report names the file and line of the element that is wrong. What a template alone decides is reported there once. What only the page or component that renders it decides, such as a `<form>` around it or a prop it passes, is reported with that one's file, once, with the first it is found in:

```
src/components/Open.astro:4: popovertarget on <button> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button". (in src/pages/index.astro)
```

## Elements that name others

### Buttons in a form

- `popovertarget on <button> has no effect in a form, where only a button of type="button" acts on what it names. Write type="button".` For a `<button>`, or an `<input>` that is a button, with `popovertarget` or `commandfor` and another `type`, or none. The browser submits or resets the form instead, or does nothing.

A button is one of the form its `form` attribute names, wherever it is, or else of the `<form>` around it. With `form=""` it is of none, and works.

### Elements of another kind

- `popovertarget="menu" does nothing: <div id="menu"> at src/components/Menu.astro:3 has no popover attribute. Add popover to it.` The same for `command="show-popover"`, `hide-popover` and `toggle-popover`, which have no popover to act on.
- `command="show-modal" does nothing: <div id="confirm"> at src/components/Confirm.astro:1 is no <dialog>. Make it one.` The same for `close` and `request-close`. A `<dialog popover>` takes both kinds of command.
- `for="name" on <label> labels nothing: <div id="name"> at src/components/Field.astro:2 takes no label. Name a control, such as an <input>.` A label takes a `<button>`, `<input>`, `<meter>`, `<output>`, `<progress>`, `<select>` or `<textarea>`, but no `<input type="hidden">`. A custom element is not reported, as a script may make it a control.
- `form="search" leaves <input> in no form: <div id="search"> at src/components/Search.astro:1 is no <form>. Name one.` For any control with a `form` attribute, which counts over the `<form>` around it.
- `list="cities" on <input> suggests nothing: <ul id="cities"> at src/components/Cities.astro:1 is no <datalist>. Name one.`

The browser does not read the `popovertarget` of a button that has a `commandfor`: what it names is not reported as of another kind.

### Commands that do nothing

- `command="open" is no command the browser has: …` The browser has the six above, in any letter case. One of your own, which a script listens for, starts with `--`.
- `commandfor on <button> does nothing without a command. …`, and `command on <button> does nothing without a commandfor. …`

### Ids that no element has

- `aria-describedby on <input> names "hint", an id that no element of the page has.` A warning, as a script may add the element. For `popovertarget`, `commandfor`, a label's `for`, `form`, `list`, `headers`, `aria-labelledby` and `aria-describedby`, and for each id of those that hold several.

It is reported only of a page, and only where every id the page renders is known: it has no [unknown HTML](guide.md#elements-after-unknown-html) or id, no spread not known that may give an id, and no `server:defer`. After an `id`, a spread gives none (`<input id="search" {...rest} />`), but on a custom element or a tag that a value names ([What is not certain](#what-is-not-certain)). An element in SVG or in a `<template>` that has the id is enough.

## Elements not where they are written

The browser's HTML parser does not let every element be in every other. It says nothing, and what the page then has is not what the template writes: styles and scripts that count on one being in the other fail.

- `<div> is not in the <p> at src/pages/index.astro:7: the browser ends the <p> before it. Move it out.`
- `<div> is not in the <tr> at src/components/Row.astro:1: the browser moves it before the table. Move it out, or into a <td>.`
- `the browser makes no <form> in the <form> at src/pages/index.astro:7. Move it out.`
- `the browser makes no <tr> outside a <table>. Put it in one.` A component that is a part of a table is not reported on its own, only on a page that places it outside one.

### Which elements they are

The parts of a table are `<caption>`, `<col>`, `<colgroup>`, `<tbody>`, `<td>`, `<tfoot>`, `<th>`, `<thead>` and `<tr>`.

The browser **ends** an element around the one written:

- a `<p>`, at an `<address>`, `<article>`, `<aside>`, `<blockquote>`, `<center>`, `<dd>`, `<details>`, `<dialog>`, `<dir>`, `<div>`, `<dl>`, `<dt>`, `<fieldset>`, `<figcaption>`, `<figure>`, `<footer>`, `<form>`, `<h1>` to `<h6>`, `<header>`, `<hgroup>`, `<hr>`, `<li>`, `<main>`, `<menu>`, `<nav>`, `<ol>`, `<p>`, `<pre>`, `<search>`, `<section>`, `<summary>`, `<table>` or `<ul>`, unless a `<button>` is between the two;
- an `<a>` at an `<a>`, and a `<button>` at a `<button>`;
- an `<li>` at an `<li>`, and a `<dt>` or `<dd>` at either, unless an element the HTML standard calls [special](https://html.spec.whatwg.org/multipage/parsing.html#special), such as a `<ul>`, is between the two: an `<address>`, `<div>` or `<p>` does not count;
- a heading, `<h1>` to `<h6>`, at any of them directly in it;
- a `<select>` at an `<input>`;
- in a `<select>`, an `<option>` at an `<option>`, `<optgroup>` or `<hr>`, and an `<optgroup>` at an `<optgroup>` or `<hr>`; elsewhere, an `<option>` at an `<option>` or `<optgroup>` directly in it;
- a `<table>` at a `<table>` that is directly in it or in its `<thead>`, `<tbody>`, `<tfoot>` or `<tr>`;
- a part of a table at another part that does not go in it, such as a `<tr>` in a `<tr>` or a `<td>`, and a `<colgroup>` at anything directly in it but a `<col>` or `<template>`;
- the `<svg>` or `<math>` elements at an [HTML breakout tag](specification.md#tag-types-and-namespaces) in them, such as `<p>` or `<div>`.

An `<a>`, `<button>`, `<p>` or `<select>` is ended through whatever is between the two, but not through an `<applet>`, `<marquee>`, `<object>`, `<select>`, `<table>` or `<template>`, or an element of SVG or MathML that holds HTML, such as `<foreignObject>`.

The browser **moves** before the table what is directly in a `<table>`, `<thead>`, `<tbody>`, `<tfoot>` or `<tr>`, but a table, its parts, `<form>`, `<script>`, `<style>`, `<template>` and `<input type="hidden">`.

It makes **none** of a `<form>` in a `<form>` or a `<select>` in a `<select>` ([Ids on no element](specification.md#ids-on-no-element)), or of a part of a table outside a `<table>`. In a `<template>`, a `<form>` may be in a `<form>`, and a part of a table outside a `<table>` where it is directly in the `<template>`.

### What is not reported again

What is in an element the browser makes none of is not reported, nor is what comes after an element that has ended the one both are written in: of `<p><div></div><ul></ul></p>`, the `<div>` is reported.

Nor is one that the parser may read otherwise:

- an `<input>` in a table whose `type` is not known, as one a spread before it may set, which may be `hidden`;
- what is given to a component or a function that is not known (`{items.map((item) => <tr>…</tr>)}`), of what is around that: it may put it in another element;
- what comes after a `set:html` that is not known, of what is around it: it may leave another element open;
- one that ends an element `set:html` renders, as HTML may leave out its end tag.

## What is not certain

- An element that may not render is reported where it is wrong whenever it does: `{open && <form><button popovertarget="menu">…</button></form>}`.
- An attribute whose value is not a [build-time constant](guide.md#build-time-constants), or that a spread not known may set, is not reported on. The browser keeps the first of two attributes with one name, so a spread sets none that is written before it: write what is certain first (`<label for="name" {...rest}>`). On a custom element, or a tag that a value names, Astro renders the last, and a spread may set any. Nor is what is written in HTML (`set:html`), or by a package's component; both count as elements that others name.
- An element named that may not render is reported only where no other can have its id instead: on a page where [every id is known](#ids-that-no-element-has).
- A page that exports `partial`, unless as `false`, is checked as a component is: a script puts it in another page, whose elements may be around it and have the ids it names.
- In a `<template>`, an element is of no form outside it, and nothing outside it names one inside. What one in it names is in the same `<template>`, or in the page, where a script puts its content; nothing is reported by an element of another `<template>`, which a script may not put there.
