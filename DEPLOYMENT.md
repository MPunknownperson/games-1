# Deployment

The current application was imported from:

https://github.com/MPunknownperson/games-1/archive/refs/heads/main.zip

Archive commit: `008e83875ec81b6267f9eddbda7640e2979249eb`.

The imported game remains the application base. Its gait, secondary motion, Yuka steering, perception memory, hierarchical combat planning, and Theatre keyframe events have since been integrated; see `README.md`. Procedural layers are always enabled, with no animation toggles. The embedded assets and original visual style are retained.

## Build And Serve

```sh
npm ci
npm run build
npm run preview
```

The production output is `dist/index.html`. Publish the contents of `dist/` to a static hosting service. The application has no backend requirement; gameplay requires WebGL, and progress is stored in the player's browser.

## Verification

- Production build and TypeScript checks passed.
- All 136 automated tests passed, including the original suites, skeletal regressions, live-crowd simulation, occlusion/memory, hierarchical combat, and authored-event tests.
- Development and production browser smoke tests passed without console errors.
- Desktop gameplay, menus, saving, resuming, and the mobile title screen were checked.
- Rendered contact/toe-off/swing poses and live Theatre curve/event editing are checked by `tests/ai-motion-browser.cjs`.
- `tests/production-editor.cjs` verifies on-demand Studio and JSON downloads from the production build. Review the Theatre Studio license note in `README.md` before distributing that authoring-enabled build.
- The dependency audit reported no known vulnerabilities after patching.

The replacement is installed and tested in this workspace. No external hosting deployment was performed because no hosting destination or deployment access was provided.