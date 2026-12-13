# AGENTS.md

## TypeScript and Code Style

- Prefer type inference, outer type annotations, generic constraints, `instanceof` / type guards, and boundary parsers over `as` type assertions and `!` non-null assertions.
- Keep strict compiler checks enabled (`strict`, `noUncheckedIndexedAccess`, `noImplicitReturns`, `noFallthroughCasesInSwitch`) and handle `undefined` at compile time.
- Keep shared frontend/backend contract types in a single source of truth; give each branch of a discriminated union its own named type via `extends`.
- Write declaratively, flatten nesting with early returns, and avoid unnecessary quadratic work (for example, deduplicate with `Set`); separate pure data/type specs from UI components when a file mixes both.

## Architecture and Workflow

- Follow a Modular Monolith layout (folders, dedicated `tsconfig` boundaries, and layer tests) with Functional Core, Imperative Shell.
- Use Plain DI at side-effect boundaries (HTTP, Web Workers): wire dependencies at the Composition Root and inject via Context (cross-view) or function parameters (single consumer).
- Merging to `main` deploys to production and runs D1 migrations automatically; always confirm before merging and use squash merge.
