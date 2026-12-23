#!/bin/sh
# Install or update Factory on a Linux server. Run the same command again to update; data is kept.
#
# In Docker (the default; as root or with sudo). Agents are walled off from the server in the container:
#   curl -fsSL https://raw.githubusercontent.com/miladd3/factory/main/install.sh | sh
#
# Without Docker, as the user Factory runs as. Agents get that user's rights and use the server's tools,
# so it must be a user without sudo or docker:
#   curl -fsSL https://raw.githubusercontent.com/miladd3/factory/main/install.sh | sh -s -- --native
#
# --build DIR uses a source checkout instead of downloading.
# Settings (environment): FACTORY_PORT (4317), FACTORY_BIND (address to listen on). Docker only:
# FACTORY_IMAGE, FACTORY_TAILSCALE=yes|no (don't ask). Native only: FACTORY_REF (branch or commit, default main).
set -eu

# Built by .github/workflows/image.yml
REPO=miladd3/factory
DEFAULT_IMAGE="ghcr.io/$REPO:latest"
DIR=/opt/factory

say() { printf '%s\n' "$*"; }
step() { printf '\033[1m→ %s\033[0m\n' "$*"; }
die() { printf '\033[31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
compose() { root docker compose --project-directory "$DIR" "$@"; }
saved() { root sed -n "s/^$1=//p" "$DIR/.env" 2>/dev/null || true; }

fetch() { if have curl; then curl -fsSL "$1"; else wget -qO- "$1"; fi; }
# Download fully before running: a cut connection must not run half a script.
run_remote() {
  tmp=$(mktemp)
  fetch "$1" >"$tmp" || die "Could not download $1"
  root sh "$tmp" </dev/null >"$tmp.log" 2>&1 || { tail -n 20 "$tmp.log" >&2; die "$1 failed"; }
  rm -f "$tmp" "$tmp.log"
}

# Under `curl | sh` stdin is the script, so questions go to the terminal. No terminal: no.
ask() {
  (: </dev/tty) 2>/dev/null || return 1
  printf '%s [y/N] ' "$1" >/dev/tty
  read -r answer </dev/tty || return 1
  case $answer in [Yy]*) return 0 ;; *) return 1 ;; esac
}

lan_ip() { ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n1; }
is_private() { case $1 in 10.* | 192.168.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].*) return 0 ;; *) return 1 ;; esac; }

install_docker() {
  if ! have docker; then
    step "Installing Docker"
    have curl || have wget || die "Install curl first."
    run_remote https://get.docker.com
  fi
  root docker info >/dev/null 2>&1 || { have systemctl && root systemctl enable --now docker >/dev/null 2>&1; } || true
  root docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start it and run this again."
  root docker compose version >/dev/null 2>&1 || die "Docker's compose plugin is missing. Install docker-compose-plugin and run this again."
}

# Puts Factory on the tailnet over HTTPS. Sets URL on success.
use_tailscale() {
  case ${FACTORY_TAILSCALE:-} in
    yes) ;;
    no) return 1 ;;
    *)
      if [ "$FIRST" = no ]; then
        # An update keeps the choice made at install time.
        [ "$(saved FACTORY_TAILSCALE)" = yes ] || return 1
      else
        ask "Reach Factory from anywhere, privately, with Tailscale?" || return 1
      fi ;;
  esac
  have tailscale || { step "Installing Tailscale"; run_remote https://tailscale.com/install.sh; }
  root tailscale status >/dev/null 2>&1 || { step "Open the link below to add this server to Tailscale"; root tailscale up || return 1; }
  config=$(root tailscale serve status 2>/dev/null || true)
  case $config in
    *"127.0.0.1:$PORT"*) ;;
    "" | *"No serve config"*)
      # If HTTPS is off for the tailnet this prints the link to turn it on, and waits.
      root timeout 180 tailscale serve --bg "http://127.0.0.1:$PORT" || return 1 ;;
    *) say "  Tailscale already serves something else on this machine; leaving it alone."; return 1 ;;
  esac
  name=$(root tailscale status --json | sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -n1)
  [ -n "$name" ] || return 1
  URL="https://$name"
}

