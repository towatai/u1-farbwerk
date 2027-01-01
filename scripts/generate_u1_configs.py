#!/usr/bin/env python3
"""Rebuild public/u1-configs/*.json from an installed OrcaSlicer 2.5.5+.

The browser app bundles one project_settings.config for every combination of
the four target materials (PLA/PETG/ABS/TPU) on the four U1 toolheads. OrcaSlicer
itself expands the inherited stock presets, so the browser never has to guess
which per-filament arrays belong together.

Usage:
    python scripts/generate_u1_configs.py
    python scripts/generate_u1_configs.py --orca "C:/Program Files/OrcaSlicer/orca-slicer.exe"
    python scripts/generate_u1_configs.py --profiles path/to/OrcaSlicer/resources/profiles/Snapmaker
"""
from __future__ import annotations

import argparse
import concurrent.futures
import itertools
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "public" / "u1-configs"
DEFAULT_ORCA = Path(r"C:\Program Files\OrcaSlicer\orca-slicer.exe")
MATERIALS = ("PLA", "PETG", "ABS", "TPU")
FILAMENT_FILES = {
    "PLA": r"filament\Generic PLA @U1 0.4 nozzle.json",
    "PETG": r"filament\Generic PETG @U1 0.4 nozzle.json",
    "ABS": r"filament\Snapmaker ABS @U1.json",
    "TPU": r"filament\Generic TPU @U1 0.4 nozzle.json",
}
PROCESS_FILE = r"process\0.20 Standard @Snapmaker U1 (0.4 nozzle).json"
MACHINE_FILE = r"machine\Snapmaker U1 (0.4 nozzle).json"


def write_tetrahedron(path: Path) -> None:
    triangles = [
        ((0, 0, 0), (10, 0, 0), (0, 10, 0)),
        ((0, 0, 0), (0, 0, 10), (10, 0, 0)),
        ((0, 0, 0), (0, 10, 0), (0, 0, 10)),
        ((10, 0, 0), (0, 0, 10), (0, 10, 0)),
    ]
    with path.open("wb") as handle:
        handle.write(b"u1-farbwerk profile anchor".ljust(80, b" "))
        handle.write(struct.pack("<I", len(triangles)))
        for tri in triangles:
            handle.write(struct.pack("<12fH", 0, 0, 0, *tri[0], *tri[1], *tri[2], 0))


def generate(orca: Path, profiles: Path, box: Path, combo: tuple[str, ...]) -> tuple[str, str | None]:
    key = "-".join(combo)
    output = OUT_DIR / f"{key}.json"
    tmp_dir = Path(tempfile.mkdtemp(prefix="u1-config-"))
    tmp_3mf = tmp_dir / f"{key}.3mf"
    filaments = ";".join(str(profiles / FILAMENT_FILES[m]) for m in combo)
    settings = f"{profiles / PROCESS_FILE};{profiles / MACHINE_FILE}"
    try:
        subprocess.run(
            [
                str(orca),
                "--load-settings",
                settings,
                "--load-filaments",
                filaments,
                "--export-3mf",
                str(tmp_3mf),
                str(box),
            ],
            timeout=120,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        if not tmp_3mf.exists():
            return key, "OrcaSlicer produced no project"
        import zipfile

        with zipfile.ZipFile(tmp_3mf) as archive:
            data = archive.read("Metadata/project_settings.config")
        json.loads(data)
        output.write_bytes(data)
        return key, None
    except Exception as exc:  # noqa: BLE001 - report and continue with other combinations
        return key, str(exc)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--orca", type=Path, default=DEFAULT_ORCA, help="Path to orca-slicer.exe")
    parser.add_argument(
        "--profiles",
        type=Path,
        default=None,
        help="Path to OrcaSlicer/resources/profiles/Snapmaker (needed for the bundled ->json presets)",
    )
    parser.add_argument("--jobs", type=int, default=6)
    args = parser.parse_args()

    if not args.orca.exists():
        print(f"OrcaSlicer not found: {args.orca}", file=sys.stderr)
        return 1
    profiles = args.profiles
    if profiles is None:
        # The stock 2.5.5 installer does not ship the loose resources folder, so point the
        # script at a checkout of the OrcaSlicer source tree unless --profiles is given.
        candidate = Path.home() / "OrcaSlicer" / "resources" / "profiles" / "Snapmaker"
        profiles = candidate
    required = [profiles / PROCESS_FILE, profiles / MACHINE_FILE] + [profiles / p for p in FILAMENT_FILES.values()]
    missing = [str(p) for p in required if not p.exists()]
    if missing:
        print("Missing stock profile files. Pass --profiles pointing at OrcaSlicer/resources/profiles/Snapmaker:", file=sys.stderr)
        for item in missing:
            print(f"  {item}", file=sys.stderr)
        return 1

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="u1-configs-"))
    box = work / "anchor.stl"
    write_tetrahedron(box)
    combos = list(itertools.product(MATERIALS, repeat=4))
    failures: list[tuple[str, str | None]] = []
    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
            futures = [pool.submit(generate, args.orca, profiles, box, combo) for combo in combos]
            for index, future in enumerate(concurrent.futures.as_completed(futures), start=1):
                key, error = future.result()
                if error:
                    failures.append((key, error))
                    print(f"[{index}/{len(combos)}] {key}: FAILED ({error})", file=sys.stderr)
                elif index % 16 == 0 or index == len(combos):
                    print(f"[{index}/{len(combos)}] profiles ready")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print(f"Wrote {len(combos) - len(failures)} profile combinations to {OUT_DIR}")
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
