#!/usr/bin/env bash
# Boot a fresh Ubuntu userspace in private mount/PID namespaces, then discard it.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'Run with sudo on Ubuntu 24.04.' >&2; exit 2; }
usage='Usage: verify-linux-deb-clean.sh package.deb output-directory fixture-directory [companion.deb]'
package="$(realpath "${1:?$usage}")"
output="$(realpath -m "${2:?Output directory is required}")"
fixtures="$(realpath "${3:?Fixture directory is required}")"
# An optional companion (the other identity's deb) is installed alongside to prove coexistence.
companion="${4:+$(realpath "$4")}"
scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v debootstrap >/dev/null
[[ -f "$package" ]]
mkdir -p "$output"
rig_parent="$(mktemp -d /var/tmp/plvs-deb-rig.XXXXXX)"
rig="$rig_parent/root"
cleanup() {
  if [[ -d "$rig/var/tmp/plvs-package-verification" ]]; then
    cp -a "$rig/var/tmp/plvs-package-verification/." "$output/"
  fi
  # mktemp owns this exact directory; the child PID namespace has exited and its mounts are gone.
  [[ "$rig_parent" == /var/tmp/plvs-deb-rig.* ]] && rm -rf -- "$rig_parent"
}
trap cleanup EXIT
mirror=http://archive.ubuntu.com/ubuntu
security_mirror=http://security.ubuntu.com/ubuntu
if [[ -n ${PLVS_UBUNTU_MIRRORS:-} ]]; then
  read -ra mirrors <<< "$PLVS_UBUNTU_MIRRORS"
  for i in "${!mirrors[@]}"; do
    rig="$rig_parent/root-$i"
    if timeout --kill-after=15s 4m debootstrap --include=ca-certificates --variant=minbase noble "$rig" "${mirrors[i]}" 2>&1 | tee -a "$output/bootstrap.log"; then
      break
    fi
    if (( i + 1 == ${#mirrors[@]} )); then exit 1; fi
  done
  printf '%s\n' "${mirrors[@]}" > "$rig/tmp/plvs-ubuntu-mirrors"
else
  debootstrap --variant=minbase noble "$rig" "$mirror" 2>&1 | tee "$output/bootstrap.log"
fi
# mktemp starts at 0700; after pivot_root this becomes /, which normal users must traverse.
chmod 0755 "$rig"
mkdir -p "$rig/opt/plvs-package-tests"
cp "$package" "$rig/tmp/plvs-package.deb"
companion_argument=
if [[ -n "$companion" ]]; then
  cp "$companion" "$rig/tmp/plvs-companion.deb"
  companion_argument=/tmp/plvs-companion.deb
fi
cp -a "$fixtures" "$rig/tmp/sidecar-fixtures"
cp "$scripts/verify-linux-deb.sh" "$scripts/verify-linux-desktop.py" "$rig/opt/plvs-package-tests/"
unshare --mount --pid --fork bash -s -- "$rig" "$companion_argument" "$mirror" "$security_mirror" \
  > "$output/verification.log" 2>&1 <<'RIG'
set -euo pipefail
rig=$1
companion=$2
mirror=$3
security_mirror=$4
mount --make-rprivate /
mount --bind "$rig" "$rig"
mount -t proc proc "$rig/proc"
mount --rbind /dev "$rig/dev"
mount --make-rslave "$rig/dev"
cd "$rig"
mkdir .old-root
pivot_root . .old-root
umount -l /.old-root
set_sources() {
  cat > /etc/apt/sources.list <<SOURCES
deb $1 noble main universe
deb $1 noble-updates main universe
deb $2 noble-security main universe
SOURCES
}
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d
chmod +x /usr/sbin/policy-rc.d
touch /etc/plvs-disposable-package-rig
chmod -R a+rX /tmp/sidecar-fixtures
rig_packages=(python3 xvfb xauth dbus-x11 pulseaudio desktop-file-utils fonts-dejavu-core libgl1-mesa-dri)
if [[ -f /tmp/plvs-ubuntu-mirrors ]]; then
  mapfile -t candidates < /tmp/plvs-ubuntu-mirrors
  debs=(/tmp/plvs-package.deb)
  if [[ -n $companion ]]; then debs+=("$companion"); fi
  for i in "${!candidates[@]}"; do
    set_sources "${candidates[i]}" "${candidates[i]}"
    if timeout 90 apt-get --error-on=any update -qq &&
       timeout 180 apt-get --download-only --no-install-recommends install -y "${rig_packages[@]}"; then
      DEBIAN_FRONTEND=noninteractive apt-get --no-download install -y --no-install-recommends "${rig_packages[@]}"
      if timeout 240 apt-get --download-only install -y "${debs[@]}"; then break; fi
    fi
    if (( i + 1 == ${#candidates[@]} )); then exit 1; fi
  done
else
  set_sources "$mirror" "$security_mirror"
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${rig_packages[@]}"
fi
bash /opt/plvs-package-tests/verify-linux-deb.sh /tmp/plvs-package.deb \
  /var/tmp/plvs-package-verification /tmp/sidecar-fixtures ${companion:+"$companion"}
RIG
echo "PASS: fresh Ubuntu installation verification; evidence in $output"
