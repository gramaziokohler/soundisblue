# Glossary: product term → where it lives

Start here when a request uses one of these words: open the file, find the symbol, then follow imports.
`scripts/check_doc_paths.py` fails CI when a file or symbol in this table no longer exists. Per-file map:
`docs/agents/MAP.md`. Add a row when the user uses a term that took a search to resolve (ask first).

| Term | Also called | File | Symbol |
| --- | --- | --- | --- |
| orchestrator (LLM) | agent workflow, Gemini orchestration | `backend/services/llm_service.py` | `async_orchestrate_agent` |
| orchestrate endpoint | — | `backend/routers/generation.py` | `orchestrate` |
| audio orchestrator | playback engine, audio modes | `frontend/src/lib/audio/AudioOrchestrator.ts` | `AudioOrchestrator` |
| auralization | IR convolution, ambisonic IR mode | `frontend/src/lib/audio/modes/AmbisonicIRMode.ts` | `AmbisonicIRMode` |
| binaural decode | Omnitone, FOA decode | `frontend/src/lib/audio/decoders/OmnitoneDecoder.ts` | `OmnitoneDecoder` |
| card flow | wizard, sidebar steps | `frontend/src/store/cardFlowStore.ts` | `useCardFlowStore` |
| sidebar | left panel, sections | `frontend/src/components/layout/Sidebar.tsx` | `Sidebar` |
| soundscape store | sound configs, sound events | `frontend/src/store/soundscapeStore.ts` | `useSoundscapeStore` |
| autosave | 3 s save, save conflict | `frontend/src/lib/project/scene-saver.ts` | `createSceneSaver` |
| save / load soundscape | project scene, soundscape.json, persistence | `backend/routers/project_scene.py` | `save_scene` |
| serializer | saved scene shape | `frontend/src/utils/soundscape-serializer.ts` | — |
| job recovery | in-flight jobs, resume after refresh | `frontend/src/hooks/useJobRecovery.ts` | `useJobRecovery` |
| job store | queue, enqueue, Redis jobs | `backend/services/job_store.py` | `enqueue` |
| job types | queue routing | `backend/config/constants.py` | `JOB_TYPE_QUEUE` |
| workers | gpu / cpu / sa3 / pffdtd roles | `backend/workers/worker_main.py` | — |
| simulation queue order | fair scheduling, position | `backend/services/sim_scheduler.py` | `queue_position` |
| GPU arbiter | SA3 offload, wave GPU budget | `backend/services/gpu_arbiter.py` | `wave_gpu_budget` |
| geometric engine | compas_acoustics, CA engine | `backend/services/compas_acoustics_engine.py` | `simulate_pairs` |
| hybrid simulation | PFFDTD + geometric | `backend/services/hybrid_job.py` | `run_hybrid_simulation` |
| crossover | hybrid split frequency | `backend/utils/hybrid_crossover.py` | `plan_crossover` |
| wave simulation | PFFDTD, FDTD | `backend/services/pffdtd_job.py` | `run_pipeline_job` |
| grid heatmap | grid receivers, grid pair | `backend/services/grid_heatmap_service.py` | `is_grid_pair` |
| receivers | listeners | `frontend/src/store/receiversStore.ts` | `useReceiversStore` |
| sound spheres | source markers in 3D | `frontend/src/lib/three/sound-sphere-manager.ts` | `SoundSphereManager` |
| viewer | Speckle scene, 3D view | `frontend/src/components/scene/SpeckleScene.tsx` | `SpeckleScene` |
| object explorer | tree, isolation, filtering | `frontend/src/components/layout/ObjectExplorer.tsx` | `ObjectExplorer` |
| version impact | model version review | `backend/services/model_version_impact_service.py` | `ModelVersionImpactService` |
| share view | public link, read-only | `frontend/src/app/share/[shareId]/page.tsx` | `SharePage` |
| share filter | what a share exposes | `backend/services/share_filter.py` | `filter_soundscape` |
| edit gate | read-only check | `frontend/src/hooks/useCanEdit.ts` | `useCanEdit` |
| space / session id | identity, private space, former workspace | `backend/middleware/session.py` | `SessionMiddleware` |
| janitor | temp cleanup, 24 h | `backend/utils/file_operations.py` | `janitor_cleanup_temp` |
| DAW | timeline, dock, clips | `frontend/src/components/audio/daw/DAWDock.tsx` | `DAWDock` |
| scene edit chat | edit by prompt | `backend/services/scene_edit_service.py` | `SceneEditService` |
| sound events detection | SED, YAMNet | `backend/services/sed_service.py` | `analyze_audio_file` |
| library search | BBC sounds | `backend/services/bbc_service.py` | `search_sounds` |
| API client | backend calls from the frontend | `frontend/src/services/api.ts` | `fetchWithErrorHandling` |
| bug report | report a problem | `backend/services/bug_report_service.py` | `BugReportService` |
| generation signature | regenerate, settings dirty | `frontend/src/utils/generationSignature.ts` | `captureGenerationSignature` |
| account | login, Clerk, sign in, session cookie | `backend/services/auth_session_service.py` | `AuthSessionService` |
| plan | free / member account, locked features | `backend/services/plan_service.py` | `enforce_access` |
| access policy | which plan may call which route | `backend/config/access_policy.py` | `ROUTE_ACCESS` |
| generation credit | free scene generations, limits | `backend/services/generation_credits.py` | `GenerationCredits` |
| load-test identity | service token, virtual users | `backend/services/access_service.py` | `extract_loadtest_email` |
| project | saved scene + model, `?project=` | `backend/services/project_service.py` | `ProjectService` |
| model store | geometry store, revisions, mesh blobs, commit | `backend/services/model_store.py` | `ModelStore` |
| model format | manifest, SBM1 blob, object ids | `docs/reference/model-format.md` | — |
| model import | upload conversion, file readers | `backend/services/model_import_worker.py` | `run_model_import` |
| custom loader | local model loader, buckets | `frontend/src/lib/model/LocalModelLoader.ts` | `LocalModelLoader` |
| in-place update | model swap, apply revision, camera kept | `frontend/src/lib/model/apply-model-revision.ts` | `applyModelRevision` |
| version | model versions, version menu, make latest | `frontend/src/components/scene/model-version/ModelVersionMenu.tsx` | `ModelVersionMenu` |
| storage limit | 10 GB, free space, `needs_space` | `frontend/src/components/scene/StorageDialog.tsx` | `StorageDialog` |
| project events | push channel, SSE, `model.revision` | `backend/services/project_events.py` | `ProjectEvents` |
| project file | `.sibproj`, export / import a project | `backend/services/project_archive.py` | `export_project` |
