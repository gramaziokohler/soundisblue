# Rhino live sync: demo guide (prototype)

For the person who runs the demo on the dev PC: Rhino 8 and the app on one machine, backend `http://localhost:8000`,
browser `http://localhost:3000`. Every step says what you should see. The developer reference (layout, build details,
how it works) is [`README.md`](README.md).

Parts checked without Rhino's window (2026-12-15): the app side, with a script that plays the plugin against the
22 MB HIL D24-1 `.3dm`. Parts not checked yet, because they need Rhino's window, are marked **(first time in Rhino)**.

## 1. Get the code and start the app

The demo runs from the branch `feat/rhino-live-sync` in your main checkout.

1. If the app is running from another branch, stop it first: press `Ctrl+C` in the backend, worker and frontend
   terminals. (`uvicorn --reload` does not notice a branch switch, so a running backend would keep the old code.)
2. Switch the main checkout to the demo branch:

   ```powershell
   cd C:\Users\tbouizargan\repos\soundisblue
   ```

   ```powershell
   git fetch origin
   ```

   ```powershell
   git switch feat/rhino-live-sync
   ```

   ```powershell
   git pull --rebase
   ```

   You should see `Switched to branch 'feat/rhino-live-sync'`. The branch needs no new Python or npm packages compared
   with `feat/local-models`.
3. Check that Redis (Memurai) runs:

   ```powershell
   & "C:\Program Files\Memurai\memurai-cli.exe" ping
   ```

   You should see `PONG`.
4. Backend, in its own terminal:

   ```powershell
   cd C:\Users\tbouizargan\repos\soundisblue\backend; mamba activate soundisblue; uvicorn main:app --reload --log-config log_config.json
   ```

   You should see `Uvicorn running on http://127.0.0.1:8000` after about 10 s.
5. A CPU worker, in its own terminal: it reads uploaded model files and runs simulations.

   ```powershell
   cd C:\Users\tbouizargan\repos\soundisblue\backend; mamba activate soundisblue; python -m workers.worker_main --role cpu --slots 4 --worker-id cpu-1
   ```

   You should see `ready, leasing from queue:…`.
6. Frontend, in its own terminal:

   ```powershell
   cd C:\Users\tbouizargan\repos\soundisblue\frontend; pnpm dev
   ```

   Open `http://localhost:3000`. The first page takes 15 to 20 s to compile.

## 2. Build the plugin

1. Build it (needs the .NET SDK 8 or newer; the dev PC has 9.0.300):

   ```powershell
   cd C:\Users\tbouizargan\repos\soundisblue\rhino-plugin; dotnet build SoundIsBlue.Rhino.sln -c Release
   ```

   You should see `Build succeeded. 0 Warning(s) 0 Error(s)`.
2. The plugin is
   `C:\Users\tbouizargan\repos\soundisblue\rhino-plugin\src\SoundIsBlue.Rhino\bin\Release\net7.0\SoundIsBlue.rhp`.
   `SoundIsBlue.Sync.dll` sits next to it and must stay in the same folder: Rhino loads it from there.

Optional, the plugin's own tests (49 should pass):

```powershell
cd C:\Users\tbouizargan\repos\soundisblue\rhino-plugin; dotnet test tests/SoundIsBlue.Sync.Tests
```

## 3. Install it in Rhino 8 **(first time in Rhino)**

1. Start Rhino 8.
2. Drag `SoundIsBlue.rhp` from Explorer onto the Rhino window. Or type `PlugInManager`, press `Install…` and choose
   the `.rhp`.
3. Windows marks only downloaded files as blocked, so a file you built here needs nothing. If Rhino refuses a copy
   that came from elsewhere (email, a zip), unblock both files and install again:

   ```powershell
   Get-ChildItem C:\Users\tbouizargan\repos\soundisblue\rhino-plugin\src\SoundIsBlue.Rhino\bin\Release\net7.0 | Unblock-File
   ```

4. To check that it loaded, type `SoundIsBlue` on Rhino's command line: the autocomplete lists `SoundIsBlueConnect`,
   `SoundIsBlueLink`, `SoundIsBlueSync`, `SoundIsBlueStatus` and `SoundIsBlueDisconnect`. `PlugInManager` lists
   "SoundIsBlue". Rhino loads it again at every start.
5. To update it later: close Rhino (it keeps the loaded `.rhp` open, so the build cannot overwrite it), build again
   (step 2), start Rhino. It loads the new file from the same place.
6. To remove it: `PlugInManager`, select "SoundIsBlue" and disable or uninstall it, then restart Rhino.

## 4. The test

Time: about 15 minutes. Keep the browser and Rhino side by side.

1. **Upload the model in the app.** At `http://localhost:3000`, use `Open` (bottom bar), then drop
   `20250519_3D_RaumHILD24-1_simplified_2.3dm` (22 MB) on the dialog.
   *Browser:* after a few seconds the model appears, and the pill at the bottom right shows the project name and `v1`.
2. **Open the same file in Rhino** and switch a viewport to Shaded once, so Rhino has render meshes.
3. **Get a code.** In the browser, click the model pill (bottom right), then `Connect Rhino…`.
   *Browser:* a dialog shows an 8-character code in large type (for example `C9QM 6GU8`), "Expires in 10:00", a `Copy`
   button and the line "In Rhino, run SoundIsBlueConnect and enter this code." Below it: "No Rhino paired yet."
4. **Pair Rhino.** In Rhino: `SoundIsBlueConnect`, press Enter to keep `http://localhost:8000`, type the code (with or
   without the space).
   *Rhino:* `Sound is blue: connected to http://localhost:8000. Next: SoundIsBlueLink …`. *Browser:* click `Refresh` in the dialog: your computer appears under "Paired
   Rhino installs" with a `Revoke` button. Close the dialog.
