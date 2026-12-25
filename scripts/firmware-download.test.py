"""Offline publication tests. No private repository access or runner credentials."""
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import patch
import zipfile


spec = importlib.util.spec_from_file_location("download", Path(__file__).with_name("firmware-download.py"))
download = importlib.util.module_from_spec(spec)
spec.loader.exec_module(download)

API = "/repos/SounDoer/PLVS-Hardware/actions"
HEAD = "b" * 40
DESKTOP = "a" * 40
SCOPE = hashlib.sha256(b"PLVS Firmware v1\n" + b"b" * 40 + b"\n" + b"a" * 40 + b"\n").hexdigest()
HOST = "example123.blob.core.windows.net"
REDIRECT = "https://" + HOST + "/private.zip?sig=secret"
ASSETS = ("SHA256SUMS.txt", "SHA256SUMS.txt.sig",
          "PLVS-guition-jc1060p470c-i-w-y-lcd2-0.2.0.plvsfw",
          "PLVS-guition-jc1060p470c-i-w-y-lcd2-0.2.0-initial.bin",
          "PLVS-guition-jc8012p4a1c-i-w-y-lcd2-0.2.0.plvsfw",
          "PLVS-guition-jc8012p4a1c-i-w-y-lcd2-0.2.0-initial.bin")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pack(files):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content, compress_type=zipfile.ZIP_DEFLATED)
    return output.getvalue()


class Response(io.BytesIO):
    def __init__(self, data, status=200, location=None):
        super().__init__(data)
        self.status = status
        self.location = location

    def getheader(self, key):
        return self.location if key == "Location" else None


