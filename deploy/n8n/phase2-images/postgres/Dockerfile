FROM golang:1.27.5-alpine AS builder

RUN CGO_ENABLED=0 GOTOOLCHAIN=local GOBIN=/out \
    go install github.com/tianon/gosu@6456aaa0f3c854d199d0f037f068eb97515b7513

FROM postgres@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411

RUN apk upgrade --no-cache

COPY --from=builder --chmod=0755 /out/gosu /usr/local/bin/gosu

RUN gosu --version && gosu postgres true
