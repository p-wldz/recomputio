# Releasing Recomputio (REL-01)

The repository prepares releases with Changesets and publishes to npm only when
a maintainer dispatches **Release** on `main`. Publication is not enabled merely
by opening or merging an ordinary pull request. The package is still a development
preview; release tooling does not resolve the runtime/storage limitations in the roadmap.

## Compared with Clipforge

The adjacent Clipforge repository uses Release Please, Conventional Commits,
tag-triggered npm publishing, GitHub Packages, and portable application archives.
Recomputio already has Changesets and pending feature notes, so it retains that
single source for versions and changelog entries. It does not need application
archives or a second package registry. Conventional Commits remain the commit
convention, but release notes and version bumps come from Changesets.

## Everyday changes

1. Run `npm run changeset` for a public change, select the version bump, and write
   a short user-facing English description. Commit that file with the change.
2. After merge to `main`, **Prepare release** creates or updates a version PR.
   It consumes pending changesets and updates `package.json`, `package-lock.json`,
   and `CHANGELOG.md`. It does not publish.
3. Review the version PR and run CI before merging. Existing minor changesets
   currently propose 0.3.0 from the unpublished 0.2.0 baseline.
4. Dispatch **Release** on `main`. The same workflow revision runs the full
   Windows/Linux CI gate before the protected `npm` environment is entered.
5. Approve the environment deployment. The publish job checks that there are no
   pending changesets, that lockfile versions agree, and that release notes exist.
   `prepublishOnly` runs checks and the installed-package smoke test again before
   npm publishes with provenance. An already published version fails; it is never overwritten.

To inspect versioning locally, run `npm run changeset -- status`. To prepare a
version PR manually, run `npm run version:packages` on a dedicated branch and
review the diff. This changes files but does not publish or commit them.

## One-time owner setup

- Confirm ownership/availability of the npm name `recomputio`, repository
  visibility, and the MIT copyright notice. These cannot be established by local tests.
- Enable **Allow GitHub Actions to create and approve pull requests** in repository
  Actions settings. The default `GITHUB_TOKEN` can create the version PR, but its
  events do not trigger ordinary PR workflows. For automatic PR checks, configure
  `RELEASE_PR_TOKEN` with repository contents and pull-request write access (or
  replace it with a short-lived GitHub App token). Otherwise run **CI** manually
  on the version PR branch and review that result before merging.
- Protect `main` and require both CI matrix jobs. Create the `npm` environment,
  restrict deployment to `main`, and configure required reviewers. Availability
  of these protection settings depends on the repository and GitHub plan.
- If the package does not exist on npm, an owner must perform the first publication
  using an authenticated npm account with the required 2FA, after merging the
  version PR. Run `npm run release:check`, then `npm publish --access public`.
  This bootstrap is an explicit publication step, not part of local verification.
- In npm package settings, configure a GitHub Actions trusted publisher with owner
  `p-wldz`, repository `recomputio`, workflow **`release.yml`**, and environment
  **`npm`**. Subsequent releases use OIDC, without a stored `NPM_TOKEN`.
- Keep `repository.url` aligned with the actual public repository for provenance.
  The workflow uses Node 22.16.0 and npm 11.5.1; no Node major upgrade is required.

The workflow does not create Git tags or GitHub Releases. After successful npm
publication, a maintainer may create `v<version>` and a GitHub Release from the
published commit using that version's changelog entry. A failed publication must
not be announced as a successful release. Retry a transient failure only after
checking the npm version; prepare a new changeset if the version already exists.

## Local verification

```bash
npm ci
npm run check
npm run test:package
npm run example:verbose -- --fast
npm run example:persist -- --fast
npm run example:resume -- --fast
```

`test:package` builds and packs a real tarball, installs it in an ignored temporary
consumer, checks required files, compiles the existing positive/negative fluent
API cases against installed declarations, and exercises runtime imports, caching,
JSON persistence and mapped output lookup. Fixtures remain under `.recomputio`
for inspection. No paid providers are used. See [verification](verification.md)
for commands actually executed and external setup still outstanding.

References: [Changesets action v1](https://github.com/changesets/action/tree/v1),
[npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/),
and [setup-node](https://github.com/actions/setup-node).
