#!/bin/bash
# Run against a freshly started session. Use labels because refs change across runs.
set -euo pipefail
mkdir -p petasos/build
petasos snapshot -i
petasos screenshot petasos/build/catalog.png
petasos scroll until "Soft Focus" -i
petasos tap "Soft Focus" -i
petasos wait --idle -i
petasos scroll until "Add to bag" -i
petasos wait "Add to bag" --enabled -i
petasos screenshot petasos/build/detail.png
petasos tap "Add to bag" --diff
petasos wait "Bag (1)"
petasos advance 400 -i
petasos screenshot petasos/build/bag.png
