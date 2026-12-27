#!/bin/sh
set -eu
# Railway Volumes are mounted after the image is built and may be owned by
# root, so fix ownership of the data directory before dropping privileges.
mkdir -p /data
chown -R sorosoro:sorosoro /data
exec gosu sorosoro "$@"
