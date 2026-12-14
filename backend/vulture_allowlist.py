"""Vulture allowlist for the backend: names that are alive through a framework or by design.

Vulture only sees direct references. Everything listed here IS used, by something it cannot follow
(a decorator registers it, a library calls it, a name is read from a string, a signature requires it).
A name that is genuinely dead belongs in a deletion, never in this file.

Run it (from backend/, in the `soundisblue` env):

    python -m vulture . vulture_allowlist.py --exclude "*/pffdtd_backend/*,*/temp/*,*/data/*" --min-confidence 80

Exclude patterns without a wildcard are matched against the ABSOLUTE path as "*pattern*", so a bare
`--exclude data` would also skip services/metadata_store.py, scripts/backup_data.py and utils/image_data_url.py:
anchor the folders as above. Exit 0 = nothing new is dead at 80 % (unused imports, unused variables and
arguments). Re-run with `--min-confidence 60` to also list unused functions, classes and attributes.

Generated from `vulture --make-whitelist --min-confidence 60`, then pruned to the groups below; each entry
was checked against its definition. Vulture treats a bare name or `_.name` as a use of that name.
"""
# ruff: noqa: F821, B018

# --- FastAPI route handlers: registered by the @router.<verb> / @app.<verb> decorator, never called by name
analyze_3dmodel
complete_upload
create_project
delete_project
download_export
export_project
delete_version
free_storage
get_model
get_model_meshes
get_storage
get_upload
list_projects
list_versions
project_event_stream
put_upload_part
restore_version
start_upload
update_project
analyze_loop
analyze_sound_events
calibrate_audio
cancel_job
create_bug_report
create_custom_voices
create_material
create_share_link
delete_directivity
delete_generated_sounds
delete_material
delete_screenshots
delete_sed_segment
delete_soundscape
directivity_balloon
directivity_preview
download_library_sound
duplicate_scenario
extract_sed_segments
finalize_model_upload
foley_artist
free_grid_points
free_ir
generate_animation
generate_prompts_stream
generate_sounds
get_engines
get_gpu_memory
get_grid_heatmap
get_job
get_known_snapshots
get_model_versions
get_preflight
get_project_models
get_result_file
get_sample_audio
get_service_versions
get_share_audio
get_share_ir
get_share_link
get_share_materials
get_share_simulation_results
get_soundscape_stats
get_status
get_study_config
get_version_impact
get_voxel_preview
get_voxel_preview_points
grid_point_ir
grid_point_paths
healthz
import_directivity
inspect_directivity
join_workspace
leave_workspace
list_dialects
list_directivities
list_finished_simulations
list_home_projects_endpoint
list_jobs
list_materials
list_screenshots
list_workspaces
load_soundscape
orchestrate
post_process_audio
post_study_events
post_study_moment
post_study_moment_note
post_study_snapshot
preflight_speckle
prepare_model_latest_version
prepare_model_upload
presence_heartbeat
queue_status
read_root
record_client_diagnostic
regenerate_share_link
rename_directivity
reprocess_sounds
resolve_tts_language
revoke_invite
revoke_share_link
run_simulation_geometry
run_simulation_speckle
save_screenshot
save_soundscape
scenarist
search_library
send_scenes_to_model
set_job_client_meta
soundscape_exists
speech_agent
stable_audio_transform
switch_workspace
test_enqueue
test_io
update_analysis_object
update_material
update_preferences
update_tokens
update_workspace
upload_and_process_file
upload_impulse_response
upload_scene_image
upload_soundscape_audio
voxel_preview

# --- Pydantic fields, enum members and validators (models/schemas.py, routers/*.py): read by pydantic
BINAURAL
FOA
MONO
SOA
TOA
acoustic_parameters
acoustic_parameters_bands
acoustic_region
active_simulation_index
anchors
anthropic_api_key_set
application_id
area_change_ratio
area_m2
audio_archive
audio_files_copied
auto_detected
boundingBox
bounding_volume_m3
catalogName
channel_ordering
color_theme
config_id
copyCount
cpu_light
crowd
current_interval_seconds
current_simulation_run_id
current_volume_dbfs
custom_models
default_description
diffusion_steps
drawnArea
enable_auto_save
enable_grid
entity_meta
entity_node_id
entity_node_ids
events_sent
excluded_ids
excluded_iterations
exclusion_reasons
extent_change_m
features
firstDelay
flush_interval_ms
focal_length
fx
fx_enabled
generated_signature
geometry_ids
global_base_dbfs
global_playback
global_settings
global_sound_speed
google_api_key_set
gpu
grid_listeners
ground_grid_color
ground_grid_spacing
hiddenForSimulation
hidden_for_simulation
hybrid_info
imported_ir_ids
ir_files_copied
ir_gain
ir_gain_db
ir_import_mode
ir_normalize_enabled
is_latest
is_uploaded
is_whole_model
isolated_ids
iteration_links
iteration_trims
iteration_variations
last_saved_at
listener_orientation
local_folder
loop_ids
loopable
material_assignments_enabled
max_batch_events
missing_audio_filenames
moment_screenshot
moved_m
muted
muted_sounds
node_ids
node_names
normalization_convention
normalize_impulse_responses
object_count
object_key
object_name
objectsInvolved
oneShot
one_shot
openai_api_key_set
orchestrate_meta
orchestrate_sounds_enabled
orientation_saved
output_device_id
over_tolerance
parent_usage_original_index
peopleCount
perMinute
pinned
placementMode
placements
pointOrientations
pose_sampling
progress_message
queue_total
receiver_kind
record_animation
region_code
resonance_audio_config
resonance_room
rir_duration
rotation_deg
run_problems
sa3
scenario_source
scenes_sent
scheduling_mode
script
seen_hints
selectedObjectIds
selected_receiver_id
seq
share_config
showListeners
show_axes_helper
show_ground_grid
show_ground_grid_labels
show_hovering_highlight
show_label_sprites
show_playing_highlight
show_scene_listeners
show_sound_spheres
show_spectrograms
sim_running
simulated_version_id
simulation_instance_id
simulation_positions
snapped_position
snapshots
sofa_sources
soloed_sound
soloed_sounds
soundName
sound_variation_modes
sounds_sent
speckle_acoustic_selection
speckle_geometry_object_ids
speckle_layer_name
speckle_material_assignments
speckle_object_id
speckle_scattering_assignments
speckle_token_set
state_diff
suggested_language_code
tab_session_id
tts_language
ui_mode
upload_url
versions_count
voice_count
voice_style
volume_dbfs
xSpacing
ySpacing
yaw_deg
zOffset
_._check_bands
_._check_coeffs
_._check_liveliness
_._check_sound_detail
_._coerce_timestamps
_._strip_name

