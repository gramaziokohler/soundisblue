# backend/main.py

import asyncio
import os
import signal
import sys
from contextlib import asynccontextmanager
from dotenv import load_dotenv, find_dotenv

# --- Load environment variables FIRST ---
# .env.local takes precedence over .env. This MUST run before importing
# config/services (or ANY project package: importing e.g. ``utils.*`` executes
# ``utils/__init__``) so module-level constants (CF_ACCESS_*, REDIS_URL, ...)
# read the configured values instead of their defaults.
# find_dotenv() searches upward from main.py's directory, so it finds files
# at the repo root even when uvicorn is launched from a different CWD.
_env_local = find_dotenv('.env.local', raise_error_if_not_found=False, usecwd=False)
_env = find_dotenv('.env', raise_error_if_not_found=False, usecwd=False)
if _env_local:
    load_dotenv(_env_local, override=True)   # admin overrides (not shipped to users)
if _env:
    load_dotenv(_env)
print(f"[env] .env.local: {_env_local or 'not found'}")
print(f"[env] .env:       {_env or 'not found'}")

# Now that the environment is loaded, configure UTF-8 stdio (project imports
# below may execute config.constants, which snapshots os.environ).
# Force UTF-8 stdout/stderr before anything is written. On production hosts whose
# default encoding is a legacy code page (Windows cp1252 "charmap"), printing the
# LLM's non-ASCII streamed output raises UnicodeEncodeError and fails the job
# (e.g. speech agent → no TTS cards). See utils/console.py.
from utils.console import configure_utf8_stdio

configure_utf8_stdio()

from fastapi import Depends, FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from middleware.body_limit import BodyLimitMiddleware, JsonBodyGuard
from middleware.session import SessionMiddleware
from middleware.static_files import OwnedStaticFiles, ProjectMediaFiles
# Import services
from services.llm_service import LLMService
from services.scene_edit_service import SceneEditService
from services.audio_service import AudioService
from services.impulse_response_service import ImpulseResponseService
from services.tts_service import TTSService
from services.job_store import job_store
from services.io_jobs import sweep_orphaned_io_jobs
from services.access_service import api_docs_settings, check_auth_config
from services.account_deletion_service import AccountDeletionService
from services.admin_service import AdminService
from services.notification_service import NotificationService
from services.api_errors import ApiError, api_error_handler, cap_validation_errors, validation_error_handler
from services.auth_session_service import AuthSessionService
from services.elevenlabs_service import ElevenLabsService
from services.email_service import EmailService
from services.generation_credits import GenerationCredits, settle_stale_reservations
from services.level_profile_service import LevelProfileService
from services.network_limits import NetworkLimits
from services.metadata_store import metadata_store
from services.model_use import open_model_store
from services.model_version_impact_service import ModelVersionImpactService
from services.plan_service import enforce_access, init_plan_service
from services.project_events import ProjectEvents
from services.project_exports import ProjectExports
from services.project_scene_service import ProjectSceneService
from services.project_service import ProjectService
from services.share_service import ShareService
from services.scene_transfer_service import SceneTransferService
from services.upload_sessions import UploadSessions
from services.directivity_service import ensure_presets_built
from services.anechoic_sound_service import AnechoicSoundService

# Import routers
from routers import generation, sounds, stable_audio, sed_analysis, sed_extract, reprocess, impulse_responses, pffdtd, pffdtd_free, pyroomacoustics, simulation_deps, simulation_preflight, acoustics_engines, hybrid, tokens, tts, tts_voices, loop_analysis, jobs, auth, preferences, materials, directivities, bug_reports, share, client_diagnostics, scene_edit, projects, project_archive, project_scene, storage, clerk_webhooks, elevenlabs, admin, anechoic_sounds

# Import constants
from config.constants import (
    JOB_REAPER_INTERVAL_S,
    TEMP_JANITOR_INTERVAL_S,
    TEMP_JANITOR_MAX_AGE_H,
    REDIS_URL,
    AUTH_DEV_BYPASS,
    AUTH_MODE_CLERK,
    CF_ACCESS_AUD,
    CF_ACCESS_REQUIRE,
    CF_ACCESS_TEAM_DOMAIN,
    DEV_USER_EMAIL,
)

# Print the resolved identity mode once at boot so a production deploy can be
# verified at a glance: if this says "anonymous session cookie" while the app is
# supposed to sit behind Cloudflare Access, then CF_ACCESS_TEAM_DOMAIN /
# CF_ACCESS_AUD are not set in the .env the process loaded (see the [env] lines
# above) and every user will be anonymous.
# Refuses to start on a wrong login setup (unknown AUTH_MODE, a missing Clerk setting, dev mode behind Access);
# the message names the setting, never its value.
_AUTH_MODE = check_auth_config()
if _AUTH_MODE == AUTH_MODE_CLERK:
    _IDENTITY_MODE = "Clerk login sessions"
