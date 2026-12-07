#!/bin/bash
export CODEX_HOME=/workspace/tools/codex-home PATH=/workspace/tools/node24/bin:/workspace/tools/npm-global/bin:$PATH
cd /workspace/projects/7d8e4f9e-f333-44bd-a0d4-24f7e0956e43/work/devvit-ghost
timeout 3000 codex exec --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox -c model_reasoning_effort=high "$(cat PORT.md)" > codex-port.log 2>&1; echo "exit $?" > DONE
