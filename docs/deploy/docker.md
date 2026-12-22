# Docker

Self-hosting is allowed under AGPLv3. If you modify mergeclause and let others use it over a network, you must offer them your source, qualify for the Community license, or buy a commercial license.

The image installs the packages built from this repository, not the copies on npm. The default entrypoint is the `mergeclause` CLI. The process runs as uid 10001. For a merge that writes into the mount, pass `--user "$(id -u):$(id -g)"`.

```bash
docker build -t mergeclause .
docker run --rm -v "$PWD:/work" -w /work mergeclause diff a.docx b.pdf
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/work" -w /work mergeclause \
  merge --base base.docx --left left.docx --right right.docx --out merged.docx
```

The workflow in `.github/workflows/docker.yml` builds this image on pull requests and does not push it. Pushing `ghcr.io/anmolsahai/mergeclause` is a separate `workflow_dispatch` job. It defaults to a dry run. After a real push, the same commands use `ghcr.io/anmolsahai/mergeclause` in place of `mergeclause`.

## MCP

Path tools read and write the mounted volume.

```bash
docker run -i --rm -v "$PWD:/work" -w /work --entrypoint mergeclause-mcp mergeclause
```

For streamable HTTP, set `MERGECLAUSE_MCP_TOKEN` to a strong random value and export it before starting the container. The server listens on all interfaces inside the container so Docker can forward the port. Only the host's loopback address publishes it. Send `Authorization: Bearer <token>` to `http://127.0.0.1:8787/mcp`. `GET /health` is public.

```bash
docker run --rm -p 127.0.0.1:8787:8787 \
  -e MERGECLAUSE_MCP_TOKEN \
  -v "$PWD:/work" -w /work \
  --entrypoint mergeclause-mcp mergeclause --http --host 0.0.0.0 --port 8787
```

`docker compose run --rm mergeclause diff a.docx b.pdf` uses the CLI service. `docker compose up mcp-http` uses the same host port and requires the same exported token.
