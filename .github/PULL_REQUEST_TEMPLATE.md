## Summary

- What does this PR change and why?

## Testing

- [ ] `npx tsc --noEmit` passes
- [ ] `pnpm test` passes (and new regression tests added where applicable)
- [ ] Tested interactively in the browser (include screenshot/clip for UI or viewport changes)

## Architecture & Licensing Checklist

- [ ] `@classcad/smlibwasm` imports remain confined to `src/kernel/`
- [ ] Document mutations go through `useDocumentStore.getState().dispatch(...)`
- [ ] Any new runtime dependency complies with `docs/DEPENDENCIES_AND_LICENSES.md` and is added to `THIRD_PARTY_NOTICES.md`