5. **Link the project.** In Rhino: `SoundIsBlueLink`. It lists your projects with numbers: type the number of the
   project you just uploaded (not `0`, which makes a new project).
   *Rhino:* `this document is linked to "…" (saved with the file). Next: SoundIsBlueSync.` and the project's
   browser address.
6. **Start live sync.** In Rhino: `SoundIsBlueSync`.
   *Rhino:* `Sound is blue: sent the whole document (v2 in the app): 115 objects, N unchanged in the app, M with a
   different mesh, …`. **Write down N and M:** this is the "same meshes as the import" measurement nobody has made yet.
   115 unchanged is the hoped-for result (the app's own reading of the file gives 115/115).
   *Browser:* within a second the pill shows `Live · 20250519_3D_RaumHILD24-1_simplified_2.3dm`. A banner says "v2 was
   loaded … No acoustic changes above tolerance since v1" (the session opened version 2). Dismiss it with ×.
7. **Move a wall** with the gumball and release.
   *Rhino:* `sent 1 changed, 0 removed (v2 in the app).` *Browser:* the wall moves in place in under a second after
   you release (the plugin waits 0.5 s after the last edit; the browser has the update about 0.2 s after the push).
   The camera stays where it was. No banner, no "couldn't compare" message, and the pill keeps `v2`.
8. **Add a box** (`Box`). *Browser:* it appears.
9. **Delete an object.** *Browser:* it disappears.
10. **Turn a layer off** in Rhino's layer panel. *Browser:* its objects disappear; turning it on brings them back.
11. **Undo** (`Ctrl+Z`) the last step. *Browser:* the change is reverted, again in place.
12. **Material survives a move.** In the browser: `+` under Acoustics → `Ray-tracing simulation`. On the card,
    `Assign materials`, then in the Object explorer click the `Acoustics` layer row, choose a material in the
    `Select...` list and press × (clear selection). The explorer says "All 11 objects assigned". Now move one of the
    room's walls in Rhino.
    *Browser:* the wall moves, the explorer still says "All 11 objects assigned", and the "RT" estimate in the bottom
    bar changes with the room's size (14.37 s → 14.70 s in the scripted run).
13. **A simulation is flagged after an edit.** With at least one sound source and one listener in the scene (as you
    usually set them up), press `Start Simulation` on the card and wait until it is done. Then move a room wall in
    Rhino.
    *Browser:* the card shows "Model changed since this run" with `Re-run on v2`.
14. **End the session.** In Rhino: `SoundIsBlueSync` again (it stops).
    *Rhino:* `live sync off. Edits stay in Rhino until you start it again.` *Browser:* the `Live` tag disappears from
   the pill within a second.

## 5. When something fails

- **Where the plugin speaks:** Rhino's command line, every line starts with `Sound is blue:`. `SoundIsBlueStatus`
  says whether it is connected, which project is linked, whether sync is on, how many updates went and the last full
  send's comparison.
- **Backend log lines** (the uvicorn terminal), one per plugin call:
  - `POST /api/plugin/projects/<id>/model/revisions … 201`: an update went through;
  - `… 409`: Rhino and the app disagree on the latest version (an upload or restore in the browser): the plugin then
    sends the whole document again by itself, and Rhino wins;
  - `… 401`: the device was revoked or never paired: run `SoundIsBlueConnect` with a new code;
  - `… 507`: storage is full: free space in the app (Storage in the Projects dialog), then `SoundIsBlueSync`;
  - `model.revision … not published` (a warning): the update is saved, but the browser was not told; reload the page.
- **The browser shows nothing new:** reload the page. The `Live` tag comes back if Rhino is still syncing.
- **`session_active` in Rhino:** another Rhino (or a Rhino that crashed) still holds the project. Wait 30 s and run
  `SoundIsBlueSync` again.
- **Reset everything:**
  1. In Rhino: `SoundIsBlueSync` (stop), then `SoundIsBlueDisconnect` (forgets the token on this computer).
  2. In the browser: model pill → `Connect Rhino…` → `Revoke` next to your computer.
  3. In the browser: delete the test project in the Projects dialog (`Open another project…` in the pill's menu, then
     the project's `…` menu → `Delete project`).

## 6. Known limits of the prototype

- Only on this PC, over `http://localhost`; not on soundisblue.com (no Cloudflare Access bypass, no HTTPS setup).
- No installer (Yak) and no CI build of the plugin: build it and drag it in, as above. Windows only.
- One document syncs at a time, and one Rhino per project: a second Rhino is refused, with no take-over.
- All updates of one sync session are one version in the app (`v2` above); the session's first send opens it, with a
  banner. A new `SoundIsBlueSync` later opens the next version.
- Uploading a file in the browser while Rhino is live is not prevented and not asked about: the upload replaces the
  model, and Rhino then sends its whole document again.
- When storage is full, only Rhino says so; the app does not open the storage dialog by itself.
- `SoundIsBlueDisconnect` only forgets the token on this computer: revoke the device in the app to end it there.
- Objects Rhino has no render mesh for (a SubD, a bare surface, an object never shaded) are meshed by the plugin; a
  later upload of the saved file skips them, and they disappear from the app until Rhino sends them again.
- An object whose mesh is above 32 MiB (about 900,000 triangles) is left out, and Rhino names it.
- Objects that cannot be meshed are reported in full sends only, not in single updates.
- Pairing attempts are not rate-limited.
- Measured without Rhino (scripted, 50 moves of one wall in the 115-object model): the browser had each update about
  0.2 s after the push; the browser's JavaScript memory did not grow (184 MB before, 178 MB after). The graphics
  memory of the viewer and Rhino's own meshing time are not measured.
