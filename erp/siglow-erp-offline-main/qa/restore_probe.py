import sqlite3
import sys
from pathlib import Path


database = Path(sys.argv[1]).resolve()
action = sys.argv[2]
connection = sqlite3.connect(database)
try:
    if action == "mutate":
        connection.execute(
            "update auth_user set first_name=? where username=?",
            ("MUTATED", "acceptance_admin"),
        )
        connection.commit()
        print("MUTATED")
    elif action == "verify":
        first_name = connection.execute(
            "select first_name from auth_user where username=?",
            ("acceptance_admin",),
        ).fetchone()[0]
        integrity = connection.execute("pragma integrity_check").fetchone()[0]
        if first_name == "MUTATED":
            raise RuntimeError("restore did not replace the mutated database")
        if integrity != "ok":
            raise RuntimeError(f"database integrity failed: {integrity}")
        print(f"RESTORED_FIRST_NAME={first_name}")
        print(f"INTEGRITY={integrity}")
    else:
        raise RuntimeError(f"unknown action: {action}")
finally:
    connection.close()
