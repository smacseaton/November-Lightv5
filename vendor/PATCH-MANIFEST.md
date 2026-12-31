# Vendored OpenHands packages — NLight hard fork (D-086)

**Source:** PyPI sdists, exact pin `1.46.0` (from `config/defaults.json` agentServer pin)
**Vendored:** 2026-10-14, Phase G steps G1-G2 (automation added during G2 verification — it is a 5th upstream package launched via a separate uvx command)
**Revert anchor:** `v0.2-phase-f-branding-green`

## Packages

| Directory | Upstream package | Why vendored |
|---|---|---|
| `openhands-sdk/` | `openhands-sdk==1.46.0` | owns `~/.openhands` state paths (memory, skills, profiles, auth, cache) + agent-visible prompt text |
| `openhands-agent-server/` | `openhands-agent-server==1.46.0` | entrypoint `agent-server`; writes workspace/persistence state under `.openhands` |
| `openhands-tools/` | `openhands-tools==1.46.0` | launch `--with` dep; 0 path sites (vendored for pin integrity) |
| `openhands-workspace/` | `openhands-workspace==1.46.0` | launch `--with` dep; 0 path sites (vendored for pin integrity) |
| `openhands-automation/` | `openhands-automation==1.11.1` | automation backend; wrote `~/.openhands/{workspaces,automation/storage}` — patched to `.nlight`; brand strings (FastAPI title, startup log, auth error details, runtime marker dir `.nlight_automation_runtime`) renamed. `openhands_api_base_url` is a settings field name — left. |

## NLight patch applied

1. `.openhands` → `.nlight` — path-component literals only (120 sites, 43 files).
2. `docs.openhands.dev` → `www.fullstackaiengineer.com` — agent-visible doc URLs (9 sites + PKG-INFO metadata).
3. Agent-visible brand strings → NLight (G1 self-audit additions):
   - default SOUL identity ("You are NLight agent")
   - SELF_DOCUMENTATION prompt section (rewritten — upstream doc paths removed)
   - git-author default `openhands <openhands@all-hands.dev>` → `nlight <noreply@exonsoftware.lk>`
   - AI-disclosure signature "(OpenHands)" → "(NLight)"
   - "verified by OpenHands" context warnings, error message text
   - FastAPI title/description, startup banner, CLI description, verified-models docstring
   - `owned_by="openhands"` → `"nlight"` (OpenAI-compatible /models response)
   - `TMUX_SOCKET_NAME` `openhands` → `nlight`; XDG cache dir `~/.cache/openhands` → `~/.cache/nlight`
   - startup banner (stderr, streamed to loading window): upstream links → NLight site/support
   - vscode extension `openhands-settings` → `nlight-settings` (dir + package.json + displayName)

## Pre-release audit follow-up (agent-server)

- `vscode_service.py`: embedded openvscode-server `--host` was hardcoded
  `0.0.0.0`; now honors `OH_VSCODE_HOST` (desktop/dev set `127.0.0.1` — the
  editor iframe is reached via the loopback static-server `/vscode` proxy).
  Docker leaves the env unset and keeps `0.0.0.0`.

## G4-verification follow-up patches (sdk)

Customer/provider-visible strings missed by the original path+prompt pass:
   - `llm.py` OpenRouter fields: `openrouter_site_url` `docs.all-hands.dev` →
     `www.fullstackaiengineer.com`; `openrouter_app_name` `OpenHands` → `NLight`
     (sent to OpenRouter as referer/X-Title on every request)
   - `llm/auth/openai.py` OAuth callback HTML: page titles + "return to OpenHands"
     → NLight (renders in the customer's browser after OAuth)
   - `llm/auth/openai.py` `DEFAULT_SYSTEM_MESSAGE`: second copy of the
     "You are OpenHands agent" prompt → NLight

Still deliberately upstream (functional, not branding): `llm-proxy.*.all-hands.dev`
LLM-proxy endpoints, `app.all-hands.dev` cloud-API defaults in automation/workspace,
`staging/eval.all-hands.dev` fixtures, `*.openhands.dev` hostname classification,
`github.com/OpenHands/*` repo links (the skills catalog genuinely lives there).

Directory names follow the upstream monorepo convention (no version suffix) so
`OH_AGENT_SERVER_LOCAL_PATH=<repo>/vendor` also works verbatim. Version = 1.46.0
per package pyproject.

Launch (G2): `buildAgentServerCommand` in scripts/dev-safe.mjs defaults to
`uvx --from vendor/openhands-agent-server --with vendor/openhands-{sdk,tools,workspace}`;
PyPI 1.46.0 is fallback-only with a warn. vendor/ ships via electron-builder files entry.
Automation launch (dev-with-automation.mjs buildAutomationCommand) is vendored
the same way and --with's the local SDK trio so its `openhands-sdk==1.46.0` pin
resolves to THIS tree, not the unpatched PyPI wheel. Both vendored launches pass
`--reinstall` — uvx caches tool envs and would otherwise silently keep stale builds.

## Deliberately NOT renamed (internal identity / spec constants)

- Package names `openhands-sdk`, `openhands-agent-server`, … and `import openhands.*` — Python package identity; renaming would break imports.
- `openhands_provider` module / `OPENHANDS_PROVIDER_PREFIX` — internal protocol identifiers.
- `dev.openhands/` — Agent Plugins spec extension key; renaming breaks plugin manifests.
- `~/.agents`, `<ws>/.agents`, `.agents_tmp` — cross-tool Agent Skills convention, not an upstream brand.
- Temp names (`openhands-agent-server-<pid>`, `openhands_org_skills_*`) — internal process/temp identity.
- `OH_PERSISTENCE_DIR` env knob retained — still overrides the (now `.nlight`) default.

## Semantic note

`{org}/.openhands` GitHub org-repo skill discovery now looks for `{org}/.nlight`
repos. Interns should publish shared skills under `.nlight` repos.
