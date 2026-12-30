#!/usr/bin/env python3
"""Create a new, private backup of a stopped-writer local Compose installation."""
import argparse
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


class BackupError(Exception):
    pass


UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I)
CONTAINER = re.compile(r"[0-9a-f]{64}")
MOUNT = "/app/.data/attachments"
MAX_FILE = 10 * 1024 * 1024
CHECKOUT = Path(__file__).resolve().parents[1]


def require(condition, message):
    if not condition:
        raise BackupError(message)


def within(a, b):
    return a == b or b in a.parents


def overlap(a, b):
    return within(a, b) or within(b, a)


def private_directory(path):
    require(path.is_absolute() and path.resolve(strict=True) == path, "Use an existing absolute directory without symlinks.")
    info = path.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_mode & 0o077 == 0,
            "Source and backup parent must be private directories (mode 0700).")


def validate_paths(source, output):
    private_directory(source)
    require(output.is_absolute() and output.name not in (".", ".."), "Choose a new absolute backup directory.")
    private_directory(output.parent)
    require(not overlap(source, output) and not within(output, CHECKOUT) and not within(source, CHECKOUT)
            and not within(output, Path("/var/lib/docker")) and not within(source, Path("/var/lib/docker")),
            "Keep source and output separate and outside the checkout and Docker-managed storage.")
    require(not output.exists() and not output.is_symlink(), "Backup output already exists; choose a new path.")


def sha256_file(path, copy=None):
    # No following symlinks, aliases or special files. Compare identity and timestamps
    # around the read; the caller also compares independent before/after manifests.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as source:
        before = os.fstat(source.fileno())
        require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1,
                "Attachment or archive is not a regular, unaliased file.")
        digest = hashlib.sha256()
        if copy is not None:
            with copy.open("xb") as target:
                for chunk in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(chunk)
                    target.write(chunk)
                target.flush()
                os.fsync(target.fileno())
        else:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        after = os.fstat(source.fileno())
        require((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns)
                == (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns),
                "A file changed while it was being read.")
        return before.st_size, digest.hexdigest()


def attachment_manifest(root, destination=None):
    private_directory(root)
    dirs, files = set(), {}
    for workspace in sorted(root.iterdir()):
        require(UUID.fullmatch(workspace.name) and stat.S_ISDIR(workspace.lstat().st_mode),
                "Unexpected attachment directory layout; no files will be silently omitted.")
        dirs.add(workspace.name)
        if destination is not None:
            (destination / workspace.name).mkdir(mode=0o700)
        for entry in sorted(workspace.iterdir()):
            info = entry.lstat()
            require(UUID.fullmatch(entry.name) and stat.S_ISREG(info.st_mode) and info.st_size <= MAX_FILE,
                    "Unexpected attachment file layout or size; no files will be silently omitted.")
            relative = f"{workspace.name}/{entry.name}"
            value = sha256_file(entry, destination / relative if destination is not None else None)
            require(value[0] <= MAX_FILE, "Attachment exceeded the supported size.")
            files[relative] = value
    return dirs, files


INSPECT = ('{"id":{{json .Id}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},'
           '"service":{{json (index .Config.Labels "com.docker.compose.service")}},'
           '"image":{{json .Config.Image}},"imageId":{{json .Image}},"state":{{json .State.Status}},'
           '"start":{{json .State.StartedAt}},"finish":{{json .State.FinishedAt}},'
           '"restarts":{{json .RestartCount}},"mounts":{{json .Mounts}},'
           '"networks":{{json .NetworkSettings.Networks}},"ports":{{json .NetworkSettings.Ports}},'
           '"networkMode":{{json .HostConfig.NetworkMode}},"extraHosts":{{json .HostConfig.ExtraHosts}},'
           '"dns":{{json .HostConfig.Dns}},"dnsOptions":{{json .HostConfig.DnsOptions}},'
           '"dnsSearch":{{json .HostConfig.DnsSearch}}}')

