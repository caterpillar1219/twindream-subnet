#!/usr/bin/env bash
set -euo pipefail

# One-command TwinDream Bittensor Localnet End-to-End Runner.
# Spins up a fresh fast-blocks Subtensor Docker node, runs scripts/e2e_chain.py
# (create subnet -> register validator + 2 miners -> stake -> sr25519 verify ->
# pure-integer uint16 scoring -> SetWeights -> read back on-chain weights),
# and cleans up the Docker container on exit (pass --keep to leave it running).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CONTAINER_NAME="twindream_localnet"
# Pin localnet Docker image to an immutable digest so demos never drift when `devnet` updates
IMAGE="${SUBTENSOR_LOCALNET_IMAGE:-ghcr.io/raofoundation/subtensor-localnet@sha256:6199daa887c28a3fcbc6524ba4e34a714ab9c0c9e181d1da90eca97c2f27cd9e}"
KEEP_CONTAINER=0

if [[ "${1:-}" == "--keep" ]]; then
  KEEP_CONTAINER=1
fi

cleanup() {
  if [[ "${KEEP_CONTAINER}" -eq 0 ]]; then
    docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

echo "[0/6] Starting fresh Subtensor localnet container (${IMAGE})..."
docker rm -f "${CONTAINER_NAME}" >/dev/null 2>&1 || true
docker run -d --rm --name "${CONTAINER_NAME}" -p 9944:9944 -p 9945:9945 "${IMAGE}" >/dev/null

PYTHON_BIN="${REPO_ROOT}/.venv/bin/python"
if [[ ! -x "${PYTHON_BIN}" ]]; then
  PYTHON_BIN="python3"
fi

for i in $(seq 1 40); do
  if "${PYTHON_BIN}" -c "
import asyncio, bittensor as bt
async def p():
    async with bt.subtensor('local') as st:
        await st.block()
asyncio.run(p())
" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

"${PYTHON_BIN}" "${SCRIPT_DIR}/e2e_chain.py" --network local
