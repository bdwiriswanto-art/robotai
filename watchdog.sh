#!/usr/bin/env bash
set -u

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-3001}"
BORE_SERVER="${BORE_SERVER:-bore.pub}"
PUBLIC_URL_FILE="${APP_DIR}/PUBLIC_URL.txt"
HISTORY_FILE="${APP_DIR}/watchdog-history.jsonl"
BORE_LOG="${APP_DIR}/bore.log"

now_wib() {
  TZ="Asia/Jakarta" date +"%Y-%m-%dT%H:%M:%S+07:00"
}

append_history() {
  local event="$1"
  local url="$2"
  local code="$3"
  local detail="$4"
  local ts
  ts="$(now_wib)"
  printf '{"ts":"%s","event":"%s","url":"%s","http_status":%s,"detail":"%s"}\n' \
    "$ts" "$event" "$url" "${code:-0}" "${detail//\"/\\\"}" >> "$HISTORY_FILE"
}

check_http_ok() {
  local url="$1"
  local code
  code="$(curl -sS -o /dev/null -w "%{http_code}" --max-time 6 "${url%/}/api/state" 2>/dev/null || echo "000")"
  echo "$code"
}

CURRENT_URL=""
if [[ -f "$PUBLIC_URL_FILE" ]]; then
  CURRENT_URL="$(tr -d ' \r\n' < "$PUBLIC_URL_FILE")"
fi

BORE_PID="$(pgrep -f "bore local ${PORT}" | head -n 1 || true)"

if [[ -n "$BORE_PID" && -n "$CURRENT_URL" ]]; then
  HTTP_CODE="$(check_http_ok "$CURRENT_URL")"
  if [[ "$HTTP_CODE" == "200" ]]; then
    append_history "healthy" "$CURRENT_URL" "$HTTP_CODE" "Tunnel aktif dan merespons HTTP 200"
    echo "[OK] Tunnel aktif: $CURRENT_URL (HTTP $HTTP_CODE)"
    exit 0
  fi
fi

# Tunnel mati atau URL gagal HTTP 200 -> restart bore
if ! command -v bore >/dev/null 2>&1; then
  append_history "error" "$CURRENT_URL" "0" "Binary bore tidak ditemukan di PATH"
  echo "[ERR] Binary 'bore' tidak ditemukan. Install bore terlebih dahulu."
  exit 1
fi

pkill -f "bore local ${PORT}" >/dev/null 2>&1 || true
sleep 1

: > "$BORE_LOG"
nohup bore local "$PORT" --to "$BORE_SERVER" > "$BORE_LOG" 2>&1 &
NEW_PID=$!

NEW_URL=""
for _ in $(seq 1 12); do
  sleep 0.5
  HOST_PORT="$(grep -oE "${BORE_SERVER//./\\.}:[0-9]+" "$BORE_LOG" | head -n 1 || true)"
  if [[ -n "$HOST_PORT" ]]; then
    NEW_URL="http://${HOST_PORT}"
    break
  fi
done

if [[ -z "$NEW_URL" ]]; then
  append_history "error" "" "0" "Gagal mendapatkan URL publik dari bore (PID ${NEW_PID})"
  echo "[ERR] Gagal membaca URL baru dari bore.log"
  exit 1
fi

printf '%s\n' "$NEW_URL" > "$PUBLIC_URL_FILE"
sleep 1
NEW_CODE="$(check_http_ok "$NEW_URL")"

append_history "restarted" "$NEW_URL" "$NEW_CODE" "Tunnel di-restart otomatis (PID ${NEW_PID})"
echo "[RESTARTED] URL publik baru: $NEW_URL (HTTP $NEW_CODE)"

# Opsional: jalankan NOTIFY_CMD jika dikonfigurasi (mis. kirim ke WA/Telegram)
if [[ -n "${NOTIFY_CMD:-}" ]]; then
  MISSION_CONTROL_URL="$NEW_URL" MISSION_CONTROL_HTTP="$NEW_CODE" /bin/sh -c "$NOTIFY_CMD" || true
fi
