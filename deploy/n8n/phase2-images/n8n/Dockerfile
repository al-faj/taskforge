FROM alpine:3.24 AS package-tool

RUN apk add --no-cache apk-tools-static

FROM docker.n8n.io/n8nio/n8n@sha256:099941b764c43f6f3acd2683714fe32abb3a7eb3a2f3cb9ace1c7ad9bd0d668d

USER 0:0

RUN --mount=from=package-tool,source=/sbin/apk.static,target=/tmp/apk.static \
    /tmp/apk.static upgrade --no-cache libcrypto3 libssl3 libxml2

COPY patch-dependencies.cjs /tmp/patch-dependencies.cjs

RUN node /tmp/patch-dependencies.cjs && \
    rm -f /tmp/patch-dependencies.cjs

USER node
