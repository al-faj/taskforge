FROM n8nio/runners@sha256:31f52723e54b653c720056b38b6220bc074b82eaf3d81f48f42afcb0a0a87e9d

USER 0:0

COPY harden-vm.cjs patch-ws.cjs /tmp/

RUN ["/usr/local/bin/node", "/tmp/patch-ws.cjs"]
RUN ["/usr/local/bin/node", "/tmp/harden-vm.cjs"]

# The upstream runtime installs pip only while assembling Python. Runtime task
# execution uses the prebuilt, allowlisted venv and does not install packages.
# Removing system pip also removes its independently reachable vendored copies
# of msgpack/urllib3 and its stale setuptools vendor manifest.
RUN set -eux; \
    python_site="$(/usr/local/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')"; \
    rm -rf "${python_site}/pip" "${python_site}"/pip-*.dist-info; \
    rm -f /usr/local/bin/pip /usr/local/bin/pip3 /usr/local/bin/pip3.*; \
    /usr/local/bin/python -I -c 'import importlib.util; assert importlib.util.find_spec("pip") is None'; \
    /opt/runners/task-runner-python/.venv/bin/python -I -c 'import urllib3; assert urllib3.__version__ == "2.8.0"'

USER 65532:65532
