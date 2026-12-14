#!/usr/bin/env python
"""Fail when a backend route has neither a frontend caller nor a named external caller.

Why: an endpoint nobody calls is dead code that agents and people read as if it were live
(a cleanup removed more than a dozen of them). This guard keeps new ones from piling up silently.

How (static, stdlib only, Python 3.9+):
  1. Collect every route: the `@<router>.<verb>("path")` decorators in backend/routers/*.py (router prefix from
     `APIRouter(prefix=...)`, a string literal or a string constant of backend/config/constants.py) and the
     `@app.<verb>("path")` ones in backend/main.py.
  2. A route is covered when its path (path parameters become "any template placeholder") appears in a
     .ts/.tsx file under frontend/src, or when it is listed in EXTERNAL_CALLERS below with who calls it.
  3. Print the uncovered routes and the stale EXTERNAL_CALLERS entries; exit 1 if there is any, else exit 0.

Run from anywhere:  python scripts/check_api_surface.py
Adding an endpoint nothing in the frontend calls (probe, script, other service): add it to EXTERNAL_CALLERS with
the caller. The check is by path, not by HTTP method.
"""
from __future__ import annotations

import ast
import re
import sys
from pathlib import Path
from typing import Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
BACKEND = REPO_ROOT / "backend"
FRONTEND_SRC = REPO_ROOT / "frontend" / "src"
HTTP_VERBS = ("get", "post", "put", "patch", "delete", "head", "options")

# Routes the frontend does not call, with who does (path as declared, `{param}` kept).
# Keep every entry true: the script fails on an entry whose route no longer exists.
# A value starting with NO_CALLER_FOUND marks a route nobody was found to call: it is printed as a removal
# candidate and does not fail the check (a human decides: delete it, or name the caller).
NO_CALLER_FOUND = "NO CALLER FOUND"
EXTERNAL_CALLERS: Dict[str, str] = {
    "/api/healthz": "production supervisor health probe (outside the repo); middleware/session.py skips the session for it",
    "/api/queue/status": "scripts/loadtest (payloads.py, run.py) and the manual checks in deploy/README.md",
    "/api/study/snapshots/known": "backend/scripts/smoke_study_log.py",
    "/api/pyroomacoustics/run-simulation-geometry": "scripts/loadtest/scenarios.py",
    # Share view (anonymous): the paths are built from SHARE_VIEW.PUBLIC_API_PREFIX or returned by the backend.
    "/api/public/share/{share_id}": "share view: frontend/src/services/api.ts (loadSharedSoundscape, SHARE_VIEW.PUBLIC_API_PREFIX)",
    "/api/public/share/{share_id}/results/{simulation_id}": "share view: services/api.ts publicShareUrl('results/...')",
    "/api/public/share/{share_id}/materials": "share view: services/api.ts publicShareUrl('materials')",
    "/api/public/share/{share_id}/audio/{filename}": "share view: audio_base_url returned by GET /api/public/share/{share_id}",
    "/api/public/share/{share_id}/ir/{filename}": "share view: ir_base_url returned by GET /api/public/share/{share_id}",
    "/api/speckle/soundscape/{model_id}/share/regenerate": "frontend/src/services/api.ts shareLinkRequest(modelId, '/regenerate')",
    # Local models: the frontend client arrives with step S2.2 (docs/plans/2026-12-14-local-models.md), which
    # removes these entries.
    "/api/projects": "S2.2 client",
    "/api/projects/{project_id}": "S2.2 client",
    "/api/projects/{project_id}/model": "S2.2 client",
    "/api/projects/{project_id}/model/meshes": "S2.2 client",
    "/api/projects/{project_id}/model/versions": "S2.2 client",
    "/api/projects/{project_id}/model/versions/{version}": "S2.2 client",
    "/api/projects/{project_id}/model/versions/{version}/restore": "S2.2 client",
    "/api/projects/{project_id}/events": "S2.2 client",
    "/api/uploads": "S2.2 client",
    "/api/uploads/{upload_id}": "S2.2 client",
    "/api/uploads/{upload_id}/parts/{n}": "S2.2 client",
    "/api/uploads/{upload_id}/complete": "S2.2 client",
    "/api/storage": "S2.2 client",
    "/api/storage/free": "S2.2 client",
    # Not in the approved cleanup list, and no caller in frontend/src, scripts/ or deploy/ on 2026-12-04.
    "/api/sample-audio": NO_CALLER_FOUND + ": the frontend loads /samples/<file> from its own public folder",
    "/api/speckle/models/{model_id}/latest": NO_CALLER_FOUND + ": only a type comment in frontend/src/types/speckle-models.ts",
    "/api/upload": NO_CALLER_FOUND + ": the frontend uses /api/upload/prepare and /api/upload/finalize (direct browser upload)",
}


class Route:
    def __init__(self, method: str, path: str, where: str) -> None:
        self.method = method
        self.path = path
        self.where = where


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8-sig")


