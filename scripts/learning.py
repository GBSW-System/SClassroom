#!/usr/bin/env python3
"""Start a disposable, isolated four-service lab. Never connect to a developer's database."""

import argparse
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
CORE = ROOT.parent / "SBackEnd"
sys.path.insert(0, str(CORE / "scripts/integration"))
import stack


def run(work, args):
    stack.prepare(work, "mock", False, args.starter, args.offline)
    build = [
        "./gradlew",
        "--max-workers=3",
        "--console=plain",
        "test",
        "bootJar",
        f"-PsbeStarterRepository={work / 'repository'}",
    ]
    if args.offline:
        build.append("--offline")
    subprocess.run(build, cwd=ROOT, check=True)
    (jar,) = (
        file
        for file in (ROOT / "build/libs").glob("*.jar")
        if not file.name.endswith("-plain.jar")
    )
    with ZipFile(jar) as files:
        if (
            files.read("BOOT-INF/lib/" + stack.JAR)
            != next((work / "repository").rglob(stack.JAR)).read_bytes()
        ):
            raise RuntimeError("Unexpected Starter binary")
    shutil.copyfile(jar, work / "SClassroom.jar")
    project = "scl_it_" + secrets.token_hex(5)
    password = work / "password"
    password.write_text(secrets.token_hex(32))
    password.chmod(0o600)
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("COMPOSE_")
    }
    env.update(SBE_LAB=str(work), SCL_ROOT=str(ROOT))
    command = [
        "docker",
        "compose",
        "--env-file",
        os.devnull,
        "-p",
        project,
        "-f",
        str(CORE / "compose.integration.yaml"),
        "-f",
        str(ROOT / "compose.test.yaml"),
        "--profile",
        "mock",
    ]

    def compose(*parts, **options):
        subprocess.run([*command, *parts], env=env, cwd=work, check=True, **options)

    def up(*names):
        compose("up", "-d", "--wait", "--wait-timeout", "150", *names)

    def core(step):
        compose(
            "exec",
            "-T",
            "probe",
            "python",
            "probe.py",
            step,
            "mock",
            str(args.samples),
            "current",
            "1",
        )

    def check(step):
        compose(
            "exec", "-T", "probe", "python", "/learning/e2e.py", step, str(args.samples)
        )

    try:
        compose("build", "--quiet")
        up("probe")
        core("database")
        up("gateway")
        core("bootstrap")
        check("setup")
        check("enable_tools")
        up("slbe", "soj", "classroom")
        core("services")
        # Only a fixed non-executing worker fixture is sent into this test container.
        compose(
            "exec",
            "-T",
            "probe",
            "sh",
            "-c",
            "cat > /state/verify_exams.py",
            input=(ROOT.parent / "SOJ/ci/verify_exams.py").read_bytes(),
        )
        for step in [
            "classroom",
            "tools",
            "exams",
            "result_perf",
            "revoke",
            "peer",
            "invitation",
            "timetable",
            "seed",
            "bench",
            "bench",
        ]:
            check(step)
        if args.browser:
            subprocess.run(
                ["node", str(ROOT / "scripts/live_ui.cjs"), *command],
                env=env,
                cwd=work,
                check=True,
            )
        core("measure")
    finally:
        compose("down", "--volumes", "--timeout", "10", "--rmi", "local")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    default_archive = (
        CORE / "sbe-spring-boot-starter/build/distributions/sbe-starter-0.3.0.zip"
    )
    cli.add_argument(
        "--starter",
        type=Path,
        default=default_archive if default_archive.is_file() else None,
    )
    cli.add_argument(
        "--offline",
        action="store_true",
        help="Use Gradle cache and a local signed-off Starter archive",
    )
    cli.add_argument(
        "--browser",
        action="store_true",
        help="Run Chromium through an internal loopback test relay",
    )
    cli.add_argument("--samples", type=int, default=40)
    args = cli.parse_args()
    if args.offline and not args.starter:
        cli.error("--offline requires the Starter ZIP via --starter")
    if args.samples < 10 or args.samples > 500:
        cli.error("Choose 10-500 samples")
    with tempfile.TemporaryDirectory(prefix="scl_it_") as directory:
        run(Path(directory), args)
