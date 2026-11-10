# Toesighouer runbook

Toesighouer receives the deploy webhook for the apps on a server, holds their deploy tokens and
keeps each app's releases beside one `current` link. It runs unprivileged as the `toesighouer`
account, listens on a Unix socket, and upgrades itself from a folder of release tarballs.
`../TOESIGHOUER.md` is the design.

A person runs the root steps, marked "Run by a person". An agent does releases, upgrades,
`status`, `app list` and log reading, and never runs as root.

## What is on the server?

| Path | What it holds |
| --- | --- |
| `/srv/toesighouer/current` | A link to the release in use, such as `releases/toesighouer-v0.2.0` |
| `/srv/toesighouer/releases/<tag>/` | One release: the binary, `deploy/` and `install.sh` |
| `/srv/toesighouer/data/toesighouer.db` | The app rows and token hashes, in WAL mode |
| `/srv/toesighouer/backups/` | Database copies, made before each upgrade |
| `/srv/toesighouer/upgrade/` | The upgrade inbox, writable by the `toesighouer-admin` group |
| `/etc/toesighouer/env` | `DATABASE_URL`, `LISTEN`, `BACKUP_DIR` and `RUST_LOG` |
| `/etc/toesighouer/<app>/github-token` | The app repo's read-only GitHub token, root only |
| `/var/spool/toesighouer/<app>/` | The app's request files, one to start each deploy |

The last five releases stay. A deploy and an upgrade never roll the database back.

`releases/` and the binary are readable and executable by every account, because each app's
deploy job runs `toesighouer deploy <app>` as that app's account. The database, backups and
upgrade inbox stay private to `toesighouer` and `toesighouer-admin`.

## How do I tag a release?

Bump `version` in `toesighouer/Cargo.toml`, commit it, then tag the commit and push the tag. No
root is needed.

```bash
git tag -a toesighouer-v0.2.0 -m "Toesighouer 0.2.0"
git push origin toesighouer-v0.2.0
```

`.github/workflows/toesighouer-release.yml` builds `toesighouer/` from `Cargo.lock` and
publishes two assets on the GitHub release: `toesighouer-v0.2.0.tar.gz` and
`toesighouer-v0.2.0.tar.gz.sha256`.

## How do I install it for the first time?

Run by a person, as root. Install Caddy first, so the `caddy` account exists, and copy both
release assets to the server:

```bash
apt-get install -y caddy
tar -xzf toesighouer-v0.2.0.tar.gz ./install.sh
sudo ./install.sh toesighouer-v0.2.0.tar.gz toesighouer-v0.2.0.tar.gz.sha256 \
    --admin pjmaas --host toesighouer.example.co.za
```

Use `--http-port PORT` instead of `--host HOST` on a machine behind Tailscale, where Tailscale
ends TLS and Caddy serves plain HTTP on a local port. That site block matches any host on the
port, because Tailscale keeps the tailnet name in the `Host` header, and it listens on loopback
only.

The script checks the checksum, creates the `toesighouer` account, the `toesighouer` group and
the `toesighouer-admin` group, adds `caddy` to `toesighouer` and the admin account to
`toesighouer-admin`, and creates the folders in the table above. It unpacks the release, writes
`/etc/toesighouer/env`, runs `migrate` with `?mode=rwc`, installs every unit from the tarball's
`deploy/`, writes a Caddy site block, points `current` at the release just before it starts
anything (so a failed first install can be run again), restarts Caddy so it joins the
`toesighouer` group, and enables `toesighouer.service`, `toesighouer-upgrade.path` and
`toesighouer-backup.timer`.

Check it answers:

```bash
curl https://toesighouer.example.co.za/healthz
```

A second run of `install.sh` changes nothing and points to the upgrade inbox. Log out and back in
after the first install, so the new group membership applies.

## How do I upgrade it?

Copy the release tarball into the inbox first. Then copy the checksum file under a hidden name
that the unit ignores, and rename it into place. A member of `toesighouer-admin` can do this
without root.

```bash
cp toesighouer-v0.3.0.tar.gz /srv/toesighouer/upgrade/
cp toesighouer-v0.3.0.tar.gz.sha256 /srv/toesighouer/upgrade/.toesighouer-v0.3.0.tar.gz.sha256.part
mv /srv/toesighouer/upgrade/.toesighouer-v0.3.0.tar.gz.sha256.part \
    /srv/toesighouer/upgrade/toesighouer-v0.3.0.tar.gz.sha256
```

`toesighouer-upgrade.path` waits for a `.sha256` file
(`PathExistsGlob=/srv/toesighouer/upgrade/*.sha256`), so the upgrade starts the moment one exists.
The tarball must already be complete by then. The `mv` happens inside one folder, so the checksum
file appears whole and never half-written. The `.part` name does not match `*.sha256`, so the unit
ignores it.

