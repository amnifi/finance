#!/bin/sh
# Prints the version after the newest vX.Y.Z tag, raised by patch, minor or
# major. Tags are the only record of the version. With no tag yet it counts
# from FIRST, the last version released before this repository was published.
#
#   scripts/next-version.sh patch|minor|major
set -eu

FIRST=4.5.0

# --sort=-v:refname puts 0.10.0 above 0.9.0; the sed drops any tag that is not
# exactly vX.Y.Z.
current=$(git tag --list 'v*' --sort=-v:refname \
  | sed -n 's/^v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$/\1/p' \
  | head -n 1)
current=${current:-$FIRST}

major=${current%%.*}
rest=${current#*.}
minor=${rest%%.*}
patch=${rest#*.}

case "${1:-}" in
  major) echo "$((major + 1)).0.0" ;;
  minor) echo "$major.$((minor + 1)).0" ;;
  patch) echo "$major.$minor.$((patch + 1))" ;;
  *) echo "usage: next-version.sh patch|minor|major" >&2; exit 2 ;;
esac
