import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from app.services.mineru_image_service import (
    MinerUUploadedImageAsset,
    rewrite_markdown_image_urls,
    upload_image_assets_from_task_result,
)
from app.services import mineru_image_service
from app.services.mineru_parser_service import MinerUTaskResult


class MinerUImageServiceTest(unittest.TestCase):
    def test_device_scoped_image_key_prefix(self) -> None:
        key = mineru_image_service._build_image_object_key(
            "images/page-1.png", device_uuid="11111111-1111-1111-1111-111111111111",
        )
        self.assertRegex(
            key,
            r"^mineru-images/11111111-1111-1111-1111-111111111111/\d{8}-\d{6}-[0-9a-f]{12}-page-1\.png$",
        )

    def test_rewrite_markdown_image_urls_handles_encoded_and_wrapped_paths(self) -> None:
        assets = [
            MinerUUploadedImageAsset(
                index=1,
                page_index=0,
                relative_path="images/page 1.png",
                caption=None,
                footnote=None,
                public_url="https://oss.example.com/page-1.png",
            )
        ]

        markdown = "\n".join(
            [
                "![a](images/page%201.png)",
                "![b](<images/page 1.png>)",
                '<img src="images/page 1.png" />',
            ]
        )

        rewritten = rewrite_markdown_image_urls(markdown, assets)

        self.assertNotIn("images/page%201.png", rewritten)
        self.assertNotIn("images/page 1.png", rewritten)
        self.assertEqual(rewritten.count("https://oss.example.com/page-1.png"), 3)

    def test_upload_images_reuses_existing_task_result_zip(self) -> None:
        zip_paths: list[Path] = []

        try:
            for _ in range(2):
                with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp_file:
                    zip_path = Path(tmp_file.name)
                    zip_paths.append(zip_path)
                with zipfile.ZipFile(zip_path, "w") as archive:
                    archive.writestr("images/page-1.png", b"fake-image")
                    archive.writestr(
                        "content_list_v2.json",
                        json.dumps(
                            [
                                [
                                    {
                                        "type": "image",
                                        "bbox": [0, 0, 640, 320],
                                        "content": {
                                            "image_source": {"path": "images/page-1.png"},
                                            "image_caption": [{"content": "第一页图片"}],
                                            "image_footnote": [],
                                        },
                                    }
                                ]
                            ]
                        ),
                    )

            task_result = MinerUTaskResult(
                source="/tmp/demo.pdf",
                mode="local-file",
                data_id="doc-1",
                markdown="![第一页图片](images/page-1.png)",
                full_zip_url="https://mineru.example/result.zip",
            )

            uploaded_paths: list[Path] = []

            def fake_upload(path: Path, object_key: str) -> str:
                uploaded_paths.append(Path(path))
                self.assertTrue(Path(path).exists())
                self.assertTrue(object_key.endswith("-page-1.png"))
                return "https://oss.example.com/page-1.png"

            with (
                patch("app.services.mineru_image_service.parse_document") as parse_document,
                patch("app.services.mineru_image_service._download_result_zip", side_effect=zip_paths),
                patch("app.services.mineru_image_service.upload_file", side_effect=fake_upload),
            ):
                result = upload_image_assets_from_task_result(task_result)

            parse_document.assert_not_called()
            self.assertEqual(len(uploaded_paths), 1)
            self.assertEqual(result.full_zip_url, "https://mineru.example/result.zip")
            self.assertEqual(result.uploaded_assets[0].relative_path, "images/page-1.png")
            self.assertEqual(result.uploaded_assets[0].public_url, "https://oss.example.com/page-1.png")
            self.assertEqual(result.uploaded_assets[0].caption, "第一页图片")
        finally:
            for zip_path in zip_paths:
                zip_path.unlink(missing_ok=True)

    def test_upload_images_falls_back_to_image_files_when_content_list_has_no_image_items(self) -> None:
        zip_paths: list[Path] = []

        try:
            for _ in range(2):
                with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp_file:
                    zip_path = Path(tmp_file.name)
                    zip_paths.append(zip_path)
                with zipfile.ZipFile(zip_path, "w") as archive:
                    archive.writestr("images/hash-a.jpg", b"fake-image-a")
                    archive.writestr("images/hash-b.jpg", b"fake-image-b")
                    archive.writestr("content_list_v2.json", json.dumps([[{"type": "text"}]]))

            task_result = MinerUTaskResult(
                source="/tmp/demo.pdf",
                mode="local-file",
                data_id="doc-1",
                markdown="![](images/hash-a.jpg)\n![](images/hash-b.jpg)",
                full_zip_url="https://mineru.example/result.zip",
            )

            with (
                patch("app.services.mineru_image_service.parse_document") as parse_document,
                patch("app.services.mineru_image_service._download_result_zip", side_effect=zip_paths),
                patch(
                    "app.services.mineru_image_service.upload_file",
                    side_effect=[
                        "https://oss.example.com/hash-a.jpg",
                        "https://oss.example.com/hash-b.jpg",
                    ],
                ),
            ):
                result = upload_image_assets_from_task_result(task_result)

            parse_document.assert_not_called()
            self.assertEqual([asset.relative_path for asset in result.uploaded_assets], [
                "images/hash-a.jpg",
                "images/hash-b.jpg",
            ])
            self.assertEqual([asset.caption for asset in result.uploaded_assets], [None, None])
        finally:
            for zip_path in zip_paths:
                zip_path.unlink(missing_ok=True)

    def test_upload_images_reads_prefixed_content_list_v2(self) -> None:
        zip_paths: list[Path] = []

        try:
            for _ in range(2):
                with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp_file:
                    zip_path = Path(tmp_file.name)
                    zip_paths.append(zip_path)
                with zipfile.ZipFile(zip_path, "w") as archive:
                    archive.writestr("images/page-1.jpg", b"fake-image")
                    archive.writestr(
                        "abc123_content_list_v2.json",
                        json.dumps(
                            [
                                [
                                    {
                                        "type": "image",
                                        "content": {
                                            "image_source": {"path": "images/page-1.jpg"},
                                            "image_caption": [{"content": "带前缀的图片"}],
                                        },
                                    }
                                ]
                            ]
                        ),
                    )

            task_result = MinerUTaskResult(
                source="/tmp/demo.pdf",
                mode="local-file",
                data_id="doc-1",
                markdown="![带前缀的图片](images/page-1.jpg)",
                full_zip_url="https://mineru.example/result.zip",
            )

            with (
                patch("app.services.mineru_image_service.parse_document") as parse_document,
                patch("app.services.mineru_image_service._download_result_zip", side_effect=zip_paths),
                patch("app.services.mineru_image_service.upload_file", return_value="https://oss.example.com/page-1.jpg"),
            ):
                result = upload_image_assets_from_task_result(task_result)

            parse_document.assert_not_called()
            self.assertEqual(result.uploaded_assets[0].relative_path, "images/page-1.jpg")
            self.assertEqual(result.uploaded_assets[0].caption, "带前缀的图片")
        finally:
            for zip_path in zip_paths:
                zip_path.unlink(missing_ok=True)

    def test_upload_images_appends_unlisted_zip_images_and_rewrites_all(self) -> None:
        zip_paths: list[Path] = []
        try:
            for _ in range(2):
                with tempfile.NamedTemporaryFile(suffix=".zip", delete=False) as tmp_file:
                    zip_path = Path(tmp_file.name)
                    zip_paths.append(zip_path)
                with zipfile.ZipFile(zip_path, "w") as archive:
                    for idx in range(1, 6):
                        archive.writestr(f"images/fig-{idx}.jpg", f"img-{idx}".encode())
                    archive.writestr(
                        "content_list_v2.json",
                        json.dumps(
                            [
                                [
                                    {
                                        "type": "image",
                                        "content": {
                                            "image_source": {"path": "images/fig-1.jpg"},
                                            "image_caption": [{"content": "图 1"}],
                                        },
                                    },
                                    {
                                        "type": "figure",
                                        "nested": {
                                            "content": {
                                                "image_source": {"path": "images/fig-2.jpg"},
                                            }
                                        },
                                    },
                                ]
                            ]
                        ),
                    )

            task_result = MinerUTaskResult(
                source="/tmp/paper.pdf",
                mode="local-file",
                data_id="doc-5",
                markdown="\n".join(f"![](images/fig-{idx}.jpg)" for idx in range(1, 6)),
                full_zip_url="https://mineru.example/result.zip",
            )

            def fake_upload(_path: Path, object_key: str) -> str:
                return f"https://oss.example.com/{Path(object_key).name}"

            with (
                patch("app.services.mineru_image_service.parse_document") as parse_document,
                patch("app.services.mineru_image_service._download_result_zip", side_effect=zip_paths),
                patch("app.services.mineru_image_service.upload_file", side_effect=fake_upload),
            ):
                result = upload_image_assets_from_task_result(task_result)

            parse_document.assert_not_called()
            self.assertEqual(
                [asset.relative_path for asset in result.uploaded_assets],
                [f"images/fig-{idx}.jpg" for idx in range(1, 6)],
            )
            rewritten = rewrite_markdown_image_urls(task_result.markdown, result.uploaded_assets)
            self.assertNotIn("images/fig-", rewritten)
            self.assertEqual(rewritten.count("https://oss.example.com/"), 5)
        finally:
            for zip_path in zip_paths:
                zip_path.unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
