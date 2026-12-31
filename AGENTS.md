# AGENTS.md

How to change starbind without breaking its user-facing contract: `README.md`, the overview; `docs/guide.md`, what each reference is and why; `docs/diagnostics.md`, what fails a build; `docs/specification.md`, which holds the exact template rules; and `docs/starbinddata.md` and `docs/starbindpage.md`, all there is to say of each of the integrations beside it.

## Scope

starbind makes two things from each `.astro` file under `srcDir`, and only these:

- the Vite virtual module `starbind:<path>`: `bind`, which imports nothing;
- its declaration, written to `.astro/integrations/starbind/bindings.d.ts`, which the injected `.astro/integrations/starbind/types.d.ts` references.

Beside them it has one function for templates to call, `scriptJson` of `starbind/json`: `JSON.stringify` with each `<` escaped, for the data a template writes for its script. It is here because starbind has to know what it returns, which it does not of a function of the app's. It runs on the server alone, and there is none for the script that reads the data: `JSON.parse` is typed where its result is.

A second integration, `starbinddata()`, makes nothing: it checks that the data a template writes in `<script type="application/json">` reaches the script that reads it, by what starbind hands it of each template (`Written`, `src/check.ts`) and the types the app's TypeScript finds. It reports only what is certain, and its options only turn off a kind of report each. It is for elements reached through starbind, not `getElementById` or `querySelector`. It makes no types of data, and follows no data from one component to another.

A third, `starbindpage()`, makes nothing either: it checks the HTML of each page, with the components it renders, for what the browser drops without a word, by the elements starbind hands it (`RenderedPage`, `src/page.ts`). It reports only what is certain from the templates, as Chromium does it, each error once and at the line of the template that writes it. Its options only turn off a kind of report each. Without it, starbind reads no more than before.

What they are for is README's "The template is the binding": a component's client script reaches the elements its own template gives an `id` through typed references, without selectors: View Binding for Astro. A change serves that or is not made. Do not add what README lists under "Not supported"; point to it when asked.

What ships to the browser is README's "What ships to the browser". To keep it: starbind has no dependency of its own, and templates are found with `node:fs` `glob`. TypeScript and `@astrojs/ts-content-mapper` are the app's, optional peers of any version: `starbinddata()` tells of what it cannot use, and `starbind()` alone, or with `starbinddata({ types: false })` or `starbindpage()`, loads neither.

What Astro, Vite and Node do is called, not written again: starbind runs and renders templates with the app's Astro, and the Vite, compiler and runtime that Astro resolves (`src/templates.ts`, `openTemplates`). When they change, starbind's results change with them, and the tests, which run them, show where an expectation no longer holds. Before writing a function, look for it in them.

## Layout

The repository is the package. `src/` is the whole library, compiled one to one into `dist/` by `tsconfig.build.json`; every `exports` entry is a file there. The package ships `dist/` and `docs/`, which `README.md` links by relative paths.

