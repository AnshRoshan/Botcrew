"""Synthetic tests only. Never connect to Docker, PostgreSQL, or live data."""
from copy import deepcopy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import MagicMock, patch

SPEC = importlib.util.spec_from_file_location("self_host_backup", Path(__file__).with_name("self-host-backup.py"))
backup_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(backup_module)
WS = "11111111-1111-4111-8111-111111111111"
FILE = "22222222-2222-4222-8222-222222222222"


class FakeDocker:
    def __init__(self, source):
        self.source = source
        self.calls = []
        self.mutate = None
        self.fail = None

    def quiescence(self):
        self.calls.append("quiet")
        if self.fail == "running":
            raise backup_module.BackupError("Synthetic running writer")
        if self.fail == "changed" and self.calls.count("quiet") > 1:
            return {"changed": True}
        return {"db":{"id":"original","state":"running"}, "app":{"id":"original-app","state":"exited"}}

    def references(self, files):
        self.calls.append("refs")
        if self.fail == "refs-changed" and self.calls.count("refs") > 1:
            return set()
        size = 5 if self.fail != "missing" else 6
        return backup_module.reference_rows([json.dumps({"workspace":WS,"refs":[[FILE,size]]})], files)

    def dump(self, file):
        self.calls.append("dump")
        with file.open("xb") as target:
            target.write(b"PGDMP synthetic fixture")
        if self.mutate:
            self.mutate()

    def validate_dump(self, file):
        self.calls.append("validate")
        if self.fail == "archive":
            raise backup_module.BackupError("Synthetic invalid archive")


class CopyTests(unittest.TestCase):
    def setUp(self):
        self.prior_umask = os.umask(0o077)
        self.fixture = tempfile.TemporaryDirectory()
        self.addCleanup(self.fixture.cleanup)
        self.addCleanup(os.umask, self.prior_umask)
        self.parent = Path(self.fixture.name).resolve()
        self.source = self.parent / "source"
        self.output = self.parent / "new-backup"
        self.source.mkdir(mode=0o700)
        (self.source / WS).mkdir(mode=0o700)
        self.file = self.source / WS / FILE
        self.file.write_bytes(b"hello")
        self.docker = FakeDocker(self.source)

    def create(self, confirmed=True, output=None):
        backup_module.backup(self.docker,self.source,output or self.output,confirmed)

    def test_paired_private_copy_with_marker_and_checksums(self):
        self.create()
        self.assertEqual((self.output / "attachments" / WS / FILE).read_bytes(), b"hello")
        self.assertTrue((self.output / "database.dump").read_bytes().startswith(b"PGDMP"))
        self.assertTrue((self.output / "COPY_VERIFIED").is_file())
        self.assertEqual(self.docker.calls, ["quiet","refs","quiet","dump","validate","quiet","refs","quiet"])
        for item in [self.output, *self.output.rglob("*")]:
            self.assertEqual(item.stat().st_mode & 0o077,0)
        # Compare exact digests without invoking live tools.
        for line in (self.output / "SHA256SUMS").read_text().splitlines():
            digest, name = line.split("  ",1)
            self.assertEqual(backup_module.sha256_file(self.output / name)[1],digest)
        self.assertEqual(self.file.read_bytes(),b"hello")

    def test_preconditions_refuse_before_any_archive(self):
        for failure in ("running","missing"):
            self.docker.fail=failure
            with self.assertRaises(backup_module.BackupError): self.create()
            self.assertFalse(self.output.exists())
        self.docker.fail=None
        with self.assertRaises(backup_module.BackupError): self.create(False)
        self.assertFalse(self.output.exists())
        with self.assertRaises(backup_module.BackupError): self.create(output=self.source/"nested")
        self.assertFalse((self.source/"nested").exists())

    def test_existing_output_never_overwritten(self):
        self.output.mkdir(mode=0o700)
        sentinel=self.output / "COPY_VERIFIED"
        sentinel.write_text("old")
        with self.assertRaises(backup_module.BackupError): self.create()
        self.assertEqual(sentinel.read_text(),"old")
        self.assertEqual(self.docker.calls,[])

    def test_failed_archive_or_state_change_has_no_marker(self):
        self.docker.fail="archive"
        with self.assertRaises(backup_module.BackupError): self.create()
        self.assertTrue((self.output/"database.dump").exists())
        self.assertFalse((self.output/"COPY_VERIFIED").exists())
        self.docker.fail="changed"
        self.docker.calls.clear()
        another=self.parent/"another"
        with self.assertRaises(backup_module.BackupError): self.create(output=another)
        self.assertFalse((another/"COPY_VERIFIED").exists())

    def test_reference_change_has_its_own_refusal_and_no_marker(self):
        self.docker.fail="refs-changed"
        with self.assertRaisesRegex(backup_module.BackupError,"After attachment copy: Stored attachment references changed"):
            self.create()
        self.assertTrue((self.output/"database.dump").exists())
        self.assertFalse((self.output/"COPY_VERIFIED").exists())

    def test_source_mutation_or_bad_layout_refused(self):
        self.docker.mutate=lambda:self.file.write_bytes(b"HELLO")
        with self.assertRaises(backup_module.BackupError): self.create()
        self.assertFalse((self.output/"COPY_VERIFIED").exists())
        self.assertEqual(self.file.read_bytes(),b"HELLO") # no attempted rollback
        bad=self.source/"symlink"
        bad.symlink_to(self.parent)
        another=self.parent/"bad-layout"
        with self.assertRaises(backup_module.BackupError): self.create(output=another)
        self.assertFalse(another.exists())

    def test_reject_symlink_and_hardlink_files(self):
        self.file.unlink()
        external=self.parent/"outside"
        external.write_bytes(b"hello")
        self.file.symlink_to(external)
        with self.assertRaises(backup_module.BackupError): self.create()
        self.file.unlink()
        os.link(external,self.file)
        with self.assertRaises(backup_module.BackupError): self.create()
        self.assertFalse(self.output.exists())

    def test_malformed_and_unknown_refs_refused(self):
        files={f"{WS}/{FILE}":(5,"fixture")}
        for values in [None,[],[[FILE,True]],[[FILE,"5"]],[[FILE,6]],[["not-uuid",5]],[[FILE,5]]*5]:
            with self.assertRaises(backup_module.BackupError):
                backup_module.reference_rows([json.dumps({"workspace":WS,"refs":values})],files)


