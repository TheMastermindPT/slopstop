# Kernel

## Responsibility

Framework-independent domain value rules: UUID identity text, storage ordering numbers and the workspace projection revision, as Effect Schemas with branded types and guards.

## Architectural Dependencies

- `effect`, pure data modules only (`Schema`, type-only `Brand`; `Data` is allowed). Tests may also use `Result` and `SchemaIssue`.
- `tsconfig.json` uses lib ES2022 only: no DOM, no Node.

## Consumers

- Only `packages/protocol`, through the bare `@slopstop/kernel` export (`domain-identity-schema.ts`, `canonical-project-protocol.ts`, `workspace-protocol.ts`).
- The harness has no kernel dependency (ADR 0023), and dependency-cruiser forbids desktop from importing it. Protocol re-exports what apps need.

## Module Structure

- `src/index.ts`: the single public export; types through `export type`, values in a separate block.
- `src/workspace-identifiers.ts`: the UUID text root (`DomainIdentityTextSchema`, `lowercaseDomainIdentity`, `LowercaseDomainIdentityTextSchema`) and `WorkspaceProjectionRevision`.
- `src/project-storage-identifiers.ts`: `WriterGeneration`, `ProjectSequence` (positive integers) and `CanonicalEventOrdinal` (integer >= 0).
- `*.test.ts` beside the source: boundary tables per value.

## Branded Integer Schema (Range Plus Brand)

```ts
const PositiveSafeIntegerSchema = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0));
export const ProjectSequenceSchema = PositiveSafeIntegerSchema.pipe(Schema.brand("ProjectSequence"));
export type ProjectSequence = typeof ProjectSequenceSchema.Type;
export const isProjectSequence = Schema.is(ProjectSequenceSchema);
```

## Identity Text Root (Owners Brand Their Own IDs)

Kernel gives only the lowercase UUID text root. Each owner applies its own brand where the ID is defined, for example `ProjectIdSchema = lowercaseDomainIdentity(message).pipe(Schema.brand("ProjectId"))` in protocol. Shape and case are separate filters, so a wrong shape and a wrong case report different issues.

## Critical Invariants and Boundaries

- NO workspace imports: kernel depends on no app or package (dependency-cruiser `kernel-has-no-workspace-dependencies`).
- NO services, Layers or runtime: only Schema values, plain functions and `Schema.is` guards (convention, no gate).
- NO brand for a specific entity here: kernel owns the text root, the entity owner owns the brand.
- Tests reject nil, max, uppercase, version-0 and non-string identities, and check every integer bound (-1, 0.5, NaN, Infinity, 2^53).

<important if="adding a new kernel value">
1. Add the schema, its branded type and its `Schema.is` guard in the owning file.
2. Export the value and the type in their separate blocks of `src/index.ts`.
3. Add a boundary-table test beside the source with exact issue messages.
4. Re-export it from protocol only if an app needs it.
</important>
