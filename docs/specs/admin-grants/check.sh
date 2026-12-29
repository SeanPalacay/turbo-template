#!/usr/bin/env bash
# Runs TLC on every configuration and compares each result with the expected one.
# Usage: ./check.sh, or TLA2TOOLS=/path/to/tla2tools.jar ./check.sh to skip the download.
# Needs Docker. The README says what to do when the checksum no longer matches.
set -euo pipefail

jar_url=https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar
jar_sha256=660e7b331afbf57249801377f8352d12d953c838bf94e1dedd6b4c42bc6766c8
image=eclipse-temurin:21-jre@sha256:29a28010cbba870b62ada5c495c258393aef8476c9ba886059de4901024bbd6b

spec="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
jar="$work/tla2tools.jar"
if [[ -n "${TLA2TOOLS:-}" ]]; then
	cp "$TLA2TOOLS" "$jar"
else
	curl --fail --silent --show-error --location --retry 3 --output "$jar" "$jar_url"
fi
if ! echo "$jar_sha256  $jar" | shasum -a 256 --check --status; then
	echo "tla2tools.jar is not the pinned file (sha256 $(shasum -a 256 "$jar" | cut -d' ' -f1)). See README.md."
	exit 1
fi
chmod 755 "$work"
failed=0

expect() {
	local config="$1" want="$2" output got
	output=$(docker run --rm --network none -v "$spec":/spec:ro -v "$jar":/tla2tools.jar:ro -w /spec \
		"$image" java -XX:+UseParallelGC -cp /tla2tools.jar tlc2.TLC \
		-metadir /tmp/states -config "$config.cfg" AdminGrants.tla 2>&1) || true
	if grep -q "No error has been found" <<<"$output"; then
		got="holds"
	else
		got=$(sed -n 's/^Error: Invariant \(.*\) is violated.*/\1/p' <<<"$output" | head -1)
	fi
	if [[ "$got" == "$want" ]]; then
		echo "ok    $config: $want"
	else
		echo "FAIL  $config: expected $want, got ${got:-an error}"
		echo "$output" | tail -30
		failed=1
	fi
}

expect role-lock AtLeastOneAdmin
expect role-lock-delete-after AtLeastOneAdmin
expect broken-count-outside AtLeastOneAdmin
expect row-lock-two-callers holds
expect row-lock-grant-check holds
expect row-lock-three-callers AtLeastOneAdmin
expect row-lock-stale-grantor GrantorStillAdmin
exit "$failed"
