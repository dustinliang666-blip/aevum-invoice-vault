import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from PIL import Image

REPO_TRACK_DIR = Path(__file__).resolve().parent.parent
SCRIPT_PATH = REPO_TRACK_DIR / "scripts" / "render_demo_assets.py"

sys.path.insert(0, str(REPO_TRACK_DIR / "scripts"))
import render_demo_assets  # noqa: E402


EXPECTED_PNGS = (
    "gallery_01_problem_architecture.png",
    "gallery_02_cop_zero_secret.png",
    "gallery_03_idempotency_409.png",
    "gallery_04_aevum_explorer_verify.png",
)


class DemoAssetGeneratorTests(unittest.TestCase):
    def test_parser_defaults_out_dir_to_tempdir(self) -> None:
        parser = render_demo_assets.build_parser()
        args = parser.parse_args(["--smoke-gallery"])
        self.assertEqual(args.out_dir, tempfile.gettempdir())
        self.assertTrue(args.smoke_gallery)

    def test_cli_without_out_dir_writes_to_system_tempdir(self) -> None:
        with tempfile.TemporaryDirectory() as isolated_tmp:
            env = os.environ.copy()
            env["TMP"] = isolated_tmp
            env["TEMP"] = isolated_tmp
            env["TMPDIR"] = isolated_tmp
            proc = subprocess.run(
                [sys.executable, "-B", str(SCRIPT_PATH), "--smoke-gallery"],
                cwd=str(REPO_TRACK_DIR),
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            payload = json.loads(proc.stdout)
            self.assertEqual(Path(payload["outDir"]).resolve(), Path(isolated_tmp).resolve())
            for name in EXPECTED_PNGS:
                self.assertTrue((Path(isolated_tmp) / name).is_file())
            self.assertTrue((Path(isolated_tmp) / "demo_script_120s.md").is_file())

    def test_smoke_gallery_renders_four_1280x720_pngs_and_script(self) -> None:
        with tempfile.TemporaryDirectory() as out_dir:
            proc = subprocess.run(
                [sys.executable, "-B", str(SCRIPT_PATH), "--smoke-gallery", "--out-dir", out_dir],
                cwd=str(REPO_TRACK_DIR),
                capture_output=True,
                text=True,
                check=True,
            )
            payload = json.loads(proc.stdout)
            self.assertEqual(payload["width"], 1280)
            self.assertEqual(payload["height"], 720)
            self.assertEqual(len(payload["frames"]), 4)

            for name in EXPECTED_PNGS:
                png_path = Path(out_dir) / name
                self.assertTrue(png_path.is_file(), f"Missing PNG: {name}")
                with Image.open(png_path) as im:
                    im.verify()
                with Image.open(png_path) as im:
                    self.assertEqual(im.size, (1280, 720))
                    self.assertEqual(im.format, "PNG")

            script_path = Path(out_dir) / "demo_script_120s.md"
            self.assertTrue(script_path.is_file())
            script_text = script_path.read_text(encoding="utf-8")
            self.assertIn("44005", script_text)
            self.assertIn("0xabe5", script_text)
            self.assertIn("409", script_text)
            self.assertIn("0x456569838f1d43009A91ebA4263147Afd7233483", script_text)
            self.assertIn("2026-12-11 16:00 CST", script_text)
            self.assertIn("2026-12-15 14:00 CST", script_text)

    def test_cli_requires_smoke_gallery_flag(self) -> None:
        proc = subprocess.run(
            [sys.executable, "-B", str(SCRIPT_PATH)],
            cwd=str(REPO_TRACK_DIR),
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(proc.returncode, 0)

    def test_repo_stays_clean_after_smoke_generation(self) -> None:
        with tempfile.TemporaryDirectory() as out_dir:
            render_demo_assets.generate_smoke_gallery(Path(out_dir))
        for name in (*EXPECTED_PNGS, "demo_script_120s.md"):
            self.assertFalse((REPO_TRACK_DIR / name).exists())
            self.assertFalse((REPO_TRACK_DIR / "scripts" / name).exists())


if __name__ == "__main__":
    unittest.main()