# Inspect just a boolean verdict for each DATABASE_URL entry. The Docker CLI evaluates
# this bounded template against container configuration; the URL/password itself
# never leaves the CLI. Require the documented, URI-unreserved password spelling,
# exact local host/port/database/user, and no URL options or ambiguous delimiters.
WRITER_DB_VERDICT = (
    '{{range .Config.Env}}{{if eq (index (split . "=") 0) "DATABASE_URL"}}'
    '{{$verdict := "unsupported"}}{{if le (len .) 1100}}{{$location := split . "@"}}'
    '{{if eq (len $location) 2}}{{$credentials := split (index $location 0) ":"}}'
    '{{if eq (len $credentials) 3}}{{$password := index $credentials 2}}'
    '{{if and (eq (index $credentials 0) "DATABASE_URL=postgresql") '
    '(eq (index $credentials 1) "//arova") (eq (index $location 1) "db:5432/arova") '
    '(gt (len $password) 0) (le (len $password) 1024)}}'
    '{{$verdict = "local"}}{{range split $password ""}}'
    '{{if ne (len (split "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~-" .)) 2}}'
    '{{$verdict = "unsupported"}}{{end}}{{end}}{{end}}{{end}}{{end}}{{end}}'
    '{{println $verdict}}{{end}}{{end}}'
)
DOCKER_OVERRIDE_KEYS = ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH")
LOCAL_SOCKET = "unix:///var/run/docker.sock"


def rootful_socket():
    info = Path("/var/run/docker.sock").lstat()
    return stat.S_ISSOCK(info.st_mode) and info.st_uid == 0


# Only IDs/sizes needed to check file coverage. Invalid metadata is retained as null,
# not discarded by a permissive join. Bound each row before projecting refs.
REFERENCE_SQL = """SELECT jsonb_build_object('workspace',workspace_id::text,'refs',
  CASE WHEN jsonb_typeof(attachments)='array' AND octet_length(attachments::text)<=16384
    THEN CASE WHEN jsonb_array_length(attachments) BETWEEN 1 AND 4
      THEN (SELECT jsonb_agg(jsonb_build_array(x->'id',x->'size'))
            FROM jsonb_array_elements(attachments) x) ELSE NULL END
    ELSE NULL END)::text
FROM public.messages WHERE attachments IS NOT NULL AND attachments <> '[]'::jsonb"""


def reference_rows(lines, files):
    refs = set()
    for line in lines:
        require(len(line) <= 32768, "Unexpected attachment reference response.")
        record = json.loads(line)
        workspace, values = record["workspace"], record["refs"]
        require(isinstance(workspace, str) and UUID.fullmatch(workspace) and
                isinstance(values, list) and 1 <= len(values) <= 4, "Invalid stored attachment reference.")
        for ref in values:
            require(isinstance(ref, list) and len(ref) == 2 and isinstance(ref[0], str) and
                    UUID.fullmatch(ref[0]) and type(ref[1]) is int and 0 <= ref[1] <= MAX_FILE,
                    "Invalid stored attachment reference.")
            name, size = f"{workspace}/{ref[0]}", ref[1]
            require(name in files and files[name][0] == size, "Stored attachment bytes are missing or have the wrong size.")
            refs.add((name, size))
    return refs


def canonical_checkpoint(grouped):
    """Compare mount and alias identities, not Docker's list enumeration order.

    Preserve every inspected field, every mount (including its access mode), and
    every alias, including duplicates. Do not normalize away changes to a network
    endpoint/address, container lifecycle, DNS/host settings or port bindings.
    """
    snapshot = deepcopy(grouped)
    for row in snapshot.values():
        row["mounts"].sort(key=lambda mount: json.dumps(mount, sort_keys=True, separators=(",", ":")))
        for network in (row["networks"] or {}).values():
            for key in ("Aliases", "DNSNames"):
                names = network.get(key)
                if isinstance(names, list):
                    require(all(isinstance(name, str) for name in names),
                            "Unexpected Docker network alias metadata.")
                    names.sort()
    return snapshot


