#!/bin/bash
# Signs the two release APKs with ONE key and says what came out: MOSS and MOSS Code share a pairing on the phone, and Android lets
# them only when the same key signed both. Run by the workflow "Android release", and by the owner in his own terminal.
#
#   sign-release.sh <folder with the unsigned APKs> <empty folder for the signed ones>
#
# The key comes from the environment and nowhere else, and is never printed:
#   MOSS_ANDROID_KEYSTORE            the keystore file
#   MOSS_ANDROID_KEY_ALIAS           the key's name in it
#   MOSS_ANDROID_KEYSTORE_PASSWORD   its password; in a terminal apksigner asks for it when this is not set
#   MOSS_ANDROID_KEY                 "owner" (as if unset), or "throwaway": then every file's name begins with THROWAWAY
# apksigner and zipalign are Android's build tools: on the PATH, or in $ANDROID_HOME/build-tools.
set -euo pipefail
IN="${1:?usage: sign-release.sh <unsigned> <out>}"; OUT="${2:?usage: sign-release.sh <unsigned> <out>}"
missing=()
[ -n "${MOSS_ANDROID_KEYSTORE:-}" ] || missing+=(MOSS_ANDROID_KEYSTORE)
[ -n "${MOSS_ANDROID_KEY_ALIAS:-}" ] || missing+=(MOSS_ANDROID_KEY_ALIAS)
[ -n "${MOSS_ANDROID_KEYSTORE_PASSWORD:-}" ] || [ -t 0 ] || missing+=(MOSS_ANDROID_KEYSTORE_PASSWORD)
if [ ${#missing[@]} -gt 0 ]; then echo "Nothing was signed. Missing: ${missing[*]}. docs/release-by-hand.md says where the Android key comes from." >&2; exit 1; fi
[ -f "$MOSS_ANDROID_KEYSTORE" ] || { echo "Nothing was signed: there is no keystore at MOSS_ANDROID_KEYSTORE." >&2; exit 1; }

tool() {
  if command -v "$1" >/dev/null; then command -v "$1"; return; fi
  local found; found="$(ls -d "${ANDROID_HOME:-/none}"/build-tools/*/"$1" 2>/dev/null | sort -V | tail -1)"
  [ -n "$found" ] || { echo "Nothing was signed: $1 isn't here. Install Android's build tools and set ANDROID_HOME." >&2; exit 1; }
  echo "$found"
}
SIGN="$(tool apksigner)"; ALIGN="$(tool zipalign)"
VERSION="$(cat "$(dirname "$0")/../../../VERSION")"
MARK=""; [ "${MOSS_ANDROID_KEY:-owner}" = throwaway ] && MARK="THROWAWAY-"
mkdir -p "$OUT"; [ -z "$(ls -A "$OUT")" ] || { echo "Nothing was signed: $OUT isn't empty." >&2; exit 1; }

certs=()
one() { # one <unsigned APK> <the file a person downloads>
  [ -f "$IN/$1" ] || { echo "Nothing was signed: $IN/$1 isn't there." >&2; exit 1; }
  local to="$OUT/$MARK$2" pass=()
  [ -z "${MOSS_ANDROID_KEYSTORE_PASSWORD:-}" ] || pass=(--ks-pass env:MOSS_ANDROID_KEYSTORE_PASSWORD)
  "$ALIGN" -P 16 -f 4 "$IN/$1" "$to"
  "$SIGN" sign --ks "$MOSS_ANDROID_KEYSTORE" --ks-key-alias "$MOSS_ANDROID_KEY_ALIAS" ${pass[@]+"${pass[@]}"} --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true "$to"
  rm -f "$to.idsig"
  "$ALIGN" -c -P 16 4 "$to"
  "$SIGN" verify --verbose --min-sdk-version 26 "$to" >/dev/null
  certs+=("$("$SIGN" verify --print-certs "$to" | awk '/certificate SHA-256 digest: / && !n++ {print $NF}')")
}
one moss-unsigned.apk "MOSS-$VERSION-android.apk"
one moss-code-unsigned.apk "MOSS-Code-$VERSION-android.apk"
[ -n "${certs[0]}" ] && [ "${certs[0]}" = "${certs[1]}" ] || { echo "The two apps are not signed by one key: throw both away." >&2; exit 1; }
SUM="shasum -a 256"; command -v shasum >/dev/null || SUM=sha256sum
(cd "$OUT" && $SUM ./*.apk | sed 's| \./| |' > "${MARK}SHA256SUMS-android.txt" && cat "${MARK}SHA256SUMS-android.txt")
echo "Signed by one key${MARK:+, a THROWAWAY one: never give these to anybody}."
echo "Its fingerprint, for services/site/site.json (phones.androidSha256): $(echo "${certs[0]}" | tr a-f A-F | sed 's/../&:/g; s/:$//')"