`toesighouer-upgrade.path` starts `toesighouer upgrade`, which checks the checksum, unpacks the
release into `/srv/toesighouer/releases/toesighouer-v0.3.0/`, runs the new binary's `backup` and
then `migrate`, points `current` at the release, keeps the five newest releases and leaves a
`switched` marker. `ExecStartPost=+` then restarts `toesighouer.service` only when the marker
exists.

Check the result:

```bash
export DATABASE_URL=sqlite:/srv/toesighouer/data/toesighouer.db
/srv/toesighouer/current/toesighouer status --json
journalctl -u toesighouer-upgrade
```

The inbox upgrade does not replace the systemd unit files. A release that changes anything under
`deploy/` needs a person to copy the changed units into `/etc/systemd/system/` and reload systemd.
Run by a person, as root:

```bash
cd /srv/toesighouer/current/deploy
install -m 0644 toesighouer-upgrade.service /etc/systemd/system/   # name each changed unit
systemctl daemon-reload
```

The first upgrade to a release that has `PathExistsGlob=` in `toesighouer-upgrade.path` needs the
new unit installed before the drop. The old unit has `DirectoryNotEmpty=`, so it fires on the
tarball alone and empties the inbox. Run by a person, as root, with the new release's tarball in
your current folder:

```bash
tar -xzf toesighouer-v<version>.tar.gz ./deploy/toesighouer-upgrade.path
install -m 0644 deploy/toesighouer-upgrade.path /etc/systemd/system/
systemctl daemon-reload
systemctl restart toesighouer-upgrade.path
```

Only then drop the pair into the inbox. The release workflow packs the tarball from a staging
folder with `tar -C "$staging" .`, so every member name starts with `./`.

A bad checksum leaves `current` where it was and empties the inbox. Fix the tarball or its
checksum file and copy the pair again. Drop in one release at a time, the tarball first, then its
`.sha256` file.

## How do I roll back?

A rollback drops an earlier release's tarball into the same inbox as an upgrade. Download the
tarball and its checksum file on a machine where `gh` is signed in, such as the laptop or `runner`.
The server has no `gh` login.

```bash
gh release download toesighouer-v0.2.0 --repo Drage-Maas-Holdings/toesig \
    --pattern 'toesighouer-v0.2.0.tar.gz' --pattern 'toesighouer-v0.2.0.tar.gz.sha256'
scp toesighouer-v0.2.0.tar.gz toesighouer-v0.2.0.tar.gz.sha256 <admin>@<server>:
```

Then, on the server, copy the tarball into the inbox, copy the `.sha256` file under a hidden name
and rename it into place, as in the upgrade section. A member of `toesighouer-admin` can do this
without root.

```bash
cp toesighouer-v0.2.0.tar.gz /srv/toesighouer/upgrade/
cp toesighouer-v0.2.0.tar.gz.sha256 /srv/toesighouer/upgrade/.toesighouer-v0.2.0.tar.gz.sha256.part
mv /srv/toesighouer/upgrade/.toesighouer-v0.2.0.tar.gz.sha256.part \
    /srv/toesighouer/upgrade/toesighouer-v0.2.0.tar.gz.sha256
```

An older release refuses to start against a database that a newer release migrated. The upgrade
then fails at its `migrate` step, before the switch, and `current` stays where it was. In that
case restore the pre-upgrade backup in `/srv/toesighouer/backups/` first, then drop the tarball
into the inbox again. A deploy never rolls data back.

Run by a person, as root:

```bash
sudo systemctl stop toesighouer.service
sudo cp /srv/toesighouer/backups/backup-<time>.db /srv/toesighouer/data/toesighouer.db
sudo rm -f /srv/toesighouer/data/toesighouer.db-wal /srv/toesighouer/data/toesighouer.db-shm
sudo systemctl start toesighouer.service
```

To roll back an app, run this as the app's account. It points `<app root>/current` at an earlier
release.

```bash
ls -1 <app root>/releases
ln -sfn releases/<earlier tag> <app root>/current
```

Then restart the app's unit. Run by a person, as root:

```bash
sudo systemctl restart <unit>
```

The next webhook call deploys the latest release again and undoes this rollback. To keep the
rollback, disable the app's path unit until a fixed release is out, then enable it again. Disabling
survives a reboot. Run by a person, as root:

```bash
sudo systemctl disable --now toesighouer-deploy@<app>.path
# after the fixed release is out
sudo systemctl enable --now toesighouer-deploy@<app>.path
```

## How do I add an app?

Run by a person, as root. Put the repo's read-only GitHub token in a file only root reads, such
as `/root/demo-github-token`, then register the app:

