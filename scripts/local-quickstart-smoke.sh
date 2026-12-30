#!/usr/bin/env bash
# Hosted CI only. Reuse this run's built app image, but boot a fresh local-demo stack.
set -Eeuo pipefail
umask 077

fail() { echo "local quickstart smoke: $*" >&2; exit 1; }

[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || fail "only run on a disposable GitHub-hosted Linux runner"
[[ "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ && "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]] || fail "missing CI run identity"
[[ -n "${GITHUB_WORKSPACE:-}" && "$(pwd -P)" == "$(realpath "$GITHUB_WORKSPACE")" ]] || fail "not in disposable checkout"
[[ -n "${RUNNER_TEMP:-}" && -d "$RUNNER_TEMP" ]] || fail "missing CI temporary directory"
[[ -z "${DOCKER_HOST:-}" && -z "${DOCKER_CONTEXT:-}" && "$(docker context show)" == default ]] || fail "refusing a non-default Docker context"
[[ ! -e .env && ! -L .env && ! -e .env.local && ! -L .env.local ]] || fail "refusing existing application environment files"

# This is the exact image built by the preceding deployment smoke, not a registry image.
source="arova-smoke-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}-app"
source_id="$(docker image inspect --format '{{.Id}}' "$source")"
[[ "$source_id" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "missing run-specific app image"

project="arova-quickstart-$(openssl rand -hex 8)"
[[ "$project" =~ ^arova-quickstart-[0-9a-f]{16}$ ]] || fail "invalid project name"
image="$project-app"
for kind in containers volumes networks; do
  case "$kind" in
    containers) existing="$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ;;
    volumes) existing="$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" ;;
    networks) existing="$(docker network ls -q --filter "label=com.docker.compose.project=$project")" ;;
  esac
  [[ -z "$existing" ]] || fail "project already has $kind"
done
if docker image inspect "$image" >/dev/null 2>&1; then fail "project image already exists"; fi
# The documented loopback port must be free after the preceding stack's cleanup.
python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",3000)); s.close()' || fail "local demo port already in use"

fixture="$(mktemp -d "$RUNNER_TEMP/arova-local-quickstart.XXXXXXXX")"
attachments="$fixture/attachments"
mkdir -m 700 "$attachments"
unset COMPOSE_PROFILES COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE POSTGRES_PASSWORD AROVA_ATTACHMENTS_DIR
stack=(docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.attachments.yml -f deploy/docker-compose.local.yml)
env_created=0
alias_created=0

cleanup() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  local down_rc=0 alias_rc=0 current_id
  if (( env_created )); then
    if (( rc != 0 )); then
      "${stack[@]}" ps -a
      "${stack[@]}" logs --no-color --tail=40 db app
    fi
    # Deliberate fixture-only deletion after checking the documented non-deleting down.
    "${stack[@]}" down --volumes --remove-orphans --timeout 10
    down_rc=$?
    if (( down_rc == 0 )); then rm -f -- .env; fi
  fi
  if (( alias_created && down_rc == 0 )); then
    current_id="$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null)"
    if [[ "$current_id" == "$source_id" ]]; then
      docker image rm "$image" >/dev/null
      alias_rc=$?
    else
      echo "local quickstart smoke: image alias changed; refusing removal" >&2
      alias_rc=1
    fi
  fi
  if (( down_rc == 0 && alias_rc == 0 )) && [[ "$fixture" == "$RUNNER_TEMP"/arova-local-quickstart.* && -d "$fixture" && ! -L "$fixture" ]]; then
    rm -rf -- "$fixture"
  fi
  if (( rc == 0 && down_rc != 0 )); then rc=$down_rc; fi
  if (( rc == 0 && alias_rc != 0 )); then rc=$alias_rc; fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

password="$(openssl rand -hex 32)"
[[ "$password" =~ ^[0-9a-f]{64}$ ]] || fail "invalid fixture password"
(
  set -C
  printf 'COMPOSE_PROJECT_NAME=%s\nPOSTGRES_PASSWORD=%s\nAROVA_ATTACHMENTS_DIR="%s"\n' \
    "$project" "$password" "$attachments" > .env
)
env_created=1
"${stack[@]}" config --quiet
[[ "$("${stack[@]}" config --services | sort)" == $'app\ndb' ]] || fail "worker was configured without its profile"
"${stack[@]}" config --format json | python3 -c '
import json, re, sys
c=json.load(sys.stdin); app=c["services"]["app"]; db=c["services"]["db"]; env=app["environment"]
assert c["name"] == sys.argv[1]
assert re.fullmatch("[0-9a-f]{64}", db["environment"]["POSTGRES_PASSWORD"])
assert env["DATABASE_URL"] == "postgresql://arova:" + db["environment"]["POSTGRES_PASSWORD"] + "@db:5432/arova"
assert env["SCHEDULER_WORKER"] == "off" and env["REQUIRE_SIGNIN"] == "0"
assert env["CRON_SECRET"] == "" and env["AROVA_SANDBOX_PROVIDER"] == ""
assert not any(env.get(k) for k in ("PROVIDERS","OPENAI_API_KEY","XAI_API_KEY","AUTH_PROVIDERS"))
assert len(app["ports"]) == 1 and app["ports"][0]["host_ip"] == "127.0.0.1" and str(app["ports"][0]["published"]) == "3000"
assert not db.get("ports")
assert c["volumes"]["arova-db"]["name"] == sys.argv[1] + "_arova-db"
assert any(v["type"]=="bind" and v["source"]==sys.argv[2] and v["target"]=="/app/.data/attachments" and not v.get("bind",{}).get("create_host_path",False) for v in app["volumes"])
' "$project" "$attachments"
docker tag "$source_id" "$image"
alias_created=1