elif CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD:
    _IDENTITY_MODE = f"Cloudflare Access ({CF_ACCESS_TEAM_DOMAIN})"
elif AUTH_DEV_BYPASS:
    _IDENTITY_MODE = f"dev bypass ({DEV_USER_EMAIL})"
else:
    _IDENTITY_MODE = "anonymous session cookie"
print(
    f"[auth] AUTH_MODE={_AUTH_MODE}; identity mode: {_IDENTITY_MODE}; CF_ACCESS_REQUIRE={CF_ACCESS_REQUIRE}; "
    f"env_local={_env_local!r}; "
    f"raw_team={os.environ.get('CF_ACCESS_TEAM_DOMAIN')!r}; "
    f"raw_aud_set={bool(os.environ.get('CF_ACCESS_AUD'))}; "
    f"raw_require={os.environ.get('CF_ACCESS_REQUIRE')!r}",
    file=sys.stderr,
    flush=True,
)

# Import utilities
from utils.file_operations import ensure_all_temp_directories, janitor_cleanup_temp

# Import constants
from config.constants import (
    STATIC_MOUNT_PATH,
    STATIC_FILES_DIRECTORY,
    PROJECT_FILES_URL_PREFIX,
    PROJECTS_DATA_DIR,
    PFFDTD_VERSION,
    )

# --- Initialization ---

# Configure the Google AI client — optional; user can supply the key at runtime
from services.llm_service import GOOGLE_GENAI_AVAILABLE

api_key = os.getenv("GOOGLE_API_KEY")
if GOOGLE_GENAI_AVAILABLE and api_key:
    import google.genai as genai
    client = genai.Client()
elif not GOOGLE_GENAI_AVAILABLE:
    client = None
    print("Warning: google-genai package not installed — Gemini LLM disabled.")
else:
    client = None
    print("Warning: GOOGLE_API_KEY not set — Gemini LLM disabled until configured in Advanced Settings.")

# Initialize services
llm_service = LLMService(client)
scene_edit_service = SceneEditService(llm_service)
audio_service = AudioService()
ir_service = ImpulseResponseService()
tts_service_instance = TTSService()

# The free plan's credits and daily caps (services/generation_credits.py); members are never counted
# Per-network daily caps of free accounts (new accounts, scene generations), shared by the sign-up and the credits
network_limits = NetworkLimits(metadata_store)
generation_credits = GenerationCredits(metadata_store, network=network_limits)
init_plan_service(generation_credits)

# Initialize routers with services
generation.init_generation_router(llm_service, generation_credits)
scene_edit.init_scene_edit_router(scene_edit_service)
sounds.init_sounds_router(audio_service, generation_credits, LevelProfileService())
reprocess.init_reprocess_router(audio_service)
impulse_responses.init_impulse_response_router(ir_service)
sed_extract.init_sed_extract_router(audio_service)
tts.init_tts_router(tts_service_instance, generation_credits)
elevenlabs.init_elevenlabs_router(ElevenLabsService())
model_store = open_model_store(metadata_store)
project_events = ProjectEvents()
simulation_deps.init_simulation_deps(model_store)
project_service = ProjectService(metadata_store, model_store, project_events)
projects.init_projects_router(
    project_service,
    model_store,
    UploadSessions(metadata_store, model_store, job_store),
    project_events,
    ModelVersionImpactService(model_store=model_store),
)
project_archive.init_project_archive_router(ProjectExports(metadata_store, job_store))
storage.init_storage_router(model_store)
anechoic_sounds.init_anechoic_sounds_router(AnechoicSoundService())
project_scene_service = ProjectSceneService(metadata_store)
share.init_share_router(ShareService(metadata_store, project_service))
auth_session_service = AuthSessionService(metadata_store, network=network_limits)
auth.init_auth_router(auth_session_service, generation_credits)
clerk_webhooks.init_clerk_webhooks_router(auth_session_service)
# Administration, access requests and account deletion (resumed at start and hourly in the lifespan)
# Email (Resend): off without RESEND_API_KEY. `notifications.became_member(user_hash)` is the one call that tells a user
# their account is a full account now.
notifications = NotificationService(EmailService(), metadata_store)
admin_service = AdminService(metadata_store, job_store, notifications=notifications)
admin.init_admin_router(admin_service)
account_deletion = AccountDeletionService(metadata_store, auth_session_service, job_store)
auth.init_account_routes(account_deletion, admin_service)
auth_session_service.on_account_deletion(account_deletion.start)
project_scene.init_project_scene_router(project_scene_service, SceneTransferService(project_scene_service))

# --- Ensure all directories exist before mounting static files ---
ensure_all_temp_directories()


