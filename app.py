import os
import re
import sqlite3
from datetime import date, timedelta
from flask import Flask, jsonify, render_template, request
from flask_cors import CORS

from db import (
    DEFAULT_FINE_PER_DAY,
    calculate_fine,
    get_connection,
    get_fine_rate,
    init_db,
)


def create_app(db_path: str | None = None, seed: bool = True) -> Flask:
    """Create and configure the Library Management System Flask application."""
    app = Flask(__name__)
    CORS(app)
    app.config["LMS_DB_PATH"] = db_path
    app.config["JSON_SORT_KEYS"] = False

    init_db(db_path=db_path, seed=seed)

    def db_conn() -> sqlite3.Connection:
        return get_connection(app.config.get("LMS_DB_PATH"))

    def enrich_transaction(row: sqlite3.Row, fine_rate: int, today_str: str) -> dict:
        tx = dict(row)
        if tx["status"] == "issued":
            overdue_days, live_fine = calculate_fine(
                tx["due_date"], today_str, tx.get("fine_rate") or fine_rate
            )
            tx["overdue_days"] = overdue_days
            tx["current_fine"] = live_fine
            tx["is_overdue"] = overdue_days > 0
            tx["display_status"] = "Overdue" if overdue_days > 0 else "Issued"
        else:
            overdue_days, _ = calculate_fine(
                tx["due_date"], tx["return_date"], tx.get("fine_rate") or fine_rate
            )
            tx["overdue_days"] = overdue_days
            tx["current_fine"] = tx["fine_amount"]
            tx["is_overdue"] = overdue_days > 0
            tx["display_status"] = "Returned"
        return tx

    @app.route("/")
    def index():
        return render_template("index.html")

    @app.route("/api/health", methods=["GET"])
    def health():
        return jsonify({"status": "ok", "today": date.today().isoformat()})

    @app.route("/api/dashboard", methods=["GET"])
    def get_dashboard():
        today = date.today()
        today_str = today.isoformat()
        conn = db_conn()
        try:
            fine_rate = get_fine_rate(conn)

            book_stats = conn.execute(
                """
                SELECT
                    COUNT(*) AS total_titles,
                    COALESCE(SUM(quantity), 0) AS total_books,
                    COALESCE(SUM(available_quantity), 0) AS available_books
                FROM books
                """
            ).fetchone()

            student_count = conn.execute(
                "SELECT COUNT(*) FROM students"
            ).fetchone()[0]

            active_txs = conn.execute(
                "SELECT due_date, fine_rate FROM transactions WHERE status = 'issued'"
            ).fetchall()

            issued_books = len(active_txs)
            overdue_books = 0
            pending_fines = 0
            for t in active_txs:
                od, fine = calculate_fine(
                    t["due_date"], today_str, t["fine_rate"] or fine_rate
                )
                if od > 0:
                    overdue_books += 1
                    pending_fines += fine

            collected_fines = conn.execute(
                "SELECT COALESCE(SUM(fine_amount), 0) FROM transactions WHERE status = 'returned'"
            ).fetchone()[0]

            recent_rows = conn.execute(
                """
                SELECT * FROM transactions
                ORDER BY issue_date DESC, id DESC
                LIMIT 8
                """
            ).fetchall()
            recent_activities = [
                enrich_transaction(r, fine_rate, today_str) for r in recent_rows
            ]

            # 6 weekly buckets ending today for Issue vs Return activity chart
            weekly_activity = []
            all_txs = conn.execute(
                "SELECT issue_date, return_date, status FROM transactions"
            ).fetchall()

            for w in range(5, -1, -1):
                end_dt = today - timedelta(days=w * 7)
                start_dt = end_dt - timedelta(days=6)
                start_s = start_dt.isoformat()
                end_s = end_dt.isoformat()
                issued_in_bucket = sum(
                    1 for t in all_txs if start_s <= t["issue_date"] <= end_s
                )
                returned_in_bucket = sum(
                    1
                    for t in all_txs
                    if t["status"] == "returned"
                    and t["return_date"]
                    and start_s <= t["return_date"] <= end_s
                )
                label = f"{start_dt.strftime('%b %d')}"
                weekly_activity.append(
                    {
                        "label": label,
                        "range": f"{start_dt.strftime('%b %d')} – {end_dt.strftime('%b %d')}",
                        "issued": issued_in_bucket,
                        "returned": returned_in_bucket,
                    }
                )

            cat_rows = conn.execute(
                """
                SELECT
                    category,
                    COUNT(*) AS titles,
                    COALESCE(SUM(quantity), 0) AS total_copies,
                    COALESCE(SUM(available_quantity), 0) AS available_copies
                FROM books
                GROUP BY category
                ORDER BY total_copies DESC, category ASC
                """
            ).fetchall()

            category_distribution = [
                {
                    "category": r["category"],
                    "titles": r["titles"],
                    "total_copies": r["total_copies"],
                    "available_copies": r["available_copies"],
                    "issued_copies": r["total_copies"] - r["available_copies"],
                }
                for r in cat_rows
            ]

            return jsonify(
                {
                    "summary": {
                        "total_books": book_stats["total_books"],
                        "total_titles": book_stats["total_titles"],
                        "available_books": book_stats["available_books"],
                        "issued_books": issued_books,
                        "registered_students": student_count,
                        "overdue_books": overdue_books,
                        "total_fines_collected": collected_fines,
                        "pending_fines": pending_fines,
                    },
                    "fine_rate": fine_rate,
                    "today": today_str,
                    "recent_activities": recent_activities,
                    "charts": {
                        "weekly_activity": weekly_activity,
                        "category_distribution": category_distribution,
                    },
                }
            )
        finally:
            conn.close()

    # -------------------- BOOKS MODULE --------------------

    @app.route("/api/books", methods=["GET"])
    def list_books():
        q = (request.args.get("q") or "").strip().lower()
        category = (request.args.get("category") or "").strip()
        availability = (request.args.get("availability") or "all").strip().lower()

        conn = db_conn()
        try:
            sql = "SELECT * FROM books WHERE 1=1"
            params: list = []

            if q:
                sql += """
                    AND (
                        LOWER(book_id) LIKE ?
                        OR LOWER(title) LIKE ?
                        OR LOWER(author) LIKE ?
                        OR LOWER(category) LIKE ?
                        OR LOWER(publisher) LIKE ?
                    )
                """
                like = f"%{q}%"
                params.extend([like, like, like, like, like])

            if category and category.lower() != "all":
                sql += " AND category = ?"
                params.append(category)

            if availability == "available":
                sql += " AND available_quantity > 0"
            elif availability == "unavailable":
                sql += " AND available_quantity = 0"

            sql += " ORDER BY id DESC"
            rows = conn.execute(sql, params).fetchall()

            categories = [
                r["category"]
                for r in conn.execute(
                    "SELECT DISTINCT category FROM books ORDER BY category ASC"
                ).fetchall()
            ]
            return jsonify(
                {
                    "books": [dict(r) for r in rows],
                    "categories": categories,
                }
            )
        finally:
            conn.close()

    @app.route("/api/books", methods=["POST"])
    def create_book():
        data = request.get_json(silent=True) or {}
        book_id = str(data.get("book_id", "")).strip()
        title = str(data.get("title", "")).strip()
        author = str(data.get("author", "")).strip()
        category = str(data.get("category", "")).strip()
        publisher = str(data.get("publisher", "")).strip()

        if not all([book_id, title, author, category, publisher]):
            return jsonify({"error": "All book fields (Book ID, Title, Author, Category, Publisher) are required."}), 400

        try:
            quantity = int(data.get("quantity", 0))
        except (TypeError, ValueError):
            return jsonify({"error": "Quantity must be a valid integer."}), 400

        if quantity < 1:
            return jsonify({"error": "Quantity must be at least 1."}), 400

        conn = db_conn()
        try:
            cur = conn.execute(
                """
                INSERT INTO books (book_id, title, author, category, publisher, quantity, available_quantity)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (book_id, title, author, category, publisher, quantity, quantity),
            )
            conn.commit()
            book = conn.execute(
                "SELECT * FROM books WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
            return jsonify({"message": "Book added successfully.", "book": dict(book)}), 201
        except sqlite3.IntegrityError:
            return jsonify({"error": f"A book with ID '{book_id}' already exists."}), 409
        finally:
            conn.close()

    @app.route("/api/books/<int:pk>", methods=["PUT"])
    def update_book(pk: int):
        data = request.get_json(silent=True) or {}
        book_id = str(data.get("book_id", "")).strip()
        title = str(data.get("title", "")).strip()
        author = str(data.get("author", "")).strip()
        category = str(data.get("category", "")).strip()
        publisher = str(data.get("publisher", "")).strip()

        if not all([book_id, title, author, category, publisher]):
            return jsonify({"error": "All book fields are required."}), 400

        try:
            quantity = int(data.get("quantity", 0))
        except (TypeError, ValueError):
            return jsonify({"error": "Quantity must be a valid integer."}), 400

        if quantity < 0:
            return jsonify({"error": "Quantity cannot be negative."}), 400

        conn = db_conn()
        try:
            existing = conn.execute("SELECT * FROM books WHERE id = ?", (pk,)).fetchone()
            if not existing:
                return jsonify({"error": "Book not found."}), 404

            active_issued = conn.execute(
                "SELECT COUNT(*) FROM transactions WHERE book_pk = ? AND status = 'issued'",
                (pk,),
            ).fetchone()[0]

            if quantity < active_issued:
                return (
                    jsonify(
                        {
                            "error": f"Cannot set quantity to {quantity}; {active_issued} cop{'y is' if active_issued == 1 else 'ies are'} currently issued."
                        }
                    ),
                    400,
                )

            new_available = quantity - active_issued
            conn.execute(
                """
                UPDATE books
                SET book_id = ?, title = ?, author = ?, category = ?, publisher = ?, quantity = ?, available_quantity = ?
                WHERE id = ?
                """,
                (book_id, title, author, category, publisher, quantity, new_available, pk),
            )
            conn.commit()
            updated = conn.execute("SELECT * FROM books WHERE id = ?", (pk,)).fetchone()
            return jsonify({"message": "Book updated successfully.", "book": dict(updated)})
        except sqlite3.IntegrityError:
            return jsonify({"error": f"A book with ID '{book_id}' already exists."}), 409
        finally:
            conn.close()

    @app.route("/api/books/<int:pk>", methods=["DELETE"])
    def delete_book(pk: int):
        conn = db_conn()
        try:
            existing = conn.execute("SELECT * FROM books WHERE id = ?", (pk,)).fetchone()
            if not existing:
                return jsonify({"error": "Book not found."}), 404

            active_issued = conn.execute(
                "SELECT COUNT(*) FROM transactions WHERE book_pk = ? AND status = 'issued'",
                (pk,),
            ).fetchone()[0]
            if active_issued > 0:
                return (
                    jsonify(
                        {
                            "error": f"Cannot delete '{existing['title']}': {active_issued} cop{'y is' if active_issued == 1 else 'ies are'} currently issued to students."
                        }
                    ),
                    409,
                )

            conn.execute("DELETE FROM books WHERE id = ?", (pk,))
            conn.commit()
            return jsonify({"message": f"Book '{existing['title']}' deleted successfully."})
        finally:
            conn.close()

    # -------------------- STUDENTS MODULE --------------------

    @app.route("/api/students", methods=["GET"])
    def list_students():
        q = (request.args.get("q") or "").strip().lower()
        department = (request.args.get("department") or "").strip()

        conn = db_conn()
        try:
            sql = """
                SELECT
                    s.*,
                    COALESCE((
                        SELECT COUNT(*) FROM transactions t
                        WHERE t.student_pk = s.id AND t.status = 'issued'
                    ), 0) AS active_issues_count,
                    COALESCE((
                        SELECT COUNT(*) FROM transactions t
                        WHERE t.student_pk = s.id
                    ), 0) AS total_issues_count
                FROM students s
                WHERE 1=1
            """
            params: list = []

            if q:
                sql += """
                    AND (
                        LOWER(s.student_id) LIKE ?
                        OR LOWER(s.name) LIKE ?
                        OR LOWER(s.department) LIKE ?
                        OR LOWER(s.email) LIKE ?
                    )
                """
                like = f"%{q}%"
                params.extend([like, like, like, like])

            if department and department.lower() != "all":
                sql += " AND s.department = ?"
                params.append(department)

            sql += " ORDER BY s.id DESC"
            rows = conn.execute(sql, params).fetchall()

            departments = [
                r["department"]
                for r in conn.execute(
                    "SELECT DISTINCT department FROM students ORDER BY department ASC"
                ).fetchall()
            ]
            return jsonify(
                {
                    "students": [dict(r) for r in rows],
                    "departments": departments,
                }
            )
        finally:
            conn.close()

    def _valid_email(email: str) -> bool:
        return bool(re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email))

    @app.route("/api/students", methods=["POST"])
    def create_student():
        data = request.get_json(silent=True) or {}
        student_id = str(data.get("student_id", "")).strip()
        name = str(data.get("name", "")).strip()
        department = str(data.get("department", "")).strip()
        year = str(data.get("year", "")).strip()
        phone = str(data.get("phone", "")).strip()
        email = str(data.get("email", "")).strip()

        if not all([student_id, name, department, year, phone, email]):
            return jsonify({"error": "All student fields are required."}), 400
        if not _valid_email(email):
            return jsonify({"error": "Please enter a valid email address."}), 400

        conn = db_conn()
        try:
            cur = conn.execute(
                """
                INSERT INTO students (student_id, name, department, year, phone, email)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (student_id, name, department, year, phone, email),
            )
            conn.commit()
            student = conn.execute(
                "SELECT * FROM students WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
            result = dict(student)
            result["active_issues_count"] = 0
            result["total_issues_count"] = 0
            return jsonify({"message": "Student registered successfully.", "student": result}), 201
        except sqlite3.IntegrityError:
            return jsonify({"error": f"A student with ID '{student_id}' is already registered."}), 409
        finally:
            conn.close()

    @app.route("/api/students/<int:pk>", methods=["PUT"])
    def update_student(pk: int):
        data = request.get_json(silent=True) or {}
        student_id = str(data.get("student_id", "")).strip()
        name = str(data.get("name", "")).strip()
        department = str(data.get("department", "")).strip()
        year = str(data.get("year", "")).strip()
        phone = str(data.get("phone", "")).strip()
        email = str(data.get("email", "")).strip()

        if not all([student_id, name, department, year, phone, email]):
            return jsonify({"error": "All student fields are required."}), 400
        if not _valid_email(email):
            return jsonify({"error": "Please enter a valid email address."}), 400

        conn = db_conn()
        try:
            existing = conn.execute("SELECT * FROM students WHERE id = ?", (pk,)).fetchone()
            if not existing:
                return jsonify({"error": "Student not found."}), 404

            conn.execute(
                """
                UPDATE students
                SET student_id = ?, name = ?, department = ?, year = ?, phone = ?, email = ?
                WHERE id = ?
                """,
                (student_id, name, department, year, phone, email, pk),
            )
            conn.commit()
            updated = conn.execute("SELECT * FROM students WHERE id = ?", (pk,)).fetchone()
            return jsonify({"message": "Student details updated successfully.", "student": dict(updated)})
        except sqlite3.IntegrityError:
            return jsonify({"error": f"A student with ID '{student_id}' is already registered."}), 409
        finally:
            conn.close()

    @app.route("/api/students/<int:pk>", methods=["DELETE"])
    def delete_student(pk: int):
        conn = db_conn()
        try:
            existing = conn.execute("SELECT * FROM students WHERE id = ?", (pk,)).fetchone()
            if not existing:
                return jsonify({"error": "Student not found."}), 404

            active_issued = conn.execute(
                "SELECT COUNT(*) FROM transactions WHERE student_pk = ? AND status = 'issued'",
                (pk,),
            ).fetchone()[0]
            if active_issued > 0:
                return (
                    jsonify(
                        {
                            "error": f"Cannot delete '{existing['name']}': student currently has {active_issued} unreturned book(s)."
                        }
                    ),
                    409,
                )

            conn.execute("DELETE FROM students WHERE id = ?", (pk,))
            conn.commit()
            return jsonify({"message": f"Student '{existing['name']}' deleted successfully."})
        finally:
            conn.close()

    # -------------------- ISSUE & RETURN MODULE --------------------

    @app.route("/api/issues", methods=["GET"])
    def list_issues():
        q = (request.args.get("q") or "").strip().lower()
        status_filter = (request.args.get("status") or "all").strip().lower()
        today_str = date.today().isoformat()

        conn = db_conn()
        try:
            fine_rate = get_fine_rate(conn)
            sql = "SELECT * FROM transactions WHERE 1=1"
            params: list = []

            if q:
                sql += """
                    AND (
                        LOWER(transaction_code) LIKE ?
                        OR LOWER(book_id) LIKE ?
                        OR LOWER(book_title) LIKE ?
                        OR LOWER(book_author) LIKE ?
                        OR LOWER(student_id) LIKE ?
                        OR LOWER(student_name) LIKE ?
                        OR LOWER(student_department) LIKE ?
                    )
                """
                like = f"%{q}%"
                params.extend([like] * 7)

            sql += " ORDER BY id DESC"
            rows = conn.execute(sql, params).fetchall()
            enriched = [enrich_transaction(r, fine_rate, today_str) for r in rows]

            if status_filter == "issued":
                enriched = [t for t in enriched if t["status"] == "issued"]
            elif status_filter == "on_time":
                enriched = [
                    t for t in enriched if t["status"] == "issued" and not t["is_overdue"]
                ]
            elif status_filter == "overdue":
                enriched = [
                    t for t in enriched if t["status"] == "issued" and t["is_overdue"]
                ]
            elif status_filter == "returned":
                enriched = [t for t in enriched if t["status"] == "returned"]

            return jsonify(
                {
                    "transactions": enriched,
                    "fine_rate": fine_rate,
                    "today": today_str,
                }
            )
        finally:
            conn.close()

    def _next_transaction_code(conn: sqlite3.Connection) -> str:
        row = conn.execute("SELECT COALESCE(MAX(id), 0) AS max_id FROM transactions").fetchone()
        next_num = 1001 + row["max_id"]
        while True:
            code = f"TXN-{next_num}"
            exists = conn.execute(
                "SELECT 1 FROM transactions WHERE transaction_code = ?", (code,)
            ).fetchone()
            if not exists:
                return code
            next_num += 1

    @app.route("/api/issues", methods=["POST"])
    def issue_book():
        data = request.get_json(silent=True) or {}
        book_pk = data.get("book_pk")
        student_pk = data.get("student_pk")
        book_id_str = (data.get("book_id") or "").strip()
        student_id_str = (data.get("student_id") or "").strip()

        today_str = date.today().isoformat()
        issue_date_str = (data.get("issue_date") or today_str).strip()
        due_date_str = (data.get("due_date") or "").strip()

        if not due_date_str:
            return jsonify({"error": "Due date is required."}), 400

        try:
            issue_dt = date.fromisoformat(issue_date_str)
            due_dt = date.fromisoformat(due_date_str)
        except ValueError:
            return jsonify({"error": "Invalid date format. Expected YYYY-MM-DD."}), 400

        if due_dt < issue_dt:
            return jsonify({"error": "Due date cannot be earlier than the issue date."}), 400

        conn = db_conn()
        try:
            conn.execute("BEGIN IMMEDIATE")
            if student_pk is not None:
                student = conn.execute(
                    "SELECT * FROM students WHERE id = ?", (student_pk,)
                ).fetchone()
            elif student_id_str:
                student = conn.execute(
                    "SELECT * FROM students WHERE student_id = ?", (student_id_str,)
                ).fetchone()
            else:
                conn.rollback()
                return jsonify({"error": "Please select a registered student."}), 400

            if not student:
                conn.rollback()
                return jsonify({"error": "Selected student was not found."}), 404

            if book_pk is not None:
                book = conn.execute(
                    "SELECT * FROM books WHERE id = ?", (book_pk,)
                ).fetchone()
            elif book_id_str:
                book = conn.execute(
                    "SELECT * FROM books WHERE book_id = ?", (book_id_str,)
                ).fetchone()
            else:
                conn.rollback()
                return jsonify({"error": "Please select a book to issue."}), 400

            if not book:
                conn.rollback()
                return jsonify({"error": "Selected book was not found."}), 404

            if book["available_quantity"] <= 0:
                conn.rollback()
                return (
                    jsonify(
                        {
                            "error": f"'{book['title']}' ({book['book_id']}) is currently unavailable (0 copies in stock)."
                        }
                    ),
                    409,
                )

            fine_rate = get_fine_rate(conn)
            tx_code = _next_transaction_code(conn)

            cur = conn.execute(
                """
                INSERT INTO transactions (
                    transaction_code, book_pk, student_pk,
                    book_id, book_title, book_author,
                    student_id, student_name, student_department,
                    issue_date, due_date, return_date, status, fine_amount, fine_rate
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'issued', 0, ?)
                """,
                (
                    tx_code,
                    book["id"],
                    student["id"],
                    book["book_id"],
                    book["title"],
                    book["author"],
                    student["student_id"],
                    student["name"],
                    student["department"],
                    issue_date_str,
                    due_date_str,
                    fine_rate,
                ),
            )

            conn.execute(
                "UPDATE books SET available_quantity = available_quantity - 1 WHERE id = ?",
                (book["id"],),
            )
            conn.commit()

            created = conn.execute(
                "SELECT * FROM transactions WHERE id = ?", (cur.lastrowid,)
            ).fetchone()
            return (
                jsonify(
                    {
                        "message": f"Book '{book['title']}' issued to {student['name']} ({tx_code}).",
                        "transaction": enrich_transaction(created, fine_rate, today_str),
                    }
                ),
                201,
            )
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    @app.route("/api/returns/<int:tx_id>", methods=["POST"])
    def return_book(tx_id: int):
        data = request.get_json(silent=True) or {}
        today_str = date.today().isoformat()
        return_date_str = (data.get("return_date") or today_str).strip()

        try:
            ret_dt = date.fromisoformat(return_date_str)
        except ValueError:
            return jsonify({"error": "Invalid return date format. Expected YYYY-MM-DD."}), 400

        conn = db_conn()
        try:
            conn.execute("BEGIN IMMEDIATE")
            tx = conn.execute(
                "SELECT * FROM transactions WHERE id = ?", (tx_id,)
            ).fetchone()
            if not tx:
                conn.rollback()
                return jsonify({"error": "Transaction record not found."}), 404

            if tx["status"] == "returned":
                conn.rollback()
                return jsonify({"error": "This book has already been returned."}), 409

            issue_dt = date.fromisoformat(tx["issue_date"])
            if ret_dt < issue_dt:
                conn.rollback()
                return jsonify({"error": "Return date cannot be earlier than the issue date."}), 400

            fine_rate = tx["fine_rate"] or get_fine_rate(conn)
            overdue_days, fine_amount = calculate_fine(
                tx["due_date"], return_date_str, fine_rate
            )

            conn.execute(
                """
                UPDATE transactions
                SET return_date = ?, status = 'returned', fine_amount = ?
                WHERE id = ?
                """,
                (return_date_str, fine_amount, tx_id),
            )

            if tx["book_pk"] is not None:
                conn.execute(
                    """
                    UPDATE books
                    SET available_quantity = MIN(quantity, available_quantity + 1)
                    WHERE id = ?
                    """,
                    (tx["book_pk"],),
                )

            conn.commit()
            updated = conn.execute(
                "SELECT * FROM transactions WHERE id = ?", (tx_id,)
            ).fetchone()

            return jsonify(
                {
                    "message": (
                        f"Book '{tx['book_title']}' returned. "
                        + (
                            f"Late fine: ₹{fine_amount} ({overdue_days} overdue day{'s' if overdue_days != 1 else ''})."
                            if fine_amount > 0
                            else "Returned on time — no fine."
                        )
                    ),
                    "transaction": enrich_transaction(updated, fine_rate, today_str),
                    "overdue_days": overdue_days,
                    "fine_amount": fine_amount,
                    "fine_rate": fine_rate,
                }
            )
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    # -------------------- SETTINGS MODULE --------------------

    @app.route("/api/settings", methods=["GET"])
    def get_settings():
        conn = db_conn()
        try:
            return jsonify({"fine_per_day": get_fine_rate(conn)})
        finally:
            conn.close()

    @app.route("/api/settings", methods=["PUT"])
    def update_settings():
        data = request.get_json(silent=True) or {}
        try:
            fine_per_day = int(data.get("fine_per_day", DEFAULT_FINE_PER_DAY))
        except (TypeError, ValueError):
            return jsonify({"error": "Fine per day must be a valid integer."}), 400

        if fine_per_day < 0:
            return jsonify({"error": "Fine per day cannot be negative."}), 400

        conn = db_conn()
        try:
            conn.execute(
                """
                INSERT INTO settings (key, value) VALUES ('fine_per_day', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (str(fine_per_day),),
            )
            conn.commit()
            return jsonify(
                {
                    "message": f"Daily overdue fine updated to ₹{fine_per_day}/day.",
                    "fine_per_day": fine_per_day,
                }
            )
        finally:
            conn.close()

    return app


if __name__ == "__main__":
    app = create_app()
    port = int(os.environ.get("PORT", 5000))
    app.run(host="127.0.0.1", port=port, debug=False)
