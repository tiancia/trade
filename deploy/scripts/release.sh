#!/usr/bin/env bash
set -euo pipefail
umask 077

ROOT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
CONFIG_FILE=''
RELEASE_FILE=''
RECORD_DIR=''
ACTION=''
NO_PULL=false
NO_EGRESS=false
TARGETS=()
IMAGE_KEYS=(BACKEND_IMAGE COCKPIT_IMAGE X_CONSOLE_IMAGE CONTROL_CONSOLE_IMAGE EGRESS_IMAGE)
WAIT_TIMEOUT=${DEPLOY_WAIT_TIMEOUT:-180}
ACCESS_MODE=${DEPLOY_ACCESS_MODE:-private}
manifest_tmp=''
record_tmp=''
mutation_started=false
phase=''
phase_started_at=0
backend_update=false
backend_stopped=false
schema_target=0

usage() {
  cat <<'EOF'
Deploy one application instance, or restore a previous image release.

Usage: bash deploy/scripts/release.sh COMMAND [options] [SERVICE ...]

Commands:
  validate   Validate the manifest and Compose configuration; start nothing
  deploy     Pull first, stop selected containers, then recreate them and wait
  rollback   Deploy deploy/releases/previous.env (or an explicit --release)

Options:
  --root DIR      Existing deployment root; defaults to this script's repository
  --config FILE   Runtime secrets/config; defaults to deploy/.env
  --release FILE  Non-secret image manifest; deploy/validate: deploy/release.env
  --access MODE   private (default), or public with compose.public.yaml
  --no-pull       Require all needed images already loaded locally; never pull
  --no-egress     Full release only: leave the proxy stopped and reuse local
                  MySQL, Redis and gateway images instead of pulling from Docker Hub
  --help          Show this help

Services: backend cockpit x-console control-console egress gateway.
Omit services for the initial/full deployment. Full deployment also starts
mysql/redis with --no-recreate. A selected-service update does not start or
change dependencies; deploy the full stack before using selected updates.

Private access uses only compose.prod.yaml. Public access adds compose.public.yaml
and requires its domain/TLS configuration. Pass --access public for every public
validate, deploy, and rollback command (or export DEPLOY_ACCESS_MODE=public).
The access mode is not stored in image manifests or read from the runtime config.

Backend updates check schema compatibility, stop the old backend and save a
verified local MySQL backup in deploy/releases/database-backups. The new backend
runs versioned Flyway migrations before becoming ready. Migration failure stops
the release; never automatically repair history or restore a database backup.
Older images cannot run against a newer schema. Use a compatible forward fix.

The script never sources or prints runtime config, uses compose down, or removes
volumes. Image manifests accept only five *_IMAGE
keys and an optional RELEASE_VERSION. Successful operations update release.env
and releases/current.env; rollback swaps current and previous, so it is repeatable.
If an update fails after stopping containers, inspect schema and application;
the script exits unsuccessfully and retains the last successful version record.
EOF
}

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
require_value() { [[ $# -ge 2 && -n $2 && $2 != --* ]] || fail "$1 requires a value"; }
phase_start() {
  phase=$1
  phase_started_at=$SECONDS
  printf 'DEPLOY_STAGE stage=%s event=start elapsed_seconds=0 exit_code=0\n' "$phase"
}
phase_complete() {
  printf 'DEPLOY_STAGE stage=%s event=complete elapsed_seconds=%s exit_code=0\n' \
    "$phase" "$((SECONDS - phase_started_at))"
  phase=''
}
cleanup() {
  local status=$?
  trap - EXIT
  if ((status != 0)) && [[ -n $phase ]]; then
    printf 'DEPLOY_STAGE stage=%s event=failed elapsed_seconds=%s exit_code=%s\n' \
      "$phase" "$((SECONDS - phase_started_at))" "$status" >&2 || true
  fi
  if ((status != 0)) && [[ $mutation_started == true ]]; then
    if [[ $backend_stopped == true ]]; then
      compose_run stop backend >&2 || true
    fi
    printf 'Deployment failed. Containers may be stopped or partially updated. Last successful image records were retained. Database changes may have committed; inspect before retrying and do not blindly roll back an image or repair migration history.\n' >&2 || true
  fi
  # Failure recovery still uses this Compose --env-file; keep it until stop completes.
  [[ -z $manifest_tmp ]] || rm -f -- "$manifest_tmp" || true
  [[ -z $record_tmp ]] || rm -f -- "$record_tmp" || true
  exit "$status"
}
trap cleanup EXIT

while (($#)); do
  case "$1" in
    --root) require_value "$@"; ROOT_DIR=$2; shift 2 ;;
    --config) require_value "$@"; CONFIG_FILE=$2; shift 2 ;;
    --release) require_value "$@"; RELEASE_FILE=$2; shift 2 ;;
    --access) require_value "$@"; ACCESS_MODE=$2; shift 2 ;;
    --no-pull) NO_PULL=true; shift ;;
    --no-egress) NO_EGRESS=true; shift ;;
    --help|-h) usage; exit 0 ;;
    validate|deploy|rollback)
      [[ -z $ACTION ]] || fail 'Specify exactly one command'
      ACTION=$1; shift ;;
    --*) fail "Unknown option: $1" ;;
    *) TARGETS+=("$1"); shift ;;
  esac
