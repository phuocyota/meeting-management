#!/usr/bin/env bash
# Deploy meeting-management trên server: pull, cài dependencies, build, migrate DB meeting, reload PM2, kiểm tra /health.
# Cần sao lưu database meeting trước khi deploy thay đổi schema.
set -euo pipefail
cd "$(dirname "$0")"

APP_NAME=meeting-management

# git pull có thể sửa chính file này khi bash đang đọc dở; pull xong thì chạy lại bản mới từ đầu.
if [ -z "${DEPLOY_PULLED:-}" ]; then
  echo "👉 Pull code..."
  git pull --ff-only
  DEPLOY_PULLED=1 exec bash "./$(basename "$0")" "$@"
fi

echo "👉 Cài/cập nhật dependencies..."
# Cài bằng pnpm (store dùng chung, tiết kiệm dung lượng); package-lock.json vẫn là nguồn chuẩn
pnpm import && pnpm install --frozen-lockfile --config.node-linker=hoisted --allow-build=esbuild --allow-build=canvas --allow-build=sharp --allow-build=bcrypt --allow-build=msgpackr-extract --allow-build=@swc/core --allow-build=@prisma/engines --allow-build=prisma --allow-build=argon2 --config.strict-dep-builds=false

echo "👉 Build..."
npm run build

# Cổng và tên DB theo đúng thứ tự nạp env của service (env thật → .env riêng → ENV_FILE của CRM), như main.ts.
read -r MEETING_PORT_RESOLVED MEETING_DB_RESOLVED < <(node -e "
  const env = require('./dist/config/env');
  env.loadEnvFiles();
  console.log(process.env.PORT || 3005, env.databaseOptions().database);
")

# .env của CRM cũng có PORT: nếu meeting-management/.env không đặt PORT thì sẽ lấy nhầm cổng CRM.
CRM_PORT=$(node -e "
  const { readFileSync } = require('node:fs');
  const { parseEnv } = require('node:util');
  try { console.log(parseEnv(readFileSync(require('./dist/config/env').envFilePaths()[1], 'utf8')).PORT || ''); }
  catch { console.log(''); }
")
if [ -n "$CRM_PORT" ] && [ "$MEETING_PORT_RESOLVED" = "$CRM_PORT" ]; then
  echo "❌ PORT=${MEETING_PORT_RESOLVED} trùng cổng CRM. Đặt PORT riêng trong meeting-management/.env." >&2
  exit 1
fi

echo "👉 Áp dụng migrations vào database meeting: ${MEETING_DB_RESOLVED}..."
npm run migration:run

echo "👉 Reload PM2 (${APP_NAME})..."
pm2 startOrReload ecosystem.config.js --env production --update-env
pm2 save >/dev/null 2>&1 || true

echo "👉 Kiểm tra http://127.0.0.1:${MEETING_PORT_RESOLVED}/health..."
for _ in $(seq 1 30); do
  body=$(curl -fsS "http://127.0.0.1:${MEETING_PORT_RESOLVED}/health" 2>/dev/null || true)
  if [[ "$body" == *'"status":"ok"'* ]]; then
    echo "   $body"
    echo "✅ Deploy thành công!"
    exit 0
  fi
  sleep 1
done

echo "❌ /health không trả status ok sau 30 giây. Phản hồi cuối: ${body:-<không có>}" >&2
echo "   Xem log: pm2 logs ${APP_NAME} --lines 100" >&2
exit 1
