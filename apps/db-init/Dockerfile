FROM postgres:16-alpine
COPY scripts/postgres-init.sql /opt/portal/init.sql
USER postgres
CMD ["psql", "-X", "-v", "ON_ERROR_STOP=1", "-f", "/opt/portal/init.sql"]
