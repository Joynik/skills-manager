#!/bin/sh
# Run from the repository root. Use local branches only, never push.
set -eu

if [ "$(git branch --show-current)" != custom ] || [ -n "$(git status --porcelain)" ]; then
  echo "Switch to custom with a clean working tree before building." >&2
  exit 1
fi

for branch in fix/cyrillic-font feat/custom-descriptions feat/ru-localization feat/skill-links feat/sidebar-order feat/library-sorting feat/skill-comparison fix/project-agent-folders fix/library-scroll fix/project-active-agents feat/custom-agent-icons fix/project-agent-limit; do
  git merge --no-edit --no-ff "$branch"
done

npm run lint
# Let jsdom provide localStorage instead of Node's file-backed implementation.
if node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 25 ? 0 : 1)'; then
  NODE_OPTIONS="${NODE_OPTIONS:-} --no-experimental-webstorage" npm test
else
  npm test
fi

# Keep the personal signing identity out of the repository.
identity=$(git config --local --get skillsmanager.signingIdentity || true)
if [ -n "$identity" ]; then
  export APPLE_SIGNING_IDENTITY="$identity"
fi
npm run tauri:build -- --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'
