import os
import sqlite3
from datetime import date, timedelta

DEFAULT_FINE_PER_DAY = 5
DB_PATH = os.environ.get(
    "LMS_DB_PATH",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "library.db"),
)


def get_connection(db_path: str | None = None) -> sqlite3.Connection:
    """Create a SQLite connection with row factory and foreign keys enabled."""
    path = db_path or DB_PATH
    conn = sqlite3.connect(path, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def init_db(db_path: str | None = None, seed: bool = True) -> None:
    """Initialize database tables and optionally seed initial library records."""
    conn = get_connection(db_path)
    try:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS books (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                author TEXT NOT NULL,
                category TEXT NOT NULL,
                publisher TEXT NOT NULL,
                quantity INTEGER NOT NULL CHECK (quantity >= 0),
                available_quantity INTEGER NOT NULL CHECK (available_quantity >= 0),
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS students (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                student_id TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                department TEXT NOT NULL,
                year TEXT NOT NULL,
                phone TEXT NOT NULL,
                email TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                transaction_code TEXT NOT NULL UNIQUE,
                book_pk INTEGER REFERENCES books(id) ON DELETE SET NULL,
                student_pk INTEGER REFERENCES students(id) ON DELETE SET NULL,
                book_id TEXT NOT NULL,
                book_title TEXT NOT NULL,
                book_author TEXT NOT NULL,
                student_id TEXT NOT NULL,
                student_name TEXT NOT NULL,
                student_department TEXT NOT NULL,
                issue_date TEXT NOT NULL,
                due_date TEXT NOT NULL,
                return_date TEXT,
                status TEXT NOT NULL CHECK (status IN ('issued', 'returned')),
                fine_amount INTEGER NOT NULL DEFAULT 0,
                fine_rate INTEGER NOT NULL DEFAULT 5,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            """
        )

        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
            ("fine_per_day", str(DEFAULT_FINE_PER_DAY)),
        )

        if seed:
            book_count = conn.execute("SELECT COUNT(*) FROM books").fetchone()[0]
            student_count = conn.execute("SELECT COUNT(*) FROM students").fetchone()[0]
            tx_count = conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0]
            if book_count == 0 and student_count == 0 and tx_count == 0:
                _seed_data(conn)

        conn.commit()
    finally:
        conn.close()


def _seed_data(conn: sqlite3.Connection) -> None:
    """Populate realistic books, students, and issue/return records relative to today."""
    today = date.today()

    books = [
        ("BK-1001", "Clean Code", "Robert C. Martin", "Computer Science", "Prentice Hall", 6, 4),
        ("BK-1002", "Introduction to Algorithms", "Thomas H. Cormen", "Computer Science", "MIT Press", 5, 3),
        ("BK-1003", "Design Patterns", "Erich Gamma et al.", "Software Engineering", "Addison-Wesley", 4, 3),
        ("BK-1004", "The Pragmatic Programmer", "David Thomas & Andrew Hunt", "Software Engineering", "Addison-Wesley", 5, 5),
        ("BK-1005", "Database System Concepts", "Abraham Silberschatz", "Database Systems", "McGraw-Hill", 4, 2),
        ("BK-1006", "Operating System Concepts", "Abraham Silberschatz", "Computer Science", "Wiley", 3, 2),
        ("BK-1007", "Artificial Intelligence: A Modern Approach", "Stuart Russell", "Artificial Intelligence", "Pearson", 4, 4),
        ("BK-1008", "Linear Algebra Done Right", "Sheldon Axler", "Mathematics", "Springer", 5, 4),
        ("BK-1009", "Fundamentals of Physics", "David Halliday", "Physics", "Wiley", 4, 4),
        ("BK-1010", "Digital Design", "M. Morris Mano", "Electronics", "Pearson", 3, 0),
    ]

    conn.executemany(
        """
        INSERT INTO books (book_id, title, author, category, publisher, quantity, available_quantity)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        books,
    )

    # Adjust BK-1010 quantity to 3 with 0 available -> 3 active issues for BK-1010,
    # and match exact active issues across books below so counts stay 100% consistent.
    students = [
        ("STU-2026-001", "Aarav Sharma", "Computer Science", "3rd Year", "+91 98765 43210", "aarav.sharma@campus.edu"),
        ("STU-2026-002", "Priya Nair", "Information Technology", "2nd Year", "+91 98234 56789", "priya.nair@campus.edu"),
        ("STU-2026-003", "Rohan Verma", "Electronics & Comm.", "4th Year", "+91 97123 45678", "rohan.verma@campus.edu"),
        ("STU-2026-004", "Ananya Iyer", "Computer Science", "1st Year", "+91 96543 21098", "ananya.iyer@campus.edu"),
        ("STU-2026-005", "Karthik Reddy", "Mechanical Eng.", "3rd Year", "+91 95432 10987", "karthik.reddy@campus.edu"),
        ("STU-2026-006", "Sneha Kulkarni", "Data Science", "2nd Year", "+91 94321 09876", "sneha.kulkarni@campus.edu"),
        ("STU-2026-007", "Vikram Patel", "Electrical Eng.", "4th Year", "+91 93210 98765", "vikram.patel@campus.edu"),
        ("STU-2026-008", "Meera Joshi", "Mathematics", "3rd Year", "+91 92109 87654", "meera.joshi@campus.edu"),
    ]

    conn.executemany(
        """
        INSERT INTO students (student_id, name, department, year, phone, email)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        students,
    )

    book_rows = {
        r["book_id"]: dict(r)
        for r in conn.execute("SELECT * FROM books").fetchall()
    }
    student_rows = {
        r["student_id"]: dict(r)
        for r in conn.execute("SELECT * FROM students").fetchall()
    }

    def d(offset_days: int) -> str:
        return (today + timedelta(days=offset_days)).isoformat()

    # Active issued transactions must match (quantity - available_quantity) for every book:
    # BK-1001: 2 issued
    # BK-1002: 2 issued
    # BK-1003: 1 issued
    # BK-1005: 2 issued
    # BK-1006: 1 issued
    # BK-1008: 1 issued
    # BK-1010: 3 issued
    tx_seed = [
        # Returned transactions (history for dashboard stats & issue history)
        ("TXN-1001", "BK-1004", "STU-2026-001", d(-42), d(-28), d(-30), "returned", 0),
        ("TXN-1002", "BK-1007", "STU-2026-002", d(-35), d(-21), d(-19), "returned", 10),
        ("TXN-1003", "BK-1009", "STU-2026-005", d(-28), d(-14), d(-14), "returned", 0),
        ("TXN-1004", "BK-1001", "STU-2026-004", d(-24), d(-10), d(-7), "returned", 15),
        ("TXN-1005", "BK-1002", "STU-2026-006", d(-18), d(-4), d(-5), "returned", 0),
        ("TXN-1006", "BK-1003", "STU-2026-008", d(-15), d(-1), d(-2), "returned", 0),
        # Active Overdue transactions
        ("TXN-1007", "BK-1001", "STU-2026-003", d(-22), d(-8), None, "issued", 0),
        ("TXN-1008", "BK-1005", "STU-2026-005", d(-19), d(-5), None, "issued", 0),
        ("TXN-1009", "BK-1010", "STU-2026-007", d(-17), d(-3), None, "issued", 0),
        # Active On-time Issued transactions
        ("TXN-1010", "BK-1001", "STU-2026-002", d(-6), d(8), None, "issued", 0),
        ("TXN-1011", "BK-1002", "STU-2026-001", d(-5), d(9), None, "issued", 0),
        ("TXN-1012", "BK-1002", "STU-2026-006", d(-4), d(10), None, "issued", 0),
        ("TXN-1013", "BK-1003", "STU-2026-004", d(-3), d(11), None, "issued", 0),
        ("TXN-1014", "BK-1005", "STU-2026-008", d(-2), d(12), None, "issued", 0),
        ("TXN-1015", "BK-1006", "STU-2026-001", d(-2), d(12), None, "issued", 0),
        ("TXN-1016", "BK-1008", "STU-2026-008", d(-1), d(13), None, "issued", 0),
        ("TXN-1017", "BK-1010", "STU-2026-003", d(-1), d(13), None, "issued", 0),
        ("TXN-1018", "BK-1010", "STU-2026-004", d(0), d(14), None, "issued", 0),
    ]

    for code, b_id, s_id, issue_dt, due_dt, ret_dt, status, fine in tx_seed:
        b = book_rows[b_id]
        s = student_rows[s_id]
        conn.execute(
            """
            INSERT INTO transactions (
                transaction_code, book_pk, student_pk,
                book_id, book_title, book_author,
                student_id, student_name, student_department,
                issue_date, due_date, return_date, status, fine_amount, fine_rate
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                code,
                b["id"],
                s["id"],
                b["book_id"],
                b["title"],
                b["author"],
                s["student_id"],
                s["name"],
                s["department"],
                issue_dt,
                due_dt,
                ret_dt,
                status,
                fine,
                DEFAULT_FINE_PER_DAY,
            ),
        )


def get_fine_rate(conn: sqlite3.Connection) -> int:
    """Return configured daily fine rate in INR (default 5)."""
    row = conn.execute(
        "SELECT value FROM settings WHERE key = 'fine_per_day'"
    ).fetchone()
    if not row:
        return DEFAULT_FINE_PER_DAY
    try:
        rate = int(row["value"])
        return max(0, rate)
    except ValueError:
        return DEFAULT_FINE_PER_DAY


def calculate_fine(due_date_str: str, reference_date_str: str | None = None, fine_rate: int = DEFAULT_FINE_PER_DAY) -> tuple[int, int]:
    """Calculate (overdue_days, fine_amount) for a given due_date and reference date."""
    due = date.fromisoformat(due_date_str)
    ref = date.fromisoformat(reference_date_str) if reference_date_str else date.today()
    overdue_days = max(0, (ref - due).days)
    return overdue_days, overdue_days * fine_rate