def require_checkpoint(expected, observed, phase):
    """Classify differences without logging any container, network, mount or file values."""
    require(set(expected) == set(observed), phase + ": Compose project membership changed; backup is incomplete.")
    identity = ("id", "project", "service", "image", "imageId", "state", "start", "finish", "restarts")
    network = ("networks", "ports", "networkMode", "extraHosts", "dns", "dnsOptions", "dnsSearch")
    for key in expected:
        before, after = expected[key], observed[key]
        require(all(before.get(field) == after.get(field) for field in identity),
                phase + ": Container identity or lifecycle changed; backup is incomplete.")
        require(before.get("mounts") == after.get("mounts"),
                phase + ": Container mount configuration changed; backup is incomplete.")
        require(all(before.get(field) == after.get(field) for field in network),
                phase + ": Container network binding or configuration changed; backup is incomplete.")
        require(before == after, phase + ": Other container metadata changed; backup is incomplete.")


def check_phase(phase, operation):
    try:
        return operation()
    except BackupError as error:
        # All BackupError messages are fixed, redacted text.
        raise BackupError(phase + ": " + str(error)) from None


class LocalDocker:
    def __init__(self, project, source, output):
        self.project, self.source, self.output = project, source, output
        # Never clear endpoint overrides or silently switch from a chosen context.
        # Check the actual unpinned local CLI selection before any daemon command.
        self.command = ["docker"]
        self.environment = dict(os.environ)

    def run(self, args, *, capture=False, stdin=None, stdout=None, cli=None):
        result = subprocess.run((cli or self.command) + args, env=self.environment,
                                stdin=stdin if stdin is not None else subprocess.DEVNULL,
                                stdout=subprocess.PIPE if capture else stdout if stdout is not None else subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, check=False)
        require(result.returncode == 0, "A Docker or PostgreSQL verification command failed.")
        return result.stdout.decode("utf-8").strip() if capture else None

    def verify_context(self):
        require(not any(self.environment.get(key) for key in DOCKER_OVERRIDE_KEYS),
                "Remove Docker endpoint/context/TLS overrides and select the verified local default context first.")
        # Context metadata commands are local CLI reads; the daemon is not contacted.
        require(self.run(["context", "show"], capture=True, cli=["docker"]) == "default",
                "The selected Docker context is not the supported local default.")
        require(self.run(["context", "inspect", "default", "--format", "{{.Endpoints.docker.Host}}"],
                         capture=True, cli=["docker"]) == LOCAL_SOCKET and rootful_socket(),
                "The selected default context is not the supported root-owned local Unix socket.")
        # Pin only the positively established, already selected context.
        self.command = ["docker", "--context", "default"]

    def local_writer_database(self, ident):
        verdict = self.run(["inspect", "--type", "container", "--format", WRITER_DB_VERDICT, ident], capture=True)
        require(verdict == "local", "Writer database target is not the supported bundled PostgreSQL URL.")

    def ids(self, args):
        value = self.run(["ps", "--quiet", "--no-trunc"] + args, capture=True)
        ids = value.splitlines()
        require(all(CONTAINER.fullmatch(i) for i in ids), "Unexpected Docker container identity.")
        return ids

    def inspect(self, ident):
        result = json.loads(self.run(["inspect", "--type", "container", "--format", INSPECT, ident], capture=True))
        require(result["id"] == ident, "Docker container identity changed.")
        return result

    def quiescence(self):
        self.verify_context()
        rows = [self.inspect(i) for i in self.ids(["--all", "--filter", f"label=com.docker.compose.project={self.project}"])]
        grouped = {}
        for row in rows:
            require(row["project"] == self.project and row["service"] in ("db", "app", "worker")
                    and row["service"] not in grouped, "Unexpected Compose project membership.")
            grouped[row["service"]] = row
        require("app" in grouped and "db" in grouped, "The original app and bundled database containers must exist.")
        db = grouped["db"]
        require(db["image"] == "postgres:17-alpine" and db["state"] == "running" and
                not any((db["ports"] or {}).values()) and db["networks"],
                "Expected the bundled running, non-published PostgreSQL container.")
        network = f"{self.project}_default"
        require(set(db["networks"]) == {network}, "Expected the single default Compose database network.")
        db_network = db["networks"][network]
        network_id = db_network.get("NetworkID")
        require(isinstance(network_id, str) and CONTAINER.fullmatch(network_id) and
                "db" in (db_network.get("Aliases") or []) and db["networkMode"] in (network, network_id),
                "Bundled PostgreSQL service alias or network identity is not established.")
        require(any(m["Type"] == "volume" and m["Destination"] == "/var/lib/postgresql/data" for m in db["mounts"]),
                "Expected the bundled PostgreSQL data volume.")
        for mount in db["mounts"]:
            host = Path(mount["Source"]) if mount.get("Source") else None
            if host is not None:
                require(not overlap(host, self.source) and not overlap(host, self.output),
                        "Keep attachments and backup output outside the PostgreSQL container mounts.")
        for key in ("app", "worker"):
            if key not in grouped:
                continue
            row = grouped[key]
            require(row["state"] in ("created", "exited"), "Stop all application and queue-worker writers before backup.")
            mounts = [m for m in row["mounts"] if m["Destination"] == MOUNT]
            require(len(mounts) == 1 and mounts[0]["Type"] == "bind" and Path(mounts[0]["Source"]) == self.source,
                    "The explicit attachment directory must match every original app/worker bind mount.")
            require(set(row["networks"] or {}) == {network} and
                    row["networks"][network].get("NetworkID") == network_id and
                    row["networkMode"] in (network, network_id) and
                    not any(row[key] for key in ("extraHosts", "dns", "dnsOptions", "dnsSearch")),
                    "Writer database network identity is unsupported or a DNS/host override is present.")
            self.local_writer_database(row["id"])
        # Ordinary extra containers sharing the database network or writing the attachment
        # directory are unsupported. Host processes/outside administrators remain the
        # operator's maintenance-window responsibility.
        for ident in self.ids([]):
            if ident == db["id"]:
                continue
            row = self.inspect(ident)
            require(not (set(row["networks"] or {}) & set(db["networks"])), "Another running container shares the database network.")
            for mount in row["mounts"]:
                if mount["Type"] in ("bind", "volume") and mount.get("Source"):
                    host = Path(mount["Source"])
                    require(not overlap(host, self.source) and not overlap(host, self.output),
                            "Another running container mounts the attachment or backup path.")
        self.db_id = db["id"]
        clients = self.psql("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() "
                            "AND pid<>pg_backend_pid() AND backend_type='client backend'")
        require(clients == "0", "Other database clients are connected; establish an exclusive maintenance window.")
        return canonical_checkpoint(grouped)

    def sql_command(self, statement):
        return ["exec", self.db_id, "psql", "-q", "-X", "-w", "-U", "arova", "-d", "arova",
                "-v", "ON_ERROR_STOP=1", "-A", "-t",
                "-c", "BEGIN READ ONLY", "-c", statement, "-c", "COMMIT"]

    def psql(self, statement):
        return self.run(self.sql_command(statement), capture=True)

    def references(self, files):
        # Stream the projected references. Never accumulate raw DB rows or logs.
        with subprocess.Popen(self.command + self.sql_command(REFERENCE_SQL), env=self.environment,
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              text=True) as process:
            try:
                refs = reference_rows(process.stdout, files)
            except BaseException:
                process.terminate()
                raise
            require(process.wait() == 0, "Attachment reference verification failed.")
            return refs

    def dump(self, file):
        with file.open("xb") as output:
            self.run(["exec", self.db_id, "pg_dump", "-w", "-U", "arova", "-d", "arova", "--format=custom"], stdout=output)
            output.flush()
            os.fsync(output.fileno())
        with file.open("rb") as archive:
            require(archive.read(5) == b"PGDMP", "Database archive is missing its custom-format header.")

    def validate_dump(self, file):
        # Parse/decompress the archive to a discard sink. Do not connect pg_restore
        # to a database, create one, replay actions, or print the emitted SQL.
        with file.open("rb") as archive:
            self.run(["exec", "-i", self.db_id, "pg_restore", "--exit-on-error", "--file=/dev/null"], stdin=archive)


