FROM taskforge-postgres:phase2-hardened AS builder

USER root

RUN apk add --no-cache build-base git clang llvm

RUN git clone --depth 1 --branch v1.0.0 \
    https://github.com/pgvector/pgvector.git /tmp/pgvector \
    && cd /tmp/pgvector \
    && test "$(git rev-parse HEAD)" = "5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc" \
    && make -j2 OPTFLAGS="" with_llvm=no \
    && make install DESTDIR=/out with_llvm=no

FROM taskforge-postgres:phase2-hardened

COPY --from=builder /out/ /
