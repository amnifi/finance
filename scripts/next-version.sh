#!/bin/sh
# Prints the next version: the newest vX.Y.Z tag raised by patch, minor or
# major. With "beta" it is that version's next beta, X.Y.Z-beta.N.
#
# "auto" reads the commits since that tag: minor when one is a feat: or a
# breaking change, else patch. A major version is always someone's decision.
#
# A version that already has betas is never undercut: after 1.3.0-beta.2,
# "patch" gives 1.3.0-beta.3, or 1.3.0 for a full release.
#
# Tags are the only record of the version. With no tag yet it counts from
# FIRST, the last version released before this repository was published.
#
#   scripts/next-version.sh auto|patch|minor|major [beta]
set -eu

FIRST=4.6.1

bump=${1:-}
channel=${2:-}
usage() {
  echo "usage: next-version.sh auto|patch|minor|major [beta]" >&2
  exit 2
}
case "$channel" in '' | beta) ;; *) usage ;; esac

# Reads X.Y.Z lines, prints the highest. Plain `sort` would put 0.9.0 above
# 0.10.0.
highest() { sort -t . -k 1,1n -k 2,2n -k 3,3n | tail -n 1; }

number='[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*'
current=$(git tag --list 'v*' | sed -n "s/^v\($number\)\$/\1/p" | highest)
range=${current:+v$current..}HEAD
current=${current:-$FIRST}

if [ "$bump" = auto ]; then
  feature='^feat(\([^)]*\))?:|^[a-z]+(\([^)]*\))?!:'
  if git log --no-merges --format=%s "$range" | grep -Eq "$feature" \
    || git log --no-merges --format=%b "$range" | grep -Eq '^BREAKING[ -]CHANGE:'; then
    bump=minor
  else
    bump=patch
  fi
fi

major=${current%%.*}
rest=${current#*.}
minor=${rest%%.*}
patch=${rest#*.}

case "$bump" in
  major) next="$((major + 1)).0.0" ;;
  minor) next="$major.$((minor + 1)).0" ;;
  patch) next="$major.$minor.$((patch + 1))" ;;
  *) usage ;;
esac

# Betas of a version that is out already are older than it, so they lose here.
betas=$(git tag --list 'v*-beta.*' | sed -n "s/^v\($number\)-beta\.[0-9][0-9]*\$/\1/p")
next=$(printf '%s\n' "$next" $betas | highest)

if [ "$channel" = beta ]; then
  last=$(git tag --list "v$next-beta.*" \
    | sed -n 's/^.*-beta\.\([0-9][0-9]*\)$/\1/p' | sort -n | tail -n 1)
  next="$next-beta.$((${last:-0} + 1))"
fi
echo "$next"
