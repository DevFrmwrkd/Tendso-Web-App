#!/usr/bin/env python3
"""
push_to_convex.py - POST the validated result to the Convex callback endpoint.

Reads credentials from the environment (injected by Hyperagent credential injection):
  CONVEX_CALLBACK_URL     e.g. https://<deployment>.convex.site/hyperagent-callback
  TENDSO_CALLBACK_SECRET  shared secret, sent as the X-Tendso-Secret header

Usage:
  push_to_convex.py --result work/result.json [--image-files work/image-files.json] [--unavailable-images N]

Uploads generated files directly. URL-only payloads remain supported.
Exits 0 for a confirmed import or a legacy URL queue receipt, 1 otherwise.
"""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

HTTP_TIMEOUT = 120
IMAGE_TIMEOUT = 10
MAX_IMAGE_BYTES = 16 * 1024 * 1024
IMAGE_SLOT = re.compile(r"(?:enhanced_)?(?:headshot|interior_[12]|exterior|product_[12]|hero|portrait|gallery_[0-9]+)(?:_v[0-9]+)?")


class CallbackRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Keep the callback secret and uploaded files scoped to the configured endpoint.
        return None


def image_type(prefix):
    if len(prefix) >= 24 and prefix.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "png"
    if len(prefix) >= 4 and prefix.startswith(b"\xff\xd8"):
        return "image/jpeg", "jpg"
    if len(prefix) >= 30 and prefix.startswith(b"RIFF") and prefix[8:12] == b"WEBP":
        return "image/webp", "webp"
    return None


def image_download_error(url):
    try:
        parsed = urllib.parse.urlsplit(url) if isinstance(url, str) else None
        if not parsed or parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username is not None:
            return "expected an absolute download URL without credentials"
        request = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(request, timeout=IMAGE_TIMEOUT) as response:
            content_type = response.headers.get_content_type() if "Content-Type" in response.headers else None
            prefix = response.read(32)
    except urllib.error.HTTPError as error:
        return f"download returned HTTP {error.code}"
    except (OSError, ValueError, http.client.HTTPException):
        return "could not download without credentials"

    if not prefix:
        return "download returned an empty body"
    if content_type and not content_type.startswith("image/") and content_type != "application/octet-stream":
        return "download did not return image content"
    # Match the raster formats accepted by Convex. A temporary download may use a generic content type.
    if not image_type(prefix):
        return "download did not contain a supported image"
    return None


def verify_images(images):
    if not isinstance(images, dict):
        raise ValueError("images must be a map of placement keys to download URLs.")
    problems = [f"{slot}: {reason}" for slot, url in images.items() if (reason := image_download_error(url))]
    if problems:
        raise ValueError(
            f"{', '.join(problems)}. Export fresh temporary download URLs for those renders and try again."
        )


def encode_file_delivery(result, image_files, unavailable_count):
    """Encode the generation tool's downloaded files using their actual media types."""
    if not isinstance(image_files, dict) or not image_files or len(image_files) + unavailable_count > 12:
        raise ValueError("Expected a map of generated file paths within the 12-photo limit.")
    if result.get("images"):
        raise ValueError("Use either generated files or image URLs for a result.")

    boundary = uuid.uuid4().hex
    body = bytearray()
    body.extend(f'--{boundary}\r\nContent-Disposition: form-data; name="result"\r\n\r\n'.encode())
    body.extend(json.dumps(result).encode("utf-8"))
    body.extend(b"\r\n")
    remaining = MAX_IMAGE_BYTES
    for slot, path in image_files.items():
        if not IMAGE_SLOT.fullmatch(slot) or not isinstance(path, str):
            raise ValueError("Expected an image slot and a generated file path.")
        file = Path(path)
        if not file.is_file():
            raise ValueError(f"{slot}: generated file was not found.")
        with file.open("rb") as stream:
            data = stream.read(remaining + 1)
        if len(data) > remaining:
            raise ValueError("Generated files exceed the 16 MiB upload limit.")
        kind = image_type(data[:32])
        if not kind:
            raise ValueError(f"{slot}: generated file is not a JPEG, PNG, or WebP image.")
        mime, extension = kind
        body.extend((f'--{boundary}\r\nContent-Disposition: form-data; name="{slot}"; '
                     f'filename="{slot}.{extension}"\r\nContent-Type: {mime}\r\n\r\n').encode())
        body.extend(data)
        body.extend(b"\r\n")
        remaining -= len(data)
    body.extend(f"--{boundary}--\r\n".encode())
    return bytes(body), f"multipart/form-data; boundary={boundary}"