# Home network: reachable from it. A public address: never on the open internet over plain http.
default_bind() { if [ -n "$IP" ] && is_private "$IP"; then echo 0.0.0.0; else echo 127.0.0.1; fi; }

done_message() {
  if [ -z "$URL" ]; then
    case $BIND in
      0.0.0.0) URL="http://${IP:-localhost}:$PORT" ;;
      *) URL="http://$BIND:$PORT" ;;
    esac
  fi
  say ""
  printf '\033[32m✓ Factory is running\033[0m\n'
  if [ "$URL" = "http://127.0.0.1:$PORT" ]; then
    say "  This server has no private address, so Factory only listens on the server itself."
    say "  On your computer:  ssh -L $PORT:127.0.0.1:$PORT $(id -un)@${IP:-this-server}"
  fi
  say "  Open  $URL"
  [ -z "$CODE" ] || say "  Code  $CODE"
}

main_docker() {
  [ "$(id -u)" = 0 ] || have sudo || die "Run this as root, or add --native to install without Docker."

  FIRST=yes
  root test ! -f "$DIR/.env" || FIRST=no
  if [ -n "$BUILD" ]; then IMAGE=factory:local
  else
    IMAGE=${FACTORY_IMAGE:-$(saved FACTORY_IMAGE)}
    IMAGE=${IMAGE:-$DEFAULT_IMAGE}
    [ -n "$IMAGE" ] || die "Factory's image is not published yet. From a source checkout, run: sh install.sh --build ."
  fi
  PORT=${FACTORY_PORT:-$(saved FACTORY_PORT)}
  PORT=${PORT:-4317}

  install_docker

  if [ -n "$BUILD" ]; then
    step "Building Factory (a few minutes)"
    root docker build -q -t "$IMAGE" "$BUILD" >/dev/null || die "The build failed."
  elif ! { step "Downloading Factory"; root docker pull -q "$IMAGE" >/dev/null 2>&1; }; then
    root docker image inspect "$IMAGE" >/dev/null 2>&1 || die "Could not download $IMAGE"
    say "  Not downloaded; using the copy of $IMAGE already here."
  fi

  URL=""
  TS=no
  BIND=${FACTORY_BIND:-}
  if use_tailscale; then
    TS=yes
    BIND=${BIND:-127.0.0.1}
  fi
  IP=$(lan_ip)
  BIND=${BIND:-$(saved FACTORY_BIND)}
  BIND=${BIND:-$(default_bind)}

  step "Starting Factory"
  root mkdir -p "$DIR"
  # Factory's settings, kept on update. It can hold secrets.
  root touch "$DIR/factory.env" && root chmod 600 "$DIR/factory.env"
  root tee "$DIR/compose.yaml" >/dev/null <<'YAML'
# Written by Factory's install.sh; changes here are lost on update. Put yours in compose.override.yaml.
name: factory
services:
  factory:
    image: ${FACTORY_IMAGE}
    restart: unless-stopped
    init: true
    ports: ["${FACTORY_BIND}:${FACTORY_PORT}:4317"]
    volumes: ["data:/data"]
    env_file: [factory.env]
volumes:
  data:
    name: factory-data
YAML
  printf 'FACTORY_IMAGE=%s\nFACTORY_PORT=%s\nFACTORY_BIND=%s\nFACTORY_TAILSCALE=%s\n' "$IMAGE" "$PORT" "$BIND" "$TS" | root tee "$DIR/.env" >/dev/null
  compose --progress quiet up -d --wait || { compose logs --tail 20 || true; die "Factory did not start."; }

  CODE=$(compose exec -T factory cat /data/setup-code </dev/null 2>/dev/null || true)
  done_message
}

# ---------------------------------------------------------------- native

