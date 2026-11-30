#!/bin/sh

set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)
TEST_DIR=$(mktemp -d "${TMPDIR:-/tmp}/hellotest-startup.XXXXXX")
trap 'rm -rf "$TEST_DIR"' EXIT HUP INT TERM

mkdir -p "$TEST_DIR/bin"
cat > "$TEST_DIR/bin/docker" <<'EOF'
#!/bin/sh
set -eu

case "$1" in
  ps) exit 0 ;;
  network) exit 0 ;;
  inspect) printf 'attached\n'; exit 0 ;;
  image)
    [ "$2" = inspect ] || exit 92
    [ "${MOCK_MINIO_PRESENT:-1}" = 1 ] && exit 0
    exit 1 ;;
  build)
    printf '%s\n' 'minio source build' >> "$MOCK_DOCKER_TRACE"
    exit "${MOCK_MINIO_BUILD_STATUS:-0}" ;;
  compose) shift ;;
  *) echo "Unexpected Docker command: $*" >&2; exit 90 ;;
esac

[ "$1" != "version" ] || exit 0
MOCK_IS_OPS=0
MOCK_HAS_OPS_NETWORK=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --env-file) shift 2 ;;
    -f) case "$2" in */docker-compose.ops.yml) MOCK_IS_OPS=1 ;; */docker-compose.ops-network.yml) MOCK_HAS_OPS_NETWORK=1 ;; esac; shift 2 ;;
    *) break ;;
  esac
done

if [ "$MOCK_IS_OPS" = 1 ]; then
  printf 'ops %s\n' "$*" >> "$MOCK_DOCKER_TRACE"
  [ "$1" != up ] || exit "${MOCK_OPS_STATUS:-0}"
  exit 0
fi

if [ "${MOCK_REQUIRE_OPS_NETWORK:-0}" = 1 ] && [ "$MOCK_IS_OPS" = 0 ] && [ "$MOCK_HAS_OPS_NETWORK" != 1 ]; then
  echo 'Monitoring-enabled startup must include declarative network membership' >&2
  exit 94
fi

if [ "$1" = config ]; then
  [ "$2" = --format ] && [ "$3" = yaml ] || exit 93
  shift 3
  printf '%s\n' 'name: local-run' services:
  case "$*" in
    redis) printf '  %s:\n' redis ;;
    schema-migrate) printf '  %s:\n' postgres schema-migrate ;;
    *)
      [ "${MOCK_STORAGE_REQUIRED:-1}" = 0 ] || printf '  %s:\n' minio
      printf '  %s:\n' postgres schema-migrate api
      [ "$*" = api ] || printf '  %s:\n' frontend
      ;;
  esac
  exit 0
fi

printf '%s\n' "$*" >> "$MOCK_DOCKER_TRACE"
case "$1" in
  pull)
    if [ "${MOCK_PULL_STATUS:-0}" != "0" ]; then
      echo 'Registry unavailable for runtime image' >&2
      exit "$MOCK_PULL_STATUS"
    fi
    ;;
  build) exit "${MOCK_BUILD_STATUS:-0}" ;;
  up)
    if [ "${MOCK_UP_STATUS:-0}" != 0 ]; then
      echo 'schema-migrate exited with a migration error' >&2
      exit "$MOCK_UP_STATUS"
    fi
    ;;
  ps) ;;
  *) echo "Unexpected Compose command: $*" >&2; exit 91 ;;
esac
EOF
chmod +x "$TEST_DIR/bin/docker"

# Reproduce a VPS with no usable host Node executable.
cat > "$TEST_DIR/bin/node" <<'EOF'
#!/bin/sh
printf 'Unexpected host Node invocation\n' >> "$MOCK_DOCKER_TRACE"
exit 127
EOF
chmod +x "$TEST_DIR/bin/node"
export PATH="$TEST_DIR/bin:$PATH"
export HELLOTEST_OPS_ENABLED=false
export HELLOTEST_ENV_DIR="$TEST_DIR/config"
export MOCK_DOCKER_TRACE="$TEST_DIR/docker.trace"

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

