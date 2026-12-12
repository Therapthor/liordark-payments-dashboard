#!/bin/bash
# Servidor de video de «Directos» (MediaMTX). Lo llama el deploy; es idempotente.
# Si algo falla solo avisa: el deploy del panel NO se cae por esto.
#  · Binario oficial con versión y checksum SHA256 fijos; si no coincide, no se instala.
#  · Corre como el usuario «nobody» (nunca root), con pm2: «liordark-directos».
#  · API, WHIP/WHEP y HLS solo en 127.0.0.1. Al exterior solo 8189 (udp/tcp) y 1935 (RTMP).
#  · Toda autenticación la decide el panel (authMethod http, solo local, con secreto).
set -u
VER="v1.9.3"
SHA256="0b885dbfa4ef9c14cd00191c57d90d804255ff50403a28b85ceee7988c535b60"
URL="https://github.com/bluenviron/mediamtx/releases/download/${VER}/mediamtx_${VER}_linux_amd64.tar.gz"
DIR="${DIRECTOS_DIR:-/opt/liordark-directos}"
PANEL_PORT="${PANEL_PORT:-4000}"
CHANGED=0

[ "$(id -u)" = "0" ] || { echo "⚠️ Directos: se necesita root para instalar el servidor de video"; exit 1; }
[ "$(uname -m)" = "x86_64" ] || { echo "⚠️ Directos: este servidor no es x86_64"; exit 1; }
mkdir -p "$DIR" && chmod 755 "$DIR" || exit 1

if [ ! -x "$DIR/mediamtx" ] || [ "$(cat "$DIR/VERSION" 2>/dev/null)" != "$VER" ]; then
  TMP="$(mktemp -d)" || exit 1
  if ! curl -fsSL --max-time 180 -o "$TMP/m.tgz" "$URL"; then echo "⚠️ Directos: no se pudo descargar MediaMTX"; rm -rf "${TMP:?}"; exit 1; fi
  if ! echo "$SHA256  $TMP/m.tgz" | sha256sum -c - >/dev/null 2>&1; then
    echo "⚠️ Directos: el checksum de MediaMTX NO coincide; no se instala"; rm -rf "${TMP:?}"; exit 1
  fi
  tar xzf "$TMP/m.tgz" -C "$TMP" mediamtx || { echo "⚠️ Directos: archivo dañado"; rm -rf "${TMP:?}"; exit 1; }
  install -m 755 -o root -g root "$TMP/mediamtx" "$DIR/mediamtx.new" && mv -f "$DIR/mediamtx.new" "$DIR/mediamtx"
  echo "$VER" > "$DIR/VERSION"
  rm -rf "${TMP:?}"
  CHANGED=1
  echo "Directos: MediaMTX $VER instalado"
fi

# Secreto del enlace interno (solo root lo lee; el panel lo lee de aquí).
if [ ! -s "$DIR/auth.secret" ]; then
  ( umask 077; openssl rand -hex 32 > "$DIR/auth.secret" ) || exit 1
fi
chmod 600 "$DIR/auth.secret"; chown root:root "$DIR/auth.secret"
SECRET="$(cat "$DIR/auth.secret")"

( umask 027; cat > "$DIR/mediamtx.yml.new" <<YML
logLevel: warn
logDestinations: [stdout]
api: yes
apiAddress: 127.0.0.1:9997
metrics: no
pprof: no
playback: no
rtsp: no
srt: no
rtmp: yes
rtmpAddress: :1935
rtmpEncryption: "no"
hls: yes
hlsAddress: 127.0.0.1:8888
hlsAlwaysRemux: no
hlsVariant: lowLatency
hlsSegmentCount: 7
hlsSegmentDuration: 1s
hlsPartDuration: 200ms
webrtc: yes
webrtcAddress: 127.0.0.1:8889
webrtcEncryption: no
webrtcTrustedProxies: ['127.0.0.1']
webrtcLocalUDPAddress: :8189
webrtcLocalTCPAddress: :8189
webrtcIPsFromInterfaces: yes
webrtcAdditionalHosts: [liordark.com]
authMethod: http
authHTTPAddress: http://127.0.0.1:${PANEL_PORT}/internal/live-auth/${SECRET}
authHTTPExclude:
- action: api
paths:
  live:
YML
) || exit 1
chown root:nogroup "$DIR/mediamtx.yml.new"
if ! cmp -s "$DIR/mediamtx.yml.new" "$DIR/mediamtx.yml" 2>/dev/null; then mv -f "$DIR/mediamtx.yml.new" "$DIR/mediamtx.yml"; CHANGED=1; else rm -f "$DIR/mediamtx.yml.new"; fi
chown root:nogroup "$DIR/mediamtx.yml"; chmod 640 "$DIR/mediamtx.yml"

if pm2 describe liordark-directos >/dev/null 2>&1; then
  if [ "$CHANGED" = "1" ]; then pm2 restart liordark-directos >/dev/null || exit 1; fi
else
  pm2 start "$DIR/mediamtx" --name liordark-directos --interpreter none --uid nobody --gid nogroup -- "$DIR/mediamtx.yml" >/dev/null || { echo "⚠️ Directos: pm2 no pudo iniciar MediaMTX"; exit 1; }
  pm2 save >/dev/null 2>&1 || true
fi

# Cortafuegos: solo si hay uno activo, y solo los 3 puertos del directo.
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "^Status: active"; then
  ufw allow 8189/udp >/dev/null; ufw allow 8189/tcp >/dev/null; ufw allow 1935/tcp >/dev/null
fi
echo "Directos: listo"
exit 0
