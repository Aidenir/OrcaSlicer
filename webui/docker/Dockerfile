# orca-server with the web client and OrcaSlicer's resources. The build context is a staging
# directory, as the Web UI workflow prepares it:
#   bin/orca-server   the server, built on Ubuntu 24.04 (ORCA_BUILD_WEBUI=ON, SLIC3R_GUI=OFF)
#   bin/www/          the client's build (webui/client, npm run build)
#   resources/        the repository's resources/
#
#   docker run -p 127.0.0.1:8080:8080 -v orca-web-data:/data <image>
# then open http://localhost:8080. Set the server password before allowing remote access.
FROM ubuntu:24.04

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates fonts-dejavu-core libdbus-1-3 libx11-6 python3-av python3-pil \
    && rm -rf /var/lib/apt/lists/*

COPY . /opt/orca
VOLUME /data
EXPOSE 8080
ENTRYPOINT ["/opt/orca/bin/orca-server", "--listen", "0.0.0.0:8080", "--datadir", "/data"]
