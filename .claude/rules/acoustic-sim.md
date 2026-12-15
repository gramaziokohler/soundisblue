---
paths:
  - "backend/services/pyroomacoustics_service.py"
  - "backend/services/pyroomacoustics_room_builder.py"
  - "backend/services/pyroomacoustics_worker.py"
  - "backend/services/simulation_mesh_service.py"
  - "backend/services/simulation_preflight_service.py"
  - "backend/services/simulation_preflight_worker.py"
  - "backend/services/simulation_geometry_loader.py"
  - "backend/utils/preflight_payload.py"
  - "backend/utils/acoustic_measurement.py"
  - "backend/routers/simulation_preflight.py"
  - "backend/routers/pyroomacoustics.py"
  - "frontend/src/components/layout/sidebar/acoustics/SimulationPreflightPanel.tsx"
  - "frontend/src/lib/three/simulation-mesh-*.ts"
  - "frontend/src/store/simulationPreflightStore.ts"
  - "frontend/src/utils/simulationRequest.ts"
---

Before editing files in this area, Read `.cursor/rules/acoustic-sim.mdc` — the project rules for: Room acoustics simulation core: stored-model geometry, end-to-end flow, simulation mesh, preflight, run cost, receivers, directivity, metrics, output paths. Engines: acoustic-engines.mdc; PFFDTD: acoustic-pffdtd.mdc; results in the UI: acoustic-results.mdc