| Module                 | What it holds                                                                                                                                                                               | Imports from                                                                                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/dom-types.ts`     | tag name → DOM interface, id → identifier                                                                                                                                                   | nothing                                                                                                                                                    |
| `src/html.ts`          | markup → tags; tags → the namespace each element is parsed in; text as the browser reads it, and whether it ends its `<script>`                                                             | dom-types                                                                                                                                                  |
| `src/ast.ts`           | a tree Vite's parser or Astro's compiler gives → the nodes in it, the names a declaration or a pattern declares                                                                             | nothing                                                                                                                                                    |
| `src/code.ts`          | the code of a module → with text put into it; where the code Astro's compile wrote is in its source                                                                                         | nothing                                                                                                                                                    |
| `src/evaluation.ts`    | whether code run read what the build does not decide, and the values that stand for that                                                                                                    | nothing                                                                                                                                                    |
| `src/waits.ts`         | what a check waits for in the templates' code, given up where Node would end the process                                                                                                    | nothing                                                                                                                                                    |
| `src/module.ts`        | code Vite's module runner gives → a module: its statements, and the declarations and template of its source                                                                                 | ast, code                                                                                                                                                  |
| `src/realm.ts`         | the server's modules run a statement at a time in a `node:vm` realm: what each declares, known or not                                                                                       | ast, evaluation, module, waits                                                                                                                             |
| `src/marks.ts`         | the marks in rendered HTML                                                                                                                                                                  | nothing                                                                                                                                                    |
| `src/source.ts`        | an offset of the code Astro's compile wrote → what the template writes there                                                                                                                | ast (types), module (types)                                                                                                                                |
| `src/json.ts`          | `JSON.stringify(…)` or `scriptJson(…)` as the source writes it → whether its text may end the `<script>` it is in                                                                           | ast, html                                                                                                                                                  |
| `src/script-json.ts`   | `starbind/json`: a value → its JSON, which ends no `<script>`                                                                                                                               | nothing                                                                                                                                                    |
| `src/methods.ts`       | code that calls a method → what it gives and what it calls, by the method's name                                                                                                            | ast (types)                                                                                                                                                |
| `src/template-code.ts` | the code of an `.astro` module → the templates in it, and what is read of code without running it: the names it declares, whether it waits, whether it may change something                 | ast, methods, module, source                                                                                                                               |
| `src/instrument.ts`    | the code of an `.astro` module → with the marks and the renderer's helpers in it, which have each `{…}` run on its own                                                                      | ast, code (types), json, marks, methods, module (types), source, template-code                                                                             |
| `src/from-astro.ts`    | what the app's Astro resolves: its version, its Vite, its compiler                                                                                                                          | nothing                                                                                                                                                    |
| `src/render.ts`        | a template rendered by Astro's runtime, each `{…}` in each way its tests may go, marked with where each element comes from and what is not known                                            | ast, evaluation, from-astro, html, instrument, marks, module (types), realm, source (types)                                                                |
| `src/templates.ts`     | the templates of a Vite server, run and rendered in an environment of it with what the app's Astro resolves                                                                                 | code (types), evaluation, from-astro, module (types), render, waits                                                                                        |
| `src/regions.ts`       | rendered HTML → without its marks, with the parts they are around                                                                                                                           | marks                                                                                                                                                      |
| `src/states.ts`        | where the browser's parser may be at a point of the HTML                                                                                                                                    | html (types)                                                                                                                                               |
| `src/elements.ts`      | what a template renders → its elements, in each state the browser may be in: those with an id, and all of them for starbindpage                                                             | ast (types), dom-types, html, instrument (types), marks, module (types), nesting, page (types), regions, render (types), source, states, templates (types) |
| `src/parser.ts`        | the elements a template renders → bindings, diagnostics, what it renders for certain; the same with its components → the ids it renders twice for certain; what starbind hands starbindpage | ast, dom-types, elements, instrument (types), marks, module (types), page, render (types), source, templates (types)                                       |
| `src/codegen.ts`       | bindings → the module (JavaScript) and its declaration                                                                                                                                      | parser (types)                                                                                                                                             |
| `src/check.ts`         | what a template renders and writes in `data-…` and `define:vars` → what starbind hands starbinddata, and reports                                                                            | ast (types), parser (types), reporter (types), source, templates (types)                                                                                   |
| `src/index.ts`         | the integration and its Vite plugin (resolve, load, HMR, types file, page check, what it hands starbinddata and starbindpage, which it exports)                                             | check, codegen, elements (types), from-astro, page, parser, render (types), reporter (types), starbinddata, starbindpage, templates                        |
| `src/nesting.ts`       | the elements open, and a tag → whether the browser leaves its element in them, or what it does instead                                                                                      | html                                                                                                                                                       |
| `src/page.ts`          | the elements starbind hands starbindpage of a page → reports of those that name another by its id, and of those not where they are written                                                  | reporter (types)                                                                                                                                           |
| `src/reporter.ts`      | an integration that checks what starbind hands it: when, in each of Astro's commands, and how it reports                                                                                    | nothing                                                                                                                                                    |
| `src/starbindpage.ts`  | the integration `starbindpage()`: its options                                                                                                                                               | page, reporter                                                                                                                                             |
| `src/json-types.ts`    | TypeScript's types → what JSON has of their values: what it loses, what it never gives, and whether one may be read as another                                                              | nothing                                                                                                                                                    |
| `src/types.ts`         | the app's TypeScript, by its API: whether it reads `.astro` files; the data a template writes and the `JSON.parse` that reads it → reports                                                  | check (types), json-types, reporter (types)                                                                                                                |
| `src/starbinddata.ts`  | the integration `starbinddata()`: its options, and what the app needs for it                                                                                                                | check, reporter, types                                                                                                                                     |

| Config                | Checks                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tsconfig.json`       | `src/` and tests as Node runs them (type stripping)                                                                                                                    |
| `tsconfig.build.json` | compiles `src/` into `dist/`                                                                                                                                           |
| `vitest.config.ts`    | the tests in Node and in Chromium, at 100% coverage of `src/` (lines, functions, and both sides of every branch); the fixtures' modules and HTML for the browser tests |

