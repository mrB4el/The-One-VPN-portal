"""Exercise a logical PostgreSQL restore using only disposable, offline containers."""
import os
import re
import secrets
import subprocess
import time
from contextlib import contextmanager
from pathlib import Path


MIGRATIONS = Path(__file__).resolve().parents[1] / 'apps/server/prisma/migrations'
SEED = '''
INSERT INTO "User" (issuer,subject,"displayName","updatedAt")
VALUES ('local','drill','Drill',now());
INSERT INTO "Backend" (kind,name,"baseUrl","credentialsRef","updatedAt")
VALUES ('fixture','test','https://test.invalid','unused',now());
INSERT INTO "SyncJob" ("userId","backendId",action,status,attempts,"idempotencyKey",
                       "payloadJson","lastError","completedAt")
VALUES (1,1,'suspend','UNSUPPORTED',1,'drill','{"deviceId":77}','BACKEND_UNSUPPORTED',now());
'''
SNAPSHOT = '''
SELECT row_to_json(u),row_to_json(b),row_to_json(j) FROM "SyncJob" j
JOIN "User" u ON u.id=j."userId" JOIN "Backend" b ON b.id=j."backendId";
'''


def docker(*args, data=None, env=None):
    return subprocess.run(['docker', *args], input=data, stdout=subprocess.PIPE,
                          timeout=90, check=True, env=env).stdout


@contextmanager
def database():
    container = docker('run', '--rm', '-d', '--network', 'none', '--memory=384m',
                       '--label', 'portal.test=disposable', '-e', 'POSTGRES_PASSWORD',
                       '-e', 'POSTGRES_DB=drill', 'postgres:16-alpine',
                       env={**os.environ, 'POSTGRES_PASSWORD': secrets.token_hex(24)}).decode().strip()
    if not re.fullmatch('[a-f0-9]{64}', container):
        raise RuntimeError('Expected a new Docker container ID')
    try:
        for _ in range(30):
            if subprocess.run(['docker', 'exec', container, 'pg_isready', '-q', '-h',
                               '127.0.0.1', '-U', 'postgres'], timeout=10).returncode == 0:
                yield container
                return
            time.sleep(1)
        raise TimeoutError('Disposable Postgres did not start')
    finally:
        docker('stop', '-t', '3', container)


def sql(container, statement):
    return docker('exec', '-i', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
                  '-U', 'postgres', '-d', 'drill', data=statement.encode()).strip()


def main():
    files = sorted(MIGRATIONS.glob('*/migration.sql'))
    if not files:
        raise RuntimeError('Missing SQL migrations')
    with database() as source, database() as target:
        sql(source, '\n'.join(f.read_text(encoding='utf-8-sig') for f in files))
        sql(source, SEED)
        before = sql(source, SNAPSHOT)
        if b'BACKEND_UNSUPPORTED' not in before:
            raise RuntimeError('Missing source job')
        archive = docker('exec', source, 'pg_dump', '-Fc', '-U', 'postgres', 'drill')
        restore = ['exec', '-i', target, 'pg_restore', '--exit-on-error', '--single-transaction',
                   '-U', 'postgres', '-d', 'drill']
        # Lose the end of the data stream, not just the archive header. The
        # transaction must leave an empty target ready for a second restore.
        damaged = subprocess.run(['docker', *restore], input=archive[:-256],
                                 capture_output=True, timeout=90)
        if damaged.returncode == 0 or b'pg_restore: error:' not in damaged.stderr:
            raise RuntimeError('Expected pg_restore to reject a truncated archive')
        if sql(target, "SELECT count(*) FROM pg_tables WHERE schemaname='public';") != b'0':
            raise RuntimeError('Partial schema left by failed restore')
        docker(*restore, data=archive)
        if before != sql(target, SNAPSHOT):
            raise RuntimeError('Restored user, backend or job changed')
        insert = '''INSERT INTO "SyncJob" ("userId","backendId",action,"idempotencyKey")'''
        if sql(target, insert + " VALUES (1,1,'suspend','second') RETURNING id;") != b'2':
            raise RuntimeError('Job sequence was not restored')
        if sql(target, insert + " VALUES (1,1,'suspend','drill') ON CONFLICT DO NOTHING RETURNING id;"):
            raise RuntimeError('Duplicate idempotency key accepted')
    print(f'PASS: {len(files)} migrations; user, backend, job, sequence and uniqueness restored')


if __name__ == '__main__':
    main()
