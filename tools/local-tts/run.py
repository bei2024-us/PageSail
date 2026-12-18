"""Run the service using a standalone environment file (Python 3.10+)."""
import argparse
import os
import re
import sys
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--config", type=Path, required=True)
args = parser.parse_args()
config = args.config.resolve()
for line in config.read_text(encoding="utf-8-sig").splitlines():
    if not line.strip() or line.lstrip().startswith("#"):
        continue
    key, sep, value = line.partition("=")
    if not sep or not re.fullmatch(r"[A-Z][A-Z_0-9]*", key):
        parser.error("Invalid configuration line")
    os.environ.setdefault(key, value.strip())
os.chdir(config.parent)
if not os.environ.get("TTS_ACCESS_DB"):
    parser.error("Standalone deployments require TTS_ACCESS_DB")
from service import main, ProviderError

sys.argv = [sys.argv[0], "--port", os.environ.get("TTS_PORT", "8765")]
if os.environ.get("TTS_PROVIDER", "cloud") == "mock":
    sys.argv.append("--mock")
try:
    main()
except KeyboardInterrupt:
    pass
except (ProviderError, ValueError, OSError, ImportError) as error:
    sys.exit(str(error))
