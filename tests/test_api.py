import os
import tempfile
import unittest
from datetime import date, timedelta

from app import create_app


class LibraryManagementSystemTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.db_path = os.path.join(self.tmp_dir.name, "test_library.db")
        self.app = create_app(db_path=self.db_path, seed=True)
        self.app.testing = True
        self.client = self.app.test_client()

    def tearDown(self):
        self.tmp_dir.cleanup()

    def test_dashboard_metrics_and_charts(self):
        res = self.client.get("/api/dashboard")
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        summary = data["summary"]
        self.assertGreater(summary["total_books"], 0)
        self.assertGreater(summary["registered_students"], 0)
        self.assertEqual(data["fine_rate"], 5)
        self.assertEqual(
            summary["total_books"],
            summary["available_books"] + summary["issued_books"],
        )
        self.assertEqual(len(data["charts"]["weekly_activity"]), 6)
        self.assertGreater(len(data["charts"]["category_distribution"]), 0)

    def test_book_crud_and_search(self):
        # Create book
        res = self.client.post(
            "/api/books",
            json={
                "book_id": "BK-9001",
                "title": "Deep Learning Foundations",
                "author": "Ian Goodfellow",
                "category": "Artificial Intelligence",
                "publisher": "MIT Press",
                "quantity": 3,
            },
        )
        self.assertEqual(res.status_code, 201)
        book = res.get_json()["book"]
        self.assertEqual(book["available_quantity"], 3)

        # Search by ID, title, author, category
        for q in ["BK-9001", "Deep Learning", "Goodfellow", "Artificial Intelligence"]:
            r = self.client.get(f"/api/books?q={q}")
            self.assertEqual(r.status_code, 200)
            ids = [b["book_id"] for b in r.get_json()["books"]]
            self.assertIn("BK-9001", ids)

        # Update book
        res = self.client.put(
            f"/api/books/{book['id']}",
            json={
                "book_id": "BK-9001",
                "title": "Deep Learning Foundations (2nd Ed)",
                "author": "Ian Goodfellow",
                "category": "Artificial Intelligence",
                "publisher": "MIT Press",
                "quantity": 5,
            },
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.get_json()["book"]["available_quantity"], 5)

        # Delete book
        res = self.client.delete(f"/api/books/{book['id']}")
        self.assertEqual(res.status_code, 200)

    def test_student_crud_and_search(self):
        res = self.client.post(
            "/api/students",
            json={
                "student_id": "STU-2026-999",
                "name": "Neha Kapoor",
                "department": "Computer Science",
                "year": "2nd Year",
                "phone": "+91 99887 76655",
                "email": "neha.kapoor@campus.edu",
            },
        )
        self.assertEqual(res.status_code, 201)
        student = res.get_json()["student"]

        # Search by ID and name
        for q in ["STU-2026-999", "Neha"]:
            r = self.client.get(f"/api/students?q={q}")
            self.assertEqual(r.status_code, 200)
            ids = [s["student_id"] for s in r.get_json()["students"]]
            self.assertIn("STU-2026-999", ids)

        # Update
        res = self.client.put(
            f"/api/students/{student['id']}",
            json={
                "student_id": "STU-2026-999",
                "name": "Neha Kapoor",
                "department": "Data Science",
                "year": "3rd Year",
                "phone": "+91 99887 76655",
                "email": "neha.kapoor@campus.edu",
            },
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.get_json()["student"]["department"], "Data Science")

        # Delete
        res = self.client.delete(f"/api/students/{student['id']}")
        self.assertEqual(res.status_code, 200)

    def test_issue_prevent_unavailable_and_return_with_fine(self):
        # Add a book with quantity 1
        b_res = self.client.post(
            "/api/books",
            json={
                "book_id": "BK-9500",
                "title": "Compiler Design",
                "author": "Alfred Aho",
                "category": "Computer Science",
                "publisher": "Pearson",
                "quantity": 1,
            },
        )
        book = b_res.get_json()["book"]

        s_res = self.client.post(
            "/api/students",
            json={
                "student_id": "STU-2026-500",
                "name": "Arjun Mehta",
                "department": "Computer Science",
                "year": "4th Year",
                "phone": "+91 90000 11111",
                "email": "arjun@campus.edu",
            },
        )
        student = s_res.get_json()["student"]

        issue_date = (date.today() - timedelta(days=10)).isoformat()
        due_date = (date.today() - timedelta(days=4)).isoformat()

        # Issue book (should succeed & reduce availability to 0)
        i_res = self.client.post(
            "/api/issues",
            json={
                "book_pk": book["id"],
                "student_pk": student["id"],
                "issue_date": issue_date,
                "due_date": due_date,
            },
        )
        self.assertEqual(i_res.status_code, 201)
        tx = i_res.get_json()["transaction"]

        # Verify available_quantity is now 0
        books = self.client.get("/api/books?q=BK-9500").get_json()["books"]
        self.assertEqual(books[0]["available_quantity"], 0)

        # Attempt to issue unavailable book again -> 409 Conflict
        fail_res = self.client.post(
            "/api/issues",
            json={
                "book_pk": book["id"],
                "student_pk": student["id"],
                "issue_date": date.today().isoformat(),
                "due_date": (date.today() + timedelta(days=7)).isoformat(),
            },
        )
        self.assertEqual(fail_res.status_code, 409)

        # Cannot delete book or student while book is issued
        self.assertEqual(self.client.delete(f"/api/books/{book['id']}").status_code, 409)
        self.assertEqual(self.client.delete(f"/api/students/{student['id']}").status_code, 409)

        # Return book today (4 overdue days * ₹5 = ₹20)
        ret_res = self.client.post(
            f"/api/returns/{tx['id']}",
            json={"return_date": date.today().isoformat()},
        )
        self.assertEqual(ret_res.status_code, 200)
        ret_data = ret_res.get_json()
        self.assertEqual(ret_data["overdue_days"], 4)
        self.assertEqual(ret_data["fine_amount"], 20)
        self.assertEqual(ret_data["transaction"]["status"], "returned")

        # Availability restored to 1
        books_after = self.client.get("/api/books?q=BK-9500").get_json()["books"]
        self.assertEqual(books_after[0]["available_quantity"], 1)

        # History search finds the returned transaction
        hist = self.client.get(f"/api/issues?status=returned&q={tx['transaction_code']}").get_json()["transactions"]
        self.assertEqual(len(hist), 1)
        self.assertEqual(hist[0]["fine_amount"], 20)


if __name__ == "__main__":
    unittest.main()
