"""Fake slow kernel: streams long enough for the UI to switch conversations."""

from __future__ import annotations

import json
import sys
import time


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), flush=True)


def main() -> int:
    emit({"event": "run_start", "session": "ui-slow-session"})
    for index in range(1, 31):
        emit({"event": "model_delta", "text": f"chunk-{index:02d} "})
        time.sleep(0.12)
    final = " ".join(f"chunk-{index:02d}" for index in range(1, 31))
    emit({"event": "result", "ok": True, "final_text": final, "steps": 1, "duration_s": 4.0})
    emit({"event": "run_end", "ok": True, "steps": 1, "duration_s": 4.0})
    return 0


if __name__ == "__main__":
    sys.exit(main())