# Node 24 (LTS) into Factory's own folder, checked against nodejs.org's checksums.
install_node() {
  case $(uname -m) in x86_64) arch=x64 ;; *) arch=arm64 ;; esac
  base=https://nodejs.org/dist/latest-v24.x
  line=$(fetch "$base/SHASUMS256.txt" | grep " node-v[0-9.]*-linux-$arch.tar.gz$") || die "Could not find Node.js for linux-$arch."
  file=${line##* }
  version=${file%-linux-*}
  if [ ! -x "$HOME_DIR/$version/bin/node" ]; then
    step "Installing Node.js ${version#node-}"
    tmp=$(mktemp)
    fetch "$base/$file" >"$tmp" || die "Could not download Node.js."
    printf '%s  %s\n' "${line%% *}" "$tmp" | sha256sum -c - >/dev/null 2>&1 || die "The Node.js download is corrupt."
    tar -xzf "$tmp" -C "$HOME_DIR" && mv "$HOME_DIR/${file%.tar.gz}" "$HOME_DIR/$version"
    rm -f "$tmp"
  fi
  ln -sfn "$version" "$HOME_DIR/node"
}

install_claude() {
  if ! have claude && [ ! -x "$HOME/.local/bin/claude" ]; then
    step "Installing the claude CLI"
    tmp=$(mktemp)
    fetch https://claude.ai/install.sh >"$tmp" || die "Could not download the claude CLI."
    bash "$tmp" </dev/null >"$tmp.log" 2>&1 || { tail -n 20 "$tmp.log" >&2; die "The claude CLI did not install."; }
    rm -f "$tmp" "$tmp.log"
  fi
  CLAUDE=$(command -v claude || echo "$HOME/.local/bin/claude")
}

install_app() {
  new=$HOME_DIR/app.new
  rm -rf "$new" && mkdir -p "$new"
  if [ -n "$BUILD" ]; then
    step "Copying Factory from $BUILD"
    tar -C "$BUILD" --exclude=./node_modules --exclude=./data --exclude=./factory.env --exclude=./.git --exclude=./web/dist --exclude=./test-results -cf - . | tar -C "$new" -xf -
  else
    step "Downloading Factory"
    tmp=$(mktemp)
    fetch "https://github.com/$REPO/archive/${FACTORY_REF:-main}.tar.gz" >"$tmp" && tar -xzf "$tmp" -C "$new" --strip-components=1 || die "Could not download Factory."
    # GitHub writes the commit into the archive. Factory compares it with main to notice a new version.
    printf 'FACTORY_VERSION=%s\n' "$(gzip -dc "$tmp" 2>/dev/null | git get-tar-commit-id)" >"$new/version.env"
    rm -f "$tmp"
  fi
  step "Building Factory (a minute or two)"
  log=$HOME_DIR/build.log
  (
    cd "$new" && PATH="$HOME_DIR/node/bin:$PATH" && export PATH &&
      npm ci --ignore-scripts --no-audit --no-fund && npx vite build web && npm prune --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund
  ) >"$log" 2>&1 || { tail -n 20 "$log" >&2; die "The build failed (full log: $log)."; }
}

# A systemd user service, like any per-user app. Lingering keeps it running without a login.
install_service() {
  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  if ! loginctl show-user "$(id -un)" -p Linger 2>/dev/null | grep -q yes; then
    loginctl enable-linger "$(id -un)" 2>/dev/null ||
      die "Factory must keep running after you log out. Ask an admin to run: sudo loginctl enable-linger $(id -un)"
  fi
  i=0
  while [ ! -S "$XDG_RUNTIME_DIR/bus" ] && [ $i -lt 20 ]; do sleep 0.5; i=$((i + 1)); done
  systemctl --user show-environment >/dev/null 2>&1 || die "Could not reach your systemd user session. Log in as $(id -un) directly (ssh) and run this again."
  unit=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
  mkdir -p "$unit"
  cat >"$unit/factory.service" <<UNIT
# Written by Factory's install.sh; changes here are lost on update. Put yours in factory.service.d/.
[Unit]
Description=Factory
After=network-online.target

[Service]
WorkingDirectory=$HOME_DIR/app
Environment=FACTORY_SETUP=1
Environment=FACTORY_INSTALL=native
Environment=FACTORY_DATA_DIR=$HOME_DIR/data
Environment=FACTORY_CLAUDE_BIN=$CLAUDE
Environment=PATH=$HOME_DIR/node/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
EnvironmentFile=$CONF
# Which commit this is; not there after --build.
EnvironmentFile=-$HOME_DIR/app/version.env
ExecStart=$HOME_DIR/node/bin/node server/main.ts
# Also retries until the listen address exists (for example a Docker bridge at boot).
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --quiet factory.service
}