reset_case() {
  : > "$MOCK_DOCKER_TRACE"
  export MOCK_PULL_STATUS=0 MOCK_BUILD_STATUS=0 MOCK_OPS_STATUS=0 MOCK_UP_STATUS=0
  export MOCK_MINIO_PRESENT=1 MOCK_MINIO_BUILD_STATUS=0 MOCK_STORAGE_REQUIRED=1
}

assert_trace() {
  actual=$(cat "$MOCK_DOCKER_TRACE")
  [ "$actual" = "$1" ] || {
    printf 'Expected Compose calls:\n%s\nActual Compose calls:\n%s\n' "$1" "$actual" >&2
    fail "$2"
  }
  printf 'PASS: %s\n' "$2"
}

full_pull='pull --ignore-buildable --policy missing minio postgres api frontend'
api_pull='pull --ignore-buildable --policy missing minio postgres api'

reset_case
TESTENGINE_WEB_REPLICAS=1 "$ROOT_DIR/hellotest.sh" up --build --stack local --no-cache > "$TEST_DIR/output" 2>&1
assert_trace "$full_pull
build --no-cache
up -d" 'runtime images are ready before an uncached build and the local migration image is never pulled'

reset_case
export MOCK_MINIO_PRESENT=0
"$ROOT_DIR/hellotest.sh" up --build --stack local > "$TEST_DIR/output" 2>&1
assert_trace "minio source build
$full_pull
up -d --build" 'missing default MinIO is built before runtime pulls and application startup'

reset_case
export MOCK_MINIO_PRESENT=0 MOCK_MINIO_BUILD_STATUS=18
if "$ROOT_DIR/hellotest.sh" up --build --stack local > "$TEST_DIR/output" 2>&1; then
  fail 'failed MinIO source build must prevent startup'
fi
assert_trace 'minio source build' 'a failed MinIO build cannot proceed to pulls or startup'

reset_case
export MOCK_MINIO_PRESENT=0
if "$ROOT_DIR/hellotest.sh" up --build --stack local --skip-image-pull > "$TEST_DIR/output" 2>&1; then
  fail 'offline startup must reject an absent default MinIO image'
fi
assert_trace '' 'offline startup never downloads or compiles a missing MinIO image'
grep -F 'npm run build:minio' "$TEST_DIR/output" >/dev/null || fail 'offline failure must explain how to prepare MinIO'

reset_case
export MOCK_MINIO_PRESENT=0 MOCK_STORAGE_REQUIRED=0
"$ROOT_DIR/hellotest.sh" up --build --stack local redis > "$TEST_DIR/output" 2>&1
assert_trace 'pull --ignore-buildable --policy missing redis
up -d --build redis' 'a scoped service without MinIO does not build it'

reset_case
export MOCK_MINIO_PRESENT=0
MINIO_IMAGE=registry.example.test/minio:custom "$ROOT_DIR/hellotest.sh" up --build --stack local > "$TEST_DIR/output" 2>&1
assert_trace "$full_pull
up -d --build" 'custom MinIO registry images are never replaced by a source build'

reset_case
"$ROOT_DIR/hellotest.sh" up --build --stack local frontend > "$TEST_DIR/output" 2>&1
assert_trace "$full_pull
up -d --build frontend" 'cached builds preserve service scope and include dependencies in preflight'

reset_case
export MOCK_PULL_STATUS=17
if "$ROOT_DIR/hellotest.sh" up --build --stack local --no-cache > "$TEST_DIR/output" 2>&1; then
  fail 'failed dependency pull must return failure'
fi
assert_trace "$full_pull" 'failed dependency pull prevents build and startup'
grep -F 'Registry unavailable for runtime image' "$TEST_DIR/output" >/dev/null \
  || fail 'the original pull error must remain visible'
grep -F 'no application build or startup was attempted' "$TEST_DIR/output" >/dev/null \
  || fail 'pull failure must explain that build and startup were skipped'
if grep -F 'HelloTest is starting' "$TEST_DIR/output" >/dev/null; then
  fail 'failed startup must not report success'
fi

reset_case
export MOCK_BUILD_STATUS=18
if "$ROOT_DIR/hellotest.sh" up --build --stack local --no-cache > "$TEST_DIR/output" 2>&1; then
  fail 'failed source build must return failure'
fi
assert_trace "$full_pull
build --no-cache" 'failed source build still prevents startup'