# The same image already built by CI; boot through the exact documented 3-file stack.
"${stack[@]}" up -d --no-build --wait --wait-timeout 180 db app
[[ "$("${stack[@]}" ps --all --services | sort)" == $'app\ndb' ]] || fail "unexpected service or worker container"
app="$("${stack[@]}" ps -q app)"
db="$("${stack[@]}" ps -q db)"
[[ "$app" =~ ^[0-9a-f]+$ && "$db" =~ ^[0-9a-f]+$ ]] || fail "missing app or database container"
[[ "$(docker inspect --format '{{.Image}}' "$app")" == "$source_id" ]] || fail "app started from an unexpected image"
docker inspect --format '{{json .NetworkSettings.Ports}}' "$app" | python3 -c '
import json,sys
p=json.load(sys.stdin); assert p["3000/tcp"] == [{"HostIp":"127.0.0.1","HostPort":"3000"}]
assert not any(v for k,v in p.items() if k!="3000/tcp")
'
docker inspect --format '{{json .NetworkSettings.Ports}}' "$db" | python3 -c 'import json,sys; assert not any(json.load(sys.stdin).values())'
docker inspect --format '{{json .Mounts}}' "$app" | python3 -c '
import json,sys
assert any(m["Type"]=="bind" and m["Source"]==sys.argv[1] and m["Destination"]=="/app/.data/attachments" for m in json.load(sys.stdin))
' "$attachments"

for endpoint in ready health; do
  curl -fsS --max-time 15 "http://127.0.0.1:3000/api/$endpoint" |
    python3 -c 'import json,sys; assert json.load(sys.stdin) == {"ok": True}'
done
curl -fsS --max-time 15 http://127.0.0.1:3000/ >/dev/null
# The runtime image must include and serve the full third-party font notices.
for notice in README.txt dm-sans.txt jetbrains-mono.txt manrope.txt; do
  curl -fsS --max-time 15 "http://127.0.0.1:3000/licenses/fonts/$notice" |
    cmp - "public/licenses/fonts/$notice" || fail "font notice missing or changed: $notice"
done
echo "PASS exact font notices served by local runtime"
[[ "$("${stack[@]}" exec -T -e PGCONNECT_TIMEOUT=5 db psql -X -v ON_ERROR_STOP=1 -U arova -d arova -Atqc 'SELECT count(*) FROM public.worker_heartbeats')" == 0 ]] || fail "worker heartbeat present"
echo "PASS fresh local-only Compose overlay, host HTTP readiness/health/workbench and worker absent"

# The guarded disposable stack above is the only target. Use the real board
# HTTP contract (demo cookie, same-origin and workspace header), explicitly
# select Local, and do not send a command, upload, or configure a provider.
python3 -I - <<'PY_DEMO'
import http.client
import json
from http.cookies import SimpleCookie
from uuid import UUID

origin = "http://127.0.0.1:3000"
agent_name = "Quickstart fixture"
prompt = "Hello, local quickstart fixture."
notice = ("I can help organize this workspace, but live AI chat needs a configured model provider on the server. "
          "You can create agents and routines here now. I have not accessed any external tools or websites.")


def request(method, headers, body=None):
    # Literal loopback target, no proxies or redirects; independent connection
    # for every request. Never pass a cookie or content through shell arguments.
    conn = http.client.HTTPConnection("127.0.0.1", 3000, timeout=15)
    try:
        conn.request(method, "/api/board", body=body, headers=headers)
        response = conn.getresponse()
        content = response.read(2 * 1024 * 1024 + 1)
        assert response.status == 200, "local demo board request failed"
        assert len(content) <= 2 * 1024 * 1024, "unexpectedly large fixture response"
        return response.headers, content
    finally:
        conn.close()