# --- Application Lifespan ---
async def _job_store_loop() -> None:
    """Supervise Redis-dependent background work for the whole API process.

    Combines the orphaned-IO sweep (once, when Redis first answers) and the
    stale-heartbeat reaper. It runs continuously so a late-starting Redis (local
    dev, no nssm) is picked up without an API restart, and it logs a single
    clear warning when Redis is unreachable instead of spamming an exception
    trace every cycle.
    """
    reported_down = False
    swept = False
    while True:
        try:
            await job_store.redis.ping()
        except Exception:
            if not reported_down:
                print(
                    "[job-store] Redis is not reachable at "
                    f"{REDIS_URL}. Start Redis first (see deploy/README.md) - "
                    "background jobs are disabled until it is up. Retrying..."
                )
                reported_down = True
            await asyncio.sleep(JOB_REAPER_INTERVAL_S)
            continue

        if reported_down:
            print("[job-store] Redis connection restored — background jobs enabled.")
            reported_down = False

        # Sweep IO jobs orphaned by a previous process (in-process asyncio jobs
        # die with the API — see services/io_jobs.py). Only meaningful once per
        # process lifetime, but deferred until Redis is actually reachable.
        if not swept:
            try:
                swept_count = await sweep_orphaned_io_jobs()
                if swept_count:
                    print(f"[job-store] marked {swept_count} orphaned in-process IO job(s) as error")
            except Exception as exc:
                print(f"[job-store] orphaned-IO sweep failed: {exc}")
            swept = True

        try:
            await job_store.reap_once()
        except Exception as exc:
            print(f"[job-reaper] error: {exc}")
        # Free scene generations still reserved although their job ended or vanished get their credit back.
        try:
            await settle_stale_reservations(generation_credits, job_store)
        except Exception as exc:
            print(f"[credits] settling stale reservations failed: {exc}")
        await asyncio.sleep(JOB_REAPER_INTERVAL_S)


async def _temp_janitor_loop() -> None:
    """Hourly age-based cleanup of temp/ (replaces the startup wipe)."""
    while True:
        await asyncio.sleep(TEMP_JANITOR_INTERVAL_S)
        try:
            await asyncio.to_thread(janitor_cleanup_temp, TEMP_JANITOR_MAX_AGE_H)
        except Exception as exc:
            print(f"[temp-janitor] error: {exc}")


