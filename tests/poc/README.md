# Proof-of-concept checks

These are the Playwright scripts used while building the browser proof of concept (November 2026). They drove headless Chrome against `build.py`'s single-file page and real or re-encoded camera files.

They are kept as a record of what was checked (see `docs/poc-notes.md` for the results), but they won't run as they are: they use the sandbox's file paths and a small `serve.py` helper that isn't included. Porting the useful ones to run against the Electron app (Playwright can drive Electron directly) is on the roadmap.

| Script | What it checked |
|---|---|
| test.py – test5.py | Opening files, seeking, view modes, first exports |
| test6.py | Opening split recordings and preview files (17 checks) |
| test7.py | Stabilization |
| test8.py | Parts, speeds, storyboard and sound (28 checks) |
| test9.py | Seams: color matching and automatic lens angle (25 checks) |
| test10.py | Export options (21 checks) |
| test11.py | Keyframes, easings, tiny planet and crystal ball (28 checks) |
