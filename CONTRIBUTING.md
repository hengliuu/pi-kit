# Contributing

This is a personal kit, so an extension that changes how it looks may be declined even when the
code is good. Open an issue before writing anything larger than a fix.

## Try a change

```bash
git clone https://github.com/hengliuu/pi-kit && cd pi-kit
pi -e .
```

## Checks

CI runs these against a fixed pi version and the newest one, and again every Monday:

```bash
npm install --no-save --ignore-scripts typescript@7 @types/node@24 \
  @earendil-works/pi-coding-agent @earendil-works/pi-tui
npx tsc --noEmit
node scripts/smoke.mjs
```

## Rules

- One extension, one file, one job. It says at the top what it changes and why pi cannot do it alone.
- No runtime dependencies and no network calls to anything but the user's own machine or services.
- An extension that patches a pi component gets a check in `scripts/smoke.mjs`.
- Bump `version` in `package.json` when behaviour changes. The merge to `main` then makes the release.
- Skills, roles and gates belong in [hengliuu/skills](https://github.com/hengliuu/skills).
