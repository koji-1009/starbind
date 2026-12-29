# AGENTS.md

How to change starbind without breaking its user-facing contract: `README.md`, the overview; `docs/guide.md`, what each reference is and why; `docs/diagnostics.md`, what fails a build; and `docs/specification.md`, which holds the exact template rules.

## Scope

starbind makes two things from each `.astro` file under `srcDir`, and only these:

- the Vite virtual module `starbind:<path>`: `bind`, which imports nothing;
- its declaration, written to `.astro/integrations/starbind/bindings.d.ts`, which the injected `.astro/integrations/starbind/types.d.ts` references.

What they are for is README's "The template is the binding": a component's client script reaches the elements its own template gives an `id` through typed references, without selectors: View Binding for Astro. A change serves that or is not made. Do not add what README lists under "Not supported"; point to it when asked.

What ships to the browser is README's "What ships to the browser". To keep it: starbind has no dependency of its own, and templates are found with `node:fs` `glob`.

What Astro, Vite and Node do is called, not written again: starbind runs and renders templates with the app's Astro, and the Vite, compiler and runtime that Astro resolves (`src/render.ts`, `openTemplates`). When they change, starbind's results change with them, and the tests, which run them, show where an expectation no longer holds. Before writing a function, look for it in them.

## Layout

The repository is the package. `src/` is the whole library, compiled one to one into `dist/` by `tsconfig.build.json`; every `exports` entry is a file there. The package ships `dist/`.

| Module             | What it holds                                                                                                                                     | Imports from                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `src/dom-types.ts` | tag name → DOM interface, id → identifier                                                                                                         | nothing                                |
| `src/html.ts`      | markup → tags; tags → the namespace each element is parsed in; text as the browser reads it                                                       | dom-types                              |
| `src/realm.ts`     | the server's modules, as Vite's module runner gives them, run a statement at a time in a `node:vm` realm: what each declares, known or not        | waits                                  |
| `src/waits.ts`     | what a check waits for in the templates' code, given up where Node would end the process                                                          | nothing                                |
| `src/json.ts`      | `JSON.stringify(…)` as the source writes it → whether its text may end the `<script>` it is in                                                    | realm                                  |
| `src/render.ts`    | a template rendered by Astro's runtime, each `{…}` in each way its tests may go, marked with where each element comes from and what is not known  | json, realm, waits                     |
| `src/parser.ts`    | what a template renders → bindings, diagnostics, what it renders for certain; the same with its components → the ids it renders twice for certain | dom-types, html, realm (types), render |
| `src/codegen.ts`   | bindings → the module (JavaScript) and its declaration                                                                                            | parser                                 |
| `src/index.ts`     | the integration and its Vite plugin (resolve, load, HMR, types file, page check)                                                                  | codegen, parser, render                |

| Config                | Checks                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tsconfig.json`       | `src/` and tests as Node runs them (type stripping)                                                                                                                    |
| `tsconfig.build.json` | compiles `src/` into `dist/`                                                                                                                                           |
| `vitest.config.ts`    | the tests in Node and in Chromium, at 100% coverage of `src/` (lines, functions, and both sides of every branch); the fixtures' modules and HTML for the browser tests |

`tests/fixtures/astro-app/` is an Astro project that installs the built package, as an app does. It is the one pnpm workspace member, because its `astro check` needs a TypeScript that `@astrojs/check` supports, not the package's.

## Commands

```sh
pnpm install  # Node from .node-version; pnpm from packageManager
pnpm test     # typecheck, Biome, build, tests at 100% coverage
pnpm format   # Biome format and safe fixes
pnpm build    # dist/
```

`pnpm test` must pass before a change is done.

## Map

| Path                              | Role                                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `tests/dom-types.test.ts`         | tag names to DOM interfaces, ids to identifiers                                                                        |
| `tests/html.test.ts`              | markup read into tags as Chromium reads it                                                                             |
| `tests/json.test.ts`              | which expressions are JSON, and whether its text may end a `<script>`                                                  |
| `tests/project.ts`                | an Astro project in a temporary folder and its dev server, where templates run and render as the integration runs them |
| `tests/parser.test.ts`            | what a template binds and every diagnostic; the names of Astro's runtime that templates call                           |
| `tests/codegen.test.ts`           | the generated module and declaration, whole                                                                            |
| `tests/generated.browser.test.ts` | generated modules run in Chromium against the HTML Astro renders for `tests/fixtures/components/*.astro`               |
| `tests/generated.test.ts`         | the declaration of the same template, and others, compiled by `tsc` against code using them                            |
| `tests/page.test.ts`              | the check of a page, and of a component, with its components, in the frames their tags pass                            |
| `tests/index.test.ts`             | the integration in Astro's `dev` and `build`, on projects in temporary folders; the pages' diagnostics                 |
| `tests/package.test.ts`           | what is published: entry points built from `src/`                                                                      |
| `tests/astro.test.ts`             | `astro check` of `tests/fixtures/astro-app/`, and its page from `astro build` and `astro dev` in Chromium              |

## Rules

1. **Test first.** Reproduce with a failing test before touching `src/`.
2. **Expectations are written by hand.** Generated code and declarations are compared whole.
3. **Types follow the template**, as closely as TypeScript allows: an element is required only where the template always renders it.
4. **What the build decides.** Every build-time constant is evaluated: an expression whose value the source and the build (its config, env, and the frame of props and slots a template renders in) decide, as JavaScript would compute it — not only a JavaScript `const` (`docs/guide.md`, "Build-time constants"). A diagnostic exists only where a file's types would otherwise not match what its template renders, or where its template, on its own or with the components it renders, renders an id twice for certain. What depends on run time (values not decided, which elements render, how many times) is not a diagnostic. Rules 3 and 4 do not hold for a template that reads shared state that rendering writes (`docs/specification.md`, "Shared state written as a template renders").
5. **100% coverage with behaviour tests.** Remove a branch no input reaches instead of testing it artificially.
6. **The docs are the contract.** A user-observable change (generated code, types, diagnostics) updates, in the same change, `docs/specification.md` where it changes how a template is read, typed or looked up, and each of `README.md`, `docs/guide.md` and `docs/diagnostics.md` where it changes what that document states.
7. **Biome** formats and lints (`pnpm format`); a `biome-ignore` needs a reason that holds.
8. **Generated modules are tested in a browser.** A test of what runs in an app's page is named `*.browser.test.ts` and runs in Chromium through Playwright (`vitest.config.ts`); every other test runs in Node. `tests/astro.test.ts` runs in Node, because it starts Astro, and opens the fixture's page in Chromium itself.

## Commits

[Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope): description`, imperative, lower case, no period. Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`; scopes: `parser`, `codegen`. A behaviour change goes in one commit with its tests and docs; a breaking change uses `!` and a `BREAKING CHANGE:` footer.