class DockerCommandTests(unittest.TestCase):
    def setUp(self):
        self.source=Path("/private/attachment-fixture")
        self.db="a"*64
        self.app="b"*64
        self.other="c"*64
        self.client=backup_module.LocalDocker("fixture", self.source, Path("/backups/new"))
        self.network_id="d"*64
        self.rows={
            self.db:{"id":self.db,"project":"fixture","service":"db","image":"postgres:17-alpine",
                     "state":"running","networkMode":"fixture_default","ports":{"5432/tcp":None},
                     "networks":{"fixture_default":{"NetworkID":self.network_id,"Aliases":["db"]}},
                     "mounts":[{"Type":"volume","Destination":"/var/lib/postgresql/data","Source":"/docker/volumes/fixture/_data"}]},
            self.app:{"id":self.app,"project":"fixture","service":"app","state":"exited",
                      "networks":{"fixture_default":{"NetworkID":self.network_id}},
                      "networkMode":"fixture_default","extraHosts":None,"dns":[],"dnsOptions":[],"dnsSearch":[],
                      "mounts":[{"Type":"bind","Source":str(self.source),"Destination":backup_module.MOUNT}]},
            self.other:{"id":self.other,"project":"unrelated","service":"app","state":"running","networks":{"unrelated":{}},"mounts":[]},
        }
        self.ids=[self.db,self.other]
        self.clients="0"
        self.client.ids=lambda args: [self.db,self.app] if "--all" in args else self.ids
        self.client.inspect=lambda ident: self.rows[ident]
        self.client.psql=lambda statement:self.clients
        self.verdicts={self.app:"local"}
        self.client.verify_context=lambda:None
        def inspect_verdict(args,**kwargs):
            self.assertEqual(args,["inspect","--type","container","--format",backup_module.WRITER_DB_VERDICT,args[-1]])
            self.assertTrue(kwargs["capture"])
            return self.verdicts[args[-1]]
        self.client.run=inspect_verdict

    def test_project_identity_and_maintenance_fences(self):
        self.assertEqual(set(self.client.quiescence()),{"app","db"})
        self.rows[self.app]["state"]="running"
        with self.assertRaises(backup_module.BackupError): self.client.quiescence()
        self.rows[self.app]["state"]="exited"
        self.rows[self.app]["mounts"][0]["Source"]="/wrong"
        with self.assertRaises(backup_module.BackupError): self.client.quiescence()
        self.rows[self.app]["mounts"][0]["Source"]=str(self.source)
        self.clients="1"
        with self.assertRaises(backup_module.BackupError): self.client.quiescence()
        self.clients="0"
        self.rows[self.other]["networks"]={"fixture_default":{}}
        with self.assertRaises(backup_module.BackupError): self.client.quiescence()
        self.rows[self.other]["networks"]={"unrelated":{}}
        self.rows[self.db]["ports"]={"5432/tcp":[{"HostPort":"5432"}]}
        with self.assertRaises(backup_module.BackupError): self.client.quiescence()
        self.rows[self.db]["ports"]={}
        self.rows[self.other]["mounts"]=[{"Type":"bind","Source":"/private"}]
        with self.assertRaises(backup_module.BackupError): self.client.quiescence()

    def test_inspection_enumeration_order_is_not_a_maintenance_change(self):
        db=self.rows[self.db]
        db["mounts"].append({"Type":"bind","Source":"/isolated/bootstrap.sh","Destination":"/bootstrap.sh","RW":False})
        db["mounts"].append({"Type":"bind","Source":"/isolated/schema","Destination":"/schema","RW":False})
        db["networks"]["fixture_default"]["Aliases"]=["fixture-db","db","db"]
        db["networks"]["fixture_default"]["DNSNames"]=["fixture-db","db"]
        old=deepcopy(db)
        checkpoint=self.client.quiescence()
        # Repeated Docker reports may enumerate the same mounts/aliases differently.
        # The previous raw dict/list equality would reject this exact fixture.
        db["mounts"].reverse()
        db["networks"]["fixture_default"]["Aliases"].reverse()
        db["networks"]["fixture_default"]["DNSNames"].reverse()
        self.assertNotEqual(old,db)
        self.assertEqual(checkpoint,self.client.quiescence())
        backup_module.require_checkpoint(checkpoint,self.client.quiescence(),"After attachment copy")
        # Actual mount attributes, alias membership, and lifecycle changes still fail.
        db["mounts"][0]["RW"]=True
        with self.assertRaisesRegex(backup_module.BackupError,"After attachment copy: Container mount configuration changed"):
            backup_module.require_checkpoint(checkpoint,self.client.quiescence(),"After attachment copy")
        db["mounts"][0]["RW"]=False
        db["networks"]["fixture_default"]["Aliases"].append("different-alias")
        with self.assertRaisesRegex(backup_module.BackupError,"After attachment copy: Container network binding"):
            backup_module.require_checkpoint(checkpoint,self.client.quiescence(),"After attachment copy")
        db["networks"]["fixture_default"]["Aliases"].pop()
        db["networks"]["fixture_default"]["NetworkID"]="e"*64
        self.rows[self.app]["networks"]["fixture_default"]["NetworkID"]="e"*64
        with self.assertRaisesRegex(backup_module.BackupError,"Container network binding"):
            backup_module.require_checkpoint(checkpoint,self.client.quiescence(),"After attachment copy")
        db["networks"]["fixture_default"]["NetworkID"]=self.network_id
        self.rows[self.app]["networks"]["fixture_default"]["NetworkID"]=self.network_id
        # Existing ordered settings are not canonicalized, even if they contain the same values.
        db["dnsSearch"]=["first.fixture","second.fixture"]
        ordered=self.client.quiescence()
        db["dnsSearch"].reverse()
        with self.assertRaisesRegex(backup_module.BackupError,"Container network binding"):
            backup_module.require_checkpoint(ordered,self.client.quiescence(),"After attachment copy")
        del db["dnsSearch"]
        replacement=deepcopy(checkpoint)
        replacement["app"]["id"]="f"*64
        with self.assertRaisesRegex(backup_module.BackupError,"Container identity or lifecycle changed"):
            backup_module.require_checkpoint(checkpoint,replacement,"After attachment copy")
        db["start"]="synthetic-restart"
        with self.assertRaisesRegex(backup_module.BackupError,"After reference recheck: Container identity or lifecycle changed"):
            backup_module.require_checkpoint(checkpoint,self.client.quiescence(),"After reference recheck")
        self.assertNotIn("synthetic-restart",str(checkpoint))

    def test_incompatible_context_is_refused_without_daemon_commands(self):
        # Restore the actual method; shell/daemon calls and socket inspection remain mocked.
        self.client.verify_context=backup_module.LocalDocker.verify_context.__get__(self.client)
        self.client.environment={}
        with patch.object(self.client,"run") as run, patch.object(backup_module,"rootful_socket") as socket:
            for key, value in [("DOCKER_HOST","ssh://fixture.invalid"),("DOCKER_CONTEXT","rootless"),
                               ("DOCKER_TLS_VERIFY","1"),("DOCKER_CERT_PATH","/foreign")]:
                self.client.environment={key:value}
                with self.assertRaisesRegex(backup_module.BackupError,"overrides"):
                    self.client.verify_context()
                run.assert_not_called(); socket.assert_not_called()
                self.assertEqual(self.client.environment,{key:value})
            self.client.environment={}
            run.return_value="remote-fixture"
            with self.assertRaisesRegex(backup_module.BackupError,"selected Docker context"):
                self.client.verify_context()
            run.assert_called_once_with(["context","show"],capture=True,cli=["docker"])
            self.assertEqual(self.client.command,["docker"])
            run.reset_mock()
            run.side_effect=["default","unix:///run/user/1000/docker.sock"]
            with self.assertRaisesRegex(backup_module.BackupError,"root-owned"):
                self.client.verify_context()
            socket.assert_not_called()
            run.side_effect=["default",backup_module.LOCAL_SOCKET]
            socket.return_value=False
            with self.assertRaisesRegex(backup_module.BackupError,"root-owned"):
                self.client.verify_context()
            self.assertEqual(self.client.command,["docker"])
            run.side_effect=["default",backup_module.LOCAL_SOCKET]
            socket.return_value=True
            self.client.verify_context()
            self.assertEqual(self.client.command,["docker","--context","default"])

    def test_external_or_unproven_writer_database_topology_is_refused(self):
        # The daemon template returns only a verdict, never a synthetic or real URL.
        for verdict in ("unsupported","", "local\nlocal","unexpected fixture text"):
            self.verdicts[self.app]=verdict
            with self.assertRaisesRegex(backup_module.BackupError,"Writer database target"):
                self.client.quiescence()
        self.verdicts[self.app]="local"
        self.rows[self.app]["extraHosts"]=["db:192.0.2.1"]
        with self.assertRaisesRegex(backup_module.BackupError,"DNS/host override"):
            self.client.quiescence()
        self.rows[self.app]["extraHosts"]=None
        self.rows[self.app]["networks"]["fixture_default"]["NetworkID"]="e"*64
        with self.assertRaisesRegex(backup_module.BackupError,"network identity"):
            self.client.quiescence()
        self.rows[self.app]["networks"]["fixture_default"]["NetworkID"]=self.network_id
        self.rows[self.db]["networks"]["fixture_default"]["Aliases"]=[]
        with self.assertRaisesRegex(backup_module.BackupError,"service alias"):
            self.client.quiescence()
        self.rows[self.db]["networks"]["fixture_default"]["Aliases"]=["db"]
        worker="e"*64
        self.rows[worker]={**self.rows[self.app],"id":worker,"service":"worker"}
        self.verdicts[worker]="unsupported"
        self.client.ids=lambda args:[self.db,self.app,worker] if "--all" in args else self.ids
        with self.assertRaisesRegex(backup_module.BackupError,"Writer database target"):
            self.client.quiescence()
        self.verdicts[worker]="local"
        self.assertEqual(set(self.client.quiescence()),{"app","db","worker"})

    def test_read_only_sql_and_archive_check_commands(self):
        self.client.db_id=self.db
        cmd=self.client.sql_command("SELECT 1")
        self.assertEqual(cmd[-6:],["-c","BEGIN READ ONLY","-c","SELECT 1","-c","COMMIT"])
        self.assertIn("-w",cmd)
        self.assertEqual(self.client.command,["docker"])
        process=MagicMock()
        process.__enter__.return_value=process
        process.stdout=[json.dumps({"workspace":WS,"refs":[[FILE,5]]})]
        process.wait.return_value=0
        with patch.object(backup_module.subprocess,"Popen",return_value=process) as popen:
            self.assertEqual(self.client.references({f"{WS}/{FILE}":(5,"digest")}),{(f"{WS}/{FILE}",5)})
            self.assertEqual(popen.call_args.args[0][-6:],["-c","BEGIN READ ONLY","-c",backup_module.REFERENCE_SQL,"-c","COMMIT"])
            self.assertEqual(popen.call_args.kwargs["stderr"],subprocess.DEVNULL)
            process.wait.return_value=1
            with self.assertRaisesRegex(backup_module.BackupError,"reference verification failed"):
                self.client.references({f"{WS}/{FILE}":(5,"digest")})
        with tempfile.TemporaryDirectory() as directory:
            archive=Path(directory)/"database.dump"
            def run(args, **kwargs):
                if "pg_dump" in args:
                    kwargs["stdout"].write(b"PGDMP test")
                else:
                    self.assertIn("--file=/dev/null",args)
                    self.assertNotIn("--dbname",args)
                    self.assertNotIn("-d",args)
                    self.assertTrue(kwargs["stdin"].read().startswith(b"PGDMP"))
            self.client.run=run
            self.client.dump(archive)
            self.client.validate_dump(archive)

    def test_subprocess_error_is_redacted(self):
        client=backup_module.LocalDocker("fixture",self.source,Path("/backups/new"))
        result=subprocess.CompletedProcess([],1,stdout=b"private fixture content")
        with patch.object(backup_module.subprocess,"run",return_value=result) as run:
            with self.assertRaisesRegex(backup_module.BackupError,"command failed") as error:
                client.run(["ps"],capture=True)
            self.assertNotIn("private fixture content",str(error.exception))
            self.assertEqual(run.call_args.kwargs["stderr"],subprocess.DEVNULL)


if __name__=="__main__":
    unittest.main()
