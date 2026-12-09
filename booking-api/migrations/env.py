from alembic import context

from storage import make_engine


if context.is_offline_mode():
    context.configure(dialect_name="postgresql", version_table_schema="deskbook")
    context.execute("CREATE SCHEMA IF NOT EXISTS deskbook")
    with context.begin_transaction():
        context.run_migrations()
else:
    with make_engine().begin() as connection:
        connection.exec_driver_sql("CREATE SCHEMA IF NOT EXISTS deskbook")
        context.configure(connection=connection, version_table_schema="deskbook")
        context.run_migrations()
