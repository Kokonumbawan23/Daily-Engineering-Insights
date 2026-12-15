# Exercise runner: compiles a reader's edited files and runs the exercise's JUnit tests.
# Private service only: the site calls it over Railway's private network with RUNNER_TOKEN.
FROM eclipse-temurin:21-jdk-noble

RUN apt-get update \
 && apt-get install -y --no-install-recommends maven python3 util-linux procps \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY runner.py bytecheck.py ./
COPY harness ./harness

ENV RUNNER_CACHE=/var/cache/insight-runner \
    RUNNER_WORK=/srv/insight-runs \
    PORT=8080
RUN mkdir -p /var/cache/insight-runner /srv/insight-runs

# Runs as root only so it can drop each run to the "nobody" user (setpriv) and cut its network (unshare).
CMD ["python3", "/app/runner.py"]