def json_board(headers):
    response, content = request("GET", headers)
    assert response.get_content_type() == "application/json"
    assert "no-store" in response.get("Cache-Control", ""), "board must not be cached"
    return response, json.loads(content)


def check_local(board, workspace):
    assert board["workspace"]["id"] == workspace, "fixture workspace changed"
    assert board["auth"]["requireSignin"] is False and board["identity"]["signedIn"] is None
    assert board["modelConfigured"] is False and not any(board["providers"].values()), "refusing configured models"
    assert board["scheduler"]["worker"]["enabled"] is False and board["scheduler"]["cron"]["configured"] is False, "refusing enabled scheduler"
    assert not board["limits"]["usage"], "unexpected recorded model usage"
    assert not board["routines"] and not board["teams"] and not board["runs"], "unexpected demo work"


response, first = json_board({})
workspace = first["workspace"]["id"]
assert str(UUID(workspace)) == workspace, "workspace ID is not canonical"
check_local(first, workspace)
assert not first["agents"] and not first["messages"], "first visit must be empty"
cookie = SimpleCookie()
for value in response.get_all("Set-Cookie", []):
    cookie.load(value)
session = cookie["arova_workspace"]
assert session.value == workspace and session["httponly"] and session["path"] == "/", "demo cookie contract changed"
# Test the HTTP session contract, not browser cookie/installation behavior.
headers = {"Cookie": "arova_workspace=" + session.value, "X-Arova-Workspace": workspace}
post_headers = {**headers, "Origin": origin, "Content-Type": "application/json"}


def post(body):
    return request("POST", post_headers, json.dumps(body))


response, content = post({"action": "createAgent", "name": agent_name, "role": "Fixture analyst", "instructions": "", "provider": "local"})
assert response.get_content_type() == "application/json"
created = json.loads(content)
assert created["ok"] is True
agent_id = created["agentId"]
assert str(UUID(agent_id)) == agent_id
board = created["board"]
check_local(board, workspace)
assert len(board["agents"]) == 1
agent = board["agents"][0]
assert agent["id"] == agent_id and agent["workspaceId"] == workspace and agent["name"] == agent_name
assert agent["provider"] == "local" and agent["status"] == "ACTIVE" and agent["teamId"] is None
assert not agent["capabilities"]["toolLoop"] and not agent["capabilities"]["captureMemory"]
assert len(board["messages"]) == 1 and board["messages"][0]["role"] == "assistant"
greeting = board["messages"][0]

response, content = post({"action": "sendMessage", "agentId": agent_id, "content": prompt, "stream": True})
assert response.get_content_type() == "text/event-stream", "expected ordinary streaming reply"
# Local mode emits a single completed reply, never a provider start/delta.
blocks = content.decode("utf-8").strip().split("\n\n")
assert len(blocks) == 1 and blocks[0].startswith("data: "), "unexpected local reply stream"
frame = json.loads(blocks[0][len("data: "):])
assert frame["type"] == "reply" and frame["reply"]["kind"] == "message"
assert frame["reply"]["metadata"]["provider"] == "local"
assert frame["reply"]["content"] == notice, "local-mode notice no longer truthful"

_, fresh = json_board(headers)
check_local(fresh, workspace)
assert len(fresh["agents"]) == 1 and fresh["agents"][0]["id"] == agent_id
messages = fresh["messages"]
assert len(messages) == 3 and all(m["agentId"] == agent_id and m["workspaceId"] == workspace for m in messages)
assert len({m["id"] for m in messages}) == 3
assert messages[0]["id"] == greeting["id"] and messages[0]["content"] == greeting["content"]
assert messages[1]["role"] == "user" and messages[1]["content"] == prompt
assert messages[2]["role"] == "assistant" and messages[2]["kind"] == "message"
assert messages[2]["content"] == notice and messages[2]["metadata"]["provider"] == "local"
print("PASS empty scoped local demo, first agent, no-key streaming notice and persisted thread on fresh HTTP read")
PY_DEMO
[[ "$("${stack[@]}" exec -T -e PGCONNECT_TIMEOUT=5 db psql -X -v ON_ERROR_STOP=1 -U arova -d arova -Atqc 'SELECT count(*) FROM public.worker_heartbeats')" == 0 ]] || fail "worker heartbeat appeared during local demo"

# Exercise the documented down (no --volumes), then prove storage still exists.
printf 'local-demo synthetic mount marker\n' > "$attachments/fixture-only-marker"
"${stack[@]}" down --timeout 10
[[ "$(docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' "${project}_arova-db")" == "$project" ]] || fail "local demo down removed or changed the database volume"
[[ -f "$attachments/fixture-only-marker" ]] || fail "local demo down removed attachment directory"
echo "PASS ordinary local demo shutdown preserves database volume and host attachments"
