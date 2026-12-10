"""UI 冒烟专用假内核：只发宿主事件，不跑模型。

它守的是 P1 的两条真实往返：
1. `checklist` 事件能把执行清单推到面板；
2. `question_request` 能暂停本轮，宿主 `answer_question` 回到 stdin 后才继续。

答案会写到工作区的 `.ui-probe-answer.json`，由冒烟脚本核对，避免 UI 只“看起来能点”。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), flush=True)


def checklist(done: bool) -> dict:
    return {
        "goal": "验证清单与询问组件",
        "revision": 2 if done else 1,
        "done": 1 if done else 0,
        "total": 2,
        "items": [
            {
                "id": "c1",
                "title": "推送清单快照",
                "status": "done" if done else "active",
                "acceptance": "面板显示 0/2 或 1/2",
                "evidence": "checklist 事件已送达" if done else "",
            },
            {
                "id": "c2",
                "title": "等待用户选择方案",
                "status": "done" if done else "pending",
                "acceptance": "回答回到内核后继续",
            },
        ],
    }


def main() -> int:
    emit({"event": "run_start", "session": "ui-probe-session", "checklist": checklist(False)})
    emit(
        {
            "event": "tool_call",
            "step": 1,
            "call": {
                "id": "probe-1",
                "name": "checklist_create",
                "arguments": {"goal": "验证清单与询问组件", "items": [{"title": "推送清单快照"}]},
            },
        }
    )
    emit(
        {
            "event": "tool_result",
            "step": 1,
            "call": {"id": "probe-1", "name": "checklist_create", "arguments": {}},
            "result": {"ok": True, "content": "清单已建立", "error": None, "error_kind": None, "meta": {}},
        }
    )
    emit(
        {
            "event": "tool_call",
            "step": 2,
            "call": {
                "id": "probe-ask-1",
                "name": "ask_user",
                "arguments": {
                    "question": "用哪个方案继续？",
                    "context": "这是一次轮内暂停，回答后同一轮继续，不会另起一条用户消息。",
                    "options": [
                        {"label": "方案 A", "description": "先写清单"},
                        {"label": "方案 B", "description": "先验证询问"},
                    ],
                    "allow_free_text": True,
                },
            },
        }
    )
    emit(
        {
            "event": "question_request",
            "id": "q-1",
            "question": "用哪个方案继续？",
            "context": "这是一次轮内暂停，回答后同一轮继续，不会另起一条用户消息。",
            "options": [
                {"label": "方案 A", "description": "先写清单"},
                {"label": "方案 B", "description": "先验证询问"},
            ],
            "allow_free_text": True,
        }
    )
    answer = None
    for line in sys.stdin:
        try:
            command = json.loads(line)
        except (TypeError, ValueError):
            continue
        if isinstance(command, dict) and command.get("command") == "answer_question":
            answer = command
            break
    if not answer:
        emit({"event": "error", "message": "宿主没有把回答送回内核"})
        return 1
    Path(".ui-probe-answer.json").write_text(json.dumps(answer, ensure_ascii=False), encoding="utf-8")
    emit(
        {
            "event": "tool_result",
            "step": 2,
            "call": {"id": "probe-ask-1", "name": "ask_user", "arguments": {}},
            "result": {
                "ok": True,
                "content": str(answer.get("answer") or ""),
                "error": None,
                "error_kind": None,
                "meta": {},
            },
        }
    )
    emit({"event": "checklist", "checklist": checklist(True)})
    emit({"event": "model_delta", "text": "已收到选择，继续完成剩余步骤。"})
    final = f"收到回答：{answer.get('answer') or '（空）'}。清单已收口。"
    emit({"event": "run_end", "ok": True, "steps": 2, "duration_s": 1.2, "checklist": checklist(True)})
    emit(
        {
            "event": "result",
            "ok": True,
            "final_text": final,
            "steps": 2,
            "duration_s": 1.2,
            "session": "ui-probe-session",
            "checklist": checklist(True),
        }
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