def write_private(path, text):
    with path.open("x", encoding="utf-8") as file:
        file.write(text)
        file.flush()
        os.fsync(file.fileno())


def sync_dir(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def backup(docker, source, output, writers_quiesced):
    require(writers_quiesced, "Explicitly confirm all writers are quiesced for the entire backup.")
    validate_paths(source, output)
    checkpoint = docker.quiescence()
    original = attachment_manifest(source)
    refs = docker.references(original[1])
    output.mkdir(mode=0o700)
    destination = output / "attachments"
    destination.mkdir(mode=0o700)
    archive = output / "database.dump"
    phase = "Before database dump"
    require_checkpoint(checkpoint, check_phase(phase, docker.quiescence), phase)
    docker.dump(archive)
    docker.validate_dump(archive)
    copied = attachment_manifest(source, destination)
    verified = attachment_manifest(destination)
    require(copied == original == verified == attachment_manifest(source), "Attachment snapshot changed or failed checksum verification.")
    phase = "After attachment copy"
    require_checkpoint(checkpoint, check_phase(phase, docker.quiescence), phase)
    require(check_phase(phase, lambda: docker.references(original[1])) == refs,
            phase + ": Stored attachment references changed; backup is incomplete.")
    phase = "After reference recheck"
    require_checkpoint(checkpoint, check_phase(phase, docker.quiescence), phase)
    size, digest = sha256_file(archive)
    require(size > 5, "Database archive is empty.")
    manifest = f"{digest}  database.dump\n"
    for name in sorted(verified[1]):
        manifest += f"{verified[1][name][1]}  attachments/{name}\n"
    write_private(output / "SHA256SUMS", manifest)
    for name in verified[0]:
        sync_dir(destination / name)
    sync_dir(destination)
    sync_dir(output)
    sync_dir(output.parent)
    write_private(output / "COPY_VERIFIED", "Archive readable; attachment copy checksums and recorded reference sizes verified.\n"
                  "Separate encryption key/configuration and isolated restore rehearsal still required.\n")
    sync_dir(output)
    sync_dir(output.parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Exact existing Compose project name")
    parser.add_argument("--attachments", type=Path, required=True, help="Exact existing private host bind directory")
    parser.add_argument("--output", type=Path, required=True, help="New absolute directory under a private parent")
    parser.add_argument("--writers-quiesced", action="store_true", help="Confirm the documented exclusive maintenance window")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(sys.platform == "linux" and re.fullmatch(r"[a-z0-9][a-z0-9_-]*", args.project),
                "Only an explicit local Linux Compose project is supported.")
        backup(LocalDocker(args.project, args.attachments, args.output), args.attachments, args.output, args.writers_quiesced)
    except BackupError as error:
        print(f"Backup refused/incomplete: {error}", file=sys.stderr)
        return 1
    except (Exception, KeyboardInterrupt):
        # No raw subprocess, database, path, metadata, or credential error printed.
        print("Backup refused/incomplete: local I/O or verification failed. Preserve any partial directory for inspection.", file=sys.stderr)
        return 1
    print("Backup copy checks passed. Keep recovery key/config separate and rehearse an isolated restore before relying on it.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
