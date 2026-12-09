from pathlib import Path

from storage import make_engine

with make_engine().begin() as connection:
    connection.exec_driver_sql(Path(__file__).with_name("demo.sql").read_text(encoding="utf-8"))