def report_receipt(receipt, expected_count, *, require_import_receipt=False):
    if not isinstance(receipt, dict):
        raise ValueError("Convex did not return an import receipt.")
    status = receipt.get("status")
    success = receipt.get("success") is True
    if success and status in (None, "queued"):
        if require_import_receipt:
            raise ValueError("Convex queued the file upload without confirming the image import.")
        print("Convex queued the result. Image import is unconfirmed.")
        return 0
    counts = receipt.get("imageImport")
    if status in ("imported", "image_import_partial", "image_import_failed") and isinstance(counts, dict):
        imported, requested = counts.get("imported"), counts.get("requested")
        if type(imported) is int and type(requested) is int and 0 <= imported <= requested == expected_count:
            print(f"Convex imported {imported}/{requested} enhanced images ({status}).")
            return 0 if success and status == "imported" and imported == requested else 1
    if status == "ignored":
        raise ValueError("Convex ignored this result. Check the submission before retrying.")
    raise ValueError("Convex did not confirm the image import.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--result", required=True)
    ap.add_argument("--image-files", help="map from image slots to files fetched from generated artifacts")
    ap.add_argument("--unavailable-images", type=int, default=0,
                    help="number of renders whose download URLs could not be recovered")
    args = ap.parse_args()
    if args.unavailable_images < 0:
        ap.error("--unavailable-images cannot be negative")

    url = os.environ.get("CONVEX_CALLBACK_URL")
    secret = os.environ.get("TENDSO_CALLBACK_SECRET")
    if not url:
        print("ERROR: CONVEX_CALLBACK_URL is not set.", file=sys.stderr)
        sys.exit(1)
    if not secret:
        print("ERROR: TENDSO_CALLBACK_SECRET is not set.", file=sys.stderr)
        sys.exit(1)

    try:
        with open(args.result, encoding="utf-8") as f:
            result = json.load(f)
        if not isinstance(result, dict):
            raise ValueError("result must be a JSON object.")
        result["confirmImageImport"] = True
        result["unavailableImageCount"] = args.unavailable_images
        if args.image_files:
            with open(args.image_files, encoding="utf-8") as f:
                image_files = json.load(f)
            body, content_type = encode_file_delivery(result, image_files, args.unavailable_images)
            image_count = len(image_files)
        else:
            images = result.get("images", {})
            verify_images(images)
            body = json.dumps(result).encode("utf-8")
            content_type = "application/json"
            image_count = len(images)
    except (OSError, ValueError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": content_type,
            "X-Tendso-Secret": secret,
            "User-Agent": "tendso-studio/1.0",
        },
    )
    try:
        callback_opener = urllib.request.build_opener(CallbackRedirectHandler())
        with callback_opener.open(req, timeout=HTTP_TIMEOUT) as r:
            receipt = json.load(r)
        return report_receipt(receipt, image_count + args.unavailable_images, require_import_receipt=bool(args.image_files))
    except urllib.error.HTTPError as e:
        print(f"ERROR: Convex callback returned HTTP {e.code}.", file=sys.stderr)
    except (OSError, ValueError, http.client.HTTPException) as e:
        print(f"ERROR: callback failed: {e}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
