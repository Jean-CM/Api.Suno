# JATune Production 2.0 — staging only
Audit date: 2026-12-22. Base main: 4026d57204aef02e881bf3c5dc8dfc1a4170a0b0.
Independent application, no legacy production routes, no Suno cookie or outbound generation.
Reuses the existing JatuneMastering and JatuneZip modules from that base (copied with only Node's explicit TS import extension adjustment). Original license applies.

## Run locally / staging
Node 24, FFmpeg and FFprobe required. Run `node test.mjs` first; no network required.
Set a random staging-only STUDIO_KEY (24+ chars), STUDIO_DATA to a dedicated empty volume; `node server.mjs` binds loopback by default. The Docker Compose definition creates an internal network and exposes no host ports. Do not connect it to production n8n or mount production data. Docker image build not tested in executor (Docker absent).
The manual n8n workflow is intentionally inactive; import only in a separate staging instance on the same isolated network, with staging-only Header Auth credential Authorization: Bearer <key>. It processes ONE local master. No generation or publication nodes. Never import into existing production blindly.
For a restart after interrupted processing, stop all workers first, invoke Studio.recover() on the dedicated data directory, then restart a single instance. Do not run horizontally until leases are implemented.

## Workflow
Bulk 5-column format: Artist | Project | Álbum/EP/Sencillo | Song | Prompt. Import is idempotent per project/song. Queue state persists. Preparation only; an operator obtains two complete versions using a permitted download via Suno's official service. Import each complete audio, then seal. All files are locally probed and decoded. Choose shortest between 121 and 155 seconds inclusive, using bytes as tiebreaker; no qualified clip => review_duration, no automatic re-generation. FFmpeg masters selected variant; ZIP filters artist/project/type; contains MP3 only. BandLab is a link, no automatic upload. Internal ordered playlists. Release draft never contacts a distributor.
Suno official MCP https://api.suno.com/mcp requires explicit account authorization. Future approved adapter must persist provider job/clip IDs, verify final state for both versions and use a documented idempotency/reconciliation method. Do not use legacy captcha solver or cookies. No API call or credential used in this revision.
Distribution candidate: Revelator authorized partner API; need contract, sandbox, technical validation, rights/AI policy, release approval. Stage currently only records needs_metadata_and_approval. Future metadata and cover/wav kept separately from MP3-only download.
AWS: recommend us-east-2 (existing preferred region) ECR/ECS Fargate with no public ingress and approved private access; RDS PostgreSQL private, S3 private encrypted audio; SQS optionally, Secrets Manager, CloudWatch, budget alarms and backups. PostgreSQL migration/storage adapter and IaC pending. No AWS resources provisioned. Compare cost including NAT/VPC endpoints, RDS, storage and data transfer before approving.
## Audit findings (read-only)
- Railway public root and /api/health returned 404 Railway domain not provisioned message. Actual service logs, deployment mapping, volume, data and backups not verified.
- JatuneCatalog.ts JSON fallback returns empty store on parse error; shared temp filename, read-modify-write without transactions; volume not guaranteed.
- generate-pending: 10 in HTTP request with 55-sec delay, selects one clip before both complete, file-size priority when metadata available, marks complete by URL only.
- refresh-generated: streaming accepted as complete, only one clip ID retained.
- utils.ts: key absent allows API; same-origin headers can bypass key. Do not rely on it for public authentication.
- SunoApi.ts legacy CAPTCHA solver and cookie auth are not a verified authorized integration; do not use for v2.
- JatuneMastering: download buffers not bounded, no URL allowlist; preset loudness followed by other effects, final loudness not independently confirmed. This stage uses local audio only and reuses buffer function. Mastering target is not a guarantee.
- Existing ZIP endpoint limits to 12 masters and can omit failures silently. Stage rejects partial ZIP.
- docker-compose.yml maps host port 3000; staging does not publish any ports.
- n8n JMAR CLOUD live endpoints, workflows, credentials, volume, backup and capacity not accessible from audit session. No changes made.
## Verification and release gate
Synthetic tones only (not songs). Test covers idempotency, persisted queue, incomplete candidates, range selection, FFmpeg, ZIP content and database restore. DB test backup verified, production backup and audio-files backup NOT verified. Before infrastructure deployment: verify Railway service identity, independent DB and audio-file backups with restore, n8n workflow+credential backup and restore in separate instance, configure staging secret and resource limits; run container integration/security tests and cost review. No promotion/merge or production change.
