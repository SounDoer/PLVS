"""Fetch one approved publication artifact. Keep private run details out of public logs."""
from datetime import datetime
import hashlib
from http.client import HTTPSConnection
import io
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
from urllib.parse import urlsplit
import zipfile


OWNER = "SounDoer"
REPOSITORY = OWNER + "/PLVS-Hardware"
API = f"/repos/{REPOSITORY}/actions"
HEX = r"[a-f0-9]{64}"
MODELS = ("guition-jc1060p470c-i-w-y-lcd2", "guition-jc8012p4a1c-i-w-y-lcd2")
MIB = 1024 * 1024
MAX_ARCHIVE = 20 * MIB


def require(condition):
    if not condition:
        raise ValueError("Unverified publication input")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def get(host, path, limit, token=None, redirect=False):
    # Handle the single artifact redirect ourselves. A signed storage URL never
    # receives the installation token, even if the response redirects again.
    headers = {"User-Agent": "PLVS-Firmware"}
    if token:
        require(host == "api.github.com" and path.startswith(API + "/"))
        headers.update({"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2026-03-10"})
    connection = HTTPSConnection(host, timeout=45)
    try:
        connection.request("GET", path, headers=headers)
        with connection.getresponse() as response:
            if redirect:
                require(response.status == 302)
                return response.getheader("Location")
            require(response.status == 200)
            data = response.read(limit + 1)
            require(0 < len(data) <= limit)
            return data
    finally:
        connection.close()


def download(token, artifact):
    size = artifact["size_in_bytes"]
    require(type(size) is int and 0 < size <= MAX_ARCHIVE)
    require(type(artifact["id"]) is int and artifact["id"] > 0 and artifact["expired"] is False)
    require(re.fullmatch("sha256:" + HEX, artifact["digest"]))
    path = f"{API}/artifacts/{artifact['id']}/zip"
    url = urlsplit(get("api.github.com", path, 0, token, redirect=True))
    require(url.scheme == "https" and not url.fragment and url.path.startswith("/"))
    require(url.netloc == "results-receiver.actions.githubusercontent.com"
            or re.fullmatch(r"[a-z0-9]{3,24}\.blob\.core\.windows\.net", url.netloc))
    data = get(url.netloc, url.path + ("?" + url.query if url.query else ""), size)
    require(len(data) == size and "sha256:" + digest(data) == artifact["digest"])
    return data


def newest_artifact(token, name):
    # A cancelled upload can remain visible after an identical retry. Select first,
    # then verify eligibility so a failed or expired retry can never revive older bytes.
    seen = set()
    total = None
    newest = None
    for page_number in range(1, 11):
        path = f"{API}/artifacts?name={name}&per_page=100&page={page_number}"
        page = json.loads(get("api.github.com", path, MIB, token))
        if total is None:
            total = page["total_count"]
            require(type(total) is int and 0 < total <= 1000)
        rows = page["artifacts"]
        require(page["total_count"] == total and len(rows) == min(100, total - len(seen)))
        for row in rows:
            artifact_id = row["id"]
            require(type(artifact_id) is int and artifact_id > 0 and artifact_id not in seen)
            require(row["name"] == name)
            seen.add(artifact_id)
            order = (datetime.strptime(row["created_at"], "%Y-%m-%dT%H:%M:%SZ"), artifact_id)
            if newest is None or order > newest[0]:
                newest = (order, row)
        if len(seen) == total:
            break
    require(len(seen) == total and newest[1]["expired"] is False)
    return newest[1]


def scope_digest(hardware, desktop):
    return digest(f"PLVS Firmware v1\n{hardware}\n{desktop}\n".encode("ascii"))


def verified_origin(token, artifact):
    origin = artifact["workflow_run"]
    run_id = origin["id"]
    require(type(run_id) is int and run_id > 0)
    path = f"{API}/runs/{run_id}"

    def run_info():
        run = json.loads(get("api.github.com", path, MIB, token))
        repo = run["repository"]
        require(repo["full_name"] == REPOSITORY and repo["private"] is True
                and run["head_repository"]["id"] == repo["id"]
                and run["head_repository"]["full_name"] == REPOSITORY)
        owner = repo["owner"]
        for actor in (owner, run["actor"], run["triggering_actor"]):
            require(actor["type"] == "User" and actor["login"] == OWNER and actor["id"] == owner["id"])
        require(run["id"] == run_id and run["run_attempt"] == 1
                and run["event"] == "workflow_dispatch" and run["path"] == ".github/workflows/release.yml"
                and run["head_branch"] == "main" and re.fullmatch(r"[0-9a-f]{40}", run["head_sha"])
                and run["status"] == "completed" and run["conclusion"] == "success")
        return repo["id"], run["head_sha"]

    repo_id, head = run_info()
    require(origin["head_branch"] == "main" and origin["head_sha"] == head
            and origin["repository_id"] == repo_id and origin["head_repository_id"] == repo_id)
    return head


def read_verified_archive(token, name, artifact, head):
    data = download(token, artifact)
    require(verified_origin(token, artifact) == head)
    require(newest_artifact(token, name) == artifact)
    return data