`tests/fixtures/astro-app/`, `tests/fixtures/check-app/` and `tests/fixtures/mpa-app/` are Astro projects that install the built package, as an app does. They are pnpm workspace members. The first two have a TypeScript of their own: the `astro check` of the first needs one that `@astrojs/check` supports, and `starbinddata()` in the second one with the API it reads types by, from 7.1. The third has none, and holds, of each kind `starbindpage()` reports, what is wrong (`broken.astro`) and what only looks like it (`index.astro`).

## Commands

```sh
pnpm install  # Node from .node-version; pnpm from packageManager
pnpm test     # typecheck, Biome, build, tests at 100% coverage
pnpm format   # Biome format and safe fixes
pnpm build    # dist/
```

`pnpm test` must pass before a change is done.

## Map

| Path                               | Role                                                                                                                          |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `tests/dom-types.test.ts`          | tag names to DOM interfaces, ids to identifiers                                                                               |
| `tests/html.test.ts`               | markup read into tags, the element each makes, and the end of a `<script>`, as Chromium reads them                            |
| `tests/json.test.ts`               | which expressions are JSON, and whether its text may end a `<script>`                                                         |
| `tests/script-json.test.ts`        | what `scriptJson` writes, and that it ends no `<script>`                                                                      |
| `tests/project.ts`                 | an Astro project in a temporary folder and its dev server, where templates run and render as the integration runs them        |
| `tests/app.ts`                     | an Astro project that Astro's commands run in: its files, its dev server told of changes, what a test waits for               |
| `tests/template.ts`                | what a template binds, of the one project a `parser*.test.ts` file opens                                                      |
| `tests/parser.test.ts`             | which elements a template binds, their ids, and why one is nullable; the names of Astro's runtime that templates call         |
| `tests/parser-constants.test.ts`   | the build-time constants of a template's own code                                                                             |
| `tests/parser-library.test.ts`     | those the standard library computes, and what it leaves to run time                                                           |
| `tests/parser-modules.test.ts`     | those a template imports, with what Vite plugins give or change, and promises                                                 |
| `tests/parser-html.test.ts`        | `set:html`, values not known, `is:raw` and `<template>`: what each leaves of the elements after it                            |
| `tests/parser-conditions.test.ts`  | what a `{…}` renders each way its tests go, a value awaited, and a frontmatter that returns                                   |
| `tests/parser-elements.test.ts`    | elements in what components, slots and functions render, and in HTML, SVG or MathML                                           |
| `tests/parser-diagnostics.test.ts` | every diagnostic of a template, and its line                                                                                  |
| `tests/codegen.test.ts`            | the generated module and declaration, whole                                                                                   |
| `tests/generated.browser.test.ts`  | generated modules run in Chromium against the HTML Astro renders for `tests/fixtures/components/*.astro`                      |
| `tests/generated.test.ts`          | the declaration of the same template, and others, compiled by `tsc` against code using them                                   |
| `tests/page.test.ts`               | the check of a page, and of a component, with its components, in the frames their tags pass                                   |
| `tests/integration.ts`             | the Astro project in a temporary folder that each test of an `index*.test.ts` file runs `dev` and `build` in                  |
| `tests/index.test.ts`              | the integration's Vite plugin: the ids it resolves and the modules it loads                                                   |
| `tests/index-declarations.test.ts` | the declarations and diagnostics in `astro build`, `astro sync` and as `astro dev` starts                                     |
| `tests/index-servers.test.ts`      | dev servers that start, start again, or are an adapter's or a tool's, and a check that fails                                  |
| `tests/index-checks.test.ts`       | what the browser is given as a check goes on, and how many times the templates are checked                                    |
| `tests/index-edits.test.ts`        | what the page, the types and the diagnostics follow as files change                                                           |
| `tests/index-pages.test.ts`        | the diagnostics of pages, and of components with those they render                                                            |
| `tests/check.test.ts`              | what starbind hands starbinddata of a template                                                                                |
| `tests/types.test.ts`              | what starbinddata reports of the types of the data templates write and scripts read                                           |
| `tests/starbinddata.test.ts`       | starbinddata beside starbind in Astro's commands: what it is handed and when, and what the project lacks                      |
| `tests/references.test.ts`         | what starbindpage reports of elements that name others by an id, beside what Chromium does with the same HTML                 |
| `tests/nesting.test.ts`            | which elements are not where they are written, beside Chromium for each tag in each other, and what starbindpage reports      |
| `tests/starbindpage.test.ts`       | starbindpage beside starbind in Astro's commands: what it is handed, and when it reports                                      |
| `tests/package.test.ts`            | what is published: entry points built from `src/`, the docs the README links, and the peers                                   |
| `tests/astro.test.ts`              | `astro check` of `astro-app/`, `astro sync` and `tsc` of `check-app/`, the reports of `mpa-app/`, and their pages in Chromium |

