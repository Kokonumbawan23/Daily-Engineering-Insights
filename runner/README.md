# Exercise runner

Lets readers edit an exercise on the site and run its tests without installing anything.
The site sends the reader's edited files; the runner puts them into the exercise's starter
project, compiles with `javac` and runs the JUnit tests, then returns one line per test.

- `POST /run` with `Authorization: Bearer $RUNNER_TOKEN` and `{"bundle": <exercise.json>, "files": {path: text}}`
- `GET /healthz` says whether runs are cut off from the network and dropped to the `nobody` user

Dependencies are downloaded once per `pom.xml` (Maven) and cached; a warm run takes 3 to 5 seconds.

## What stops harmful code

Readers' code runs on our machine, so every run goes through several checks:

1. Only the files listed in the exercise's `edit` can change, up to 60,000 characters.
2. `bytecheck.py` reads the compiled classes and refuses anything the starter and the solution
   don't need: processes, files, network, reflection, class loaders, `System.exit`, SpEL and so on.
3. The test JVM runs as `nobody`, with no network (`unshare --net`) where the host allows it,
   an empty environment, no compiler module, H2 limited to the exercise's own classes,
   and `RunnerSqlGuard` refusing H2's escape hatches (`CREATE ALIAS`, `FILE_READ`, linked tables...).
4. Limits: 40 s wall clock, 384 MB heap, file size, open files and process count; one run at a time.
   Anything left by the run is removed afterwards.

The site adds its own limits (same-origin requests only, 10 runs per 5 minutes per reader).

## Local use

    python3 runner.py once ../exercises/<folder>/exercise.json [src/main/java/...=my-file.java]
    RUNNER_TOKEN=<24+ chars> python3 runner.py     # serves on $PORT (8080)

## On Railway

A separate service from this folder (Dockerfile), with no public domain. Variables:
`RUNNER_TOKEN` (also set on the site), optionally `RUN_SECONDS`, `RUN_HEAP`.
The site needs `RUNNER_URL=http://<runner>.railway.internal:8080` and the same `RUNNER_TOKEN`.
Check `/healthz` after deploying: if `no_network` is false, the host doesn't allow `unshare`,
and runs still have outbound internet (the code checks above still apply).