def _end_event_streams_on_exit() -> None:
    """Chain onto uvicorn's signal handlers. Its shutdown waits for open responses before it reaches the end of
    ``lifespan``, so one browser tab with an open event stream would block a restart or a --reload for good."""
    def chain(signum: int) -> None:
        previous = signal.getsignal(signum)

        def handler(received, frame) -> None:
            project_events.close()
            if callable(previous):
                previous(received, frame)

        signal.signal(signum, handler)

    try:
        for signum in (signal.SIGINT, signal.SIGTERM, getattr(signal, "SIGBREAK", signal.SIGTERM)):
            chain(signum)
    except ValueError:  # not in the main thread (a test server): nobody sends it signals
        pass


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Application lifespan context manager.
    Handles startup and shutdown events.
    """
    # Startup: recreate required dirs, then start the Redis job-store supervisor
    # (orphaned-IO sweep + reaper) and the temp janitor. NOTE: temp/ files are
    # NOT wiped at startup anymore — that destroyed every user's live audio on
    # redeploy. If Redis is down (local dev), the supervisor logs one clear
    # warning and keeps retrying instead of erroring on every tick.
    print("Starting up: ensuring temp directories...")
    ensure_all_temp_directories()

    # Metadata store (users, projects, …). Durable, so initialize before
    # the middleware starts resolving identities.
    metadata_store.init_db()
    # A login cookie made under another mode proves nothing under this one: a start in another mode ends them all.
    ended = await asyncio.to_thread(auth_session_service.note_auth_mode, _AUTH_MODE)
    if ended:
        print(f"[auth] the login mode changed: ended {ended} login session(s)")
    # Scene generations still reserved belonged to agent jobs of the previous process, which died with it.
    refunded = await asyncio.to_thread(generation_credits.refund_leftovers)
    if refunded:
        print(f"[credits] refunded {refunded} scene generation(s) left running by the previous process")

    _end_event_streams_on_exit()
    job_store_task = asyncio.create_task(_job_store_loop())
    janitor_task = asyncio.create_task(_temp_janitor_loop())
    # Accounts left 'deleting' (an interrupted or failed deletion) are taken up now and every hour.
    deletion_task = asyncio.create_task(account_deletion.resume_loop())
    # Measured source-directivity presets (Genelec / HATS balloons) are processed
    # once by a CPU worker; the UI shows them as "preparing" until the files exist.
    try:
        await ensure_presets_built()
    except Exception as exc:
        print(f"[directivity] preset check failed: {exc}")
    print("Startup complete.")

    yield

    # Shutdown: Add any cleanup needed on shutdown here
    print("Shutting down...")
    job_store_task.cancel()
    janitor_task.cancel()
    deletion_task.cancel()
    await job_store.close()


# Launch the API. Every route first runs the access check of config/access_policy.py (services/plan_service.py). The
# interactive docs and the schema exist in dev mode only (services/access_service.api_docs_settings).
app = FastAPI(lifespan=lifespan, dependencies=[Depends(enforce_access)], **api_docs_settings())

# Generated sounds, impulse responses and solver IRs under temp/static. One mount serves all of them, so every file
# goes through the owner check (middleware/static_files.py). The sub-mounts /static/impulse_responses,
# /static/temp and /static/pffdtd_rir it used to shadow are gone: nothing could reach them.
app.mount(STATIC_MOUNT_PATH, OwnedStaticFiles(directory=STATIC_FILES_DIRECTORY), name="static")

# Saved media of projects
app.mount(PROJECT_FILES_URL_PREFIX, ProjectMediaFiles(directory=PROJECTS_DATA_DIR), name="project_files")

# --- What a JSON body may hold, checked before it is parsed (middleware/body_limit.py): inside the identity, so a
# refused caller is never read, and requests wait their turn per user ---
app.add_middleware(JsonBodyGuard)

# --- Session Middleware (before CORS) ---
app.add_middleware(SessionMiddleware)

# --- Body size limit of every route (config/body_limits.py): outside everything that reads a body, inside CORS only, so
# that the browser can read the 413 ---
app.add_middleware(BodyLimitMiddleware)

# --- Build CORS origins from environment ---
cors_origins: list[str]
allow_credentials: bool
allow_all = os.getenv("CORS_ALLOW_ALL", "").lower() in ("true", "1", "yes")
if allow_all:
    cors_origins = ["*"]
    allow_credentials = False
else:
    frontend_origin = os.getenv("FRONTEND_ORIGIN", "http://localhost:3000")
    cors_origins = [frontend_origin]
    allow_credentials = True

# --- CORS Middleware ---
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Refusals with a code ({"detail", "code"}, services/api_errors.py)
app.add_exception_handler(ApiError, api_error_handler)
# Validation errors without the input they were found in, and many of them as one (services/api_errors.py)
app.add_exception_handler(RequestValidationError, validation_error_handler)
cap_validation_errors()

# --- Include Routers ---
app.include_router(auth.router)
app.include_router(clerk_webhooks.router)
app.include_router(admin.router)
app.include_router(preferences.router)
app.include_router(materials.router)
app.include_router(directivities.router)
app.include_router(bug_reports.router)
app.include_router(projects.router)
app.include_router(project_scene.router)
app.include_router(project_archive.router)
app.include_router(storage.router)
app.include_router(anechoic_sounds.router)
# app.include_router(analysis.router)
app.include_router(generation.router)
app.include_router(scene_edit.router)
app.include_router(sounds.router)
app.include_router(stable_audio.router)
app.include_router(sed_analysis.router)
app.include_router(sed_extract.router)
app.include_router(reprocess.router)
app.include_router(impulse_responses.router)
app.include_router(pffdtd.router)
app.include_router(pffdtd_free.router)
app.include_router(pyroomacoustics.router)
app.include_router(simulation_preflight.router)
app.include_router(acoustics_engines.router)
app.include_router(hybrid.router)
app.include_router(share.router)
app.include_router(share.owner_router)
app.include_router(client_diagnostics.router)
app.include_router(tokens.router)
app.include_router(tts.router)
app.include_router(tts_voices.router)
app.include_router(elevenlabs.router)
app.include_router(loop_analysis.router)
app.include_router(jobs.router)


@app.get("/")
def read_root():
    return {"message": "Sound is blue API is running"}


@app.get("/api/versions")
def get_service_versions(llm_model: str = None):
    """Return name and version of every backend service library."""
    from services.pyroomacoustics_service import PyroomacousticsService
    from services.compas_acoustics_engine import get_service_version_info as compas_acoustics_version_info
    from services.audio_service import AudioService
    from services.stable_audio_service import StableAudioService
    from services.llm_service import LLMService
    from services.sed_service import SEDService
    from services.pffdtd_job import pffdtd_available
    from services.tts_service import TTSService

    return {
        "pyroomacoustics": PyroomacousticsService.get_service_version_info(),
        "compas_acoustics": compas_acoustics_version_info(),
        "tangoflux": AudioService.get_service_version_info(),
        "stable_audio_3": StableAudioService.get_service_version_info(),
        "llm_providers": LLMService.get_service_version_info(),
        "yamnet": SEDService.get_service_version_info(),
        "pffdtd": {"name": "PFFDTD (vendored, CUDA)", "version": PFFDTD_VERSION, "available": pffdtd_available() is None},
        "gemini-tts": TTSService.get_service_version_info(),
    }
