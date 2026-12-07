# Verification report: 0.2.0 preview

## Verified locally

Environment: Node.js 22.16.0, TypeScript 5.8.3, Windows. The compiler and Node type declarations were preinstalled.

Current workspace verification after CORE-04 filtered planning and RUN-01 task/run progress reporting: `npm.cmd run test:all`, `npm.cmd run check`, `npm.cmd run example:verbose`, `npm.cmd run example:persist`, and `npm.cmd run example:resume` passed on Windows. This includes 18 runtime tests, compile-time positive/negative tests, the deterministic playground, and all 16 recipes. `npm.cmd pack --dry-run` passed after access to the local npm cache and Git configuration was granted.

| Check                                    | Result                                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `npm.cmd run check`                      | Passed: ESLint, Prettier, positive/negative TypeScript tests, 18 runtime tests, news playground, and 16 standalone recipes             |
| `npm.cmd run example:verbose`            | Passed: prints persisted task transitions and expected simulated call counts                                                           |
| `npm.cmd run example:persist`            | Passed: saves an original Polish tag execution ID in JSON                                                                              |
| `npm.cmd run example:resume`             | Passed: separate Node process restores the owning flow and performs zero simulated calls                                               |
| `npm.cmd pack --dry-run`                 | Passed: package contains built declarations and documented public files                                                                |
| `npm pack` and isolated package consumer | Passed: compiled against packaged `.d.ts`, rejected incorrect input type, executed actual package export and returned `{ number: 42 }` |

The multilingual playground asserted 8 initial calls, 0 unchanged, 2 for a changed Polish translation plus tags, 1 for an identical forced translation, and 8 after source update. No external AI calls were made. Additional runtime tests cover custom output mapping, defaults, business-key reuse, field-level early cutoff, immutable builder branches, registry lookup, local status events, isolated container lifecycle, cancellation and explicit leader admission.

## Not verified

The npm registry request failed with `EAI_AGAIN`. No dependencies were downloaded, lockfile generated, or current dependency versions checked. ESLint and Prettier are configured but could not be run. Source formatting was improved directly using TypeScript's formatter and manual edits; exact Prettier compliance is not asserted. Windows and Node.js 24 CI have not actually run. No GitHub repository or npm package has been created or published. The npm package name and trusted publisher configuration remain unverified.

After downloading: `npm install`, `npm run format`, `npm run check`, `npm pack --dry-run`. Review and commit the generated lockfile, then switch CI to `npm ci`. Confirm npm ownership and release prerequisites before publication.

The prototype remains sequential and local. Heavy features are explicitly scoped in ROADMAP.md. The legacy reference API remains for compatibility and regression fixtures; new code should use the fluent API. The example storage directory is versioned separately to avoid reusing old demonstration task IDs.