## Rules

1. **Test first.** Reproduce with a failing test before touching `src/`.
2. **Expectations are written by hand.** Generated code and declarations are compared whole.
3. **Types follow the template**, as closely as TypeScript allows: an element is required only where the template always renders it.
4. **What the build decides.** Every build-time constant is evaluated: an expression whose value the source and the build (its config, env, and the frame of props and slots a template renders in) decide, as JavaScript would compute it — not only a JavaScript `const` (`docs/guide.md`, "Build-time constants"). A diagnostic of `starbind()` exists only where a file's types would otherwise not match what its template renders, or where its template, on its own or with the components it renders, renders an id twice for certain. What depends on run time (values not decided, which elements render, how many times) is not a diagnostic. `starbinddata()` reports what is certain of the data a template writes for scripts, by its types, and `starbindpage()` what is certain of the HTML of a page; neither changes a type or a diagnostic of `starbind()`. Rules 3 and 4 do not hold for a template that reads shared state that rendering writes (`docs/specification.md`, "Shared state written as a template renders").
5. **100% coverage with behaviour tests.** Remove a branch no input reaches instead of testing it artificially.
6. **The docs are the contract.** A user-observable change (generated code, types, diagnostics) updates, in the same change, `docs/specification.md` where it changes how a template is read, typed or looked up, and each of `README.md`, `docs/guide.md`, `docs/diagnostics.md`, `docs/starbinddata.md` and `docs/starbindpage.md` where it changes what that document states.
7. **Biome** formats and lints (`pnpm format`); a `biome-ignore` needs a reason that holds.
8. **Generated modules are tested in a browser.** A test of what runs in an app's page is named `*.browser.test.ts` and runs in Chromium through Playwright (`vitest.config.ts`); every other test runs in Node. `tests/astro.test.ts` runs in Node, because it starts Astro, and opens the fixture's page in Chromium itself.

## Commits

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope): description`, imperative, lower case, no period. Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`; scopes: `parser`, `codegen`. A behaviour change goes in one commit with its tests and docs; a breaking change uses `!` and a `BREAKING CHANGE:` footer.
