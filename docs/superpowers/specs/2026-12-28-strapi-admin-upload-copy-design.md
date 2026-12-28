# Strapi Admin media duplication

Timeweb lost its BuildKit connection after the front end and Strapi Admin built. The reason for the builder shutdown is unconfirmed. A local build on release/showcase-launch duplicated all 6,644 tracked upload paths (4,543.9 MiB) into dist/build. Vite copies the public tree into its build output, and Docker already copies Strapi public separately.

Disable public directory copying in the Admin Vite build. The build must produce the Admin entry point with no uploads directory beside it. The final image must contain the committed public media and database seed, serve the admin and an upload, and reach healthy.
