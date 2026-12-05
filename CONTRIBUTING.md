# Contributing

Use Node.js 22.16+ and npm. Run `npm install`, `npm run format`, and `npm run check`. The pre-commit hook runs ESLint and Prettier on staged files. Keep changes focused, add regression and type tests, and update ROADMAP.md when a feature is actually verified. Use Conventional Commits. Add a Changeset for public API changes. Do not publish from a personal branch.

## Release

Before first release, verify package ownership and availability. Configure the npm trusted publisher for the GitHub repository and `release.yml` workflow, plus the protected `npm` environment. First publication may require a separate authorized bootstrap. Update version/changelog using Changesets, commit the lockfile, run CI, and manually dispatch the release workflow from main. Never commit npm credentials.