class Retrieval(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.destination = Path(temp.name) / "firmware-delivery"
        self.files = {name: name.encode() for name in ASSETS}
        self.record = {
            "format": 1, "planSha256": "a" * 64, "catalog": "signed", "release": "Guition · LCD V2",
            "metadata": {
                "hardwareCommit": HEAD, "version": "0.2.0", "manifestId": "d" * 64,
                "desktopCommit": DESKTOP, "baseCatalogSha256": "absent", "publicKeyFileSha256": "e" * 64,
                "assets": {name: sha(data) for name, data in self.files.items()},
                "images": {model: "c" * 64 for model in download.MODELS},
                "catalogSha256": sha(b"signed"), "releaseSha256": sha("Guition · LCD V2".encode())
            }
        }
        self.files["delivery.json"] = self.encode()
        self.approval = sha(self.files["delivery.json"])
        self.env = {"PLVS_FIRMWARE_SCOPE_SHA256": SCOPE, "PLVS_FIRMWARE_APPROVAL_SHA256": self.approval,
                    "PLVS_FIRMWARE_DESKTOP_COMMIT": DESKTOP,
                    "GH_TOKEN": "fake-private-token", "RUNNER_TEMP": temp.name}
        owner = {"id": 1, "login": "SounDoer", "type": "User"}
        repo = {"id": 2, "full_name": "SounDoer/PLVS-Hardware", "private": True, "owner": owner}
        self.run_info = {"id": 17, "run_attempt": 1, "status": "completed", "conclusion": "success",
                         "event": "workflow_dispatch", "path": ".github/workflows/release.yml",
                         "repository": repo, "head_repository": dict(repo), "head_branch": "main",
                         "head_sha": HEAD, "actor": dict(owner), "triggering_actor": dict(owner)}
        self.name = "firmware-publication-" + self.approval
        self.data = pack(self.files)
        self.origin = {"id": 17, "repository_id": 2, "head_repository_id": 2,
                       "head_sha": HEAD, "head_branch": "main"}
        self.artifact = {"id": 31, "workflow_run": self.origin, "name": self.name, "expired": False,
                         "created_at": "2026-12-25T04:01:02Z",
                         "size_in_bytes": len(self.data), "digest": "sha256:" + sha(self.data)}
        self.page = {"total_count": 1, "artifacts": [self.artifact]}
        self.pages = {1: self.page}
        self.older_run = dict(self.run_info, id=16, conclusion="cancelled")
        self.older_artifact = dict(self.artifact, id=30, workflow_run=dict(self.origin, id=16))
        self.redirect = REDIRECT
        self.storage_status = 200
        self.rerun = False
        self.replacement = False
        self.calls = []

    def encode(self):
        return json.dumps(self.record, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()

    def request(self, host, timeout):
        test = self
        test.assertEqual(timeout, 45)

        class Connection:
            def request(self, method, path, headers):
                self.path = path
                test.calls.append((method, host, path, headers))

            def getresponse(self):
                if host == HOST:
                    if test.rerun:
                        test.run_info["run_attempt"] = 2
                    if test.replacement:
                        test.page.update(total_count=2, artifacts=[test.artifact, dict(test.artifact, id=32)])
                    return Response(test.data, test.storage_status, "https://evil.test/")
                if self.path == API + "/runs/16":
                    return Response(json.dumps(test.older_run).encode())
                if self.path == API + "/runs/17":
                    return Response(json.dumps(test.run_info).encode())
                for page, result in test.pages.items():
                    if self.path == API + "/artifacts?name=" + test.name + f"&per_page=100&page={page}":
                        return Response(json.dumps(result).encode())
                if self.path == API + "/artifacts/31/zip":
                    return Response(b"", 302, test.redirect)
                raise ValueError("Unexpected private path " + self.path)

            def close(self):
                pass

        return Connection()

    def test_read_only_check_verifies_the_pinned_archive_in_memory(self):
        self.name = self.artifact["name"] = "firmware-bundle-17"
        env = {"GITHUB_SHA": DESKTOP, "GH_TOKEN": "fake-private-token"}
        pin = f"{DESKTOP}:17:{sha(self.data)}:1900000600"

        def check(selection, args=None):
            self.calls.clear()
            env["PLVS_FIRMWARE_READER_CHECK"] = selection
            with patch.dict(os.environ, env, clear=True), patch.object(download.time, "time", return_value=1900000000), \
                    patch.object(download, "HTTPSConnection", self.request):
                download.main(["--check-reader"] if args is None else args)

        check(pin)
        self.assertEqual([row[0] for row in self.calls], ["GET"] * 6)
        self.assertNotIn("Authorization", self.calls[3][3])
        self.assertFalse(self.destination.exists())
        for bad in ("", pin.replace(DESKTOP, HEAD), pin[:-10] + "1899999999", pin[:-10] + "1900003601"):
            with self.assertRaises(SystemExit):
                check(bad)
            self.assertEqual(self.calls, [])
        with self.assertRaises(SystemExit):
            check(pin, ["--other"])
        self.assertEqual(self.calls, [])
        for key, bad in (("workflow_run", {"id": 19}), ("digest", "sha256:" + "c" * 64)):
            with patch.dict(self.artifact, {key: bad}), self.assertRaises(SystemExit):
                check(pin)
            self.assertEqual(len(self.calls), 1)
        for change in ({"run_attempt": 2}, {"path": "unrelated.yml"},
                       {"actor": {**self.run_info["actor"], "id": 5}}, {"conclusion": "failure"}):
            with patch.dict(self.run_info, change), self.assertRaises(SystemExit):
                check(pin)
            self.assertEqual(len(self.calls), 2)
            self.assertFalse(any(path.endswith("/zip") for _, _, path, _ in self.calls))
        with patch.dict(self.run_info, {}), patch.object(self, "rerun", True), self.assertRaises(SystemExit):
            check(pin)
        self.assertEqual(len(self.calls), 5)
        self.data = b"private modified bytes"
        with self.assertRaisesRegex(SystemExit, "^Firmware retrieval failed. Check the approved private artifact.$"):
            check(pin)
        self.assertEqual(len(self.calls), 4)
        self.assertFalse(self.destination.exists())

    def retrieve(self):
        with patch.dict(os.environ, self.env, clear=True), patch.object(download, "HTTPSConnection", self.request):
            download.main()

    def refused(self):
        output = io.StringIO()
        self.calls.clear()
        with redirect_stderr(output), redirect_stdout(output), self.assertRaises(SystemExit) as error:
            self.retrieve()
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(error.exception.code, "Firmware retrieval failed. Check the approved private artifact.")
        self.assertFalse(self.destination.exists())

    def test_only_approved_files_written_and_no_token_sent_to_storage(self):
        self.retrieve()
        self.assertEqual({p.name: p.read_bytes() for p in self.destination.iterdir()}, self.files)
        self.assertEqual(len(self.calls), 6)
        for position, (method, host, path, headers) in enumerate(self.calls):
            self.assertEqual(method, "GET")
            if position == 3:
                self.assertEqual((host, path), (HOST, "/private.zip?sig=secret"))
                self.assertNotIn("Authorization", headers)
            else:
                self.assertEqual(host, "api.github.com")
                self.assertTrue(path.startswith(API + "/"))
                self.assertEqual(headers["Authorization"], "Bearer fake-private-token")

    def test_refuses_a_preexisting_destination_even_if_it_looks_valid(self):
        self.destination.mkdir()
        old = self.destination / "delivery.json"
        old.write_bytes(b"old")
        with self.assertRaises(SystemExit):
            self.retrieve()
        self.assertEqual(list(self.destination.iterdir()), [old])
        self.assertEqual(old.read_bytes(), b"old")

    def test_malformed_inputs_fail_without_a_request(self):
        for key, value in (("GH_TOKEN", ""), ("PLVS_FIRMWARE_SCOPE_SHA256", "not-a-digest"),
                           ("PLVS_FIRMWARE_DESKTOP_COMMIT", "A" * 40),
                           ("PLVS_FIRMWARE_DESKTOP_COMMIT", DESKTOP[:-1]),
                           ("PLVS_FIRMWARE_APPROVAL_SHA256", "a" * 63)):
            with self.subTest(key=key), patch.dict(self.env, {key: value}):
                self.refused()
                self.assertEqual(self.calls, [])

    def test_rejects_wrong_source_pair_before_requesting_archive_location(self):
        for changes, hardware in (({"PLVS_FIRMWARE_SCOPE_SHA256": "0" * 64}, HEAD),
                                  ({"PLVS_FIRMWARE_DESKTOP_COMMIT": "c" * 40}, HEAD),
                                  ({}, "d" * 40)):
            with self.subTest(changes=changes, hardware=hardware), patch.dict(self.env, changes):
                self.run_info["head_sha"] = self.origin["head_sha"] = hardware
                self.refused()
                self.assertEqual([call[2] for call in self.calls],
                                 [API + "/artifacts?name=" + self.name + "&per_page=100&page=1",
                                  API + "/runs/17"])

    def test_recovery_uses_the_explicitly_approved_desktop_even_after_main_moves(self):
        self.env["GITHUB_SHA"] = "e" * 40
        self.retrieve()
        self.assertEqual((self.destination / "delivery.json").read_bytes(), self.files["delivery.json"])

    def test_rechecks_embedded_desktop_after_source_approval(self):
        # The caller approved another desktop on the same trusted Hardware revision.
        self.env["PLVS_FIRMWARE_DESKTOP_COMMIT"] = "c" * 40
        self.env["PLVS_FIRMWARE_SCOPE_SHA256"] = sha(b"PLVS Firmware v1\n" + b"b" * 40 + b"\n" + b"c" * 40 + b"\n")
        self.refused()
        self.assertEqual(len(self.calls), 6)

    def test_cancelled_older_upload_does_not_block_a_fresh_handoff(self):
        self.page.update(total_count=2, artifacts=[self.older_artifact, self.artifact])
        self.retrieve()
        self.assertEqual((self.destination / "delivery.json").read_bytes(), self.files["delivery.json"])
        self.assertIn(API + "/artifacts/31/zip", [call[2] for call in self.calls])

    def test_failed_or_expired_newest_upload_never_falls_back_to_an_older_success(self):
        self.page.update(total_count=2, artifacts=[self.artifact, self.older_artifact])
        self.older_run["conclusion"] = "success"
        for row, change in ((self.artifact, {"expired": True}), (self.run_info, {"conclusion": "failure"}),
                            (self.run_info, {"status": "in_progress"})):
            with self.subTest(change=change), patch.dict(row, change):
                self.refused()
                self.assertFalse(any(call[2].endswith(("/runs/16", "/zip")) for call in self.calls))

    def test_newest_timestamp_wins_even_on_a_later_page_with_a_smaller_id(self):
        older = [dict(self.older_artifact, id=n, created_at="2026-12-25T04:00:59Z") for n in range(100, 200)]
        self.page.update(total_count=101, artifacts=older)
        self.pages[2] = {"total_count": 101, "artifacts": [self.artifact]}
        for change in ({"total_count": 100}, {"artifacts": [dict(self.artifact, id=105)]},
                       {"artifacts": []}, {"artifacts": [dict(self.artifact, created_at="bad")]}):
            with self.subTest(change=change), patch.dict(self.pages[2], change):
                self.refused()
                self.assertEqual(len(self.calls), 2)
        self.retrieve()
        self.assertEqual((self.destination / "delivery.json").read_bytes(), self.files["delivery.json"])

    def test_rejects_an_artifact_superseded_during_the_download(self):
        self.replacement = True
        self.refused()
        self.assertEqual(len(self.calls), 6)

    def test_refuses_unrelated_or_rerun_artifacts_before_requesting_download(self):
        for row, changes in (
            (self.run_info, dict(id=11, run_attempt=2, status="queued", conclusion="cancelled",
                                 event="push", path="other", head_branch="topic", head_sha="invalid")),
            (self.run_info["repository"], dict(private=False, full_name="other")),
            (self.run_info["head_repository"], dict(id=9, full_name="other")),
            (self.run_info["actor"], dict(id=99, login="other", type="Bot")),
            (self.run_info["triggering_actor"], dict(id=99)),
            (self.page, dict(total_count=2, artifacts=[])),
            (self.artifact, dict(id=0, expired=True, name="other", digest=None, size_in_bytes=21 * 1024**2)),
            (self.origin, dict(id=18, head_sha="a" * 40, head_branch="topic", repository_id=3, head_repository_id=4))
        ):
            for key, value in changes.items():
                with self.subTest(key=key, value=value), patch.dict(row, {key: value}):
                    self.refused()
                    self.assertLessEqual(len(self.calls), 2)

    def test_refuses_redirects_before_contacting_an_untrusted_host(self):
        for location in ("http://" + HOST + "/private", "https://" + HOST + ".invalid/file",
                         "https://user@" + HOST + "/private", "https://" + HOST + ":8080/private",
                         "https://evil.test/private?sig=secret", None):
            with self.subTest(location=location):
                self.redirect = location
                self.refused()
                self.assertEqual(len(self.calls), 3)

    def test_refuses_incomplete_or_replaced_archive_and_mismatched_approval(self):
        for key, value in (("digest", "sha256:" + "0" * 64), ("size_in_bytes", len(self.data) - 1)):
            with self.subTest(key=key), patch.dict(self.artifact, {key: value}):
                self.refused()
                self.assertEqual(len(self.calls), 4)
        self.files["delivery.json"] += b"\n"
        self.data = pack(self.files)
        self.artifact.update(size_in_bytes=len(self.data), digest="sha256:" + sha(self.data))
        self.refused()

    def test_refuses_a_second_redirect_and_a_run_restarted_during_download(self):
        self.storage_status = 302
        self.refused()
        self.assertEqual(len(self.calls), 4)
        self.storage_status = 200
        self.rerun = True
        self.refused()
        self.assertEqual(len(self.calls), 5)

    def test_refuses_changed_metadata_and_asset_even_inside_a_new_archive(self):
        for row, key, value in ((self.record, "catalog", "other"), (self.record, "release", "other"),
                                (self.record, "private", "confidential"),
                                (self.record["metadata"], "private", "confidential"),
                                (self.record["metadata"], "hardwareCommit", "a" * 40),
                                (self.record["metadata"], "desktopCommit", "b" * 40),
                                (self.record["metadata"], "version", "0.2.0-beta")):
            with self.subTest(key=key), patch.dict(row, {key: value}), self.assertRaises(ValueError):
                raw = self.encode()
                download.checked_files(pack({**self.files, "delivery.json": raw}), HEAD, sha(raw), SCOPE, DESKTOP)
        with self.assertRaises(ValueError):
            altered = pack({**self.files, ASSETS[0]: b"different bytes"})
            download.checked_files(altered, HEAD, self.approval, SCOPE, DESKTOP)
        value = b"z" * 4097
        self.record["metadata"]["assets"][ASSETS[0]] = sha(value)
        raw = self.encode()
        with self.assertRaises(ValueError):
            oversized = pack({**self.files, ASSETS[0]: value, "delivery.json": raw})
            download.checked_files(oversized, HEAD, sha(raw), SCOPE, DESKTOP)

    def test_refuses_unlisted_files_duplicates_paths_and_symlinks(self):
        link = zipfile.ZipInfo(ASSETS[0])
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        files = self.files.copy()
        data = files.pop(ASSETS[0])
        for name in (link, "../" + ASSETS[0], "/etc/hosts", "sub/file", "a\\file"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                download.checked_files(pack({**files, name: data}), HEAD, self.approval, SCOPE, DESKTOP)
        with self.assertRaises(ValueError):
            download.checked_files(pack({**self.files, "logs": b"private logs"}), HEAD, self.approval, SCOPE, DESKTOP)
        with self.assertWarns(UserWarning):
            duplicate = pack({**files, zipfile.ZipInfo(ASSETS[1]): data})
        with self.assertRaises(ValueError):
            download.checked_files(duplicate, HEAD, self.approval, SCOPE, DESKTOP)


if __name__ == "__main__":
    unittest.main()
