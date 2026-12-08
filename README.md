# Portainer Stack Linter

A small web app: paste a Portainer (Docker Compose) stack and get back a linted, formatted version, plus the environment variables to go with it.

## What it does

- Lints and fixes the stack with [dclint](https://github.com/zavoloklom/docker-compose-linter), using its default rules. Remaining issues are listed under the result.
- Gives no output for a stack that is not valid YAML or breaks the Compose schema. Best-practice findings, such as an untagged image, do not block it.
- Repairs invalid indentation on a best-effort basis and flags the affected lines. Check them. Invalid files over 1500 lines are only reported, not repaired.
- Preserves comments. If dclint's automatic fixes cannot be applied without losing content or breaking the stack, they are skipped and you are told.
- Moves `environment` values into `${VARIABLES}`. Multi-line values stay in the stack, with a warning.
- Moves host bind-mount sources into variables. Named volumes are left alone.
- Lists variables you already wrote as `${X}`, with their default (`${X:-default}`) or empty.

The environment panel is formatted for Portainer's **Advanced mode** environment variable editor: copy it and paste it there.

## Security

**There is no authentication, and stacks contain secrets.** Run it only on a trusted network and do not expose it to the internet. The app serves plain HTTP.

- Request bodies are not logged or stored.
- dclint only sees the stack after `environment` values and bind-mount sources have been replaced. It works on a temporary file, which is deleted straight away.
- Nothing else is removed. Comments are kept as they are, and so are secrets written elsewhere (for example in `command`, `labels` or multi-line values).

## Deploy on Portainer

1. Go to **Stacks** > **Add stack**.
2. Paste [`compose.yaml`](compose.yaml) into the web editor.
3. Optionally set `HOST_PORT` (default `8080`) in the stack's environment variables.
4. Deploy, then open `http://<host>:<HOST_PORT>`.

Images are published to `ghcr.io/gianlucameloni/portainer-stack-linter` for `linux/amd64` and `linux/arm64`. After the first release the GHCR package may need to be made public once (package page > **Package settings** > **Change visibility**); until then, pulling it requires registry credentials.

## Local development

Requires Node.js 26.13 or later ([`mise.toml`](mise.toml) pins a suitable version).

```sh
npm ci
npm test
npm start   # http://localhost:8080, override with PORT
```

## Contributing and releases

1. Branch from `main` and open a pull request (GitHub Flow).
2. Use [Conventional Commits](https://www.conventionalcommits.org/) for every commit and for the pull request title. CI checks both, runs the tests and builds the image.
3. Merge into `main`. If you squash, keep the pull request title as the commit message, because that is what determines the release (in the repository settings, set the squash commit message to default to the pull request title).

On every push to `main`, [semantic-release](https://semantic-release.gitbook.io/) decides from the commits whether to release: `fix` and `perf` give a patch, and `feat` a minor version. While the project is on `0.x`, a breaking change (`!` after the type, or a `BREAKING CHANGE:` footer) also gives a minor version. To move to `1.0.0` and normal major releases, remove `releaseRules` from [`.releaserc.json`](.releaserc.json).

The `0.x` series starts from a `v0.0.0` tag on the first commit, which must be pushed with `main`. A release creates a Git tag and a GitHub release, then pushes the image tagged `X.Y.Z`, `X.Y` and `latest` (plus `X` from `1.0.0`). Other commit types, such as `docs` or `chore`, release nothing.

If the image job fails after a release, use **Re-run failed jobs**.
