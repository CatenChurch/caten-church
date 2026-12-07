"""用 Python 版（caten-church-agent-plugins 的 plugin）檢查一份 assignment.json，給 make-golden.mjs 產生標準答案。

  PLUGIN_DIR=<plugin 資料夾> uv run --project <plugin 資料夾> python scripts/py_report.py solve|check 設定.yaml assignment.json
solve：跟 `solve` 排完後的報告一樣（格子照排班的方式算）；check：跟 `check` 指令一樣。
"""
import importlib
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, os.environ["PLUGIN_DIR"])
sys.stdout.reconfigure(encoding="utf-8", newline="\n")
import datetime as dt  # noqa: E402

# plugin 改名前 Python 套件叫 roster，改名後叫 service_schedule
PKG = "service_schedule" if (Path(os.environ["PLUGIN_DIR"]) / "service_schedule").is_dir() else "roster"
C = importlib.import_module(f"{PKG}.config")
_cells = importlib.import_module(f"{PKG}.cells")
build_cells, cells_for_check = _cells.build_cells, _cells.cells_for_check
report = importlib.import_module(f"{PKG}.check").report

mode, cfg_path, a_path = sys.argv[1:4]
cfg = C.load(cfg_path)
services = C.build_services(cfg, None)
for s in services:
    if not s.extra:
        s.tags = list(cfg.events.get(s.date, []))
rows = json.loads(Path(a_path).read_text(encoding="utf-8"))
table = {}
for row in rows:
    d = dt.date.fromisoformat(row["date"])
    for k, v in row.items():
        if k in ("date", "label", "name", "tags") or not v:
            continue
        table[(d, k)] = list(v)
if mode == "solve":
    solve_roles = {r for r, x in cfg.roles.items() if not x.input}
    cells, warnings = build_cells(cfg, services, dict(cfg.fixed))
    cells = {k: c for k, c in cells.items() if k[1] in solve_roles or c.locked is not None}
    for x in cfg.extra_services:
        for role in x.get("need_input", []):
            if (x["date"], role) not in cfg.fixed:
                warnings.append(f"{x['date'].month}/{x['date'].day} {x.get('name', '')}還沒有{role}，請提供")
    by = {(s.date, r): (s.idx, r) for s in services for r in s.roles}
    assignment = {by[k]: v for k, v in table.items() if k in by and by[k] in cells}
    for k in cells:
        assignment.setdefault(k, [])
else:
    cells, assignment, warnings = cells_for_check(cfg, services, table)
text, ok = report(cfg, services, cells, assignment, warnings)
sys.stdout.write(text)
