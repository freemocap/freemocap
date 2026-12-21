# Contributing to FreeMoCap

Contributions are welcome, whether you are reporting a bug, improving documentation, adding tests, or submitting a fix.

## Development workflow

FreeMoCap v2 uses a polyrepo workspace managed by [`freemocap/project`](https://github.com/freemocap/project). See [README.md](README.md) for full workspace setup and local run instructions.

1. Set up the polyrepo workspace with `poe setup` and `poe align` from `freemocap/project`, then install dev dependencies (`uv sync --group dev` in `repos/freemocap` and `npm install` in `repos/freemocap/freemocap-ui`).
2. Create a feature or fix branch off `development` (or follow your fork's branch workflow).
3. Add or update tests for every behavior change.
4. Update documentation if your change affects CLI commands, APIs, settings, or UI behavior.
5. Verify tests and linters locally before opening a pull request:
   - Python backend: `uv run --no-sync poe test` and `uv run --no-sync poe lint`
   - UI frontend: `npm test`, `npm run test:styles`, and relevant Playwright specs from `freemocap-ui/`
6. Open a pull request against `development` (include a short screen recording or screenshot for UI changes).

See [AGENTS.md](AGENTS.md) for repository boundaries (keep Core thin and keep `skellycam`, `skellytracker`, and `skellyforge` independently usable) and [TESTING.md](TESTING.md) for the full test matrix.

## Code style

- **Python:** linted with [Ruff](https://docs.astral.sh/ruff/) (`uv run --no-sync poe lint` and `uv run --no-sync poe tc-check`).
- **TypeScript and CSS:** type-checked with `tsc --noEmit` (`npm test`) and validated against the design token style guard (`npm run test:styles`). Use semantic tokens from `freemocap-ui/src/styles/color.css` instead of raw hex literals.
- **Architecture contracts:** check [RECORDING_CONTRACT.md](RECORDING_CONTRACT.md), [CONTEXT.md](CONTEXT.md), and `current-work-plans/` before changing data formats, transport messages, or client error-recovery behavior.

## Reporting bugs

Report bugs on [GitHub Issues](https://github.com/freemocap/freemocap/issues/new). Good bug reports include:

- A concise summary of what went wrong.
- Exact steps to reproduce (including OS, install method or branch/commit, and camera count if relevant).
- Expected behavior versus actual behavior.
- Relevant logs from the app log folder or terminal output (and a sample recording archive if the issue depends on specific data).

## License

FreeMoCap is licensed under the [AGPLv3](LICENSE). By contributing, you agree that your contributions are licensed under the same AGPLv3 license.