def _string_constants(path: Path) -> Dict[str, str]:
    """Top-level NAME = "literal" assignments of a module (to resolve prefix=SOME_CONSTANT)."""
    out: Dict[str, str] = {}

    def value_of(node: ast.AST) -> Optional[str]:
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        if isinstance(node, ast.JoinedStr):  # f"{OTHER_CONSTANT}/share"
            parts = []
            for piece in node.values:
                if isinstance(piece, ast.FormattedValue) and isinstance(piece.value, ast.Name) and piece.value.id in out:
                    parts.append(out[piece.value.id])
                elif isinstance(piece, ast.Constant) and isinstance(piece.value, str):
                    parts.append(piece.value)
                else:
                    return None
            return "".join(parts)
        return None

    for node in ast.parse(_read(path)).body:
        if isinstance(node, ast.Assign):
            value = value_of(node.value)
            if value is not None:
                for target in node.targets:
                    if isinstance(target, ast.Name):
                        out[target.id] = value
    return out


def _literal(node: Optional[ast.AST], consts: Dict[str, str]) -> Optional[str]:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name):
        return consts.get(node.id)
    return None


def collect_routes(py_file: Path, consts: Dict[str, str]) -> List[Route]:
    tree = ast.parse(_read(py_file))
    prefixes: Dict[str, str] = {}
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Assign)
            and isinstance(node.value, ast.Call)
            and isinstance(node.value.func, ast.Name)
            and node.value.func.id == "APIRouter"
        ):
            prefix = ""
            for kw in node.value.keywords:
                if kw.arg == "prefix":
                    resolved = _literal(kw.value, consts)
                    if resolved is None:
                        raise SystemExit("%s:%d: APIRouter prefix is not a string literal or a constants.py string" % (py_file, node.lineno))
                    prefix = resolved
            for target in node.targets:
                if isinstance(target, ast.Name):
                    prefixes[target.id] = prefix
    if py_file.name == "main.py":
        prefixes["app"] = ""
    routes: List[Route] = []
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for dec in node.decorator_list:
            if not (isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute) and dec.func.attr in HTTP_VERBS):
                continue
            owner = dec.func.value
            if not (isinstance(owner, ast.Name) and owner.id in prefixes):
                continue
            sub = _literal(dec.args[0], consts) if dec.args else None
            if sub is None:
                for kw in dec.keywords:
                    if kw.arg == "path":
                        sub = _literal(kw.value, consts)
            if sub is None:
                raise SystemExit("%s:%d: route path is not a string literal" % (py_file, dec.lineno))
            routes.append(Route(dec.func.attr.upper(), prefixes[owner.id] + sub, "%s:%d" % (py_file.relative_to(REPO_ROOT).as_posix(), dec.lineno)))
    return routes


# A template placeholder `${...}` (one level of nested braces) or a string concatenation `' + id + '`.
_GAP = r"(?:\$\{(?:[^{}]|\{[^{}]*\})*\}|['\"`]\s*\+[^'\"`]*?(?:\+\s*['\"`])?)"
# What may follow the last literal chunk: the string ends, a query string starts, or a placeholder follows.
_END = r"(?=['\"`?#$]|\s|$)"


# A path parameter may also be spelled out as a literal segment (`.../get-result-file/${id}/wav`).
_PARAM = r"(?:" + _GAP + r"|[\w.\-]+)"


def frontend_pattern(path: str) -> "re.Pattern[str]":
    chunks = re.split(r"\{[^}]+\}", path)
    body = _PARAM.join(re.escape(c) for c in chunks)
    return re.compile(body + (_END if chunks[-1] else ""))


def load_frontend_text() -> List[Tuple[str, str]]:
    files = sorted(list(FRONTEND_SRC.rglob("*.ts")) + list(FRONTEND_SRC.rglob("*.tsx")))
    return [(f.relative_to(REPO_ROOT).as_posix(), _read(f)) for f in files]


def main() -> int:
    consts = _string_constants(BACKEND / "config" / "constants.py")
    routes: List[Route] = []
    for py in sorted((BACKEND / "routers").glob("*.py")) + [BACKEND / "main.py"]:
        routes.extend(collect_routes(py, consts))
    sources = load_frontend_text()
    if not sources:
        print("No .ts/.tsx files under %s: run from a full checkout." % FRONTEND_SRC)
        return 2

    all_paths = {r.path for r in routes}
    uncovered: List[Route] = []
    for route in routes:
        if route.path in EXTERNAL_CALLERS:
            continue
        pat = frontend_pattern(route.path)
        if not any(pat.search(text) for _, text in sources):
            uncovered.append(route)

    stale = sorted(p for p in EXTERNAL_CALLERS if p not in all_paths)
    candidates = sorted(p for p, who in EXTERNAL_CALLERS.items() if who.startswith(NO_CALLER_FOUND) and p in all_paths)
    status = 0
    if uncovered:
        status = 1
        print("Routes with no frontend caller and no EXTERNAL_CALLERS entry (%d):" % len(uncovered))
        for r in sorted(uncovered, key=lambda r: (r.path, r.method)):
            print("  %-6s %s    (%s)" % (r.method, r.path, r.where))
        print("Delete the route, or add its path to EXTERNAL_CALLERS in scripts/check_api_surface.py with who calls it.")
    if stale:
        status = 1
        print("EXTERNAL_CALLERS entries whose route no longer exists (%d):" % len(stale))
        for p in stale:
            print("  %s" % p)
    if candidates:
        print("Removal candidates (route kept, no caller found, listed in EXTERNAL_CALLERS):")
        for p in candidates:
            print("  %s -- %s" % (p, EXTERNAL_CALLERS[p]))
    if status == 0:
        print("API surface OK: %d routes, %d with an external caller only." % (len(routes), len([r for r in routes if r.path in EXTERNAL_CALLERS])))
    return status


if __name__ == "__main__":
    sys.exit(main())