# The new version did not start: put the previous one back, so the page works again.
go_back() {
  [ -d "$HOME_DIR/app.old" ] || die "Factory did not start."
  rm -rf "$HOME_DIR/app"
  mv "$HOME_DIR/app.old" "$HOME_DIR/app"
  # Said before the restart: Factory reads it when it is back (server/update).
  printf '\033[31m✗ %s\033[0m\n' "The new version did not start, so the previous one is back." >&2
  systemctl --user restart factory.service
  exit 1
}

main_native() {
  [ "$(id -u)" != 0 ] || die "Run --native as the user Factory should run as, not root: its agents get that user's rights."
  for g in $(id -nG); do
    case $g in
      sudo | wheel | admin | docker | lxd | libvirt | adm)
        die "$(id -un) is in the '$g' group, so Factory's agents could take over this server. Make a user just for Factory (as root: useradd -m -s /bin/bash factory) and run this as that user, or install with Docker (without --native)." ;;
    esac
  done
  for c in git curl tar sha256sum systemctl loginctl; do have "$c" || die "Install $c first."; done

  HOME_DIR=${XDG_DATA_HOME:-$HOME/.local/share}/factory
  CONF=${XDG_CONFIG_HOME:-$HOME/.config}/factory/env
  mkdir -p "$HOME_DIR" "$(dirname "$CONF")"
  touch "$CONF" && chmod 600 "$CONF"

  IP=$(lan_ip)
  PORT=${FACTORY_PORT:-$(sed -n 's/^PORT=//p' "$CONF")}
  PORT=${PORT:-4317}
  BIND=${FACTORY_BIND:-$(sed -n 's/^HOST=//p' "$CONF")}
  BIND=${BIND:-$(default_bind)}
  # Anything else written there stays (FACTORY_PASSWORD, GITHUB_TOKEN, …).
  { grep -v -e '^HOST=' -e '^PORT=' "$CONF" || true; printf 'HOST=%s\nPORT=%s\n' "$BIND" "$PORT"; } >"$CONF.new"
  mv "$CONF.new" "$CONF"

  install_node
  install_claude
  install_app

  step "Starting Factory"
  install_service
  rm -rf "$HOME_DIR/app.old"
  [ ! -d "$HOME_DIR/app" ] || mv "$HOME_DIR/app" "$HOME_DIR/app.old"
  mv "$HOME_DIR/app.new" "$HOME_DIR/app"
  systemctl --user restart factory.service

  case $BIND in 0.0.0.0) probe=127.0.0.1 ;; *) probe=$BIND ;; esac
  i=0
  until curl -fsS -o /dev/null "http://$probe:$PORT/api/auth" 2>/dev/null; do
    i=$((i + 1))
    [ $i -lt 60 ] || { journalctl --user -u factory.service -n 20 --no-pager >&2 || true; go_back; }
    sleep 1
  done
  rm -rf "$HOME_DIR/app.old"
  URL=""
  CODE=$(cat "$HOME_DIR/data/setup-code" 2>/dev/null || true)
  done_message
  say "  Logs  journalctl --user -u factory -f"
}

main() {
  BUILD=""
  NATIVE=no
  while [ $# -gt 0 ]; do
    case $1 in
      --build) [ $# -ge 2 ] || die "--build needs a folder"; BUILD=$(cd "$2" && pwd) || die "No folder $2"; shift 2 ;;
      --native) NATIVE=yes; shift ;;
      *) die "Unknown option: $1" ;;
    esac
  done
  [ "$(uname -s)" = Linux ] || die "This installer is for Linux servers."
  case $(uname -m) in x86_64 | aarch64 | arm64) ;; *) die "Unsupported processor: $(uname -m)" ;; esac
  if [ $NATIVE = yes ]; then main_native; else main_docker; fi
}

main "$@"