reset_case
export MOCK_UP_STATUS=20
if HELLOTEST_OPS_ENABLED=true "$ROOT_DIR/hellotest.sh" up --stack local > "$TEST_DIR/output" 2>&1; then
  fail 'failed migration must fail the startup command'
else
  [ "$?" = 20 ] || fail 'startup must preserve the Compose exit code'
fi
assert_trace 'up -d' 'application startup failure stops before monitoring startup'
grep -F 'schema-migrate exited with a migration error' "$TEST_DIR/output" >/dev/null || fail 'startup must retain the original Compose error'
grep -F './hellotest.sh logs --stack local schema-migrate api' "$TEST_DIR/output" >/dev/null || fail 'startup must point to migration and API logs'
if grep -F 'HelloTest is starting' "$TEST_DIR/output" >/dev/null; then
  fail 'failed migration must not report success'
fi

reset_case
export MOCK_PULL_STATUS=17
"$ROOT_DIR/hellotest.sh" up --build --stack local --no-cache --skip-image-pull --service api > "$TEST_DIR/output" 2>&1
assert_trace 'build --no-cache --with-dependencies api
up -d api' 'skip-image-pull bypasses preflight and forwards explicit service targets'

reset_case
"$ROOT_DIR/hellotest.sh" deploy --build --stack local --no-cache --skip-git-pull --yes frontend > "$TEST_DIR/output" 2>&1
assert_trace "$full_pull
build --no-cache --with-dependencies frontend
up -d --force-recreate frontend
ps" 'scoped deployment prepares and builds dependencies before uncached recreation'

reset_case
"$ROOT_DIR/hellotest.sh" deploy --build --stack local --skip-git-pull --yes api > "$TEST_DIR/output" 2>&1
assert_trace "$api_pull
up -d --build --force-recreate api
ps" 'deployment prepares dependencies before cached build and recreation'

reset_case
export MOCK_PULL_STATUS=17
if "$ROOT_DIR/hellotest.sh" deploy --build --stack local --no-cache --skip-git-pull --yes > "$TEST_DIR/output" 2>&1; then
  fail 'deployment must fail when a dependency cannot be pulled'
fi
assert_trace "$full_pull" 'failed deployment preflight prevents build and recreation'

reset_case
export MOCK_PULL_STATUS=17
"$ROOT_DIR/hellotest.sh" deploy --build --stack local --skip-git-pull --skip-image-pull --yes api > "$TEST_DIR/output" 2>&1
assert_trace 'up -d --build --force-recreate api
ps' 'deployment honors skip-image-pull'

printf 'MINIO_IMAGE=registry.example.test/minio:custom\nAPI_STARTUP_TIMEOUT_MS=240000\nHELLOTEST_SCHEMA_MODE=verify\nHELLOTEST_INSTANCE_SETUP_MODULES=workspace,planning\n' > "$TEST_DIR/override.env"
(
  unset MINIO_IMAGE API_STARTUP_TIMEOUT_MS HELLOTEST_INSTANCE_SETUP_MODULES HELLOTEST_SCHEMA_MODE
  "$ROOT_DIR/hellotest.sh" config --stack local --config "$TEST_DIR/override.env" > "$TEST_DIR/output"
)
grep -Fx 'MINIO_IMAGE=registry.example.test/minio:custom' "$HELLOTEST_ENV_DIR/local.env" >/dev/null \
  || fail 'custom MinIO image must reach the generated Compose environment'
printf 'PASS: custom MinIO image reaches the generated Compose environment\n'
grep -Fx 'API_STARTUP_TIMEOUT_MS=240000' "$HELLOTEST_ENV_DIR/local.env" >/dev/null \
  || fail 'custom API startup timeout must reach the generated Compose environment'
printf 'PASS: custom API startup timeout reaches the generated Compose environment\n'
grep -Fx 'HELLOTEST_INSTANCE_SETUP_MODULES=workspace,planning' "$HELLOTEST_ENV_DIR/local.env" >/dev/null \
  || fail 'instance setup selection must reach the generated Compose environment'