# --- Constants kept as the single declaration of a documented setting (deploy/README.md env table), or read by
# --- name through getattr (services/study_config.py maps each study feature to its STUDY_FEATURE_* flag)
STABLE_AUDIO_PYTHON
STABLE_AUDIO_LOCAL_DIR
GPU_WORKER_SLOTS
SA3_WORKER_SLOTS
PFFDTD_WORKER_SLOTS
CORS_ALLOW_ALL
STUDY_FEATURE_SNAPSHOTS
STUDY_FEATURE_STATE_DIFF
STUDY_FEATURE_POSE_SAMPLING
STUDY_FEATURE_AUDIO_ARCHIVE
STUDY_FEATURE_SERVER_JOB_EVENTS
STUDY_FEATURE_MOMENT_SCREENSHOT

# --- Hooks and protocols called by a framework: Starlette middleware, module __getattr__, import system, pytest
_.dispatch  # middleware/session.py (BaseHTTPMiddleware)
__getattr__  # utils/__init__.py (PEP 562 lazy exports)
_.__spec__  # utils/child_pool.py (module spec the child process re-imports by)
pytest_configure
pytest_collection_modifyitems
pytestmark

# --- Attributes written onto objects of another library or onto a pydantic model
_.row_factory  # sqlite3 connection (scripts/list_users.py, services/metadata_store.py, services/study_log_store.py)
_.system_instruction  # google-genai config object (services/llm_service.py)
_.limit_output  # compas_acoustics method patched by the engine wrapper (services/compas_acoustics_engine.py)
_.get_volume  # pyroomacoustics Room, stubbed in services/pyroomacoustics_room_builder.py
_.fx_enabled  # pydantic event model (routers/soundscape.py)
_.suggested_language_code  # pydantic response (routers/tts_voices.py)
_.default_description  # pydantic response (routers/tts_voices.py)
_.is_inside  # monkeypatched in tests/benchmarks/bras/test_bras_units.py
_.computed_zorder  # matplotlib axes attribute (tests/benchmarks/bras/bras_setup_plots.py)
_.proj_out  # matplotlib axes attribute (tests/benchmarks/gpu_offload/run_offload.py)

# --- Test-only harnesses: used by tests that import them through a path vulture does not follow
_.weld_mesh  # services/pyroomacoustics_service.py
band_energies  # services/directivity_processing.py
cuda_bytes_on  # utils/gpu_offload.py
run_pffdtd_simulation_from_geometry  # services/pffdtd_job.py

# --- Parameters and unpack targets that a signature, a callback contract or a dataclass requires
import_id  # services/directivity_import_worker.py (job runner signature)
build_id  # services/directivity_import_worker.py (job runner signature)
initialize_reference_model  # tangoflux/model.py (upstream TangoFlux constructor signature)
disable_progress  # tangoflux/model.py (upstream TangoFlux signature)
n_samples  # services/directivity_formats.py (dataclass field, filled with the others)
voice_count  # utils/language_resolver.py (dataclass field)
emitter_id  # services/pyroomacoustics_worker.py (loop key, only the value is used)
class_index  # services/sed_service.py (CSV row unpack)
embeddings  # services/sed_service.py (YAMNet returns three values)
log_mel_spectrogram  # services/sed_service.py (YAMNet returns three values)
far  # tests/test_grid_heatmap.py (unpack of three points, one asserted)
include_borders  # tests/benchmarks/bras/test_bras_units.py (lambda signature mirrors pyroomacoustics)
return_tensors  # tests/test_tangoflux_text_encoding.py (fake tokenizer signature)
truncation  # tests/test_tangoflux_text_encoding.py (fake tokenizer signature)
fast_tts  # tests/test_tts_rate_limit.py (pytest fixture)
