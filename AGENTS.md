# Contributor & Agent Guidelines

- Keep all `@classcad/smlibwasm` imports inside `src/kernel/`. UI, sketch, and viewport code must never import the kernel directly.
- Route all document mutations through the command pipeline (`useDocumentStore.getState().dispatch(...)`) so undo/redo and validation stay consistent.
- Tools register how to edit their feature and which geometry the timeline highlights in the same place they register their command; `Timeline.tsx` uses that registration rather than per-tool special cases.
- Dragging a 3D arrow handle focuses and selects its numeric input so typing immediately replaces the value.
- Run `pnpm test` and `npx tsc --noEmit` before committing changes.