printf 'PASS: instance setup selection reaches the generated Compose environment\n'
grep -Fx 'HELLOTEST_SCHEMA_MODE=verify' "$HELLOTEST_ENV_DIR/local.env" >/dev/null || fail 'schema verification mode must reach Compose'
(unset HELLOTEST_SCHEMA_MODE; "$ROOT_DIR/hellotest.sh" config --stack local > "$TEST_DIR/output")
grep -Fx 'HELLOTEST_SCHEMA_MODE=verify' "$HELLOTEST_ENV_DIR/local.env" >/dev/null || fail 'schema mode must persist across ordinary restarts'
if HELLOTEST_SCHEMA_MODE=skip "$ROOT_DIR/hellotest.sh" config --stack local > "$TEST_DIR/output" 2>&1; then fail 'invalid schema modes must fail closed'; fi
printf 'PASS: schema mode is validated, propagated and preserved across restarts\n'

reset_case
export MOCK_UP_STATUS=21
if (unset HELLOTEST_SCHEMA_MODE; "$ROOT_DIR/hellotest.sh" up --stack local) > "$TEST_DIR/output" 2>&1; then
  fail 'failed schema verification must fail startup'
else
  [ "$?" = 21 ] || fail 'schema verification failure must preserve the Compose exit code'
fi
assert_trace 'up -d' 'saved verify mode has no automatic migration fallback'
grep -F 'HELLOTEST_SCHEMA_MODE=migrate ./hellotest.sh up --stack local' "$TEST_DIR/output" >/dev/null \
  || fail 'saved verify mode failure must explain how to migrate through Docker'
grep -Fx 'HELLOTEST_SCHEMA_MODE=verify' "$HELLOTEST_ENV_DIR/local.env" >/dev/null \
  || fail 'failed verification must preserve the selected mode'

reset_case
HELLOTEST_SCHEMA_MODE=migrate "$ROOT_DIR/hellotest.sh" up --stack local > "$TEST_DIR/output" 2>&1
assert_trace 'up -d' 'explicit migrate mode reuses the built API image'
grep -Fx 'HELLOTEST_SCHEMA_MODE=migrate' "$HELLOTEST_ENV_DIR/local.env" >/dev/null \
  || fail 'explicit migrate mode must replace saved verify mode'


reset_case
unset HELLOTEST_OPS_ENABLED
MOCK_REQUIRE_OPS_NETWORK=1 TESTENGINE_WEB_REPLICAS=1 "$ROOT_DIR/hellotest.sh" up --build --stack local --no-cache > "$TEST_DIR/output" 2>&1
assert_trace "$full_pull
build --no-cache
up -d
ops up -d
ops ps" 'the exact local startup command includes ops without host Node'

grep -E '^GRAFANA_ADMIN_PASSWORD=[0-9a-f]{64}$' "$HELLOTEST_ENV_DIR/ops.env" >/dev/null || fail 'ops must prepare random credentials without Node'
prepared_ops_password=$(sed -n 's/^GRAFANA_ADMIN_PASSWORD=//p' "$HELLOTEST_ENV_DIR/ops.env")
grep -Fx "OPS_GRAFANA_PASSWORD=$prepared_ops_password" "$HELLOTEST_ENV_DIR/local.env" >/dev/null || fail 'API configuration must receive prepared Grafana credentials'

reset_case
export MOCK_OPS_STATUS=19
"$ROOT_DIR/hellotest.sh" up --stack local > "$TEST_DIR/output" 2>&1
assert_trace 'up -d
ops up -d' 'monitoring startup failure does not fail application startup'
grep -F 'Warning: monitoring could not complete' "$TEST_DIR/output" >/dev/null || fail 'ops failure must be reported'

reset_case
HELLOTEST_OPS_ENABLED=false "$ROOT_DIR/hellotest.sh" up --stack local > "$TEST_DIR/output" 2>&1
assert_trace 'up -d' 'local monitoring can be explicitly disabled'

reset_case
"$ROOT_DIR/hellotest.sh" status --stack local > "$TEST_DIR/output" 2>&1
assert_trace 'ps
ops ps' 'local status includes monitoring'

reset_case
HELLOTEST_OPS_ENABLED=false HELLOTEST_MCP_PUBLIC_URL=https://qa.example.test/api/mcp \
  HELLOTEST_MCP_OAUTH_ENABLED=true \
  HELLOTEST_MCP_ALLOWED_HOSTS=qa.example.test,api \
  WORKFLOW_CREDENTIAL_KEY=fixture-credential-encryption-key-32-characters \
  "$ROOT_DIR/hellotest.sh" up --stack local redis > "$TEST_DIR/output" 2>&1
