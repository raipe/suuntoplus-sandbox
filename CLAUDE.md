## Git commit messages

Commit message title should be preferrably max 50 characters. Commit message body lines should be
max 80 characters.

Commit message body should focus on what and why, not how (the code explains that). It should
explain side effects or other unintuitive consequences.

## Documentation

README.md is for users and contributors: how to install, use, build and test the
project. Don't document the reasons behind tooling or dependency choices,
workarounds, or version quirks there. Put those in the commit message, or in a
code comment next to the setting they explain.

CHANGELOG.md is a short, high-level list of what changed for users since the last release. Group
related changes into one line, and leave out details that are in docs/ or the commit messages.
Always mention changes that break existing code or change results, such as memory figures.

## Comments, documentation and commit messages

Don't write unnecessary comments. If a comment doesn't add any value, it's unnecessary maintenance
burden. Prefer making the code itself more explanatory, e.g. by naming things.

Describe the thing itself and the guarantees it makes: its inputs, outputs and behaviour.
Never describe who calls it or how a caller uses it. If a fact only matters to one caller, it
belongs in that caller's project.
