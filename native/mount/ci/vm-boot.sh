#!/bin/bash
# CI only, on a GitHub Ubuntu runner: boots a cloud image under KVM, reachable as ci@127.0.0.1 -p 2222 (passwordless
# sudo) with the key $RUNNER_TEMP/vmkey. The image's checksum is checked against the distribution's own list first.
#   vm-boot.sh <image url> <checksums url> <sha256|sha512>
set -eu
. "$(dirname "$0")/ci-only.sh"
URL="$1"; SUMS="$2"; ALG="$3"
T="${RUNNER_TEMP:?}"
img="$(basename "$URL")"
echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm.rules > /dev/null
sudo udevadm control --reload-rules && sudo udevadm trigger --name-match=kvm
bash "$(dirname "$0")/../../../scripts/ci/apt-retry.sh" update -qq && sudo apt-get install -y -qq qemu-system-x86 qemu-utils cloud-image-utils > /dev/null
curl -fsSL --retry 3 "$URL" -o "$T/$img"
curl -fsSL --retry 3 "$SUMS" -o "$T/SUMS"
want="$(grep -F "$img" "$T/SUMS" | head -1 | awk '{print $1}')"
[ -n "$want" ] || { echo "::error::no checksum for $img in $SUMS"; exit 1; }
echo "$want  $T/$img" | "${ALG}sum" -c -
qemu-img create -q -f qcow2 -F qcow2 -b "$T/$img" "$T/vm.qcow2" 10G
ssh-keygen -q -t ed25519 -N '' -f "$T/vmkey"
printf '%s\n' '#cloud-config' 'users:' '  - name: ci' '    sudo: ALL=(ALL) NOPASSWD:ALL' '    shell: /bin/bash' '    ssh_authorized_keys:' "      - $(cat "$T/vmkey.pub")" > "$T/user-data"
cloud-localds "$T/seed.iso" "$T/user-data"
qemu-system-x86_64 -enable-kvm -cpu host -smp 2 -m 3072 -display none -daemonize \
  -drive file="$T/vm.qcow2",if=virtio -drive file="$T/seed.iso",if=virtio,format=raw \
  -nic user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:2222-:22
for _ in $(seq 1 120); do
  ssh -q -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=3 -i "$T/vmkey" -p 2222 ci@127.0.0.1 true && { echo "vm-boot: up"; exit 0; }
  sleep 5
done
echo "::error::the VM did not answer ssh in 10 minutes"; exit 1