done

phase_start validation
[[ -n $ACTION ]] || { usage >&2; exit 1; }
[[ -d $ROOT_DIR ]] || fail 'Deployment root directory does not exist'
ROOT_DIR=$(cd -- "$ROOT_DIR" && pwd -P)
[[ $ROOT_DIR != / ]] || fail 'Deployment root must not be the filesystem root'
[[ -d $ROOT_DIR/deploy ]] || fail 'deploy directory not found at deployment root'
[[ -f $ROOT_DIR/compose.prod.yaml ]] || fail 'compose.prod.yaml not found at deployment root'
CONFIG_FILE=${CONFIG_FILE:-"$ROOT_DIR/deploy/.env"}
RECORD_DIR="$ROOT_DIR/deploy/releases"
case "$ACCESS_MODE" in private|public) ;; *) fail 'Access mode must be private or public' ;; esac
[[ $WAIT_TIMEOUT =~ ^[1-9][0-9]*$ ]] || fail 'DEPLOY_WAIT_TIMEOUT must be a positive number of seconds'
for service in "${TARGETS[@]}"; do
  case "$service" in backend|cockpit|x-console|control-console|egress|gateway) ;; *) fail "Unsupported application service: $service" ;; esac
done
FULL_DEPLOY=false
if ((${#TARGETS[@]} == 0)); then
  FULL_DEPLOY=true
  application_services=(backend cockpit x-console control-console)
  TARGETS=("${application_services[@]}" gateway)
  if [[ $NO_EGRESS == false ]]; then TARGETS=(egress "${TARGETS[@]}"); fi
elif [[ $NO_EGRESS == true ]]; then
  fail '--no-egress requires a full release without individual services'
fi
if [[ -z $RELEASE_FILE ]]; then
  if [[ $ACTION == rollback ]]; then
    RELEASE_FILE="$RECORD_DIR/previous.env"
  else
    RELEASE_FILE="$ROOT_DIR/deploy/release.env"
  fi
fi
[[ -f $CONFIG_FILE ]] || fail "Runtime configuration not found: $CONFIG_FILE"
[[ -f $RELEASE_FILE ]] || fail "Image manifest not found: $RELEASE_FILE"
if [[ $ACCESS_MODE == public ]]; then
  [[ -f $ROOT_DIR/compose.public.yaml ]] || fail 'compose.public.yaml not found at repository root'
fi
command -v docker >/dev/null || fail 'docker is required'

# Never source an env file. Accept a deliberately narrow non-secret manifest.
read_manifest() {
  local file=$1 line key value
  local -n result=$2
  result=()
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    [[ $line =~ ^[[:space:]]*(#.*)?$ ]] && continue
    [[ $line =~ ^([A-Z_]+)=([A-Za-z0-9][A-Za-z0-9._:/@+-]*)$ ]] || fail "Invalid image manifest line in $file"
    key=${BASH_REMATCH[1]}
    value=${BASH_REMATCH[2]}
    case "$key" in BACKEND_IMAGE|COCKPIT_IMAGE|X_CONSOLE_IMAGE|CONTROL_CONSOLE_IMAGE|EGRESS_IMAGE|RELEASE_VERSION) ;; *) fail "Unexpected manifest key: $key" ;; esac
    [[ ! -v result[$key] ]] || fail "Duplicate manifest key: $key"
    [[ $value != *://* ]] || fail "Image references cannot contain URL schemes: $key"
    if [[ $key == RELEASE_VERSION ]]; then
      [[ $value =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*$ ]] || fail 'Invalid RELEASE_VERSION'
    fi
    result[$key]=$value
  done < "$file"
  for key in "${IMAGE_KEYS[@]}"; do
    # The previous deployment predates the separate console. Never invent its old image.
    if [[ ${3:-false} == true && $key == CONTROL_CONSOLE_IMAGE && -z ${result[$key]:-} ]]; then continue; fi
    [[ -n ${result[$key]:-} ]] || fail "Missing manifest key: $key"
  done
}

write_manifest() {
  local file=$1 key
  local -n values=$2
  {
    [[ -z ${values[RELEASE_VERSION]:-} ]] || printf 'RELEASE_VERSION=%s\n' "${values[RELEASE_VERSION]}"
    for key in "${IMAGE_KEYS[@]}"; do
      [[ -n ${values[$key]:-} ]] || continue
      printf '%s=%s\n' "$key" "${values[$key]}"
    done
  } > "$file"
}

declare -A desired=() current=() activated=()
read_manifest "$RELEASE_FILE" desired
if [[ $ACTION != validate ]]; then
  command -v flock >/dev/null || fail 'flock is required (Ubuntu util-linux)'
  mkdir -p -- "$RECORD_DIR"
  exec 9>"$RECORD_DIR/.release.lock"
  flock -n 9 || fail 'Another deployment is already running'
fi
if [[ -f $RECORD_DIR/current.env ]]; then
  read_manifest "$RECORD_DIR/current.env" current true
  if [[ $FULL_DEPLOY == false && -z ${current[CONTROL_CONSOLE_IMAGE]:-} ]]; then
    fail 'The control-console service requires an initial full deployment before selected-service updates'
  fi
fi

# For a single-service release, preserve the successful images of other services.
for key in "${IMAGE_KEYS[@]}"; do
  activated[$key]=${desired[$key]}
  if [[ $FULL_DEPLOY == false && -n ${current[$key]:-} ]]; then
    activated[$key]=${current[$key]}
  fi
done
activated[RELEASE_VERSION]=${desired[RELEASE_VERSION]:-}
for service in "${TARGETS[@]}"; do
  [[ $service != backend ]] || backend_update=true
  case "$service" in
    backend) activated[BACKEND_IMAGE]=${desired[BACKEND_IMAGE]} ;;
    cockpit) activated[COCKPIT_IMAGE]=${desired[COCKPIT_IMAGE]} ;;
    x-console) activated[X_CONSOLE_IMAGE]=${desired[X_CONSOLE_IMAGE]} ;;
    control-console) activated[CONTROL_CONSOLE_IMAGE]=${desired[CONTROL_CONSOLE_IMAGE]} ;;
    egress) activated[EGRESS_IMAGE]=${desired[EGRESS_IMAGE]} ;;
  esac
done

manifest_tmp=$(mktemp "${TMPDIR:-/tmp}/trade-release.XXXXXX")
write_manifest "$manifest_tmp" activated
compose=(docker compose --project-directory "$ROOT_DIR" --env-file "$CONFIG_FILE" --env-file "$manifest_tmp" -f "$ROOT_DIR/compose.prod.yaml")
if [[ $ACCESS_MODE == public ]]; then
  compose+=(-f "$ROOT_DIR/compose.public.yaml")
fi
if [[ $NO_EGRESS == true ]]; then
  # Managed CI stages this override alongside the incoming release script.
  override="$(dirname -- "${BASH_SOURCE[0]}")/compose.no-egress.yaml"
  [[ -f $override ]] || fail 'Missing compose.no-egress.yaml beside release.sh'
  compose+=(-f "$override")
fi
image_environment=()
for key in "${IMAGE_KEYS[@]}"; do
  image_environment+=("$key=${activated[$key]}")
done
compose_run() { env "${image_environment[@]}" "${compose[@]}" "$@"; }

# Credentials remain inside the MySQL container. Never source env files or put
# passwords on the host command line. All version queries are read-only.
mysql_query() {
  compose_run exec -T mysql sh -ec 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql --protocol=TCP -h 127.0.0.1 -u "$MYSQL_USER" "$MYSQL_DATABASE" --batch --skip-column-names -e "$1"' sh "$1"
}
schema_version() {
  local history invalid version
  history=$(mysql_query "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='flyway_schema_history'")
  [[ $history == 0 || $history == 1 ]] || fail 'Unable to read database migration history'
  if [[ $history == 0 ]]; then printf '0\n'; return; fi
  invalid=$(mysql_query "SELECT COUNT(*) FROM flyway_schema_history WHERE success=0 OR (version IS NOT NULL AND version NOT REGEXP '^[0-9]+$')")
  [[ $invalid == 0 ]] || fail 'Failed or unsupported migrations exist; inspect and reconcile before deployment'
  version=$(mysql_query 'SELECT COALESCE(MAX(CAST(version AS UNSIGNED)),0) FROM flyway_schema_history WHERE success=1')
  [[ $version =~ ^[0-9]{1,9}$ ]] || fail 'Invalid database schema version'
  printf '%s\n' "$((10#$version))"
}
database_preflight() {
  local label current_version non_transactional
  label=$(docker image inspect --format '{{ index .Config.Labels "com.trade.database.version" }}' "${activated[BACKEND_IMAGE]}")
  case "$label" in ''|'<no value>'|'<nil>') label=0 ;; esac
  [[ $label =~ ^[0-9]{1,9}$ ]] || fail 'Backend image has an invalid database version label'
  schema_target=$((10#$label))
  current_version=$(schema_version)
  ((schema_target >= current_version)) || fail "Backend schema version $schema_target is older than database version $current_version; image downgrade refused"
  non_transactional=$(mysql_query "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND ENGINE<>'InnoDB'")
  [[ $non_transactional == 0 ]] || fail 'Automatic deployment backup requires all database tables to use InnoDB'
  printf 'DATABASE_PREFLIGHT_OK current=%s target=%s\n' "$current_version" "$schema_target"
}
database_backup() {
  local directory="$RECORD_DIR/database-backups" backup_file
  command -v gzip >/dev/null || fail 'gzip is required for the pre-migration backup'
  command -v sha256sum >/dev/null || fail 'sha256sum is required for the pre-migration backup'
  mkdir -p -- "$directory"
  backup_file=$(mktemp "$directory/before-migration-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXX.sql.gz")
  compose_run exec -T mysql sh -ec 'MYSQL_PWD="$MYSQL_PASSWORD" exec mysqldump --protocol=TCP -h 127.0.0.1 --single-transaction --quick --no-tablespaces --set-gtid-purged=OFF --triggers -u "$MYSQL_USER" "$MYSQL_DATABASE"' | gzip -c > "$backup_file"
  gzip -t "$backup_file"
  sha256sum "$backup_file" > "$backup_file.sha256"
  printf 'DATABASE_BACKUP_OK file=%s\n' "$backup_file"
}

compose_run config -q
phase_complete
if [[ $ACTION == validate ]]; then
  printf 'Compose configuration and image manifest are valid (%s access). No containers changed.\n' "$ACCESS_MODE"
  exit 0
fi

required_services=("${TARGETS[@]}")
if [[ $FULL_DEPLOY == true ]]; then
  required_services+=(mysql redis)
fi
# Complete every pull/image check before stopping or changing a container.
if [[ $NO_PULL == false ]]; then
  phase_start image_pull
  if [[ $NO_EGRESS == true ]]; then
    # Docker Hub uses the host SSH tunnel. Only the application registry bypasses it.
    compose_run pull "${application_services[@]}"
  else
    compose_run pull "${required_services[@]}"
  fi
  phase_complete
fi
if [[ $NO_PULL == true || $NO_EGRESS == true ]]; then
  phase_start local_image_check
  image_list=$(compose_run config --images "${required_services[@]}")
  [[ -n $image_list ]] || fail 'Compose returned no required images'
  while IFS= read -r image; do
    [[ -z $image ]] || docker image inspect "$image" >/dev/null
  done <<< "$image_list"
  phase_complete
fi

if [[ $FULL_DEPLOY == true ]]; then
  mutation_started=true
  phase_start dependencies_start
  compose_run up -d --pull never --no-recreate --wait --wait-timeout "$WAIT_TIMEOUT" mysql redis
  phase_complete
fi
if [[ $backend_update == true ]]; then
  phase_start database_preflight
  database_preflight
  phase_complete
fi

if ((${#current[@]})); then
  record_tmp=$(mktemp "$RECORD_DIR/.record.XXXXXX")
  write_manifest "$record_tmp" current
  cp -- "$record_tmp" "$RECORD_DIR/$(date -u +%Y%m%dT%H%M%SZ)-$$.env"
  mv -f -- "$record_tmp" "$RECORD_DIR/previous.env"
  record_tmp=''
fi
# Retain the requested images too, so a failed rollback can be retried explicitly
# even after previous.env has been refreshed to the last successful state.
record_tmp=$(mktemp "$RECORD_DIR/.record.XXXXXX")
write_manifest "$record_tmp" activated
mv -f -- "$record_tmp" "$RECORD_DIR/target-$(date -u +%Y%m%dT%H%M%SZ)-$$.env"
record_tmp=''

mutation_started=true
phase_start container_stop
[[ $backend_update == false ]] || backend_stopped=true
stop_targets=("${TARGETS[@]}")
if [[ $NO_EGRESS == true ]]; then
  # Stop a previously deployed tunnel, including one in a restart loop.
  stop_targets+=(egress)
fi
compose_run stop "${stop_targets[@]}"
phase_complete
if [[ $backend_update == true ]]; then
  phase_start database_backup
  database_backup
  phase_complete
fi
# Recreate selected applications so bind-mounted files replaced atomically on
# the host (SSH keys, certificates, gateway template) bind to their new inode.
phase_start container_start_and_health
compose_run up -d --pull never --no-deps --force-recreate --wait --wait-timeout "$WAIT_TIMEOUT" "${TARGETS[@]}"
phase_complete
if [[ $backend_update == true ]]; then
  phase_start database_verification
  installed_version=$(schema_version)
  [[ $installed_version == "$schema_target" ]] || fail "Installed schema version $installed_version does not match backend image version $schema_target"
  phase_complete
fi

phase_start release_record
record_tmp=$(mktemp "$RECORD_DIR/.record.XXXXXX")
write_manifest "$record_tmp" activated
mv -f -- "$record_tmp" "$RECORD_DIR/current.env"
record_tmp=''
record_tmp=$(mktemp "$ROOT_DIR/deploy/.release.XXXXXX")
write_manifest "$record_tmp" activated
mv -f -- "$record_tmp" "$ROOT_DIR/deploy/release.env"
record_tmp=''
mutation_started=false
phase_complete
printf '%s succeeded for: %s\n' "$ACTION" "${TARGETS[*]}"
printf 'Successful image record: %s/current.env\n' "$RECORD_DIR"
