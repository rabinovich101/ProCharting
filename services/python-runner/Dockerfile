FROM python:3.12-slim

ARG GIT_SHA="0000000000000000000000000000000000000000"
LABEL org.opencontainers.image.revision="$GIT_SHA"

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHON_RUNNER_SOCKET_PATH=/run/python-runner/compiler.sock \
    MAX_CONCURRENT_COMPILATIONS=4

RUN groupadd --gid 10001 runner \
    && useradd --uid 10001 --gid runner --no-create-home --shell /usr/sbin/nologin runner \
    && install -d -o runner -g runner -m 0770 /run/python-runner

WORKDIR /app
COPY --chown=runner:runner python_runner/ ./python_runner/

USER 10001:10001

CMD ["python", "-m", "python_runner.server"]
