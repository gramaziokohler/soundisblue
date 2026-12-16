"""Move shared scenes of the old app (Speckle models, workspaces) into projects of the model store; the old share
URL /share/<id> then opens the project. One-time, before or at the production switch.

Needs the export of each share (scripts/export_shared_scenes.py on branch chore/share-export-speckle, made while
Speckle was reachable). Reads <data-dir>/app.db (old tables model_shares, workspaces, users), the old scene folder
<data-dir>/soundscapes/<workspace>/<model>/ and the export, never changing them; writes the project under
<data-dir>/projects/<space>/<project>/ and its rows into <data-dir>/app.db. A link that opens a project already is
skipped, so running it again changes nothing. Logic and the rules: backend/services/shared_scene_import.py.
The summary groups fields by pattern: "iteration_links.*.entityNodeId" counts that field over every sound.

A model with block instances is skipped: the export does not place the copies. Upload its .3dm into a project of
the link's owner instead, then relink: --project puts the scene, its files and the link into that project, its ids
reaching the uploaded objects through their Rhino GUIDs and every copy of a hidden block member.

Run from the repo root with the backend interpreter:
    python scripts/import_shared_scene.py --all [--dry-run] [--allow-blocks]
    python scripts/import_shared_scene.py --share <id> [--space <space id>] [--dry-run] [--allow-blocks]
      [--data-dir backend/data] [--export-dir <data-dir>/share_export]
    python scripts/import_shared_scene.py --share <id> --project <project id> [--space <space id>]
      [--source <uploaded .3dm>] [--replace-scene] [--dry-run]
"""

import argparse
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND))

from config.constants import APP_DB_PATH, PROJECTS_DATA_DIR, SHARE_EXPORT_DIRNAME  # noqa: E402
from services import paths  # noqa: E402
from services.metadata_store import MetadataStore  # noqa: E402
from services.model_store import ModelStore  # noqa: E402
from services.shared_scene_import import (  # noqa: E402
    describe,
    exported_share_ids,
    import_shared_scene,
    relink_shared_scene,
)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    which = parser.add_mutually_exclusive_group(required=True)
    which.add_argument("--share", help="move this share id")
    which.add_argument("--all", action="store_true", help="move every exported share")
    parser.add_argument("--data-dir", type=Path, default=Path(APP_DB_PATH).parent,
                        help="folder with app.db, soundscapes/ and projects/ (default: backend/data)")
    parser.add_argument("--export-dir", type=Path, help=f"exports (default: <data-dir>/{SHARE_EXPORT_DIRNAME})")
    parser.add_argument("--space", help="space id of the user who gets the project, when the owner is not found "
                                        "(with --share only)")
    parser.add_argument("--dry-run", action="store_true", help="convert and report; write nothing")
    parser.add_argument("--allow-blocks", action="store_true",
                        help="convert a model with block instances from the export all the same (copies are lost)")
    parser.add_argument("--project", help="relink: the project (of the link's owner) holding the uploaded model")
    parser.add_argument("--source", type=Path, help="relink: the uploaded .3dm, when the project keeps no copy")
    parser.add_argument("--replace-scene", action="store_true",
                        help="relink: replace a saved scene of the project that has sounds, listeners or simulations")
    args = parser.parse_args(argv)
    if args.space and not args.share:
        parser.error("--space goes with --share")
    if args.project and not args.share:
        parser.error("--project goes with --share")
    if (args.source or args.replace_scene) and not args.project:
        parser.error("--source and --replace-scene go with --project")
    if args.project and args.allow_blocks:
        parser.error("--allow-blocks is for the conversion from the export, not for --project")

    data_dir = args.data_dir.resolve()
    export_dir = (args.export_dir or data_dir / SHARE_EXPORT_DIRNAME).resolve()
    db_path = data_dir / Path(APP_DB_PATH).name
    if not db_path.is_file():
        parser.error(f"{db_path} does not exist")
    paths.PROJECTS_DATA_DIR = str(data_dir / Path(PROJECTS_DATA_DIR).name)

    metadata = MetadataStore(str(db_path))
    metadata.init_db()
    store = ModelStore(metadata)  # a new project has one revision: nothing to retire, no job to ask about
    share_ids = [args.share] if args.share else exported_share_ids(export_dir)
    print(f"{len(share_ids)} share(s) from {export_dir}" + (" (dry run)" if args.dry_run else ""))
    failed = 0
    try:
        for share_id in share_ids:
            if args.project:
                report = relink_shared_scene(
                    metadata, store, share_id=share_id, export_dir=export_dir, data_dir=data_dir,
                    project_id=args.project, space_id=args.space, source=args.source,
                    replace_scene=args.replace_scene, dry_run=args.dry_run)
            else:
                report = import_shared_scene(metadata, store, share_id=share_id, export_dir=export_dir,
                                             data_dir=data_dir, space_id=args.space, dry_run=args.dry_run,
                                             allow_blocks=args.allow_blocks)
            failed += report.status == "failed"
            print(describe(report))
    finally:
        metadata.close()
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