"$ROOT_DIR/hellotest.sh" status --stack local > "$TEST_DIR/output" 2>&1
grep -Fx 'WORKFLOW_CREDENTIAL_KEY=fixture-credential-encryption-key-32-characters' "$HELLOTEST_ENV_DIR/local.env" >/dev/null || fail 'credential key must survive subsequent launcher commands'
grep -Fx 'HELLOTEST_MCP_PUBLIC_URL=https://qa.example.test/api/mcp' "$HELLOTEST_ENV_DIR/local.env" >/dev/null || fail 'public MCP endpoint must survive subsequent launcher commands'
grep -Fx 'HELLOTEST_MCP_OAUTH_ENABLED=true' "$HELLOTEST_ENV_DIR/local.env" >/dev/null || fail 'MCP OAuth setting must survive subsequent launcher commands'
grep -Fx 'HELLOTEST_MCP_ALLOWED_HOSTS=qa.example.test,api' "$HELLOTEST_ENV_DIR/local.env" >/dev/null || fail 'MCP allowed hosts must survive subsequent launcher commands'
printf 'PASS: credential encryption key and MCP deployment settings persist across launcher commands\n'

reset_case
HELLOTEST_ENV_DIR="$TEST_DIR/cloud-config" HELLOTEST_OPS_ENABLED=false HELLOTEST_PUBLIC_URL=https://app.hellotest.ai \
  "$ROOT_DIR/hellotest.sh" up --stack platform redis > "$TEST_DIR/output" 2>&1
grep -Fx 'HELLOTEST_MCP_PUBLIC_URL=https://app.hellotest.ai/api/mcp' "$TEST_DIR/cloud-config/platform.env" >/dev/null || fail 'HTTPS public API must advertise its MCP endpoint by default'
printf 'PASS: HTTPS cloud gateway supplies the default external MCP authority\n'

reset_case
HELLOTEST_ENV_DIR="$TEST_DIR/cloud-local" HELLOTEST_OPS_ENABLED=false HELLOTEST_MCP_OAUTH_ENABLED=true \
  HELLOTEST_PUBLIC_URL=https://app.hellotest.ai \
  CORS_ORIGIN=https://app.hellotest.ai,https://client.example.test \
  HELLOTEST_LOCAL_RUN_ENGINE_URL=https://runner.example.test \
  TESTENGINE_WEB_REPLICAS=1 "$ROOT_DIR/hellotest.sh" up --build --stack local --no-cache > "$TEST_DIR/output" 2>&1
assert_trace "$full_pull
build --no-cache
up -d" 'cloud local stack uses the exact uncached build command'
HELLOTEST_ENV_DIR="$TEST_DIR/cloud-local" HELLOTEST_OPS_ENABLED=false \
  TESTENGINE_WEB_REPLICAS=1 "$ROOT_DIR/hellotest.sh" up --build --stack local --no-cache > "$TEST_DIR/output" 2>&1
for expected_setting in \
  'HELLOTEST_PUBLIC_URL=https://app.hellotest.ai' \
  'HELLOTEST_API_PUBLIC_URL=https://app.hellotest.ai/api' \
  'HELLOTEST_MCP_PUBLIC_URL=https://app.hellotest.ai/api/mcp' \
  'HELLOTEST_MCP_OAUTH_ENABLED=true' \
  'CORS_ORIGIN=https://app.hellotest.ai,https://client.example.test' \
  'HELLOTEST_LOCAL_RUN_ENGINE_URL=https://runner.example.test' \
  'HELLOTEST_LOCAL_CALLBACK_BASE_URL=https://app.hellotest.ai/api'; do
  grep -Fx "$expected_setting" "$TEST_DIR/cloud-local/local.env" >/dev/null || fail "cloud setting must survive rebuild: $expected_setting"
done
printf 'PASS: exact local rebuild retains public endpoint, browser origins, and remote runner callback configuration\n'

printf 'Startup regression checks completed without contacting Docker or starting services.\n'