```bash
sudo env DATABASE_URL=sqlite:/srv/toesighouer/data/toesighouer.db \
    /srv/toesighouer/current/toesighouer app add \
    --name demo --repo Drage-Maas-Holdings/demo --account deploy --stack api \
    --root /srv/demo --unit demo.service --github-token-file /root/demo-github-token
```

It prints the deploy token once, and never again. Store it as the repo's
`TOESIGHOUER_DEPLOY_TOKEN` secret, which the repo's CI sends as
`Authorization: Bearer <token>` to `POST https://<host>/hooks/deploy`. It also writes the app's
spool folder, its mode 600 token file and its systemd drop-in, and starts its path unit. Before
each deploy, the template unit's root `ExecStartPre=+` line copies the token into the job's
runtime folder as mode 0400, owned by the account in the drop-in's `TOESIGHOUER_ACCOUNT` line,
and the job reads it there. As root, `app add`, `app remove` and `app list` never open the
database. Each runs `runuser -u toesighouer` on a hidden `toesighouer store add|remove|list`
subcommand. `app add` refuses an `--account` that is not a Linux account name, a `--repo` that is
not `owner/name`, a `--unit` that is not a systemd unit name ending in `.service`, and a `--root`
that is not an absolute path or that contains whitespace, `%`, `"` or `\`.

The app's account must already exist, with its own folders and unit. `--stack` is `seo`,
`classic` or `api`, and it decides the steps a deploy runs.

The app's account owns `<root>`, because the deploy writes `releases/`, `data/`, `backups/` and
`current` there. A Standalone API release has the app's binary at the root of its tarball, named
exactly as `--name`. An SEO server has `seo-forms` at `/opt/seo-forms/current/seo-forms`, and the
deploy unit's `PATH` includes that folder.

A Classic app also needs `<root>/.env`, created by the app's account with mode 0600 and holding
`SECRET_KEY` and `SQLITE_PATH` (`<root>/data/<app>.sqlite3`). Each deploy links
`releases/<tag>/.env` to it, and the app's own service reads the same file through `current`.
When the file is missing, the deploy fails before any step and `current` stays put. A Standalone
API app needs no database file: its first deploy creates `<root>/data/<app>.db`.

## How do I remove an app?

Run by a person, as root:

```bash
sudo env DATABASE_URL=sqlite:/srv/toesighouer/data/toesighouer.db \
    /srv/toesighouer/current/toesighouer app remove demo
```

It removes the row, the spool folder, the token file and the drop-in, and stops the path unit.
The app's old token then gets a 401.

## How do I run the Funnel test?

This is the end-to-end test on the `mock-it-trust` container. `../TOESIGHOUER.md` has the rules
under "Testing without a public IP". The fixture and the full walk-through are #18 and #19.

Inside the container, install Toesighouer with `--http-port <port>`. Then check that Tailscale
exposes only the webhook path, and that other paths get a 404 from outside the tailnet.

Tailscale strips the mounted prefix before it proxies, so repeat the path in the target. To
check the webhook over the tailnet first, use `serve`; replace it with `funnel` for the public
call from CI.

Run by a person, as root on the container:

```bash
tailscale serve --bg --set-path /hooks/deploy http://127.0.0.1:<port>/hooks/deploy
# or, to expose it to GitHub-hosted CI:
tailscale funnel --bg --set-path /hooks/deploy http://127.0.0.1:<port>/hooks/deploy
tailscale funnel status
```

`tailscale funnel status` lists only `/hooks/deploy`, and a request from outside the tailnet to
any other path gets a 404 from Caddy. A request to `/healthz` is 404 while only the webhook is
mounted; `/healthz` is mounted the same way when a Toesig monitor needs it.

Call the webhook from outside the tailnet with a test deploy token, never a real server's
token:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' -X POST \
    https://mock-it-trust.tail9f6fa3.ts.net/hooks/deploy \
    -H "Authorization: Bearer $TEST_DEPLOY_TOKEN"
```

The answer is 202 for the test token and 401 for a wrong token or none. Run by a person, as root
on the container, when the test is done:

```bash
tailscale funnel reset
```

## How do I read the logs?

journald holds everything, and an agent reads it without root. If your account is refused, a
person adds it to the `systemd-journal` group.

```bash
journalctl -u toesighouer.service          # the API and the webhook
journalctl -u toesighouer-upgrade          # the last upgrade, and why it stopped
journalctl -u toesighouer-backup           # the nightly database copy
journalctl -u toesighouer-deploy@demo      # one app's deploy job
journalctl -u caddy                        # the proxy and its certificates
```

`status --json` prints the tag `current` points at and the number of registered apps:

```bash
export DATABASE_URL=sqlite:/srv/toesighouer/data/toesighouer.db
/srv/toesighouer/current/toesighouer status --json
# {"tag":"toesighouer-v0.2.0","apps":2}
```

`app list --json` prints the registered apps, without their token hashes.
