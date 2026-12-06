# Sourced first by every script here that uses sudo (installs a root-owned program, writes /etc/apparmor.d, loads or
# unloads profiles, changes system folders, or reads AppArmor's state as root): nothing machine-wide is ever changed
# outside a disposable CI runner. It refuses, with one line and exit 2, unless CI=true, GITHUB_ACTIONS=true and Linux.
#   . "$(dirname "$0")/ci-only.sh"
if [ "${CI:-}" != true ] || [ "${GITHUB_ACTIONS:-}" != true ] || [ "$(uname -s)" != Linux ]; then
  echo "$(basename "$0"): refused: it changes the machine with sudo, so it runs only on a GitHub Actions Linux runner (CI=true, GITHUB_ACTIONS=true, Linux)" >&2
  exit 2
fi
