# Strapi Admin media duplication

1. Reproduce duplicate uploads with an automated check of Strapi build output.
2. Disable Vite public directory copying for the Admin. Verify the regression, typecheck, and full build.
3. Build the final Docker image from tracked inputs. Verify health, Admin, catalog API/UI, and compare a committed upload and the seed against the runtime image.

## Local evidence

- Phase 1 passed. Before the fix, `node --test strapi-catalog/scripts/check-admin-build.test.cjs` exited 1 because the built Admin contained uploads.
- Phase 2 passed. `npm run build` exited 0, including the same test. The local Admin output shrank from 12 GiB to 12 MiB. `npm run typecheck`, `npm run check:docker-runtime-contract`, `npm run check:site-mode`, `npm run check:showcase-server`, and `npm run check:showcase-bundle` passed. `npm run check:showcase-ui` reported a pass.
- Phase 3 passed. `CATALOG_API_BASE_URL=http://127.0.0.1:18301 npm run check:catalog-api` passed against the local showcase stack started from a copy of the committed seed. Admin JS and a byte-identical tracked upload were served through the local Timeweb host proxy. `CATALOG_UI_BASE_URL=http://127.0.0.1:18301 npm run check:catalog-ui` timed out on two product assertions against the production server. The documented Vite path passed with `SITE_MODE=showcase DEV_API_PORT=18301 npm run dev -- --host 127.0.0.1 --port 18302 --strictPort` and `CATALOG_UI_BASE_URL=http://127.0.0.1:18302 CATALOG_UI_TIMEOUT_MS=120000 npm run check:catalog-ui`. The final Linux image also passed the runtime checks below.

- `docker build --platform linux/amd64 --progress=plain -t grassigrosso:admin-upload-dedup <tracked-context>` exited 0, including the Admin regression in the image build. BuildKit copied Admin dist in 0.7 seconds and the original Strapi public directory in 24.1 seconds. Admin output was 12 MiB.
- `docker run --platform linux/amd64 --name grassigrosso-admin-upload-verify -d -e SITE_MODE=showcase -p 127.0.0.1:18303:3000 grassigrosso:admin-upload-dedup` started a container that reached `healthy`. HTTP `/health` returned `siteMode: "showcase"`. Admin JavaScript returned 200. The image had all 6,644 tracked upload paths and no `dist/build/uploads`. SHA-256 matched the committed seed and a sampled upload, which also matched the public HTTP response.
- `CATALOG_API_BASE_URL=http://127.0.0.1:18304 npm run check:catalog-api` passed against that container through the local Timeweb host proxy.