def approved_archive(token, approval, scope, desktop):
    require(token and re.fullmatch(HEX, approval) and re.fullmatch(HEX, scope)
            and re.fullmatch(r"[0-9a-f]{40}", desktop))
    name = "firmware-publication-" + approval
    artifact = newest_artifact(token, name)
    head = verified_origin(token, artifact)
    # A recovery can run on newer PLVS main. Bind the approved desktop explicitly
    # before requesting even the location of the private archive.
    require(scope_digest(head, desktop) == scope)
    return read_verified_archive(token, name, artifact, head), head


def read_member(archive, name, limit):
    info = archive.getinfo(name)
    require(info.orig_filename == name and 0 < info.file_size <= limit)
    require(stat.S_IFMT(info.external_attr >> 16) in (0, stat.S_IFREG)
            and not info.external_attr & 0x10 and not info.flag_bits & 1
            and info.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED))
    with archive.open(info) as file:
        data = file.read(limit + 1)
    require(len(data) == info.file_size)
    return data


def checked_files(data, head, approval, scope, desktop):
    # Reconstruct every allowed filename. Never extract paths supplied by an archive.
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        require(len(archive.infolist()) == 7)
        raw = read_member(archive, "delivery.json", 512 * 1024)
        require(digest(raw) == approval)
        delivery = json.loads(raw.decode("utf-8"))
        require(json.dumps(delivery, sort_keys=True, separators=(",", ":"),
                           ensure_ascii=False, allow_nan=False).encode() == raw)
        require(set(delivery) == {"format", "planSha256", "metadata", "catalog", "release"}
                and type(delivery["format"]) is int and delivery["format"] == 1
                and re.fullmatch(HEX, delivery["planSha256"]))
        meta = delivery["metadata"]
        require(set(meta) == {"version", "hardwareCommit", "desktopCommit", "manifestId", "assets",
                              "images", "releaseSha256", "catalogSha256", "baseCatalogSha256",
                              "publicKeyFileSha256"})
        require(meta["hardwareCommit"] == head and meta["desktopCommit"] == desktop
                and re.fullmatch(r"[0-9a-f]{40}", meta["desktopCommit"])
                and set(meta["images"]) == set(MODELS)
                and all(re.fullmatch(HEX, value) for value in meta["images"].values())
                and re.fullmatch(HEX, meta["manifestId"]) and re.fullmatch(HEX, meta["publicKeyFileSha256"])
                and (meta["baseCatalogSha256"] == "absent" or re.fullmatch(HEX, meta["baseCatalogSha256"]))
                and digest(delivery["release"].encode()) == meta["releaseSha256"]
                and digest(delivery["catalog"].encode()) == meta["catalogSha256"])
        require(scope_digest(meta["hardwareCommit"], meta["desktopCommit"]) == scope)
        version = meta["version"]
        number = r"(?:0|[1-9][0-9]*)"
        require(re.fullmatch(rf"{number}\.{number}\.{number}", version))
        limits = {"SHA256SUMS.txt": 4096, "SHA256SUMS.txt.sig": 4096}
        for model in MODELS:
            stem = f"PLVS-{model}-{version}"
            limits[stem + ".plvsfw"] = 5 * MIB
            limits[stem + "-initial.bin"] = 0x20000 + 3 * MIB
        require(set(meta["assets"]) == set(limits)
                and set(archive.namelist()) == set(limits) | {"delivery.json"})
        files = {"delivery.json": raw}
        for name, limit in limits.items():
            files[name] = read_member(archive, name, limit)
            require(digest(files[name]) == meta["assets"][name])
        return files


def check_reader(token):
    """Read a short-lived, independently pinned test archive into memory only."""
    head, run_id, expected, expires = os.environ["PLVS_FIRMWARE_READER_CHECK"].split(":")
    now = int(time.time())
    require(token and re.fullmatch(r"[0-9a-f]{40}", head) and head == os.environ["GITHUB_SHA"]
            and re.fullmatch(r"[1-9][0-9]{0,18}", run_id) and re.fullmatch(HEX, expected)
            and re.fullmatch(r"[0-9]{10}", expires) and now < int(expires) <= now + 3600)
    name = "firmware-bundle-" + run_id
    artifact = newest_artifact(token, name)
    require(str(artifact["workflow_run"]["id"]) == run_id and artifact["digest"] == "sha256:" + expected)
    read_verified_archive(token, name, artifact, verified_origin(token, artifact))


def main(args=()):
    try:
        token = os.environ["GH_TOKEN"]
        if args == ["--check-reader"]:
            return check_reader(token)
        require(not args)
        scope = os.environ["PLVS_FIRMWARE_SCOPE_SHA256"]
        desktop = os.environ["PLVS_FIRMWARE_DESKTOP_COMMIT"]
        approval = os.environ["PLVS_FIRMWARE_APPROVAL_SHA256"]
        temp = Path(os.environ["RUNNER_TEMP"])
        require(temp.is_absolute() and temp.is_dir())
        destination = temp / "firmware-delivery"
        data, head = approved_archive(token, approval, scope, desktop)
        files = checked_files(data, head, approval, scope, desktop)
        destination.mkdir(mode=0o700)
        for name, content in files.items():
            with (destination / name).open("xb") as output:
                output.write(content)
    except Exception:
        # HTTP exceptions, JSON fields, archive names and paths can all contain private data.
        raise SystemExit("Firmware retrieval failed. Check the approved private artifact.") from None


if __name__ == "__main__":
    main(sys.argv[1:])
