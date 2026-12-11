# Images and file storage

Uploaded files (images, attachments, favicons and social preview covers) are stored
either on the server disk or in Cloudflare R2 / another S3-compatible service.
The server disk is the default; R2 is turned on in administration.

Open **Administration → Settings → Images and storage** as a superadministrator
(`/admin/settings/media`). Changes apply to new uploads without restarting the
services. Existing files keep their URLs and storage; keep that storage available.
Files are not migrated automatically.

Compression defaults to WebP, quality 82, and a maximum side of 2560 pixels.
You can turn it off or keep the original format. Images retain their proportions
and transparency and are never enlarged. Quality applies to JPEG and WebP;
PNG in its original format uses lossless compression. GIF, animated WebP,
favicons and file attachments are kept unchanged. The existing upload limits
apply to the original file, before compression. Still images above 40 megapixels
are rejected when compression is enabled.

## Server disk storage

With custom storage turned off, the media service writes files to `MEDIA_STORAGE_DIR`
(`/data/media`, the `media-files` Docker volume) and the gateway serves them at
`/media/*`. Set `S3_PUBLIC_URL` to that address: `<site origin>/media` in production
(for example `https://example.com/media`) and `http://localhost:3000/media` locally.
In production the web nginx and any edge proxy in front of it must pass `/media/` to
the gateway.

Files are served with long-term caching (`immutable`), `nosniff` and a sandboxing
Content Security Policy. Attachments are downloaded rather than opened on the site
origin. Back up the `media-files` volume together with the databases.

## Connect R2

1. Create a bucket in Cloudflare R2.
2. Create R2 S3 API credentials with object read and write permissions for that
   bucket. Save the **Access Key ID** and **Secret Access Key**. These are S3
   credentials, not the Cloudflare API token string.
3. Connect a public **Custom Domain**, for example `https://media.example.com`,
   to the bucket. An `r2.dev` public development URL can be used for testing.
4. Enable custom S3 storage in the administration form and select
   **Set up for Cloudflare R2**. Enter:
   - **S3 Endpoint:** the endpoint shown by Cloudflare, normally
     `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` (use the jurisdiction-specific
     endpoint when Cloudflare supplies one).
   - **Region:** `auto`.
   - **Bucket:** the bucket name.
   - **Public file URL:** the Custom Domain URL, without the bucket name or an
     object path. The S3 API endpoint is not the public file URL.
   - Both S3 credential fields. Keep path-style addressing enabled.
5. Click **Test connection**, then **Save**. The test writes, reads and deletes
   a small random object under `connection-tests/`; it does not save settings
   or check public-domain routing. If deletion is denied, remove that test object
   manually. Verify the public URL by uploading an image after saving.

Uploads go through the server, so browser upload CORS rules are not required.
Changing the public domain reloads the administration page to update the browser's
image security policy. New page loads permit both current and historical storage
domains; existing browser tabs need a reload to use a newly added domain.

The same form supports other S3-compatible providers. Set their endpoint,
region, bucket and public base URL, and choose the addressing style they require.
Turning off custom storage stores new files on the server disk again.

## Credential storage

S3 credentials are write-only in the administration API. Blank credential fields
on a later save retain the saved credentials. They are never returned in settings
responses or written to browser storage. The server encrypts storage snapshots
with AES-256-GCM; files retain their storage snapshot so favicon reads and social
cover assets still work after switching buckets.

`MEDIA_SETTINGS_ENCRYPTION_KEY` is required. Use a stable random secret
(`openssl rand -hex 32`) and back it up separately from the database. Changing it
makes previously saved storage credentials unreadable, including snapshots needed
by older files. Keep it stable across deployments and credential rotations.

## Moving from MinIO

Earlier versions stored server files in a MinIO container. MinIO keeps objects in
its own on-disk format, so copy them through the S3 API before removing it:

1. Set `MEDIA_SETTINGS_ENCRYPTION_KEY` to the former `MINIO_ROOT_PASSWORD`. The
   service previously derived its key from that password when the variable was
   empty; any other value makes saved R2 credentials unreadable. If the variable
   was already set, keep its value.
2. Keep `S3_PUBLIC_URL` unchanged if it already pointed to `<site origin>/media`:
   stored file addresses then keep working. If it pointed to MinIO directly (for
   example `http://localhost:9000/media`), the stored addresses keep the old value;
   locally, recreate test data with `pnpm infra:down local -- --volumes` and
   `pnpm local`.
3. Deploy the new version with the `media-files` volume mounted at `/data/media`,
   while the old MinIO container is still running on the same Compose network.
4. Copy the files (repeat runs skip files already copied):

   ```bash
   docker compose run --rm --no-deps \
     -e IMPORT_S3_ENDPOINT=http://minio:9000 -e IMPORT_S3_BUCKET=media \
     -e IMPORT_S3_ACCESS_KEY=<MINIO_ROOT_USER> -e IMPORT_S3_SECRET_KEY=<MINIO_ROOT_PASSWORD> \
     media node dist/import-s3.js
   ```

   Locally, run `tsx src/import-s3.ts` in the media container instead of
   `node dist/import-s3.js`.
5. Open a few images and attachments, then stop and remove the MinIO container
   and its volume.

Files already stored in R2 are not affected.

References: [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/),
[R2 API credentials](https://developers.cloudflare.com/r2/api/tokens/),
[public buckets and Custom Domains](https://developers.cloudflare.com/r2/buckets/public-buckets/).
